//! A fake Mac with a fake container engine: the port of the old worker's
//! `worker/testing.ts`, answering the same commands in the same way.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use async_trait::async_trait;
use rm_engine::run::Flag;
use rm_platform::exec::{CANCELLED_EXIT, CommandResult, CommandRunner, RunOptions};

fn ok(stdout: impl Into<String>) -> CommandResult {
    CommandResult { exit_code: 0, stdout: stdout.into(), stderr: String::new() }
}
fn failed(stderr: impl Into<String>) -> CommandResult {
    failed_with(stderr, 1)
}
fn failed_with(stderr: impl Into<String>, exit_code: i32) -> CommandResult {
    CommandResult { exit_code, stdout: String::new(), stderr: stderr.into() }
}

pub const FAKE_UUID: &str = "11111111-2222-3333-4444-555555555555";
pub const DEFAULT_IMAGE: &str = "ghcr.io/actions/actions-runner:latest";

#[derive(Debug, Clone)]
pub struct Call {
    pub argv: Vec<String>,
    /// What was added to the child's environment.
    pub env: Vec<(String, String)>,
    pub stdin: Option<String>,
    pub cancellable: bool,
}

impl Call {
    pub fn line(&self) -> String {
        self.argv.join(" ")
    }
}

#[derive(Clone)]
pub struct FakeImage {
    /// Architecture of the local copy, or `None` when not present locally.
    pub local: Option<String>,
    /// Architectures the registry offers.
    pub remote: Vec<String>,
}

#[derive(Clone)]
pub struct FakeContainer {
    pub id: String,
    pub name: String,
    /// Empty for a container that carries no mark.
    pub runner_id: String,
    pub host_id: Option<String>,
    /// Set once it has stopped but is still listed.
    pub exited: Option<i32>,
    ended: Flag,
    code: Rc<Cell<i32>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CrossNetwork {
    Timeout,
    Refused,
    Connected,
    NoRoute,
}

type Hook = Rc<dyn Fn(&FakeMac)>;

/// Someone waiting for a container to end, and where its exit code goes.
type Waiter = (Flag, Rc<Cell<i32>>);

pub struct FakeMac {
    pub hw_optional_arm64: RefCell<Option<String>>,
    pub uname_m: RefCell<String>,
    pub proc_translated: RefCell<Option<String>>,
    pub chip: RefCell<String>,
    pub endpoint: RefCell<String>,
    pub engine_architecture: RefCell<String>,
    pub server_version: RefCell<String>,
    pub images: RefCell<HashMap<String, FakeImage>>,
    pub binary_uname: RefCell<String>,
    pub binary_elf: RefCell<String>,
    /// The id of the local image, which a pull of a moved tag changes.
    pub image_id: RefCell<String>,
    /// Command prefixes (joined argv) that fail, with what they say.
    pub failures: RefCell<Vec<(String, String)>>,
    /// Command prefixes that never return, unless the caller lets them be ended.
    pub hanging: RefCell<Vec<String>>,
    /// Command prefixes that take this long, in the test's time, before they answer.
    pub slow: RefCell<Vec<(String, u64)>>,
    /// Run just before a command with this prefix is answered: how a test places an event exactly.
    hooks: RefCell<Vec<(String, Hook)>>,
    pub calls: RefCell<Vec<Call>>,
    /// By name, in the order they were made.
    pub containers: RefCell<BTreeMap<u32, FakeContainer>>,
    pub networks: RefCell<Vec<String>>,
    network_owners: RefCell<HashMap<String, String>>,
    /// Runner ids whose container shows a job process in `docker top`.
    pub job_running: RefCell<HashSet<String>>,
    /// Replaces the output of `docker top`, as recorded from a real engine.
    pub top_output: RefCell<Option<String>>,
    /// `docker rm -f` leaves the container in place.
    pub stuck: Cell<bool>,
    /// Makes `docker run` of a runner fail like the daemon would.
    pub run_failure: RefCell<Option<String>>,
    counter: Cell<u32>,
    /// What an attempt to reach a container on another network meets.
    pub cross_network: Cell<CrossNetwork>,
    /// Isolation-probe networks and containers, by id, with the stamp they were marked with.
    pub probe_networks: RefCell<Vec<(String, String)>>,
    pub probe_containers: RefCell<Vec<(String, String, String)>>,
    waiting: RefCell<HashMap<String, Vec<Waiter>>>,
    /// Login Keychain items by `service account`.
    pub keychain: RefCell<BTreeMap<String, String>>,
    pub keychain_failure: RefCell<Option<String>>,
    /// Commands given to `security -i` on standard input.
    pub security_input: RefCell<Vec<String>>,
    pub launchd_loaded: Cell<bool>,
    pub launchd_running: Cell<bool>,
    /// `launchctl kill` is accepted and the service goes on running: an engine still removing its runners.
    pub slow_to_stop: Cell<bool>,
    pub uid: RefCell<String>,
}

impl Default for FakeMac {
    fn default() -> Self {
        let text = |value: &str| RefCell::new(value.to_string());
        Self {
            hw_optional_arm64: RefCell::new(Some("1".into())),
            uname_m: text("arm64"),
            proc_translated: RefCell::new(Some("0".into())),
            chip: text("Apple M2"),
            endpoint: text("unix:///Users/someone/.docker/run/docker.sock"),
            engine_architecture: text("aarch64"),
            server_version: text("29.1.0"),
            images: RefCell::new(HashMap::from([(
                DEFAULT_IMAGE.to_string(),
                FakeImage { local: Some("arm64".into()), remote: vec!["amd64".into(), "arm64".into()] },
            )])),
            binary_uname: text("aarch64"),
            binary_elf: text(" b7 00"),
            image_id: RefCell::new(format!("sha256:{}", "a".repeat(64))),
            failures: RefCell::default(),
            hanging: RefCell::default(),
            slow: RefCell::default(),
            hooks: RefCell::default(),
            calls: RefCell::default(),
            containers: RefCell::default(),
            networks: RefCell::default(),
            network_owners: RefCell::default(),
            job_running: RefCell::default(),
            top_output: RefCell::new(None),
            stuck: Cell::new(false),
            run_failure: RefCell::new(None),
            counter: Cell::new(0),
            cross_network: Cell::new(CrossNetwork::Timeout),
            probe_networks: RefCell::default(),
            probe_containers: RefCell::default(),
            waiting: RefCell::default(),
            keychain: RefCell::default(),
            keychain_failure: RefCell::new(None),
            security_input: RefCell::default(),
            launchd_loaded: Cell::new(false),
            launchd_running: Cell::new(false),
            slow_to_stop: Cell::new(false),
            uid: text("501"),
        }
    }
}

fn after<'a>(args: &'a [String], flag: &str) -> &'a str {
    args.iter().position(|arg| arg == flag).and_then(|index| args.get(index + 1)).map(String::as_str).unwrap_or("")
}

