//! macOS and Linux: `getrusage`.

use crate::Usage;

fn micros(time: libc::timeval) -> u64 {
    (time.tv_sec.max(0) as u64) * 1_000_000 + time.tv_usec.max(0) as u64
}

/// macOS reports the resident size in bytes, Linux in KiB.
fn kib(max_rss: u64) -> u64 {
    if cfg!(target_os = "macos") { max_rss / 1024 } else { max_rss }
}

pub fn usage(children: bool) -> Option<Usage> {
    let who = if children { libc::RUSAGE_CHILDREN } else { libc::RUSAGE_SELF };
    let mut raw = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: `raw` is a valid place for one `rusage`, and is only read after the call says it filled it.
    let raw = unsafe {
        if libc::getrusage(who, raw.as_mut_ptr()) != 0 {
            return None;
        }
        raw.assume_init()
    };
    Some(Usage {
        cpu_us: micros(raw.ru_utime) + micros(raw.ru_stime),
        max_rss_kib: kib(raw.ru_maxrss.max(0) as u64),
        voluntary_switches: raw.ru_nvcsw.max(0) as u64,
        involuntary_switches: raw.ru_nivcsw.max(0) as u64,
    })
}
