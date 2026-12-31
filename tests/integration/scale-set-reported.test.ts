/**
 * The server against the stand-in's DEFAULT play, which is what the operator REPORTED from the full live run of
 * 2026-12-30 (specs/011-scale-sets/evidence/spike-run-2026-12-30-full.md): the capacity is an immediate gate; an
 * assigned job with no runner is taken back after 300 seconds and assigned again at once under a NEW job id; the
 * third assignment stays; a reopened session's first totals count an assigned job as a busy runner; an abandoned
 * session blocks until it is closed by its id.
 *
 * SIMULATED. Reported by the operator, not verified by us, and played by a stand-in: this shows what the server
 * does if GitHub behaves as reported, and nothing about GitHub.
 */
import { describe, expect, test } from "bun:test";
import { getScaleSet, getScaleSetJob, jobIdsOf, listScaleSetEvents, listScaleSetJobs, updateScaleSet } from "../../src/db/scale-sets";
import { recordMessage } from "../../src/core/scale-set-session";
import { pollMac } from "../support";
import { standing, targetOf } from "../targets-support";
import { observeJobs } from "../../src/core/job-observer";
import { exited, finish, NAME, restart, runnersOf, snapshotOf, theSet, turn, viewOf, withScaleSet, type S } from "../scale-set-support";

const SEC = 1000;
const MIN = 60 * SEC;
const fakeOf = (s: Pick<S, "h">) => s.h.github.actions;
const events = (s: Pick<S, "h">) => listScaleSetEvents(s.h.db, theSet(s.h).id).map((event) => event.type);
const count = (s: Pick<S, "h">, type: string) => events(s).filter((event) => event === type).length;
const configurations = (s: Pick<S, "h">) => fakeOf(s).requests.filter((request) => request.path.includes("generatejitconfig")).length;
const sessionCalls = (s: Pick<S, "h">, method: string) => fakeOf(s).requests.filter((request) => request.method === method && /\/sessions(\/|$)/.test(request.path)).length;
/** Every host asks, is told, and does nothing about it: in contact, and not starting anything. */
async function askOnly(s: Pick<S, "h" | "f" | "maximum">) {
  for (const host of s.f.hosts()) await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id));
}
/** Time passes in steps; the session and the reconciler go on; hosts do what `hosts` says. */
async function pass(s: S, ms: number, hosts: "work" | "ask" | "silent", each?: () => Promise<void> | void, step = 10 * SEC) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    s.h.clock.advance(step);
    if (hosts === "work") await turn(s);
    else {
      await s.service.stepAll();
      await s.h.reconciler.tick();
      if (hosts === "ask") await askOnly(s);
      await s.service.stepAll();
    }
    await each?.();
  }
}

