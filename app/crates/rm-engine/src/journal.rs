//! Outcomes the server must learn, kept until it has:
//! `~/.config/running-man/journal.json`. Ids, event types, exit codes and short
//! scrubbed details; never a launch configuration or the host token.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use async_trait::async_trait;
use rm_protocol::constants::MAX_JOURNAL;
use rm_protocol::scrub::scrub_text;
use rm_protocol::wire::{JournalEntry, RunnerEvent};

use crate::Log;
use crate::state::{journal_path, read_json, write_json};

/// Entries are told apart by identity (`Rc::ptr_eq`), as two may say the same.
#[async_trait(?Send)]
pub trait Journal {
    /// Kept before the first attempt at delivery.
    async fn append(&self, runner_id: &str, event: RunnerEvent, at: i64) -> Rc<JournalEntry>;
    /// The server has it, or will never take it.
    async fn remove(&self, entry: &Rc<JournalEntry>);
    fn entries(&self) -> Vec<Rc<JournalEntry>>;
}

pub fn scrubbed(event: RunnerEvent) -> RunnerEvent {
    match event {
        RunnerEvent::StartFailed { reason } => RunnerEvent::StartFailed { reason: scrub_text(&reason) },
        RunnerEvent::Cleanup { container_removed, detail: Some(detail) } if !detail.is_empty() => {
            RunnerEvent::Cleanup { container_removed, detail: Some(scrub_text(&detail)) }
        }
        other => other,
    }
}

/// What both journals do to what they hold.
#[derive(Default)]
pub struct Held(pub Vec<Rc<JournalEntry>>);

impl Held {
    /// Adds an entry; over the limit the oldest `container_started` goes first, else the oldest of all.
    pub fn push(&mut self, entry: Rc<JournalEntry>, log: &dyn Fn(&str)) {
        self.0.push(entry);
        while self.0.len() > MAX_JOURNAL {
            let oldest = self.0.iter().position(|entry| matches!(entry.event, RunnerEvent::ContainerStarted { .. })).unwrap_or(0);
            let dropped = self.0.remove(oldest);
            log(&format!("Warning: too many undelivered outcomes; dropping {} of {}.", dropped.event.kind(), dropped.runner_id));
        }
    }

    pub fn remove(&mut self, entry: &Rc<JournalEntry>) -> bool {
        match self.0.iter().position(|held| Rc::ptr_eq(held, entry)) {
            Some(index) => {
                self.0.remove(index);
                true
            }
            None => false,
        }
    }
}

pub struct FileJournal {
    home: PathBuf,
    path: PathBuf,
    held: RefCell<Held>,
    log: Log,
}

impl FileJournal {
    pub fn open(home: &Path, log: Log) -> Self {
        let path = journal_path(home);
        let mut held = Vec::new();
        match read_json::<Vec<JournalEntry>>(&path) {
            Ok(Some(stored)) => {
                let skip = stored.len().saturating_sub(MAX_JOURNAL);
                held = stored.into_iter().skip(skip).map(Rc::new).collect();
            }
            Ok(None) => {}
            Err(error) => log(&format!("Warning: {error}. Starting an empty journal.")),
        }
        Self { home: home.to_path_buf(), path, held: RefCell::new(Held(held)), log }
    }

    /// The whole of what is held, at once: no two writes can cross.
    fn save(&self) {
        let entries = self.held.borrow().0.clone();
        if let Err(error) = write_json(&self.home, &self.path, &entries) {
            (self.log)(&format!("Warning: could not save the journal: {error}"));
        }
    }
}

#[async_trait(?Send)]
impl Journal for FileJournal {
    async fn append(&self, runner_id: &str, event: RunnerEvent, at: i64) -> Rc<JournalEntry> {
        let entry = Rc::new(JournalEntry { runner_id: runner_id.to_string(), event: scrubbed(event), at });
        self.held.borrow_mut().push(entry.clone(), &*self.log);
        self.save();
        entry
    }

    async fn remove(&self, entry: &Rc<JournalEntry>) {
        if self.held.borrow_mut().remove(entry) {
            self.save();
        }
    }

    fn entries(&self) -> Vec<Rc<JournalEntry>> {
        self.held.borrow().0.clone()
    }
}
