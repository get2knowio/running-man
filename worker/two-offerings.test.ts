/**
 * The run loop with two launch methods (issue #59): the worker's own, which starts containers, and a
 * stand-in passed in by the test (worker/testing-method.ts). The real loop, against an in-process server
 * and the fake GitHub; the machine is a fake. Nothing here is a real virtual machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LINUX_ARM64, registerOfferingForTest } from "../shared/offerings";
import { nativeFacts } from "../shared/verification.fixtures";
import { getCapacity } from "../src/db/capacity";
import { getRunner, listSlotRunners } from "../src/db/runners";
import type { Snapshot } from "../shared/snapshot";
import { capacityPath, createHarness, selectRepo, soleHost, type Harness } from "../tests/support";
import { VERSION } from "../shared/version";
import { launchGate } from "../src/core/reconcile";
import { cli, pairingToken, withCode } from "./harness";
import { EXIT, main } from "./main";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { journalPath } from "./journal";
import { heldPath } from "./state";
import { ENGINE_EVERY_MS } from "./loop";
import { METHODS } from "./methods";
import { FakeMac, until } from "./testing";
import { FakeMethod, TEST_METHOD } from "./testing-method";

const SECOND = `linux/arm64/${TEST_METHOD}`;

let unregister: () => void;
beforeAll(() => {
  unregister = registerOfferingForTest({ key: SECOND, os: "linux", arch: "arm64", method: TEST_METHOD, labels: ["linux", "ARM64", TEST_METHOD], platform: "linux/arm64" });
});
afterAll(() => unregister());

const setCapacity = (h: Harness, offering: string, body: { enabled?: boolean; target?: number }) => h.operator("PUT", capacityPath(h, soleHost(h.db)!.id, offering), body);

/** A Mac paired and running the loop with both methods, the machine's limit set, and both offerings checked. */
async function running(limit = 2, prepare: (fake: FakeMethod, mac: FakeMac) => void = () => {}, options: { settle?: boolean; home?: (home: string) => void } = {}) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const mac = new FakeMac();
  const fake = new FakeMethod((imageRef) => nativeFacts(imageRef));
  prepare(fake, mac);
  const c = cli(h, mac);
  c.io.methods = [...METHODS, fake.factory];
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  expect(await main(["limit", String(limit)], c.io)).toBe(EXIT.ok);
  options.home?.(c.io.home);
  const polls: Array<Record<string, any>> = [];
  const checks: Array<Record<string, any>> = [];
  /**
   * What the worker told the server of its runners, by either way it has: a report of its own, or the journal a
   * reconciliation carries (what is learnt while one is being told is kept and goes with it, never on its own).
   */
  const events: Array<{ runnerId: string; body: Record<string, any>; via: "report" | "reconcile" }> = [];
  const forward = c.io.fetch!;
  const net = { withholdEvents: false };
  c.io.fetch = (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
    if (path.endsWith("/checks")) checks.push(JSON.parse(String(init.body)));
    // Reports kept from the server, so that what the journal holds meanwhile can be read.
    if (path.endsWith("/events") && net.withholdEvents) return Promise.reject(new Error("no route to the server"));
    if (path.endsWith("/events")) events.push({ runnerId: path.split("/").at(-2)!, body: JSON.parse(String(init.body)), via: "report" });
    if (path.endsWith("/reconcile")) for (const entry of JSON.parse(String(init.body)).journal ?? []) events.push({ runnerId: entry.runnerId, body: entry.event, via: "reconcile" });
    return forward(url, init);
  };
  const done = main(["run"], c.io);
  const hostId = () => soleHost(h.db)!.id;
  const gatesOpen = () => launchGate(h.core, soleHost(h.db)!, LINUX_ARM64) === null && (fake.offered !== true || launchGate(h.core, soleHost(h.db)!, SECOND) === null);
  if (options.settle !== false) await until(() => soleHost(h.db)!.offeringsReportedAt !== null && gatesOpen());
  const view = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts[0]!;
  const tick = () => h.reconciler.tick();
  /** Every runner the server has started is put online, as GitHub would show it. */
  const online = () => {
    for (const runner of listSlotRunners(h.db, hostId())) if (runner.state === "starting") h.github.goOnline(runner.name);
  };
  return { h, c, mac, fake, net, polls, checks, events, hostId, view, tick, online, finish: async () => (c.stop.abort(), done) };
}

