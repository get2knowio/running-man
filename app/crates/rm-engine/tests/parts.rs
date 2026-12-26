//! The engine's parts, each against the fake Mac: measuring, the isolation
//! probe, the journal, the state files, the credential, `cleanup`, the client,
//! and the list of commands the engine may run.
#![allow(clippy::unwrap_used)]

mod common;

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;

use common::{A, B, HOST, TOKEN};
use rm_engine::cleanup::{CleanupResult, cleanup};
use rm_engine::client::{ApiError, WorkerClient};
use rm_engine::credential::load_credential;
use rm_engine::docker::{Docker, args};
use rm_engine::facts::{MeasureOptions, collect_facts, describe_host, measure_image_id};
use rm_engine::isolation::{IsolationOptions, measure_isolation};
use rm_engine::journal::{FileJournal, Journal};
use rm_engine::limits::{limit_path, read_limit, write_limit};
use rm_engine::log::{LogSink, last_lines};
use rm_engine::state::{self, EngineKey, LastIsolation, TokenStore};
use rm_platform::macos::Keychain;
use rm_protocol::isolation::{Isolation, IsolationResult};
use rm_protocol::secret::{HostToken, PairingCode};
use rm_protocol::verification::{CheckId, evaluate};
use rm_protocol::wire::RunnerEvent;
use rm_testing::mac::{CrossNetwork, DEFAULT_IMAGE, FAKE_UUID};
use rm_testing::{Answer, FakeClocks, FakeMac, FakeServer, run_local};
use serde_json::json;

