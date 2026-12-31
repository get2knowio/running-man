/**
 * Several organizations' scale sets of one kind on the same slots (011, slice B2): the owner's rule of 2026-12-30 —
 * a free slot is never promised to two organizations at once. Against the stand-in for GitHub's Actions service.
 * SIMULATED: it shows what the logic does, and nothing about GitHub. What only GitHub can show is listed in
 * docs/scale-sets.md, "Before two organizations share slots".
 */
import { describe, expect, test } from "bun:test";
import { TICK_MS } from "../../src/core/reconciler";
import { accountMaximum, getScaleSetJob, listScaleSetJobs } from "../../src/db/scale-sets";
import { exited, NAME, ON, restart, snapshotOf } from "../scale-set-support";
import { atGitHub, freeSlots, invariant, pass, pollsSince, promised, queue, sharing, type Org, type Shared } from "../scale-set-sharing-support";
import { setCapacity } from "../support";
import { standing } from "../targets-support";

const TURN_MS = 10_000;
/** The stated bound: with N organizations and one free slot, a free slot is on offer to each within (N − 1) turns, each one turn and one pass long. */
const bound = (organizations: number, free = 1) => Math.ceil((organizations - free) / free) * (TURN_MS + TICK_MS);

const view = async (s: Shared, org: Org) => (await snapshotOf(s.h)).scaleSets!.find((set) => set.id === org.set().id)!;
const running = (s: Shared, org: Org) => [...s.h.github.actions.jobs.values()].filter((job) => job.scaleSetId === org.set().githubId && job.state === "running");
const assignedNoRunner = (s: Shared, org: Org) => [...s.h.github.actions.jobs.values()].filter((job) => job.scaleSetId === org.set().githubId && job.state === "assigned");

/** Runners of the organization's scale set that are on their way up: an assigned job with no runner yet may be waiting for one of them. */
const startingFor = (s: Shared, org: Org) =>
  s.h.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed','busy')").get(org.set().id)!.n;

/** No account is at its maximum: a maximum lowered under a job just assigned keeps that job waiting, which is the operator's doing. */
const unlimited = (s: Shared) => s.orgs.every((org) => accountMaximum(s.h.db, org.installationId) === null);

/** The job ends at GitHub and its host says the container is gone; nothing else moves until the next pass. */
async function end(s: Shared, requestId: string) {
  const job = s.h.github.actions.jobs.get(requestId)!;
  const runner = s.h.github.actions.runners.get(job.runnerId!)!;
  s.h.github.actions.finishJob(requestId);
  await exited(s, runner.name);
}

describe("room for every organization", () => {
  test("as many free slots as organizations: each has one on offer all the time, nothing turns, and no poll is renewed for it", async () => {
    const s = await sharing({ organizations: 3, free: 3 });
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, cyan: 1, octo: 1 });
    await pass(s);
    expect(promised(s)).toEqual([1, 1, 1]);
    for (const org of s.orgs) expect((await view(s, org)).offer).toEqual({ state: "on_offer", sharedWith: 2, line: "on offer", givingWay: false });
    const since = s.orgs.map((org) => org.set().offeredSince);
    const from = s.h.github.actions.requests.length;
    // Five minutes: 60 passes. A held poll is renewed only when the number changes, and it never does.
    for (let i = 0; i < 60; i++) await pass(s);
    expect(promised(s)).toEqual([1, 1, 1]);
    expect(s.orgs.map((org) => org.set().offeredSince)).toEqual(since);
    // One poll for each scale set on each pass that steps its loop twice: the stand-in answers an empty poll at once here.
    expect(pollsSince(s, from)).toBe(3 * 2 * 60);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 60_000);

  test("a job of each at the same moment: each is given its job and started on its own slot at once", async () => {
    const s = await sharing({ organizations: 3, free: 3 });
    await pass(s);
    const jobs = s.orgs.map((org) => queue(s, org));
    await pass(s);
    await pass(s);
    expect(s.orgs.map((org) => running(s, org).length)).toEqual([1, 1, 1]);
    expect(jobs.map((job) => job.requeues)).toEqual([0, 0, 0]);
    expect(freeSlots(s)).toBe(0);
    // Every slot is taken: nothing is promised to anybody, and each says so.
    expect(promised(s)).toEqual([0, 0, 0]);
  }, 60_000);
});

