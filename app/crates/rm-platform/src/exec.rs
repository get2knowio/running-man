//! Running local commands: the one seam every external program goes through.

use async_trait::async_trait;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CommandResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl CommandResult {
    pub fn ok(&self) -> bool {
        self.exit_code == 0
    }
}

/// The exit code of a command that was ended because the engine is stopping.
pub const CANCELLED_EXIT: i32 = -2;

#[derive(Clone, Default)]
pub struct RunOptions {
    /// Added to the child's environment only: the way a secret reaches a process.
    pub env: Vec<(String, String)>,
    /// Written to the child's standard input: how a secret reaches a program that
    /// would otherwise need it on its command line.
    pub stdin: Option<String>,
    /// Ends the command early. Only for commands that belong to no runner.
    pub cancel: Option<CancellationToken>,
}

/// Names only: the values are how secrets travel.
impl std::fmt::Debug for RunOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&str> = self.env.iter().map(|(name, _)| name.as_str()).collect();
        f.debug_struct("RunOptions").field("env", &names).field("stdin", &self.stdin.as_ref().map(|_| "[given]")).finish()
    }
}

#[async_trait(?Send)]
pub trait CommandRunner {
    async fn run(&self, argv: &[String], options: RunOptions) -> CommandResult;
}

/// `argv!["docker", "ps", id]`
#[macro_export]
macro_rules! argv {
    ($($part:expr),* $(,)?) => {
        <[String]>::into_vec(Box::new([$(String::from($part)),*]))
    };
}
