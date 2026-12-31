/**
 * One host that launches runners for two offerings at once (issue #59). SIMULATED: a stand-in worker that
 * does what it is told, against the fake GitHub. The second offering is one registered for the test alone —
 * same operating system and architecture as the first, another method — so that nothing here is about
 * macOS, and so that the two differ in the one label that is hardest to tell apart.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { confusable, hostOnlyLabels, LINUX_ARM64, registerOfferingForTest } from "../../shared/offerings";
import { nativeFacts } from "../../shared/verification.fixtures";
import { getCapacity } from "../../src/db/capacity";
import { getHost } from "../../src/db/hosts";
import { listHostEvents } from "../../src/db/host-events";
import { getRunner, listActiveRunners, listSlotRunners } from "../../src/db/runners";
import type { HostView, Snapshot } from "../../shared/snapshot";
import { ACME, ALICE, serve, severalAccounts } from "../targets-support";
import { checkImage, claim, createHarness, hostPath, pairHost, pollMac, reconcileMac, report, selectRepo, setCapacity, standInOf, type Harness, type StandIn } from "../support";

const SECOND = "linux/arm64/test-vm";
const DOCKER_LABELS = ["self-hosted", "linux", "ARM64", "docker-container", "rm-two"];
const SECOND_LABELS = ["self-hosted", "linux", "ARM64", "test-vm", "rm-two"];

let unregister: () => void;
beforeAll(() => {
  unregister = registerOfferingForTest({ key: SECOND, os: "linux", arch: "arm64", method: "test-vm", labels: ["linux", "ARM64", "test-vm"], platform: "linux/arm64" });
});
afterAll(() => unregister());

const both = (secondMax?: number) => [
  { os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} },
  { os: "linux", arch: "arm64", method: "test-vm", measuredAgoMs: 0, evidence: {}, ...(secondMax === undefined ? {} : { max: secondMax }) },
];

type Up = { id: string; name: string; launchId: string; imageRef: string; labels: string[]; offering?: string };

/** A stand-in host that offers both, reconciled and checked for each; and what its worker is running. */
async function twoOfferings(maximum = 3, offerings: Array<Record<string, unknown>> = both(), world?: Harness) {
  const h = world ?? createHarness();
  if (!world) await selectRepo(h);
  const stand: StandIn = { ...standInOf("mac", 0), offerings };
  const { hostId, token } = await pairHost(h, { standIn: stand, name: "two", deploymentLabel: "rm-two" });
  const up: Up[] = [];
  const commands: Array<Record<string, any>> = [];
  /** One poll, with the checks the server asks for answered. */
  const pollOnce = async (extra: Record<string, unknown> = {}, max = maximum) => {
    const command = await pollMac(h, token, max, up.map((runner) => runner.id), extra);
    commands.push(command);
    return command;
  };
  /** Starts every runner the server hands out, and puts each online. */
  const bringUp = async (max = maximum) => {
    for (;;) {
      const command = await pollOnce({}, max);
      if (command.command !== "start") break;
      const res = await claim(h, token, command.runner);
      if (res.status !== 200) throw new Error(`claim failed: ${res.status} ${await res.text()}`);
      await report(h, token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
      h.github.goOnline(command.runner.name);
      up.push(command.runner);
    }
    await h.reconciler.tick();
  };
  /** Its container ended and was removed: after a job where no exit code is given, as an ephemeral runner ends. */
  const end = async (runner: Up, exitCode?: number) => {
    if (exitCode === undefined) {
      h.github.takeJob(runner.name);
      await h.reconciler.tick();
      h.github.completeJob(runner.name);
    }
    exitCode ??= 0;
    up.splice(up.indexOf(runner), 1);
    await report(h, token, runner.id, { type: "container_exited", exitCode });
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
  };
  /** Does what `stop`, `retire` and `cleanup` ask until the server has nothing more to say. */
  const obey = async (max = maximum) => {
    for (let round = 0; round < 12; round++) {
      const command = await pollOnce({}, max);
      if (command.command === "none") break;
      if (command.command === "start") throw new Error("a start was not expected here");
      const runner = up.find((candidate) => candidate.id === command.runnerId);
      if (runner) await end(runner, 137);
      else if (command.command === "cleanup") await report(h, token, command.runnerId, { type: "cleanup", containerRemoved: true });
    }
    await h.reconciler.tick();
  };
  /** Does whatever the server asks, starts included, until it asks nothing more. */
  const work = async (max = maximum) => {
    for (let step = 0; step < 40; step++) {
      const command = await pollOnce({}, max);
      if (command.command === "start") {
        if ((await claim(h, token, command.runner)).status !== 200) continue;
        await report(h, token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
        h.github.goOnline(command.runner.name);
        up.push(command.runner);
      } else if (command.command === "retire" || command.command === "stop" || command.command === "cleanup") {
        const runner = up.find((candidate) => candidate.id === command.runnerId);
        if (runner) await end(runner, 0);
        else await report(h, token, command.runnerId, { type: "cleanup", containerRemoved: true });
      } else break;
      await h.reconciler.tick();
    }
  };
  /** Time passes, the host working throughout. */
  const pass = async (ms: number, max = maximum) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 10_000) {
      h.clock.advance(10_000);
      await work(max);
      await h.reconciler.tick();
    }
  };
  const host = async (): Promise<HostView> => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts.find((entry) => entry.id === hostId)!;
  const capacityOf = async (offering: string) => (await host()).offerings.find((entry) => entry.offering === offering)!.capacity!;
  const slots = (offering?: string) => listSlotRunners(h.db, hostId, offering);
  const of = (offering: string) => up.filter((runner) => runner.offering === offering);
  // The second offering is checked in its turn: one check never answers for the other.
  await pollOnce();
  return { h, hostId, token, up, commands, pollOnce, bringUp, end, obey, work, pass, host, capacityOf, slots, of };
}