describe("the capacity is a real and immediate gate (SIMULATED, as reported for L-06)", () => {
  test("no free slot: 0 is reported, the job is in no message, no total and no record; the moment a slot frees the held poll is ended and the job is assigned and started", async () => {
    // Two slots, both held by standing runners.
    const s = await withScaleSet({ maximum: 2 });
    const fake = fakeOf(s);
    const job = fake.queueJob("acme/api", NAME);
    await pass(s, 5 * MIN, "work");
    expect((await viewOf(s.h)).capacity).toEqual({ reported: 0, offered: 0 });
    expect(job.state).toBe("waiting");
    expect(fake.statistics(theSet(s.h).githubId!)).toMatchObject({ totalAvailableJobs: 0, totalAssignedJobs: 0 });
    expect(listScaleSetJobs(s.h.db, theSet(s.h).id)).toEqual([]);
    expect((await viewOf(s.h)).jobs.noRunner).toEqual({ count: 0, since: null, lastOffer: 0, line: null });
    // Nothing was burnt of the job's three assignments while it could not be served.
    expect(job.requeues).toBe(0);

    // A slot frees: octo is paused, and its standing runner is given up.
    expect((await s.h.operator("PUT", `/api/targets/${targetOf(s.h, "octo").id}`, { paused: true })).status).toBe(200);
    const polls = () => fake.requests.filter((request) => request.method === "GET" && request.path.startsWith("/q/")).length;
    for (let i = 0; i < 12 && job.state !== "running"; i++) {
      s.h.clock.advance(5 * SEC);
      await turn(s);
    }
    expect(job.state).toBe("running");
    // Assigned at the very poll that first carried a capacity of 1: 0 seconds, as reported.
    expect(job.assignedAt! - job.queuedAt).toBeGreaterThan(5 * MIN);
    expect(polls()).toBeGreaterThan(0);
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(job.requeues).toBe(0);
  });

  test("with SCALE_SET_RENEW_POLL as it is by default, a freed slot reaches GitHub at once: the poll that is being held is ended, not left to run out", async () => {
    const s = await withScaleSet({ maximum: 2 });
    const fake = fakeOf(s);
    const set = theSet(s.h);
    // A poll is really held from here on: it ends when a message comes, or when it is ended.
    const waits: Array<() => void> = [];
    fake.wait = (_ms, signal) =>
      new Promise<void>((resolve) => {
        waits.push(resolve);
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    const held = s.service.step(set.id);
    await Bun.sleep(0);
    expect(fake.polling()).toBe(1);
    expect(s.h.core.scaleSets.held.get(set.id)!.pollCapacity).toBe(0);
    const job = fake.queueJob("acme/api", NAME);
    expect(job.state).toBe("waiting");
    // A slot frees while that poll is held with 0.
    expect((await s.h.operator("PUT", `/api/targets/${targetOf(s.h, "octo").id}`, { paused: true })).status).toBe(200);
    let ended = false;
    void held.then(() => void (ended = true));
    for (let i = 0; i < 12 && !ended; i++) {
      s.h.clock.advance(5 * SEC);
      await s.h.reconciler.tick();
      for (const host of s.f.hosts()) await s.f.work(host);
      await s.h.reconciler.tick();
      await Bun.sleep(0);
    }
    // The poll was ended by the server, on the capacity changing: nothing else here could end it.
    expect(ended).toBe(true);
    expect(["renewed", "polled"]).toContain(await held);
    expect(job.state).toBe("waiting");
    fake.wait = async () => {};
    // The next poll carries 1, and the job is assigned in its answer.
    expect(await s.service.step(set.id)).toBe("message");
    expect(job.state).toBe("assigned");
    expect(job.assignedAt).toBe(fake.now());
  });
});

describe("an assigned job with no runner: taken back, given again under a new id, three times in all (SIMULATED, as reported for L-08)", () => {
  /** A job is assigned; the host is in contact and starts nothing it is told to. */
  async function stuck(env: Record<string, string> = {}) {
    const s = await withScaleSet({ env });
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    const job = fake.queueJob("acme/api", NAME);
    const first = job.jobId;
    await s.service.stepAll();
    await s.h.reconciler.tick();
    return { s, fake, job, first, set: theSet(s.h) };
  }

  test("it is ONE job throughout: one record under three ids, one waiting, never canceled, one queued job at GitHub — on the dashboard, in Activity's count and in spend", async () => {
    const { s, fake, job, first, set } = await stuck();
    const ids = new Set([first]);
    let mostRows = 0;
    let mostWaiting = 0;
    const waitingOnPage = new Set<number | null>();
    await pass(s, 16 * MIN, "ask", async () => {
      ids.add(job.jobId);
      await observeJobs(s.h.core);
      const rows = listScaleSetJobs(s.h.db, set.id);
      mostRows = Math.max(mostRows, rows.length);
      const snapshot = await snapshotOf(s.h);
      mostWaiting = Math.max(mostWaiting, snapshot.scaleSets![0]!.jobs.waiting);
      // The home page's count of waiting jobs is the job observer's, from REST: there the job is queued, once.
      const repo = snapshot.landscape!.senders.flatMap((sender) => sender.targets.flatMap((target) => target.repositories)).find((entry) => entry.fullName === "acme/api")!;
      waitingOnPage.add(repo.waiting);
      expect(s.h.github.scaleSetRestJobs("acme/api").map((entry) => [entry.status, entry.conclusion])).toEqual([["queued", null]]);
      // Never a row that says the job was cancelled or completed.
      expect(rows.filter((row) => row.state === "completed" || row.result === "canceled" && row.state !== "taken_back")).toEqual([]);
    });
    // As reported: assigned at 0, 300 and 600 seconds, each time under a new id, and then left assigned.
    expect(job).toMatchObject({ state: "assigned", requeues: 2 });
    expect(ids.size).toBe(3);
    expect(mostRows).toBe(1);
    expect(mostWaiting).toBe(1);
    const row = getScaleSetJob(s.h.db, set.id, job.jobId)!;
    expect(row).toMatchObject({ messageJobId: first, currentJobId: job.jobId, state: "assigned", takeBacks: 2, repoFullName: "acme/api", runId: job.runId, result: null, finishedAt: null });
    expect(jobIdsOf(s.h.db, set.id, first)).toEqual([...ids]);
    // Every one of its ids leads to the one record.
    for (const id of ids) expect(getScaleSetJob(s.h.db, set.id, id)!.messageJobId).toBe(first);
    expect([count(s, "taken_back"), count(s, "assigned_again"), count(s, "last_assignment")]).toEqual([2, 2, 1]);

    // The dashboard: one job waiting, taken back twice; GitHub's own count is 1.
    const view = await viewOf(s.h);
    expect(view.jobs).toMatchObject({ waiting: 1, running: 0, takenBack: 2 });
    expect(view.totals).toMatchObject({ assigned: 1 });
    // The home page: one job waiting, or none while the observer has not looked; never two or three.
    waitingOnPage.delete(null);
    waitingOnPage.delete(0);
    expect([...waitingOnPage]).toEqual([1]);
    // The observer has it once, queued, and not as cancelled; spend has no minute of it.
    const observed = s.h.db.query<{ status: string; conclusion: string | null; own_runner: string | null }, [number]>("SELECT status, conclusion, own_runner FROM job_observations WHERE run_id = ?").all(Number(job.runId));
    expect(observed).toEqual([{ status: "queued", conclusion: null, own_runner: null }]);
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM scale_set_jobs WHERE minutes IS NOT NULL").get()).toEqual({ n: 0 });
    // No runner was ever registered for it, and never more than one was being started.
    expect(configurations(s)).toBe(0);
    expect(runnersOf(s.h).length).toBeLessThanOrEqual(1);

    // The host does as it is told at last: the job runs once, on one runner, as the same record.
    for (let i = 0; i < 40 && job.state !== "running"; i++) {
      s.h.clock.advance(10 * SEC);
      await turn(s);
    }
    expect(job.state).toBe("running");
    await finish(s, job.requestId);
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "completed", result: "succeeded", takeBacks: 2 });
    expect(configurations(s)).toBe(1);
  });

  test("a message of an earlier assignment that comes again changes nothing: not the state, not the count, not the id", async () => {
    const { s, fake, job, first, set } = await stuck();
    // Every message is kept as it was delivered.
    const delivered: Array<Parameters<typeof recordMessage>[2]> = [];
    const port = s.h.core.scaleSetPort!;
    const next = port.nextMessage.bind(port);
    port.nextMessage = async (...args) => {
      const answer = await next(...args);
      if (answer.ok && answer.value) delivered.push(answer.value);
      return answer;
    };
    await pass(s, 11 * MIN, "ask");
    expect(job.requeues).toBe(2);
    const before = JSON.stringify([listScaleSetJobs(s.h.db, set.id).map(({ lastSeenAt: _at, ...row }) => row), jobIdsOf(s.h.db, set.id, first)]);
    const eventsBefore = events(s).length;
    expect(delivered.length).toBeGreaterThanOrEqual(2);
    // All of them again, in order and in reverse: the take-back of the first assignment, the second assignment, and so on.
    for (const message of [...delivered, ...[...delivered].reverse()]) recordMessage(s.h.core, set.id, message);
    expect(JSON.stringify([listScaleSetJobs(s.h.db, set.id).map(({ lastSeenAt: _at, ...row }) => row), jobIdsOf(s.h.db, set.id, first)])).toBe(before);
    expect(events(s)).toHaveLength(eventsBefore);
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "assigned", takeBacks: 2, currentJobId: job.jobId });
    expect(fake.violations).toEqual([]);
  });

  test("two jobs of one run with one name (a matrix that shows no difference): each take-back is joined to one of them, never both to one", async () => {
    const s = await withScaleSet();
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    const [a, b] = fake.queueJobs("acme/api", NAME, 2, { runId: "21000000777", displayName: "test" });
    await s.service.stepAll();
    await s.h.reconciler.tick();
    await pass(s, 6 * MIN, "ask");
    expect([a!.requeues, b!.requeues]).toEqual([1, 1]);
    const rows = listScaleSetJobs(s.h.db, theSet(s.h).id);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => [row.state, row.takeBacks])).toEqual([["assigned", 1], ["assigned", 1]]);
    expect(new Set(rows.map((row) => row.currentJobId))).toEqual(new Set([a!.jobId, b!.jobId]));
    expect((await viewOf(s.h)).jobs).toMatchObject({ waiting: 2, takenBack: 2 });
  });

  test("a job cancelled by its user while it waits is not a job waiting: it is told as a take-back is, and no later job of another run is taken for it", async () => {
    const { s, fake, job, first, set } = await stuck();
    await pass(s, 1 * MIN, "ask");
    fake.cancelJob(job.requestId);
    await pass(s, 1 * MIN, "ask");
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "taken_back", takeBacks: 0 });
    expect((await viewOf(s.h)).jobs).toMatchObject({ waiting: 0, running: 0 });
    expect((await viewOf(s.h)).jobs.noRunner.count).toBe(0);
    // Another run of the same workflow and job name: a job of its own.
    fake.jobRunsMs = null;
    const other = fake.queueJob("acme/api", NAME);
    expect(other.runId).not.toBe(job.runId);
    // The host does as it is told from here on. (The launch nobody came for has ended, and its wait runs out.)
    for (let i = 0; i < 60 && other.state !== "running"; i++) {
      s.h.clock.advance(10 * SEC);
      await turn(s);
    }
    await turn(s);
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(2);
    expect(getScaleSetJob(s.h.db, set.id, other.jobId)).toMatchObject({ messageJobId: other.jobId, state: "running", takeBacks: 0 });
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "taken_back", takeBacks: 0 });
  });

  test("a finding after 60 seconds with no runner started, once for each assignment, and a louder one at the third: on the scale set's line and in the strip at the top of the home page", async () => {
    const { s, job, set } = await stuck();
    await pass(s, 50 * SEC, "ask");
    expect((await viewOf(s.h)).jobs.noRunner).toMatchObject({ count: 0, line: null });
    expect(count(s, "no_runner")).toBe(0);
    expect((await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set")).toEqual([]);

    await pass(s, 20 * SEC, "ask");
    let view = await viewOf(s.h);
    expect(view.jobs.noRunner).toMatchObject({ count: 1, lastOffer: 0 });
    expect(view.jobs.noRunner.line).toContain("1 job has been given to this scale set for 1 min with no runner started");
    expect(count(s, "no_runner")).toBe(1);
    expect((await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set")).toEqual([
      { kind: "scale_set", ref: set.id, name: `acme · ${NAME}`, line: "1 job given to it 1 min ago with no runner started" },
    ]);
    expect(s.h.logs.some((line) => line.includes("scale_set_job_without_runner"))).toBe(true);

    // The second assignment: counted afresh from when it came, and written down once more.
    await pass(s, 4 * MIN, "ask");
    expect(job.requeues).toBe(1);
    expect(count(s, "no_runner")).toBe(1);
    expect((await viewOf(s.h)).jobs.noRunner.count).toBe(0);
    await pass(s, 70 * SEC, "ask");
    expect(count(s, "no_runner")).toBe(2);

    // The third: said at once that it is the last, and louder.
    await pass(s, 4 * MIN, "ask");
    expect(job.requeues).toBe(2);
    expect(count(s, "last_assignment")).toBe(1);
    expect(s.h.logs.some((line) => line.includes("scale_set_last_assignment"))).toBe(true);
    await pass(s, 70 * SEC, "ask");
    view = await viewOf(s.h);
    expect(view.jobs.noRunner).toMatchObject({ count: 1, lastOffer: 1 });
    expect(view.jobs.noRunner.line).toContain("on the third assignment with no runner");
    expect(view.jobs.noRunner.line).toContain("GitHub will not offer such a job again");
    expect(view.jobs.noRunner.line).toContain("shows as queued at GitHub");
    expect((await snapshotOf(s.h)).landscape!.attention.find((entry) => entry.kind === "scale_set")!.line).toBe("1 job on the third assignment with no runner: GitHub will not offer it again; free a slot or cancel the run");
    expect(count(s, "no_runner")).toBe(3);
    // And it stays said for as long as it is so.
    await pass(s, 15 * MIN, "ask", undefined, 30 * SEC);
    expect(job).toMatchObject({ state: "assigned", requeues: 2 });
    expect((await viewOf(s.h)).jobs.noRunner).toMatchObject({ count: 1, lastOffer: 1 });
    expect(count(s, "no_runner")).toBe(3);
  });

  test("SCALE_SET_ASSIGNED_NOTICE_SECONDS sets the time, and 0 switches the finding off", async () => {
    const quick = await stuck({ SCALE_SET_ASSIGNED_NOTICE_SECONDS: "20" });
    await pass(quick.s, 30 * SEC, "ask");
    expect((await viewOf(quick.s.h)).jobs.noRunner.count).toBe(1);
    const off = await stuck({ SCALE_SET_ASSIGNED_NOTICE_SECONDS: "0" });
    await pass(off.s, 3 * MIN, "ask");
    expect((await viewOf(off.s.h)).jobs.noRunner).toEqual({ count: 0, since: null, lastOffer: 0, line: null });
    expect(count(off.s, "no_runner")).toBe(0);
  });

  test("not measured, played both ways: should a runner that comes after the third assignment not be given the job, it idles and is withdrawn, and the finding stays", async () => {
    const { s, fake, job } = await stuck({ SCALE_SET_IDLE_WITHDRAW_SECONDS: "120" });
    fake.lateRunnerGetsStuckJob = false;
    await pass(s, 16 * MIN, "ask");
    expect(job).toMatchObject({ state: "assigned", requeues: 2 });
    // The host does as it is told from here on.
    let most = 0;
    await pass(s, 12 * MIN, "work", () => void (most = Math.max(most, runnersOf(s.h).length)));
    expect(job.state).toBe("assigned");
    expect(most).toBe(1);
    expect(configurations(s)).toBeGreaterThanOrEqual(1);
    expect((await viewOf(s.h)).jobs.noRunner).toMatchObject({ count: 1, lastOffer: 1 });
    // Cancelling the run is what ends it, as the operator did.
    fake.cancelJob(job.requestId);
    await pass(s, 5 * MIN, "work");
    expect((await viewOf(s.h)).jobs).toMatchObject({ waiting: 0 });
    expect((await viewOf(s.h)).jobs.noRunner.count).toBe(0);
    expect(runnersOf(s.h)).toEqual([]);
    expect(fake.leftovers().runners).toBe(0);
  });
});

