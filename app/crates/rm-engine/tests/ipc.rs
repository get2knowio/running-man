//! The engine's side of the local channel (contracts/engine-ipc.md), over an
//! in-memory stream and, on Unix, over the real socket.
#![allow(clippy::unwrap_used)]

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use rm_engine::ipc::{Host, MAX_LINE_BYTES, serve, serve_connection};
use rm_engine::run::View;
use rm_engine::snapshot;
use rm_protocol::snapshot::{EngineInfo, ServiceInfo, Snapshot};
use rm_testing::{run_local, settle};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, DuplexStream};
use tokio::sync::watch;

const TOKEN: &str = "rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

struct FakeHost {
    home: std::path::PathBuf,
    view: RefCell<View>,
    limits: RefCell<Vec<u8>>,
    stopped: Cell<bool>,
    changed: watch::Sender<u64>,
}

impl FakeHost {
    fn new(name: &str) -> Rc<Self> {
        let home = std::env::temp_dir().join(format!("rm-ipc-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        // A paired machine whose state file even holds the token (`--token-store file`): none of it may cross.
        std::fs::create_dir_all(home.join(".config/running-man")).unwrap();
        std::fs::write(
            home.join(".config/running-man/worker.json"),
            format!(r#"{{"url":"https://running-man.example","hostId":"host_1","token":"{TOKEN}","tokenStore":"file"}}"#),
        )
        .unwrap();
        Rc::new(Self {
            home,
            view: RefCell::default(),
            limits: RefCell::default(),
            stopped: Cell::new(false),
            changed: watch::channel(0).0,
        })
    }

    fn change(&self, change: impl FnOnce(&mut View)) {
        change(&mut self.view.borrow_mut());
        self.changed.send_modify(|version| *version += 1);
    }
}

impl Host for FakeHost {
    fn snapshot(&self) -> Snapshot {
        let info = EngineInfo { version: "0.4.0".into(), session_id: "s".into(), pid: 1, started_at: 0, under_service: false };
        let service = ServiceInfo { engine: "not_installed".into(), interface: "not_installed".into(), log_path: None, stop_reason: None };
        snapshot::of_engine(&self.view.borrow(), info, &self.home, service, 1_700_000_000_000)
    }
    fn set_limit(&self, max_runners: u8) -> Result<Option<String>, String> {
        self.limits.borrow_mut().push(max_runners);
        Ok((max_runners > 1).then(|| "Not measured.".to_string()))
    }
    fn log_tail(&self, lines: usize) -> (Vec<String>, Option<String>) {
        ((0..lines.min(3)).map(|index| format!("line {index}")).collect(), Some("/log".into()))
    }
    fn stop(&self) -> usize {
        self.stopped.set(true);
        2
    }
    fn changes(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }
}

struct Client {
    lines: tokio::io::Lines<BufReader<tokio::io::ReadHalf<DuplexStream>>>,
    writer: tokio::io::WriteHalf<DuplexStream>,
    everything: Rc<RefCell<String>>,
}

impl Client {
    fn connect(host: &Rc<FakeHost>) -> Self {
        let (ours, theirs) = tokio::io::duplex(1024 * 1024);
        let host: Rc<dyn Host> = host.clone();
        tokio::task::spawn_local(serve_connection(theirs, host));
        let (reader, writer) = tokio::io::split(ours);
        Self { lines: BufReader::new(reader).lines(), writer, everything: Rc::default() }
    }

    async fn send(&mut self, message: Value) {
        self.writer.write_all(format!("{message}\n").as_bytes()).await.unwrap();
    }

    /// The next line, or `None` once the engine has closed the connection.
    async fn next(&mut self) -> Option<Value> {
        let line = self.lines.next_line().await.ok()??;
        self.everything.borrow_mut().push_str(&line);
        Some(serde_json::from_str(&line).unwrap())
    }

    async fn ask(&mut self, message: Value) -> Value {
        self.send(message).await;
        self.next().await.unwrap()
    }

    async fn hello(&mut self) -> Value {
        self.ask(json!({ "id": 1, "type": "hello", "protocol": 1, "client": "app", "clientVersion": "9.9.9" })).await
    }
}

#[test]
fn the_handshake_and_every_request() {
    run_local(async {
        let host = FakeHost::new("requests");
        let mut client = Client::connect(&host);
        // Before `hello` nothing else is answered.
        assert_eq!(client.ask(json!({ "id": 5, "type": "snapshot" })).await["code"], "invalid");
        let hello = client.hello().await;
        assert_eq!(
            hello,
            json!({ "id": 1, "type": "hello", "protocol": 1, "engineVersion": rm_protocol::VERSION, "compatible": true, "capabilities": ["set_limit", "log_tail", "stop"] })
        );

        let answer = client.ask(json!({ "id": 2, "type": "snapshot" })).await;
        assert_eq!((answer["id"].clone(), answer["type"].clone()), (json!(2), json!("snapshot")));
        assert_eq!(answer["snapshot"]["schema"], 1);
        assert_eq!(answer["snapshot"]["indicator"]["state"], "starting");
        assert_eq!(answer["snapshot"]["pairing"]["hostId"], "host_1");

        assert_eq!(
            client.ask(json!({ "id": 3, "type": "set_limit", "maxRunners": 4 })).await,
            json!({ "id": 3, "type": "ok", "warning": "Not measured." })
        );
        assert_eq!(client.ask(json!({ "id": 4, "type": "set_limit", "maxRunners": 1 })).await, json!({ "id": 4, "type": "ok" }));
        for bad in [json!(0), json!(9), json!("3"), json!(2.5), Value::Null] {
            let answer = client.ask(json!({ "id": 5, "type": "set_limit", "maxRunners": bad })).await;
            assert_eq!(
                answer,
                json!({ "id": 5, "type": "error", "code": "invalid", "message": "maxRunners must be a whole number from 1 to 8." })
            );
        }
        assert_eq!(*host.limits.borrow(), [4, 1]);

        assert_eq!(
            client.ask(json!({ "id": 6, "type": "log_tail", "lines": 2 })).await,
            json!({ "id": 6, "type": "log", "lines": ["line 0", "line 1"], "path": "/log" })
        );
        assert_eq!(client.ask(json!({ "id": 7, "type": "log_tail", "lines": 501 })).await["code"], "invalid");
        for later in ["pause", "resume", "run_checks"] {
            assert_eq!(client.ask(json!({ "id": 8, "type": later })).await["code"], "unsupported");
        }
        assert_eq!(client.ask(json!({ "id": 9, "type": "format_disk" })).await["code"], "invalid");

        // Stopping removes every runner: it needs to be said in so many words.
        assert_eq!(client.ask(json!({ "id": 10, "type": "stop" })).await["code"], "invalid");
        assert!(!host.stopped.get());
        assert_eq!(
            client.ask(json!({ "id": 11, "type": "stop", "confirm": "remove_runners" })).await,
            json!({ "id": 11, "type": "ok", "runners": 2 })
        );
        assert!(host.stopped.get());
    });
}

#[test]
fn another_protocol_may_only_read() {
    run_local(async {
        let host = FakeHost::new("incompatible");
        let mut client = Client::connect(&host);
        let hello = client.ask(json!({ "id": 1, "type": "hello", "protocol": 2, "client": "app", "clientVersion": "1.0.0" })).await;
        assert_eq!(hello["compatible"], false);
        assert_eq!(client.ask(json!({ "id": 2, "type": "snapshot" })).await["type"], "snapshot");
        for request in [
            json!({ "id": 3, "type": "set_limit", "maxRunners": 2 }),
            json!({ "id": 3, "type": "stop", "confirm": "remove_runners" }),
            json!({ "id": 3, "type": "subscribe" }),
        ] {
            assert_eq!(client.ask(request).await["code"], "incompatible");
        }
        assert!(host.limits.borrow().is_empty() && !host.stopped.get());
    });
}

#[test]
fn what_is_not_one_json_object_per_line_closes_the_connection_and_nothing_else() {
    run_local(async {
        let host = FakeHost::new("malformed");
        for bad in ["not json\n".to_string(), "[1,2]\n".to_string(), "\"text\"\n".to_string(), "x".repeat(MAX_LINE_BYTES + 2)] {
            let mut client = Client::connect(&host);
            client.hello().await;
            client.writer.write_all(bad.as_bytes()).await.unwrap();
            assert_eq!(client.next().await, None, "closed without an answer");
        }
        // A client that goes away in the middle of a request changes nothing.
        let mut client = Client::connect(&host);
        client.hello().await;
        client.writer.write_all(b"{\"id\":2,\"type\":\"stop\",\"confirm\":\"remove_r").await.unwrap();
        drop(client);
        settle().await;
        assert!(!host.stopped.get() && host.limits.borrow().is_empty());
        // And the engine still answers the next one.
        let mut client = Client::connect(&host);
        assert_eq!(client.hello().await["compatible"], true);
    });
}

#[test]
fn a_subscriber_gets_a_snapshot_now_and_after_each_change_never_the_same_twice() {
    run_local(async {
        let host = FakeHost::new("subscribe");
        let mut client = Client::connect(&host);
        client.hello().await;
        assert_eq!(client.ask(json!({ "id": 2, "type": "subscribe" })).await, json!({ "id": 2, "type": "ok" }));
        let first = client.next().await.unwrap();
        assert!(first.get("id").is_none(), "pushed, not answered");
        assert_eq!(first["snapshot"]["indicator"]["state"], "starting");

        // A change that changes nothing visible is not sent; the next real one is.
        host.change(|_| {});
        host.change(|view| {
            view.contact = Some(true);
            view.reconciliation = Some((1, rm_protocol::wire::ReconcileCause::Start));
        });
        let second = client.next().await.unwrap();
        assert_eq!(second["snapshot"]["indicator"]["state"], "idle");
        host.change(|view| view.contact = Some(false));
        assert_eq!(client.next().await.unwrap()["snapshot"]["indicator"]["state"], "out_of_contact");
        host.change(|view| {
            view.contact = Some(true);
            view.engine_ok = Some(false);
        });
        let needs = client.next().await.unwrap();
        assert_eq!(needs["snapshot"]["indicator"]["state"], "needs_you");
        assert_eq!(needs["snapshot"]["indicator"]["reasons"][0]["code"], "container_engine");
        // Requests are still answered while subscribed.
        assert_eq!(client.ask(json!({ "id": 3, "type": "log_tail", "lines": 1 })).await["type"], "log");

        // Nothing that crossed holds the credential, though the state file does.
        assert!(!client.everything.borrow().contains(TOKEN));
        assert!(!client.everything.borrow().contains("rmh_"));
    });
}

#[cfg(unix)]
#[test]
fn the_socket_is_private_takes_four_clients_and_is_removed_when_the_engine_ends() {
    run_local(async {
        let host = FakeHost::new("socket");
        let path = host.home.join(".config/running-man/engine.sock");
        // A file left by an engine that died is replaced.
        std::fs::write(&path, "stale").unwrap();
        let listener = rm_platform::other::LocalListener::bind(&path).unwrap();
        assert_eq!(rm_platform::fs::mode(&path).unwrap() & 0o777, 0o600);
        let serving: Rc<dyn Host> = host.clone();
        let said = Rc::new(RefCell::new(Vec::new()));
        let log = said.clone();
        let server = tokio::task::spawn_local(serve(listener, serving, Rc::new(move |line: &str| log.borrow_mut().push(line.to_string()))));

        let mut clients = Vec::new();
        for _ in 0..4 {
            let mut stream = rm_platform::other::connect_local(&path).await.unwrap();
            stream.write_all(b"{\"id\":1,\"type\":\"hello\",\"protocol\":1}\n").await.unwrap();
            let mut answer = vec![0u8; 16];
            stream.read_exact(&mut answer).await.unwrap();
            assert!(answer.starts_with(b"{\"id\":1,\"type\":"));
            clients.push(stream);
        }
        let mut fifth = rm_platform::other::connect_local(&path).await.unwrap();
        let mut refused = String::new();
        fifth.read_to_string(&mut refused).await.unwrap();
        assert_eq!(serde_json::from_str::<Value>(&refused).unwrap(), json!({ "type": "error", "code": "too_many" }));
        // One leaves; its place is free again.
        clients.pop();
        settle().await;
        let mut again = rm_platform::other::connect_local(&path).await.unwrap();
        again.write_all(b"{\"id\":1,\"type\":\"hello\",\"protocol\":1}\n").await.unwrap();
        let mut answer = vec![0u8; 8];
        again.read_exact(&mut answer).await.unwrap();

        server.abort();
        let _ = server.await;
        assert!(!path.exists(), "removed on exit");
        assert!(said.borrow().is_empty());
    });
}
