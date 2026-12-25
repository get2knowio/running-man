import { describe, expect, test } from "bun:test";
import { pollMac, ready, report, startAndDeliver } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { listCapacityEvents } from "../db/capacity";
import { getPairedHost } from "../db/hosts";

const engine = (change: object = {}) => ({ measuredAgoMs: 1000, facts: { ...nativeFacts().engine, ...change }, errors: [] });

describe("poll reports", () => {
  test("stores the limit, inventory and engine, and records a changed limit", async () => {
    const { h, token, hostId } = await ready();
    await pollMac(h, token, 3, ["rnr_x"], { engine: engine() });
    expect(getPairedHost(h.db)).toMatchObject({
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

  test("still accepts a 002 worker, taking its limit as one", async () => {
    const { h, token } = await ready();
    await pollMac(h, token, 3);
    expect(await h.json(h.worker("/poll", { workerVersion: "0.2.0" }, token))).toEqual({ command: "none" });
    expect(getPairedHost(h.db)).toMatchObject({ maxRunners: null, inventory: { ok: false, runners: [] } });
  });

  test("reads an invalid limit as one and says so", async () => {
    const { h, token } = await ready();
    await pollMac(h, token, 99);
    expect(getPairedHost(h.db)!.maxRunners).toBeNull();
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
});
