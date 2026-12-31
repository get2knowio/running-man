import { describe, expect, test } from "bun:test";
import { ACTIVITY_WINDOWS, bucketOf, MAX_SAMPLE_AGE_MS, MAX_SAMPLES, parseActivity, TIERS, WINDOWS } from "./activity";
import { parsePollRequest } from "./protocol";

const GIB = 1024 ** 3;
const sample = (agoMs: number, extra: object = { cpu: 0.25 }) => ({ agoMs, ...extra });
const block = (samples: unknown[], extra: object = {}) => ({ v: 1, intervalMs: 15_000, samples, ...extra });

describe("the activity block of a poll, as untrusted input", () => {
  test("a whole block is read: shares of the machine, oldest first", () => {
    const parsed = parseActivity(
      block(
        [
          sample(2_000, { cpu: 0.5, memUsedBytes: 4 * GIB, memTotalBytes: 16 * GIB, diskFreeBytes: 30 * GIB, diskTotalBytes: 120 * GIB }),
          sample(17_000, { cpu: 0.25 }),
        ],
        { cores: 8, engine: { cpus: 4, memoryBytes: 8 * GIB }, sources: { cpu: "proc-stat", memory: "meminfo", disk: "statfs" } }
      )
    );
    expect(parsed).toEqual({
      intervalMs: 15_000,
      cores: 8,
      engine: { cpus: 4, memoryBytes: 8 * GIB },
      sources: { cpu: "proc-stat", memory: "meminfo", disk: "statfs" },
      samples: [
        { agoMs: 17_000, cpu: 0.25, mem: null, disk: null },
        { agoMs: 2_000, cpu: 0.5, mem: { used: 0.25, totalBytes: 16 * GIB }, disk: { used: 0.75, totalBytes: 120 * GIB } },
      ],
    });
  });

  test("no block, another version, or something that is not a block: not reported", () => {
    for (const input of [undefined, null, "busy", 7, [], {}, { v: 1 }, { v: 1, samples: "none" }, block([], { v: 2 }), block([], { v: "1" })]) {
      expect(parseActivity(input)).toBeNull();
    }
    // A worker older than 0.9.0 sends none, and the rest of its poll is read as before.
    expect(parsePollRequest({ workerVersion: "0.8.2" }).activity).toBeNull();
    expect(parsePollRequest({ workerVersion: "0.9.0", activity: block([]) }).activity).toMatchObject({ samples: [] });
  });

  test("a number that is not a share of the machine is left out, never pulled into range", () => {
    const one = (extra: object) => parseActivity(block([sample(0, { memUsedBytes: GIB, memTotalBytes: 2 * GIB, ...extra })]))!.samples[0]!;
    // A percentage, a negative, nothing, or not a number.
    for (const cpu of [37, 1.5, -0.2, Number.NaN, Number.POSITIVE_INFINITY, "0.5", null, {}]) expect(one({ cpu }).cpu).toBeNull();
    // A rounding error at either end is a share.
    expect(one({ cpu: 1.0004 }).cpu).toBe(1);
    expect(one({ cpu: -0.0004 }).cpu).toBe(0);
    expect(one({ cpu: 0 }).cpu).toBe(0);
  });

  test("memory and disk need a part no larger than its whole", () => {
    const one = (extra: object) => parseActivity(block([sample(0, { cpu: 0.1, ...extra })]))!.samples[0]!;
    expect(one({ memUsedBytes: 3 * GIB, memTotalBytes: 2 * GIB }).mem).toBeNull();
    expect(one({ memUsedBytes: GIB }).mem).toBeNull();
    expect(one({ memUsedBytes: GIB, memTotalBytes: 0 }).mem).toBeNull();
    expect(one({ memUsedBytes: -1, memTotalBytes: GIB }).mem).toBeNull();
    expect(one({ memUsedBytes: GIB, memTotalBytes: 2 ** 60 }).mem).toBeNull();
    expect(one({ memUsedBytes: 0, memTotalBytes: GIB }).mem).toEqual({ used: 0, totalBytes: GIB });
    expect(one({ diskFreeBytes: 3 * GIB, diskTotalBytes: 2 * GIB }).disk).toBeNull();
    expect(one({ diskFreeBytes: GIB, diskTotalBytes: "many" }).disk).toBeNull();
    expect(one({ diskFreeBytes: 0, diskTotalBytes: GIB }).disk).toEqual({ used: 1, totalBytes: GIB });
  });

  test("the machine's own volume is read where it is sent and makes sense, and is absent otherwise: a worker that does not send it changes nothing", () => {
    const one = (extra: object) => parseActivity(block([sample(0, { cpu: 0.1, ...extra })]))!.samples[0]!;
    expect(one({ machineDiskFreeBytes: 6 * GIB, machineDiskTotalBytes: 460 * GIB }).machineDisk).toEqual({ freeBytes: 6 * GIB, totalBytes: 460 * GIB });
    // Not sent: the sample is exactly what it was before the field existed.
    expect(one({})).toEqual({ agoMs: 0, cpu: 0.1, mem: null, disk: null });
    for (const bad of [{ machineDiskFreeBytes: 3 * GIB, machineDiskTotalBytes: 2 * GIB }, { machineDiskFreeBytes: GIB }, { machineDiskFreeBytes: "6", machineDiskTotalBytes: GIB }, { machineDiskFreeBytes: -1, machineDiskTotalBytes: GIB }, { machineDiskFreeBytes: 0, machineDiskTotalBytes: 0 }]) {
      expect(one(bad)).toEqual({ agoMs: 0, cpu: 0.1, mem: null, disk: null });
    }
    // It says nothing of the engine's disk, and the engine's says nothing of it.
    expect(one({ machineDiskFreeBytes: GIB, machineDiskTotalBytes: 2 * GIB }).disk).toBeNull();
    // A sample that measured nothing else is still one.
    expect(parseActivity(block([sample(0, { machineDiskFreeBytes: GIB, machineDiskTotalBytes: 2 * GIB })]))!.samples).toHaveLength(1);
  });

  test("a sample that says nothing, is too old, or has no age is dropped by itself", () => {
    const parsed = parseActivity(
      block([sample(1_000), sample(5_000, {}), sample(MAX_SAMPLE_AGE_MS + 1), sample(-5), { cpu: 0.5 }, "sample", null, sample(9_000, { cpu: 99 }), sample(MAX_SAMPLE_AGE_MS)])
    )!;
    expect(parsed.samples.map((entry) => entry.agoMs)).toEqual([MAX_SAMPLE_AGE_MS, 1_000]);
  });

  test("of more samples than a poll may carry, the newest are kept", () => {
    const many = Array.from({ length: MAX_SAMPLES + 10 }, (_, i) => sample(i * 1_000));
    const parsed = parseActivity(block(many))!;
    expect(parsed.samples).toHaveLength(MAX_SAMPLES);
    expect(parsed.samples.at(-1)!.agoMs).toBe(0);
    expect(parsed.samples[0]!.agoMs).toBe((MAX_SAMPLES - 1) * 1_000);
    // A worker lists the oldest first. Of a list longer than is looked at, it is the end — the newest — that is read.
    const length = MAX_SAMPLES * 4 + 72;
    const long = Array.from({ length }, (_, i) => sample((length - 1 - i) * 100));
    const newest = parseActivity(block(long))!.samples;
    expect([newest[0]!.agoMs, newest.at(-1)!.agoMs]).toEqual([(MAX_SAMPLES - 1) * 100, 0]);
    // However many are sent, no more than a bounded number are even looked at.
    expect(parseActivity(block(Array.from({ length: 5_000 }, () => sample(1_000))))!.samples).toHaveLength(MAX_SAMPLES);
  });

  test("what it says of the machine is bounded too", () => {
    const parsed = parseActivity(block([], { cores: 1e9, intervalMs: 1, engine: { cpus: -2, memoryBytes: 0 }, sources: { cpu: "<script>", memory: "x".repeat(40), disk: 5 } }))!;
    expect(parsed).toEqual({ intervalMs: 15_000, cores: null, engine: { cpus: null, memoryBytes: null }, sources: { cpu: null, memory: null, disk: null }, samples: [] });
    expect(parseActivity(block([], { engine: "docker", sources: [] }))).toMatchObject({ engine: { cpus: null, memoryBytes: null } });
  });
});

