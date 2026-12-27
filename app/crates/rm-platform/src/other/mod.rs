//! Where the operating systems part. Everything else in the workspace is the
//! same code on each; the conditions live here and nowhere else
//! (contracts/platform-interface.md, "The rule").

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::*;

#[cfg(windows)]
pub use crate::windows::*;

use std::rc::Rc;

use crate::exec::CommandRunner;
use crate::{CredentialError, CredentialStore, LoginError, LoginItem, LoginSpec, Platform, ServiceState, Stopped, Which};
use async_trait::async_trait;
use rm_protocol::secret::HostToken;
use std::path::{Path, PathBuf};

/// The interfaces of the system this program was built for.
pub fn native(runner: Rc<dyn CommandRunner>, home: &Path) -> Platform {
    #[cfg(target_os = "macos")]
    {
        Platform {
            credentials: Rc::new(crate::macos::Keychain::new(runner.clone())),
            login: Rc::new(crate::macos::LaunchAgent::new(runner, home.to_path_buf())),
            locator: Rc::new(crate::macos::PathLocator),
            jobs_unsupported: None,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (runner, home);
        Platform {
            credentials: Rc::new(NoCredentialStore),
            login: Rc::new(NoLoginItem),
            locator: Rc::new(crate::macos::PathLocator),
            #[cfg(windows)]
            jobs_unsupported: Some("Running jobs on Windows is not supported in this release."),
            #[cfg(not(windows))]
            jobs_unsupported: None,
        }
    }
}

/// Linux, for tests and the end-to-end suite: `--token-store file` only.
pub struct NoCredentialStore;

const NO_STORE: &str = "This system has no credential store the worker can use.";

#[async_trait(?Send)]
impl CredentialStore for NoCredentialStore {
    async fn probe(&self) -> Result<(), CredentialError> {
        Err(CredentialError(NO_STORE.into()))
    }
    async fn write(&self, _account: &str, _secret: &HostToken) -> Result<(), CredentialError> {
        Err(CredentialError(NO_STORE.into()))
    }
    async fn read(&self, _account: &str) -> Result<Option<HostToken>, CredentialError> {
        Ok(None)
    }
    async fn delete(&self, _account: &str) -> Result<(), CredentialError> {
        Ok(())
    }
    fn describe(&self) -> &'static str {
        "no credential store"
    }
}

pub struct NoLoginItem;

const NO_LOGIN: &str = "Starting at login is not supported on this system.";

#[async_trait(?Send)]
impl LoginItem for NoLoginItem {
    fn installed(&self, _which: Which) -> bool {
        false
    }
    async fn install(&self, _spec: &LoginSpec) -> Result<(), LoginError> {
        Err(LoginError(NO_LOGIN.into()))
    }
    async fn uninstall(&self, _which: Which) -> Result<(), LoginError> {
        Ok(())
    }
    async fn start(&self, _which: Which) -> Result<(), LoginError> {
        Err(LoginError(NO_LOGIN.into()))
    }
    async fn stop(&self, _which: Which) -> Result<Stopped, LoginError> {
        Err(LoginError(NO_LOGIN.into()))
    }
    async fn state(&self, _which: Which) -> Result<ServiceState, LoginError> {
        Ok(ServiceState::NotInstalled)
    }
    async fn installed_program(&self, _which: Which) -> Result<Option<PathBuf>, LoginError> {
        Ok(None)
    }
    fn unstable_location(&self, _program: &Path) -> Option<String> {
        None
    }
    fn log_path(&self) -> Option<PathBuf> {
        None
    }
}
