//! E-11: the login service with a new program.
//!
//! `service-trial` alone only reads and says what it would do. With
//! `--stop-the-installed-worker` it puts this program under the worker's own
//! launchd label, through the product's login item
//! (`rm_platform::macos::LaunchAgent`): the worker's agent is unloaded — which
//! stops the worker as `service stop` would — and this program is loaded in
//! its place with the same keys. `--restore` writes the worker's file back
//! byte for byte and loads it again.
//!
//! It refuses while any runner container shows a job, and it never overwrites
//! a saved copy of the worker's file.

use std::path::PathBuf;
use std::rc::Rc;

use rm_engine::docker::args as docker_args;
use rm_platform::fs::{RunLock, append_private, private_dir, write_atomic, write_private};
use rm_platform::macos::{LaunchAgent, PathLocator};
use rm_platform::{CommandResult, EngineLocator, LoginItem, LoginSpec, RunOptions, ServiceState, Which, argv, state_directory};
use rm_protocol::constants::{SERVICE_ENV, SERVICE_LABEL};
use rm_protocol::docker::{JobProcess, job_process, parse_container_list};
use rm_protocol::labels::{DEFAULT_RUNNER_IMAGE, is_valid_image_ref};
use rm_protocol::wire::ContainerState;
use serde::{Deserialize, Serialize};

use crate::args::Parsed;
use crate::report::{sha256_hex, utc};
use crate::{Ctx, EVALUATION_LABEL, exit};

/// The one container the trial's stand-in engine starts. It carries the
/// evaluation's mark and none of the worker's, so no worker treats it as its own.
pub const TRIAL_CONTAINER: &str = "rm-evaluation-child";
const CONTAINER_SLEEPS_S: &str = "600";

/// What `--restore` needs, written before anything is changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    /// The program the worker's login item pointed at.
    pub old_program: String,
    /// `not_loaded`, `loaded` or `running`, as launchd said before the trial.
    pub was: String,
    /// Of the worker's file, as saved.
    pub sha256: String,
    pub mode: u32,
    pub image: String,
    pub at: String,
}

fn backup_path(ctx: &Ctx) -> PathBuf {
    ctx.spike_dir().join("service-backup.plist")
}
fn trial_path(ctx: &Ctx) -> PathBuf {
    ctx.spike_dir().join("service-trial.json")
}
pub fn log_path(ctx: &Ctx) -> PathBuf {
    ctx.spike_dir().join("service-trial.log")
}

pub fn load_trial(ctx: &Ctx) -> Option<Trial> {
    serde_json::from_str(&std::fs::read_to_string(trial_path(ctx)).ok()?).ok()
}

/// A saved copy of the worker's login item is waiting to be put back.
pub fn restore_pending(ctx: &Ctx) -> bool {
    backup_path(ctx).exists()
}

fn login_item(ctx: &Ctx) -> LaunchAgent {
    LaunchAgent::new(ctx.runner.clone(), ctx.home.clone())
}

async fn docker(ctx: &Ctx, arguments: Vec<String>) -> CommandResult {
    ctx.runner.run(&arguments, RunOptions::default()).await
}

/// Runner containers on this Mac, and how many show a job. `Err` when the engine cannot be asked.
pub async fn runner_containers(ctx: &Ctx) -> Result<(usize, usize, usize), String> {
    let listed = docker(ctx, docker_args::list_containers(None)).await;
    if !listed.ok() {
        return Err(format!("the container engine did not answer `docker ps` (exit code {})", listed.exit_code));
    }
    let running: Vec<_> = parse_container_list(&listed.stdout).into_iter().filter(|item| item.state == ContainerState::Running).collect();
    let (mut busy, mut unknown) = (0, 0);
    for item in &running {
        let top = docker(ctx, docker_args::top(&item.container_id)).await;
        match job_process(top.exit_code, &top.stdout) {
            JobProcess::Running => busy += 1,
            JobProcess::Unknown => unknown += 1,
            JobProcess::None => {}
        }
    }
    Ok((running.len(), busy, unknown))
}

