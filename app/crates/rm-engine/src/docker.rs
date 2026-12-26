//! Every container-engine command the engine is allowed to run
//! (002–004 contracts/worker-cli.md). The only platform ever named is
//! `linux/arm64`; no mount, no socket, no `--privileged`; removal and waiting
//! only by id. Each command is built by one function with a constant shape.

use std::rc::Rc;

use rm_platform::exec::{CommandResult, CommandRunner, RunOptions};
use rm_protocol::constants::{
    HOST_LABEL_KEY, JIT_CONFIG_ENV, PLATFORM, PROBE_CONNECT_SECONDS, PROBE_LABEL_KEY, PROBE_PEER_SECONDS, PROBE_PORT, RUNNER_ENTRY_SCRIPT,
    RUNNER_LABEL_KEY,
};
pub use rm_protocol::docker::{JobProcess, ProbeEntry, job_process, parse_container_list, parse_network_list, parse_probe_list};
use rm_protocol::secret::JitConfig;
use rm_protocol::verification::RUNNER_BINARY_PATH;
use tokio_util::sync::CancellationToken;

/// One network per runner. Whether that keeps runners apart depends on the
/// container engine, which is why it is measured and not assumed.
pub fn network_name(runner_id: &str) -> String {
    format!("rm-{runner_id}")
}

/// The argument lists, as pure functions: what the allowlist test enumerates.
pub mod args {
    use super::*;

    fn list(parts: &[&str]) -> Vec<String> {
        std::iter::once("docker").chain(parts.iter().copied()).map(String::from).collect()
    }

    fn label_filter(key: &str, runner_id: Option<&str>) -> String {
        match runner_id {
            Some(id) => format!("label={key}={id}"),
            None => format!("label={key}"),
        }
    }

    pub fn context_inspect() -> Vec<String> {
        list(&["context", "inspect", "--format", "{{json .}}"])
    }
    pub fn info() -> Vec<String> {
        list(&["info", "--format", "{{json .}}"])
    }
    pub fn image_inspect(reference: &str) -> Vec<String> {
        list(&["image", "inspect", "--format", "{{json .}}", reference])
    }
    pub fn pull(reference: &str) -> Vec<String> {
        list(&["pull", "--platform", PLATFORM, reference])
    }

    /// A throw-away, network-less container that reads the runner program's header.
    pub fn probe(image_id: &str) -> Vec<String> {
        let script = [
            format!("p={RUNNER_BINARY_PATH}"),
            r#"[ -f "$p" ] || p=$(command -v Runner.Listener)"#.to_string(),
            r#"echo "path=$p""#.to_string(),
            r#"echo "uname=$(uname -m)""#.to_string(),
            r#"echo "elf=$(od -An -tx1 -j18 -N2 "$p")""#.to_string(),
        ]
        .join("; ");
        list(&["run", "--rm", "--platform", PLATFORM, "--network", "none", "--entrypoint", "/bin/sh", image_id, "-c", &script])
    }

    /// The one disposable runner. The launch configuration is named, never given: it travels in the child's environment.
    pub fn run_runner(name: &str, runner_id: &str, host_id: &str, image_id: &str) -> Vec<String> {
        list(&[
            "run",
            "--rm",
            "--name",
            name,
            "--platform",
            PLATFORM,
            "--label",
            &format!("{RUNNER_LABEL_KEY}={runner_id}"),
            "--label",
            &format!("{HOST_LABEL_KEY}={host_id}"),
            "--network",
            &network_name(runner_id),
            "-e",
            JIT_CONFIG_ENV,
            image_id,
            RUNNER_ENTRY_SCRIPT,
        ])
    }

    /// Containers (running or not) of one runner, or of any runner.
    pub fn list_containers(runner_id: Option<&str>) -> Vec<String> {
        let format = format!(
            "{{{{.ID}}}}\t{{{{.Label \"{RUNNER_LABEL_KEY}\"}}}}\t{{{{.State}}}}\t{{{{.Label \"{HOST_LABEL_KEY}\"}}}}\t{{{{.Status}}}}"
        );
        list(&["ps", "-a", "--filter", &label_filter(RUNNER_LABEL_KEY, runner_id), "--format", &format])
    }

