//! Reading what the container engine prints (`worker/docker.ts`, the pure part).

use serde::{Deserialize, Serialize};

use crate::wire::{ContainerItem, ContainerState, NetworkItem};

/// The process the Actions runner starts for each job.
pub const JOB_PROCESS: &str = "Runner.Worker";

fn rows(stdout: &str) -> impl Iterator<Item = Vec<&str>> {
    stdout.split('\n').map(|line| line.trim().split('\t').collect::<Vec<_>>()).filter(|parts| !parts[0].is_empty())
}

/// `^Exited \((\d+)\)`
fn exit_code(status: &str) -> Option<i64> {
    let digits = status.strip_prefix("Exited (")?;
    let end = digits.find(|c: char| !c.is_ascii_digit())?;
    if end == 0 || !digits[end..].starts_with(')') {
        return None;
    }
    digits[..end].parse().ok()
}

/// Tab-separated id, runner mark, state, host mark, status. Anything not finished counts as running.
pub fn parse_container_list(stdout: &str) -> Vec<ContainerItem> {
    rows(stdout)
        .map(|parts| {
            let state = parts.get(2).copied().unwrap_or("");
            let exited = state == "exited" || state == "dead";
            ContainerItem {
                container_id: parts[0].to_string(),
                runner_id: parts.get(1).copied().unwrap_or("").to_string(),
                state: if exited { ContainerState::Exited } else { ContainerState::Running },
                exit_code: if exited { parts.get(4).and_then(|status| exit_code(status)) } else { None },
                host_label: parts.get(3).filter(|label| !label.is_empty()).map(|label| label.to_string()),
            }
        })
        .collect()
}

pub fn parse_network_list(stdout: &str) -> Vec<NetworkItem> {
    rows(stdout)
        .map(|parts| NetworkItem { network_id: parts[0].to_string(), runner_id: parts.get(1).copied().unwrap_or("").to_string() })
        .collect()
}

/// A probe container or network as listed: its id, and when the probe that made it began.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProbeEntry {
    pub id: String,
    pub stamp: Option<u64>,
}

pub fn parse_probe_list(stdout: &str) -> Vec<ProbeEntry> {
    rows(stdout)
        .map(|parts| {
            let stamp = parts.get(1).copied().unwrap_or("");
            let stamp = (!stamp.is_empty() && stamp.bytes().all(|b| b.is_ascii_digit())).then(|| stamp.parse().ok()).flatten();
            ProbeEntry { id: parts[0].to_string(), stamp }
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobProcess {
    Running,
    None,
    Unknown,
}

/// `\bword\b` with JavaScript's (ASCII) idea of a word.
fn has_word(line: &str, word: &str) -> bool {
    let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let bytes = line.as_bytes();
    line.match_indices(word).any(|(start, _)| {
        let end = start + word.len();
        (start == 0 || !is_word(bytes[start - 1])) && (end == bytes.len() || !is_word(bytes[end]))
    })
}

/// Whether `docker top` shows a job executing; unknown when its output cannot be read.
pub fn job_process(exit_code: i32, stdout: &str) -> JobProcess {
    if exit_code != 0 {
        return JobProcess::Unknown;
    }
    let mut lines = stdout.split('\n').filter(|line| !line.trim().is_empty());
    let Some(header) = lines.next() else { return JobProcess::Unknown };
    let rows: Vec<&str> = lines.collect();
    if !has_word(header, "PID") || !(has_word(header, "CMD") || has_word(header, "COMMAND")) || rows.is_empty() {
        return JobProcess::Unknown;
    }
    if rows.iter().any(|row| row.contains(JOB_PROCESS)) { JobProcess::Running } else { JobProcess::None }
}
