/**
 * What a host measures of itself between polls, and what the dashboard is given of it
 * (specs/012-activity-graphs/contracts). Types, limits and the codec; no I/O.
 *
 * Every number is measured on the host or absent. Nothing here is derived from a name or a label,
 * and nothing the server cannot check is trusted beyond "this is what that host says of itself".
 */

/** The version of the `activity` block of a poll. A block of another version is not read: the host then shows as not reporting. */
export const ACTIVITY_VERSION = 1;
/** The first worker that sends the block. */
export const MIN_ACTIVITY_WORKER = "0.9.0";
/** How often a worker takes a sample, and the width of the finest stored point. */
export const SAMPLE_EVERY_MS = 15_000;
/** The most samples one poll carries: eight minutes of them, which covers a long start or a short outage. */
export const MAX_SAMPLES = 32;
/** A sample said to be older than this is not taken: nothing is written far into the past. */
export const MAX_SAMPLE_AGE_MS = 15 * 60_000;
/** Beyond any machine this will meet; a larger figure is a mistake, not a measurement. */
const MAX_BYTES = 2 ** 52;
const MAX_CORES = 4096;

/** One measurement of the machine. Every field but `agoMs` is left out where it was not measured. */
export interface ActivitySample {
  /** How long before the poll was sent the sample was taken. The host's clock itself is never used. */
  agoMs: number;
  /** The share of all logical CPUs that was not idle since the sample before, 0 to 1. */
  cpu?: number;
  /** Memory that could not be given to a new process without swapping or compressing, in bytes. */
  memUsedBytes?: number;
  memTotalBytes?: number;
  /** Space an unprivileged process may still write on the file system that holds the container engine's data, in bytes. */
  diskFreeBytes?: number;
  diskTotalBytes?: number;
  /**
   * The same of the machine's own volume, where a kind that runs on the machine itself keeps what it needs: on a
   * Mac, where the virtual machines of macOS jobs are kept. Optional and additive: a server that does not
   * know the names does not read them, and a worker that does not send them changes nothing.
   */
  machineDiskFreeBytes?: number;
  machineDiskTotalBytes?: number;
}

export interface ActivityReport {
  v: typeof ACTIVITY_VERSION;
  /** The interval the worker samples at. */
  intervalMs: number;
  /** Logical CPUs of the machine, counted where the CPU share was read. */
  cores?: number;
  /** What the container engine itself has, as it says (`docker info`): on a Mac, the size of the engine's Linux VM. */
  engine?: { cpus?: number; memoryBytes?: number };
  /** Where each number was read, for the record: `proc-stat`, `os-cpus`, `meminfo`, `vm_stat`, `statfs`. */
  sources?: { cpu?: string; memory?: string; disk?: string };
  samples: ActivitySample[];
}

export interface ParsedSample {
  agoMs: number;
  /** 0 to 1; null when not measured. */
  cpu: number | null;
  /** Used share of memory, 0 to 1, with the total it is a share of. */
  mem: { used: number; totalBytes: number } | null;
  /** Used share of the engine's disk, 0 to 1, with its total. */
  disk: { used: number; totalBytes: number } | null;
  /** The machine's own volume, in bytes; null or absent when not measured or not sent. */
  machineDisk?: { freeBytes: number; totalBytes: number } | null;
}

/** Free space under which a host is marked as low on space, on either volume: ten gibibytes. */
export const LOW_SPACE_BYTES = 10 * 1024 ** 3;

/** What a host last said of its free space: the engine's volume and the machine's own, each null where not measured. */
export interface HostSpace {
  engine: { freeBytes: number; totalBytes: number } | null;
  machine: { freeBytes: number; totalBytes: number } | null;
  /** Some measured volume has less than `LOW_SPACE_BYTES` free. Never true of what was not measured. */
  low: boolean;
  at: number;
}

export interface ParsedActivity {
  intervalMs: number;
  cores: number | null;
  engine: { cpus: number | null; memoryBytes: number | null };
  sources: { cpu: string | null; memory: string | null; disk: string | null };
  /** Oldest first. */
  samples: ParsedSample[];
}

