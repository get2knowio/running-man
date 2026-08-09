import type { Context, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { getDb } from "../db/schema";
import { randomUUID } from "crypto";

export interface SessionData {
  userId: string;       // GitHub login or forward-auth username
  displayName: string;
  githubToken: string | null; // OAuth token (null if forward-auth or static PAT mode)
  createdAt: number;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const COOKIE_NAME = "rm_session";
const secureCookie = process.env.APP_URL?.startsWith("https://") ?? false;

// ── Session store (SQLite) ────────────────────────────────────────────────────

function ensureSessionTable() {
  getDb().run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `);
}

export function createSession(data: SessionData): string {
  ensureSessionTable();
  const db = getDb();
  const id = randomUUID();
  const now = Date.now();
  db.run(
    "INSERT INTO sessions (id, data, created_at, expires_at) VALUES (?, ?, ?, ?)",
    [id, JSON.stringify(data), now, now + SESSION_TTL_MS]
  );
  return id;
}

export function getSession(id: string): SessionData | null {
  ensureSessionTable();
  const db = getDb();
  const row = db
    .query<{ data: string; expires_at: number }, [string]>(
      "SELECT data, expires_at FROM sessions WHERE id = ?"
    )
    .get(id);
  if (!row || row.expires_at < Date.now()) {
    if (row) db.run("DELETE FROM sessions WHERE id = ?", [id]);
    return null;
  }
  return JSON.parse(row.data) as SessionData;
}

export function destroySession(id: string) {
  ensureSessionTable();
  getDb().run("DELETE FROM sessions WHERE id = ?", [id]);
}

/** Purge expired sessions (call periodically). */
export function pruneExpiredSessions() {
  ensureSessionTable();
  getDb().run("DELETE FROM sessions WHERE expires_at < ?", [Date.now()]);
}

// ── Auth mode detection ───────────────────────────────────────────────────────

export function getAuthMode(): "forward" | "oauth" | "none" {
  if (isForwardAuthConfigured()) {
    return "forward";
  }
  if (
    process.env.GITHUB_CLIENT_ID &&
    process.env.GITHUB_CLIENT_SECRET &&
    process.env.APP_URL
  ) {
    return "oauth";
  }
  return "none";
}

export function isForwardAuthEnabled(): boolean {
  return process.env.FORWARD_AUTH_ENABLED === "true";
}

function isForwardAuthConfigured(): boolean {
  return isForwardAuthEnabled() && !!process.env.GITHUB_TOKEN;
}

/**
 * Loads a trusted forward-auth identity and creates a session when needed.
 *
 * The proxy must strip this header from client requests and be the only path to
 * the application. Source verification cannot be performed by the app because
 * the proxy terminates the client connection.
 */
export function useForwardAuthSession(c: Context): SessionData | null {
  if (!isForwardAuthConfigured()) return null;

  const fwdHeader = process.env.FORWARD_AUTH_HEADER ?? "Remote-User";
  const fwdUser = c.req.header(fwdHeader);
  if (!fwdUser) return null;

  const sessionId = getCookie(c, COOKIE_NAME);
  const session = sessionId ? getSession(sessionId) : null;
  if (session?.userId === fwdUser) {
    c.set("session", session);
    return session;
  }

  const forwardSession = {
    userId: fwdUser,
    displayName: fwdUser,
    githubToken: null,
    createdAt: Date.now(),
  };
  const newId = createSession(forwardSession);
  setCookie(c, COOKIE_NAME, newId, {
    httpOnly: true,
    sameSite: "Lax",
    secure: secureCookie,
    maxAge: SESSION_TTL_MS / 1000,
    path: "/",
  });
  c.set("session", forwardSession);
  return forwardSession;
}

// ── Middleware ────────────────────────────────────────────────────────────────

/**
 * Main auth middleware. Priority:
 * 1. Forward auth header (only when FORWARD_AUTH_ENABLED is exactly "true")
 * 2. Session cookie (from previous OAuth or forward-auth login)
 * 3. 401 / redirect to /login
 */
export async function authMiddleware(c: Context, next: Next) {
  if (getAuthMode() === "none") {
    deleteCookie(c, COOKIE_NAME, { path: "/" });
    if (c.req.path.startsWith("/api/")) {
      return c.json({ error: "Unauthorized", loginUrl: "/login" }, 401);
    }
    return c.redirect("/login");
  }

  if (useForwardAuthSession(c)) {
    await next();
    return;
  }

  // ── Session cookie ────────────────────────────────────────────────────────
  const sessionId = getCookie(c, COOKIE_NAME);
  if (sessionId) {
    const session = getSession(sessionId);
    if (session) {
      c.set("session", session);
      await next();
      return;
    }
    // Expired — clear cookie
    deleteCookie(c, COOKIE_NAME, { path: "/" });
  }

  // ── No valid auth — return 401 for API routes ────────────────────────────
  const isApi = c.req.path.startsWith("/api/");
  if (isApi) {
    return c.json({ error: "Unauthorized", loginUrl: "/login" }, 401);
  }

  // For non-API routes, redirect to login
  return c.redirect("/login");
}

/** Lightweight session check for SSE (cookies work natively with EventSource). */
export async function sseAuthMiddleware(c: Context, next: Next) {
  // SSE requests send cookies automatically — reuse the same session check
  await authMiddleware(c, next);
}

/** Set session cookie after successful auth. */
export function setSessionCookie(c: Context, data: SessionData) {
  const id = createSession(data);
  setCookie(c, COOKIE_NAME, id, {
    httpOnly: true,
    sameSite: "Lax",
    secure: secureCookie,
    maxAge: SESSION_TTL_MS / 1000,
    path: "/",
  });
  return id;
}

/** Clear session cookie and destroy server-side session. */
export function clearSessionCookie(c: Context) {
  const sessionId = getCookie(c, COOKIE_NAME);
  if (sessionId) destroySession(sessionId);
  deleteCookie(c, COOKIE_NAME, { path: "/" });
}
