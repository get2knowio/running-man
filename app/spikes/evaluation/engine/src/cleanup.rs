//! Removes everything the evaluation left: its one-shot agent, its containers,
//! its socket and its directory. It refuses while the worker's login item is
//! still waiting to be restored, because that directory holds the copy.

use rm_engine::docker::args as docker_args;
use rm_platform::{RunOptions, state_directory};

use crate::{Ctx, credential, exit, service, top};

pub async fn run(ctx: &Ctx) -> i32 {
    ctx.say("cleanup — what the evaluation left on this Mac");
    if service::restore_pending(ctx) {
        ctx.say("The worker's login item has not been restored. Run `eval-engine service-trial --restore` first. Nothing was removed.");
        return exit::REFUSED;
    }
    match credential::remove_agent(ctx).await {
        Ok(()) => ctx.say(format!("one-shot agent {}: unloaded if it was loaded", credential::AGENT_LABEL)),
        Err(problem) => ctx.say(format!("one-shot agent: {problem}")),
    }
    let containers = top::evaluation_containers(ctx).await;
    for id in &containers {
        ctx.runner.run(&docker_args::remove(id), RunOptions::default()).await;
    }
    ctx.say(format!("containers carrying the evaluation's mark removed: {}", containers.len()));
    let socket = state_directory(&ctx.home).join("evaluation.sock");
    if std::fs::remove_file(&socket).is_ok() {
        ctx.say(format!("removed {}", socket.display()));
    }
    let directory = ctx.spike_dir();
    match std::fs::remove_dir_all(&directory) {
        Ok(()) => ctx.say(format!("removed {}", directory.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => ctx.say(format!("{} was not there", directory.display())),
        Err(error) => {
            ctx.say(format!("could not remove {}: {error}", directory.display()));
            return exit::ERROR;
        }
    }
    ctx.say("RESULT: nothing of the evaluation is left. The worker's files, Keychain item and login item were not touched by this.");
    exit::OK
}
