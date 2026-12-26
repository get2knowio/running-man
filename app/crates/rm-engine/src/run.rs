//! The `run` command: say what is on this machine, then poll, verify, claim,
//! run containers up to this machine's limit, report, clean up. Polling
//! continues while runners are up so that stop and retire can arrive.
//! Containers kept from an earlier process are adopted, never swept away.
//!
//! One thread, cooperative tasks: state is in cells and no borrow is held
//! across a point where another task can run.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::rc::Rc;
use std::time::Duration;

use rm_platform::wake::{ClockWake, Clocks, WakeSource};
use rm_protocol::constants::{ENGINE_EVERY_MS, MAX_INVENTORY, OUTAGE_RECONCILE_MS, REPORT_ATTEMPTS};
use rm_protocol::isolation::{Isolation, IsolationResult};
use rm_protocol::labels::is_runner_id;
use rm_protocol::recovery::{Backoff, SLEEP_THRESHOLD_MS};
use rm_protocol::verification::{EngineFacts, evaluate_engine};
use rm_protocol::wire::{
    ContainerPresence, EngineReport, InventoryEntry, JournalEntry, PollCommand, PollRequest, ReconcileCause, RunnerEvent,
};
use tokio::sync::Notify;
use tokio::task::spawn_local;
use tokio_util::sync::CancellationToken;

use crate::client::{ApiError, WorkerClient};
use crate::docker::{Docker, parse_container_list, remove_containers};
use crate::facts::measure_engine;
use crate::isolation::sweep_probes;
use crate::journal::Journal;
use crate::limits::Limit;
use crate::{CommandRunner, Log};

/// Told what `status` and the local channel show. Failing to keep it must not end the run.
pub trait Observer {
    fn contact(&self, _ok: bool, _message: &str) {}
    fn reconciled(&self, _cause: ReconcileCause) {}
    /// Whether runners here can reach each other, each time it has been measured, and with which engine.
    fn isolation(&self, _isolation: &Isolation, _engine: &EngineFacts) {}
}

pub struct NoObserver;
impl Observer for NoObserver {}

pub struct Deps {
    pub client: WorkerClient,
    /// The pairing this process speaks for; marked on what it creates.
    pub host_id: String,
    pub journal: Rc<dyn Journal>,
    /// New for every process: the server reconciles with each one.
    pub session_id: String,
    pub runner: Rc<dyn CommandRunner>,
    /// `DOCKER_HOST` from the environment, when set: reported, never used to decide.
    pub docker_host: Option<String>,
    /// The architecture this process was built for.
    pub process_arch: String,
    pub log: Log,
    /// Cancelled to stop `run`.
    pub stop: CancellationToken,
    /// The unit of the delays between retries; tests shorten it.
    pub delay_ms: u64,
    pub observer: Rc<dyn Observer>,
    /// The owner's limit, read before every poll and every start.
    pub limit: Rc<dyn Fn() -> Limit>,
    pub clocks: Rc<dyn Clocks>,
    /// How often to look for a sleep.
    pub wake_every_ms: u64,
    pub random: Rc<dyn Fn() -> f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunError {
    CredentialRefused,
}

pub const CREDENTIAL_REFUSED: &str = "The server no longer accepts this Mac's credential. Run `unpair`, then pair again.";

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(CREDENTIAL_REFUSED)
    }
}

/// Set once; anyone may wait for it.
#[derive(Clone, Default)]
pub struct Flag(Rc<(Cell<bool>, Notify)>);

impl Flag {
    pub fn set(&self) {
        self.0.0.set(true);
        self.0.1.notify_waiters();
    }
    pub fn is_set(&self) -> bool {
        self.0.0.get()
    }
    pub async fn wait(&self) {
        loop {
            let notified = self.0.1.notified();
            if self.is_set() {
                return;
            }
            notified.await;
        }
    }
}

