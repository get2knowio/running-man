/**
 * The in-memory GitHub, as far as scale sets go: `FakeGitHub` answers the scale set calls through
 * the real port and a stand-in that speaks the wire, with no socket and no waiting.
 */
import { describe, expect, test } from "bun:test";
import { exceedsSafeInteger } from "../../shared/bigids";
import { userAgent } from "../../shared/scale-set-wire";
import { FakeGitHub } from "./fake";
import type { FakeFlow } from "./fake-actions";
import type { ScaleSetPlace, ScaleSetRefusal, ScaleSetSession, ScaleSetStatistics } from "./scale-sets";

/** `flow`: how the stand-in lets a job reach a scale set. Its own default is the direct assignment. */
async function setup(flow: FakeFlow = "assigned-directly") {
  let now = 1_800_000_000_000;
  const github = new FakeGitHub();
  github.now = () => now;
  github.actions.flow = flow;
  github.grantOrgRunners();
  const group = await github.createRunnerGroup(7, "octo", { name: "Running Man", repositoryIds: [1] });
  if (!group.ok) throw new Error("no group");
  const place: ScaleSetPlace = { kind: "organization", installationId: 7, org: "octo", groupId: group.value.id };
  return { github, fake: github.actions, place, groupId: group.value.id, advance: (ms: number) => void (now += ms) };
}
const value = <T>(result: { ok: true; value: T } | ScaleSetRefusal): T => {
  if (!result.ok) throw new Error(`refused: ${result.failure} (${result.status})`);
  return result.value;
};
async function open(s: Awaited<ReturnType<typeof setup>>, name = "arm"): Promise<{ id: number; session: ScaleSetSession }> {
  const set = value(await s.github.createScaleSet(s.place, { name, runnerGroupId: s.groupId }));
  return { id: set.id, session: value(await s.github.openSession(s.place, set.id, "test")) };
}
const poll = (s: Awaited<ReturnType<typeof setup>>, session: ScaleSetSession, lastMessageId = 0, maxCapacity = 10) => s.github.nextMessage(session, { lastMessageId, maxCapacity });

