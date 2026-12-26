//! A Mac for the evaluation's tests: the product's `FakeMac`, plus the few
//! commands only the evaluation runs (its own containers, its one-shot agent,
//! `codesign`). Time is the runtime's paused time.
#![allow(dead_code)]

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use async_trait::async_trait;
use eval_engine::credential::AGENT_LABEL;
use eval_engine::{Ctx, EVALUATION_LABEL, Native};
use eval_native::{BootClocks, Usage};
use rm_platform::{CommandResult, CommandRunner, RunOptions};
use rm_protocol::secret::HostToken;
use rm_testing::{FakeClocks, FakeMac};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

pub const SECRET: &str = "rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
pub const HOST: &str = "host_7hQ2";
pub const SERVICE: &str = "io.get2know.running-man.worker";
pub const OLD_WORKER: &str = "/usr/local/bin/running-man-worker";

fn ok(stdout: impl Into<String>) -> CommandResult {
    CommandResult { exit_code: 0, stdout: stdout.into(), stderr: String::new() }
}

fn failed(exit_code: i32, stderr: impl Into<String>) -> CommandResult {
    CommandResult { exit_code, stdout: String::new(), stderr: stderr.into() }
}

#[derive(Clone)]
pub struct OwnContainer {
    pub id: String,
    pub name: String,
    pub argv: Vec<String>,
    gone: Rc<Notify>,
}

pub struct FakeNative {
    pub direct: RefCell<Result<String, String>>,
    pub boot: Cell<Option<BootClocks>>,
    pub children_cpu_us: Cell<u64>,
}

impl Native for FakeNative {
    fn direct_keychain_read(&self, _service: &str, _account: &str) -> Result<HostToken, String> {
        self.direct.borrow().clone().map(HostToken::new)
    }
    fn boot_clocks(&self) -> Option<BootClocks> {
        self.boot.get()
    }
    fn children_usage(&self) -> Option<Usage> {
        Some(Usage { cpu_us: self.children_cpu_us.get(), ..Usage::default() })
    }
}

pub struct Mac {
    pub fake: Rc<FakeMac>,
    pub native: Rc<FakeNative>,
    pub clocks: Rc<FakeClocks>,
    pub home: PathBuf,
    pub exe: PathBuf,
    pub said: Rc<RefCell<Vec<String>>>,
    /// Every command, as one line, with what was given on standard input.
    pub commands: RefCell<Vec<String>>,
    /// Containers carrying the evaluation's mark.
    pub own: RefCell<Vec<OwnContainer>>,
    counter: Cell<u32>,
    /// The one-shot agent never writes its answer: a question nobody answers.
    pub agent_hangs: Cell<bool>,
    /// What the agent itself printed (it should print nothing).
    pub agent_said: Rc<RefCell<Vec<String>>>,
    pub stop: CancellationToken,
    pub env: RefCell<HashMap<String, String>>,
    /// Each `docker top` costs the client this much processor time.
    pub top_costs_us: Cell<u64>,
    /// `security` answers as usual and also says this on standard error.
    pub security_also_says: RefCell<Option<String>>,
}

