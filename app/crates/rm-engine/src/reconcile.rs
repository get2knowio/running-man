//! Saying what is really here, doing exactly what the server answers, and
//! saying how that went.

use std::collections::HashSet;
use std::rc::Rc;

use rm_protocol::constants::{EXIT_KNOWN_UNITS, MAX_RECONCILE_ITEMS, MAX_RECONCILE_JOURNAL_BYTES};
use rm_protocol::labels::is_runner_id;
use rm_protocol::verification::{CheckId, evaluate_engine};
use rm_protocol::wire::{
    ContainerItem, ContainerState, DecisionAction, EngineAccount, JournalEntry, NetworkItem, ReconcileCause, ReconcileRequest,
    ReconcileResult, Removed,
};

use crate::docker::{parse_container_list, parse_network_list, remove_containers};
use crate::facts::{measure_engine, measure_host};
use crate::run::{Engine, Failure};

pub(crate) struct Measured {
    pub inventory_ok: bool,
    pub containers: Vec<ContainerItem>,
    pub networks: Vec<NetworkItem>,
}

fn size(entries: &[Rc<JournalEntry>]) -> usize {
    serde_json::to_string(entries).map(|text| text.len()).unwrap_or(usize::MAX)
}

impl Engine {
    /// Everything on this machine that carries the mark, as the engine lists it now.
    async fn measured(&self) -> Measured {
        let (listed, networks) = (self.measure.list(None).await, self.measure.networks(None).await);
        let mut containers: Vec<ContainerItem> = if listed.ok() {
            parse_container_list(&listed.stdout).into_iter().filter(|container| is_runner_id(&container.runner_id)).collect()
        } else {
            Vec::new()
        };
        let mut nets: Vec<NetworkItem> = if networks.ok() {
            parse_network_list(&networks.stdout).into_iter().filter(|network| is_runner_id(&network.runner_id)).collect()
        } else {
            Vec::new()
        };
        let whole = containers.len() <= MAX_RECONCILE_ITEMS && nets.len() <= MAX_RECONCILE_ITEMS;
        containers.truncate(MAX_RECONCILE_ITEMS);
        nets.truncate(MAX_RECONCILE_ITEMS);
        Measured { inventory_ok: listed.ok() && networks.ok() && whole, containers, networks: nets }
    }

    /// What is here, and the journal to match: a container that ended a moment ago is
    /// unlisted before its launch has said so, and would read as one that was lost.
    async fn measured_with_exits(&self) -> Measured {
        let found = self.measured().await;
        if !found.inventory_ok {
            return found;
        }
        let present: HashSet<&str> = found.containers.iter().map(|container| container.runner_id.as_str()).collect();
        let ending: Vec<_> =
            self.all_launches().into_iter().filter(|launch| launch.started.get() && !present.contains(launch.runner_id.as_str())).collect();
        if !ending.is_empty() {
            let all_kept = async {
                for launch in &ending {
                    launch.exit_kept.wait().await;
                }
            };
            tokio::select! {
                _ = all_kept => {}
                _ = self.sleep_lightly(self.deps.delay_ms * EXIT_KNOWN_UNITS) => {}
            }
        }
        found
    }

    /// What of the journal fits in one request. Anything older than that is sent first, by itself.
    async fn journal_to_tell(self: &Rc<Self>) -> Vec<Rc<JournalEntry>> {
        loop {
            let entries = self.deps.journal.entries();
            if size(&entries) <= MAX_RECONCILE_JOURNAL_BYTES {
                break;
            }
            match entries.first() {
                Some(oldest) if self.send_now(oldest).await => {}
                _ => break,
            }
        }
        let mut entries = self.deps.journal.entries();
        while size(&entries) > MAX_RECONCILE_JOURNAL_BYTES {
            entries.pop();
        }
        entries
    }

