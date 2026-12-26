//! `run` and reconciliation: contact loss, sleep, adoption, the journal. The
//! intent of the old worker's `worker/loop-recovery.test.ts`.
#![allow(clippy::unwrap_used)]

mod common;

use std::cell::Cell;
use std::rc::Rc;

use common::{A, B, HOST, Rig};
use rm_engine::journal::Journal;
use rm_engine::run::Flag;
use rm_protocol::wire::{ReconcileCause, RunnerEvent};
use rm_testing::mac::DEFAULT_IMAGE;
use rm_testing::{Answer, FakeMac, run_local, until};
use serde_json::{Value, json};

fn answer(decisions: Value, cancelled: Value) -> Answer {
    Answer::Json(200, json!({ "reconciliationId": "rec_x", "state": "awaiting_result", "decisions": decisions, "cancelled": cancelled }))
}

// inventory: B-150 B-151 B-153 B-203
#[test]
fn removes_nothing_until_the_server_has_answered_and_a_leftover_only_when_told_to() {
    run_local(async {
        let rig = Rig::new();
        rig.mac.place("rm-kept", A, Some(HOST), None);
        rig.mac.place("rm-leftover", B, Some(HOST), Some(1));
        rig.mac.place("rm-unmarked", "", None, None);
        rig.mac.place_network("rm-stray-net", B);
        let gate = Flag::default();
        let held = gate.clone();
        rig.server.on("/reconcile", move |_| {
            Some(Answer::When(
                held.clone(),
                Box::new(answer(
                    json!([
                        { "runnerId": A, "action": "leave", "reason": "unknown" },
                        { "runnerId": B, "action": "remove", "reason": "finished" },
                        { "runnerId": "rnr_zzzz", "action": "explode", "reason": "a later version's word" },
                    ]),
                    json!([]),
                )),
            ))
        });
        rig.start();
        until("the account is given", || rig.server.to("/reconcile").len() == 1).await;
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        assert_eq!(rig.mac.count("docker rm") + rig.mac.count("docker network rm"), 0, "nothing is removed before the answer");
        assert!(rig.server.to("/poll").is_empty(), "and nothing else is asked");

        let told = rig.server.to("/reconcile")[0].body.clone();
        assert_eq!(told["cause"], "start");
        assert_eq!(told["gapMs"], 0);
        assert_eq!(told["inventoryOk"], true);
        assert_eq!(told["maxRunners"], 1);
        assert_eq!(
            told["containers"],
            json!([
                { "containerId": "c1", "runnerId": A, "state": "running", "hostLabel": HOST },
                { "containerId": "c2", "runnerId": B, "state": "exited", "exitCode": 1, "hostLabel": HOST },
            ])
        );
        assert_eq!(told["networks"], json!([{ "networkId": "rm-stray-net", "runnerId": B }]));
        assert_eq!(told["host"]["unameM"], "arm64");
        assert_eq!(told["engine"]["facts"]["architecture"], "aarch64");

        gate.set();
        rig.reconciled(1).await;
        assert_eq!(rig.mac.container_names(), ["rm-kept", "rm-unmarked"]);
        assert!(rig.mac.networks.borrow().is_empty());
        assert!(rig.said(&format!("{A}: Left alone: the server has no record of it. See `running-man-worker cleanup`.")));
        assert!(rig.said(&format!("{B}: Removing (finished).")));
        let result = rig.server.to("/result")[0].clone();
        assert_eq!(result.path, "/reconcile/rec_x/result");
        assert_eq!(result.body["removed"], json!([{ "runnerId": B, "removed": true }]));
        assert_eq!(result.body["containers"].as_array().unwrap().len(), 1);
        rig.finish().await.unwrap();
        // What was left alone is still there after the engine has stopped: it was never this process's.
        assert_eq!(rig.mac.container_names(), ["rm-kept", "rm-unmarked"]);
    });
}

