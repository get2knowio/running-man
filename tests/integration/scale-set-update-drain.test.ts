/**
 * Scale sets (011) and the drain of a host for an update of its worker (009 increment B, issue #119), which did
 * not exist when scale sets were written. What is held here:
 *
 *  - a host drained for an update is no free slot: nothing is offered to GitHub for it, and no scale-set runner
 *    is started on it, from the moment the drain begins and not from the host's next capacity step;
 *  - "a free slot is never promised to two organizations at once" holds across a drain that begins in the middle
 *    of a turn: the one promise that stood is withdrawn, and nobody else is promised anything meanwhile;
 *  - a scale-set runner that has a job there finishes it: it is never told to stop or to leave, and the host is
 *    not switched while it runs, exactly as for a standing runner;
 *  - when the update is over the slots are offered again, and a job that was given just before the drain is
 *    started first.
 *
 * Against the stand-in for GitHub's Actions service and stand-in workers. SIMULATED: it shows what the logic
 * does, and nothing about GitHub. Time is the harness's clock, moved by hand: nothing waits.
 */
import { describe, expect, test } from "bun:test";
import { LINUX_ARM64 } from "../../shared/offerings";
import type { Snapshot } from "../../shared/snapshot";
import { REMOTE_UPDATE } from "../../shared/update";
import { VERSION } from "../../shared/version";
import { launchGate } from "../../src/core/reconcile";
import { runScaleSetStep } from "../../src/core/scale-set-plan";
import { updateHold } from "../../src/core/update";
import { clearHold, setHold } from "../../src/db/capacity";
import { getHost } from "../../src/db/hosts";
import { exited, snapshotOf } from "../scale-set-support";
import { atGitHub, invariant, promised, queue, sharing, type Org, type Shared } from "../scale-set-sharing-support";
import { claim, pollMac, report } from "../support";
import { standing } from "../targets-support";
import { ASSET, BEHIND, manifest, STATED } from "./update-support";

type Told = { command: string; runnerId?: string; action?: string; updateId?: string; runner?: { id: string; name: string } };

/** What a worker that can be updated from the dashboard says of how it is installed. */
const INSTALL = { layout: "managed", service: "managed", asset: ASSET["linux-arm64"], selfUpdate: true, remoteUpdate: REMOTE_UPDATE, ...STATED.linux };

const liveOf = (s: Shared, org: Org) => s.h.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed')").get(org.set().id)!.n;
const scaleSetRunners = (s: Shared) =>
  s.h.db.query<{ id: string; state: string; created_at: number }, []>("SELECT id, state, created_at FROM runners WHERE scale_set_id IS NOT NULL ORDER BY created_at, rowid").all();
const view = async (s: Shared, org: Org) => (await snapshotOf(s.h)).scaleSets!.find((set) => set.id === org.set().id)!;

/**
 * Two organizations with a scale set each on one host that has one slot free, and that host's worker as one
 * that takes an update from the dashboard: it says how it is installed at every contact, as such a worker does.
 */
