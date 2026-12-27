import { describe, expect, test } from "bun:test";
import { statSync } from "fs";
import { createHarness } from "../tests/support";
import { sentence } from "../shared/lifecycle";
import { encodePairingToken } from "../shared/protocol";
import { VERSION } from "../shared/version";
import { cli, pairingToken, withCode } from "./harness";
import { EXIT, main } from "./main";
import { loadState, statePath } from "./state";
import { FAKE_UUID, FakeLinux } from "./testing";

describe("pair, status, unpair", () => {
  test("pairs with a measured description and stores the credential privately", async () => {
    const h = createHarness();
    const c = cli(h);
    expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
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

    expect(await main(["pair"], withCode(c.io, "rmpair1.abc"))).toBe(EXIT.refused);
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
    expect(await main(["pair"], withCode(c.io, token))).toBe(EXIT.refused);
    expect(c.output()).toContain("expired");
    expect(await loadState(c.io.home)).toBeNull();
  });

  test("refuses a plaintext server URL", async () => {
    const h = createHarness();
    const c = cli(h);
    const token = encodePairingToken({ url: "http://rm.example.com", code: "x" });
    expect(await main(["pair", "--allow-insecure-loopback"], withCode(c.io, token))).toBe(EXIT.refused);
    expect(c.mac.calls).toHaveLength(0);
  });

  test("exits 1 when the server cannot be reached", async () => {
    const h = createHarness();
    const c = cli(h);
    c.io.fetch = async () => {
      throw new Error("connection refused");
    };
    expect(await main(["pair"], withCode(c.io, encodePairingToken({ url: "https://rm.example.com", code: "x" })))).toBe(EXIT.error);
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
    expect(await main(["pair"], withCode(c.io, encodePairingToken({ url: "https://rm.example.com", code: "x" })))).toBe(EXIT.error);
    expect(await loadState(c.io.home)).toBeNull();
  });
});

/**
 * A pairing code is never an argument (009 FR-023, the owner's decision of 2026-12-27). Every form with a word
 * after `pair` or `setup`, and any command line that holds a pairing code anywhere, is refused before anything
 * is read, measured, run on the machine or sent; the word is never said back.
 */
