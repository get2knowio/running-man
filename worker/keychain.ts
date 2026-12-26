/**
 * The host credential in the user's login Keychain (FR-045), through macOS's
 * `security`. The secret goes to it on standard input and never on a command
 * line. That macOS accepts it this way is unverified (research R12).
 */
import type { CommandRunner } from "./exec";

export const KEYCHAIN_SERVICE = "io.get2know.running-man.worker";

/** By its full path: whatever else is called `security` on the PATH must not be handed the token. */
const SECURITY = "/usr/bin/security";

/** These are pasted into a command `security` parses, so only plain tokens pass. */
const PLAIN = /^[A-Za-z0-9_-]+$/;

export function createKeychain(runner: CommandRunner) {
  const item = (account: string) => ["-s", KEYCHAIN_SERVICE, "-a", account];
  const why = (stderr: string, code: number) => stderr.trim().slice(0, 200) || `security exit code ${code}`;

  async function read(account: string): Promise<string | null> {
    const found = await runner.run([SECURITY, "find-generic-password", ...item(account), "-w"]);
    return found.exitCode === 0 ? found.stdout.replace(/\r?\n$/, "") || null : null;
  }

  return {
    read,

    /** Writes and reads back: `security -i` does not reliably say that a command failed. */
    async write(account: string, secret: string): Promise<void> {
      if (!PLAIN.test(account) || !PLAIN.test(secret)) throw new Error("Refusing to store a value of an unexpected shape.");
      const result = await runner.run([SECURITY, "-i"], {
        stdin: `add-generic-password -U ${item(account).join(" ")} -w ${secret}\n`,
      });
      if ((await read(account)) !== secret) {
        // Its message could quote the command, so the secret is taken out.
        const reason = why(result.stderr.replaceAll(secret, "[redacted]"), result.exitCode);
        throw new Error(`The Keychain did not keep the credential: ${reason}`);
      }
    },

    async remove(account: string): Promise<void> {
      await runner.run([SECURITY, "delete-generic-password", ...item(account)]);
    },
  };
}
