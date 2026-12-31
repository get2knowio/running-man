/**
 * After a stop, a crash or a lost session (011 slice B1, T034 and T035): open a session, read GitHub's totals,
 * start the difference. SIMULATED against the stand-in; nothing here was validated live.
 */
import { describe, expect, test } from "bun:test";
import { getScaleSet, getScaleSetJob, listScaleSetEvents, listScaleSetJobs } from "../../src/db/scale-sets";
import { FAILURES_BEFORE_REOPEN } from "../../src/core/scale-set-session";
import { claim, pollMac, report } from "../support";
import { ACME } from "../targets-support";
import { finish, NAME, restart, runnersOf, theSet, turn, viewOf, withScaleSet, type S } from "../scale-set-support";

const MIN = 60_000;
const configurations = (s: Pick<S, "h">) => s.h.github.actions.requests.filter((request) => request.path.includes("generatejitconfig")).length;
/** Every host asks, is told, and does nothing about it: in contact, and not starting anything. */
async function askOnly(s: Pick<S, "h" | "f" | "maximum">) {
  const told = [];
  for (const host of s.f.hosts()) told.push(await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id)));
  return told;
}
const events = (s: Pick<S, "h">) => listScaleSetEvents(s.h.db, theSet(s.h).id).map((event) => event.type);
/** Runs until the job is over, and says how many runners ever lived at once. */
async function toTheEnd(s: S, requestId: string): Promise<number> {
  let most = 0;
  // Long enough for the longest wait after launches that failed (five minutes).
  for (let i = 0; i < 40; i++) {
    s.h.clock.advance(10_000);
    await turn(s);
    most = Math.max(most, runnersOf(s.h).length);
    if (s.h.github.actions.jobs.get(requestId)!.state === "running") break;
  }
  expect(s.h.github.actions.jobs.get(requestId)!.state).toBe("running");
  await finish(s, requestId);
  await turn(s);
  return most;
}

