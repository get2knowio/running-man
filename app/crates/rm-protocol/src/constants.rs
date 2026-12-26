//! Names, limits and timings. Each is asserted equal to `protocol/constants.json`,
//! which is generated from the TypeScript modules (tests/constants.rs).

pub const WORKER_VERSION_HEADER: &str = "X-Running-Man-Worker";
pub const MAX_WORKER_BODY_BYTES: usize = 16 * 1024;
pub const MAX_RECONCILE_BODY_BYTES: usize = 64 * 1024;
pub const MAX_INVENTORY: usize = 32;
pub const MAX_RECONCILE_ITEMS: usize = 64;
pub const MAX_RECONCILE_JOURNAL_BYTES: usize = 24 * 1024;
pub const MAX_JOURNAL: usize = 200;

pub const PLATFORM: &str = "linux/arm64";
pub const RUNNER_LABEL_KEY: &str = "running-man.runner";
/// Which pairing made it, so that the machine can tell its current containers from older ones.
pub const HOST_LABEL_KEY: &str = "running-man.host";
/// Marks the throw-away containers and networks of the isolation probe. Never the runner mark.
pub const PROBE_LABEL_KEY: &str = "running-man.probe";
/// The environment variable the Actions runner reads its just-in-time configuration from.
pub const JIT_CONFIG_ENV: &str = "ACTIONS_RUNNER_INPUT_JITCONFIG";
pub const RUNNER_ENTRY_SCRIPT: &str = "/home/runner/run.sh";
/// A port nothing listens on: an answer of any kind shows that the peer was reached.
pub const PROBE_PORT: u16 = 9;
pub const PROBE_CONNECT_SECONDS: u32 = 3;
/// The peer ends by itself, should the engine be stopped before it removes it.
pub const PROBE_PEER_SECONDS: u32 = 60;
/// Probe leftovers older than this belong to a probe that was cut short.
pub const PROBE_STALE_MS: u64 = 5 * 60 * 1000;

pub const ENGINE_EVERY_MS: u64 = 30_000;
pub const IMAGE_EVERY_MS: u64 = 60_000;
/// An outage this long is reconciled after, even if the server does not ask.
pub const OUTAGE_RECONCILE_MS: u64 = 60_000;
/// After these an outcome waits in the journal for the next contact.
pub const REPORT_ATTEMPTS: u32 = 4;
/// In units of the delay: before asking again about a kept container that could not be waited for.
pub const REWAIT_UNITS: u64 = 5;
/// In units of the delay: how long the end of a container that is no longer listed may take to be known.
pub const EXIT_KNOWN_UNITS: u64 = 5;
/// Longer than the server holds a poll.
pub const REQUEST_TIMEOUT_MS: u64 = 45_000;
/// Only the end of a command's output is ever needed.
pub const MAX_OUTPUT_BYTES: usize = 64 * 1024;

pub const KEYCHAIN_SERVICE: &str = "io.get2know.running-man.worker";
pub const SERVICE_LABEL: &str = "io.get2know.running-man.worker";
/// Set in the login item, so that `run` knows who started it.
pub const SERVICE_ENV: &str = "RUNNING_MAN_SERVICE";
pub const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
/// How long launchd lets the engine remove its runners and report before it kills it.
pub const SERVICE_EXIT_TIMEOUT_S: u64 = 60;
pub const SERVICE_STATE_EVERY_MS: u64 = 500;

pub const RECONCILE_CAUSES: [&str; 6] = ["start", "wake", "contact_restored", "engine_restored", "engine_stopped", "server_requested"];
