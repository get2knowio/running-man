/**
 * Draining a host for the update of its worker, and serving it again afterwards (issue #119): the operation an
 * operator starts in the dashboard, or the host's own `update --drain` asks the server for. Every state it passes
 * through and everything that can interrupt it: the server starting again, the host losing contact, its worker
 * starting again, a failure, a rollback, a cancel.
 *
 * What holds on every path, and is asserted on every path here:
 *  - what the operator asked for (the `capacity` rows: target, enabled, Drain) is the same before and after;
 *  - a job is never ended: no runner with a job is told to stop or to retire;
 *  - a host the operator drained is not resumed;
 *  - never two hosts drained for an update at once.
 *
 * The hosts are the suite's stand-in workers; nothing here is a real machine, engine or GitHub. Time is the
 * harness's clock, moved by hand: nothing waits.
 */
import { describe, expect, test } from "bun:test";
import { LINUX_ARM64, LINUX_ARM64_SBX } from "../../shared/offerings";
import type { HostUpdateStatus } from "../../shared/update";
import { CONTACT_LOST_DEADLINE_MS, DRAIN_LONG_MS, HOST_REQUESTED_BY, PREPARE_DEADLINE_MS, REMOTE_UPDATE, RESTORE_LONG_MS, RETURN_DEADLINE_MS } from "../../shared/update";
import { VERSION } from "../../shared/version";
import { launchGate } from "../../src/core/reconcile";
import { updateHold } from "../../src/core/update";
import { listHostEvents } from "../../src/db/host-events";
import { getHost, listActiveHosts } from "../../src/db/hosts";
import { isTerminal, listHostRunners } from "../../src/db/runners";
import { claim, createHarness, enable, pairHost, reconcileMac, record, report, selectRepo, setCapacity, standInOf, type Harness } from "../support";
import { ASSET, ask, BEHIND, capacityRows, contact, fleet, prepared, refusal, rows, say, shown, snapshot, STATED, sumOf, updateEvents, type Stand } from "./update-support";

type Answer = { command: string; runnerId?: string; action?: string; updateId?: string; runner?: { id: string; name: string; launchId: string; imageRef: string } };

/** A host being served, and everything it was told: what the invariants are read from. */
interface World {
  h: Harness;
  host: Stand;
  /** Runners the stand-in holds now. */
  running: string[];
  names: Map<string, string>;
  /** Every answer the host was given, in order. */
  told: Answer[];
  /** The `capacity` rows when the scenario began. */
  capacity: string;
  target: number;
}

/** The same database, clock and GitHub; another server process. Nothing in memory survives it. */
async function restarted(h: Harness, w: World): Promise<Harness> {
  const again = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false, env: { RELEASE_MANIFEST: h.core.config.releaseManifest } });
  // A server that has just started asks every host what it holds before it plans anything for it, as ever.
  await again.reconciler.tick();
  await reconcileMac(again, w.host.token, { maxRunners: 2, running: w.running });
  return again;
}

/** Time passes with the host in contact throughout: a contact and a control step every half minute. */
async function pass(w: World, ms: number, h: Harness = w.h): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (let left = ms; left > 0; left -= 30_000) {
    h.clock.advance(Math.min(left, 30_000));
    await h.reconciler.tick();
    answers.push(await turn(w, h));
  }
  return answers;
}

const gate = (h: Harness, host: Stand, offering?: string) => launchGate(h.core, getHost(h.db, host.hostId)!, ...(offering ? [offering] : []));
const update = async (h: Harness, host: Stand) => (await shown(h, host)).worker.update;
const held = (h: Harness, host: Stand) => listHostRunners(h.db, host.hostId).filter((runner) => !isTerminal(runner.state));
/** Held for an update, whether or not the host is in contact to be told so. */
const heldForUpdate = (h: Harness, host: Stand) => updateHold(h.core, host.hostId) !== null;
const drainedHosts = (h: Harness) => listActiveHosts(h.db).filter((host) => updateHold(h.core, host.id) !== null).length;

/**
 * One contact of the stand-in, doing what a worker does with what it is told: a runner it is given is started and
 * comes online, an idle runner that is withdrawn leaves. An update instruction is returned for the test to act on.
 */
async function turn(w: World, h: Harness = w.h): Promise<Answer> {
  const answer = (await contact(h, w.host, w.running)) as Answer;
  w.told.push(answer);
  if (answer.command === "start" && answer.runner) {
    expect((await claim(h, w.host.token, answer.runner)).status).toBe(200);
    await report(h, w.host.token, answer.runner.id, { type: "container_started", containerId: `c-${answer.runner.id}` });
    h.github.goOnline(answer.runner.name);
    w.running.push(answer.runner.id);
    w.names.set(answer.runner.id, answer.runner.name);
  } else if (answer.command === "retire" && answer.runnerId) {
    await gone(w, answer.runnerId, h);
  }
  // No runner is lost to the drain: the count of hosts drained for an update is looked at after every contact.
  expect(drainedHosts(h)).toBeLessThanOrEqual(1);
  return answer;
}

async function gone(w: World, runnerId: string, h: Harness = w.h) {
  await report(h, w.host.token, runnerId, { type: "container_exited", exitCode: 0 });
  await report(h, w.host.token, runnerId, { type: "cleanup", containerRemoved: true });
  w.running = w.running.filter((id) => id !== runnerId);
}

/** Contacts and control steps until the host is told nothing more: what the server wants of it has been done. */
async function settle(w: World, h: Harness = w.h): Promise<Answer[]> {
  const answers: Answer[] = [];
  for (let round = 0; round < 12; round++) {
    await h.reconciler.tick();
    const answer = await turn(w, h);
    answers.push(answer);
    if (answer.command === "none" || answer.command === "update") break;
  }
  await h.reconciler.tick();
  return answers;
}

