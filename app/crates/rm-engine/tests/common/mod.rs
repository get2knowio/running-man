//! A running engine against a fake Mac and a scripted server, in the test's own time.
#![allow(dead_code, clippy::unwrap_used)]

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use rm_engine::client::WorkerClient;
use rm_engine::limits::Limit;
use rm_engine::run::{Deps, Engine, Observer, RunError};
use rm_protocol::isolation::Isolation;
use rm_protocol::secret::HostToken;
use rm_protocol::verification::EngineFacts;
use rm_protocol::wire::ReconcileCause;
use rm_testing::{FakeClocks, FakeMac, FakeServer, MemoryJournal, until};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

pub const TOKEN: &str = "rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
pub const HOST: &str = "host_0123456789abcdef";
pub const A: &str = "rnr_aaaaaaaaaaaaaaaa";
pub const B: &str = "rnr_bbbbbbbbbbbbbbbb";
pub const C: &str = "rnr_cccccccccccccccc";

#[derive(Default)]
pub struct Seen {
    pub contacts: RefCell<Vec<(bool, String)>>,
    pub reconciled: RefCell<Vec<ReconcileCause>>,
    pub isolations: RefCell<Vec<(Isolation, EngineFacts)>>,
}

impl Observer for Seen {
    fn contact(&self, ok: bool, message: &str) {
        self.contacts.borrow_mut().push((ok, message.to_string()));
    }
    fn reconciled(&self, cause: ReconcileCause) {
        self.reconciled.borrow_mut().push(cause);
    }
    fn isolation(&self, isolation: &Isolation, engine: &EngineFacts) {
        self.isolations.borrow_mut().push((isolation.clone(), engine.clone()));
    }
}

pub struct Rig {
    pub mac: Rc<FakeMac>,
    pub server: Rc<FakeServer>,
    pub clocks: Rc<FakeClocks>,
    pub journal: Rc<MemoryJournal>,
    pub lines: Rc<RefCell<Vec<String>>>,
    pub stop: CancellationToken,
    pub limit: Rc<Cell<u8>>,
    pub seen: Rc<Seen>,
    pub engine: Rc<Engine>,
    pub random: Rc<Cell<f64>>,
    done: RefCell<Option<JoinHandle<Result<(), RunError>>>>,
}

impl Rig {
    /// Built, not started.
    pub fn new() -> Self {
        Self::with(FakeMac::new(), 5)
    }

    pub fn with(mac: Rc<FakeMac>, delay_ms: u64) -> Self {
        let server = FakeServer::new();
        let clocks = Rc::new(FakeClocks::new());
        let journal = Rc::new(MemoryJournal::default());
        let lines = Rc::new(RefCell::new(Vec::new()));
        let stop = CancellationToken::new();
        let limit = Rc::new(Cell::new(1));
        let seen = Rc::new(Seen::default());
        let random = Rc::new(Cell::new(0.5));
        let client = WorkerClient::new("https://running-man.example", Some(HostToken::new(TOKEN)), false, server.clone()).unwrap();
        let engine = Engine::new(Deps {
            client,
            host_id: HOST.into(),
            journal: journal.clone(),
            session_id: "session-of-this-test".into(),
            runner: mac.clone(),
            docker_host: None,
            process_arch: "arm64".into(),
            log: {
                let lines = lines.clone();
                Rc::new(move |line: &str| lines.borrow_mut().push(line.to_string()))
            },
            stop: stop.clone(),
            delay_ms,
            observer: seen.clone(),
            limit: {
                let limit = limit.clone();
                Rc::new(move || Limit { max_runners: limit.get(), warning: None })
            },
            clocks: clocks.clone(),
            wake_every_ms: 5,
            random: {
                let random = random.clone();
                Rc::new(move || random.get())
            },
        });
        Self { mac, server, clocks, journal, lines, stop, limit, seen, engine, random, done: RefCell::new(None) }
    }

    pub fn start(&self) {
        let engine = self.engine.clone();
        *self.done.borrow_mut() = Some(tokio::task::spawn_local(async move { engine.run().await }));
    }

    /// Started, and reconciled with the server.
    pub async fn running() -> Self {
        let rig = Self::new();
        rig.start();
        rig.reconciled(1).await;
        rig
    }

    pub async fn reconciled(&self, times: usize) {
        until("reconciled", || self.seen.reconciled.borrow().len() >= times).await;
    }

    /// Asks the engine to stop and gives how `run` ended.
    pub async fn finish(&self) -> Result<(), RunError> {
        self.stop.cancel();
        self.ended().await
    }

    pub async fn ended(&self) -> Result<(), RunError> {
        let done = self.done.borrow_mut().take().unwrap();
        done.await.unwrap()
    }

    pub fn has_ended(&self) -> bool {
        self.done.borrow().as_ref().is_some_and(JoinHandle::is_finished)
    }

    pub fn output(&self) -> String {
        self.lines.borrow().join("\n")
    }

    pub fn said(&self, part: &str) -> bool {
        self.lines.borrow().iter().any(|line| line.contains(part))
    }

    /// A start of `id`, and its container up.
    pub async fn up(&self, id: &str, name: &str) {
        self.server.start(id, name);
        until("the container is reported started", || self.server.events_of(id).contains(&"container_started".to_string())).await;
    }

    pub async fn events(&self, id: &str, wanted: &[&str]) {
        until(&format!("{id}: {wanted:?}"), || self.server.events_of(id) == wanted).await;
    }
}
