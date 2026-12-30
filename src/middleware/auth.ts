/**
 * Operator authentication: the identity header injected by the deployment's
 * proxy, optionally proven by a shared secret (research.md R3). Mounted on the
 * operator app only, never on /worker/v1.
 */
import type { Database } from "bun:sqlite";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomUUID } from "crypto";
import { systemClock, type Clock } from "../clock";
import type { Config } from "../config";
import { constantTimeEqual } from "../secrets";

export interface SessionData {
  userId: string;
  displayName: string;
  createdAt: number;
}

export type OperatorEnv = { Variables: { session: SessionData } };

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const SESSION_COOKIE = "rm_session";

export type OperatorAuth = ReturnType<typeof createOperatorAuth>;

export function createOperatorAuth({ config, db, clock = systemClock }: { config: Config; db: Database; clock?: Clock }) {
  const secureCookie = config.appUrl.startsWith("https://");

  function createSession(data: SessionData): string {
    const id = randomUUID();
    const now = clock.now();
    db.run("INSERT INTO sessions (id, data, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      id,
      JSON.stringify(data),
      now,
      now + SESSION_TTL_MS,
    ]);
    return id;
  }

  function getSession(id: string): SessionData | null {
    const row = db
      .query<{ data: string; expires_at: number }, [string]>("SELECT data, expires_at FROM sessions WHERE id = ?")
      .get(id);
    if (!row || row.expires_at < clock.now()) {
      if (row) db.run("DELETE FROM sessions WHERE id = ?", [id]);
      return null;
    }
    return JSON.parse(row.data) as SessionData;
  }

  /** The proxy-asserted identity on this request, or null. */
  function forwardedUser(c: Context): string | null {
    const { header, secret, secretHeader } = config.forwardAuth;
    if (secret !== null) {
      const presented = c.req.header(secretHeader);
      if (!presented || !constantTimeEqual(presented, secret)) return null;
    }
    return c.req.header(header) || null;
  }

  /** The signed-in operator, creating the session cookie from a proxy identity. */
  function authenticate(c: Context): SessionData | null {
    if (!config.forwardAuth.enabled) return null;

    const sessionId = getCookie(c, SESSION_COOKIE);
    const session = sessionId ? getSession(sessionId) : null;
    const user = forwardedUser(c);

    if (user === null) return session;
    if (session?.userId === user) return session;

    const fresh = { userId: user, displayName: user, createdAt: clock.now() };
    setCookie(c, SESSION_COOKIE, createSession(fresh), {
      httpOnly: true,
      sameSite: "Lax",
      secure: secureCookie,
      maxAge: SESSION_TTL_MS / 1000,
      path: "/",
    });
    return fresh;
  }

  const middleware: MiddlewareHandler<OperatorEnv> = async (c, next) => {
    const session = authenticate(c);
    if (session) {
      c.set("session", session);
      return next();
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    // The API never redirects: a redirect cannot be read by the request that gets it, and a dashboard left open
    // would go on asking. `code` is what the dashboard reads; `error` is the name of before it.
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      c.header("Cache-Control", "no-store");
      return c.json({ error: "Unauthorized", code: "signed_out", message: "Not signed in.", loginUrl: "/login" }, 401);
    }
    return c.redirect("/login");
  };

  return {
    enabled: config.forwardAuth.enabled,
    authenticate,
    middleware,

    signOut(c: Context): void {
      const sessionId = getCookie(c, SESSION_COOKIE);
      if (sessionId) db.run("DELETE FROM sessions WHERE id = ?", [sessionId]);
      deleteCookie(c, SESSION_COOKIE, { path: "/" });
    },

    pruneExpiredSessions(): void {
      db.run("DELETE FROM sessions WHERE expires_at < ?", [clock.now()]);
    },
  };
}
