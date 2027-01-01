/**
 * What `check`, `status` and `resources` say beyond the verdict: which image was checked and whose it is,
 * runners with no CPU or memory limit, and what every kind of runner reserves together.
 */
import { describe, expect, test } from "bun:test";
import { createHarness, selectRepo, type Harness } from "../tests/support";
import { updateRunnerSettings } from "../src/db/settings";
import { LINUX_ARM64_SBX, MACOS_ARM64_TART } from "../shared/offerings";
import { DEFAULT_RUNNER_IMAGE } from "../shared/runner-image";
import { RUNNER_LIMIT_ABSENT } from "../shared/resources";
import type { ActivityReaders } from "./activity";
import { DEFAULT_CPUS, DEFAULT_MEMORY_MB, writeSbxConfig } from "./engine-config";
import { cli, pairingToken, withCode } from "./harness";
import { writeOfferingLimit } from "./limits";
import { createMacosKind } from "./macos-cli";
import { EXIT, main } from "./main";
import { FakeLinux, FakeMac } from "./testing";
import { fakeConfig, FakeTartMac, IMAGE, TART } from "./testing-tart";

const GIB = 1024 ** 3;
const CUSTOM = "registry.example/team/runner:7";
const ABSENT = (what: string) => new RegExp(`Per-runner limits: Runners have ${what}`);

async function paired(machine: FakeMac = new FakeMac()) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h, machine);
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  c.out.length = 0;
  return { h, c };
}

/** A machine of this size, as the worker's own readers would say it. */
const machineOf = (memoryBytes: number, cpus: number): ((os: "linux" | "darwin") => ActivityReaders) => (os) => ({
  os,
  readFile: async () => null,
  cpuTimes: () => Array.from({ length: cpus }, () => ({ user: 0, nice: 0, sys: 0, idle: 0, irq: 0 })),
  totalMemory: () => memoryBytes,
  run: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
  statfs: async () => null,
});