fn home(name: &str) -> PathBuf {
    let home = std::env::temp_dir().join(format!("rm-engine-parts-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    home
}

fn options() -> MeasureOptions<'static> {
    MeasureOptions { image_ref: DEFAULT_IMAGE, docker_host: None, process_arch: "arm64" }
}

fn docker(mac: &Rc<FakeMac>) -> Docker {
    Docker::new(mac.clone())
}

// ── Measuring ────────────────────────────────────────────────────────────�

// inventory: B-050 B-051 B-052 B-053 B-211
#[test]
fn a_ready_mac_measures_ready_by_these_commands_and_no_others() {
    run_local(async {
        let mac = FakeMac::new();
        let facts = collect_facts(&docker(&mac), &MeasureOptions { docker_host: Some("unix:///elsewhere.sock"), ..options() }).await;
        assert!(evaluate(&facts).pass, "{:?}", evaluate(&facts).reasons);
        assert_eq!(facts.host.hw_optional_arm64.as_deref(), Some("1"));
        assert_eq!(facts.host.process_arch.as_deref(), Some("arm64"));
        assert_eq!(facts.host.proc_translated.as_deref(), Some("0"));
        assert_eq!(facts.engine.context_name.as_deref(), Some("desktop-linux"));
        assert_eq!(facts.engine.docker_host_env.as_deref(), Some("unix:///elsewhere.sock"));
        assert_eq!(facts.image.architecture.as_deref(), Some("arm64"));
        assert_eq!(facts.runner_binary.elf_machine.as_deref(), Some("b7 00"));
        assert_eq!(facts.runner_binary.container_uname_m.as_deref(), Some("aarch64"));
        assert!(facts.errors.is_empty());
        let image = format!("sha256:{}", "a".repeat(64));
        assert_eq!(
            mac.lines(),
            [
                "sysctl -n hw.optional.arm64".to_string(),
                "uname -m".into(),
                "sysctl -n sysctl.proc_translated".into(),
                "sysctl -n machdep.cpu.brand_string".into(),
                "docker context inspect --format {{json .}}".into(),
                "docker info --format {{json .}}".into(),
                format!("docker image inspect --format {{{{json .}}}} {DEFAULT_IMAGE}"),
                format!(
                    "docker run --rm --platform linux/arm64 --network none --entrypoint /bin/sh {image} -c {}",
                    args::probe(&image).last().unwrap()
                ),
            ]
        );
    });
}

// inventory: B-050 B-054 B-055
#[test]
fn nothing_is_pulled_or_run_on_a_machine_or_engine_that_already_failed() {
    run_local(async {
        // An Intel Mac has no such sysctl: that absence is the measurement, not an error.
        let mac = FakeMac::new();
        *mac.hw_optional_arm64.borrow_mut() = None;
        *mac.proc_translated.borrow_mut() = None;
        *mac.uname_m.borrow_mut() = "x86_64".into();
        let facts = collect_facts(&docker(&mac), &options()).await;
        assert!(!evaluate(&facts).pass);
        assert!(facts.errors.is_empty(), "{:?}", facts.errors);
        assert_eq!(mac.count("docker image") + mac.count("docker pull") + mac.count("docker run"), 0);

        // A remote engine named by an ARM64-looking context is still refused: nothing is read from a name.
        let mac = FakeMac::new();
        *mac.endpoint.borrow_mut() = "tcp://arm64-builder.example:2376".into();
        let facts = collect_facts(&docker(&mac), &options()).await;
        assert!(evaluate(&facts).reasons.iter().any(|reason| reason.check == CheckId::EngineLocation));
        assert_eq!(mac.count("docker image") + mac.count("docker pull") + mac.count("docker run"), 0);

        // An engine that does not answer: recorded with what it said, and nothing more is tried.
        let mac = FakeMac::new();
        mac.fail("docker info", "Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?");
        let facts = collect_facts(&docker(&mac), &options()).await;
        assert_eq!(facts.errors[0].check, CheckId::EngineArchitecture);
        assert!(facts.errors[0].message.starts_with("docker info: Cannot connect to the Docker daemon"));
        assert_eq!(mac.count("docker image"), 0);
    });
}

// inventory: B-052 B-055
#[test]
fn an_absent_image_is_pulled_for_linux_arm64_only_and_a_failed_pull_is_recorded() {
    run_local(async {
        let mac = FakeMac::new();
        mac.images.borrow_mut().get_mut(DEFAULT_IMAGE).unwrap().local = None;
        let facts = collect_facts(&docker(&mac), &options()).await;
        assert!(evaluate(&facts).pass);
        assert_eq!(mac.count(&format!("docker pull --platform linux/arm64 {DEFAULT_IMAGE}")), 1);
        assert_eq!(mac.count("docker pull"), 1);

        let mac = FakeMac::new();
        mac.images
            .borrow_mut()
            .insert("example.com/amd64-only:1".into(), rm_testing::mac::FakeImage { local: None, remote: vec!["amd64".into()] });
        let facts = collect_facts(&docker(&mac), &MeasureOptions { image_ref: "example.com/amd64-only:1", ..options() }).await;
        assert_eq!(facts.image.present, Some(false));
        assert!(facts.image.pull_error.as_deref().unwrap().contains("no matching manifest for linux/arm64"));
        assert_eq!(mac.count("docker run"), 0, "nothing is probed without a verified image");
        assert!(!evaluate(&facts).pass);

        // The image is arm64 and the program inside it is not.
        let mac = FakeMac::new();
        *mac.binary_elf.borrow_mut() = " 3e 00".into();
        let facts = collect_facts(&docker(&mac), &options()).await;
        assert!(evaluate(&facts).reasons.iter().any(|reason| reason.check == CheckId::RunnerBinary));
    });
}

// inventory: B-025 B-223 B-063
#[test]
fn the_description_of_the_mac_holds_a_hash_of_the_hardware_id_never_the_id() {
    run_local(async {
        let mac = FakeMac::new();
        let host = describe_host(&docker(&mac), "0.4.0").await.unwrap();
        let sent = serde_json::to_string(&host).unwrap();
        assert!(!sent.contains(FAKE_UUID));
        assert_eq!(host.hardware_id_hash.len(), 64);
        assert_eq!(
            serde_json::to_value(&host).unwrap(),
            json!({
                "displayName": "Build-Mac.local", "hardwareIdHash": host.hardware_id_hash, "model": "Mac14,12", "chip": "Apple M2",
                "osVersion": "15.1", "hwArch": "arm64", "workerVersion": "0.4.0",
            })
        );
        mac.fail("ioreg", "no");
        assert_eq!(describe_host(&docker(&mac), "0.4.0").await.unwrap_err(), "Could not read this Mac's hardware UUID (ioreg).");

        assert_eq!(measure_image_id(&docker(&mac), DEFAULT_IMAGE).await, Some(format!("sha256:{}", "a".repeat(64))));
        assert_eq!(measure_image_id(&docker(&mac), "example.com/absent:1").await, None);
        assert_eq!(mac.count("docker pull") + mac.count("docker run"), 0);
    });
}

// ── The isolation probe ──────────────────────────────────────────────────────

async fn probe(mac: &Rc<FakeMac>) -> Isolation {
    let image = format!("sha256:{}", "a".repeat(64));
    measure_isolation(&docker(mac), &IsolationOptions { image_id: &image, now: 1_700_000_000_000, tag: Some("t1") }).await
}

// inventory: B-070 B-071 B-072 B-074
#[test]
fn the_probe_measures_judges_and_removes_what_it_made() {
    run_local(async {
        for (met, result) in [
            (CrossNetwork::Timeout, IsolationResult::Isolated),
            (CrossNetwork::NoRoute, IsolationResult::Isolated),
            (CrossNetwork::Refused, IsolationResult::NotIsolated),
            (CrossNetwork::Connected, IsolationResult::NotIsolated),
        ] {
            let mac = FakeMac::new();
            mac.cross_network.set(met);
            assert_eq!(probe(&mac).await.result, result);
            assert!(mac.probe_containers.borrow().is_empty() && mac.probe_networks.borrow().is_empty());
        }
        let mac = FakeMac::new();
        probe(&mac).await;
        let image = format!("sha256:{}", "a".repeat(64));
        let lines = mac.lines();
        let made: Vec<&String> = lines.iter().filter(|line| !line.contains(" --filter ")).collect();
        assert_eq!(made[0], "docker network create --label running-man.probe=1700000000000 rm-probe-t1-a");
        assert_eq!(made[1], "docker network create --label running-man.probe=1700000000000 rm-probe-t1-b");
        assert_eq!(
            *made[2],
            format!(
                "docker run -d --rm --platform linux/arm64 --label running-man.probe=1700000000000 --network rm-probe-t1-a --entrypoint /bin/sh {image} -c sleep 60"
            )
        );
        assert_eq!(made[3], "docker inspect --format {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}} p1");
        assert!(made[4].contains("--network rm-probe-t1-a") && made[4].ends_with(" probe 172.30.0.2 9"));
        assert!(made[5].contains("--network rm-probe-t1-b") && made[5].ends_with(" probe 172.30.0.2 9"));
        // By id, the container before the networks.
        assert_eq!(made[6..], ["docker rm -f p1", "docker network rm rm-probe-t1-a", "docker network rm rm-probe-t1-b"]);
    });
}

// inventory: B-073 B-074
#[test]
fn a_probe_that_cannot_be_made_is_unknown_and_still_leaves_nothing() {
    run_local(async {
        let mac = FakeMac::new();
        mac.fail("docker inspect", "Error: No such object");
        let measured = probe(&mac).await;
        assert_eq!(measured.result, IsolationResult::Unknown);
        assert!(measured.observed.starts_with("docker inspect (peer address):"), "{}", measured.observed);
        assert!(mac.probe_containers.borrow().is_empty() && mac.probe_networks.borrow().is_empty());
        assert_eq!(mac.count("docker run --rm"), 0, "nothing is tried towards an address that was not read");

        let mac = FakeMac::new();
        mac.fail("docker network create --label running-man.probe=1700000000000 rm-probe-t1-b", "pool exhausted");
        let measured = probe(&mac).await;
        assert_eq!((measured.result, measured.observed.as_str()), (IsolationResult::Unknown, "docker network create: pool exhausted"));
        assert!(mac.probe_networks.borrow().is_empty());

        let mac = FakeMac::new();
        mac.fail("docker run -d", "no space left on device");
        assert_eq!(probe(&mac).await.observed, "docker run (peer): no space left on device");
        assert!(mac.probe_networks.borrow().is_empty());
    });
}

// ── The journal ────────────────────────────────────────────────────────────�

fn quiet() -> rm_engine::Log {
    Rc::new(|_| {})
}

// inventory: B-180 B-181 B-184 B-220
#[test]
fn outcomes_are_on_disk_scrubbed_before_anything_is_sent_and_come_back_after_a_restart() {
    run_local(async {
        let home = home("journal");
        let journal = FileJournal::open(&home, quiet());
        // What a launch configuration looks like: one long run of base64.
        let jit = &"eyJhbGciOiJSUzI1NiIs".repeat(20);
        assert!(rm_protocol::scrub::holds_secret(jit));
        let first = journal
            .append(A, RunnerEvent::StartFailed { reason: format!("docker: bad value {jit} for Authorization: Bearer {TOKEN}") }, 5)
            .await;
        journal.append(A, RunnerEvent::Cleanup { container_removed: false, detail: Some(format!("token={TOKEN}")) }, 6).await;
        journal.append(B, RunnerEvent::ContainerExited { exit_code: None }, 7).await;
        let path = state::journal_path(&home);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains(jit) && !text.contains(TOKEN), "{text}");
        assert!(text.contains("[redacted]"));
        assert_eq!(rm_platform::fs::mode(&path).map(|mode| mode & 0o777).unwrap_or(0o600), 0o600);
        // The same two-space JSON 0.4.0 writes, so either program reads the other's.
        assert!(
            text.starts_with("[\n  {\n    \"runnerId\": \"rnr_aaaaaaaaaaaaaaaa\",\n    \"event\": {\n      \"type\": \"start_failed\","),
            "{text}"
        );
        assert!(text.contains("\"exitCode\": null") && text.ends_with("]\n"));

        journal.remove(&first).await;
        let again = FileJournal::open(&home, quiet());
        let kinds: Vec<&str> = again.entries().iter().map(|entry| entry.event.kind()).collect::<Vec<_>>();
        assert_eq!(kinds, ["cleanup", "container_exited"]);
        assert_eq!(again.entries()[1].at, 7);

        std::fs::write(&path, "{ not json").unwrap();
        let said = Rc::new(RefCell::new(Vec::new()));
        let log = said.clone();
        let empty = FileJournal::open(&home, Rc::new(move |line: &str| log.borrow_mut().push(line.to_string())));
        assert!(empty.entries().is_empty());
        assert!(said.borrow()[0].starts_with("Warning: Could not read ") && said.borrow()[0].ends_with("Starting an empty journal."));
    });
}

