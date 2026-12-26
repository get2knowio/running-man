//! E-11: the trial under the worker's label, and above all the way back.
#![allow(clippy::unwrap_used)]

mod common;

use std::path::Path;

use common::{HOST, Mac, OLD_WORKER, SERVICE};
use eval_engine::service::TRIAL_CONTAINER;
use rm_platform::fs::RunLock;
use rm_testing::{run_local, settle, until};

fn untouched(mac: &Mac) {
    assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), mac.old_plist());
    assert!(mac.fake.launchd_loaded.get() && mac.fake.launchd_running.get());
    assert_eq!(mac.ran("/bin/launchctl bootout"), 0);
    assert_eq!(mac.ran("/bin/launchctl bootstrap"), 0);
    assert!(!mac.home.join(".running-man-evaluation/service-backup.plist").exists());
}

#[test]
fn without_the_explicit_switch_it_only_says_what_it_would_do() {
    run_local(async {
        let mac = Mac::paired("plan");
        mac.fake.place("rm-one", "rnr_one", Some(HOST), None);
        mac.fake.place("rm-two", "rnr_two", Some(HOST), None);
        assert_eq!(mac.run("service-trial").await, 0);
        let said = mac.output();
        assert!(said.contains(&format!("the worker's login item starts: {OLD_WORKER}")), "{said}");
        assert!(said.contains("launchd says it is: running"), "{said}");
        assert!(said.contains("runner containers running: 2; showing a job: 0; could not be read: 0"), "{said}");
        assert!(said.contains("PLAN — nothing has been changed."), "{said}");
        assert!(said.contains("removes its 2 idle runner(s)"), "{said}");
        untouched(&mac);
    });
}

#[test]
fn it_refuses_while_a_job_runs_or_cannot_be_ruled_out() {
    run_local(async {
        let busy = Mac::paired("busy");
        busy.fake.place("rm-one", "rnr_one", Some(HOST), None);
        busy.fake.job_running.borrow_mut().insert("rnr_one".into());
        assert_eq!(busy.run("service-trial --stop-the-installed-worker").await, 2);
        assert!(busy.output().contains("showing a job: 1"));
        assert!(busy.output().contains("Stopping the worker would cancel it."));
        untouched(&busy);

        let unreadable = Mac::paired("unreadable-top");
        unreadable.fake.place("rm-one", "rnr_one", Some(HOST), None);
        unreadable.fake.fail("docker top", "Error response from daemon: timeout");
        assert_eq!(unreadable.run("service-trial --stop-the-installed-worker").await, 2);
        assert!(unreadable.output().contains("could not be read: 1"));
        untouched(&unreadable);

        let no_engine = Mac::paired("no-engine");
        no_engine.fake.fail("docker ps", "Cannot connect to the Docker daemon");
        assert_eq!(no_engine.run("service-trial --stop-the-installed-worker").await, 2);
        assert!(no_engine.output().contains("Could not measure whether a job is running"));
        untouched(&no_engine);
    });
}

#[test]
fn it_refuses_where_there_is_no_service_or_no_docker_or_a_bad_image() {
    run_local(async {
        let unpaired = Mac::new("no-service");
        assert_eq!(unpaired.run("service-trial --stop-the-installed-worker").await, 2);
        assert!(unpaired.output().contains("No login service is installed"));
        assert_eq!(unpaired.ran("/bin/launchctl"), 0);

        let mac = Mac::paired("bad-image");
        assert_eq!(mac.run("service-trial --stop-the-installed-worker --image -v/:/host").await, 2);
        untouched(&mac);
        mac.env.borrow_mut().insert("PATH".into(), "/nowhere".into());
        assert_eq!(mac.run("service-trial --stop-the-installed-worker").await, 2);
        assert!(mac.output().contains("`docker` is not in an absolute directory of this PATH"));
        untouched(&mac);
    });
}