/// `id<TAB>state` of the trial's container, when there is one.
async fn trial_container(ctx: &Ctx) -> Option<(String, String)> {
    let listed = docker(
        ctx,
        argv![
            "docker",
            "ps",
            "-a",
            "--filter",
            format!("label={EVALUATION_LABEL}"),
            "--filter",
            format!("name=^{TRIAL_CONTAINER}$"),
            "--format",
            "{{.ID}}\t{{.State}}"
        ],
    )
    .await;
    let line = listed.stdout.lines().find(|line| !line.trim().is_empty())?;
    let (id, state) = line.trim().split_once('\t')?;
    Some((id.to_string(), state.to_string()))
}

async fn remove_trial_container(ctx: &Ctx) -> bool {
    match trial_container(ctx).await {
        Some((id, _)) => docker(ctx, docker_args::remove(&id)).await.ok(),
        None => false,
    }
}

fn note(ctx: &Ctx, line: &str) {
    let _ = private_dir(&ctx.spike_dir());
    let _ = append_private(&log_path(ctx), format!("{} pid {} {line}\n", utc(ctx.clocks.wall_ms()), ctx.pid).as_bytes());
}

async fn status(ctx: &Ctx) -> i32 {
    let login = login_item(ctx);
    let state = login.state(Which::Engine).await.map(ServiceState::in_words).unwrap_or("unknown");
    let program = login.installed_program(Which::Engine).await.ok().flatten();
    ctx.say(format!("E-11 service-trial — status, label {SERVICE_LABEL}"));
    ctx.say(format!("login item: {state}"));
    ctx.say(format!("it starts: {}", program.as_ref().map(|path| path.display().to_string()).unwrap_or_else(|| "(none)".into())));
    ctx.say(format!("that is this evaluation: {}", if program.as_deref() == Some(ctx.exe.as_path()) { "yes" } else { "no" }));
    ctx.say(format!("saved copy of the worker's login item waiting to be restored: {}", if restore_pending(ctx) { "yes" } else { "no" }));
    match trial_container(ctx).await {
        Some((id, state)) => ctx.say(format!("container {TRIAL_CONTAINER}: {state} (id {id})")),
        None => ctx.say(format!("container {TRIAL_CONTAINER}: none")),
    }
    match std::fs::read_to_string(log_path(ctx)) {
        Ok(text) => {
            ctx.say("what the stand-in engine wrote (each line: time, its pid, what happened):");
            text.lines().for_each(|line| ctx.say(format!("  {line}")));
        }
        Err(_) => ctx.say("the stand-in engine has written nothing yet"),
    }
    exit::OK
}