// inventory: B-182
#[test]
fn at_most_200_outcomes_are_kept_and_a_start_is_given_up_before_an_end() {
    run_local(async {
        let home = home("journal-full");
        let said = Rc::new(RefCell::new(Vec::new()));
        let log = said.clone();
        let journal = FileJournal::open(&home, Rc::new(move |line: &str| log.borrow_mut().push(line.to_string())));
        journal.append("rnr_first", RunnerEvent::ContainerExited { exit_code: Some(0) }, 0).await;
        journal.append("rnr_started", RunnerEvent::ContainerStarted { container_id: "c".into() }, 1).await;
        for index in 0..198 {
            journal.append(&format!("rnr_{index}"), RunnerEvent::ContainerExited { exit_code: Some(1) }, 2).await;
        }
        assert_eq!(journal.entries().len(), 200);
        journal.append("rnr_more", RunnerEvent::ContainerExited { exit_code: Some(2) }, 3).await;
        assert_eq!(journal.entries().len(), 200);
        assert_eq!(*said.borrow(), ["Warning: too many undelivered outcomes; dropping container_started of rnr_started."]);
        journal.append("rnr_more", RunnerEvent::ContainerExited { exit_code: Some(2) }, 4).await;
        assert_eq!(said.borrow()[1], "Warning: too many undelivered outcomes; dropping container_exited of rnr_first.");
    });
}

