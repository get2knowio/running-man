import { getDockerClient } from "../docker/client";
import { mintRegistrationToken, listRunners, deleteRunner } from "../github/client";
import { getPoolStatus, type RunnerInstance } from "./status-helper";
import type { PoolRow } from "../db/schema";

type DockerClient = ReturnType<typeof getDockerClient>;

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
  waiting_for_busy: number;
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

/** Directory (relative to TOKEN_ARCHIVE_ROOT) holding the registration token. */
const TOKEN_DIR = "secrets";
const TOKEN_PATH = `${TOKEN_DIR}/github_runner_token`;
const TOKEN_ARCHIVE_ROOT = "/run";

function tarHeader(name: string, size: number, mode: number, typeflag: "0" | "5"): Buffer {
  const header = Buffer.alloc(512);
  const writeOctal = (offset: number, width: number, value: number) => {
    header.write(`${value.toString(8).padStart(width - 1, "0")}\0`, offset, width, "ascii");
  };

  header.write(name, 0, 100, "ascii");
  writeOctal(100, 8, mode);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  writeOctal(124, 12, size);
  writeOctal(136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

/** ustar archive containing `secrets/github_runner_token`, extracted at /run. */
function tokenArchive(token: string): Buffer {
  const contents = Buffer.from(token, "utf8");
  const padding = Buffer.alloc((512 - (contents.length % 512)) % 512);
  return Buffer.concat([
    tarHeader(`${TOKEN_DIR}/`, 0, 0o700, "5"),
    tarHeader(TOKEN_PATH, contents.length, 0o600, "0"),
    contents,
    padding,
    Buffer.alloc(1024),
  ]);
}

/**
 * Ensures the runner image is present on the target daemon. running-man never
 * builds runner images, so a host that has not pulled the image yet would
 * otherwise fail container creation with "No such image".
 */
async function ensureImage(docker: DockerClient, image: string): Promise<void> {
  try {
    await docker.getImage(image).inspect();
    return;
  } catch {
    // Not present on this daemon — pull it below.
  }

  const stream = await docker.pull(image);
  await new Promise<void>((resolve, reject) => {
    (docker.modem as {
      followProgress(
        s: NodeJS.ReadableStream,
        onFinished: (err: Error | null) => void
      ): void;
    }).followProgress(stream, (err) => (err ? reject(err) : resolve()));
  });
}

async function createAndStartRunner(
  pool: PoolRow,
  docker: DockerClient,
  slot: number,
  registrationToken: string
): Promise<void> {
  const name = containerName(pool.id, slot);
  const workdir = pool.runner_workdir || "/runner-work";
  let container: ReturnType<typeof docker.getContainer> | undefined;

  try {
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
          `${workdir}:${workdir}`,
        ],
        RestartPolicy: { Name: "unless-stopped" },
      },
    });

    // Seed the registration token through the Docker API rather than a bind
    // mount: bind sources are resolved on the *daemon's* filesystem, so a path
    // written inside the running-man container does not exist for either a
    // local or a remote daemon. Writing before start also avoids racing the
    // entrypoint, and a tmpfs at this path would mask the copied file.
    await container.putArchive(tokenArchive(registrationToken), {
      path: TOKEN_ARCHIVE_ROOT,
    });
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

  // A registration token is valid for an hour and may register many runners, so
  // mint one per reconcile pass instead of one per slot (FR-003).
  let registrationToken: string | null = null;
  if (slots.some((slot) => !bySlot.has(slot))) {
    await ensureImage(docker, pool.runner_image);
    registrationToken = await mintRegistrationToken(pool, githubToken);
  }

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

    await createAndStartRunner(pool, docker, slot, registrationToken!);
    started++;
  }

  return { started, alreadyRunning };
}

