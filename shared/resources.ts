/**
 * What each runner container is given, and how it is confined. Set on each host by
 * its owner and by nothing else; the server only shows what each host reports.
 * Pure: the caller does all I/O.
 */

export const DEFAULT_PIDS_LIMIT = 4096;
export const MIN_PIDS_LIMIT = 64;
export const MAX_PIDS_LIMIT = 4_194_304;
/** Whole CPUs only: each runner is pinned to its own range of them. */
export const MAX_CPUS = 1024;
/** The least memory `docker run --memory` accepts. */
export const MIN_MEMORY_BYTES = 6 * 1024 * 1024;
export const MAX_MEMORY_BYTES = 2 ** 50;

export interface RunnerLimits {
  /** Whole CPUs for each runner; null for no limit. */
  cpus: number | null;
  /** Memory for each runner, with no swap on top; null for no limit. */
  memoryBytes: number | null;
  /** The most processes and threads in one runner. */
  pidsLimit: number;
  /** No new privileges and no capabilities. Off for jobs that need `sudo`. */
  hardened: boolean;
  /**
   * Whether a runner with a CPU limit is told the number in `CPU_HINT_VARIABLES`. Absent means on: the
   * stored file holds it only when it is off, and a worker reports it (true or false) only with a CPU
   * limit. A worker before the one that added it never sends it, and a server before then drops it.
   */
  cpuHints?: boolean;
}

export const DEFAULT_RUNNER_LIMITS: RunnerLimits = { cpus: null, memoryBytes: null, pidsLimit: DEFAULT_PIDS_LIMIT, hardened: true };

const whole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

export const isCpuCount = (value: unknown): value is number => whole(value, 1, MAX_CPUS);
export const isMemoryBytes = (value: unknown): value is number => whole(value, MIN_MEMORY_BYTES, MAX_MEMORY_BYTES);
export const isPidsLimit = (value: unknown): value is number => whole(value, MIN_PIDS_LIMIT, MAX_PIDS_LIMIT);

/** Coerces untrusted JSON; null when it is not a complete, valid description. */
export function parseRunnerLimits(input: unknown): RunnerLimits | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { cpus, memoryBytes, pidsLimit, hardened, cpuHints } = input as Record<string, unknown>;
  if (cpus !== null && !isCpuCount(cpus)) return null;
  if (memoryBytes !== null && !isMemoryBytes(memoryBytes)) return null;
  if (!isPidsLimit(pidsLimit) || typeof hardened !== "boolean") return null;
  if (cpuHints !== undefined && typeof cpuHints !== "boolean") return null;
  return { cpus, memoryBytes, pidsLimit, hardened, ...(cpuHints === undefined ? {} : { cpuHints }) };
}

/**
 * The variables a runner with a CPU limit is started with, each set to the number of CPUs it is given.
 *
 * Why: `--cpus` and `--cpuset-cpus` change what a process may use (its affinity, and so `nproc`), not what
 * the system says it has: `/proc/cpuinfo`, `sysconf(_SC_NPROCESSORS_ONLN)` and whatever reads them still
 * count every CPU of the container engine. A tool that sizes itself from those starts more workers than the
 * runner has CPUs or memory for.
 *
 * A reviewed list, not a setting. What may be on it: a variable whose whole meaning is "how many workers to
 * use where none was asked for", which its tool reads as a default (an explicit number in the job still
 * wins), and whose tool would otherwise count the system's CPUs. A tool that already counts from affinity
 * needs none; a variable that turns a serial default into a parallel one (`MAKEFLAGS`) or that overrides
 * what the job configured is never added. docs/mac-worker.md names what was considered and left out.
 */
export const CPU_HINT_VARIABLES: ReadonlyArray<{ name: string; reason: string; source: string }> = [
  {
    name: "PYTEST_XDIST_AUTO_NUM_WORKERS",
    reason: "pytest-xdist `-n auto` asks psutil first where it is installed, and psutil counts the system's CPUs; this is read before that. `-n 4` is untouched.",
    source: "pytest-xdist src/xdist/plugin.py, `pytest_xdist_auto_num_workers`: the variable is the first thing consulted (3.6.1, 3.8.0 and master)",
  },
];

/** Whether hints are on: they are unless the host's owner turned them off. */
export const cpuHintsOn = (limits: RunnerLimits): boolean => limits.cpuHints !== false;

/**
 * The number a hint carries: the CPUs the runner is given, as a whole number of at least 1. A limit is
 * whole today (`isCpuCount`); a fraction, should one ever be allowed, is rounded up — 1.5 CPUs run 2 workers.
 */
export const cpuHintCount = (cpus: number): number => Math.max(1, Math.ceil(cpus));