/** A host that keeps `target` runners, `busy` of them with a job. */
async function serving(options: { target?: number; busy?: number; world?: { h: Harness; host: Stand } } = {}): Promise<World> {
  const target = options.target ?? 2;
  let world = options.world;
  if (!world) {
    const made = await fleet(["linux-x64"]);
    world = { h: made.h, host: made.hosts[0]! };
  }
  const { h, host } = world;
  await enable(h, host.token, target, 2, host.hostId);
  const w: World = { h, host, running: [], names: new Map(), told: [], capacity: "", target };
  await settle(w);
  expect(w.running).toHaveLength(target);
  for (const id of w.running.slice(0, options.busy ?? 0)) h.github.takeJob(w.names.get(id)!);
  await h.reconciler.tick();
  await turn(w);
  w.told = [];
  w.capacity = capacityRows(h, host);
  return w;
}

/** The new worker's first contact; what it is given at once (a runner to start, say) is taken like at any contact. */
const back = (w: World, h: Harness = w.h) => turn(Object.assign(w, { host: Object.assign(w.host, { version: VERSION }) }), h);

const busyOnes = (w: World, h: Harness = w.h) => held(h, w.host).filter((runner) => runner.state === "busy");

/** The job of every busy runner ends its own way. */
async function jobsFinish(w: World, h: Harness = w.h) {
  for (const runner of busyOnes(w, h)) {
    h.github.completeJob(runner.name);
    await gone(w, runner.id, h);
  }
  await h.reconciler.tick();
}

/** Asked for with a drain, staged and verified: the host is now drained for the update. */
async function draining(w: World, h: Harness = w.h): Promise<string> {
  expect((await ask(h, w.host, { confirm: true, hold: true })).status).toBe(202);
  const { updateId } = await prepared(h, w.host, w.running);
  await settle(w, h);
  expect(gate(h, w.host)).toBe("updating");
  return updateId;
}

/** What must be true whichever way a scenario went. `serves`: the host has again what it had. */
async function invariants(w: World, h: Harness = w.h, options: { serves?: boolean } = {}) {
  // What the operator asked for is untouched: target, enabled and Drain, for every kind.
  expect(capacityRows(h, w.host)).toBe(w.capacity);
  // A job is never ended: nothing with a job was told to stop or to leave, and nothing at all was told to stop.
  expect(w.told.filter((answer) => answer.command === "stop")).toEqual([]);
  for (const runner of listHostRunners(h.db, w.host.hostId)) {
    if (runner.jobUrl !== null || runner.state === "busy") expect([runner.name, runner.retireReason, runner.stopRequestedBy]).toEqual([runner.name, null, null]);
  }
  if (options.serves === false) return;
  // Released, and filled again to exactly what it had.
  await settle(w, h);
  await settle(w, h);
  expect(gate(h, w.host)).toBeNull();
  expect(held(h, w.host)).toHaveLength(w.target);
  expect(held(h, w.host).map((runner) => runner.state).filter((state) => state !== "waiting" && state !== "busy")).toEqual([]);
  await h.reconciler.tick();
  // And it is no longer waited for: the turn to drain is free for another host.
  expect(h.db.query("SELECT COUNT(*) AS n FROM host_updates WHERE host_id = ? AND drain_at IS NOT NULL AND restored_at IS NULL").get(w.host.hostId)).toEqual({ n: 0 });
  expect(capacityRows(h, w.host)).toBe(w.capacity);
}

describe("the whole of it, state by state", () => {
  test("an idle host: staged before anything is given up, drained, switched, confirmed, restored to what it had", async () => {
    const w = await serving({ target: 2 });
    const { h, host } = w;
    expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
    expect(await update(h, host)).toMatchObject({ state: "requested", hold: true, origin: "dashboard", draining: null, restoring: false, requestedBy: "alice", look: null });

    // Staging: fetched, verified and tried while it serves. Nothing is withdrawn, nothing is held.
    const sent = (await contact(h, host, w.running)) as Answer;
    expect(sent).toMatchObject({ command: "update", action: "prepare", sha256: sumOf(ASSET["linux-x64"]), version: VERSION });
    expect(await say(h, host, sent.updateId!, { type: "progress", phase: "verifying" })).toBe(200);
    await h.reconciler.tick();
    expect(await update(h, host)).toMatchObject({ state: "preparing", phase: "verifying", draining: null });
    expect(gate(h, host)).toBeNull();
    expect((await turn(w)).command).toBe("none");
    expect(held(h, host)).toHaveLength(2);

    // Draining for the update: only now. The idle runners are withdrawn the way a drain withdraws them.
    expect(await say(h, host, sent.updateId!, { type: "prepared" })).toBe(200);
    expect(await update(h, host)).toMatchObject({ state: "waiting", draining: { since: h.clock.now() }, runners: 2, waitingFor: [] });
    expect(gate(h, host)).toBe("updating");
    expect((await shown(h, host)).offerings[0]!.capacity!.hold!.reason).toContain("This is not your Drain");
    const jit = h.github.jitCalls.length;
    const answers = await settle(w);
    expect(answers.filter((answer) => answer.command === "retire")).toHaveLength(2);
    expect(listHostRunners(h.db, host.hostId).map((runner) => runner.retireReason)).toEqual(["host_updating", "host_updating"]);

    // Switching: told only on a contact that reports no runner. Confirming: the new worker says hello.
    expect(answers.at(-1)).toMatchObject({ command: "update", action: "apply", updateId: sent.updateId });
    expect(await update(h, host)).toMatchObject({ state: "applying", draining: null, canCancel: false });
    expect(h.github.jitCalls).toHaveLength(jit);
    await back(w, h);

    // Restoring: released at once; the turn is kept until it has a runner again.
    expect(await update(h, host)).toMatchObject({ state: "done", restoring: true, canGoOn: true });
    expect(gate(h, host)).toBeNull();
    await invariants(w);
    expect(await update(h, host)).toMatchObject({ state: "done", restoring: false, canGoOn: false, look: null });
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_draining", "update_applying", "update_done", "update_restored"]);
    // Who started it, and what the drain found, is in the host's history.
    const events = listHostEvents(h.db, host.hostId);
    expect(events.find((event) => event.type === "update_requested")!.detail).toMatchObject({ by: "alice", hold: true });
    expect(events.find((event) => event.type === "update_draining")!.detail).toMatchObject({ by: "alice", runners: 2, busy: 0, wanted: 2 });
    expect(events.find((event) => event.type === "update_restored")!.detail).toMatchObject({ seen: "runner_back" });
  });

  test("a host with a running job: the idle runner is withdrawn, the job is left to finish however long it takes, and the wait is shown", async () => {
    const w = await serving({ target: 2, busy: 1 });
    const { h, host } = w;
    const updateId = await draining(w);
    const [job] = busyOnes(w);
    expect(w.told.filter((answer) => answer.command === "retire").map((answer) => answer.runnerId)).toEqual(w.told.filter((answer) => answer.command === "retire").map(() => expect.not.stringContaining(job!.id)));
    expect(w.running).toEqual([job!.id]);
    const since = (await update(h, host))!.draining!.since;

    // An hour of it: asked again and again, it is told nothing, nothing is started in the freed slot, and the job goes on.
    const jit = h.github.jitCalls.length;
    expect(new Set((await pass(w, 60 * 60_000)).map((answer) => answer.command))).toEqual(new Set(["none"]));
    expect(h.github.jitCalls).toHaveLength(jit);
    expect((await record(h, job!.id)).runner.state).toBe("busy");
    // No limit: it is still draining, and it says for how long and for what, and can be cancelled.
    expect(await update(h, host)).toMatchObject({ state: "waiting", draining: { since }, runners: 1, waitingFor: [{ runnerName: job!.name }], canCancel: true, contactLost: null });
    expect(h.clock.now() - since).toBeGreaterThan(DRAIN_LONG_MS);
    expect((await update(h, host))!.look).toBe(`draining for an update to ${VERSION} for 60 min, waiting for 1 job`);
    expect((await snapshot(h)).landscape!.attention).toContainEqual({ kind: "host", ref: host.hostId, name: host.name, line: `draining for an update to ${VERSION} for 60 min, waiting for 1 job` });

    await jobsFinish(w);
    expect(await contact(h, host)).toMatchObject({ command: "update", action: "apply", updateId });
    await back(w, h);
    await invariants(w);
    expect((await snapshot(h)).landscape!.attention).toEqual([]);
  });

  test("before it has waited long, a drain is not something that needs a look", async () => {
    const w = await serving({ target: 1, busy: 1 });
    await draining(w);
    expect((await update(w.h, w.host))!.look).toBeNull();
    expect((await snapshot(w.h)).landscape!.attention).toEqual([]);
  });
});

