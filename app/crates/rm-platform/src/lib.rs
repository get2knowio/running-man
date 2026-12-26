//! Everything specific to one operating system, behind small interfaces
//! (specs/007-worker-menu-bar-app/contracts/platform-interface.md).
//!
//! The rule: `cfg(target_os)`, `cfg(unix)`, `cfg(windows)` appear only under
//! `src/macos/`, `src/windows/` and `src/other/`. The engine and the command
//! line are given these interfaces at start-up and never ask which system
//! they run on.

use std::path::{Path, PathBuf};
use std::rc::Rc;

use async_trait::async_trait;
use rm_protocol::secret::HostToken;

pub mod exec;
pub mod fs;
pub mod macos;
pub mod other;
pub mod tray;
pub mod wake;
pub mod windows;

pub use exec::{CommandResult, CommandRunner, RunOptions};
pub use wake::{ClockWake, Clocks, Slept, SystemClocks, WakeSource};

/// A sentence for the person at the machine. Never holds a secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlatformError(pub String);

impl std::fmt::Display for PlatformError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for PlatformError {}

pub use PlatformError as CredentialError;
pub use PlatformError as LoginError;

/// 1. Where the machine's credential is kept.
#[async_trait(?Send)]
pub trait CredentialStore {
    /// Proves the store can keep a secret, without keeping one.
    async fn probe(&self) -> Result<(), CredentialError>;
    async fn write(&self, account: &str, secret: &HostToken) -> Result<(), CredentialError>;
    async fn read(&self, account: &str) -> Result<Option<HostToken>, CredentialError>;
    async fn delete(&self, account: &str) -> Result<(), CredentialError>;
    /// "the login Keychain", …: for what the command line prints.
    fn describe(&self) -> &'static str;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Which {
    Engine,
    Interface,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceState {
    NotInstalled,
    NotLoaded,
    Loaded,
    Running,
}

impl ServiceState {
    /// As `service status` has always said it.
    pub fn in_words(self) -> &'static str {
        match self {
            Self::NotInstalled => "not installed",
            Self::NotLoaded => "not loaded",
            Self::Loaded => "loaded",
            Self::Running => "running",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotInstalled => "not_installed",
            Self::NotLoaded => "not_loaded",
            Self::Loaded => "loaded",
            Self::Running => "running",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stopped {
    Ended,
    /// It was asked to and has not ended within the time launchd allows it.
    StillStopping,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginSpec {
    pub which: Which,
    /// The program to start at login, by absolute path.
    pub program: PathBuf,
    /// Where the container engine's client is, so the service finds it too.
    pub engine_dir: PathBuf,
}

/// 2. Start at login.
#[async_trait(?Send)]
pub trait LoginItem {
    fn installed(&self, which: Which) -> bool;
    async fn install(&self, spec: &LoginSpec) -> Result<(), LoginError>;
    async fn uninstall(&self, which: Which) -> Result<(), LoginError>;
    async fn start(&self, which: Which) -> Result<(), LoginError>;
    /// Asks it to stop and waits until it has.
    async fn stop(&self, which: Which) -> Result<Stopped, LoginError>;
    async fn state(&self, which: Which) -> Result<ServiceState, LoginError>;
    /// The program an installed item points at, if any.
    async fn installed_program(&self, which: Which) -> Result<Option<PathBuf>, LoginError>;
    /// Why this program's location cannot be used, if it cannot.
    fn unstable_location(&self, program: &Path) -> Option<String>;
    /// Where the service writes its log, when it has one.
    fn log_path(&self) -> Option<PathBuf>;
}

/// Interface 5: finding the container engine's client. What the engine *is* is never
/// discovered here: that is measured by the checks and decided by the server.
pub trait EngineLocator {
    /// The directory holding the client, from the caller's `PATH`; absolute directories only.
    fn locate(&self, path_env: &str) -> Option<PathBuf>;
    /// The `PATH` a login service should run with.
    fn service_path(&self, engine_dir: &Path) -> String;
}

/// What a program is given at start-up instead of asking which system it runs on.
#[derive(Clone)]
pub struct Platform {
    pub credentials: Rc<dyn CredentialStore>,
    pub login: Rc<dyn LoginItem>,
    pub locator: Rc<dyn EngineLocator>,
    /// `None` where jobs can be run; otherwise the sentence `run` and `pair` refuse with.
    pub jobs_unsupported: Option<&'static str>,
}

/// Where the per-user files are: the same on every system the old worker ran on.
pub fn state_directory(home: &Path) -> PathBuf {
    home.join(".config").join("running-man")
}
