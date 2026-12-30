import { describe, expect, test } from "bun:test";
import { addDestination, choose, cloud, cloudHarness, cloudReady, HOSTED, OWN_LABELS, PROVIDER, refresh, run, takeElsewhere, takeWithOwnRunner, VARIABLE } from "../../tests/cloud-support";
import { bringUp, createHarness, enable, pollMac, selectRepo, setCapacity, soleHost, view, type Harness } from "../../tests/support";
import type { CapacityView } from "../../shared/snapshot";
import { githubTokenSealed } from "../db/cloud";
import { ownAvailability } from "./cloud-view";

const MIN = 60_000;
const codes = async (h: Harness) => (await cloud(h)).warnings.map((warning) => warning.code);

const capacity = (change: Record<string, unknown> = {}) =>
  ({ status: "running", enabled: true, hold: null, actual: { idle: 1, busy: 0, starting: 0, stopping: 0 }, ...change }) as unknown as CapacityView;

describe("whether the own runners can take work", () => {
  test.each([
    ["no Mac is paired", null, false, "not_paired", 0],
    ["the host is out of contact", capacity({ status: "offline" }), false, "not_in_contact", 0],
    ["the pool is being reconciled", capacity({ status: "reconciling" }), false, "reconciling", 0],
    ["the pool is off", capacity({ enabled: false, status: "drained", actual: { idle: 0 } }), false, "pool_off", 0],
    ["the pool is draining", capacity({ enabled: false, status: "draining" }), false, "draining", 1],
    ["launches are held", capacity({ hold: { kind: "engine_unavailable" } }), false, "held", 1],
    ["every runner is busy", capacity({ actual: { idle: 0, busy: 2 } }), false, "all_busy", 0],
    ["a runner is idle", capacity(), true, null, 1],
  ] as const)("%s", (_name, pool, ownCanTakeWork, reason, idle) => {
    expect(ownAvailability(pool)).toEqual({ ownCanTakeWork, reason, idle });
  });

  test("is told from the pool as it stands, and looking changes nothing", async () => {
    const { h, token } = await cloudReady();
    expect((await cloud(h)).availability).toMatchObject({ ownCanTakeWork: false, reason: "pool_off" });
    await enable(h, token);
    await bringUp(h, token);
    const before = JSON.stringify((await view(h)).capacity);
    expect((await cloud(h)).availability).toEqual({
      ownCanTakeWork: true,
      reason: null,
      idle: 1,
      hosts: [{ hostId: soleHost(h.db)!.id, name: "Build Mac", canTakeWork: true, reason: null, idle: 1 }],
      waiting: 0,
      oldestWaitingSince: null,
    });
    expect(JSON.stringify((await view(h)).capacity)).toBe(before);
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    expect((await cloud(h)).availability).toMatchObject({ ownCanTakeWork: false, reason: "draining" });
  });
});