async fn install(ctx: &Ctx, parsed: &Parsed) -> i32 {
    let login = login_item(ctx);
    let consent = parsed.has("--stop-the-installed-worker");
    ctx.say(format!("E-11 service-trial — label {SERVICE_LABEL}"));

    if restore_pending(ctx) {
        ctx.say(
            "A saved copy of the worker's login item is waiting. Run `eval-engine service-trial --restore` first. Nothing was changed.",
        );
        return exit::REFUSED;
    }
    let program = match login.installed_program(Which::Engine).await {
        Ok(Some(program)) => program,
        Ok(None) => {
            ctx.say("No login service is installed for the worker, so there is nothing to stand in for. Nothing was changed.");
            return exit::REFUSED;
        }
        Err(problem) => {
            ctx.say(format!("{problem} Nothing was changed."));
            return exit::ERROR;
        }
    };
    if program == ctx.exe {
        ctx.say("The login item already points at this program, and there is no saved copy of the worker's. Nothing was changed.");
        return exit::REFUSED;
    }
    let image = parsed.value("--image").unwrap_or(DEFAULT_RUNNER_IMAGE).to_string();
    if !is_valid_image_ref(&image) {
        ctx.say("--image is not an image reference. Nothing was changed.");
        return exit::REFUSED;
    }
    let Some(engine_dir) = PathLocator.locate(ctx.env.get("PATH").map(String::as_str).unwrap_or("")) else {
        ctx.say("`docker` is not in an absolute directory of this PATH. Nothing was changed.");
        return exit::REFUSED;
    };
    let was = match login.state(Which::Engine).await {
        Ok(state) => state,
        Err(problem) => {
            ctx.say(format!("{problem} Nothing was changed."));
            return exit::ERROR;
        }
    };
    let (containers, busy, unknown) = match runner_containers(ctx).await {
        Ok(counted) => counted,
        Err(problem) => {
            ctx.say(format!("Could not measure whether a job is running: {problem}. Nothing was changed."));
            return exit::REFUSED;
        }
    };
    ctx.say(format!("the worker's login item starts: {}", program.display()));
    ctx.say(format!("launchd says it is: {}", was.in_words()));
    ctx.say(format!("runner containers running: {containers}; showing a job: {busy}; could not be read: {unknown}"));
    if busy + unknown > 0 {
        ctx.say(
            "A job is running, or could not be ruled out. Stopping the worker would cancel it. Wait for it to finish. Nothing was changed.",
        );
        return exit::REFUSED;
    }
    if !consent {
        ctx.say("PLAN — nothing has been changed. With --stop-the-installed-worker this would:");
        ctx.say("  1. save the worker's login item (its file, byte for byte) in the evaluation's directory;");
        ctx.say(format!(
            "  2. unload it: launchd stops the worker, which removes its {containers} idle runner(s) and tells the server, as `service stop` does;"
        ));
        ctx.say("  3. load this program under the same label with the same keys; it holds the run lock and starts one idle container;");
        ctx.say("  4. wait for you: kill it, look at `service-trial --status`, then `service-trial --restore`.");
        ctx.say("Until --restore this Mac takes no jobs.");
        return exit::OK;
    }

    let path = login.plist_path();
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) => {
            ctx.say(format!("Could not read {}: {error}. Nothing was changed.", path.display()));
            return exit::ERROR;
        }
    };
    let trial = Trial {
        old_program: program.to_string_lossy().into_owned(),
        was: was.as_str().to_string(),
        sha256: sha256_hex(&bytes),
        mode: rm_platform::fs::mode(&path).map(|mode| mode & 0o777).unwrap_or(0o644),
        image,
        at: utc(ctx.clocks.wall_ms()),
    };
    let saved = private_dir(&ctx.spike_dir())
        .and_then(|()| write_private(&backup_path(ctx), &bytes))
        .and_then(|()| write_private(&trial_path(ctx), serde_json::to_string_pretty(&trial).unwrap_or_default().as_bytes()));
    if let Err(error) = saved {
        let _ = std::fs::remove_file(backup_path(ctx));
        ctx.say(format!("Could not save the worker's login item: {error}. Nothing was changed."));
        return exit::ERROR;
    }
    ctx.say(format!("Saved the worker's login item ({} bytes, SHA-256 {}).", bytes.len(), &trial.sha256[..16]));
    let _ = std::fs::remove_file(log_path(ctx));

    let spec = LoginSpec { which: Which::Engine, program: ctx.exe.clone(), engine_dir };
    if let Err(problem) = login.install(&spec).await {
        ctx.say(format!("Could not put this program in its place: {problem}"));
        ctx.say("The worker's login item is saved. Run `eval-engine service-trial --restore` now.");
        return exit::ERROR;
    }
    ctx.say("RESULT: the worker is stopped and this program is loaded under its label.");
    ctx.say("Next: `eval-engine service-trial --status`; kill the pid it shows with `kill -9`; --status again; then --restore.");
    exit::OK
}

async fn restore(ctx: &Ctx) -> i32 {
    ctx.say(format!("E-11 service-trial --restore — label {SERVICE_LABEL}"));
    let Ok(bytes) = std::fs::read(backup_path(ctx)) else {
        ctx.say(
            "There is no saved copy of the worker's login item: the trial did not change it, or it was already restored. Nothing to do.",
        );
        return exit::OK;
    };
    let trial = load_trial(ctx);
    let login = login_item(ctx);
    // Sends the stand-in engine SIGTERM, on which it removes its container.
    if let Err(problem) = login.unload().await {
        ctx.say(format!("{problem} The saved copy is kept. Run --restore again."));
        return exit::ERROR;
    }
    if remove_trial_container(ctx).await {
        ctx.say(format!("Removed the container {TRIAL_CONTAINER}."));
    }
    let path = login.plist_path();
    let mode = trial.as_ref().map(|trial| trial.mode).unwrap_or(0o644);
    if let Err(error) = write_atomic(&path, &bytes, mode) {
        ctx.say(format!("Could not write {}: {error}. The saved copy is kept. Run --restore again.", path.display()));
        return exit::ERROR;
    }
    let same = std::fs::read(&path).is_ok_and(|written| written == bytes);
    ctx.say(format!("the worker's login item is back, byte for byte: {}", if same { "yes" } else { "NO" }));
    if !same {
        ctx.say(format!("The saved copy is kept at {}.", backup_path(ctx).display()));
        return exit::ERROR;
    }
    let was_loaded = trial.as_ref().is_none_or(|trial| trial.was != "not_loaded");
    if was_loaded {
        if let Err(problem) = login.bootstrap().await {
            ctx.say(format!("{problem}"));
            ctx.say("The file is restored but not loaded. Run `running-man-worker service start`. The saved copy is kept.");
            return exit::ERROR;
        }
    } else {
        ctx.say("It was not loaded before the trial, so it is left unloaded.");
    }
    let state = login.state(Which::Engine).await.map(ServiceState::in_words).unwrap_or("unknown");
    let _ = std::fs::remove_file(backup_path(ctx));
    let _ = std::fs::remove_file(trial_path(ctx));
    ctx.say(format!("RESULT: restored. launchd says the worker's login item is: {state}."));
    ctx.say("Confirm with `running-man-worker status` and the dashboard that the worker is in contact again.");
    exit::OK
}

