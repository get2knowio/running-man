//! The most runners this machine will host at once, set on it by its owner and
//! by nothing else. `~/.config/running-man/limits.json`.

use std::path::{Path, PathBuf};

use rm_protocol::capacity::{DEFAULT_SLOTS, slot_count};
use serde_json::{Map, Value};

use crate::state::{directory, write_json};

pub fn limit_path(home: &Path) -> PathBuf {
    directory(home).join("limits.json")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limit {
    pub max_runners: u8,
    /// Why the file was not used.
    pub warning: Option<String>,
}

impl Default for Limit {
    fn default() -> Self {
        Self { max_runners: DEFAULT_SLOTS, warning: None }
    }
}

/// Absent, unreadable or out of range all read as 1: never more than was clearly asked for.
pub fn read_limit(home: &Path) -> Limit {
    let path = limit_path(home);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Limit::default(),
        Err(_) => {
            return Limit {
                max_runners: DEFAULT_SLOTS,
                warning: Some(format!("Could not read {}; allowing {DEFAULT_SLOTS} runner.", path.display())),
            };
        }
    };
    let held = serde_json::from_str::<Value>(&text).ok().and_then(|value| value.get("maxRunners").and_then(slot_count));
    match held {
        Some(max_runners) => Limit { max_runners, warning: None },
        None => Limit {
            max_runners: DEFAULT_SLOTS,
            warning: Some(format!("{} does not hold a whole number from 1 to 8; allowing {DEFAULT_SLOTS} runner.", path.display())),
        },
    }
}

/// Keeps whatever else the file holds: a later version may have put it there.
pub fn write_limit(home: &Path, max_runners: u8) -> Result<(), String> {
    if slot_count(&Value::from(max_runners)).is_none() {
        return Err("The limit is a whole number from 1 to 8.".into());
    }
    let path = limit_path(home);
    let mut held = match std::fs::read_to_string(&path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
        Some(Value::Object(held)) => held,
        _ => Map::new(),
    };
    held.insert("maxRunners".into(), max_runners.into());
    write_json(home, &path, &held)
}