describe("the in-memory Actions service, jobs announced first (JobAvailable, then an acquire call)", () => {
  test("an empty poll is held for about 50 seconds of the stand-in's own time, and takes none of ours", async () => {
    const s = await setup();
    const { session } = await open(s);
    const before = s.fake.now();
    expect(value(await poll(s, session))).toBeNull();
    expect(s.fake.now() - before).toBe(50_000);
    expect(s.fake.violations).toEqual([]);
  });

  test("the boundary: a job of a repository the runner group does not let in is told to no scale set", async () => {
    const s = await setup("available-first");
    const { session } = await open(s);
    s.github.repos.push({ id: 3, fullName: "octo/other-private", private: true });
    const outside = s.fake.queueJob("octo/other-private", "arm");
    expect(outside.state).toBe("unrouted");
    expect(value(await poll(s, session))).toBeNull();
    // Another account's repository of the same name, and a job that names another label.
    expect(s.fake.queueJob("mona/private-repo", "arm").state).toBe("unrouted");
    expect(s.fake.queueJob("octo/private-repo", "other").state).toBe("unrouted");
    expect(s.fake.unrouted()).toHaveLength(3);
    // Taking a job that was never announced takes nothing.
    expect(value(await s.github.acquireJobs(session, [outside.requestId]))).toEqual([]);
    // The switch that lets the boundary fail, for the spike's test of its own stop.
    s.fake.boundaryLeaks = true;
    expect(s.fake.queueJob("octo/other-private", "arm").state).toBe("available");
  });

  test("a burst is announced at most 50 jobs to a message, every id above 2^53 and none lost", async () => {
    const s = await setup("available-first");
    const { session } = await open(s);
    const jobs = s.fake.queueJobs("octo/private-repo", "arm", 120);
    const seen: string[] = [];
    let last = 0;
    for (;;) {
      const message = value(await poll(s, session, last));
      if (!message) break;
      expect(message.jobs.length).toBeLessThanOrEqual(50);
      expect(message.statistics!.available).toBe(120);
      seen.push(...message.jobs.map((job) => job.requestId));
      last = message.messageId;
      value(await s.github.acknowledge(session, last));
    }
    expect(seen).toEqual(jobs.map((job) => job.requestId));
    expect(seen.every(exceedsSafeInteger)).toBe(true);
    expect(new Set(seen).size).toBe(120);
  });

  test("the capacity last reported bounds what can be taken; taking twice is a no-op", async () => {
    const s = await setup("available-first");
    const { session } = await open(s);
    const [a, b, c] = s.fake.queueJobs("octo/private-repo", "arm", 3).map((job) => job.requestId);
    value(await poll(s, session, 0, 0));
    expect(value(await s.github.acquireJobs(session, [a!, b!, c!]))).toEqual([]);
    value(await poll(s, session, 0, 2));
    expect(value(await s.github.acquireJobs(session, [a!, b!, c!]))).toEqual([a!, b!]);
    expect(value(await s.github.acquireJobs(session, [a!]))).toEqual([a!]);
    expect(s.fake.statistics(session.scaleSetId)).toMatchObject({ totalAvailableJobs: 1, totalAcquiredJobs: 2, totalAssignedJobs: 2, totalRunningJobs: 0 });
  });

  test("a job taken and given no runner is taken back and announced again, three times at most", async () => {
    const s = await setup("available-first");
    s.fake.unassignAfterMs = 10 * 60_000;
    const { session } = await open(s);
    const job = s.fake.queueJob("octo/private-repo", "arm");
    let last = value(await poll(s, session))!.messageId;
    value(await s.github.acknowledge(session, last));
    for (let round = 1; round <= 3; round++) {
      value(await s.github.acquireJobs(session, [job.requestId]));
      s.advance(10 * 60_000);
      const types: string[] = [];
      for (let message = value(await poll(s, session, last)); message; message = value(await poll(s, session, last))) {
        types.push(...message.jobs.map((entry) => (entry.type === "completed" ? `completed:${entry.result}` : entry.type)));
        last = message.messageId;
        value(await s.github.acknowledge(session, last));
      }
      expect(types).toEqual(["assigned", "completed:canceled", "available"]);
      expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "available", requeues: round });
    }
    value(await s.github.acquireJobs(session, [job.requestId]));
    s.advance(60 * 60_000);
    value(await poll(s, session, last));
    expect(s.fake.jobs.get(job.requestId)!.state).toBe("assigned");
  });

  test("a runner that is online and idle takes the next job taken; a cancelled job is reported", async () => {
    const s = await setup("available-first");
    const { id, session } = await open(s);
    const registration = value(await s.github.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    const runner = s.fake.runnerOnline(registration.jitConfig);
    expect(s.fake.statistics(id)).toMatchObject({ totalRegisteredRunners: 1, totalIdleRunners: 1, totalBusyRunners: 0 });
    const job = s.fake.queueJob("octo/private-repo", "arm");
    value(await poll(s, session));
    value(await s.github.acquireJobs(session, [job.requestId]));
    expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "running", runnerId: runner.id });
    expect(value(await s.github.removeScaleSetRunner(s.place, runner.id))).toBe("busy");
    s.fake.cancelJob(job.requestId);
    expect(s.fake.runners.size).toBe(0);
    const waiting = s.fake.queueJob("octo/private-repo", "arm");
    s.fake.cancelJob(waiting.requestId);
    const results: string[] = [];
    for (let last = 0, message = value(await poll(s, session)); message; message = value(await poll(s, session, last))) {
      results.push(...message.jobs.flatMap((entry) => (entry.type === "completed" ? [entry.result] : [])));
      last = message.messageId;
    }
    expect(results).toEqual(["canceled", "canceled"]);
  });

  test("a session nobody polls blocks a new one until it is closed, or for as long as the switch says", async () => {
    const s = await setup();
    const { id, session } = await open(s);
    s.github.abandonSession(session);
    s.advance(24 * 3_600_000);
    expect((await s.github.openSession(s.place, id, "next")).ok).toBe(false);
    s.fake.sessionIdleMs = 60_000;
    const next = value(await s.github.openSession(s.place, id, "next"));
    expect(next.sessionId).not.toBe(session.sessionId);
    expect(s.fake.sessions.size).toBe(1);
  });

  test("the group id the Actions service gives can be made to differ from the REST id", async () => {
    const s = await setup();
    expect(value(await s.github.findRunnerGroupId(s.place, "Running Man"))).toBe(s.groupId);
    expect(value(await s.github.findRunnerGroupId(s.place, "Default"))).toBe(1);
    s.fake.groupIdOffset = 1000;
    expect(value(await s.github.findRunnerGroupId(s.place, "Running Man"))).toBe(s.groupId + 1000);
  });

  test("deleting a scale set ends its session and gives its waiting jobs back", async () => {
    const s = await setup("available-first");
    const { id, session } = await open(s);
    const job = s.fake.queueJob("octo/private-repo", "arm");
    value(await s.github.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    value(await s.github.deleteScaleSet(s.place, id));
    expect(s.fake.leftovers()).toEqual({ scaleSets: 0, sessions: 0, runners: 0 });
    expect(s.fake.jobs.get(job.requestId)!.state).toBe("unrouted");
    expect((await poll(s, session)).ok).toBe(false);
    // The name is free again, and a job that names it is told to the new set.
    await open(s);
    expect(s.fake.queueJob("octo/private-repo", "arm").state).toBe("available");
  });

  test("the switches of the REST fake hold for scale set calls: unreachable, limited, suspended, per installation", async () => {
    const s = await setup();
    s.github.unreachableFor.add(7);
    expect(await s.github.connect(s.place)).toMatchObject({ ok: false, failure: "unreachable" });
    s.github.unreachableFor.clear();
    s.github.rateLimitedFor.add(7);
    expect(await s.github.createScaleSet(s.place, { name: "arm", runnerGroupId: s.groupId })).toMatchObject({ ok: false, failure: "rate_limited" });
    s.github.rateLimitedFor.clear();
    s.github.installations[0]!.suspended = true;
    expect(await s.github.connect(s.place)).toMatchObject({ ok: false, failure: "gone" });
    s.github.installations[0]!.suspended = false;
    s.github.unreachable = true;
    expect(await s.github.connect(s.place)).toMatchObject({ ok: false, failure: "unreachable", status: 0 });
    expect(s.fake.scaleSets.size).toBe(0);
  });
});

