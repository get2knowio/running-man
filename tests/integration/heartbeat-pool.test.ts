/**
 * The availability heartbeat over a pool of hosts (spec 008, FR-077 to FR-081): one host that can
 * take the heartbeat is enough, whatever the others are doing; with a label set, only hosts whose
 * runners carry it count; and saving the setting never brings a dispatch forward.
 * Against stand-in workers, a fake GitHub and a manual clock: SIMULATED. No workflow was dispatched
 * to GitHub and no runner took one.
 */
import { describe, expect, test } from "bun:test";
import type { HeartbeatView } from "../../shared/heartbeat";
import type { Snapshot } from "../../shared/snapshot";
import { hostsStanding } from "../../src/core/heartbeat";
import { refreshInstallations } from "../../src/core/installations";
import { bringUp, createHarness, enable, pairHosts, pollMac, selectRepo, type Harness, type PairedStandIn, type StandInKind } from "../support";

type Up = { id: string; name: string; launchId: string; imageRef: string };
const MIN = 60_000;
const HALF = 30_000;
const FILE = "runner-heartbeat.yml";
const SHARED = "team-ci";

const snapshot = async (h: Harness): Promise<Snapshot> => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
const heartbeat = async (h: Harness): Promise<HeartbeatView> => (await snapshot(h)).heartbeat;
const asked = (h: Harness) => ({ lists: h.github.count("listWorkflowRuns"), dispatches: h.github.count("dispatchWorkflow") });
const save = async (h: Harness, body: Record<string, unknown> = {}) => {
  const res = await h.operator("PUT", "/api/heartbeat", { enabled: true, workflow: FILE, ref: "main", ...body });
  expect(res.status).toBe(200);
};
const relabel = (h: Harness, hostId: string, extraLabels: string[]) => h.operator("PUT", `/api/hosts/${hostId}`, { extraLabels });
const drain = async (h: Harness, hostId: string, drained = true) => {
  expect((await h.operator("PUT", `/api/hosts/${hostId}/capacity`, { drain: drained })).status).toBe(200);
};

interface Pool {
  h: Harness;
  hosts: PairedStandIn[];
  /** The runners each host's stand-in worker says are running. */
  up: Map<string, Up[]>;
}

/**
 * A connected repository, an App whose owner added "Actions: Read and write", the workflow in place,
 * and hosts paired, each with its extra labels. `serve[i]` false leaves host i drained, as a host is
 * until capacity is asked of it; the others each bring one runner up and online.
 */
async function pool(kinds: StandInKind[], options: { extra?: string[][]; serve?: boolean[]; workflowLabels?: string[] } = {}): Promise<Pool> {
  const h = createHarness();
  await selectRepo(h);
  h.github.grantActions("write");
  h.github.addWorkflow(FILE, { labels: options.workflowLabels ?? ["self-hosted", SHARED] });
  await refreshInstallations(h.core, true);
  const hosts = await pairHosts(h, kinds);
  const up = new Map<string, Up[]>();
  for (const [index, host] of hosts.entries()) {
    const extra = options.extra?.[index] ?? [];
    if (extra.length) expect((await relabel(h, host.hostId, extra)).status).toBe(200);
    up.set(host.hostId, []);
    if (options.serve?.[index] === false) continue;
    await enable(h, host.token, 1, 1, host.hostId);
    up.set(host.hostId, await bringUp(h, host.token));
  }
  return { h, hosts, up };
}

/** Time passes; every host in `polling` polls with what it runs, and the reconciler ticks. A host left out falls silent. */
async function pass({ h, hosts, up }: Pool, ms: number, polling: PairedStandIn[] = hosts, step = 5_000) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    h.clock.advance(step);
    for (const host of polling) await pollMac(h, host.token, 1, up.get(host.hostId)!.map((runner) => runner.id));
    await h.reconciler.tick();
  }
}

/** The run the last dispatch started is taken and ends, as a runner would end it. */
function finish(h: Harness, conclusion = "success") {
  const { jobId } = h.github.dispatches.at(-1)!;
  h.github.assign(jobId, { id: 1, name: "a-runner" });
  h.github.complete(jobId, conclusion);
}

