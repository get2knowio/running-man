//! E-10: trying the worker's lock, holding it, and the scratch pairing.
#![allow(clippy::unwrap_used)]

mod common;

use common::Mac;
use eval_engine::lock::FAKE_PAIRING;
use rm_platform::fs::RunLock;
use rm_testing::{run_local, settle};

#[test]
fn a_held_lock_is_reported_as_refused_and_a_free_one_is_taken_and_given_back() {
    run_local(async {
        let mac = Mac::paired("lock");
        let directory = mac.home.join(".config/running-man");
        let held = RunLock::acquire(&directory).unwrap().unwrap();
        assert_eq!(mac.run("lock").await, 0);
        assert!(mac.take_output().contains("RESULT: refused — another process holds the lock."));
        drop(held);
        assert_eq!(mac.run("lock").await, 0);
        assert!(mac.take_output().contains("RESULT: acquired — nobody else held the lock. It has been released again."));
        // Given back: the next taker gets it.
        assert!(RunLock::acquire(&directory).unwrap().is_some());
        assert!(mac.commands.borrow().is_empty(), "no command is run");
    });
}

#[test]
fn hold_keeps_the_lock_until_the_program_is_asked_to_stop() {
    run_local(async {
        let mac = Mac::paired("hold");
        let directory = mac.home.join(".config/running-man");
        let holder = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move { mac.run("lock --hold").await })
        };
        settle().await;
        assert!(mac.output().contains("RESULT: acquired — held by pid 4242"));
        assert!(RunLock::acquire(&directory).unwrap().is_none(), "held");
        mac.stop.cancel();
        assert_eq!(holder.await.unwrap(), 0);
        assert!(mac.output().ends_with("Released."));
        assert!(RunLock::acquire(&directory).unwrap().is_some());
    });
}

#[test]
fn the_scratch_pairing_is_only_written_away_from_the_real_home_and_never_over_a_file() {
    run_local(async {
        let mac = Mac::paired("scratch");
        let real = std::fs::read_to_string(mac.home.join(".config/running-man/worker.json")).unwrap();
        assert_eq!(mac.run("lock --fake-pairing").await, 2);
        assert_eq!(mac.run(&format!("lock --fake-pairing --home {}", mac.home.display())).await, 2);
        assert_eq!(std::fs::read_to_string(mac.home.join(".config/running-man/worker.json")).unwrap(), real);

        let scratch = common::temporary("scratch-home");
        assert_eq!(mac.run(&format!("lock --fake-pairing --home {}", scratch.display())).await, 0);
        let pairing = scratch.join(".config/running-man/worker.json");
        assert_eq!(std::fs::read_to_string(&pairing).unwrap(), FAKE_PAIRING);
        // It names no server that exists and no machine: the old worker can do nothing with it but reach the lock.
        let parsed: serde_json::Value = serde_json::from_str(FAKE_PAIRING).unwrap();
        assert_eq!(parsed["url"], "https://evaluation.invalid");
        assert_eq!(parsed["tokenStore"], "keychain");
        assert!(parsed.get("token").is_none());
        std::fs::write(&pairing, "kept").unwrap();
        assert_eq!(mac.run(&format!("lock --fake-pairing --home {}", scratch.display())).await, 0);
        assert_eq!(std::fs::read_to_string(&pairing).unwrap(), "kept");
    });
}
