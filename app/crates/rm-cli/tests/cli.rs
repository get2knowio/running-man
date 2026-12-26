//! Every command against a fake Mac and a scripted server: arguments, output,
//! exit codes. The intent of the old worker's `pair.test.ts`, `check.test.ts`,
//! `main.test.ts`, `limit-command.test.ts`, `cleanup.test.ts` and `service.test.ts`.
#![allow(clippy::unwrap_used)]

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;

use base64::Engine as _;
use rm_cli::{Build, Io, exit};
use rm_platform::macos::{Keychain, LaunchAgent, PathLocator};
use rm_platform::{Platform, fs::RunLock};
use rm_testing::mac::{CrossNetwork, DEFAULT_IMAGE, FAKE_UUID};
use rm_testing::{Answer, FakeClocks, FakeMac, FakeServer, run_local, until};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

const TOKEN: &str = "rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const HOST: &str = "host_0123456789abcdef";
const SERVER: &str = "https://running-man.example";

struct Cli {
    io: Rc<Io>,
    mac: Rc<FakeMac>,
    server: Rc<FakeServer>,
    out: Rc<RefCell<Vec<String>>>,
    err: Rc<RefCell<Vec<String>>>,
    home: PathBuf,
    confirmed: Rc<RefCell<Option<bool>>>,
    typed: Rc<RefCell<Option<String>>>,
}

fn pairing_token(url: &str) -> String {
    format!(
        "rmpair1.{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json!({ "url": url, "code": "pairing-code-123" }).to_string())
    )
}

impl Cli {
    fn new(name: &str) -> Self {
        Self::with(name, FakeMac::new(), None)
    }

    fn with(name: &str, mac: Rc<FakeMac>, unsupported: Option<&'static str>) -> Self {
        let home = std::env::temp_dir().join(format!("rm-cli-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join("bin")).unwrap();
        std::fs::write(home.join("bin/docker"), "").unwrap();
        let server = FakeServer::new();
        let (out, err) = (Rc::new(RefCell::new(Vec::new())), Rc::new(RefCell::new(Vec::new())));
        let (confirmed, typed) = (Rc::new(RefCell::new(None)), Rc::new(RefCell::new(None)));
        let lines = |to: &Rc<RefCell<Vec<String>>>| -> rm_cli::Out {
            let to = to.clone();
            Rc::new(move |line: &str| to.borrow_mut().push(line.to_string()))
        };
        let (answer, line) = (confirmed.clone(), typed.clone());
        let io = Io {
            runner: mac.clone(),
            platform: Platform {
                credentials: Rc::new(Keychain::new(mac.clone())),
                login: Rc::new(LaunchAgent::new(mac.clone(), home.clone())),
                locator: Rc::new(PathLocator),
                jobs_unsupported: unsupported,
            },
            env: HashMap::from([("PATH".to_string(), format!("relative:{0}/empty:{0}/bin", home.display()))]),
            process_arch: "arm64".into(),
            home: home.clone(),
            out: lines(&out),
            err: lines(&err),
            transport: Some(server.clone()),
            stop: CancellationToken::new(),
            delay_ms: 5,
            clocks: Rc::new(FakeClocks::new()),
            wake_every_ms: 5,
            random: Rc::new(|| 0.5),
            program: "/opt/running-man/running-man-worker".into(),
            confirm: Some(Rc::new(move || {
                let answer = answer.borrow().expect("nobody should be asked");
                Box::pin(async move { answer })
            })),
            read_line: Some(Rc::new(move || line.borrow().clone())),
            build: Build { commit: "0123456789ab".into(), rustc: "rustc 1.97.0".into(), target: "aarch64-apple-darwin".into() },
        };
        Self { io: Rc::new(io), mac, server, out, err, home, confirmed, typed }
    }

    async fn run(&self, args: &[&str]) -> i32 {
        self.out.borrow_mut().clear();
        self.err.borrow_mut().clear();
        rm_cli::main(&args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>(), &self.io).await
    }

    fn out(&self) -> Vec<String> {
        self.out.borrow().clone()
    }
    fn err(&self) -> Vec<String> {
        self.err.borrow().clone()
    }
    fn everything(&self) -> String {
        [self.out(), self.err()].concat().join("\n")
    }
    fn file(&self, name: &str) -> PathBuf {
        self.home.join(".config/running-man").join(name)
    }
    fn state(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.file("worker.json")).unwrap()).unwrap()
    }
    async fn paired(name: &str) -> Self {
        let cli = Self::new(name);
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::OK, "{:?}", cli.err());
        cli
    }
}