pub(crate) struct Launch {
    pub runner_id: String,
    pub name: String,
    pub stop_requested: Cell<bool>,
    /// `docker run` has been issued and has not returned.
    pub container_running: Cell<bool>,
    /// Its container has been seen: no longer a launch in progress.
    pub started: Cell<bool>,
    /// Its container is gone, or will never exist: it no longer counts towards the limit.
    pub released: Cell<bool>,
    /// Set once the end of its container is in the journal.
    pub exit_kept: Flag,
    pub done: Flag,
    pub adopted: bool,
    pub since: i64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct Owed {
    pub cause: ReconcileCause,
    pub gap_ms: u64,
}

/// Why a request did not give an answer.
pub(crate) enum Failure {
    Api(ApiError),
    /// Cut short on purpose: the engine is stopping, or the machine slept.
    Aborted,
}

struct Sending {
    entry: Rc<JournalEntry>,
    done: Flag,
    sent: Cell<bool>,
}

pub(crate) struct LastImage {
    pub reference: String,
    pub id: Option<String>,
    pub at: u64,
}

/// What the local channel shows of the loop.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct View {
    pub contact: Option<bool>,
    pub contact_message: Option<String>,
    pub last_ok_at: Option<i64>,
    pub last_attempt_at: Option<i64>,
    pub engine_ok: Option<bool>,
    pub engine_since: Option<i64>,
    pub engine: EngineFacts,
    pub reconciliation: Option<(i64, ReconcileCause)>,
    pub isolation: Option<(Isolation, i64)>,
    pub max_runners: u8,
    pub limit_warning: Option<String>,
    pub runners: Vec<RunnerView>,
    pub pending_outcomes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunnerView {
    pub id: String,
    pub name: String,
    pub starting: bool,
    pub stopping: bool,
    pub adopted: bool,
    pub since: i64,
}

pub struct Engine {
    pub(crate) deps: Deps,
    /// For what must be seen through: a runner's own commands, and removals.
    pub(crate) docker: Docker,
    /// For measurements and listings: ended when the engine is asked to stop.
    pub(crate) measure: Docker,
    pub(crate) launches: RefCell<Vec<Rc<Launch>>>,
    engine_measured_at: Cell<Option<u64>>,
    limit_warning: RefCell<Option<String>>,
    /// A reconciliation that is owed, and why.
    pub(crate) owed: Cell<Option<Owed>>,
    pub(crate) engine_ok: Cell<Option<bool>>,
    pub(crate) checking: Cell<bool>,
    /// Asked for after what is being sent was measured, so not answered by it.
    pub(crate) asked_again: RefCell<Option<String>>,
    pub(crate) measuring: Cell<bool>,
    pub(crate) last_image: RefCell<Option<LastImage>>,
    /// The last isolation result that was said in the log.
    pub(crate) isolation_said: Cell<Option<IsolationResult>>,
    /// Ended to cut short whatever is being waited for, after a sleep.
    pub(crate) interrupt: RefCell<CancellationToken>,
    /// Requests under way, so that no outcome is sent twice at once.
    sending: RefCell<Vec<Rc<Sending>>>,
    /// Runners with an outcome that whoever learnt it is still keeping or sending, and how many.
    reporting: RefCell<HashMap<String, u32>>,
    /// The server is being told what is here, and has not yet answered.
    pub(crate) telling: Cell<bool>,
    /// Moves on whenever what was measured before may no longer be so.
    pub(crate) era: Cell<u64>,
    /// Runners to clean up once their launch has wound down.
    cleaning: RefCell<HashSet<String>>,
    backoff: RefCell<Backoff>,
    detector: RefCell<ClockWake>,
    contact: Cell<Option<bool>>,
    lost_at: Cell<Option<u64>>,
    view: RefCell<View>,
    changed: tokio::sync::watch::Sender<u64>,
}

struct Reporting<'a>(&'a Engine, &'a str);

impl Drop for Reporting<'_> {
    fn drop(&mut self) {
        let mut reporting = self.0.reporting.borrow_mut();
        match reporting.get_mut(self.1) {
            Some(others) if *others > 1 => *others -= 1,
            _ => {
                reporting.remove(self.1);
            }
        }
    }
}

