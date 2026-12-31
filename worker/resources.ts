/**
 * What each runner on this machine is given, and whether it is hardened: set on the
 * machine by its owner and by nothing else, like the limit. The same on macOS and on
 * Linux, and each host's own: `~/.config/running-man/resources.json`, beside the
 * pairing (on Linux under `$XDG_CONFIG_HOME` when that is set), readable only by its owner.
 */
import { readFile } from "fs/promises";
import { join } from "path";
import {
  DEFAULT_RUNNER_LIMITS,
  isCpuCount,
  isMemoryBytes,
  isPidsLimit,
  storedRunnerLimits,
  type EngineCapacity,
  type RunnerLimits,
} from "../shared/resources";
import type { Docker } from "./docker";
import { directory, writePrivate } from "./state";

export const resourcesPath = (home: string) => join(directory(home), "resources.json");

const KEYS = new Set(["cpus", "memoryBytes", "pidsLimit", "hardened", "cpuHints"]);

export interface StoredResources {
  limits: RunnerLimits;
  /**
   * Why the file could not be used. Nothing is started while this is so: a limit
   * that cannot be read must not be taken for no limit.
   */
  problem?: string;
}

/** Absent reads as the defaults: hardened, no CPU or memory limit. */
export async function readResources(home: string): Promise<StoredResources> {
  const path = resourcesPath(home);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { limits: DEFAULT_RUNNER_LIMITS };
    return { limits: DEFAULT_RUNNER_LIMITS, problem: `Could not read ${path}. Fix or delete it; no runner is started until then.` };
  }
  try {
    const stored = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof stored === "object" && stored !== null && !Array.isArray(stored)) {
      const { cpus = null, memoryBytes = null, pidsLimit = DEFAULT_RUNNER_LIMITS.pidsLimit, hardened = true, cpuHints = true } = stored;
      // A name this worker does not know (`memory`, written by hand) would otherwise be a limit that is silently not applied.
      const known = Object.keys(stored).every((key) => KEYS.has(key));
      const valid =
        known &&
        (cpus === null || isCpuCount(cpus)) &&
        (memoryBytes === null || isMemoryBytes(memoryBytes)) &&
        isPidsLimit(pidsLimit) &&
        typeof hardened === "boolean" &&
        typeof cpuHints === "boolean";
      if (valid) return { limits: storedRunnerLimits({ cpus, memoryBytes, pidsLimit, hardened, cpuHints } as RunnerLimits) };
    }
  } catch {
    // Reported below.
  }
  return {
    limits: DEFAULT_RUNNER_LIMITS,
    problem: `${path} does not hold valid runner limits. Set them again with \`running-man-worker resources\`, or delete the file; no runner is started until then.`,
  };
}

export const writeResources = (home: string, limits: RunnerLimits): Promise<void> => writePrivate(home, resourcesPath(home), storedRunnerLimits(limits));

/** The engine's CPUs and memory, asked of the engine. Null where it did not answer or did not say. */
export async function measureCapacity(docker: Docker): Promise<EngineCapacity> {
  const info = await docker.info();
  let parsed: Record<string, unknown> = {};
  try {
    const value = info.exitCode === 0 ? JSON.parse(info.stdout) : null;
    if (typeof value === "object" && value !== null) parsed = value;
  } catch {
    // Nothing was said.
  }
  const positive = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : null);
  return { cpus: positive(parsed.NCPU), memoryBytes: positive(parsed.MemTotal) };
}

/**
 * `Config.User` of an inspected image. An image with no USER instruction has an empty or absent value:
 * the engine runs it as root, and that is said as empty. Null when the image's configuration cannot be read.
 */
export function imageUserOf(inspected: Record<string, unknown>): string | null {
  const config = inspected.Config;
  if (typeof config !== "object" || config === null) return null;
  const user = (config as Record<string, unknown>).User;
  return user === undefined || user === null ? "" : typeof user === "string" ? user.slice(0, 100) : null;
}

/**
 * The user an image is configured to run as (`Config.User`), read from the image and
 * never from its name. Empty means root. Null when it cannot be read.
 */
export async function measureImageUser(docker: Docker, ref: string): Promise<string | null> {
  const inspected = await docker.imageInspect(ref);
  if (inspected.exitCode !== 0) return null;
  try {
    const parsed = JSON.parse(inspected.stdout);
    const image = Array.isArray(parsed) ? parsed[0] : parsed;
    return typeof image === "object" && image !== null ? imageUserOf(image as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