// inventory: B-001 B-002 B-003 B-004
#[test]
fn version_usage_and_anything_unrecognised() {
    run_local(async {
        let cli = Cli::new("usage");
        assert_eq!(cli.run(&["--version"]).await, exit::OK);
        assert_eq!(cli.out(), [rm_protocol::VERSION, "commit 0123456789ab", "rustc rustc 1.97.0", "target aarch64-apple-darwin"]);
        assert!(cli.err().is_empty());
        assert_eq!(cli.run(&["--help"]).await, exit::OK);
        assert_eq!(cli.out(), [rm_cli::USAGE]);
        for command in [
            "pair",
            "check",
            "run",
            "status",
            "limit",
            "service install|uninstall|start|stop|status",
            "service logs",
            "cleanup",
            "unpair",
            "--version",
        ] {
            assert!(rm_cli::USAGE.contains(&format!("running-man-worker {command}")), "{command}");
        }
        for bad in [
            vec![],
            vec!["frobnicate"],
            vec!["pair"],
            vec!["pair", "t", "--token-store", "floppy"],
            vec!["pair", "t", "--token-stdin"],
            vec!["limit", "2", "3"],
            vec!["service"],
            vec!["service", "restart"],
            vec!["pause"],
            vec!["migrate"],
        ] {
            assert_eq!(cli.run(&bad).await, exit::REFUSED, "{bad:?}");
            assert_eq!(cli.err(), [rm_cli::USAGE], "{bad:?}");
            assert!(cli.out().is_empty(), "problems go to standard error only");
        }
        assert_eq!(cli.run(&["status", "--nope"]).await, exit::REFUSED);
        assert_eq!(cli.err(), [format!("Unknown option '--nope'\n{}", rm_cli::USAGE)]);
        assert!(cli.mac.calls.borrow().is_empty() && cli.server.requests.borrow().is_empty(), "nothing was run or sent for any of these");
    });
}

// inventory: B-020 B-024 B-025 B-026 B-029 B-221 B-223
#[test]
fn pairs_keeps_the_credential_in_the_keychain_and_says_what_to_do_next() {
    run_local(async {
        let cli = Cli::new("pair");
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::OK);
        assert_eq!(
            cli.out(),
            [
                format!("Paired \"Build-Mac.local\" (Apple M2) with {SERVER}."),
                "The credential is kept in the login Keychain.".to_string(),
                "Next: `running-man-worker check`, then `running-man-worker run`.".to_string(),
            ]
        );
        assert_eq!(cli.state(), json!({ "url": SERVER, "hostId": HOST, "tokenStore": "keychain" }));
        assert_eq!(cli.mac.keychain.borrow().get(&format!("io.get2know.running-man.worker {HOST}")).map(String::as_str), Some(TOKEN));
        // The throw-away item was written and removed before the code was spent.
        let lines = cli.mac.lines();
        let probe = lines.iter().position(|line| line.contains("delete-generic-password") && line.contains("-a probe_")).unwrap();
        assert!(probe < lines.iter().position(|line| line.starts_with("ioreg")).unwrap());
        let sent = cli.server.requests.borrow()[0].clone();
        assert_eq!(sent.url, format!("{SERVER}/worker/v1/pair"));
        assert_eq!(sent.body["code"], "pairing-code-123");
        assert_eq!(sent.body["host"]["displayName"], "Build-Mac.local");
        assert_eq!(sent.body["host"]["workerVersion"], rm_protocol::VERSION);
        assert!(!sent.text.contains(FAKE_UUID));
        assert!(sent.headers.iter().all(|(name, _)| name != "Authorization"));
        // The credential is in no output, no command line and no file.
        assert!(!cli.everything().contains(TOKEN));
        assert!(lines.iter().all(|line| !line.contains(TOKEN) && !line.contains("pairing-code-123")));
        assert!(!std::fs::read_to_string(cli.file("worker.json")).unwrap().contains(TOKEN));

        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["This Mac is already paired. Run `running-man-worker unpair` first."]);
        assert_eq!(cli.server.requests.borrow().len(), 1, "before anything else");
    });
}

