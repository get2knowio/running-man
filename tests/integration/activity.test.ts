/**
 * What the fleet is doing over time (specs/012-activity-graphs): the real server over an in-memory database, a fake
 * GitHub and a manual clock, with stand-in workers that report what a machine measured of itself.
 */
import { describe, expect, test } from "bun:test";
import type { ActivityView } from "../../shared/activity";
import type { Snapshot } from "../../shared/snapshot";
import { parseActivity, TIERS } from "../../shared/activity";
import { placeSample, recordActivityReport, recordFleetState, waitingJobs, waitingNow } from "../../src/core/activity";
import { addFleetState, addHostState } from "../../src/db/activity";
import { upsertJob, type ListedJob } from "../../src/db/jobs";
import { ACME, ALICE, JOB_LABELS, serve, severalAccounts } from "../targets-support";
import { bringUp, capacityPath, claim, createHarness, enable, pairHost, pairHosts, pollMac, report, revokePath, selectRepo, setCapacity, standInOf, type Harness } from "../support";
import { LINUX_ARM64, registerOfferingForTest } from "../../shared/offerings";

const GIB = 1024 ** 3;
const STEP = 15_000;
const block = (samples: object[], extra: object = {}) => ({
  v: 1,
  intervalMs: STEP,
  cores: 8,
  sources: { cpu: "proc-stat", memory: "meminfo" },
  samples,
  ...extra,
});
const mem = (share: number) => ({ memUsedBytes: share * 16 * GIB, memTotalBytes: 16 * GIB });

async function fleet(kinds: Parameters<typeof pairHosts>[1] = ["mac", "linux-x64"]) {
  const h = createHarness();
  // On a point's edge, so that what a test says about points is exact.
  h.clock.time = Math.ceil(h.clock.time / (30 * 60_000)) * 30 * 60_000;
  await selectRepo(h);
  const hosts = await pairHosts(h, kinds);
  return { h, hosts };
}