for (const flow of ["assigned-directly", "available-first"] as const) {
  describe(`the server killed at each step from the totals to the configuration, ${flow === "assigned-directly" ? "a job assigned by GitHub" : "a job announced first"} (SIMULATED)`, () => {
    /** The session has read that a job is assigned: one message, or for an announced job the announcement, the taking and the assignment. */
    const heard = async (s: S) => {
      await s.service.stepAll();
      if (flow === "available-first") await s.service.stepAll();
    };
    /** Each step leaves the server at one more point of the way; the kill comes right after it. */
    const STEPS: Record<string, (s: S) => Promise<void>> = {
      "the message is recorded and acknowledged, and no runner row is written yet": async (s) => {
        await heard(s);
      },
      "the runner row is written and its host has not asked": async (s) => {
        await heard(s);
        await s.h.reconciler.tick();
        expect(runnersOf(s.h)[0]).toMatchObject({ state: "requested" });
      },
      "the configuration was returned to the host and its runner is not online yet": async (s) => {
        await heard(s);
        await s.h.reconciler.tick();
        const online = s.h.github.goOnline;
        s.h.github.goOnline = () => {};
        for (const host of s.f.hosts()) await s.f.work(host);
        s.h.github.goOnline = online;
        expect(runnersOf(s.h)[0]).toMatchObject({ state: "starting" });
        expect(configurations(s)).toBe(1);
      },
      "the runner is online and has the job": async (s) => {
        await turn(s, 2);
        expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
      },
    };
    for (const [name, step] of Object.entries(STEPS)) {
      test(`${name}: after the restart the job runs once, on one runner, and nothing is left registered`, async () => {
        let s = await withScaleSet();
        s.h.github.actions.flow = flow;
        s.h.github.actions.jobRunsMs = null;
        const job = s.h.github.actions.queueJob("acme/api", NAME);
        await step(s);
        const sessionBefore = theSet(s.h).sessionId;
        s = restart(s);
        // A runner that was online keeps its job; its host says what it has when the new server asks.
        if (name.startsWith("the runner is online")) {
          await turn(s, 2);
          expect(runnersOf(s.h)).toHaveLength(1);
          expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
          await finish(s, job.requestId);
        } else {
          // A runner that was already given its configuration comes up after the restart, as it would have anyway.
          const pending = runnersOf(s.h).find((runner) => runner.github_runner_id !== null);
          if (pending) s.h.github.goOnline(pending.name);
          const most = await toTheEnd(s, job.requestId);
          expect(most).toBe(1);
          // No second configuration was asked for a job that already had its runner.
          if (pending) expect(configurations(s)).toBe(1);
        }
        // The session the dead process left was closed by its remembered id before a new one was opened.
        expect(events(s)).toContain("remembered_session_closed");
        expect(theSet(s.h).sessionId).not.toBe(sessionBefore);
        expect(s.h.github.actions.sessions.size).toBe(1);
        // One runner ran the job; none is live; nothing is left registered at GitHub.
        expect(runnersOf(s.h)).toEqual([]);
        expect(runnersOf(s.h, false).filter((runner) => runner.state === "finished" && runner.job_id !== null)).toHaveLength(1);
        expect(s.h.github.actions.runners.size).toBe(0);
        const rows = listScaleSetJobs(s.h.db, theSet(s.h).id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ state: "completed", result: "succeeded", takeBacks: 0 });
        expect(s.h.github.actions.violations).toEqual([]);
      });
    }

    test("a message delivered again after a crash before its acknowledgement leaves the same record and starts nothing twice", async () => {
      let s = await withScaleSet();
      s.h.github.actions.flow = flow;
      const set = theSet(s.h);
      const job = s.h.github.actions.queueJob("acme/api", NAME);
      // The acknowledgement never arrives: the process dies between the commit and the DELETE.
      s.h.github.actions.inject.push({ when: (request, url) => request.method === "DELETE" && url.pathname.startsWith("/q/"), respond: "hang" });
      const dying = s.service.step(set.id);
      await Bun.sleep(0);
      void dying.catch(() => undefined);
      const recorded = JSON.stringify(listScaleSetJobs(s.h.db, set.id).map((row) => ({ ...row, lastSeenAt: 0 })));
      expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
      s = restart(s);
      await s.service.stepAll();
      // The same message came again: the same row, not a second one, and no take-back counted.
      expect(JSON.stringify(listScaleSetJobs(s.h.db, set.id).map((row) => ({ ...row, lastSeenAt: 0 })))).toBe(recorded);
      const most = await toTheEnd(s, job.requestId);
      expect(most).toBe(1);
      expect(configurations(s)).toBe(1);
      expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "completed", takeBacks: 0 });
    });
  });
}

describe("the first totals after a gap are the truth (SIMULATED)", () => {
  test("a job assigned while the server was down gets its runner from the totals alone, before any message about it", async () => {
    let s = await withScaleSet();
    await turn(s);
    // The server stops; its session stays open at GitHub, so GitHub goes on assigning to it.
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    expect(s.h.github.actions.jobs.get(job.requestId)!.state).toBe("assigned");
    // The message that said so is lost with the dead process's session: only the totals will tell.
    s.h.github.actions.scaleSets.get(theSet(s.h).githubId!)!.queue = [];
    s.h.clock.advance(3 * MIN);
    s = restart(s);
    await s.service.stepAll();
    expect(getScaleSet(s.h.db, theSet(s.h).id)!.statistics).toMatchObject({ assigned: 1 });
    expect(listScaleSetJobs(s.h.db, theSet(s.h).id)).toEqual([]);
    // The hosts say what they have, as after any restart; then the difference is started.
    await turn(s);
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(events(s)).toContain("totals_differ");
    // The gap was long enough to be written down.
    expect(events(s)).toContain("gap");
    await toTheEnd(s, job.requestId);
    expect(runnersOf(s.h, false).filter((runner) => runner.job_id !== null)).toHaveLength(1);
  });

  test("a job that was assigned and went away while nobody listened: its row is closed as gone, and nothing is started for it", async () => {
    let s = await withScaleSet({ maximum: 2 });
    s.h.github.actions.capacityHoldsJobs = false;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s);
    const set = theSet(s.h);
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "assigned" });
    // The server is down; the job is cancelled; the session it left is forgotten by GitHub with its messages.
    for (const session of [...s.h.github.actions.sessions.keys()]) s.h.github.actions.sessions.delete(session);
    s.h.github.actions.scaleSets.get(set.githubId!)!.queue = [];
    s.h.github.actions.jobs.get(job.requestId)!.state = "completed";
    s.h.clock.advance(5 * MIN);
    s = restart(s);
    await turn(s, 2);
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "gone" });
    expect(events(s)).toContain("jobs_gone");
    expect(runnersOf(s.h, false)).toEqual([]);
  });

  test("jobs queued during the gap, should GitHub not assign them when a session opens again: nothing is started on a guess, and the next job brings them", async () => {
    let s = await withScaleSet();
    s.h.github.actions.assignAfterGap = false;
    const set = theSet(s.h);
    // A clean stop: the session is closed, nobody listens.
    await s.service.shutdown();
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect(getScaleSet(s.h.db, set.id)!.sessionId).toBeNull();
    const lost = s.h.github.actions.queueJobs("acme/api", NAME, 2);
    s.h.clock.advance(4 * MIN);
    s = restart(s);
    await turn(s, 3);
    expect(events(s)).toContain("gap");
    expect((await viewOf(s.h)).totals).toMatchObject({ assigned: 0 });
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(lost.map((job) => s.h.github.actions.jobs.get(job.requestId)!.state)).toEqual(["waiting", "waiting"]);
    // Another job is queued: GitHub looks again, and each of the three gets a runner as slots allow.
    s.h.github.actions.queueJob("acme/web", NAME);
    await turn(s, 3);
    expect(runnersOf(s.h).length).toBeGreaterThanOrEqual(1);
    expect(runnersOf(s.h).length).toBeLessThanOrEqual(2);
  });
});

