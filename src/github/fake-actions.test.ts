/**
 * The in-memory GitHub, as far as scale sets go: `FakeGitHub` answers the scale set calls through
 * the real port and a stand-in that speaks the wire, with no socket and no waiting.
 */
import { describe, expect, test } from "bun:test";
import { exceedsSafeInteger } from "../../shared/bigids";
import { userAgent } from "../../shared/scale-set-wire";
import { FakeGitHub } from "./fake";
import type { ScaleSetPlace, ScaleSetRefusal, ScaleSetSession } from "./scale-sets";

async function setup() {
  let now = 1_800_000_000_000;
  const github = new FakeGitHub();
  github.now = () => now;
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

describe("the in-memory Actions service", () => {
  test("an empty poll is held for about 50 seconds of the stand-in's own time, and takes none of ours", async () => {
    const s = await setup();
    const { session } = await open(s);
    const before = s.fake.now();
    expect(value(await poll(s, session))).toBeNull();
    expect(s.fake.now() - before).toBe(50_000);
    expect(s.fake.violations).toEqual([]);
  });

  test("the boundary: a job of a repository the runner group does not let in is told to no scale set", async () => {
    const s = await setup();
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
    const s = await setup();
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
    const s = await setup();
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
    const s = await setup();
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
    const s = await setup();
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
    const s = await setup();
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