describe("fewer free slots than organizations: turns", () => {
  for (const organizations of [2, 3, 4]) {
    test(`${organizations} organizations and one free slot: one of them has it at a time, it passes on every turn, and each has it within ${bound(organizations) / 1000} s`, async () => {
      const s = await sharing({ organizations, free: 1 });
      const held: number[] = [];
      const lastHeld = new Map<number, number>();
      let worst = 0;
      const start = s.h.clock.now();
      for (let i = 0; i < 120; i++) {
        await pass(s);
        const open = promised(s);
        // Never two at once (the invariant throws on it too); here also: never more than the one free slot.
        expect(open.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(1);
        const holder = open.findIndex((n) => n > 0);
        if (holder >= 0) {
          if (held[held.length - 1] !== holder) held.push(holder);
          lastHeld.set(holder, s.h.clock.now());
        }
        if (i >= organizations * 3) for (let index = 0; index < organizations; index++) worst = Math.max(worst, s.h.clock.now() - (lastHeld.get(index) ?? start));
      }
      // It goes round: every organization in turn, in the same order each time.
      const round = held.slice(0, organizations);
      expect([...round].sort()).toEqual(Array.from({ length: organizations }, (_, index) => index));
      for (let i = organizations; i < held.length; i++) expect(held[i]).toBe(held[i - organizations]!);
      // Nobody was without the offer for longer than the bound, plus the pass on which the lower number goes out first.
      expect(worst).toBeLessThanOrEqual(bound(organizations) + TICK_MS);
      // What the others are told meanwhile.
      const lines = await Promise.all(s.orgs.map(async (org) => (await view(s, org)).offer.line));
      const others = `${organizations - 1} other organization${organizations === 2 ? "" : "s"}`;
      expect(lines.filter((line) => line === "on offer").length).toBeLessThanOrEqual(1);
      for (const line of lines) expect(["on offer", `waiting its turn · ${others}`]).toContain(line!);
      expect(s.h.github.actions.violations).toEqual([]);
    }, 120_000);

    test(`${organizations} organizations and one free slot: a job queued at any moment of the round is given and started within the bound, and was never taken back`, async () => {
      for (const offset of [0, 2, 7]) {
        const s = await sharing({ organizations, free: 1 });
        for (let i = 0; i < offset; i++) await pass(s);
        const org = s.orgs[(offset + 1) % organizations]!;
        const job = queue(s, org);
        const queuedAt = s.h.clock.now();
        let waited = 0;
        while (job.state !== "running" && waited <= bound(organizations) + 3 * TICK_MS) {
          await pass(s);
          waited = s.h.clock.now() - queuedAt;
        }
        expect(job.state).toBe("running");
        expect(waited).toBeLessThanOrEqual(bound(organizations) + 2 * TICK_MS);
        expect(job.requeues).toBe(0);
        // It was never assigned with no slot to start it on.
        expect(listScaleSetJobs(s.h.db, org.set().id).filter((entry) => entry.state === "taken_back")).toEqual([]);
      }
    }, 240_000);
  }

  test("four organizations and two free slots: two have one at a time, and each within its bound", async () => {
    const s = await sharing({ organizations: 4, free: 2 });
    const lastHeld = new Map<number, number>();
    let worst = 0;
    for (let i = 0; i < 100; i++) {
      await pass(s);
      const open = promised(s);
      expect(open.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(2);
      expect(Math.max(...open)).toBeLessThanOrEqual(1);
      open.forEach((n, index) => n > 0 && lastHeld.set(index, s.h.clock.now()));
      if (i >= 12) for (let index = 0; index < 4; index++) worst = Math.max(worst, s.h.clock.now() - (lastHeld.get(index) ?? 0));
    }
    expect(worst).toBeLessThanOrEqual(bound(4, 2) + TICK_MS);
  }, 120_000);

  test("the handover is two steps: the lower number is at GitHub before the other organization's is raised", async () => {
    const s = await sharing({ organizations: 2, free: 1 });
    const seen: string[] = [];
    for (let i = 0; i < 30; i++) {
      await pass(s);
      seen.push(s.orgs.map((org) => atGitHub(s, org).capacity ?? 0).join(""));
    }
    // "11" would be the one slot promised to both.
    expect(seen).not.toContain("11");
    expect(new Set(seen)).toEqual(new Set(["10", "01", "00"]));
  }, 60_000);
});

describe("two scale sets competing for one slot (T062, SIMULATED)", () => {
  test("a job of each at the same moment: one is given and started; the other stays queued at GitHub, unassigned, and burns no assignment however long the first runs", async () => {
    const s = await sharing({ organizations: 2, free: 1 });
    await pass(s);
    const jobs = s.orgs.map((org) => queue(s, org));
    await pass(s);
    await pass(s);
    const first = jobs.findIndex((job) => job.state === "running");
    expect(first).toBeGreaterThanOrEqual(0);
    const second = 1 - first;
    expect(jobs[second]!.state).toBe("waiting");
    // Twenty minutes: four times the 300 s after which an assigned job with no runner is taken back.
    for (let i = 0; i < 240; i++) await pass(s);
    expect(jobs[second]).toMatchObject({ state: "waiting", requeues: 0 });
    expect(getScaleSetJob(s.h.db, s.orgs[second]!.set().id, jobs[second]!.jobId)).toBeNull();
    expect((await view(s, s.orgs[second]!)).offer).toMatchObject({ state: "no_free_slot", line: "no free slot · 1 other organization" });
    // The first ends: the slot is free, the second is given its job and started.
    await end(s, jobs[first]!.requestId);
    for (let i = 0; i < 4 && jobs[second]!.state !== "running"; i++) await pass(s);
    expect(jobs[second]).toMatchObject({ state: "running", requeues: 0 });
  }, 120_000);

  test("sustained demand from both, as built by default: GitHub gives the slot a job ended on to the same organization again, and the other is not reached (the limit said in docs/scale-sets.md)", async () => {
    const s = await sharing({ organizations: 2, free: 1 });
    await pass(s);
    for (const org of s.orgs) for (let i = 0; i < 6; i++) queue(s, org);
    const started = [0, 0];
    for (let i = 0; i < 60; i++) {
      await pass(s);
      for (const [index, org] of s.orgs.entries()) {
        for (const job of running(s, org)) {
          started[index]!++;
          await end(s, job.requestId);
        }
      }
    }
    // One organization ran all six of its jobs before the other ran one; then the other ran its six.
    expect(started).toEqual([6, 6]);
    for (const org of s.orgs) expect([...s.h.github.actions.jobs.values()].filter((job) => job.scaleSetId === org.set().githubId).every((job) => job.requeues === 0)).toBe(true);
  }, 120_000);

  test("sustained demand with SCALE_SET_YIELD=in_turn: the organizations alternate, and no job spends more than one assignment", async () => {
    const s = await sharing({ organizations: 2, free: 1, env: { ...ON, SCALE_SET_YIELD: "in_turn" } });
    await pass(s);
    for (const org of s.orgs) for (let i = 0; i < 6; i++) queue(s, org);
    const order: number[] = [];
    for (let i = 0; i < 400 && order.length < 12; i++) {
      await pass(s);
      for (const [index, org] of s.orgs.entries()) {
        for (const job of running(s, org)) {
          order.push(index);
          await end(s, job.requestId);
        }
      }
    }
    expect(order).toHaveLength(12);
    // Never three in a row for one organization while the other has jobs queued.
    for (let i = 2; i < 10; i++) expect(order[i] === order[i - 1] && order[i] === order[i - 2]).toBe(false);
    expect([...s.h.github.actions.jobs.values()].every((job) => job.requeues <= 1)).toBe(true);
  }, 240_000);

  /** One pass of everything, without the check of the promise: that check is what the gap breaks. */
  const loosely = async (s: Shared, ms = 5_000) => {
    s.h.clock.advance(ms);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    for (const host of s.f.hosts()) await s.f.work(host);
    await s.h.reconciler.tick();
    await s.service.stepAll();
  };

  test("KNOWN GAP of the stricter option: where a lower number counts only once its poll is answered, giving way does not make the organizations alternate; every job still runs and none spends more than one assignment", async () => {
    const s = await sharing({ organizations: 2, free: 1, lowerCapacityCounts: "answered", env: { ...ON, SCALE_SET_YIELD: "in_turn" } });
    expect(s.h.github.actions.lowerCapacityCounts).toBe("answered");
    await loosely(s);
    for (const org of s.orgs) for (let i = 0; i < 6; i++) queue(s, org);
    const order: number[] = [];
    for (let i = 0; i < 400 && order.length < 12; i++) {
      await loosely(s);
      for (const [index, org] of s.orgs.entries()) {
        for (const job of running(s, org)) {
          order.push(index);
          await end(s, job.requestId);
        }
      }
    }
    // What holds whatever GitHub does with the number: nothing is lost and nothing is spent.
    expect(order).toHaveLength(12);
    expect(order.filter((index) => index === 0)).toHaveLength(6);
    expect([...s.h.github.actions.jobs.values()].every((job) => job.requeues <= 1)).toBe(true);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 240_000);
});

describe("an organization with a job already assigned is served first", () => {
  test("the slot a job was given for is lost before its runner starts: the job has the next free slot, before anything is offered to anybody", async () => {
    const s = await sharing({ organizations: 3, free: 1 });
    const holder = await holderOf(s);
    const org = s.orgs[holder]!;
    const job = await assignedThenSlotLost(s, org);
    for (let i = 0; i < 3; i++) await passLoose(s);
    expect(freeSlots(s)).toBe(0);
    expect(job.state).toBe("assigned");
    expect((await view(s, org)).offer).toMatchObject({ state: "owed", line: "job assigned, waiting for a slot" });
    // No runner was withdrawn to make the room: the standing runners stand.
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, cyan: 1, octo: 1 });
    await slotBack(s);
    for (let i = 0; i < 8 && job.state !== "running"; i++) {
      await passLoose(s);
      // While it is owed, nobody else is promised the slot.
      if (job.state !== "running") expect(promised(s).filter((_, index) => index !== holder)).toEqual([0, 0]);
    }
    expect(job).toMatchObject({ state: "running", requeues: 0 });
    expect(invariant(s)).toBeNull();
  }, 120_000);
});

/**
 * GitHub gives the organization a job against the slot promised to it, and in that instant — before the pool is
 * planned — the operator lowers what the host may hold by one. The job is assigned and has no slot.
 */
async function assignedThenSlotLost(s: Shared, org: Org) {
  const job = queue(s, org);
  const kick = s.h.core.kick;
  s.h.core.kick = () => {};
  await s.service.stepAll();
  s.h.core.kick = kick;
  if ((job.state as string) !== "assigned") throw new Error(`the job is ${job.state}`);
  const lowered = await setCapacity(s.h, { enabled: true, target: s.maximum - 1 }, s.f.hosts()[0]!.hostId);
  if (lowered.status !== 200) throw new Error(`lowering failed: ${lowered.status}`);
  return job as { state: string; requeues: number; requestId: string; jobId: string };
}

/** The host may hold what it held before: a slot is free again. */
async function slotBack(s: Shared) {
  const raised = await setCapacity(s.h, { enabled: true, target: s.maximum }, s.f.hosts()[0]!.hostId);
  if (raised.status !== 200) throw new Error(`raising failed: ${raised.status}`);
}

/** The organization that has the one free slot on offer now. */
async function holderOf(s: Shared): Promise<number> {
  for (let i = 0; i < 12; i++) {
    await pass(s);
    const holder = promised(s).findIndex((n) => n > 0);
    if (holder >= 0) return holder;
  }
  throw new Error("nobody has the slot on offer");
}

/** A pass that does not hold the invariant while a job is assigned for a slot that was lost: that is the breach being repaired. */
async function passLoose(s: Shared, ms = 5_000) {
  s.h.clock.advance(ms);
  await s.service.stepAll();
  await s.h.reconciler.tick();
  for (const host of s.f.hosts()) await s.f.work(host);
  await s.h.reconciler.tick();
  await s.service.stepAll();
}

describe("what was not measured, both ways (SIMULATED)", () => {
  for (const lowered of ["stays", "taken_back"] as const) {
    test(`capacity lowered under an assigned job, GitHub ${lowered === "stays" ? "leaves it assigned" : "takes it back at once"}: the job runs once a slot frees, on at most its second assignment`, async () => {
      const s = await sharing({ organizations: 2, free: 1 });
      s.h.github.actions.capacityLoweredUnderAssigned = lowered;
      const org = s.orgs[await holderOf(s)]!;
      const job = await assignedThenSlotLost(s, org);
      for (let i = 0; i < 3; i++) await passLoose(s);
      expect(freeSlots(s)).toBe(0);
      // No slot: 0 has gone to GitHub with the job assigned.
      expect(atGitHub(s, org).capacity).toBe(0);
      expect(job.state).toBe(lowered === "stays" ? "assigned" : "waiting");
      expect(job.requeues).toBe(lowered === "stays" ? 0 : 1);
      await slotBack(s);
      for (let i = 0; i < 12 && job.state !== "running"; i++) await passLoose(s);
      expect(job.state).toBe("running");
      expect(job.requeues).toBeLessThanOrEqual(1);
      expect(invariant(s)).toBeNull();
    }, 120_000);
  }

  for (const holds of [true, false]) {
    test(`a job taken back while no slot is free, and a capacity of 0 ${holds ? "holds it like a new job" : "does not hold it"}: ${holds ? "it waits unassigned and loses nothing more" : "it is assigned again at once, and is started first when a slot frees"}`, async () => {
      const s = await sharing({ organizations: 2, free: 1 });
      s.h.github.actions.capacityHoldsTakenBackJobs = holds;
      const org = s.orgs[await holderOf(s)]!;
      const job = await assignedThenSlotLost(s, org);
      // 300 s with no runner: GitHub takes the job back.
      for (let i = 0; i < 62; i++) await passLoose(s);
      expect(job.requeues).toBe(1);
      expect(job.state).toBe(holds ? "waiting" : "assigned");
      // Held: it stays at one assignment spent for as long as nothing frees. Not held: the second is spent too, and the third stays.
      for (let i = 0; i < 130; i++) await passLoose(s);
      expect(job.requeues).toBe(holds ? 1 : 2);
      expect(job.state).toBe(holds ? "waiting" : "assigned");
      // A slot frees. Its organization is first: held, by its turn (a job of it is known to wait); assigned, because it is owed.
      await slotBack(s);
      for (let i = 0; i < 12 && job.state !== "running"; i++) await passLoose(s);
      expect(job.state).toBe("running");
      expect(invariant(s)).toBeNull();
      expect(s.h.github.actions.violations).toEqual([]);
    }, 240_000);
  }

  for (const late of [true, false]) {
    test(`a slot frees only after the third assignment, and a late runner ${late ? "gets" : "does not get"} the stuck job: ${late ? "it runs" : "its runner is not kept, and the slot goes back to the pool"}`, async () => {
      const s = await sharing({ organizations: 2, free: 1 });
      s.h.github.actions.capacityHoldsTakenBackJobs = false;
      s.h.github.actions.lateRunnerGetsStuckJob = late;
      const org = s.orgs[await holderOf(s)]!;
      const job = await assignedThenSlotLost(s, org);
      // Sixteen minutes: taken back at 300 s and 600 s, and the third assignment stays.
      for (let i = 0; i < 192; i++) await passLoose(s);
      expect(job).toMatchObject({ state: "assigned", requeues: 2 });
      const shown = await view(s, org);
      expect(shown.jobs.noRunner.lastOffer).toBe(1);
      expect(shown.offer.line).toBe("job assigned, waiting for a slot");
      await slotBack(s);
      for (let i = 0; i < 12 && job.state !== "running"; i++) await passLoose(s);
      expect(job.state).toBe(late ? "running" : "assigned");
      // Either way the other organization is not shut out for good: once the runner is running or given up, the invariant holds again.
      if (late) expect(invariant(s)).toBeNull();
    }, 240_000);
  }

  for (const after of [true, false]) {
    test(`nobody listened for more than ten minutes while each organization had jobs queued, and GitHub ${after ? "assigns them when the sessions open again" : "assigns nothing until another job is queued"}`, async () => {
      let s = await sharing({ organizations: 2, free: 1 });
      s.h.github.actions.assignAfterGap = after;
      await pass(s);
      // A clean stop: the sessions are closed and nobody listens for twelve minutes. Two jobs of each organization are queued meanwhile.
      await s.service.shutdown();
      s.h.clock.advance(60_000);
      const jobs = s.orgs.flatMap((org) => [queue(s, org), queue(s, org)]);
      s.h.clock.advance(11 * 60_000);
      s = { ...s, ...restart(s) };
      for (let i = 0; i < 6; i++) await passLoose(s);
      for (let i = 0; i < 6; i++) await pass(s);
      if (!after) {
        expect(jobs.map((job) => job.state)).toEqual(["waiting", "waiting", "waiting", "waiting"]);
        // What the operator does: queue any job for the scale set. One for each organization here.
        for (const org of s.orgs) queue(s, org);
      }
      // One slot: one job at a time, never two organizations promised it, and every job runs in the end.
      let done = 0;
      for (let i = 0; i < 200 && done < (after ? 4 : 6); i++) {
        await pass(s);
        for (const org of s.orgs) {
          for (const job of running(s, org)) {
            done++;
            await end(s, job.requestId);
          }
        }
      }
      expect(done).toBe(after ? 4 : 6);
      expect([...s.h.github.actions.jobs.values()].every((job) => job.requeues === 0)).toBe(true);
    }, 240_000);
  }
});

describe("standing runners of other targets on the same hosts", () => {
  test("the pool is full of standing runners: no idle standing runner is withdrawn for a scale set, nothing is promised, and each line says there is no free slot", async () => {
    const s = await sharing({ organizations: 2, free: 0 });
    for (let i = 0; i < 6; i++) await pass(s);
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, octo: 1 });
    expect(freeSlots(s)).toBe(0);
    expect(promised(s)).toEqual([0, 0]);
    const job = queue(s, s.orgs[0]!);
    // Ten minutes: the job is never given, so it spends no assignment; the standing runners stand.
    for (let i = 0; i < 120; i++) await pass(s);
    expect(job).toMatchObject({ state: "waiting", requeues: 0 });
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, octo: 1 });
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id IS NULL AND state IN ('finished','failed')").get()).toEqual({ n: 0 });
    for (const org of s.orgs) expect((await view(s, org)).offer).toMatchObject({ state: "no_free_slot", line: "no free slot · 1 other organization" });
  }, 120_000);

  test("a standing target is given its minimum before any scale set is offered a slot", async () => {
    const s = await sharing({ organizations: 2, free: 1 });
    for (let i = 0; i < 4; i++) await pass(s);
    expect(promised(s).reduce((sum, n) => sum + n, 0)).toBe(1);
    // octo's standing limit is raised by one: the free slot is its.
    const octo = (await snapshotOf(s.h)).targets!.find((target) => target.account === "octo")!;
    expect((await s.h.operator("PUT", `/api/targets/${octo.id}`, { max: 2, min: 2 })).status).toBe(200);
    // The slot is promised to a scale set at GitHub: the standing runner is started only once the lower number has
    // gone out, a pass later. `pass` holds the invariant at every step of it.
    await pass(s, 1_000);
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, octo: 1 });
    expect(promised(s)).toEqual([0, 0]);
    for (let i = 0; i < 3; i++) await pass(s);
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, octo: 2 });
    expect(promised(s)).toEqual([0, 0]);
    expect(invariant(s)).toBeNull();
  }, 120_000);
});