    /// By id, found through the label: never by name.
    pub fn remove(container_id: &str) -> Vec<String> {
        list(&["rm", "-f", container_id])
    }
    /// Blocks until a kept container ends, and prints its exit code.
    pub fn wait(container_id: &str) -> Vec<String> {
        list(&["wait", container_id])
    }
    pub fn network_create(runner_id: &str) -> Vec<String> {
        list(&["network", "create", "--label", &format!("{RUNNER_LABEL_KEY}={runner_id}"), &network_name(runner_id)])
    }
    pub fn network_remove(network_id: &str) -> Vec<String> {
        list(&["network", "rm", network_id])
    }
    pub fn networks(runner_id: Option<&str>) -> Vec<String> {
        let format = format!("{{{{.ID}}}}\t{{{{.Label \"{RUNNER_LABEL_KEY}\"}}}}");
        list(&["network", "ls", "--filter", &label_filter(RUNNER_LABEL_KEY, runner_id), "--format", &format])
    }
    pub fn top(container_id: &str) -> Vec<String> {
        list(&["top", container_id])
    }

    // The isolation probe: two networks, one idle container, short-lived attempts to reach it.
    pub fn probe_network_create(name: &str, stamp: u64) -> Vec<String> {
        list(&["network", "create", "--label", &format!("{PROBE_LABEL_KEY}={stamp}"), name])
    }
    pub fn probe_peer(network: &str, stamp: u64, image_id: &str) -> Vec<String> {
        let (label, sleep) = (format!("{PROBE_LABEL_KEY}={stamp}"), format!("sleep {PROBE_PEER_SECONDS}"));
        list(&[
            "run",
            "-d",
            "--rm",
            "--platform",
            PLATFORM,
            "--label",
            &label,
            "--network",
            network,
            "--entrypoint",
            "/bin/sh",
            image_id,
            "-c",
            &sleep,
        ])
    }
    pub fn container_address(container_id: &str) -> Vec<String> {
        list(&["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", container_id])
    }
    /// Address and port arrive as arguments, never spliced into the script.
    pub fn probe_connect(network: &str, stamp: u64, image_id: &str, address: &str) -> Vec<String> {
        let label = format!("{PROBE_LABEL_KEY}={stamp}");
        let script = format!(r#"timeout {PROBE_CONNECT_SECONDS} bash -c '</dev/tcp/$0/$1' "$1" "$2" 2>&1; echo "exit=$?""#);
        let port = PROBE_PORT.to_string();
        list(&[
            "run",
            "--rm",
            "--platform",
            PLATFORM,
            "--label",
            &label,
            "--network",
            network,
            "--entrypoint",
            "/bin/sh",
            image_id,
            "-c",
            &script,
            "probe",
            address,
            &port,
        ])
    }
    pub fn probe_containers() -> Vec<String> {
        let format = format!("{{{{.ID}}}}\t{{{{.Label \"{PROBE_LABEL_KEY}\"}}}}");
        list(&["ps", "-a", "--filter", &label_filter(PROBE_LABEL_KEY, None), "--format", &format])
    }
    pub fn probe_networks() -> Vec<String> {
        let format = format!("{{{{.ID}}}}\t{{{{.Label \"{PROBE_LABEL_KEY}\"}}}}");
        list(&["network", "ls", "--filter", &label_filter(PROBE_LABEL_KEY, None), "--format", &format])
    }
}

/// The container engine, through the command runner.
#[derive(Clone)]
pub struct Docker {
    runner: Rc<dyn CommandRunner>,
    cancel: Option<CancellationToken>,
}

impl Docker {
    pub fn new(runner: Rc<dyn CommandRunner>) -> Self {
        Self { runner, cancel: None }
    }

    /// The same engine, for commands that belong to no runner: they end when `cancel` does.
    pub fn ending_with(&self, cancel: CancellationToken) -> Self {
        Self { runner: self.runner.clone(), cancel: Some(cancel) }
    }

    /// The same engine, for what must be seen through whatever happens: removals.
    pub fn seen_through(&self) -> Self {
        Self { runner: self.runner.clone(), cancel: None }
    }

    pub fn stopping(&self) -> bool {
        self.cancel.as_ref().is_some_and(CancellationToken::is_cancelled)
    }

    /// Any command, ended with the same signal: the measurements that are not `docker`.
    pub async fn command(&self, argv: Vec<String>) -> CommandResult {
        self.runner.run(&argv, RunOptions { cancel: self.cancel.clone(), ..RunOptions::default() }).await
    }

