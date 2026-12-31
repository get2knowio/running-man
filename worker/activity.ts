/**
 * What this machine is doing, measured here between polls (specs/012-activity-graphs/research.md R2):
 * the share of its CPUs that was not idle, the memory that is in use, and the room left where the
 * container engine keeps its data. Read from what the operating system publishes to any user: no new
 * dependency, no elevated rights, and a number that could not be read is left out, never guessed.
 *
 * Everything that touches the machine comes in through `ActivityReaders`, so the parsing is tested
 * on captured text.
 */
import { ACTIVITY_VERSION, MAX_SAMPLES, SAMPLE_EVERY_MS, type ActivityReport, type ActivitySample } from "../shared/activity";
import { statfs } from "fs/promises";
import { cpus, totalmem } from "os";
import type { CommandResult } from "./exec";

export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

export interface ActivityReaders {
  /** The operating system that was measured (`uname -s`), never a name. */
  os: "linux" | "darwin";
  /** The text of a file; null when it cannot be read. */
  readFile(path: string): Promise<string | null>;
  /** Tick counters per logical CPU, as the runtime reads them from the kernel (`os.cpus()`). */
  cpuTimes(): CpuTimes[];
  /** Installed memory in bytes (`os.totalmem()`: `hw.memsize` on macOS). */
  totalMemory(): number;
  /** Runs a command; aborting the signal kills it. */
  run(argv: string[], options?: { signal?: AbortSignal }): Promise<CommandResult>;
  /** The file system that holds a path; null when it cannot be asked. */
  statfs(path: string): Promise<{ bsize: number; blocks: number; bavail: number } | null>;
  /** Calls `then` once after `ms` unless the returned function is called first. The system's timer when left out. */
  after?(ms: number, then: () => void): () => void;
}

/**
 * How long one read may take. A read that has not answered by then — `vm_stat` that hangs, a data root on a mount
 * whose server is gone — is given up: that part is not measured in that sample, its child is killed, and the next
 * sample is taken on time.
 */
export const READ_LIMIT_MS = 10_000;

/** CPU time since boot, in whatever unit the source counts: only the ratio of two differences is used. */
export interface CpuCounters {
  idle: number;
  total: number;
  cores: number;
}

/**
 * The first line of `/proc/stat`: user nice system idle iowait irq softirq steal (guest time is already inside user).
 * Waiting for I/O is idle time: the CPU had nothing to run. Time stolen by a hypervisor counts as not idle: it was
 * not there for this machine to use.
 */
export function parseProcStat(text: string): CpuCounters | null {
  const line = text.split("\n").find((entry) => /^cpu\s/.test(entry));
  const fields = line?.trim().split(/\s+/).slice(1, 9).map(Number);
  if (!fields || fields.length < 4 || fields.some((value) => !Number.isFinite(value) || value < 0)) return null;
  const cores = text.split("\n").filter((entry) => /^cpu\d+\s/.test(entry)).length;
  const total = fields.reduce((sum, value) => sum + value, 0);
  return cores > 0 && total > 0 ? { idle: fields[3]! + (fields[4] ?? 0), total, cores } : null;
}

/** The same from the runtime's per-CPU counters, where there is no `/proc` (macOS). */
export function countersOf(times: CpuTimes[]): CpuCounters | null {
  let [idle, total] = [0, 0];
  for (const cpu of times) {
    const parts = [cpu.user, cpu.nice, cpu.sys, cpu.idle, cpu.irq];
    if (parts.some((value) => !Number.isFinite(value) || value < 0)) return null;
    idle += cpu.idle;
    total += parts.reduce((sum, value) => sum + value, 0);
  }
  return times.length > 0 && total > 0 ? { idle, total, cores: times.length } : null;
}

/** The share of all CPUs that was not idle between two readings; null when the counters did not move, or went back. */
export function cpuShare(before: CpuCounters, after: CpuCounters): number | null {
  const [total, idle] = [after.total - before.total, after.idle - before.idle];
  if (before.cores !== after.cores || total <= 0 || idle < 0 || idle > total) return null;
  return 1 - idle / total;
}

export interface Memory {
  usedBytes: number;
  totalBytes: number;
}

/**
 * `/proc/meminfo`: in use is `MemTotal - MemAvailable`. `MemAvailable` is the kernel's own estimate of what a new
 * process could have without swapping: free memory plus the cache it would give up. (`MemFree` alone would count the
 * file cache as used, which it is not in any sense that matters.)
 */
