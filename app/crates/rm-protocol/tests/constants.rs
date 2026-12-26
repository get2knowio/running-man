//! The Rust constants equal the ones generated from the TypeScript modules
//! (`protocol/constants.json`).
#![allow(clippy::unwrap_used)]
#![recursion_limit = "256"]

use std::path::PathBuf;

use rm_protocol::isolation::{self, IsolationResult};
use rm_protocol::verification::CheckId;
use rm_protocol::{capacity, constants as c, docker, labels, pairing, recovery, scrub, verification};
use serde_json::{Value, json};

#[test]
fn every_constant_is_the_typescript_one() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../protocol/constants.json");
    let theirs: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let titles: serde_json::Map<String, Value> =
        CheckId::ALL.iter().map(|check| (check.as_str().to_string(), json!(check.title()))).collect();
    let sentences = json!({
        "isolated": IsolationResult::Isolated.sentence(),
        "not_isolated": IsolationResult::NotIsolated.sentence(),
        "unknown": IsolationResult::Unknown.sentence(),
    });
    let ours = json!({
        "WORKER_VERSION_HEADER": c::WORKER_VERSION_HEADER,
        "MAX_WORKER_BODY_BYTES": c::MAX_WORKER_BODY_BYTES,
        "MAX_RECONCILE_BODY_BYTES": c::MAX_RECONCILE_BODY_BYTES,
        "MAX_INVENTORY": c::MAX_INVENTORY,
        "MAX_RECONCILE_ITEMS": c::MAX_RECONCILE_ITEMS,
        "MAX_RECONCILE_JOURNAL_BYTES": c::MAX_RECONCILE_JOURNAL_BYTES,
        "MAX_JOURNAL": c::MAX_JOURNAL,
        "MIN_SLOTS": capacity::MIN_SLOTS,
        "MAX_SLOTS": capacity::MAX_SLOTS,
        "DEFAULT_SLOTS": capacity::DEFAULT_SLOTS,
        "RECONNECT_FIRST_MS": recovery::RECONNECT_FIRST_MS,
        "RECONNECT_MAX_MS": recovery::RECONNECT_MAX_MS,
        "RECONNECT_JITTER": recovery::RECONNECT_JITTER,
        "WAKE_EVERY_MS": recovery::WAKE_EVERY_MS,
        "SLEEP_THRESHOLD_MS": recovery::SLEEP_THRESHOLD_MS,
        "RECONCILE_CAUSES": c::RECONCILE_CAUSES,
        "PAIRING_TOKEN_PREFIX": pairing::PAIRING_TOKEN_PREFIX,
        "HOST_TOKEN_PREFIX": scrub::HOST_TOKEN_PREFIX,
        "DEFAULT_RUNNER_IMAGE": labels::DEFAULT_RUNNER_IMAGE,
        "RUNNER_BINARY_PATH": verification::RUNNER_BINARY_PATH,
        "ELF_MACHINE_AARCH64": verification::ELF_MACHINE_AARCH64,
        "CHECK_TITLES": titles,
        "ISOLATION_SENTENCES": sentences,
        "ISOLATION_NOT_MEASURED": isolation::ISOLATION_NOT_MEASURED,
        "CONNECT_TIMED_OUT_EXIT": isolation::CONNECT_TIMED_OUT_EXIT,
        "PLATFORM": c::PLATFORM,
        "RUNNER_LABEL_KEY": c::RUNNER_LABEL_KEY,
        "HOST_LABEL_KEY": c::HOST_LABEL_KEY,
        "PROBE_LABEL_KEY": c::PROBE_LABEL_KEY,
        "JIT_CONFIG_ENV": c::JIT_CONFIG_ENV,
        "RUNNER_ENTRY_SCRIPT": c::RUNNER_ENTRY_SCRIPT,
        "JOB_PROCESS": docker::JOB_PROCESS,
        "PROBE_PORT": c::PROBE_PORT,
        "PROBE_CONNECT_SECONDS": c::PROBE_CONNECT_SECONDS,
        "PROBE_STALE_MS": c::PROBE_STALE_MS,
        "ENGINE_EVERY_MS": c::ENGINE_EVERY_MS,
        "IMAGE_EVERY_MS": c::IMAGE_EVERY_MS,
        "KEYCHAIN_SERVICE": c::KEYCHAIN_SERVICE,
        "SERVICE_LABEL": c::SERVICE_LABEL,
        "SERVICE_ENV": c::SERVICE_ENV,
        "MAX_LOG_BYTES": c::MAX_LOG_BYTES,
        "OUTAGE_RECONCILE_MS": c::OUTAGE_RECONCILE_MS,
        "REPORT_ATTEMPTS": c::REPORT_ATTEMPTS,
        "REWAIT_UNITS": c::REWAIT_UNITS,
        "EXIT_KNOWN_UNITS": c::EXIT_KNOWN_UNITS,
        "REQUEST_TIMEOUT_MS": c::REQUEST_TIMEOUT_MS,
        "PROBE_PEER_SECONDS": c::PROBE_PEER_SECONDS,
        "MAX_OUTPUT_BYTES": c::MAX_OUTPUT_BYTES,
        "SERVICE_EXIT_TIMEOUT_S": c::SERVICE_EXIT_TIMEOUT_S,
        "SERVICE_STATE_EVERY_MS": c::SERVICE_STATE_EVERY_MS,
    });
    let (ours, theirs) = (ours.as_object().unwrap(), theirs.as_object().unwrap());
    for (name, value) in theirs {
        let mine = ours.get(name).unwrap_or_else(|| panic!("Rust has no constant for {name}"));
        // Numbers compare as numbers: 0.2 and 16384 are written alike on both sides.
        assert_eq!(mine, value, "{name}");
    }
    assert_eq!(ours.len(), theirs.len(), "Rust asserts a constant the generated file does not hold");
}
