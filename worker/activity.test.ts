import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { MAX_SAMPLES, parseActivity } from "../shared/activity";
import {
  countersOf,
  cpuShare,
  createActivitySampler,
  engineNote,
  parseMeminfo,
  parseProcStat,
  parseVmStat,
  readMachine,
  READ_LIMIT_MS,
  type ActivityReaders,
  type CpuTimes,
} from "./activity";

const data = (name: string) => readFileSync(join(import.meta.dir, "testdata", name), "utf8");
// Captured on a Linux x64 machine with four CPUs, one second apart, while a test suite ran on one of them.
const STAT_1 = data("linux-proc-stat-1.txt");
const STAT_2 = data("linux-proc-stat-2.txt");
const MEMINFO = data("linux-meminfo.txt");
// The documented format of `vm_stat` on Apple Silicon (16 KiB pages), with invented counts: not captured on a Mac.
const VM_STAT = data("darwin-vm_stat.txt");
const GIB = 1024 ** 3;

describe("Linux: /proc/stat and /proc/meminfo", () => {
  test("the CPU share is what was not idle or waiting for I/O, of all CPUs, between two readings", () => {
    const [before, after] = [parseProcStat(STAT_1)!, parseProcStat(STAT_2)!];
    expect(before).toEqual({ idle: 419570 + 1544, total: 475156, cores: 4 });
    expect(after).toEqual({ idle: 419853 + 1544, total: 475560, cores: 4 });
    // 404 ticks passed on four CPUs, 283 of them idle: about one CPU of the four was at work.
    expect(cpuShare(before, after)).toBeCloseTo(1 - 283 / 404, 10);
  });

  test("counters that did not move, went back, or are of another number of CPUs give no share", () => {
    const reading = parseProcStat(STAT_1)!;
    expect(cpuShare(reading, reading)).toBeNull();
    expect(cpuShare(parseProcStat(STAT_2)!, reading)).toBeNull();
    expect(cpuShare({ ...reading, cores: 8 }, parseProcStat(STAT_2)!)).toBeNull();
  });

  test("text that is not /proc/stat gives nothing", () => {
    expect(parseProcStat("")).toBeNull();
    expect(parseProcStat("cpu  a b c d\ncpu0 1 2 3 4\n")).toBeNull();
    expect(parseProcStat("intr 1 2 3\n")).toBeNull();
    // The total line alone does not say how many CPUs there are.
    expect(parseProcStat("cpu  1 2 3 4 5 6 7 8\n")).toBeNull();
  });

  test("memory in use is the total less what the kernel says is available, not less what is free", () => {
    expect(parseMeminfo(MEMINFO)).toEqual({ usedBytes: (16473216 - 15833096) * 1024, totalBytes: 16473216 * 1024 });
    // Free is less than available by the cache: counting the cache as used would have said 1.1 GiB, not 0.6.
    expect((16473216 - 15319812) * 1024).toBeGreaterThan(parseMeminfo(MEMINFO)!.usedBytes);
  });

  test("a kernel that does not say what is available gives no figure", () => {
    expect(parseMeminfo(MEMINFO.replace(/^MemAvailable.*\n/m, ""))).toBeNull();
    expect(parseMeminfo("MemTotal: 100 kB\nMemAvailable: 200 kB\n")).toBeNull();
  });
});

describe("macOS: vm_stat and the runtime's CPU counters", () => {
  test("memory in use is app memory, wired memory and the compressor, in the page size vm_stat states", () => {
    expect(parseVmStat(VM_STAT, 16 * GIB)).toEqual({ usedBytes: (336810 - 4205 + 162417 + 287066) * 16384, totalBytes: 16 * GIB });
  });

  test("a line that is missing, or a total smaller than what is in use, gives no figure", () => {
    for (const line of ["Anonymous pages", "Pages purgeable", "Pages wired down", "Pages occupied by compressor"]) {
      expect(parseVmStat(VM_STAT.replace(new RegExp(`^${line}.*\\n`, "m"), ""), 16 * GIB)).toBeNull();
    }
    expect(parseVmStat(VM_STAT.replace(/\(page size of \d+ bytes\)/, ""), 16 * GIB)).toBeNull();
    expect(parseVmStat(VM_STAT, 8 * GIB)).toBeNull();
    expect(parseVmStat("", 16 * GIB)).toBeNull();
  });

  test("the CPU share comes from the counters of every CPU together", () => {
    const at = (busy: number, idle: number): CpuTimes[] => Array.from({ length: 8 }, () => ({ user: busy, nice: 0, sys: 0, idle, irq: 0 }));
    const [before, after] = [countersOf(at(1000, 9000))!, countersOf(at(1300, 9700))!];
    expect(after.cores).toBe(8);
    expect(cpuShare(before, after)).toBeCloseTo(0.3, 10);
    // A runtime that gives no counters, or empty ones, gives no share: never zero.
    expect(countersOf([])).toBeNull();
    expect(countersOf(at(0, 0))).toBeNull();
    expect(countersOf([{ user: Number.NaN, nice: 0, sys: 0, idle: 1, irq: 0 }])).toBeNull();
  });
});