impl Engine {
    pub fn new(deps: Deps) -> Rc<Self> {
        let docker = Docker::new(deps.runner.clone());
        let measure = docker.ending_with(deps.stop.clone());
        let detector = ClockWake::with(deps.clocks.clone(), deps.wake_every_ms, SLEEP_THRESHOLD_MS);
        Rc::new(Self {
            docker,
            measure,
            launches: RefCell::default(),
            engine_measured_at: Cell::new(None),
            limit_warning: RefCell::new(None),
            owed: Cell::new(Some(Owed { cause: ReconcileCause::Start, gap_ms: 0 })),
            engine_ok: Cell::new(None),
            checking: Cell::new(false),
            asked_again: RefCell::new(None),
            measuring: Cell::new(false),
            last_image: RefCell::new(None),
            isolation_said: Cell::new(None),
            interrupt: RefCell::new(CancellationToken::new()),
            sending: RefCell::default(),
            reporting: RefCell::default(),
            telling: Cell::new(false),
            era: Cell::new(0),
            cleaning: RefCell::default(),
            backoff: RefCell::default(),
            detector: RefCell::new(detector),
            contact: Cell::new(None),
            lost_at: Cell::new(None),
            view: RefCell::default(),
            changed: tokio::sync::watch::channel(0).0,
            deps,
        })
    }

    // ── Small things ──────────────────────────────────────────────────────

    pub(crate) fn log(&self, line: &str) {
        (self.deps.log)(line);
    }

    pub(crate) fn now(&self) -> u64 {
        self.deps.clocks.wall_ms()
    }

    pub(crate) fn stopping(&self) -> bool {
        self.deps.stop.is_cancelled()
    }

    pub(crate) fn interrupted(&self) -> bool {
        self.interrupt.borrow().is_cancelled()
    }

    pub(crate) async fn sleep(&self, ms: u64) {
        tokio::time::sleep(Duration::from_millis(ms)).await;
    }

    /// Ended early when the engine is asked to stop.
    pub(crate) async fn sleep_unless_stopped(&self, ms: u64) {
        tokio::select! {
            _ = self.sleep(ms) => {}
            _ = self.deps.stop.cancelled() => {}
        }
    }

    /// Ended early by a stop, and by a sleep of the machine.
    pub(crate) async fn sleep_lightly(&self, ms: u64) {
        let interrupt = self.interrupt.borrow().clone();
        tokio::select! {
            _ = self.sleep(ms) => {}
            _ = self.deps.stop.cancelled() => {}
            _ = interrupt.cancelled() => {}
        }
    }

    /// A request that a stop, or a sleep of the machine, cuts short.
    pub(crate) async fn until<T>(&self, request: impl Future<Output = Result<T, ApiError>>) -> Result<T, Failure> {
        let interrupt = self.interrupt.borrow().clone();
        tokio::select! {
            biased;
            _ = self.deps.stop.cancelled() => Err(Failure::Aborted),
            _ = interrupt.cancelled() => Err(Failure::Aborted),
            answer = request => answer.map_err(Failure::Api),
        }
    }

    pub(crate) fn launch_of(&self, runner_id: &str) -> Option<Rc<Launch>> {
        self.launches.borrow().iter().find(|launch| launch.runner_id == runner_id).cloned()
    }

    pub(crate) fn all_launches(&self) -> Vec<Rc<Launch>> {
        self.launches.borrow().clone()
    }

    pub(crate) fn new_launch(&self, runner_id: &str, name: &str, up: bool) -> Rc<Launch> {
        let launch = Rc::new(Launch {
            runner_id: runner_id.to_string(),
            name: name.to_string(),
            stop_requested: Cell::new(false),
            container_running: Cell::new(up),
            started: Cell::new(up),
            released: Cell::new(false),
            exit_kept: Flag::default(),
            done: Flag::default(),
            adopted: up,
            since: self.now() as i64,
        });
        self.launches.borrow_mut().push(launch.clone());
        self.touch();
        launch
    }

