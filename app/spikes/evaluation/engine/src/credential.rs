//! E-09: the new engine reads the *existing* Keychain item without a question.
//!
//! The read is the product's own (`rm_platform::macos::Keychain`), which runs
//! `/usr/bin/security find-generic-password -s <service> -a <host id> -w` as
//! 0.4.0 does. Nothing is written to the Keychain. What is reported about the
//! value is its length and the start of its SHA-256.

use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use rm_engine::state::{TokenStore, load_state};
use rm_platform::macos::{ID, Keychain, LAUNCHCTL};
use rm_platform::{CredentialStore, RunOptions, argv, fs};
use rm_protocol::constants::{KEYCHAIN_SERVICE, SERVICE_LABEL};

use crate::args::Parsed;
use crate::report::{Fingerprint, Observing};
use crate::{Ctx, exit};

/// The one-shot agent's own label. Never the worker's.
pub const AGENT_LABEL: &str = "io.get2know.running-man.evaluation.read-credential";

/// How long the agent is given. A question on screen would hold it for as long as nobody answers.
pub const AGENT_WAIT_MS: u64 = 60_000;
const AGENT_LOOK_EVERY_MS: u64 = 500;

fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Runs once when loaded, is not kept alive, and is told where to write what it found.
pub fn agent_plist(program: &Path, report: &Path) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{program}</string>
    <string>read-credential</string>
    <string>--report</string>
    <string>{report}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
</dict>
</plist>
"#,
        program = xml(&program.to_string_lossy()),
        report = xml(&report.to_string_lossy()),
    )
}

fn context(ctx: &Ctx, parsed: &Parsed) -> &'static str {
    if parsed.value("--report").is_some() {
        "a login agent started by launchd"
    } else if ctx.env.contains_key("SSH_CONNECTION") {
        "an SSH session"
    } else {
        "a terminal"
    }
}

/// What `codesign` says about this program, for the record: unsigned, ad hoc, or signed.
async fn signature(ctx: &Ctx) -> String {
    let shown = ctx.runner.run(&argv!["/usr/bin/codesign", "-d", "-v", ctx.exe.to_string_lossy()], RunOptions::default()).await;
    let lines: Vec<&str> = shown
        .stderr
        .lines()
        .filter(|line| line.starts_with("Signature") || line.starts_with("CodeDirectory") || line.contains("not signed"))
        .collect();
    if lines.is_empty() { format!("codesign said nothing usable (exit code {})", shown.exit_code) } else { lines.join(" | ") }
}

/// The lines of one read. `Err` when there is nothing to read here.
async fn read(ctx: &Ctx, parsed: &Parsed) -> Result<(Vec<String>, i32), String> {
    let Some(state) = load_state(&ctx.home)? else {
        return Err("This Mac is not paired: there is no Keychain item to read. E-09 needs a Mac paired with 0.4.0.".into());
    };
    if state.token_store == Some(TokenStore::File) {
        return Err(
            "This pairing keeps its credential in the state file (`--token-store file`), not in the Keychain. E-09 does not apply to it."
                .into(),
        );
    }
    if state.token.is_some() {
        return Err(
            "This pairing predates 0.4.0: its credential is still in the state file and 0.4.0 has not moved it. Nothing was read.".into()
        );
    }
    let mut lines = vec![
        format!("E-09 read-credential — run from {}", context(ctx, parsed)),
        format!("program: {} (pid {})", ctx.exe.display(), ctx.pid),
        format!("signature: {}", signature(ctx).await),
    ];

    if parsed.has("--direct") {
        lines.push("how: the Security framework, directly (SecItemCopyMatching) — not what the design uses".into());
        let started = ctx.clocks.awake_ms();
        let found = ctx.native.direct_keychain_read(KEYCHAIN_SERVICE, &state.host_id);
        lines.push(format!("took: {} ms", ctx.clocks.awake_ms().saturating_sub(started)));
        return Ok(match found {
            Ok(token) => {
                lines.push(format!("read: yes — {}", Fingerprint::of(&token)));
                lines.push("RESULT: the direct read returned the item. Record whether a question appeared first.".into());
                (lines, exit::OK)
            }
            Err(said) => {
                lines.push(format!("read: no — the system said: {said}"));
                lines.push("RESULT: the direct read did not return the item. Record whether a question appeared, and its words.".into());
                (lines, exit::ERROR)
            }
        });
    }

    let observing = Observing::new(ctx.runner.clone(), ctx.clocks.clone());
    let token = Keychain::new(Rc::new(observing.clone())).read(&state.host_id).await.ok().flatten();
    for seen in observing.seen() {
        // The host id is an identifier of this installation; the record does not need it.
        let shown: Vec<&str> = seen.argv.iter().map(|part| if *part == state.host_id { "<host id>" } else { part.as_str() }).collect();
        let stderr = match &token {
            Some(token) => token.redact(&seen.stderr),
            None => seen.stderr.clone(),
        };
        lines.push(format!("command: {}", shown.join(" ")));
        lines.push(format!("exit code: {}", seen.exit_code));
        lines.push(format!("took: {} ms (a question on screen would show here as seconds)", seen.took_ms));
        lines.push(format!("it said on standard error: {}", if stderr.is_empty() { "(nothing)" } else { &stderr }));
    }
    Ok(match token {
        Some(token) => {
            lines.push(format!("read: yes — {}", Fingerprint::of(&token)));
            lines.push("RESULT: read. Record separately whether any dialog appeared: this program cannot see one.".into());
            (lines, exit::OK)
        }
        None => {
            lines.push("read: no".into());
            lines.push("RESULT: not read. Nothing was changed. Record the exit code and what it said.".into());
            (lines, exit::ERROR)
        }
    })
}