describe("the hard rule: the capacity reported is the slots actually free for this scale set, so a job is never left assigned without a runner as a normal state (SIMULATED)", () => {
  test("at every moment of a busy hour: reported capacity = the scale set's own runners + the free slots it is offered, and never more jobs assigned than that", async () => {
    const s = await withScaleSet({ maximum: 3 });
    const fake = fakeOf(s);
    fake.jobRunsMs = 90 * SEC;
    const set = theSet(s.h);
    let checked = 0;
    for (let round = 0; round < 60; round++) {
      if (round % 4 === 0) fake.queueJobs("acme/api", NAME, 1 + (round % 3));
      s.h.clock.advance(20 * SEC);
      await turn(s);
      // Runners whose job has ended say so.
      for (const runner of [...s.f.hosts()].flatMap((host) => s.f.running.get(host.hostId)!)) {
        const row = s.h.db.query<{ scale_set_id: string | null }, [string]>("SELECT scale_set_id FROM runners WHERE id = ?").get(runner.id);
        if (row?.scale_set_id && ![...fake.runners.values()].some((entry) => entry.name === runner.name)) await exited(s, runner.name);
      }
      await turn(s);
      const view = await viewOf(s.h);
      const live = runnersOf(s.h).length;
      // What is sent is what the plan gave: the runners it holds and the free slots offered to it.
      expect(view.capacity.reported).toBe(live + view.capacity.offered);
      // The pool holds three; two standing runners; so never more than one slot for the scale set.
      expect(view.capacity.reported!).toBeLessThanOrEqual(1);
      expect(standing(s.h)).toEqual({ acme: 1, octo: 1 });
      // GitHub never has more jobs assigned to it than it has runners and free slots for.
      expect(fake.statistics(set.githubId!).totalAssignedJobs).toBeLessThanOrEqual(1);
      checked++;
    }
    expect(checked).toBe(60);
    // Every job that was assigned got its runner in time: none was ever taken back.
    expect([...fake.jobs.values()].every((job) => job.requeues === 0)).toBe(true);
    expect(count(s, "taken_back")).toBe(0);
    expect(count(s, "no_runner")).toBe(0);
    expect([...fake.jobs.values()].filter((job) => job.state === "completed").length).toBeGreaterThan(10);
  });

  test("the host is lost between the assignment and the start: the job is taken back once and NOT given again while nothing is free — it waits queued at GitHub with its other two assignments unspent, and runs when the host is back", async () => {
    const s = await withScaleSet();
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    const set = theSet(s.h);
    const job = fake.queueJob("acme/api", NAME);
    const first = job.jobId;
    await s.service.stepAll();
    await s.h.reconciler.tick();
    expect(job.state).toBe("assigned");
    // The only host says nothing more.
    const assignedStates = new Set<string>();
    await pass(s, 25 * MIN, "silent", () => void assignedStates.add(`${job.state}/${job.requeues}`), 15 * SEC);
    // Taken back once, at 300 seconds, and then held at GitHub by a capacity of 0: not assigned a second and a third time.
    expect(job).toMatchObject({ state: "waiting", requeues: 1 });
    expect([...assignedStates]).toEqual(["assigned/0", "waiting/1"]);
    const view = await viewOf(s.h);
    expect(view.state).toBe("no_host");
    expect(view.capacity.reported).toBe(0);
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "taken_back", takeBacks: 0 });
    expect(count(s, "last_assignment")).toBe(0);

    // The host is back: one slot is free, 1 is reported, the job is given again and runs — the same record.
    for (let i = 0; i < 60 && job.state !== "running"; i++) {
      s.h.clock.advance(10 * SEC);
      await turn(s);
    }
    expect(job).toMatchObject({ state: "running", requeues: 1 });
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ messageJobId: first, state: "running", takeBacks: 1 });
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
    await finish(s, job.requestId);
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "completed", result: "succeeded" });
  });

  test("the count is looked at again at the claim: a runner told to start whose job was cancelled meanwhile registers nothing", async () => {
    const s = await withScaleSet();
    const fake = fakeOf(s);
    const job = fake.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "requested" });
    fake.cancelJob(job.requestId);
    await s.service.stepAll();
    // The host comes for it now.
    for (const host of s.f.hosts()) await s.f.work(host);
    await turn(s);
    expect(configurations(s)).toBe(0);
    expect(runnersOf(s.h)).toEqual([]);
    expect(runnersOf(s.h, false).at(-1)!.state_reason).toStartWith("no_job_assigned:");
    expect(fake.leftovers().runners).toBe(0);
  });

  test("a runner that is late for an assignment that was taken back and given again is not refused: it registers and takes the job under its new id (SCALE_SET_CLAIM_AFTER_TAKE_BACK left at refuse)", async () => {
    const s = await withScaleSet();
    expect(s.h.core.config.scaleSets.claimAfterTakeBack).toBe("refuse");
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    const set = theSet(s.h);
    const job = fake.queueJob("acme/api", NAME);
    const first = job.jobId;
    await s.service.stepAll();
    await s.h.reconciler.tick();
    // The host has been told to start, and needs more than five minutes to come for its launch. Launches are kept
    // alive by its asking; what matters here is the one it finally claims.
    await pass(s, 5 * MIN + 10 * SEC, "ask");
    expect(job).toMatchObject({ state: "assigned", requeues: 1 });
    expect(job.jobId).not.toBe(first);
    const before = configurations(s);
    for (let i = 0; i < 30 && job.state !== "running"; i++) {
      s.h.clock.advance(5 * SEC);
      await turn(s);
    }
    expect(job.state).toBe("running");
    expect(configurations(s) - before).toBe(1);
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(getScaleSetJob(s.h.db, set.id, first)).toMatchObject({ state: "running", takeBacks: 1, currentJobId: job.jobId, runnerId: runnersOf(s.h)[0]!.id });
    // Nothing was refused for want of an assigned job.
    expect(runnersOf(s.h, false).filter((runner) => runner.state_reason?.startsWith("no_job_assigned"))).toEqual([]);
  });
});