    /// The launch has wound down: it is forgotten, and whoever waits for it goes on.
    pub(crate) fn forget(&self, launch: &Rc<Launch>) {
        self.launches.borrow_mut().retain(|held| !Rc::ptr_eq(held, launch));
        launch.done.set();
        self.touch();
    }

    pub(crate) fn max_runners(&self) -> u8 {
        let current = (self.deps.limit)();
        let mut said = self.limit_warning.borrow_mut();
        if let Some(warning) = &current.warning
            && said.as_ref() != Some(warning)
        {
            self.log(&format!("Warning: {warning}"));
        }
        *said = current.warning;
        current.max_runners
    }

    // ── The local channel's view ─────────────────────────────────────────────

    /// Says that what `view` gives may have changed.
    pub(crate) fn touch(&self) {
        self.changed.send_modify(|version| *version += 1);
    }

    pub fn changes(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changed.subscribe()
    }

    pub fn view(&self) -> View {
        let mut view = self.view.borrow().clone();
        let limit = (self.deps.limit)();
        view.max_runners = limit.max_runners;
        view.limit_warning = limit.warning;
        view.pending_outcomes = self.deps.journal.entries().len();
        view.runners = self
            .all_launches()
            .iter()
            .map(|launch| RunnerView {
                id: launch.runner_id.clone(),
                name: launch.name.clone(),
                starting: !launch.started.get(),
                stopping: launch.stop_requested.get(),
                adopted: launch.adopted,
                since: launch.since,
            })
            .collect();
        view
    }

    pub(crate) fn update_view(&self, change: impl FnOnce(&mut View)) {
        change(&mut self.view.borrow_mut());
        self.touch();
    }

    /// Cuts short whatever is being waited for, so that the server learns of a change at once.
    pub fn nudge(&self) {
        self.interrupt.borrow().cancel();
    }

    pub fn session_id(&self) -> &str {
        &self.deps.session_id
    }

    /// Asks the engine to stop, as a signal would.
    pub fn stop(&self) {
        self.deps.stop.cancel();
    }

    // ── Outcomes: kept first, then sent ─────────────────────────────────────

    /// One request; false when it is worth another later.
    async fn send(self: &Rc<Self>, entry: &Rc<JournalEntry>) -> bool {
        let under = self.sending.borrow().iter().find(|sending| Rc::ptr_eq(&sending.entry, entry)).cloned();
        let state = match under {
            Some(under) => under,
            None => {
                let state = Rc::new(Sending { entry: entry.clone(), done: Flag::default(), sent: Cell::new(false) });
                self.sending.borrow_mut().push(state.clone());
                let (this, task) = (self.clone(), state.clone());
                // Beside whoever asked: it is seen through even when they stop waiting.
                spawn_local(async move {
                    let sent = match this.deps.client.report(&task.entry.runner_id, &task.entry.event).await {
                        Ok(()) => true,
                        // A refusal is final: it would be refused again.
                        Err(error) if error.is_refusal() => {
                            this.log(&format!("Could not report {}: {error}", task.entry.event.kind()));
                            true
                        }
                        Err(_) => false,
                    };
                    if sent {
                        this.deps.journal.remove(&task.entry).await;
                    }
                    task.sent.set(sent);
                    this.sending.borrow_mut().retain(|sending| !Rc::ptr_eq(sending, &task));
                    task.done.set();
                    this.touch();
                });
                state
            }
        };
        state.done.wait().await;
        state.sent.get()
    }

    /// An outcome learnt after a sleep belongs to the account of that sleep, which
    /// carries the journal and says why. Sent on its own it could arrive first, and
    /// the server would not know what had ended the runner.
    async fn deliver(self: &Rc<Self>, entry: &Rc<JournalEntry>) -> bool {
        if !self.stopping() {
            self.notice_sleep();
            if self.telling.get() || self.owed.get().is_some_and(|owed| owed.cause == ReconcileCause::Wake) {
                return false;
            }
        }
        self.send(entry).await
    }

