//! Everything the server and the engine must agree on, with no I/O.
//!
//! Each function here is a port of a TypeScript function of the server or of
//! the 0.4.0 worker, and is held to it by the vectors under `protocol/` at the
//! repository root (specs/007-worker-menu-bar-app/contracts/protocol-fixtures.md).

pub mod capacity;
pub mod constants;
pub mod docker;
pub mod isolation;
pub mod labels;
pub mod pairing;
pub mod recovery;
pub mod scrub;
pub mod secret;
pub mod snapshot;
pub mod text;
pub mod verification;
pub mod wire;

/// The version of this build; equal to `package.json` (tests on both sides).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