/** Stops each runner's container, tolerating individual failures. */
async function stopRunnerContainers(
  docker: DockerClient,
  runners: RunnerInstance[],
  label: string
): Promise<number> {
  let stopped = 0;
  for (const runner of runners) {
    if (!runner.container_id) continue;
    try {
      await docker.getContainer(runner.container_id).stop();
      stopped++;
    } catch (err) {
      console.warn(`Failed to ${label} container for slot ${runner.slot}:`, err);
    }
  }
  return stopped;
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

    const stopped = await stopRunnerContainers(docker, slotsToStop, "stop");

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

/**
 * Polls GitHub until each busy runner goes idle (or the deadline passes), then
 * stops its container. Runs to completion in the background for the drain
 * endpoint, and is awaited by deprovision.
 */
async function waitForBusyThenStop(
  pool: PoolRow,
  docker: DockerClient,
  busyRunners: RunnerInstance[],
  deadline: number,
  githubToken?: string | null
): Promise<{ waited_and_stopped: number; force_stopped: number; completed: boolean; message: string }> {
  let waited_and_stopped = 0;
  let force_stopped = 0;
  const remaining = new Map(busyRunners.map((r) => [r.slot, r]));

  while (remaining.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const refreshed = await getPoolStatus(pool, githubToken);
    if (!refreshed.github_reachable) {
      return {
        waited_and_stopped,
        force_stopped,
        completed: false,
        message: `Drain paused: GitHub runner status became unavailable (${refreshed.error ?? "unknown error"}); ${remaining.size} container(s) were not stopped`,
      };
    }

    for (const slot of [...remaining.keys()]) {
      const runner = refreshed.runners.find((r) => r.slot === slot);
      // Track the latest container id so a post-timeout stop targets the
      // container that is actually running now.
      if (runner?.container_id) remaining.set(slot, runner);
      if (!runner || !runner.github_busy) {
        const target = runner ?? remaining.get(slot);
        remaining.delete(slot);
        if (target) {
          waited_and_stopped += await stopRunnerContainers(docker, [target], "stop drained");
        }
      }
    }
  }

  // Timeout reached — force-stop whatever is still busy.
  force_stopped = await stopRunnerContainers(docker, [...remaining.values()], "force-stop");

  return {
    waited_and_stopped,
    force_stopped,
    completed: true,
    message: `Drain finished: ${waited_and_stopped} waited, ${force_stopped} force-stopped`,
  };
}

/**
 * Drain all idle containers. Busy containers are waited on for up to
 * `timeoutMinutes`; by default that wait happens in the background so the HTTP
 * request can return 202 immediately (see contracts/api.md). Callers that need
 * the final counts (deprovision) pass `waitInBackground: false`.
 */
export async function drainPool(
  pool: PoolRow,
  options: {
    timeoutMinutes: number;
    force: boolean;
    githubToken?: string | null;
    waitInBackground?: boolean;
  }
): Promise<DrainResult> {
  const docker = getDockerClient(pool);
  const { timeoutMinutes, force, githubToken } = options;
  const waitInBackground = options.waitInBackground ?? true;

  const status = await getPoolStatus(pool, githubToken);
  if (!status.github_reachable) {
    if (!force) {
      return {
        stopped_immediately: 0,
        waiting_for_busy: 0,
        waited_and_stopped: 0,
        force_stopped: 0,
        completed: false,
        message: `Drain aborted: GitHub runner status is unavailable (${status.error ?? "unknown error"}); no containers were stopped`,
      };
    }

    // Force explicitly permits stopping without knowing whether jobs are busy.
    const force_stopped = await stopRunnerContainers(docker, status.runners, "force-stop");
    return {
      stopped_immediately: 0,
      waiting_for_busy: 0,
      waited_and_stopped: 0,
      force_stopped,
      completed: true,
      message: `Force drain completed without GitHub status: ${force_stopped} runner(s) stopped`,
    };
  }

  const idleRunners = status.runners.filter((r) => r.container_id && !r.github_busy);
  const busyRunners = status.runners.filter((r) => r.container_id && r.github_busy);

  const stopped_immediately = await stopRunnerContainers(docker, idleRunners, "stop idle");

  if (force) {
    const force_stopped = await stopRunnerContainers(docker, busyRunners, "force-stop busy");
    return {
      stopped_immediately,
      waiting_for_busy: 0,
      waited_and_stopped: 0,
      force_stopped,
      completed: true,
      message: `Draining: ${stopped_immediately} stopped, ${force_stopped} force-stopped`,
    };
  }

  if (busyRunners.length === 0) {
    return {
      stopped_immediately,
      waiting_for_busy: 0,
      waited_and_stopped: 0,
      force_stopped: 0,
      completed: true,
      message: `Draining: ${stopped_immediately} stopped, 0 waiting`,
    };
  }

  const deadline = Date.now() + timeoutMinutes * 60 * 1000;

  if (waitInBackground) {
    void waitForBusyThenStop(pool, docker, busyRunners, deadline, githubToken).catch((err) =>
      console.warn(`Background drain for pool ${pool.id} failed:`, err)
    );
    return {
      stopped_immediately,
      waiting_for_busy: busyRunners.length,
      waited_and_stopped: 0,
      force_stopped: 0,
      completed: true,
      message: `Draining: ${stopped_immediately} stopped, ${busyRunners.length} waiting (timeout: ${timeoutMinutes} min)`,
    };
  }

  const waited = await waitForBusyThenStop(pool, docker, busyRunners, deadline, githubToken);
  return {
    stopped_immediately,
    waiting_for_busy: busyRunners.length,
    waited_and_stopped: waited.waited_and_stopped,
    force_stopped: waited.force_stopped,
    completed: waited.completed,
    message: `Draining: ${stopped_immediately} stopped, ${waited.message}`,
  };
}

/**
 * Full teardown: drain, deregister from GitHub, remove containers. Returns as
 * soon as the pool has no busy runners left to wait on; when jobs are still
 * running the remaining teardown continues in the background (202 semantics).
 */
export async function deprovisionPool(
  pool: PoolRow,
  options: { force: boolean; timeoutMinutes?: number; githubToken?: string | null }
): Promise<DeprovisionResult> {
  const timeoutMinutes = options.timeoutMinutes ?? 30;
  const status = await getPoolStatus(pool, options.githubToken);
  const busy = status.github_reachable
    ? status.runners.filter((r) => r.container_id && r.github_busy).length
    : 0;

  if (busy > 0 && !options.force) {
    void completeDeprovision(pool, { ...options, timeoutMinutes }).catch((err) =>
      console.warn(`Background deprovision for pool ${pool.id} failed:`, err)
    );
    return {
      deregistered: 0,
      containers_removed: 0,
      message: `Deprovision started: waiting for ${busy} busy runner(s) to finish (timeout: ${timeoutMinutes} min). Pool definition retained.`,
    };
  }

  return completeDeprovision(pool, { ...options, timeoutMinutes });
}

async function completeDeprovision(
  pool: PoolRow,
  options: { force: boolean; timeoutMinutes: number; githubToken?: string | null }
): Promise<DeprovisionResult> {
  const docker = getDockerClient(pool);

  const drain = await drainPool(pool, {
    timeoutMinutes: options.timeoutMinutes,
    force: options.force,
    githubToken: options.githubToken,
    waitInBackground: false,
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

  // Every slot this pool has ever owned, so registrations whose container was
  // already removed are still cleaned up (SC-004: zero stale entries).
  const slots = new Set<number>();
  for (let slot = 1; slot <= pool.desired_count; slot++) slots.add(slot);
  for (const container of containers) {
    const slot = parseInt(container.Labels["running-man.slot"] ?? "0", 10);
    if (slot > 0) slots.add(slot);
  }

  for (const slot of slots) {
    const expectedName = `${pool.runner_name_prefix}-${slot}`;
    const ghRunner = githubRunners.find((r) => r.name === expectedName);
    if (!ghRunner) continue;
    try {
      await deleteRunner(pool, ghRunner.id, options.githubToken);
      deregistered++;
    } catch (err) {
      console.warn(`Failed to deregister runner ${ghRunner.name}:`, err);
    }
  }

  for (const container of containers) {
    try {
      await docker.getContainer(container.Id).remove({ force: true });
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
