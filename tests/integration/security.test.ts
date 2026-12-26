/** Replay, forgery and revocation (FR-029, FR-032 to FR-035), against the in-process server. */
import { describe, expect, test } from "bun:test";
import { claim, createHarness, pairHost, ready, selectRepo, SESSION, startAndDeliver, hostDescription, type Harness, hostPath, retryPath, revokePath } from "../support";
import { listSecurityEvents } from "../../src/db/events";
import { githubTokenSealed, usageCredentialSealed } from "../../src/db/cloud";
import { buildSnapshot } from "../../src/core/snapshot";
import { addDestination, choose, cloudHarness, HOSTED, PROVIDER, refresh, run, spend } from "../cloud-support";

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
    await h.operator("DELETE", hostPath(h));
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
    for (const [method, path] of [["GET", "/api/state"], ["POST", revokePath(h)], ["POST", retryPath(h)]] as const) {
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
    expect((await h.operator("POST", revokePath(h), { confirm: true })).status).toBe(200);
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

describe("stored credentials of the cloud switch (006)", () => {
  const TOKEN = "github_pat_11SECURITYCHECK0123456789_abcdefghijklmnopqrstuvwxyz";
  const CREDENTIAL = "usage-address-credential-9f8e7d6c5b4a";

  /** Both kinds of credential saved through the API, against stand-ins that accept them. */
  async function withBoth() {
    const usageFetch = async (url: string) =>
      url.startsWith("https://api.github.com/")
        ? Response.json({ usageItems: [] }, { headers: { "x-oauth-scopes": "" } })
        : Response.json({ format: "running-man-usage/1", period: "2023-11", as_of: "2023-11-14T22:00:00Z", currency: "USD", minutes: 10, value: 0.25 });
    const h = await cloudHarness({ usageFetch });
    const stream: string[] = [];
    const unsubscribe = h.core.bus.subscribe(() => stream.push(JSON.stringify(buildSnapshot(h.core, "alice"))));
    await addDestination(h, HOSTED);
    const provider = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/running-man" });
    const bodies: string[] = [];
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await h.operator(method, path, body);
      bodies.push(await res.clone().text());
      return res;
    };
    expect((await call("PUT", "/api/cloud/github-usage", { via: "token", token: TOKEN })).status).toBe(200);
    expect((await call("PUT", `/api/cloud/destinations/${provider}/credential`, { credential: CREDENTIAL })).status).toBe(200);
    return { h, provider, bodies, call, stream, unsubscribe };
  }

  test("neither value nor its sealed form appears in any response, the snapshot, the event stream, a log line, the change record or the export", async () => {
    const { h, provider, bodies, call, stream, unsubscribe } = await withBoth();
    const sealed = [githubTokenSealed(h.db)!, usageCredentialSealed(h.db, provider)!];
    expect(sealed.every((value) => typeof value === "string" && value.length > 20)).toBe(true);
    // Use the switch and the figures with both in place, then read everything there is to read.
    await choose(h, provider);
    await run(h, 2 * 60 * 60_000, 60_000);
    for (const path of ["/api/cloud", "/api/cloud/spend", "/api/cloud/events", "/api/cloud/evidence", "/api/cloud/evidence?includeNames=1", "/api/state", "/api/github/installations", "/api/settings"]) {
      await call("GET", path);
    }
    await call("POST", "/api/cloud/refresh", {});
    // Requests that are refused must not echo what was sent.
    await call("PUT", "/api/cloud/github-usage", { via: "bogus", token: TOKEN });
    await call("PUT", `/api/cloud/destinations/${provider}/credential`, { credential: `${CREDENTIAL}${"x".repeat(5000)}` });
    unsubscribe();
    const everything = [...bodies, ...stream, ...h.logs, JSON.stringify(h.db.query("SELECT * FROM cloud_events").all())].join("\n");
    expect(stream.length).toBeGreaterThan(0);
    for (const secret of [TOKEN, CREDENTIAL, ...sealed]) expect(everything).not.toContain(secret);
    // At rest only the sealed forms exist.
    const stored = JSON.stringify([h.db.query("SELECT * FROM cloud_settings").all(), h.db.query("SELECT * FROM cloud_destinations").all(), h.db.query("SELECT * FROM usage_readings").all()]);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(CREDENTIAL);
  });

  test("a credential is sealed with APP_SECRET: another secret cannot open it", async () => {
    const { h, provider } = await withBoth();
    const other = createHarness({ env: { APP_SECRET: "a-different-secret" }, connected: false });
    for (const sealed of [githubTokenSealed(h.db)!, usageCredentialSealed(h.db, provider)!]) {
      expect(() => other.core.credentials.box.open(sealed)).toThrow();
    }
  });

  test("the switch works with both removed, and spend then says unknown with what would make it known", async () => {
    const { h, provider, call } = await withBoth();
    await h.operator("PUT", `/api/cloud/destinations/${provider}`, { rateMicrosPerMinute: null, usageSource: "none" });
    expect((await call("PUT", "/api/cloud/github-usage", { via: "none" })).status).toBe(200);
    expect(githubTokenSealed(h.db)).toBeNull();
    expect(usageCredentialSealed(h.db, provider)).toBeNull();
    h.clock.advance(31 * 24 * 60 * 60_000);
    await refresh(h);
    expect((await choose(h, provider)).status).toBe(200);
    expect((await choose(h, "own")).status).toBe(200);
    const view = await spend(h);
    expect(view.destinations.map((entry) => [entry.kind, entry.figure.basis, entry.figure.valueMicros, entry.toKnow])).toEqual([
      ["github_hosted", "estimate", 0, null],
      ["provider", "unknown", null, "set_a_rate_or_a_source"],
    ]);
  });
});
