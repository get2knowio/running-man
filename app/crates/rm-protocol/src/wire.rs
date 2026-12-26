//! The messages of `/worker/v1` (`shared/protocol.ts`), as the engine sends and
//! reads them. Answers are read tolerantly: a key this version does not know is
//! kept beside the ones it does, never an error.

use std::rc::Rc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::isolation::Isolation;
use crate::secret::{HostToken, JitConfig};
use crate::verification::{EngineFacts, FactError, Facts, HostFacts, Reason};

// ── Pairing ─────────────────────────────────────────────────────────────────

/// What the dashboard shows about this machine. The raw hardware UUID never leaves it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDescription {
    pub display_name: String,
    pub hardware_id_hash: String,
    pub model: String,
    pub chip: String,
    pub os_version: String,
    pub hw_arch: String,
    pub worker_version: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairResponse {
    pub host_id: String,
    pub token: HostToken,
    #[serde(default)]
    pub deployment_label: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

// ── Poll ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContainerPresence {
    Running,
    Absent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryEntry {
    pub runner_id: String,
    pub container: ContainerPresence,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineReport {
    pub measured_ago_ms: u64,
    pub facts: EngineFacts,
    pub errors: Vec<FactError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollRequest {
    pub worker_version: String,
    pub session_id: String,
    pub max_runners: u8,
    pub inventory_ok: bool,
    pub runners: Vec<InventoryEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engine: Option<EngineReport>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRunner {
    pub id: String,
    pub name: String,
    pub launch_id: String,
    #[serde(default)]
    pub launch_expires_at: Value,
    pub image_ref: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PollCommand {
    None,
    Start(Box<StartRunner>),
    Stop {
        runner_id: String,
    },
    /// The registration is withdrawn: remove the container unless a job is executing in it.
    Retire {
        runner_id: String,
    },
    Cleanup {
        runner_id: String,
    },
    /// Say what is really on this machine before anything else happens.
    Resync,
    /// Run every native-ARM64 check for this image and post what was measured.
    Check {
        image_ref: String,
    },
    /// A command this version does not know: treated as nothing to do.
    Other(String),
}

/// One poll answer: the command, and whatever else the server said beside it.
#[derive(Debug, Clone, PartialEq)]
pub struct PollResponse {
    pub command: PollCommand,
    pub extra: Map<String, Value>,
}

impl PollResponse {
    pub fn from_value(value: Value) -> Result<Self, String> {
        let Value::Object(mut body) = value else { return Err("a poll answer is an object".into()) };
        let name =
            body.remove("command").and_then(|command| command.as_str().map(str::to_string)).ok_or("a poll answer names a command")?;
        let mut text = |key: &str| {
            body.remove(key).and_then(|value| value.as_str().map(str::to_string)).ok_or_else(|| format!("`{name}` needs `{key}`"))
        };
        let command = match name.as_str() {
            "none" => PollCommand::None,
            "resync" => PollCommand::Resync,
            "stop" => PollCommand::Stop { runner_id: text("runnerId")? },
            "retire" => PollCommand::Retire { runner_id: text("runnerId")? },
            "cleanup" => PollCommand::Cleanup { runner_id: text("runnerId")? },
            "check" => PollCommand::Check { image_ref: text("imageRef")? },
            "start" => {
                let runner = body.remove("runner").ok_or("`start` needs `runner`")?;
                PollCommand::Start(Box::new(serde_json::from_value(runner).map_err(|error| format!("`start`: {error}"))?))
            }
            _ => PollCommand::Other(name),
        };
        Ok(Self { command, extra: body })
    }

    pub fn to_value(&self) -> Value {
        let mut body = match &self.command {
            PollCommand::None => json!({ "command": "none" }),
            PollCommand::Resync => json!({ "command": "resync" }),
            PollCommand::Stop { runner_id } => json!({ "command": "stop", "runnerId": runner_id }),
            PollCommand::Retire { runner_id } => json!({ "command": "retire", "runnerId": runner_id }),
            PollCommand::Cleanup { runner_id } => json!({ "command": "cleanup", "runnerId": runner_id }),
            PollCommand::Check { image_ref } => json!({ "command": "check", "imageRef": image_ref }),
            PollCommand::Start(runner) => json!({ "command": "start", "runner": runner }),
            PollCommand::Other(name) => json!({ "command": name }),
        };
        if let Value::Object(map) = &mut body {
            map.extend(self.extra.clone());
        }
        body
    }
}

// ── Claim ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimRequest {
    pub session_id: String,
    pub launch_id: String,
    pub verification: Facts,
}

/// Holds the launch secret, so it can be neither printed nor serialised.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimResponse {
    pub jit_config: JitConfig,
    pub name: String,
    pub image_id: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The body of a refused claim.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerificationFailed {
    pub error: String,
    pub reasons: Vec<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl VerificationFailed {
    pub fn reason_codes(&self) -> Vec<&str> {
        self.reasons.iter().filter_map(|reason| reason.get("code").and_then(Value::as_str)).collect()
    }
}

/// An error answer of the server: `{ error, message? }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

// ── Runner events ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum RunnerEvent {
    ContainerStarted {
        container_id: String,
    },
    /// `None`: the container was gone when looked for, so how it ended is unknown.
    ContainerExited {
        exit_code: Option<i64>,
    },
    /// The engine re-attached to a kept container after restarting.
    Adopted {
        container_id: String,
    },
    Cleanup {
        container_removed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
    StartFailed {
        reason: String,
    },
    /// Sent instead of `claim`.
    Declined {
        reason: String,
    },
    RetireDeclined {
        reason: String,
    },
}

impl RunnerEvent {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::ContainerStarted { .. } => "container_started",
            Self::ContainerExited { .. } => "container_exited",
            Self::Adopted { .. } => "adopted",
            Self::Cleanup { .. } => "cleanup",
            Self::StartFailed { .. } => "start_failed",
            Self::Declined { .. } => "declined",
            Self::RetireDeclined { .. } => "retire_declined",
        }
    }
}

// ── Reconciliation and checks ───────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReconcileCause {
    Start,
    Wake,
    ContactRestored,
    EngineRestored,
    EngineStopped,
    ServerRequested,
}

impl ReconcileCause {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Wake => "wake",
            Self::ContactRestored => "contact_restored",
            Self::EngineRestored => "engine_restored",
            Self::EngineStopped => "engine_stopped",
            Self::ServerRequested => "server_requested",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContainerState {
    Running,
    Exited,
}

/// Something on the machine that carries the runner mark, as measured.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerItem {
    pub container_id: String,
    pub runner_id: String,
    pub state: ContainerState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i64>,
    pub host_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkItem {
    pub network_id: String,
    pub runner_id: String,
}

/// An outcome the server must learn, kept until it has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub runner_id: String,
    pub event: RunnerEvent,
    /// The machine's time of the fact.
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EngineAccount {
    pub facts: EngineFacts,
    pub errors: Vec<FactError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileRequest {
    pub worker_version: String,
    pub session_id: String,
    pub cause: ReconcileCause,
    pub gap_ms: u64,
    pub max_runners: u8,
    pub host: HostFacts,
    pub engine: EngineAccount,
    /// Whether listing containers and networks succeeded.
    pub inventory_ok: bool,
    pub containers: Vec<ContainerItem>,
    pub networks: Vec<NetworkItem>,
    /// Launches between `start` and a running container.
    pub launching: Vec<String>,
    pub journal: Vec<Rc<JournalEntry>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionAction {
    Keep,
    Remove,
    Leave,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub runner_id: String,
    pub action: DecisionAction,
    #[serde(default)]
    pub reason: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileResponse {
    pub reconciliation_id: String,
    pub state: String,
    pub decisions: Vec<Decision>,
    pub cancelled: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub journal_accepted: Option<u64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub runner_id: String,
    pub removed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileResult {
    pub removed: Vec<Removed>,
    pub inventory_ok: bool,
    pub containers: Vec<ContainerItem>,
    pub networks: Vec<NetworkItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckTrigger {
    Requested,
    ImageChanged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChecksRequest {
    pub image_ref: String,
    pub verification: Facts,
    pub trigger: CheckTrigger,
    /// Only once the image has been verified; left out otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isolation: Option<Isolation>,
}

/// The reasons of a refused claim, as the server gives them.
pub type ClaimReasons = Vec<Reason>;