    pub async fn context_inspect(&self) -> CommandResult {
        self.command(args::context_inspect()).await
    }
    pub async fn info(&self) -> CommandResult {
        self.command(args::info()).await
    }
    pub async fn image_inspect(&self, reference: &str) -> CommandResult {
        self.command(args::image_inspect(reference)).await
    }
    pub async fn pull(&self, reference: &str) -> CommandResult {
        self.command(args::pull(reference)).await
    }
    pub async fn probe(&self, image_id: &str) -> CommandResult {
        self.command(args::probe(image_id)).await
    }

    /// Takes the launch configuration: after this call nothing else holds it.
    /// What the engine says back has it replaced before it is returned.
    pub async fn run_runner(&self, name: &str, runner_id: &str, host_id: &str, image_id: &str, jit_config: JitConfig) -> CommandResult {
        let options = RunOptions { env: vec![(JIT_CONFIG_ENV.to_string(), jit_config.expose().to_string())], ..RunOptions::default() };
        let mut result = self.runner.run(&args::run_runner(name, runner_id, host_id, image_id), options).await;
        result.stderr = jit_config.redact(&result.stderr);
        result.stdout = jit_config.redact(&result.stdout);
        result
    }

    pub async fn list(&self, runner_id: Option<&str>) -> CommandResult {
        self.command(args::list_containers(runner_id)).await
    }
    pub async fn remove(&self, container_id: &str) -> CommandResult {
        self.command(args::remove(container_id)).await
    }
    pub async fn wait(&self, container_id: &str) -> CommandResult {
        self.command(args::wait(container_id)).await
    }
    pub async fn network_create(&self, runner_id: &str) -> CommandResult {
        self.command(args::network_create(runner_id)).await
    }
    pub async fn network_remove(&self, network_id: &str) -> CommandResult {
        self.command(args::network_remove(network_id)).await
    }
    pub async fn networks(&self, runner_id: Option<&str>) -> CommandResult {
        self.command(args::networks(runner_id)).await
    }
    pub async fn top(&self, container_id: &str) -> CommandResult {
        self.command(args::top(container_id)).await
    }
    pub async fn probe_network_create(&self, name: &str, stamp: u64) -> CommandResult {
        self.command(args::probe_network_create(name, stamp)).await
    }
    pub async fn probe_peer(&self, network: &str, stamp: u64, image_id: &str) -> CommandResult {
        self.command(args::probe_peer(network, stamp, image_id)).await
    }
    pub async fn container_address(&self, container_id: &str) -> CommandResult {
        self.command(args::container_address(container_id)).await
    }
    pub async fn probe_connect(&self, network: &str, stamp: u64, image_id: &str, address: &str) -> CommandResult {
        self.command(args::probe_connect(network, stamp, image_id, address)).await
    }
    pub async fn probe_containers(&self) -> CommandResult {
        self.command(args::probe_containers()).await
    }
    pub async fn probe_networks(&self) -> CommandResult {
        self.command(args::probe_networks()).await
    }
}

/// How removing one runner's containers went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Removal {
    pub removed: bool,
    pub detail: Option<String>,
}

/// Removes a runner's containers and networks, found by the mark and removed by
/// id, and confirms that no container is left.
pub async fn remove_containers(docker: &Docker, runner_id: &str) -> Removal {
    let failed = |listed: &CommandResult| Removal {
        removed: false,
        detail: Some(format!("docker ps failed: {}", rm_protocol::text::js_slice(listed.stderr.trim(), 200))),
    };
    let mut listed = docker.list(Some(runner_id)).await;
    if !listed.ok() {
        return failed(&listed);
    }
    let mut left = parse_container_list(&listed.stdout);
    if !left.is_empty() {
        for container in &left {
            docker.remove(&container.container_id).await;
        }
        listed = docker.list(Some(runner_id)).await;
        if !listed.ok() {
            return failed(&listed);
        }
        left = parse_container_list(&listed.stdout);
        if !left.is_empty() {
            return Removal { removed: false, detail: Some(format!("{} container(s) still present", left.len())) };
        }
    }
    // Best effort: a network that stays behind is removed at the next reconciliation.
    let networks = docker.networks(Some(runner_id)).await;
    if networks.ok() {
        for network in parse_network_list(&networks.stdout) {
            docker.network_remove(&network.network_id).await;
        }
    }
    Removal { removed: true, detail: None }
}
