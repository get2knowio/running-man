//! The macOS credential store and login item, against a fake `security` and
//! `launchctl`: the exact commands, by full path, and nothing secret in them.
//! Not observed on a Mac (evaluation items E-09, E-11).
#![allow(clippy::unwrap_used)]

use std::path::{Path, PathBuf};
use std::rc::Rc;

use rm_platform::macos::{Keychain, LaunchAgent, PathLocator, plist};
use rm_platform::{CredentialStore, EngineLocator, LoginItem, LoginSpec, ServiceState, Stopped, Which};
use rm_protocol::secret::HostToken;
use rm_testing::{FakeMac, run_local};

const SERVICE: &str = "io.get2know.running-man.worker";
const SECRET: &str = "rmh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

fn home(name: &str) -> PathBuf {
    let home = std::env::temp_dir().join(format!("rm-platform-macos-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    home
}

// inventory: B-030 B-032 B-033 B-221
#[test]
fn the_secret_reaches_security_on_standard_input_and_is_read_back() {
    run_local(async {
        let mac = FakeMac::new();
        let keychain = Keychain::new(mac.clone());
        keychain.write("host_1", &HostToken::new(SECRET)).await.unwrap();
        let calls = mac.calls.borrow().clone();
        assert_eq!(calls[0].argv, ["/usr/bin/security", "-i"]);
        assert_eq!(calls[0].stdin.as_deref(), Some(format!("add-generic-password -U -s {SERVICE} -a host_1 -w {SECRET}\n").as_str()));
        assert_eq!(calls[1].argv, ["/usr/bin/security", "find-generic-password", "-s", SERVICE, "-a", "host_1", "-w"]);
        assert!(calls.iter().all(|call| !call.line().contains(SECRET) && call.env.is_empty()), "never on a command line");
        assert_eq!(keychain.read("host_1").await.unwrap().unwrap().expose(), SECRET);
        assert!(keychain.read("host_2").await.unwrap().is_none());
        keychain.delete("host_1").await.unwrap();
        assert_eq!(
            mac.calls.borrow().last().unwrap().argv,
            ["/usr/bin/security", "delete-generic-password", "-s", SERVICE, "-a", "host_1"]
        );
        assert!(keychain.read("host_1").await.unwrap().is_none());
        assert_eq!(keychain.describe(), "the login Keychain");
    });
}

// inventory: B-030 B-024
#[test]
fn a_keychain_that_did_not_keep_it_is_an_error_without_the_secret() {
    run_local(async {
        let mac = FakeMac::new();
        *mac.keychain_failure.borrow_mut() = Some(format!("User interaction is not allowed. add-generic-password -w {SECRET}"));
        let keychain = Keychain::new(mac.clone());
        let error = keychain.write("host_1", &HostToken::new(SECRET)).await.unwrap_err().to_string();
        assert!(error.starts_with("The Keychain did not keep the credential: User interaction is not allowed."), "{error}");
        assert!(!error.contains(SECRET) && error.contains("[redacted]"));
        // The probe before pairing meets the same failure, and leaves nothing.
        assert!(keychain.probe().await.is_err());
        *mac.keychain_failure.borrow_mut() = None;
        keychain.probe().await.unwrap();
        assert!(mac.keychain.borrow().is_empty());
        assert!(mac.security_input.borrow().last().unwrap().starts_with(&format!("add-generic-password -U -s {SERVICE} -a probe_")));
    });
}

// inventory: B-031
#[test]
fn only_plain_tokens_are_ever_given_to_security() {
    run_local(async {
        let mac = FakeMac::new();
        let keychain = Keychain::new(mac.clone());
        for (account, secret) in
            [("host 1", "abc"), ("host_1", "a b"), ("host_1", "a\nadd-generic-password"), ("", "abc"), ("host_1", ""), ("h\"", "abc")]
        {
            let error = keychain.write(account, &HostToken::new(secret)).await.unwrap_err();
            assert_eq!(error.to_string(), "Refusing to store a value of an unexpected shape.");
        }
        assert!(mac.calls.borrow().is_empty(), "nothing is run");
    });
}

// inventory: B-190
#[test]
fn the_agent_is_the_one_0_4_0_installs_except_for_where_the_program_is() {
    let text = plist(
        Path::new("/Applications/Running Man.app/Contents/MacOS/running-man-worker"),
        Path::new("/Users/someone"),
        Path::new("/opt/homebrew/bin"),
    );
    let expected = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>io.get2know.running-man.worker</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/Running Man.app/Contents/MacOS/running-man-worker</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>60</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/Users/someone/Library/Logs/running-man/crash.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>RUNNING_MAN_SERVICE</key><string>1</string>
  </dict>
</dict>
</plist>
"#;
    assert_eq!(text, expected);
    // No secret, and nothing about sleep or power.
    for absent in ["token", "Token", "rmh_", "caffeinate", "pmset", "Bearer"] {
        assert!(!text.contains(absent), "{absent}");
    }
    assert_eq!(PathLocator.service_path(Path::new("/usr/local/bin")), "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin");
    assert!(plist(Path::new("/a<b>&c"), Path::new("/h"), Path::new("/d")).contains("<string>/a&lt;b&gt;&amp;c</string>"));
}

// inventory: B-191
#[test]
fn docker_is_looked_for_in_the_absolute_directories_of_the_path_only() {
    let home = home("locate");
    std::fs::write(home.join("docker"), "").unwrap();
    let here = home.to_string_lossy().into_owned();
    assert_eq!(PathLocator.locate(&format!("relative:/nonexistent-dir:{here}:/usr/bin")), Some(home.clone()));
    assert_eq!(PathLocator.locate("/nonexistent-dir:."), None);
    assert_eq!(PathLocator.locate(""), None);
}

fn spec() -> LoginSpec {
    LoginSpec { which: Which::Engine, program: "/opt/running-man/running-man-worker".into(), engine_dir: "/usr/local/bin".into() }
}

// inventory: B-192 B-195 B-196 B-033
#[test]
fn install_replaces_an_earlier_agent_and_uninstall_removes_it_and_its_logs() {
    run_local(async {
        let (mac, home) = (FakeMac::new(), home("install"));
        let agent = LaunchAgent::new(mac.clone(), home.clone());
        assert_eq!(agent.state(Which::Engine).await.unwrap(), ServiceState::NotInstalled);
        assert!(!agent.installed(Which::Engine));
        mac.launchd_loaded.set(true);
        mac.launchd_running.set(true);
        agent.install(&spec()).await.unwrap();

        let plist_path = home.join("Library/LaunchAgents/io.get2know.running-man.worker.plist");
        let lines = mac.lines();
        let target = format!("gui/501/{SERVICE}");
        assert_eq!(lines[0], "/usr/bin/id -u");
        assert_eq!(lines[1], format!("/bin/launchctl bootout {target}"));
        // Until it is gone: launchd refuses a second one of the same name.
        assert!(lines.contains(&format!("/bin/launchctl print {target}")));
        assert_eq!(*lines.last().unwrap(), format!("/bin/launchctl bootstrap gui/501 {}", plist_path.display()));
        assert!(lines.iter().all(|line| line.starts_with("/bin/launchctl ") || line == "/usr/bin/id -u"), "by full path only");
        assert_eq!(std::fs::read_to_string(&plist_path).unwrap(), plist(&spec().program, &home, &spec().engine_dir));
        assert_eq!(rm_platform::fs::mode(&plist_path).map(|mode| mode & 0o777).unwrap_or(0o644), 0o644);
        assert_eq!(agent.state(Which::Engine).await.unwrap(), ServiceState::Running);
        assert_eq!(agent.installed_program(Which::Engine).await.unwrap(), Some(spec().program));
        assert_eq!(agent.log_path(), Some(home.join("Library/Logs/running-man/worker.log")));

        mac.launchd_running.set(false);
        assert_eq!(agent.state(Which::Engine).await.unwrap(), ServiceState::Loaded);
        agent.uninstall(Which::Engine).await.unwrap();
        assert!(!plist_path.exists() && !home.join("Library/Logs/running-man").exists());
        assert_eq!(agent.state(Which::Engine).await.unwrap(), ServiceState::NotInstalled);
        assert!(!mac.launchd_loaded.get());
    });
}

// inventory: B-193 B-194 B-197
#[test]
fn stop_waits_until_the_engine_has_ended_and_start_falls_back_to_loading_it() {
    run_local(async {
        let (mac, home) = (FakeMac::new(), home("stop"));
        let agent = LaunchAgent::new(mac.clone(), home.clone());
        agent.install(&spec()).await.unwrap();

        // It takes its time: the engine removes its runners first.
        mac.slow_to_stop.set(true);
        let ending = mac.clone();
        tokio::task::spawn_local(async move {
            tokio::time::sleep(std::time::Duration::from_millis(19_750)).await;
            ending.launchd_running.set(false);
        });
        let before = tokio::time::Instant::now();
        assert_eq!(agent.stop(Which::Engine).await.unwrap(), Stopped::Ended);
        assert_eq!(before.elapsed().as_millis(), 20_000, "looked at every 500 ms");
        assert!(mac.lines().contains(&format!("/bin/launchctl kill SIGTERM gui/501/{SERVICE}")));

        // One that never ends: said after 70 seconds, not waited for longer.
        mac.launchd_running.set(true);
        let before = tokio::time::Instant::now();
        assert_eq!(agent.stop(Which::Engine).await.unwrap(), Stopped::StillStopping);
        assert_eq!(before.elapsed().as_millis(), 70_000);

        mac.slow_to_stop.set(false);
        mac.launchd_running.set(false);
        agent.start(Which::Engine).await.unwrap();
        assert!(mac.launchd_running.get());
        assert!(mac.lines().last().unwrap().starts_with("/bin/launchctl kickstart gui/501/"));
        // Not loaded: `kickstart` fails, so it is loaded.
        mac.launchd_loaded.set(false);
        agent.start(Which::Engine).await.unwrap();
        assert!(mac.lines().last().unwrap().starts_with("/bin/launchctl bootstrap gui/501 "));

        mac.fail("/bin/launchctl kill", "Operation not permitted");
        assert_eq!(agent.stop(Which::Engine).await.unwrap_err().to_string(), "launchctl kill failed: Operation not permitted");
        mac.fail("/usr/bin/id", "nope");
        assert_eq!(agent.start(Which::Engine).await.unwrap_err().to_string(), "Could not find out this user's id (id -u).");
    });
}

#[test]
fn a_program_that_may_not_be_there_at_the_next_login_is_said_to_be_unstable() {
    let agent = LaunchAgent::new(Rc::new(FakeMac::default()), PathBuf::from("/Users/someone"));
    assert!(
        agent
            .unstable_location(Path::new("/private/var/folders/x/AppTranslocation/y/d/Running Man.app/Contents/MacOS/running-man-worker"))
            .is_some()
    );
    assert!(agent.unstable_location(Path::new("/Volumes/Running Man/Running Man.app/Contents/MacOS/running-man-worker")).is_some());
    assert!(agent.unstable_location(Path::new("/Applications/Running Man.app/Contents/MacOS/running-man-worker")).is_none());
    assert!(agent.unstable_location(Path::new("/usr/local/bin/running-man-worker")).is_none());
}
