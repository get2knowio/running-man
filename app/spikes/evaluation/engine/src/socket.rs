//! E-16: the local socket.
//!
//! Makes a socket beside where the engine's will be
//! (`~/.config/running-man/evaluation.sock`, through the product's
//! `LocalListener`), connects to it, and reports the modes, whether the other
//! end is this user, and whether the engine's path fits the system's limit.
//! The file is removed when the trial ends; nothing else in the directory is touched.

use std::path::Path;

use rm_engine::state::socket_path;
use rm_platform::fs::mode;
use rm_platform::other::{LocalListener, connect_local};
use rm_platform::state_directory;

use crate::args::Parsed;
use crate::{Ctx, exit};

/// `sun_path` on macOS is 104 bytes, the last a terminator.
pub const MACOS_PATH_LIMIT: usize = 103;

fn octal(path: &Path) -> String {
    mode(path).map(|bits| format!("{:o}", bits & 0o777)).unwrap_or_else(|| "unknown".into())
}

pub async fn trial(ctx: &Ctx, parsed: &Parsed) -> i32 {
    let directory = state_directory(&ctx.home);
    let engine = socket_path(&ctx.home);
    let path = directory.join("evaluation.sock");
    let length = engine.as_os_str().len();
    ctx.say("E-16 socket-trial");
    ctx.say(format!(
        "the engine's socket will be: {} — {length} bytes; macOS allows {MACOS_PATH_LIMIT}: {}",
        engine.display(),
        if length <= MACOS_PATH_LIMIT { "fits" } else { "TOO LONG" }
    ));
    if !directory.is_dir() {
        ctx.say(format!("RESULT: not measured — {} does not exist: this Mac is not paired.", directory.display()));
        return exit::REFUSED;
    }
    let listener = match LocalListener::bind(&path) {
        Ok(listener) => listener,
        Err(error) => {
            ctx.say(format!("RESULT: could not create {}: {error}", path.display()));
            return exit::ERROR;
        }
    };
    ctx.say(format!("created: {}", path.display()));
    ctx.say(format!("mode of the directory: {} (expected 700)", octal(&directory)));
    ctx.say(format!("mode of the socket: {} (expected 600)", octal(&path)));
    let (accepted, connected) = tokio::join!(listener.accept(), connect_local(&path));
    let own = match (accepted, connected) {
        (Ok((_stream, same_user)), Ok(_client)) => {
            ctx.say(format!("this program connected to it; the other end is the same user: {}", if same_user { "yes" } else { "NO" }));
            same_user
        }
        (accepted, connected) => {
            ctx.say(format!("connecting failed: accept {:?}, connect {:?}", accepted.err(), connected.err()));
            false
        }
    };
    if parsed.has("--hold") {
        ctx.say("Listening. From the second account run: eval-engine socket-connect <the path above>. Ctrl-C ends.");
        loop {
            tokio::select! {
                accepted = listener.accept() => match accepted {
                    Ok((_stream, same_user)) => ctx.say(format!("a connection arrived; from the same user: {}", if same_user { "yes" } else { "NO" })),
                    Err(error) => ctx.say(format!("a connection failed: {error}")),
                },
                () = ctx.stop.cancelled() => break,
            }
        }
    }
    drop(listener);
    ctx.say(format!("removed: {} ({})", path.display(), if path.exists() { "STILL THERE" } else { "gone" }));
    ctx.say(format!(
        "RESULT: {}",
        if own { "created, connected, same user recognised." } else { "the connection from this user was not recognised." }
    ));
    if own { exit::OK } else { exit::ERROR }
}

pub async fn connect(ctx: &Ctx, parsed: &Parsed) -> i32 {
    let Some(path) = parsed.words.first() else {
        ctx.say("socket-connect needs the socket's path.");
        return exit::REFUSED;
    };
    ctx.say(format!("E-16 socket-connect — {path}"));
    match connect_local(Path::new(path)).await {
        Ok(mut stream) => {
            // Stay until the other end has looked at this connection and let it go. macOS
            // cannot say who was at the other end of a connection that has already closed.
            let mut rest = Vec::new();
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut stream, &mut rest).await;
            ctx.say("RESULT: connected.");
            exit::OK
        }
        Err(error) => {
            ctx.say(format!("RESULT: refused — {error}"));
            exit::ERROR
        }
    }
}
