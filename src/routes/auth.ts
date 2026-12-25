import { Hono } from "hono";
import type { OperatorAuth } from "../middleware/auth";

export function createAuthRouter(auth: OperatorAuth): Hono {
  const router = new Hono();

  // GET /auth/me — used by the SPA to discover the proxy-authenticated operator.
  router.get("/me", (c) => {
    if (!auth.enabled) return c.json({ authenticated: false, setupRequired: true });
    const session = auth.authenticate(c);
    if (!session) return c.json({ authenticated: false, setupRequired: false });
    return c.json({ authenticated: true, userId: session.userId, displayName: session.displayName });
  });

  // POST /auth/logout — clears the local session. Forward auth will establish it again.
  router.post("/logout", (c) => {
    auth.signOut(c);
    return c.redirect("/");
  });

  return router;
}