/** The host's one runner takes a job, as GitHub would hand it one. */
const busy = ({ h, up }: Pool, host: PairedStandIn) => h.github.takeJob(up.get(host.hostId)![0]!.name);

describe("one host that can take the heartbeat is enough", () => {
  test("two hosts, both idle: one workflow is dispatched an interval, not one for each host", async () => {
    const p = await pool(["mac", "linux-x64"]);
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
    finish(p.h);
    await pass(p, 9 * MIN, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(1);
    await pass(p, MIN + HALF, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(2);
    expect(await heartbeat(p.h)).toMatchObject({ status: "ok", reason: null, everyHost: true });
  });

  test("two hosts, one drained: it still dispatches, from the other's idle runner", async () => {
    const p = await pool(["mac", "linux-x64"], { serve: [true, false] });
    await save(p.h);
    await pass(p, 5_000);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "ok", reason: null });
  });

  test("a host is drained while the heartbeat runs: the next is dispatched all the same, an interval later", async () => {
    const p = await pool(["mac", "linux-x64"]);
    const [a] = p.hosts;
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    finish(p.h);
    await drain(p.h, a!.hostId);
    await pass(p, 10 * MIN + HALF, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(2);
    expect(await heartbeat(p.h)).toMatchObject({ status: "ok", reason: null });
  });

  test("two hosts, one out of contact: it still dispatches", async () => {
    const p = await pool(["mac", "linux-x64"]);
    const [, b] = p.hosts;
    // The first host falls silent before the heartbeat is turned on.
    await pass(p, 3 * MIN, [b!], HALF);
    expect((await snapshot(p.h)).hosts[0]!.offerings[0]!.capacity!.status).toBe("offline");
    await save(p.h);
    await pass(p, 5_000, [b!]);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
  });

  test("two hosts, one busy: it still dispatches", async () => {
    const p = await pool(["mac", "linux-x64"]);
    busy(p, p.hosts[0]!);
    await pass(p, 5_000);
    await save(p.h);
    await pass(p, 5_000);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
  });
});

describe("no host can take it: nothing is dispatched, GitHub is asked nothing, and one phrase says what is missing", () => {
  test("every host is drained", async () => {
    const p = await pool(["mac", "linux-x64"], { serve: [false, false] });
    await save(p.h);
    await pass(p, 30 * MIN, p.hosts, HALF);
    expect(asked(p.h)).toEqual({ lists: 0, dispatches: 0 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "pool_off", everyHost: true });
  });

  test("every host is drained after having served: the dispatches stop, and resuming one starts them again", async () => {
    const p = await pool(["mac", "linux-x64"]);
    const [a, b] = p.hosts;
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    finish(p.h);
    await drain(p.h, a!.hostId);
    await drain(p.h, b!.hostId);
    await pass(p, 30 * MIN, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(1);
    const shown = await heartbeat(p.h);
    expect(shown.status).toBe("not_dispatching");
    expect(["draining", "pool_off"]).toContain(shown.reason!);
    await drain(p.h, b!.hostId, false);
    await pass(p, 5_000);
    expect(asked(p.h).dispatches).toBe(2);
  });

  test("both hosts are out of contact", async () => {
    const p = await pool(["mac", "linux-x64"]);
    await save(p.h);
    await pass(p, 5_000);
    finish(p.h);
    // Both stop polling. Once they count as out of contact nothing more is asked.
    await pass(p, 2 * MIN, [], HALF);
    const before = asked(p.h);
    await pass(p, 30 * MIN, [], HALF);
    expect(asked(p.h)).toEqual(before);
    expect(before.dispatches).toBe(1);
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "not_in_contact", everyHost: true });
  });

  test("every runner on every host is busy", async () => {
    const p = await pool(["mac", "linux-x64"]);
    for (const host of p.hosts) busy(p, host);
    await pass(p, 5_000);
    await save(p.h);
    await pass(p, 30 * MIN, p.hosts, HALF);
    expect(asked(p.h)).toEqual({ lists: 0, dispatches: 0 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "all_busy", everyHost: true });
  });

  test("the hosts differ: the reason is that of the one nearest to taking it, said once, and logged once", async () => {
    // One busy, one drained, one out of contact.
    const p = await pool(["mac", "linux-x64", "linux-arm64"], { serve: [true, false, true] });
    const [a, b] = p.hosts;
    busy(p, a!);
    // The third falls silent before the heartbeat is turned on.
    await pass(p, 3 * MIN, [a!, b!], HALF);
    await save(p.h);
    await pass(p, 30 * MIN, [a!, b!], HALF);
    expect(asked(p.h)).toEqual({ lists: 0, dispatches: 0 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "all_busy", everyHost: false });
    // One line when the reason changes, however many hosts there are and however long it lasts.
    const lines = p.h.logs.filter((line) => line.includes("heartbeat_not_dispatching"));
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.at(-1)).toContain("all_busy");
  });

  test("five hosts, all drained: still one reason, not one for each", async () => {
    const p = await pool(["mac", "linux-x64", "linux-arm64", "mac", "linux-x64"], { serve: [false, false, false, false, false] });
    await save(p.h);
    await pass(p, MIN, p.hosts, HALF);
    const shown = await heartbeat(p.h);
    expect(shown).toMatchObject({ status: "not_dispatching", reason: "pool_off", everyHost: true });
    expect(p.h.logs.filter((line) => line.includes("heartbeat_not_dispatching"))).toHaveLength(1);
  });
});

