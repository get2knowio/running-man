import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getPool } from "../db/pools";
import { getPoolStatus } from "../runner/status-helper";
import { sseAuthMiddleware } from "../middleware/auth";
import type { SessionData } from "../middleware/auth";

export const statusRouter = new Hono();

function githubToken(c: { get(key: string): unknown }): string | null {
  const session = c.get("session") as SessionData | undefined;
  return session?.githubToken ?? process.env.GITHUB_TOKEN ?? null;
}

// GET /api/pools/:id/runners — one-shot snapshot
statusRouter.get("/:id/runners", async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "Pool id required" }, 400);
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  const status = await getPoolStatus(pool, githubToken(c));
  return c.json(status);
});

// GET /api/pools/:id/status — SSE stream
statusRouter.get("/:id/status", sseAuthMiddleware, async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "Pool id required" }, 400);
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  const token = githubToken(c);

  return streamSSE(c, async (stream) => {
    let closed = false;
    stream.onAbort(() => { closed = true; });

    while (!closed) {
      try {
        const status = await getPoolStatus(pool, token);
        await stream.writeSSE({ event: "status", data: JSON.stringify(status) });
      } catch (err) {
        await stream.writeSSE({
          event: "error",
          data: JSON.stringify({
            pool_id: pool.id,
            error: err instanceof Error ? err.message : String(err),
          }),
        });
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        stream.onAbort(() => { clearTimeout(timer); resolve(); });
      });
    }
  });
});
