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
 * One exception, decided by the owner and said at its entry: `PYTHON_CPU_COUNT`.
 */
export const CPU_HINT_VARIABLES: ReadonlyArray<{ name: string; reason: string; source: string }> = [
  {
    name: "PYTEST_XDIST_AUTO_NUM_WORKERS",
    reason: "pytest-xdist `-n auto` asks psutil first where it is installed, and psutil counts the system's CPUs; this is read before that. `-n 4` is untouched.",
    source: "pytest-xdist src/xdist/plugin.py, `pytest_xdist_auto_num_workers`: the variable is the first thing consulted (3.6.1, 3.8.0 and master)",
  },
  {
    // The one entry that is more than a default number of workers, added by the owner's decision: it changes what
    // `os.cpu_count()` answers to every Python program of the job, which is a statement about the machine. It is
    // the statement these runners want made: `multiprocessing`, `concurrent.futures` and whatever else sizes itself
    // from that call then count the runner's CPUs, not the engine's.
    name: "PYTHON_CPU_COUNT",
    reason: "Python 3.13 and later: `os.cpu_count()` (and `os.process_cpu_count()`, `multiprocessing.cpu_count()`) return this number in place of the system's CPUs. `-X cpu_count=<n>` on a job's own command line still wins; a Python before 3.13 does not read it, and counts as it did.",
    source: "CPython 3.13 Doc/using/cmdline.rst (`PYTHON_CPU_COUNT`, `-X cpu_count`; added in 3.13), Doc/library/os.rst (`cpu_count`, `process_cpu_count`), Python/initconfig.c `config_init_cpu_count`: the variable is read first, then the option",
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

// ── A host whose runners have no CPU or no memory limit ─────────────────────────────────────

/** The stable code `check --json` carries for it. */
export const RUNNER_LIMIT_ABSENT = "runner_limit_absent";

export interface LimitAbsence {
  code: typeof RUNNER_LIMIT_ABSENT;
  /** A warning where more than one runner may run at once; with one at a time there is nobody else to starve. */
  level: "warning" | "note";
  missing: Array<"cpus" | "memory">;
  /** The command that sets what is missing, with placeholders: the numbers are the owner's to choose. */
  command: string;
  text: string;
}

/**
 * What to say of limits that leave CPU, memory or both unbounded; null when both are set. Of what the host
 * itself says only: `limits` is its stored setting or its report, `maxRunners` the most it allows at once.
 */
export function limitAbsence(limits: Pick<RunnerLimits, "cpus" | "memoryBytes">, maxRunners: number): LimitAbsence | null {
  const missing: LimitAbsence["missing"] = [...(limits.cpus === null ? (["cpus"] as const) : []), ...(limits.memoryBytes === null ? (["memory"] as const) : [])];
  if (missing.length === 0) return null;
  const what = missing.length === 2 ? "no CPU limit and no memory limit" : missing[0] === "cpus" ? "no CPU limit" : "no memory limit";
  const taken = missing.length === 2 ? "the CPUs and the memory" : missing[0] === "cpus" ? "the CPUs" : "the memory";
  const command = `running-man-worker resources${limits.cpus === null ? " --cpus <n>" : ""}${limits.memoryBytes === null ? " --memory <size>" : ""}`;
  const hints = limits.cpus === null ? " CPU hints do nothing without a CPU limit." : "";
  if (maxRunners > 1) {
    return {
      code: RUNNER_LIMIT_ABSENT,
      level: "warning",
      missing,
      command,
      text: `Runners have ${what}: with up to ${maxRunners} at once, one job can take ${taken} the others and the machine need.${hints} Set it with \`${command}\`.`,
    };
  }
  return {
    code: RUNNER_LIMIT_ABSENT,
    level: "note",
    missing,
    command,
    text: `Runners have ${what}. With one runner at a time no other job is starved; set it with \`${command}\` before the maximum is raised.`,
  };
}

// ── What every kind of runner reserves together ─────────────────────────────────────────────

/** One kind of runner on a host: the most of it at once, and what each is given. */
export interface ReservedKind {
  /** The launch method (`docker-container`, `sbx-sandbox`, `tart-vm`): what tells one kind from another. It says no operating system and no architecture. */
  method: string;
  /** The most of this kind at once. */
  max: number;
  /** CPUs for each; null where none is set, or the kind does not say. */
  cpus: number | null;
  /** Memory for each; null where none is set, or it could not be read. */
  memoryBytes: number | null;
  /**
   * Memory all of this kind can hold together; null where nothing bounds it. Not always `max × memoryBytes`:
   * container runners with no limit of their own are still bounded by a container engine that has less than the host.
   */
  totalMemoryBytes: number | null;
}

/** The kinds a host has, with what the machine itself has. Reported by the host; shown, never decided on. */
export interface Reserved {
  kinds: ReservedKind[];
  /** The machine's own CPUs and memory; null where it was not measured. */
  hostCpus: number | null;
  hostMemoryBytes: number | null;
}

export const MAX_RESERVED_KINDS = 8;
/** Above this share of the host's memory, what the kinds reserve together is warned of. */
export const RESERVED_SHARE = 0.75;

const sizeOrNull = (value: unknown, max: number): value is number | null => value === null || whole(value, 1, max);

/** Coerces untrusted JSON; null when it is not a complete, valid description. */
export function parseReserved(input: unknown): Reserved | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { kinds, hostCpus, hostMemoryBytes } = input as Record<string, unknown>;
  if (!Array.isArray(kinds) || kinds.length > MAX_RESERVED_KINDS) return null;
  if (!sizeOrNull(hostCpus, MAX_CPUS) || !sizeOrNull(hostMemoryBytes, MAX_MEMORY_BYTES)) return null;
  const out: ReservedKind[] = [];
  for (const entry of kinds) {
    if (typeof entry !== "object" || entry === null) return null;
    const { method, max, cpus, memoryBytes, totalMemoryBytes } = entry as Record<string, unknown>;
    if (typeof method !== "string" || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(method)) return null;
    if (!whole(max, 0, 64) || !sizeOrNull(cpus, MAX_CPUS) || !sizeOrNull(memoryBytes, MAX_MEMORY_BYTES) || !sizeOrNull(totalMemoryBytes, MAX_MEMORY_BYTES)) return null;
    if (out.some((kind) => kind.method === method)) return null;
    out.push({ method, max, cpus, memoryBytes, totalMemoryBytes });
  }
  return { kinds: out, hostCpus, hostMemoryBytes };
}

/** A kind as a person names it, from its launch method. */
export function reservedKindName(method: string): string {
  return method === "docker-container" ? "container runners" : method === "sbx-sandbox" ? "engine runners" : method === "tart-vm" ? "macOS guests" : method;
}

/**
 * What container runners can hold together: their own limit times the most of them, and never more than the
 * engine has. With no limit of their own they are bounded only where the engine has less than the host (a
 * virtual machine of its own, as on a Mac); where the engine is the host, nothing bounds them.
 */
export function containerReserve(perRunnerBytes: number | null, max: number, engineBytes: number | null, hostBytes: number | null): number | null {
  if (max === 0) return 0;
  if (perRunnerBytes !== null) return Math.min(perRunnerBytes * max, engineBytes ?? Infinity);
  return engineBytes !== null && hostBytes !== null && engineBytes < hostBytes ? engineBytes : null;
}

export interface ReservedSum {
  /** The memory of every kind that is bounded, together. */
  memoryBytes: number;
  /** CPUs of every kind that says how many, together. */
  cpus: number;
  /** The kinds nothing bounds: the sum is then the least the host is asked for, not the most. */
  unbounded: string[];
  /** Said where the bounded kinds together pass `RESERVED_SHARE` of the host's memory; null otherwise, and where the host's memory is not known. */
  warning: string | null;
}

/** One sum over every kind, against what the host has. */
export function reservedSum(reserved: Reserved): ReservedSum {
  const counted = reserved.kinds.filter((kind) => kind.max > 0);
  const bounded = counted.filter((kind) => kind.totalMemoryBytes !== null && kind.totalMemoryBytes > 0);
  const memoryBytes = bounded.reduce((total, kind) => total + kind.totalMemoryBytes!, 0);
  const cpus = counted.reduce((total, kind) => total + (kind.cpus ?? 0) * kind.max, 0);
  const unbounded = counted.filter((kind) => kind.totalMemoryBytes === null).map((kind) => reservedKindName(kind.method));
  const host = reserved.hostMemoryBytes;
  const over = host !== null && memoryBytes > host * RESERVED_SHARE;
  const names = bounded.map((kind) => `${reservedKindName(kind.method)} ${formatBytes(kind.totalMemoryBytes!)}`).join(", ");
  return {
    memoryBytes,
    cpus,
    unbounded,
    warning: over
      ? `At their maximums the kinds of runner on this host reserve ${formatBytes(memoryBytes)} of memory together (${names}), more than three quarters of the host's ${formatBytes(host)}. Lower a maximum (\`running-man-worker limit\`) or what each is given.`
      : null,
  };
}

/** "24 GiB of 32 GiB" — and what the sum leaves out. One line, for a host card and for `status`. */
export function reservedText(reserved: Reserved): string {
  const sum = reservedSum(reserved);
  const held = sum.memoryBytes === 0 ? "nothing bounded" : formatBytes(sum.memoryBytes);
  const of = reserved.hostMemoryBytes === null ? "(the host's memory was not measured)" : `of the host's ${formatBytes(reserved.hostMemoryBytes)}`;
  const open = sum.unbounded.length ? `; not in the sum: ${sum.unbounded.join(" and ")}, which no memory limit bounds` : "";
  return `${held} ${of}${open}`;
}

/** The table `resources` prints: per kind its maximum and what each is given, then the total against the host. */
export function reservedTable(reserved: Reserved): string[] {
  const sum = reservedSum(reserved);
  const rows = reserved.kinds.map((kind) => [
    reservedKindName(kind.method),
    String(kind.max),
    kind.cpus === null ? "not set" : String(kind.cpus),
    kind.memoryBytes === null ? "not set" : formatBytes(kind.memoryBytes),
    kind.max === 0 ? "none" : kind.totalMemoryBytes === null ? "no bound" : formatBytes(kind.totalMemoryBytes),
  ]);
  const all = [["Kind", "Maximum", "CPUs each", "Memory each", "Memory together"], ...rows, ["Total", "", sum.cpus === 0 ? "" : `${sum.cpus} in all`, "", sum.memoryBytes === 0 ? "none bounded" : formatBytes(sum.memoryBytes)]];
  const widths = all[0]!.map((_, column) => Math.max(...all.map((row) => row[column]!.length)));
  const lines = all.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd());
  lines.push(`Host: ${reserved.hostCpus ?? "?"} CPUs, ${reserved.hostMemoryBytes === null ? "memory not measured" : formatBytes(reserved.hostMemoryBytes)}`);
  if (sum.unbounded.length) lines.push(`Not in the total: ${sum.unbounded.join(" and ")}, which no memory limit bounds.`);
  return lines;
}
