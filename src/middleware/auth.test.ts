import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { loadConfig, type Env } from "../config";
import { openDatabase } from "../db/schema";
import { createOperatorAuth, SESSION_COOKIE } from "./auth";

function app(env: Env = {}) {
  const config = loadConfig({ APP_URL: "https://rm.example.com", APP_SECRET: "s", ...env });
  const auth = createOperatorAuth({ config, db: openDatabase(":memory:") });
  const hono = new Hono();
  hono.use("*", auth.middleware);
  hono.get("/api/me", (c) => c.json({ user: (c as any).get("session").userId }));
  hono.get("/github-app/new", (c) => c.text("ok"));
  return hono;
}

const enabled = { FORWARD_AUTH_ENABLED: "true" };
const withSecret = { ...enabled, FORWARD_AUTH_SECRET: "shared-value" };

describe("operator auth", () => {
  test("refuses a request without the identity header", async () => {
    const res = await app(enabled).request("/api/me");
    expect(res.status).toBe(401);
    const page = await app(enabled).request("/github-app/new");
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("/login");
  });

  test.each([
    ["GET", "/api/me"],
    ["POST", "/api/me"],
    ["PUT", "/api/hosts/h_1/capacity"],
    ["GET", "/api/events"],
    ["GET", "/api/no-such-route"],
  ])("answers the API with a JSON 401 that names its code, never a redirect: %s %s", async (method, path) => {
    const res = await app(enabled).request(path, { method, headers: { Accept: "text/html" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "Unauthorized", code: "signed_out", message: "Not signed in.", loginUrl: "/login" });
  });

  test("accepts the proxy identity and keeps it in a session cookie", async () => {
    const hono = app(enabled);
    const res = await hono.request("/api/me", { headers: { "Remote-User": "alice" } });
    expect(await res.json()).toEqual({ user: "alice" });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    // EventSource relies on the cookie.
    const later = await hono.request("/api/me", { headers: { Cookie: cookie.split(";")[0]! } });
    expect(await later.json()).toEqual({ user: "alice" });
  });

  test.each([
    ["header without secret", { "Remote-User": "mallory" }],
    ["wrong secret", { "Remote-User": "mallory", "X-Forward-Auth-Secret": "nope" }],
  ])("ignores the identity: %s", async (_name, headers) => {
    const res = await app(withSecret).request("/api/me", { headers: headers as Record<string, string> });
    expect(res.status).toBe(401);
  });

  test("accepts the identity with the correct secret", async () => {
    const res = await app(withSecret).request("/api/me", {
      headers: { "Remote-User": "alice", "X-Forward-Auth-Secret": "shared-value" },
    });
    expect(res.status).toBe(200);
  });

  test("uses the configured header names", async () => {
    const hono = app({ ...withSecret, FORWARD_AUTH_HEADER: "X-Who", FORWARD_AUTH_SECRET_HEADER: "X-Proof" });
    expect((await hono.request("/api/me", { headers: { "X-Who": "a", "X-Proof": "shared-value" } })).status).toBe(200);
    expect((await hono.request("/api/me", { headers: { "Remote-User": "a", "X-Proof": "shared-value" } })).status).toBe(401);
  });

  test("refuses everything when forward auth is disabled", async () => {
    for (const env of [{}, { FORWARD_AUTH_ENABLED: "false" }]) {
      const res = await app(env).request("/api/me", { headers: { "Remote-User": "alice", Cookie: `${SESSION_COOKIE}=x` } });
      expect(res.status).toBe(401);
    }
  });
});
