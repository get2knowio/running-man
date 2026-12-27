//! Timings of recovery (`shared/recovery.ts`).

pub const RECONNECT_FIRST_MS: u64 = 1_000;
pub const RECONNECT_MAX_MS: u64 = 30_000;
pub const RECONNECT_JITTER: f64 = 0.2;
/// How often the engine looks at its clocks, and how much lost time means it was asleep.
pub const WAKE_EVERY_MS: u64 = 5_000;
pub const SLEEP_THRESHOLD_MS: u64 = 30_000;

/// 1 s doubling to 30 s, ±20 %, never outside those bounds. `random` is in `[0, 1)`.
pub fn reconnect_delay(failures: u32, random: f64) -> u64 {
    let (first, max) = (RECONNECT_FIRST_MS as f64, RECONNECT_MAX_MS as f64);
    let exponent = failures.max(1).saturating_sub(1).min(20);
    let base = (first * 2f64.powi(exponent as i32)).min(max);
    let jittered = base * (1.0 + (random * 2.0 - 1.0) * RECONNECT_JITTER);
    // Math.round: halves go up.
    (max.min(first.max(jittered)) + 0.5).floor() as u64
}

/// The delays of one outage: forever, never in a tight loop.
#[derive(Debug, Default)]
pub struct Backoff {
    failures: u32,
}

impl Backoff {
    pub fn next(&mut self, random: f64) -> u64 {
        self.failures = self.failures.saturating_add(1);
        reconnect_delay(self.failures, random)
    }

    pub fn reset(&mut self) {
        self.failures = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // inventory: B-132
    #[test]
    fn grows_to_the_ceiling_and_starts_over_after_a_success() {
        let mut backoff = Backoff::default();
        let delays: Vec<u64> = (0..7).map(|_| backoff.next(0.5)).collect();
        assert_eq!(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
        backoff.reset();
        assert_eq!(backoff.next(0.5), 1000);
    }

    #[test]
    fn stays_within_the_jitter_and_the_bounds() {
        let mut backoff = Backoff::default();
        assert_eq!(backoff.next(0.0), 1000);
        assert_eq!(backoff.next(0.0), 1600);
        assert_eq!(backoff.next(0.999_999), 4800);
        for _ in 0..40 {
            assert!((24_000..=30_000).contains(&Backoff { failures: 30 }.next(0.0)));
        }
    }
}