describe("issue #59 on the worker: two launch methods in one run loop", () => {
  test("says both offerings, is checked for each, starts a runner of each by its own method, and hands the launch secret to the method as a value", async () => {
    const w = await running(2);
    const { h, mac, fake } = w;
    // Both are reported in every poll, the worker's own method first; each was checked under its own name.
    expect(w.polls.at(-1)!.offerings.map((o: any) => `${o.os}/${o.arch}/${o.method}`)).toEqual([LINUX_ARM64, SECOND]);
    expect(new Set(w.checks.map((check) => check.offering))).toEqual(new Set([LINUX_ARM64, SECOND]));
    expect(fake.measured.some((entry) => entry.offering === SECOND)).toBe(true);
    expect(w.c.output()).toContain(`This Mac offers: ${LINUX_ARM64}, ${SECOND}.`);

    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1 && fake.instances.size === 1));
    w.online();
    await w.tick();

    // One container, by the engine; one instance, by the stand-in: each for the runner of its own offering.
    const runners = listSlotRunners(h.db, w.hostId());
    const docker = runners.find((runner) => runner.offering === LINUX_ARM64)!;
    const second = runners.find((runner) => runner.offering === SECOND)!;
    expect(mac.runnerRuns).toHaveLength(1);
    expect(mac.runnerRuns[0]!.argv).toContain(docker.name);
    expect(fake.starts).toMatchObject([{ runnerId: second.id, name: second.name, offering: SECOND }]);
    expect(h.github.jitCalls.map((call) => call.labels).sort()).toEqual(
      [
        ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"],
        ["self-hosted", "linux", "ARM64", TEST_METHOD, "running-man-mac"],
      ].sort()
    );
    // The launch secret reached the method in memory, and no command line or log line.
    const secret = fake.starts[0]!.jitConfig;
    expect(secret.length).toBeGreaterThan(10);
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain(secret);
    expect(w.c.output()).not.toContain(secret);
    // Both are in what the worker says it has, and the server sees a host that agrees with its records. The
    // report that says so is waited for: a runner is in the worker's reports from when its start has been
    // recorded, and the report that was the latest when both were seen to run may have been made before that.
    const said = () => new Set(w.polls.at(-1)!.runners.map((entry: any) => entry.runnerId));
    await until(() => said().size === 2);
    expect(said()).toEqual(new Set([docker.id, second.id]));
    await until(async () => (await w.view()).counts.host?.containers === 2);
    expect((await w.view()).offerings.map((o) => [o.offering, o.capacity!.actual.idle])).toEqual([[LINUX_ARM64, 1], [SECOND, 1]]);

    // Draining one offering removes its runner by its own method and leaves the other's container running.
    expect((await setCapacity(h, SECOND, { enabled: false })).status).toBe(200);
    await until(async () => (await w.tick(), fake.instances.size === 0));
    expect(fake.removed).toEqual([second.id]);
    expect(mac.containers.size).toBe(1);
    // "Drained" is confirmed by a report the host made after the last runner ended: the server's clock moves on.
    await until(async () => (h.clock.advance(1000), await w.tick(), getCapacity(h.db, w.hostId(), SECOND).drainedConfirmedAt !== null));
    expect(getCapacity(h.db, w.hostId(), LINUX_ARM64)).toMatchObject({ enabled: true, drainRequestedAt: null });
    expect(mac.containers.size).toBe(1);
    await w.finish();
  });

  test("the machine's one limit counts runners of both methods: at the limit, a start of either is declined before any claim", async () => {
    // Something of the stand-in method is already here that the server has no record of: it holds a place all the same.
    const w = await running(2, (fake) => fake.place("rnr_someoneelses0001"));
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 2 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    // One container fits beside it; the second is declined, and GitHub was asked for one registration only.
    expect(mac.containers.size).toBe(1);
    expect(w.events.filter((event) => event.body.type === "declined").every((event) => event.body.reason === "local_limit")).toBe(true);
    expect(h.github.jitCalls).toHaveLength(1);
    expect(w.c.output()).toContain("Declined: this Mac allows at most 2 runner(s) at once.");
    expect(fake.instances.size).toBe(1);
    await w.finish();
  });

  test("a method that cannot start its runner reports why with the launch secret taken out, and the other method goes on", async () => {
    const w = await running(2, (fake) => (fake.failToStart = "the guest did not come up"));
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1 && w.events.some((event) => event.body.type === "start_failed")));
    const failed = w.events.find((event) => event.body.type === "start_failed")!;
    const secret = fake.starts[0]!.jitConfig;
    expect(failed.body.reason).toBe("the guest did not come up ([redacted])");
    expect(w.c.output()).not.toContain(secret);
    expect(JSON.stringify(w.events)).not.toContain(secret);
    await until(async () => (await w.tick(), getCapacity(h.db, w.hostId(), SECOND).launchFailures >= 1));
    expect(getCapacity(h.db, w.hostId(), LINUX_ARM64)).toMatchObject({ launchFailures: 0, holdKind: null });
    expect(mac.containers.size).toBe(1);
    await w.finish();
  });

  test.each([
    ["run", (fake: FakeMethod): void => void (fake.throwRun = "could not write to the guest")],
    ["prepare", (fake: FakeMethod): void => void (fake.throwPrepare = "the guest's disk could not be made")],
  ] as const)("a method whose %s throws: the start is reported as failed, what it made is cleaned up, and the launch secret is in no log, report or journal", async (step, arrange) => {
    const w = await running(2, arrange);
    const { h, fake, c } = w;
    w.net.withholdEvents = true;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), h.github.jitCalls.length === 1 && c.output().includes("Cleanup complete.")));
    const secret = `fake-jit-config-for-${h.github.jitCalls[0]!.name}`;
    const kept = () => readFileSync(journalPath(c.io.home), "utf8");
    await until(() => kept().includes('"cleanup"'));
    const journal = kept();
    expect(journal).toContain("start_failed");
    expect(journal).not.toContain(secret);
    expect(journal).not.toContain(secret.slice(2, 26));
    w.net.withholdEvents = false;
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "cleanup")));
    const failed = w.events.find((event) => event.body.type === "start_failed")!;
    expect(failed.body.reason).toBe(step === "run" ? "could not write to the guest: [redacted] | [redacted]" : "the guest's disk could not be made");
    expect(w.events.find((event) => event.body.type === "cleanup")!.body).toMatchObject({ containerRemoved: true });
    for (const text of [c.output(), JSON.stringify(w.events), JSON.stringify(w.polls)]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(secret.slice(2, 26));
    }
    if (step === "run") expect(fake.starts[0]!.jitConfig).toBe(secret);
    // The server has its answer at once: the runner is ended and the failure counted, not left to a timeout.
    await until(async () => (await w.tick(), getCapacity(h.db, w.hostId(), SECOND).launchFailures >= 1));
    await w.finish();
  });

  test("a method with no place for another runner declines before the claim, and GitHub is not asked for that runner", async () => {
    const w = await running(2, (fake) => (fake.refusePlace = "no memory is free for another guest"));
    const { h, fake } = w;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    expect(w.events.find((event) => event.body.type === "declined")!.body).toMatchObject({ reason: "local_limit", detail: "no memory is free for another guest" });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(fake.starts).toHaveLength(0);
    await w.finish();
  });

  test("a method that needs time makes its runner ready before the claim: no launch secret exists while it boots, and one that never comes up costs no registration", async () => {
    const gate = Promise.withResolvers<string | null>();
    const w = await running(2, (fake) => (fake.readying = () => gate.promise));
    const { h, fake } = w;
    // Swept before anything was listed, when the worker started; a check and a launch are told apart.
    expect(fake.order[0]).toBe("sweep:start");
    expect(fake.measured.every((entry) => entry.purpose === "check")).toBe(true);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), fake.order.some((entry) => entry.startsWith("ready:"))));
    // It is being made ready: something exists on the machine, and GitHub has been asked for nothing.
    const [runner] = listSlotRunners(h.db, w.hostId(), SECOND);
    expect(fake.instances.has(runner!.id)).toBe(true);
    expect(h.github.jitCalls).toHaveLength(0);
    expect(fake.starts).toHaveLength(0);
    expect(fake.measured.at(-1)).toMatchObject({ offering: SECOND, purpose: "launch" });
    // Ready: only now is the launch secret claimed, and handed over.
    gate.resolve(null);
    await until(() => fake.starts.length === 1);
    expect(h.github.jitCalls).toHaveLength(1);
    expect(fake.order.filter((entry) => !entry.startsWith("sweep:"))).toEqual([`ready:${runner!.id}`, `run:${runner!.id}`]);
    await w.finish();

    // One that cannot be made ready is declined before any claim, and what was made for it is taken away.
    const never = await running(2, (method) => (method.readying = async () => "the guest did not answer"));
    expect((await setCapacity(never.h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await never.tick(), never.events.some((event) => event.body.type === "declined")));
    expect(never.events.find((event) => event.body.type === "declined")!.body).toMatchObject({ reason: "local_limit", detail: "could not be made ready: the guest did not answer" });
    expect(never.h.github.jitCalls).toHaveLength(0);
    expect(never.fake.starts).toHaveLength(0);
    expect(never.fake.instances.size).toBe(0);
    expect(never.fake.removed).toHaveLength(1);
    await never.finish();
  });

  // ── #296: a stop that comes while something exists that no `run` has started ─────────────────────────────
  // The instance is made inside `ready`; the loop counts its runner as running only just before `run`. These stop
  // exactly in between, by the stand-in's own gates: nothing is waited for but the loop's own next step.

  test("the worker stops while a runner is being made ready: it does not end before what was made is removed, and nothing is asked of GitHub (#296)", async () => {
    for (const answer of [null, "stopped before it was ready"]) {
      const gate = Promise.withResolvers<string | null>();
      const w = await running(2, (fake) => (fake.readying = () => gate.promise));
      const { h, fake } = w;
      expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
      await until(async () => (await w.tick(), fake.order.some((entry) => entry.startsWith("ready:"))));
      const [runner] = listSlotRunners(h.db, w.hostId(), SECOND);
      expect(fake.instances.has(runner!.id)).toBe(true);
      // The stop, exactly here: the instance exists and `ready` has not answered.
      let ended = false;
      const done = w.finish().then(() => void (ended = true));
      // The loop has taken it: its own signal to `ready` is aborted, and it says that it is removing what is active.
      await until(() => fake.readyStops.get(runner!.id)!.aborted && w.c.output().includes("Stopping: removing the active runner containers first."));
      // It waits: the worker has not ended, and what was made is still there to be removed.
      expect(ended).toBe(false);
      expect(fake.instances.has(runner!.id)).toBe(true);
      // `ready` answers — that it was stopped, or (the other edge of the window) that the runner is ready after all.
      gate.resolve(answer);
      await done;
      expect(fake.instances.size).toBe(0);
      expect(fake.removed).toEqual([runner!.id]);
      expect(fake.starts).toHaveLength(0);
      expect(h.github.jitCalls).toHaveLength(0);
      expect(w.events.filter((event) => event.body.type === "declined").map((event) => event.body.detail)).toEqual(["could not be made ready: stopped before it was ready"]);
    }
  });

  test("a runner stopped after it was made ready and claimed, before it is started, keeps its place until what was made for it is gone: another start is placed beside it, not in its place (#296)", async () => {
    const held = Promise.withResolvers<void>();
    let prepared = 0;
    const w = await running(3, (fake) => {
      fake.readying = async () => null;
      // The first launch waits here: made ready, claimed, and not yet counted as running.
      fake.preparing = () => (prepared++ === 0 ? held.promise : undefined);
    });
    const { h, fake } = w;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), prepared === 1));
    const [first] = listSlotRunners(h.db, w.hostId(), SECOND);
    expect(fake.instances.has(first!.id)).toBe(true);
    expect(fake.heldAtPlace).toEqual([0]);
    expect(fake.starts).toHaveLength(0);
    // The operator stops it, exactly here, and the loop takes the stop.
    expect((await h.operator("POST", `/api/runners/${first!.id}/stop`, { confirmBusy: true })).status).toBe(202);
    await until(async () => (await w.tick(), w.c.output().includes(`${first!.name}: Stop requested.`)));
    // Nothing was removed by that stop — no `run` was under way — and what was made is still there.
    expect(fake.instances.has(first!.id)).toBe(true);
    expect(fake.removed).toEqual([]);
    // One more is wanted meanwhile: it is placed BESIDE the first. A place is not free while what holds it exists.
    expect((await setCapacity(h, SECOND, { enabled: true, target: 2 })).status).toBe(200);
    await until(async () => (await w.tick(), fake.heldAtPlace.length === 2));
    expect(fake.instances.has(first!.id)).toBe(true);
    expect(fake.heldAtPlace).toEqual([0, 1]);
    // The first launch goes on, notices the stop, and removes what was made: never started, reported as cleaned up.
    held.resolve();
    await until(() => w.events.some((event) => event.runnerId === first!.id && event.body.type === "cleanup" && event.body.containerRemoved === true));
    expect(fake.instances.has(first!.id)).toBe(false);
    expect(fake.removed).toEqual([first!.id]);
    expect(fake.starts.some((start) => start.runnerId === first!.id)).toBe(false);
    await w.finish();
    expect(fake.instances.size).toBe(0);
  });

  test("a method that cannot list what it has is named as unable: the list stays whole for the other method, and nothing of the silent one is said to be gone", async () => {
    const w = await running(2);
    const { h, fake } = w;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), fake.instances.size === 1));
    w.online();
    await w.tick();
    const [runner] = listSlotRunners(h.db, w.hostId(), SECOND);
    await until(() => w.polls.at(-1)!.inventoryOk === true);
    fake.listable = false;
    await until(() => w.polls.at(-1)!.inventoryOk === false);
    // Not whole, and why: one method, by name. Its runner is not listed and not said to be absent.
    expect(w.polls.at(-1)!.unable).toEqual([TEST_METHOD]);
    expect(w.polls.at(-1)!.runners).toEqual([]);
    await until(async () => (await w.tick(), (await w.view()).offerings[1]!.capacity!.hold?.reason?.includes("cannot reach what runs this kind") === true));
    // The runner is kept as it was last known: not ended, not lost, and its registration is still GitHub's.
    for (let round = 0; round < 3; round++) (h.clock.advance(1000), await w.tick());
    expect(listSlotRunners(h.db, w.hostId(), SECOND).map((r) => [r.id, r.state])).toEqual([[runner!.id, "waiting"]]);
    expect(soleHost(h.db)!.reconcileState).toBe("complete");
    // The other kind is not held by it.
    expect(launchGate(h.core, soleHost(h.db)!, LINUX_ARM64)).toBeNull();
    expect(launchGate(h.core, soleHost(h.db)!, SECOND)).toBe("method_unable");
    fake.listable = true;
    await until(async () => (await w.tick(), launchGate(h.core, soleHost(h.db)!, SECOND) === null));
    expect(listSlotRunners(h.db, w.hostId(), SECOND).map((r) => [r.id, r.state])).toEqual([[runner!.id, "waiting"]]);
    expect(h.github.jitCalls).toHaveLength(1);
    await w.finish();
  });

  test("the container engine stops while the other kind has a busy runner and an idle one: both keep going, the idle one is replaced when it ends, and the engine's return is reconciled once with no runner started twice", async () => {
    const w = await running(3);
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 2 })).status).toBe(200);
    await until(async () => (await w.tick(), w.online(), mac.containers.size === 1 && fake.instances.size === 2));
    await w.tick();
    const [docker] = listSlotRunners(h.db, w.hostId(), LINUX_ARM64);
    const [busy, idle] = listSlotRunners(h.db, w.hostId(), SECOND);
    fake.jobRunning.add(busy!.id);
    h.github.takeJob(busy!.name);
    await until(async () => (await w.tick(), listSlotRunners(h.db, w.hostId(), SECOND).some((r) => r.state === "busy")));
    const registered = h.github.jitCalls.length;
    expect(registered).toBe(3);

    // The engine stops answering: every docker command fails, as with the daemon down.
    mac.failures.set("docker", "Cannot connect to the Docker daemon. Is the docker daemon running?");
    mac.elapse(ENGINE_EVERY_MS + 1);
    await until(() => w.polls.at(-1)!.unable?.includes("docker-container") === true);
    expect(w.polls.at(-1)!.inventoryOk).toBe(false);
    // The other kind's runners are still listed, whole.
    expect(new Set(w.polls.at(-1)!.runners.map((entry: any) => entry.runnerId))).toEqual(new Set([busy!.id, idle!.id]));
    await until(async () => (await w.tick(), soleHost(h.db)!.reconcileState === "complete" && soleHost(h.db)!.inventory?.unable?.[0] === "docker-container"));
    // The stop itself has been told to the server, once.
    await until(() => w.c.output().includes("docker-container: cannot be listed now") && w.c.output().split("Reconciled with the server.").length - 1 >= 2);
    for (let round = 0; round < 3; round++) (h.clock.advance(1000), await w.tick());
    // Both go on. The container kind's runner is neither forgotten nor declared gone: it shows as it was last known.
    const states = () => Object.fromEntries(listSlotRunners(h.db, w.hostId()).map((r) => [r.id, r.state]));
    expect(states()).toEqual({ [docker!.id]: "waiting", [busy!.id]: "busy", [idle!.id]: "waiting" });
    const view = await w.view();
    expect(view.offerings[0]!.capacity!.hold?.reason).toBeTruthy();
    expect(view.offerings[1]!.capacity!.hold).toBeNull();
    expect(view.offerings[1]!.capacity!.actual).toMatchObject({ busy: 1, idle: 1 });

    // The idle one takes a job and ends: its replacement is started by its own method, with the engine still down.
    fake.jobRunning.add(idle!.id);
    h.github.takeJob(idle!.name);
    await w.tick();
    h.github.completeJob(idle!.name);
    fake.jobRunning.delete(idle!.id);
    fake.exit(idle!.id, 0);
    await until(async () => (h.clock.advance(1000), await w.tick(), w.online(), fake.starts.length === 3));
    expect(h.github.jitCalls).toHaveLength(registered + 1);
    expect(mac.containers.size).toBe(1);

    // The engine returns: what it has is settled in one reconciliation. Its runner is the same one, still registered once.
    const reconciled = () => w.c.output().split("Reconciled with the server.").length - 1;
    const before = reconciled();
    mac.failures.delete("docker");
    mac.elapse(ENGINE_EVERY_MS + 1);
    await until(async () => (await w.tick(), w.polls.at(-1)!.inventoryOk === true && soleHost(h.db)!.inventory?.ok === true && launchGate(h.core, soleHost(h.db)!, LINUX_ARM64) === null));
    for (let round = 0; round < 3; round++) (h.clock.advance(1000), await w.tick());
    expect(reconciled()).toBe(before + 1);
    expect(w.polls.at(-1)!.unable).toBeUndefined();
    expect(listSlotRunners(h.db, w.hostId(), LINUX_ARM64).map((r) => [r.id, r.state])).toEqual([[docker!.id, "waiting"]]);
    expect(states()[busy!.id]).toBe("busy");
    expect(h.github.jitCalls).toHaveLength(registered + 1);
    expect(mac.containers.size).toBe(1);
    expect(fake.instances.size).toBe(2);
    const names = [...h.github.runners.values()].map((r: any) => r.name);
    expect(new Set(names).size).toBe(names.length);
    await w.finish();
  });

  test("a finished container runner is cleaned up and said to be, while the other kind's method is silent", async () => {
    const w = await running(2);
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.online(), mac.containers.size === 1));
    await w.tick();
    const [docker] = listSlotRunners(h.db, w.hostId(), LINUX_ARM64);
    fake.listable = false;
    await until(() => w.polls.at(-1)!.unable?.includes(TEST_METHOD) === true);
    // Its job done, the container ends as an ephemeral runner's does.
    h.github.takeJob(docker!.name);
    await w.tick();
    h.github.completeJob(docker!.name);
    mac.exitRunner(0);
    // By whichever way it is told: the silence is reconciled a few looks after it began, and a cleanup learnt while
    // that is being told goes with it (the next test places it there).
    await until(() => w.events.some((event) => event.runnerId === docker!.id && event.body.type === "cleanup"));
    expect(w.events.find((event) => event.runnerId === docker!.id && event.body.type === "cleanup")!.body).toEqual({ type: "cleanup", containerRemoved: true });
    expect(w.c.output()).not.toContain("Cleanup incomplete");
    await w.finish();
  });

  test("a runner that ends while the silent method's reconciliation is being told has its cleanup told with that reconciliation: said once, as removed", async () => {
    const w = await running(2);
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.online(), mac.containers.size === 1));
    await w.tick();
    const [docker] = listSlotRunners(h.db, w.hostId(), LINUX_ARM64);
    // The reconciliation that a method's lasting silence brings is held at its first step, by the test.
    let release = () => {};
    let held = false;
    fake.sweeping = (cause) => (cause === "engine_stopped" ? new Promise<void>((resolve) => ((held = true), (release = resolve))) : undefined);
    fake.listable = false;
    await until(() => held);
    // Inside it, the runner's job is done and its container ends. What is learnt now is kept, not sent on its own.
    h.github.takeJob(docker!.name);
    h.github.completeJob(docker!.name);
    mac.exitRunner(0);
    await until(() => w.c.output().includes("Cannot report cleanup yet."));
    const mine = (entry: (typeof w.events)[number]) => entry.runnerId === docker!.id && entry.body.type === "cleanup";
    expect(w.events.filter(mine)).toEqual([]);
    release();
    await until(() => w.events.some(mine));
    // It went with the reconciliation's own account, once, and the server has the runner as cleaned up.
    expect(w.events.filter(mine).map((entry) => [entry.via, entry.body])).toEqual([["reconcile", { type: "cleanup", containerRemoved: true }]]);
    expect(w.c.output()).not.toContain("Cleanup incomplete");
    await until(() => getRunner(h.db, docker!.id)?.containerRemoved === true);
    await w.finish();
  });

  test("a method that comes and goes between looks is not chased with a reconciliation at every change; one that stays changed is reconciled once", async () => {
    const w = await running(2);
    const { fake } = w;
    const reconciled = () => w.c.output().split("Reconciled with the server.").length - 1;
    const before = reconciled();
    // It flips at every poll the worker sends, forty times over.
    const flips = w.polls.length + 40;
    let seen = w.polls.length;
    await until(() => {
      if (w.polls.length > seen) {
        seen = w.polls.length;
        fake.listable = !fake.listable;
      }
      return w.polls.length >= flips;
    });
    expect(reconciled()).toBe(before);
    // Then it stays silent: that is told once.
    fake.listable = false;
    await until(() => reconciled() === before + 1);
    const settled = w.polls.length;
    await until(() => w.polls.length >= settled + 8);
    expect(reconciled()).toBe(before + 1);
    await w.finish();
  });

  test("what a silent method held is remembered by the next process: its runner still counts towards the machine's maximum after a restart of the worker", async () => {
    // An earlier process of this worker saw one runner of the other kind; this one starts while that kind cannot be listed.
    const earlier = "rnr_heldByAnEarlier1";
    const w = await running(1, (fake) => (fake.listable = false), { settle: false, home: (home) => (mkdirSync(dirname(heldPath(home)), { recursive: true }), writeFileSync(heldPath(home), JSON.stringify({ [TEST_METHOD]: [earlier] }), { mode: 0o600 })) });
    const { h } = w;
    await until(() => soleHost(h.db)!.offeringsReportedAt !== null && launchGate(h.core, soleHost(h.db)!, LINUX_ARM64) === null);
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    // The machine allows one runner, and the one it cannot see now is still that one: the container is declined.
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    expect(w.events.find((event) => event.body.type === "declined")!.body).toMatchObject({ reason: "local_limit" });
    expect(w.mac.containers.size).toBe(0);
    expect(h.github.jitCalls).toHaveLength(0);
    await w.finish();
  });

  test("a machine with no container engine at all still says and serves its other kind", async () => {
    const w = await running(2, (_fake, mac) => mac.failures.set("docker", "docker: command not found"), { settle: false });
    const { h, mac, fake } = w;
    await until(async () => (await w.tick(), soleHost(h.db)!.offeringsReportedAt !== null && launchGate(h.core, soleHost(h.db)!, SECOND) === null));
    // Only what was measured is said; the method that never answered is named, and nothing is invented for it.
    expect(w.polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual([TEST_METHOD]);
    expect(w.polls.at(-1)!.unable).toEqual(["docker-container"]);
    expect((await w.view()).offerings.map((o) => o.offering)).toEqual([SECOND]);
    expect(soleHost(h.db)!.reconcileState).toBe("complete");
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.online(), listSlotRunners(h.db, w.hostId(), SECOND).some((r) => r.state === "waiting")));
    expect(fake.starts).toHaveLength(1);
    expect(mac.containers.size).toBe(0);
    expect((await w.view()).offerings[0]!.capacity).toMatchObject({ status: "idle", hold: null });
    await w.finish();
  });

  test("an idle runner of the second method is retired by that method; one with a job in it is not", async () => {
    const w = await running(2);
    const { h, fake } = w;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), fake.instances.size === 1));
    w.online();
    await w.tick();
    const [runner] = listSlotRunners(h.db, w.hostId(), SECOND);
    // A job is executing in it, as the method itself says: a drain does not take it.
    fake.jobRunning.add(runner!.id);
    h.github.takeJob(runner!.name);
    expect((await setCapacity(h, SECOND, { enabled: false })).status).toBe(200);
    for (let round = 0; round < 3; round++) await w.tick();
    expect(fake.instances.size).toBe(1);
    expect(fake.removed).toEqual([]);
    // The job ends, the runner with it.
    h.github.completeJob(runner!.name);
    fake.jobRunning.delete(runner!.id);
    fake.exit(runner!.id, 0);
    await until(async () => (h.clock.advance(1000), await w.tick(), getCapacity(h.db, w.hostId(), SECOND).drainedConfirmedAt !== null));
    await w.finish();
  });

  test("a runner of the second method that an earlier worker process started is recognised, kept and waited for by that method", async () => {
    // An earlier process pairs, says what the machine offers and is checked; then it is gone.
    const first = await running(2);
    const { h, fake, mac, c } = first;
    const session = soleHost(h.db)!.reconcileSession!;
    await first.finish();
    // What it had started before it went: a runner of the second offering, claimed and up — by the same calls a worker makes.
    const token = [...mac.keychain.values()][0]!;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await first.tick();
    const command = await h.json(h.worker("/poll", { workerVersion: VERSION, sessionId: session, maxRunners: 2, inventoryOk: true, runners: [], offerings: first.polls.at(-1)!.offerings }, token));
    expect(command).toMatchObject({ command: "start", runner: { offering: SECOND } });
    const facts = nativeFacts(command.runner.imageRef);
    facts.image.id = fake.imageId;
    expect((await h.worker(`/runners/${command.runner.id}/claim`, { sessionId: session, launchId: command.runner.launchId, verification: facts }, token)).status).toBe(200);
    const instanceId = fake.place(command.runner.id, first.hostId());
    expect((await h.worker(`/runners/${command.runner.id}/events`, { type: "container_started", containerId: instanceId }, token)).status).toBe(204);
    h.github.goOnline(command.runner.name);

    // The next process finds it, is told to keep it, and waits for it with the method that lists it.
    const again = new AbortController();
    const out: string[] = [];
    const events: Array<Record<string, any>> = [];
    const forward = c.io.fetch!;
    const io = {
      ...c.io,
      signal: again.signal,
      out: (line: string) => out.push(line),
      fetch: ((url, init) => {
        if (new URL(url).pathname.endsWith(`/runners/${command.runner.id}/events`)) events.push(JSON.parse(String(init.body)));
        return forward(url, init);
      }) as typeof forward,
    };
    const done = main(["run"], io);
    await until(() => out.includes(`${command.runner.id}: Keeping the container that is already running.`));
    await until(() => events.some((event) => event.type === "adopted" && event.containerId === instanceId));
    expect(fake.removed).toEqual([]);
    expect(mac.dockerCalls.filter((argv) => argv[0] === "docker" && argv[1] === "wait")).toEqual([]);
    // It ends by itself: the method's own wait says so, and the worker reports it.
    fake.exit(command.runner.id, 0);
    await until(() => events.some((event) => event.type === "container_exited" && event.exitCode === 0));
    again.abort();
    await done;
  });

  test("a method that cannot measure now leaves its last answer standing; one that has never answered is named as unable, and the others are said", async () => {
    const w = await running(2);
    const { fake } = w;
    // It cannot be measured for a while: the set that was said stands, and nothing is withdrawn.
    fake.offered = null;
    const seen = w.polls.length;
    await until(() => w.polls.length > seen + 2);
    expect(w.polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container", TEST_METHOD]);
    expect((await w.view()).offerings.map((o) => o.withdrawnAt)).toEqual([null, null]);
    await w.finish();

    // A worker whose second method has never answered says what the first offers, and names the second as
    // unable: the server leaves whatever that one offered before as it was, and withdraws nothing.
    const silent = await running(2, (method) => (method.offered = null), { settle: false });
    await until(() => silent.polls.at(-1)?.offerings !== undefined);
    expect(silent.polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container"]);
    expect(silent.polls.at(-1)!.unable).toEqual([TEST_METHOD]);
    // ...and says the whole set once it has.
    silent.fake.offered = true;
    // What a machine offers is measured with its engine, every thirty seconds of the machine's own time.
    silent.mac.elapse(ENGINE_EVERY_MS + 1);
    await until(() => silent.polls.at(-1)!.offerings.length === 2);
    expect(silent.polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container", TEST_METHOD]);
    expect(silent.polls.at(-1)!.unable).toBeUndefined();
    await silent.finish();
  });

  test("a worker that has only its own method is unchanged: it reports one offering, ignores a check and declines a start for another, and never claims for it", async () => {
    const h: Harness = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const mac = new FakeMac();
    const c = cli(h, mac);
    expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
    const polls: Array<Record<string, any>> = [];
    const paths: string[] = [];
    const events: Array<Record<string, any>> = [];
    /** Commands a server would send for an offering this worker never reported, each given once in place of an answer. */
    const injected: Array<Record<string, unknown>> = [];
    const forward = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path.endsWith("/events")) events.push(JSON.parse(String(init.body)));
      if (!path.endsWith("/poll")) return forward(url, init);
      polls.push(JSON.parse(String(init.body)));
      const answer = await forward(url, init);
      const command = injected.shift();
      return command && answer.status === 200 ? new Response(JSON.stringify(command), { status: 200, headers: { "content-type": "application/json" } }) : answer;
    };
    const done = main(["run"], c.io);
    await until(() => soleHost(h.db)!.offeringsReportedAt !== null && launchGate(h.core, soleHost(h.db)!) === null);
    expect(polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container"]);

    const runner = { id: "rnr_notforthisworker", name: "rm-mac-abc123", launchId: "ticket-0123456789abcdef", launchExpiresAt: Date.now() + 120_000, imageRef: "ghcr.io/actions/actions-runner:latest", labels: [], offering: SECOND };
    injected.push({ command: "check", imageRef: runner.imageRef, offering: SECOND }, { command: "start", runner });
    await until(() => c.output().includes(`rm-mac-abc123: Declined: this worker cannot run ${SECOND}.`));
    expect(c.output()).toContain(`Ignoring a check for ${SECOND}, which this worker cannot run.`);
    await until(() => events.some((event) => event.type === "start_failed"));
    expect(events.find((event) => event.type === "start_failed")).toEqual({ type: "start_failed", reason: "this worker does not run that offering" });
    expect(paths.some((path) => path.endsWith("/claim"))).toBe(false);
    expect(mac.runnerRuns).toHaveLength(0);
    c.stop.abort();
    await done;
  });
});