export function parseMeminfo(text: string): Memory | null {
  const kb = (name: string) => {
    const match = new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const [total, available] = [kb("MemTotal"), kb("MemAvailable")];
  if (total === null || available === null || total <= 0 || available > total) return null;
  return { usedBytes: total - available, totalBytes: total };
}

/**
 * `vm_stat` on macOS: in use is what Activity Monitor calls Memory Used — app memory (anonymous pages that are not
 * purgeable), wired memory, and what the compressor occupies. The file cache and purgeable memory are not in it, as
 * they are not in Linux's figure. `os.freemem()` is not used: it counts only free pages, so a Mac that has been up for
 * a day reads as full.
 */
export function parseVmStat(text: string, totalBytes: number): Memory | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (name: string) => {
    const match = new RegExp(`^${name}:\\s+(\\d+)\\.?$`, "m").exec(text);
    return match ? Number(match[1]) : null;
  };
  const [anonymous, purgeable, wired, compressor] = [pages("Anonymous pages"), pages("Pages purgeable"), pages("Pages wired down"), pages("Pages occupied by compressor")];
  if (!Number.isFinite(pageSize) || pageSize <= 0 || anonymous === null || purgeable === null || wired === null || compressor === null) return null;
  const usedBytes = (Math.max(0, anonymous - purgeable) + wired + compressor) * pageSize;
  return Number.isFinite(totalBytes) && totalBytes > 0 && usedBytes <= totalBytes ? { usedBytes, totalBytes } : null;
}

export interface Disk {
  freeBytes: number;
  totalBytes: number;
}

/** What the engine says of itself that bears on this (`docker info`), and whether it is on this machine. */
export interface EngineNote {
  cpus: number | null;
  memoryBytes: number | null;
  /** Where it keeps images and containers, when that directory is on this machine's own file system. */
  dataRoot: string | null;
}

const positive = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

/**
 * From a parsed `docker info`. The data root is taken only on Linux and only for an engine reached over a local
 * socket: on a Mac the engine runs in a Linux VM and the path is inside it, where this program cannot look.
 */
export function engineNote(info: Record<string, unknown> | null, os: "linux" | "darwin", endpoint: string | null): EngineNote {
  const root = info?.DockerRootDir;
  const local = os === "linux" && (endpoint === null || endpoint.startsWith("unix://"));
  return {
    cpus: positive(info?.NCPU),
    memoryBytes: positive(info?.MemTotal),
    dataRoot: local && typeof root === "string" && root.startsWith("/") && root.length <= 400 ? root : null,
  };
}

export interface Reading {
  cpu: CpuCounters | null;
  memory: Memory | null;
  disk: Disk | null;
  /** The machine's own volume, where one was named to be measured. */
  machineDisk?: Disk | null;
}

/** One look at the machine. Each part stands alone: one that fails leaves the others. */
export async function readMachine(readers: ActivityReaders, dataRoot: string | null, machinePath: string | null = null): Promise<Reading> {
  const after = readers.after ?? ((ms: number, then: () => void) => {
    const timer = setTimeout(then, ms);
    return () => clearTimeout(timer);
  });
  const attempt = async <T>(read: (signal: AbortSignal) => Promise<T | null> | T | null): Promise<T | null> => {
    const abort = new AbortController();
    let cancel = () => {};
    const late = new Promise<null>((resolve) => {
      cancel = after(READ_LIMIT_MS, () => {
        abort.abort();
        resolve(null);
      });
    });
    try {
      // What a read given up on answers later, or throws, is nobody's: it is not waited for.
      return await Promise.race([Promise.resolve().then(() => read(abort.signal)).catch(() => null), late]);
    } finally {
      cancel();
    }
  };
  const cpu = await attempt(async () => {
    if (readers.os === "linux") {
      const text = await readers.readFile("/proc/stat");
      return text === null ? null : parseProcStat(text);
    }
    return countersOf(readers.cpuTimes());
  });
  const memory = await attempt(async (signal) => {
    if (readers.os === "linux") {
      const text = await readers.readFile("/proc/meminfo");
      return text === null ? null : parseMeminfo(text);
    }
    const result = await readers.run(["vm_stat"], { signal });
    return result.exitCode === 0 ? parseVmStat(result.stdout, readers.totalMemory()) : null;
  });
  const volume = (path: string | null) => async () => {
    const fs = path === null ? null : await readers.statfs(path);
    if (!fs || !(fs.bsize > 0) || !(fs.blocks > 0) || !(fs.bavail >= 0) || fs.bavail > fs.blocks) return null;
    return { freeBytes: fs.bavail * fs.bsize, totalBytes: fs.blocks * fs.bsize };
  };
  const disk = await attempt(volume(dataRoot));
  if (machinePath === null) return { cpu, memory, disk };
  return { cpu, memory, disk, machineDisk: await attempt(volume(machinePath)) };
}

export const SOURCES = {
  linux: { cpu: "proc-stat", memory: "meminfo" },
  darwin: { cpu: "os-cpus", memory: "vm_stat" },
} as const;

