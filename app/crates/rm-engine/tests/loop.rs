//! `run`: launching, the local maximum, stop, retire, shutdown. The intent of
//! the old worker's `worker/loop.test.ts`, against a scripted server.
#![allow(clippy::unwrap_used)]

mod common;

use common::{A, B, C, HOST, Rig, TOKEN};
use rm_engine::run::RunError;
use rm_testing::mac::{CrossNetwork, DEFAULT_IMAGE};
use rm_testing::{Answer, FakeMac, run_local, settle, until};
use serde_json::json;

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

// inventory: B-083 B-087 B-091 B-094 B-180 B-210 B-220 B-221 B-089
#[test]
fn runs_exactly_the_allowed_container_by_image_id_then_cleans_up() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;

        let runs = rig.mac.runner_runs();
        assert_eq!(runs.len(), 1);
        assert_eq!(
            runs[0].argv,
            strings(&[
                "docker",
                "run",
                "--rm",
                "--name",
                "rm-one",
                "--platform",
                "linux/arm64",
                "--label",
                &format!("running-man.runner={A}"),
                "--label",
                &format!("running-man.host={HOST}"),
                "--network",
                &format!("rm-{A}"),
                "-e",
                "ACTIONS_RUNNER_INPUT_JITCONFIG",
                &format!("sha256:{}", "a".repeat(64)),
                "/home/runner/run.sh",
            ])
        );
        assert_eq!(runs[0].env, vec![("ACTIONS_RUNNER_INPUT_JITCONFIG".to_string(), format!("fake-jit-config-for-{A}"))]);
        // The claim carries what was measured, and is made before anything is created.
        let claim = &rig.server.to("/claim")[0];
        assert_eq!(claim.body["launchId"], format!("lch_{A}"));
        assert_eq!(claim.body["sessionId"], "session-of-this-test");
        assert_eq!(claim.body["verification"]["image"]["id"], format!("sha256:{}", "a".repeat(64)));
        let lines = rig.mac.lines();
        let position = |prefix: &str| lines.iter().position(|line| line.starts_with(prefix)).unwrap();
        assert!(position("docker network create --label running-man.runner=") < position("docker run --rm --name"));

        rig.mac.exit_runner(0, None);
        rig.events(A, &["container_started", "container_exited", "cleanup"]).await;
        let events = rig.server.to(&format!("/runners/{A}/events"));
        assert_eq!(events[1].body, json!({ "type": "container_exited", "exitCode": 0 }));
        assert_eq!(events[2].body, json!({ "type": "cleanup", "containerRemoved": true }));
        assert!(rig.mac.networks.borrow().is_empty(), "the runner's network is removed with it");
        assert!(rig.said("rm-one: Verified. Starting the container."));
        assert!(rig.said("rm-one: Runner exited with code 0."));
        assert!(rig.said("rm-one: Cleanup complete."));
        assert_eq!(rig.finish().await, Ok(()));
        assert!(rig.journal_is_empty());

        // The launch secret is in no argv, output line or request body, and only the run gets it.
        let jit = "fake-jit-config";
        assert!(!rig.mac.lines().join("\n").contains(jit));
        assert_eq!(rig.mac.calls.borrow().iter().filter(|call| !call.env.is_empty()).count(), 1);
        assert!(rig.mac.calls.borrow().iter().all(|call| call.stdin.is_none()));
        assert!(!rig.output().contains(jit));
        assert!(!rig.server.everything_sent().contains(jit));
        // Nor is the machine's credential, which travels in one header only.
        assert!(!rig.output().contains(TOKEN));
        assert!(!rig.server.everything_sent().contains(TOKEN));
        for request in rig.server.requests.borrow().iter() {
            assert!(request.headers.contains(&("Authorization".to_string(), format!("Bearer {TOKEN}"))));
            assert!(request.headers.contains(&("X-Running-Man-Worker".to_string(), rm_protocol::VERSION.to_string())));
            assert!(request.headers.contains(&("Content-Type".to_string(), "application/json".to_string())));
        }
        for argv in rig.mac.docker_calls() {
            for flag in ["--privileged", "--volume", "--mount", "-v"] {
                assert!(!argv.iter().any(|arg| arg == flag), "{argv:?}");
            }
            let line = argv.join(" ");
            assert!(!line.contains("docker.sock") && !line.contains(TOKEN));
            if let Some(index) = argv.iter().position(|arg| arg == "--platform") {
                assert_eq!(argv[index + 1], "linux/arm64");
            }
        }
    });
}

