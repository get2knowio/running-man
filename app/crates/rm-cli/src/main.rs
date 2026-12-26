//! The program: real commands, real files, the real network.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::rc::Rc;

use rm_cli::{Build, Io, exit};
use rm_engine::exec::TokioRunner;
use rm_platform::SystemClocks;
use tokio_util::sync::CancellationToken;

fn random() -> f64 {
    let mut bytes = [0u8; 8];
    if getrandom::fill(&mut bytes).is_err() {
        return 0.5;
    }
    // 53 random bits, as a number from 0 up to but not 1.
    (u64::from_le_bytes(bytes) >> 11) as f64 / (1u64 << 53) as f64
}

#[allow(clippy::print_stdout, clippy::print_stderr)]
fn main() {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
    let runner = Rc::new(TokioRunner);
    let stop = CancellationToken::new();
    // Nothing of the environment is kept but these three, by name.
    let env: HashMap<String, String> = ["PATH", "DOCKER_HOST", rm_protocol::constants::SERVICE_ENV]
        .iter()
        .filter_map(|name| std::env::var(name).ok().map(|value| (name.to_string(), value)))
        .collect();
    let asking = stop.clone();
    let io = Io {
        platform: rm_platform::other::native(runner.clone(), &home),
        runner,
        env,
        process_arch: if std::env::consts::ARCH == "aarch64" {
            "arm64".to_string()
        } else {
            std::env::consts::ARCH.replace("x86_64", "x64")
        },
        home,
        out: Rc::new(|line: &str| println!("{line}")),
        err: Rc::new(|line: &str| eprintln!("{line}")),
        transport: None,
        stop: stop.clone(),
        delay_ms: 1000,
        clocks: Rc::new(SystemClocks::new()),
        wake_every_ms: rm_protocol::recovery::WAKE_EVERY_MS,
        random: Rc::new(random),
        program: std::env::current_exe().unwrap_or_default(),
        confirm: Some(Rc::new(move || {
            let asking = asking.clone();
            Box::pin(async move {
                print!("Remove these? Type yes: ");
                let _ = std::io::stdout().flush();
                let typed = tokio::task::spawn_blocking(|| std::io::stdin().lock().lines().next().and_then(Result::ok));
                tokio::select! {
                    line = typed => line.ok().flatten().is_some_and(|line| line.trim() == "yes"),
                    // Nothing has been removed yet, so a stop here simply leaves.
                    _ = asking.cancelled() => std::process::exit(exit::REFUSED),
                }
            })
        })),
        read_line: Some(Rc::new(|| std::io::stdin().lock().lines().next().and_then(Result::ok))),
        build: Build {
            commit: option_env!("RM_BUILD_COMMIT").unwrap_or("unknown").to_string(),
            rustc: option_env!("RM_BUILD_RUSTC").unwrap_or("unknown").to_string(),
            target: option_env!("RM_BUILD_TARGET").unwrap_or("unknown").to_string(),
        },
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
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
        rm_cli::main(&args, &io).await
    });
    // Not `drop`: a read of standard input that nobody answered must not keep the program.
    std::process::exit(code);
}
