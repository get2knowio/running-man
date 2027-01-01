/**
 * The default rule of sharing (011, the owner's decision of 2026-12-31): free slots are offered to every
 * organization's scale set at once (`SCALE_SET_OFFER=all`). On a full pool two organizations can each be given a
 * job for one slot. What is held here is the rule that carries the design:
 *
 *   AN ASSIGNED JOB IS NEVER STRANDED WHILE A PLACE OF ITS KIND IS FREE.
 *
 * The job that got no slot waits as assigned and is started first when a slot frees: before any standing runner,
 * before anything is offered anew, the longest waiting first across organizations; across a restart of the server,
 * a drained host and a held kind. If no slot frees, GitHub takes the job back, and the record here follows it.
 *
 * Against the stand-in for GitHub's Actions service and stand-in workers. SIMULATED: it shows what this code does,
 * and nothing about GitHub. Time is the harness's clock, moved by hand: nothing waits.
 */
import { describe, expect, test } from "bun:test";
import { LINUX_ARM64 } from "../../shared/offerings";
import { capacityToSend } from "../../src/core/scale-set-session";
import { clearHold, setHold } from "../../src/db/capacity";
import { finish, restart, runnersOf, snapshotOf, turn } from "../scale-set-support";
import { atGitHub, freeSlots, queue, sharing, type Org, type Shared } from "../scale-set-sharing-support";
import { standing, targetOf } from "../targets-support";

/** GitHub is reported to take an assigned job with no runner back after this long. */
const TAKE_BACK_MS = 300_000;

const view = async (s: Shared, org: Org) => (await snapshotOf(s.h)).scaleSets!.find((set) => set.id === org.set().id)!;
const liveOf = (s: Shared, org: Org) => s.h.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed')").get(org.set().id)!.n;
const everStarted = (s: Shared, org: Org) => s.h.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ?").get(org.set().id)!.n;
const stateOf = (s: Shared, job: { requestId: string }) => s.h.github.actions.jobs.get(job.requestId)!.state;

/** Two organizations, one free slot, and a job of each given by GitHub for it: one runs, the other waits assigned. */
async function contested(env: Record<string, string> = {}) {
  const s = await sharing({ organizations: 2, free: 1, offer: "all", env });
  // Both were told of the one free slot.
  expect(s.orgs.map((org) => atGitHub(s, org).capacity)).toEqual([1, 1]);
  s.h.github.actions.jobRunsMs = null;
  const from = s.h.clock.now();
  const jobs = s.orgs.map((org) => queue(s, org));
  await turn(s);
  expect(jobs.map((job) => stateOf(s, job)).sort()).toEqual(["assigned", "running"]);
  const ran = jobs.findIndex((job) => stateOf(s, job) === "running");
  return { s, from, runs: { org: s.orgs[ran]!, job: jobs[ran]! }, waits: { org: s.orgs[1 - ran]!, job: jobs[1 - ran]! } };
}

/** A standing runner becomes due for the next free slot: the repository-served account may hold one more. */
async function standingDue(s: Shared) {
  const octo = targetOf(s.h, "octo");
  expect((await s.h.operator("PUT", `/api/targets/${octo.id}`, { max: 2, min: 2 })).status).toBe(200);
}