describe("the totals of a reopened session are not believed about runners (SIMULATED, as reported)", () => {
  test("restart while a job is assigned and has no runner: the first totals say assigned 1 AND busy 1 with no runner anywhere — the runner is started, and the job runs once", async () => {
    let s = await withScaleSet();
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    const job = fake.queueJob("acme/api", NAME);
    // The message is read and recorded, and the process dies before anything is planned.
    await s.service.stepAll();
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(job.state).toBe("assigned");
    s = restart(s);
    await s.service.stepAll();
    const set = getScaleSet(s.h.db, theSet(s.h).id)!;
    // Exactly what was reported: a job assigned, a busy runner counted, and no runner registered at all.
    expect(set.statistics).toEqual({ available: 0, acquired: 0, assigned: 1, running: 0, registered: 0, busy: 1, idle: 0 });
    expect(fake.runners.size).toBe(0);
    await turn(s, 3);
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(job.state).toBe("running");
    expect(configurations(s)).toBe(1);
    await finish(s, job.requestId);
    expect(runnersOf(s.h, false)).toHaveLength(1);
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
  });

  test("whatever GitHub says of running jobs and of busy, idle and registered runners, runners are started for assigned less the runner rows this server holds", async () => {
    const s = await withScaleSet();
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    const set = theSet(s.h);
    const job = fake.queueJob("acme/api", NAME);
    await s.service.stepAll();
    // Totals that claim everything is in hand, written as if GitHub had sent them.
    updateScaleSet(s.h.db, set.id, { statistics: { available: 0, acquired: 0, assigned: 1, running: 1, registered: 1, busy: 1, idle: 0 }, statisticsAt: s.h.clock.now() });
    await s.h.reconciler.tick();
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "requested" });
    // And totals that claim idle runners stand ready start no fewer.
    for (const host of s.f.hosts()) await s.f.work(host);
    await turn(s, 2);
    expect(job.state).toBe("running");
    // The dashboard's own counts of runners come from the server's rows.
    const view = await viewOf(s.h);
    expect(view.runners).toEqual({ starting: 0, idle: 0, busy: 1 });
    expect(view.jobs).toMatchObject({ running: 1, waiting: 0 });
  });
});