// inventory: B-140 B-139
#[test]
fn keeps_running_while_the_container_engine_is_unavailable_and_reports_no_absence_as_a_removal() {
    run_local(async {
        let rig = Rig::new();
        rig.mac.fail("docker", "Cannot connect to the Docker daemon. Is the docker daemon running?");
        rig.start();
        rig.reconciled(1).await;
        let told = rig.server.to("/reconcile")[0].body.clone();
        assert_eq!(told["inventoryOk"], false);
        assert_eq!(told["containers"], json!([]));
        assert!(!told["engine"]["errors"].as_array().unwrap().is_empty());
        assert!(!rig.has_ended());
        assert!(rig.server.to("/events").is_empty());

        // It comes back: that is said in an account of its own.
        rig.mac.heal("docker");
        until("the engine is back", || rig.seen.reconciled.borrow().contains(&ReconcileCause::EngineRestored)).await;
        rig.mac.fail("docker", "Cannot connect to the Docker daemon.");
        until("and gone again", || rig.seen.reconciled.borrow().contains(&ReconcileCause::EngineStopped)).await;
        assert_eq!(rig.engine.view().engine_ok, Some(false));
        rig.finish().await.unwrap();
    });
}

// inventory: B-138 B-160
#[test]
fn a_long_outage_is_followed_by_an_account_of_it_and_a_failed_reconciliation_is_owed_again() {
    run_local(async {
        let rig = Rig::with(FakeMac::new(), 1000);
        rig.server.on("/reconcile", |_| Some(Answer::Fail("connection refused".into())));
        rig.start();
        until("it was tried three times", || rig.server.to("/reconcile").len() == 3).await;
        assert!(rig.server.to("/poll").is_empty(), "nothing is polled for before the first account is given");
        rig.server.clear_handlers();
        rig.reconciled(1).await;
        assert_eq!(rig.server.to("/reconcile").last().unwrap().body["cause"], "start");

        rig.server.on("/poll", |_| Some(Answer::Fail("connection reset".into())));
        tokio::time::sleep(std::time::Duration::from_secs(75)).await;
        rig.server.clear_handlers();
        rig.reconciled(2).await;
        let told = rig.server.to("/reconcile").last().unwrap().body.clone();
        assert_eq!(told["cause"], "contact_restored");
        assert!(told["gapMs"].as_u64().unwrap() >= 60_000, "{told}");
        rig.finish().await.unwrap();
    });
}

// inventory: B-151 B-183
#[test]
fn tells_a_reconciliation_about_outcomes_it_still_has_to_deliver_and_a_journal_too_large_goes_first() {
    run_local(async {
        let rig = Rig::new();
        rig.journal.place(A, RunnerEvent::ContainerExited { exit_code: Some(0) }, 1);
        rig.journal.place(A, RunnerEvent::Cleanup { container_removed: true, detail: None }, 2);
        rig.start();
        rig.reconciled(1).await;
        assert_eq!(
            rig.server.to("/reconcile")[0].body["journal"],
            json!([
                { "runnerId": A, "event": { "type": "container_exited", "exitCode": 0 }, "at": 1 },
                { "runnerId": A, "event": { "type": "cleanup", "containerRemoved": true }, "at": 2 },
            ])
        );
        assert!(rig.journal.entries().is_empty(), "what the account carried is no longer kept");
        assert!(rig.server.to("/events").is_empty());
        rig.finish().await.unwrap();

        // More than one request holds: the oldest go by themselves first.
        let rig = Rig::new();
        for index in 0..120 {
            rig.journal.place(&format!("rnr_{index:016}"), RunnerEvent::StartFailed { reason: "x".repeat(380) }, index);
        }
        rig.start();
        rig.reconciled(1).await;
        let carried = rig.server.to("/reconcile")[0].text.len();
        let alone = rig.server.to("/events").len();
        assert!(alone > 0 && alone < 120, "{alone}");
        assert_eq!(rig.server.to("/reconcile")[0].body["journal"].as_array().unwrap().len(), 120 - alone);
        assert!(carried <= 64 * 1024, "{carried}");
        assert!(serde_json::to_string(&rig.server.to("/reconcile")[0].body["journal"]).unwrap().len() <= 24 * 1024);
        rig.finish().await.unwrap();
    });
}

