import { Hono } from "hono";
import { randomBytes } from "crypto";
import {
  setSessionCookie,
  clearSessionCookie,
  getSession,
  getAuthMode,
  useForwardAuthSession,
} from "../middleware/auth";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

export const authRouter = new Hono();

const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID ?? "";
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET ?? "";
const CALLBACK_URL = process.env.APP_URL
  ? `${process.env.APP_URL}/auth/callback`
  : null;

// GET /auth/me — returns current user info (no auth middleware — used by frontend to check status)
authRouter.get("/me", (c) => {
  const authMode = getAuthMode();
  if (authMode === "none") {
    return c.json({ authenticated: false, setupRequired: true });
  }

  const forwardSession = useForwardAuthSession(c);
  if (forwardSession) {
    return c.json({
      authenticated: true,
      userId: forwardSession.userId,
      displayName: forwardSession.displayName,
      hasGithubToken: false,
    });
  }

  const sessionId = getCookie(c, "rm_session");
  if (!sessionId) {
    return c.json({
      authenticated: false,
      setupRequired: false,
    });
  }

  const session = getSession(sessionId);
  if (!session) {
    return c.json({
      authenticated: false,
      setupRequired: false,
    });
  }

  return c.json({
    authenticated: true,
    userId: session.userId,
    displayName: session.displayName,
    hasGithubToken: !!session.githubToken,
  });
});

// GET /auth/login — initiate GitHub OAuth flow
authRouter.get("/login", (c) => {
  if (getAuthMode() === "forward") {
    return c.redirect("/");
  }

  if (getAuthMode() !== "oauth" || !GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET || !CALLBACK_URL) {
    return c.json(
      {
        error:
          "Authentication is not configured. Configure GitHub OAuth (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, APP_URL) or forward auth (FORWARD_AUTH_ENABLED=true and GITHUB_TOKEN).",
      },
      503
    );
  }

  // CSRF state
  const state = randomBytes(16).toString("hex");
  setCookie(c, "rm_oauth_state", state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: process.env.APP_URL?.startsWith("https://") ?? false,
    maxAge: 600, // 10 minutes
    path: "/",
  });

  const redirectUri = CALLBACK_URL ?? `${new URL(c.req.url).origin}/auth/callback`;
  const params = new URLSearchParams({
    client_id: GITHUB_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: "read:org read:user manage_runners:org repo",
    state,
  });

  return c.redirect(`https://github.com/login/oauth/authorize?${params}`);
});

// GET /auth/callback — GitHub OAuth callback
authRouter.get("/callback", async (c) => {
  if (getAuthMode() !== "oauth") {
    return c.html("<p>Authentication is not configured.</p>", 503);
  }

  const code = c.req.query("code");
  const state = c.req.query("state");
  const savedState = getCookie(c, "rm_oauth_state");

  deleteCookie(c, "rm_oauth_state", { path: "/" });

  if (!code || !state || state !== savedState) {
    return c.html(`<p>OAuth error: invalid state. <a href="/login">Try again</a></p>`, 400);
  }

  // Exchange code for token
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: GITHUB_CLIENT_ID,
      client_secret: GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  const tokenData = await tokenRes.json() as { access_token?: string; error?: string };
  if (!tokenData.access_token) {
    return c.html(`<p>OAuth error: ${tokenData.error ?? "token exchange failed"}. <a href="/login">Try again</a></p>`, 400);
  }

  // Fetch user info
  const userRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: "application/vnd.github+json",
    },
  });
  const userData = await userRes.json() as { login?: string; name?: string };
  if (!userData.login) {
    return c.html(`<p>Failed to fetch GitHub user info. <a href="/login">Try again</a></p>`, 400);
  }

  setSessionCookie(c, {
    userId: userData.login,
    displayName: userData.name ?? userData.login,
    githubToken: tokenData.access_token,
    createdAt: Date.now(),
  });

  return c.redirect("/");
});

// POST /auth/logout
authRouter.post("/logout", (c) => {
  clearSessionCookie(c);
  return c.redirect("/login");
});