describe("the session: remembered by its id, closed before a new one is opened (SIMULATED, as reported for L-14)", () => {
  const stored = (s: Pick<S, "h">) => JSON.stringify(s.h.db.query("SELECT * FROM scale_sets").all());

  test("what is kept of a session is its id and nothing that opens anything: no queue address, no queue token, no admin token", async () => {
    const s = await withScaleSet();
    const fake = fakeOf(s);
    const set = getScaleSet(s.h.db, theSet(s.h).id)!;
    const [session] = [...fake.sessions.values()];
    expect(set.sessionId).toBe(session!.id);
    expect(set.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fake.secrets.length).toBeGreaterThan(0);
    for (const secret of [...fake.secrets, session!.queueToken]) expect(stored(s)).not.toContain(secret);
    expect(stored(s)).not.toContain("/q/");
    expect(stored(s)).not.toContain(fake.origin);
    // The id alone is refused everything: a poll needs the queue token, a close needs the admin token.
    const poll = await fake.fetch(`${fake.origin}/q/${session!.id}?scope=x`, { headers: { Authorization: `Bearer ${session!.id}`, "User-Agent": "x", Accept: "application/json; api-version=6.0-preview" } });
    expect(poll.status).toBe(401);
    fake.violations.length = 0;
  });

  test("a clean restart: the session is closed on the way down, nothing is remembered, and the new process opens one without closing any", async () => {
    let s = await withScaleSet();
    const fake = fakeOf(s);
    await s.service.shutdown();
    expect(fake.sessions.size).toBe(0);
    expect(getScaleSet(s.h.db, theSet(s.h).id)!.sessionId).toBeNull();
    const closes = sessionCalls(s, "DELETE");
    s = restart(s);
    await turn(s);
    expect((await viewOf(s.h)).state).toBe("listening");
    expect(sessionCalls(s, "DELETE")).toBe(closes);
    expect(fake.sessions.size).toBe(1);
  });

  test("a crash: the dead process's session would block for as long as nobody closes it; the new process closes it by the remembered id first and listens at once", async () => {
    let s = await withScaleSet();
    const fake = fakeOf(s);
    const set = theSet(s.h);
    const old = getScaleSet(s.h.db, set.id)!.sessionId!;
    // Killed: nothing is closed. As reported, the abandoned session still blocks a minute later, and an hour later.
    s.h.clock.advance(60 * MIN);
    expect(fake.sessions.has(old)).toBe(true);
    const job = fake.queueJob("acme/api", NAME);
    s = restart(s);
    expect(await s.service.step(set.id)).not.toBe("waiting");
    const after = getScaleSet(s.h.db, set.id)!;
    expect(after.sessionId).not.toBe(old);
    expect(fake.sessions.has(old)).toBe(false);
    expect([...fake.sessions.keys()]).toEqual([after.sessionId!]);
    expect((await viewOf(s.h)).state).not.toBe("taking_over");
    expect(events(s)).toContain("remembered_session_closed");
    expect(events(s)).not.toContain("taking_over");
    // Not one refusal on the way: the close came before the open.
    expect(fake.requests.filter((request) => /\/sessions$/.test(request.path) && request.status === 409)).toEqual([]);
    await turn(s, 2);
    expect(job.state).toBe("running");
  });

  test("had the id not been remembered, the new process would be shut out: taking over, every 30 seconds, for as long as the old session is not closed", async () => {
    let s = await withScaleSet();
    const fake = fakeOf(s);
    const set = theSet(s.h);
    const old = getScaleSet(s.h.db, set.id)!.sessionId!;
    updateScaleSet(s.h.db, set.id, { sessionId: null });
    s = restart(s);
    const job = fake.queueJob("acme/api", NAME);
    for (let i = 0; i < 10; i++) {
      s.h.clock.advance(30 * SEC);
      await turn(s);
    }
    expect((await viewOf(s.h)).state).toBe("taking_over");
    expect(fake.sessions.has(old)).toBe(true);
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(job.state).not.toBe("running");
  });

  test("two servers on the same data by mistake: the second takes the session over; the first does not close the second's session back, starts nothing, and says so — no fight", async () => {
    const first = await withScaleSet();
    const fake = fakeOf(first);
    fake.jobRunsMs = null;
    const set = theSet(first.h);
    const a = getScaleSet(first.h.db, set.id)!.sessionId!;
    // A second process on the same database, while the first still runs.
    const second = restart(first);
    await second.service.step(set.id);
    const b = getScaleSet(second.h.db, set.id)!.sessionId!;
    expect(b).not.toBe(a);
    expect([...fake.sessions.keys()]).toEqual([b]);

    // The first goes on: its session is gone, and the id now remembered is not one it opened.
    const closesBefore = sessionCalls(first, "DELETE");
    for (let i = 0; i < 12; i++) {
      first.h.clock.advance(30 * SEC);
      await first.service.step(set.id);
      await second.service.step(set.id);
    }
    // The second's session was never closed by the first, and is the one that still stands.
    expect([...fake.sessions.keys()]).toEqual([b]);
    expect(getScaleSet(second.h.db, set.id)!.sessionId).toBe(b);
    expect(sessionCalls(first, "DELETE")).toBe(closesBefore);
    expect(count(first, "superseded")).toBe(1);
    const view = (await snapshotOf(first.h)).scaleSets![0]!;
    expect(view.state).toBe("taking_over");
    expect(view.sentence).toContain("Another Running Man process that uses this server's data");
    expect(view.action).toContain("Run one server only");
    for (const host of second.f.hosts()) await second.f.work(host);
    await second.h.reconciler.tick();
    expect((await snapshotOf(second.h)).scaleSets![0]!.state).toBe("listening");

    // A job: only the process that listens is told. Both plan, over and over, on the same data: one runner is
    // started for it, not two, and the job runs once.
    const job = fake.queueJob("acme/api", NAME);
    for (let i = 0; i < 4; i++) {
      second.h.clock.advance(5 * SEC);
      await second.service.step(set.id);
      await first.service.step(set.id);
      await first.h.reconciler.tick();
      await second.h.reconciler.tick();
      expect(runnersOf(second.h).length).toBeLessThanOrEqual(1);
    }
    expect(runnersOf(second.h)).toHaveLength(1);
    for (let i = 0; i < 6 && job.state !== "running"; i++) {
      await first.h.reconciler.tick();
      await turn(second);
    }
    expect(job.state).toBe("running");
    expect(runnersOf(second.h, false)).toHaveLength(1);
    expect(configurations(second)).toBe(1);
    expect([...fake.sessions.keys()]).toEqual([b]);

    // The first one's shutdown does not close the second's session either.
    await first.service.shutdown();
    expect([...fake.sessions.keys()]).toEqual([b]);
  });

  test("two installations of Running Man on one organization by mistake: the second cannot open a session, closes nothing, creates nothing, and says who it is waiting for", async () => {
    const first = await withScaleSet();
    const fake = fakeOf(first);
    const set = theSet(first.h);
    const a = getScaleSet(first.h.db, set.id)!.sessionId!;
    // Another installation with data of its own remembers no session of this scale set.
    const second = restart(first);
    updateScaleSet(second.h.db, set.id, { sessionId: null });
    const closes = sessionCalls(first, "DELETE");
    for (let i = 0; i < 6; i++) {
      second.h.clock.advance(30 * SEC);
      await second.service.step(set.id);
    }
    expect([...fake.sessions.keys()]).toEqual([a]);
    expect(sessionCalls(first, "DELETE")).toBe(closes);
    const held = second.h.core.scaleSets.held.get(set.id)!;
    expect(held.phase).toBe("taking_over");
    expect(held.superseded).toBeFalsy();
    await second.h.reconciler.tick();
    expect(runnersOf(second.h, false)).toEqual([]);
  });
});

