//! Fakes for the tests of the engine and the command line: a Mac with a
//! container engine, clocks that move when told to, a scripted server and a
//! journal that is kept nowhere. Nothing here is built into a release.
#![allow(clippy::unwrap_used)]

pub mod clocks;
pub mod journal;
pub mod mac;
pub mod server;

use std::future::Future;

pub use clocks::FakeClocks;
pub use journal::MemoryJournal;
pub use mac::{Call, FAKE_UUID, FakeMac};
pub use server::{Answer, FakeServer, Request};

/// Runs a test on one thread with time that only moves when everything is waiting.
pub fn run_local<T>(test: impl Future<Output = T>) -> T {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().start_paused(true).build().unwrap();
    tokio::task::LocalSet::new().block_on(&runtime, test)
}

/// Waits, in the test's own time, until `condition` holds. No wall clock is involved:
/// the limit is in virtual milliseconds and is only ever reached by a real failure.
pub async fn until(what: &str, mut condition: impl FnMut() -> bool) {
    // Every millisecond at first, then more coarsely: about ten virtual minutes in all.
    for step in 0..25_000u64 {
        if condition() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(if step < 500 { 1 } else { 25 })).await;
    }
    panic!("never happened: {what}");
}

/// Lets every task that can run do so, without moving time.
pub async fn settle() {
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
}
