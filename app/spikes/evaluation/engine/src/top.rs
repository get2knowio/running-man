//! E-17: the cost of measuring "busy".
//!
//! Runs `docker top <container>` — the product's own argument list and its own
//! rule for reading the answer — for every running container, every few
//! seconds, and reports how long each call took and what the `docker` client
//! processes cost this Mac. `docker top` only reads.
//!
//! By default it looks at the worker's runner containers. With
//! `--own-containers <n>` it starts that many idle containers first, marked as
//! the evaluation's, and removes them afterwards.

use std::time::Duration;

use rm_engine::docker::args as docker_args;
use rm_platform::{CommandResult, RunOptions, argv};
use rm_protocol::docker::{JobProcess, job_process, parse_container_list};
use rm_protocol::labels::{DEFAULT_RUNNER_IMAGE, is_valid_image_ref};
use rm_protocol::wire::ContainerState;

use crate::args::Parsed;
use crate::report::seconds;
use crate::{Ctx, EVALUATION_LABEL, exit};

async fn docker(ctx: &Ctx, arguments: Vec<String>) -> CommandResult {
    ctx.runner.run(&arguments, RunOptions::default()).await
}

/// Ids of the containers the evaluation itself started, running or not.
pub async fn evaluation_containers(ctx: &Ctx) -> Vec<String> {
    let listed = docker(ctx, argv!["docker", "ps", "-a", "-q", "--filter", format!("label={EVALUATION_LABEL}")]).await;
    listed.stdout.lines().map(str::trim).filter(|line| !line.is_empty()).map(String::from).collect()
}

async fn running_runner_containers(ctx: &Ctx) -> Result<Vec<String>, String> {
    let listed = docker(ctx, docker_args::list_containers(None)).await;
    if !listed.ok() {
        return Err(format!("`docker ps` failed (exit code {})", listed.exit_code));
    }
    Ok(parse_container_list(&listed.stdout)
        .into_iter()
        .filter(|item| item.state == ContainerState::Running)
        .map(|item| item.container_id)
        .collect())
}

async fn start_own(ctx: &Ctx, count: u64, image: &str, sleeps_s: u64) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    for index in 1..=count {
        let started = docker(
            ctx,
            argv![
                "docker",
                "run",
                "-d",
                "--rm",
                "--pull",
                "never",
                "--name",
                format!("rm-evaluation-top-{index}"),
                "--label",
                format!("{EVALUATION_LABEL}=1"),
                "--entrypoint",
                "sleep",
                image,
                sleeps_s.to_string()
            ],
        )
        .await;
        let id = started.stdout.trim().to_string();
        if !started.ok() || id.is_empty() {
            remove(ctx, &ids).await;
            let said: String = started.stderr.trim().chars().take(200).collect();
            return Err(format!("could not start a container (exit code {}): {said}", started.exit_code));
        }
        ids.push(id);
    }
    Ok(ids)
}

async fn remove(ctx: &Ctx, ids: &[String]) {
    for id in ids {
        docker(ctx, docker_args::remove(id)).await;
    }
}

fn median(sorted: &[u64]) -> u64 {
    sorted.get(sorted.len() / 2).copied().unwrap_or(0)
}