/** Reads and acknowledges everything that waits, through the real port. */
async function drain(s: Awaited<ReturnType<typeof setup>>, session: ScaleSetSession, from = 0, maxCapacity = 10) {
  const entries: string[] = [];
  const ids: string[] = [];
  let statistics = null as ScaleSetStatistics | null;
  let last = from;
  for (let message = value(await poll(s, session, last, maxCapacity)); message; message = value(await poll(s, session, last, maxCapacity))) {
    for (const job of message.jobs) {
      entries.push(job.type === "completed" ? `completed:${job.result}:${job.runnerId}:${job.runnerName}` : job.type === "started" ? `started:${job.runnerName}` : job.type);
      ids.push(job.requestId);
    }
    statistics = message.statistics;
    last = message.messageId;
    value(await s.github.acknowledge(session, last));
  }
  return { entries, ids, statistics, last };
}

describe("the in-memory Actions service, jobs assigned directly (JobAssigned first, nothing to take)", () => {
  test("a job is assigned without being announced, as far as the reported capacity goes; with capacity 0 nothing of it is visible", async () => {
    const s = await setup();
    const { id, session } = await open(s);
    // Before any poll no capacity is on offer.
    const jobs = s.fake.queueJobs("octo/private-repo", "arm", 3);
    expect(jobs.map((job) => job.state)).toEqual(["waiting", "waiting", "waiting"]);
    expect(value(await poll(s, session, 0, 0))).toBeNull();
    expect(s.fake.statistics(id)).toEqual({ totalAvailableJobs: 0, totalAcquiredJobs: 0, totalAssignedJobs: 0, totalRunningJobs: 0, totalRegisteredRunners: 0, totalBusyRunners: 0, totalIdleRunners: 0 });

    const first = await drain(s, session, 0, 2);
    expect(first.entries).toEqual(["assigned", "assigned"]);
    // The request id of a directly assigned job names nothing.
    expect(first.ids).toEqual(["0", "0"]);
    expect(first.statistics).toMatchObject({ available: 0, acquired: 0, assigned: 2, running: 0 });
    expect(jobs.map((job) => job.state)).toEqual(["assigned", "assigned", "waiting"]);
    // No acquire call was part of it, and one that names 0 takes nothing and changes nothing.
    expect(s.fake.requests.some((request) => request.path.endsWith("/acquirejobs"))).toBe(false);
    expect(value(await s.github.acquireJobs(session, ["0"]))).toEqual([]);
    expect(jobs.map((job) => job.state)).toEqual(["assigned", "assigned", "waiting"]);
    // More capacity, and the third comes.
    expect((await drain(s, session, first.last, 3)).entries).toEqual(["assigned"]);
    expect(s.fake.violations).toEqual([]);
  });

  test("with the job's own request id in its messages, an acquire call for an assigned job is a no-op that returns the id", async () => {
    const s = await setup();
    s.fake.directRequestIds = "own";
    const { session } = await open(s);
    value(await poll(s, session, 0, 1));
    const job = s.fake.queueJob("octo/private-repo", "arm");
    expect(job.state).toBe("assigned");
    const seen = await drain(s, session, 0, 1);
    expect(seen.ids).toEqual([job.requestId]);
    expect(exceedsSafeInteger(seen.ids[0]!)).toBe(true);
    expect(value(await s.github.acquireJobs(session, [job.requestId]))).toEqual([job.requestId]);
    expect(s.fake.statistics(session.scaleSetId)).toMatchObject({ totalAcquiredJobs: 0, totalAssignedJobs: 1 });
  });

  test("an assigned job that gets no runner is taken back with a canceled completion that names no runner, and assigned again, three times at most", async () => {
    const s = await setup();
    Object.assign(s.fake, { unassignAfterMs: 5 * 60_000, reassignDelayMs: 60_000 });
    const { session } = await open(s);
    value(await poll(s, session, 0, 1));
    const job = s.fake.queueJob("octo/private-repo", "arm");
    let seen = await drain(s, session, 0, 1);
    expect(seen.entries).toEqual(["assigned"]);
    for (let round = 1; round <= 3; round++) {
      s.advance(5 * 60_000);
      // Taken back at once; assigned again only after the delay, which grows with each round.
      const back = value(await poll(s, session, seen.last, 1))!;
      expect(back.jobs.map((entry) => (entry.type === "completed" ? [entry.result, entry.runnerId, entry.runnerName, entry.requestId] : entry.type))).toEqual([["canceled", 0, "", "0"]]);
      expect(back.statistics).toMatchObject({ assigned: 0, available: 0 });
      value(await s.github.acknowledge(session, back.messageId));
      expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "waiting", requeues: round, notBefore: s.fake.now() + round * 60_000 });
      s.advance(round * 60_000);
      seen = await drain(s, session, back.messageId, 1);
      expect(seen.entries).toEqual(["assigned"]);
    }
    s.advance(60 * 60_000);
    expect((await drain(s, session, seen.last, 1)).entries).toEqual([]);
    expect(s.fake.jobs.get(job.requestId)!.state).toBe("assigned");
    expect(s.fake.requests.some((request) => request.path.endsWith("/acquirejobs"))).toBe(false);
  });

  test("a runner started from the scale set's configuration takes the assigned job, also one that was taken back before the runner was up", async () => {
    const s = await setup();
    Object.assign(s.fake, { unassignAfterMs: 3 * 60_000, reassignDelayMs: 2 * 60_000, jobRunsMs: 45_000 });
    const { id, session } = await open(s);
    value(await poll(s, session, 0, 1));
    const job = s.fake.queueJob("octo/private-repo", "arm");
    const registration = value(await s.github.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    // The runner takes four minutes to come up: by then the assignment is gone.
    s.advance(4 * 60_000);
    const runner = s.fake.runnerOnline(registration.jitConfig);
    expect(runner.job).toBeNull();
    expect(s.fake.jobs.get(job.requestId)!.state).toBe("waiting");
    // It idles until GitHub assigns the job again, two minutes on, and then takes it.
    s.advance(2 * 60_000);
    const seen = await drain(s, session, 0, 1);
    expect(seen.entries).toEqual(["assigned", "completed:canceled:0:", "assigned", "started:rm-a", `completed:succeeded:${runner.id}:rm-a`]);
    expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "completed", result: "succeeded", requeues: 1 });
    expect(s.fake.runners.size).toBe(0);
    expect(seen.statistics).toMatchObject({ assigned: 0, running: 0, registered: 0 });
  });

  test("nobody listens: nothing is assigned; a new session's first poll with capacity brings the job; a job cancelled before that ends in silence", async () => {
    const s = await setup();
    const { id, session } = await open(s);
    value(await poll(s, session, 0, 1));
    value(await s.github.closeSession(s.place, id, session.sessionId));
    const waiting = s.fake.queueJob("octo/private-repo", "arm");
    const cancelled = s.fake.queueJob("octo/private-repo", "arm");
    s.advance(10 * 60_000);
    expect([waiting.state, cancelled.state]).toEqual(["waiting", "waiting"]);
    s.fake.cancelJob(cancelled.requestId);
    const next = value(await s.github.openSession(s.place, id, "test"));
    expect(next.statistics).toMatchObject({ assigned: 0, available: 0 });
    expect((await drain(s, next, 0, 5)).entries).toEqual(["assigned"]);
    // Deleting the scale set gives a job it had not started back.
    value(await s.github.deleteScaleSet(s.place, id));
    expect(s.fake.jobs.get(waiting.requestId)!.state).toBe("unrouted");
  });

  test("the boundary holds in this flow too: a job of a repository outside the group is assigned to no scale set", async () => {
    const s = await setup();
    const { session } = await open(s);
    s.github.repos.push({ id: 3, fullName: "octo/other-private", private: true });
    value(await poll(s, session, 0, 5));
    expect(s.fake.queueJob("octo/other-private", "arm").state).toBe("unrouted");
    expect((await drain(s, session, 0, 5)).entries).toEqual([]);
    s.fake.boundaryLeaks = true;
    expect(s.fake.queueJob("octo/other-private", "arm").state).toBe("assigned");
  });

  test("the flow is each job's own: one queued while jobs were announced stays to be taken after the switch", async () => {
    const s = await setup("available-first");
    const { session } = await open(s);
    value(await poll(s, session, 0, 5));
    const announced = s.fake.queueJob("octo/private-repo", "arm");
    s.fake.flow = "assigned-directly";
    const direct = s.fake.queueJob("octo/private-repo", "arm");
    const seen = await drain(s, session, 0, 5);
    expect(seen.entries).toEqual(["available", "assigned"]);
    expect(seen.ids).toEqual([announced.requestId, "0"]);
    expect(value(await s.github.acquireJobs(session, [announced.requestId]))).toEqual([announced.requestId]);
    expect([announced.state, direct.state]).toEqual(["assigned", "assigned"]);
  });
});