impl Rig {
    fn journal_is_empty(&self) -> bool {
        use rm_engine::journal::Journal;
        self.journal.entries().is_empty()
    }
}

// inventory: B-084 B-086 B-085
#[test]
fn claims_after_a_failed_local_check_so_the_server_records_the_refusal() {
    run_local(async {
        let mac = FakeMac::new();
        *mac.engine_architecture.borrow_mut() = "x86_64".into();
        let rig = Rig::with(mac, 5);
        rig.start();
        rig.reconciled(1).await;
        rig.server.on("/claim", |_| {
            Some(Answer::Json(422, json!({ "error": "verification_failed", "message": "This engine is not ARM64.", "reasons": [] })))
        });
        rig.server.start(A, "rm-one");
        until("the claim is refused", || rig.said("rm-one: Claim refused: This engine is not ARM64.")).await;
        assert!(rig.said("rm-one:   refused (engine_not_arm64)"));
        let claim = &rig.server.to("/claim")[0];
        assert_eq!(claim.body["verification"]["engine"]["architecture"], "x86_64");
        // Nothing was pulled, probed or started on an engine that failed.
        assert_eq!(rig.mac.count("docker pull") + rig.mac.count("docker run") + rig.mac.count("docker image"), 0);
        assert!(rig.server.events_of(A).is_empty());
        rig.finish().await.unwrap();
    });
}

// inventory: B-090 B-181
#[test]
fn reports_a_container_that_could_not_be_started_without_the_launch_configuration() {
    run_local(async {
        let rig = Rig::running().await;
        *rig.mac.run_failure.borrow_mut() =
            Some(format!("docker: Error response from daemon: bad env ACTIONS_RUNNER_INPUT_JITCONFIG=fake-jit-config-for-{A}."));
        rig.server.start(A, "rm-one");
        rig.events(A, &["start_failed", "cleanup"]).await;
        let reason = rig.server.to("/events")[0].body["reason"].as_str().unwrap().to_string();
        assert!(reason.contains("[redacted]") && !reason.contains("fake-jit-config"), "{reason}");
        assert!(!rig.output().contains("fake-jit-config"));
        rig.finish().await.unwrap();
    });
}

// inventory: B-088
#[test]
fn a_network_that_cannot_be_created_is_a_failed_start_and_nothing_is_run() {
    run_local(async {
        let rig = Rig::running().await;
        rig.mac.fail("docker network create --label running-man.runner", &"x".repeat(900));
        rig.server.start(A, "rm-one");
        rig.events(A, &["start_failed", "cleanup"]).await;
        assert_eq!(rig.server.to("/events")[0].body["reason"].as_str().unwrap().len(), 400);
        assert!(rig.mac.runner_runs().is_empty());
        rig.finish().await.unwrap();
    });
}

// inventory: B-086
#[test]
fn confirms_that_nothing_is_left_when_the_claim_does_not_match_what_it_verified() {
    run_local(async {
        let rig = Rig::running().await;
        *rig.server.image_id.borrow_mut() = format!("sha256:{}", "c".repeat(64));
        rig.server.start(A, "rm-one");
        rig.events(A, &["start_failed", "cleanup"]).await;
        assert_eq!(rig.server.to("/events")[0].body["reason"], "the claim did not match what this Mac verified");
        assert!(rig.mac.runner_runs().is_empty());
        rig.finish().await.unwrap();
    });
}