const start = async (h: Harness, hostId: string, offering: string, target: number) => {
  const res = await setCapacity(h, { enabled: true, target }, hostId, offering);
  if (res.status !== 200) throw new Error(`start failed: ${res.status} ${await res.text()}`);
};

describe("issue #59: a host launches runners for more than one offering at once", () => {
  test("acceptance: capacity for each, runners of both started with their own labels, the host's maximum respected across both, and draining one leaves the other serving", async () => {
    const w = await twoOfferings(3);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 2);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();

    // Capacity for each, and runners of both.
    expect(w.of(LINUX_ARM64)).toHaveLength(2);
    expect(w.of(SECOND)).toHaveLength(1);
    expect((await w.capacityOf(LINUX_ARM64)).actual).toMatchObject({ idle: 2 });
    expect((await w.capacityOf(SECOND)).actual).toMatchObject({ idle: 1 });
    // Each started with its own offering's labels, and told to its worker as that offering.
    for (const runner of w.of(LINUX_ARM64)) expect(runner.labels).toEqual(DOCKER_LABELS);
    for (const runner of w.of(SECOND)) expect(runner.labels).toEqual(SECOND_LABELS);
    expect(h.github.jitCalls.map((call) => call.labels).sort()).toEqual([DOCKER_LABELS, DOCKER_LABELS, SECOND_LABELS].sort());
    const view = await w.host();
    expect(view.counts).toMatchObject({ agree: true, records: { active: 3 }, host: { containers: 3 }, github: { owned: 3 } });

    // The host's maximum bounds them together: nothing more is asked for, and more is refused.
    expect(w.slots()).toHaveLength(3);
    const over = await setCapacity(h, { target: 2 }, hostId, SECOND);
    expect([over.status, await over.json()]).toEqual([409, expect.objectContaining({ error: "over_host_maximum", max: 3, requested: 2, others: 2 })]);
    await h.reconciler.tick();
    expect((await w.pollOnce()).command).toBe("none");
    expect(w.slots()).toHaveLength(3);

    // Draining one offering leaves the other serving.
    expect((await setCapacity(h, { enabled: false }, hostId, SECOND)).status).toBe(200);
    await h.reconciler.tick();
    await w.obey();
    expect(w.of(SECOND)).toHaveLength(0);
    expect(w.of(LINUX_ARM64)).toHaveLength(2);
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ enabled: true, target: 2, drainRequestedAt: null });
    expect((await w.capacityOf(LINUX_ARM64)).status).toBe("idle");
    // The drained one is confirmed drained while the other's containers are still running on the host.
    h.clock.advance(1000);
    await w.pollOnce();
    await h.reconciler.tick();
    expect(getCapacity(h.db, hostId, SECOND).drainedConfirmedAt).not.toBeNull();
    expect((await w.capacityOf(SECOND)).status).toBe("drained");
    // And the one still serving goes on being replaced.
    const [first] = w.of(LINUX_ARM64);
    await w.end(first!);
    await h.reconciler.tick();
    await w.bringUp();
    expect(w.of(LINUX_ARM64)).toHaveLength(2);
    expect(w.of(SECOND)).toHaveLength(0);
    expect(listActiveRunners(h.db).every((runner) => runner.offering === LINUX_ARM64)).toBe(true);
  });

  test("the runner record, the start command and the slot accounting are each keyed by the offering", async () => {
    const w = await twoOfferings(2);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    const starts = w.commands.filter((command) => command.command === "start").map((command) => command.runner.offering);
    expect(starts.sort()).toEqual([LINUX_ARM64, SECOND].sort());
    const snapshot = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(snapshot.runners.map((runner) => [runner.offering, runner.runnerOs, runner.runnerArch, runner.executionMethod]).sort()).toEqual([
      [LINUX_ARM64, "linux", "arm64", "docker-container"],
      [SECOND, "linux", "arm64", "test-vm"],
    ]);
    const view = snapshot.hosts[0]!;
    expect(view.offerings.map((offering) => [offering.offering, offering.capacity!.actual.idle, offering.capacity!.effective])).toEqual([
      [LINUX_ARM64, 1, 1],
      [SECOND, 1, 1],
    ]);
    expect(view.maximum.value).toBe(2);
    expect(w.slots(LINUX_ARM64)).toHaveLength(1);
    expect(w.slots(SECOND)).toHaveLength(1);
  });

  test("a check of one offering never opens the gate of the other: each is asked for, one at a time, the first reported first", async () => {
    const h = createHarness();
    await selectRepo(h);
    const stand: StandIn = { ...standInOf("mac", 0), offerings: both() };
    // Paired, reconciled, and checked for the first offering only: what `pairHost` does.
    const { hostId, token } = await pairHost(h, { standIn: stand, name: "two", deploymentLabel: "rm-two" });
    const body = { workerVersion: stand.workerVersion, sessionId: stand.session, maxRunners: 2, inventoryOk: true, runners: [], offerings: stand.offerings };
    // The machine's limit of two is said in a poll, whose answer is not acted on here.
    const asked = await h.json(h.worker("/poll", body, token));
    expect(asked).toMatchObject({ command: "check", offering: SECOND });
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    const view = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts[0]!;
    // Nothing exists for the offering that has not been checked.
    expect(listSlotRunners(h.db, hostId, LINUX_ARM64)).toHaveLength(1);
    expect(listSlotRunners(h.db, hostId, SECOND)).toHaveLength(0);
    expect((await view()).offerings[1]!.capacity!.hold!.reason).toContain("Waiting for this host to pass the native ARM64 check");
    // The server asked for the one that is missing, by name; answered, that offering starts.
    expect((await checkImage(h, token, asked.imageRef, undefined, undefined, SECOND)).status).toBe(204);
    await h.reconciler.tick();
    expect(listSlotRunners(h.db, hostId, SECOND)).toHaveLength(1);
    // Both checks are kept: the latest, and beside it the other's.
    const stored = getHost(h.db, hostId)!.lastCheck!;
    expect(stored.offering).toBe(SECOND);
    expect(Object.keys(stored.also ?? {})).toEqual([LINUX_ARM64]);
  });

  test("a failed check of one offering holds that offering and no other", async () => {
    const w = await twoOfferings(2);
    const { h, hostId, token } = w;
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    // The second offering's image turns out to be of another architecture.
    const facts = nativeFacts();
    facts.image.architecture = "amd64";
    expect((await checkImage(h, token, facts.image.ref!, facts, undefined, SECOND)).status).toBe(204);
    await h.reconciler.tick();
    await w.bringUp();
    expect(w.of(LINUX_ARM64)).toHaveLength(1);
    expect(w.of(SECOND)).toHaveLength(0);
    expect(getCapacity(h.db, hostId, SECOND).holdKind).toBe("image");
    expect(getCapacity(h.db, hostId, LINUX_ARM64).holdKind).toBeNull();
    expect((await w.capacityOf(LINUX_ARM64)).status).toBe("idle");
  });

  test("a kind that is merely unable fails its checks the same way each time: that is one host event when it begins, and one again when the result changes", async () => {
    const w = await twoOfferings(2);
    const { h, hostId, token } = w;
    const failed = () => listHostEvents(h.db, hostId).filter((event) => event.type === "check_failed" && event.detail.offering === SECOND);
    await w.pollOnce({ inventoryOk: false, unable: ["test-vm"], runners: [] });
    // What runs it cannot be reached, and every check of it says so.
    const facts = nativeFacts();
    facts.image.architecture = null;
    facts.errors = [{ check: "image", message: "the stand-in method cannot answer" }];
    for (let round = 0; round < 5; round++) {
      h.clock.advance(60_000);
      expect((await checkImage(h, token, facts.image.ref!, facts, undefined, SECOND)).status).toBe(204);
    }
    expect(failed()).toHaveLength(1);
    // While it can answer, each failed check is recorded as before.
    await w.pollOnce();
    for (let round = 0; round < 2; round++) expect((await checkImage(h, token, facts.image.ref!, facts, undefined, SECOND)).status).toBe(204);
    expect(failed()).toHaveLength(3);
  });

  test("launch failures of one offering back that offering off and no other; the other goes on being replaced", async () => {
    const w = await twoOfferings(2);
    const { h, hostId, token } = w;
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    // The second offering's launch fails on the host; the first comes up.
    for (;;) {
      const command = await w.pollOnce();
      if (command.command !== "start") break;
      if (command.runner.offering === SECOND) {
        expect((await claim(h, token, command.runner)).status).toBe(200);
        await report(h, token, command.runner.id, { type: "start_failed", reason: "the guest did not start" });
        await report(h, token, command.runner.id, { type: "cleanup", containerRemoved: true });
        continue;
      }
      expect((await claim(h, token, command.runner)).status).toBe(200);
      await report(h, token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
      h.github.goOnline(command.runner.name);
      w.up.push(command.runner);
    }
    await h.reconciler.tick();
    expect(getCapacity(h.db, hostId, SECOND)).toMatchObject({ launchFailures: 1 });
    expect(getCapacity(h.db, hostId, SECOND).nextLaunchAt).not.toBeNull();
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ launchFailures: 0, nextLaunchAt: null });
    expect((await w.capacityOf(SECOND)).hold!.reason).toContain("the guest did not start");
    // The first offering's runner ends and is replaced while the second waits out its delay.
    await w.end(w.of(LINUX_ARM64)[0]!);
    await h.reconciler.tick();
    await w.bringUp();
    expect(w.of(LINUX_ARM64)).toHaveLength(1);
    expect(w.of(SECOND)).toHaveLength(0);
  });

  test("an engine that is away holds the offering that is started with it; the one that is not goes on serving", async () => {
    const w = await twoOfferings(2);
    const { h, hostId } = w;
    const { engine } = nativeFacts();
    const away = { measuredAgoMs: 0, facts: { ...engine, osType: null, architecture: null, serverVersion: null }, errors: [{ check: "engine_architecture", message: "docker info: Cannot connect to the Docker daemon" }] };
    await w.pollOnce({ engine: away });
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    for (;;) {
      const command = await w.pollOnce({ engine: away });
      if (command.command !== "start") break;
      expect(command.runner.offering).toBe(SECOND);
      expect((await claim(h, w.token, command.runner)).status).toBe(200);
      await report(h, w.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
      h.github.goOnline(command.runner.name);
      w.up.push(command.runner);
    }
    await h.reconciler.tick();
    expect(w.of(SECOND)).toHaveLength(1);
    expect(w.slots(LINUX_ARM64)).toHaveLength(0);
    expect((await w.capacityOf(LINUX_ARM64)).hold!.reason).toContain("container engine");
    expect((await w.capacityOf(SECOND)).hold).toBeNull();
  });

  test("the host's maximum falls below what both want: the offering set last gives way first, never below one; with one slot for two, the one set first keeps it and the other says why it waits", async () => {
    const w = await twoOfferings(4);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 2);
    h.clock.advance(1000);
    await start(h, hostId, SECOND, 2);
    await h.reconciler.tick();
    await w.bringUp();
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([2, 2]);

    // The owner lowers the machine's limit to 3: the latest change gives way.
    await w.pollOnce({}, 3);
    await h.reconciler.tick();
    expect([getCapacity(h.db, hostId, LINUX_ARM64).target, getCapacity(h.db, hostId, SECOND).target]).toEqual([2, 1]);
    await w.obey(3);
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([2, 1]);

    // To 1: each is lowered to one and no further, and the one slot goes to the offering whose state was set first.
    await w.pollOnce({}, 1);
    await h.reconciler.tick();
    await w.obey(1);
    await w.obey(1);
    expect([getCapacity(h.db, hostId, LINUX_ARM64).target, getCapacity(h.db, hostId, SECOND).target]).toEqual([1, 1]);
    expect(w.slots().filter((runner) => runner.endedAt === null).length).toBeLessThanOrEqual(1);
    const waiting = await w.capacityOf(SECOND);
    expect(waiting.effective).toBe(0);
    expect(waiting.hold!.reason).toContain("allows 1 in all, and its other offerings have the rest");
  });

  test("raising one kind while another is still draining is accepted, and the host is never asked for more than its maximum: the rest start as the draining runners finish", async () => {
    const w = await twoOfferings(3);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 2);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([2, 1]);
    const containers = [...w.of(LINUX_ARM64)];
    for (const runner of containers) h.github.takeJob(runner.name);
    await h.reconciler.tick();
    // The container kind is drained with both its runners busy; the other kind is raised to the whole maximum.
    expect((await setCapacity(h, { enabled: false }, hostId, LINUX_ARM64)).status).toBe(200);
    expect((await setCapacity(h, { target: 3 }, hostId, SECOND)).status).toBe(200);
    let most = w.up.length;
    const step = async () => {
      await w.work();
      most = Math.max(most, w.up.length, w.slots().filter((runner) => runner.endedAt === null).length);
    };
    for (let round = 0; round < 6; round++) (h.clock.advance(10_000), await h.reconciler.tick(), await step());
    // Nothing more was started: the two busy containers still hold two of the three.
    expect(most).toBe(3);
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([2, 1]);
    const held = await w.capacityOf(SECOND);
    expect(held).toMatchObject({ target: 3, effective: 1, heldBack: { runners: 2, slots: 2 } });
    // The operator is told, on that kind's card, and it is not a failure.
    expect(held.hold!.reason).toBe("2 of the 3 asked for start as runners of two's other kinds finish: those that are no longer wanted still hold 2 of the 3 it allows in all. Nothing is ended for it.");
    expect(held.status).not.toBe("failing");
    expect(getCapacity(h.db, hostId, SECOND)).toMatchObject({ launchFailures: 0, holdKind: null });
    // One container finishes its job: one more of the other kind starts, and no more.
    h.github.completeJob(containers[0]!.name);
    await w.end(containers[0]!, 0);
    for (let round = 0; round < 3; round++) (h.clock.advance(10_000), await h.reconciler.tick(), await step());
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([1, 2]);
    expect((await w.capacityOf(SECOND)).heldBack).toEqual({ runners: 1, slots: 1 });
    h.github.completeJob(containers[1]!.name);
    await w.end(containers[1]!, 0);
    for (let round = 0; round < 3; round++) (h.clock.advance(10_000), await h.reconciler.tick(), await step());
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([0, 3]);
    expect(most).toBe(3);
    expect(await w.capacityOf(SECOND)).toMatchObject({ effective: 3, hold: null });
    expect((await w.capacityOf(SECOND)).heldBack).toBeUndefined();
    expect(getCapacity(h.db, hostId, SECOND)).toMatchObject({ launchFailures: 0, holdKind: null });
  });

  test("Drain on the host drains every offering; Resume on the host resumes those that were started, and never one that was not", async () => {
    const w = await twoOfferings(3);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 2);
    await h.reconciler.tick();
    await w.bringUp();
    // The second offering was never started: a host Resume must not start it.
    expect((await h.operator("PUT", `${hostPath(h, hostId)}/capacity`, { drain: true })).status).toBe(200);
    await h.reconciler.tick();
    await w.obey();
    expect(w.up).toHaveLength(0);
    expect((await h.operator("PUT", `${hostPath(h, hostId)}/capacity`, { drain: false })).status).toBe(200);
    expect([getCapacity(h.db, hostId, LINUX_ARM64).enabled, getCapacity(h.db, hostId, SECOND).enabled]).toEqual([true, false]);
    // Started, both are drained by the host's Drain and both resumed by its Resume.
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([2, 1]);
    expect((await h.operator("PUT", `${hostPath(h, hostId)}/capacity`, { drain: true })).status).toBe(200);
    await h.reconciler.tick();
    await w.obey();
    expect(w.up).toHaveLength(0);
    expect((await h.operator("PUT", `${hostPath(h, hostId)}/capacity`, { drain: false })).status).toBe(200);
    expect([getCapacity(h.db, hostId, LINUX_ARM64).enabled, getCapacity(h.db, hostId, SECOND).enabled]).toEqual([true, true]);
  });

  test("an offering the host stops reporting is emptied as a drained one is; the other is untouched, and it comes back checked afresh", async () => {
    const w = await twoOfferings(2);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    const only = [both()[0]!];
    await w.pollOnce({ offerings: only });
    await h.reconciler.tick();
    for (let round = 0; round < 6; round++) {
      const command = await w.pollOnce({ offerings: only });
      const runner = w.up.find((candidate) => candidate.id === command.runnerId);
      if (!runner) break;
      await w.end(runner, 137);
    }
    await h.reconciler.tick();
    expect(w.of(SECOND)).toHaveLength(0);
    expect(w.of(LINUX_ARM64)).toHaveLength(1);
    expect((await w.host()).offerings[1]!.withdrawnAt).not.toBeNull();
    // Reported again: asked to be checked again before anything starts for it.
    const body = { workerVersion: "0.6.0", sessionId: standInOf("mac", 0).session, maxRunners: 2, inventoryOk: true, runners: w.up.map((runner) => ({ runnerId: runner.id, container: "running" })), offerings: both() };
    expect(await h.json(h.worker("/poll", body, w.token))).toMatchObject({ command: "check", offering: SECOND });
  });

  test("a host that cannot list one kind: that kind is held and its runner kept as last known; the other kind is drained and confirmed; a list that names nothing concludes nothing", async () => {
    const w = await twoOfferings(2);
    const { h, hostId } = w;
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    const container = w.of(LINUX_ARM64)[0]!;
    const other = w.of(SECOND)[0]!;
    // What runs the second kind cannot answer: the list is whole for the container method only.
    const partial = { inventoryOk: false, unable: ["test-vm"], runners: [{ runnerId: container.id, container: "running" }] };
    await w.pollOnce(partial);
    await h.reconciler.tick();
    const held = await w.host();
    expect(held.offerings[1]!.capacity!.hold?.reason).toContain("cannot reach what runs this kind");
    expect(held.offerings[0]!.capacity!.hold).toBeNull();
    expect(getRunner(h.db, other.id)!.state).toBe("waiting");
    // The kind that was listed is drained, and its emptiness is confirmed by that same partial list.
    expect((await setCapacity(h, { enabled: false }, hostId, LINUX_ARM64)).status).toBe(200);
    await h.reconciler.tick();
    expect(await w.pollOnce(partial)).toMatchObject({ runnerId: container.id });
    await w.end(container, 137);
    await h.reconciler.tick();
    h.clock.advance(1000);
    await w.pollOnce({ inventoryOk: false, unable: ["test-vm"], runners: [] });
    await h.reconciler.tick();
    expect((await w.capacityOf(LINUX_ARM64)).status).toBe("drained");
    // The silent kind's runner was in no list all this time, and is still what it was.
    expect(getRunner(h.db, other.id)!.state).toBe("waiting");
    expect(w.slots(SECOND)).toHaveLength(1);
    // A list that is not whole and names nothing is what an older worker sends: nothing is concluded from it.
    await w.pollOnce({ inventoryOk: false, runners: [] });
    await h.reconciler.tick();
    expect(getRunner(h.db, other.id)!.state).toBe("waiting");
    // It answers again, with its runner: the hold ends and nothing was started twice.
    await w.pollOnce();
    await h.reconciler.tick();
    expect((await w.host()).offerings[1]!.capacity!.hold).toBeNull();
    expect(w.slots(SECOND).map((runner) => runner.id)).toEqual([other.id]);
  });

  test("each kind says its own last check and its own counts; a kind the host's list could not ask says so, and its count on the host is not known (issue: host card per kind)", async () => {
    const w = await twoOfferings(3);
    const { h, hostId, token } = w;
    await start(h, hostId, LINUX_ARM64, 2);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    // A later check of the second kind alone, which fails: it is that kind's, and the first kind's stays as it was.
    h.clock.advance(60_000);
    const facts = nativeFacts();
    facts.image.architecture = null;
    facts.errors = [{ check: "image", message: "the stand-in method cannot answer" }];
    expect((await checkImage(h, token, facts.image.ref!, facts, undefined, SECOND)).status).toBe(204);
    await w.pollOnce();
    await h.reconciler.tick();
    const [docker, second] = (await w.host()).offerings;
    expect(docker!.own!.check).toMatchObject({ pass: true });
    expect(second!.own!.check).toMatchObject({ pass: false, at: h.clock.now() });
    expect(second!.own!.check!.at).toBeGreaterThan(docker!.own!.check!.at);
    expect(docker!.own!.counts).toMatchObject({ records: { active: 2 }, github: { owned: 2, unrecognised: 0 }, host: { containers: 2, ok: true }, agree: true });
    expect(second!.own!.counts).toMatchObject({ records: { active: 1 }, github: { owned: 1, unrecognised: 0 }, host: { containers: 1, ok: true }, agree: true });
    expect([docker!.own!.cannotAsk, second!.own!.cannotAsk]).toEqual([false, false]);
    // The host's own counts are still the sum.
    expect((await w.host()).counts).toMatchObject({ records: { active: 3 }, host: { containers: 3 } });
    // What runs the second kind cannot answer: its count on the host is not known, and it says that it could not be asked.
    h.clock.advance(1000);
    await w.pollOnce({ inventoryOk: false, unable: ["test-vm"], runners: w.of(LINUX_ARM64).map((runner) => ({ runnerId: runner.id, container: "running" })) });
    await h.reconciler.tick();
    const [listed, silent] = (await w.host()).offerings;
    expect(listed!.own).toMatchObject({ cannotAsk: false, counts: { host: { containers: 2 }, agree: true } });
    expect(silent!.own).toMatchObject({ cannotAsk: true, counts: { records: { active: 1 }, host: null, agree: null } });
  });

  test("a host with one kind adds nothing per kind: its last check and counts are the host's, as before", async () => {
    const h = createHarness();
    await selectRepo(h);
    await pairHost(h, { standIn: standInOf("mac", 0), name: "one", deploymentLabel: "rm-one" });
    const state = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(state.hosts[0]!.offerings).toHaveLength(1);
    expect("own" in state.hosts[0]!.offerings[0]!).toBe(false);
    expect(state.hosts[0]!.lastCheck).not.toBeNull();
  });

  test("a list that answers for no kind withdraws nothing: a kind that is not said then has not been said to be gone", async () => {
    const w = await twoOfferings(2);
    const { h } = w;
    await w.pollOnce({ inventoryOk: false, runners: [], offerings: [both()[0]!] });
    await h.reconciler.tick();
    expect((await w.host()).offerings.map((offering) => offering.withdrawnAt)).toEqual([null, null]);
    // Said to be gone by a host whose list can be relied on, it is withdrawn.
    await w.pollOnce({ offerings: [both()[0]!] });
    expect((await w.host()).offerings[1]!.withdrawnAt).not.toBeNull();
  });

  test("after the host has been away, runners of both offerings are recognised and kept, and each offering is checked again before anything new starts for it", async () => {
    const w = await twoOfferings(2);
    const { h, hostId, token } = w;
    await start(h, hostId, LINUX_ARM64, 1);
    await start(h, hostId, SECOND, 1);
    await h.reconciler.tick();
    await w.bringUp();
    // The host wakes and says what it has.
    h.clock.advance(60_000);
    const answer = await reconcileMac(h, token, { maxRunners: 2, running: w.up.map((runner) => runner.id) });
    expect(answer.decisions.map((decision: any) => decision.action)).toEqual(["keep", "keep"]);
    const body = { workerVersion: "0.6.0", sessionId: standInOf("mac", 0).session, maxRunners: 2, inventoryOk: true, runners: w.up.map((runner) => ({ runnerId: runner.id, container: "running" })), offerings: both() };
    const first = await h.json(h.worker("/poll", body, token));
    expect(first).toMatchObject({ command: "check", offering: LINUX_ARM64 });
    expect((await checkImage(h, token, first.imageRef, undefined, undefined, LINUX_ARM64)).status).toBe(204);
    const second = await h.json(h.worker("/poll", body, token));
    expect(second).toMatchObject({ command: "check", offering: SECOND });
    expect((await checkImage(h, token, second.imageRef, undefined, undefined, SECOND)).status).toBe(204);
    expect(listActiveRunners(h.db).map((runner) => runner.offering).sort()).toEqual([LINUX_ARM64, SECOND].sort());
    expect((await w.capacityOf(LINUX_ARM64)).status).toBe("idle");
    expect((await w.capacityOf(SECOND)).status).toBe("idle");
  });

  test("an offering's own maximum caps that offering alone, within the host's", async () => {
    const w = await twoOfferings(4, both(1));
    const { h, hostId } = w;
    const over = await setCapacity(h, { enabled: true, target: 2 }, hostId, SECOND);
    expect([over.status, ((await over.json()) as any).error]).toEqual([409, "over_offering_maximum"]);
    await start(h, hostId, SECOND, 1);
    await start(h, hostId, LINUX_ARM64, 3);
    await h.reconciler.tick();
    await w.bringUp();
    expect([w.of(LINUX_ARM64).length, w.of(SECOND).length]).toEqual([3, 1]);
  });
});

