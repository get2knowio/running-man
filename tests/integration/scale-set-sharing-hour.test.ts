/**
 * What several organizations on the same slots ask of GitHub's Actions service in one simulated hour (011, slice
 * B2), and what turning costs. SIMULATED: the stand-in answers; the numbers say what this code sends, not what
 * GitHub allows. A poll is held for 50 seconds, as GitHub holds it, and is sent anew earlier only when the
 * capacity to report has changed or a message is there to be read.
 */
import { describe, expect, test } from "bun:test";
import { capacityToReport, stepScaleSet } from "../../src/core/scale-set-session";
import { exited } from "../scale-set-support";
import { invariant, queue, sharing, type Shared } from "../scale-set-sharing-support";

const HOLD_MS = 50_000;
const PASS_MS = 5_000;

interface Counted {
  /** Requests to the Actions service in the hour, by kind. */
  actions: Record<string, number>;
  /** Polls sent before the 50 seconds were up because the capacity to report had changed. */
  renewed: number;
  /** Jobs run in the hour. */
  ran: number;
  /** Assignments GitHub took back. */
  takenBack: number;
}

const kind = (request: { method: string; path: string; host: string }) =>
  request.host === "rest"
    ? "rest: registration token"
    : request.path.startsWith("/q/")
      ? request.method === "GET"
        ? "poll"
        : "acknowledge"
      : request.path.includes("generatejitconfig")
        ? "runner configuration"
        : request.path.includes("/sessions")
          ? request.method === "PATCH"
            ? "refresh session"
            : "session"
          : request.path.includes("acquirejobs")
            ? "acquire"
            : /agents\/\d+/.test(request.path)
              ? request.method === "DELETE"
                ? "remove runner"
                : "read runner"
              : "read scale set";

/** One hour in passes of five seconds. `everyMs`: each organization queues a job that often, and it runs for `runsMs`. */
async function hour(s: Shared, load: { everyMs: number; runsMs: number } | null): Promise<Counted> {
  const polled = new Map<string, number>();
  let renewed = 0;
  let ran = 0;
  const ending = new Map<string, number>();
  const from = s.h.github.actions.requests.length;
  const start = s.h.clock.now();
  const settle = async () => {
    // What the loop of each scale set would do by itself: a held poll comes back after 50 seconds or with a
    // message, and is ended early when the number it carries is no longer the one to report.
    for (let round = 0; round < 4; round++) {
      let stepped = false;
      for (const org of s.orgs) {
        const set = org.set();
        const github = s.h.github.actions.scaleSets.get(set.githubId!)!;
        const now = s.h.clock.now();
        const changed = set.sessionId !== null && capacityToReport(s.h.core, set) !== set.capacityReported;
        const message = github.queue.length > 0 || [...s.h.github.actions.jobs.values()].some((job) => job.scaleSetId === github.id && job.state === "waiting" && (github.capacity ?? 0) > [...s.h.github.actions.jobs.values()].filter((other) => other.scaleSetId === github.id && (other.state === "assigned" || other.state === "running")).length);
        if (!changed && !message && now - (polled.get(set.id) ?? -Infinity) < HOLD_MS) continue;
        if (changed && !message && now - (polled.get(set.id) ?? -Infinity) < HOLD_MS) renewed++;
        polled.set(set.id, now);
        await stepScaleSet(s.h.core, set.id);
        stepped = true;
      }
      await s.h.reconciler.tick();
      for (const host of s.f.hosts()) await s.f.work(host);
      await s.h.reconciler.tick();
      const broken = invariant(s);
      if (broken) throw new Error(`invariant broken at ${s.h.clock.now() - start}: ${broken}`);
      if (!stepped) break;
    }
  };
  for (let at = 0; at < 3_600_000; at += PASS_MS) {
    s.h.clock.advance(PASS_MS);
    if (load && at % load.everyMs === 0) for (const org of s.orgs) queue(s, org);
    for (const job of [...s.h.github.actions.jobs.values()]) {
      if (job.state !== "running") continue;
      if (!ending.has(job.requestId)) ending.set(job.requestId, s.h.clock.now() + load!.runsMs);
      if (s.h.clock.now() < ending.get(job.requestId)!) continue;
      const runner = s.h.github.actions.runners.get(job.runnerId!)!;
      s.h.github.actions.finishJob(job.requestId);
      await exited(s, runner.name);
      ran++;
    }
    await settle();
  }
  const actions: Record<string, number> = {};
  for (const request of s.h.github.actions.requests.slice(from)) actions[kind(request)] = (actions[kind(request)] ?? 0) + 1;
  expect(s.h.github.actions.violations).toEqual([]);
  return { actions: Object.fromEntries(Object.entries(actions).sort()), renewed, ran, takenBack: [...s.h.github.actions.jobs.values()].reduce((sum, job) => sum + job.requeues, 0) };
}