describe("an update that fails before the switch gives up no capacity", () => {
  for (const code of ["server_checksum_mismatch", "checksum_mismatch", "not_runnable", "wrong_version"]) {
    test(`${code}: nothing was withdrawn, the host was never held, and it serves as it did`, async () => {
      const w = await serving({ target: 2, busy: 1 });
      const { h, host } = w;
      expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
      const sent = (await contact(h, host, w.running)) as Answer;
      expect(await say(h, host, sent.updateId!, { type: "prepare_failed", code })).toBe(200);
      await settle(w);
      expect(await update(h, host)).toMatchObject({ state: "failed", code, draining: null, restoring: false, look: `its update to ${VERSION} failed` });
      expect(w.told.filter((answer) => answer.command === "retire")).toEqual([]);
      expect(updateEvents(h, host)).toEqual(["update_requested", "update_failed"]);
      expect(h.db.query("SELECT drain_at FROM host_updates").get()).toEqual({ drain_at: null });
      await invariants(w);
    });
  }

  test("the worker starts again while it is drained and no longer has what it staged: it fails cleanly and the host is served again", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    const updateId = await draining(w);
    expect(w.told.at(-1)).toMatchObject({ action: "apply" });
    expect(await say(h, host, updateId, { type: "apply_refused", code: "not_prepared" })).toBe(200);
    expect(await update(h, host)).toMatchObject({ state: "failed", code: "not_prepared", restoring: true });
    await invariants(w);
  });

  test("the worker starts again while it stages: told again if it had said nothing; given up on after fifteen minutes otherwise, never having been held", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    await ask(h, host, { confirm: true, hold: true });
    const sent = (await contact(h, host, w.running)) as Answer;
    expect(await say(h, host, sent.updateId!, { type: "progress", phase: "fetching" })).toBe(200);
    // Its worker started again and knows nothing of it. It had said it was fetching, so it is not told twice.
    expect(new Set((await pass(w, PREPARE_DEADLINE_MS - 60_000)).map((answer) => answer.command))).toEqual(new Set(["none"]));
    expect(gate(h, host)).toBeNull();
    expect(await update(h, host)).toMatchObject({ state: "preparing" });
    await pass(w, 60_000);
    expect(await update(h, host)).toMatchObject({ state: "failed", code: "prepare_timeout" });
    await invariants(w);
  });
});

describe("the server starts again", () => {
  const STATES = ["requested", "preparing", "waiting", "applying", "restoring"] as const;
  for (const at of STATES) {
    test(`while the update is ${at}: it goes on from the database, and ends with the host as it was`, async () => {
      const w = await serving({ target: 2, busy: 1 });
      const { host } = w;
      let h = w.h;
      const state = async () => {
        const view = (await update(h, host))!;
        return view.restoring ? "restoring" : view.state;
      };
      expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
      const again = async (reached: string) => {
        expect(await state()).toBe(reached);
        if (reached !== at) return;
        const before = JSON.stringify(h.db.query("SELECT * FROM host_updates").all());
        h = await restarted(h, w);
        // Nothing was lost, and what was held is held: the drain is in the database, not in the server's memory.
        expect(JSON.stringify(h.db.query("SELECT * FROM host_updates").all())).toBe(before);
        expect(await state()).toBe(reached);
      };
      await again("requested");
      const sent = (await contact(h, host, w.running)) as Answer;
      expect(sent).toMatchObject({ action: "prepare" });
      await again("preparing");
      if (at === "preparing") {
        // It had said nothing yet: the instruction is given again, and what it says back is taken.
        expect(await contact(h, host, w.running)).toMatchObject({ action: "prepare", updateId: sent.updateId });
      }
      expect(await say(h, host, sent.updateId!, { type: "prepared" })).toBe(200);
      await settle(w, h);
      await again("waiting");
      expect(gate(h, host)).toBe("updating");
      expect((await update(h, host))!.draining).not.toBeNull();
      await settle(w, h);
      expect(w.running).toHaveLength(1);
      await jobsFinish(w, h);
      expect(await contact(h, host)).toMatchObject({ action: "apply", updateId: sent.updateId });
      await again("applying");
      expect(gate(h, host)).toBe("updating");
      if (at === "applying") {
        // The answer that carried `apply` may have been lost with the old process: it is told again.
        expect(await contact(h, host)).toMatchObject({ action: "apply", updateId: sent.updateId });
      }
      await back(w, h);
      await again("restoring");
      await invariants(w, h);
      expect((await update(h, host))!.state).toBe("done");
    });
  }
});