async function world(offer: "one_at_a_time" | "all" = "one_at_a_time") {
  const s = await sharing({ organizations: 2, free: 1, offer, env: { RELEASE_MANIFEST: manifest() } });
  const host = s.f.hosts()[0]!;
  const told: Told[] = [];
  let version = BEHIND;
  const mine = () => s.f.running.get(host.hostId)!;
  const held = () => updateHold(s.h.core, host.hostId) !== null;

  /** The host does what it is told until it is told nothing more; an update instruction is handed back. */
  async function work(): Promise<Told | null> {
    for (let step = 0; step < 40; step++) {
      const command = (await pollMac(s.h, host.token, s.maximum, mine().map((runner) => runner.id), { workerVersion: version, install: INSTALL })) as Told & { runner: Parameters<typeof claim>[2] & { id: string; name: string } };
      told.push(command);
      if (command.command === "start") {
        const claimed = await claim(s.h, host.token, command.runner);
        if (claimed.status === 200) {
          await report(s.h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
          s.h.github.goOnline(command.runner.name);
          mine().push(command.runner as never);
        }
      } else if (command.command === "retire" || command.command === "stop" || command.command === "cleanup") {
        const index = mine().findIndex((runner) => runner.id === command.runnerId);
        if (index >= 0) mine().splice(index, 1);
        await report(s.h, host.token, command.runnerId!, { type: "container_exited", exitCode: 0 });
        await report(s.h, host.token, command.runnerId!, { type: "cleanup", containerRemoved: true });
      } else return command.command === "update" ? command : null;
      await s.h.reconciler.tick();
    }
    return null;
  }

  /**
   * What holds at every instant, drain or none: never two organizations with something promised (there is one
   * free slot), and while the host is held nothing is started on it for a scale set.
   */
  const startedWhileHeld: string[] = [];
  let known = new Set(scaleSetRunners(s).map((runner) => runner.id));
  function check(where: string) {
    const open = promised(s);
    // The promise is the stricter option's; by default every organization is told of the free slots.
    if (offer === "one_at_a_time") if (open.filter((n) => n > 0).length > 1 || open.reduce((sum, n) => sum + n, 0) > 1) throw new Error(`${where}: promised ${JSON.stringify(open)} at ${s.h.clock.now()}`);
    for (const runner of scaleSetRunners(s)) {
      if (known.has(runner.id)) continue;
      known.add(runner.id);
      if (held()) startedWhileHeld.push(runner.id);
    }
  }

  /** One pass of everything, `ms` later. Returns the update instruction the host was given, if any. */
  async function pass(ms = 5_000): Promise<Told | null> {
    s.h.clock.advance(ms);
    await s.service.stepAll();
    check("loop");
    await s.h.reconciler.tick();
    check("plan");
    const update = await work();
    check("host");
    await s.h.reconciler.tick();
    check("plan again");
    await s.service.stepAll();
    check("loop again");
    return update;
  }

  const say = async (updateId: string, event: unknown) => expect((await s.h.worker(`/updates/${updateId}/events`, event, host.token)).status).toBe(200);

  /** Asked for in the dashboard, fetched and verified by the host: staged. With `hold`, the drain begins as soon as it is. */
  async function staged(hold: boolean): Promise<string> {
    // The first contact as a worker that is behind and says how it is installed.
    await work();
    const asked = await s.h.operator("POST", `/api/hosts/${host.hostId}/update`, { confirm: true, hold });
    expect(asked.status).toBe(202);
    const sent = await work();
    expect(sent).toMatchObject({ command: "update", action: "prepare" });
    await say(sent!.updateId!, { type: "progress", phase: "fetching" });
    await say(sent!.updateId!, { type: "prepared" });
    return sent!.updateId!;
  }

  /** "Drain, then update", pressed now. */
  async function drainNow() {
    expect((await s.h.operator("POST", `/api/hosts/${host.hostId}/update/hold`, {})).status).toBe(200);
    expect(held()).toBe(true);
  }

  /** The host switches and its new worker makes its first contact. */
  async function switched(updateId: string) {
    await say(updateId, { type: "progress", phase: "installing" });
    await say(updateId, { type: "progress", phase: "restarting" });
    version = VERSION;
    await work();
    expect(held()).toBe(false);
  }

  /** The organization that has the one free slot on offer at GitHub now. */
  async function holder(): Promise<Org> {
    for (let i = 0; i < 12; i++) {
      await pass();
      const index = promised(s).findIndex((n) => n > 0);
      if (index >= 0) return s.orgs[index]!;
    }
    throw new Error("nobody has the slot on offer");
  }

  return { s, host, told, work, pass, staged, drainNow, switched, holder, held, startedWhileHeld, gate: () => launchGate(s.h.core, getHost(s.h.db, host.hostId)!, LINUX_ARM64) };
}

describe("a host drained for an update of its worker, with scale sets on its slots (SIMULATED)", () => {
  test("the drain begins in the middle of a turn: the one promise is withdrawn, nobody else is promised the slot, nothing is started there, and the slots are offered again afterwards", async () => {
    const w = await world();
    const { s } = w;
    const updateId = await w.staged(false);
    // Staged, and still served: the turns go on as if nothing were asked.
    expect(w.held()).toBe(false);
    const first = await w.holder();
    const other = s.orgs.find((org) => org !== first)!;
    expect(atGitHub(s, first).capacity).toBe(1);
    const rows = scaleSetRunners(s).length;

    await w.drainNow();
    // This instant: GitHub still holds the 1 it was sent for the organization whose turn it is. That promise was made
    // before the drain; it is nobody else's, and it is taken back with the next thing GitHub is sent.
    expect(promised(s)).toEqual(s.orgs.map((org) => (org === first ? 1 : 0)));
    expect(w.gate()).toBe("updating");

    await s.h.reconciler.tick();
    await s.service.stepAll();
    expect(promised(s)).toEqual([0, 0]);
    for (const org of s.orgs) expect(atGitHub(s, org).capacity).toBe(liveOf(s, org));

    // What each line says meanwhile: not a blank, and not "no host" with no reason.
    for (const org of s.orgs) {
      const shown = await view(s, org);
      expect(shown).toMatchObject({ state: "no_host", noHostBecause: "updating" });
      expect(shown.sentence).toContain("drained for an update of its worker");
      expect(shown.offer).toEqual({ state: null, sharedWith: 0, line: null, givingWay: false });
    }
    // The host's own row says the same thing main says of any host drained for an update.
    const snapshot: Snapshot = await snapshotOf(s.h);
    expect(snapshot.hosts[0]!.offerings.find((offering) => offering.offering === LINUX_ARM64)!.capacity).toMatchObject({ hold: { code: "updating", update: { phase: "draining", targetVersion: VERSION } } });

    // A job of the organization that was waiting its turn, queued now: it is not given, because nothing is on offer.
    const job = queue(s, other);
    let apply: Told | null = null;
    for (let i = 0; i < 8 && !apply; i++) {
      apply = await w.pass();
      expect(promised(s)).toEqual([0, 0]);
    }
    expect(job.state).not.toBe("assigned");
    expect(job.requeues).toBe(0);
    // The standing runners without a job were withdrawn for the update, and the host, empty, is told to switch.
    expect(apply).toMatchObject({ command: "update", action: "apply", updateId });
    expect(standing(s.h)).toEqual({});
    expect(scaleSetRunners(s).length).toBe(rows);
    expect(w.startedWhileHeld).toEqual([]);

    // While it restarts: still nothing, and the line says so.
    await s.h.reconciler.tick();
    await s.service.stepAll();
    expect(promised(s)).toEqual([0, 0]);
    expect((await view(s, first)).noHostBecause).toBe("updating");

    await w.switched(updateId);
    for (let i = 0; i < 12 && (job.state as string) !== "running"; i++) await w.pass();
    // Served again: the job that waited at GitHub was given on an offer and ran, on its first assignment.
    expect(job.state as string).toBe("running");
    expect(job.requeues).toBe(0);
    expect(w.gate()).toBeNull();
    for (let i = 0; i < 6; i++) await w.pass();
    // And the rule the whole feature stands on holds as it did before the update.
    expect(invariant(s)).toBeNull();
    expect((await view(s, first)).state).toBe("listening");
    expect(w.startedWhileHeld).toEqual([]);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);

  test("a job given in the instant before the drain: no runner is started for it on the drained host, the other organization is promised nothing, the update is not held up by it, and it is started first afterwards", async () => {
    const w = await world();
    const { s } = w;
    const updateId = await w.staged(false);
    const first = await w.holder();
    const other = s.orgs.find((org) => org !== first)!;

    // GitHub gives the job against the slot on offer, and in that instant, before the pool is planned, the drain begins.
    const job = queue(s, first);
    const kick = s.h.core.kick;
    s.h.core.kick = () => {};
    await s.service.stepAll();
    s.h.core.kick = kick;
    expect(job.state).toBe("assigned");
    const rows = scaleSetRunners(s).length;
    await w.drainNow();
    // The pool is planned for scale sets before this host's own capacity step has run again: what that step found
    // a moment ago says a slot is free here. The plan reads the hold itself, and starts nothing.
    await runScaleSetStep(s.h.core);
    expect(scaleSetRunners(s).length).toBe(rows);
    expect(s.h.core.scaleSets.capacity.get(first.set().id)).toBe(liveOf(s, first));
    expect(s.h.core.scaleSets.capacity.get(other.set().id)).toBe(liveOf(s, other));

    let apply: Told | null = null;
    for (let i = 0; i < 8 && !apply; i++) {
      apply = await w.pass();
      // The job is this organization's and has no slot; the other's number never rises above its own runners.
      expect(atGitHub(s, other).capacity).toBe(liveOf(s, other));
    }
    expect(scaleSetRunners(s).length).toBe(rows);
    expect(w.startedWhileHeld).toEqual([]);
    // Assigned with no runner, and said so with the reason: the host is being updated.
    const shown = await view(s, first);
    expect(shown).toMatchObject({ state: "no_host", noHostBecause: "updating" });
    expect(shown.jobs).toMatchObject({ waiting: 1, waitingBecause: "no_host" });
    // A job with no runner holds nothing on the host: the update goes on.
    expect(apply).toMatchObject({ command: "update", action: "apply", updateId });

    await w.switched(updateId);
    let startedFirst: boolean | null = null;
    for (let i = 0; i < 12 && (job.state as string) !== "running"; i++) {
      await w.pass();
      // Until its runner is up, nothing is offered to the other organization.
      if ((job.state as string) !== "running" && promised(s)[s.orgs.indexOf(other)]! > 0) startedFirst = false;
    }
    expect(job.state as string).toBe("running");
    expect(startedFirst).toBeNull();
    // Well inside the five minutes GitHub is reported to leave an assigned job: no assignment was spent.
    expect(job.requeues).toBe(0);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);

  test("a scale-set runner with a job on the drained host finishes it: it is never told to stop or leave, the host is not switched while it runs, and is as soon as it has ended", async () => {
    const w = await world();
    const { s } = w;
    const updateId = await w.staged(false);
    const first = await w.holder();
    const other = s.orgs.find((org) => org !== first)!;
    const job = queue(s, first);
    for (let i = 0; i < 6 && (job.state as string) !== "running"; i++) await w.pass();
    expect(job.state as string).toBe("running");
    const busy = scaleSetRunners(s).filter((runner) => runner.state === "busy");
    expect(busy).toHaveLength(1);

    await w.drainNow();
    const from = w.told.length;
    for (let i = 0; i < 24; i++) {
      // Two minutes with the job running: the host is not told to switch.
      expect(await w.pass()).toBeNull();
      // The runner goes on, and GitHub's number for the organization no longer counts it: the host starts nothing,
      // so the slot is not one the next job may be given on when this one ends (issue #298). Nobody is promised anything.
      expect(atGitHub(s, first).capacity).toBe(0);
      expect(atGitHub(s, other).capacity).toBe(0);
      expect(promised(s)).toEqual([0, 0]);
    }
    expect(scaleSetRunners(s).filter((runner) => runner.state === "busy").map((runner) => runner.id)).toEqual(busy.map((runner) => runner.id));
    expect(w.told.slice(from).filter((answer) => answer.runnerId === busy[0]!.id)).toEqual([]);
    expect(w.told.slice(from).filter((answer) => answer.command === "stop")).toEqual([]);
    expect(s.h.db.query("SELECT retire_requested_at, stop_requested_at FROM runners WHERE id = ?").get(busy[0]!.id)).toEqual({ retire_requested_at: null, stop_requested_at: null });
    // The standing runners without a job are gone; the one runner left is the one with the job.
    expect(standing(s.h)).toEqual({});
    expect(w.startedWhileHeld).toEqual([]);

    // The job ends its own way.
    const runner = s.h.github.actions.runners.get(s.h.github.actions.jobs.get(job.requestId)!.runnerId!)!;
    s.h.github.actions.finishJob(job.requestId);
    await exited(s, runner.name);
    let apply: Told | null = null;
    for (let i = 0; i < 6 && !apply; i++) apply = await w.pass();
    expect(apply).toMatchObject({ command: "update", action: "apply", updateId });
    expect(w.startedWhileHeld).toEqual([]);

    await w.switched(updateId);
    // Offered again, in turns as before the update: one organization at a time, and nobody in the instant between
    // two turns, when the lower number has gone out and the higher one has not yet.
    const sums: number[] = [];
    for (let i = 0; i < 8; i++) {
      await w.pass();
      sums.push(promised(s).reduce((sum, n) => sum + n, 0));
    }
    expect(invariant(s)).toBeNull();
    expect(Math.max(...sums)).toBe(1);
    expect(sums.filter((sum) => sum === 1).length).toBeGreaterThanOrEqual(4);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);
});

describe("the default rule (SCALE_SET_OFFER=all) across a drain for an update (SIMULATED)", () => {
  test("both organizations are given a job for the one slot just before the drain: nothing is started on the drained host, nothing is offered meanwhile, and afterwards both jobs run before a standing runner that left with the drain comes back", async () => {
    const w = await world("all");
    const { s } = w;
    const updateId = await w.staged(false);
    await w.pass();
    expect(s.orgs.map((org) => atGitHub(s, org).capacity)).toEqual([1, 1]);
    s.h.github.actions.jobRunsMs = null;
    const jobs = s.orgs.map((org) => queue(s, org));
    const kick = s.h.core.kick;
    s.h.core.kick = () => {};
    await s.service.stepAll();
    s.h.core.kick = kick;
    // Two jobs given for one slot: what the default accepts.
    expect(jobs.map((job) => job.state)).toEqual(["assigned", "assigned"]);
    const rows = scaleSetRunners(s).length;
    await w.drainNow();
    await runScaleSetStep(s.h.core);
    expect(scaleSetRunners(s).length).toBe(rows);

    let apply: Told | null = null;
    for (let i = 0; i < 8 && !apply; i++) {
      apply = await w.pass();
      // While the host is drained no number above its own runners goes to GitHub for either.
      for (const org of s.orgs) expect(atGitHub(s, org).capacity).toBe(liveOf(s, org));
    }
    expect(scaleSetRunners(s).length).toBe(rows);
    expect(w.startedWhileHeld).toEqual([]);
    for (const org of s.orgs) expect((await view(s, org)).place).toMatchObject({ waiting: 1 });
    expect(apply).toMatchObject({ command: "update", action: "apply", updateId });

    await w.switched(updateId);
    // The standing runners left with the drain: three of them are due again, and there are four places.
    // The two jobs come first: both run before the last standing runner is back.
    let standingWhenBothRan: number | null = null;
    for (let i = 0; i < 12 && standingWhenBothRan === null; i++) {
      await w.pass();
      if (jobs.every((job) => (job.state as string) === "running")) standingWhenBothRan = Object.values(standing(s.h)).reduce((sum, n) => sum + n, 0);
    }
    expect(jobs.map((job) => job.state as string)).toEqual(["running", "running"]);
    expect(standingWhenBothRan).toBeLessThanOrEqual(2);
    expect(jobs.map((job) => job.requeues)).toEqual([0, 0]);
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);
});

describe("a job ends on a host that is draining for an update, and its organization has another queued (SIMULATED; issue #298, reported 2027-01-01)", () => {
  for (const offer of ["all", "one_at_a_time"] as const) {
    test(`${offer}: the queued job is not given in the instant the running one ends, nor at any time in the drain; it is given and started when the update is over`, async () => {
      const w = await world(offer);
      const { s } = w;
      const updateId = await w.staged(false);
      const first = offer === "all" ? s.orgs[0]! : await w.holder();
      if (offer === "all") await w.pass();
      const running = queue(s, first);
      for (let i = 0; i < 6 && (running.state as string) !== "running"; i++) await w.pass();
      expect(running.state as string).toBe("running");
      expect(atGitHub(s, first).capacity).toBe(1);

      await w.drainNow();
      // The next thing GitHub is sent says so: the runner is not told to stop, and it is no longer in the number.
      expect(await w.pass()).toBeNull();
      expect(liveOf(s, first)).toBe(1);
      expect(atGitHub(s, first).capacity).toBe(0);
      expect((await view(s, first)).capacity.reported).toBe(0);

      // Queued in the middle of the drain, behind the running job.
      const next = queue(s, first);
      for (let i = 0; i < 4; i++) {
        expect(await w.pass()).toBeNull();
        expect(next.state).toBe("waiting");
      }

      // The running job ends. At GitHub that is one instant: the stand-in assigns whatever the number it holds allows,
      // before the host has said anything and before this server has read a message.
      const runner = s.h.github.actions.runners.get(s.h.github.actions.jobs.get(running.requestId)!.runnerId!)!;
      s.h.github.actions.finishJob(running.requestId);
      expect(next.state).toBe("waiting");
      await exited(s, runner.name);
      let apply: Told | null = null;
      for (let i = 0; i < 6 && !apply; i++) {
        apply = await w.pass();
        expect(next.state).toBe("waiting");
        expect(atGitHub(s, first).capacity).toBe(0);
      }
      // Nothing was given to a host that starts nothing, so the row has nothing "assigned and waiting for a slot".
      expect((await view(s, first)).place).toMatchObject({ waiting: 0, line: null });
      expect((await view(s, first)).jobs).toMatchObject({ waiting: 0 });
      expect(apply).toMatchObject({ command: "update", action: "apply", updateId });
      expect(w.startedWhileHeld).toEqual([]);

      // The drain ends: the capacity returns, and the job is given and started on its first assignment.
      await w.switched(updateId);
      for (let i = 0; i < 12 && (next.state as string) !== "running"; i++) await w.pass();
      expect(next.state as string).toBe("running");
      expect(next.requeues).toBe(0);
      expect(atGitHub(s, first).capacity).toBeGreaterThanOrEqual(1);
      expect(w.startedWhileHeld).toEqual([]);
      expect(s.h.github.actions.violations).toEqual([]);
    }, 120_000);
  }
});

describe("a kind that is held on its host (SIMULATED)", () => {
  test("a held offering offers no slot to a scale set and has no runner started on it; cleared, the slot is offered again", async () => {
    const w = await world();
    const { s } = w;
    const first = await w.holder();
    const rows = scaleSetRunners(s).length;
    setHold(s.h.db, w.host.hostId, LINUX_ARM64, { kind: "image", code: "image_changed", detail: null, imageId: "sha256:held" }, s.h.clock.now());

    // From this moment, not from the host's next capacity step: the plan reads the hold itself.
    const job = queue(s, first);
    const kick = s.h.core.kick;
    s.h.core.kick = () => {};
    await s.service.stepAll();
    s.h.core.kick = kick;
    expect(job.state).toBe("assigned");
    await runScaleSetStep(s.h.core);
    expect(scaleSetRunners(s).length).toBe(rows);
    for (const org of s.orgs) expect(s.h.core.scaleSets.capacity.get(org.set().id)).toBe(liveOf(s, org));
    for (let i = 0; i < 6; i++) await w.pass();
    expect(scaleSetRunners(s).length).toBe(rows);
    expect(promised(s)).toEqual([0, 0]);
    for (const org of s.orgs) {
      const shown = await view(s, org);
      expect(shown).toMatchObject({ state: "no_host", noHostBecause: "held" });
      expect(shown.sentence).toContain("this kind is held on the host that offers it");
    }

    clearHold(s.h.db, w.host.hostId, LINUX_ARM64, "operator", s.h.clock.now(), "alice");
    for (let i = 0; i < 12 && (job.state as string) !== "running"; i++) await w.pass();
    expect(job.state as string).toBe("running");
    for (let i = 0; i < 6; i++) await w.pass();
    expect(invariant(s)).toBeNull();
    expect(s.h.github.actions.violations).toEqual([]);
  }, 120_000);
});
