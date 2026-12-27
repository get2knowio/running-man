//! E-12, E-16, E-17, the record's first section, and the clean-up.
#![allow(clippy::unwrap_used)]

mod common;

use std::time::Duration;

use common::{HOST, Mac};
use eval_native::BootClocks;
use rm_testing::{run_local, settle};

#[test]
fn a_sleep_shows_as_the_wall_clock_running_alone_and_is_reported_at_the_next_look() {
    run_local(async {
        let mac = Mac::paired("clocks");
        let sleeper = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move {
                // Between the second look and the third: two minutes pass with the Mac asleep.
                tokio::time::sleep(Duration::from_millis(12_000)).await;
                mac.clocks.sleep(120_000);
            })
        };
        assert_eq!(mac.run("clocks --seconds 30").await, 0);
        sleeper.await.unwrap();
        let said = mac.output();
        let lines: Vec<&str> = said.lines().collect();
        assert!(lines[2].ends_with("wall +5000 ms  awake +5000 ms  apart 0 ms"), "{said}");
        assert!(lines[4].ends_with("wall +125000 ms  awake +5000 ms  apart 120000 ms"), "{said}");
        assert!(
            lines[5].starts_with(
                "SLEPT: the comparison reports a sleep of about 120.0 s (the wall clock ran 125.0 s while the awake clock ran 5.0 s)"
            ),
            "{said}"
        );
        assert_eq!(said.matches("SLEPT").count(), 1, "said once");
        assert!(said.contains("RESULT: over 150.0 s by the wall clock the awake clock ran 30.0 s; sleeps reported: 1."), "{said}");
        assert!(mac.commands.borrow().is_empty(), "only clocks are read");
    });
}

#[test]
fn without_a_sleep_it_says_that_nothing_about_sleep_was_shown_and_it_ends_when_stopped() {
    run_local(async {
        let mac = Mac::paired("clocks-awake");
        assert_eq!(mac.run("clocks --seconds 10 --every 2").await, 0);
        let said = mac.take_output();
        assert_eq!(said.matches("apart 0 ms").count(), 5);
        assert!(said.contains("sleeps reported: 0."));
        assert!(said.contains("shows only that the two clocks keep step while awake"));

        let running = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move { mac.run("clocks").await })
        };
        tokio::time::sleep(Duration::from_millis(11_000)).await;
        mac.stop.cancel();
        assert_eq!(running.await.unwrap(), 0);
        assert_eq!(mac.output().matches("apart 0 ms").count(), 2);
        assert_eq!(mac.run("clocks --every 0").await, 2);
    });
}

#[test]
fn the_reading_since_start_up_is_the_difference_of_the_systems_two_clocks() {
    run_local(async {
        let mac = Mac::paired("since-boot");
        assert_eq!(mac.run("clocks --since-boot").await, 2);
        assert!(mac.take_output().contains("not measured — these two clocks are macOS's"));
        mac.native.boot.set(Some(BootClocks { counting_through_sleep_ms: 90_061_500, awake_only_ms: 50_000_200 }));
        assert_eq!(mac.run("clocks --since-boot").await, 0);
        let said = mac.output();
        assert!(said.contains("CLOCK_MONOTONIC (documented to count through sleep): 90061.5 s"), "{said}");
        assert!(said.contains("apart: 40061.3 s"), "{said}");
        assert!(said.contains("sysctl kern.boottime: { sec = 1699990000, usec = 0 }"), "{said}");
        assert_eq!(*mac.commands.borrow(), ["sysctl -n kern.boottime"]);
    });
}

