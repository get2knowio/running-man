//! The few things the evaluation asks the system itself, rather than a program
//! that ships with it: what this process and its children have cost, the two
//! system clocks since start-up, and — for the record only — a read of the
//! Keychain that does not go through `/usr/bin/security`.
//!
//! Everything specific to one system is in `macos.rs`, `unix.rs` or `other.rs`.

use rm_protocol::secret::HostToken;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(target_os = "macos"))]
mod other;
#[cfg(unix)]
mod unix;

/// What a process, or all the children it has waited for, has used so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Usage {
    /// Processor time, user and system together, in microseconds.
    pub cpu_us: u64,
    /// The largest resident size, in KiB.
    pub max_rss_kib: u64,
    /// Times it gave up the processor by itself: roughly, times it woke and went back to waiting.
    pub voluntary_switches: u64,
    /// Times the system took the processor away from it.
    pub involuntary_switches: u64,
}

impl Usage {
    pub fn since(&self, earlier: &Usage) -> Usage {
        Usage {
            cpu_us: self.cpu_us.saturating_sub(earlier.cpu_us),
            max_rss_kib: self.max_rss_kib,
            voluntary_switches: self.voluntary_switches.saturating_sub(earlier.voluntary_switches),
            involuntary_switches: self.involuntary_switches.saturating_sub(earlier.involuntary_switches),
        }
    }
}

/// The two system clocks, read at the same moment, in milliseconds since start-up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BootClocks {
    /// `CLOCK_MONOTONIC`: documented to go on counting while the Mac sleeps.
    pub counting_through_sleep_ms: u64,
    /// `CLOCK_UPTIME_RAW`: documented not to count while the Mac sleeps.
    pub awake_only_ms: u64,
}

/// This process. `None` where the system has no such figure.
pub fn own_usage() -> Option<Usage> {
    #[cfg(unix)]
    return unix::usage(false);
    #[cfg(not(unix))]
    return None;
}

/// Every child this process has waited for.
pub fn children_usage() -> Option<Usage> {
    #[cfg(unix)]
    return unix::usage(true);
    #[cfg(not(unix))]
    return None;
}

/// `None` anywhere but macOS: the pair of clocks is Apple's.
pub fn boot_clocks() -> Option<BootClocks> {
    #[cfg(target_os = "macos")]
    return macos::boot_clocks();
    #[cfg(not(target_os = "macos"))]
    return other::boot_clocks();
}

/// Reads a generic password through the Security framework: the way the design does *not* use.
/// This may make macOS ask a question on screen. `Err` holds what the system said, never a secret.
pub fn direct_keychain_read(service: &str, account: &str) -> Result<HostToken, String> {
    #[cfg(target_os = "macos")]
    return macos::direct_keychain_read(service, account);
    #[cfg(not(target_os = "macos"))]
    return other::direct_keychain_read(service, account);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usage_is_reported_as_a_difference() {
        let before = Usage { cpu_us: 100, max_rss_kib: 10, voluntary_switches: 5, involuntary_switches: 1 };
        let after = Usage { cpu_us: 350, max_rss_kib: 12, voluntary_switches: 9, involuntary_switches: 1 };
        assert_eq!(after.since(&before), Usage { cpu_us: 250, max_rss_kib: 12, voluntary_switches: 4, involuntary_switches: 0 });
        // A counter that went backwards is nothing, not a huge number.
        assert_eq!(before.since(&after).cpu_us, 0);
    }

    #[cfg(unix)]
    #[test]
    fn this_process_has_used_something_and_the_figure_never_falls() {
        let first = own_usage().expect("getrusage");
        let mut spun = 0u64;
        for round in 0..2_000_000u64 {
            spun = spun.wrapping_mul(31).wrapping_add(round);
        }
        std::hint::black_box(spun);
        let second = own_usage().expect("getrusage");
        assert!(second.cpu_us >= first.cpu_us);
        assert!(second.max_rss_kib > 0);
        assert!(children_usage().is_some());
    }
}