// inventory: B-081 B-082 B-117
#[test]
fn ignores_commands_whose_values_do_not_have_the_servers_shapes() {
    run_local(async {
        let rig = Rig::running().await;
        let before = rig.mac.calls.borrow().len();
        for (id, name, image) in [("rnr_x; rm -rf /", "rm-one", DEFAULT_IMAGE), (A, "--privileged", DEFAULT_IMAGE), (A, "rm-one", "--rm")] {
            rig.server.command(
                json!({ "command": "start", "runner": { "id": id, "name": name, "launchId": "l", "imageRef": image, "labels": [] } }),
            );
        }
        for command in ["stop", "retire", "cleanup"] {
            rig.server.command(json!({ "command": command, "runnerId": "$(reboot)" }));
        }
        rig.server.command(json!({ "command": "a-command-of-a-later-version", "runnerId": A }));
        until("all were answered", || rig.server.to("/poll").len() >= 9).await;
        assert_eq!(rig.lines.borrow().iter().filter(|line| *line == "Ignoring a start command with unexpected values.").count(), 3);
        let made: Vec<String> = rig.mac.lines()[before..].to_vec();
        assert!(
            made.iter().all(|line| line.starts_with("docker ps -a --filter label=running-man.runner --format")
                || line.starts_with("docker context")
                || line.starts_with("docker info")),
            "{made:?}"
        );
        assert!(rig.server.to("/claim").is_empty() && rig.server.to("/events").is_empty());
        rig.finish().await.unwrap();
    });
}

// inventory: B-110 B-116
#[test]
fn handles_stop() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        rig.server.command(json!({ "command": "stop", "runnerId": A }));
        rig.events(A, &["container_started", "container_exited", "cleanup"]).await;
        assert_eq!(rig.server.to("/events")[1].body["exitCode"], 137);
        assert!(rig.said("rm-one: Stop requested."));
        // Found by the mark, removed by id.
        assert!(rig.mac.lines().iter().any(|line| line == "docker rm -f c1"));
        assert!(!rig.mac.lines().iter().any(|line| line.starts_with("docker rm") && line.contains("rm-one")));
        rig.finish().await.unwrap();
    });
}

// inventory: B-111
#[test]
fn a_stop_for_a_runner_nobody_is_looking_after_removes_and_reports_it() {
    run_local(async {
        let rig = Rig::new();
        rig.server.on("/reconcile", |_| {
            Some(Answer::Json(200, json!({ "reconciliationId": "rec_1", "state": "x", "decisions": [], "cancelled": [] })))
        });
        rig.mac.place("rm-old", B, Some(HOST), None);
        rig.start();
        rig.reconciled(1).await;
        rig.server.command(json!({ "command": "stop", "runnerId": B }));
        rig.events(B, &["container_exited", "cleanup"]).await;
        assert_eq!(rig.server.to("/events")[0].body, json!({ "type": "container_exited", "exitCode": 137 }));
        assert!(!rig.mac.has_container_of(B));
        rig.finish().await.unwrap();
    });
}

// inventory: B-118 B-005
#[test]
fn a_stop_of_the_engine_removes_the_active_container_and_reports_it_first() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        assert_eq!(rig.finish().await, Ok(()));
        assert_eq!(rig.server.events_of(A), ["container_started", "container_exited", "cleanup"]);
        assert!(rig.mac.container_names().is_empty());
        assert!(rig.said("Stopping: removing the active runner containers first."));
    });
}

// inventory: B-119
#[test]
fn a_stop_while_idle_in_a_held_poll_ends_run_at_once() {
    run_local(async {
        let rig = Rig::running().await;
        rig.server.on("/poll", |_| Some(Answer::Hang));
        until("a poll that will not be answered is under way", || rig.server.to("/poll").len() >= 3).await;
        let before = tokio::time::Instant::now();
        assert_eq!(rig.finish().await, Ok(()));
        assert_eq!(before.elapsed().as_millis(), 0, "the request under way is abandoned, not waited for");
    });
}

