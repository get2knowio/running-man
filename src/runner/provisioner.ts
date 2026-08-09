import { writeFileSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { getDockerClient } from "../docker/client";
import { mintRegistrationToken, listRunners, deleteRunner } from "../github/client";
import { getPoolStatus } from "./status-helper";
import type { PoolRow } from "../db/schema";

export interface ProvisionResult {
  started: number;
  already_running: number;
  message: string;
}

export interface ScaleResult {
  previous_count: number;
  new_count: number;
  started: number;
  stopped: number;
  skipped_busy: number;
  message: string;
}

export interface DrainResult {
  stopped_immediately: number;
  waited_and_stopped: number;
  force_stopped: number;
  completed: boolean;
  message: string;
}

export interface DeprovisionResult {
  deregistered: number;
  containers_removed: number;
  message: string;
}

/** Returns the short pool ID (first 8 chars of UUID) for container naming. */
function shortId(poolId: string): string {
  return poolId.replace(/-/g, "").slice(0, 8);
}

/** Returns the container name for a given pool and slot. */
export function containerName(poolId: string, slot: number): string {
  return `rm-${shortId(poolId)}-${slot}`;
}

async function managedContainersBySlot(pool: PoolRow) {
  const docker = getDockerClient(pool);
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [`running-man.pool_id=${pool.id}`] },
  });

  const bySlot = new Map<number, (typeof containers)[number]>();
  for (const container of containers) {
    const slot = parseInt(container.Labels["running-man.slot"] ?? "0", 10);
    if (slot < 1) continue;

    // Prefer a running duplicate if an older deployment left one behind.
    const existing = bySlot.get(slot);
    if (!existing || container.State === "running") bySlot.set(slot, container);
  }
  return { docker, bySlot };
}