// inventory: B-151
#[test]
fn a_launch_whose_container_appears_while_the_mac_is_being_listed_is_not_lost_sight_of() {
    run_local(async {
        let rig = Rig::running().await;
        // The launch is held at its claim, then let through exactly when the next account lists the containers.
        let gate = Flag::default();
        let held = gate.clone();
        rig.server.on("/claim", move |request| {
            let id = request.path.split('/').nth(2).unwrap().to_string();
            Some(Answer::When(
                held.clone(),
                Box::new(Answer::Json(
                    200,
                    json!({ "jitConfig": "fake-jit-config-x", "name": id, "imageId": format!("sha256:{}", "a".repeat(64)) }),
                )),
            ))
        });
        rig.server.start(A, "rm-one");
        until("it is claiming", || rig.server.to("/claim").len() == 1).await;
        rig.server.command(json!({ "command": "resync" }));
        until("the account is given", || rig.server.to("/reconcile").len() == 2).await;
        let told = rig.server.to("/reconcile")[1].body.clone();
        assert_eq!(told["cause"], "server_requested");
        assert_eq!(told["launching"], json!([A]), "between `start` and a running container");
        assert_eq!(told["containers"], json!([]));
        gate.set();
        rig.events(A, &["container_started"]).await;
        // Once its container is there it is listed as one, and no longer as a launch.
        rig.server.command(json!({ "command": "resync" }));
        until("the next account", || rig.server.to("/reconcile").len() == 3).await;
        let told = rig.server.to("/reconcile")[2].body.clone();
        assert_eq!(told["launching"], json!([]));
        assert_eq!(told["containers"][0]["runnerId"], A);
        rig.reconciled(3).await;
        assert_eq!(rig.mac.runner_runs().len(), 1, "it is not adopted a second time");
        rig.finish().await.unwrap();
    });
}

// inventory: B-156 B-157
#[test]
fn adopts_a_kept_container_and_goes_on_watching_it_after_a_wait_the_engine_cut_short() {
    run_local(async {
        let rig = Rig::new();
        rig.mac.place("rm-kept", A, Some(HOST), None);
        rig.start();
        rig.events(A, &["adopted"]).await;
        assert_eq!(rig.server.to("/events")[0].body, json!({ "type": "adopted", "containerId": "c1" }));
        assert!(rig.said(&format!("{A}: Keeping the container that is already running.")));
        assert_eq!(rig.mac.count("docker wait c1"), 1);
        assert!(rig.engine.view().runners[0].adopted);

        rig.mac.cut_waits();
        until("it is waited for again", || rig.mac.count("docker wait c1") == 2).await;
        assert_eq!(rig.server.events_of(A), ["adopted"], "a wait that was cut short is not an exit");
        assert!(rig.mac.has_container_of(A));

        rig.mac.exit_runner(7, None);
        rig.events(A, &["adopted", "container_exited", "cleanup"]).await;
        assert_eq!(rig.server.to("/events")[1].body, json!({ "type": "container_exited", "exitCode": 7 }));
        assert!(rig.said(&format!("{A}: Runner exited with code 7.")));
        rig.finish().await.unwrap();
    });
}

// inventory: B-158
#[test]
fn a_kept_container_that_is_gone_when_looked_at_ended_in_a_way_nobody_knows() {
    run_local(async {
        let rig = Rig::new();
        rig.mac.place("rm-kept", A, Some(HOST), None);
        // The engine restarts: the wait ends without an answer, and the container is gone with it.
        rig.mac.before("docker wait c1", |mac| {
            mac.containers.borrow_mut().clear();
        });
        rig.start();
        rig.events(A, &["adopted", "container_exited", "cleanup"]).await;
        assert_eq!(rig.server.to("/events")[1].body, json!({ "type": "container_exited", "exitCode": null }));
        assert!(rig.said(&format!("{A}: Runner exited.")));
        rig.finish().await.unwrap();
    });
}

// inventory: B-118 B-156
#[test]
fn a_stop_which_also_ends_the_wait_still_removes_a_kept_runner_and_reports_it() {
    run_local(async {
        let rig = Rig::new();
        rig.mac.place("rm-kept", A, Some(HOST), None);
        rig.start();
        rig.events(A, &["adopted"]).await;
        // Ctrl-C in a terminal reaches `docker wait` too.
        rig.stop.cancel();
        rig.mac.cut_waits();
        assert_eq!(rig.ended().await, Ok(()));
        assert_eq!(rig.server.events_of(A), ["adopted", "container_exited", "cleanup"]);
        assert_eq!(rig.server.to("/events")[1].body["exitCode"], 137);
        assert!(rig.mac.container_names().is_empty());
    });
}