// inventory: B-120
#[test]
fn an_engine_command_under_way_does_not_delay_the_stop_unless_it_belongs_to_a_runner() {
    run_local(async {
        // Measuring: `docker info` never answers.
        let rig = Rig::running().await;
        rig.mac.hang("docker info");
        let measured = rig.mac.count("docker info");
        until("the next measurement is under way", || rig.mac.count("docker info") > measured).await;
        let before = tokio::time::Instant::now();
        assert_eq!(rig.finish().await, Ok(()));
        assert_eq!(before.elapsed().as_millis(), 0);
        // What was cut short was sent nowhere as a measurement.
        assert!(
            rig.server
                .to("/poll")
                .iter()
                .all(|poll| poll.body["engine"].is_null() || poll.body["engine"]["facts"]["architecture"] == "aarch64")
        );

        // A start being checked: its pull never answers. Nothing was claimed, so nothing is owed.
        let rig = Rig::running().await;
        rig.mac.images.borrow_mut().get_mut(DEFAULT_IMAGE).unwrap().local = None;
        rig.mac.hang("docker pull");
        rig.server.start(A, "rm-one");
        until("the pull is under way", || rig.mac.count("docker pull") == 1).await;
        let before = tokio::time::Instant::now();
        assert_eq!(rig.finish().await, Ok(()));
        assert_eq!(before.elapsed().as_millis(), 0);
        assert!(rig.said("rm-one: Stopped before launch."));
        assert!(rig.server.to("/claim").is_empty());

        // Only measurements and listings can be ended: nothing that belongs to a runner.
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        rig.finish().await.unwrap();
        for call in rig.mac.calls.borrow().iter() {
            let line = call.line();
            let of_a_runner = [
                "docker run --rm --name",
                "docker rm -f",
                "docker network create --label running-man.runner",
                "docker network rm",
                "docker wait",
                "docker top",
            ]
            .iter()
            .any(|prefix| line.starts_with(prefix));
            if of_a_runner {
                assert!(!call.cancellable, "{line}");
            }
        }
    });
}

// inventory: B-116
#[test]
fn reports_a_cleanup_that_did_not_succeed_then_handles_the_retry() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        rig.mac.stuck.set(true);
        rig.server.command(json!({ "command": "stop", "runnerId": A }));
        until("the stop was tried", || rig.mac.count("docker rm -f") >= 1).await;
        assert!(rig.mac.has_container_of(A));
        rig.mac.stuck.set(false);
        // The container ends by itself; the listing after it finds nothing left.
        rig.mac.stuck.set(true);
        let placed = rig.mac.place("rm-stray", A, Some(HOST), Some(0));
        rig.mac.exit_runner(0, Some("rm-one"));
        until("an incomplete cleanup is reported", || rig.server.to("/events").iter().any(|event| event.body["containerRemoved"] == false))
            .await;
        let cleanup = rig.server.to("/events").into_iter().find(|event| event.body["type"] == "cleanup").unwrap();
        assert_eq!(cleanup.body["detail"], "1 container(s) still present");
        assert!(rig.said("rm-one: Cleanup incomplete: 1 container(s) still present"));
        rig.mac.stuck.set(false);
        rig.server.command(json!({ "command": "cleanup", "runnerId": A }));
        until("the retry removes it", || rig.server.to("/events").iter().any(|event| event.body["containerRemoved"] == true)).await;
        assert!(!rig.mac.lines().iter().any(|line| line == "docker rm -f rm-stray"), "removed by id ({})", placed.id);
        rig.finish().await.unwrap();
    });
}

// inventory: B-121
#[test]
fn stops_with_an_explanation_once_the_credential_is_refused() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        rig.server.on("/poll", |_| Some(Answer::Json(401, json!({ "error": "unauthorized" }))));
        assert_eq!(rig.ended().await, Err(RunError::CredentialRefused));
        assert_eq!(
            RunError::CredentialRefused.to_string(),
            "The server no longer accepts this Mac's credential. Run `unpair`, then pair again."
        );
        assert!(rig.mac.container_names().is_empty(), "every active runner is stopped first");
        assert!(!rig.seen.contacts.borrow().last().unwrap().0);
    });
}

