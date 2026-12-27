import { describe, expect, test } from "bun:test";
import { bringUp, claim, createHarness, enable, pollMac, ready, record, report, setCapacity, view, type Harness, LINUX_ARM64 } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { getCapacity, listCapacityEvents } from "../db/capacity";
import { listActiveRunners, listHostRunners } from "../db/runners";

/** A finished job: the runner takes it, exits, and its container is confirmed gone. */
async function finishJob(h: Harness, token: string, runner: { id: string; name: string }) {
  h.github.takeJob(runner.name);
  h.github.completeJob(runner.name);
  await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
  await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
  await h.reconciler.tick();
}

describe("filling and replacing", () => {
  test("the first enable launches exactly one runner at capacity 1", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toMatchObject([{ startCause: "fill", createdBy: "capacity" }]);
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("replaces a finished runner with a new one", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const [first] = await bringUp(h, token);
    await finishJob(h, token, first!);
    const [next] = listActiveRunners(h.db);
    expect(next).toMatchObject({ startCause: "replacement", state: "requested" });
    expect(next!.name).not.toBe(first!.name);
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
  });

  test("replaces a runner the operator stopped", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [first] = await bringUp(h, token);
    await h.operator("POST", `/api/runners/${first!.id}/stop`, {});
    await report(h, token, first!.id, { type: "container_exited", exitCode: 137 });
    await report(h, token, first!.id, { type: "cleanup", containerRemoved: true });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toMatchObject([{ startCause: "replacement" }]);
    expect(getCapacity(h.db, (await view(h)).host!.id, LINUX_ARM64).launchFailures).toBe(0);
  });

  test("holds the slot of a runner whose container is unconfirmed, and says why", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [first] = await bringUp(h, token);
    h.github.takeJob(first!.name);
    await report(h, token, first!.id, { type: "container_exited", exitCode: 0 });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(0);
    expect((await view(h)).capacity!.hold!.reason).toContain(first!.name);
  });

  test("asks the host about a container whose cleanup was never reported, and leaves a failed one to the operator", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [first] = await bringUp(h, token);
    h.github.takeJob(first!.name);
    // The worker was killed between its two reports.
    await report(h, token, first!.id, { type: "container_exited", exitCode: 0 });
    await h.reconciler.tick();
    expect(await pollMac(h, token)).toEqual({ command: "none" });
    h.clock.advance(60_000);
    await h.reconciler.tick();
    expect(await pollMac(h, token)).toEqual({ command: "cleanup", runnerId: first!.id });
    await report(h, token, first!.id, { type: "cleanup", containerRemoved: false, detail: "stuck" });
    h.clock.advance(60_000);
    await pollMac(h, token);
    await h.reconciler.tick();
    expect(await pollMac(h, token)).toEqual({ command: "none" });
    await report(h, token, first!.id, { type: "cleanup", containerRemoved: true });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toMatchObject([{ startCause: "replacement" }]);
  });

  test.each([
    ["the host is out of contact", (h: Harness) => h.clock.advance(61_000), "back in contact"],
    [
      "GitHub access is missing",
      (h: Harness) => {
        h.clock.advance(61_000);
        h.github.access = { ok: false, missing: ["x"] };
      },
      "GitHub connection",
    ],
    [
      "the repository is no longer private",
      (h: Harness) => {
        h.clock.advance(61_000);
        h.github.repos[0]!.private = false;
      },
      "GitHub connection",
    ],
  ])("launches nothing while %s", async (name, change, words) => {
    const { h, token } = await ready();
    await pollMac(h, token);
    change(h);
    // All but the offline case are about a Mac that is still polling.
    if (name !== "the host is out of contact") await pollMac(h, token);
    await setCapacity(h, { enabled: true });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(0);
    expect((await view(h)).capacity!.hold!.reason).toContain(words);
  });

  test("launches nothing on an old answer about the repository when GitHub cannot be asked again", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [first] = await bringUp(h, token);
    // No pass runs in all this time, so nothing asks about the repository.
    h.clock.advance(3 * 3600_000);
    h.github.repos[0]!.private = false;
    h.github.failing.add("getRepo");
    await report(h, token, first!.id, { type: "container_exited", exitCode: 137 });
    await report(h, token, first!.id, { type: "cleanup", containerRemoved: true });
    await pollMac(h, token);
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(0);
    const snapshot = await view(h);
    expect(snapshot.github.accessOk).toBeNull();
    expect(snapshot.capacity!.hold!.reason).toContain("GitHub connection");

    h.github.repos[0]!.private = true;
    h.github.failing.clear();
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(1);
  });

  test("a short GitHub failure does not hold launches", async () => {
    const { h, token } = await ready();
    await pollMac(h, token);
    h.clock.advance(61_000);
    await pollMac(h, token);
    h.github.failing.add("getRepo");
    await setCapacity(h, { enabled: true });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(1);
  });

  test("launches nothing while the host's engine is unavailable", async () => {
    const { h, token } = await ready();
    const engine = { measuredAgoMs: 0, facts: { ...nativeFacts().engine, architecture: null }, errors: [] };
    await pollMac(h, token, 1, [], { engine });
    await setCapacity(h, { enabled: true });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(0);
    const snapshot = await view(h);
    expect(snapshot.capacity!.hold!.reason).toContain("engine_unavailable");
    expect(snapshot.host!.engine.available).toBe(false);
    await pollMac(h, token, 1, [], { engine: { ...engine, facts: nativeFacts().engine } });
    await h.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(1);
  });

  test("backs off after launch failures, up to five minutes, until a runner comes up", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      const command = await pollMac(h, token);
      await claim(h, token, command.runner, nativeFacts("another-image"));
      await h.reconciler.tick();
      expect(listActiveRunners(h.db)).toHaveLength(0);
      const { nextLaunchAt, lastFailureReason } = getCapacity(h.db, hostId, LINUX_ARM64);
      expect(lastFailureReason).toStartWith("check_incomplete");
      delays.push(nextLaunchAt! - h.clock.time);
      expect((await view(h)).capacity!.status).toBe("failing");
      // The host goes on polling while the pool waits.
      while (nextLaunchAt! - h.clock.time > 30_000) {
        h.clock.advance(30_000);
        await pollMac(h, token, 1);
      }
      h.clock.advance(nextLaunchAt! - h.clock.time);
      await pollMac(h, token, 1);
      await h.reconciler.tick();
    }
    expect(delays).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]);
    expect(h.github.jitCalls).toHaveLength(0);

    await bringUp(h, token);
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ launchFailures: 0, nextLaunchAt: null });
    expect(listCapacityEvents(h.db, hostId).at(-1)!.type).toBe("launch_recovered");
  });

  test.each([
    ["finished", 0],
    ["was killed", 137],
  ])("a job that came and %s between two ticks is not a runner that failed to start", async (_name, exitCode) => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const refused = await pollMac(h, token);
    await claim(h, token, refused.runner, nativeFacts("another-image"));
    expect(getCapacity(h.db, hostId, LINUX_ARM64).launchFailures).toBe(1);
    h.clock.advance(10_000);
    await pollMac(h, token);
    await h.reconciler.tick();
    const { runner } = await pollMac(h, token);
    await claim(h, token, runner);
    await report(h, token, runner.id, { type: "container_started", containerId: "x" });
    h.github.takeJob(runner.name);
    if (exitCode === 0) h.github.completeJob(runner.name);
    await report(h, token, runner.id, { type: "container_exited", exitCode });
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ launchFailures: 0, nextLaunchAt: null });
  });

  test("the back-off survives a restart, and only a real change clears it", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const command = await pollMac(h, token);
    await claim(h, token, command.runner, nativeFacts("another-image"));

    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await restarted.reconciler.tick();
    expect(listActiveRunners(h.db)).toHaveLength(0);
    await setCapacity(restarted, { enabled: true });
    await restarted.reconciler.tick();
    expect(getCapacity(h.db, hostId, LINUX_ARM64).launchFailures).toBe(1);
    await pollMac(restarted, token, 2);
    await setCapacity(restarted, { target: 2 });
    await restarted.reconciler.tick();
    expect(getCapacity(h.db, hostId, LINUX_ARM64).launchFailures).toBe(0);
    expect(listActiveRunners(h.db)).toHaveLength(2);
  });

  test("a restarted server starts no extra runner", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token, 2);
    await bringUp(h, token, 2);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await restarted.reconciler.tick();
    await restarted.reconciler.tick();
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
  });

  test("passes that overlap launch no more than one would", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token, 3);
    await Promise.all([h.reconciler.tick(), h.reconciler.tick(), h.reconciler.tick()]);
    expect(listHostRunners(h.db, hostId)).toHaveLength(3);
  });

  test("lists the repository's runners once per pass, and asks GitHub nothing when idle", async () => {
    const { h, token } = await ready();
    // Reconciling at pairing asked once; an idle pass asks nothing.
    const reconciled = h.github.listCalls;
    await h.reconciler.tick();
    expect(h.github.listCalls).toBe(reconciled);
    await enable(h, token, 3);
    await bringUp(h, token, 3);
    const before = h.github.listCalls;
    await h.reconciler.tick();
    expect(h.github.listCalls - before).toBe(1);
  });
});