describe("the stand-in refuses what GitHub's client would not send", () => {
  const admin = async (s: Awaited<ReturnType<typeof setup>>) => {
    value(await s.github.connect(s.place));
    const token = s.fake.secrets.find((secret) => secret.split(".").length === 3)!;
    const tenant = [...(s.fake as unknown as { tenants: Map<string, unknown> }).tenants.keys()][0]!;
    return { token, url: (path: string) => `${s.fake.origin}/t/${tenant}/${path}` };
  };
  const UA = userAgent({ version: "t" });

  test.each([
    ["no api-version", "_apis/runtime/runnergroups/", { "Content-Type": "application/json", "User-Agent": UA }],
    ["no Content-Type", "_apis/runtime/runnergroups/?api-version=6.0-preview", { "User-Agent": UA }],
    ["no User-Agent", "_apis/runtime/runnergroups/?api-version=6.0-preview", { "Content-Type": "application/json", "User-Agent": "" }],
  ])("%s", async (_, path, headers) => {
    const s = await setup();
    const { token, url } = await admin(s);
    const response = await s.fake.fetch(url(path), { headers: { Authorization: `Bearer ${token}`, ...headers } });
    expect(response.status).toBe(400);
    expect(s.fake.violations).toHaveLength(1);
  });

  test("a create body without labels of type System or without RunnerSetting; a token in the wrong scheme", async () => {
    const s = await setup();
    const { token, url } = await admin(s);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": UA };
    const create = (body: object) => s.fake.fetch(url("_apis/runtime/runnerscalesets?api-version=6.0-preview"), { method: "POST", headers, body: JSON.stringify(body) });
    expect((await create({ name: "a", runnerGroupId: 1, labels: [{ name: "a" }], RunnerSetting: {} })).status).toBe(400);
    expect((await create({ name: "a", runnerGroupId: 1, labels: [{ type: "System", name: "a" }] })).status).toBe(400);
    expect((await s.fake.fetch(url("_apis/runtime/runnergroups/?api-version=6.0-preview"), { headers: { ...headers, Authorization: `RemoteAuth ${token}` } })).status).toBe(400);
    expect(s.fake.violations).toHaveLength(3);
    expect(s.fake.scaleSets.size).toBe(0);
  });

  test("a token of another kind is not accepted: the admin token on a queue, an unknown token on the service", async () => {
    const s = await setup();
    const { id, session } = await open(s);
    const { token, url } = await admin(s);
    const headers = { "Content-Type": "application/json", "User-Agent": UA };
    expect((await s.fake.fetch(url("_apis/runtime/runnergroups/?api-version=6.0-preview"), { headers: { ...headers, Authorization: "Bearer not-a-token" } })).status).toBe(401);
    // Taking jobs with the admin token is not what the client does.
    const acquire = await s.fake.fetch(url(`_apis/runtime/runnerscalesets/${id}/acquirejobs?api-version=6.0-preview`), { method: "POST", headers: { ...headers, Authorization: `Bearer ${token}` }, body: "[1]" });
    expect(acquire.status).toBe(400);
    expect(s.fake.sessions.has(session.sessionId)).toBe(true);
  });

  test("with the strict switch, only the Go client's shapes pass (what L-03 asks of GitHub)", async () => {
    const s = await setup();
    s.fake.requireGoShapes = true;
    // The in-memory port sends the Go shapes, and passes.
    const { id } = await open(s);
    const { token, url } = await admin(s);
    const plain = { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "running-man/0" };
    expect((await s.fake.fetch(url("_apis/runtime/runnergroups/?api-version=6.0-preview"), { headers: plain })).status).toBe(400);
    const go = { ...plain, "User-Agent": UA };
    const body = { name: "b", runnerGroupId: 1, labels: [{ type: "System", name: "b" }], RunnerSetting: { disableUpdate: true } };
    expect((await s.fake.fetch(url("_apis/runtime/runnerscalesets?api-version=6.0-preview"), { method: "POST", headers: go, body: JSON.stringify(body) })).status).toBe(400);
    expect((await s.fake.fetch(url("_apis/runtime/runnerscalesets?api-version=6.0-preview"), { method: "POST", headers: go, body: JSON.stringify({ ...body, createdOn: "0001-01-01T00:00:00Z" }) })).status).toBe(200);
    expect((await s.fake.fetch(url(`_apis/runtime/runnerscalesets/${id + 1}/sessions?api-version=6.0-preview`), { method: "POST", headers: go, body: '{"ownerName":"x"}' })).status).toBe(400);
    // Refusals of the strict switch are GitHub's choice, not a broken request.
    expect(s.fake.violations).toEqual([]);
  });
});