describe("check says which image it looked at", () => {
  test("paired, the server reachable: the server's image, not the default built into the worker", async () => {
    const { h, c } = await paired();
    updateRunnerSettings(h.core.db, { runnerImage: CUSTOM });
    c.mac.images[CUSTOM] = { local: "arm64", remote: ["arm64"] };
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe(`Image: the server's image: ${CUSTOM}`);
    // It is that image the engine was asked about, and no other.
    const inspected = c.mac.calls.map((call) => call.argv.join(" ")).filter((line) => line.startsWith("docker image inspect") || line.startsWith("docker manifest") || line.startsWith("docker pull"));
    expect(inspected.some((line) => line.includes(CUSTOM))).toBe(true);
    expect(inspected.filter((line) => line.includes(DEFAULT_RUNNER_IMAGE))).toEqual([]);
    c.out.length = 0;
    expect(await main(["check", "--json"], c.io)).toBe(EXIT.ok);
    const said = JSON.parse(c.out.join("\n"));
    expect(said.checkedImage).toEqual({ ref: CUSTOM, source: "server" });
    expect(said.image.ref).toBe(CUSTOM);
  });

  test("paired, the operator named no image: the server's release default, said as the server's", async () => {
    const { c } = await paired();
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe(`Image: the server's image: ${DEFAULT_RUNNER_IMAGE}`);
  });

  test("not paired: the built-in default, and it says that the server may use another", async () => {
    const c = cli(createHarness());
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe(`Image: this worker's built-in default: ${DEFAULT_RUNNER_IMAGE} (this host is not paired; the server may start runners from another)`);
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).checkedImage).toEqual({ ref: DEFAULT_RUNNER_IMAGE, source: "default", reason: "this host is not paired" });
  });

  test("paired, the server unreachable: the built-in default, and it says the server did not answer", async () => {
    const { h, c } = await paired();
    updateRunnerSettings(h.core.db, { runnerImage: CUSTOM });
    c.io.fetch = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe(`Image: this worker's built-in default: ${DEFAULT_RUNNER_IMAGE} (the server did not answer; the server may start runners from another)`);
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).checkedImage).toEqual({ ref: DEFAULT_RUNNER_IMAGE, source: "default", reason: "the server did not answer" });
  });

  test("a server from before it said: the built-in default, as such a worker always checked", async () => {
    const { c } = await paired();
    const forward = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      const answer = await forward(url, init);
      if (!url.endsWith("/hello")) return answer;
      const { runnerImage: _later, ...older } = (await answer.json()) as Record<string, unknown>;
      return Response.json(older);
    };
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe(`Image: this worker's built-in default: ${DEFAULT_RUNNER_IMAGE} (the server does not say which image it uses (it is older than this worker); the server may start runners from another)`);
  });

  test("--image always wins, and the server is not asked", async () => {
    const { h, c } = await paired();
    updateRunnerSettings(h.core.db, { runnerImage: CUSTOM });
    let asked = 0;
    const forward = c.io.fetch!;
    c.io.fetch = (url, init) => (asked++, forward(url, init));
    expect(await main(["check", "--image", DEFAULT_RUNNER_IMAGE], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe(`Image: ${DEFAULT_RUNNER_IMAGE} (given with --image)`);
    expect(asked).toBe(0);
    c.out.length = 0;
    await main(["check", "--image", DEFAULT_RUNNER_IMAGE, "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).checkedImage).toEqual({ ref: DEFAULT_RUNNER_IMAGE, source: "option" });
  });
});

describe("runners with no CPU or no memory limit", () => {
  const cases = [
    { set: [] as string[], missing: ["cpus", "memory"], what: "no CPU limit and no memory limit", command: "running-man-worker resources --cpus <n> --memory <size>" },
    { set: ["--memory", "2g"], missing: ["cpus"], what: "no CPU limit", command: "running-man-worker resources --cpus <n>" },
    { set: ["--cpus", "2"], missing: ["memory"], what: "no memory limit", command: "running-man-worker resources --memory <size>" },
  ];

  for (const { set, missing, what, command } of cases) {
    test(`${what}, two runners at once: check and status warn, with the command; check --json carries the code`, async () => {
      const c = cli(createHarness());
      if (set.length) expect(await main(["resources", ...set], c.io)).toBe(EXIT.ok);
      expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
      c.out.length = 0;
      // A warning, never a failed check.
      expect(await main(["check"], c.io)).toBe(EXIT.ok);
      const warned = c.out.filter((line) => line.startsWith("WARN  Per-runner limits:"));
      expect(warned).toHaveLength(1);
      expect(warned[0]).toMatch(ABSENT(`${what}: with up to 2 at once`));
      expect(warned[0]).toContain(`\`${command}\``);
      expect(c.out.filter((line) => line.startsWith("NOTE  Per-runner limits:"))).toEqual([]);
      c.out.length = 0;
      expect(await main(["check", "--json"], c.io)).toBe(EXIT.ok);
      expect(JSON.parse(c.out.join("\n")).limitsWarning).toEqual({ code: RUNNER_LIMIT_ABSENT, level: "warning", missing, message: expect.stringContaining(command) });
      c.out.length = 0;
      expect(await main(["status"], c.io)).toBe(EXIT.ok);
      const at = c.out.findIndex((line) => line.startsWith("Per runner:"));
      expect(c.out.slice(at + 1, at + 3).filter((line) => line.startsWith(`Warning: Runners have ${what}: with up to 2 at once`))).toHaveLength(1);
    });

    test(`${what}, one runner at a time: a note, not a warning, with the same code`, async () => {
      const c = cli(createHarness());
      if (set.length) expect(await main(["resources", ...set], c.io)).toBe(EXIT.ok);
      c.out.length = 0;
      expect(await main(["check"], c.io)).toBe(EXIT.ok);
      expect(c.out.filter((line) => line.startsWith("WARN  Per-runner limits:"))).toEqual([]);
      expect(c.out.filter((line) => line.startsWith("NOTE  Per-runner limits:"))).toHaveLength(1);
      c.out.length = 0;
      await main(["check", "--json"], c.io);
      expect(JSON.parse(c.out.join("\n")).limitsWarning).toMatchObject({ code: RUNNER_LIMIT_ABSENT, level: "note", missing });
      c.out.length = 0;
      expect(await main(["status"], c.io)).toBe(EXIT.ok);
      expect(c.out.filter((line) => line.startsWith("Warning: Runners have"))).toEqual([]);
      expect(c.out.filter((line) => line.startsWith(`Note: Runners have ${what}.`))).toHaveLength(1);
    });
  }

  test("both limits set: nothing is said, with one runner or with several", async () => {
    const c = cli(createHarness());
    expect(await main(["resources", "--cpus", "2", "--memory", "2g"], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "4"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.out.filter((line) => /Runners have no/.test(line))).toEqual([]);
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).limitsWarning).toBeNull();
  });
});

describe("what every kind reserves together", () => {
  test("one kind, on Linux: container runners within the host say nothing in check; above three quarters check warns, and still passes", async () => {
    const c = cli(createHarness(), new FakeLinux("x64"));
    c.io.activityReaders = machineOf(16 * GIB, 10);
    expect(await main(["resources", "--cpus", "2", "--memory", "4g"], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "3"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out.filter((line) => line.includes("Reserved together"))).toEqual([]);
    expect(await main(["limit", "4"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out.filter((line) => line.includes("Reserved together"))).toEqual([
      "WARN  Reserved together: At their maximums the kinds of runner on this host reserve 16 GiB of memory together (container runners 16 GiB), more than three quarters of the host's 16 GiB. Lower a maximum (`running-man-worker limit`) or what each is given.",
    ]);
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).reserved).toEqual({
      kinds: [{ method: "docker-container", max: 4, cpus: 2, memoryBytes: 4 * GIB, totalMemoryBytes: 16 * GIB }],
      hostCpus: 10,
      hostMemoryBytes: 16 * GIB,
      memoryBytes: 16 * GIB,
      warning: expect.stringContaining("more than three quarters"),
    });
  });

  test("two kinds, on a Mac: container runners and engine runners in one table, and check warns when the two together are too much", async () => {
    const c = cli(createHarness());
    c.io.activityReaders = machineOf(32 * GIB, 12);
    await writeSbxConfig(c.io.home, { sbxPath: "/opt/tools/bin/sbx", enabledAt: 1, cpus: DEFAULT_CPUS, memoryMb: DEFAULT_MEMORY_MB, runner: null, template: null, templateRunner: null, templateKit: null, templateImage: null, folder: "none", wildcards: "actions", allow: [], probeLan: false });
    await writeOfferingLimit(c.io.home, LINUX_ARM64_SBX, 3);
    expect(await main(["resources", "--cpus", "2", "--memory", "8g"], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out.slice(c.out.indexOf("") + 1)).toEqual([
      "Kind               Maximum  CPUs each  Memory each  Memory together",
      "container runners  2        2          8 GiB        16 GiB",
      "engine runners     3        2          4 GiB        12 GiB",
      "Total                       10 in all               28 GiB",
      "Host: 12 CPUs, 32 GiB",
      "Warning: At their maximums the kinds of runner on this host reserve 28 GiB of memory together (container runners 16 GiB, engine runners 12 GiB), more than three quarters of the host's 32 GiB. Lower a maximum (`running-man-worker limit`) or what each is given.",
    ]);
    c.out.length = 0;
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain("Reserved together: 28 GiB of the host's 32 GiB");
    expect(c.out.filter((line) => line.startsWith("Warning: At their maximums"))).toHaveLength(1);
    // Fewer engine runners: the same table, and nothing to warn of.
    await writeOfferingLimit(c.io.home, LINUX_ARM64_SBX, 1);
    c.out.length = 0;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain("Total                       6 in all                20 GiB");
    expect(c.out.filter((line) => line.startsWith("Warning:"))).toEqual([]);
  });

  test("three kinds: macOS guests are added from the image's configured memory, read through the one allowed call", async () => {
    const mac = new FakeTartMac();
    const c = cli(createHarness(), mac);
    c.io.kinds = [createMacosKind()];
    c.io.activityReaders = machineOf(48 * GIB, 12);
    await fakeConfig(mac, c.io.home);
    await writeSbxConfig(c.io.home, { sbxPath: "/opt/tools/bin/sbx", enabledAt: 1, cpus: DEFAULT_CPUS, memoryMb: DEFAULT_MEMORY_MB, runner: null, template: null, templateRunner: null, templateKit: null, templateImage: null, folder: "none", wildcards: "actions", allow: [], probeLan: false });
    await writeOfferingLimit(c.io.home, LINUX_ARM64_SBX, 2);
    await writeOfferingLimit(c.io.home, MACOS_ARM64_TART, 2);
    expect(await main(["resources", "--cpus", "2", "--memory", "8g"], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    const before = mac.tartCalls.length;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out.slice(c.out.indexOf("") + 1)).toEqual([
      "Kind               Maximum  CPUs each  Memory each  Memory together",
      "container runners  2        2          8 GiB        16 GiB",
      "engine runners     2        2          4 GiB        8 GiB",
      "macOS guests       2        4          8 GiB        16 GiB",
      "Total                       16 in all               40 GiB",
      "Host: 12 CPUs, 48 GiB",
      "Warning: At their maximums the kinds of runner on this host reserve 40 GiB of memory together (container runners 16 GiB, engine runners 8 GiB, macOS guests 16 GiB), more than three quarters of the host's 48 GiB. Lower a maximum (`running-man-worker limit`) or what each is given.",
    ]);
    // One read of the image's configuration, and nothing else of Tart's.
    expect(mac.tartCalls.slice(before).map((call) => call.argv.join(" "))).toEqual([`${TART} get ${IMAGE} --format json`]);
  });

  test("guests that are off (maximum 0) or not acknowledged add nothing, and no program of the owner's is run to size them", async () => {
    const mac = new FakeTartMac();
    const c = cli(createHarness(), mac);
    c.io.kinds = [createMacosKind()];
    c.io.activityReaders = machineOf(48 * GIB, 12);
    await fakeConfig(mac, c.io.home);
    const before = mac.tartCalls.length;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain("macOS guests       0        not set    not set      none");
    await fakeConfig(mac, c.io.home, { acknowledgedOwnUse: false });
    await writeOfferingLimit(c.io.home, MACOS_ARM64_TART, 2);
    c.out.length = 0;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out.filter((line) => line.startsWith("macOS guests"))).toEqual([]);
    expect(mac.tartCalls.slice(before).filter((call) => call.argv[0] === TART)).toEqual([]);
  });
});