function tokenArchive(token: string): Buffer {
  const header = Buffer.alloc(512);
  const writeOctal = (offset: number, width: number, value: number) => {
    header.write(`${value.toString(8).padStart(width - 1, "0")}\0`, offset, width, "ascii");
  };

  header.write("github_runner_token", 0, "ascii");
  writeOctal(100, 8, 0o600);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  writeOctal(124, 12, Buffer.byteLength(token));
  writeOctal(136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header[156] = 0;
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");

  const contents = Buffer.from(token);
  const padding = Buffer.alloc((512 - (contents.length % 512)) % 512);
  return Buffer.concat([header, contents, padding, Buffer.alloc(1024)]);
}

async function createAndStartRunner(
  pool: PoolRow,
  docker: ReturnType<typeof getDockerClient>,
  slot: number,
  githubToken?: string | null
): Promise<void> {
  const token = await mintRegistrationToken(pool, githubToken);
  const name = containerName(pool.id, slot);
  const workdir = pool.runner_workdir || "/runner-work";
  const remote = Boolean(pool.docker_host);
  const tokenPath = join(tmpdir(), `running-man-token-${pool.id}-${slot}`);
  let container: ReturnType<typeof docker.getContainer> | undefined;

  try {
    if (!remote) writeFileSync(tokenPath, token, { mode: 0o600 });

    container = await docker.createContainer({
      name,
      Image: pool.runner_image,
      Env: [
        `RUNNER_URL=${pool.runner_url}`,
        `RUNNER_NAME=${pool.runner_name_prefix}-${slot}`,
        `RUNNER_SLOT=${slot}`,
        `RUNNER_LABELS=${pool.runner_labels}`,
        `RUNNER_GROUP=${pool.runner_group}`,
        `RUNNER_WORKDIR=${workdir}`,
        `DISABLE_AUTO_UPDATE=${pool.disable_update ? "1" : "0"}`,
      ],
      Labels: {
        "running-man.managed": "true",
        "running-man.pool_id": pool.id,
        "running-man.slot": String(slot),
        "com.docker.compose.container-number": String(slot),
      },
      HostConfig: {
        Binds: [
          `/var/run/docker.sock:/var/run/docker.sock`,
          ...(remote ? [] : [`${tokenPath}:/run/secrets/github_runner_token:ro`]),
          `${workdir}:${workdir}`,
        ],
        // Remote daemon APIs cannot bind files from the running-man host. Seed
        // a daemon-side tmpfs via putArchive instead. Docker has no API event
        // indicating that an arbitrary image has consumed this file, so deleting
        // it after start would race registration; tmpfs prevents disk/volume
        // persistence and is discarded when the runner stops.
        ...(remote ? { Tmpfs: { "/run/secrets": "rw,noexec,nosuid,size=64k" } } : {}),
        RestartPolicy: { Name: "unless-stopped" },
      },
    });

    if (remote) {
      await container.putArchive(tokenArchive(token), { path: "/run/secrets" });
    }
    await container.start();
  } catch (err) {
    if (container) {
      try {
        await container.remove({ force: true });
      } catch {
        // Preserve the original error when cleanup also fails.
      }
    }
    throw err;
  } finally {
    if (!remote) {
      try {
        unlinkSync(tokenPath);
      } catch {
        // Ignore cleanup errors; the file has mode 0600.
      }
    }
  }
}

async function reconcileSlots(
  pool: PoolRow,
  slots: number[],
  githubToken?: string | null
): Promise<{ started: number; alreadyRunning: number }> {
  const { docker, bySlot } = await managedContainersBySlot(pool);
  let started = 0;
  let alreadyRunning = 0;

  for (const slot of slots) {
    const existing = bySlot.get(slot);
    if (existing?.State === "running") {
      alreadyRunning++;
      continue;
    }

    if (existing) {
      try {
        await docker.getContainer(existing.Id).start();
        started++;
      } catch (err) {
        throw new Error(
          `Existing managed runner for slot ${slot} is ${existing.State} and could not be started: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
      continue;
    }

    await createAndStartRunner(pool, docker, slot, githubToken);
    started++;
  }

  return { started, alreadyRunning };
}

/** Provision runners up to desired_count, restarting stopped managed slots first. */
export async function provisionPool(pool: PoolRow, githubToken?: string | null): Promise<ProvisionResult> {
  const slots = Array.from({ length: pool.desired_count }, (_, index) => index + 1);
  const { started, alreadyRunning } = await reconcileSlots(pool, slots, githubToken);

  return {
    started,
    already_running: alreadyRunning,
    message: started
      ? `Started ${started} runner(s); ${alreadyRunning} already running`
      : `All ${alreadyRunning} runner(s) already running`,
  };
}

/** Scale pool to a new desired_count. */
export async function scalePool(
  pool: PoolRow,
  newCount: number,
  githubToken?: string | null
): Promise<ScaleResult> {
  const docker = getDockerClient(pool);
  const previous_count = pool.desired_count;

  if (newCount > previous_count) {
    const slots = Array.from({ length: newCount }, (_, index) => index + 1);
    const { started } = await reconcileSlots(pool, slots, githubToken);

    return {
      previous_count,
      new_count: newCount,
      started,
      stopped: 0,
      skipped_busy: 0,
      message: `Scaling up: starting ${started} new runner(s)`,
    };
  } else {
    // Scale down: stop idle containers from highest slot down
    const status = await getPoolStatus(pool, githubToken);
    if (!status.github_reachable) {
      throw new Error(
        `Cannot scale down while GitHub runner status is unavailable: ${status.error ?? "unknown error"}`
      );
    }
    const slotsToStop = status.runners
      .filter((r) => r.slot > newCount && !r.github_busy)
      .sort((a, b) => b.slot - a.slot);

    const busySkipped = status.runners.filter(
      (r) => r.slot > newCount && r.github_busy
    ).length;

    let stopped = 0;
    for (const runner of slotsToStop) {
      if (runner.container_id) {
        try {
          const container = docker.getContainer(runner.container_id);
          await container.stop();
          stopped++;
        } catch (err) {
          console.warn(`Failed to stop container for slot ${runner.slot}:`, err);
        }
      }
    }

    return {
      previous_count,
      new_count: newCount,
      started: 0,
      stopped,
      skipped_busy: busySkipped,
      message: `Scaling down: stopped ${stopped}, skipped ${busySkipped} busy runner(s)`,
    };
  }
}

/** Drain all idle containers. Waits for busy ones up to timeoutMinutes. */
export async function drainPool(
  pool: PoolRow,
  options: { timeoutMinutes: number; force: boolean; githubToken?: string | null }
): Promise<DrainResult> {
  const docker = getDockerClient(pool);
  const { timeoutMinutes, force, githubToken } = options;

  let stopped_immediately = 0;
  let waited_and_stopped = 0;
  let force_stopped = 0;

  const status = await getPoolStatus(pool, githubToken);
  if (!status.github_reachable) {
    if (!force) {
      return {
        stopped_immediately,
        waited_and_stopped,
        force_stopped,
        completed: false,
        message: `Drain aborted: GitHub runner status is unavailable (${status.error ?? "unknown error"}); no containers were stopped`,
      };
    }

    // Force explicitly permits stopping without knowing whether jobs are busy.
    for (const runner of status.runners) {
      if (!runner.container_id) continue;
      try {
        await docker.getContainer(runner.container_id).stop();
        force_stopped++;
      } catch (err) {
        console.warn(`Failed to force-stop container slot ${runner.slot}:`, err);
      }
    }
    return {
      stopped_immediately,
      waited_and_stopped,
      force_stopped,
      completed: true,
      message: `Force drain completed without GitHub status: ${force_stopped} runner(s) stopped`,
    };
  }

  const idleRunners = status.runners.filter(
    (r) => r.container_id && !r.github_busy
  );
  const busyRunners = status.runners.filter(
    (r) => r.container_id && r.github_busy
  );

  // Stop idle containers immediately
  for (const runner of idleRunners) {
    try {
      const container = docker.getContainer(runner.container_id!);
      await container.stop();
      stopped_immediately++;
    } catch (err) {
      console.warn(`Failed to stop idle container slot ${runner.slot}:`, err);
    }
  }

  if (force) {
    for (const runner of busyRunners) {
      try {
        const container = docker.getContainer(runner.container_id!);
        await container.stop();
        force_stopped++;
      } catch (err) {
        console.warn(`Failed to force-stop busy container slot ${runner.slot}:`, err);
      }
    }
  } else {
    const deadline = Date.now() + timeoutMinutes * 60 * 1000;
    const remaining = new Set(busyRunners.map((r) => r.slot));

    while (remaining.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      const refreshed = await getPoolStatus(pool, githubToken);
      if (!refreshed.github_reachable) {
        return {
          stopped_immediately,
          waited_and_stopped,
          force_stopped,
          completed: false,
          message: `Drain paused: GitHub runner status became unavailable (${refreshed.error ?? "unknown error"}); remaining containers were not stopped`,
        };
      }

      for (const slot of [...remaining]) {
        const runner = refreshed.runners.find((r) => r.slot === slot);
        if (!runner || !runner.github_busy) {
          remaining.delete(slot);
          if (runner?.container_id) {
            try {
              const container = docker.getContainer(runner.container_id);
              await container.stop();
              waited_and_stopped++;
            } catch {
              // ignore
            }
          }
        }
      }
    }

    // Force-stop remaining busy containers after timeout
    for (const slot of remaining) {
      const runner = status.runners.find((r) => r.slot === slot);
      if (runner?.container_id) {
        try {
          const container = docker.getContainer(runner.container_id);
          await container.stop();
          force_stopped++;
        } catch {
          // ignore
        }
      }
    }
  }

  return {
    stopped_immediately,
    waited_and_stopped,
    force_stopped,
    completed: true,
    message: `Draining: ${stopped_immediately} stopped, ${waited_and_stopped} waited, ${force_stopped} force-stopped`,
  };
}

/** Full teardown: drain, deregister from GitHub, remove containers. */
export async function deprovisionPool(
  pool: PoolRow,
  options: { force: boolean; githubToken?: string | null }
): Promise<DeprovisionResult> {
  const docker = getDockerClient(pool);

  // Drain first
  const drain = await drainPool(pool, {
    timeoutMinutes: 5,
    force: options.force,
    githubToken: options.githubToken,
  });
  if (!drain.completed) {
    throw new Error(`${drain.message}. Re-run with force=true to deprovision.`);
  }

  // Get remaining containers
  const containers = await docker.listContainers({
    all: true,
    filters: { label: [`running-man.pool_id=${pool.id}`] },
  });

  let deregistered = 0;
  let containers_removed = 0;

  let githubRunners: Awaited<ReturnType<typeof listRunners>> = [];
  try {
    githubRunners = await listRunners(pool, options.githubToken);
  } catch (err) {
    console.warn("Could not list GitHub runners for deregistration:", err);
  }

  for (const container of containers) {
    const slot = parseInt(container.Labels["running-man.slot"] ?? "0", 10);
    const expectedName = `${pool.runner_name_prefix}-${slot}`;

    const ghRunner = githubRunners.find((r) => r.name === expectedName);
    if (ghRunner) {
      try {
        await deleteRunner(pool, ghRunner.id, options.githubToken);
        deregistered++;
      } catch (err) {
        console.warn(`Failed to deregister runner ${ghRunner.name}:`, err);
      }
    }

    try {
      const c = docker.getContainer(container.Id);
      await c.remove({ force: true });
      containers_removed++;
    } catch (err) {
      console.warn(`Failed to remove container ${container.Names[0]}:`, err);
    }
  }

  return {
    deregistered,
    containers_removed,
    message: `Pool deprovisioned. Pool definition retained.`,
  };
}