#[test]
fn the_trial_stands_in_under_the_same_label_survives_a_kill_and_is_undone_byte_for_byte() {
    run_local(async {
        let mac = Mac::paired("trial");
        mac.fake.place("rm-idle", "rnr_idle", Some(HOST), None);
        let original = mac.old_plist();

        assert_eq!(mac.run("service-trial --stop-the-installed-worker").await, 0);
        let said = mac.take_output();
        assert!(said.contains("RESULT: the worker is stopped and this program is loaded under its label."), "{said}");
        // The worker's file is saved before anything is unloaded.
        let commands = mac.commands.borrow().clone();
        let bootout = commands.iter().position(|line| line == &format!("/bin/launchctl bootout gui/501/{SERVICE}")).unwrap();
        assert!(commands[bootout + 1..].iter().any(|line| line.starts_with("/bin/launchctl bootstrap gui/501 ")));
        let backup = mac.home.join(".running-man-evaluation/service-backup.plist");
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), original);
        // In its place: the same keys, this program.
        let engine_dir = mac.home.join("bin");
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), rm_platform::macos::plist(&mac.exe, &mac.home, &engine_dir));
        assert!(mac.fake.launchd_loaded.get());

        // A second trial, or a clean-up, would lose the saved copy: both refuse.
        assert_eq!(mac.run("service-trial --stop-the-installed-worker").await, 2);
        assert_eq!(mac.run("cleanup").await, 2);
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), original);
        mac.take_output();

        // launchd starts it: it holds the lock and has a container as its child.
        mac.env.borrow_mut().insert("RUNNING_MAN_SERVICE".into(), "1".into());
        let first = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move { mac.run("run").await })
        };
        until("the container is started", || mac.own_names() == [TRIAL_CONTAINER]).await;
        let started = mac.own.borrow()[0].argv.join(" ");
        assert_eq!(
            started,
            format!(
                "docker run --rm --pull never --name {TRIAL_CONTAINER} --label running-man.evaluation=1 --entrypoint sleep ghcr.io/actions/actions-runner:latest 600"
            )
        );
        assert!(RunLock::acquire(&mac.home.join(".config/running-man")).unwrap().is_none(), "the stand-in holds the run lock");

        // kill -9: the process is gone at once, the container is not.
        first.abort();
        let _ = first.await;
        assert_eq!(mac.own_names(), [TRIAL_CONTAINER]);

        // launchd starts it again: it finds the container and starts no second one.
        let second = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move { mac.run("run").await })
        };
        settle().await;
        assert_eq!(mac.ran("docker run"), 1);
        assert_eq!(mac.run("service-trial --status").await, 0);
        let status = mac.take_output();
        assert!(status.contains("that is this evaluation: yes"), "{status}");
        assert!(status.contains("started (start number 1)") && status.contains("started (start number 2)"), "{status}");
        assert!(status.contains("was already running: it outlived the engine that started it"), "{status}");
        assert!(status.contains(&format!("container {TRIAL_CONTAINER}: running")), "{status}");

        // Unloading sends it SIGTERM: it removes its container and ends.
        mac.stop.cancel();
        assert_eq!(second.await.unwrap(), 0);
        assert!(mac.own_names().is_empty());

        assert_eq!(mac.run("service-trial --restore").await, 0);
        let said = mac.take_output();
        assert!(said.contains("the worker's login item is back, byte for byte: yes"), "{said}");
        assert!(said.contains("RESULT: restored. launchd says the worker's login item is: running."), "{said}");
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), original);
        assert!(mac.fake.launchd_loaded.get() && mac.fake.launchd_running.get());
        assert!(!backup.exists());
        // The runner container of the worker was never the evaluation's to touch.
        assert_eq!(mac.fake.container_names(), ["rm-idle"]);
        assert_eq!(mac.ran("docker rm -f c"), 0);

        // Again: nothing to do, nothing changed.
        let before = mac.commands.borrow().len();
        assert_eq!(mac.run("service-trial --restore").await, 0);
        assert!(mac.output().contains("Nothing to do."));
        assert_eq!(mac.commands.borrow().len(), before);
        assert_eq!(mac.run("cleanup").await, 0);
        assert!(!mac.home.join(".running-man-evaluation").exists());
    });
}

#[test]
fn restore_removes_a_container_the_stand_in_left_and_leaves_an_unloaded_service_unloaded() {
    run_local(async {
        let mac = Mac::paired("restore");
        mac.fake.launchd_loaded.set(false);
        mac.fake.launchd_running.set(false);
        assert_eq!(mac.run("service-trial --stop-the-installed-worker").await, 0);
        assert!(mac.fake.launchd_loaded.get());
        mac.env.borrow_mut().insert("RUNNING_MAN_SERVICE".into(), "1".into());
        let stand_in = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move { mac.run("run").await })
        };
        until("the container is started", || mac.own_names() == [TRIAL_CONTAINER]).await;
        // Killed, and not started again before the restore.
        stand_in.abort();
        let _ = stand_in.await;
        mac.take_output();
        assert_eq!(mac.run("service-trial --restore").await, 0);
        let said = mac.output();
        assert!(said.contains(&format!("Removed the container {TRIAL_CONTAINER}.")), "{said}");
        assert!(said.contains("It was not loaded before the trial, so it is left unloaded."), "{said}");
        assert!(mac.own_names().is_empty());
        assert!(!mac.fake.launchd_loaded.get());
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), mac.old_plist());
    });
}

#[test]
fn a_worker_that_is_still_stopping_leaves_the_saved_copy_and_restore_puts_it_back() {
    run_local(async {
        let mac = Mac::paired("still-stopping");
        // `bootout` is accepted and launchd goes on listing the service.
        mac.fake.fail("/bin/launchctl bootout", "Boot-out failed: 150: Operation now in progress");
        assert_eq!(mac.run("service-trial --stop-the-installed-worker").await, 1);
        let said = mac.take_output();
        assert!(said.contains("Run `eval-engine service-trial --restore` now."), "{said}");
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), mac.old_plist(), "not overwritten");
        mac.fake.heal("/bin/launchctl bootout");
        assert_eq!(mac.run("service-trial --restore").await, 0);
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), mac.old_plist());
        assert!(mac.fake.launchd_loaded.get() && mac.fake.launchd_running.get());
    });
}

#[test]
fn run_does_nothing_by_hand_or_without_a_trial_and_gives_way_to_a_held_lock() {
    run_local(async {
        let mac = Mac::paired("by-hand");
        assert_eq!(mac.run("run").await, 2);
        assert!(mac.take_output().contains("There is no trial"));
        assert_eq!(mac.run("service-trial --stop-the-installed-worker").await, 0);
        assert_eq!(mac.run("run").await, 2);
        assert!(mac.take_output().contains("not by hand"));
        assert_eq!(mac.ran("docker run"), 0);

        mac.env.borrow_mut().insert("RUNNING_MAN_SERVICE".into(), "1".into());
        let held = RunLock::acquire(&mac.home.join(".config/running-man")).unwrap().unwrap();
        // Exit code 0: launchd is not to start it again and again.
        assert_eq!(mac.run("run").await, 0);
        drop(held);
        assert_eq!(mac.ran("docker run"), 0);
        let log = std::fs::read_to_string(mac.home.join(".running-man-evaluation/service-trial.log")).unwrap();
        assert!(log.contains("the run lock is held by another process"), "{log}");
        assert!(Path::new(&mac.plist_path()).exists());
        assert_eq!(mac.run("service-trial --restore").await, 0);
    });
}