pub fn temporary(name: &str) -> PathBuf {
    let home = std::env::temp_dir().join(format!("eval-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).expect("a temporary directory");
    home
}

impl Mac {
    /// A Mac that was never paired.
    pub fn new(name: &str) -> Rc<Self> {
        let home = temporary(name);
        let bin = home.join("bin");
        std::fs::create_dir_all(&bin).expect("bin");
        std::fs::write(bin.join("docker"), "").expect("docker");
        let env = HashMap::from([("PATH".to_string(), format!("{}:/usr/bin:relative", bin.display()))]);
        Rc::new(Self {
            fake: FakeMac::new(),
            native: Rc::new(FakeNative {
                direct: RefCell::new(Err("OSStatus -25308: User interaction is not allowed.".into())),
                boot: Cell::new(None),
                children_cpu_us: Cell::new(0),
            }),
            clocks: Rc::new(FakeClocks::new()),
            exe: home.join("Evaluation.app/Contents/MacOS/eval-engine"),
            home,
            said: Rc::default(),
            commands: RefCell::default(),
            own: RefCell::default(),
            counter: Cell::new(0),
            agent_hangs: Cell::new(false),
            agent_said: Rc::default(),
            stop: CancellationToken::new(),
            env: RefCell::new(env),
            top_costs_us: Cell::new(0),
            security_also_says: RefCell::new(None),
        })
    }

    /// A Mac paired with 0.4.0: the state file, the Keychain item, and the login service installed and running.
    pub fn paired(name: &str) -> Rc<Self> {
        let mac = Self::new(name);
        let state = mac.home.join(".config/running-man");
        std::fs::create_dir_all(&state).expect("state directory");
        std::fs::write(
            state.join("worker.json"),
            format!("{{\n  \"url\": \"https://runners.example.test\",\n  \"hostId\": \"{HOST}\",\n  \"tokenStore\": \"keychain\"\n}}\n"),
        )
        .expect("worker.json");
        mac.fake.keychain.borrow_mut().insert(format!("{SERVICE} {HOST}"), SECRET.to_string());
        let agents = mac.home.join("Library/LaunchAgents");
        std::fs::create_dir_all(&agents).expect("LaunchAgents");
        std::fs::write(mac.plist_path(), mac.old_plist()).expect("plist");
        mac.fake.launchd_loaded.set(true);
        mac.fake.launchd_running.set(true);
        mac
    }

    pub fn plist_path(&self) -> PathBuf {
        self.home.join("Library/LaunchAgents").join(format!("{SERVICE}.plist"))
    }

    /// What 0.4.0 wrote, with a comment the new program would never write: restoring must bring back these bytes.
    pub fn old_plist(&self) -> String {
        rm_platform::macos::plist(Path::new(OLD_WORKER), &self.home, Path::new("/opt/homebrew/bin")) + "<!-- as 0.4.0 left it -->\n"
    }

    pub fn ctx(self: &Rc<Self>) -> Ctx {
        let said = self.said.clone();
        Ctx {
            runner: Rc::new(Runner(self.clone())),
            native: self.native.clone(),
            clocks: self.clocks.clone(),
            home: self.home.clone(),
            exe: self.exe.clone(),
            env: self.env.borrow().clone(),
            pid: 4242,
            out: Rc::new(move |line: &str| said.borrow_mut().push(line.to_string())),
            stop: self.stop.clone(),
        }
    }

    pub async fn run(self: &Rc<Self>, line: &str) -> i32 {
        let arguments: Vec<String> = line.split_whitespace().map(String::from).collect();
        eval_engine::main(&arguments, &self.ctx()).await
    }

    pub fn output(&self) -> String {
        self.said.borrow().join("\n")
    }

    pub fn take_output(&self) -> String {
        self.said.borrow_mut().drain(..).collect::<Vec<_>>().join("\n")
    }

    pub fn ran(&self, prefix: &str) -> usize {
        self.commands.borrow().iter().filter(|line| line.starts_with(prefix)).count()
    }

    /// Everything a secret could have leaked into: what was printed, every command with its input, every file left behind.
    pub fn everything_visible(&self) -> String {
        fn files(directory: &Path, into: &mut String) {
            for entry in std::fs::read_dir(directory).into_iter().flatten().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    files(&path, into);
                } else if path.file_name().is_some_and(|name| name != "run.lock") {
                    into.push_str(&String::from_utf8_lossy(&std::fs::read(&path).unwrap_or_default()));
                    into.push('\n');
                }
            }
        }
        let mut all = self.output();
        all.push('\n');
        all.push_str(&self.agent_said.borrow().join("\n"));
        all.push_str(&self.commands.borrow().join("\n"));
        files(&self.home, &mut all);
        all
    }

    fn next_id(&self) -> String {
        self.counter.set(self.counter.get() + 1);
        format!("e{}", self.counter.get())
    }

    pub fn own_names(&self) -> Vec<String> {
        self.own.borrow().iter().map(|container| container.name.clone()).collect()
    }

    fn remove_own(&self, id_or_name: &str) -> bool {
        let mut own = self.own.borrow_mut();
        let Some(index) = own.iter().position(|container| container.id == id_or_name || container.name == id_or_name) else {
            return false;
        };
        own.remove(index).gone.notify_waiters();
        true
    }

    /// The one-shot agent: launchd starts the program named in its file, with no terminal and its own output thrown away.
    async fn start_agent(self: &Rc<Self>, plist: &Path) {
        let text = std::fs::read_to_string(plist).expect("the agent's file");
        assert!(text.contains(&format!("<string>{AGENT_LABEL}</string>")), "{text}");
        assert!(!text.contains("KeepAlive"), "a one-shot agent is not kept alive");
        let strings: Vec<String> = text
            .split("<key>ProgramArguments</key>")
            .nth(1)
            .and_then(|rest| rest.split("</array>").next())
            .expect("ProgramArguments")
            .split("<string>")
            .skip(1)
            .filter_map(|part| part.split("</string>").next().map(String::from))
            .collect();
        assert_eq!(Path::new(&strings[0]), self.exe);
        if self.agent_hangs.get() {
            return;
        }
        let said = self.agent_said.clone();
        let ctx = Ctx { out: Rc::new(move |line: &str| said.borrow_mut().push(line.to_string())), env: HashMap::new(), ..self.ctx() };
        Box::pin(eval_engine::main(&strings[1..], &ctx)).await;
    }

    async fn evaluation_command(self: &Rc<Self>, argv: &[String]) -> Option<CommandResult> {
        let line = argv.join(" ");
        let has = |word: &str| argv.iter().any(|part| part == word);
        if argv[0] == "/usr/bin/codesign" {
            return Some(failed(
                0,
                "Executable=/somewhere/eval-engine\nSignature=adhoc\nCodeDirectory v=20400 flags=0x20002(adhoc,linker-signed)\n",
            ));
        }
        if argv[0] == "/bin/launchctl" && line.contains(AGENT_LABEL) {
            return Some(ok(""));
        }
        if argv[0] == "/bin/launchctl" && argv[1] == "bootstrap" && argv[3].ends_with("read-credential.plist") {
            self.start_agent(Path::new(&argv[3])).await;
            return Some(ok(""));
        }
        if argv[0] == OLD_WORKER && has("--version") {
            return Some(ok("0.4.0\n"));
        }
        if line == "sysctl -n kern.boottime" {
            return Some(ok("{ sec = 1699990000, usec = 0 } Tue Nov 14 19:26:40 2023\n"));
        }
        if argv[0] != "docker" {
            return None;
        }
        if line.starts_with("docker version") {
            return Some(ok("29.1.0\n"));
        }
        if line == "docker context show" {
            return Some(ok("desktop-linux\n"));
        }
        let marked = format!("label={EVALUATION_LABEL}");
        if argv[1] == "ps" && has(&marked) {
            let rows: String = self
                .own
                .borrow()
                .iter()
                .filter(|container| match argv.iter().find_map(|part| part.strip_prefix("name=^")) {
                    Some(wanted) => wanted.trim_end_matches('$') == container.name,
                    None => true,
                })
                .map(|container| if has("-q") { format!("{}\n", container.id) } else { format!("{}\trunning\n", container.id) })
                .collect();
            return Some(ok(rows));
        }
        if argv[1] == "run" && has(&format!("{EVALUATION_LABEL}=1")) {
            assert!(line.contains("--pull never"), "never pulls: {line}");
            assert!(!line.contains("running-man.runner"), "never carries the worker's mark: {line}");
            let name = argv[argv.iter().position(|part| part == "--name").expect("--name") + 1].clone();
            if self.own.borrow().iter().any(|container| container.name == name) {
                return Some(failed(
                    125,
                    format!("docker: Error response from daemon: Conflict. The container name \"/{name}\" is already in use"),
                ));
            }
            let container = OwnContainer { id: self.next_id(), name, argv: argv.to_vec(), gone: Rc::default() };
            self.own.borrow_mut().push(container.clone());
            if has("-d") {
                return Some(ok(format!("{}\n", container.id)));
            }
            container.gone.notified().await;
            return Some(failed(137, ""));
        }
        if argv[1] == "wait" {
            let found = self.own.borrow().iter().find(|container| container.id == argv[2]).cloned();
            if let Some(container) = found {
                container.gone.notified().await;
                return Some(ok("137\n"));
            }
        }
        if argv[1] == "rm" && self.remove_own(&argv[3]) {
            return Some(ok(format!("{}\n", argv[3])));
        }
        if argv[1] == "inspect" && has("{{.State.Running}}") {
            let id = argv.last().expect("an id");
            let own = self.own.borrow().iter().any(|container| container.id == *id);
            let runner = self.fake.containers.borrow().values().any(|container| container.id == *id && container.exited.is_none());
            return Some(if own || runner { ok("true\n") } else { failed(1, "Error: No such object") });
        }
        if argv[1] == "top" {
            self.native.children_cpu_us.set(self.native.children_cpu_us.get() + self.top_costs_us.get());
            if self.own.borrow().iter().any(|container| container.id == argv[2]) {
                return Some(ok("UID   PID   PPID  C  STIME  TTY  TIME      CMD\nroot  1     0     0  10:00  ?    00:00:00  sleep 900\n"));
            }
        }
        None
    }
}

/// The command runner: the evaluation's own commands first, the product's fake Mac for the rest.
pub struct Runner(pub Rc<Mac>);

#[async_trait(?Send)]
impl CommandRunner for Runner {
    async fn run(&self, argv: &[String], options: RunOptions) -> CommandResult {
        let mac = &self.0;
        let given = options.stdin.as_ref().map(|input| format!(" <<< {input}")).unwrap_or_default();
        let env: String = options.env.iter().map(|(name, value)| format!(" {name}={value}")).collect();
        mac.commands.borrow_mut().push(format!("{}{given}{env}", argv.join(" ")));
        // A failure a test has scripted on the fake Mac wins over the evaluation's own commands.
        let line = argv.join(" ");
        let scripted = mac.fake.failures.borrow().iter().any(|(prefix, _)| line.starts_with(prefix.as_str()));
        let own = if scripted { None } else { mac.evaluation_command(argv).await };
        let mut result = match own {
            Some(result) => result,
            None => mac.fake.run(argv, options).await,
        };
        if argv[0] == "/usr/bin/security"
            && let Some(also) = mac.security_also_says.borrow().as_ref()
        {
            result.stderr = also.clone();
        }
        result
    }
}