fn last(args: &[String]) -> &str {
    args.last().map(String::as_str).unwrap_or("")
}

impl FakeMac {
    pub fn new() -> Rc<Self> {
        Rc::new(Self::default())
    }

    fn next(&self, prefix: &str) -> (u32, String) {
        self.counter.set(self.counter.get() + 1);
        (self.counter.get(), format!("{prefix}{}", self.counter.get()))
    }

    pub fn fail(&self, prefix: &str, stderr: &str) {
        self.failures.borrow_mut().push((prefix.to_string(), stderr.to_string()));
    }

    pub fn heal(&self, prefix: &str) {
        self.failures.borrow_mut().retain(|(held, _)| held != prefix);
    }

    pub fn hang(&self, prefix: &str) {
        self.hanging.borrow_mut().push(prefix.to_string());
    }

    /// Runs `hook` each time a command beginning with `prefix` is about to be answered.
    pub fn before(&self, prefix: &str, hook: impl Fn(&FakeMac) + 'static) {
        self.hooks.borrow_mut().push((prefix.to_string(), Rc::new(hook)));
    }

    pub fn lines(&self) -> Vec<String> {
        self.calls.borrow().iter().map(Call::line).collect()
    }

    pub fn docker_calls(&self) -> Vec<Vec<String>> {
        self.calls.borrow().iter().filter(|call| call.argv[0] == "docker").map(|call| call.argv.clone()).collect()
    }

    /// The `docker run` of each runner.
    pub fn runner_runs(&self) -> Vec<Call> {
        self.calls
            .borrow()
            .iter()
            .filter(|call| call.argv.get(1).is_some_and(|arg| arg == "run") && call.argv.iter().any(|arg| arg == "--name"))
            .cloned()
            .collect()
    }