describe("the host loses contact", () => {
  test("before it has staged: the update is given up on after fifteen minutes; it was never held", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    await ask(h, host, { confirm: true, hold: true });
    h.clock.advance(PREPARE_DEADLINE_MS);
    await h.reconciler.tick();
    expect(await update(h, host)).toMatchObject({ state: "failed", code: "prepare_timeout", draining: null });
    expect(h.db.query("SELECT drain_at FROM host_updates").get()).toEqual({ drain_at: null });
    expect(drainedHosts(h)).toBe(0);
    await invariants(w, h, { serves: false });
  });

  test("while it is drained: said at once with when it will be cancelled; cancelled after fifteen minutes; and when it returns it is served as before and told to drop what it staged", async () => {
    const w = await serving({ target: 2, busy: 1 });
    const { h, host } = w;
    const updateId = await draining(w);
    const lastSeen = getHost(h.db, host.hostId)!.lastSeenAt!;
    h.clock.advance(5 * 60_000);
    await h.reconciler.tick();
    // What the dashboard shows meanwhile: why the host is drained, since when it is silent, and when that ends by itself.
    const view = (await update(h, host))!;
    expect(view).toMatchObject({ state: "waiting", canCancel: true, contactLost: { since: lastSeen, cancelAt: lastSeen + CONTACT_LOST_DEADLINE_MS } });
    expect(view.draining).not.toBeNull();
    expect(view.look).toBe(`draining for an update to ${VERSION}, and not in contact for 5 min`);
    expect((await snapshot(h)).landscape!.attention.map((entry) => entry.line)).toEqual([expect.stringContaining(`draining for an update to ${VERSION}`)]);

    h.clock.advance(CONTACT_LOST_DEADLINE_MS - 5 * 60_000);
    await h.reconciler.tick();
    expect(await update(h, host)).toMatchObject({ state: "cancelled", code: "contact_lost", draining: null, message: expect.stringContaining("out of contact for 15 minutes") });
    expect(heldForUpdate(h, host)).toBe(false);
    // Its job is still there as far as anyone knows, so it is not waited for either: the turn to drain is free.
    expect(updateEvents(h, host).slice(-2)).toEqual(["update_cancelled", "update_restored"]);

    // It returns, its job still running: nothing was ended, it is told to drop what it staged, and it is filled again.
    expect((await settle(w)).at(-1)).toMatchObject({ command: "update", action: "cancel", updateId });
    expect(await say(h, host, updateId, { type: "cancelled" })).toBe(200);
    await invariants(w);
  });

  test("staged and not drained (\"update when idle\"): the same bound applies", async () => {
    const w = await serving({ target: 1, busy: 1 });
    const { h, host } = w;
    await ask(h, host);
    await prepared(h, host, w.running);
    h.clock.advance(CONTACT_LOST_DEADLINE_MS);
    await h.reconciler.tick();
    expect(await update(h, host)).toMatchObject({ state: "cancelled", code: "contact_lost" });
    await invariants(w);
  });

  test("after it was told to switch: shown as not returned after fifteen minutes and held until someone has looked; given up on, it is served again when it returns", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    await draining(w);
    h.clock.advance(RETURN_DEADLINE_MS);
    await h.reconciler.tick();
    const view = (await update(h, host))!;
    expect(view).toMatchObject({ state: "not_returned", canDismiss: true, canCancel: false, look: `was told to switch to ${VERSION} and did not come back` });
    expect(view.advice).toContain("running-man-worker update status");
    expect((await snapshot(h)).landscape!.attention.map((entry) => entry.line).join(" ")).toContain("did not come back");
    expect(heldForUpdate(h, host)).toBe(true);
    // The way out: "Stop waiting for it".
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/dismiss`)).status).toBe(200);
    expect(heldForUpdate(h, host)).toBe(false);
    // It comes back on the version it had (the switch never happened there).
    await invariants(w);
  });

  test("after it was told to switch, and it comes back late on the new version: done all the same, and restored", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    await draining(w);
    h.clock.advance(RETURN_DEADLINE_MS + 60_000);
    await h.reconciler.tick();
    await back(w, h);
    expect(await update(h, host)).toMatchObject({ state: "done" });
    await invariants(w);
  });
});

describe("a rollback", () => {
  test("the new version does not hold and the previous one is put back: said as that, and the host has what it had", async () => {
    const w = await serving({ target: 2 });
    const { h, host } = w;
    const updateId = await draining(w);
    expect(w.told.at(-1)).toMatchObject({ action: "apply" });
    expect(await say(h, host, updateId, { type: "rolled_back", cause: "no_contact", from: VERSION, to: BEHIND })).toBe(200);
    expect(await update(h, host)).toMatchObject({ state: "rolled_back", code: "no_contact", restoring: true, look: `its update to ${VERSION} was put back` });
    expect(gate(h, host)).toBeNull();
    await invariants(w);
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_draining", "update_applying", "update_rolled_back", "update_restored"]);
  });
});

describe("the operator cancels", () => {
  test("while it stages: nothing was given up, and nothing changes", async () => {
    const w = await serving({ target: 2, busy: 1 });
    const { h, host } = w;
    await ask(h, host, { confirm: true, hold: true });
    await contact(h, host, w.running);
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`)).status).toBe(200);
    expect(w.told.filter((answer) => answer.command === "retire")).toEqual([]);
    expect(await update(h, host)).toMatchObject({ state: "cancelled", restoring: false });
    await invariants(w);
  });

  test("while it waits for a job: capacity is restored at once, the job goes on, and the worker is told to drop what it staged", async () => {
    const w = await serving({ target: 2, busy: 1 });
    const { h, host } = w;
    const updateId = await draining(w);
    expect(w.running).toHaveLength(1);
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`, undefined, "bob")).status).toBe(200);
    // At once: not at the next control step.
    expect(gate(h, host)).toBeNull();
    expect(await update(h, host)).toMatchObject({ state: "cancelled", draining: null, restoring: false });
    // The runner that was withdrawn is given back first; then the worker is told to drop what it staged.
    expect((await settle(w)).at(-1)).toMatchObject({ command: "update", action: "cancel", updateId });
    expect(await say(h, host, updateId, { type: "cancelled" })).toBe(200);
    await invariants(w);
    expect(busyOnes(w)).toHaveLength(1);
    expect(listHostEvents(h.db, host.hostId).find((event) => event.type === "update_cancelled")!.detail).toMatchObject({ by: "bob" });
  });

  test("once the host was told to switch it is too late, and the answer says so", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    await draining(w);
    const answered = await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`);
    expect(answered.status).toBe(409);
    expect(await answered.json()).toMatchObject({ error: "too_late", message: "The host has been told to switch. It either comes back on the new version or puts the previous one back by itself." });
    await back(w, h);
    await invariants(w);
  });
});