describe("what is kept", () => {
  test("three resolutions, each window read from one, each a few hundred points", () => {
    expect(ACTIVITY_WINDOWS.map((window) => [window, WINDOWS[window].spanMs / WINDOWS[window].tier.bucketMs])).toEqual([
      ["1h", 240],
      ["24h", 288],
      ["7d", 336],
    ]);
    // Every resolution keeps at least its window, and each point of a coarser one is a whole number of finer ones.
    for (const window of ACTIVITY_WINDOWS) expect(WINDOWS[window].tier.keepMs).toBeGreaterThan(WINDOWS[window].spanMs);
    expect(TIERS[1]!.bucketMs % TIERS[0]!.bucketMs).toBe(0);
    expect(TIERS[2]!.bucketMs % TIERS[1]!.bucketMs).toBe(0);
    // The most rows one host can ever hold.
    expect(TIERS.reduce((sum, tier) => sum + Math.ceil(tier.keepMs / tier.bucketMs) + 1, 0)).toBe(941);
  });

  test("a moment belongs to the point that begins at or before it", () => {
    expect(bucketOf(15_000, 15_000)).toBe(15_000);
    expect(bucketOf(29_999, 15_000)).toBe(15_000);
    expect(bucketOf(30_000, 15_000)).toBe(30_000);
  });
});
