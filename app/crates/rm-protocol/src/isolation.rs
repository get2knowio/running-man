//! Whether two runners on one machine can reach each other (`shared/isolation.ts`).
//! Information for the owner: it limits nothing.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::text::js_slice;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IsolationResult {
    Isolated,
    NotIsolated,
    Unknown,
}

impl IsolationResult {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Isolated => "isolated",
            Self::NotIsolated => "not_isolated",
            Self::Unknown => "unknown",
        }
    }

    /// As `status` and `check` say it.
    pub fn in_words(self) -> &'static str {
        match self {
            Self::Isolated => "isolated",
            Self::NotIsolated => "not isolated",
            Self::Unknown => "unknown",
        }
    }

    /// One sentence per result, the same on the machine and in the dashboard.
    pub fn sentence(self) -> &'static str {
        match self {
            Self::Isolated => SENTENCE_ISOLATED,
            Self::NotIsolated => SENTENCE_NOT_ISOLATED,
            Self::Unknown => SENTENCE_UNKNOWN,
        }
    }
}

pub const SENTENCE_ISOLATED: &str = "Runners on this Mac cannot reach each other over the network.";
pub const SENTENCE_NOT_ISOLATED: &str = "Runners on this Mac's container engine can reach each other over the network. Use more than one at a time only for workflows you trust.";
pub const SENTENCE_UNKNOWN: &str = "Whether runners on this Mac can reach each other over the network could not be checked. Until it can, use more than one at a time only for workflows you trust.";
pub const ISOLATION_NOT_MEASURED: &str = "Whether runners on this Mac can reach each other over the network has not been measured. Until it is, use more than one at a time only for workflows you trust.";

/// `timeout`'s own exit code when it had to end the attempt.
pub const CONNECT_TIMED_OUT_EXIT: u32 = 124;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Isolation {
    pub result: IsolationResult,
    /// What the probe saw, in words.
    pub observed: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectOutcome {
    Reached,
    Blocked,
    Unclear,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Connect {
    pub outcome: ConnectOutcome,
    pub observed: String,
}

static EXIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^exit=([0-9]+)\s*$").expect("a valid pattern"));
static REFUSED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)connection refused").expect("a valid pattern"));
static NO_WAY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)no route to host|network is unreachable").expect("a valid pattern"));

/// Reads the output of one attempt (`...; echo "exit=$?"`). A refusal is an answer:
/// the peer was reached. Only silence, or the network saying there is no way, counts as blocked.
pub fn classify_connect(output: &str) -> Connect {
    let exit = EXIT.captures(output).map(|found| found[1].to_string());
    let last_line = output.split('\n').map(str::trim).rfind(|line| !line.is_empty() && !line.starts_with("exit="));
    let said = last_line.map(|line| format!(": {}", js_slice(line, 200))).unwrap_or_default();
    let answer = |outcome, observed: String| Connect { outcome, observed };
    let Some(exit) = exit else { return answer(ConnectOutcome::Unclear, format!("the attempt did not run{said}")) };
    if exit == "0" {
        return answer(ConnectOutcome::Reached, "connected".into());
    }
    if REFUSED.is_match(output) {
        return answer(ConnectOutcome::Reached, "connection refused (the peer answered)".into());
    }
    if NO_WAY.is_match(output) {
        return answer(ConnectOutcome::Blocked, "no route to the peer".into());
    }
    if exit.trim_start_matches('0') == CONNECT_TIMED_OUT_EXIT.to_string() {
        return answer(ConnectOutcome::Blocked, "no answer (timed out)".into());
    }
    answer(ConnectOutcome::Unclear, format!("exit {exit}{said}"))
}

/// The verdict from both attempts. The one within a network is the control:
/// unless it reaches the peer, silence across networks proves nothing.
pub fn judge_isolation(same_network: &str, other_network: &str) -> Isolation {
    let (control, across) = (classify_connect(same_network), classify_connect(other_network));
    let observed = format!("same network: {}; other network: {}", control.observed, across.observed);
    let result = match (across.outcome, control.outcome) {
        (ConnectOutcome::Reached, _) => IsolationResult::NotIsolated,
        (ConnectOutcome::Blocked, ConnectOutcome::Reached) => IsolationResult::Isolated,
        _ => IsolationResult::Unknown,
    };
    Isolation { result, observed }
}

/// Coerces untrusted JSON; `None` when it is not a measurement.
pub fn parse_isolation(input: &Value) -> Option<Isolation> {
    let result = match input.as_object()?.get("result")?.as_str()? {
        "isolated" => IsolationResult::Isolated,
        "not_isolated" => IsolationResult::NotIsolated,
        "unknown" => IsolationResult::Unknown,
        _ => return None,
    };
    let observed = input.get("observed").and_then(Value::as_str).map(|text| js_slice(text, 500)).unwrap_or("");
    Some(Isolation { result, observed: observed.to_string() })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeLevel {
    Warning,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Notice {
    pub level: NoticeLevel,
    pub text: &'static str,
}

/// What to say where more than one runner is wanted; `None` when there is nothing to warn about.
pub fn isolation_notice(isolation: Option<&Isolation>, wanted: u32) -> Option<Notice> {
    match isolation.map(|measured| measured.result) {
        _ if wanted <= 1 => None,
        Some(IsolationResult::Isolated) => None,
        Some(IsolationResult::NotIsolated) => Some(Notice { level: NoticeLevel::Warning, text: SENTENCE_NOT_ISOLATED }),
        Some(IsolationResult::Unknown) => Some(Notice { level: NoticeLevel::Note, text: SENTENCE_UNKNOWN }),
        None => Some(Notice { level: NoticeLevel::Note, text: ISOLATION_NOT_MEASURED }),
    }
}
