/** The same program on a Linux machine: paired, running, and serving under its own measured architecture. */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { createHarness, record, selectRepo, setCapacity, soleHost, view, type Harness } from "../tests/support";
import { launchGate } from "../src/core/reconcile";
import { listSecurityEvents } from "../src/db/events";
import { VERSION } from "../shared/version";
import { cli, pairingToken } from "./harness";
import { EXIT, main } from "./main";
import { loadState, statePath } from "./state";
import { FakeLinux, FakeMac, until } from "./testing";

async function paired(machine: FakeMac, args: string[] = []) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h, machine);
  expect(await main(["pair", await pairingToken(h), ...args], c.io)).toBe(EXIT.ok);
  return { h, c };
}

/** Paired and running its loop, until the server would start something on it. */
async function running(machine: FakeMac) {
  const { h, c } = await paired(machine);
  const polls: Array<Record<string, any>> = [];
  const checks: Array<Record<string, any>> = [];
  const forward = c.io.fetch!;
  c.io.fetch = (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
    if (path.endsWith("/checks")) checks.push(JSON.parse(String(init.body)));
    return forward(url, init);
  };
  const done = main(["run"], c.io);
  await until(() => {
    const host = soleHost(h.db)!;
    return (host.offeringsReportedAt !== null || !(machine instanceof FakeLinux)) && launchGate(h.core, host) === null;
  });
  return { h, c, polls, checks, finish: async () => (c.stop.abort(), done) };
}

describe.each(["x64", "arm64"] as Array<"x64" | "arm64">)("a Linux %s host", (arch) => {
  const spelling = arch === "x64" ? { label: "X64", platform: "linux/amd64", unameM: "x86_64" } : { label: "ARM64", platform: "linux/arm64", unameM: "aarch64" };
  const offering = `linux/${arch}/docker-container`;

  test("pairs with what it measured: Linux, its architecture, and the credential in a private file", async () => {
    const machine = new FakeLinux(arch);
    const { h, c } = await paired(machine);
    const state = (await loadState(c.io.home))!;
    expect(state).toMatchObject({ tokenStore: "file" });
    expect(state.token).toStartWith("rmh_");
    expect(statSync(statePath(c.io.home)).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(statePath(c.io.home))).mode & 0o777).toBe(0o700);
    expect(c.output()).toContain(statePath(c.io.home));
    expect(c.output()).not.toContain(state.token!);
    // Nothing of macOS was run, and the token reached no command line.
    expect(machine.calls.map((call) => call.argv[0]).filter((program) => ["sysctl", "ioreg", "sw_vers", "/usr/bin/security", "/bin/launchctl"].includes(program!))).toEqual([]);
    expect(machine.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain(state.token!);
    const [host] = (await view(h)).hosts;
    expect(host).toMatchObject({ id: state.hostId, name: "rack-01", os: "linux", hwArch: spelling.unameM, kind: "paired", worker: { version: VERSION, match: true } });
    // Nothing is offered until its worker has run and measured an engine.
    expect(host!.offerings).toEqual([]);
  });

  test("reports the one offering it measured, is checked for it, and its runner carries the five labels of that architecture", async () => {
    const machine = new FakeLinux(arch);
    const { h, polls, checks, finish } = await running(machine);
    const reported = polls.find((poll) => poll.offerings)!.offerings;
    expect(reported).toMatchObject([{ os: "linux", arch, method: "docker-container", evidence: { "uname -s": "Linux", "uname -m": spelling.unameM, "engine architecture": spelling.unameM } }]);
    expect(checks.at(-1)).toMatchObject({ offering, trigger: "requested" });
    const shown = await view(h);
    expect(shown.host!.offerings.map((o) => [o.offering, o.known, o.source, o.labels])).toEqual([
      [offering, true, "reported", ["self-hosted", "linux", spelling.label, "docker-container", "running-man-mac"]],
    ]);
    expect(shown.host!.architecture.value).toBe(spelling.unameM);

    expect((await setCapacity(h, { enabled: true })).status).toBe(200);
    await until(async () => (await h.reconciler.tick(), machine.containers.size === 1));
    const [registered] = h.github.jitCalls;
    expect(registered!.labels).toEqual(["self-hosted", "linux", spelling.label, "docker-container", "running-man-mac"]);
    const [runner] = (await view(h)).runners;
    expect(runner).toMatchObject({ offering, runnerOs: "linux", runnerArch: arch, executionMethod: "docker-container" });
    // The container is asked for by the platform of that offering, and by nothing else.
    const launch = machine.runnerRun!.argv;
    expect(launch[launch.indexOf("--platform") + 1]).toBe(spelling.platform);
    expect(machine.dockerCalls.filter((argv) => argv.includes("--platform")).map((argv) => argv[argv.indexOf("--platform") + 1])).toEqual(
      expect.arrayContaining([spelling.platform])
    );
    expect(machine.dockerCalls.flat()).not.toContain(arch === "x64" ? "linux/arm64" : "linux/amd64");
    expect((await record(h, runner!.id)).runner.labels).toEqual(registered!.labels);
    await finish();
  });

  test("status and check say what it offers; the service is the operator's own to manage", async () => {
    const machine = new FakeLinux(arch);
    const { c } = await paired(machine);
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain(`Ready: this host can run a native ${spelling.platform} runner.`);
    expect(c.output()).toContain(`Offers: ${offering}`);
    expect(c.output()).toContain(`PASS  Image is ${spelling.platform}`);
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Credential store: private file");
    expect(c.output()).toContain("Service: not managed by this worker on Linux");
    for (const action of ["install", "start", "stop", "status", "uninstall", "logs"]) {
      c.out.length = 0;
      expect(await main(["service", action], c.io)).toBe(EXIT.ok);
      expect(c.out.join("\n")).toContain("docs/linux-worker.md");
    }
    expect(machine.calls.filter((call) => call.argv[0] === "/bin/launchctl")).toEqual([]);
    expect(existsSync(join(c.io.home, "Library"))).toBe(false);
  });
});