describe("anything in any order (fuzzed against the stand-in)", () => {
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (const [organizations, free, yieldInTurn] of [[2, 1, false], [3, 1, false], [4, 2, false], [3, 1, true]] as Array<[number, number, boolean]>) {
    test(`${organizations} organizations, ${free} free${yieldInTurn ? ", SCALE_SET_YIELD=in_turn" : ""}: jobs queued and ended, limits changed and time passing at random never promise a slot twice`, async () => {
      for (const seed of yieldInTurn ? [1] : [1, 2]) {
        const s = await sharing({ organizations, free, env: yieldInTurn ? { ...ON, SCALE_SET_YIELD: "in_turn" } : ON });
        const next = random(seed * 7919 + organizations * 31 + free);
        const pick = <T>(from: T[]) => from[Math.floor(next() * from.length)]!;
        const octo = (await snapshotOf(s.h)).targets!.find((target) => target.account === "octo")!;
        let queued = 0;
        for (let step = 0; step < 120; step++) {
          const roll = next();
          if (roll < 0.3) {
            queue(s, pick(s.orgs));
            queued++;
          } else if (roll < 0.55) {
            const live = s.orgs.flatMap((org) => running(s, org));
            if (live.length) await end(s, pick(live).requestId);
          } else if (roll < 0.6) {
            const limit = pick([1, 2]);
            expect((await s.h.operator("PUT", `/api/targets/${octo.id}`, { max: limit, min: limit })).status).toBe(200);
          } else if (roll < 0.65) {
            expect((await s.h.operator("PATCH", `/api/accounts/${pick(s.orgs).installationId}`, { maxRunners: pick([null, 1, 2, 3]) })).status).toBe(200);
          }
          // `pass` throws when the promises at GitHub do not fit the free slots, after each of its five steps.
          await pass(s, pick([1_000, 2_000, 5_000, 5_000, 11_000]));
          // A job given on the last step of the pass has its runner started by the pass that step asked for.
          await s.h.reconciler.tick();
          if (!yieldInTurn && unlimited(s)) for (const org of s.orgs) expect(assignedNoRunner(s, org).length).toBeLessThanOrEqual(startingFor(s, org));
        }
        // Everything is let go and runs out: nothing is left assigned without a runner, and no job spent an assignment.
        // (A standing limit left raised keeps the slot it took: standing runners come first.)
        expect((await s.h.operator("PUT", `/api/targets/${octo.id}`, { max: 1, min: 1 })).status).toBe(200);
        for (const org of s.orgs) expect((await s.h.operator("PATCH", `/api/accounts/${org.installationId}`, { maxRunners: null })).status).toBe(200);
        const left = () => [...s.h.github.actions.jobs.values()].some((job) => job.state !== "completed");
        for (let i = 0; i < 600 && left(); i++) {
          for (const job of s.orgs.flatMap((org) => running(s, org))) await end(s, job.requestId);
          await pass(s);
        }
        const jobs = [...s.h.github.actions.jobs.values()];
        expect(jobs).toHaveLength(queued);
        expect(jobs.filter((job) => job.state !== "completed")).toEqual([]);
        if (!yieldInTurn) expect(jobs.filter((job) => job.requeues > 0)).toEqual([]);
        expect(s.h.github.actions.violations).toEqual([]);
      }
    }, 600_000);
  }
});

