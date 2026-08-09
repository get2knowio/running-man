import { Hono } from "hono";
import type { SessionData } from "../middleware/auth";
import { getGitHubAppStatus } from "../github/credentials";

export const settingsRouter = new Hono();

settingsRouter.get("/", async (c) => {
  const session = (c as unknown as { get(k: string): unknown }).get("session") as SessionData | undefined;
  const version = process.env.npm_package_version ?? "dev";
  const githubApp = getGitHubAppStatus();

  return c.json({
    version,
    github_app_created: githubApp.created,
    github_app_installed: githubApp.installed,
    github_app_owner: githubApp.owner,
    auth_mode: process.env.FORWARD_AUTH_ENABLED === "true" ? "forward" : "none",
    user: session ? { userId: session.userId, displayName: session.displayName } : null,
  });
});
