/** The worker's own run against the in-process server: what a machine measures reaches the record, once. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import type { ActivityView } from "../shared/activity";
import { createHarness, selectRepo, soleHost } from "../tests/support";
import { launchGate } from "../src/core/reconcile";
import type { ActivityReaders } from "./activity";
import { cli, pairingToken, withCode } from "./harness";
import { EXIT, main } from "./main";
import { FakeMac, until } from "./testing";

const data = (name: string) => readFileSync(join(import.meta.dir, "testdata", name), "utf8");
const GIB = 1024 ** 3;

/** A Mac as far as its activity goes: the documented `vm_stat`, and CPU counters a test moves. */
function readers() {
  const state = { busy: 1000, idle: 9000, asked: 0 };
  const made: ActivityReaders = {
    os: "darwin",
    readFile: async () => null,
    cpuTimes: () => Array.from({ length: 8 }, () => ({ user: state.busy, nice: 0, sys: 0, idle: state.idle, irq: 0 })),
    totalMemory: () => 16 * GIB,
    run: async () => (state.asked++, { exitCode: 0, stdout: data("darwin-vm_stat.txt"), stderr: "" }),
    statfs: async () => null,
  };
  return { state, made };
}

describe("run, with the machine's activity", () => {
  test("the first sample goes with a poll, the engine's own size with it, and nothing is sent twice", async () => {
    const h = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const c = cli(h, new FakeMac());
    const { made } = readers();
    c.io.activityReaders = () => made;
    await main(["pair"], withCode(c.io, await pairingToken(h)));
    const polls: Array<Record<string, any>> = [];
    const forward = c.io.fetch!;
    c.io.fetch = (url, init) => {
      if (new URL(url).pathname.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
      return forward(url, init);
    };
    const done = main(["run"], c.io);
    await until(() => launchGate(h.core, soleHost(h.db)!) === null);
    await until(() => polls.filter((poll) => poll.activity.samples.length === 0).length >= 2);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);

    // Every poll of this worker carries the block; the one sample it took at starting is in exactly one of them.
    expect(polls.every((poll) => poll.activity.v === 1 && poll.activity.intervalMs === 15_000)).toBe(true);
    const carrying = polls.filter((poll) => poll.activity.samples.length > 0);
    expect(carrying).toHaveLength(1);
    const used = (336810 - 4205 + 162417 + 287066) * 16384;
    expect(carrying[0]!.activity.samples).toEqual([{ agoMs: expect.any(Number), memUsedBytes: used, memTotalBytes: 16 * GIB }]);
    expect(polls.at(-1)!.activity).toMatchObject({ cores: 8, sources: { cpu: "os-cpus", memory: "vm_stat" }, engine: { cpus: 10, memoryBytes: 16 * GIB } });

    const view = (await h.json(h.operator("GET", "/api/activity"))) as ActivityView;
    expect(view.hosts[0]).toMatchObject({ reporting: "reported", facts: { cores: 8, memTotalBytes: 16 * GIB, diskTotalBytes: null, engine: { cpus: 10, memoryBytes: 16 * GIB } } });
    expect(view.hosts[0]!.series.mem.filter((value) => value !== null)).toEqual([Math.round((used / (16 * GIB)) * 1000) / 1000]);
    // No CPU share yet: one reading is not an interval. It is absent, not zero.
    expect(view.hosts[0]!.series.cpu.every((value) => value === null)).toBe(true);
  });

  test("a run with no way to measure sends no block: it is a worker that does not report", async () => {
    const h = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const c = cli(h, new FakeMac());
    await main(["pair"], withCode(c.io, await pairingToken(h)));
    const polls: Array<Record<string, unknown>> = [];
    const forward = c.io.fetch!;
    c.io.fetch = (url, init) => {
      if (new URL(url).pathname.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
      return forward(url, init);
    };
    const done = main(["run"], c.io);
    await until(() => launchGate(h.core, soleHost(h.db)!) === null);
    c.stop.abort();
    await done;
    expect(polls.length).toBeGreaterThan(0);
    expect(polls.some((poll) => "activity" in poll)).toBe(false);
  });
});

describe("the activity command", () => {
  test("prints what was measured, a second apart, and says what was not measured rather than a number", async () => {
    const h = createHarness();
    const c = cli(h, new FakeMac());
    const { state, made } = readers();
    c.io.activityReaders = () => made;
    // Between the two readings: 300 ticks of work and 700 idle on each of eight CPUs.
    c.io.sleep = async () => void ((state.busy += 300), (state.idle += 700));
    expect(await main(["activity"], c.io)).toBe(EXIT.ok);
    const text = c.output();
    expect(text).toContain("CPU: 30.0% of 8 logical CPUs busy over 1 s (os-cpus)");
    expect(text).toContain("Memory: 11.93 GiB in use of 16.00 GiB (74.6%) (vm_stat)");
    expect(text).toContain("Engine disk: not measured (the engine keeps its data inside its own Linux VM)");
    expect(text).toContain("Engine: 10 CPUs, 16.00 GiB (docker info)");
    expect(state.asked).toBe(2);
  });

  test("as JSON, with null for what could not be read; it needs no pairing and sends nothing", async () => {
    const h = createHarness();
    const c = cli(h, new FakeMac());
    const { made } = readers();
    c.io.activityReaders = () => ({ ...made, cpuTimes: () => [], run: async () => ({ exitCode: 127, stdout: "", stderr: "vm_stat: not found" }) });
    c.io.sleep = async () => {};
    let requests = 0;
    const forward = c.io.fetch!;
    c.io.fetch = (url, init) => (requests++, forward(url, init));
    expect(await main(["activity", "--json"], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(c.output().trim().split("\n").at(-1)!)).toEqual({
      os: "darwin",
      sources: { cpu: "os-cpus", memory: "vm_stat" },
      cores: null,
      cpu: null,
      memUsedBytes: null,
      memTotalBytes: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
      engine: { cpus: 10, memoryBytes: 16 * GIB, dataRoot: null },
    });
    expect(requests).toBe(0);
  });
});
