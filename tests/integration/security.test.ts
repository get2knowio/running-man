/** Replay, forgery and revocation (FR-029, FR-032 to FR-035), against the in-process server. */
import { describe, expect, test } from "bun:test";
import { claim, createHarness, pairHost, ready, selectRepo, SESSION, startAndDeliver, hostDescription, type Harness } from "../support";
import { listSecurityEvents } from "../../src/db/events";

const kinds = (h: Harness) => listSecurityEvents(h.db, -1).map((e) => e.kind);
const WORKER_PATHS = [
  "/poll",
  "/reconcile",
  "/reconcile/rec_x/result",
  "/checks",
  "/runners/rnr_x/claim",
  "/runners/rnr_x/events",
];

async function code(h: Harness) {
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  return JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString()).code as string;
}

describe("security", () => {
  test("a used or expired pairing code is refused and recorded", async () => {
    const h = createHarness();
    await selectRepo(h);
    const used = await code(h);
    expect((await h.worker("/pair", { code: used, host: hostDescription })).status).toBe(201);
    expect((await h.worker("/pair", { code: used, host: hostDescription })).status).toBe(409);
    await h.operator("DELETE", "/api/host");
    const expired = await code(h);
    h.clock.advance(11 * 60_000);
    expect((await h.worker("/pair", { code: expired, host: hostDescription })).status).toBe(410);
    expect(kinds(h)).toEqual(expect.arrayContaining(["pair_reused", "pair_expired"]));
  });

  test("a claimed launch replayed yields nothing, with or without the right session", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await claim(h, token, runner)).status).toBe(200);
    for (const sessionId of [SESSION, "another-session-000001", undefined]) {
      const res = await h.worker(`/runners/${runner.id}/claim`, { sessionId, launchId: runner.launchId }, token);
      expect(res.status).toBe(409);
      expect(await res.text()).not.toContain("fake-jit-config");
    }
    expect(h.github.jitCalls).toHaveLength(1);
    expect(kinds(h)).toContain("claim_replayed");
  });

  test("neither channel's credential works on the other", async () => {
    const { h, token } = await ready();
    for (const [method, path] of [["GET", "/api/state"], ["POST", "/api/host/revoke"], ["POST", "/api/capacity/retry"]] as const) {
      const withToken = await h.app.request(path, { method, headers: { Authorization: `Bearer ${token}` } });
      expect(withToken.status).toBe(401);
      expect((await h.app.request(path, { method })).status).toBe(401);
    }
    for (const path of WORKER_PATHS) {
      expect((await h.worker(path, {}, undefined, { "Remote-User": "alice" })).status).toBe(401);
    }
  });

  test("after revoke every worker endpoint refuses, and GitHub is asked to register nothing", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await h.operator("POST", "/api/host/revoke", { confirm: true })).status).toBe(200);
    for (const path of WORKER_PATHS) expect((await h.worker(path, {}, token)).status).toBe(401);
    expect((await claim(h, token, runner)).status).toBe(401);
    expect(h.github.jitCalls).toHaveLength(0);
    expect(kinds(h)).toContain("worker_revoked_token");
    // A new pairing is a new credential: the old one stays refused.
    const again = await pairHost(h);
    expect(again.token).not.toBe(token);
    expect((await h.worker("/poll", {}, token)).status).toBe(401);
  });
});
