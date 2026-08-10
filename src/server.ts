import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { join } from "path";
import { authMiddleware, pruneExpiredSessions } from "./middleware/auth";
import { poolsRouter } from "./routes/pools";
import { runnersRouter } from "./routes/runners";
import { statusRouter } from "./routes/status";
import { statusStreamRouter } from "./routes/status-stream";
import { logsRouter } from "./routes/logs";
import { settingsRouter } from "./routes/settings";
import { authRouter } from "./routes/auth";
import { githubAppRouter } from "./routes/github-app";

const app = new Hono();

// Health check — no auth required
app.get("/health", (c) =>
  c.json({
    status: "ok",
    version: process.env.npm_package_version ?? "dev",
  })
);

// Auth routes — no session auth required (they handle auth themselves)
app.route("/auth", authRouter);
app.use("/github-app/*", authMiddleware);
app.route("/github-app", githubAppRouter);

// All /api routes require session auth
const api = new Hono();
api.use("*", authMiddleware);

api.route("/pools", poolsRouter);
api.route("/pools", runnersRouter);
api.route("/pools", statusRouter);
api.route("/status", statusStreamRouter);
api.route("/pools", logsRouter);
api.route("/settings", settingsRouter);

app.route("/api", api);

// Serve frontend static files in production
const FRONTEND_DIST = join(import.meta.dir, "../frontend/dist");

app.use("/*", serveStatic({ root: FRONTEND_DIST }));

// SPA fallback: serve index.html for all unmatched routes (including /login)
app.get("/*", async (c) => {
  const html = await Bun.file(join(FRONTEND_DIST, "index.html")).text();
  return c.html(html);
});

const PORT = parseInt(process.env.PORT ?? "3000", 10);

// Prune expired sessions every hour
setInterval(pruneExpiredSessions, 60 * 60 * 1000);

export default {
  port: PORT,
  fetch: app.fetch,
};

console.log(`🏃 Running Man started on port ${PORT}`);
