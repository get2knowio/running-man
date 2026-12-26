//! The engine's side of the channel between interface and engine
//! (specs/007-worker-menu-bar-app/contracts/engine-ipc.md): one JSON object per
//! line. The engine never waits for a client, and a client's death changes
//! nothing but its own connection.

use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use rm_platform::other::LocalListener;
use rm_protocol::snapshot::Snapshot;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::watch;

pub const PROTOCOL: u64 = 1;
pub const MAX_LINE_BYTES: usize = 256 * 1024;
pub const MAX_CLIENTS: usize = 4;
/// A client that does not read for this long is disconnected.
pub const WRITE_TIMEOUT_MS: u64 = 30_000;
/// At most four snapshots a second.
pub const PUSH_EVERY_MS: u64 = 250;
/// What this build can do when asked. Pausing and running the checks from the interface come with later tasks.
pub const CAPABILITIES: [&str; 3] = ["set_limit", "log_tail", "stop"];

/// What a connection may ask of the engine. Nothing here can give out a secret:
/// a snapshot has no field for one, and log lines are scrubbed on disk.
pub trait Host {
    fn snapshot(&self) -> Snapshot;
    /// As `limit <n>`. The warning is the one `limit` prints.
    fn set_limit(&self, max_runners: u8) -> Result<Option<String>, String>;
    fn log_tail(&self, lines: usize) -> (Vec<String>, Option<String>);
    /// Asks the engine to stop, as a signal would. Gives the number of runners that will be removed first.
    fn stop(&self) -> usize;
    fn changes(&self) -> watch::Receiver<u64>;
}

fn error(id: &Value, code: &str, message: &str) -> Value {
    json!({ "id": id, "type": "error", "code": code, "message": message })
}

/// The answer to one request, and whether the connection subscribed with it.
fn answer(host: &dyn Host, greeted: &mut Option<bool>, request: &Value, subscribe: &mut bool) -> Value {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let kind = request.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "hello" {
        let compatible = request.get("protocol").and_then(Value::as_u64) == Some(PROTOCOL);
        *greeted = Some(compatible);
        return json!({
            "id": id, "type": "hello", "protocol": PROTOCOL, "engineVersion": rm_protocol::VERSION, "compatible": compatible, "capabilities": CAPABILITIES,
        });
    }
    let Some(compatible) = *greeted else {
        return error(&id, "invalid", "Say hello first.");
    };
    if kind == "snapshot" {
        return json!({ "id": id, "type": "snapshot", "snapshot": host.snapshot() });
    }
    if !compatible {
        return error(&id, "incompatible", "This interface and this worker are of different versions.");
    }
    match kind {
        "subscribe" => {
            *subscribe = true;
            json!({ "id": id, "type": "ok" })
        }
        "set_limit" => match request.get("maxRunners").and_then(rm_protocol::capacity::slot_count) {
            None => error(&id, "invalid", "maxRunners must be a whole number from 1 to 8."),
            Some(max_runners) => match host.set_limit(max_runners) {
                Ok(Some(warning)) => json!({ "id": id, "type": "ok", "warning": warning }),
                Ok(None) => json!({ "id": id, "type": "ok" }),
                Err(_) => error(&id, "internal", "The limit could not be written."),
            },
        },
        "log_tail" => match request.get("lines").and_then(Value::as_u64).filter(|lines| (1..=500).contains(lines)) {
            None => error(&id, "invalid", "lines must be a whole number from 1 to 500."),
            Some(lines) => {
                let (lines, path) = host.log_tail(lines as usize);
                json!({ "id": id, "type": "log", "lines": lines, "path": path })
            }
        },
        "stop" => {
            if request.get("confirm").and_then(Value::as_str) != Some("remove_runners") {
                return error(&id, "invalid", "Stopping removes every runner; confirm with \"remove_runners\".");
            }
            json!({ "id": id, "type": "ok", "runners": host.stop() })
        }
        "pause" | "resume" | "run_checks" => error(&id, "unsupported", "This worker cannot do that yet."),
        _ => error(&id, "invalid", "Unknown request."),
    }
}

async fn write_line(writer: &mut (impl AsyncWrite + Unpin), message: &Value) -> bool {
    let mut line = message.to_string();
    line.push('\n');
    let written = async {
        writer.write_all(line.as_bytes()).await?;
        writer.flush().await
    };
    matches!(tokio::time::timeout(Duration::from_millis(WRITE_TIMEOUT_MS), written).await, Ok(Ok(())))
}

/// One connection, until it closes or breaks the rules. Never touches a runner.
pub async fn serve_connection(stream: impl AsyncRead + AsyncWrite + Unpin, host: Rc<dyn Host>) {
    let (mut reader, mut writer) = tokio::io::split(stream);
    let mut buffer: Vec<u8> = Vec::new();
    let mut greeted: Option<bool> = None;
    let mut subscribed = false;
    let mut changes = host.changes();
    let mut last_pushed: Option<String> = None;
    let mut push_due = false;
    loop {
        // Every whole line that has arrived, in the order received.
        while let Some(end) = buffer.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            let request = match serde_json::from_slice::<Value>(&line[..end]) {
                Ok(request) if request.is_object() => request,
                // Not a JSON object: the connection is closed, and the engine goes on.
                _ => return,
            };
            let mut subscribe = false;
            let reply = answer(&*host, &mut greeted, &request, &mut subscribe);
            if !write_line(&mut writer, &reply).await {
                return;
            }
            if subscribe {
                subscribed = true;
                push_due = true;
            }
        }
        if buffer.len() > MAX_LINE_BYTES {
            return;
        }
        if push_due {
            push_due = false;
            let snapshot = json!({ "type": "snapshot", "snapshot": host.snapshot() });
            let text = snapshot["snapshot"].to_string();
            // Identical consecutive snapshots are not sent.
            if last_pushed.as_deref() != Some(text.as_str()) {
                if !write_line(&mut writer, &snapshot).await {
                    return;
                }
                last_pushed = Some(text);
            }
        }
        tokio::select! {
            read = reader.read_buf(&mut buffer) => match read {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            },
            changed = changes.changed(), if subscribed => {
                if changed.is_err() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(PUSH_EVERY_MS)).await;
                changes.borrow_and_update();
                push_due = true;
            }
        }
    }
}

/// Accepts connections until the listener goes away. Never a reason for the engine to stop.
pub async fn serve(listener: LocalListener, host: Rc<dyn Host>, log: crate::Log) {
    let open = Rc::new(Cell::new(0usize));
    loop {
        let (mut stream, same_user) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(error) => {
                log(&format!("The local channel stopped accepting connections: {error}"));
                return;
            }
        };
        if !same_user {
            log("Refused a connection to the local channel from another user.");
            continue;
        }
        if open.get() >= MAX_CLIENTS {
            let _ = write_line(&mut stream, &json!({ "type": "error", "code": "too_many" })).await;
            continue;
        }
        open.set(open.get() + 1);
        let (host, open) = (host.clone(), open.clone());
        tokio::task::spawn_local(async move {
            serve_connection(stream, host).await;
            open.set(open.get() - 1);
        });
    }
}