describe("a session that is lost (SIMULATED)", () => {
  test("three failures in a row: the session is dropped and opened again, the remembered one closed first, and what runs is untouched", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const set = theSet(s.h);
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
    const first = getScaleSet(s.h.db, set.id)!.sessionId;

    // GitHub stops answering for the organization. Three failed polls in a row, and the session is given up: the
    // number is the contract's, not whatever the code happens to hold.
    expect(FAILURES_BEFORE_REOPEN).toBe(3);
    s.h.github.actions.inject.push(...Array.from({ length: FAILURES_BEFORE_REOPEN }, () => ({ when: (request: Request, url: URL) => request.method === "GET" && url.pathname.startsWith("/q/"), respond: new Response("upstream", { status: 503 }) })));
    for (let i = 0; i < FAILURES_BEFORE_REOPEN; i++) {
      await s.service.step(set.id);
      s.h.clock.advance(MIN);
    }
    expect(events(s)).toContain("session_lost");
    expect((await viewOf(s.h)).state).toBe("connecting");
    // While it is away nothing is started and the running job's runner is left alone.
    await s.h.reconciler.tick();
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });

    s.h.clock.advance(MIN);
    await turn(s, 2);
    expect((await viewOf(s.h)).state).toBe("listening");
    expect(getScaleSet(s.h.db, set.id)!.sessionId).not.toBe(first);
    expect(s.h.github.actions.sessions.size).toBe(1);
    expect(runnersOf(s.h)).toHaveLength(1);
    await finish(s, job.requestId);
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "completed" });
    expect(configurations(s)).toBe(1);
  });

  test("a clean shutdown closes the session at GitHub, so the next start has none to wait for", async () => {
    const s = await withScaleSet();
    expect(s.h.github.actions.sessions.size).toBe(1);
    await s.service.shutdown();
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect(getScaleSet(s.h.db, theSet(s.h).id)).toMatchObject({ sessionId: null });
    expect(events(s)).toContain("session_closed");
  });
});

