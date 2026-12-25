/** Where this pairing's token is, and moving it out of the file an earlier version kept it in. */
import { createKeychain } from "./keychain";
import type { CommandRunner } from "./exec";
import { loadState, saveState, type WorkerState } from "./state";

export type TokenStore = "keychain" | "file";

/**
 * The paired state with its token. A token left in the file by an earlier
 * version is moved to the Keychain first; if that fails the file is left as it
 * was and nothing is started from it. Null when not paired.
 */
export async function loadCredential(
  home: string,
  runner: CommandRunner
): Promise<(WorkerState & { token: string; store: TokenStore }) | null> {
  const state = await loadState(home);
  if (!state) return null;
  const keychain = createKeychain(runner);
  if (state.tokenStore === "file") {
    if (!state.token) throw new Error("The state file says it holds the token, and does not. Run `unpair`, then pair again.");
    return { ...state, token: state.token, store: "file" };
  }
  if (state.token) {
    try {
      await keychain.write(state.hostId, state.token);
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}. The credential is still in the state file. ` +
          "Unlock the login keychain and try again, or `unpair` and pair with `--token-store file`."
      );
    }
    const { token, ...rest } = state;
    await saveState(home, { ...rest, tokenStore: "keychain" });
    return { ...rest, tokenStore: "keychain", token, store: "keychain" };
  }
  const token = await keychain.read(state.hostId);
  if (!token) {
    throw new Error(
      "The credential is not readable from the login Keychain. Is it unlocked (not an SSH session)? Otherwise `unpair`, then pair again."
    );
  }
  return { ...state, token, store: "keychain" };
}