// inventory: B-093 B-092
#[test]
fn runs_a_start_that_arrives_while_the_previous_launch_is_still_winding_down() {
    run_local(async {
        let rig = Rig::running().await;
        rig.limit.set(2);
        rig.up(A, "rm-one").await;
        // The server does not answer the report of how the first ended.
        let gate = rm_engine::run::Flag::default();
        let held = gate.clone();
        rig.server.on(&format!("/runners/{A}/events"), move |request| {
            (request.body["type"] == "container_exited").then(|| Answer::When(held.clone(), Box::new(Answer::Status(204))))
        });
        rig.mac.exit_runner(0, None);
        until("the exit is being reported", || rig.server.events_of(A).len() == 2).await;
        rig.up(B, "rm-two").await;
        assert_eq!(rig.mac.container_names(), ["rm-two"]);
        gate.set();
        rig.events(A, &["container_started", "container_exited", "cleanup"]).await;
        rig.finish().await.unwrap();
    });
}

// inventory: B-185 B-180 B-135
#[test]
fn keeps_how_a_run_ended_while_the_server_is_unreachable_and_sends_it_in_order_afterwards() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        rig.server.on("", |_| Some(Answer::Fail("connection refused".into())));
        rig.mac.exit_runner(3, None);
        until("it gives up for now", || rig.said("Cannot report cleanup yet. It is kept and will be sent when the server answers.")).await;
        assert!(rig.said("Cannot report container_exited yet."));
        {
            use rm_engine::journal::Journal;
            let kept: Vec<&str> = rig.journal.entries().iter().map(|entry| entry.event.kind()).collect::<Vec<_>>();
            assert_eq!(kept, ["container_exited", "cleanup"]);
        }
        // Four attempts each, with a growing wait, and never the removal before the exit.
        let tried = rig.server.to(&format!("/runners/{A}/events"));
        assert_eq!(tried.iter().filter(|request| request.body["type"] == "container_exited").count(), 4 + 4);
        assert_eq!(tried.iter().filter(|request| request.body["type"] == "cleanup").count(), 0);
        assert_eq!(rig.lines.borrow().iter().filter(|line| line.starts_with("Cannot reach the server")).count(), 1);

        rig.server.clear_handlers();
        until("both arrive", || rig.journal_is_empty()).await;
        assert!(rig.said("Back in contact."));
        let arrived: Vec<String> = rig.server.events_of(A).into_iter().rev().take(2).rev().collect();
        assert_eq!(arrived, ["container_exited", "cleanup"]);
        rig.finish().await.unwrap();
    });
}

// inventory: B-132 B-133 B-134
#[test]
fn backs_off_from_an_unreachable_server_and_from_answers_that_are_not_the_servers() {
    run_local(async {
        // The unit of the delays is the real one here: 1 s doubling to 30 s.
        let rig = Rig::with(FakeMac::new(), 1000);
        rig.start();
        rig.reconciled(1).await;
        // The poll under way when this is set is still answered by the server; every one after it is not.
        let before = rig.server.to("/poll").len();
        rig.server.on("/poll", |_| Some(Answer::Raw(200, b"<html>Sign in</html>".to_vec())));
        let started = tokio::time::Instant::now();
        let mut at = Vec::new();
        for attempt in 1..=7 {
            until("the next attempt", || rig.server.to("/poll").len() >= before + attempt).await;
            at.push(started.elapsed().as_millis() as u64);
        }
        let gaps: Vec<u64> = at.windows(2).map(|pair| pair[1] - pair[0]).collect();
        // With `random` at 0.5 there is no jitter: exactly the schedule.
        assert_eq!(gaps, [1000, 2000, 4000, 8000, 16000, 30000]);
        assert_eq!(
            rig.lines
                .borrow()
                .iter()
                .filter(|line| line.starts_with("Cannot reach the server: Something other than Running Man answered."))
                .count(),
            1
        );
        assert!(!rig.seen.contacts.borrow().last().unwrap().0);

        // A redirect is never followed, and a request that is not answered is given up after 45 s.
        rig.server.clear_handlers();
        until("back", || rig.said("Back in contact.")).await;
        rig.server.on("/poll", |_| Some(Answer::Raw(302, Vec::new())));
        until("refused", || rig.seen.contacts.borrow().last().unwrap().1.contains("redirect")).await;
        rig.server.clear_handlers();
        rig.server.on("/poll", |_| Some(Answer::Hang));
        until("timed out", || rig.seen.contacts.borrow().last().unwrap().1 == "The request timed out.").await;
        rig.finish().await.unwrap();
    });
}