describe("issue #59 with several repositories: targets × hosts × offerings", () => {
  /** Standing runners per target account, of one offering of the host. */
  const standingOf = (h: Harness, hostId: string, offering: string): Record<string, number> =>
    Object.fromEntries(
      h.db
        .query<{ account: string; n: number }, [string, string]>(
          `SELECT t.account_login AS account, COUNT(*) AS n FROM runners r JOIN targets t ON t.id = r.target_id
           WHERE r.ended_at IS NULL AND r.state <> 'busy' AND r.retire_requested_at IS NULL AND r.host_id = ?1 AND r.offering = ?2 GROUP BY t.account_login ORDER BY t.account_login`
        )
        .all(hostId, offering)
        .map((row) => [row.account, row.n])
    );

  test("each offering of a host is its own pool: the standing minimum is kept per target in each, and a job that names one offering's labels moves a slot in that offering alone", async () => {
    const { h } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ALICE, repoId: 31 }])).status).toBe(200);
    const w = await twoOfferings(6, both(), h);
    const { hostId } = w;
    await w.pollOnce({}, 6);
    // Three targets, each with the standing minimum of one: three slots in each offering hold one runner of each.
    await start(h, hostId, LINUX_ARM64, 3);
    await start(h, hostId, SECOND, 3);
    await h.reconciler.tick();
    await w.pass(60_000, 6);
    expect(standingOf(h, hostId, LINUX_ARM64)).toEqual({ acme: 1, alice: 1, octo: 1 });
    expect(standingOf(h, hostId, SECOND)).toEqual({ acme: 1, alice: 1, octo: 1 });
    expect(w.slots()).toHaveLength(6);
    for (const runner of w.up) expect(runner.labels).toEqual(runner.offering === SECOND ? SECOND_LABELS : DOCKER_LABELS);

    // The second offering is lowered to two: one target's standing runner there gives way; the first offering is untouched.
    const dockerBefore = w.of(LINUX_ARM64).map((runner) => runner.id).sort();
    expect((await setCapacity(h, { target: 2 }, hostId, SECOND)).status).toBe(200);
    await h.reconciler.tick();
    await w.pass(60_000, 6);
    const two = standingOf(h, hostId, SECOND);
    expect(Object.values(two).reduce((sum, n) => sum + n, 0)).toBe(2);
    const without = ["acme", "alice", "octo"].find((account) => !(account in two))!;
    expect(w.of(LINUX_ARM64).map((runner) => runner.id).sort()).toEqual(dockerBefore);

    // Jobs of the target left out wait, naming the second offering's own labels: a slot of that offering moves to it.
    const repoOf: Record<string, string> = { acme: "acme/api", alice: "alice/dotfiles", octo: "octo/private-repo" };
    for (let n = 0; n < 2; n++) h.github.queueJob(["self-hosted", "linux", "ARM64", "test-vm"], { repoFullName: repoOf[without]! });
    await w.pass(5 * 60_000, 6);
    expect(standingOf(h, hostId, SECOND)[without] ?? 0).toBeGreaterThanOrEqual(1);
    expect(w.slots(SECOND).filter((runner) => runner.endedAt === null).length).toBeLessThanOrEqual(2);
    // The first offering's runners cannot take those jobs, and none of its slots moved for them.
    expect(w.of(LINUX_ARM64).map((runner) => runner.id).sort()).toEqual(dockerBefore);
    expect(standingOf(h, hostId, LINUX_ARM64)).toEqual({ acme: 1, alice: 1, octo: 1 });
  });
});

