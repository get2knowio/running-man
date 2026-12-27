//! Holds every pure decision to the vectors computed from the TypeScript
//! functions (`protocol/vectors/*.json`, written by `scripts/protocol-vectors.ts`).
//! A vector for a function Rust does not implement fails here.
#![allow(clippy::unwrap_used)]

use std::path::PathBuf;

use rm_protocol::{capacity, docker, isolation, labels, pairing, recovery, scrub, verification};
use serde_json::{Value, json};

fn directory() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../protocol/vectors")
}

fn text(input: &Value) -> &str {
    input.as_str().unwrap()
}

/// What Rust gives for one input of one function; `None` when Rust has no such function.
fn compute(function: &str, input: &Value) -> Option<Value> {
    let facts = |value: &Value| serde_json::from_value::<verification::Facts>(value.clone()).unwrap();
    Some(match function {
        "evaluate" => json!(verification::evaluate(&facts(input))),
        "parseFacts" => json!(verification::parse_facts(input)),
        "evaluateEngine" => {
            let errors: Vec<verification::FactError> = serde_json::from_value(input["errors"].clone()).unwrap();
            json!(verification::evaluate_engine(&serde_json::from_value(input["engine"].clone()).unwrap(), &errors))
        }
        "evaluateHost" => {
            let errors: Vec<verification::FactError> = serde_json::from_value(input["errors"].clone()).unwrap();
            json!(verification::evaluate_host(&serde_json::from_value(input["host"].clone()).unwrap(), &errors))
        }
        "classifyConnect" => json!(isolation::classify_connect(text(input))),
        "judgeIsolation" => json!(isolation::judge_isolation(text(&input["same"]), text(&input["other"]))),
        "parseIsolation" => json!(isolation::parse_isolation(input)),
        "isolationNotice" => {
            let measured = isolation::parse_isolation(&input["isolation"]);
            json!(isolation::isolation_notice(measured.as_ref(), input["wanted"].as_u64().unwrap() as u32))
        }
        "scrubText" => json!(scrub::scrub_text(text(input))),
        "holdsSecret" => json!(scrub::holds_secret(text(input))),
        "reconnectDelay" => json!(recovery::reconnect_delay(input["failures"].as_u64().unwrap() as u32, input["random"].as_f64().unwrap())),
        "isValidImageRef" => json!(input.as_str().is_some_and(labels::is_valid_image_ref)),
        "RUNNER_NAME_PATTERN" => json!(labels::is_runner_name(text(input))),
        "RUNNER_ID_PATTERN" => json!(labels::is_runner_id(text(input))),
        "decodePairingToken" => match pairing::decode_pairing_token(text(input)) {
            // The code is a secret type; a vector is the one place it is compared.
            Ok(token) => json!({ "ok": { "url": token.url, "code": token.code.expose() } }),
            Err(message) => json!({ "error": message }),
        },
        "isSecureServerUrl" => json!(pairing::is_secure_server_url(text(&input["url"]), input["allowInsecureLoopback"].as_bool().unwrap())),
        "isLoopbackUrl" => json!(pairing::is_loopback_url(text(&input["url"]))),
        "parseContainerList" => json!(docker::parse_container_list(text(input))),
        "parseNetworkList" => json!(docker::parse_network_list(text(input))),
        "parseProbeList" => json!(docker::parse_probe_list(text(input))),
        "jobProcess" => json!(docker::job_process(input["exitCode"].as_i64().unwrap() as i32, text(&input["stdout"]))),
        "isSlotCount" => json!(capacity::is_slot_count(input)),
        _ => return None,
    })
}

/// Runs one file and returns how many cases it held.
fn hold(file: &str) -> usize {
    let groups: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(directory().join(file)).unwrap()).unwrap();
    let mut failures = Vec::new();
    let mut cases = 0;
    for group in &groups {
        let function = text(&group["function"]);
        for case in group["cases"].as_array().unwrap() {
            cases += 1;
            let got = compute(function, &case["input"]).unwrap_or_else(|| panic!("{file}: Rust does not implement `{function}`"));
            if got != case["expected"] {
                failures.push(format!(
                    "{file} {function} \"{}\":\n  expected {}\n  got      {}",
                    text(&case["name"]),
                    case["expected"],
                    got
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{} of {cases} differ from the TypeScript functions:\n{}", failures.len(), failures.join("\n"));
    assert!(cases > 0, "{file} holds no case");
    cases
}

// inventory: B-056
#[test]
fn verification_gives_the_servers_verdict() {
    hold("verification.json");
}

// inventory: B-071
#[test]
fn isolation_is_judged_as_the_server_judges_it() {
    hold("isolation.json");
}

// inventory: B-222
// inventory: B-181
#[test]
fn the_scrubber_masks_what_the_servers_masks() {
    hold("scrub.json");
}

// inventory: B-132
#[test]
fn reconnect_delays_are_the_servers() {
    hold("recovery.json");
}

// inventory: B-081
// inventory: B-059
#[test]
fn names_ids_and_image_references_have_the_servers_shapes() {
    hold("labels.json");
}

// inventory: B-021
// inventory: B-022
#[test]
fn pairing_tokens_and_server_addresses_follow_the_servers_rules() {
    hold("pairing.json");
}

// inventory: B-113
// inventory: B-212
#[test]
fn engine_listings_are_read_as_the_old_worker_read_them() {
    hold("docker.json");
}

#[test]
fn slot_counts_are_the_servers() {
    hold("capacity.json");
}

/// A vector file nobody runs would let the two sides drift without a failing test.
#[test]
fn every_vector_file_is_held() {
    let held = [
        "verification.json",
        "isolation.json",
        "scrub.json",
        "recovery.json",
        "labels.json",
        "pairing.json",
        "docker.json",
        "capacity.json",
    ];
    let mut present: Vec<String> =
        std::fs::read_dir(directory()).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    present.sort();
    let mut expected: Vec<String> = held.iter().map(|name| name.to_string()).collect();
    expected.sort();
    assert_eq!(present, expected);
}

#[test]
fn a_function_rust_lacks_is_noticed() {
    assert!(compute("somethingNew", &json!(null)).is_none());
}
