//! macOS, through the programs that ship with it: `/usr/bin/security`,
//! `/bin/launchctl`, `/usr/bin/id`, exactly as the 0.4.0 worker called them.
//! These only build argument lists and read answers, so they compile and are
//! tested on every system; none of it has been observed on a Mac
//! (evaluation items E-09 and E-11).

mod keychain;
mod service;

pub use keychain::Keychain;
pub use service::{LaunchAgent, PathLocator, STILL_STOPPING, plist};

/// By full path: whatever else carries these names on the `PATH` must not be handed the credential.
pub const SECURITY: &str = "/usr/bin/security";
pub const LAUNCHCTL: &str = "/bin/launchctl";
pub const ID: &str = "/usr/bin/id";