describe("jobs nobody is picking up", () => {
  test("a job queued for more than two minutes is listed with what it asked for, how long it has waited and a link", async () => {
    const h = await cloudHarness();
    await addDestination(h, PROVIDER);
    const waiting = h.github.queueJob(["self-hosted", "windows"], { workflowName: "deploy" });
    await run(h, 2 * MIN);
    expect((await cloud(h)).unservedJobs).toEqual([]);
    await run(h, MIN);
    const listed = await cloud(h);
    expect(listed.unserved).toBe(1);
    expect(listed.unservedJobs).toEqual([
      { jobId: waiting, repository: "octo/private-repo", labels: ["self-hosted", "windows"], askedFor: "other", askedForName: null, workflowName: "deploy", since: expect.any(Number), waitedMs: 3 * MIN, url: expect.stringContaining(`/job/${waiting}`), eligible: [], noHostOffers: true, ask: "no_host", state: "queued" },
    ]);
    // Taken: no longer waiting.
    takeElsewhere(h, waiting);
    await run(h, MIN);
    expect((await cloud(h)).unservedJobs).toEqual([]);
  });

  test("a job that asks for a destination's runners was never meant for these hosts: it is counted as waiting for cloud runners, and never listed", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    const waiting = h.github.queueJob(PROVIDER.labels, { workflowName: "deploy" });
    await run(h, 3 * MIN);
    const listed = await cloud(h);
    expect(listed.unserved).toBe(0);
    expect(listed.unservedJobs).toEqual([]);
    expect(listed.waitingForCloud).toEqual({ jobs: 1, oldestSince: h.github.workflowJobs.get(waiting)!.createdAt, by: [{ name: PROVIDER.name, destinationId: id, jobs: 1 }] });
    expect((await view(h)).cloud.waitingForCloud).toEqual(listed.waitingForCloud);
    // Running on the cloud runner: it waits for nobody, and is in neither.
    takeElsewhere(h, waiting);
    await run(h, MIN);
    const taken = await cloud(h);
    expect(taken.unservedJobs).toEqual([]);
    expect(taken.waitingForCloud).toEqual({ jobs: 0, oldestSince: null, by: [] });
  });

  test("a destination that is on and has left a job waiting five minutes is said not to be picking up work", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    await choose(h, id);
    h.github.queueJob(PROVIDER.labels);
    h.github.queueJob(PROVIDER.labels);
    await run(h, 5 * MIN);
    expect(await codes(h)).not.toContain("not_picking_up");
    await run(h, MIN);
    expect((await cloud(h)).warnings).toContainEqual({ code: "not_picking_up", destinationId: id, name: PROVIDER.name, waitedMs: 6 * MIN, jobs: 2 });
    // The switch stays where the operator put it.
    expect(h.github.variable()).toBe(JSON.stringify(PROVIDER.labels));
  });

  test("on own runners, a waiting job or a pool that cannot take work says a destination would help, and switches nothing", async () => {
    const { h, token } = await cloudReady();
    await addDestination(h, PROVIDER);
    expect((await cloud(h)).warnings).toContainEqual({ code: "cloud_would_help", reason: "own_cannot_take_work", waitedMs: null });
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    expect(await codes(h)).not.toContain("cloud_would_help");
    takeWithOwnRunner(h, h.github.queueJob(OWN_LABELS), runner!.name);
    h.github.queueJob(OWN_LABELS);
    // Six minutes with the host in contact throughout.
    for (let step = 0; step < 36; step++) {
      h.clock.advance(10_000);
      await pollMac(h, token, 1, [runner!.id]);
      await h.reconciler.tick();
    }
    const shown = await cloud(h);
    expect(shown.availability).toMatchObject({ ownCanTakeWork: false, reason: "all_busy", waiting: 1 });
    expect(shown.warnings).toContainEqual({ code: "cloud_would_help", reason: "own_job_waiting", waitedMs: expect.any(Number) });
    expect(h.github.writes().filter((entry) => entry.method.endsWith("Variable"))).toEqual([]);
  });

  test("without any destination defined nothing is suggested", async () => {
    const { h } = await cloudReady();
    h.github.queueJob(OWN_LABELS);
    await run(h, 10 * MIN);
    const shown = await cloud(h);
    // There is nowhere else to send them: the waiting job is shown, and no destination is hinted at.
    expect(shown.warnings.filter((warning) => warning.code === "cloud_would_help")).toEqual([]);
    expect(shown.availability.waiting).toBe(1);
    await addDestination(h, PROVIDER);
    expect((await cloud(h)).warnings.filter((warning) => warning.code === "cloud_would_help")).toEqual([{ code: "cloud_would_help", reason: "own_job_waiting", waitedMs: expect.any(Number) }]);
  });
});

describe("jobs the switch did not route", () => {
  test("a job that named a destination's labels itself, queued since the state last changed, is listed and warned about", async () => {
    const { h } = await cloudReady();
    const id = await addDestination(h, PROVIDER);
    await run(h, MIN);
    const direct = h.github.queueJob(PROVIDER.labels, { workflowName: "legacy" });
    h.github.queueJob(OWN_LABELS);
    await run(h, 2 * MIN);
    const shown = await cloud(h);
    expect(shown.notRouted.map((job) => [job.jobId, job.askedFor, job.workflowName])).toEqual([[direct, `dst:${id}`, "legacy"]]);
    expect(shown.warnings).toContainEqual({ code: "not_routed", jobs: 1 });
  });
});