async fn user_domain(ctx: &Ctx) -> Result<String, String> {
    let result = ctx.runner.run(&argv![ID, "-u"], RunOptions::default()).await;
    let uid = result.stdout.trim();
    if !result.ok() || uid.is_empty() || !uid.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("Could not find out this user's id (id -u).".into());
    }
    Ok(format!("gui/{uid}"))
}

fn agent_files(ctx: &Ctx) -> (PathBuf, PathBuf) {
    (ctx.spike_dir().join("read-credential.plist"), ctx.spike_dir().join("read-credential.report"))
}

/// Unloads the one-shot agent and removes its two files. Safe to call when there is none.
pub async fn remove_agent(ctx: &Ctx) -> Result<(), String> {
    let domain = user_domain(ctx).await?;
    ctx.runner.run(&argv![LAUNCHCTL, "bootout", format!("{domain}/{AGENT_LABEL}")], RunOptions::default()).await;
    let (plist, report) = agent_files(ctx);
    let _ = std::fs::remove_file(plist);
    let _ = std::fs::remove_file(report);
    Ok(())
}

/// The same read, made by a process launchd starts: the context the worker's service runs in.
async fn through_agent(ctx: &Ctx) -> Result<i32, String> {
    let failed = |error: std::io::Error| format!("Could not write the agent's file: {error}");
    let (plist, report) = agent_files(ctx);
    fs::private_dir(&ctx.spike_dir()).map_err(failed)?;
    // One left by an interrupted run goes first.
    remove_agent(ctx).await?;
    fs::write_atomic(&plist, agent_plist(&ctx.exe, &report).as_bytes(), 0o644).map_err(failed)?;
    let domain = user_domain(ctx).await?;
    ctx.say(format!("Loading a one-shot login agent, label {AGENT_LABEL} (not the worker's label)."));
    let loaded = ctx.runner.run(&argv![LAUNCHCTL, "bootstrap", &domain, plist.to_string_lossy()], RunOptions::default()).await;
    if !loaded.ok() {
        let said = loaded.stderr.trim().to_string();
        remove_agent(ctx).await?;
        return Err(format!("launchctl bootstrap failed (exit code {}): {said}. Nothing is left loaded.", loaded.exit_code));
    }
    let mut waited = 0;
    while !report.exists() && waited < AGENT_WAIT_MS {
        tokio::time::sleep(Duration::from_millis(AGENT_LOOK_EVERY_MS)).await;
        waited += AGENT_LOOK_EVERY_MS;
    }
    let written = std::fs::read_to_string(&report).ok();
    remove_agent(ctx).await?;
    ctx.say("The agent is unloaded and its files are removed.");
    match written {
        Some(text) => {
            ctx.say("What the agent wrote:");
            for line in text.lines() {
                ctx.say(format!("  {line}"));
            }
            Ok(if text.contains("\nread: yes") { exit::OK } else { exit::ERROR })
        }
        None => Err(format!(
            "The agent wrote nothing within {} s. If a question is on screen, that is the observation: note its exact words and choose Deny.",
            AGENT_WAIT_MS / 1000
        )),
    }
}

pub async fn run(ctx: &Ctx, parsed: &Parsed) -> i32 {
    debug_assert_ne!(AGENT_LABEL, SERVICE_LABEL);
    if parsed.has("--as-launch-agent") {
        if parsed.has("--direct") {
            ctx.say("--direct is made from a terminal only: a question it raised under launchd would have nobody to answer it.");
            return exit::REFUSED;
        }
        return match through_agent(ctx).await {
            Ok(code) => code,
            Err(problem) => {
                ctx.say(problem);
                exit::ERROR
            }
        };
    }
    if parsed.has("--direct") {
        ctx.say("The direct read may make macOS ask whether this program may use the item.");
        ctx.say("If it asks: write down the words, then choose Deny. Never Always Allow: that would change the item's access list.");
    }
    match read(ctx, parsed).await {
        Ok((lines, code)) => {
            match parsed.value("--report") {
                // Under launchd there is nobody to print to: the lines go to the file the caller waits for.
                Some(path) => {
                    let _ = fs::write_private(Path::new(path), (lines.join("\n") + "\n").as_bytes());
                }
                None => lines.iter().for_each(|line| ctx.say(line)),
            }
            code
        }
        Err(problem) => {
            match parsed.value("--report") {
                Some(path) => {
                    let _ = fs::write_private(Path::new(path), format!("E-09 read-credential\nread: no — {problem}\n").as_bytes());
                }
                None => ctx.say(problem),
            }
            exit::REFUSED
        }
    }
}
