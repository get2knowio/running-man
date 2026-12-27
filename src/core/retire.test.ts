import { describe, expect, test } from "bun:test";
import { bringUp, claim, enable, pollMac, ready, record, report, setCapacity, type Harness, LINUX_ARM64 } from "../../tests/support";
import { getCapacity } from "../db/capacity";
import { listActiveRunners, listHostRunners } from "../db/runners";
import { setDesired } from "./capacity";

const state = async (h: Harness, id: string) => (await record(h, id)).runner;
const eventTypes = async (h: Harness, id: string) => (await record(h, id)).events.map((e: any) => e.type);

async function idle(target = 1) {
  const context = await ready();
  await enable(context.h, context.token, target);
  const up = await bringUp(context.h, context.token, target);
  return { ...context, up, runner: up[0]! };
}

async function drain(h: Harness) {
  expect((await setCapacity(h, { enabled: false })).status).toBe(200);
  await h.reconciler.tick();
}

describe("retirement", () => {
  test("cancels a runner that has no registration, with no GitHub call", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    await drain(h);
    const [runner] = listHostRunners(h.db, hostId);
    expect(runner).toMatchObject({ state: "finished", containerRemoved: true, registrationRetired: true, retireReason: "drain" });
    expect(runner!.stateReason).toStartWith("retired_before_start");
    expect(h.github.deleteCalls).toHaveLength(0);
    expect(getCapacity(h.db, hostId, LINUX_ARM64).launchFailures).toBe(0);
  });

  test("withdraws the registration first, then asks the host, then records how it ended", async () => {
    const { h, token, runner } = await idle();
    await drain(h);
    expect(await state(h, runner.id)).toMatchObject({ state: "waiting", retireReason: "drain", registrationRetired: true, display: "draining" });
    expect(h.github.runners.size).toBe(0);
    expect(await pollMac(h, token, 1, [runner.id])).toEqual({ command: "retire", runnerId: runner.id });
    await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
    const after = await state(h, runner.id);
    expect(after).toMatchObject({ state: "finished", outcome: "retired", containerRemoved: true });
    expect(after.stateReason).toStartWith("retired_before_job");
    for (const type of ["retire_requested", "cleanup_registration", "retired"]) expect(await eventTypes(h, runner.id)).toContain(type);
  });

  test("a job that arrives just before the delete is honoured", async () => {
    const { h, runner, hostId } = await idle();
    h.github.beforeRetire = () => h.github.takeJob(runner.name);
    await drain(h);
    expect(await state(h, runner.id)).toMatchObject({ state: "busy", retireRequestedAt: null, registrationRetired: null });
    expect(await eventTypes(h, runner.id)).toContain("retire_yielded_to_job");
    expect(h.github.runners.size).toBe(1);
    expect(getCapacity(h.db, hostId, LINUX_ARM64).drainedConfirmedAt).toBeNull();
  });

  test.each(["job_running", "cannot_tell"] as const)("the host can refuse (%s), and the container stays", async (reason) => {
    const { h, token, runner } = await idle();
    await drain(h);
    await report(h, token, runner.id, { type: "retire_declined", reason });
    expect(await state(h, runner.id)).toMatchObject({ state: "busy", retireRequestedAt: null });
    await h.reconciler.tick();
    // Not asked again while it counts as busy.
    h.clock.advance(10_000);
    expect(await pollMac(h, token, 1, [runner.id])).toEqual({ command: "none" });
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
  });

  test("a runner the host kept ends once the host no longer lists its container", async () => {
    const { h, token, runner } = await idle();
    await drain(h);
    await report(h, token, runner.id, { type: "retire_declined", reason: "job_running" });
    h.clock.advance(1000);
    await pollMac(h, token, 1, [runner.id]);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("busy");

    // Not being able to list, or still winding the launch down, is not the container being gone.
    for (const extra of [{ inventoryOk: false }, { runners: [{ runnerId: runner.id, container: "absent" }] }]) {
      h.clock.advance(1000);
      await pollMac(h, token, 1, [], extra);
      await h.reconciler.tick();
      expect((await state(h, runner.id)).state).toBe("busy");
    }

    // The host was restarted: the container went, and nobody was left to report it.
    h.clock.advance(1000);
    await pollMac(h, token, 1, []);
    await h.reconciler.tick();
    const after = await state(h, runner.id);
    expect(after.state).toBe("failed");
    expect(after.stateReason).toStartWith("container_lost");
    expect(await pollMac(h, token, 1, [])).toEqual({ command: "cleanup", runnerId: runner.id });
  });

  test("a resume while runners are being withdrawn keeps the ones not reached yet", async () => {
    const { h, up, hostId } = await idle(3);
    h.github.beforeRetire = () => {
      h.github.beforeRetire = null;
      setDesired(h.core, "alice", hostId, LINUX_ARM64, { enabled: true });
    };
    await drain(h);
    await h.reconciler.tick();
    const states = await Promise.all(up.map((r) => state(h, r.id)));
    expect(states.map((r) => r.retireRequestedAt !== null)).toEqual([false, false, true]);
    expect(getCapacity(h.db, hostId, LINUX_ARM64).enabled).toBe(true);
  });

  test("removes nothing while GitHub cannot say, and tries again", async () => {
    const { h, token, runner } = await idle();
    h.github.failing.add("retireIdleRunner");
    await drain(h);
    expect(await state(h, runner.id)).toMatchObject({ state: "waiting", registrationRetired: null });
    expect(await pollMac(h, token, 1, [runner.id])).toEqual({ command: "none" });
    h.github.failing.clear();
    await h.reconciler.tick();
    expect((await state(h, runner.id)).registrationRetired).toBe(true);
  });

  test("resumes after a restart without creating a replacement for what is being retired", async () => {
    const { h, hostId } = await idle(2);
    await drain(h);
    await h.reconciler.tick();
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
  });

  test("a runner withdrawn while GitHub answers its claim is never started", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const { runner } = await pollMac(h, token);
    const original = h.github.generateJitConfig.bind(h.github);
    h.github.generateJitConfig = async (...args) => {
      const result = await original(...args);
      await setCapacity(h, { enabled: false });
      await h.reconciler.tick();
      return result;
    };
    const res = await claim(h, token, runner);
    expect(res.status).toBe(410);
    expect(await res.text()).not.toContain("fake-jit-config");
    await h.reconciler.tick();
    expect(await state(h, runner.id)).toMatchObject({ state: "finished", registrationRetired: true, containerRemoved: true });
    expect(h.github.runners.size).toBe(0);
  });

  test("a lower capacity retires only the excess, newest first, and never a busy runner", async () => {
    const { h, token, up, hostId } = await idle(3);
    h.github.takeJob(up[2]!.name);
    await h.reconciler.tick();
    await setCapacity(h, { target: 1 });
    await h.reconciler.tick();
    const states = await Promise.all(up.map((r) => state(h, r.id)));
    expect(states.map((r) => [r.state, r.retireReason])).toEqual([
      ["waiting", "capacity_reduced"],
      ["waiting", "capacity_reduced"],
      ["busy", null],
    ]);
    expect(listActiveRunners(h.db)).toHaveLength(3);
    await h.reconciler.tick();
    expect(listHostRunners(h.db, hostId)).toHaveLength(3);
    await pollMac(h, token, 3);
  });

  test("with every runner busy a reduction retires none, and replaces none until under the target", async () => {
    const { h, token, up, hostId } = await idle(2);
    for (const runner of up) h.github.takeJob(runner.name);
    await h.reconciler.tick();
    await setCapacity(h, { target: 1 });
    await h.reconciler.tick();
    const finish = async (runner: { id: string; name: string }) => {
      h.github.completeJob(runner.name);
      await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
      await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
      await h.reconciler.tick();
    };
    await finish(up[0]!);
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
    await finish(up[1]!);
    expect(listActiveRunners(h.db)).toMatchObject([{ startCause: "replacement" }]);
  });

  test("a lowered limit retires for that reason", async () => {
    const { h, token, up } = await idle(2);
    await pollMac(h, token, 1, up.map((r) => r.id));
    await h.reconciler.tick();
    expect(getCapacity(h.db, (await state(h, up[0]!.id)).hostId, LINUX_ARM64).target).toBe(1);
    expect((await state(h, up[1]!.id)).retireReason).toBe("local_limit");
    expect((await state(h, up[0]!.id)).retireReason).toBeNull();
  });
});