    pub fn count(&self, prefix: &str) -> usize {
        self.lines().iter().filter(|line| line.starts_with(prefix)).count()
    }

    pub fn container_names(&self) -> Vec<String> {
        self.containers.borrow().values().map(|container| container.name.clone()).collect()
    }

    pub fn has_container_of(&self, runner_id: &str) -> bool {
        self.containers.borrow().values().any(|container| container.runner_id == runner_id)
    }

    /// The runner process ends by itself (`--rm` removes the container). One by name, or all.
    pub fn exit_runner(&self, code: i32, only: Option<&str>) {
        let ending: Vec<u32> = self
            .containers
            .borrow()
            .iter()
            .filter(|(_, container)| only.is_none_or(|name| container.name == name))
            .map(|(key, _)| *key)
            .collect();
        for key in ending {
            let container = self.containers.borrow_mut().remove(&key);
            if let Some(container) = container {
                self.ended(&container, code);
            }
        }
    }

    fn ended(&self, container: &FakeContainer, code: i32) {
        container.code.set(code);
        container.ended.set();
        for (flag, slot) in self.waiting.borrow_mut().remove(&container.id).unwrap_or_default() {
            slot.set(code);
            flag.set();
        }
    }

    /// Every `docker wait` under way ends without an answer, as when the engine restarts.
    pub fn cut_waits(&self) {
        for (_, waiters) in self.waiting.borrow_mut().drain() {
            for (flag, slot) in waiters {
                slot.set(-1);
                flag.set();
            }
        }
    }

    /// A container that is on the Mac before the worker starts.
    pub fn place(&self, name: &str, runner_id: &str, host_id: Option<&str>, exited: Option<i32>) -> FakeContainer {
        let (key, id) = self.next("c");
        let placed = FakeContainer {
            id,
            name: name.to_string(),
            runner_id: runner_id.to_string(),
            host_id: host_id.map(str::to_string),
            exited,
            ended: Flag::default(),
            code: Rc::default(),
        };
        self.containers.borrow_mut().insert(key, placed.clone());
        placed
    }

    pub fn place_network(&self, name: &str, runner_id: &str) {
        self.networks.borrow_mut().push(name.to_string());
        self.network_owners.borrow_mut().insert(name.to_string(), runner_id.to_string());
    }

    fn security(&self, args: &[String], options: &RunOptions) -> CommandResult {
        if let Some(failure) = self.keychain_failure.borrow().as_ref() {
            return failed_with(failure.clone(), 36);
        }
        if args.first().is_some_and(|arg| arg == "-i") {
            let line = options.stdin.clone().unwrap_or_default();
            self.security_input.borrow_mut().push(line.clone());
            let words: Vec<String> = line.split_whitespace().map(|word| word.trim_matches('"').to_string()).collect();
            if words.first().is_none_or(|word| word != "add-generic-password") {
                return failed("unknown command");
            }
            self.keychain.borrow_mut().insert(format!("{} {}", after(&words, "-s"), after(&words, "-a")), after(&words, "-w").to_string());
            return ok("");
        }
        let key = format!("{} {}", after(args, "-s"), after(args, "-a"));
        let Some(found) = self.keychain.borrow().get(&key).cloned() else {
            return failed_with("security: SecKeychainSearchCopyNext: The specified item could not be found.", 44);
        };
        match args.first().map(String::as_str) {
            Some("find-generic-password") => ok(format!("{found}\n")),
            Some("delete-generic-password") => {
                self.keychain.borrow_mut().remove(&key);
                ok("")
            }
            _ => failed("unknown command"),
        }
    }

    fn launchctl(&self, args: &[String]) -> CommandResult {
        let command = args.first().map(String::as_str).unwrap_or("");
        match command {
            "bootstrap" => {
                self.launchd_loaded.set(true);
                self.launchd_running.set(true);
            }
            "bootout" => {
                if !self.launchd_loaded.get() {
                    return failed_with("Boot-out failed: 3: No such process", 3);
                }
                self.launchd_loaded.set(false);
                self.launchd_running.set(false);
            }
            _ if !self.launchd_loaded.get() => return failed_with("Could not find service in domain", 113),
            "kickstart" => self.launchd_running.set(true),
            "kill" => {
                if !self.slow_to_stop.get() {
                    self.launchd_running.set(false);
                }
            }
            "print" => {
                return ok(format!("service = {{\n\tstate = {}\n}}\n", if self.launchd_running.get() { "running" } else { "not running" }));
            }
            _ => {}
        }
        ok("")
    }