// inventory: B-039
#[test]
fn says_each_contact_to_whoever_keeps_it_for_status() {
    run_local(async {
        let rig = Rig::running().await;
        until("a poll was answered", || rig.seen.contacts.borrow().iter().any(|(ok, message)| *ok && message == "connected")).await;
        rig.server.on("/poll", |_| Some(Answer::Json(503, json!({ "error": "unavailable", "message": "Starting up." }))));
        until("a failure is said", || rig.seen.contacts.borrow().last().unwrap() == &(false, "Starting up.".to_string())).await;
        rig.server.clear_handlers();
        until("and the recovery", || rig.seen.contacts.borrow().last().unwrap().0).await;
        assert_eq!(rig.engine.view().contact, Some(true));
        rig.finish().await.unwrap();
    });
}

// inventory: B-095
#[test]
fn keeps_each_of_several_runners_on_its_own_network_with_its_own_registration() {
    run_local(async {
        let rig = Rig::running().await;
        rig.limit.set(3);
        for (id, name) in [(A, "rm-one"), (B, "rm-two"), (C, "rm-three")] {
            rig.up(id, name).await;
        }
        let runs = rig.mac.runner_runs();
        assert_eq!(runs.len(), 3);
        let mut networks = Vec::new();
        let mut secrets = Vec::new();
        for (run, id) in runs.iter().zip([A, B, C]) {
            let network = run.argv[run.argv.iter().position(|arg| arg == "--network").unwrap() + 1].clone();
            assert_eq!(network, format!("rm-{id}"));
            networks.push(network);
            secrets.push(run.env[0].1.clone());
        }
        networks.dedup();
        secrets.dedup();
        assert_eq!((networks.len(), secrets.len()), (3, 3));
        assert_eq!(rig.server.to("/poll").last().unwrap().body["maxRunners"], 3);
        // One ends; the others are untouched.
        rig.mac.exit_runner(0, Some("rm-two"));
        rig.events(B, &["container_started", "container_exited", "cleanup"]).await;
        assert_eq!(rig.mac.container_names(), ["rm-one", "rm-three"]);
        assert_eq!(*rig.mac.networks.borrow(), [format!("rm-{A}"), format!("rm-{C}")]);
        rig.finish().await.unwrap();
        assert!(rig.mac.container_names().is_empty());
    });
}

// inventory: B-100 B-101 B-104 B-105
#[test]
fn declines_a_start_beyond_the_limit_without_claiming_it_and_a_lowered_limit_removes_nothing() {
    run_local(async {
        let rig = Rig::running().await;
        rig.limit.set(2);
        rig.up(A, "rm-one").await;
        rig.up(B, "rm-two").await;
        rig.limit.set(1);
        until("the server is told", || rig.server.to("/poll").last().unwrap().body["maxRunners"] == 1).await;
        assert_eq!(rig.mac.container_names(), ["rm-one", "rm-two"], "lowering the limit removes nothing by itself");
        rig.server.start(C, "rm-three");
        rig.events(C, &["declined"]).await;
        assert_eq!(rig.server.to(&format!("/runners/{C}/events"))[0].body, json!({ "type": "declined", "reason": "local_limit" }));
        assert!(rig.said("rm-three: Declined: this Mac allows at most 1 runner(s) at once."));
        assert_eq!(rig.server.to("/claim").len(), 2);
        // A container with the mark that this process did not start counts too.
        rig.finish().await.unwrap();
    });
}

// inventory: B-102
#[test]
fn a_limit_lowered_while_a_start_is_being_checked_still_holds() {
    run_local(async {
        let rig = Rig::running().await;
        rig.limit.set(2);
        rig.up(A, "rm-one").await;
        // The owner lowers the limit while the second start's checks are under way.
        let limit = rig.limit.clone();
        rig.mac.before("docker run --rm --platform linux/arm64 --network none", move |_| limit.set(1));
        rig.server.start(B, "rm-two");
        rig.events(B, &["declined"]).await;
        assert_eq!(rig.server.to("/claim").len(), 1);
        assert_eq!(rig.mac.runner_runs().len(), 1);
        rig.finish().await.unwrap();
    });
}

