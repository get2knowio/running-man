//! `eval-engine`: the evaluation gate's throw-away engine, with the real
//! commands, the real files and the real clocks.

use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;

use eval_engine::{Ctx, SystemNative, exit};
use rm_engine::exec::TokioRunner;
use rm_platform::SystemClocks;
use tokio_util::sync::CancellationToken;

fn main() {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let stop = CancellationToken::new();
    // Nothing of the environment is kept but these, by name.
    let env: HashMap<String, String> = ["PATH", "SSH_CONNECTION", rm_protocol::constants::SERVICE_ENV]
        .iter()
        .filter_map(|name| std::env::var(name).ok().map(|value| (name.to_string(), value)))
        .collect();
    let ctx = Ctx {
        runner: Rc::new(TokioRunner),
        native: Rc::new(SystemNative),
        clocks: Rc::new(SystemClocks::new()),
        home,
        exe: std::env::current_exe().unwrap_or_default(),
        env,
        pid: std::process::id(),
        out: Rc::new(|line: &str| println!("{line}")),
        stop: stop.clone(),
    };
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("Could not start: {error}");
            std::process::exit(exit::ERROR);
        }
    };
    let code = tokio::task::LocalSet::new().block_on(&runtime, async {
        tokio::task::spawn_local(async move {
            // SIGINT, SIGTERM and SIGHUP all ask for an orderly stop.
            if rm_platform::other::stop_requested().await.is_ok() {
                stop.cancel();
            }
        });
        eval_engine::main(&arguments, &ctx).await
    });
    std::process::exit(code);
}
