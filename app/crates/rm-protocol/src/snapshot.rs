//! What the engine publishes on its local channel and `status --json` prints
//! (specs/007-worker-menu-bar-app/data-model.md §2). The types have no field
//! that could hold the host token, a launch configuration or a pairing code.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::isolation::IsolationResult;
use crate::verification::CheckResult;

pub const SNAPSHOT_SCHEMA: u32 = 1;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub schema: u32,
    /// `None` when no engine is running (`status --json` built from the state files).
    pub engine: Option<EngineInfo>,
    pub indicator: Indicator,
    pub pairing: Pairing,
    pub contact: Contact,
    pub reconciliation: Option<Reconciliation>,
    pub pending_outcomes: usize,
    pub limit: LimitInfo,
    pub pause: PauseInfo,
    /// The server's summary of the pool. Always `None` until the server sends one (T071–T075).
    pub pool: Option<Value>,
    pub container_engine: ContainerEngine,
    pub isolation: Option<IsolationInfo>,
    pub checks: Option<Checks>,
    pub runners: Vec<RunnerEntry>,
    pub outcomes: Vec<Value>,
    pub service: ServiceInfo,
    pub server_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub version: String,
    pub session_id: String,
    pub pid: u32,
    pub started_at: i64,
    pub under_service: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IndicatorState {
    NotRunning,
    NeedsYou,
    OutOfContact,
    Starting,
    Draining,
    Held,
    Busy,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndicatorReason {
    pub code: String,
    pub text: String,
    pub action: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Counts {
    pub runners: usize,
    pub busy: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct HeldBy {
    pub machine: bool,
    pub dashboard: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Indicator {
    pub state: IndicatorState,
    pub text: String,
    pub since: i64,
    pub reasons: Vec<IndicatorReason>,
    pub counts: Counts,
    pub held_by: HeldBy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub paired: bool,
    pub url: Option<String>,
    pub host_id: Option<String>,
    pub token_store: Option<String>,
    pub credential_problem: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContactState {
    Ok,
    Failing,
    Never,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub state: ContactState,
    pub last_ok_at: Option<i64>,
    pub last_attempt_at: Option<i64>,
    /// Scrubbed, at most 200.
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reconciliation {
    pub at: i64,
    pub cause: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitInfo {
    pub max_runners: u8,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PauseInfo {
    pub paused: bool,
    pub at: Option<i64>,
    /// `true`, `false`, or `"unsupported"` when the server never acknowledged a pause.
    pub acknowledged: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerEngine {
    pub available: Option<bool>,
    pub since: Option<i64>,
    pub context_name: Option<String>,
    pub server_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationInfo {
    pub result: IsolationResult,
    pub observed: String,
    pub at: i64,
    pub valid_for_engine: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Checks {
    pub at: i64,
    pub ready: bool,
    pub results: Vec<CheckResult>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunnerState {
    Starting,
    Idle,
    Busy,
    BusyUnknown,
    Stopping,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunnerEntry {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub state: RunnerState,
    pub since: i64,
    pub adopted: bool,
    pub job: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub engine: String,
    pub interface: String,
    pub log_path: Option<String>,
    pub stop_reason: Option<String>,
}