// inventory: B-021 B-022 B-023 B-026 B-027 B-028
#[test]
fn pairing_refusals_and_the_file_store() {
    run_local(async {
        let cli = Cli::new("pair-refusals");
        assert_eq!(cli.run(&["pair", "not-a-token"]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["Not a valid Running Man pairing token."]);
        assert_eq!(cli.run(&["pair", &pairing_token("http://running-man.example")]).await, exit::REFUSED);
        assert!(cli.err()[0].starts_with("Refusing to use http://running-man.example: the server URL must be https://"));
        assert_eq!(cli.run(&["pair", &pairing_token("http://127.0.0.1:3000")]).await, exit::REFUSED);
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER), "--ca-cert", "/nonexistent/ca.pem"]).await, exit::REFUSED);
        assert!(cli.err()[0].starts_with("Could not read the CA certificate /nonexistent/ca.pem"));
        assert!(cli.mac.calls.borrow().is_empty() && cli.server.requests.borrow().is_empty());

        // A Keychain that cannot keep it: nothing is paired and the code is not spent.
        *cli.mac.keychain_failure.borrow_mut() = Some("User interaction is not allowed.".into());
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::REFUSED);
        assert!(cli.err()[0].ends_with("\nNothing was paired. To keep the token in a private file instead, add `--token-store file`."));
        assert!(cli.server.requests.borrow().is_empty() && !cli.file("worker.json").exists());
        *cli.mac.keychain_failure.borrow_mut() = None;

        cli.server
            .on("/pair", |_| Some(Answer::Json(410, json!({ "error": "code_expired", "message": "That pairing code has expired." }))));
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["Pairing failed: That pairing code has expired."]);
        cli.server.on("/pair", |_| Some(Answer::Fail("connection refused".into())));
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::ERROR);
        cli.server.on("/pair", |_| Some(Answer::Raw(200, b"<html>Sign in</html>".to_vec())));
        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::ERROR);
        assert!(cli.err()[0].contains("Check that the proxy exempts /worker/v1/ from sign-in."));
        assert!(!cli.file("worker.json").exists());
        cli.server.clear_handlers();

        // Loopback plaintext with the flag, the token in the private file, and the code read from standard input.
        *cli.typed.borrow_mut() = Some(format!("{}\n", pairing_token("http://127.0.0.1:3000")));
        let calls = cli.mac.calls.borrow().len();
        assert_eq!(
            cli.run(&["pair", "--token-stdin", "--allow-insecure-loopback", "--token-store", "file"]).await,
            exit::OK,
            "{:?}",
            cli.err()
        );
        assert_eq!(cli.out()[1], format!("The credential is kept in {}.", cli.file("worker.json").display()));
        assert_eq!(cli.state(), json!({ "url": "http://127.0.0.1:3000", "hostId": HOST, "token": TOKEN, "tokenStore": "file" }));
        assert!(cli.mac.calls.borrow()[calls..].iter().all(|call| !call.argv[0].contains("security")), "the Keychain is not touched");
        if let Some(mode) = rm_platform::fs::mode(&cli.file("worker.json")) {
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(!cli.everything().contains(TOKEN));
    });
}