describe("which job is which (SIMULATED, with the field names as reported)", () => {
  async function twoOfOneRun(rest: boolean) {
    const s = await withScaleSet({ maximum: 4 });
    const fake = fakeOf(s);
    fake.jobRunsMs = null;
    s.h.github.scaleSetJobsInRest = rest;
    const run = "21000000555";
    const build = fake.queueJob("acme/api", NAME, { runId: run, displayName: "build" });
    const tests = fake.queueJob("acme/api", NAME, { runId: run, displayName: "test (22, ubuntu)" });
    for (let i = 0; i < 6 && (build.state !== "running" || tests.state !== "running"); i++) await turn(s);
    expect([build.state, tests.state]).toEqual(["running", "running"]);
    // Once more, so that what GitHub said of the starts is read; and time for the REST lookup.
    s.h.clock.advance(20 * SEC);
    await turn(s, 2);
    return { s, fake, run, build, tests, set: theSet(s.h) };
  }

  test("\"For\" is filled from the message alone — repositoryName, ownerName, jobWorkflowRef, jobDisplayName, workflowRunId — with REST showing nothing of the jobs", async () => {
    const { s, run, build, tests, set } = await twoOfOneRun(false);
    const rows = [build, tests].map((job) => getScaleSetJob(s.h.db, set.id, job.jobId)!);
    expect(rows.map((row) => [row.state, row.displayName, row.runId, row.restJobId])).toEqual([["running", "build", run, null], ["running", "test (22, ubuntu)", run, null]]);
    expect(new Set(rows.map((row) => row.runnerId)).size).toBe(2);
    const shown = (await snapshotOf(s.h)).runners.filter((runner) => runner.target?.scaleSet !== undefined);
    expect(shown).toHaveLength(2);
    for (const row of rows) {
      const runner = shown.find((entry) => entry.id === row.runnerId)!;
      // runnerName of JobStarted says which runner has it.
      expect(runner.name).toBe(row.githubRunnerName!);
      expect(runner.state).toBe("busy");
      expect(runner.jobFrom).toMatchObject({ repository: "acme/api", workflow: "spike.yml" });
      expect(runner.jobFrom!.url).toBe(`https://github.com/acme/api/actions/runs/${run}`);
    }
    await finish(s, build.requestId);
    await finish(s, tests.requestId);
    expect(listScaleSetJobs(s.h.db, set.id).map((row) => row.state)).toEqual(["completed", "completed"]);
  });

  test("two jobs of one run: each REST job is the one whose runner_name is that runner's, within the run the message named", async () => {
    const { s, run, build, tests, set } = await twoOfOneRun(true);
    await turn(s, 2);
    const rest = s.h.github.scaleSetRestJobs("acme/api");
    expect(rest).toHaveLength(2);
    expect(rest.every((job) => job.runId === Number(run))).toBe(true);
    for (const job of [build, tests]) {
      const row = getScaleSetJob(s.h.db, set.id, job.jobId)!;
      const mine = rest.find((entry) => entry.runnerName === row.githubRunnerName)!;
      expect(mine).toBeDefined();
      expect(row.restJobId).toBe(mine.id);
      expect(s.h.db.query<{ job_id: number }, [string]>("SELECT job_id FROM runners WHERE id = ?").get(row.runnerId!)!.job_id).toBe(mine.id);
    }
    expect(new Set([build, tests].map((job) => getScaleSetJob(s.h.db, set.id, job.jobId)!.restJobId)).size).toBe(2);
    // The message's job id is none of them: it is not the REST id (as reported).
    expect(rest.map((job) => String(job.id))).not.toContain(build.jobId);
    await finish(s, build.requestId);
    await finish(s, tests.requestId);
    expect(listScaleSetJobs(s.h.db, set.id).map((row) => row.state)).toEqual(["completed", "completed"]);
  });
});