/** What a runner's environment is given: nothing without a CPU limit, or with hints off. */
export function cpuHintEnvironment(limits: RunnerLimits): Array<[name: string, value: string]> {
  if (limits.cpus === null || !cpuHintsOn(limits)) return [];
  const value = String(cpuHintCount(limits.cpus));
  return CPU_HINT_VARIABLES.map(({ name }) => [name, value]);
}

/**
 * The limits as a worker says them, to its owner and to the server: with a CPU limit, whether hints are on
 * is said outright; without one there is nothing to hint, and nothing is added.
 */
export const withCpuHints = (limits: RunnerLimits): RunnerLimits => {
  const { cpuHints: _stored, ...rest } = limits;
  return limits.cpus === null ? rest : { ...rest, cpuHints: cpuHintsOn(limits) };
};

/**
 * The limits as they are stored: hints are written only when off, so the file of a host that never
 * turned them off is what it was before there were any.
 */
export const storedRunnerLimits = (limits: RunnerLimits): RunnerLimits => {
  const { cpuHints, ...rest } = limits;
  return cpuHints === false ? { ...rest, cpuHints: false } : rest;
};

const UNITS: Record<string, number> = { "": 1, b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 };

/** `8g`, `512m`, `8GiB`, `8589934592`: binary units, as Docker reads them. Null when it is not a size. */
export function parseMemory(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*(?:([kmgt])(?:i?b)?|b)?$/i.exec(text.trim());
  if (!match) return null;
  const bytes = Number(match[1]) * UNITS[(match[2] ?? "").toLowerCase()]!;
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** Exact where it is a whole number of the unit, otherwise to one decimal. */
export function formatBytes(bytes: number): string {
  for (const [unit, size] of [["GiB", 1024 ** 3], ["MiB", 1024 ** 2]] as const) {
    if (bytes >= size) return `${Number.isInteger(bytes / size) ? bytes / size : (bytes / size).toFixed(1)} ${unit}`;
  }
  return `${bytes} bytes`;
}

/** "4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes". */
export function runnerLimitsText(limits: RunnerLimits): string {
  const cpus = limits.cpus === null ? "no CPU limit" : `${limits.cpus} CPU${limits.cpus === 1 ? "" : "s"}`;
  const memory = limits.memoryBytes === null ? "no memory limit" : `${formatBytes(limits.memoryBytes)}, no swap`;
  return `${cpus}, ${memory}, ${limits.pidsLimit} processes; hardened: ${limits.hardened ? "yes" : "no"}`;
}

/**
 * "CPU hints: on (4)" or "CPU hints: off", of limits that say so (`withCpuHints`). Null where there is no
 * CPU limit, and where it was not said: a worker from before there were hints gives its runners none, and
 * nothing is claimed for it.
 */
export function cpuHintsText(limits: RunnerLimits): string | null {
  if (limits.cpus === null || limits.cpuHints === undefined) return null;
  return `CPU hints: ${limits.cpuHints ? `on (${cpuHintCount(limits.cpus)})` : "off"}`;
}

/** The same, as one line of the worker's output. */
export const describeRunnerLimits = (limits: RunnerLimits): string => `Per runner: ${runnerLimitsText(limits)}`;

/** The CPUs of one slot of this width, first and last. Slot 0 has the first `cpus`, slot 1 the next, and so on. */
const slotRange = (slot: number, cpus: number): [number, number] => [slot * cpus, slot * cpus + cpus - 1];

/** The CPUs of one slot, as `--cpuset-cpus` names them. */
export function cpusetFor(slot: number, cpus: number): string {
  const [first, last] = slotRange(slot, cpus);
  return first === last ? String(first) : `${first}-${last}`;
}

/**
 * The CPUs a container is pinned to, as the engine says them (`HostConfig.CpusetCpus`): `0-3`, `4`,
 * `0-1,4`. Empty: pinned to none. Null when it is not such a list.
 */
export function parseCpuset(text: string): number[] | null {
  const cpus: number[] = [];
  for (const part of text.trim() === "" ? [] : text.trim().split(",")) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part.trim());
    if (!match) return null;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (last < first || last - first > MAX_CPUS * MAX_CPUS) return null;
    for (let cpu = first; cpu <= last; cpu++) cpus.push(cpu);
  }
  return cpus;
}

/** A runner container that is here, or a launch that is about to make one. */
export interface HeldSlot {
  /** The slot it is marked with; null when it carries no mark. */
  slot: number | null;
  /** The CPUs it is pinned to, as the engine says; null when the engine was not asked or did not say. */
  cpus: number[] | null;
}

/**
 * The slot for the next runner. With no CPU limit, the lowest slot nobody holds. With one, the lowest
 * such slot whose CPUs, `cpus` wide, are held by nobody either: what counts is what each container is
 * really pinned to, so a runner started when `--cpus` had another value keeps the CPUs it has, and the
 * next one is given others. A container whose CPUs are not known is taken to hold its slot's, at this width.
 */
