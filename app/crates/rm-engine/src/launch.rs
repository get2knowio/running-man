//! One runner, from the server's `start` to the report of its cleanup; adopting
//! a container an earlier process left; retiring an idle one.

use std::rc::Rc;

use rm_protocol::labels::{is_runner_id, is_runner_name, is_valid_image_ref};
use rm_protocol::text::js_slice_end;
use rm_protocol::verification::evaluate;
use rm_protocol::wire::{ClaimRequest, ContainerItem, ContainerState, RunnerEvent, StartRunner};
use tokio::task::spawn_local;

use crate::docker::{JobProcess, job_process, parse_container_list, remove_containers};
use crate::facts::{MeasureOptions, collect_facts};
use crate::run::{Engine, Launch};
use rm_platform::exec::CommandResult;
use rm_protocol::constants::REWAIT_UNITS;

/// `docker run` itself failing, as opposed to the runner inside it.
const DOCKER_FAILURE_EXITS: [i32; 3] = [125, 126, 127];

/// As JavaScript's `parseInt(text, 10)`: the whole number a text begins with.
fn leading_integer(text: &str) -> Option<i64> {
    let text = text.trim();
    let (sign, digits) = match text.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, text.strip_prefix('+').unwrap_or(text)),
    };
    let end = digits.bytes().position(|b| !b.is_ascii_digit()).unwrap_or(digits.len());
    // Past 2^53 JavaScript does not call it a safe integer; no exit code is anywhere near.
    digits[..end].parse::<i64>().ok().filter(|value| *value <= (1 << 53)).map(|value| sign * value)
}

impl Engine {
    pub(crate) async fn begin(self: &Rc<Self>, start: StartRunner) {
        // These reach a command line, so only accept the shapes the server generates.
        if !is_runner_id(&start.id) || !is_runner_name(&start.name) || !is_valid_image_ref(&start.image_ref) {
            self.log("Ignoring a start command with unexpected values.");
            return;
        }
        if self.launch_of(&start.id).is_some() {
            return;
        }
        let limit = self.max_runners();
        // An engine that is down is for the checks to report; they come before the second look.
        if let Some(present) = self.occupying().await
            && !present.contains(&start.id)
            && present.len() >= usize::from(limit)
        {
            return self.decline(&start, limit, false).await;
        }
        let own = self.new_launch(&start.id, &start.name, false);
        let this = self.clone();
        spawn_local(async move {
            this.launch(&start, &own).await;
            this.forget(&own);
        });
    }

    /// Before `claim`, so GitHub is never asked for a registration.
    async fn decline(self: &Rc<Self>, start: &StartRunner, limit: u8, uncounted: bool) {
        let why = if uncounted {
            "the containers already here cannot be counted".to_string()
        } else {
            format!("this Mac allows at most {limit} runner(s) at once")
        };
        self.log(&format!("{}: Declined: {why}.", start.name));
        self.report(&start.id, RunnerEvent::Declined { reason: "local_limit".into() }).await;
    }

