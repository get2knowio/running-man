import { describe, expect, test } from "bun:test";
import { statSync } from "fs";
import { createHarness } from "../tests/support";
import { encodePairingToken } from "../shared/protocol";
import { VERSION } from "../shared/version";
import { cli, pairingToken } from "./harness";
import { EXIT, main } from "./main";
import { loadState, statePath } from "./state";
import { FAKE_UUID } from "./testing";

describe("pair, status, unpair", () => {
  test("pairs with a measured description and stores the credential privately", async () => {
    const h = createHarness();
    const c = cli(h);
    expect(await main(["pair", await pairingToken(h)], c.io)).toBe(EXIT.ok);
    const state = (await loadState(c.io.home))!;
    expect(state).toMatchObject({ url: "https://rm.example.com" });
    expect(statSync(statePath(c.io.home)).mode & 0o777).toBe(0o600);
    expect(state).toMatchObject({ tokenStore: "keychain" });
    expect(state.token).toBeUndefined();
    const token = [...c.mac.keychain.values()].at(-1)!;
    expect(c.output()).not.toContain(token);
    expect(JSON.stringify(h.db.query("SELECT * FROM hosts").all())).not.toContain(FAKE_UUID);
    const snapshot = await h.json(h.operator("GET", "/api/state"));
    expect(snapshot.hosts).toHaveLength(1);
    expect(snapshot.hosts[0]).toMatchObject({ id: state.hostId, name: "Build-Mac.local", displayName: "Build-Mac.local", chip: "Apple M2", workerVersion: VERSION });

    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("https://rm.example.com");
    expect(c.output()).not.toContain(token);

    expect(await main(["pair", "rmpair1.abc"], c.io)).toBe(EXIT.refused);
    expect(c.output()).toContain("unpair");

    expect(await main(["unpair"], c.io)).toBe(EXIT.ok);
    expect(await loadState(c.io.home)).toBeNull();
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Not paired.");
  });

  test("exits 2 when the server refuses the code", async () => {
    const h = createHarness();
    const c = cli(h);
    const token = await pairingToken(h);
    h.clock.advance(11 * 60 * 1000);
    expect(await main(["pair", token], c.io)).toBe(EXIT.refused);
    expect(c.output()).toContain("expired");
    expect(await loadState(c.io.home)).toBeNull();
  });

  test("refuses a plaintext server URL", async () => {
    const h = createHarness();
    const c = cli(h);
    const token = encodePairingToken({ url: "http://rm.example.com", code: "x" });
    expect(await main(["pair", token, "--allow-insecure-loopback"], c.io)).toBe(EXIT.refused);
    expect(c.mac.calls).toHaveLength(0);
  });

  test("exits 1 when the server cannot be reached", async () => {
    const h = createHarness();
    const c = cli(h);
    c.io.fetch = async () => {
      throw new Error("connection refused");
    };
    expect(await main(["pair", encodePairingToken({ url: "https://rm.example.com", code: "x" })], c.io)).toBe(EXIT.error);
  });

  test("prints the version and usage", async () => {
    const c = cli(createHarness());
    expect(await main(["--version"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([VERSION]);
    expect(await main(["bogus"], c.io)).toBe(EXIT.refused);
    expect(await main(["--nope"], c.io)).toBe(EXIT.refused);
    expect(await main(["run"], c.io)).toBe(EXIT.refused);
  });

  test("does not claim to be paired when a proxy answers instead of the server", async () => {
    const c = cli(createHarness());
    c.io.fetch = async () => new Response("<html>Sign in</html>");
    expect(await main(["pair", encodePairingToken({ url: "https://rm.example.com", code: "x" })], c.io)).toBe(EXIT.error);
    expect(await loadState(c.io.home)).toBeNull();
  });
});