describe("the label the heartbeat's job asks for", () => {
  test("set, and only the host that does not carry it is idle: nothing is dispatched", async () => {
    // Only the first host carries the shared label, and it is drained. The second is idle and cannot take the job.
    const p = await pool(["mac", "linux-x64"], { extra: [[SHARED], []], serve: [false, true] });
    await save(p.h, { label: SHARED });
    await pass(p, 30 * MIN, p.hosts, HALF);
    expect(asked(p.h)).toEqual({ lists: 0, dispatches: 0 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "pool_off", everyHost: true, setting: { label: SHARED } });
  });

  test("not set, in the same pool: any host counts, so a tick is dispatched that no runner can take, and it sits queued", async () => {
    const p = await pool(["mac", "linux-x64"], { extra: [[SHARED], []], serve: [false, true] });
    await save(p.h);
    await pass(p, 5_000);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
    // No idle runner carries what the job names. The run stays queued, and holds the next one back.
    const job = p.h.github.workflowJobs.get(p.h.github.dispatches[0]!.jobId)!;
    const able = [...p.h.github.runners.values()].filter((runner) => runner.status === "online" && !runner.busy && job.labels.every((label) => runner.labels.includes(label)));
    expect(able).toEqual([]);
    await pass(p, 30 * MIN, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(1);
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "run_in_progress" });
  });

  test("set, and a host that carries it is idle: dispatched, whatever the hosts without it are doing", async () => {
    const p = await pool(["mac", "linux-x64"], { extra: [[SHARED], []], serve: [true, false] });
    await save(p.h, { label: SHARED });
    await pass(p, 5_000);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
  });

  test("shared by two hosts: either one idle is enough, and both drained is not", async () => {
    const p = await pool(["mac", "linux-x64"], { extra: [[SHARED], [SHARED]] });
    const [a, b] = p.hosts;
    await save(p.h, { label: SHARED, intervalMinutes: 5 });
    await pass(p, 5_000);
    expect(asked(p.h).dispatches).toBe(1);
    finish(p.h);
    await drain(p.h, a!.hostId);
    await pass(p, 5 * MIN + HALF, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(2);
    finish(p.h);
    await drain(p.h, b!.hostId);
    await pass(p, 30 * MIN, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(2);
  });

  test("matches as GitHub does: without regard to letter case, and against all of a host's labels, its own and the built-in ones too", async () => {
    const p = await pool(["mac", "linux-x64"], { extra: [[SHARED], []], serve: [false, false] });
    const facts = { hosts: (await snapshot(p.h)).hosts };
    const counted = (label: string | null) => hostsStanding(facts, label).reason;
    // Both hosts are drained, so the reason is theirs whenever some host carries the label.
    expect(counted(null)).toBe("pool_off");
    expect(counted("TEAM-CI")).toBe("pool_off");
    expect(counted(p.hosts[1]!.deploymentLabel)).toBe("pool_off");
    expect(counted("self-hosted")).toBe("pool_off");
    expect(counted("X64")).toBe("pool_off");
    expect(counted("docker-container")).toBe("pool_off");
    expect(counted("gpu")).toBe("label_unmatched");
  });

  test("carried by no host: nothing is dispatched, and it says so until a host is given the label", async () => {
    const p = await pool(["mac", "linux-x64"], { serve: [true, false] });
    const [, b] = p.hosts;
    await save(p.h, { label: SHARED });
    await pass(p, 10 * MIN, p.hosts, HALF);
    expect(asked(p.h)).toEqual({ lists: 0, dispatches: 0 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "label_unmatched" });
    // The drained host is given the label and started: the heartbeat follows by itself.
    expect((await relabel(p.h, b!.hostId, [SHARED])).status).toBe(200);
    await enable(p.h, b!.token, 1, 1, b!.hostId);
    p.up.set(b!.hostId, await bringUp(p.h, b!.token));
    await pass(p, 5_000);
    expect(asked(p.h)).toEqual({ lists: 1, dispatches: 1 });
  });
});

describe("saving the setting never brings a dispatch forward", () => {
  test("saved again a minute after a dispatch whose run is not listed yet: nothing more is dispatched until an interval after the first", async () => {
    const p = await pool(["mac", "linux-x64"]);
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    expect(asked(p.h).dispatches).toBe(1);
    // GitHub does not list the run yet, as it may not for a moment after a dispatch.
    const dispatched = p.h.github.dispatches[0]!;
    const run = p.h.github.workflowRuns.get(dispatched.runId)!;
    p.h.github.workflowRuns.delete(dispatched.runId);
    await save(p.h, { intervalMinutes: 10, label: SHARED });
    await save(p.h, { intervalMinutes: 10, label: "" });
    await pass(p, 5_000);
    expect(asked(p.h).dispatches).toBe(1);
    p.h.github.workflowRuns.set(dispatched.runId, run);
    finish(p.h);
    await pass(p, 9 * MIN, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(1);
    await pass(p, MIN + HALF, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(2);
  });

  test("saved again after a dispatch whose run failed: the next is still an interval after the first", async () => {
    const p = await pool(["mac"]);
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    finish(p.h, "failure");
    await pass(p, 2 * MIN, p.hosts, HALF);
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5 * MIN, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(1);
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "last_run_failed" });
    await pass(p, 3 * MIN + HALF, p.hosts, HALF);
    expect(asked(p.h).dispatches).toBe(2);
  });

  test("saved while a success is younger than the interval: it reads that from GitHub and waits for it to age", async () => {
    const p = await pool(["mac"]);
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    finish(p.h);
    await pass(p, 4 * MIN, p.hosts, HALF);
    const before = asked(p.h);
    await save(p.h, { intervalMinutes: 10 });
    await pass(p, 5_000);
    // One look at GitHub, which finds the success, and no dispatch.
    expect(asked(p.h)).toEqual({ lists: before.lists + 1, dispatches: 1 });
    expect(await heartbeat(p.h)).toMatchObject({ status: "ok", lastSuccessAt: expect.any(Number) });
  });

  test("a save still clears a stop: a workflow name put right is tried on the next tick", async () => {
    const p = await pool(["mac"]);
    await save(p.h, { workflow: "no-such-workflow.yml" });
    await pass(p, 5_000);
    // One 404 is not believed; the second, a minute later, stops it.
    expect(await heartbeat(p.h)).toMatchObject({ status: "not_dispatching", reason: "workflow_unconfirmed", everyHost: true });
    await pass(p, 60_000);
    expect(await heartbeat(p.h)).toMatchObject({ status: "stopped", reason: "workflow_missing", everyHost: true });
    await save(p.h);
    await pass(p, 5_000);
    expect(asked(p.h).dispatches).toBe(1);
  });
});