describe("what the engine says of itself", () => {
  const info = { NCPU: 10, MemTotal: 8 * GIB, DockerRootDir: "/var/lib/docker" };
  test("its size is taken on both; its data root only on Linux over a local socket", () => {
    expect(engineNote(info, "linux", "unix:///var/run/docker.sock")).toEqual({ cpus: 10, memoryBytes: 8 * GIB, dataRoot: "/var/lib/docker" });
    // On a Mac that path is inside the engine's VM.
    expect(engineNote(info, "darwin", "unix:///Users/someone/.docker/run/docker.sock")).toEqual({ cpus: 10, memoryBytes: 8 * GIB, dataRoot: null });
    // An engine on another machine: its disk is not this machine's.
    expect(engineNote(info, "linux", "tcp://10.0.0.5:2376").dataRoot).toBeNull();
    expect(engineNote(null, "linux", null)).toEqual({ cpus: null, memoryBytes: null, dataRoot: null });
    expect(engineNote({ NCPU: 0, MemTotal: "8GiB", DockerRootDir: "relative" }, "linux", null)).toEqual({ cpus: null, memoryBytes: null, dataRoot: null });
  });
});

/** A machine whose files and commands a test sets. */
function machine(os: "linux" | "darwin") {
  const state = {
    files: new Map<string, string>(),
    times: [] as CpuTimes[],
    vmStat: null as string | null,
    fs: null as { bsize: number; blocks: number; bavail: number } | null,
    asked: [] as string[],
  };
  const readers: ActivityReaders = {
    os,
    readFile: async (path) => state.files.get(path) ?? null,
    cpuTimes: () => state.times,
    totalMemory: () => 16 * GIB,
    run: async (argv) => {
      state.asked.push(argv.join(" "));
      return state.vmStat === null ? { exitCode: 127, stdout: "", stderr: "not found" } : { exitCode: 0, stdout: state.vmStat, stderr: "" };
    },
    statfs: async (path) => {
      state.asked.push(`statfs ${path}`);
      return state.fs;
    },
  };
  return { state, readers };
}

describe("one look at the machine", () => {
  test("Linux reads two files and, where the engine's data is local, the file system under it", async () => {
    const { state, readers } = machine("linux");
    state.files.set("/proc/stat", STAT_1);
    state.files.set("/proc/meminfo", MEMINFO);
    state.fs = { bsize: 4096, blocks: 1000, bavail: 250 };
    expect(await readMachine(readers, "/var/lib/docker")).toEqual({
      cpu: parseProcStat(STAT_1),
      memory: parseMeminfo(MEMINFO),
      disk: { freeBytes: 250 * 4096, totalBytes: 1000 * 4096 },
    });
    // No command is run on Linux.
    expect(state.asked).toEqual(["statfs /var/lib/docker"]);
    expect((await readMachine(readers, null)).disk).toBeNull();
  });

  test("macOS runs vm_stat and nothing else, and never asks about a disk it cannot see", async () => {
    const { state, readers } = machine("darwin");
    state.vmStat = VM_STAT;
    state.times = [{ user: 10, nice: 0, sys: 5, idle: 85, irq: 0 }];
    const reading = await readMachine(readers, null);
    expect(reading).toEqual({ cpu: { idle: 85, total: 100, cores: 1 }, memory: parseVmStat(VM_STAT, 16 * GIB), disk: null });
    expect(state.asked).toEqual(["vm_stat"]);
  });

  test("each part stands alone: what cannot be read is absent, and the rest is still measured", async () => {
    const { state, readers } = machine("linux");
    state.files.set("/proc/meminfo", MEMINFO);
    expect(await readMachine(readers, "/var/lib/docker")).toEqual({ cpu: null, memory: parseMeminfo(MEMINFO), disk: null });
    const mac = machine("darwin");
    expect(await readMachine(mac.readers, null)).toEqual({ cpu: null, memory: null, disk: null });
    // A reader that throws is a part that was not measured.
    const broken: ActivityReaders = { ...readers, readFile: async () => Promise.reject(new Error("EACCES")), statfs: async () => Promise.reject(new Error("EIO")) };
    expect(await readMachine(broken, "/var/lib/docker")).toEqual({ cpu: null, memory: null, disk: null });
  });
});

