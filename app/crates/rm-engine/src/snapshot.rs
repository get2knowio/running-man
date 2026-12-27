//! Building what the local channel and `status --json` show, from the loop's
//! view and the state files. Nothing here can reach the credential: the view
//! and the files it reads from do not hold it.

use std::path::Path;

use rm_protocol::snapshot::{
    Contact, ContactState, ContainerEngine, Counts, EngineInfo, HeldBy, Indicator, IndicatorReason, IndicatorState, IsolationInfo,
    LimitInfo, Pairing, PauseInfo, Reconciliation, RunnerEntry, RunnerState, SNAPSHOT_SCHEMA, ServiceInfo, Snapshot,
};
use serde_json::Value;

use crate::journal::{FileJournal, Journal};
use crate::limits::read_limit;
use crate::run::View;
use crate::state::{self, EngineKey, TokenStore};

/// The pairing as the state file says it; never the token.
pub fn pairing(home: &Path, credential_problem: Option<String>) -> Pairing {
    match state::load_state(home) {
        Ok(Some(paired)) => Pairing {
            paired: true,
            url: Some(paired.url),
            host_id: Some(paired.host_id),
            token_store: Some(if paired.token_store == Some(TokenStore::File) { "file" } else { "keychain" }.to_string()),
            credential_problem,
        },
        Ok(None) => Pairing { paired: false, url: None, host_id: None, token_store: None, credential_problem: None },
        Err(problem) => Pairing { paired: false, url: None, host_id: None, token_store: None, credential_problem: Some(problem) },
    }
}

fn pause() -> PauseInfo {
    // Pausing needs the server's side, which this build does not have yet.
    PauseInfo { paused: false, at: None, acknowledged: Value::String("unsupported".into()) }
}

fn indicator(state: IndicatorState, text: &str, since: i64, reasons: Vec<IndicatorReason>, runners: usize) -> Indicator {
    Indicator { state, text: text.to_string(), since, reasons, counts: Counts { runners, busy: 0 }, held_by: HeldBy::default() }
}

/// With no engine running: what the files say.
pub fn not_running(home: &Path, service: ServiceInfo, credential_problem: Option<String>, now: i64) -> Snapshot {
    let limit = read_limit(home);
    let contact = state::load_last_contact(home);
    let isolation = state::load_last_isolation(home);
    Snapshot {
        schema: SNAPSHOT_SCHEMA,
        engine: None,
        indicator: indicator(IndicatorState::NotRunning, "The worker is not running", now, Vec::new(), 0),
        pairing: pairing(home, credential_problem),
        contact: match contact {
            Some(contact) => Contact {
                state: if contact.ok { ContactState::Ok } else { ContactState::Failing },
                last_ok_at: contact.ok.then_some(contact.at),
                last_attempt_at: Some(contact.at),
                message: Some(rm_protocol::text::js_slice(&rm_protocol::scrub::scrub_text(&contact.message), 200).to_string()),
            },
            None => Contact { state: ContactState::Never, last_ok_at: None, last_attempt_at: None, message: None },
        },
        reconciliation: state::load_last_reconciliation(home).map(|last| Reconciliation { at: last.at, cause: last.cause }),
        pending_outcomes: FileJournal::open(home, std::rc::Rc::new(|_| {})).entries().len(),
        limit: LimitInfo { max_runners: limit.max_runners, warning: limit.warning },
        pause: pause(),
        pool: None,
        container_engine: ContainerEngine { available: None, since: None, context_name: None, server_version: None },
        // Which engine is in use now is not measured without an engine running.
        isolation: isolation.map(|last| IsolationInfo {
            result: last.isolation.result,
            observed: last.isolation.observed,
            at: last.at,
            valid_for_engine: false,
        }),
        checks: None,
        runners: Vec::new(),
        outcomes: Vec::new(),
        service,
        server_version: None,
    }
}

/// From a running engine's view.
pub fn of_engine(view: &View, info: EngineInfo, home: &Path, service: ServiceInfo, now: i64) -> Snapshot {
    let runners: Vec<RunnerEntry> = view
        .runners
        .iter()
        .map(|runner| RunnerEntry {
            id: runner.id.clone(),
            name: runner.name.clone(),
            kind: "runner".into(),
            // Whether a job is executing is not measured between retirements yet.
            state: if runner.stopping {
                RunnerState::Stopping
            } else if runner.starting {
                RunnerState::Starting
            } else {
                RunnerState::BusyUnknown
            },
            since: runner.since,
            adopted: runner.adopted,
            job: None,
        })
        .collect();
    let count = runners.len();
    let indicator = if view.engine_ok == Some(false) {
        let reason = IndicatorReason {
            code: "container_engine".into(),
            text: "The container engine is not answering.".into(),
            action: "Start Docker Desktop, or whichever engine this Mac uses.".into(),
        };
        indicator(
            IndicatorState::NeedsYou,
            "Needs you: the container engine is not answering",
            view.engine_since.unwrap_or(now),
            vec![reason],
            count,
        )
    } else if view.contact == Some(false) {
        indicator(IndicatorState::OutOfContact, "Out of contact with the server", view.last_attempt_at.unwrap_or(now), Vec::new(), count)
    } else if view.contact.is_none() || view.reconciliation.is_none() {
        indicator(IndicatorState::Starting, "Starting", info.started_at, Vec::new(), count)
    } else if count > 0 {
        let text = if count == 1 { "1 runner".to_string() } else { format!("{count} runners") };
        indicator(IndicatorState::Busy, &text, now, Vec::new(), count)
    } else {
        indicator(IndicatorState::Idle, "Idle: waiting for work", now, Vec::new(), 0)
    };
    let current = EngineKey::of(&view.engine);
    let isolation = state::load_last_isolation(home).map(|last| IsolationInfo {
        valid_for_engine: last.is_of(&current),
        result: last.isolation.result,
        observed: last.isolation.observed,
        at: last.at,
    });
    Snapshot {
        schema: SNAPSHOT_SCHEMA,
        engine: Some(info),
        indicator,
        pairing: pairing(home, None),
        contact: Contact {
            state: match view.contact {
                Some(true) => ContactState::Ok,
                Some(false) => ContactState::Failing,
                None => ContactState::Never,
            },
            last_ok_at: view.last_ok_at,
            last_attempt_at: view.last_attempt_at,
            message: view.contact_message.clone(),
        },
        reconciliation: view.reconciliation.map(|(at, cause)| Reconciliation { at, cause: cause.as_str().to_string() }),
        pending_outcomes: view.pending_outcomes,
        limit: LimitInfo { max_runners: view.max_runners, warning: view.limit_warning.clone() },
        pause: pause(),
        pool: None,
        container_engine: ContainerEngine {
            available: view.engine_ok,
            since: view.engine_since,
            context_name: view.engine.context_name.clone(),
            server_version: view.engine.server_version.clone(),
        },
        isolation,
        checks: None,
        runners,
        outcomes: Vec::new(),
        service,
        server_version: None,
    }
}
