//! E-12: the clocks across a sleep.
//!
//! Prints the wall clock and the awake clock side by side and applies the
//! product's own comparison (`rm_platform::ClockWake`: 30 s apart is a sleep).
//! Reads two clocks and nothing else.
//!
//! `--since-boot` is a reading that needs no sleep now: the system's clock
//! that counts through sleep against the one that does not. Their difference
//! is the time this Mac has slept since it started, if the two behave as
//! documented.

use std::time::Duration;

use rm_platform::{ClockWake, RunOptions, WakeSource, argv};
use rm_protocol::recovery::{SLEEP_THRESHOLD_MS, WAKE_EVERY_MS};

use crate::args::Parsed;
use crate::report::{seconds, utc};
use crate::{Ctx, exit};

async fn since_boot(ctx: &Ctx) -> i32 {
    ctx.say("E-12 clocks --since-boot — the system's two clocks, read once");
    let Some(clocks) = ctx.native.boot_clocks() else {
        ctx.say("RESULT: not measured — these two clocks are macOS's.");
        return exit::REFUSED;
    };
    let apart = clocks.counting_through_sleep_ms.saturating_sub(clocks.awake_only_ms);
    ctx.say(format!("CLOCK_MONOTONIC (documented to count through sleep): {}", seconds(clocks.counting_through_sleep_ms)));
    ctx.say(format!("CLOCK_UPTIME_RAW (documented to stop during sleep; the engine's awake clock): {}", seconds(clocks.awake_only_ms)));
    ctx.say(format!("apart: {}", seconds(apart)));
    let boot = ctx.runner.run(&argv!["sysctl", "-n", "kern.boottime"], RunOptions::default()).await;
    ctx.say(format!("sysctl kern.boottime: {}", if boot.ok() { boot.stdout.trim() } else { "(not available)" }));
    ctx.say(format!("now: {}", utc(ctx.clocks.wall_ms())));
    ctx.say("RESULT: `apart` is how long this Mac has slept since it started, if the clocks behave as documented.");
    ctx.say("Compare it with the sleeps `pmset -g log` lists since that start. Zero means only that it has not slept since.");
    exit::OK
}

pub async fn run(ctx: &Ctx, parsed: &Parsed) -> i32 {
    if parsed.has("--since-boot") {
        return since_boot(ctx).await;
    }
    let (every_s, limit_s) = match (parsed.number("--every", WAKE_EVERY_MS / 1000, 1), parsed.number("--seconds", 0, 0)) {
        (Ok(every), Ok(limit)) => (every, limit),
        (Err(problem), _) | (_, Err(problem)) => {
            ctx.say(problem);
            return exit::REFUSED;
        }
    };
    let every_ms = every_s * 1000;
    ctx.say(format!(
        "E-12 clocks — every {every_s} s; a difference above {} s between the two is reported as a sleep",
        SLEEP_THRESHOLD_MS / 1000
    ));
    ctx.say("Put the Mac to sleep for about two minutes, wake it, and read the line that follows. Ctrl-C ends.");
    let mut wake = ClockWake::with(ctx.clocks.clone(), every_ms, SLEEP_THRESHOLD_MS);
    let (first_wall, first_awake) = (ctx.clocks.wall_ms(), ctx.clocks.awake_ms());
    let (mut wall, mut awake) = (first_wall, first_awake);
    let mut sleeps = 0;
    loop {
        tokio::select! {
            () = tokio::time::sleep(Duration::from_millis(every_ms)) => {}
            () = ctx.stop.cancelled() => break,
        }
        let (now_wall, now_awake) = (ctx.clocks.wall_ms(), ctx.clocks.awake_ms());
        let (passed, ran) = (now_wall.saturating_sub(wall), now_awake.saturating_sub(awake));
        (wall, awake) = (now_wall, now_awake);
        ctx.say(format!("{}  wall +{passed} ms  awake +{ran} ms  apart {} ms", utc(now_wall), passed as i64 - ran as i64));
        if let Some(slept) = wake.look() {
            sleeps += 1;
            ctx.say(format!(
                "SLEPT: the comparison reports a sleep of about {} (the wall clock ran {} while the awake clock ran {}), noticed at {}",
                seconds(slept.ms),
                seconds(passed),
                seconds(ran),
                utc(now_wall)
            ));
        }
        if limit_s > 0 && now_awake.saturating_sub(first_awake) >= limit_s * 1000 {
            break;
        }
    }
    let (total_wall, total_awake) = (wall.saturating_sub(first_wall), awake.saturating_sub(first_awake));
    ctx.say(format!(
        "RESULT: over {} by the wall clock the awake clock ran {}; sleeps reported: {sleeps}.",
        seconds(total_wall),
        seconds(total_awake)
    ));
    if sleeps == 0 {
        ctx.say("No sleep was reported. Without a sleep in this run that shows only that the two clocks keep step while awake.");
    }
    exit::OK
}