describe("an assignment GitHub takes back (SIMULATED)", () => {
  /** The job is assigned and its runner's host does not come for it, so GitHub takes the assignment back. */
  async function takenBack(env: Record<string, string> = {}, fake: Record<string, unknown> = {}) {
    const s = await withScaleSet({ env });
    Object.assign(s.h.github.actions, { unassignAfterMs: 5 * MIN, reassignDelayMs: 3 * MIN, jobRunsMs: null, ...fake });
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "requested" });
    // `id`: the id the job's first messages carry, which is the key of its record whatever id GitHub gives it later.
    return { s, job, set: theSet(s.h), id: job.jobId };
  }

  test("taken back and assigned again: one row, one take-back counted, and the runner started for the second assignment runs it", async () => {
    const { s, job, set, id } = await takenBack();
    // Nobody claims for five minutes: the launch expires, and GitHub takes the assignment back.
    for (let elapsed = 0; elapsed < 5 * MIN; elapsed += 30_000) {
      s.h.clock.advance(30_000);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await askOnly(s);
    }
    await s.service.stepAll();
    expect(getScaleSetJob(s.h.db, set.id, id)).toMatchObject({ state: "taken_back", takeBacks: 0 });
    expect(events(s)).toContain("taken_back");
    await s.h.reconciler.tick();
    // Nothing is assigned now, so nothing is being started.
    expect((await viewOf(s.h)).totals).toMatchObject({ assigned: 0 });
    s.h.clock.advance(3 * MIN);
    await turn(s, 3);
    // The second assignment came under a new id (the stand-in's default, as reported): it is the same job and the same row.
    expect(job.jobId).not.toBe(id);
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ messageJobId: id, currentJobId: job.jobId, state: "running", takeBacks: 1 });
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
    await finish(s, job.requestId);
    expect(getScaleSetJob(s.h.db, set.id, id)).toMatchObject({ state: "completed", takeBacks: 1 });
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
  });

  /** The host is told to start the runner; before it claims, GitHub takes the assignment back. */
  async function toldThenTakenBack(env: Record<string, string> = {}) {
    const made = await takenBack(env, { unassignAfterMs: 20_000 });
    const { s } = made;
    const host = s.f.hosts()[0]!;
    const [command] = await askOnly(s);
    expect(command.command).toBe("start");
    s.h.clock.advance(20_000);
    await s.service.stepAll();
    expect(getScaleSetJob(s.h.db, made.set.id, made.id)).toMatchObject({ state: "taken_back" });
    return { ...made, host, command, answer: await claim(s.h, host.token, command.runner) };
  }

  test("a host that claims after the take-back is refused by default: nothing is registered for a job GitHub no longer counts", async () => {
    const { s, job, answer } = await toldThenTakenBack();
    expect(answer.status).toBe(409);
    const [runner] = runnersOf(s.h, false);
    expect(runner).toMatchObject({ state: "failed", github_runner_id: null });
    expect(runner!.state_reason).toStartWith("no_job_assigned:");
    expect(configurations(s)).toBe(0);
    expect(s.h.github.actions.jobs.get(job.requestId)!.state).toBe("waiting");
  });

  test("with SCALE_SET_CLAIM_AFTER_TAKE_BACK=register it is registered, waits, and runs the job when GitHub assigns it again", async () => {
    const { s, job, set, host, command, answer } = await toldThenTakenBack({ SCALE_SET_CLAIM_AFTER_TAKE_BACK: "register", SCALE_SET_IDLE_WITHDRAW_SECONDS: "600" });
    expect(answer.status).toBe(200);
    await report(s.h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
    s.f.running.get(host.hostId)!.push(command.runner);
    s.h.github.goOnline(command.runner.name);
    await turn(s);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "waiting" });
    expect(configurations(s)).toBe(1);
    // Three minutes on GitHub assigns the job again, and the runner that waited takes it. No second runner is started.
    s.h.github.actions.unassignAfterMs = 5 * MIN;
    s.h.clock.advance(3 * MIN);
    await turn(s, 2);
    expect(s.h.github.actions.jobs.get(job.requestId)!.state).toBe("running");
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(configurations(s)).toBe(1);
    await finish(s, job.requestId);
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "completed", takeBacks: 1 });
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
  });

  for (const after of ["stays", "assigned-again", "fails"] as const) {
    test(`after the third assignment, should the job ${after === "stays" ? "stay assigned (as reported)" : after === "assigned-again" ? "go on being taken back and assigned" : "end as failed"}: never more than one runner for it, and the record says what happened`, async () => {
      const { s, job, set, id } = await takenBack({}, { unassignAfterMs: 2 * MIN, reassignDelayMs: 0, afterThirdAssignment: after });
      let most = 0;
      // The host stays in contact and starts nothing it is told to, for a long time.
      for (let elapsed = 0; elapsed < 16 * MIN; elapsed += 30_000) {
        s.h.clock.advance(30_000);
        await s.service.stepAll();
        await s.h.reconciler.tick();
        await askOnly(s);
        most = Math.max(most, runnersOf(s.h).length);
      }
      expect(most).toBeLessThanOrEqual(1);
      expect(configurations(s)).toBe(0);
      const row = getScaleSetJob(s.h.db, set.id, job.jobId)!;
      // One job, one record, under its first id, whatever ids its assignments came under.
      expect(row.messageJobId).toBe(id);
      expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
      if (after === "fails") {
        expect(row).toMatchObject({ state: "completed", result: "failed", takeBacks: 2 });
        await s.h.reconciler.tick();
        for (let i = 0; i < 6; i++) {
          s.h.clock.advance(30_000);
          await s.service.stepAll();
          await s.h.reconciler.tick();
          await askOnly(s);
        }
        expect(runnersOf(s.h)).toEqual([]);
      } else {
        // Three assignments are two take-backs; where GitHub goes on, more.
        if (after === "stays") expect(row).toMatchObject({ state: "assigned", takeBacks: 2 });
        else expect(row.takeBacks).toBeGreaterThanOrEqual(3);
        expect(["assigned", "taken_back"]).toContain(row.state);
        // The host does as it is told again: the job gets its one runner and runs.
        const most2 = await toTheEnd(s, job.requestId);
        expect(most2).toBe(1);
        expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "completed", result: "succeeded" });
      }
    });
  }
});