    /// Sends this entry after anything older about the same runner: a removal must not arrive before the exit.
    async fn deliver_in_order(self: &Rc<Self>, entry: &Rc<JournalEntry>) -> bool {
        for older in self.deps.journal.entries() {
            if Rc::ptr_eq(&older, entry) {
                break;
            }
            if older.runner_id == entry.runner_id && !self.deliver(&older).await {
                return false;
            }
        }
        !self.deps.journal.entries().iter().any(|held| Rc::ptr_eq(held, entry)) || self.deliver(entry).await
    }

    pub(crate) async fn report(self: &Rc<Self>, runner_id: &str, event: RunnerEvent) {
        self.report_then(runner_id, event, None).await;
    }

    /// Saved first, then sent. What cannot be sent now is kept, however long it takes.
    pub(crate) async fn report_then(self: &Rc<Self>, runner_id: &str, event: RunnerEvent, kept: Option<&Flag>) {
        // In hand from before it is kept: it is in the journal while it is still being written there.
        *self.reporting.borrow_mut().entry(runner_id.to_string()).or_insert(0) += 1;
        let _in_hand = Reporting(self, runner_id);
        let kind = event.kind();
        let entry = self.deps.journal.append(runner_id, event, self.now() as i64).await;
        if let Some(kept) = kept {
            kept.set();
        }
        self.touch();
        for attempt in 1..=REPORT_ATTEMPTS {
            if self.deliver_in_order(&entry).await {
                return;
            }
            if attempt < REPORT_ATTEMPTS {
                let wait = self.deps.delay_ms * u64::from(attempt);
                if self.stopping() { self.sleep(wait).await } else { self.sleep_unless_stopped(wait).await }
            }
        }
        self.log(&format!("Cannot report {kind} yet. It is kept and will be sent when the server answers."));
    }

    /// What earlier attempts, or an earlier process, left behind. In order. Runners with an
    /// outcome in hand, or a request under way, can be passed over: one that hangs must not keep
    /// the machine from polling, and an outcome taken up here while it is still being kept would.
    pub(crate) async fn flush(self: &Rc<Self>, pass_over: bool) {
        let busy: HashSet<String> = if pass_over {
            let in_hand = self.reporting.borrow().keys().cloned().collect::<Vec<_>>();
            let under_way = self.sending.borrow().iter().map(|sending| sending.entry.runner_id.clone()).collect::<Vec<_>>();
            in_hand.into_iter().chain(under_way).collect()
        } else {
            HashSet::new()
        };
        for entry in self.deps.journal.entries() {
            if busy.contains(&entry.runner_id) {
                continue;
            }
            if !self.deliver(&entry).await {
                return;
            }
        }
    }

    pub(crate) async fn send_now(self: &Rc<Self>, entry: &Rc<JournalEntry>) -> bool {
        self.send(entry).await
    }

    // ── Cleaning up ────────────────────────────────────────────────────────

    pub(crate) async fn clean_up(self: &Rc<Self>, runner_id: &str, name: Option<&str>, own: Option<&Launch>) {
        let result = remove_containers(&self.docker, runner_id).await;
        // The server may hand out the freed slot before this report has returned.
        if let Some(own) = own
            && result.removed
        {
            own.released.set(true);
        }
        let prefix = name.map(|name| format!("{name}: ")).unwrap_or_default();
        let said = if result.removed {
            "Cleanup complete.".to_string()
        } else {
            format!("Cleanup incomplete: {}", result.detail.as_deref().unwrap_or(""))
        };
        self.log(&format!("{prefix}{said}"));
        self.report(runner_id, RunnerEvent::Cleanup { container_removed: result.removed, detail: result.detail }).await;
    }

