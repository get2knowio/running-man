import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHarness, selectRepo, type Harness, hostPath } from "../tests/support";
import { cli, pairingToken, withCode } from "./harness";
import { journalPath } from "./journal";
import { EXIT, main } from "./main";
import { loadStopped, plistPath } from "./service";
import { loadState, saveState, statePath } from "./state";
import { FakeMac, until } from "./testing";

async function paired(args: string[] = []) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h);
  expect(await main(["pair", ...args], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  return { h, c, mac: c.mac };
}

/** A `docker` the service's PATH check can find. */
function withDocker(env: Record<string, string | undefined>) {
  const bin = mkdtempSync(join(tmpdir(), "rm-bin-"));
  writeFileSync(join(bin, "docker"), "");
  env.PATH = bin;
}

const commandLines = (mac: FakeMac) => mac.calls.map((call) => call.argv.join(" ")).join("\n");

describe("where the credential is kept", () => {
  test("is the Keychain by default, and unpair takes it and the journal away", async () => {
    const { c, mac } = await paired();
    const state = (await loadState(c.io.home))!;
    const token = [...mac.keychain.values()][0]!;
    expect(token).toStartWith("rmh_");
    expect(readFileSync(statePath(c.io.home), "utf8")).not.toContain(token);
    expect(commandLines(mac)).not.toContain(token);
    writeFileSync(journalPath(c.io.home), "[]");
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Credential store: login Keychain");
    expect(await main(["unpair"], c.io)).toBe(EXIT.ok);
    expect(mac.keychain.size).toBe(0);
    expect(existsSync(journalPath(c.io.home))).toBe(false);
    expect(mac.calls.at(-1)!.argv.slice(0, 2)).toEqual(["/usr/bin/security", "delete-generic-password"]);
    expect(state.tokenStore).toBe("keychain");
  });

  test("is the private file only when asked for", async () => {
    const { c, mac } = await paired(["--token-store", "file"]);
    expect((await loadState(c.io.home))!.token).toStartWith("rmh_");
    expect(mac.calls.filter((call) => call.argv[0] === "/usr/bin/security")).toEqual([]);
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Credential store: private file");
  });

  test("a Keychain that will not keep it stops pairing before the code is spent", async () => {
    const h = createHarness();
    await selectRepo(h);
    const c = cli(h);
    c.mac.keychainFailure = "User interaction is not allowed.";
    const token = await pairingToken(h);
    expect(await main(["pair"], withCode(c.io, token))).toBe(EXIT.refused);
    expect(c.output()).toContain("--token-store file");
    expect(await loadState(c.io.home)).toBeNull();
    c.mac.keychainFailure = null;
    expect(await main(["pair"], withCode(c.io, token))).toBe(EXIT.ok);
  });

  test("a token an earlier version left in the file is moved, and only once it is safely there", async () => {
    const { c, mac } = await paired();
    const state = (await loadState(c.io.home))!;
    const token = [...mac.keychain.values()][0]!;
    mac.keychain.clear();
    const { tokenStore: _, ...old } = state;
    await saveState(c.io.home, { ...old, token });

    mac.keychainFailure = "User interaction is not allowed.";
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("still in the state file");
    expect((await loadState(c.io.home))!.token).toBe(token);
    expect(await main(["run"], c.io)).toBe(EXIT.error);

    mac.keychainFailure = null;
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect((await loadState(c.io.home))!).toEqual({ ...old, tokenStore: "keychain" });
    expect([...mac.keychain.values()]).toEqual([token]);
  });

  test("rejects an unknown store", async () => {
    const c = cli(createHarness());
    expect(await main(["pair", "--token-store", "vault"], withCode(c.io, "x"))).toBe(EXIT.refused);
  });
});

describe("the service commands", () => {
  test("refuse to install when unpaired, or when docker cannot be found", async () => {
    const unpaired = cli(createHarness());
    withDocker(unpaired.io.env);
    expect(await main(["service", "install"], unpaired.io)).toBe(EXIT.refused);
    expect(unpaired.output()).toContain("Pair this Mac first");

    const { c } = await paired();
    c.io.env.PATH = "/nonexistent";
    expect(await main(["service", "install"], c.io)).toBe(EXIT.refused);
    expect(c.output()).toContain("docker");
    expect(existsSync(plistPath(c.io.home))).toBe(false);
  });

  test("install, report and remove the agent", async () => {
    const { c, mac } = await paired();
    withDocker(c.io.env);
    c.io.program = "/usr/local/bin/running-man-worker";
    expect(await main(["service", "start"], c.io)).toBe(EXIT.refused);
    expect(await main(["service", "install"], c.io)).toBe(EXIT.ok);
    expect(readFileSync(plistPath(c.io.home), "utf8")).toContain("<string>/usr/local/bin/running-man-worker</string>");
    expect(await main(["service", "status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Service: installed, running");
    expect(await main(["service", "stop"], c.io)).toBe(EXIT.ok);
    expect(mac.launchd.running).toBe(false);
    expect(await main(["service", "start"], c.io)).toBe(EXIT.ok);
    expect(await main(["service", "logs", "-n", "5"], c.io)).toBe(EXIT.ok);
    expect(await main(["service", "uninstall"], c.io)).toBe(EXIT.ok);
    expect(existsSync(plistPath(c.io.home))).toBe(false);
    expect(await loadState(c.io.home)).not.toBeNull();
    expect(await main(["service", "bogus"], c.io)).toBe(EXIT.refused);
  });

  test("run as a service stays stopped, and says why, when starting again would not help", async () => {
    const c = cli(createHarness());
    c.io.env.RUNNING_MAN_SERVICE = "1";
    expect(await main(["run"], c.io)).toBe(EXIT.ok);
    expect((await loadStopped(c.io.home))!.stoppedBecause).toContain("not paired");

    const revoked = await paired();
    revoked.c.io.env.RUNNING_MAN_SERVICE = "1";
    await revoked.h.operator("DELETE", hostPath(revoked.h));
    expect(await main(["run"], revoked.c.io)).toBe(EXIT.ok);
    expect((await loadStopped(revoked.c.io.home))!.stoppedBecause).toContain("unpair");
  });

  test("status shows the last reconciliation and what is waiting to be sent", async () => {
    const { c } = await paired();
    const done = main(["run"], c.io);
    await until(async () => {
      await main(["status"], c.io);
      return c.output().includes("Last reconciliation: 2");
    });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(c.output()).toContain("Outcomes waiting to be sent: 0");
  });
});