describe("the sampler", () => {
  function sampler(os: "linux" | "darwin" = "linux") {
    const m = machine(os);
    const clock = { at: 1_000_000 };
    m.state.files.set("/proc/stat", STAT_1);
    m.state.files.set("/proc/meminfo", MEMINFO);
    const made = createActivitySampler({ readers: m.readers, now: () => clock.at });
    return { ...m, clock, sampler: made };
  }
  const used = (16473216 - 15833096) * 1024;
  const total = 16473216 * 1024;

  test("the first sample has no CPU share, the next has the share since the first, and each says how long ago it was taken", async () => {
    const s = sampler();
    await s.sampler.sample();
    s.clock.at += 15_000;
    s.state.files.set("/proc/stat", STAT_2);
    await s.sampler.sample();
    s.clock.at += 4_000;
    const report = s.sampler.report();
    expect(report).toEqual({
      v: 1,
      intervalMs: 15_000,
      cores: 4,
      sources: { cpu: "proc-stat", memory: "meminfo" },
      samples: [
        { agoMs: 19_000, memUsedBytes: used, memTotalBytes: total },
        { agoMs: 4_000, cpu: 0.2995, memUsedBytes: used, memTotalBytes: total },
      ],
    });
    // What the worker sends is what the server reads.
    expect(parseActivity(JSON.parse(JSON.stringify(report)))!.samples.map((sample) => sample.cpu)).toEqual([null, 0.2995]);
  });

  test("a read that never answers is given up after its limit: that part is not measured, its child is killed, and sampling goes on", async () => {
    // A Mac whose `vm_stat` hangs, then a Linux host whose engine data is on a mount that has gone.
    for (const os of ["darwin", "linux"] as const) {
      const s = sampler(os);
      s.state.times = [{ user: 100, nice: 0, sys: 50, idle: 850, irq: 0 }];
      s.state.fs = { bsize: 4096, blocks: 1000, bavail: 250 };
      if (os === "linux") s.sampler.noteEngine({ cpus: 4, memoryBytes: 8 * GIB, dataRoot: "/var/lib/docker" });
      const timers: Array<{ ms: number; then: () => void; cancelled: boolean }> = [];
      const signals: AbortSignal[] = [];
      let hang = true;
      let reached = () => {};
      const never = <T>() => new Promise<T>(() => reached());
      const readers: ActivityReaders = {
        ...s.readers,
        after: (ms, then) => {
          const timer = { ms, then, cancelled: false };
          timers.push(timer);
          return () => void (timer.cancelled = true);
        },
        run: (argv, options) => {
          if (options?.signal) signals.push(options.signal);
          return hang ? never() : s.readers.run(argv);
        },
        statfs: (path) => (hang ? never() : s.readers.statfs(path)),
      };
      const made = createActivitySampler({ readers, now: () => s.clock.at });
      made.noteEngine({ cpus: 4, memoryBytes: 8 * GIB, dataRoot: os === "linux" ? "/var/lib/docker" : null });
      const asked = new Promise<void>((resolve) => (reached = resolve));
      const first = made.sample();
      await asked;
      // A sample asked for meanwhile does not pile up behind the one that waits.
      await made.sample();
      const waiting = timers.filter((timer) => !timer.cancelled);
      expect(waiting.map((timer) => timer.ms)).toEqual([READ_LIMIT_MS]);
      waiting[0]!.then();
      await first;
      if (os === "darwin") expect(signals.map((signal) => signal.aborted)).toEqual([true]);
      // What could be read was: on Linux memory, on the Mac nothing yet (a CPU share needs two readings).
      expect(made.report().samples.map((sample) => Object.keys(sample).sort())).toEqual(os === "linux" ? [["agoMs", "memTotalBytes", "memUsedBytes"]] : []);

      // The next sample is taken on time, and measures everything once the read answers again.
      hang = false;
      s.state.vmStat = VM_STAT;
      s.clock.at += 15_000;
      s.state.times = [{ user: 200, nice: 0, sys: 100, idle: 1700, irq: 0 }];
      s.state.files.set("/proc/stat", STAT_2);
      await made.sample();
      const last = made.report().samples.at(-1)!;
      expect(typeof last.cpu).toBe("number");
      expect(typeof last.memUsedBytes).toBe("number");
      if (os === "linux") expect(last.diskFreeBytes).toBe(250 * 4096);
      expect(timers.every((timer) => timer.cancelled || timer === waiting[0])).toBe(true);
    }
  });

  test("samples are sent again until the server has taken them, and not after", async () => {
    const s = sampler();
    await s.sampler.sample();
    const first = s.sampler.report();
    // That poll failed: nothing was accepted.
    s.clock.at += 15_000;
    await s.sampler.sample();
    const second = s.sampler.report();
    expect(second.samples).toHaveLength(2);
    s.sampler.accepted(second);
    expect(s.sampler.report().samples).toEqual([]);
    // An answer to the earlier poll, arriving late, takes away nothing that was measured since.
    s.clock.at += 15_000;
    await s.sampler.sample();
    s.sampler.accepted(first);
    expect(s.sampler.report().samples).toHaveLength(1);
  });

  test("a sample taken while a report is on its way is kept for the next", async () => {
    const s = sampler();
    await s.sampler.sample();
    const sent = s.sampler.report();
    s.clock.at += 15_000;
    await s.sampler.sample();
    s.sampler.accepted(sent);
    expect(s.sampler.report().samples).toHaveLength(1);
  });

  test("no more than the most a poll carries is kept: the oldest go", async () => {
    const s = sampler();
    for (let i = 0; i < MAX_SAMPLES + 5; i++) {
      await s.sampler.sample();
      s.clock.at += 15_000;
    }
    const report = s.sampler.report();
    expect(report.samples).toHaveLength(MAX_SAMPLES);
    expect(report.samples[0]!.agoMs).toBe(MAX_SAMPLES * 15_000);
    expect(report.samples.at(-1)!.agoMs).toBe(15_000);
  });

  test("after a sleep the CPU share of that sample is left out: it is not an interval's worth", async () => {
    const s = sampler();
    await s.sampler.sample();
    s.clock.at += 20 * 60_000;
    s.state.files.set("/proc/stat", STAT_2);
    await s.sampler.sample();
    expect(s.sampler.report().samples.at(-1)).toEqual({ agoMs: 0, memUsedBytes: used, memTotalBytes: total });
    // The one after is measured against the reading taken on waking.
    s.clock.at += 15_000;
    s.state.files.set("/proc/stat", STAT_2.replace("cpu  49253 0 3873 419853", "cpu  49353 0 3873 420153"));
    await s.sampler.sample();
    expect(s.sampler.report().samples.at(-1)!.cpu).toBeCloseTo(0.25, 4);
  });

  test("a machine where nothing can be read sends a block with no samples, never zeros", async () => {
    const s = sampler("darwin");
    await s.sampler.sample();
    expect(s.sampler.report()).toEqual({ v: 1, intervalMs: 15_000, sources: { cpu: "os-cpus", memory: "vm_stat" }, samples: [] });
  });

  test("a path on the machine's own volume, where one is named, is measured beside the engine's and sent under its own names; with none named nothing is asked or sent", async () => {
    const { state, readers } = machine("darwin");
    state.fs = { bsize: 4096, blocks: 1000, bavail: 100 };
    const reading = await readMachine(readers, null, "/Users/ci");
    expect(reading.disk).toBeNull();
    expect(reading.machineDisk).toEqual({ freeBytes: 100 * 4096, totalBytes: 1000 * 4096 });
    expect(state.asked.filter((entry) => entry.startsWith("statfs"))).toEqual(["statfs /Users/ci"]);
    // Not named: the reading is what it always was, and the file system is not asked.
    state.asked.length = 0;
    expect(await readMachine(readers, null)).not.toHaveProperty("machineDisk");
    expect(state.asked.filter((entry) => entry.startsWith("statfs"))).toEqual([]);

    const clock = { at: 1_000_000 };
    const named = createActivitySampler({ readers, now: () => clock.at, machinePath: "/Users/ci" });
    await named.sample();
    const report = named.report();
    expect(report.samples[0]).toEqual({ agoMs: 0, machineDiskFreeBytes: 100 * 4096, machineDiskTotalBytes: 1000 * 4096 });
    // The engine's disk was not measured, and is not said to have been.
    expect(report.sources).toEqual({ cpu: "os-cpus", memory: "vm_stat" });
    const plain = createActivitySampler({ readers, now: () => clock.at });
    await plain.sample();
    expect(plain.report().samples).toEqual([]);
  });

  test("what the engine said goes with the report, and its disk with each sample once it is known", async () => {
    const s = sampler();
    s.state.fs = { bsize: 4096, blocks: 1000, bavail: 250 };
    await s.sampler.sample();
    expect(s.sampler.report().samples[0]).not.toHaveProperty("diskFreeBytes");
    s.sampler.noteEngine({ cpus: 4, memoryBytes: 8 * GIB, dataRoot: "/var/lib/docker" });
    s.clock.at += 15_000;
    await s.sampler.sample();
    const report = s.sampler.report();
    expect(report.engine).toEqual({ cpus: 4, memoryBytes: 8 * GIB });
    expect(report.sources).toEqual({ cpu: "proc-stat", memory: "meminfo", disk: "statfs" });
    expect(report.samples[1]).toMatchObject({ diskFreeBytes: 250 * 4096, diskTotalBytes: 1000 * 4096 });
  });
});
