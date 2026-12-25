import { describe, expect, test } from "bun:test";
import { launch, pairHost, ready, reconcileMac, SESSION, view, type Harness } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { MAX_RECONCILE_BODY_BYTES } from "../../shared/protocol";
import { listSecurityEvents } from "../db/events";
import { getPairedHost } from "../db/hosts";

const request = (change: object = {}) => {
  const { host, engine } = nativeFacts();
  return {
    workerVersion: "0.4.0",
    sessionId: SESSION,
    cause: "start",
    gapMs: 0,
    maxRunners: 1,
    host,
    engine: { facts: engine, errors: [] },
    inventoryOk: true,
    containers: [],
    networks: [],
    launching: [],
    journal: [],
    ...change,
  };
};
const result = { removed: [], inventoryOk: true, containers: [], networks: [] };
const kinds = (h: Harness) => listSecurityEvents(h.db, -1).map((e) => e.kind);

describe("reconcile routes", () => {
  test("a newer reconciliation supersedes an older one, whose result is refused and recorded", async () => {
    const { h, token } = await ready();
    const first = await h.json(h.worker("/reconcile", request(), token));
    const second = await h.json(h.worker("/reconcile", request(), token));
    const refused = await h.worker(`/reconcile/${first.reconciliationId}/result`, result, token);
    expect(refused.status).toBe(409);
    expect(await h.json(refused)).toMatchObject({ error: "superseded" });
    expect(kinds(h)).toContain("reconcile_replayed");
    expect((await h.worker(`/reconcile/${second.reconciliationId}/result`, result, token)).status).toBe(204);
    expect((await h.worker(`/reconcile/${second.reconciliationId}/result`, result, token)).status).toBe(409);
    expect((await h.worker("/reconcile/rec_nothing/result", result, token)).status).toBe(404);
  });

  test("answers only the host it was begun for", async () => {
    const { h, token } = await ready();
    const first = await h.json(h.worker("/reconcile", request(), token));
    await h.operator("DELETE", "/api/host");
    const other = await pairHost(h);
    const res = await h.worker(`/reconcile/${first.reconciliationId}/result`, result, other.token);
    expect(res.status).toBe(403);
    expect(await h.json(res)).toMatchObject({ error: "wrong_host" });
  });

  test("refuses a malformed or oversized body, and an operator identity instead of a token", async () => {
    const { h, token } = await ready();
    expect((await h.worker("/reconcile", request({ cause: "because" }), token)).status).toBe(400);
    expect((await h.worker("/reconcile", { pad: "x".repeat(MAX_RECONCILE_BODY_BYTES) }, token)).status).toBe(413);
    expect((await h.worker("/reconcile", request(), undefined, { "Remote-User": "alice" })).status).toBe(401);
  });

  test("asks a new session to reconcile before anything else, and gives it nothing to start", async () => {
    const { h, token } = await ready();
    await launch(h, token);
    const poll = () => h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: "another-session-000001" }, token));
    expect(await poll()).toEqual({ command: "resync" });
    expect((await view(h)).host!.reconcile.state).toBe("required");
    await reconcileMac(h, token);
    expect(getPairedHost(h.db)!.reconcileState).toBe("complete");
  });
});
