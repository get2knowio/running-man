//! Where the app writes what it observes: one line per observation, each with
//! the wall clock, to standard output and to a file — an app opened from the
//! Finder has no terminal.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

/// `~/.running-man-evaluation/eval-app.log`: beside the engine spike's files, removed by its `cleanup`.
pub fn default_path(home: &Path) -> PathBuf {
    home.join(".running-man-evaluation").join("eval-app.log")
}

fn time_of_day(wall_ms: u64) -> String {
    let seconds = wall_ms / 1000 % 86_400;
    format!("{:02}:{:02}:{:02}.{:03}Z", seconds / 3600, seconds % 3600 / 60, seconds % 60, wall_ms % 1000)
}

pub fn wall_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_millis() as u64).unwrap_or(0)
}

/// Shared by the main thread and the threads that only keep time.
#[derive(Clone)]
pub struct Journal {
    file: Arc<Mutex<Option<File>>>,
    echo: bool,
    lines: Arc<Mutex<Vec<String>>>,
}

impl Journal {
    /// Appends to `path` when it can be opened; an app that cannot write there still prints.
    pub fn open(path: Option<&Path>, echo: bool) -> Self {
        let file = path.and_then(|path| {
            if let Some(directory) = path.parent() {
                let _ = std::fs::create_dir_all(directory);
            }
            OpenOptions::new().append(true).create(true).open(path).ok()
        });
        Self { file: Arc::new(Mutex::new(file)), echo, lines: Arc::default() }
    }

    pub fn note(&self, line: impl AsRef<str>) {
        self.note_at(wall_ms(), line.as_ref());
    }

    pub fn note_at(&self, wall_ms: u64, line: &str) {
        let stamped = format!("{} {line}", time_of_day(wall_ms));
        if self.echo {
            println!("{stamped}");
        }
        if let Ok(mut file) = self.file.lock()
            && let Some(file) = file.as_mut()
        {
            let _ = writeln!(file, "{stamped}");
        }
        if let Ok(mut lines) = self.lines.lock() {
            // The window shows the latest; the file has everything.
            if lines.len() >= 200 {
                lines.remove(0);
            }
            lines.push(stamped);
        }
    }

    /// The most recent lines, newest last.
    pub fn recent(&self, count: usize) -> Vec<String> {
        self.lines.lock().map(|lines| lines[lines.len().saturating_sub(count)..].to_vec()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_line_is_stamped_and_kept_in_the_file_and_in_memory() {
        let directory = std::env::temp_dir().join(format!("eval-app-journal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        let path = default_path(&directory);
        let journal = Journal::open(Some(&path), false);
        journal.note_at(1_798_276_502_042, "state 1 of 8");
        journal.clone().note_at(1_798_276_507_000, "state 2 of 8");
        assert_eq!(std::fs::read_to_string(&path).expect("the file"), "09:15:02.042Z state 1 of 8\n09:15:07.000Z state 2 of 8\n");
        assert_eq!(journal.recent(1), ["09:15:07.000Z state 2 of 8"]);
        assert_eq!(journal.recent(5).len(), 2);
        // Opened again, it appends.
        Journal::open(Some(&path), false).note_at(0, "again");
        assert_eq!(std::fs::read_to_string(&path).expect("the file").lines().count(), 3);
        let _ = std::fs::remove_dir_all(&directory);
    }

    #[test]
    fn a_file_that_cannot_be_opened_does_not_stop_the_app() {
        let journal = Journal::open(Some(Path::new("/nonexistent-root-directory/x/eval-app.log")), false);
        journal.note("still here");
        assert_eq!(journal.recent(1).len(), 1);
        for index in 0..250 {
            journal.note_at(0, &format!("line {index}"));
        }
        assert_eq!(journal.recent(1000).len(), 200);
    }
}