/**
 * Each organization queues a job every five minutes; a job runs for one minute.
 *
 * What the numbers below say. With room for everybody nothing turns: 72 polls an hour for each scale set, as for
 * one alone. A turn that ends costs two polls: the lower number for the organization that gives the slot up, then
 * the higher one for the next. With one free slot and nobody using it that is about 360 to 430 polls an hour over
 * all organizations; with three free slots among four organizations every scale set is renewed every ten seconds
 * (about 1440 an hour). A busy slot is not handed round, so load lowers the number. A host may hold 8 runners, so
 * four organizations with a standing runner each never have room for all on one host.
 */
const LOAD = { everyMs: 300_000, runsMs: 60_000 };

describe("requests to the Actions service in one hour (SIMULATED)", () => {
  const cases: Array<{ organizations: number; free: number; load: boolean }> = [
    { organizations: 2, free: 2, load: false },
    { organizations: 2, free: 1, load: false },
    { organizations: 2, free: 1, load: true },
    { organizations: 4, free: 3, load: false },
    { organizations: 4, free: 1, load: false },
    { organizations: 4, free: 1, load: true },
  ];
  for (const { organizations, free, load } of cases) {
    const name = `${organizations} organizations, ${free} free ${free === 1 ? "slot" : "slots"}, ${load ? "a one-minute job of each every five minutes" : "idle"}`;
    test(name, async () => {
      const s = await sharing({ organizations, free });
      const counted = await hour(s, load ? LOAD : null);
      expect({ name, ...counted }).toEqual(EXPECTED[name]!);
      // No assignment was ever taken back: no job was given without a slot.
      expect(counted.takenBack).toBe(0);
      if (load) expect(counted.ran).toBeGreaterThanOrEqual(organizations * 11);
    }, 300_000);
  }
});

const EXPECTED: Record<string, { name: string } & Counted> = {
  "2 organizations, 2 free slots, idle": {"name": "2 organizations, 2 free slots, idle", "actions": {"poll": 145, "read scale set": 142, "rest: registration token": 2}, "renewed": 1, "ran": 0, "takenBack": 0},
  "2 organizations, 1 free slot, idle": {"name": "2 organizations, 1 free slot, idle", "actions": {"poll": 362, "read scale set": 180, "rest: registration token": 4}, "renewed": 360, "ran": 0, "takenBack": 0},
  "2 organizations, 1 free slot, a one-minute job of each every five minutes": {"name": "2 organizations, 1 free slot, a one-minute job of each every five minutes", "actions": {"acknowledge": 72, "poll": 302, "read runner": 24, "read scale set": 216, "remove runner": 24, "rest: registration token": 4, "runner configuration": 24}, "renewed": 193, "ran": 24, "takenBack": 0},
  "4 organizations, 3 free slots, idle": {"name": "4 organizations, 3 free slots, idle", "actions": {"poll": 1442, "read scale set": 476, "rest: registration token": 8}, "renewed": 1438, "ran": 0, "takenBack": 0},
  "4 organizations, 1 free slot, idle": {"name": "4 organizations, 1 free slot, idle", "actions": {"poll": 648, "read scale set": 428, "rest: registration token": 8}, "renewed": 431, "ran": 0, "takenBack": 0},
  "4 organizations, 1 free slot, a one-minute job of each every five minutes": {"name": "4 organizations, 1 free slot, a one-minute job of each every five minutes", "actions": {"acknowledge": 144, "poll": 387, "read runner": 48, "read scale set": 386, "remove runner": 48, "rest: registration token": 8, "runner configuration": 48}, "renewed": 47, "ran": 48, "takenBack": 0},
};
