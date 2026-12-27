//! macOS only. Type-checked from Linux; first compiled and run on a Mac by CI
//! and by the evaluation itself.

use rm_protocol::secret::HostToken;

use crate::BootClocks;

fn clock_ms(clock: libc::clockid_t) -> Option<u64> {
    let mut time = std::mem::MaybeUninit::<libc::timespec>::zeroed();
    // SAFETY: `time` is a valid place for one `timespec`, and is only read after the call says it filled it.
    let time = unsafe {
        if libc::clock_gettime(clock, time.as_mut_ptr()) != 0 {
            return None;
        }
        time.assume_init()
    };
    Some((time.tv_sec.max(0) as u64) * 1000 + (time.tv_nsec.max(0) as u64) / 1_000_000)
}

pub fn boot_clocks() -> Option<BootClocks> {
    Some(BootClocks { counting_through_sleep_ms: clock_ms(libc::CLOCK_MONOTONIC)?, awake_only_ms: clock_ms(libc::CLOCK_UPTIME_RAW)? })
}

pub fn direct_keychain_read(service: &str, account: &str) -> Result<HostToken, String> {
    match security_framework::passwords::get_generic_password(service, account) {
        Ok(bytes) => Ok(HostToken::new(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) => Err(format!("OSStatus {}: {error}", error.code())),
    }
}
