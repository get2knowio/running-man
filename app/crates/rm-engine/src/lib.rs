//! Everything the worker's loop does, with every outside thing injected: the
//! command runner, the clocks, the HTTP transport, the credential store. The
//! modules mirror the 0.4.0 worker's files, whose behaviour they carry over
//! (specs/007-worker-menu-bar-app/behaviour-inventory.md).

pub mod cleanup;
pub mod client;
pub mod credential;
pub mod docker;
pub mod exec;
pub mod facts;
pub mod ipc;
pub mod isolation;
pub mod journal;
pub mod launch;
pub mod limits;
pub mod log;
pub mod preflight;
pub mod reconcile;
pub mod run;
pub mod snapshot;
pub mod state;
pub mod transport;

pub use rm_platform::exec::{CommandResult, CommandRunner, RunOptions};

/// A log sink. Every sink the engine is given scrubs what passes through it.
pub type Log = std::rc::Rc<dyn Fn(&str)>;
