use std::cell::Cell;

use rm_platform::Clocks;
use tokio::time::Instant;

/// The test's clocks: both follow the runtime's (paused) time; `sleep` moves the wall clock alone.
pub struct FakeClocks {
    started: Instant,
    slept: Cell<u64>,
}

impl FakeClocks {
    pub fn new() -> Self {
        Self { started: Instant::now(), slept: Cell::new(0) }
    }

    /// Time passes while the Mac is asleep: the wall clock moves and the other does not.
    pub fn sleep(&self, ms: u64) {
        self.slept.set(self.slept.get() + ms);
    }
}

impl Default for FakeClocks {
    fn default() -> Self {
        Self::new()
    }
}

impl Clocks for FakeClocks {
    fn wall_ms(&self) -> u64 {
        1_700_000_000_000 + self.awake_ms() + self.slept.get()
    }
    fn awake_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
}
