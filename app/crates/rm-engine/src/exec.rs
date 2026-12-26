//! Running local commands for real. Never logs a command's environment.

use std::process::Stdio;

use async_trait::async_trait;
use rm_platform::exec::{CANCELLED_EXIT, CommandResult, CommandRunner, RunOptions};
use rm_protocol::constants::MAX_OUTPUT_BYTES;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

/// The job's output is unbounded; only the end is ever needed.
async fn tail(stream: Option<impl AsyncRead + Unpin>) -> String {
    let Some(mut stream) = stream else { return String::new() };
    let mut kept: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    while let Ok(read) = stream.read(&mut chunk).await {
        if read == 0 {
            break;
        }
        kept.extend_from_slice(&chunk[..read]);
        if kept.len() > MAX_OUTPUT_BYTES {
            kept.drain(..kept.len() - MAX_OUTPUT_BYTES);
        }
    }
    String::from_utf8_lossy(&kept).into_owned()
}

pub struct TokioRunner;

#[async_trait(?Send)]
impl CommandRunner for TokioRunner {
    async fn run(&self, argv: &[String], options: RunOptions) -> CommandResult {
        let Some((program, args)) = argv.split_first() else {
            return CommandResult { exit_code: 127, stdout: String::new(), stderr: "no program given".into() };
        };
        let mut command = Command::new(program);
        command
            .args(args)
            .envs(options.env.iter().map(|(name, value)| (name, value)))
            .stdin(if options.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // A command whose caller has gone is ended with it.
            .kill_on_drop(true);
        let mut child = match command.spawn() {
            Ok(child) => child,
            // Typically: the program is not on the PATH.
            Err(error) => return CommandResult { exit_code: 127, stdout: String::new(), stderr: error.to_string() },
        };
        let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let feed = async {
            if let (Some(mut pipe), Some(text)) = (stdin, options.stdin.as_ref()) {
                let _ = pipe.write_all(text.as_bytes()).await;
                let _ = pipe.shutdown().await;
            }
        };
        let finished = async {
            let ((), stdout, stderr, status) = tokio::join!(feed, tail(stdout), tail(stderr), child.wait());
            // Ended by a signal: no code of its own.
            let exit_code = status.ok().and_then(|status| status.code()).unwrap_or(-1);
            CommandResult { exit_code, stdout, stderr }
        };
        match &options.cancel {
            None => finished.await,
            Some(cancel) => tokio::select! {
                result = finished => result,
                // Dropping the wait ends the child (`kill_on_drop`).
                _ = cancel.cancelled() => CommandResult { exit_code: CANCELLED_EXIT, stdout: String::new(), stderr: "ended because the worker is stopping".into() },
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use rm_platform::argv;
    use tokio_util::sync::CancellationToken;

    use super::*;

    // inventory: B-213
    #[tokio::test]
    async fn a_program_that_cannot_be_started_is_exit_127_with_the_reason() {
        let result = TokioRunner.run(&argv!["/nonexistent/running-man-no-such-program"], RunOptions::default()).await;
        assert_eq!(result.exit_code, 127);
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
    }

    // inventory: B-213
    #[tokio::test]
    async fn only_the_end_of_the_output_is_kept() {
        let mut long = tokio::io::repeat(b'a').take(200_000).chain(&b"the end"[..]);
        let mut all = Vec::new();
        long.read_to_end(&mut all).await.unwrap();
        let kept = tail(Some(&all[..])).await;
        assert_eq!(kept.len(), MAX_OUTPUT_BYTES);
        assert!(kept.ends_with("the end"));
        assert_eq!(tail(None::<&[u8]>).await, "");
    }

    /// The rest needs a real child process; `sh` is on every system these tests run on but Windows.
    fn has_sh() -> bool {
        std::path::Path::new("/bin/sh").exists()
    }

    #[tokio::test]
    async fn the_environment_and_standard_input_reach_the_child_and_nothing_else_does() {
        if !has_sh() {
            return;
        }
        let options =
            RunOptions { env: vec![("RM_TEST_VALUE".into(), "from-env".into())], stdin: Some("from-stdin\n".into()), cancel: None };
        let result =
            TokioRunner.run(&argv!["/bin/sh", "-c", "read line; echo \"$RM_TEST_VALUE $line\"; echo problem >&2; exit 3"], options).await;
        assert_eq!(result, CommandResult { exit_code: 3, stdout: "from-env from-stdin\n".into(), stderr: "problem\n".into() });
    }

    #[tokio::test]
    async fn a_cancelled_command_is_ended_and_says_so() {
        if !has_sh() {
            return;
        }
        let cancel = CancellationToken::new();
        cancel.cancel();
        let options = RunOptions { cancel: Some(cancel), ..RunOptions::default() };
        // Would run for an hour if it were waited for.
        let result = TokioRunner.run(&argv!["/bin/sh", "-c", "sleep 3600"], options).await;
        assert_eq!(result.exit_code, CANCELLED_EXIT);
    }
}
