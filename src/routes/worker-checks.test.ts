import { describe, expect, test } from "bun:test";
import { checkImage, claim, enable, pollMac, ready, reconcileMac, startAndDeliver, view } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { listHostEvents } from "../db/host-events";
import { getCapacity } from "../db/capacity";
import { getPairedHost } from "../db/hosts";
import { getSettings } from "../db/settings";

const imageRef = (db: Parameters<typeof getSettings>[0]) => getSettings(db).runnerImage;

describe("checks", () => {
  test("a failing check holds the pool with no launch attempt, and a passing one releases it", async () => {
    const { h, token, hostId } = await ready();
    const amd64 = nativeFacts(imageRef(h.db));
    amd64.image.architecture = "amd64";
    expect((await checkImage(h, token, imageRef(h.db), amd64)).status).toBe(204);
    await enable(h, token);
    await h.reconciler.tick();
    expect((await view(h)).capacity).toMatchObject({ status: "needs_action", occupied: 0, hold: { code: "image_not_arm64" } });
    expect((await view(h)).host!.lastCheck).toMatchObject({ pass: false });
    expect(h.github.jitCalls).toHaveLength(0);

    const fixed = nativeFacts(imageRef(h.db));
    fixed.image.id = "sha256:" + "e".repeat(64);
    expect((await checkImage(h, token, imageRef(h.db), fixed)).status).toBe(204);
    await h.reconciler.tick();
    expect((await view(h)).capacity).toMatchObject({ hold: null, occupied: 1 });
    expect(listHostEvents(h.db, hostId).map((e) => e.type)).toEqual(
      expect.arrayContaining(["check_failed", "image_changed", "check_passed"])
    );
  });

  test("a check that could not be completed once leaves nothing behind when the next one passes", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    await reconcileMac(h, token);
    const ref = imageRef(h.db);
    const unread = nativeFacts(ref);
    unread.runnerBinary = { path: null, containerUnameM: null, elfMachine: null };
    await checkImage(h, token, ref, unread);
    expect(getCapacity(h.db, hostId)).toMatchObject({ launchFailures: 1, holdKind: null });
    h.clock.advance(30_000);
    await checkImage(h, token, ref);
    expect(getCapacity(h.db, hostId)).toMatchObject({ launchFailures: 0, sameCodeFailures: 0, holdKind: null });
    await h.reconciler.tick();
    expect((await view(h)).capacity).toMatchObject({ hold: null, occupied: 1 });
  });

  test("an engine that is away is asked about every 30 s and never counted", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    await reconcileMac(h, token);
    const ref = imageRef(h.db);
    const away = nativeFacts(ref);
    away.engine = { ...away.engine, osType: null, architecture: null };
    for (let i = 0; i < 12; i++) {
      await checkImage(h, token, ref, away);
      expect(getPairedHost(h.db)!.checkRequestedAt! - h.clock.now()).toBe(30_000);
    }
    expect(getCapacity(h.db, hostId)).toMatchObject({ launchFailures: 0, holdKind: null });
  });

  test("a check that can never be completed ends in a hold, after waits that grow", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    await reconcileMac(h, token);
    const ref = imageRef(h.db);
    // An image without the runner program where it should be.
    const facts = nativeFacts(ref);
    facts.runnerBinary = { path: null, containerUnameM: "aarch64", elfMachine: null };
    const waits: number[] = [];
    for (let i = 0; i < 10; i++) {
      expect((await view(h)).capacity!.status).not.toBe("needs_action");
      await checkImage(h, token, ref, facts);
      const next = getPairedHost(h.db)!.checkRequestedAt;
      if (next !== null) waits.push(next - h.clock.now());
    }
    expect(waits).toHaveLength(9);
    expect(waits[0]).toBe(30_000);
    expect(waits.at(-1)).toBe(5 * 60_000);
    expect((await view(h)).capacity).toMatchObject({ status: "needs_action", hold: { kind: "too_many_failures", code: "check_incomplete" } });

    // Retry now asks once more, and a failure puts the hold back.
    expect((await h.operator("POST", "/api/capacity/retry", {})).status).toBe(200);
    expect(getPairedHost(h.db)!.checkRequestedAt).not.toBeNull();
    await checkImage(h, token, ref, facts);
    expect((await view(h)).capacity!.hold).toMatchObject({ kind: "too_many_failures" });
    expect(getPairedHost(h.db)!.checkRequestedAt).toBeNull();
  });

  test("a check of another image is not believed, and the right one is asked for", async () => {
    const { h, token } = await ready();
    await reconcileMac(h, token);
    expect((await checkImage(h, token, "somewhere/else:1")).status).toBe(204);
    expect((await h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: "test-worker-session-0001" }, token))).command).toBe("check");
  });

  test("is asked for again after each reconciliation, and nothing starts until it passes", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    h.clock.advance(1);
    await reconcileMac(h, token);
    expect(getPairedHost(h.db)!.checkRequestedAt).not.toBeNull();
    const poll = () => h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: "test-worker-session-0001", maxRunners: 1, inventoryOk: true, runners: [] }, token));
    expect((await poll()).command).toBe("check");
    expect((await poll()).command).toBe("none");
    expect((await pollMac(h, token)).command).not.toBe("check");
  });

  test("rejects a body that is not a check", async () => {
    const { h, token } = await ready();
    expect((await h.worker("/checks", { imageRef: "x" }, token)).status).toBe(400);
    expect((await h.worker("/checks", {}, "nope")).status).toBe(401);
  });

  test("a passing check never stands in for a launch's own facts", async () => {
    const { h, token } = await ready();
    expect((await checkImage(h, token, imageRef(h.db))).status).toBe(204);
    const runner = await startAndDeliver(h, token);
    const amd64 = nativeFacts(runner.imageRef);
    amd64.image.architecture = "amd64";
    const res = await claim(h, token, runner, amd64);
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain("fake-jit-config");
    expect(h.github.jitCalls).toHaveLength(0);
  });
});