// inventory: B-136 B-137 B-186 B-152
#[test]
fn an_outcome_learnt_after_a_sleep_travels_with_the_account_of_the_sleep_never_ahead_of_it() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        // While the Mac sleeps the runner ends. Both are found out about at the same moment.
        rig.clocks.sleep(10 * 60_000);
        rig.mac.exit_runner(0, None);
        rig.reconciled(2).await;
        assert!(rig.said("This Mac was asleep for about 600 s."));
        let requests = rig.server.requests.borrow().clone();
        let account = requests.iter().position(|request| request.path == "/reconcile" && request.body["cause"] == "wake").unwrap();
        assert_eq!(requests[account].body["gapMs"], 600_000);
        let kinds: Vec<&str> =
            requests[account].body["journal"].as_array().unwrap().iter().map(|entry| entry["event"]["type"].as_str().unwrap()).collect();
        assert!(kinds.starts_with(&["container_exited"]), "{kinds:?}");
        let alone: Vec<usize> = requests
            .iter()
            .enumerate()
            .filter(|(_, r)| r.path.ends_with("/events") && r.body["type"] != "container_started")
            .map(|(i, _)| i)
            .collect();
        assert!(alone.iter().all(|index| *index > account), "nothing about the runner arrives ahead of the account");
        until("everything is delivered", || rig.journal.entries().is_empty()).await;
        rig.finish().await.unwrap();
    });
}

// inventory: B-152 B-154
#[test]
fn launches_that_held_a_ticket_across_a_sleep_or_that_the_server_cancelled_are_never_claimed() {
    run_local(async {
        // Asleep while the image is being pulled: the ticket has expired.
        let rig = Rig::running().await;
        rig.mac.images.borrow_mut().get_mut(DEFAULT_IMAGE).unwrap().local = None;
        rig.mac.slow.borrow_mut().push(("docker pull".into(), 5_000));
        let asleep = rig.clocks.clone();
        rig.mac.before("docker pull", move |_| asleep.sleep(120_000));
        rig.server.start(A, "rm-one");
        until("it gives the launch up", || rig.said("rm-one: Stopped before launch.")).await;
        rig.reconciled(2).await;
        assert!(rig.server.to("/claim").is_empty());
        assert_eq!(rig.server.to("/reconcile")[1].body["cause"], "wake");
        assert_eq!(rig.server.to("/reconcile")[1].body["launching"], json!([]));
        rig.finish().await.unwrap();

        // Cancelled by the answer to an account, while the launch is still being checked.
        let rig = Rig::running().await;
        rig.mac.images.borrow_mut().get_mut(DEFAULT_IMAGE).unwrap().local = None;
        rig.mac.slow.borrow_mut().push(("docker pull".into(), 5_000));
        rig.server.start(A, "rm-one");
        until("the pull is under way", || rig.mac.count("docker pull") == 1).await;
        rig.server.on("/reconcile", |request| (request.path == "/reconcile").then(|| answer(json!([]), json!([A]))));
        rig.server.command(json!({ "command": "resync" }));
        rig.reconciled(2).await;
        assert_eq!(rig.server.to("/reconcile")[1].body["launching"], json!([A]));
        assert!(!rig.said("rm-one: Stopped before launch."), "the pull is still under way");
        until("it gives the launch up", || rig.said("rm-one: Stopped before launch.")).await;
        assert!(rig.server.to("/claim").is_empty());
        rig.finish().await.unwrap();
    });
}

// inventory: B-160 B-155
#[test]
fn a_sleep_cuts_short_a_reconciliation_nobody_will_answer_and_a_replaced_one_is_not_an_error() {
    run_local(async {
        let rig = Rig::new();
        let first = Rc::new(Cell::new(true));
        let once = first.clone();
        rig.server.on("/reconcile", move |request| (request.path == "/reconcile" && once.replace(false)).then_some(Answer::Hang));
        rig.server.on("/result", |_| Some(Answer::Json(409, json!({ "error": "superseded" }))));
        rig.start();
        until("the first account is under way", || rig.server.to("/reconcile").len() == 1).await;
        let before = tokio::time::Instant::now();
        rig.clocks.sleep(90_000);
        rig.reconciled(1).await;
        assert!(before.elapsed().as_millis() < 1000, "not the 45 seconds a request may take");
        let causes: Vec<Value> = rig.server.to("/reconcile").iter().map(|request| request.body["cause"].clone()).collect();
        assert_eq!(causes, [json!("start"), json!("wake")]);
        assert!(rig.said("A newer reconciliation replaced this one."));
        assert!(rig.said("Reconciled with the server."));
        rig.finish().await.unwrap();
    });
}

