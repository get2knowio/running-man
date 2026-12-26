//! The engine as a per-user LaunchAgent: no administrator rights, starts at
//! login, restarted after a crash. It holds no secret and changes nothing
//! about sleep or power.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use async_trait::async_trait;
use rm_protocol::constants::{SERVICE_ENV, SERVICE_EXIT_TIMEOUT_S, SERVICE_LABEL, SERVICE_STATE_EVERY_MS};

use super::{ID, LAUNCHCTL};
use crate::exec::{CommandResult, CommandRunner, RunOptions};
use crate::{EngineLocator, LoginError, LoginItem, LoginSpec, ServiceState, Stopped, Which, argv, fs};

fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

const SYSTEM_DIRECTORIES: [&str; 5] = ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/// `docker` in an absolute directory of the `PATH`; the service is given that directory and the system's.
pub struct PathLocator;

impl EngineLocator for PathLocator {
    fn locate(&self, path_env: &str) -> Option<PathBuf> {
        path_env
            .split(':')
            .filter(|directory| directory.starts_with('/'))
            .map(PathBuf::from)
            .find(|directory| directory.join("docker").exists())
    }

    fn service_path(&self, engine_dir: &Path) -> String {
        let mut seen = HashSet::new();
        let engine_dir = engine_dir.to_string_lossy().into_owned();
        let all = std::iter::once(engine_dir).chain(SYSTEM_DIRECTORIES.iter().map(|directory| directory.to_string()));
        all.filter(|directory| seen.insert(directory.clone())).collect::<Vec<_>>().join(":")
    }
}

pub fn logs_directory(home: &Path) -> PathBuf {
    home.join("Library").join("Logs").join("running-man")
}

/// The agent's property list: byte for byte the 0.4.0 one, except where the program is.
///
/// `AbandonProcessGroup`: when the engine dies, launchd would otherwise send SIGTERM
/// to the `docker run` it left behind, which passes it on to the runner and so
/// cancels the job. The restarted engine is to find that container still running.
pub fn plist(program: &Path, home: &Path, engine_dir: &Path) -> String {
    let string = |value: &str| format!("<string>{}</string>", xml(value));
    let crash = logs_directory(home).join("crash.log");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>{label}
  <key>ProgramArguments</key>
  <array>
    {program}
    {run}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>{exit_timeout}</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key>{background}
  <key>StandardOutPath</key>{null}
  <key>StandardErrorPath</key>{crash}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>{path}
    <key>{service_env}</key>{one}
  </dict>
</dict>
</plist>
"#,
        label = string(SERVICE_LABEL),
        program = string(&program.to_string_lossy()),
        run = string("run"),
        exit_timeout = SERVICE_EXIT_TIMEOUT_S,
        background = string("Background"),
        null = string("/dev/null"),
        crash = string(&crash.to_string_lossy()),
        path = string(&PathLocator.service_path(engine_dir)),
        service_env = SERVICE_ENV,
        one = string("1"),
    )
}

pub struct LaunchAgent {
    runner: Rc<dyn CommandRunner>,
    home: PathBuf,
    /// How long to wait for the engine to end.
    pub stop_timeout_ms: u64,
}

const INTERFACE_NOT_BUILT: &str = "The menu bar item is not part of this build.";

impl LaunchAgent {
    pub fn new(runner: Rc<dyn CommandRunner>, home: PathBuf) -> Self {
        Self { runner, home, stop_timeout_ms: (SERVICE_EXIT_TIMEOUT_S + 10) * 1000 }
    }

    pub fn plist_path(&self) -> PathBuf {
        self.home.join("Library").join("LaunchAgents").join(format!("{SERVICE_LABEL}.plist"))
    }

    fn engine_only(which: Which) -> Result<(), LoginError> {
        if which == Which::Engine { Ok(()) } else { Err(LoginError(INTERFACE_NOT_BUILT.into())) }
    }

    async fn launchctl(&self, args: Vec<String>) -> CommandResult {
        let mut command = argv![LAUNCHCTL];
        command.extend(args);
        self.runner.run(&command, RunOptions::default()).await
    }

    async fn domain(&self) -> Result<String, LoginError> {
        let result = self.runner.run(&argv![ID, "-u"], RunOptions::default()).await;
        let uid = result.stdout.trim();
        if !result.ok() || uid.is_empty() || !uid.bytes().all(|b| b.is_ascii_digit()) {
            return Err(LoginError("Could not find out this user's id (id -u).".into()));
        }
        Ok(format!("gui/{uid}"))
    }

    async fn target(&self) -> Result<String, LoginError> {
        Ok(format!("{}/{SERVICE_LABEL}", self.domain().await?))
    }

    fn check(result: &CommandResult, what: &str) -> Result<(), LoginError> {
        if result.ok() {
            return Ok(());
        }
        let said = result.stderr.trim();
        let said = if said.is_empty() { format!("exit code {}", result.exit_code) } else { said.to_string() };
        Err(LoginError(format!("{what} failed: {said}")))
    }

