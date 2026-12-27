//! The service's log: `~/Library/Logs/running-man/worker.log`, one scrubbed
//! line per event with its time, rotated once at 5 MiB.

use std::path::{Path, PathBuf};
use std::rc::Rc;

use rm_platform::Clocks;
use rm_platform::fs::{append_private, private_dir};
use rm_protocol::constants::MAX_LOG_BYTES;
use rm_protocol::scrub::scrub_text;
use rm_protocol::text::iso_time;

pub struct LogSink {
    path: PathBuf,
    max_bytes: u64,
    clocks: Rc<dyn Clocks>,
}

impl LogSink {
    pub fn new(path: PathBuf, clocks: Rc<dyn Clocks>) -> Self {
        Self { path, max_bytes: MAX_LOG_BYTES, clocks }
    }

    pub fn with_max(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes;
        self
    }

    /// Never fails the caller: a log that cannot be written must not end the run.
    pub fn line(&self, text: &str) {
        let Some(directory) = self.path.parent() else { return };
        if private_dir(directory).is_err() {
            return;
        }
        let size = std::fs::metadata(&self.path).map(|metadata| metadata.len()).unwrap_or(0);
        if size >= self.max_bytes {
            let mut older = self.path.clone().into_os_string();
            older.push(".1");
            let _ = std::fs::rename(&self.path, older);
        }
        let line = format!("{} {}\n", iso_time(self.clocks.wall_ms() as i64), scrub_text(text));
        let _ = append_private(&self.path, line.as_bytes());
    }
}

/// The last lines of the log, oldest first; nothing when there is no log.
pub fn last_lines(path: &Path, lines: usize) -> Vec<String> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let all: Vec<&str> = text.split('\n').filter(|line| !line.is_empty()).collect();
    all[all.len().saturating_sub(lines)..].iter().map(|line| line.to_string()).collect()
}
