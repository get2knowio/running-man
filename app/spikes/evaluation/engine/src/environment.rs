//! Section 1 of the record ("What was used"): what can be read from the Mac
//! rather than typed from memory. Reads only.

use rm_platform::macos::LaunchAgent;
use rm_platform::{LoginItem, RunOptions, ServiceState, Which};

use crate::{Ctx, exit};

async fn said(ctx: &Ctx, command: &[&str]) -> String {
    let argv: Vec<String> = command.iter().map(|part| part.to_string()).collect();
    let result = ctx.runner.run(&argv, RunOptions::default()).await;
    let text = result.stdout.trim();
    if result.ok() && !text.is_empty() { text.lines().next().unwrap_or("").to_string() } else { "(not available)".into() }
}

pub async fn run(ctx: &Ctx) -> i32 {
    ctx.say("What was used — for section 1 of evidence/library-evaluation.md");
    ctx.say(format!("Mac model: {}", said(ctx, &["sysctl", "-n", "hw.model"]).await));
    ctx.say(format!("chip: {}", said(ctx, &["sysctl", "-n", "machdep.cpu.brand_string"]).await));
    ctx.say(format!("macOS version: {}", said(ctx, &["sw_vers", "-productVersion"]).await));
    ctx.say(format!("container engine version: {}", said(ctx, &["docker", "version", "--format", "{{.Server.Version}}"]).await));
    ctx.say(format!("container engine context: {}", said(ctx, &["docker", "context", "show"]).await));
    let login = LaunchAgent::new(ctx.runner.clone(), ctx.home.clone());
    let program = login.installed_program(Which::Engine).await.ok().flatten();
    let state = login.state(Which::Engine).await.map(ServiceState::in_words).unwrap_or("unknown");
    ctx.say(format!("the worker's login item: {state}"));
    match program {
        Some(program) => {
            let path = program.to_string_lossy().into_owned();
            ctx.say(format!("it starts: {path}"));
            ctx.say(format!("old worker version: {}", said(ctx, &[&path, "--version"]).await));
        }
        None => ctx.say("old worker version: (no login item installed; run `running-man-worker --version`)"),
    }
    ctx.say(format!("spike commit: {}", option_env!("RM_EVAL_COMMIT").unwrap_or("(not recorded in this build; use `git rev-parse HEAD`)")));
    ctx.say(format!("this program: {} for {}-{}", ctx.exe.display(), std::env::consts::ARCH, std::env::consts::OS));
    ctx.say("Not read here: displays, crate versions (Cargo.lock), the Rust toolchain (`rustc --version`).");
    exit::OK
}