// ── State files ──────────────────────────────────────────────────────────────

// inventory: B-035 B-036 B-037 B-040 B-013
#[test]
fn state_files_are_those_of_0_4_0_private_whole_and_tolerant_of_what_they_do_not_know() {
    let home = home("state");
    assert_eq!(read_limit(&home).max_runners, 1);
    assert_eq!(read_limit(&home).warning, None);
    write_limit(&home, 4).unwrap();
    assert_eq!(std::fs::read_to_string(limit_path(&home)).unwrap(), "{\n  \"maxRunners\": 4\n}\n");
    assert_eq!(limit_path(&home), home.join(".config/running-man/limits.json"));
    if let Some(mode) = rm_platform::fs::mode(&limit_path(&home)) {
        assert_eq!(mode & 0o777, 0o600);
        assert_eq!(rm_platform::fs::mode(&state::directory(&home)).unwrap() & 0o777, 0o700);
    }
    assert_eq!(write_limit(&home, 9).unwrap_err(), "The limit is a whole number from 1 to 8.");
    assert_eq!(read_limit(&home).max_runners, 4);
    // A key a later version wrote survives a change of the limit.
    std::fs::write(limit_path(&home), r#"{"maxRunners": 2, "somethingNew": {"a": 1}}"#).unwrap();
    write_limit(&home, 3).unwrap();
    let kept: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(limit_path(&home)).unwrap()).unwrap();
    assert_eq!(kept, json!({ "maxRunners": 3, "somethingNew": { "a": 1 } }));
    for bad in ["{\"maxRunners\": 0}", "{\"maxRunners\": 9}", "{\"maxRunners\": \"3\"}", "{\"maxRunners\": 2.5}", "null", "{ half"] {
        std::fs::write(limit_path(&home), bad).unwrap();
        let limit = read_limit(&home);
        assert_eq!(limit.max_runners, 1, "{bad}");
        assert!(limit.warning.unwrap().ends_with("does not hold a whole number from 1 to 8; allowing 1 runner."));
    }

    // A corrupt state file is an error naming the file, never "not paired".
    assert!(state::load_state(&home).unwrap().is_none());
    std::fs::write(state::state_path(&home), "{ half").unwrap();
    let error = state::load_state(&home).unwrap_err();
    assert!(error.starts_with(&format!("Could not read {}", state::state_path(&home).display())), "{error}");

    // An isolation file 0.4.0 wrote has no engine: it says nothing about the engine in use now.
    let isolation_path = home.join(".config/running-man/isolation.json");
    std::fs::write(
        &isolation_path,
        r#"{"result":"isolated","observed":"same network: refused; other network: timeout","at":1700000000000}"#,
    )
    .unwrap();
    let old = state::load_last_isolation(&home).unwrap();
    assert_eq!((old.isolation.result, old.at, old.engine.clone()), (IsolationResult::Isolated, 1_700_000_000_000, None));
    let engine = EngineKey {
        context_name: Some("desktop-linux".into()),
        endpoint: Some("unix:///a.sock".into()),
        server_version: Some("29.1.0".into()),
    };
    assert!(!old.is_of(&engine));
    state::save_last_isolation(&home, &LastIsolation { engine: Some(engine.clone()), ..old }).unwrap();
    let new = state::load_last_isolation(&home).unwrap();
    assert!(new.is_of(&engine));
    // inventory: B-077
    assert!(!new.is_of(&EngineKey { server_version: Some("30.0.0".into()), ..engine.clone() }), "a new engine invalidates the measurement");
    assert!(!new.is_of(&EngineKey { context_name: Some("colima".into()), ..engine }));
    std::fs::write(&isolation_path, r#"{"result":"perhaps","observed":"x","at":1}"#).unwrap();
    assert!(state::load_last_isolation(&home).is_none());

    // Unpairing leaves the machine's own settings.
    std::fs::write(state::state_path(&home), "{}").unwrap();
    std::fs::write(state::journal_path(&home), "[]").unwrap();
    state::delete_state(&home);
    let left: Vec<String> = {
        let mut names: Vec<String> = std::fs::read_dir(state::directory(&home))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    };
    assert_eq!(left, ["isolation.json", "limits.json"]);
}

// inventory: B-034 B-008 B-221
#[test]
fn a_token_an_earlier_version_left_in_the_file_is_moved_to_the_keychain_or_nothing_is_started_from_it() {
    run_local(async {
        let (home, mac) = (home("credential"), FakeMac::new());
        let keychain = Keychain::new(mac.clone());
        assert!(load_credential(&home, &keychain).await.unwrap().is_none());
        let path = state::state_path(&home);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let before =
            format!(r#"{{"url":"https://rm.example","hostId":"{HOST}","token":"{TOKEN}","caCertPath":"/etc/ca.pem","later":true}}"#);
        std::fs::write(&path, &before).unwrap();

        // The Keychain is locked: the file is left exactly as it was.
        *mac.keychain_failure.borrow_mut() = Some("User interaction is not allowed.".into());
        let error = load_credential(&home, &keychain).await.err().unwrap();
        assert!(error.contains("The credential is still in the state file."), "{error}");
        assert!(!error.contains(TOKEN));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);

        *mac.keychain_failure.borrow_mut() = None;
        let loaded = load_credential(&home, &keychain).await.unwrap().unwrap();
        assert_eq!((loaded.token.expose(), loaded.store), (TOKEN, TokenStore::Keychain));
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(!after.contains(TOKEN), "{after}");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&after).unwrap(),
            json!({
                "url": "https://rm.example", "hostId": HOST, "caCertPath": "/etc/ca.pem", "tokenStore": "keychain", "later": true,
            })
        );
        assert_eq!(mac.keychain.borrow().get(&format!("io.get2know.running-man.worker {HOST}")).map(String::as_str), Some(TOKEN));
        assert!(mac.lines().iter().all(|line| !line.contains(TOKEN)));
        // And from then on it is read from there.
        assert_eq!(load_credential(&home, &keychain).await.unwrap().unwrap().token.expose(), TOKEN);
        mac.keychain.borrow_mut().clear();
        assert!(
            load_credential(&home, &keychain).await.err().unwrap().starts_with("The credential is not readable from the login Keychain.")
        );

        // With the file as the store, the Keychain is never asked.
        let calls = mac.calls.borrow().len();
        std::fs::write(&path, format!(r#"{{"url":"https://rm.example","hostId":"{HOST}","token":"{TOKEN}","tokenStore":"file"}}"#))
            .unwrap();
        assert_eq!(load_credential(&home, &keychain).await.unwrap().unwrap().store, TokenStore::File);
        std::fs::write(&path, format!(r#"{{"url":"https://rm.example","hostId":"{HOST}","tokenStore":"file"}}"#)).unwrap();
        assert_eq!(
            load_credential(&home, &keychain).await.err().unwrap(),
            "The state file says it holds the token, and does not. Run `unpair`, then pair again."
        );
        assert_eq!(mac.calls.borrow().len(), calls);
    });
}

// ── `cleanup` ────────────────────────────────────────────────────────────────

// inventory: B-200 B-201 B-203
#[test]
fn cleanup_removes_what_carries_the_mark_by_id_after_a_yes_and_nothing_else() {
    run_local(async {
        let mac = FakeMac::new();
        mac.place("rm-one", A, Some(HOST), None);
        mac.place("rm-two", B, None, Some(0));
        mac.place("rm-looks-like-ours", "", None, None);
        mac.place_network("net-of-a", A);
        mac.probe_networks.borrow_mut().push(("rm-probe-x-a".into(), "1".into()));
        mac.probe_containers.borrow_mut().push(("p9".into(), "1".into(), "rm-probe-x-a".into()));
        let said = RefCell::new(Vec::new());
        let out = |line: &str| said.borrow_mut().push(line.to_string());

        assert_eq!(cleanup(&docker(&mac), &out, async || false).await, CleanupResult::Declined);
        assert_eq!(
            *said.borrow(),
            [
                format!("container c1  running  runner {A}"),
                format!("container c2  exited  runner {B}"),
                format!("network   net-of-a  runner {A}"),
                "container p9  isolation probe".to_string(),
                "network   rm-probe-x-a  isolation probe".to_string(),
                "Nothing was removed.".to_string(),
            ]
        );
        assert_eq!(mac.count("docker rm") + mac.count("docker network rm"), 0);

        said.borrow_mut().clear();
        assert_eq!(cleanup(&docker(&mac), &out, async || true).await, CleanupResult::Done);
        assert_eq!(said.borrow().last().unwrap(), "Removed 3 container(s) and 2 network(s).");
        assert_eq!(mac.container_names(), ["rm-looks-like-ours"], "whatever its name, without the mark it stays");
        let removals: Vec<String> =
            mac.lines().into_iter().filter(|line| line.starts_with("docker rm") || line.starts_with("docker network rm")).collect();
        assert_eq!(
            removals,
            ["docker rm -f c1", "docker rm -f c2", "docker network rm net-of-a", "docker rm -f p9", "docker network rm rm-probe-x-a"]
        );

        said.borrow_mut().clear();
        assert_eq!(cleanup(&docker(&mac), &out, async || panic!("nothing to ask about")).await, CleanupResult::Done);
        assert_eq!(*said.borrow(), ["Nothing on this Mac carries Running Man's mark."]);
    });
}

// inventory: B-202
#[test]
fn cleanup_says_when_something_is_still_there_or_the_engine_did_not_answer() {
    run_local(async {
        let mac = FakeMac::new();
        mac.place("rm-one", A, None, None);
        mac.stuck.set(true);
        let said = RefCell::new(Vec::new());
        let out = |line: &str| said.borrow_mut().push(line.to_string());
        assert_eq!(cleanup(&docker(&mac), &out, async || true).await, CleanupResult::Incomplete);
        assert_eq!(said.borrow().last().unwrap(), "Still present: 1 container(s), 0 network(s).");
        mac.fail("docker network ls", "Cannot connect");
        assert_eq!(cleanup(&docker(&mac), &out, async || true).await, CleanupResult::EngineUnavailable);
        assert_eq!(said.borrow().last().unwrap(), "The container engine did not answer, so nothing could be listed or removed.");
    });
}

// ── The client ────────────────────────────────────────────────────────────�

// inventory: B-022 B-028 B-134
#[test]
fn the_client_refuses_plaintext_and_anything_that_is_not_the_server() {
    run_local(async {
        let server = FakeServer::new();
        for url in ["http://running-man.example", "http://127.0.0.1:3000", "ftp://x", "https://user:pw@running-man.example", "not a url"] {
            let error = WorkerClient::new(url, None, false, server.clone()).err().unwrap();
            assert!(error.starts_with(&format!("Refusing to use {url}: the server URL must be https://")), "{error}");
        }
        assert!(WorkerClient::new("http://127.0.0.1:3000", None, true, server.clone()).is_ok());
        assert!(WorkerClient::new("http://running-man.example", None, true, server.clone()).is_err());

        let client = WorkerClient::new("https://running-man.example/", Some(HostToken::new(TOKEN)), false, server.clone()).unwrap();
        let host: rm_protocol::wire::HostDescription = serde_json::from_value(json!({
            "displayName": "m", "hardwareIdHash": "h", "model": "m", "chip": "c", "osVersion": "1", "hwArch": "arm64", "workerVersion": "0.4.0",
        }))
        .unwrap();
        let paired = client.pair(&PairingCode::new("code-123"), &host).await.unwrap();
        assert_eq!(paired.host_id, "host_0123456789abcdef");
        let sent = server.requests.borrow()[0].clone();
        assert_eq!(sent.url, "https://running-man.example/worker/v1/pair");
        assert_eq!(sent.body["code"], "code-123");

        server.on("/pair", |_| Some(Answer::Raw(200, b"<html>Sign in to continue</html>".to_vec())));
        let error = client.pair(&PairingCode::new("c"), &host).await.err().unwrap();
        assert_eq!(error.to_string(), "Something other than Running Man answered. Check that the proxy exempts /worker/v1/ from sign-in.");
        server.on("/pair", |_| Some(Answer::Json(409, json!({ "error": "code_used", "message": "That code was already used." }))));
        let error = client.pair(&PairingCode::new("c"), &host).await.err().unwrap();
        assert_eq!((error.status(), error.to_string().as_str(), error.is_refusal()), (Some(409), "That code was already used.", true));
        server.on("/pair", |_| Some(Answer::Json(500, json!({ "error": "internal" }))));
        let error = client.pair(&PairingCode::new("c"), &host).await.err().unwrap();
        assert_eq!((error.to_string().as_str(), error.is_refusal()), ("The server answered 500 internal", false));
        // A transport that quotes the credential back does not get it into a message.
        server.on("/pair", |_| Some(Answer::Fail(format!("bad header value: Bearer {TOKEN}"))));
        let error = client.pair(&PairingCode::new("c"), &host).await.err().unwrap();
        assert!(matches!(&error, ApiError::Other(message) if !message.contains(TOKEN) && message.contains("[redacted]")), "{error}");
        // A runner id is one path segment, whatever it holds.
        server.clear_handlers();
        client.report("a/b c", &RunnerEvent::ContainerExited { exit_code: Some(1) }).await.unwrap();
        assert_eq!(server.requests.borrow().last().unwrap().path, "/runners/a%2Fb%20c/events");
    });
}

// ── What may be run ──────────────────────────────────────────────────────────

// inventory: B-210 B-087
#[test]
fn every_container_engine_command_has_a_constant_shape_one_platform_and_no_way_in_to_the_host() {
    let image = format!("sha256:{}", "a".repeat(64));
    let all: Vec<Vec<String>> = vec![
        args::context_inspect(),
        args::info(),
        args::image_inspect(DEFAULT_IMAGE),
        args::pull(DEFAULT_IMAGE),
        args::probe(&image),
        args::run_runner("rm-one", A, HOST, &image),
        args::list_containers(None),
        args::list_containers(Some(A)),
        args::remove("c1"),
        args::wait("c1"),
        args::network_create(A),
        args::network_remove("n1"),
        args::networks(None),
        args::networks(Some(A)),
        args::top("c1"),
        args::probe_network_create("rm-probe-t-a", 5),
        args::probe_peer("rm-probe-t-a", 5, &image),
        args::container_address("p1"),
        args::probe_connect("rm-probe-t-b", 5, &image, "172.30.0.2"),
        args::probe_containers(),
        args::probe_networks(),
    ];
    let allowed = [
        "context inspect",
        "info --format",
        "image inspect",
        "pull --platform",
        "run --rm",
        "run -d",
        "ps -a",
        "rm -f",
        "wait",
        "network create",
        "network rm",
        "network ls",
        "top",
        "inspect --format",
    ];
    for argv in &all {
        assert_eq!(argv[0], "docker");
        let line = argv[1..].join(" ");
        assert!(allowed.iter().any(|prefix| line == *prefix || line.starts_with(&format!("{prefix} "))), "{line}");
        for (index, arg) in argv.iter().enumerate() {
            assert!(
                !["--privileged", "-v", "--volume", "--mount", "--pid", "--cap-add", "--device", "--env-file", "--network=host"]
                    .contains(&arg.as_str()),
                "{line}"
            );
            assert!(!arg.contains("docker.sock") && !arg.starts_with("--security-opt"), "{line}");
            if arg == "--platform" {
                assert_eq!(argv[index + 1], "linux/arm64");
            }
            if arg == "--network" {
                assert_ne!(argv[index + 1], "host");
            }
            // An environment variable is only ever named, never given a value.
            if arg == "-e" {
                assert_eq!(argv[index + 1], "ACTIONS_RUNNER_INPUT_JITCONFIG");
            }
        }
    }
    assert_eq!(
        args::list_containers(Some(A)),
        [
            "docker",
            "ps",
            "-a",
            "--filter",
            &format!("label=running-man.runner={A}"),
            "--format",
            "{{.ID}}\t{{.Label \"running-man.runner\"}}\t{{.State}}\t{{.Label \"running-man.host\"}}\t{{.Status}}",
        ]
    );
    assert_eq!(args::network_create(A), ["docker", "network", "create", "--label", &format!("running-man.runner={A}"), &format!("rm-{A}")]);
    assert_eq!(
        args::networks(None),
        ["docker", "network", "ls", "--filter", "label=running-man.runner", "--format", "{{.ID}}\t{{.Label \"running-man.runner\"}}"]
    );
    assert_eq!(args::pull("x"), ["docker", "pull", "--platform", "linux/arm64", "x"]);
}

// ── The service's log ────────────────────────────────────────────────────────

// inventory: B-198 B-199 B-222
#[test]
fn the_service_log_is_timed_scrubbed_private_and_rotated_once() {
    run_local(async {
        let home = home("log");
        let path = home.join("Library/Logs/running-man/worker.log");
        let sink = LogSink::new(path.clone(), Rc::new(FakeClocks::new())).with_max(200);
        sink.line("Waiting for work.");
        sink.line(&format!("Authorization: Bearer {TOKEN}"));
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("2023-11-14T22:13:20.000Z Waiting for work.\n"), "{text}");
        assert!(!text.contains(TOKEN) && text.contains("[redacted]"));
        if let Some(mode) = rm_platform::fs::mode(&path) {
            assert_eq!(mode & 0o777, 0o600);
            assert_eq!(rm_platform::fs::mode(path.parent().unwrap()).unwrap() & 0o777, 0o700);
        }
        for index in 0..6 {
            sink.line(&format!("line {index} {}", "x".repeat(40)));
        }
        let older = home.join("Library/Logs/running-man/worker.log.1");
        assert!(older.exists());
        assert!(std::fs::metadata(&path).unwrap().len() < 400);
        let names = std::fs::read_dir(path.parent().unwrap()).unwrap().count();
        assert_eq!(names, 2, "one older file, never more");

        assert_eq!(last_lines(&path, 1).len(), 1);
        assert!(last_lines(&path, 1)[0].contains("line 5"));
        assert!(last_lines(&path, 100).len() <= 6);
        assert!(last_lines(&home.join("absent.log"), 10).is_empty());
    });
}