// What nobody has measured (011 T055): each is a setting of the stand-in, and each is played both ways here, so
// that the server's handling is tried against either answer GitHub may turn out to give.
describe("the stand-in's settings for what has not been measured", () => {
  async function quiet(flow: FakeFlow = "assigned-directly") {
    const s = await setup(flow);
    // An empty poll answers at once and lets no time pass.
    s.fake.wait = async () => {};
    return s;
  }
  async function takenBackThrice(after: "waits" | "assigned-again" | "fails") {
    const s = await quiet();
    Object.assign(s.fake, { unassignAfterMs: 60_000, reassignDelayMs: 0, afterThirdTakeBack: after });
    const { session } = await open(s);
    value(await poll(s, session, 0, 1));
    const job = s.fake.queueJob("octo/private-repo", "arm");
    let last = (await drain(s, session, 0, 1)).last;
    for (let round = 1; round <= 3; round++) {
      s.advance(60_000);
      const seen = await drain(s, session, last, 1);
      expect(seen.entries).toEqual(["completed:canceled:0:", "assigned"]);
      last = seen.last;
    }
    expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "assigned", requeues: 3 });
    s.advance(60_000);
    return { s, session, job, after: await drain(s, session, last, 1) };
  }

  test("after the third take-back, by default the job stays assigned and is not taken back again", async () => {
    const { s, job, after } = await takenBackThrice("waits");
    expect(after.entries).toEqual([]);
    expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "assigned", requeues: 3 });
  });

  test("after the third take-back, the other way: it goes on being taken back and assigned", async () => {
    const { s, job, after } = await takenBackThrice("assigned-again");
    expect(after.entries).toEqual(["completed:canceled:0:", "assigned"]);
    expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "assigned", requeues: 4 });
  });

  test("after the third take-back, the third way: the job ends, failed, and nothing is assigned", async () => {
    const { s, job, after } = await takenBackThrice("fails");
    expect(after.entries).toEqual(["completed:failed:0:"]);
    expect(after.statistics).toMatchObject({ assigned: 0 });
    expect(s.fake.jobs.get(job.requestId)).toMatchObject({ state: "completed", result: "failed" });
  });

  test("the capacity holds jobs back by default; the other way every waiting job is assigned whatever was reported", async () => {
    const held = await quiet();
    const a = await open(held);
    held.fake.queueJobs("octo/private-repo", "arm", 3);
    expect((await drain(held, a.session, 0, 1)).entries).toEqual(["assigned"]);

    const free = await quiet();
    free.fake.capacityHoldsJobs = false;
    const b = await open(free);
    free.fake.queueJobs("octo/private-repo", "arm", 3);
    const seen = await drain(free, b.session, 0, 0);
    expect(seen.entries).toEqual(["assigned", "assigned", "assigned"]);
    expect(seen.statistics).toMatchObject({ assigned: 3 });
  });

  test("a job the capacity holds back is in no total by default; the other way it is counted as available", async () => {
    const s = await quiet();
    const { id, session } = await open(s);
    s.fake.queueJobs("octo/private-repo", "arm", 2);
    expect(value(await poll(s, session, 0, 0))).toBeNull();
    expect(s.fake.statistics(id)).toMatchObject({ totalAvailableJobs: 0, totalAssignedJobs: 0 });
    s.fake.totalsCountHeldJobs = true;
    expect(s.fake.statistics(id)).toMatchObject({ totalAvailableJobs: 2, totalAssignedJobs: 0 });
  });

  test("a raised capacity counts at once by default; the other way only after the delay, and a lowered one always at once", async () => {
    const s = await quiet();
    s.fake.capacityRaiseDelayMs = 30_000;
    const { session } = await open(s);
    value(await poll(s, session, 0, 1));
    s.advance(30_000);
    s.fake.queueJobs("octo/private-repo", "arm", 3);
    const first = await drain(s, session, 0, 1);
    expect(first.entries).toEqual(["assigned"]);
    // Raised to 3: nothing more for 30 seconds.
    expect((await drain(s, session, first.last, 3)).entries).toEqual([]);
    s.advance(29_000);
    expect((await drain(s, session, first.last, 3)).entries).toEqual([]);
    s.advance(1_000);
    expect((await drain(s, session, first.last, 3)).entries).toEqual(["assigned", "assigned"]);
  });

  test("jobs queued while nobody listened are assigned to the next session by default", async () => {
    const s = await quiet();
    const { id, session } = await open(s);
    value(await s.github.closeSession(s.place, id, session.sessionId));
    s.fake.queueJobs("octo/private-repo", "arm", 2);
    const again = value(await s.github.openSession(s.place, id, "test"));
    expect((await drain(s, again, 0, 5)).entries).toEqual(["assigned", "assigned"]);
  });

  test("the other way: they stay unassigned until another job is queued for the scale set", async () => {
    const s = await quiet();
    s.fake.assignAfterGap = false;
    const { id, session } = await open(s);
    value(await s.github.closeSession(s.place, id, session.sessionId));
    const lost = s.fake.queueJobs("octo/private-repo", "arm", 2);
    const again = value(await s.github.openSession(s.place, id, "test"));
    const seen = await drain(s, again, 0, 5);
    expect(seen.entries).toEqual([]);
    expect(again.statistics).toMatchObject({ assigned: 0 });
    expect(lost.map((job) => job.state)).toEqual(["waiting", "waiting"]);
    // Something new is queued while somebody listens: all three come.
    s.fake.queueJob("octo/private-repo", "arm");
    expect((await drain(s, again, seen.last, 5)).entries).toEqual(["assigned", "assigned", "assigned"]);
  });

  test("a job keeps the id its messages carry across a take-back by default; the other way it comes back under a new one", async () => {
    for (const stable of [true, false]) {
      const s = await quiet();
      Object.assign(s.fake, { unassignAfterMs: 60_000, reassignDelayMs: 0, stableJobIdAcrossTakeBack: stable });
      const { session } = await open(s);
      value(await poll(s, session, 0, 1));
      s.fake.queueJob("octo/private-repo", "arm");
      const first = value(await poll(s, session, 0, 1))!;
      value(await s.github.acknowledge(session, first.messageId));
      s.advance(60_000);
      const ids: string[] = [first.jobs[0]!.jobId];
      let last = first.messageId;
      for (let message = value(await poll(s, session, last, 1)); message; message = value(await poll(s, session, last, 1))) {
        ids.push(...message.jobs.map((job) => job.jobId));
        last = message.messageId;
        value(await s.github.acknowledge(session, last));
      }
      // Assigned, taken back (still under the first id), assigned again.
      expect(ids).toHaveLength(3);
      expect(ids[1]).toBe(ids[0]!);
      expect(ids[2] === ids[0]).toBe(stable);
    }
  });

  test("a scale set's runner is in the REST list of its group, by default under the id its configuration gave; the other way under another", async () => {
    const s = await quiet();
    const { id } = await open(s);
    const registration = value(await s.github.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    const where = { kind: "organization" as const, installationId: 7, org: "octo", groupId: s.groupId };
    expect((await s.github.listRunners(where)).map((runner) => [runner.id, runner.name, runner.status])).toEqual([[registration.runnerId, "rm-a", "offline"]]);
    s.fake.restRunnerIdOffset = 500_000;
    expect((await s.github.listRunners(where)).map((runner) => [runner.id, runner.name])).toEqual([[registration.runnerId + 500_000, "rm-a"]]);
    expect(await s.github.getRunner(where, registration.runnerId + 500_000)).toMatchObject({ id: registration.runnerId + 500_000, status: "offline" });
    expect(await s.github.getRunner(where, registration.runnerId)).toBeNull();
    s.fake.runnersInRestList = false;
    expect(await s.github.listRunners(where)).toEqual([]);
  });

  test("REST shows a scale set's job as a workflow job of its repository, under an id that is not the message's; the runner's name finds it", async () => {
    const s = await quiet();
    s.fake.jobRunsMs = null;
    const { id, session } = await open(s);
    value(await poll(s, session, 0, 1));
    const job = s.fake.queueJob("octo/private-repo", "arm");
    const registration = value(await s.github.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    s.github.goOnline("rm-a");
    expect(s.fake.jobs.get(job.requestId)!.state).toBe("running");
    const found = await s.github.findJobForRunner({ kind: "repository", installationId: 7, repoFullName: "octo/private-repo" }, "rm-a");
    expect(found).toMatchObject({ runId: Number(job.runId), conclusion: null });
    expect(String(found!.jobId)).not.toBe(job.jobId);
    expect(registration.runnerId).toBeGreaterThan(0);
    s.fake.finishJob(job.requestId);
    expect(await s.github.findJobForRunner({ kind: "repository", installationId: 7, repoFullName: "octo/private-repo" }, "rm-a")).toMatchObject({ conclusion: "success" });
  });
});
