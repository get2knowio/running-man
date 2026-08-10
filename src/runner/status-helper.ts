import { getDockerClient } from "../docker/client";
import { listRunners } from "../github/client";
import type { PoolRow } from "../db/schema";

export interface RunnerInstance {
  slot: number;
  container_name: string;
  container_id: string | null;
  container_status: string;
  github_runner_id: number | null;
  github_runner_name: string | null;
  github_status: string | null;
  github_busy: boolean;
  github_labels: string[];
  container_started_at: string | null;
  last_seen_at: string | null;
}

export interface PoolStatus {
  pool_id: string;
  pool_name: string;
  desired_count: number;
  runners: RunnerInstance[];
  summary: {
    total: number;
    online: number;
    offline: number;
    busy: number;
  };
  docker_host_reachable: boolean;
  github_reachable: boolean;
  error: string | null;
  polled_at: string;
}

/** Merge Docker container state with GitHub runner API data for a pool. */
export async function getPoolStatus(pool: PoolRow, githubToken?: string | null): Promise<PoolStatus> {
  const polled_at = new Date().toISOString();
  const runners: RunnerInstance[] = [];
  let docker_host_reachable = false;
  let github_reachable = false;
  let error: string | null = null;

  // Build slots from desired_count
  const containersBySlot = new Map<number, {
    id: string;
    name: string;
    status: string;
    started_at: string | null;
  }>();

  // Query Docker
  try {
    const docker = getDockerClient(pool);
    const containers = await docker.listContainers({
      all: true,
      filters: { label: [`running-man.pool_id=${pool.id}`] },
    });
    docker_host_reachable = true;

    for (const c of containers) {
      const slot = parseInt(c.Labels["running-man.slot"] ?? "0", 10);
      if (slot < 1) continue;
      // Prefer a running duplicate if an older deployment left one behind,
      // matching the provisioner's slot resolution.
      const existing = containersBySlot.get(slot);
      if (existing && c.State !== "running") continue;

      containersBySlot.set(slot, {
        id: c.Id,
        name: c.Names[0]?.replace(/^\//, "") ?? "",
        status: c.State,
        started_at: null,
      });
    }

    // listContainers does not report start times; inspect only the running
    // containers so the dashboard shows a real timestamp instead of "now".
    await Promise.all(
      [...containersBySlot.values()]
        .filter((entry) => entry.status === "running")
        .map(async (entry) => {
          try {
            const info = await docker.getContainer(entry.id).inspect();
            entry.started_at = info.State?.StartedAt ?? null;
          } catch {
            // Leave started_at null if the container vanished mid-poll.
          }
        })
    );
  } catch (err) {
    error = `Docker host unreachable: ${err instanceof Error ? err.message : String(err)}`;
  }

  // Query GitHub
  const ghRunnersByName = new Map<string, {
    id: number;
    name: string;
    status: string;
    busy: boolean;
    labels: string[];
  }>();

  try {
    const ghRunners = await listRunners(pool, githubToken);
    github_reachable = true;
    for (const r of ghRunners) {
      ghRunnersByName.set(r.name, {
        id: r.id,
        name: r.name,
        status: r.status,
        busy: r.busy,
        labels: r.labels.map((l) => l.name),
      });
    }
  } catch (err) {
    const ghError = `GitHub API unreachable: ${err instanceof Error ? err.message : String(err)}`;
    error = error ? `${error}; ${ghError}` : ghError;
  }

  // Build runner instances for all desired slots
  for (let slot = 1; slot <= pool.desired_count; slot++) {
    const container = containersBySlot.get(slot);
    const expectedRunnerName = `${pool.runner_name_prefix}-${slot}`;
    const ghRunner = ghRunnersByName.get(expectedRunnerName);

    runners.push({
      slot,
      container_name: container?.name ?? `rm-${pool.id.slice(0, 8).replace(/-/g, "")}-${slot}`,
      container_id: container?.id ?? null,
      container_status: container?.status ?? "missing",
      github_runner_id: ghRunner?.id ?? null,
      github_runner_name: ghRunner?.name ?? null,
      github_status: ghRunner?.status ?? null,
      github_busy: ghRunner?.busy ?? false,
      github_labels: ghRunner?.labels ?? [],
      container_started_at: container?.started_at ?? null,
      last_seen_at: polled_at,
    });
  }

  // Also include any containers with slots beyond desired_count (orphaned)
  for (const [slot, container] of containersBySlot) {
    if (slot > pool.desired_count) {
      const expectedRunnerName = `${pool.runner_name_prefix}-${slot}`;
      const ghRunner = ghRunnersByName.get(expectedRunnerName);
      runners.push({
        slot,
        container_name: container.name,
        container_id: container.id,
        container_status: container.status,
        github_runner_id: ghRunner?.id ?? null,
        github_runner_name: ghRunner?.name ?? null,
        github_status: ghRunner?.status ?? null,
        github_busy: ghRunner?.busy ?? false,
        github_labels: ghRunner?.labels ?? [],
        container_started_at: container.started_at,
        last_seen_at: polled_at,
      });
    }
  }

  runners.sort((a, b) => a.slot - b.slot);

  const online = runners.filter((r) => r.github_status === "online").length;
  const busy = runners.filter((r) => r.github_busy).length;

  return {
    pool_id: pool.id,
    pool_name: pool.name,
    desired_count: pool.desired_count,
    runners,
    summary: {
      total: runners.length,
      online,
      offline: runners.length - online,
      busy,
    },
    docker_host_reachable,
    github_reachable,
    error,
    polled_at,
  };
}
