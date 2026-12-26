//! The machine's credential in the user's login Keychain. The secret goes to
//! `security` on standard input and never on a command line.

use std::rc::Rc;

use async_trait::async_trait;
use rm_protocol::constants::KEYCHAIN_SERVICE;
use rm_protocol::secret::HostToken;
use rm_protocol::text::js_slice;

use super::SECURITY;
use crate::exec::{CommandRunner, RunOptions};
use crate::{CredentialError, CredentialStore, argv};

pub struct Keychain {
    runner: Rc<dyn CommandRunner>,
}

/// These are pasted into a command `security` parses, so only plain tokens pass.
fn plain(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl Keychain {
    pub fn new(runner: Rc<dyn CommandRunner>) -> Self {
        Self { runner }
    }

    async fn find(&self, account: &str) -> Option<HostToken> {
        let found = self
            .runner
            .run(&argv![SECURITY, "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], RunOptions::default())
            .await;
        if !found.ok() {
            return None;
        }
        let value = found.stdout.strip_suffix('\n').map(|rest| rest.strip_suffix('\r').unwrap_or(rest)).unwrap_or(&found.stdout);
        (!value.is_empty()).then(|| HostToken::new(value))
    }
}

#[async_trait(?Send)]
impl CredentialStore for Keychain {
    /// A throw-away item, written and removed: looked at before a single-use pairing code is spent.
    async fn probe(&self) -> Result<(), CredentialError> {
        let mut bytes = [0u8; 6];
        getrandom::fill(&mut bytes).map_err(|error| CredentialError(format!("No random bytes: {error}")))?;
        let probe = format!("probe_{}", bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
        self.write(&probe, &HostToken::new(probe.clone())).await?;
        self.delete(&probe).await
    }

    /// Writes and reads back: `security -i` does not reliably say that a command failed.
    async fn write(&self, account: &str, secret: &HostToken) -> Result<(), CredentialError> {
        if !plain(account) || !plain(secret.expose()) {
            return Err(CredentialError("Refusing to store a value of an unexpected shape.".into()));
        }
        let stdin = format!("add-generic-password -U -s {KEYCHAIN_SERVICE} -a {account} -w {}\n", secret.expose());
        let result = self.runner.run(&argv![SECURITY, "-i"], RunOptions { stdin: Some(stdin), ..RunOptions::default() }).await;
        if self.find(account).await.is_some_and(|kept| kept.expose() == secret.expose()) {
            return Ok(());
        }
        // Its message could quote the command, so the secret is taken out.
        let said = secret.redact(&result.stderr);
        let said = js_slice(said.trim(), 200);
        let reason = if said.is_empty() { format!("security exit code {}", result.exit_code) } else { said.to_string() };
        Err(CredentialError(format!("The Keychain did not keep the credential: {reason}")))
    }

    async fn read(&self, account: &str) -> Result<Option<HostToken>, CredentialError> {
        Ok(self.find(account).await)
    }

    async fn delete(&self, account: &str) -> Result<(), CredentialError> {
        self.runner.run(&argv![SECURITY, "delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], RunOptions::default()).await;
        Ok(())
    }

    fn describe(&self) -> &'static str {
        "the login Keychain"
    }
}