// inventory: B-057 B-058 B-059 B-060 B-061 B-062
#[test]
fn check_prints_a_line_for_each_check_and_measures_isolation_only_when_they_pass() {
    run_local(async {
        let cli = Cli::new("check");
        assert_eq!(cli.run(&["check"]).await, exit::OK);
        let out = cli.out();
        assert_eq!(out.len(), 9, "{out:#?}");
        assert!(out[..7].iter().all(|line| line.starts_with("PASS  ")), "{out:#?}");
        assert!(out[7].starts_with("INFO  Runners kept apart on the network: isolated (same network: "), "{}", out[7]);
        assert_eq!(out[8], "Ready: this Mac can run a native linux/arm64 runner.");
        assert!(cli.server.requests.borrow().is_empty(), "no server is contacted");
        let stored: Value = serde_json::from_str(&std::fs::read_to_string(cli.file("isolation.json")).unwrap()).unwrap();
        assert_eq!(stored["result"], "isolated");
        assert_eq!(
            stored["engine"],
            json!({ "contextName": "desktop-linux", "endpoint": "unix:///Users/someone/.docker/run/docker.sock", "serverVersion": "29.1.0" })
        );

        cli.mac.cross_network.set(CrossNetwork::Connected);
        assert_eq!(cli.run(&["check"]).await, exit::OK, "a warning, never a refusal");
        let out = cli.out();
        assert!(out[7].starts_with("WARN  Runners kept apart on the network: not isolated ("));
        assert!(out[9].starts_with("Warning: "), "{out:#?}");

        assert_eq!(cli.run(&["check", "--json"]).await, exit::OK);
        let printed: Value = serde_json::from_str(&cli.out().join("\n")).unwrap();
        assert_eq!(printed["isolation"]["result"], "not_isolated");
        assert_eq!(printed["host"]["hwOptionalArm64"], "1");
        assert!(cli.out()[0].starts_with("{\n  \"host\": {"), "indented");

        // A failed check: exit 3, no measurement, and what was stored stays.
        *cli.mac.engine_architecture.borrow_mut() = "x86_64".into();
        let probes = cli.mac.count("docker network create");
        assert_eq!(cli.run(&["check"]).await, exit::CHECK_FAILED);
        let out = cli.out();
        assert!(out.iter().any(|line| line.starts_with("FAIL  ") && line.ends_with("[engine_not_arm64]")), "{out:#?}");
        assert!(out.iter().any(|line| line.starts_with("SKIP  ")));
        assert!(out.last().unwrap().starts_with("Refused: "));
        assert_eq!(cli.mac.count("docker network create"), probes);
        let stored: Value = serde_json::from_str(&std::fs::read_to_string(cli.file("isolation.json")).unwrap()).unwrap();
        assert_eq!(stored["result"], "not_isolated");

        let calls = cli.mac.calls.borrow().len();
        for bad in ["--privileged", "-v/:/host", "a b"] {
            assert_eq!(cli.run(&["check", &format!("--image={bad}")]).await, exit::REFUSED);
            assert_eq!(cli.err(), ["That is not a valid image reference."]);
        }
        assert_eq!(cli.mac.calls.borrow().len(), calls);
        assert_eq!(cli.run(&["check", "--image", DEFAULT_IMAGE]).await, exit::CHECK_FAILED);
    });
}

// inventory: B-009 B-010 B-011 B-077
#[test]
fn limit_shows_and_sets_and_says_what_is_known_about_isolation() {
    run_local(async {
        let cli = Cli::new("limit");
        assert_eq!(cli.run(&["limit"]).await, exit::OK);
        assert_eq!(
            cli.out(),
            ["This Mac allows at most 1 runner(s) at once.".to_string(), format!("Stored in: {}", cli.file("limits.json").display())]
        );
        assert!(cli.err().is_empty());
        for bad in ["0", "9", "12", "two", "1.5", "-1", " 3"] {
            assert_eq!(cli.run(&["limit", "--", bad]).await, exit::REFUSED, "{bad}");
            assert_eq!(cli.err(), ["The limit is a whole number from 1 to 8. Nothing was changed."]);
        }
        assert!(!cli.file("limits.json").exists());

        // Not measured: a note that names `check`; the limit is set all the same, unpaired.
        assert_eq!(cli.run(&["limit", "3"]).await, exit::OK);
        assert_eq!(cli.out(), ["This Mac now allows at most 3 runner(s) at once."]);
        assert_eq!(cli.err().len(), 1);
        assert!(cli.err()[0].starts_with("Note: ") && cli.err()[0].ends_with(" `running-man-worker check` measures it."));
        assert_eq!(std::fs::read_to_string(cli.file("limits.json")).unwrap(), "{\n  \"maxRunners\": 3\n}\n");

        assert_eq!(cli.run(&["check"]).await, exit::OK);
        assert_eq!(cli.run(&["limit", "4"]).await, exit::OK);
        assert!(cli.err().is_empty(), "isolated: nothing to say");
        assert_eq!(cli.run(&["limit", "1"]).await, exit::OK);
        assert!(cli.err().is_empty());

        cli.mac.cross_network.set(CrossNetwork::Refused);
        assert_eq!(cli.run(&["check"]).await, exit::OK);
        assert_eq!(cli.run(&["limit", "2"]).await, exit::OK);
        assert!(cli.err()[0].starts_with("Warning: "), "{:?}", cli.err());
        assert_eq!(cli.run(&["limit"]).await, exit::OK);
        assert!(cli.err()[0].starts_with("Warning: "));

        // Another container engine: what was measured says nothing about this one.
        *cli.mac.server_version.borrow_mut() = "30.0.0".into();
        assert_eq!(cli.run(&["limit", "2"]).await, exit::OK);
        assert!(
            cli.err()[0].starts_with("Note: ") && cli.err()[0].contains("The last measurement was made with a different container engine."),
            "{:?}",
            cli.err()
        );
        assert_eq!(cli.run(&["status"]).await, exit::OK);
        assert!(cli.out().contains(&"Runner isolation: not measured for this container engine (`check` measures it)".to_string()));

        std::fs::write(cli.file("limits.json"), "{ half").unwrap();
        assert_eq!(cli.run(&["limit"]).await, exit::OK);
        assert!(cli.err()[0].ends_with("does not hold a whole number from 1 to 8; allowing 1 runner."));
        assert_eq!(cli.out()[0], "This Mac allows at most 1 runner(s) at once.");
    });
}