const isRecord = (input: unknown): input is Record<string, unknown> => typeof input === "object" && input !== null && !Array.isArray(input);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const bytes = (value: unknown): number | null => (finite(value) && value >= 0 && value <= MAX_BYTES ? Math.round(value) : null);
const source = (value: unknown): string | null => (typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,23}$/.test(value) ? value : null);
/** A rounding error past either end is pulled in; anything further is not a share at all (a percentage, say) and is not taken. */
const share = (value: unknown): number | null => (finite(value) && value >= -0.001 && value <= 1.001 ? Math.min(1, Math.max(0, value)) : null);

/** `used` of `total`, as a share; null unless both are amounts and the part is no larger than the whole. */
function part(used: number | null, total: number | null): { used: number; totalBytes: number } | null {
  if (used === null || total === null || total <= 0 || used > total) return null;
  return { used: used / total, totalBytes: total };
}

function parseSample(input: unknown): ParsedSample | null {
  if (!isRecord(input)) return null;
  const agoMs = input.agoMs;
  if (!finite(agoMs) || agoMs < 0 || agoMs > MAX_SAMPLE_AGE_MS) return null;
  const cpu = share(input.cpu);
  const mem = part(bytes(input.memUsedBytes), bytes(input.memTotalBytes));
  const [free, total] = [bytes(input.diskFreeBytes), bytes(input.diskTotalBytes)];
  const disk = free !== null && total !== null && free <= total ? part(total - free, total) : null;
  // A sample that says nothing is not one.
  const [ownFree, ownTotal] = [bytes(input.machineDiskFreeBytes), bytes(input.machineDiskTotalBytes)];
  const machineDisk = ownFree !== null && ownTotal !== null && ownTotal > 0 && ownFree <= ownTotal ? { freeBytes: ownFree, totalBytes: ownTotal } : null;
  if (cpu === null && mem === null && disk === null && machineDisk === null) return null;
  return { agoMs: Math.round(agoMs), cpu, mem, disk, ...(machineDisk ? { machineDisk } : {}) };
}

/**
 * What a poll says of the machine's activity, as untrusted input. Null for anything that is not a block of the version
 * this server reads: an older worker, a newer block, or something else. A sample that is malformed, too old or empty is
 * dropped by itself; of more than `MAX_SAMPLES`, the newest are kept.
 */
export function parseActivity(input: unknown): ParsedActivity | null {
  if (!isRecord(input) || input.v !== ACTIVITY_VERSION || !Array.isArray(input.samples)) return null;
  const samples = input.samples
    // The newest are the last a worker lists; of an over-long list it is those that are read.
    .slice(-MAX_SAMPLES * 4)
    .map(parseSample)
    .filter((sample) => sample !== null)
    .sort((a, b) => b.agoMs - a.agoMs)
    .slice(-MAX_SAMPLES);
  const engine = isRecord(input.engine) ? input.engine : {};
  const sources = isRecord(input.sources) ? input.sources : {};
  const count = (value: unknown, max: number) => (finite(value) && value >= 1 && value <= max ? Math.round(value) : null);
  const memory = bytes(engine.memoryBytes);
  return {
    intervalMs: finite(input.intervalMs) && input.intervalMs >= 1000 && input.intervalMs <= 10 * 60_000 ? Math.round(input.intervalMs) : SAMPLE_EVERY_MS,
    cores: count(input.cores, MAX_CORES),
    engine: { cpus: count(engine.cpus, MAX_CORES), memoryBytes: memory !== null && memory > 0 ? memory : null },
    sources: { cpu: source(sources.cpu), memory: source(sources.memory), disk: source(sources.disk) },
    samples,
  };
}

// ── What is kept, and what the dashboard is given ────────────────────────────