export interface ActivitySampler {
  /** Takes one sample now. Called at a fixed interval by whoever owns the timer. */
  sample(): Promise<void>;
  /** What the engine last said of itself. */
  noteEngine(note: EngineNote): void;
  /** Everything not yet taken by the server, for the next poll. */
  report(): ActivityReport;
  /** The server took that poll: what it carried is not sent again. */
  accepted(report: ActivityReport): void;
}

interface Kept {
  at: number;
  sample: Omit<ActivitySample, "agoMs">;
}

/**
 * Keeps the samples the server has not taken yet, at most `MAX_SAMPLES`, the oldest going first. A CPU share is the
 * difference between two readings one interval apart; when they are much further apart (the machine slept, the
 * program was stopped) or closer, it is left out of that sample rather than called an interval's worth.
 */
export function createActivitySampler(options: { readers: ActivityReaders; now: () => number; intervalMs?: number; /** A path on the machine's own volume to measure beside the engine's (a Mac: where its guests are kept). */ machinePath?: string }): ActivitySampler {
  const { readers, now } = options;
  const intervalMs = options.intervalMs ?? SAMPLE_EVERY_MS;
  let kept: Kept[] = [];
  const sent = new WeakMap<ActivityReport, Kept[]>();
  let last: { at: number; cpu: CpuCounters | null } | null = null;
  let cores: number | null = null;
  let engine: EngineNote = { cpus: null, memoryBytes: null, dataRoot: null };
  let diskSeen = false;
  let busy = false;

  return {
    async sample() {
      if (busy) return;
      busy = true;
      try {
        const reading = await readMachine(readers, engine.dataRoot, options.machinePath ?? null);
        const at = now();
        const sample: Kept["sample"] = {};
        if (reading.cpu) cores = reading.cpu.cores;
        if (reading.cpu && last?.cpu) {
          const apart = at - last.at;
          const share = apart >= intervalMs / 4 && apart <= intervalMs * 3 ? cpuShare(last.cpu, reading.cpu) : null;
          if (share !== null) sample.cpu = Math.round(share * 10_000) / 10_000;
        }
        last = { at, cpu: reading.cpu };
        if (reading.memory) Object.assign(sample, { memUsedBytes: reading.memory.usedBytes, memTotalBytes: reading.memory.totalBytes });
        if (reading.disk) Object.assign(sample, { diskFreeBytes: reading.disk.freeBytes, diskTotalBytes: reading.disk.totalBytes });
        if (reading.machineDisk) Object.assign(sample, { machineDiskFreeBytes: reading.machineDisk.freeBytes, machineDiskTotalBytes: reading.machineDisk.totalBytes });
        diskSeen ||= reading.disk !== null;
        if (Object.keys(sample).length === 0) return;
        kept.push({ at, sample });
        if (kept.length > MAX_SAMPLES) kept = kept.slice(-MAX_SAMPLES);
      } finally {
        busy = false;
      }
    },
    noteEngine(note) {
      engine = note;
    },
    report() {
      const at = now();
      const carried = [...kept];
      const report: ActivityReport = {
        v: ACTIVITY_VERSION,
        intervalMs,
        ...(cores === null ? {} : { cores }),
        ...(engine.cpus === null && engine.memoryBytes === null
          ? {}
          : { engine: { ...(engine.cpus === null ? {} : { cpus: engine.cpus }), ...(engine.memoryBytes === null ? {} : { memoryBytes: engine.memoryBytes }) } }),
        sources: { ...SOURCES[readers.os], ...(diskSeen ? { disk: "statfs" } : {}) },
        samples: carried.map((entry) => ({ agoMs: Math.max(0, at - entry.at), ...entry.sample })),
      };
      sent.set(report, carried);
      return report;
    },
    accepted(report) {
      const carried = new Set(sent.get(report) ?? []);
      kept = kept.filter((entry) => !carried.has(entry));
    },
  };
}

/** The real machine. */
export function systemReaders(os: "linux" | "darwin", run: ActivityReaders["run"]): ActivityReaders {
  let asking = false;
  return {
    os,
    readFile: async (path) => {
      try {
        return await Bun.file(path).text();
      } catch {
        return null;
      }
    },
    cpuTimes: () => cpus().map((cpu) => cpu.times),
    totalMemory: () => totalmem(),
    run,
    statfs: async (path) => {
      // A question to the file system cannot be taken back. While one is still unanswered no other is put, so a mount
      // that never answers holds one of the runtime's threads, not one more every sample.
      if (asking) return null;
      asking = true;
      try {
        const fs = await statfs(path);
        return { bsize: fs.bsize, blocks: fs.blocks, bavail: fs.bavail };
      } catch {
        return null;
      } finally {
        asking = false;
      }
    },
  };
}
