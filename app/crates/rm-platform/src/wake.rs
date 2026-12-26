//! Interface 3: Noticing that the machine was asleep, without waiting for a request to
//! time out. A clock that stops during sleep is compared with the wall clock;
//! a timer that fired very late says the same where that is not so. One
//! implementation for every system, on injected clocks. Whether macOS behaves
//! as assumed is not verified (evaluation item E-12).

use std::rc::Rc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use rm_protocol::recovery::{SLEEP_THRESHOLD_MS, WAKE_EVERY_MS};

/// Injected everywhere time is read.
pub trait Clocks {
    /// Milliseconds since 1970 by the wall clock, which runs during sleep.
    fn wall_ms(&self) -> u64;
    /// Milliseconds on a clock that stops while the machine sleeps.
    fn awake_ms(&self) -> u64;
}

pub struct SystemClocks {
    started: Instant,
}

impl SystemClocks {
    pub fn new() -> Self {
        Self { started: Instant::now() }
    }
}

impl Default for SystemClocks {
    fn default() -> Self {
        Self::new()
    }
}

impl Clocks for SystemClocks {
    fn wall_ms(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0)
    }
    fn awake_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
}

/// How long the machine was asleep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Slept {
    pub ms: u64,
}

#[async_trait(?Send)]
pub trait WakeSource {
    /// Resolves each time the machine is found to have slept.
    async fn next_wake(&mut self) -> Slept;
    /// Looks now, between the regular looks: for the moments where an answer must not be acted on across a sleep.
    fn look(&mut self) -> Option<Slept>;
}

pub struct ClockWake {
    clocks: Rc<dyn Clocks>,
    every_ms: u64,
    threshold_ms: u64,
    wall: u64,
    awake: u64,
}

impl ClockWake {
    pub fn new(clocks: Rc<dyn Clocks>) -> Self {
        Self::with(clocks, WAKE_EVERY_MS, SLEEP_THRESHOLD_MS)
    }

    pub fn with(clocks: Rc<dyn Clocks>, every_ms: u64, threshold_ms: u64) -> Self {
        let (wall, awake) = (clocks.wall_ms(), clocks.awake_ms());
        Self { clocks, every_ms, threshold_ms, wall, awake }
    }

    pub fn every_ms(&self) -> u64 {
        self.every_ms
    }
}

#[async_trait(?Send)]
impl WakeSource for ClockWake {
    async fn next_wake(&mut self) -> Slept {
        loop {
            tokio::time::sleep(Duration::from_millis(self.every_ms)).await;
            if let Some(slept) = self.look() {
                return slept;
            }
        }
    }

    fn look(&mut self) -> Option<Slept> {
        let (now_wall, now_awake) = (self.clocks.wall_ms(), self.clocks.awake_ms());
        let passed = now_wall as i64 - self.wall as i64;
        let ran = now_awake as i64 - self.awake as i64;
        (self.wall, self.awake) = (now_wall, now_awake);
        let threshold = self.threshold_ms as i64;
        if passed - ran > threshold {
            return Some(Slept { ms: (passed - ran) as u64 });
        }
        // Where the second clock runs during sleep too: the look itself came very late.
        let late = passed - self.every_ms as i64;
        (late > threshold).then_some(Slept { ms: late as u64 })
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    #[derive(Default)]
    struct Fake {
        wall: Cell<u64>,
        awake: Cell<u64>,
    }
    impl Clocks for Fake {
        fn wall_ms(&self) -> u64 {
            self.wall.get()
        }
        fn awake_ms(&self) -> u64 {
            self.awake.get()
        }
    }
    impl Fake {
        fn elapse(&self, ms: u64) {
            self.wall.set(self.wall.get() + ms);
            self.awake.set(self.awake.get() + ms);
        }
        fn sleep(&self, ms: u64) {
            self.wall.set(self.wall.get() + ms);
        }
    }

    fn detector() -> (Rc<Fake>, ClockWake) {
        let clocks = Rc::new(Fake { wall: Cell::new(1_700_000_000_000), awake: Cell::new(0) });
        (clocks.clone(), ClockWake::new(clocks))
    }

    // inventory: B-136
    #[test]
    fn says_nothing_while_both_clocks_run_together() {
        let (clocks, mut wake) = detector();
        for _ in 0..10 {
            clocks.elapse(5_000);
            assert_eq!(wake.look(), None);
        }
    }

    // inventory: B-136
    #[test]
    fn a_wall_clock_that_ran_alone_is_a_sleep_of_that_length() {
        let (clocks, mut wake) = detector();
        clocks.elapse(5_000);
        clocks.sleep(600_000);
        assert_eq!(wake.look(), Some(Slept { ms: 600_000 }));
        // Said once.
        clocks.elapse(5_000);
        assert_eq!(wake.look(), None);
    }

    // inventory: B-136
    #[test]
    fn thirty_seconds_or_less_is_not_a_sleep() {
        let (clocks, mut wake) = detector();
        clocks.sleep(30_000);
        assert_eq!(wake.look(), None);
        clocks.sleep(30_001);
        assert_eq!(wake.look(), Some(Slept { ms: 30_001 }));
    }

    // inventory: B-136
    #[test]
    fn a_look_that_came_very_late_says_the_same_where_both_clocks_ran() {
        let (clocks, mut wake) = detector();
        clocks.elapse(100_000);
        assert_eq!(wake.look(), Some(Slept { ms: 95_000 }));
        clocks.elapse(35_000);
        assert_eq!(wake.look(), None);
    }

    // inventory: B-136
    #[tokio::test(start_paused = true)]
    async fn the_source_resolves_when_a_regular_look_finds_a_sleep() {
        let (clocks, mut wake) = detector();
        let moved = clocks.clone();
        let sleeper = async move {
            tokio::time::sleep(Duration::from_millis(12_000)).await;
            moved.sleep(120_000);
        };
        let (slept, ()) = tokio::join!(wake.next_wake(), sleeper);
        assert_eq!(slept, Slept { ms: 120_000 });
    }
}