/** A stored resolution: points `bucketMs` wide, kept for `keepMs`. A sample is added to its point in every tier as it arrives. */
export interface Tier {
  id: 0 | 1 | 2;
  bucketMs: number;
  keepMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const TIERS: readonly Tier[] = [
  { id: 0, bucketMs: SAMPLE_EVERY_MS, keepMs: HOUR + 15 * MINUTE },
  { id: 1, bucketMs: 5 * MINUTE, keepMs: 25 * HOUR },
  { id: 2, bucketMs: 30 * MINUTE, keepMs: 7 * 24 * HOUR + HOUR },
];

export const ACTIVITY_WINDOWS = ["1h", "24h", "7d"] as const;
export type ActivityWindow = (typeof ACTIVITY_WINDOWS)[number];
export const WINDOWS: Record<ActivityWindow, { tier: Tier; spanMs: number }> = {
  "1h": { tier: TIERS[0]!, spanMs: HOUR },
  "24h": { tier: TIERS[1]!, spanMs: 24 * HOUR },
  "7d": { tier: TIERS[2]!, spanMs: 7 * 24 * HOUR },
};

export const bucketOf = (at: number, bucketMs: number): number => Math.floor(at / bucketMs) * bucketMs;

/** One value per point of the window, oldest first; null where nothing was recorded. Never zero for "unknown". */
export type Series = Array<number | null>;

export interface ActivityHostView {
  id: string;
  name: string;
  os: "darwin" | "linux" | null;
  inContact: boolean;
  workerVersion: string;
  /**
   * `reported`: its worker has sent measurements. `not_reported`: it never has — a worker older than
   * `MIN_ACTIVITY_WORKER`, or one that could measure nothing. Its runner counts are known either way.
   */
  reporting: "reported" | "not_reported";
  /** What the latest report said of the machine; null until one has arrived. */
  facts: {
    reportedAt: number;
    cores: number | null;
    memTotalBytes: number | null;
    diskTotalBytes: number | null;
    engine: { cpus: number | null; memoryBytes: number | null };
    sources: { cpu: string | null; memory: string | null; disk: string | null };
    /**
     * Free space as the host last reported it, held in the server's memory (absent after a restart until the next
     * report, and for a worker that sends none). `low`: under ten gibibytes free on a volume that was measured.
     */
    space?: HostSpace;
  } | null;
  /**
   * `contact`: the share of the point the host was in contact, 0 to 1; null where the server kept no record (it was not running).
   * `slots`: how many runners the host is asked to keep, averaged over the point — not a count of the runners it has, so a
   * runner being replaced leaves it as it was; it falls when the host is drained or its targets are lowered.
   * `busy`, `idle`, `starting`: runners, averaged over the point; `busyPeak` the most at once.
   * `cpu`, `mem`, `disk`: shares 0 to 1, averaged; `cpuPeak`, `memPeak` the highest sample of the point.
   */
  series: Record<"contact" | "slots" | "busy" | "busyPeak" | "idle" | "starting" | "cpu" | "cpuPeak" | "mem" | "memPeak" | "disk", Series>;
}

export interface ActivityView {
  window: ActivityWindow;
  /** The start of the first point, and the width of each. Point `i` covers `from + i * stepMs` to the next. */
  from: number;
  stepMs: number;
  /** How many points every series has. */
  points: number;
  generatedAt: number;
  minWorker: string;
  /**
   * The newest count of jobs waiting is a lower bound: some served repository is not being looked at, or its jobs
   * have not all been looked at. Of now only: a stored point keeps its count, and not whether it was one.
   */
  waitingAtLeast: boolean;
  /**
   * Jobs that were waiting in the repositories the newest count leaves out, when each was last looked at: one the
   * job observer has not got round to lately, or whose account does not answer or is suspended. `asOf` is the oldest
   * of those looks. Never part of the newest count, and never drawn. Absent: there is none.
   */
  waitingLastKnown?: { jobs: number; asOf: number };
  /**
   * Sums over the hosts, per point; `slots` counts only the share of each point a host was in contact; `busyPeak` the most runners busy at once over all hosts (the sum of the hosts' own
   * peaks would overstate it: they need not coincide). `waiting` is jobs queued for the operator's own runners in the served
   * repositories, null where the server did not know.
   */
  fleet: Record<"slots" | "busy" | "busyPeak" | "idle" | "starting" | "waiting" | "waitingPeak", Series>;
  hosts: ActivityHostView[];
}