describe("an account's maximum (decision 11)", () => {
  test("1 to 64 or none; below what lives it stops offers and starts, never a running job; it counts standing runners too", async () => {
    const s = await sharing({ organizations: 2, free: 2 });
    await pass(s);
    const [acme, bolt] = s.orgs as [Org, Org];
    expect((await view(s, acme)).accountLimit).toEqual({ id: acme.installationId, max: null, live: 1 });
    for (const bad of [0, 65, 1.5, "3", true]) expect((await s.h.operator("PATCH", `/api/accounts/${acme.installationId}`, { maxRunners: bad })).status).toBe(400);
    expect((await s.h.operator("PATCH", `/api/accounts/${acme.installationId}`, {})).status).toBe(400);
    expect((await s.h.operator("PATCH", "/api/accounts/999999", { maxRunners: 2 })).status).toBe(404);

    // acme has one standing runner: a maximum of 1 leaves its scale set nothing.
    const set = await s.h.operator("PATCH", `/api/accounts/${acme.installationId}`, { maxRunners: 1 });
    expect(set.status).toBe(200);
    expect(((await set.json()) as { account: unknown }).account).toEqual({ id: acme.installationId, max: 1, live: 1 });
    for (let i = 0; i < 3; i++) await pass(s);
    // Both free slots are bolt's to be offered: acme can use neither.
    expect(promised(s)).toEqual([0, 2]);
    expect((await view(s, acme)).offer).toMatchObject({ state: "account_max", line: "organization at its maximum" });
    const held = queue(s, acme);
    for (let i = 0; i < 12; i++) await pass(s);
    expect(held).toMatchObject({ state: "waiting", requeues: 0 });
    // bolt is not held back by acme's maximum.
    const other = queue(s, bolt);
    await pass(s);
    await pass(s);
    expect(other.state).toBe("running");

    // Raised to 2: one scale-set runner beside the standing one, and no more.
    expect((await s.h.operator("PATCH", `/api/accounts/${acme.installationId}`, { maxRunners: 2 })).status).toBe(200);
    const more = queue(s, acme);
    for (let i = 0; i < 4; i++) await pass(s);
    expect([held.state, more.state].sort()).toEqual(["running", "waiting"]);
    expect((await view(s, acme)).accountLimit).toEqual({ id: acme.installationId, max: 2, live: 2 });
    // Lowered under the running job: it runs on.
    expect((await s.h.operator("PATCH", `/api/accounts/${acme.installationId}`, { maxRunners: 1 })).status).toBe(200);
    for (let i = 0; i < 4; i++) await pass(s);
    expect(running(s, acme)).toHaveLength(1);
    // None again, and bolt's job ends: a slot is free for the job that was held back.
    await end(s, other.requestId);
    expect((await s.h.operator("PATCH", `/api/accounts/${acme.installationId}`, { maxRunners: null })).status).toBe(200);
    for (let i = 0; i < 4; i++) await pass(s);
    expect(running(s, acme)).toHaveLength(2);
  }, 120_000);
});

describe("a restart in the middle of a round", () => {
  test("whose turn it was and since when is kept: the round goes on, and the slot is never promised twice across the restart", async () => {
    let s = await sharing({ organizations: 3, free: 1 });
    for (let i = 0; i < 5; i++) await pass(s);
    const before = s.orgs.map((org) => org.set().lastOfferedAt);
    s = { ...s, ...restart(s) };
    for (let i = 0; i < 40; i++) {
      await pass(s);
      expect(promised(s).reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(1);
    }
    const after = s.orgs.map((org) => org.set().lastOfferedAt!);
    for (const [index, at] of after.entries()) expect(at).toBeGreaterThan(before[index] ?? 0);
    expect(assignedNoRunner(s, s.orgs[0]!)).toEqual([]);
  }, 120_000);
});

test(`the name is the same in every organization: ${NAME}`, async () => {
  const s = await sharing({ organizations: 4, free: 1 });
  expect(s.orgs.map((org) => org.set().name)).toEqual([NAME, NAME, NAME, NAME]);
  expect(new Set(s.orgs.map((org) => org.set().githubId)).size).toBe(4);
}, 60_000);
