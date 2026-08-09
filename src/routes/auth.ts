import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import {
  clearSessionCookie,
  getAuthMode,
  getSession,
  useForwardAuthSession,
} from "../middleware/auth";
import { getGitHubAppStatus } from "../github/credentials";

export const authRouter = new Hono();

// GET /auth/me — used by the SPA to discover the proxy-authenticated operator.
authRouter.get("/me", (c) => {
  if (getAuthMode() === "none") {
    return c.json({ authenticated: false, setupRequired: true });
  }

  const session = useForwardAuthSession(c) ?? (() => {
    const id = getCookie(c, "rm_session");
    return id ? getSession(id) : null;
  })();
  if (!session) return c.json({ authenticated: false, setupRequired: false });

  return c.json({
    authenticated: true,
    userId: session.userId,
    displayName: session.displayName,
    hasGithubToken: getGitHubAppStatus().installed,
  });
});

// POST /auth/logout — clears the local session. Forward auth will establish it again.
authRouter.post("/logout", (c) => {
  clearSessionCookie(c);
  return c.redirect("/");
});
