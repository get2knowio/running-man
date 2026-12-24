import { describe, expect, test } from "bun:test";
import { createHarness, pairHost } from "../tests/support";

describe("app composition", () => {
  test("serves /health without authentication", async () => {
    const h = createHarness();
    const res = await h.app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok" });
  });

  test("an operator identity is not accepted on the worker channel", async () => {
    const h = createHarness();
    const res = await h.worker("/poll", { workerVersion: "1" }, undefined, { "Remote-User": "alice" });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("operator middleware is not mounted on /worker/v1", async () => {
    // With forward auth off every operator route is refused, yet the worker channel still works.
    const paired = createHarness();
    const { token } = await pairHost(paired);
    const h = createHarness({ db: paired.db, env: { FORWARD_AUTH_ENABLED: "false" } });
    expect((await h.operator("GET", "/api/state")).status).toBe(401);
    expect((await h.worker("/poll", { workerVersion: "1" }, token)).status).toBe(200);
  });

  test("a worker token grants nothing on the operator API", async () => {
    const h = createHarness();
    const { token } = await pairHost(h);
    const res = await h.app.request("/api/state", { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });

  test("unknown API and worker paths are 404, not the SPA", async () => {
    const h = createHarness();
    expect((await h.app.request("/worker/v2/poll", { method: "POST" })).status).toBe(404);
    expect((await h.operator("GET", "/api/pools")).status).toBe(404);
  });

  test("state-changing operator requests must be JSON", async () => {
    const h = createHarness();
    const res = await h.app.request("/api/pairing", { method: "POST", headers: { "Remote-User": "alice" } });
    expect(res.status).toBe(400);
  });
});