    fn listed(&self, args: &[String]) -> CommandResult {
        let filter = after(args, "--filter");
        let wanted = filter.strip_prefix("label=running-man.runner=");
        let rows: String = self
            .containers
            .borrow()
            .values()
            .filter(|container| match wanted {
                Some(wanted) => container.runner_id == wanted,
                None => !container.runner_id.is_empty(),
            })
            .map(|container| {
                let (state, status) = match container.exited {
                    None => ("running", "Up 5 minutes".to_string()),
                    Some(code) => ("exited", format!("Exited ({code}) 1 minute ago")),
                };
                format!("{}\t{}\t{state}\t{}\t{status}\n", container.id, container.runner_id, container.host_id.as_deref().unwrap_or(""))
            })
            .collect();
        ok(rows)
    }

    async fn docker(&self, args: &[String]) -> CommandResult {
        let command = args.first().map(String::as_str).unwrap_or("");
        let second = args.get(1).map(String::as_str).unwrap_or("");
        let target = last(args).to_string();
        if command == "context" {
            return ok(
                serde_json::json!({ "Name": "desktop-linux", "Endpoints": { "docker": { "Host": *self.endpoint.borrow() } } }).to_string()
            );
        }
        if command == "info" {
            return ok(serde_json::json!({ "OSType": "linux", "Architecture": *self.engine_architecture.borrow(), "ServerVersion": *self.server_version.borrow() })
                .to_string());
        }
        if command == "image" {
            let local = self.images.borrow().get(&target).and_then(|image| image.local.clone());
            let Some(local) = local else { return failed(format!("Error response from daemon: No such image: {target}")) };
            return ok(serde_json::json!({
                "Id": *self.image_id.borrow(), "RepoDigests": [format!("{target}@sha256:{}", "b".repeat(64))], "Os": "linux", "Architecture": local,
            })
            .to_string());
        }
        if command == "pull" {
            let mut images = self.images.borrow_mut();
            return match images.get_mut(&target) {
                Some(image) if image.remote.iter().any(|arch| arch == "arm64") => {
                    image.local = Some("arm64".into());
                    ok("Pulled\n")
                }
                _ => failed("Error response from daemon: no matching manifest for linux/arm64 in the manifest list entries"),
            };
        }
        let probe_stamp = args.iter().find_map(|arg| arg.strip_prefix("running-man.probe=")).map(str::to_string);
        let probe_filter = args.iter().any(|arg| arg == "label=running-man.probe");
        if command == "run"
            && let Some(stamp) = &probe_stamp
        {
            let network = after(args, "--network").to_string();
            if !self.probe_networks.borrow().iter().any(|(id, _)| *id == network) {
                return failed_with(format!("docker: Error response from daemon: network {network} not found"), 125);
            }
            if args.iter().any(|arg| arg == "-d") {
                let (_, id) = self.next("p");
                self.probe_containers.borrow_mut().push((id.clone(), stamp.clone(), network));
                return ok(format!("{id}\n"));
            }
            let address = args.get(args.len().saturating_sub(2)).cloned().unwrap_or_default();
            let same = self.probe_containers.borrow().first().is_some_and(|(_, _, peer)| *peer == network);
            let met = if same { CrossNetwork::Refused } else { self.cross_network.get() };
            let said = |what: &str| format!("{address}: connect: {what}\n{address}: line 1: /dev/tcp/{address}/9: {what}\nexit=1\n");
            return ok(match met {
                CrossNetwork::Refused => said("Connection refused"),
                CrossNetwork::NoRoute => said("No route to host"),
                CrossNetwork::Connected => "exit=0\n".to_string(),
                CrossNetwork::Timeout => "exit=124\n".to_string(),
            });
        }
        if command == "inspect" {
            let known = self.probe_containers.borrow().iter().any(|(id, _, _)| *id == target);
            return if known { ok("172.30.0.2\n") } else { failed("Error: No such object") };
        }
        if command == "ps" && probe_filter {
            return ok(self.probe_containers.borrow().iter().map(|(id, stamp, _)| format!("{id}\t{stamp}\n")).collect::<String>());
        }
        if command == "rm" {
            let mut probes = self.probe_containers.borrow_mut();
            if let Some(index) = probes.iter().position(|(id, _, _)| *id == target) {
                probes.remove(index);
                return ok("");
            }
        }
        if command == "network"
            && second == "create"
            && let Some(stamp) = &probe_stamp
        {
            self.probe_networks.borrow_mut().push((target.clone(), stamp.clone()));
            return ok(format!("{target}\n"));
        }
        if command == "network" && second == "rm" && self.probe_networks.borrow().iter().any(|(id, _)| *id == target) {
            if self.probe_containers.borrow().iter().any(|(_, _, network)| *network == target) {
                return failed("Error response from daemon: network has active endpoints");
            }
            self.probe_networks.borrow_mut().retain(|(id, _)| *id != target);
            return ok("");
        }
        if command == "network" && second == "ls" && probe_filter {
            return ok(self.probe_networks.borrow().iter().map(|(id, stamp)| format!("{id}\t{stamp}\n")).collect::<String>());
        }
        if command == "run" && args.iter().any(|arg| arg == "--entrypoint") {
            return ok(format!(
                "path=/home/runner/bin/Runner.Listener\nuname={}\nelf={}\n",
                self.binary_uname.borrow(),
                self.binary_elf.borrow()
            ));
        }
        if command == "run" {
            if let Some(failure) = self.run_failure.borrow().clone() {
                return failed_with(failure, 125);
            }
            let label = |key: &str| args.iter().find_map(|arg| arg.strip_prefix(&format!("{key}="))).map(str::to_string);
            let (key, id) = self.next("c");
            let container = FakeContainer {
                id,
                name: after(args, "--name").to_string(),
                runner_id: label("running-man.runner").unwrap_or_default(),
                host_id: label("running-man.host"),
                exited: None,
                ended: Flag::default(),
                code: Rc::default(),
            };
            self.containers.borrow_mut().insert(key, container.clone());
            container.ended.wait().await;
            return CommandResult { exit_code: container.code.get(), stdout: String::new(), stderr: String::new() };
        }
        if command == "ps" {
            return self.listed(args);
        }
        if command == "wait" {
            let found = self.containers.borrow().values().find(|container| container.id == second).cloned();
            let Some(found) = found else { return failed(format!("Error response from daemon: No such container: {second}")) };
            if let Some(code) = found.exited {
                return ok(format!("{code}\n"));
            }
            let (flag, slot) = (Flag::default(), Rc::new(Cell::new(0)));
            self.waiting.borrow_mut().entry(found.id.clone()).or_default().push((flag.clone(), slot.clone()));
            flag.wait().await;
            return if slot.get() < 0 { failed("error during connect: the engine went away") } else { ok(format!("{}\n", slot.get())) };
        }
        if command == "rm" {
            let found = self.containers.borrow().iter().find(|(_, c)| c.name == target || c.id == target).map(|(key, c)| (*key, c.clone()));
            let Some((key, found)) = found else { return failed(format!("Error response from daemon: No such container: {target}")) };
            if self.stuck.get() {
                return failed("Error response from daemon: removal is stuck");
            }
            self.containers.borrow_mut().remove(&key);
            self.ended(&found, 137);
            return ok(format!("{target}\n"));
        }
        if command == "network" {
            // A network's id is its name here; the mark is what was labelled.
            let owner = |name: &str| {
                self.network_owners
                    .borrow()
                    .get(name)
                    .cloned()
                    .unwrap_or_else(|| name.strip_prefix("rm-").filter(|id| id.starts_with("rnr_")).unwrap_or("").to_string())
            };
            match second {
                "create" => {
                    self.networks.borrow_mut().push(target.clone());
                    return ok(format!("{target}\n"));
                }
                "rm" => {
                    let mut networks = self.networks.borrow_mut();
                    return match networks.iter().position(|name| *name == target) {
                        Some(index) => {
                            networks.remove(index);
                            ok(format!("{target}\n"))
                        }
                        None => failed(format!("Error: No such network: {target}")),
                    };
                }
                "ls" => {
                    let wanted = after(args, "--filter").strip_prefix("label=running-man.runner=").map(str::to_string);
                    let rows: String = self
                        .networks
                        .borrow()
                        .iter()
                        .filter(|name| match &wanted {
                            Some(wanted) => owner(name) == *wanted,
                            None => !owner(name).is_empty(),
                        })
                        .map(|name| format!("{name}\t{}\n", owner(name)))
                        .collect();
                    return ok(rows);
                }
                _ => {}
            }
        }
        if command == "top" {
            let found = self.containers.borrow().values().find(|c| c.name == second || c.id == second).cloned();
            let Some(found) = found else { return failed(format!("Error response from daemon: No such container: {second}")) };
            if let Some(output) = self.top_output.borrow().clone() {
                return ok(output);
            }
            let mut rows = vec![
                "UID   PID   PPID  C  STIME  TTY  TIME      CMD".to_string(),
                "1001  501   480   0  10:00  ?    00:00:01  /home/runner/bin/Runner.Listener run".to_string(),
            ];
            if self.job_running.borrow().contains(&found.runner_id) {
                rows.push("1001  622   501   3  10:01  ?    00:00:05  /home/runner/bin/Runner.Worker spawnclient 88 91".to_string());
            }
            return ok(rows.join("\n") + "\n");
        }
        failed(format!("unexpected docker command {command}"))
    }
}