    /// Cleaning up as asked by the server, after a launch that is just winding down. One that is up is for `stop`.
    async fn clean_up_after(self: &Rc<Self>, runner_id: &str) {
        let Some(current) = self.launch_of(runner_id) else { return self.clean_up(runner_id, None, None).await };
        if current.container_running.get() || !self.cleaning.borrow_mut().insert(runner_id.to_string()) {
            return;
        }
        let (this, runner_id) = (self.clone(), runner_id.to_string());
        spawn_local(async move {
            current.done.wait().await;
            this.clean_up(&runner_id, None, None).await;
            this.cleaning.borrow_mut().remove(&runner_id);
        });
    }

    /// Reports a container that no launch is looking after as gone.
    pub(crate) async fn remove_and_report(self: &Rc<Self>, runner_id: &str) {
        let result = remove_containers(&self.docker, runner_id).await;
        self.report(runner_id, RunnerEvent::ContainerExited { exit_code: Some(137) }).await;
        self.report(runner_id, RunnerEvent::Cleanup { container_removed: result.removed, detail: result.detail }).await;
    }

    /// Runner ids that count towards the limit: containers present, and launches that
    /// may still make one. `None` when the engine cannot list its containers.
    pub(crate) async fn occupying(&self) -> Option<HashSet<String>> {
        let listed = self.measure.list(None).await;
        if !listed.ok() {
            return None;
        }
        let mut ids: HashSet<String> = parse_container_list(&listed.stdout)
            .into_iter()
            .map(|container| if container.runner_id.is_empty() { container.container_id } else { container.runner_id })
            .collect();
        ids.extend(self.all_launches().iter().filter(|launch| !launch.released.get()).map(|launch| launch.runner_id.clone()));
        Some(ids)
    }

    pub(crate) async fn stop_launch(&self, current: &Launch) {
        current.stop_requested.set(true);
        if current.container_running.get() {
            remove_containers(&self.docker, &current.runner_id).await;
        } else {
            // With no `docker run` under way none will come.
            current.released.set(true);
        }
        self.touch();
    }

    async fn stop_all(&self) {
        let remaining = self.all_launches();
        for current in &remaining {
            self.stop_launch(current).await;
        }
        for current in &remaining {
            current.done.wait().await;
        }
    }

    // ── What is told with every poll ────────────────────────────────────────

    /// What is really there, asked of the engine rather than remembered.
    async fn inventory(&self) -> (bool, Vec<InventoryEntry>) {
        let listed = self.measure.list(None).await;
        let mut found: Vec<String> = Vec::new();
        if listed.ok() {
            for container in parse_container_list(&listed.stdout) {
                if is_runner_id(&container.runner_id) && !found.contains(&container.runner_id) {
                    found.push(container.runner_id);
                }
            }
        }
        let mut runners: Vec<InventoryEntry> =
            found.iter().map(|runner_id| InventoryEntry { runner_id: runner_id.clone(), container: ContainerPresence::Running }).collect();
        for launch in self.all_launches() {
            if !found.contains(&launch.runner_id) {
                runners.push(InventoryEntry { runner_id: launch.runner_id.clone(), container: ContainerPresence::Absent });
            }
        }
        let whole = runners.len() <= MAX_INVENTORY;
        runners.truncate(MAX_INVENTORY);
        (listed.ok() && whole, runners)
    }

    pub(crate) fn engine_seen(&self, ok: bool, facts: &EngineFacts) {
        let changed = self.engine_ok.get() != Some(ok);
        self.engine_ok.set(Some(ok));
        let now = self.now() as i64;
        self.update_view(|view| {
            if changed {
                view.engine_since = Some(now);
            }
            view.engine_ok = Some(ok);
            view.engine = facts.clone();
        });
    }