// inventory: B-159
#[test]
fn waits_between_reconciliations_that_settle_nothing() {
    run_local(async {
        let rig = Rig::with(FakeMac::new(), 1000);
        rig.start();
        rig.reconciled(1).await;
        rig.server.on("/poll", |_| Some(Answer::Json(200, json!({ "command": "resync" }))));
        let started = tokio::time::Instant::now();
        let mut at = Vec::new();
        for times in 2..=6 {
            rig.reconciled(times).await;
            at.push(started.elapsed().as_millis() as u64);
        }
        let gaps: Vec<u64> = at.windows(2).map(|pair| (pair[1] - pair[0]) / 1000).collect();
        // The second is at once; from then on 1 s, 2 s, 4 s … between them.
        assert_eq!(gaps, [1, 2, 4, 8], "{at:?}");
        rig.finish().await.unwrap();
    });
}

// inventory: B-164 B-165 B-167
#[test]
fn a_check_begun_before_a_reconciliation_is_made_again_and_one_asked_for_meanwhile_is_not_dropped() {
    run_local(async {
        let rig = Rig::running().await;
        // A reconciliation happens while the facts are being measured.
        let asked = Rc::new(Cell::new(false));
        let (once, server) = (asked.clone(), rig.server.clone());
        rig.mac.before("docker run --rm --platform linux/arm64 --network none", move |_| {
            if !once.replace(true) {
                server.command(json!({ "command": "resync" }));
            }
        });
        // Held where the hook leaves it until the account has been given.
        let gate = Flag::default();
        let held = gate.clone();
        rig.server.on("/checks", move |_| Some(Answer::When(held.clone(), Box::new(Answer::Status(204)))));
        rig.server.command(json!({ "command": "check", "imageRef": "--not-an-image" }));
        rig.server.command(json!({ "command": "check", "imageRef": DEFAULT_IMAGE }));
        until("the check is being delivered", || rig.server.to("/checks").len() == 1).await;
        let probes = rig.mac.count("docker run --rm --platform linux/arm64 --network none");
        assert!(probes >= 1);
        // Asked for again while that one is on its way: made afterwards.
        rig.server.command(json!({ "command": "check", "imageRef": DEFAULT_IMAGE }));
        until("the request was heard", || rig.server.to("/poll").iter().rev().take(3).count() == 3 && rig.server.to("/checks").len() == 1)
            .await;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(rig.mac.count("docker run --rm --platform linux/arm64 --network none"), probes);
        gate.set();
        until("a second check arrives", || rig.server.to("/checks").len() == 2).await;
        assert!(rig.mac.count("docker run --rm --platform linux/arm64 --network none") > probes);
        assert!(rig.server.to("/checks").iter().all(|check| check.body["imageRef"] == DEFAULT_IMAGE));
        rig.finish().await.unwrap();
    });
}

// inventory: B-162 B-063
#[test]
fn another_image_behind_the_same_name_is_checked_before_anything_is_started_from_it() {
    run_local(async {
        let rig = Rig::running().await;
        rig.server.command(json!({ "command": "check", "imageRef": DEFAULT_IMAGE }));
        until("the first check", || rig.server.to("/checks").len() == 1).await;
        let looks = rig.mac.count("docker image inspect");
        tokio::time::sleep(std::time::Duration::from_secs(50)).await;
        assert_eq!(rig.mac.count("docker image inspect"), looks, "at most every 60 seconds");
        *rig.mac.image_id.borrow_mut() = format!("sha256:{}", "d".repeat(64));
        until("the changed image is checked", || rig.server.to("/checks").len() == 2).await;
        let check = rig.server.to("/checks")[1].body.clone();
        assert_eq!(check["trigger"], "image_changed");
        assert_eq!(check["verification"]["image"]["id"], format!("sha256:{}", "d".repeat(64)));
        assert_eq!(rig.mac.count("docker pull"), 0, "looked at without pulling");
        rig.finish().await.unwrap();
    });
}

