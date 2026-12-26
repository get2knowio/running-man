//! Where this pairing's token is, and moving it out of the file an earlier version kept it in.

use std::path::Path;

use rm_platform::CredentialStore;
use rm_protocol::secret::HostToken;

use crate::state::{TokenStore, WorkerState, load_state, save_state};

pub struct Credential {
    pub state: WorkerState,
    pub token: HostToken,
    pub store: TokenStore,
}

/// The paired state with its token. A token left in the file by an earlier
/// version is moved to the credential store first; if that fails the file is
/// left as it was and nothing is started from it. `None` when not paired.
pub async fn load_credential(home: &Path, store: &dyn CredentialStore) -> Result<Option<Credential>, String> {
    let Some(mut state) = load_state(home)? else { return Ok(None) };
    if state.token_store == Some(TokenStore::File) {
        let Some(token) = state.token.clone() else {
            return Err("The state file says it holds the token, and does not. Run `unpair`, then pair again.".into());
        };
        return Ok(Some(Credential { state, token, store: TokenStore::File }));
    }
    if let Some(token) = state.token.take() {
        if let Err(error) = store.write(&state.host_id, &token).await {
            return Err(format!(
                "{error}. The credential is still in the state file. Unlock the login keychain and try again, or `unpair` and pair with `--token-store file`."
            ));
        }
        state.token_store = Some(TokenStore::Keychain);
        save_state(home, &state)?;
        return Ok(Some(Credential { state, token, store: TokenStore::Keychain }));
    }
    match store.read(&state.host_id).await.ok().flatten() {
        Some(token) => Ok(Some(Credential { state, token, store: TokenStore::Keychain })),
        None => Err("The credential is not readable from the login Keychain. Is it unlocked (not an SSH session)? Otherwise `unpair`, then pair again."
            .into()),
    }
}
