import { Hono } from "hono";
import { getPool, updatePool } from "../db/pools";
import { provisionPool, scalePool, drainPool, deprovisionPool } from "../runner/provisioner";
import type { SessionData } from "../middleware/auth";

export const runnersRouter = new Hono();

function githubToken(c: { get(key: string): unknown }): string | null {
  const session = c.get("session") as SessionData | undefined;
  return session?.githubToken ?? process.env.GITHUB_TOKEN ?? null;
}

// POST /api/pools/:id/start
runnersRouter.post("/:id/start", async (c) => {
  const pool = getPool(c.req.param("id"));
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  try {
    const result = await provisionPool(pool, githubToken(c));
    return c.json(result, 202);
  } catch (err) {
    return c.json(
      { error: `Provisioning failed: ${err instanceof Error ? err.message : String(err)}` },
      400
    );
  }
});

// POST /api/pools/:id/scale
runnersRouter.post("/:id/scale", async (c) => {
  const id = c.req.param("id");
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  const body = await c.req.json();
  const desired_count = body.desired_count;

  if (typeof desired_count !== "number" || desired_count < 1 || desired_count > 20) {
    return c.json({ error: "desired_count must be between 1 and 20" }, 400);
  }

  try {
    const result = await scalePool(pool, desired_count, githubToken(c));
    updatePool(id, { desired_count });
    return c.json(result, 202);
  } catch (err) {
    return c.json(
      { error: `Scale failed: ${err instanceof Error ? err.message : String(err)}` },
      400
    );
  }
});

// POST /api/pools/:id/drain
runnersRouter.post("/:id/drain", async (c) => {
  const pool = getPool(c.req.param("id"));
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  let body: { timeout_minutes?: number; force?: boolean } = {};
  try { body = await c.req.json(); } catch { /* no body */ }

  try {
    const result = await drainPool(pool, {
      timeoutMinutes: body.timeout_minutes ?? 30,
      force: body.force ?? false,
      githubToken: githubToken(c),
    });
    return c.json(result, 202);
  } catch (err) {
    return c.json(
      { error: `Drain failed: ${err instanceof Error ? err.message : String(err)}` },
      400
    );
  }
});

// POST /api/pools/:id/deprovision
runnersRouter.post("/:id/deprovision", async (c) => {
  const pool = getPool(c.req.param("id"));
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  let body: { force?: boolean } = {};
  try { body = await c.req.json(); } catch { /* no body */ }

  try {
    const result = await deprovisionPool(pool, {
      force: body.force ?? false,
      githubToken: githubToken(c),
    });
    return c.json(result, 202);
  } catch (err) {
    return c.json(
      { error: `Deprovision failed: ${err instanceof Error ? err.message : String(err)}` },
      400
    );
  }
});