// inventory: B-103
#[test]
fn starts_nothing_while_the_containers_already_there_cannot_be_counted() {
    run_local(async {
        let rig = Rig::running().await;
        // The listing works when the start arrives, and not when it is looked at again after the checks.
        rig.mac.before("docker run --rm --platform linux/arm64 --network none", |mac| {
            mac.fail("docker ps -a --filter label=running-man.runner --format", "Cannot connect")
        });
        rig.server.start(A, "rm-one");
        rig.events(A, &["declined"]).await;
        assert!(rig.said("rm-one: Declined: the containers already here cannot be counted."));
        assert!(rig.server.to("/claim").is_empty());
        rig.mac.heal("docker ps -a --filter label=running-man.runner --format");
        rig.finish().await.unwrap();
    });
}

// inventory: B-112 B-114
#[test]
fn retires_an_idle_runner_but_never_one_with_a_job_process() {
    run_local(async {
        let rig = Rig::running().await;
        rig.limit.set(2);
        rig.up(A, "rm-one").await;
        rig.up(B, "rm-two").await;
        rig.mac.job_running.borrow_mut().insert(A.to_string());
        rig.server.command(json!({ "command": "retire", "runnerId": A }));
        rig.events(A, &["container_started", "retire_declined"]).await;
        assert_eq!(rig.server.to(&format!("/runners/{A}/events"))[1].body["reason"], "job_running");
        assert!(rig.said("rm-one: Not retiring: a job is running."));
        assert!(rig.mac.has_container_of(A));

        // When it cannot be told, it is not retired either.
        *rig.mac.top_output.borrow_mut() = Some("something unexpected\n".into());
        rig.server.command(json!({ "command": "retire", "runnerId": B }));
        rig.events(B, &["container_started", "retire_declined"]).await;
        assert_eq!(rig.server.to(&format!("/runners/{B}/events"))[1].body["reason"], "cannot_tell");

        *rig.mac.top_output.borrow_mut() = None;
        rig.server.command(json!({ "command": "retire", "runnerId": B }));
        rig.events(B, &["container_started", "retire_declined", "container_exited", "cleanup"]).await;
        assert!(rig.said("rm-two: Retiring the idle runner."));
        assert_eq!(rig.mac.container_names(), ["rm-one"]);
        rig.finish().await.unwrap();
    });
}

// inventory: B-130 B-131 B-140
#[test]
fn sends_what_the_engine_lists_not_what_it_remembers_and_measures_the_engine_at_most_every_30_seconds() {
    run_local(async {
        let rig = Rig::running().await;
        rig.up(A, "rm-one").await;
        until("the poll shows it", || {
            rig.server.to("/poll").last().unwrap().body["runners"] == json!([{ "runnerId": A, "container": "running" }])
        })
        .await;
        let poll = rig.server.to("/poll").last().unwrap().body.clone();
        assert_eq!(poll["workerVersion"], rm_protocol::VERSION);
        assert_eq!(poll["sessionId"], "session-of-this-test");
        assert_eq!(poll["inventoryOk"], true);

        rig.mac.fail("docker ps", "Cannot connect to the Docker daemon");
        until("it says that it cannot list", || rig.server.to("/poll").last().unwrap().body["inventoryOk"] == false).await;
        // The launch it knows of is said to have no container that could be seen: never a removal.
        assert_eq!(rig.server.to("/poll").last().unwrap().body["runners"], json!([{ "runnerId": A, "container": "absent" }]));
        assert_eq!(rig.server.events_of(A), ["container_started"]);
        rig.mac.heal("docker ps");

        let measured = |rig: &Rig| rig.server.to("/poll").iter().filter(|poll| !poll.body["engine"].is_null()).count();
        let first = measured(&rig);
        // However many polls there are in 25 seconds, at most one of them carries a measurement.
        tokio::time::sleep(std::time::Duration::from_millis(25_000)).await;
        let later = measured(&rig);
        assert!(rig.server.to("/poll").len() > 100 && later - first <= 1, "{first} then {later}");
        tokio::time::sleep(std::time::Duration::from_millis(31_000)).await;
        assert!(measured(&rig) > later);
        assert_eq!(
            rig.server.to("/poll").iter().rev().find(|poll| !poll.body["engine"].is_null()).unwrap().body["engine"]["facts"]["architecture"],
            "aarch64"
        );
        rig.finish().await.unwrap();
    });
}