    /// What launchd says, whether or not the agent's file is there.
    async fn loaded(&self) -> Result<ServiceState, LoginError> {
        let printed = self.launchctl(argv!["print", self.target().await?]).await;
        Ok(match printed.ok() {
            false => ServiceState::NotLoaded,
            true if printed.stdout.contains("state = running") => ServiceState::Running,
            true => ServiceState::Loaded,
        })
    }

    /// `launchctl` answers before the engine has ended: it removes its runners and reports first.
    async fn ended(&self, done: impl Fn(ServiceState) -> bool) -> Result<Stopped, LoginError> {
        let mut waited = 0;
        while !done(self.loaded().await?) {
            if waited >= self.stop_timeout_ms {
                return Ok(Stopped::StillStopping);
            }
            tokio::time::sleep(Duration::from_millis(SERVICE_STATE_EVERY_MS)).await;
            waited += SERVICE_STATE_EVERY_MS;
        }
        Ok(Stopped::Ended)
    }

    /// There may be none.
    pub async fn unload(&self) -> Result<(), LoginError> {
        self.launchctl(argv!["bootout", self.target().await?]).await;
        match self.ended(|state| state == ServiceState::NotLoaded).await? {
            Stopped::Ended => Ok(()),
            Stopped::StillStopping => Err(LoginError(STILL_STOPPING.into())),
        }
    }

    /// Loads the agent's file as it is on disk.
    pub async fn bootstrap(&self) -> Result<(), LoginError> {
        let result = self.launchctl(argv!["bootstrap", self.domain().await?, self.plist_path().to_string_lossy()]).await;
        Self::check(&result, "launchctl bootstrap")
    }
}

pub const STILL_STOPPING: &str = "The worker is still stopping. Try again in a minute.";

#[async_trait(?Send)]
impl LoginItem for LaunchAgent {
    fn installed(&self, which: Which) -> bool {
        which == Which::Engine && self.plist_path().exists()
    }

    async fn install(&self, spec: &LoginSpec) -> Result<(), LoginError> {
        Self::engine_only(spec.which)?;
        let failed = |error: std::io::Error| LoginError(format!("Could not write the login item: {error}"));
        let path = self.plist_path();
        if let Some(agents) = path.parent() {
            std::fs::create_dir_all(agents).map_err(failed)?;
        }
        fs::private_dir(&logs_directory(&self.home)).map_err(failed)?;
        // An earlier installation goes first: launchd refuses a second one of the same name.
        self.unload().await?;
        fs::write_atomic(&path, plist(&spec.program, &self.home, &spec.engine_dir).as_bytes(), 0o644).map_err(failed)?;
        self.bootstrap().await
    }

    /// Unloading sends the engine SIGTERM, on which it removes its runners and reports.
    async fn uninstall(&self, which: Which) -> Result<(), LoginError> {
        Self::engine_only(which)?;
        self.unload().await?;
        let _ = std::fs::remove_file(self.plist_path());
        let _ = std::fs::remove_dir_all(logs_directory(&self.home));
        Ok(())
    }

    async fn start(&self, which: Which) -> Result<(), LoginError> {
        Self::engine_only(which)?;
        let kicked = self.launchctl(argv!["kickstart", self.target().await?]).await;
        if kicked.ok() { Ok(()) } else { self.bootstrap().await }
    }

    async fn stop(&self, which: Which) -> Result<Stopped, LoginError> {
        Self::engine_only(which)?;
        Self::check(&self.launchctl(argv!["kill", "SIGTERM", self.target().await?]).await, "launchctl kill")?;
        // Until it has ended, a `service start` would find it running and do nothing.
        self.ended(|state| state != ServiceState::Running).await
    }

    async fn state(&self, which: Which) -> Result<ServiceState, LoginError> {
        if !self.installed(which) {
            return Ok(ServiceState::NotInstalled);
        }
        self.loaded().await
    }

    async fn installed_program(&self, which: Which) -> Result<Option<PathBuf>, LoginError> {
        if !self.installed(which) {
            return Ok(None);
        }
        let text =
            std::fs::read_to_string(self.plist_path()).map_err(|error| LoginError(format!("Could not read the login item: {error}")))?;
        let after = text.split("<key>ProgramArguments</key>").nth(1).unwrap_or("");
        let program = after.split("<string>").nth(1).and_then(|rest| rest.split("</string>").next());
        Ok(program.map(|program| PathBuf::from(program.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&"))))
    }

    fn unstable_location(&self, program: &Path) -> Option<String> {
        let path = program.to_string_lossy();
        if path.contains("/AppTranslocation/") {
            return Some(
                "macOS is running this app from a temporary copy. Move it to the Applications folder and open it from there.".into(),
            );
        }
        path.starts_with("/Volumes/").then(|| "This program is on a disk image or an external volume, which may not be there at the next login. Copy it to this Mac first.".into())
    }

    fn log_path(&self) -> Option<PathBuf> {
        Some(logs_directory(&self.home).join("worker.log"))
    }
}