export function placeSlot(held: readonly HeldSlot[], cpus: number | null): number {
  const slots = new Set(held.flatMap((one) => (one.slot === null ? [] : [one.slot])));
  if (cpus === null) return freeSlot(slots);
  const taken = new Set<number>();
  for (const one of held) {
    if (one.cpus !== null) for (const cpu of one.cpus) taken.add(cpu);
    else if (one.slot !== null) for (let [cpu, last] = slotRange(one.slot, cpus); cpu <= last; cpu++) taken.add(cpu);
  }
  const highest = Math.max(-1, ...taken);
  for (let slot = 0; ; slot++) {
    if (slots.has(slot)) continue;
    const [first, last] = slotRange(slot, cpus);
    // Past everything held, the first free slot is free of everything.
    if (first > highest) return slot;
    let free = true;
    for (let cpu = first; cpu <= last && free; cpu++) free = !taken.has(cpu);
    if (free) return slot;
  }
}

/** What the container engine has, as `docker info` reports it. Null where it did not say. */
export interface EngineCapacity {
  cpus: number | null;
  memoryBytes: number | null;
}

/**
 * Why the engine cannot carry these limits for this many runners at once; null
 * when it can. A limit that is not set asks nothing of the engine.
 */
export function capacityRefusal(limits: RunnerLimits, slots: number, engine: EngineCapacity): string | null {
  if (limits.cpus !== null) {
    if (engine.cpus === null) return "The container engine did not say how many CPUs it has (docker info), so the CPU limit cannot be checked.";
    if (limits.cpus > engine.cpus) {
      return `Each runner is given ${limits.cpus} CPUs, but the container engine has ${engine.cpus}. Set fewer with \`running-man-worker resources --cpus <n>\`, or give the engine more.`;
    }
    if (slots * limits.cpus > engine.cpus) {
      return `${slots} runners at once with ${limits.cpus} CPU${limits.cpus === 1 ? "" : "s"} each need ${slots * limits.cpus} CPUs, but the container engine has ${engine.cpus}. Lower \`running-man-worker limit\` or \`resources --cpus\`, or give the engine more.`;
    }
  }
  if (limits.memoryBytes !== null) {
    if (engine.memoryBytes === null) return "The container engine did not say how much memory it has (docker info), so the memory limit cannot be checked.";
    if (limits.memoryBytes > engine.memoryBytes) {
      return `Each runner is given ${formatBytes(limits.memoryBytes)} of memory, but the container engine has ${formatBytes(engine.memoryBytes)}. Set less with \`running-man-worker resources --memory <size>\`, or give the engine more.`;
    }
  }
  return null;
}

/** Said, not refused: a memory limit is a ceiling, and runners rarely all reach it together. */
export function capacityNote(limits: RunnerLimits, slots: number, engine: EngineCapacity): string | null {
  if (limits.memoryBytes === null || engine.memoryBytes === null || slots * limits.memoryBytes <= engine.memoryBytes) return null;
  return `${slots} runners at once with ${formatBytes(limits.memoryBytes)} each could ask for ${formatBytes(slots * limits.memoryBytes)}, and the container engine has ${formatBytes(engine.memoryBytes)}. Each stays within its own limit, but together they can exhaust the engine.`;
}

/** The lowest slot nobody holds. */
export function freeSlot(taken: Iterable<number>): number {
  const held = new Set(taken);
  let slot = 0;
  while (held.has(slot)) slot++;
  return slot;
}

/** Whether an image's configured user (`Config.User`) is root: empty, `0`, `root`, with or without a group. */
export const isRootUser = (user: string): boolean => ["", "0", "root"].includes(user.split(":")[0]!.trim());

/**
 * The user the runner image runs as, in words, beside "hardened: yes/no": with hardening on, what a job
 * can do depends on it. `hardened` null: the host has not said.
 */
export function imageUserText(user: string, hardened: boolean | null): string {
  if (!isRootUser(user)) return `${user} (not root)`;
  const named = user === "" ? "the image names no user" : `"${user}"`;
  const effect = hardened === null ? "" : hardened ? "; hardening takes root's capabilities away" : "; hardening is off, so it keeps root's usual capabilities";
  return `root (${named})${effect}`;
}

/** The first worker that says what each runner is given. */
export const MIN_LIMITS_WORKER = [0, 5, 1] as const;

/**
 * Whether a worker of this version reports its per-runner limits whenever it can read
 * them: from such a worker, no report means it cannot, and that it starts nothing.
 */
export function reportsRunnerLimits(version: string | null | undefined): boolean {
  const given = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "")?.slice(1).map(Number);
  if (!given) return false;
  for (let i = 0; i < 3; i++) {
    if (given[i] !== MIN_LIMITS_WORKER[i]) return given[i]! > MIN_LIMITS_WORKER[i]!;
  }
  return true;
}
