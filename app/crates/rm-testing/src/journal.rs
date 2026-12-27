use std::cell::RefCell;
use std::rc::Rc;

use async_trait::async_trait;
use rm_engine::journal::{Held, Journal};
use rm_engine::run::Flag;
use rm_protocol::wire::{JournalEntry, RunnerEvent};

/// A journal that is kept nowhere, for a test of what the loop does with one.
#[derive(Default)]
pub struct MemoryJournal {
    held: RefCell<Held>,
    /// While set, an entry is held from the moment it is appended, and the append returns only once the gate opens.
    pub keeping: RefCell<Option<Flag>>,
}

impl MemoryJournal {
    pub fn place(&self, runner_id: &str, event: RunnerEvent, at: i64) -> Rc<JournalEntry> {
        let entry = Rc::new(JournalEntry { runner_id: runner_id.to_string(), event, at });
        self.held.borrow_mut().0.push(entry.clone());
        entry
    }
}

#[async_trait(?Send)]
impl Journal for MemoryJournal {
    async fn append(&self, runner_id: &str, event: RunnerEvent, at: i64) -> Rc<JournalEntry> {
        let entry = Rc::new(JournalEntry { runner_id: runner_id.to_string(), event, at });
        self.held.borrow_mut().push(entry.clone(), &|_| {});
        let gate = self.keeping.borrow().clone();
        if let Some(gate) = gate {
            gate.wait().await;
        }
        entry
    }

    async fn remove(&self, entry: &Rc<JournalEntry>) {
        self.held.borrow_mut().remove(entry);
    }

    fn entries(&self) -> Vec<Rc<JournalEntry>> {
        self.held.borrow().0.clone()
    }
}