    pub(crate) async fn reconcile(self: &Rc<Self>, cause: ReconcileCause, gap_ms: u64) -> Result<(), Failure> {
        // A ticket this process held across a sleep has expired.
        if cause == ReconcileCause::Wake {
            for current in self.all_launches() {
                if current.container_running.get() {
                    continue;
                }
                current.stop_requested.set(true);
                current.released.set(true);
            }
        }
        self.era.set(self.era.get() + 1);
        let mut errors = Vec::new();
        let host = measure_host(&self.measure, &self.deps.process_arch, &mut errors).await;
        let engine = measure_engine(&self.measure, self.deps.docker_host.as_deref(), &mut errors).await;
        if self.stopping() {
            // The measurements were cut short and say nothing.
            return Err(Failure::Aborted);
        }
        let about_engine: Vec<_> = errors.into_iter().filter(|error| error.check.about_the_engine()).collect();
        debug_assert!(about_engine.iter().all(|error| matches!(error.check, CheckId::EngineLocation | CheckId::EngineArchitecture)));
        self.engine_seen(evaluate_engine(&engine, &about_engine).pass, &engine);
        // Before the containers are listed: a launch whose container appears meanwhile is then in
        // both, never in neither, which would read as a launch that came to nothing.
        let launching: Vec<String> = self
            .all_launches()
            .iter()
            .filter(|launch| !launch.started.get() && !launch.stop_requested.get())
            .map(|launch| launch.runner_id.clone())
            .collect();
        let found = self.measured_with_exits().await;
        // Those being retried as well: without them a container that ended reads as one that was lost.
        let sent = self.journal_to_tell().await;
        if self.stopping() {
            return Err(Failure::Aborted);
        }
        let request = ReconcileRequest {
            worker_version: rm_protocol::VERSION.to_string(),
            session_id: self.deps.session_id.clone(),
            cause,
            gap_ms,
            max_runners: self.max_runners(),
            host,
            engine: EngineAccount { facts: engine, errors: about_engine },
            inventory_ok: found.inventory_ok,
            containers: found.containers,
            networks: found.networks,
            launching,
            journal: sent,
        };
        let answer = self.until(self.deps.client.reconcile(&request)).await?;
        for entry in &request.journal {
            self.deps.journal.remove(entry).await;
        }
        self.telling.set(false);

        // A launch the server has cancelled must never be claimed.
        for runner_id in &answer.cancelled {
            if let Some(current) = self.launch_of(runner_id) {
                current.stop_requested.set(true);
            }
        }
        let mut removed = Vec::new();
        for decision in &answer.decisions {
            if !is_runner_id(&decision.runner_id) {
                continue;
            }
            let current = self.launch_of(&decision.runner_id);
            match decision.action {
                DecisionAction::Remove => {
                    let name = current.as_ref().map(|launch| launch.name.as_str()).unwrap_or(&decision.runner_id);
                    self.log(&format!("{name}: Removing ({}).", decision.reason));
                    if let Some(current) = &current {
                        current.stop_requested.set(true);
                    }
                    let result = remove_containers(&self.docker, &decision.runner_id).await;
                    removed.push(Removed { runner_id: decision.runner_id.clone(), removed: result.removed, detail: result.detail });
                }
                DecisionAction::Leave => {
                    self.log(&format!(
                        "{}: Left alone: the server has no record of it. See `running-man-worker cleanup`.",
                        decision.runner_id
                    ));
                }
                // `keep`, and anything this version does not know: nothing here is removed on a word it does not understand.
                DecisionAction::Keep | DecisionAction::Other => {
                    if current.is_none() && decision.action == DecisionAction::Keep {
                        let kept = request
                            .containers
                            .iter()
                            .find(|container| container.runner_id == decision.runner_id && container.state == ContainerState::Running);
                        if let Some(container) = kept {
                            self.adopt(container);
                        }
                    }
                }
            }
        }
        let left = self.measured_with_exits().await;
        // What ended meanwhile is told before it is seen to be missing.
        self.flush(false).await;
        self.era.set(self.era.get() + 1);
        let result = ReconcileResult { removed, inventory_ok: left.inventory_ok, containers: left.containers, networks: left.networks };
        match self.until(self.deps.client.reconcile_result(&answer.reconciliation_id, &result)).await {
            Ok(()) => {}
            Err(Failure::Api(error)) if error.status() == Some(409) => self.log("A newer reconciliation replaced this one."),
            Err(failure) => return Err(failure),
        }
        self.log("Reconciled with the server.");
        self.deps.observer.reconciled(cause);
        let now = self.now() as i64;
        self.update_view(|view| view.reconciliation = Some((now, cause)));
        Ok(())
    }
}
