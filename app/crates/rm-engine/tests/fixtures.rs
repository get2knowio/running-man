//! The recorded exchanges of `protocol/worker-v1/` (generated from the real
//! server by `scripts/protocol-fixtures.ts`, and checked there against it):
//! given a recorded request's content, the engine's client must put exactly
//! that on the wire, and must read the recorded answer without losing any of it.
#![allow(clippy::unwrap_used)]

use std::collections::BTreeMap;
use std::path::PathBuf;

use rm_engine::client::{ApiError, WorkerClient};
use rm_protocol::secret::{HostToken, PairingCode};
use rm_protocol::wire::{ChecksRequest, ClaimRequest, HostDescription, PollRequest, ReconcileRequest, ReconcileResult, RunnerEvent};
use rm_testing::{Answer, FakeServer, run_local};
use serde_json::{Value, json};

/// A value of the right shape for each placeholder.
const PLACEHOLDERS: [(&str, &str); 13] = [
    ("<VERSION>", rm_protocol::VERSION),
    ("<HOST_TOKEN>", "rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"),
    ("<UNKNOWN_HOST_TOKEN>", "rmh_0000000000000000000000000000000000000000000"),
    ("<HOST_ID>", "host_0123456789abcdef"),
    ("<PAIRING_CODE>", "pairing-code-0123456789abcdef"),
    ("<RUNNER_1>", "rnr_aaaaaaaaaaaaaaaa"),
    ("<RUNNER_2>", "rnr_bbbbbbbbbbbbbbbb"),
    ("<RUNNER_NAME_1>", "rm-aaaaaaaaaaaaaaaa"),
    ("<RUNNER_NAME_2>", "rm-bbbbbbbbbbbbbbbb"),
    ("<LAUNCH_1>", "lch_aaaaaaaaaaaaaaaa"),
    ("<LAUNCH_2>", "lch_bbbbbbbbbbbbbbbb"),
    ("<RECONCILIATION_1>", "rec_aaaaaaaaaaaaaaaa"),
    ("<RECONCILIATION_2>", "rec_bbbbbbbbbbbbbbbb"),
];
const JIT_CONFIG: &str = "bGF1bmNoLWNvbmZpZ3VyYXRpb24tc3RhbmQtaW4";

