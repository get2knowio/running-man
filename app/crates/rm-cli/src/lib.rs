//! `running-man-worker`: the machine's side of Running Man
//! (specs/007-worker-menu-bar-app/contracts/worker-cli.md). Every command,
//! option, line of output and exit code of 0.4.0, with everything outside the
//! process injected.

pub mod args;
mod commands;
mod host;

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::rc::Rc;

use rm_engine::CommandRunner;
use rm_engine::transport::HttpTransport;
use rm_platform::{Clocks, Platform};
use rm_protocol::labels::DEFAULT_RUNNER_IMAGE;
use tokio_util::sync::CancellationToken;

use args::{Kind, OptionSpec};

pub type Out = Rc<dyn Fn(&str)>;

/// Asks the person at the machine a yes-or-no question.
pub type Confirm = Rc<dyn Fn() -> Pin<Box<dyn Future<Output = bool>>>>;

/// What built this program: the lines `--version` prints after the version.
#[derive(Debug, Clone)]
pub struct Build {
    pub commit: String,
    pub rustc: String,
    pub target: String,
}

pub struct Io {
    pub runner: Rc<dyn CommandRunner>,
    pub platform: Platform,
    /// Of the environment, only what is asked for by name: `PATH`, `DOCKER_HOST`, `RUNNING_MAN_SERVICE`.
    pub env: HashMap<String, String>,
    /// The architecture this program was built for.
    pub process_arch: String,
    pub home: PathBuf,
    pub out: Out,
    pub err: Out,
    /// In tests, the server's side; otherwise built from the pairing's certificate authority.
    pub transport: Option<Rc<dyn HttpTransport>>,
    /// Cancelled to stop `run`.
    pub stop: CancellationToken,
    pub delay_ms: u64,
    pub clocks: Rc<dyn Clocks>,
    pub wake_every_ms: u64,
    pub random: Rc<dyn Fn() -> f64>,
    /// The absolute path of this program, for the login service to start.
    pub program: PathBuf,
    /// Asks the person at the machine before something is removed.
    pub confirm: Option<Confirm>,
    /// One line of standard input, for `pair --token-stdin`.
    pub read_line: Option<Rc<dyn Fn() -> Option<String>>>,
    pub build: Build,
}

pub mod exit {
    pub const OK: i32 = 0;
    pub const ERROR: i32 = 1;
    pub const REFUSED: i32 = 2;
    pub const CHECK_FAILED: i32 = 3;
}

pub const USAGE: &str = "Usage:
  running-man-worker pair '<token>' [--ca-cert <file>] [--allow-insecure-loopback] [--token-store keychain|file]
  running-man-worker pair --token-stdin [--ca-cert <file>] [--allow-insecure-loopback] [--token-store keychain|file]
  running-man-worker check [--image <ref>] [--json]
  running-man-worker run
  running-man-worker status [--json]
  running-man-worker limit [<1-8>]
  running-man-worker service install|uninstall|start|stop|status
  running-man-worker service logs [-n <lines>]
  running-man-worker cleanup [--yes]
  running-man-worker unpair
  running-man-worker --version";

const OPTIONS: [OptionSpec; 10] = [
    OptionSpec { name: "ca-cert", short: None, kind: Kind::Text },
    OptionSpec { name: "allow-insecure-loopback", short: None, kind: Kind::Flag },
    OptionSpec { name: "image", short: None, kind: Kind::Text },
    OptionSpec { name: "json", short: None, kind: Kind::Flag },
    OptionSpec { name: "version", short: None, kind: Kind::Flag },
    OptionSpec { name: "help", short: None, kind: Kind::Flag },
    OptionSpec { name: "token-store", short: None, kind: Kind::Text },
    OptionSpec { name: "yes", short: None, kind: Kind::Flag },
    OptionSpec { name: "lines", short: Some('n'), kind: Kind::Text },
    OptionSpec { name: "token-stdin", short: None, kind: Kind::Flag },
];

/// Runs one command and gives its exit code. Needs a `LocalSet` for `run`.
pub async fn main(argv: &[String], io: &Io) -> i32 {
    let parsed = match args::parse(argv, &OPTIONS) {
        Ok(parsed) => parsed,
        Err(message) => {
            (io.err)(&format!("{message}\n{USAGE}"));
            return exit::REFUSED;
        }
    };
    if parsed.flag("version") {
        // The first line is the version and nothing else, as it has always been.
        (io.out)(rm_protocol::VERSION);
        (io.out)(&format!("commit {}", io.build.commit));
        (io.out)(&format!("rustc {}", io.build.rustc));
        (io.out)(&format!("target {}", io.build.target));
        return exit::OK;
    }
    if parsed.flag("help") {
        (io.out)(USAGE);
        return exit::OK;
    }
    let command = parsed.positionals.first().map(String::as_str);
    let argument = parsed.positionals.get(1).map(String::as_str);
    match command {
        Some("pair") => {
            let store = parsed.text("token-store").unwrap_or("keychain");
            let from_stdin = parsed.flag("token-stdin");
            // Exactly one of the two ways to give the token.
            if (store == "keychain" || store == "file") && argument.is_some() != from_stdin {
                return commands::pair(io, argument, parsed.text("ca-cert"), parsed.flag("allow-insecure-loopback"), store == "file").await;
            }
        }
        Some("cleanup") => return commands::cleanup_command(io, parsed.flag("yes")).await,
        Some("service") => {
            let lines = parsed.text("lines").and_then(args::positive_whole_number).unwrap_or(100);
            return commands::service(io, argument, lines).await;
        }
        Some("check") => return commands::check(io, parsed.text("image").unwrap_or(DEFAULT_RUNNER_IMAGE), parsed.flag("json")).await,
        Some("run") => return commands::run(io).await,
        Some("status") => return commands::status(io, parsed.flag("json")).await,
        Some("limit") => {
            if parsed.positionals.len() <= 2 {
                return commands::limit(io, argument).await;
            }
        }
        Some("unpair") => return commands::unpair(io).await,
        _ => {}
    }
    (io.err)(USAGE);
    exit::REFUSED
}
