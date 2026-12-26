//! The evaluation gate's throw-away engine (specs/007-worker-menu-bar-app,
//! evidence/library-evaluation.md, items E-09 to E-12, E-16 and E-17).
//!
//! Each subcommand measures one thing the design assumes about macOS and says
//! plainly what it measured. They go through the product's own code — the
//! Keychain commands, the run lock, the login item, the socket, the clock
//! comparison, `docker top` and its rule — so that what the gate records is
//! what the engine will do.
//!
//! Three rules hold for every subcommand:
//!
//! - it reads, or what it changes it can put back, and it says which;
//! - it never prints, logs or stores the machine's credential — only its
//!   length and the first eight hexadecimal digits of its SHA-256;
//! - nothing here has been observed on a Mac by its authors.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use eval_native::{BootClocks, Usage};
use rm_platform::{Clocks, CommandRunner};
use rm_protocol::secret::HostToken;
use tokio_util::sync::CancellationToken;

pub mod args;
pub mod cleanup;
pub mod clocks;
pub mod credential;
pub mod environment;
pub mod lock;
pub mod report;
pub mod service;
pub mod socket;
pub mod top;

/// What the system is asked directly; injected so that tests answer instead.
pub trait Native {
    fn direct_keychain_read(&self, service: &str, account: &str) -> Result<HostToken, String>;
    fn boot_clocks(&self) -> Option<BootClocks>;
    fn children_usage(&self) -> Option<Usage>;
}

pub struct SystemNative;

impl Native for SystemNative {
    fn direct_keychain_read(&self, service: &str, account: &str) -> Result<HostToken, String> {
        eval_native::direct_keychain_read(service, account)
    }
    fn boot_clocks(&self) -> Option<BootClocks> {
        eval_native::boot_clocks()
    }
    fn children_usage(&self) -> Option<Usage> {
        eval_native::children_usage()
    }
}

/// Everything a subcommand may touch.
#[derive(Clone)]
pub struct Ctx {
    pub runner: Rc<dyn CommandRunner>,
    pub native: Rc<dyn Native>,
    pub clocks: Rc<dyn Clocks>,
    /// The home directory whose `~/.config/running-man/` is the worker's.
    pub home: PathBuf,
    /// This program, by absolute path: what a login item is pointed at.
    pub exe: PathBuf,
    /// `PATH`, `SSH_CONNECTION` and the service mark, by name; nothing else of the environment.
    pub env: HashMap<String, String>,
    pub pid: u32,
    pub out: Rc<dyn Fn(&str)>,
    /// Set when the person, or launchd, asks the program to stop.
    pub stop: CancellationToken,
}

impl Ctx {
    pub fn say(&self, line: impl AsRef<str>) {
        (self.out)(line.as_ref());
    }

    /// The evaluation's own directory: nothing the worker knows, removed by `cleanup`.
    pub fn spike_dir(&self) -> PathBuf {
        spike_dir(&self.home)
    }
}

pub fn spike_dir(home: &Path) -> PathBuf {
    home.join(".running-man-evaluation")
}

pub mod exit {
    pub const OK: i32 = 0;
    pub const ERROR: i32 = 1;
    /// Refused: nothing was changed.
    pub const REFUSED: i32 = 2;
}

/// Marks everything the evaluation starts in the container engine. Never the worker's own marks.
pub const EVALUATION_LABEL: &str = "running-man.evaluation";

pub const USAGE: &str = "\
Usage: eval-engine <subcommand> [options]     (the evaluation gate; not the worker)

  environment                      what this Mac is, for section 1 of the record       reads only
  read-credential                  E-09  read the worker's Keychain item as 0.4.0 does  reads only
      --as-launch-agent                  the same read from a one-shot login agent      reversible, own label
      --direct                           the Security-framework read (may ask on screen; answer Deny)
  lock                             E-10  try the worker's run lock once                 reads only
      --hold                             take it and keep it until stopped
      --home <dir>                       use <dir> instead of the home directory
      --fake-pairing                     with --home: write a pairing that names no real machine
  service-trial                    E-11  say what the trial would do                    reads only
      --stop-the-installed-worker        do it: put this program under the worker's label
      --image <ref>                      the local image its container sleeps in
      --status                           how the trial stands
      --restore                          put the worker's login item back, byte for byte
  clocks                           E-12  the wall clock against the awake clock         reads only
      --seconds <n>  --every <n>         for how long (default: until stopped), how often (5)
      --since-boot                       one reading of the system's two clocks, no sleep needed
  socket-trial                     E-16  a socket where the engine's will be            own file, removed
      --hold                             keep listening and report each connection
  socket-connect <path>            E-16  try to open a socket (run as the second account)
  top-trial                        E-17  `docker top` on the running containers         reads only
      --seconds <n>  --every <n>         for how long (600), how often (5)
      --own-containers <n>               start <n> idle containers first; removed afterwards
      --image <ref>                      the local image they sleep in
  cleanup                          remove everything the evaluation left                 refuses before --restore

Nothing here prints the machine's credential: only its length and the start of its SHA-256.";

/// Runs one subcommand and returns the exit code.
pub async fn main(arguments: &[String], ctx: &Ctx) -> i32 {
    let (command, rest) = match arguments.split_first() {
        Some((command, rest)) => (command.as_str(), rest),
        None => {
            ctx.say(USAGE);
            return exit::REFUSED;
        }
    };
    let parsed = match args::parse(rest) {
        Ok(parsed) => parsed,
        Err(problem) => {
            ctx.say(format!("{problem}\n\n{USAGE}"));
            return exit::REFUSED;
        }
    };
    match command {
        "environment" => environment::run(ctx).await,
        "read-credential" => credential::run(ctx, &parsed).await,
        "lock" => lock::run(ctx, &parsed).await,
        "service-trial" => service::run(ctx, &parsed).await,
        // What the login item starts: the trial's stand-in for the engine.
        "run" => service::agent(ctx).await,
        "clocks" => clocks::run(ctx, &parsed).await,
        "socket-trial" => socket::trial(ctx, &parsed).await,
        "socket-connect" => socket::connect(ctx, &parsed).await,
        "top-trial" => top::run(ctx, &parsed).await,
        "cleanup" => cleanup::run(ctx).await,
        "help" | "--help" | "-h" => {
            ctx.say(USAGE);
            exit::OK
        }
        other => {
            ctx.say(format!("Unknown subcommand `{other}`.\n\n{USAGE}"));
            exit::REFUSED
        }
    }
}