    /// At most every 30 seconds; observations only, the server decides.
    async fn engine(&self) -> Option<EngineReport> {
        let at = self.now();
        if self.engine_measured_at.get().is_some_and(|measured| at.saturating_sub(measured) < ENGINE_EVERY_MS) {
            return None;
        }
        self.engine_measured_at.set(Some(at));
        let mut errors = Vec::new();
        let facts = measure_engine(&self.measure, self.deps.docker_host.as_deref(), &mut errors).await;
        if self.stopping() {
            // Cut short: what it gave says nothing about the engine.
            return None;
        }
        let ok = evaluate_engine(&facts, &errors).pass;
        if let Some(before) = self.engine_ok.get()
            && before != ok
        {
            self.owed.set(Some(Owed { cause: if ok { ReconcileCause::EngineRestored } else { ReconcileCause::EngineStopped }, gap_ms: 0 }));
        }
        self.engine_seen(ok, &facts);
        Some(EngineReport { measured_ago_ms: self.now().saturating_sub(at), facts, errors })
    }

    // ── Sleep and contact ──────────────────────────────────────────────────

    pub(crate) fn notice_sleep(&self) {
        let Some(slept) = self.detector.borrow_mut().look() else { return };
        self.log(&format!("This Mac was asleep for about {} s.", (slept.ms as f64 / 1000.0).round() as u64));
        self.owed.set(Some(Owed { cause: ReconcileCause::Wake, gap_ms: slept.ms }));
        self.era.set(self.era.get() + 1);
        self.backoff.borrow_mut().reset();
        self.interrupt.borrow().cancel();
    }

    /// The delays are those of a 1 s unit; tests shorten the unit.
    fn backoff_ms(&self, backoff: &RefCell<Backoff>) -> u64 {
        backoff.borrow_mut().next((self.deps.random)()) * self.deps.delay_ms / 1000
    }

    fn said_contact(&self, ok: bool, message: &str) {
        self.deps.observer.contact(ok, message);
        let now = self.now() as i64;
        let message = rm_protocol::text::js_slice(&rm_protocol::scrub::scrub_text(message), 200).to_string();
        self.update_view(|view| {
            view.contact = Some(ok);
            view.last_attempt_at = Some(now);
            if ok {
                view.last_ok_at = Some(now);
            }
            view.contact_message = Some(message);
        });
    }

    /// Contact is gone, or the credential is: the only two ways a request here matters.
    async fn failed(&self, error: &ApiError) -> Result<(), RunError> {
        self.said_contact(false, &error.to_string());
        if error.status() == Some(401) {
            self.stop_all().await;
            return Err(RunError::CredentialRefused);
        }
        if self.contact.get() != Some(false) {
            self.log(&format!("Cannot reach the server: {error}. Retrying."));
        }
        self.contact.set(Some(false));
        if self.lost_at.get().is_none() {
            self.lost_at.set(Some(self.now()));
        }
        self.sleep_lightly(self.backoff_ms(&self.backoff)).await;
        Ok(())
    }

    // ── The loop ──────────────────────────────────────────────────────────

    /// Runs until asked to stop. Needs a `LocalSet`: launches run beside the loop.
    pub async fn run(self: &Rc<Self>) -> Result<(), RunError> {
        let watching = {
            let this = Rc::downgrade(self);
            let every = Duration::from_millis(self.deps.wake_every_ms.max(1));
            spawn_local(async move {
                loop {
                    tokio::time::sleep(every).await;
                    match this.upgrade() {
                        Some(engine) => engine.notice_sleep(),
                        None => return,
                    }
                }
            })
        };
        let result = self.run_loop().await;
        watching.abort();
        result
    }