describe("a Linux host, where it differs from a Mac", () => {
  test("there is no Keychain to ask for: the pairing is refused before the code is spent", async () => {
    const h = createHarness();
    const c = cli(h, new FakeLinux("x64"));
    expect(await main(["pair", await pairingToken(h), "--token-store", "keychain"], c.io)).toBe(EXIT.refused);
    expect(c.output()).toContain("There is no login Keychain on this host");
    expect(await loadState(c.io.home)).toBeNull();
    expect((await view(h)).hosts).toEqual([]);
    expect(h.db.query("SELECT used_at FROM pairing_codes").get()).toEqual({ used_at: null });
  });

  test("the state is kept under $XDG_CONFIG_HOME when that is set, and under ~/.config when it is not", async () => {
    const h = createHarness();
    const c = cli(h, new FakeLinux("x64"));
    const config = mkdtempSync(join(tmpdir(), "rm-xdg-"));
    c.io.env.XDG_CONFIG_HOME = config;
    expect(await main(["pair", await pairingToken(h)], c.io)).toBe(EXIT.ok);
    expect(existsSync(join(config, "running-man", "worker.json"))).toBe(true);
    expect(existsSync(join(c.io.home, ".config"))).toBe(false);
    expect(JSON.parse(readFileSync(join(config, "running-man", "worker.json"), "utf8")).tokenStore).toBe("file");
    // A relative value is ignored, as the specification says.
    c.io.env.XDG_CONFIG_HOME = "relative/path";
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Not paired.");
    // A Mac never looks at it.
    const mac = cli(h);
    mac.io.env.XDG_CONFIG_HOME = config;
    expect(await main(["status"], mac.io)).toBe(EXIT.ok);
    expect(mac.output()).toContain("Not paired.");
  });

  test("an x86 engine image on an ARM64 machine is not offered, and nothing is registered for it", async () => {
    const machine = new FakeLinux("arm64");
    machine.engine.Architecture = "x86_64";
    const { h, c } = await paired(machine);
    const done = main(["run"], c.io);
    await until(() => soleHost(h.db)!.offeringsReportedAt !== null);
    expect((await view(h)).host!.offerings).toEqual([]);
    expect(h.github.jitCalls).toEqual([]);
    expect(c.output()).toContain("This host offers: nothing.");
    c.stop.abort();
    await done;
  });

  test("a worker that claims an offering of another architecture than its machine is refused, recorded once, and given nothing to start", async () => {
    const { h, c } = await paired(new FakeLinux("x64"));
    const host = soleHost(h.db)!;
    const credential = (await loadState(c.io.home))!.token!;
    const poll = () =>
      h.worker("/poll", { workerVersion: VERSION, sessionId: "a-session-that-lies-0001", offerings: [{ os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} }] }, credential);
    expect((await poll()).status).toBe(200);
    expect((await poll()).status).toBe(200);
    expect(listSecurityEvents(h.db).filter((event) => event.kind === "offering_not_native")).toHaveLength(1);
    expect((await view(h)).hosts[0]!.offerings).toEqual([]);
    expect(h.db.query("SELECT COUNT(*) AS n FROM capacity WHERE host_id = ?").get(host.id)).toEqual({ n: 0 });
  });
});

describe("a Mac, since 0.6.0", () => {
  test("says what it offers in every poll once its engine has answered, and is checked for that offering", async () => {
    const machine = new FakeMac();
    const { h, polls, checks, finish } = await running(machine);
    await until(() => soleHost(h.db)!.offeringsReportedAt !== null && checks.length > 0);
    const first = polls.find((poll) => poll.offerings)!;
    expect(first.offerings).toMatchObject([{ os: "linux", arch: "arm64", method: "docker-container", evidence: { "uname -s": "Darwin", "uname -m": "arm64", "engine architecture": "aarch64" } }]);
    // Every later poll carries the complete set again.
    expect(polls.slice(polls.indexOf(first)).every((poll) => poll.offerings.length === 1)).toBe(true);
    expect(checks.every((check) => check.offering === "linux/arm64/docker-container")).toBe(true);
    const [host] = (await view(h)).hosts;
    expect(host).toMatchObject({ os: "darwin", offerings: [{ offering: "linux/arm64/docker-container", source: "reported", known: true }] });
    await finish();
  });

  test("an engine that stops answering withdraws nothing: the last measured set stands", async () => {
    const machine = new FakeMac();
    const { h, c, polls, finish } = await running(machine);
    await until(() => soleHost(h.db)!.offeringsReportedAt !== null);
    machine.failures.set("docker info", "Cannot connect to the Docker daemon");
    machine.elapse(31_000);
    const before = polls.length;
    await until(() => polls.length > before + 2);
    expect(polls.at(-1)!.offerings).toMatchObject([{ arch: "arm64" }]);
    expect((await view(h)).host!.offerings[0]).toMatchObject({ withdrawnAt: null });
    expect(c.output()).not.toContain("offers: nothing");
    await finish();
  });
});