// inventory: B-006 B-007 B-012 B-013
#[test]
fn status_says_what_0_4_0_said_in_the_same_order_and_unpair_removes_the_pairing_only() {
    run_local(async {
        let cli = Cli::new("status");
        cli.mac.place("rm-one", "rnr_aaaaaaaaaaaaaaaa", None, None);
        assert_eq!(cli.run(&["status"]).await, exit::OK);
        assert_eq!(
            cli.out(),
            [
                "Not paired.",
                "Local maximum: 1",
                "Runner isolation: not measured (`check` measures it)",
                "Runner containers: 1",
                "Service: not installed",
                "Paused: no",
                "State: The worker is not running",
            ]
        );

        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::OK);
        assert_eq!(cli.run(&["limit", "2"]).await, exit::OK);
        std::fs::write(cli.file("last-contact.json"), r#"{"at":1700000000000,"ok":false,"message":"connection refused"}"#).unwrap();
        std::fs::write(cli.file("last-reconciliation.json"), r#"{"at":1700000001000,"cause":"wake"}"#).unwrap();
        std::fs::write(cli.file("journal.json"), r#"[{"runnerId":"rnr_a","event":{"type":"container_exited","exitCode":0},"at":1}]"#)
            .unwrap();
        std::fs::write(cli.file("isolation.json"), r#"{"result":"unknown","observed":"docker network create: no","at":1700000002000}"#)
            .unwrap();
        cli.mac.fail("docker context", "no engine");
        assert_eq!(cli.run(&["status"]).await, exit::OK);
        assert_eq!(
            cli.out(),
            [
                format!("Paired as {HOST}"),
                format!("Server: {SERVER}"),
                format!("State file: {}", cli.file("worker.json").display()),
                "Credential store: login Keychain".to_string(),
                "Last contact: 2023-11-14T22:13:20.000Z (failed: connection refused)".to_string(),
                "Last reconciliation: 2023-11-14T22:13:21.000Z (wake)".to_string(),
                "Outcomes waiting to be sent: 1".to_string(),
                "Local maximum: 2".to_string(),
                "Runner isolation: unknown (docker network create: no; measured 2023-11-14T22:13:22.000Z)".to_string(),
                format!("  {}", rm_protocol::isolation::IsolationResult::Unknown.sentence()),
                "Runner containers: 1".to_string(),
                "Service: not installed".to_string(),
                "Paused: no".to_string(),
                "State: The worker is not running".to_string(),
            ]
        );
        assert!(!cli.everything().contains(TOKEN));

        // The same as one object, with no engine running and nothing secret in it.
        assert_eq!(cli.run(&["status", "--json"]).await, exit::OK);
        let snapshot: Value = serde_json::from_str(&cli.out()[0]).unwrap();
        assert_eq!(snapshot["engine"], Value::Null);
        assert_eq!(snapshot["indicator"]["state"], "not_running");
        assert_eq!(
            snapshot["pairing"],
            json!({ "paired": true, "url": SERVER, "hostId": HOST, "tokenStore": "keychain", "credentialProblem": null })
        );
        assert_eq!(snapshot["pendingOutcomes"], 1);
        assert_eq!(snapshot["limit"]["maxRunners"], 2);
        assert!(!cli.out()[0].contains(TOKEN));

        // A locked Keychain is said, and is not an error of `status`.
        cli.mac.keychain.borrow_mut().clear();
        assert_eq!(cli.run(&["status"]).await, exit::OK);
        assert!(cli.out()[4].starts_with("Credential problem: The credential is not readable from the login Keychain."));

        cli.mac.keychain.borrow_mut().insert(format!("io.get2know.running-man.worker {HOST}"), TOKEN.into());
        assert_eq!(cli.run(&["unpair"]).await, exit::OK);
        assert_eq!(cli.out(), ["Local pairing removed. Also remove the Mac in the dashboard to revoke it on the server."]);
        assert!(cli.mac.keychain.borrow().is_empty());
        let mut left: Vec<String> =
            std::fs::read_dir(cli.file("")).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["isolation.json", "limits.json"]);
        assert_eq!(cli.run(&["unpair"]).await, exit::OK, "also when not paired");
    });
}

// inventory: B-008 B-034
#[test]
fn status_moves_a_token_an_earlier_version_left_in_the_file() {
    run_local(async {
        let cli = Cli::new("migrate-token");
        std::fs::create_dir_all(cli.file("")).unwrap();
        std::fs::write(cli.file("worker.json"), format!(r#"{{"url":"{SERVER}","hostId":"{HOST}","token":"{TOKEN}"}}"#)).unwrap();
        assert_eq!(cli.run(&["status"]).await, exit::OK);
        assert_eq!(cli.out()[3], "Credential store: login Keychain");
        assert_eq!(cli.state(), json!({ "url": SERVER, "hostId": HOST, "tokenStore": "keychain" }));
        assert_eq!(cli.mac.keychain.borrow().len(), 1);
    });
}

// inventory: B-200 B-201 B-202 B-204
#[test]
fn cleanup_asks_first_refuses_while_run_is_active_and_works_unpaired() {
    run_local(async {
        let cli = Cli::new("cleanup");
        cli.mac.place("rm-one", "rnr_aaaaaaaaaaaaaaaa", None, None);
        *cli.confirmed.borrow_mut() = Some(false);
        assert_eq!(cli.run(&["cleanup"]).await, exit::REFUSED);
        assert_eq!(cli.out().last().unwrap(), "Nothing was removed.");
        assert_eq!(cli.mac.container_names(), ["rm-one"]);

        let held = RunLock::acquire(&cli.file("")).unwrap().unwrap();
        assert_eq!(cli.run(&["cleanup", "--yes"]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["`running-man-worker run` is running. Stop it first (Ctrl-C, or `service stop`)."]);
        assert_eq!(cli.mac.container_names(), ["rm-one"]);
        drop(held);

        cli.mac.stuck.set(true);
        assert_eq!(cli.run(&["cleanup", "--yes"]).await, exit::ERROR);
        cli.mac.stuck.set(false);
        *cli.confirmed.borrow_mut() = None;
        assert_eq!(cli.run(&["cleanup", "--yes"]).await, exit::OK, "`--yes` asks nobody");
        assert_eq!(cli.out().last().unwrap(), "Removed 1 container(s) and 0 network(s).");
        *cli.confirmed.borrow_mut() = Some(true);
        cli.mac.place("rm-two", "rnr_bbbbbbbbbbbbbbbb", None, Some(1));
        assert_eq!(cli.run(&["cleanup"]).await, exit::OK);
        cli.mac.fail("docker ps", "Cannot connect");
        assert_eq!(cli.run(&["cleanup", "--yes"]).await, exit::ERROR);
        assert!(cli.server.requests.borrow().is_empty(), "no server, no pairing");
    });
}

// inventory: B-191 B-194 B-195 B-196 B-197 B-199 B-190
#[test]
fn the_service_commands() {
    run_local(async {
        let cli = Cli::new("service");
        assert_eq!(cli.run(&["service", "install"]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["Pair this Mac first: the service would have nothing to do."]);
        assert_eq!(cli.run(&["service", "status"]).await, exit::OK);
        assert_eq!(cli.out(), ["Service: not installed"]);
        for action in ["start", "stop"] {
            assert_eq!(cli.run(&["service", action]).await, exit::REFUSED);
            assert_eq!(cli.err(), ["The service is not installed. Run `running-man-worker service install`."]);
        }

        assert_eq!(cli.run(&["pair", &pairing_token(SERVER)]).await, exit::OK);
        std::fs::remove_file(cli.home.join("bin/docker")).unwrap();
        assert_eq!(cli.run(&["service", "install"]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["`docker` is not on this terminal's PATH, so the service could not find it either. Nothing was installed."]);
        std::fs::write(cli.home.join("bin/docker"), "").unwrap();

        assert_eq!(cli.run(&["service", "install"]).await, exit::OK, "{:?}", cli.err());
        let log = cli.home.join("Library/Logs/running-man/worker.log");
        assert_eq!(
            cli.out(),
            [
                "Installed. The worker starts now and at each login. It does not keep the Mac awake.".to_string(),
                format!("Log: {}", log.display())
            ]
        );
        let plist = std::fs::read_to_string(cli.home.join("Library/LaunchAgents/io.get2know.running-man.worker.plist")).unwrap();
        assert!(plist.contains("<string>/opt/running-man/running-man-worker</string>\n    <string>run</string>"));
        assert!(
            plist.contains(&format!(
                "<key>PATH</key><string>{}/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>",
                cli.home.display()
            ))
        );
        assert!(!plist.contains(TOKEN));
        assert_eq!(cli.run(&["service", "install"]).await, exit::OK, "installing again replaces the agent");

        assert_eq!(cli.run(&["service", "status"]).await, exit::OK);
        assert_eq!(cli.out(), ["Service: installed, running".to_string(), format!("Log: {}", log.display())]);
        assert_eq!(cli.run(&["service", "stop"]).await, exit::OK);
        assert_eq!(cli.out(), ["Stopping. It removes its runners first.", "Stopped."]);
        std::fs::write(
            cli.file("service.json"),
            r#"{"stoppedBecause":"This Mac is not paired. Start pairing in the dashboard.","at":1700000000000}"#,
        )
        .unwrap();
        assert_eq!(cli.run(&["service", "status"]).await, exit::OK);
        assert_eq!(
            cli.out()[..2],
            ["Service: installed, loaded", "Stopped on 2023-11-14T22:13:20.000Z: This Mac is not paired. Start pairing in the dashboard."]
        );
        assert_eq!(cli.run(&["service", "start"]).await, exit::OK);
        assert_eq!(cli.out(), ["Started."]);
        assert!(!cli.file("service.json").exists(), "the saved reason is cleared");

        std::fs::write(&log, "one\ntwo\nthree\n").unwrap();
        assert_eq!(cli.run(&["service", "logs", "-n", "2"]).await, exit::OK);
        assert_eq!(cli.out(), ["two", "three"]);
        assert_eq!(cli.run(&["service", "logs", "-n", "nonsense"]).await, exit::OK);
        assert_eq!(cli.out().len(), 3, "falls back to 100");

        cli.mac.fail("/bin/launchctl kill", "Operation not permitted");
        assert_eq!(cli.run(&["service", "stop"]).await, exit::ERROR);
        assert_eq!(cli.err(), ["launchctl kill failed: Operation not permitted"]);
        cli.mac.heal("/bin/launchctl kill");
        cli.mac.slow_to_stop.set(true);
        assert_eq!(cli.run(&["service", "stop"]).await, exit::ERROR);
        assert_eq!(cli.err(), ["The worker is still stopping. Try again in a minute."]);

        assert_eq!(cli.run(&["unpair"]).await, exit::OK);
        assert_eq!(cli.out()[1], "The login service is still installed: `running-man-worker service uninstall` removes it.");
        cli.mac.slow_to_stop.set(false);
        assert_eq!(cli.run(&["service", "uninstall"]).await, exit::OK);
        assert_eq!(cli.out(), ["Uninstalled: the service and its logs are removed. The pairing is kept."]);
        assert!(!log.exists());
    });
}

// inventory: B-038 B-080 B-118 B-039 B-023
#[test]
fn run_refuses_unpaired_and_a_second_run_and_ends_with_stopped() {
    run_local(async {
        let cli = Cli::new("run-refusals");
        assert_eq!(cli.run(&["run"]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["This Mac is not paired. Start pairing in the dashboard."]);

        let cli = Cli::paired("run").await;
        let held = RunLock::acquire(&cli.file("")).unwrap().unwrap();
        assert_eq!(cli.run(&["run"]).await, exit::REFUSED);
        assert_eq!(cli.err(), ["`running-man-worker run` is already running on this Mac."]);
        assert!(cli.server.to("/reconcile").is_empty() && cli.mac.count("docker") == 0, "it touched nothing");
        drop(held);

        let running = {
            let io = cli.io.clone();
            tokio::task::spawn_local(async move { rm_cli::main(&["run".to_string()], &io).await })
        };
        until("it has reconciled and polled", || cli.file("last-reconciliation.json").exists() && cli.file("last-contact.json").exists())
            .await;
        let request = cli.server.to("/poll")[0].clone();
        assert!(request.headers.contains(&("Authorization".to_string(), format!("Bearer {TOKEN}"))));
        // A new session id for every process: 128 random bits.
        assert_eq!(request.body["sessionId"].as_str().unwrap().len(), 22);
        let contact: Value = serde_json::from_str(&std::fs::read_to_string(cli.file("last-contact.json")).unwrap()).unwrap();
        assert_eq!((contact["ok"].clone(), contact["message"].clone()), (json!(true), json!("connected")));
        // While it runs: the lock is held, and its local channel answers `status`.
        assert!(RunLock::acquire(&cli.file("")).unwrap().is_none());
        if cfg!(unix) {
            assert!(cli.file("engine.sock").exists());
        }
        cli.io.stop.cancel();
        assert_eq!(running.await.unwrap(), exit::OK);
        assert_eq!(cli.out().last().unwrap(), "Stopped.");
        assert_eq!(cli.out()[0], "Waiting for work. Press Ctrl-C to stop.");
        assert!(!cli.file("engine.sock").exists(), "removed on exit");
        assert!(RunLock::acquire(&cli.file("")).unwrap().is_some());
        assert!(!cli.everything().contains(TOKEN));
    });
}

// inventory: B-171 B-121 B-198
#[test]
fn under_the_service_a_hopeless_end_is_exit_0_with_the_reason_saved_and_lines_go_to_the_log() {
    run_local(async {
        let unpaired = Cli::new("service-unpaired");
        let mut io = Rc::try_unwrap(unpaired.io).ok().unwrap();
        io.env.insert("RUNNING_MAN_SERVICE".into(), "1".into());
        assert_eq!(rm_cli::main(&["run".to_string()], &io).await, exit::OK, "so that launchd does not start it again");
        let saved: Value =
            serde_json::from_str(&std::fs::read_to_string(unpaired.home.join(".config/running-man/service.json")).unwrap()).unwrap();
        assert_eq!(saved["stoppedBecause"], "This Mac is not paired. Start pairing in the dashboard.");
        let log = std::fs::read_to_string(unpaired.home.join("Library/Logs/running-man/worker.log")).unwrap();
        assert!(log.ends_with("Z This Mac is not paired. Start pairing in the dashboard.\n"), "{log}");
        assert!(unpaired.out.borrow().is_empty() && unpaired.err.borrow().is_empty(), "nothing on the terminal there is not");

        let cli = Cli::paired("service-refused").await;
        cli.server.on("/reconcile", |_| Some(Answer::Json(401, json!({ "error": "unauthorized" }))));
        // Without the service: an error. Under it: exit 0 and the reason kept.
        assert_eq!(cli.run(&["run"]).await, exit::ERROR);
        assert_eq!(cli.err(), ["The server no longer accepts this Mac's credential. Run `unpair`, then pair again."]);
        let mut io = Rc::try_unwrap(cli.io).ok().unwrap();
        io.env.insert("RUNNING_MAN_SERVICE".into(), "1".into());
        assert_eq!(rm_cli::main(&["run".to_string()], &io).await, exit::OK);
        let saved: Value =
            serde_json::from_str(&std::fs::read_to_string(cli.home.join(".config/running-man/service.json")).unwrap()).unwrap();
        assert_eq!(saved["stoppedBecause"], "The server no longer accepts this Mac's credential. Run `unpair`, then pair again.");
    });
}

// contracts/worker-cli.md C-16
#[test]
fn on_a_system_that_cannot_run_jobs_run_and_pair_say_so_and_the_rest_works() {
    run_local(async {
        let cli = Cli::with("unsupported", FakeMac::new(), Some("Running jobs on Windows is not supported in this release."));
        for command in [vec!["run"], vec!["pair", "anything"]] {
            assert_eq!(cli.run(&command).await, exit::REFUSED);
            assert_eq!(cli.err(), ["Running jobs on Windows is not supported in this release."]);
        }
        assert_eq!(cli.run(&["limit", "2"]).await, exit::OK);
        assert_eq!(cli.run(&["status"]).await, exit::OK);
        assert_eq!(cli.run(&["--version"]).await, exit::OK);
    });
}