fn fixtures() -> Vec<Value> {
    let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../protocol/worker-v1");
    let mut names: Vec<PathBuf> = std::fs::read_dir(&directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    names.sort();
    names
        .iter()
        .map(|path| {
            let mut text = std::fs::read_to_string(path).unwrap();
            for (placeholder, value) in PLACEHOLDERS {
                text = text.replace(placeholder, value);
            }
            text = text.replace("<JIT_CONFIG>", JIT_CONFIG);
            assert!(!text.contains("\"<") && !text.contains("/<"), "{}: a placeholder this test does not know", path.display());
            serde_json::from_str(&text).unwrap()
        })
        .collect()
}

fn typed<T: serde::de::DeserializeOwned>(name: &str, body: &Value) -> T {
    serde_json::from_value(body.clone()).unwrap_or_else(|error| panic!("{name}: the engine has no such request: {error}"))
}

#[test]
fn the_engine_sends_each_recorded_request_and_reads_each_recorded_answer() {
    run_local(async {
        let fixtures = fixtures();
        let mut kinds = BTreeMap::<String, usize>::new();
        for fixture in &fixtures {
            let name = fixture["name"].as_str().unwrap();
            let (request, response) = (&fixture["request"], &fixture["response"]);
            let (path, body) = (request["path"].as_str().unwrap(), &request["body"]);
            let status = response["status"].as_u64().unwrap() as u16;
            let server = FakeServer::new();
            let answer = response["body"].clone();
            server.on("", move |_| Some(if answer.is_null() { Answer::Status(status) } else { Answer::Json(status, answer.clone()) }));
            let token = request["headers"]["authorization"].as_str().map(|header| HostToken::new(header.strip_prefix("Bearer ").unwrap()));
            let client = WorkerClient::new("https://rm.example.com", token, false, server.clone()).unwrap();

            let kind = name.split('.').next().unwrap();
            *kinds.entry(kind.to_string()).or_default() += 1;
            let id = path.split('/').nth(4).unwrap_or_default();
            // What came back, as JSON again; an error keeps its status and the server's own words.
            let read: Result<Value, ApiError> = match kind {
                "pair" => {
                    let host: HostDescription = typed(name, &body["host"]);
                    client.pair(&PairingCode::new(body["code"].as_str().unwrap()), &host).await.map(|paired| {
                        let mut value = Value::Object(paired.extra.clone());
                        value["hostId"] = json!(paired.host_id);
                        value["token"] = json!(paired.token.expose());
                        if let Some(label) = &paired.deployment_label {
                            value["deploymentLabel"] = json!(label);
                        }
                        value
                    })
                }
                "poll" => client.poll(&typed::<PollRequest>(name, body)).await.map(|answer| answer.to_value()),
                "reconcile" => {
                    client.reconcile(&typed::<ReconcileRequest>(name, body)).await.map(|answer| serde_json::to_value(answer).unwrap())
                }
                "reconcile-result" => client.reconcile_result(id, &typed::<ReconcileResult>(name, body)).await.map(|()| Value::Null),
                "checks" => client.checks(&typed::<ChecksRequest>(name, body)).await.map(|()| Value::Null),
                "claim" => client.claim(id, &typed::<ClaimRequest>(name, body)).await.map(|claimed| {
                    let mut value = Value::Object(claimed.extra.clone());
                    value["jitConfig"] = json!(claimed.jit_config.expose());
                    value["name"] = json!(claimed.name);
                    value["imageId"] = json!(claimed.image_id);
                    value
                }),
                "events" => client.report(id, &typed::<RunnerEvent>(name, body)).await.map(|()| Value::Null),
                other => panic!("{name}: an exchange of a kind ({other}) the engine does not exercise"),
            };

            let sent = server.requests.borrow()[0].clone();
            assert_eq!(sent.url, format!("https://rm.example.com{path}"), "{name}");
            assert_eq!(sent.body, *body, "{name}: the body the engine sends");
            let headers: BTreeMap<String, Value> =
                sent.headers.iter().map(|(header, value)| (header.to_lowercase(), json!(value))).collect();
            assert_eq!(json!(headers), request["headers"], "{name}: the headers the engine sends");

            match read {
                Ok(value) => {
                    assert!((200..300).contains(&status), "{name}: {status} was read as success");
                    assert_eq!(value, response["body"], "{name}: the answer, read and written again");
                }
                Err(error) => {
                    assert_eq!(error.status(), Some(status), "{name}: {error}");
                    assert_eq!(error.is_refusal(), status != 401, "{name}");
                    if let Some(message) = response["body"]["message"].as_str() {
                        assert_eq!(error.to_string(), message, "{name}");
                    }
                }
            }
        }
        // Every kind of exchange the server has is here; a new kind fails above until the engine exercises it.
        assert_eq!(
            kinds.keys().map(String::as_str).collect::<Vec<_>>(),
            ["checks", "claim", "events", "pair", "poll", "reconcile", "reconcile-result"]
        );
        assert!(fixtures.len() >= 28);
    });
}

#[test]
fn the_readme_lists_exactly_the_exchanges_that_exist() {
    let readme = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../protocol/README.md")).unwrap();
    let mut listed: Vec<&str> =
        readme.lines().filter_map(|line| line.strip_prefix("| `")?.split_once("` |").map(|(name, _)| name)).collect();
    listed.sort_unstable();
    let fixtures = fixtures();
    let mut names: Vec<&str> = fixtures.iter().map(|fixture| fixture["name"].as_str().unwrap()).collect();
    names.sort_unstable();
    assert_eq!(listed, names);
}