describe("free slots offered to every organization: an assigned job is never stranded while a slot is free (SIMULATED)", () => {
  test("two organizations are each given a job for one slot: one runs, the other waits as assigned, is shown as waiting, and is started first when the slot frees", async () => {
    const { s, from, runs, waits } = await contested();
    expect(liveOf(s, runs.org)).toBe(1);
    expect(liveOf(s, waits.org)).toBe(0);
    expect(freeSlots(s)).toBe(0);
    // What the operator sees: assigned and waiting for a slot, with since when; nothing needs a look yet.
    s.h.clock.advance(20_000);
    await turn(s);
    let shown = await view(s, waits.org);
    expect(shown.offer.line).toBe("job assigned, waiting for a slot");
    expect(shown.place).toMatchObject({ waiting: 1, line: "1 job assigned and waiting for a slot · oldest 20 s", takenBack: 0, takenBackLine: null });
    expect(shown.sharing).toMatchObject({ rule: "all" });
    expect(shown.sharing.note).toContain("two organizations can each be given a job for the same slot");
    expect((await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set")).toEqual([]);
    // Past the threshold it needs a look, at the top of the home page.
    s.h.clock.advance(60_000);
    await turn(s);
    expect((await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set").map((entry) => entry.line)).toEqual(["1 job given to it 1 min ago with no runner started"]);

    // The place frees: the waiting job has it, in the same round, well inside the time GitHub leaves it assigned.
    await finish(s, runs.job.requestId);
    expect(stateOf(s, waits.job)).toBe("running");
    expect(s.h.clock.now() - from).toBeLessThan(TAKE_BACK_MS / 2);
    expect(s.h.github.actions.jobs.get(waits.job.requestId)!.requeues).toBe(0);
    shown = await view(s, waits.org);
    expect(shown.place).toMatchObject({ waiting: 0, line: null });
    expect((await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set")).toEqual([]);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("a standing runner that is due at the same moment does not take the slot: the assigned job is started first, and the standing runner has the next slot", async () => {
    const { s, runs, waits } = await contested();
    await standingDue(s);
    s.h.clock.advance(5_000);
    await turn(s);
    const before = standing(s.h);
    expect(before.octo).toBe(1);

    await finish(s, runs.job.requestId);
    expect(stateOf(s, waits.job)).toBe("running");
    expect(standing(s.h)).toEqual(before);
    // The next slot that frees is the standing runner's: nobody is owed anything any more.
    await finish(s, waits.job.requestId);
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    expect(standing(s.h).octo).toBe(2);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("across a restart of the server: the waiting job is known again from the new session's totals, and is still started first, before a standing runner", async () => {
    const first = await contested();
    await standingDue(first.s);
    await first.s.service.shutdown();
    first.s.h.clock.advance(20_000);
    const s = restart(first.s);
    const { runs, waits } = first;
    await turn(s);
    // Nothing the stopped server held in memory is left: the job is owed by GitHub's own count.
    expect((await view(s, waits.org)).place).toMatchObject({ waiting: 1 });
    expect(stateOf(s, waits.job)).toBe("assigned");
    const before = standing(s.h);

    await finish(s, runs.job.requestId);
    expect(stateOf(s, waits.job)).toBe("running");
    expect(standing(s.h)).toEqual(before);
    expect(s.h.github.actions.jobs.get(waits.job.requestId)!.requeues).toBe(0);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("across a drained host: nothing is started for the waiting job while the host is drained, and when it goes on the job is started first", async () => {
    const { s, runs, waits } = await contested();
    await standingDue(s);
    const host = s.f.hosts()[0]!;
    expect((await s.h.operator("PUT", `/api/hosts/${host.hostId}/capacity`, { drain: true })).status).toBe(200);
    await finish(s, runs.job.requestId);
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    expect(everStarted(s, waits.org)).toBe(0);
    expect(stateOf(s, waits.job)).toBe("assigned");
    expect((await view(s, waits.org)).place).toMatchObject({ waiting: 1 });

    expect((await s.h.operator("PUT", `/api/hosts/${host.hostId}/capacity`, { drain: false })).status).toBe(200);
    for (let i = 0; i < 3 && stateOf(s, waits.job) !== "running"; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
      // Until the job has its runner, no standing runner is started on a slot it could have had.
      if (stateOf(s, waits.job) !== "running") expect(liveOf(s, waits.org) + freeSlots(s)).toBeGreaterThan(0);
    }
    expect(stateOf(s, waits.job)).toBe("running");
    expect(s.h.github.actions.jobs.get(waits.job.requestId)!.requeues).toBe(0);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("across a held kind: nothing is started while the kind is held on its host, and cleared, the waiting job is started first", async () => {
    const { s, runs, waits } = await contested();
    await standingDue(s);
    const host = s.f.hosts()[0]!;
    setHold(s.h.db, host.hostId, LINUX_ARM64, { kind: "image", code: "image_changed", detail: null, imageId: "sha256:held" }, s.h.clock.now());
    await finish(s, runs.job.requestId);
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    expect(everStarted(s, waits.org)).toBe(0);
    expect(stateOf(s, waits.job)).toBe("assigned");
    const octo = standing(s.h).octo;

    clearHold(s.h.db, host.hostId, LINUX_ARM64, "operator", s.h.clock.now(), "alice");
    for (let i = 0; i < 3 && stateOf(s, waits.job) !== "running"; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    expect(stateOf(s, waits.job)).toBe("running");
    expect(standing(s.h).octo).toBe(octo);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("the longest waiting first, across organizations: with three organizations given a job each for one slot, the two that wait are started in the order they were given", async () => {
    const s = await sharing({ organizations: 3, free: 1, offer: "all" });
    s.h.github.actions.jobRunsMs = null;
    const jobs = s.orgs.map((org) => queue(s, org));
    await turn(s);
    const running = jobs.filter((job) => stateOf(s, job) === "running");
    expect(running).toHaveLength(1);
    // The two that wait: make the one of the organization listed last the older by GitHub's order of giving.
    const waiting = jobs.filter((job) => stateOf(s, job) === "assigned");
    expect(waiting).toHaveLength(2);
    const since = waiting.map((job) => s.orgs[jobs.indexOf(job)]!.set().owedSince!);
    const order = since[0]! <= since[1]! ? waiting : [...waiting].reverse();
    // Made unambiguous: the second in the list has waited longer.
    s.h.db.run("UPDATE scale_sets SET owed_since = owed_since - 30000 WHERE id = ?", [s.orgs[jobs.indexOf(order[1]!)]!.set().id]);
    await finish(s, running[0]!.requestId);
    expect([stateOf(s, order[1]!), stateOf(s, order[0]!)]).toEqual(["running", "assigned"]);
    await finish(s, order[1]!.requestId);
    expect(stateOf(s, order[0]!)).toBe("running");
    expect(s.h.github.actions.violations).toEqual([]);
  });
});

describe("no slot frees: GitHub takes the waiting job back (SIMULATED)", () => {
  test("the record follows: no job is owed any more, no runner is started for a job that is gone, the operator is told with a count, and the job runs when it is given again", async () => {
    const { s, from, runs, waits } = await contested();
    // Nothing frees for the whole of the time GitHub leaves it assigned.
    while (s.h.clock.now() - from < TAKE_BACK_MS + 15_000) {
      s.h.clock.advance(15_000);
      await turn(s);
    }
    const job = s.h.github.actions.jobs.get(waits.job.requestId)!;
    expect(job.requeues).toBe(1);
    expect(job.state).not.toBe("running");
    expect(everStarted(s, waits.org)).toBe(0);
    let shown = await view(s, waits.org);
    // No phantom: what is owed is what GitHub counts as assigned now.
    expect(shown.totals!.assigned).toBe(0);
    expect(shown.place.waiting).toBe(0);
    expect(waits.org.set().owedSince).toBeNull();
    expect(shown.place.takenBack).toBe(1);
    expect(shown.place.takenBackLine).toBe("Waited for a slot; GitHub took it back once. GitHub queues such a job and gives it again, three times in all as reported from a live run. (A run cancelled while its job waited with no runner looks the same.) Shown until a job of this scale set starts, for a day at most, or until it is marked as seen.");
    expect((await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set").map((entry) => entry.line).join(" | ")).toContain("GitHub took it back once");

    // A slot frees at last: the job is given again and runs, and nothing more is said of it.
    await finish(s, runs.job.requestId);
    for (let i = 0; i < 4 && stateOf(s, waits.job) !== "running"; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    expect(stateOf(s, waits.job)).toBe("running");
    expect(everStarted(s, waits.org)).toBe(1);
    shown = await view(s, waits.org);
    expect(shown.place).toMatchObject({ waiting: 0, takenBack: 0, takenBackLine: null });
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);
});

describe("no slot frees, and GitHub gives the job again at once, as reported from a live run (SIMULATED)", () => {
  test("the job is counted as waiting again with one assignment spent, no runner is started for it meanwhile, and it is started first when a slot frees", async () => {
    const { s, from, runs, waits } = await contested();
    // REPORTED on 2026-12-30: taken back at 300 s and assigned again at once, whatever capacity was reported.
    s.h.github.actions.capacityHoldsTakenBackJobs = false;
    while (s.h.clock.now() - from < TAKE_BACK_MS + 15_000) {
      s.h.clock.advance(15_000);
      await turn(s);
    }
    expect(s.h.github.actions.jobs.get(waits.job.requestId)).toMatchObject({ state: "assigned", requeues: 1 });
    expect(everStarted(s, waits.org)).toBe(0);
    const shown = await view(s, waits.org);
    expect(shown.place).toMatchObject({ waiting: 1, takenBack: 1 });
    expect(shown.place.takenBackLine).toContain("GitHub took it back once");
    await standingDue(s);
    const before = standing(s.h);
    await finish(s, runs.job.requestId);
    expect(stateOf(s, waits.job)).toBe("running");
    expect(standing(s.h)).toEqual(before);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);
});

describe("nothing waits on a number reaching GitHub (SIMULATED)", () => {
  test("an organization whose polls GitHub limits for ten minutes keeps no slot idle: another organization's job and a standing runner have the slot at once", async () => {
    const s = await sharing({ organizations: 2, free: 1, offer: "all" });
    s.h.github.actions.jobRunsMs = null;
    const [limited, other] = s.orgs as [Org, Org];
    const id = limited.set().githubId!;
    // Every poll of that organization's session, for as long as the test runs: 429, "retry after 600 seconds".
    const end = s.h.github.actions.rateLimit((request, url) => request.method === "GET" && url.pathname.startsWith("/q/") && s.h.github.actions.sessions.get(url.pathname.slice(3))?.scaleSetId === id, 600);
    const job = queue(s, other);
    await turn(s);
    // The limited organization still holds its higher number at GitHub, and the slot is used all the same.
    expect(stateOf(s, job)).toBe("running");
    await finish(s, job.requestId);
    await standingDue(s);
    s.h.clock.advance(5_000);
    await turn(s);
    expect(standing(s.h).octo).toBe(2);
    expect(freeSlots(s)).toBe(0);
    end();
  });

  test("the number sent is looked at again when it is sent: a slot that filled since the plan is not offered, and never fewer than the runners that live", async () => {
    const s = await sharing({ organizations: 2, free: 1, offer: "all" });
    const [acme] = s.orgs as [Org, Org];
    // The plan of a moment ago says three places; one is free.
    s.h.core.scaleSets.capacity.set(acme.set().id, 3);
    expect(capacityToSend(s.h.core, acme.set())).toBe(1);
    // The place fills before the poll goes out.
    await standingDue(s);
    await s.h.reconciler.tick();
    for (const host of s.f.hosts()) await s.f.work(host);
    await s.h.reconciler.tick();
    s.h.core.scaleSets.capacity.set(acme.set().id, 3);
    expect(capacityToSend(s.h.core, acme.set())).toBe(0);
    await s.service.stepAll();
    expect(atGitHub(s, acme).capacity).toBe(0);
  });
});