describe("a pairing code on the command line is refused", () => {
  const REFUSAL = sentence("code_as_argument");
  /** A machine and a server that count what is asked of them. */
  async function counted(machine: "mac" | "linux" = "mac") {
    const h = createHarness();
    const c = machine === "mac" ? cli(h) : cli(h, new FakeLinux());
    const requests: string[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => (requests.push(String(url)), fetch(url, init));
    let read = 0;
    const token = await pairingToken(h);
    // A good code is also there to be read: a refusal that read it would pair.
    const io = { ...c.io, readCode: async () => (read++, token) };
    return { h, c, io, token, requests, reads: () => read };
  }
  const nothingHappened = async (t: Awaited<ReturnType<typeof counted>>, argument: string) => {
    expect(t.c.err.join("\n")).toBe(REFUSAL);
    expect(t.c.out).toEqual([]);
    expect(t.c.output()).not.toContain(argument);
    expect(t.requests).toEqual([]);
    expect(t.reads()).toBe(0);
    expect(t.c.mac.calls).toEqual([]);
    expect(await loadState(t.c.io.home)).toBeNull();
    expect(t.c.mac instanceof FakeLinux ? [] : [...t.c.mac.keychain.keys()]).toEqual([]);
    expect((await t.h.json(t.h.operator("GET", "/api/state"))).hosts).toEqual([]);
  };

  test("the message names the exposure, the new command to ask for, and the two accepted ways; it is the contract's sentence", () => {
    expect(REFUSAL).toBe(
      [
        "A pairing code is never accepted on a command line. Nothing was sent to the server and nothing was paired.",
        "An argument can be read by other users of this machine while the command runs, and is kept in the shell's history. Treat the code as exposed: ask the dashboard for a new command, which makes the old code stop working.",
        "Then give the new code one of these ways:",
        "  running-man-worker pair               asks for the code and does not show it",
        "  running-man-worker pair --code-stdin  reads the code from standard input",
        "  running-man-worker setup              installs the worker as a service and pairs it; it takes the code the same two ways",
      ].join("\n")
    );
  });

  test.each(["mac", "linux"] as const)("`pair <code>` on a %s: exit 2, no request, no command run, no credential, and the code is still good afterwards", async (machine) => {
    const t = await counted(machine);
    expect(await main(["pair", t.token], t.io)).toBe(EXIT.refused);
    await nothingHappened(t, t.token);
    // The code was not spent: read the accepted way, it pairs.
    expect(await main(["pair"], t.io)).toBe(EXIT.ok);
    expect(t.reads()).toBe(1);
  });

  test("any word after `pair` is refused, whatever it is and wherever the options stand; it is never said back", async () => {
    for (const argv of [
      ["pair", "not-a-code-at-all"],
      ["pair", "--token-store", "file", "not-a-code-at-all"],
      ["pair", "not-a-code-at-all", "--allow-insecure-loopback"],
      ["pair", "--", "not-a-code-at-all"],
      ["pair", "not-a-code-at-all", "and-another"],
    ]) {
      const t = await counted();
      expect(await main(argv, t.io)).toBe(EXIT.refused);
      await nothingHappened(t, "not-a-code-at-all");
    }
  });

  test("`pair --code-stdin <code>` is refused too, with a good code waiting on standard input", async () => {
    for (const argv of [(code: string) => ["pair", "--code-stdin", code], (code: string) => ["pair", code, "--code-stdin"]]) {
      const t = await counted();
      expect(await main(argv(t.token), t.io)).toBe(EXIT.refused);
      await nothingHappened(t, t.token);
    }
  });

  test("`setup <code>` and `setup --code-stdin <code>` are refused the same way, before setup looks at the machine", async () => {
    for (const argv of [(code: string) => ["setup", code], (code: string) => ["setup", "--code-stdin", code], (code: string) => ["setup", "--json", code], () => ["setup", "anything"]]) {
      const t = await counted("linux");
      const words = argv(t.token);
      expect(await main(words, t.io)).toBe(EXIT.refused);
      await nothingHappened(t, words.at(-1)!);
    }
  });

  test("a pairing code anywhere on a command line is refused, even where a message would have repeated it", async () => {
    for (const argv of [
      (code: string) => ["pair", "--ca-cert", code],
      (code: string) => ["pair", `--ca-cert=${code}`],
      (code: string) => ["pair", "--token-store", code],
      (code: string) => ["pair", `--code=${code}`],
      (code: string) => ["status", code],
      (code: string) => ["bogus", code],
      (code: string) => [code],
      (code: string) => ["--help", code],
    ]) {
      const t = await counted();
      expect(await main(argv(t.token), t.io)).toBe(EXIT.refused);
      await nothingHappened(t, t.token);
    }
  });

  test("with no code to read, `pair --code-stdin` says what it always said, and `pair` alone still pairs from the prompt", async () => {
    const h = createHarness();
    const c = cli(h);
    expect(await main(["pair", "--code-stdin"], withCode(c.io, null))).toBe(EXIT.refused);
    expect(c.err).toEqual(["No pairing code arrived on standard input. Ask for a command in the dashboard."]);
    expect(await main(["pair", "--code-stdin"], withCode(c.io, "  \n"))).toBe(EXIT.refused);
    expect(c.err.at(-1)).toBe("No pairing code arrived on standard input. Ask for a command in the dashboard.");
    expect(await loadState(c.io.home)).toBeNull();

    const asked: string[] = [];
    const token = await pairingToken(h);
    expect(await main(["pair"], { ...c.io, readCode: async (from) => (asked.push(from), token) })).toBe(EXIT.ok);
    expect(asked).toEqual(["prompt"]);
    const other = createHarness();
    const piped = await pairingToken(other);
    expect(await main(["pair", "--code-stdin"], { ...cli(other).io, readCode: async (from) => (asked.push(from), piped) })).toBe(EXIT.ok);
    expect(asked).toEqual(["prompt", "stdin"]);
  });

  test("the command the server shows for a worker already on the machine is one the worker accepts; with the code typed after it, it is refused", async () => {
    for (const workerUrl of [undefined, "http://127.0.0.1:3000"]) {
      const h = createHarness(workerUrl ? { env: { WORKER_URL: workerUrl } } : {});
      const offer = await h.json(h.operator("POST", "/api/pairing", {}));
      const [program, ...argv] = (offer.command as string).split(" ");
      expect(program).toBe("running-man-worker");
      expect(argv).toEqual(workerUrl ? ["pair", "--allow-insecure-loopback"] : ["pair"]);
      const refused = cli(h);
      expect(await main([...argv, offer.token], refused.io)).toBe(EXIT.refused);
      expect(refused.err.join("\n")).toBe(REFUSAL);
      const c = cli(h);
      expect(await main(argv, withCode(c.io, offer.token))).toBe(EXIT.ok);
      expect((await h.json(h.operator("GET", "/api/state"))).hosts).toHaveLength(1);
    }
  });

  test("a machine that is already paired is told so before any code is asked for", async () => {
    const h = createHarness();
    const c = cli(h);
    expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
    let read = 0;
    expect(await main(["pair"], { ...c.io, readCode: async () => (read++, "x") })).toBe(EXIT.refused);
    expect(c.err.at(-1)).toContain("is already paired");
    expect(read).toBe(0);
  });
});