const activity = async (h: Harness, query = "window=1h"): Promise<ActivityView> => (await h.json(h.operator("GET", `/api/activity?${query}`))) as ActivityView;
const host = (view: ActivityView, id: string) => view.hosts.find((entry) => entry.id === id)!;
const recorded = (series: Array<number | null>) => series.filter((value) => value !== null);
const rows = (h: Harness, where = "1=1") => h.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM activity_points WHERE ${where}`).get()!.n;

describe("what a host measured of itself", () => {
  test("is shown at the moment it was taken by the server's clock, and a host on an older worker shows as not reported, never as zero", async () => {
    const { h, hosts } = await fleet();
    const [mac, linux] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    h.clock.advance(60_000);
    await pollMac(h, linux.token, 1, [], {
      activity: block([
        { agoMs: 34_000, cpu: 0.2, ...mem(0.5) },
        { agoMs: 19_000, cpu: 0.6, ...mem(0.5), diskFreeBytes: 25 * GIB, diskTotalBytes: 100 * GIB },
        { agoMs: 4_000, cpu: 0.9, ...mem(0.75) },
      ], { engine: { cpus: 8, memoryBytes: 16 * GIB } }),
    });
    await pollMac(h, mac.token, 2);
    const view = await activity(h);
    expect(view).toMatchObject({ window: "1h", stepMs: STEP, points: 240, minWorker: "0.9.0" });
    expect(view.from + view.points * view.stepMs).toBe(h.clock.time + STEP);

    const reporting = host(view, linux.hostId);
    expect(reporting.reporting).toBe("reported");
    expect(reporting.facts).toEqual({
      reportedAt: h.clock.time,
      cores: 8,
      memTotalBytes: 16 * GIB,
      diskTotalBytes: 100 * GIB,
      engine: { cpus: 8, memoryBytes: 16 * GIB },
      sources: { cpu: "proc-stat", memory: "meminfo", disk: null },
      // The engine's free space as its newest sample that measured it said (additive, held in memory).
      space: { engine: { freeBytes: 25 * GIB, totalBytes: 100 * GIB }, machine: null, low: false, at: h.clock.time },
    });
    // The last point is the one now is in; the three samples are in the three before it.
    expect(reporting.series.cpu.slice(-4)).toEqual([0.2, 0.6, 0.9, null]);
    expect(reporting.series.mem.slice(-4)).toEqual([0.5, 0.5, 0.75, null]);
    expect(reporting.series.disk.slice(-4)).toEqual([null, 0.75, null, null]);
    expect(recorded(reporting.series.cpu)).toHaveLength(3);

    const older = host(view, mac.hostId);
    expect(older).toMatchObject({ reporting: "not_reported", facts: null, inContact: true, workerVersion: "0.6.0" });
    for (const name of ["cpu", "cpuPeak", "mem", "memPeak", "disk"] as const) expect(recorded(older.series[name])).toEqual([]);
  });

  test("one sample a point is one measurement in every point, however long each poll was on the wire: none doubled, none left empty", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token, hostId } = hosts[0]!;
    const edge = h.clock.time;
    // The host samples every 15 s, ten milliseconds before a point's edge by the server's clock. Each sample leaves a
    // second later with its age, and the server places it at arrival less that age: so by as much later as the poll
    // took to arrive, which is never twice the same and now and then seconds.
    const wire = [4, 180, 35, 2_600, 12, 90, 6, 3_900, 25, 400, 8, 60, 1_700, 5, 220, 15, 7, 3_100, 45, 9];
    for (const [k, took] of wire.entries()) {
      h.clock.time = edge + k * STEP + (STEP - 10) + 1_000 + took;
      await pollMac(h, token, 1, [], { activity: block([{ agoMs: 1_000, cpu: (k + 1) / 100, ...mem(0.5) }]) });
    }
    h.clock.time = edge + wire.length * STEP + 5_000;
    const series = host(await activity(h), hostId).series;
    // Twenty samples, twenty points in a row, each with its own value: not the average of two beside an empty one.
    const first = series.cpu.findIndex((value) => value !== null);
    expect(series.cpu.slice(first, first + wire.length)).toEqual(wire.map((_, k) => (k + 1) / 100));
    expect(recorded(series.cpu)).toHaveLength(wire.length);
    expect(recorded(series.mem)).toHaveLength(wire.length);
    expect(h.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM activity_points WHERE tier = 0 AND host_id = ? AND cpu_n > 1").get(hostId)!.n).toBe(0);
    // The coarser points hold the same twenty.
    expect(h.db.query<{ n: number }, [string]>("SELECT SUM(cpu_n) AS n FROM activity_points WHERE tier = 1 AND host_id = ?").get(hostId)!.n).toBe(wire.length);
  });

  test("a sample is never placed more than half a point from when it was taken, nor in a point that has not begun, and a missed sample leaves its point empty", () => {
    const edge = 1_700_000_010_000 - (1_700_000_010_000 % STEP);
    const inside = (at: number, point: number) => at >= point - STEP / 2 && at < point + STEP * 1.5;
    // A worker whose interval is a little long, then one whose interval is a little short: the record follows the time.
    for (const every of [15_300, 14_700]) {
      let before: { at: number; point: number } | null = null;
      const points: number[] = [];
      for (let k = 0; k < 400; k++) {
        const at = edge + 20 + k * every;
        const point = placeSample(at, before, at + 2_000);
        expect(point % STEP).toBe(0);
        expect(inside(at, point)).toBe(true);
        if (before) expect(point).toBeGreaterThanOrEqual(before.point);
        points.push(point);
        before = { at, point };
      }
      // 400 samples over 400 × `every`: as many points apart as that time is, to within one.
      expect(Math.abs((points.at(-1)! - points[0]!) / STEP - (399 * every) / STEP)).toBeLessThanOrEqual(1);
    }
    // Two intervals after the last one: the point between is left empty, not filled by moving this one back.
    expect(placeSample(edge + 2 * STEP + 3, { at: edge + 5, point: edge }, edge + 3 * STEP)).toBe(edge + 2 * STEP);
    // Taken just before an edge, an interval after one placed just after an edge: it follows it, though the edge is not yet passed.
    expect(placeSample(edge + 2 * STEP - 40, { at: edge + STEP + 30, point: edge + STEP }, edge + 2 * STEP + 500)).toBe(edge + 2 * STEP);
    // But never into a point that has not begun by the server's clock: such a point is pruned as written ahead of now.
    expect(placeSample(edge + 2 * STEP - 40, { at: edge + STEP + 30, point: edge + STEP }, edge + 2 * STEP - 1)).toBe(edge + STEP);
    // What is known of the last sample is not believed when it does not hold together (rows pruned, a clock set back).
    expect(placeSample(edge + 10 * STEP + 14_000, { at: edge + 9 * STEP + 14_000, point: edge + 3 * STEP }, edge + 11 * STEP)).toBe(edge + 10 * STEP);
    expect(placeSample(edge + 7, null, edge + STEP)).toBe(edge);
  });

  test("a report sent twice counts once, and nothing is written at or before what is already recorded", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token, hostId } = hosts[0]!;
    h.clock.advance(60_000);
    const report = block([{ agoMs: 20_000, cpu: 0.4 }, { agoMs: 5_000, cpu: 0.8 }]);
    await pollMac(h, token, 1, [], { activity: report });
    // The answer was lost: the worker sends the same samples again two seconds later, each two seconds older.
    h.clock.advance(2_000);
    await pollMac(h, token, 1, [], { activity: block([{ agoMs: 22_000, cpu: 0.4 }, { agoMs: 7_000, cpu: 0.8 }]) });
    expect(h.db.query<{ n: number }, [string]>("SELECT SUM(cpu_n) AS n FROM activity_points WHERE tier = 0 AND host_id = ?").get(hostId)!.n).toBe(2);
    // A host cannot rewrite the past either: a sample said to be older than its newest is not taken.
    await pollMac(h, token, 1, [], { activity: block([{ agoMs: 10 * 60_000, cpu: 1 }]) });
    expect(recorded(host(await activity(h), hostId).series.cpu)).toEqual([0.4, 0.8]);
    // The next real sample is.
    h.clock.advance(13_000);
    await pollMac(h, token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.1 }]) });
    expect(recorded(host(await activity(h), hostId).series.cpu)).toEqual([0.4, 0.8, 0.1]);
  });

  test("a record that cannot be written costs the samples, never the poll: the worker still gets its command, and the failure is logged without the report", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token, hostId } = hosts[0]!;
    await enable(h, token, 1, 1, hostId);
    h.db.run("DROP TABLE activity_points");
    h.clock.advance(STEP);
    const res = await h.worker("/poll", { workerVersion: "0.9.0", sessionId: "s-1", maxRunners: 1, inventoryOk: true, running: [], waitMs: 0, activity: block([{ agoMs: 1_000, cpu: 0.4321, ...mem(0.5) }]) }, token);
    expect(res.status).toBe(200);
    // And through the stand-in worker, which does what a worker does: the command the poll was made for arrives.
    const command = await pollMac(h, token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.4321, ...mem(0.5) }]) });
    expect(command.command).toBe("start");
    const failures = h.logs.filter((line) => line.includes("activity_record_failed"));
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.some((line) => line.includes("0.4321") || line.includes("samples"))).toBe(false);
  });

  test("a newest sample placed by a clock that ran ahead is no bound once the clock is right again, and what was written ahead of now is not served when its time comes", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token, hostId } = hosts[0]!;
    h.clock.advance(60_000);
    const right = h.clock.time;
    // The server's clock runs three days ahead for one poll and one pass, then is corrected.
    h.clock.time = right + 3 * 24 * 60 * 60_000;
    await pollMac(h, token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.9, ...mem(0.9) }]) });
    await h.reconciler.tick();
    h.clock.time = right;
    for (let i = 0; i < 3; i++) {
      h.clock.advance(STEP);
      await pollMac(h, token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.2, ...mem(0.5) }]) });
      await h.reconciler.tick();
    }
    expect(recorded(host(await activity(h), hostId).series.cpu)).toEqual([0.2, 0.2, 0.2]);
    // Nothing is left ahead of now in any resolution, for the host or the pool.
    for (const table of ["activity_points", "activity_fleet"]) {
      expect(h.db.query<{ n: number }, [number]>(`SELECT COUNT(*) AS n FROM ${table} WHERE at > ?`).get(h.clock.time)!.n).toBe(0);
    }
    // Three days on, the week's view holds what happened, not the 90 % of a time that had not come.
    h.clock.time = right + 3 * 24 * 60 * 60_000;
    const week = host(await activity(h, "window=7d"), hostId);
    expect(recorded(week.series.cpuPeak)).toEqual([0.2]);
  });

  test("garbage is refused quietly: the poll is answered, nothing is recorded, and nothing is said of another host", async () => {
    const { h, hosts } = await fleet(["linux-x64", "linux-x64"]);
    const [a, b] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    h.clock.advance(60_000);
    for (const bad of [
      "everything is fine",
      { v: 2, samples: [{ agoMs: 0, cpu: 0.5 }] },
      block([{ agoMs: 0, cpu: 37 }, { agoMs: -1, cpu: 0.5 }, { agoMs: 0, memUsedBytes: 9, memTotalBytes: 3 }]),
      block([{ agoMs: 0, cpu: 0.5, hostId: b.hostId }], { hostId: b.hostId }),
    ]) {
      expect((await pollMac(h, a.token, 1, [], { activity: bad })).command).toBe("none");
    }
    const view = await activity(h);
    // The last of them was a real sample, of the host whose credential sent it; the other host has none.
    expect(recorded(host(view, a.hostId).series.cpu)).toEqual([0.5]);
    expect(host(view, b.hostId)).toMatchObject({ reporting: "not_reported", facts: null });
    expect(recorded(host(view, b.hostId).series.cpu)).toEqual([]);
  });

  test("it wakes nobody: no snapshot is pushed for a sample, and no held poll is ended", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token } = hosts[0]!;
    await pollMac(h, token, 1);
    let published = 0;
    h.core.bus.subscribe(() => published++);
    h.clock.advance(STEP);
    await pollMac(h, token, 1, [], { activity: block([{ agoMs: 1_000, cpu: 0.5, ...mem(0.5) }]) });
    expect(published).toBe(0);
  });
});

describe("free space, and a host that is low on it", () => {
  const facts = async (h: Harness, id: string) => host(await activity(h), id).facts!;
  const look = async (h: Harness) => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).landscape!.attention.filter((entry) => entry.kind === "host");

  test("the newest free space of each volume a host measured is kept; under ten gibibytes it is marked and listed as needing a look; what was not measured is never low", async () => {
    const { h, hosts } = await fleet();
    const [mac, linux] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    h.clock.advance(60_000);
    // A worker that sends no such field (every worker before this one): nothing is said of space, and nothing is listed.
    await pollMac(h, mac.token, 2, [], { activity: block([{ agoMs: 4_000, cpu: 0.2, ...mem(0.5) }]) });
    await pollMac(h, linux.token, 1, [], { activity: block([{ agoMs: 4_000, cpu: 0.2, ...mem(0.5), diskFreeBytes: 40 * GIB, diskTotalBytes: 100 * GIB }]) });
    expect(await facts(h, mac.hostId)).not.toHaveProperty("space");
    expect(await facts(h, linux.hostId)).toMatchObject({ space: { engine: { freeBytes: 40 * GIB, totalBytes: 100 * GIB }, machine: null, low: false } });
    expect(await look(h)).toEqual([]);

    // The Mac's own disk runs low; the Linux host's engine volume does too.
    h.clock.advance(60_000);
    await pollMac(h, mac.token, 2, [], { activity: block([{ agoMs: 19_000, cpu: 0.2, machineDiskFreeBytes: 30 * GIB, machineDiskTotalBytes: 460 * GIB }, { agoMs: 4_000, cpu: 0.2, machineDiskFreeBytes: 6.5 * GIB, machineDiskTotalBytes: 460 * GIB }]) });
    await pollMac(h, linux.token, 1, [], { activity: block([{ agoMs: 4_000, cpu: 0.2, diskFreeBytes: 9 * GIB, diskTotalBytes: 100 * GIB }]) });
    expect(await facts(h, mac.hostId)).toMatchObject({ space: { engine: null, machine: { freeBytes: 6.5 * GIB, totalBytes: 460 * GIB }, low: true, at: h.clock.time } });
    expect((await facts(h, linux.hostId)).space).toMatchObject({ low: true });
    expect((await look(h)).map((entry) => [entry.ref, entry.line])).toEqual([
      [mac.hostId, "low on space: 6 GiB free on its own disk"],
      [linux.hostId, "low on space: 9 GiB free where the engine keeps its data"],
    ]);

    // A report that measured no volume leaves what is held; one with room again takes the mark away.
    h.clock.advance(60_000);
    await pollMac(h, mac.token, 2, [], { activity: block([{ agoMs: 4_000, cpu: 0.3 }]) });
    expect((await facts(h, mac.hostId)).space).toMatchObject({ low: true });
    await pollMac(h, linux.token, 1, [], { activity: block([{ agoMs: 4_000, cpu: 0.2, diskFreeBytes: 10 * GIB, diskTotalBytes: 100 * GIB }]) });
    expect((await facts(h, linux.hostId)).space).toMatchObject({ low: false });
    expect((await look(h)).map((entry) => entry.ref)).toEqual([mac.hostId]);
    // Nothing is stored for it: no row and no column, and what the charts are read from is as it was.
    expect(h.db.query("SELECT name FROM pragma_table_info('host_activity')").all().map((row: any) => row.name)).not.toContain("machine_disk_free_bytes");
  });
});

describe("the server's own record", () => {
  test("jobs waiting are those of every served repository of every account, not of the first one: the panel is about the whole pool", async () => {
    const { h } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 22 }, { installationId: ALICE, repoId: 31 }])).status).toBe(200);
    await pairHosts(h, ["linux-arm64"]);
    // A pass looks at each served repository's jobs.
    await h.reconciler.tick();
    h.clock.advance(STEP);
    await h.reconciler.tick();
    expect(waitingJobs(h.core)).toBe(0);
    const job = (id: number): ListedJob => ({
      id, runId: 900 + id, runAttempt: 1, workflowName: "ci", htmlUrl: null, labels: JOB_LABELS, status: "queued", conclusion: null,
      createdAt: h.clock.time, startedAt: null, completedAt: null, runnerId: null, runnerName: null, runnerGroupName: null,
    });
    // One in the primary repository, two in the organization's, one in the person's.
    for (const [repoId, id] of [[1, 1], [21, 2], [22, 3], [31, 4]] as const) upsertJob(h.db, repoId, job(id), h.clock.time, () => ({ askedFor: "own", routed: null }), null);
    expect(waitingJobs(h.core)).toBe(4);
    // The next point holds them (the one before was recorded with none waiting).
    h.clock.advance(STEP);
    recordFleetState(h.core);
    const view = await activity(h);
    expect(view.fleet.waiting.at(-1)).toBe(4);
    // And the answer names no repository, the first included.
    expect(/octo|acme|alice|private-repo|dotfiles/.test(JSON.stringify(view))).toBe(false);
    // One repository not looked at lately is left out, and the count says it is a lower bound: never a count that
    // leaves it out silently, and never "not known" while the others are known.
    h.core.targets.observers.get(31)!.observedAt = h.clock.time - 11 * 60_000;
    expect(waitingNow(h.core)).toEqual({ jobs: 3, atLeast: true });
    expect((await activity(h)).waitingAtLeast).toBe(true);
    // None looked at lately: there is nothing to count from.
    h.clock.advance(11 * 60_000);
    expect(waitingJobs(h.core)).toBeNull();
  });

  test("the most runners busy at once over the fleet is kept as such: two hosts busy one after the other is one at once, not the sum of their peaks", async () => {
    const { h, hosts } = await fleet(["mac", "linux-x64"]);
    const [a, b] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    const state = (hostId: string, busy: number) => ({ hostId, inContact: true, slots: 1, busy, idle: 1 - busy, starting: 0 });
    const now = h.clock.now();
    // Two ticks of one five-minute point: first one host busy, then the other.
    for (const [at, first, second] of [[now, 1, 0], [now + STEP, 0, 1]] as const) {
      addHostState(h.db, state(a.hostId, first), at);
      addHostState(h.db, state(b.hostId, second), at);
      addFleetState(h.db, null, first + second, at);
    }
    h.clock.advance(STEP);
    const day = await activity(h, "window=24h");
    expect([host(day, a.hostId).series.busyPeak.at(-1), host(day, b.hostId).series.busyPeak.at(-1)]).toEqual([1, 1]);
    expect(day.fleet.busyPeak.at(-1)).toBe(1);
    // In the hour's view each is its own point.
    expect(recorded((await activity(h)).fleet.busyPeak)).toEqual([1, 1]);
  });

  test("each point holds how many runners a host had busy, idle and starting, of how many slots, and whether it was in contact", async () => {
    const { h, hosts } = await fleet(["mac", "linux-x64"]);
    const [mac, linux] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    await enable(h, mac.token, 2, 2, mac.hostId);
    const [first] = await bringUp(h, mac.token, 2);
    h.github.takeJob(first!.name);
    await h.reconciler.tick();
    h.clock.advance(STEP);
    await pollMac(h, mac.token, 2, [first!.id]);
    await pollMac(h, linux.token, 1);
    await h.reconciler.tick();
    let view = await activity(h);
    const at = (series: Array<number | null>) => series.at(-1);
    // Slots are what a host is asked to keep: two of the Mac, none of the Linux host, which has not been enabled.
    expect([at(host(view, mac.hostId).series.slots), at(host(view, linux.hostId).series.slots)]).toEqual([2, 0]);
    expect(at(host(view, mac.hostId).series.busy)).toBe(1);
    expect(at(host(view, mac.hostId).series.busyPeak)).toBe(1);
    expect(at(host(view, mac.hostId).series.contact)).toBe(1);
    expect(at(host(view, linux.hostId).series.busy)).toBe(0);
    // The fleet is the sum of its hosts.
    expect([at(view.fleet.slots), at(view.fleet.busy), at(view.fleet.busyPeak)]).toEqual([2, 1, 1]);
    expect(at(view.fleet.idle)! + at(view.fleet.starting)!).toBe(at(host(view, mac.hostId).series.idle)! + at(host(view, mac.hostId).series.starting)!);

    // The Linux host goes quiet: it is out of contact, which is not the same as idle or as zero load.
    for (let i = 0; i < 8; i++) {
      h.clock.advance(STEP);
      await pollMac(h, mac.token, 2, [first!.id]);
      await h.reconciler.tick();
    }
    view = await activity(h);
    expect(host(view, linux.hostId).inContact).toBe(false);
    expect(at(host(view, linux.hostId).series.contact)).toBe(0);
    expect(at(host(view, mac.hostId).series.contact)).toBe(1);
    expect(at(host(view, linux.hostId).series.cpu)).toBeNull();
  });

  test("slots are what the hosts in contact are asked to keep: flat while a runner is replaced, a step when a host goes quiet, is given fewer, or is drained", async () => {
    const { h, hosts } = await fleet(["mac", "linux-x64"]);
    const [mac, linux] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    await enable(h, mac.token, 2, 2, mac.hostId);
    await enable(h, linux.token, 1, 1, linux.hostId);
    const up = await bringUp(h, mac.token, 2);
    const [only] = await bringUp(h, linux.token, 1);
    const seen: Array<{ slots: number; runners: number }> = [];
    const step = async (macRunning: string[], linuxPolls = true) => {
      h.clock.advance(STEP);
      await pollMac(h, mac.token, 2, macRunning);
      if (linuxPolls) await pollMac(h, linux.token, 1, [only!.id]);
      await h.reconciler.tick();
      const view = await activity(h);
      const last = (series: Array<number | null>) => series.at(-1)!;
      seen.push({ slots: last(view.fleet.slots), runners: last(view.fleet.busy) + last(view.fleet.idle) + last(view.fleet.starting) });
      return view;
    };
    await step(up.map((runner) => runner.id));
    expect(seen.at(-1)).toEqual({ slots: 3, runners: 3 });
    // One of the Mac's runners takes a job and ends; its container is gone. Until its replacement is counted the Mac
    // has a runner fewer — and as many slots as before.
    h.github.takeJob(up[0]!.name);
    await step(up.map((runner) => runner.id));
    h.github.completeJob(up[0]!.name);
    await report(h, mac.token, up[0]!.id, { type: "container_exited", exitCode: 0 });
    for (let i = 0; i < 4; i++) await step([up[1]!.id]);
    expect(Math.min(...seen.map((point) => point.runners))).toBeLessThan(3);
    expect(seen.map((point) => point.slots)).toEqual(seen.map(() => 3));

    // Given one slot instead of two: a step down, at once.
    expect((await setCapacity(h, { target: 1 }, mac.hostId)).status).toBe(200);
    await step([up[1]!.id]);
    expect(seen.at(-1)!.slots).toBe(2);
    // The Linux host goes quiet: its slot leaves the pool's, though the host is still asked to keep it.
    let view = await step([up[1]!.id], false);
    for (let i = 0; i < 6; i++) view = await step([up[1]!.id], false);
    expect(host(view, linux.hostId).inContact).toBe(false);
    expect(host(view, linux.hostId).series.slots.at(-1)).toBe(1);
    expect(seen.at(-1)!.slots).toBe(1);
    // Drained: none.
    expect((await setCapacity(h, { enabled: false }, mac.hostId)).status).toBe(200);
    await step([up[1]!.id], false);
    expect(seen.at(-1)!.slots).toBe(0);
  });

  test("a host with two kinds of runner has the slots of both: the sum of what is wanted for each, never more than the host's one maximum", async () => {
    const SECOND = "linux/arm64/test-vm";
    const unregister = registerOfferingForTest({ key: SECOND, os: "linux", arch: "arm64", method: "test-vm", labels: ["linux", "ARM64", "test-vm"], platform: "linux/arm64" });
    try {
      const h = createHarness();
      h.clock.time = Math.ceil(h.clock.time / (30 * 60_000)) * 30 * 60_000;
      await selectRepo(h);
      const offerings = [
        { os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} },
        { os: "linux", arch: "arm64", method: "test-vm", measuredAgoMs: 0, evidence: {} },
      ];
      const { hostId, token } = await pairHost(h, { standIn: { ...standInOf("mac", 0), offerings }, name: "two", deploymentLabel: "rm-two" });
      const up: Array<{ id: string; name: string; offering?: string }> = [];
      let maximum = 3;
      /** Does what the server asks, starts included, until it asks nothing more; then one point of the record. */
      const step = async () => {
        h.clock.advance(STEP);
        for (let round = 0; round < 20; round++) {
          const command = await pollMac(h, token, maximum, up.map((runner) => runner.id));
          if (command.command === "start") {
            if ((await claim(h, token, command.runner)).status !== 200) continue;
            await report(h, token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
            h.github.goOnline(command.runner.name);
            up.push(command.runner);
          } else if (command.command === "retire" || command.command === "stop" || command.command === "cleanup") {
            const index = up.findIndex((runner) => runner.id === command.runnerId);
            if (index >= 0) up.splice(index, 1);
            await report(h, token, command.runnerId, { type: "container_exited", exitCode: 0 });
            await report(h, token, command.runnerId, { type: "cleanup", containerRemoved: true });
          } else break;
          await h.reconciler.tick();
        }
        await h.reconciler.tick();
        const view = await activity(h);
        const last = (series: Array<number | null>) => series.at(-1)!;
        const mine = host(view, hostId).series;
        return { slots: last(mine.slots), fleet: last(view.fleet.slots), runners: last(mine.busy) + last(mine.idle) + last(mine.starting), kinds: up.map((runner) => runner.offering).sort() };
      };
      const want = (offering: string, body: object) => h.operator("PUT", capacityPath(h, hostId, offering), body);
      await step();
      // Nothing is wanted yet: no slot, though the host could hold three.
      expect(await step()).toMatchObject({ slots: 0, fleet: 0, runners: 0 });
      expect((await want(LINUX_ARM64, { enabled: true, target: 2 })).status).toBe(200);
      await step();
      expect(await step()).toMatchObject({ slots: 2, fleet: 2, runners: 2 });
      // The second kind: its one is added to the first kind's two. One number for the host, as the panel and its pop-up show it.
      expect((await want(SECOND, { enabled: true, target: 1 })).status).toBe(200);
      await step();
      expect(await step()).toEqual({ slots: 3, fleet: 3, runners: 3, kinds: [LINUX_ARM64, LINUX_ARM64, SECOND] });
      // More than the host's maximum over both is refused, and the slots stay what they were.
      expect((await want(SECOND, { target: 2 })).status).toBe(409);
      expect(await step()).toMatchObject({ slots: 3, fleet: 3 });
      // One kind drained: only its slot goes.
      expect((await want(SECOND, { enabled: false })).status).toBe(200);
      await step();
      expect(await step()).toMatchObject({ slots: 2, fleet: 2, runners: 2, kinds: [LINUX_ARM64, LINUX_ARM64] });
      expect((await want(SECOND, { enabled: true })).status).toBe(200);
      await step();
      expect(await step()).toMatchObject({ slots: 3, runners: 3 });
      // The owner lowers the host's maximum to two: the slots follow it, and are never more than it.
      maximum = 2;
      await step();
      await step();
      expect(await step()).toMatchObject({ slots: 2, fleet: 2, runners: 2 });
    } finally {
      unregister();
    }
  });

  test("unpairing a host does not rewrite what the pool was doing while it was there", async () => {
    const { h, hosts } = await fleet(["mac", "linux-x64"]);
    const [mac, linux] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    await enable(h, mac.token, 2, 2, mac.hostId);
    const [first] = await bringUp(h, mac.token, 2);
    h.github.takeJob(first!.name);
    await h.reconciler.tick();
    h.clock.advance(STEP);
    await pollMac(h, mac.token, 2, [first!.id]);
    await pollMac(h, linux.token, 1);
    await h.reconciler.tick();
    const sums = (view: ActivityView) => [view.fleet.slots, view.fleet.busy, view.fleet.idle, view.fleet.starting].map((series) => series.at(-3));
    h.clock.advance(2 * STEP);
    const before = sums(await activity(h));
    expect(before[0]).toBe(2);
    expect(before[1]).toBe(1);
    expect((await h.operator("POST", revokePath(h, mac.hostId), { confirm: true, confirmBusy: true })).status).toBe(200);
    const after = await activity(h);
    expect(after.hosts.map((entry) => entry.id)).toEqual([linux.hostId]);
    expect(sums(after)).toEqual(before);
  });

  test("is written once for each point however often the reconciler runs, and not at all for a point the server was not running in", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { hostId } = hosts[0]!;
    for (let i = 0; i < 5; i++) await h.reconciler.tick();
    expect(h.db.query<{ ticks: number }, [string]>("SELECT SUM(ticks) AS ticks FROM activity_points WHERE tier = 0 AND host_id = ?").get(hostId)!.ticks).toBe(1);
    // Ten minutes with no tick: the server was down. Those points say nothing; they are not zero.
    h.clock.advance(10 * 60_000);
    await h.reconciler.tick();
    const { series } = host(await activity(h), hostId);
    // Not enabled, so asked to keep none; recorded as that, at both points.
    expect(recorded(series.slots)).toEqual([0, 0]);
    expect(series.busy.slice(-41)).toEqual([0, ...Array.from({ length: 39 }, () => null), 0]);
  });

  test("jobs waiting are recorded where the server knows them, and as unknown where it does not", async () => {
    const { h } = await fleet(["linux-x64"]);
    // Nothing has listed the repository's jobs: as after a restart, before the first look.
    h.core.cloud.observedAt = null;
    h.core.activity.tickBucket = null;
    expect(waitingJobs(h.core)).toBeNull();
    await h.reconciler.tick();
    expect(recorded((await activity(h)).fleet.waiting)).toEqual([]);

    const job = (id: number, labels: string[]): ListedJob => ({
      id, runId: 500, runAttempt: 1, workflowName: "ci", htmlUrl: null, labels, status: "queued", conclusion: null,
      createdAt: h.clock.time, startedAt: null, completedAt: null, runnerId: null, runnerName: null, runnerGroupName: null,
    });
    h.core.cloud.observedAt = h.clock.time;
    upsertJob(h.db, 1, job(1, ["self-hosted", "linux"]), h.clock.time, () => ({ askedFor: "own", routed: null }), null);
    upsertJob(h.db, 1, job(2, ["self-hosted", "linux", "x64"]), h.clock.time, () => ({ askedFor: "own", routed: null }), null);
    // A job for GitHub's own runners is not waiting for ours.
    upsertJob(h.db, 1, job(3, ["ubuntu-latest"]), h.clock.time, () => ({ askedFor: "other", routed: null }), null);
    expect(waitingJobs(h.core)).toBe(2);
    h.clock.advance(STEP);
    await h.reconciler.tick();
    const view = await activity(h);
    expect(view.fleet.waiting.at(-1)).toBe(2);
    expect(view.fleet.waitingPeak.at(-1)).toBe(2);
    // Not looked at for a long while: unknown again, not "none waiting".
    h.clock.advance(11 * 60_000);
    expect(waitingJobs(h.core)).toBeNull();
  });
});

describe("resolutions, and what is kept", () => {
  test("a day and a week are read from coarser points that hold the average and the peak of what arrived", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token, hostId } = hosts[0]!;
    // Twenty samples, fifteen seconds apart: five minutes of a machine that is mostly idle, with one spike.
    for (let i = 0; i < 20; i++) {
      await pollMac(h, token, 1, [], { activity: block([{ agoMs: 0, cpu: i === 7 ? 1 : 0.1, ...mem(0.5) }]) });
      await h.reconciler.tick();
      h.clock.advance(STEP);
    }
    h.clock.advance(-STEP);
    const day = host(await activity(h, "window=24h"), hostId);
    expect((await activity(h, "window=24h")).stepMs).toBe(5 * 60_000);
    expect(recorded(day.series.cpu)).toEqual([0.145]);
    expect(recorded(day.series.cpuPeak)).toEqual([1]);
    expect(recorded(day.series.mem)).toEqual([0.5]);
    expect(recorded(day.series.slots)).toEqual([0]);
    const week = await activity(h, "window=7d");
    expect(week).toMatchObject({ stepMs: 30 * 60_000, points: 336 });
    expect(recorded(host(week, hostId).series.cpu)).toEqual([0.145]);
    expect(recorded(host(week, hostId).series.cpuPeak)).toEqual([1]);
  });

  test("each resolution is pruned by the tick to what it keeps: a host never holds more than a fixed number of rows", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { hostId } = hosts[0]!;
    const most = TIERS.reduce((sum, tier) => sum + Math.ceil(tier.keepMs / tier.bucketMs) + 1, 0);
    // Nine days, one tick and one sample every fifteen minutes (the finest points are then sparse; the bound is on age).
    const report = parseActivity(block([{ agoMs: 0, cpu: 0.3 }]))!;
    for (let i = 0; i < 9 * 24 * 4; i++) {
      h.clock.advance(15 * 60_000);
      recordActivityReport(h.core, hostId, report);
      recordFleetState(h.core);
    }
    const now = h.clock.time;
    for (const tier of TIERS) {
      const oldest = h.db.query<{ at: number }, [number]>("SELECT MIN(at) AS at FROM activity_points WHERE tier = ?").get(tier.id)!.at;
      // Pruned every ten minutes, so nothing is older than what is kept by more than that and one point.
      expect(now - oldest).toBeLessThanOrEqual(tier.keepMs + 10 * 60_000 + tier.bucketMs);
    }
    expect(rows(h, `host_id = '${hostId}'`)).toBeLessThanOrEqual(most);
    expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM activity_fleet").get()!.n).toBeLessThanOrEqual(most);
    // The week still reads whole.
    expect(recorded(host(await activity(h, "window=7d"), hostId).series.cpu)).toHaveLength(336);
  });

  test("a host that is unpaired drops out of the view, and what it said of itself is deleted", async () => {
    const { h, hosts } = await fleet(["linux-x64", "linux-x64"]);
    const [a, b] = hosts as [(typeof hosts)[0], (typeof hosts)[0]];
    await pollMac(h, a.token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.3 }]) });
    await pollMac(h, b.token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.3 }]) });
    expect((await h.operator("DELETE", `/api/hosts/${a.hostId}`)).status).toBeLessThan(300);
    h.clock.advance(11 * 60_000);
    await h.reconciler.tick();
    expect((await activity(h)).hosts.map((entry) => entry.id)).toEqual([b.hostId]);
    expect(h.db.query<{ host_id: string }, []>("SELECT host_id FROM host_activity").all()).toEqual([{ host_id: b.hostId }]);
  });
});

describe("GET /api/activity", () => {
  test("refuses a window it does not have, and a caller who is not signed in", async () => {
    const { h } = await fleet(["linux-x64"]);
    for (const query of ["window=1y", "window=", "window=1h&after=yesterday", "window=1h&after=-5"]) {
      const response = await h.operator("GET", `/api/activity?${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_request" });
    }
    expect((await h.app.request("/api/activity?window=1h")).status).toBe(401);
    // With none named: the last hour.
    expect(((await h.json(h.operator("GET", "/api/activity"))) as ActivityView).window).toBe("1h");
  });

  test("with `after`, gives only the points from that moment on, so a page that is open asks for a few numbers and not the hour again", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const { token, hostId } = hosts[0]!;
    for (let i = 0; i < 6; i++) {
      await pollMac(h, token, 1, [], { activity: block([{ agoMs: 0, cpu: (i + 1) / 10 }]) });
      h.clock.advance(STEP);
    }
    const whole = await activity(h);
    const tail = await activity(h, `window=1h&after=${h.clock.time - 2 * STEP}`);
    expect(tail.points).toBe(3);
    expect(tail.from).toBe(whole.from + (whole.points - 3) * STEP);
    expect(host(tail, hostId).series.cpu).toEqual(host(whole, hostId).series.cpu.slice(-3));
    expect(host(tail, hostId).series.cpu).toEqual([0.5, 0.6, null]);
    // A moment before the window, or after now, is brought inside it.
    expect((await activity(h, "window=1h&after=0")).points).toBe(240);
    expect((await activity(h, `window=1h&after=${h.clock.time + 60 * 60_000}`)).points).toBe(1);
    // The whole hour for ten hosts is the size that matters; the tail of one is a few hundred bytes.
    expect(JSON.stringify(tail).length).toBeLessThan(1_500);
  });

  test("holds nothing about jobs or repositories, and no secret: numbers, and each host's name and worker version", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    await pollMac(h, hosts[0]!.token, 1, [], { activity: block([{ agoMs: 0, cpu: 0.3, ...mem(0.4) }]) });
    await h.reconciler.tick();
    const text = JSON.stringify(await activity(h));
    expect(text.includes(hosts[0]!.token)).toBe(false);
    expect(/octo|rmh_|jit|repositor|token|secret/i.test(text)).toBe(false);
    const view = JSON.parse(text) as ActivityView;
    expect(Object.keys(view).sort()).toEqual(["fleet", "from", "generatedAt", "hosts", "minWorker", "points", "stepMs", "waitingAtLeast", "window"]);
    expect(Object.keys(view.hosts[0]!).sort()).toEqual(["facts", "id", "inContact", "name", "os", "reporting", "series", "workerVersion"]);
  });
});