#[async_trait(?Send)]
impl CommandRunner for FakeMac {
    async fn run(&self, argv: &[String], options: RunOptions) -> CommandResult {
        self.calls.borrow_mut().push(Call {
            argv: argv.to_vec(),
            env: options.env.clone(),
            stdin: options.stdin.clone(),
            cancellable: options.cancel.is_some(),
        });
        let line = argv.join(" ");
        let hooks: Vec<Hook> =
            self.hooks.borrow().iter().filter(|(prefix, _)| line.starts_with(prefix.as_str())).map(|(_, hook)| hook.clone()).collect();
        for hook in hooks {
            hook(self);
        }
        let takes = self.slow.borrow().iter().find(|(prefix, _)| line.starts_with(prefix.as_str())).map(|(_, ms)| *ms);
        if let Some(ms) = takes {
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
        }
        if self.hanging.borrow().iter().any(|prefix| line.starts_with(prefix.as_str())) {
            match &options.cancel {
                Some(cancel) => cancel.cancelled().await,
                None => std::future::pending::<()>().await,
            }
            return failed_with("ended because the worker is stopping", CANCELLED_EXIT);
        }
        let failure = self.failures.borrow().iter().find(|(prefix, _)| line.starts_with(prefix.as_str())).map(|(_, stderr)| stderr.clone());
        if let Some(stderr) = failure {
            return failed(stderr);
        }

        let (path, args) = (argv[0].as_str(), &argv[1..]);
        // As on macOS, where these three are.
        let program = if ["/usr/bin/security", "/bin/launchctl", "/usr/bin/id"].contains(&path) {
            path.rsplit('/').next().unwrap_or(path)
        } else {
            path
        };
        match program {
            "security" => self.security(args, &options),
            "launchctl" => self.launchctl(args),
            "id" => ok(format!("{}\n", self.uid.borrow())),
            "uname" => ok(format!("{}\n", self.uname_m.borrow())),
            "hostname" => ok("Build-Mac.local\n"),
            "sw_vers" => ok("15.1\n"),
            "ioreg" => ok(format!("  |   \"IOPlatformUUID\" = \"{FAKE_UUID}\"\n")),
            "sysctl" => {
                let name = args.get(1).map(String::as_str).unwrap_or("");
                let value = match name {
                    "hw.optional.arm64" => self.hw_optional_arm64.borrow().clone(),
                    "sysctl.proc_translated" => self.proc_translated.borrow().clone(),
                    "machdep.cpu.brand_string" => Some(self.chip.borrow().clone()),
                    "hw.model" => Some("Mac14,12".to_string()),
                    _ => None,
                };
                match value {
                    Some(value) => ok(format!("{value}\n")),
                    None => failed(format!("sysctl: unknown oid '{name}'")),
                }
            }
            "docker" => self.docker(args).await,
            other => failed_with(format!("{other}: command not found"), 127),
        }
    }
}