    async fn launch(self: &Rc<Self>, start: &StartRunner, own: &Rc<Launch>) {
        let say = |line: &str| self.log(&format!("{}: {line}", start.name));
        self.log(&format!("Start requested: {}. Checking this Mac...", start.name));
        let options = MeasureOptions {
            image_ref: &start.image_ref,
            docker_host: self.deps.docker_host.as_deref(),
            process_arch: &self.deps.process_arch,
        };
        let facts = collect_facts(&self.measure, &options).await;
        // A measurement cut short by the stop says nothing; nothing has been claimed, so there is nothing to undo.
        if own.stop_requested.get() || self.stopping() {
            return say("Stopped before launch.");
        }
        let verdict = evaluate(&facts);
        for reason in &verdict.reasons {
            say(&format!("  refused ({}): {}", reason.code.as_str(), reason.message));
        }
        // Looked at again: a first image pull takes minutes, in which the owner can lower
        // the limit, and a count the engine did not give is not a count below it.
        if verdict.pass {
            let limit = self.max_runners();
            match self.occupying().await {
                None if self.stopping() => return say("Stopped before launch."),
                None => return self.decline(start, limit, true).await,
                Some(present) if present.len() > usize::from(limit) => return self.decline(start, limit, false).await,
                Some(_) => {}
            }
        }

        // Claim even after a local refusal: the server decides and records the reason.
        let request = ClaimRequest { session_id: self.deps.session_id.clone(), launch_id: start.launch_id.clone(), verification: facts };
        let claimed = match self.deps.client.claim(&start.id, &request).await {
            Ok(claimed) => claimed,
            Err(error) => return say(&format!("Claim refused: {error}")),
        };
        let facts = request.verification;
        // From here to `docker run` the launch configuration is held by this one value, which cannot be printed or copied.
        let jit_config = claimed.jit_config;
        let image_id = match facts.image.id.as_deref() {
            Some(id) if claimed.image_id == id && verdict.pass => id,
            _ => {
                drop(jit_config);
                self.report(&start.id, RunnerEvent::StartFailed { reason: "the claim did not match what this Mac verified".into() }).await;
                return self.clean_up(&start.id, Some(&start.name), Some(own)).await;
            }
        };

        if !own.stop_requested.get() {
            let network = self.docker.network_create(&start.id).await;
            if !network.ok() {
                let said = network.stderr.trim();
                let reason = format!(
                    "docker network create: {}",
                    if said.is_empty() { format!("exit code {}", network.exit_code) } else { said.to_string() }
                );
                say(&format!("The container could not be started: {reason}"));
                self.report(&start.id, RunnerEvent::StartFailed { reason: js_slice_end(&reason, 400).to_string() }).await;
                return self.clean_up(&start.id, Some(&start.name), Some(own)).await;
            }
        }
        if own.stop_requested.get() {
            self.report(&start.id, RunnerEvent::ContainerExited { exit_code: Some(0) }).await;
            return self.clean_up(&start.id, Some(&start.name), Some(own)).await;
        }

        say("Verified. Starting the container.");
        own.container_running.set(true);
        let mut running = {
            let (docker, name, runner_id, host_id, image_id) =
                (self.docker.clone(), start.name.clone(), start.id.clone(), self.deps.host_id.clone(), image_id.to_string());
            spawn_local(async move { docker.run_runner(&name, &runner_id, &host_id, &image_id, jit_config).await })
        };
        let joined = |result: Result<CommandResult, tokio::task::JoinError>| {
            result.unwrap_or_else(|error| CommandResult {
                exit_code: -1,
                stdout: String::new(),
                stderr: format!("docker run was not seen through: {error}"),
            })
        };

        // `docker run` stays attached, so look for the container to report it started.
        let mut result: Option<CommandResult> = None;
        let mut container_id: Option<String> = None;
        while result.is_none() && container_id.is_none() {
            let listed = self.docker.list(Some(&start.id)).await;
            if listed.ok() {
                container_id = parse_container_list(&listed.stdout)
                    .into_iter()
                    .next()
                    .map(|container| container.container_id)
                    .filter(|id| !id.is_empty());
            }
            if container_id.is_none() {
                tokio::select! {
                    biased;
                    finished = &mut running => result = Some(joined(finished)),
                    _ = self.sleep(self.deps.delay_ms) => {}
                }
            }
        }
        if let Some(container_id) = &container_id {
            own.started.set(true);
            self.touch();
            // A stop may have arrived before the container existed.
            if own.stop_requested.get() {
                self.docker.remove(container_id).await;
            }
            self.report(&start.id, RunnerEvent::ContainerStarted { container_id: container_id.clone() }).await;
        }

        let finished = match result {
            Some(finished) => finished,
            None => joined(running.await),
        };
        own.container_running.set(false);
        if container_id.is_none() && DOCKER_FAILURE_EXITS.contains(&finished.exit_code) && !own.stop_requested.get() {
            // Already without the launch configuration: `run_runner` replaces it in what the engine said.
            let said = finished.stderr.trim();
            let reason = if said.is_empty() { format!("docker run exited {}", finished.exit_code) } else { said.to_string() };
            say(&format!("The container could not be started: {reason}"));
            self.report(&start.id, RunnerEvent::StartFailed { reason: js_slice_end(&reason, 400).to_string() }).await;
        } else {
            // A container too short-lived to be seen did still start.
            if container_id.is_none() {
                self.report(&start.id, RunnerEvent::ContainerStarted { container_id: start.name.clone() }).await;
            }
            say(&format!("Runner exited with code {}.", finished.exit_code));
            self.report_then(
                &start.id,
                RunnerEvent::ContainerExited { exit_code: Some(i64::from(finished.exit_code)) },
                Some(&own.exit_kept),
            )
            .await;
        }
        self.clean_up(&start.id, Some(&start.name), Some(own)).await;
    }

