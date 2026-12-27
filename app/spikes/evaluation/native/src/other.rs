//! Everywhere but macOS: the answers that say so.

use rm_protocol::secret::HostToken;

use crate::BootClocks;

pub fn boot_clocks() -> Option<BootClocks> {
    None
}

pub fn direct_keychain_read(_service: &str, _account: &str) -> Result<HostToken, String> {
    Err("only macOS has a Keychain to read".into())
}