describe("issue #59: labels of two offerings on one host", () => {
  test("no two offerings this release can launch have label sets GitHub could confuse", () => {
    expect(confusable([LINUX_ARM64, "linux/x64/docker-container", SECOND])).toEqual([]);
    // One whose three labels are another's, in another letter case, is refused where it is made known.
    expect(() => registerOfferingForTest({ key: "linux/arm64/test-twin", os: "linux", arch: "arm64", method: "test-twin", labels: ["Linux", "arm64", "TEST-VM"], platform: "linux/arm64" })).toThrow(/cannot be told from/);
  });

  test("“this host only” names the kind as well once the host has more than one", () => {
    expect(hostOnlyLabels(LINUX_ARM64, "rm-two", [LINUX_ARM64])).toEqual(["self-hosted", "rm-two"]);
    expect(hostOnlyLabels(LINUX_ARM64, "rm-two", [LINUX_ARM64, SECOND])).toEqual(DOCKER_LABELS);
    expect(hostOnlyLabels(SECOND, "rm-two", [LINUX_ARM64, SECOND])).toEqual(SECOND_LABELS);
    // An offering this release cannot start is not a second kind of runner.
    expect(hostOnlyLabels(LINUX_ARM64, "rm-two", [LINUX_ARM64, "linux/arm64/unknown-method"])).toEqual(["self-hosted", "rm-two"]);
  });
});
