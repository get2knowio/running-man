import { describe, expect, test } from "bun:test";
import { checkImage, claim, enable, pollMac, ready, reconcileMac, startAndDeliver, view } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { listHostEvents } from "../db/host-events";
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