describe("it is not the operator's Drain", () => {
  /** What the operator asked for, without what the server notes beside it (when it saw a drain complete). */
  const askedFor = (h: Harness, host: Stand) => JSON.stringify(h.db.query("SELECT offering, enabled, target, drain_requested_at, updated_by FROM capacity WHERE host_id = ? ORDER BY offering").all(host.hostId));

  test("a host the operator had drained before the update is not resumed by it", async () => {
    const w = await serving({ target: 2, busy: 1 });
    const { h, host } = w;
    expect((await h.operator("PUT", `/api/hosts/${host.hostId}/capacity`, { drain: true })).status).toBe(200);
    await settle(w);
    const asked = askedFor(h, host);
    expect(asked).toContain(`"drain_requested_at":${h.clock.now()}`);
    expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
    const { updateId } = await prepared(h, host, w.running);
    await settle(w);
    // Both hold it now, each for its own reason and each kept apart.
    expect((await shown(h, host)).offerings[0]!.capacity).toMatchObject({ status: "draining", drainRequestedAt: h.clock.now() });
    expect(await update(h, host)).toMatchObject({ state: "waiting", draining: expect.anything(), waitingFor: [expect.anything()] });
    await jobsFinish(w);
    expect(await contact(h, host)).toMatchObject({ action: "apply", updateId });
    await back(w, h);
    // Not waited for: it wants nothing. And nothing is started on it, now or later.
    expect(await update(h, host)).toMatchObject({ state: "done", restoring: false });
    const jit = h.github.jitCalls.length;
    expect((await pass(w, 5 * 60_000)).filter((answer) => answer.command !== "none")).toEqual([]);
    expect(h.github.jitCalls).toHaveLength(jit);
    expect(held(h, host)).toEqual([]);
    expect(askedFor(h, host)).toBe(asked);
    expect((await shown(h, host)).offerings[0]!.capacity).toMatchObject({ status: "drained", enabled: false, target: 2 });
    expect(listHostEvents(h.db, host.hostId).find((event) => event.type === "update_restored")!.detail).toMatchObject({ seen: "nothing_wanted" });
    // Resume is the operator's, and works as ever.
    expect((await h.operator("PUT", `/api/hosts/${host.hostId}/capacity`, { drain: false })).status).toBe(200);
    await settle(w);
    await settle(w);
    expect(held(h, host)).toHaveLength(2);
    await invariants({ ...w, capacity: capacityRows(h, host) }, h, { serves: false });
  });

  test("a host the operator had stopped is not started by it", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    expect((await setCapacity(h, { enabled: false }, host.hostId)).status).toBe(200);
    await settle(w);
    for (const runner of held(h, host)) await gone(w, runner.id);
    await settle(w);
    w.capacity = capacityRows(h, host);
    expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
    await prepared(h, host, w.running);
    await settle(w);
    await back(w, h);
    const jit = h.github.jitCalls.length;
    await settle(w);
    expect(h.github.jitCalls).toHaveLength(jit);
    expect(capacityRows(h, host)).toBe(w.capacity);
    expect(await update(h, host)).toMatchObject({ state: "done", restoring: false });
  });

  test("the operator drains the host, or changes its target, while it is drained for the update: that is kept, and the update restores nothing over it", async () => {
    const w = await serving({ target: 2 });
    const { h, host } = w;
    await draining(w);
    expect((await setCapacity(h, { enabled: true, target: 1 }, host.hostId)).status).toBe(200);
    const asked = capacityRows(h, host);
    expect(asked).not.toBe(w.capacity);
    await back(w, h);
    await settle(w);
    await settle(w);
    expect(capacityRows(h, host)).toBe(asked);
    expect(held(h, host)).toHaveLength(1);
  });

  test("Resume pressed while it is drained for the update does not undo the drain for the update, and changes nothing of the update", async () => {
    const w = await serving({ target: 1, busy: 1 });
    const { h, host } = w;
    await draining(w);
    expect((await h.operator("PUT", `/api/hosts/${host.hostId}/capacity`, { drain: false })).status).toBe(200);
    await settle(w);
    expect(gate(h, host)).toBe("updating");
    expect(await update(h, host)).toMatchObject({ state: "waiting", draining: expect.anything() });
    expect(w.told.filter((answer) => answer.command === "start")).toEqual([]);
  });
});

