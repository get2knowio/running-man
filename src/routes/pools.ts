import { Hono } from "hono";
import {
  listPools,
  getPool,
  createPool,
  updatePool,
  deletePool,
} from "../db/pools";
import { pingDockerHost } from "../docker/client";
import { getDockerClient } from "../docker/client";
import { getGitHubAppStatus } from "../github/credentials";

export const poolsRouter = new Hono();

// GET /api/pools
poolsRouter.get("/", (c) => {
  const pools = listPools();
  return c.json(pools);
});

// POST /api/pools
poolsRouter.post("/", async (c) => {
  if (!getGitHubAppStatus().installed) {
    return c.json(
      {
        error: "Install the GitHub App in Settings before creating a runner pool.",
        code: "GITHUB_APP_NOT_INSTALLED",
        settingsUrl: "/settings",
      },
      409
    );
  }

  const body = await c.req.json();

  const desiredCount = body.desired_count ?? 1;
  if (
    !Number.isInteger(desiredCount) ||
    desiredCount < 1 ||
    desiredCount > 20
  ) {
    return c.json({ error: "desired_count must be between 1 and 20" }, 400);
  }

  if (!body.name || !body.target_type || !body.target || !body.runner_url) {
    return c.json(
      { error: "name, target_type, target, and runner_url are required" },
      400
    );
  }

  if (!["org", "repo"].includes(body.target_type)) {
    return c.json(
      { error: "target_type must be 'org' or 'repo'" },
      400
    );
  }

  // Runner names are derived from prefix + slot, so two pools on the same
  // target sharing a prefix would collide in GitHub's runner list — status
  // would cross-match and deprovision would delete the other pool's runners.
  const prefix = body.runner_name_prefix ?? "running-man";
  const conflict = listPools().find(
    (p) =>
      p.target_type === body.target_type &&
      p.target === body.target &&
      p.runner_name_prefix === prefix
  );
  if (conflict) {
    return c.json(
      {
        error: `Pool "${conflict.name}" already uses runner name prefix "${prefix}" for this target. Choose a different prefix.`,
      },
      409
    );
  }

  const pool = createPool({
    name: body.name,
    target_type: body.target_type,
    target: body.target,
    runner_url: body.runner_url,
    runner_name_prefix: prefix,
    runner_labels: body.runner_labels ?? "self-hosted",
    runner_group: body.runner_group ?? "",
    runner_image:
      body.runner_image ?? "ghcr.io/actions/actions-runner:latest",
    desired_count: desiredCount,
    runner_workdir: body.runner_workdir ?? "/runner-work",
    disable_update: body.disable_update ?? false,
    docker_host: body.docker_host ?? null,
    docker_tls_ca_path: body.docker_tls_ca_path ?? null,
    docker_tls_cert_path: body.docker_tls_cert_path ?? null,
    docker_tls_key_path: body.docker_tls_key_path ?? null,
  });

  return c.json(pool, 201);
});

// GET /api/pools/:id
poolsRouter.get("/:id", (c) => {
  const pool = getPool(c.req.param("id"));
  if (!pool) return c.json({ error: "Pool not found" }, 404);
  return c.json(pool);
});

// PUT /api/pools/:id
poolsRouter.put("/:id", async (c) => {
  const id = c.req.param("id");
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  const body = await c.req.json();

  if (
    body.desired_count !== undefined &&
    (!Number.isInteger(body.desired_count) ||
      body.desired_count < 1 ||
      body.desired_count > 20)
  ) {
    return c.json({ error: "desired_count must be between 1 and 20" }, 400);
  }

  if (
    body.target_type !== undefined &&
    !["org", "repo"].includes(body.target_type)
  ) {
    return c.json({ error: "target_type must be 'org' or 'repo'" }, 400);
  }

  const updated = updatePool(id, body);
  return c.json(updated);
});

// DELETE /api/pools/:id
poolsRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  // Check for any managed containers — stopped ones would be orphaned too
  // (SC-004: zero orphaned containers on the Docker host).
  try {
    const docker = getDockerClient(pool);
    const containers = await docker.listContainers({
      all: true,
      filters: { label: [`running-man.pool_id=${id}`] },
    });
    if (containers.length > 0) {
      return c.json(
        { error: "Pool has running containers. Deprovision first." },
        409
      );
    }
  } catch {
    // If Docker unreachable, allow deletion (pool may be on a dead host)
  }

  deletePool(id);
  return new Response(null, { status: 204 });
});

// POST /api/pools/test-connection — verify a Docker host *before* a pool is
// saved (FR-013). Takes the connection fields directly instead of a pool id.
poolsRouter.post("/test-connection", async (c) => {
  let body: {
    docker_host?: string | null;
    docker_tls_ca_path?: string | null;
    docker_tls_cert_path?: string | null;
    docker_tls_key_path?: string | null;
  } = {};
  try { body = await c.req.json(); } catch { /* local socket by default */ }

  try {
    const docker_version = await pingDockerHost({
      docker_host: body.docker_host ?? null,
      docker_tls_ca_path: body.docker_tls_ca_path ?? null,
      docker_tls_cert_path: body.docker_tls_cert_path ?? null,
      docker_tls_key_path: body.docker_tls_key_path ?? null,
    });
    return c.json({ reachable: true, docker_version });
  } catch (err) {
    return c.json({
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// POST /api/pools/:id/test-connection
poolsRouter.post("/:id/test-connection", async (c) => {
  const id = c.req.param("id");
  const pool = getPool(id);
  if (!pool) return c.json({ error: "Pool not found" }, 404);

  try {
    const docker_version = await pingDockerHost(pool);
    return c.json({ reachable: true, docker_version });
  } catch (err) {
    return c.json({
      reachable: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