pub async fn run(ctx: &Ctx, parsed: &Parsed) -> i32 {
    let numbers = (parsed.number("--seconds", 600, 1), parsed.number("--every", 5, 1), parsed.number("--own-containers", 0, 1));
    let (limit_s, every_s, own) = match numbers {
        (Ok(limit), Ok(every), Ok(own)) => (limit, every, own),
        (Err(problem), _, _) | (_, Err(problem), _) | (_, _, Err(problem)) => {
            ctx.say(problem);
            return exit::REFUSED;
        }
    };
    let image = parsed.value("--image").unwrap_or(DEFAULT_RUNNER_IMAGE);
    if !is_valid_image_ref(image) {
        ctx.say("--image is not an image reference.");
        return exit::REFUSED;
    }
    ctx.say(format!("E-17 top-trial — `docker top` every {every_s} s for {limit_s} s"));

    let mut started = Vec::new();
    let containers = if own > 0 {
        match start_own(ctx, own, image, limit_s + 300).await {
            Ok(ids) => {
                ctx.say(format!("started {} idle container(s) of the evaluation's own; they are removed at the end", ids.len()));
                started = ids.clone();
                ids
            }
            Err(problem) => {
                ctx.say(format!("RESULT: not measured — {problem}. Nothing is left behind."));
                return exit::ERROR;
            }
        }
    } else {
        match running_runner_containers(ctx).await {
            Ok(ids) if !ids.is_empty() => {
                ctx.say(format!("looking at the {} runner container(s) that are running; they are only read", ids.len()));
                ids
            }
            Ok(_) => {
                ctx.say("RESULT: not measured — no runner container is running. Use --own-containers 2.");
                return exit::REFUSED;
            }
            Err(problem) => {
                ctx.say(format!("RESULT: not measured — {problem}."));
                return exit::ERROR;
            }
        }
    };

    let children_before = ctx.native.children_usage();
    let began = ctx.clocks.awake_ms();
    let (mut took, mut failed, mut with_job, mut unreadable) = (Vec::new(), 0u64, 0u64, 0u64);
    loop {
        for id in &containers {
            let before = ctx.clocks.awake_ms();
            let top = docker(ctx, docker_args::top(id)).await;
            took.push(ctx.clocks.awake_ms().saturating_sub(before));
            if !top.ok() {
                failed += 1;
            }
            match job_process(top.exit_code, &top.stdout) {
                JobProcess::Running => with_job += 1,
                JobProcess::Unknown => unreadable += 1,
                JobProcess::None => {}
            }
        }
        if ctx.clocks.awake_ms().saturating_sub(began) >= limit_s * 1000 {
            break;
        }
        tokio::select! {
            () = tokio::time::sleep(Duration::from_millis(every_s * 1000)) => {}
            () = ctx.stop.cancelled() => break,
        }
    }
    let lasted = ctx.clocks.awake_ms().saturating_sub(began);

    // Still there, still running: reading them changed nothing.
    let mut still = 0;
    for id in &containers {
        let state = docker(ctx, argv!["docker", "inspect", "--format", "{{.State.Running}}", id]).await;
        if state.ok() && state.stdout.trim() == "true" {
            still += 1;
        }
    }
    remove(ctx, &started).await;

    took.sort_unstable();
    ctx.say(format!("lasted: {}", seconds(lasted)));
    ctx.say(format!("calls: {} ({failed} failed)", took.len()));
    ctx.say(format!(
        "each call took: least {} ms, median {} ms, most {} ms",
        took.first().copied().unwrap_or(0),
        median(&took),
        took.last().copied().unwrap_or(0)
    ));
    ctx.say(format!("answers that showed a job: {with_job}; that could not be read: {unreadable}"));
    match (children_before, ctx.native.children_usage()) {
        (Some(before), Some(after)) if lasted > 0 => {
            let used = after.since(&before);
            // Hundredths of a percent of one core.
            let share = used.cpu_us / 10 * 100 / lasted.max(1);
            ctx.say(format!(
                "the `docker` client processes used {} ms of processor time: {}.{:02} % of one core over the run",
                used.cpu_us / 1000,
                share / 100,
                share % 100
            ));
        }
        _ => ctx.say("processor time of the `docker` client processes: not available on this system"),
    }
    ctx.say(format!("containers still running afterwards: {still} of {}", containers.len()));
    if !started.is_empty() {
        ctx.say(format!("the evaluation's own containers were removed: {}", started.len()));
    }
    ctx.say("RESULT: measured. What the container engine itself used is not visible from here: read it in Activity Monitor for the same minutes.");
    exit::OK
}