    /// Watches a container this process did not start, as it would one it had.
    pub(crate) fn adopt(self: &Rc<Self>, container: &ContainerItem) {
        let (runner_id, container_id) = (container.runner_id.clone(), container.container_id.clone());
        let own = self.new_launch(&runner_id, &runner_id, true);
        self.log(&format!("{runner_id}: Keeping the container that is already running."));
        // Waited for from now on: once a container has been removed its exit code is lost.
        fn wait(this: &Engine, container_id: &str) -> tokio::task::JoinHandle<CommandResult> {
            let (docker, container_id) = (this.docker.clone(), container_id.to_string());
            spawn_local(async move { docker.wait(&container_id).await })
        }
        let mut waiting = wait(self, &container_id);
        let this = self.clone();
        spawn_local(async move {
            this.report(&runner_id, RunnerEvent::Adopted { container_id: container_id.clone() }).await;
            let mut exit_code: Option<i64> = None;
            loop {
                let waited = waiting.await.unwrap_or_else(|_| CommandResult { exit_code: -1, ..CommandResult::default() });
                if let (true, Some(code)) = (waited.ok(), leading_integer(&waited.stdout)) {
                    exit_code = Some(code);
                    break;
                }
                // Not being able to wait is not the same as the container having gone: an engine
                // that restarts ends every wait. Ask until it says which it is.
                let listed = this.docker.list(Some(&runner_id)).await;
                if listed.ok() && !parse_container_list(&listed.stdout).iter().any(|container| container.state == ContainerState::Running) {
                    // Gone. When that was this engine's own removal, it is known how it ended.
                    if own.stop_requested.get() {
                        exit_code = Some(137);
                    }
                    break;
                }
                if own.stop_requested.get() || this.stopping() {
                    // Ctrl-C in a terminal ends the wait too. The runner is still removed and reported first.
                    if remove_containers(&this.docker, &runner_id).await.removed {
                        exit_code = Some(137);
                        break;
                    }
                    this.log(&format!("{runner_id}: Could not remove the container; it is left as it is."));
                    return this.forget(&own);
                }
                this.sleep_unless_stopped(this.deps.delay_ms * REWAIT_UNITS).await;
                waiting = wait(&this, &container_id);
            }
            own.container_running.set(false);
            let with = exit_code.map(|code| format!(" with code {code}")).unwrap_or_default();
            this.log(&format!("{runner_id}: Runner exited{with}."));
            this.report_then(&runner_id, RunnerEvent::ContainerExited { exit_code }, Some(&own.exit_kept)).await;
            this.clean_up(&runner_id, Some(&runner_id), Some(&own)).await;
            this.forget(&own);
        });
    }

    /// The server has withdrawn the registration; only a job already here may keep the container.
    pub(crate) async fn retire(self: &Rc<Self>, runner_id: &str) {
        let current = self.launch_of(runner_id);
        // The launch notices before its `docker run` and reports the rest itself.
        if let Some(current) = &current
            && !current.container_running.get()
        {
            current.stop_requested.set(true);
            return;
        }
        let listed = self.docker.list(Some(runner_id)).await;
        let container = if listed.ok() { parse_container_list(&listed.stdout).into_iter().next() } else { None };
        if listed.ok() && container.is_none() {
            // Still being created: the server asks again.
            if current.is_some() {
                return;
            }
            return self.remove_and_report(runner_id).await;
        }
        let job = match &container {
            Some(container) => {
                let top = self.docker.top(&container.container_id).await;
                job_process(top.exit_code, &top.stdout)
            }
            None => JobProcess::Unknown,
        };
        let name = current.as_ref().map(|launch| launch.name.as_str()).unwrap_or(runner_id);
        if job != JobProcess::None {
            let running = job == JobProcess::Running;
            self.log(&format!(
                "{name}: Not retiring: {}.",
                if running { "a job is running" } else { "cannot tell whether a job is running" }
            ));
            let reason = if running { "job_running" } else { "cannot_tell" };
            return self.report(runner_id, RunnerEvent::RetireDeclined { reason: reason.into() }).await;
        }
        self.log(&format!("{name}: Retiring the idle runner."));
        match &current {
            Some(current) => self.stop_launch(current).await,
            None => self.remove_and_report(runner_id).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::leading_integer;

    // inventory: B-156
    #[test]
    fn an_exit_code_is_the_whole_number_the_output_begins_with() {
        assert_eq!(leading_integer("0\n"), Some(0));
        assert_eq!(leading_integer(" 137 \n"), Some(137));
        assert_eq!(leading_integer("12abc"), Some(12));
        assert_eq!(leading_integer("-1"), Some(-1));
        for none in ["", "\n", "abc", "-", "99999999999999999999"] {
            assert_eq!(leading_integer(none), None, "{none:?}");
        }
    }
}