describe("never two hosts drained for an update at once", () => {
  async function two() {
    const { h, hosts } = await fleet(["linux-x64", "linux-arm64"]);
    const a = await serving({ target: 1, busy: 1, world: { h, host: hosts[0]! } });
    const b = await serving({ target: 1, world: { h, host: hosts[1]! } });
    return { h, a, b };
  }

  test("asked for one after the other: the second is staged and goes on serving until the first is back with a runner", async () => {
    const { h, a, b } = await two();
    const first = await draining(a);
    expect((await ask(h, b.host, { confirm: true, hold: true })).status).toBe(202);
    await prepared(h, b.host, b.running);
    await settle(b);
    // Staged, and waiting its turn: it still has its runner and is told nothing.
    expect(await update(h, b.host)).toMatchObject({ state: "waiting", hold: true, draining: null, turn: { hostId: a.host.hostId, name: a.host.name, restoring: false } });
    expect(gate(h, b.host)).toBeNull();
    expect(b.running).toHaveLength(1);
    expect(b.told.filter((answer) => answer.command === "retire" || answer.command === "update")).toEqual([]);

    await jobsFinish(a);
    expect(await contact(h, a.host)).toMatchObject({ action: "apply", updateId: first });
    await settle(b);
    expect(gate(h, b.host)).toBeNull();
    await back(a);
    // Back, and without a runner yet: the second still waits.
    await h.reconciler.tick();
    expect(await update(h, a.host)).toMatchObject({ state: "done", restoring: true });
    expect(await update(h, b.host)).toMatchObject({ draining: null, turn: { name: a.host.name, restoring: true } });
    expect(gate(h, b.host)).toBeNull();

    await invariants(a);
    // Now the second has its turn.
    await settle(b);
    expect(await update(h, b.host)).toMatchObject({ state: expect.stringMatching(/waiting|applying/), turn: null });
    expect(b.told.filter((answer) => answer.command === "retire")).toHaveLength(1);
    expect(b.told.at(-1)).toMatchObject({ action: "apply" });
    await back(b);
    await invariants(b);
    await invariants(a);
  });

  test("the first is back and no runner comes: said on the home page after ten minutes, and an operator says to go on", async () => {
    const { h, a, b } = await two();
    await draining(a);
    await ask(h, b.host, { confirm: true, hold: true });
    await prepared(h, b.host, b.running);
    await jobsFinish(a);
    await contact(h, a.host);
    await back(a);
    // GitHub gives no registration: nothing can be started on the first host.
    h.clock.advance(RESTORE_LONG_MS);
    await h.reconciler.tick();
    await contact(h, b.host, b.running);
    expect((await update(h, a.host))!.look).toBe(`updated to ${VERSION}, and no runner is back after 10 min`);
    expect(gate(h, b.host)).toBeNull();
    expect(await refusal(h.operator("POST", `/api/hosts/${b.host.hostId}/update/go-on`))).toEqual([409, "nothing_to_go_on_from"]);
    expect((await h.operator("POST", `/api/hosts/${a.host.hostId}/update/go-on`, undefined, "bob")).status).toBe(200);
    expect(await update(h, a.host)).toMatchObject({ restoring: false, look: null });
    expect(gate(h, b.host)).toBe("updating");
    expect(listHostEvents(h.db, a.host.hostId).find((event) => event.type === "update_restored")!.detail).toMatchObject({ seen: "operator", by: "bob" });
    // Said twice, it is refused the second time and changes nothing.
    expect(await refusal(h.operator("POST", `/api/hosts/${a.host.hostId}/update/go-on`))).toEqual([409, "nothing_to_go_on_from"]);
    expect(drainedHosts(h)).toBe(1);
  });

  test("the first fails after its drain: the second is drained only once the first serves again", async () => {
    const { h, a, b } = await two();
    const first = await draining(a);
    await ask(h, b.host, { confirm: true, hold: true });
    await prepared(h, b.host, b.running);
    await jobsFinish(a);
    await contact(h, a.host);
    expect(await say(h, a.host, first, { type: "rolled_back", cause: "did_not_start", from: VERSION, to: BEHIND })).toBe(200);
    await settle(b);
    expect(gate(h, b.host)).toBeNull();
    await invariants(a);
    await settle(b);
    expect(b.told.at(-1)).toMatchObject({ action: "apply" });
  });

  test("the database itself refuses a second host drained for an update", async () => {
    const { h, a, b } = await two();
    await draining(a);
    await ask(h, b.host, { confirm: true, hold: true });
    expect(() => h.db.run("UPDATE host_updates SET drain_at = 1 WHERE host_id = ?", [b.host.hostId])).toThrow();
  });

  test("an update of all hosts: the next host is begun only when the one before has a runner again", async () => {
    const { h, a, b } = await two();
    expect((await h.operator("POST", "/api/updates", { confirm: true })).status).toBe(202);
    // The idle one first.
    expect((await snapshot(h)).updateRun).toMatchObject({ current: { name: b.host.name, restoring: false }, pending: [{ name: a.host.name }] });
    await prepared(h, b.host, b.running);
    await settle(b);
    expect(b.told.at(-1)).toMatchObject({ action: "apply" });
    await back(b);
    await h.reconciler.tick();
    expect((await snapshot(h)).updateRun).toMatchObject({ state: "running", current: { name: b.host.name, restoring: true }, pending: [{ name: a.host.name }], done: [] });
    expect((await turn(a)).command).toBe("none");
    expect(await update(h, a.host)).toBeNull();
    await invariants(b);
    expect((await snapshot(h)).updateRun).toMatchObject({ current: { name: a.host.name, restoring: false }, done: [{ name: b.host.name }] });
    await prepared(h, a.host, a.running);
    await settle(a);
    await jobsFinish(a);
    expect(await contact(h, a.host)).toMatchObject({ action: "apply" });
    await back(a);
    await invariants(a);
    expect((await snapshot(h)).updateRun).toMatchObject({ state: "done", current: null });
  });
});