// inventory: B-115
#[test]
fn a_cleanup_asked_for_while_the_launch_is_still_saying_how_it_ended_is_not_forgotten() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        let gate = Flag::default();
        let held = gate.clone();
        rig.server.on(&format!("/runners/{A}/events"), move |request| {
            (request.body["type"] == "container_exited").then(|| Answer::When(held.clone(), Box::new(Answer::Status(204))))
        });
        rig.mac.exit_runner(0, None);
        until("the exit is being reported", || rig.server.events_of(A).len() == 2).await;
        rig.server.command(json!({ "command": "cleanup", "runnerId": A }));
        rig.server.command(json!({ "command": "cleanup", "runnerId": A }));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(rig.server.events_of(A).len(), 2, "it waits for the launch");
        gate.set();
        // The launch's own, and the one that was asked for: once, not twice.
        rig.events(A, &["container_started", "container_exited", "cleanup", "cleanup"]).await;
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert_eq!(rig.server.events_of(A).len(), 4);
        rig.finish().await.unwrap();
    });
}

// inventory: B-187 B-188
#[test]
fn one_hanging_request_and_an_outcome_still_being_kept_are_left_to_whoever_has_them_and_the_polling_goes_on() {
    run_local(async {
        // A report for one runner that the server never answers.
        let rig = Rig::running().await;
        rig.limit.set(2);
        rig.up(A, "rm-one").await;
        rig.up(B, "rm-two").await;
        rig.server.on(&format!("/runners/{A}/events"), |request| (request.body["type"] == "container_exited").then_some(Answer::Hang));
        rig.mac.exit_runner(0, Some("rm-one"));
        until("the report hangs", || rig.server.events_of(A).len() == 2).await;
        let polls = rig.server.to("/poll").len();
        rig.mac.exit_runner(0, Some("rm-two"));
        rig.events(B, &["container_started", "container_exited", "cleanup"]).await;
        until("the polling goes on", || rig.server.to("/poll").len() > polls + 5).await;
        assert_eq!(rig.server.events_of(A).len(), 2, "and the hanging one is not sent a second time beside itself");
        rig.finish().await.unwrap();

        // An outcome that is in the journal while it is still being written there: the order is
        // placed by the journal's gate, not by how long a disk takes.
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        let keeping = Flag::default();
        *rig.journal.keeping.borrow_mut() = Some(keeping.clone());
        rig.mac.exit_runner(0, None);
        until("the exit is in the journal, and still being kept", || rig.journal.entries().len() == 1).await;
        let polls = rig.server.to("/poll").len();
        until("the loop has looked several times", || rig.server.to("/poll").len() >= polls + 5).await;
        assert_eq!(rig.server.events_of(A), ["container_started"], "the loop does not take it up");
        *rig.journal.keeping.borrow_mut() = None;
        keeping.set();
        rig.events(A, &["container_started", "container_exited", "cleanup"]).await;
        assert_eq!(
            rig.server.to(&format!("/runners/{A}/events")).iter().filter(|r| r.body["type"] == "container_exited").count(),
            1,
            "sent once, by whoever learnt it"
        );
        rig.finish().await.unwrap();
    });
}

// inventory: B-161
#[test]
fn a_runner_that_ended_a_moment_ago_has_ended_and_was_not_lost() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        // The container is unlisted exactly when the account is being put together: its launch has not said so yet.
        let done = Rc::new(Cell::new(false));
        let once = done.clone();
        rig.mac.before("docker network ls --filter label=running-man.runner --format", move |mac| {
            if !once.replace(true) {
                mac.exit_runner(0, None);
            }
        });
        done.set(false);
        rig.server.command(json!({ "command": "resync" }));
        rig.reconciled(2).await;
        let told = rig.server.to("/reconcile")[1].body.clone();
        // Either still listed, or its exit is in the journal the account carries: never in neither.
        let listed = told["containers"].as_array().unwrap().iter().any(|container| container["runnerId"] == A);
        let journalled =
            told["journal"].as_array().unwrap().iter().any(|entry| entry["runnerId"] == A && entry["event"]["type"] == "container_exited");
        assert!(listed || journalled || rig.server.events_of(A).contains(&"container_exited".to_string()), "{told}");
        rig.finish().await.unwrap();
    });
}