#[test]
fn the_socket_is_for_this_user_only_recognises_its_own_user_and_is_removed() {
    run_local(async {
        let mac = Mac::paired("socket");
        let directory = mac.home.join(".config/running-man");
        std::fs::set_permissions(&directory, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        let before: Vec<_> = std::fs::read_dir(&directory).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(mac.run("socket-trial").await, 0);
        let said = mac.take_output();
        assert!(said.contains("engine.sock —") && said.contains("macOS allows 103: fits"), "{said}");
        assert!(said.contains("mode of the directory: 700 (expected 700)"), "{said}");
        assert!(said.contains("mode of the socket: 600 (expected 600)"), "{said}");
        assert!(said.contains("the other end is the same user: yes"), "{said}");
        assert!(said.contains("evaluation.sock (gone)"), "{said}");
        let after: Vec<_> = std::fs::read_dir(&directory).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(before, after, "nothing else in the directory was touched");

        // Held: a second program can connect, and each connection is reported.
        let holding = {
            let mac = mac.clone();
            tokio::task::spawn_local(async move { mac.run("socket-trial --hold").await })
        };
        settle().await;
        let path = directory.join("evaluation.sock");
        assert_eq!(mac.run(&format!("socket-connect {}", path.display())).await, 0);
        settle().await;
        mac.stop.cancel();
        assert_eq!(holding.await.unwrap(), 0);
        let said = mac.take_output();
        assert!(said.contains("RESULT: connected."), "{said}");
        assert!(said.contains("a connection arrived; from the same user: yes"), "{said}");
        assert!(!path.exists());

        // Nothing listening: refused, with the system's reason.
        assert_eq!(mac.run(&format!("socket-connect {}", path.display())).await, 1);
        assert!(mac.take_output().contains("RESULT: refused — "));
        assert_eq!(mac.run("socket-connect").await, 2);
    });
}

#[test]
fn a_home_too_deep_for_a_socket_is_said_and_an_unpaired_mac_is_not_measured() {
    run_local(async {
        let mac = Mac::new("socket-unpaired");
        assert_eq!(mac.run("socket-trial").await, 2);
        assert!(mac.output().contains("not measured"));
        assert!(!mac.home.join(".config").exists(), "nothing was created");

        let deep = Mac::new("socket-deep");
        let ctx = eval_engine::Ctx { home: deep.home.join("a".repeat(120)), ..deep.ctx() };
        assert_eq!(eval_engine::main(&["socket-trial".to_string()], &ctx).await, 2);
        assert!(deep.output().contains("macOS allows 103: TOO LONG"), "{}", deep.output());
    });
}

#[test]
fn top_is_run_for_each_running_container_on_schedule_and_only_reads() {
    run_local(async {
        let mac = Mac::paired("top");
        mac.fake.place("rm-one", "rnr_one", Some(HOST), None);
        mac.fake.place("rm-two", "rnr_two", Some(HOST), None);
        mac.fake.place("rm-ended", "rnr_ended", Some(HOST), Some(0));
        mac.fake.job_running.borrow_mut().insert("rnr_two".into());
        mac.fake.slow.borrow_mut().push(("docker top c1".into(), 40));
        mac.fake.slow.borrow_mut().push(("docker top c2".into(), 90));
        mac.top_costs_us.set(30_000);
        assert_eq!(mac.run("top-trial --seconds 20 --every 5").await, 0);
        let said = mac.output();
        assert!(said.contains("looking at the 2 runner container(s) that are running; they are only read"), "{said}");
        // At 0, 5, 10, 15 and 20 seconds, on both.
        assert!(said.contains("calls: 10 (0 failed)"), "{said}");
        assert!(said.contains("each call took: least 40 ms, median 90 ms, most 90 ms"), "{said}");
        assert!(said.contains("answers that showed a job: 5; that could not be read: 0"), "{said}");
        // 10 calls of 30 ms of processor time over 20.65 s.
        assert!(said.contains("the `docker` client processes used 300 ms of processor time: 1.45 % of one core"), "{said}");
        assert!(said.contains("containers still running afterwards: 2 of 2"), "{said}");
        // Every command was one that reads.
        for line in mac.commands.borrow().iter() {
            assert!(line.starts_with("docker ps ") || line.starts_with("docker top ") || line.starts_with("docker inspect "), "{line}");
        }
        assert_eq!(mac.fake.container_names(), ["rm-one", "rm-two", "rm-ended"]);
    });
}

#[test]
fn its_own_containers_are_marked_never_pulled_and_removed_afterwards() {
    run_local(async {
        let mac = Mac::paired("top-own");
        mac.fake.place("rm-one", "rnr_one", Some(HOST), None);
        assert_eq!(mac.run("top-trial --seconds 5 --own-containers 2 --image local/idle:1").await, 0);
        let said = mac.take_output();
        assert!(said.contains("started 2 idle container(s) of the evaluation's own"), "{said}");
        assert!(said.contains("calls: 4 (0 failed)"), "{said}");
        assert!(said.contains("containers still running afterwards: 2 of 2"), "{said}");
        assert!(said.contains("the evaluation's own containers were removed: 2"), "{said}");
        let runs: Vec<String> = mac.commands.borrow().iter().filter(|line| line.starts_with("docker run")).cloned().collect();
        assert_eq!(
            runs[0],
            "docker run -d --rm --pull never --name rm-evaluation-top-1 --label running-man.evaluation=1 --entrypoint sleep local/idle:1 305"
        );
        assert!(mac.own_names().is_empty());
        // The worker's runner was neither read nor removed.
        assert_eq!(mac.ran("docker top c"), 0);
        assert_eq!(mac.fake.container_names(), ["rm-one"]);

        // A container that cannot be started leaves none behind.
        mac.own.borrow_mut().clear();
        mac.fake.fail("docker run", "docker: Error response from daemon: No such image: local/idle:1");
        assert_eq!(mac.run("top-trial --seconds 5 --own-containers 2 --image local/idle:1").await, 1);
        assert!(mac.output().contains("Nothing is left behind."));
    });
}

#[test]
fn with_nothing_running_it_measures_nothing_and_says_how_to() {
    run_local(async {
        let mac = Mac::paired("top-none");
        assert_eq!(mac.run("top-trial").await, 2);
        assert!(mac.take_output().contains("no runner container is running. Use --own-containers 2."));
        mac.fake.fail("docker ps", "Cannot connect to the Docker daemon");
        assert_eq!(mac.run("top-trial").await, 1);
        assert_eq!(mac.run("top-trial --image ;rm").await, 2);
        assert_eq!(mac.run("top-trial --seconds none").await, 2);
    });
}

#[test]
fn cleanup_removes_only_what_carries_the_evaluations_mark() {
    run_local(async {
        let mac = Mac::paired("cleanup");
        mac.fake.place("rm-one", "rnr_one", Some(HOST), None);
        let state = mac.home.join(".config/running-man");
        let kept: Vec<_> = std::fs::read_dir(&state).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        // Left by an interrupted run: a directory, a container, a socket.
        std::fs::create_dir_all(mac.home.join(".running-man-evaluation")).unwrap();
        std::fs::write(mac.home.join(".running-man-evaluation/service-trial.log"), "x").unwrap();
        std::fs::write(state.join("evaluation.sock"), "").unwrap();
        let ctx = mac.ctx();
        ctx.runner
            .run(
                &rm_platform::argv![
                    "docker",
                    "run",
                    "-d",
                    "--pull",
                    "never",
                    "--name",
                    "rm-evaluation-top-1",
                    "--label",
                    "running-man.evaluation=1",
                    "x"
                ],
                Default::default(),
            )
            .await;
        assert_eq!(mac.run("cleanup").await, 0);
        let said = mac.output();
        assert!(said.contains("containers carrying the evaluation's mark removed: 1"), "{said}");
        assert!(said.contains("RESULT: nothing of the evaluation is left."), "{said}");
        assert!(mac.own_names().is_empty());
        assert!(!mac.home.join(".running-man-evaluation").exists());
        let after: Vec<_> = std::fs::read_dir(&state).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(kept, after);
        // The worker's container, login item and Keychain item are as they were.
        assert_eq!(mac.fake.container_names(), ["rm-one"]);
        assert_eq!(std::fs::read_to_string(mac.plist_path()).unwrap(), mac.old_plist());
        assert!(mac.fake.launchd_loaded.get());
        assert_eq!(mac.fake.keychain.borrow().len(), 1);
        // Again: nothing there, and that is fine.
        assert_eq!(mac.run("cleanup").await, 0);
    });
}

#[test]
fn the_record_s_first_section_is_read_from_the_mac() {
    run_local(async {
        let mac = Mac::paired("environment");
        assert_eq!(mac.run("environment").await, 0);
        let said = mac.output();
        for line in [
            "Mac model: Mac14,12",
            "chip: Apple M2",
            "macOS version: 15.1",
            "container engine version: 29.1.0",
            "container engine context: desktop-linux",
            "the worker's login item: running",
            "it starts: /usr/local/bin/running-man-worker",
            "old worker version: 0.4.0",
        ] {
            assert!(said.contains(line), "{line}\n{said}");
        }
    });
}

#[test]
fn an_unknown_subcommand_or_none_shows_the_usage_and_changes_nothing() {
    run_local(async {
        let mac = Mac::paired("usage");
        assert_eq!(mac.run("").await, 2);
        assert_eq!(mac.run("uninstall").await, 2);
        assert_eq!(mac.run("lock --home").await, 2);
        assert_eq!(mac.run("help").await, 0);
        assert!(mac.output().contains("Usage: eval-engine <subcommand>"));
        assert!(mac.commands.borrow().is_empty());
    });
}
