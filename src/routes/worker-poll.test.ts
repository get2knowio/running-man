import { describe, expect, test } from "bun:test";
import { launch, pollMac, ready, report, SESSION, setCapacity, startAndDeliver, view, soleHost } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { listCapacityEvents } from "../db/capacity";
import { setReconcileState } from "../db/hosts";
import { until } from "../../worker/testing";

const engine = (change: object = {}) => ({ measuredAgoMs: 1000, facts: { ...nativeFacts().engine, ...change }, errors: [] });

describe("poll reports", () => {
  test("stores the limit, inventory and engine, and records a changed limit", async () => {
    const { h, token, hostId } = await ready();
    await pollMac(h, token, 3, ["rnr_x"], { engine: engine() });
    expect(soleHost(h.db)).toMatchObject({
      maxRunners: 3,
      inventory: { ok: true, runners: [{ runnerId: "rnr_x", container: "running" }] },
      engineReportedAt: h.clock.time - 1000,
    });
    await pollMac(h, token, 3);
    // One from the handshake at pairing, and one for the change.
    expect(listCapacityEvents(h.db, hostId).filter((e) => e.type === "limit_reported").map((e) => e.detail.to)).toEqual([1, 3]);
  });

  test("publishes only when something changed", async () => {
    const { h, token } = await ready();
    let published = 0;
    await pollMac(h, token, 2, [], { engine: engine() });
    h.core.bus.subscribe(() => published++);
    await pollMac(h, token, 2, [], { engine: engine() });
    expect(published).toBe(0);
    await pollMac(h, token, 2, [], { engine: engine({ architecture: "x86_64" }) });
    expect(published).toBeGreaterThan(0);
  });

  test("stores what each runner is given and shows it; a worker that does not say shows as not reported", async () => {
    const { h, token } = await ready();
    const perRunner = { cpus: 4, memoryBytes: 8 * 1024 ** 3, pidsLimit: 4096, hardened: true };
    // A worker before 0.5.1: an engine report with nothing about limits.
    await pollMac(h, token, 2, [], { engine: engine() });
    expect((await view(h)).host!.perRunner).toBeNull();
    let published = 0;
    h.core.bus.subscribe(() => published++);
    await pollMac(h, token, 2, [], { engine: { ...engine(), perRunner } });
    expect((await view(h)).host!.perRunner).toEqual(perRunner);
    // The dashboard is told, and nothing is decided from it: it changes no capacity.
    expect(published).toBeGreaterThan(0);
    expect((await view(h)).capacity).toMatchObject({ localMax: 2 });
    // A poll between engine reports says nothing new and takes nothing away.
    await pollMac(h, token, 2);
    expect((await view(h)).host!.perRunner).toEqual(perRunner);
    await pollMac(h, token, 2, [], { engine: { ...engine(), perRunner: { ...perRunner, hardened: false } } });
    expect((await view(h)).host!.perRunner).toEqual({ ...perRunner, hardened: false });
    // Whether runners are given CPU hints is kept as the worker said it, and its changing is a change like any other.
    for (const cpuHints of [true, false]) {
      await pollMac(h, token, 2, [], { engine: { ...engine(), perRunner: { ...perRunner, cpuHints } } });
      expect((await view(h)).host!.perRunner).toEqual({ ...perRunner, cpuHints });
    }
    // A worker from before there were hints says nothing of them, and nothing is put in their place.
    await pollMac(h, token, 2, [], { engine: { ...engine(), perRunner } });
    expect((await view(h)).host!.perRunner).toEqual(perRunner);
    // Garbled, or gone back to an older worker: not reported, and the engine report itself still counts.
    await pollMac(h, token, 2, [], { engine: { ...engine(), perRunner: { cpus: "all" } } });
    expect((await view(h)).host).toMatchObject({ perRunner: null, engine: { available: true } });
  });

  test("still accepts a 002 worker, taking its limit as one", async () => {
    const { h, token } = await ready();
    await pollMac(h, token, 3);
    expect(await h.json(h.worker("/poll", { workerVersion: "0.2.0" }, token))).toEqual({ command: "none" });
    expect(soleHost(h.db)).toMatchObject({ maxRunners: null, inventory: { ok: false, runners: [] } });
  });

  test("reads an invalid limit as one and says so", async () => {
    const { h, token } = await ready();
    await pollMac(h, token, 99);
    expect(soleHost(h.db)!.maxRunners).toBeNull();
    expect(h.logs.join("\n")).toContain("invalid_local_maximum");
  });

  test("keeps the 16 KiB limit, and accepts the largest inventory within it", async () => {
    const { h, token } = await ready();
    const ids = Array.from({ length: 32 }, (_, i) => `rnr_${String(i).padStart(22, "0")}`);
    expect(await pollMac(h, token, 8, ids, { engine: engine() })).toEqual({ command: "none" });
    expect((await h.worker("/poll", { pad: "x".repeat(20_000) }, token)).status).toBe(413);
  });

  test("validates the new report types", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await report(h, token, runner.id, { type: "declined", reason: "tired" })).status).toBe(400);
    expect((await report(h, token, runner.id, { type: "retire_declined", reason: "no" })).status).toBe(400);
    expect((await report(h, token, runner.id, { type: "retire_declined", reason: "cannot_tell" })).status).toBe(204);
  });

  test("a poll that is held when a reconciliation becomes due answers resync and nothing else", async () => {
    const { h, token } = await ready({ pollHoldMs: 1000 });
    const runner = await launch(h, token);
    const held = h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: SESSION, maxRunners: 1, inventoryOk: true, runners: [{ runnerId: runner.id, container: "running" }] }, token));
    // Until it is being held.
    await until(() => soleHost(h.db)!.inventory?.runners[0]?.runnerId === runner.id);
    setReconcileState(h.db, soleHost(h.db)!.id, "required");
    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
    expect(await held).toEqual({ command: "resync" });
  });

  test("a worker older than 0.4.0 is told to stop and clean up, and never given anything to start", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    const poll = (running: string[]) =>
      h.json(
        h.worker("/poll", { workerVersion: "0.3.0", maxRunners: 2, inventoryOk: true, runners: running.map((runnerId) => ({ runnerId, container: "running" })) }, token)
      );
    await poll([runner.id]);
    await setCapacity(h, { enabled: true, target: 2 });
    for (let i = 0; i < 5; i++) {
      h.clock.advance(30_000);
      await h.reconciler.tick();
      expect(await poll([runner.id])).toEqual({ command: "none" });
    }
    expect(h.github.jitCalls).toHaveLength(1);
    expect((await view(h)).capacity).toMatchObject({ status: "needs_action", sentence: expect.stringContaining("must be updated") });

    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    expect(await poll([runner.id])).toEqual({ command: "retire", runnerId: runner.id });
    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
    expect(await poll([runner.id])).toEqual({ command: "stop", runnerId: runner.id });
    await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: false });
    await h.operator("POST", `/api/runners/${runner.id}/cleanup`, {});
    expect(await poll([])).toEqual({ command: "cleanup", runnerId: runner.id });
  });
});
