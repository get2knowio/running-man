import { Hono } from "hono";
import { getTokenScopes } from "../github/client";
import type { SessionData } from "../middleware/auth";

export const settingsRouter = new Hono();

settingsRouter.get("/", async (c) => {
  const session = (c as unknown as { get(k: string): unknown }).get("session") as SessionData | undefined;
  const token = session?.githubToken ?? process.env.GITHUB_TOKEN ?? null;
  const version = process.env.npm_package_version ?? "dev";
  const github_token_set = !!token;

  let github_token_scopes: string[] | null = null;
  if (github_token_set) {
    github_token_scopes = await getTokenScopes(token);
  }

  return c.json({
    version,
    github_token_set,
    github_token_scopes,
    auth_mode: process.env.GITHUB_CLIENT_ID
      ? "oauth"
      : process.env.FORWARD_AUTH_ENABLED === "true"
        ? "forward"
        : "none",
    user: session ? { userId: session.userId, displayName: session.displayName } : null,
  });
});