pub async fn run(ctx: &Ctx, parsed: &Parsed) -> i32 {
    if parsed.has("--restore") {
        restore(ctx).await
    } else if parsed.has("--status") {
        status(ctx).await
    } else {
        install(ctx, parsed).await
    }
}

/// `eval-engine run`: what the login item starts during the trial. It stands
/// where the engine will: it holds the run lock and has one container as its
/// child. Killed, it leaves the container to be found by its successor.
pub async fn agent(ctx: &Ctx) -> i32 {
    let Some(trial) = load_trial(ctx) else {
        ctx.say("`run` is what the login item starts during `service-trial`. There is no trial: nothing to do.");
        return exit::REFUSED;
    };
    if ctx.env.get(SERVICE_ENV).map(String::as_str) != Some("1") {
        ctx.say("`run` is started by launchd during `service-trial`, not by hand. Nothing was done.");
        return exit::REFUSED;
    }
    let starts =
        std::fs::read_to_string(log_path(ctx)).map(|text| text.lines().filter(|line| line.contains(" started")).count()).unwrap_or(0);
    note(ctx, &format!("started (start number {})", starts + 1));
    // Exit code 0 from here on: launchd restarts the service after any other.
    let lock = match RunLock::acquire(&state_directory(&ctx.home)) {
        Ok(Some(lock)) => lock,
        Ok(None) => {
            note(ctx, "the run lock is held by another process: stopping without doing anything");
            return exit::OK;
        }
        Err(problem) => {
            note(ctx, &format!("could not try the run lock: {problem}"));
            return exit::OK;
        }
    };
    note(ctx, "holds the run lock");

    let runner = Rc::clone(&ctx.runner);
    let waiting = async {
        match trial_container(ctx).await {
            Some((id, state)) if state == "running" => {
                note(ctx, &format!("container {id} was already running: it outlived the engine that started it"));
                let ended = runner.run(&docker_args::wait(&id), RunOptions::default()).await;
                note(ctx, &format!("container {id} ended (docker wait said {})", ended.stdout.trim()));
            }
            found => {
                if let Some((id, state)) = found {
                    note(ctx, &format!("container {id} is {state}: removing it"));
                    runner.run(&docker_args::remove(&id), RunOptions::default()).await;
                }
                note(ctx, "starting the container as a child of this process");
                let ended = runner
                    .run(
                        &argv![
                            "docker",
                            "run",
                            "--rm",
                            "--pull",
                            "never",
                            "--name",
                            TRIAL_CONTAINER,
                            "--label",
                            format!("{EVALUATION_LABEL}=1"),
                            "--entrypoint",
                            "sleep",
                            &trial.image,
                            CONTAINER_SLEEPS_S
                        ],
                        RunOptions::default(),
                    )
                    .await;
                let said: String = ended.stderr.trim().chars().take(200).collect();
                note(ctx, &format!("`docker run` returned {} {said}", ended.exit_code));
            }
        }
        // Stays loaded, as an idle engine would.
        std::future::pending::<()>().await
    };
    tokio::select! {
        () = waiting => {}
        () = ctx.stop.cancelled() => {}
    }
    let removed = remove_trial_container(ctx).await;
    note(ctx, &format!("asked to stop; container removed: {}", if removed { "yes" } else { "there was none" }));
    drop(lock);
    exit::OK
}
