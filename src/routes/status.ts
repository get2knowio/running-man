import { Hono } from "hono";
import { getPool } from "../db/pools";
import { getPoolStatus } from "../runner/status-helper";
import { getGitHubToken } from "../github/credentials";

export const statusRouter = new Hono();

// GET /api/pools/:id/runners — one-shot snapshot
statusRouter.get("/:id/runners", async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "Pool id required" }, 400);
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  // A missing/broken GitHub App must surface as a pool-scoped error, not a 500.
  const githubToken = await getGitHubToken().catch(() => null);
  const status = await getPoolStatus(pool, githubToken);
  return c.json(status);
});

// The per-pool SSE stream (`GET /api/pools/:id/status`) that used to live here
// was removed in favor of the multiplexed `GET /api/status` stream in
// src/routes/status-stream.ts — see #3 and #4. Each per-pool connection ran
// its own independent 5s GitHub poll loop, so N open tabs multiplied GitHub
// API calls by N; the multiplexed stream instead subscribes every connection
// to one shared poller per pool (src/runner/status-poller.ts).