describe("the state shown", () => {
  test("says since when, from GitHub's own time for a value it holds and from the first reading for an absent variable", async () => {
    const h = await cloudHarness();
    const first = await cloud(h);
    expect(first.state).toMatchObject({ kind: "own", current: { kind: "own", explicit: false, labels: null }, sinceFrom: "observed", since: first.state.readingAt, changedOutside: false, changedBy: null, error: null });
    const id = await addDestination(h, PROVIDER);
    h.clock.advance(30_000);
    await choose(h, id);
    h.clock.advance(90_000);
    const on = await cloud(h);
    expect(on.state).toMatchObject({
      kind: "destination",
      current: { kind: "destination", destinationId: id, name: PROVIDER.name, labels: PROVIDER.labels },
      sinceFrom: "github",
      durationMs: 90_000,
      changedBy: { cause: "operator", by: "alice" },
    });
    expect(on.destinations.map((destination) => destination.on)).toEqual([true]);
  });

  test("an unrecognised value is shown word for word up to 200 characters, with anything that looks like a credential masked", async () => {
    const h = await cloudHarness();
    const long = JSON.stringify(Array.from({ length: 10 }, (_, n) => `label-${n}-${"x".repeat(40)}`));
    h.github.changeOutside(VARIABLE, long);
    await refresh(h);
    const shown = (await cloud(h)).state.current!;
    expect(shown).toMatchObject({ kind: "unrecognised", usable: true, truncated: true });
    expect(shown.value).toBe(long.slice(0, 200));
    h.github.changeOutside(VARIABLE, "token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB here");
    await refresh(h);
    const masked = (await cloud(h)).state.current!;
    expect(masked.usable).toBe(false);
    expect(masked.value).not.toContain("ghp_0123456789abcdefghijklmnopqrstuvwxyzAB");
  });

  test("the summary on the dashboard snapshot carries the same state, warnings and availability, and no detail lists", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    await choose(h, id, { switchBack: { afterMinutes: 60 } });
    const full = await cloud(h);
    const snapshot = await view(h);
    expect(snapshot.cloud).toEqual({ access: full.access, state: full.state, pending: full.pending, switchBack: full.switchBack, warnings: full.warnings, availability: full.availability, unserved: full.unserved, waitingForCloud: full.waitingForCloud, spend: full.spend });
    expect(snapshot.cloud.switchBack).toEqual({ at: h.clock.now() + 60 * MIN, overdueSince: null });
    expect(snapshot.github.installations).toEqual({ count: 1, approvalPending: false });
  });

  test("a snapshot never carries a credential, sealed or not", async () => {
    const h = await cloudHarness({ usageFetch: async () => Response.json({ usageItems: [] }) });
    await addDestination(h, HOSTED);
    const token = "github_pat_snapshot_check_0123456789";
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "token", token })).status).toBe(200);
    const sealed = githubTokenSealed(h.db)!;
    expect(sealed.length).toBeGreaterThan(20);
    for (const path of ["/api/state", "/api/cloud", "/api/cloud/spend"]) {
      const text = await (await h.operator("GET", path)).text();
      expect(text).not.toContain(token);
      expect(text).not.toContain(sealed);
    }
  });

  test("with no repository connected the snapshot still has a cloud summary, which says nothing is known", async () => {
    const h = createHarness({ connected: false });
    expect((await view(h)).cloud).toMatchObject({ access: "unknown", state: { kind: "unknown", reason: "never_read" }, warnings: [], unserved: 0 });
    const connected = createHarness();
    await selectRepo(connected);
    await run(connected, MIN);
    expect((await view(connected)).cloud).toMatchObject({ access: "none", state: { kind: "unknown", reason: "permission" }, warnings: [] });
  });
});