describe("the host's limit", () => {
  test("a declined start fails as local_limit, makes no GitHub call and counts as a failure", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const { runner } = await pollMac(h, token);
    await report(h, token, runner.id, { type: "declined", reason: "local_limit" });
    const after = await record(h, runner.id);
    expect(after.runner).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect(after.runner.stateReason).toStartWith("local_limit");
    expect(after.events.map((e: any) => e.type)).toContain("declined");
    expect(h.github.jitCalls).toHaveLength(0);
    expect(h.github.deleteCalls).toHaveLength(0);
    expect(getCapacity(h.db, hostId, LINUX_ARM64).launchFailures).toBe(1);
  });

  test("a start declined for the Mac's per-runner limits says why, makes no GitHub call, and is held after ten in a row", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const why = "Each runner is given 12 CPUs, but the container engine has 8.";
    const { runner } = await pollMac(h, token);
    await report(h, token, runner.id, { type: "declined", reason: "local_limit", detail: why });
    const after = await record(h, runner.id);
    expect(after.runner).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect(after.runner.stateReason).toBe(`runner_limits: The host declined: ${why}`);
    expect(after.runner.whatToDo).toContain("running-man-worker resources");
    // Each attempt waits longer than the last, and after ten the pool stops trying by itself.
    for (let failures = 2; failures <= 10; failures++) {
      expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ launchFailures: failures - 1, holdKind: null });
      h.clock.advance(5 * 60 * 1000);
      const next = await pollMac(h, token);
      await report(h, token, next.runner.id, { type: "declined", reason: "local_limit", detail: why });
    }
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ launchFailures: 10, holdKind: "too_many_failures" });
    h.clock.advance(60 * 60 * 1000);
    await h.reconciler.tick();
    expect(h.db.query("SELECT count(*) AS n FROM runners").get()).toEqual({ n: 10 });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(h.github.deleteCalls).toHaveLength(0);
  });

  test("a lower limit lowers the saved target at once, and a higher one never raises it", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token, 3);
    await pollMac(h, token, 2);
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ target: 2, updatedBy: "host-limit" });
    await h.reconciler.tick();
    expect(listCapacityEvents(h.db, hostId).map((e) => e.type)).toContain("limit_lowered_target");
    await pollMac(h, token, 8);
    await h.reconciler.tick();
    expect(getCapacity(h.db, hostId, LINUX_ARM64).target).toBe(2);
  });
});
