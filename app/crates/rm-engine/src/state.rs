//! `~/.config/running-man/`: the files of 0.4.0, read and written as it did,
//! so that either program can be started on the other's state. Keys this
//! version does not know are kept.

use std::path::{Path, PathBuf};

use rm_platform::fs::{private_dir, write_private};
use rm_protocol::isolation::{Isolation, parse_isolation};
use rm_protocol::secret::HostToken;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub use rm_platform::state_directory as directory;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenStore {
    Keychain,
    File,
}

/// `worker.json`. Debug is safe: the token prints as redacted.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerState {
    pub url: String,
    pub host_id: String,
    /// Present only with `tokenStore: "file"`, or left by a version before 0.4.0.
    #[serde(default)]
    pub token: Option<HostToken>,
    #[serde(default)]
    pub ca_cert_path: Option<String>,
    #[serde(default)]
    pub token_store: Option<TokenStore>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl WorkerState {
    /// The one place the token is written out: this file, where 0.4.0 keeps it too.
    fn to_file(&self) -> Value {
        let mut object = Map::new();
        object.insert("url".into(), self.url.clone().into());
        object.insert("hostId".into(), self.host_id.clone().into());
        if let Some(token) = &self.token {
            object.insert("token".into(), token.expose().into());
        }
        if let Some(path) = &self.ca_cert_path {
            object.insert("caCertPath".into(), path.clone().into());
        }
        if let Some(store) = self.token_store {
            object.insert("tokenStore".into(), serde_json::to_value(store).unwrap_or(Value::Null));
        }
        object.extend(self.extra.clone());
        Value::Object(object)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LastContact {
    pub at: i64,
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LastReconciliation {
    pub at: i64,
    pub cause: String,
}

/// Which engine a measurement was made with: another one makes it "not measured for this engine".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EngineKey {
    pub context_name: Option<String>,
    pub endpoint: Option<String>,
    pub server_version: Option<String>,
}

impl EngineKey {
    pub fn of(engine: &rm_protocol::verification::EngineFacts) -> Self {
        Self { context_name: engine.context_name.clone(), endpoint: engine.endpoint.clone(), server_version: engine.server_version.clone() }
    }
}

/// The latest isolation measurement, for `limit` and `status`. About this machine, not about a pairing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LastIsolation {
    pub isolation: Isolation,
    pub at: i64,
    /// Absent in a file 0.4.0 wrote: such a measurement is of an engine nobody recorded.
    pub engine: Option<EngineKey>,
}

impl LastIsolation {
    /// Whether this measurement says anything about the engine in use now.
    pub fn is_of(&self, current: &EngineKey) -> bool {
        self.engine.as_ref() == Some(current)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stopped {
    pub stopped_because: String,
    pub at: i64,
}

pub fn state_path(home: &Path) -> PathBuf {
    directory(home).join("worker.json")
}
fn contact_path(home: &Path) -> PathBuf {
    directory(home).join("last-contact.json")
}
fn reconciliation_path(home: &Path) -> PathBuf {
    directory(home).join("last-reconciliation.json")
}
fn isolation_path(home: &Path) -> PathBuf {
    directory(home).join("isolation.json")
}
fn stopped_path(home: &Path) -> PathBuf {
    directory(home).join("service.json")
}
pub fn journal_path(home: &Path) -> PathBuf {
    directory(home).join("journal.json")
}
pub fn socket_path(home: &Path) -> PathBuf {
    directory(home).join("engine.sock")
}

/// `None` when the file is not there; an error for one that is there and cannot be read.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read {}: {error}", path.display())),
    };
    serde_json::from_str(&text).map(Some).map_err(|error| format!("Could not read {}: {error}", path.display()))
}

/// Two-space JSON and a final newline, renamed into place: as 0.4.0 writes it.
pub fn write_json(home: &Path, path: &Path, value: &impl Serialize) -> Result<(), String> {
    let failed = |error: &dyn std::fmt::Display| format!("Could not write {}: {error}", path.display());
    private_dir(&directory(home)).map_err(|error| failed(&error))?;
    let mut text = serde_json::to_string_pretty(value).map_err(|error| failed(&error))?;
    text.push('\n');
    write_private(path, text.as_bytes()).map_err(|error| failed(&error))
}

pub fn load_state(home: &Path) -> Result<Option<WorkerState>, String> {
    read_json(&state_path(home))
}
pub fn save_state(home: &Path, state: &WorkerState) -> Result<(), String> {
    write_json(home, &state_path(home), &state.to_file())
}
pub fn load_last_contact(home: &Path) -> Option<LastContact> {
    read_json(&contact_path(home)).ok().flatten()
}
pub fn save_last_contact(home: &Path, contact: &LastContact) -> Result<(), String> {
    write_json(home, &contact_path(home), contact)
}
pub fn load_last_reconciliation(home: &Path) -> Option<LastReconciliation> {
    read_json(&reconciliation_path(home)).ok().flatten()
}
pub fn save_last_reconciliation(home: &Path, value: &LastReconciliation) -> Result<(), String> {
    write_json(home, &reconciliation_path(home), value)
}

pub fn load_last_isolation(home: &Path) -> Option<LastIsolation> {
    let stored: Value = read_json(&isolation_path(home)).ok().flatten()?;
    let isolation = parse_isolation(&stored)?;
    let at = stored.get("at")?.as_f64()? as i64;
    let engine = stored.get("engine").and_then(|engine| serde_json::from_value(engine.clone()).ok());
    Some(LastIsolation { isolation, at, engine })
}

pub fn save_last_isolation(home: &Path, value: &LastIsolation) -> Result<(), String> {
    let mut object = match serde_json::to_value(&value.isolation) {
        Ok(Value::Object(object)) => object,
        _ => Map::new(),
    };
    object.insert("at".into(), value.at.into());
    if let Some(engine) = &value.engine {
        object.insert("engine".into(), serde_json::to_value(engine).unwrap_or(Value::Null));
    }
    write_json(home, &isolation_path(home), &object)
}

pub fn load_stopped(home: &Path) -> Option<Stopped> {
    read_json(&stopped_path(home)).ok().flatten()
}
pub fn save_stopped(home: &Path, stopped: &Stopped) -> Result<(), String> {
    write_json(home, &stopped_path(home), stopped)
}
pub fn clear_stopped(home: &Path) {
    let _ = std::fs::remove_file(stopped_path(home));
}

/// The pairing and what belongs to it. The machine's own settings stay: the limit, the measurement, why the service stopped.
pub fn delete_state(home: &Path) {
    for path in [state_path(home), contact_path(home), reconciliation_path(home), journal_path(home)] {
        let _ = std::fs::remove_file(path);
    }
}