describe("trouble with one installation stays with it (SIMULATED)", () => {
  for (const [what, key] of [
    ["GitHub does not answer for the organization", "unreachableFor"],
    ["GitHub limits the organization's requests", "rateLimitedFor"],
  ] as const) {
    test(`${what}: its scale set says so and registers nothing; the other account's standing runner takes its job as ever; afterwards the scale set goes on by itself`, async () => {
      const s = await withScaleSet();
      s.h.github.actions.jobRunsMs = null;
      s.h.github[key].add(ACME);
      const waiting = s.h.github.actions.queueJob("acme/api", NAME);
      for (let i = 0; i < 8; i++) {
        s.h.clock.advance(30_000);
        await turn(s);
      }
      const view = await viewOf(s.h);
      expect(["unreachable", "connecting"]).toContain(view.state);
      expect(view.holdCode).toBeNull();
      // Nothing was registered. At most one launch was begun on the guards as last read, and refused at its claim.
      const begun = runnersOf(s.h, false);
      expect(begun.length).toBeLessThanOrEqual(1);
      for (const runner of begun) {
        expect(runner).toMatchObject({ state: "failed", github_runner_id: null });
        expect(runner.state_reason).toStartWith("github_unavailable:");
      }
      expect(s.h.github.actions.requests.filter((request) => request.path.includes("generatejitconfig"))).toEqual([]);
      // The other account, through another App installation, is served as ever.
      const theirs = s.h.github.queueJob(["self-hosted", "linux", "ARM64"], { repoFullName: "octo/private-repo" });
      s.h.github.matchJobs();
      await turn(s);
      expect(s.h.github.workflowJobs.get(theirs)!.status).toBe("in_progress");
      expect(s.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id IS NULL AND state = 'busy'").get()).toEqual({ n: 1 });

      s.h.github[key].delete(ACME);
      for (let i = 0; i < 12 && s.h.github.actions.jobs.get(waiting.requestId)!.state !== "running"; i++) {
        s.h.clock.advance(60_000);
        await turn(s);
      }
      expect((await viewOf(s.h)).state).toBe("listening");
      expect(s.h.github.actions.jobs.get(waiting.requestId)!.state).toBe("running");
      expect(runnersOf(s.h)).toHaveLength(1);
    });
  }
});

describe("no host of the kind (SIMULATED)", () => {
  test("the only host is out of contact: the scale set says so, offers nothing, and reports no more than what it holds", async () => {
    const s = await withScaleSet();
    const set = theSet(s.h);
    // The host stops polling; the reconciler goes on.
    for (let elapsed = 0; elapsed < 3 * MIN; elapsed += 15_000) {
      s.h.clock.advance(15_000);
      await s.service.stepAll();
      await s.h.reconciler.tick();
    }
    await s.service.stepAll();
    const view = await viewOf(s.h);
    expect(view.state).toBe("no_host");
    expect(view.capacity).toEqual({ reported: 0, offered: 0 });
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(getScaleSet(s.h.db, set.id)!.capacityReported).toBe(0);
  });
});
