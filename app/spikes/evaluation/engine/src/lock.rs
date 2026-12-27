//! E-10: old and new exclude each other.
//!
//! The lock is the product's (`rm_platform::fs::RunLock`): an exclusive SQLite
//! transaction on `~/.config/running-man/run.lock`, the one the 0.4.0 worker
//! takes. Trying it changes nothing for whoever holds it.

use std::path::PathBuf;

use rm_platform::fs::{RunLock, private_dir, write_private};
use rm_platform::state_directory;

use crate::args::Parsed;
use crate::{Ctx, exit};

/// A pairing that names no machine and no server: enough for the 0.4.0 worker to get as far as the lock.
pub const FAKE_PAIRING: &str =
    "{\n  \"url\": \"https://evaluation.invalid\",\n  \"hostId\": \"host_evaluation_not_a_machine\",\n  \"tokenStore\": \"keychain\"\n}\n";

pub async fn run(ctx: &Ctx, parsed: &Parsed) -> i32 {
    let elsewhere = parsed.value("--home").map(PathBuf::from);
    let home = elsewhere.clone().unwrap_or_else(|| ctx.home.clone());
    let directory = state_directory(&home);
    let path = directory.join("run.lock");

    if parsed.has("--fake-pairing") {
        let Some(other) = &elsewhere else {
            ctx.say("--fake-pairing is only for a scratch directory given with --home: the real pairing is never written.");
            return exit::REFUSED;
        };
        if *other == ctx.home {
            ctx.say("--home names the real home directory. Give a scratch directory.");
            return exit::REFUSED;
        }
        let pairing = directory.join("worker.json");
        if pairing.exists() {
            ctx.say(format!("{} is already there and is left as it is.", pairing.display()));
        } else if let Err(error) = private_dir(&directory).and_then(|()| write_private(&pairing, FAKE_PAIRING.as_bytes())) {
            ctx.say(format!("Could not write {}: {error}", pairing.display()));
            return exit::ERROR;
        } else {
            ctx.say(format!("Wrote a pairing that names no real machine: {}", pairing.display()));
        }
    }

    ctx.say(format!("E-10 lock — {}", path.display()));
    let lock = match RunLock::acquire(&directory) {
        Ok(lock) => lock,
        Err(problem) => {
            ctx.say(format!("RESULT: could not try the lock: {problem}"));
            return exit::ERROR;
        }
    };
    let Some(lock) = lock else {
        ctx.say("RESULT: refused — another process holds the lock. Nothing was changed for it.");
        return exit::OK;
    };
    if !parsed.has("--hold") {
        drop(lock);
        ctx.say("RESULT: acquired — nobody else held the lock. It has been released again.");
        return exit::OK;
    }
    ctx.say(format!("RESULT: acquired — held by pid {} until this program is stopped (Ctrl-C) or killed.", ctx.pid));
    ctx.stop.cancelled().await;
    drop(lock);
    ctx.say("Released.");
    exit::OK
}