describe("said twice, done once", () => {
  test("every event repeated, and every request repeated: the same rows, the same history", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
    expect(await refusal(ask(h, host, { confirm: true, hold: true }))).toEqual([409, "update_in_progress"]);
    const sent = (await contact(h, host, w.running)) as Answer;
    for (let twice = 0; twice < 2; twice++) expect(await say(h, host, sent.updateId!, { type: "prepared" })).toBe(200);
    for (let twice = 0; twice < 2; twice++) expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/hold`)).status).toBe(200);
    await settle(w);
    for (let twice = 0; twice < 2; twice++) expect(await say(h, host, sent.updateId!, { type: "prepared" })).toBe(200);
    expect(await update(h, host)).toMatchObject({ state: "applying" });
    await back(w, h);
    for (let twice = 0; twice < 2; twice++) expect(await say(h, host, sent.updateId!, { type: "confirmed", version: VERSION })).toBe(200);
    expect(await say(h, host, sent.updateId!, { type: "rolled_back", cause: "by_hand", from: VERSION, to: BEHIND })).toBe(200);
    expect(await say(h, host, sent.updateId!, { type: "cancelled" })).toBe(200);
    await invariants(w);
    expect(await update(h, host)).toMatchObject({ state: "done" });
    expect(rows(h)).toBe(1);
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_draining", "update_applying", "update_done", "update_restored"]);
  });
});

describe("every kind of runner on the host is drained for it", () => {
  test("a host with containers and engine runners: both kinds are held, and it is not told to switch while a runner of either kind is left", async () => {
    const h = createHarness({ env: { RELEASE_MANIFEST: (await fleet([])).h.core.config.releaseManifest } });
    await selectRepo(h);
    const offerings = [
      { os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} },
      { os: "linux", arch: "arm64", method: "sbx-sandbox", measuredAgoMs: 0, evidence: {}, max: 1 },
    ];
    const stand = { ...standInOf("mac", 0), workerVersion: BEHIND, offerings };
    const { hostId, token } = await pairHost(h, { standIn: { ...stand, description: { ...stand.description, workerVersion: BEHIND } }, name: "studio", deploymentLabel: "rm-studio" });
    const host: Stand = { hostId, token, name: "studio", kind: "mac", version: BEHIND, install: { layout: "managed", service: "managed", asset: ASSET.mac, selfUpdate: true, remoteUpdate: REMOTE_UPDATE, ...STATED.mac } };
    await contact(h, host);
    expect((await shown(h, host)).offerings.map((offering) => offering.offering)).toEqual([LINUX_ARM64, LINUX_ARM64_SBX]);
    expect((await ask(h, host, { confirm: true, hold: true })).status).toBe(202);
    // A sandbox that outlives the worker is still a runner of this host: reported, it is waited for like any other.
    await prepared(h, host, ["rnr_sandbox_left"]);
    await h.reconciler.tick();
    expect([gate(h, host, LINUX_ARM64), gate(h, host, LINUX_ARM64_SBX)]).toEqual(["updating", "updating"]);
    for (let round = 0; round < 3; round++) expect((await contact(h, host, ["rnr_sandbox_left"])).command).not.toBe("update");
    // A host that cannot list one of its kinds cannot say it holds none: not switched either.
    expect((await contact(h, host, [], { inventoryOk: false })).command).not.toBe("update");
    expect(await contact(h, host)).toMatchObject({ command: "update", action: "apply" });
  });
});

describe("`update --drain` on the machine: the host asks the server for the same operation", () => {
  const request = (h: Harness, host: Stand, body: unknown) => h.worker("/updates", body, host.token);
  const status = async (h: Harness, host: Stand, id: string) =>
    h.app.request(`/worker/v1/updates/${id}`, { method: "GET", headers: { Authorization: `Bearer ${host.token}` } });
  const mine = (host: Stand) => ({ version: VERSION, sha256: sumOf(ASSET[host.kind]) });

  test("one code path: asked for by the host, it is staged, drained, switched and restored exactly as from the dashboard, and the history says who asked", async () => {
    const w = await serving({ target: 2, busy: 1 });
    const { h, host } = w;
    const asked = await request(h, host, mine(host));
    expect(asked.status).toBe(202);
    const first = (await asked.json()) as HostUpdateStatus;
    expect(first).toMatchObject({ version: VERSION, state: "requested", draining: false });
    expect(await update(h, host)).toMatchObject({ id: first.updateId, hold: true, origin: "host", requestedBy: HOST_REQUESTED_BY });
    // The service is told to fetch and verify for itself: what the command staged is not taken on trust.
    const { updateId } = await prepared(h, host, w.running);
    expect(updateId).toBe(first.updateId);
    await settle(w);
    expect((await (await status(h, host, updateId)).json()) as HostUpdateStatus).toMatchObject({ state: "waiting", draining: true, runners: 1, busy: 1 });
    await jobsFinish(w);
    expect(await contact(h, host)).toMatchObject({ action: "apply", updateId });
    await back(w, h);
    await invariants(w);
    expect((await (await status(h, host, updateId)).json()) as HostUpdateStatus).toMatchObject({ state: "done", draining: false });
    expect(listHostEvents(h.db, host.hostId).find((event) => event.type === "update_requested")!.detail).toMatchObject({ by: HOST_REQUESTED_BY, origin: "host" });
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_draining", "update_applying", "update_done", "update_restored"]);
  });

  test("asked again, it is given the update it has: one row, one drain", async () => {
    const w = await serving({ target: 1 });
    const { h, host } = w;
    const ids = new Set<string>();
    for (let again = 0; again < 3; again++) ids.add(((await (await request(h, host, mine(host))).json()) as HostUpdateStatus).updateId);
    expect(ids.size).toBe(1);
    expect(rows(h)).toBe(1);
    expect(updateEvents(h, host)).toEqual(["update_requested"]);
  });

  test("asked after an operator chose \"update when idle\" for the same version: the same update, now drained", async () => {
    const w = await serving({ target: 1, busy: 1 });
    const { h, host } = w;
    await ask(h, host);
    await prepared(h, host, w.running);
    expect(gate(h, host)).toBeNull();
    expect((await request(h, host, mine(host))).status).toBe(202);
    expect(rows(h)).toBe(1);
    expect(gate(h, host)).toBe("updating");
  });

  test("it can ask only for itself, only for the server's version, and only with the checksum of the worker this server was built with", async () => {
    const { h, hosts } = await fleet(["linux-x64", "linux-arm64"]);
    const [a, b] = hosts as [Stand, Stand];
    // Not signed in as a host, or as an operator's browser: refused.
    expect((await h.worker("/updates", mine(a))).status).toBe(401);
    expect((await h.operator("POST", "/worker/v1/updates", mine(a))).status).toBe(401);
    // Another version, an address, another host's name: there is no field that is read for any of them.
    expect(await refusal(request(h, a, { version: "9.9.9", sha256: mine(a).sha256 }))).toEqual([409, "not_server_version"]);
    expect(await refusal(request(h, a, { version: VERSION, sha256: "0".repeat(64) }))).toEqual([409, "checksum_differs"]);
    expect(await refusal(request(h, a, { version: VERSION, sha256: mine(b).sha256 }))).toEqual([409, "checksum_differs"]);
    expect(await refusal(request(h, a, { version: VERSION }))).toEqual([400, "invalid_request"]);
    expect(await refusal(request(h, a, { version: "latest", sha256: mine(a).sha256 }))).toEqual([400, "invalid_request"]);
    expect(rows(h)).toBe(0);
    // Naming another host changes nothing: the update is of the host the credential is.
    const taken = (await (await request(h, a, { ...mine(a), hostId: b.hostId, host: b.name, url: "https://example.invalid/worker" })).json()) as HostUpdateStatus;
    expect(h.db.query("SELECT host_id FROM host_updates").all()).toEqual([{ host_id: a.hostId }]);
    expect(await update(h, b)).toBeNull();
    expect(gate(h, b)).toBeNull();
    // And it is told nothing of another host's update, nor may it speak about it.
    expect((await status(h, b, taken.updateId)).status).toBe(404);
    expect(await say(h, b, taken.updateId, { type: "prepared" })).toBe(404);
    expect((await status(h, a, taken.updateId)).status).toBe(200);
    expect((await status(h, a, "upd_not_one_of_ours")).status).toBe(404);
  });

  test("refused where the dashboard would refuse: already current, ahead, not able, during an update of all hosts", async () => {
    const { h, hosts } = await fleet([{ kind: "linux-x64", version: VERSION }, { kind: "linux-x64", version: "99.0.0" }, { kind: "linux-x64", install: { layout: "managed", service: "managed", asset: ASSET["linux-x64"], selfUpdate: true } }, "linux-arm64", "linux-x64"]);
    const [same, ahead, old, able, other] = hosts as [Stand, Stand, Stand, Stand, Stand];
    expect(await refusal(request(h, same, mine(same)))).toEqual([409, "already_current"]);
    expect(await refusal(request(h, ahead, mine(ahead)))).toEqual([409, "downgrade_not_confirmed"]);
    expect(await refusal(request(h, old, mine(old)))).toEqual([409, "cannot_update"]);
    expect((await h.operator("POST", "/api/updates", { confirm: true })).status).toBe(202);
    const inRun = h.db.query<{ host_id: string }, []>("SELECT host_id FROM host_updates WHERE state = 'requested'").get()!.host_id;
    const waiting = [able, other].find((host) => host.hostId !== inRun)!;
    expect(await refusal(request(h, waiting, mine(waiting)))).toEqual([409, "run_in_progress"]);
  });
});

describe("a peer from before this", () => {
  test("a worker that does not take the instruction: never sent one, never drained, and the card says to do it on the machine as before", async () => {
    const { h, hosts } = await fleet([{ kind: "linux-x64", version: "0.8.3", install: { layout: "managed", service: "managed", asset: ASSET["linux-x64"], selfUpdate: true } }]);
    const host = hosts[0]!;
    const view = (await shown(h, host)).worker;
    expect(view.selfUpdate).toMatchObject({ able: false, reason: "not_from_dashboard", byHand: "running-man-worker update --to " + VERSION });
    expect(view.selfUpdate.able ? "" : view.selfUpdate.message).toContain("this server cannot drain it for the update and resume it either");
    expect(view.selfUpdate.able ? "" : view.selfUpdate.message).toContain("drain the host here first and resume it afterwards");
    expect(await refusal(ask(h, host, { confirm: true, hold: true }))).toEqual([409, "cannot_update"]);
    expect(await refusal(h.worker("/updates", { version: VERSION, sha256: sumOf(ASSET["linux-x64"]) }, host.token))).toEqual([409, "cannot_update"]);
    for (let round = 0; round < 4; round++) expect((await contact(h, host)).command).toBe("none");
    expect(gate(h, host)).toBeNull();
    expect(rows(h)).toBe(0);
  });

  test("hosts that are not being updated are answered exactly as they were: the same polls, the same answers, with or without another host's update", async () => {
    const answersOf = async (withUpdate: boolean) => {
      const { h, hosts } = await fleet(["linux-x64", { kind: "linux-arm64", version: "0.7.0", install: null }]);
      const [updated, old] = hosts as [Stand, Stand];
      await enable(h, old.token, 1, 1, old.hostId);
      const w: World = { h, host: old, running: [], names: new Map(), told: [], capacity: "", target: 1 };
      if (withUpdate) {
        await ask(h, updated, { confirm: true, hold: true });
        await prepared(h, updated);
      }
      for (let round = 0; round < 6; round++) {
        await h.reconciler.tick();
        await turn(w);
        h.clock.advance(20_000);
      }
      return w.told.map((answer) => [answer.command, Object.keys(answer).sort().join(",")]);
    };
    expect(await answersOf(true)).toEqual(await answersOf(false));
  });
});
