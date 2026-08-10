import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getPool } from "../db/pools";
import { getPoolStatus } from "../runner/status-helper";
import { sseAuthMiddleware } from "../middleware/auth";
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

// GET /api/pools/:id/status — SSE stream
statusRouter.get("/:id/status", sseAuthMiddleware, async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "Pool id required" }, 400);
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  return streamSSE(c, async (stream) => {
    let closed = false;
    // Registered once: Hono keeps abort subscribers in an unbounded array, so
    // subscribing inside the loop would grow it for the life of the stream.
    let wake: (() => void) | null = null;
    stream.onAbort(() => {
      closed = true;
      wake?.();
    });

    while (!closed) {
      const githubToken = await getGitHubToken().catch(() => null);
      const status = await getPoolStatus(pool, githubToken);
      try {
        // getPoolStatus never throws: unreachable Docker/GitHub arrive as
        // pool-scoped flags on the payload, which keeps the stream open.
        await stream.writeSSE({ event: "status", data: JSON.stringify(status) });
      } catch {
        // Client went away between polls.
        break;
      }
      if (closed) break;

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = null;
    }
  });
});