// inventory: B-163 B-166 B-072 B-077
#[test]
fn measures_isolation_with_the_checks_not_with_each_launch_and_says_which_engine_it_was_measured_with() {
    run_local(async {
        let rig = Rig::running().await;
        rig.limit.set(2);
        rig.mac.cross_network.set(CrossNetwork::Refused);
        rig.server.command(json!({ "command": "check", "imageRef": DEFAULT_IMAGE }));
        until("the check arrives", || rig.server.to("/checks").len() == 1).await;
        let check = rig.server.to("/checks")[0].body.clone();
        assert_eq!(check["trigger"], "requested");
        assert_eq!(check["imageRef"], DEFAULT_IMAGE);
        assert_eq!(check["isolation"]["result"], "not_isolated");
        assert_eq!(check["verification"]["runnerBinary"]["elfMachine"], "b7 00");
        assert!(rig.said("(same network: "), "{}", rig.output());
        let (isolation, engine) = rig.seen.isolations.borrow()[0].clone();
        assert_eq!(isolation.result.as_str(), "not_isolated");
        assert_eq!(engine.context_name.as_deref(), Some("desktop-linux"));
        assert_eq!(engine.server_version.as_deref(), Some("29.1.0"));
        // Everything the probe made is gone, and it ran only the verified image, marked as a probe.
        assert!(rig.mac.probe_containers.borrow().is_empty() && rig.mac.probe_networks.borrow().is_empty());
        for line in rig.mac.lines().iter().filter(|line| line.contains("running-man.probe=")) {
            assert!(
                !line.contains("running-man.runner") && !line.contains(" -e ") && !line.contains("-v ") && !line.contains("--privileged"),
                "{line}"
            );
            if line.starts_with("docker run") {
                assert!(line.contains(&format!("sha256:{}", "a".repeat(64))), "{line}");
            }
        }
        let probes = rig.mac.count("docker network create --label running-man.probe=");
        assert_eq!(probes, 2);

        rig.up(A, "rm-one").await;
        rig.up(B, "rm-two").await;
        assert_eq!(rig.mac.count("docker network create --label running-man.probe="), probes, "no probe for a launch");
        // Said once while it stays the same.
        rig.server.command(json!({ "command": "check", "imageRef": DEFAULT_IMAGE }));
        until("the second check arrives", || rig.server.to("/checks").len() == 2).await;
        assert_eq!(rig.lines.borrow().iter().filter(|line| line.contains("(same network: ")).count(), 1);
        rig.finish().await.unwrap();
    });
}

// inventory: B-076 B-075
#[test]
fn sweeps_what_a_probe_left_behind_when_run_starts_and_leaves_one_that_is_under_way() {
    run_local(async {
        let rig = Rig::new();
        let now = 1_700_000_000_000u64;
        rig.mac.probe_networks.borrow_mut().extend([
            ("rm-probe-old-a".to_string(), (now - 6 * 60_000).to_string()),
            ("rm-probe-new-a".to_string(), (now - 1000).to_string()),
            ("rm-probe-odd-a".to_string(), "".to_string()),
        ]);
        rig.mac.probe_containers.borrow_mut().push(("p-old".into(), (now - 6 * 60_000).to_string(), "elsewhere".into()));
        rig.start();
        rig.reconciled(1).await;
        assert_eq!(*rig.mac.probe_networks.borrow(), [("rm-probe-new-a".to_string(), (now - 1000).to_string())]);
        assert!(rig.mac.probe_containers.borrow().is_empty());
        let lines = rig.mac.lines();
        let swept = lines.iter().position(|line| line == "docker rm -f p-old").unwrap();
        assert!(swept < lines.iter().position(|line| line.starts_with("docker context")).unwrap(), "before anything else");
        rig.finish().await.unwrap();
        settle().await;
    });
}