    async fn run_loop(self: &Rc<Self>) -> Result<(), RunError> {
        // What a probe that was cut short left behind, without waiting for the next measurement.
        sweep_probes(&self.measure, self.now()).await;
        self.log("Waiting for work. Press Ctrl-C to stop.");
        // Reconciliations asked for one after another, with nothing else in between.
        let mut resyncs = 0u32;
        let resync_backoff = RefCell::new(Backoff::default());

        while !self.stopping() {
            if self.interrupted() {
                *self.interrupt.borrow_mut() = CancellationToken::new();
            }
            if let Some(reconciling) = self.owed.take() {
                self.telling.set(true);
                let outcome = self.reconcile(reconciling.cause, reconciling.gap_ms).await;
                self.telling.set(false);
                match outcome {
                    Ok(()) => self.backoff.borrow_mut().reset(),
                    Err(_) if self.stopping() => break,
                    // Cut short on purpose, after a sleep, which is what is owed now.
                    Err(_) if self.interrupted() => continue,
                    Err(Failure::Api(error)) if error.status() == Some(404) => {
                        self.log("The server cannot reconcile; update it to the same version as this worker.");
                    }
                    Err(failure) => {
                        if self.owed.get().is_none() {
                            self.owed.set(Some(reconciling));
                        }
                        if let Failure::Api(error) = failure {
                            self.failed(&error).await?;
                        }
                        continue;
                    }
                }
            }

            let max_runners = self.max_runners();
            let (inventory_ok, runners) = self.inventory().await;
            let engine = self.engine().await;
            if self.stopping() {
                break;
            }
            let request = PollRequest {
                worker_version: rm_protocol::VERSION.to_string(),
                session_id: self.deps.session_id.clone(),
                max_runners,
                inventory_ok,
                runners,
                engine,
            };
            let answer = match self.until(self.deps.client.poll(&request)).await {
                Ok(answer) => answer,
                Err(failure) => {
                    if self.stopping() {
                        break;
                    }
                    // The measurement did not arrive.
                    if request.engine.is_some() {
                        self.engine_measured_at.set(None);
                    }
                    // Cut short on purpose, after a sleep.
                    if self.interrupted() {
                        continue;
                    }
                    if let Failure::Api(error) = failure {
                        self.failed(&error).await?;
                    }
                    continue;
                }
            };
            if self.contact.get() == Some(false) {
                self.log("Back in contact.");
            }
            self.said_contact(true, "connected");
            self.contact.set(Some(true));
            self.backoff.borrow_mut().reset();
            let outage = self.lost_at.take().map(|lost| self.now().saturating_sub(lost)).unwrap_or(0);
            if outage >= OUTAGE_RECONCILE_MS && self.owed.get().is_none() {
                self.owed.set(Some(Owed { cause: ReconcileCause::ContactRestored, gap_ms: outage }));
            }

            if answer.command != PollCommand::Resync {
                resyncs = 0;
                resync_backoff.borrow_mut().reset();
            }
            match answer.command {
                PollCommand::Resync => {
                    if self.owed.get().is_none() {
                        self.owed.set(Some(Owed { cause: ReconcileCause::ServerRequested, gap_ms: 0 }));
                    }
                    // Something the last one could not settle: an engine that lists containers but not networks, say.
                    resyncs += 1;
                    if resyncs > 1 {
                        self.sleep_lightly(self.backoff_ms(&resync_backoff)).await;
                    }
                }
                PollCommand::Check { image_ref } => self.check(&image_ref, rm_protocol::wire::CheckTrigger::Requested),
                PollCommand::Start(runner) => self.begin(*runner).await,
                PollCommand::Stop { runner_id } => {
                    let current = self.launch_of(&runner_id);
                    self.log(&format!("{}: Stop requested.", current.as_ref().map(|launch| launch.name.as_str()).unwrap_or(&runner_id)));
                    match current {
                        Some(current) => self.stop_launch(&current).await,
                        None if is_runner_id(&runner_id) => self.remove_and_report(&runner_id).await,
                        None => {}
                    }
                }
                PollCommand::Retire { runner_id } => {
                    if is_runner_id(&runner_id) {
                        self.retire(&runner_id).await;
                    }
                }
                PollCommand::Cleanup { runner_id } => {
                    if is_runner_id(&runner_id) {
                        self.clean_up_after(&runner_id).await;
                    }
                }
                PollCommand::None | PollCommand::Other(_) => {
                    self.flush(true).await;
                    self.watch_image().await;
                    // The server holds the poll; this only guards against a hot loop.
                    self.sleep_lightly(self.deps.delay_ms.min(250)).await;
                }
            }
        }

        if !self.launches.borrow().is_empty() {
            self.log("Stopping: removing the active runner containers first.");
            self.stop_all().await;
        }
        Ok(())
    }
}
