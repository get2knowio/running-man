import { describe, expect, test } from "bun:test";
import {
  capacityNote,
  capacityRefusal,
  CPU_HINT_VARIABLES,
  cpuHintCount,
  cpuHintEnvironment,
  cpuHintsOn,
  cpuHintsText,
  cpusetFor,
  DEFAULT_RUNNER_LIMITS,
  describeRunnerLimits,
  formatBytes,
  freeSlot,
  imageUserText,
  isRootUser,
  parseCpuset,
  parseMemory,
  parseRunnerLimits,
  placeSlot,
  reportsRunnerLimits,
  runnerLimitsText,
  storedRunnerLimits,
  withCpuHints,
  type HeldSlot,
  type RunnerLimits,
} from "./resources";

const GIB = 1024 ** 3;
const limits = (change: Partial<RunnerLimits> = {}): RunnerLimits => ({ ...DEFAULT_RUNNER_LIMITS, ...change });

/** Every CPU a cpuset names. */
const cpusOf = (set: string) => {
  const [first, last = first] = set.split("-").map(Number);
  return Array.from({ length: last! - first! + 1 }, (_, i) => first! + i);
};

describe("cpusets", () => {
  test.each([
    [2, 4, ["0-3", "4-7"]],
    [3, 4, ["0-3", "4-7", "8-11"]],
    [3, 1, ["0", "1", "2"]],
    [2, 6, ["0-5", "6-11"]],
  ])("%p slots of %p CPUs share no CPU, and each has as many as it was given", (slots, cpus, expected) => {
    const sets = Array.from({ length: slots }, (_, slot) => cpusetFor(slot, cpus));
    expect(sets).toEqual(expected);
    const all = sets.flatMap(cpusOf);
    expect(new Set(all).size).toBe(slots * cpus);
    for (const set of sets) expect(cpusOf(set)).toHaveLength(cpus);
    // CPU 0 belongs to the first slot alone.
    expect(sets.filter((set) => cpusOf(set).includes(0))).toEqual([sets[0]!]);
  });

  test("the lowest slot nobody holds is chosen", () => {
    expect(freeSlot([])).toBe(0);
    expect(freeSlot([0])).toBe(1);
    expect(freeSlot([1])).toBe(0);
    expect(freeSlot([0, 2, 1, 0])).toBe(3);
    expect(freeSlot([0, 2])).toBe(1);
  });
});

describe("the slot for the next runner, when --cpus changed while runners are up (#77)", () => {
  /** Every CPU a set of held containers has, and those of the slot chosen for the next one. */
  const overlap = (held: HeldSlot[], cpus: number) => {
    const slot = placeSlot(held, cpus);
    const next = parseCpuset(cpusetFor(slot, cpus))!;
    const taken = held.flatMap((one) => one.cpus ?? []);
    return { slot, shared: next.filter((cpu) => taken.includes(cpu)) };
  };

  test("with no CPU limit it is the lowest slot nobody holds, whatever anybody is pinned to", () => {
    expect(placeSlot([], null)).toBe(0);
    expect(placeSlot([{ slot: 0, cpus: [0, 1] }, { slot: 2, cpus: null }], null)).toBe(1);
    expect(placeSlot([{ slot: null, cpus: [0, 1] }], null)).toBe(0);
  });

  test("with nothing changed it is the lowest free slot, as before", () => {
    expect(placeSlot([], 4)).toBe(0);
    expect(placeSlot([{ slot: 0, cpus: [0, 1, 2, 3] }], 4)).toBe(1);
    expect(placeSlot([{ slot: 1, cpus: [4, 5, 6, 7] }], 4)).toBe(0);
    expect(placeSlot([{ slot: 0, cpus: [0, 1, 2, 3] }, { slot: 2, cpus: [8, 9, 10, 11] }], 4)).toBe(1);
  });

  test("2 CPUs raised to 4 while slot 1 runs on CPUs 2-3: slot 0 would now be 0-3, so the next runner is given slot 2, CPUs 8-11", () => {
    const held = [{ slot: 1, cpus: [2, 3] }];
    expect(overlap(held, 4)).toEqual({ slot: 2, shared: [] });
  });

  test("2 CPUs raised to 4 while slot 0 runs on CPUs 0-1: slot 1, CPUs 4-7", () => {
    expect(overlap([{ slot: 0, cpus: [0, 1] }], 4)).toEqual({ slot: 1, shared: [] });
  });

  test("4 CPUs lowered to 2 while slot 0 runs on CPUs 0-3: slot 1 would now be 2-3, so the next runner is given slot 2, CPUs 4-5", () => {
    expect(overlap([{ slot: 0, cpus: [0, 1, 2, 3] }], 2)).toEqual({ slot: 2, shared: [] });
  });

  test.each([1, 2, 3, 4, 6])("whatever the old sizes were, the next runner of %p CPUs shares no CPU with anybody", (cpus) => {
    const held = [
      { slot: 0, cpus: [0, 1, 2] },
      { slot: 3, cpus: [6, 7] },
      { slot: 1, cpus: [12] },
      { slot: null, cpus: [20, 21] },
    ];
    const { slot, shared } = overlap(held, cpus);
    expect(shared).toEqual([]);
    expect([0, 1, 3]).not.toContain(slot);
  });

  test("a container the engine did not answer for is taken to hold its slot's CPUs at the present size; one pinned to none holds only its slot", () => {
    expect(placeSlot([{ slot: 1, cpus: null }], 4)).toBe(0);
    expect(placeSlot([{ slot: 0, cpus: null }, { slot: 1, cpus: [2, 3] }], 4)).toBe(2);
    expect(placeSlot([{ slot: 0, cpus: [] }], 4)).toBe(1);
  });

  test("what the engine says a container is pinned to is read as a list of CPUs", () => {
    expect(parseCpuset("0-3")).toEqual([0, 1, 2, 3]);
    expect(parseCpuset("4")).toEqual([4]);
    expect(parseCpuset("0-1,4")).toEqual([0, 1, 4]);
    expect(parseCpuset("")).toEqual([]);
    for (const text of ["a", "3-1", "1-", "-1", "0-3;rm", "1 2"]) expect(parseCpuset(text)).toBeNull();
  });
});

describe("what the engine can carry", () => {
  const engine = { cpus: 10, memoryBytes: 16 * GIB };

  test("no limit asks nothing of the engine, even one that says nothing", () => {
    expect(capacityRefusal(limits(), 8, { cpus: null, memoryBytes: null })).toBeNull();
  });

  test("limits that fit are carried", () => {
    expect(capacityRefusal(limits({ cpus: 4, memoryBytes: 8 * GIB }), 2, engine)).toBeNull();
    expect(capacityRefusal(limits({ cpus: 5 }), 2, engine)).toBeNull();
    expect(capacityRefusal(limits({ memoryBytes: 16 * GIB }), 1, engine)).toBeNull();
  });

  test("more CPUs for one runner than the engine has are refused, with both numbers", () => {
    expect(capacityRefusal(limits({ cpus: 12 }), 1, engine)).toBe(
      "Each runner is given 12 CPUs, but the container engine has 10. Set fewer with `running-man-worker resources --cpus <n>`, or give the engine more."
    );
  });

  test("slots times CPUs beyond the engine are refused, with the sum", () => {
    expect(capacityRefusal(limits({ cpus: 4 }), 3, engine)).toBe(
      "3 runners at once with 4 CPUs each need 12 CPUs, but the container engine has 10. Lower `running-man-worker limit` or `resources --cpus`, or give the engine more."
    );
  });

  test("more memory for one runner than the engine has is refused", () => {
    expect(capacityRefusal(limits({ memoryBytes: 32 * GIB }), 1, engine)).toBe(
      "Each runner is given 32 GiB of memory, but the container engine has 16 GiB. Set less with `running-man-worker resources --memory <size>`, or give the engine more."
    );
  });

  test("an engine that does not say what it has cannot carry a limit", () => {
    expect(capacityRefusal(limits({ cpus: 2 }), 1, { cpus: null, memoryBytes: 16 * GIB })).toContain("did not say how many CPUs");
    expect(capacityRefusal(limits({ memoryBytes: GIB }), 1, { cpus: 10, memoryBytes: null })).toContain("did not say how much memory");
  });

  test("memory that only adds up to more than the engine has is said, not refused", () => {
    const set = limits({ memoryBytes: 8 * GIB });
    expect(capacityRefusal(set, 3, engine)).toBeNull();
    expect(capacityNote(set, 3, engine)).toContain("3 runners at once with 8 GiB each could ask for 24 GiB, and the container engine has 16 GiB");
    expect(capacityNote(set, 2, engine)).toBeNull();
    expect(capacityNote(limits(), 8, engine)).toBeNull();
  });
});

describe("sizes and words", () => {
  test.each([
    ["8g", 8 * GIB],
    ["8G", 8 * GIB],
    ["8gb", 8 * GIB],
    ["8GiB", 8 * GIB],
    ["512m", 512 * 1024 ** 2],
    ["1.5g", 1.5 * GIB],
    ["1048576k", GIB],
    ["8589934592", 8 * GIB],
    ["8589934592b", 8 * GIB],
  ])("reads %p", (text, bytes) => {
    expect(parseMemory(text)).toBe(bytes);
  });

  test.each(["", "g", "-1g", "8x", "8 g b", "1e3m", "0x10", "8g; rm -rf /", "1.0000001k"])("refuses %p", (text) => {
    expect(parseMemory(text)).toBeNull();
  });

  test("describes what a runner is given", () => {
    expect(describeRunnerLimits(limits({ cpus: 4, memoryBytes: 8 * GIB }))).toBe(
      "Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes"
    );
    expect(describeRunnerLimits(limits())).toBe("Per runner: no CPU limit, no memory limit, 4096 processes; hardened: yes");
    expect(describeRunnerLimits(limits({ cpus: 1, memoryBytes: 1536 * 1024 ** 2, pidsLimit: 512, hardened: false }))).toBe(
      "Per runner: 1 CPU, 1.5 GiB, no swap, 512 processes; hardened: no"
    );
    expect(formatBytes(512 * 1024 ** 2)).toBe("512 MiB");
  });

  test("root is told from the configured user, with or without a group", () => {
    for (const user of ["", "0", "root", "0:0", "root:root", "0:123"]) expect(isRootUser(user)).toBe(true);
    for (const user of ["runner", "1001", "1001:123", "runner:docker", "rooty"]) expect(isRootUser(user)).toBe(false);
  });

  test("the image's user is said beside the hardening, with what hardening means for root (#76)", () => {
    expect(imageUserText("runner", true)).toBe("runner (not root)");
    expect(imageUserText("1001:123", false)).toBe("1001:123 (not root)");
    expect(imageUserText("", true)).toBe("root (the image names no user); hardening takes root's capabilities away");
    expect(imageUserText("root", false)).toBe('root ("root"); hardening is off, so it keeps root\'s usual capabilities');
    expect(imageUserText("0:0", null)).toBe('root ("0:0")');
  });
});

describe("a description from elsewhere", () => {
  test("is taken whole or not at all", () => {
    const good = { cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true };
    expect(parseRunnerLimits({ ...good, extra: "ignored" })).toEqual(good);
    expect(parseRunnerLimits({ cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: false })).toEqual({
      cpus: null,
      memoryBytes: null,
      pidsLimit: 4096,
      hardened: false,
    });
    for (const bad of [
      null,
      undefined,
      "4 CPUs",
      [],
      {},
      { ...good, cpus: 0 },
      { ...good, cpus: 1.5 },
      { ...good, cpus: "4" },
      { ...good, memoryBytes: 1 },
      { ...good, memoryBytes: "8g" },
      { ...good, pidsLimit: 0 },
      { ...good, pidsLimit: undefined },
      { ...good, hardened: "yes" },
      { cpus: 4, memoryBytes: null, pidsLimit: 4096 },
    ]) {
      expect(parseRunnerLimits(bad)).toBeNull();
    }
  });
});

describe("which workers report their limits", () => {
  test.each([
    ["0.5.1", true],
    ["0.5.2", true],
    ["0.10.0", true],
    ["1.0.0", true],
    ["0.5.0", false],
    ["0.4.9", false],
    ["", false],
    [null, false],
    ["next", false],
  ])("%s: %p", (version, expected) => {
    expect(reportsRunnerLimits(version)).toBe(expected);
  });
});

describe("CPU hints: what a runner with a CPU limit is told of it", () => {
  const base: RunnerLimits = { cpus: 4, memoryBytes: null, pidsLimit: 4096, hardened: true };

  test("the list is the reviewed one, each entry with its reason and where it was verified", () => {
    expect(CPU_HINT_VARIABLES.map((hint) => hint.name)).toEqual(["PYTEST_XDIST_AUTO_NUM_WORKERS"]);
    for (const hint of CPU_HINT_VARIABLES) {
      expect(hint.reason.length).toBeGreaterThan(20);
      expect(hint.source.length).toBeGreaterThan(20);
      // A plain name: it is written on a command line as `-e NAME`.
      expect(hint.name).toMatch(/^[A-Z][A-Z0-9_]*$/);
      // Never one the runner program, its .NET runtime, or the workflow's own contexts read or set.
      expect(hint.name).not.toMatch(/^(ACTIONS_|RUNNER_|GITHUB_|INPUT_|DOTNET_|COMPlus_|CI$|HOME$|PATH$)/);
      // Never one that makes a serial default parallel, or that is read by more than the one tool.
      expect(["MAKEFLAGS", "GOMAXPROCS", "OMP_NUM_THREADS", "CMAKE_BUILD_PARALLEL_LEVEL", "UV_THREADPOOL_SIZE"]).not.toContain(hint.name);
    }
    expect(new Set(CPU_HINT_VARIABLES.map((hint) => hint.name)).size).toBe(CPU_HINT_VARIABLES.length);
  });

  test.each([
    [1, 1],
    [4, 4],
    [1024, 1024],
    [0.5, 1],
    [0.01, 1],
    [1.5, 2],
    [2.000001, 3],
    [3.999, 4],
  ])("a limit of %p CPUs is hinted as %p: a whole number, rounded up, never less than 1", (cpus, count) => {
    expect(cpuHintCount(cpus)).toBe(count);
    expect(cpuHintEnvironment({ ...base, cpus })).toEqual([["PYTEST_XDIST_AUTO_NUM_WORKERS", String(count)]]);
  });

  test("nothing is given without a CPU limit, or with hints turned off; on is the same as not said", () => {
    expect(cpuHintEnvironment({ ...base, cpus: null })).toEqual([]);
    expect(cpuHintEnvironment({ ...base, cpus: null, cpuHints: true })).toEqual([]);
    expect(cpuHintEnvironment({ ...base, cpuHints: false })).toEqual([]);
    expect(cpuHintEnvironment({ ...base, cpuHints: true })).toEqual(cpuHintEnvironment(base));
    expect(cpuHintEnvironment(DEFAULT_RUNNER_LIMITS)).toEqual([]);
    expect([cpuHintsOn(base), cpuHintsOn({ ...base, cpuHints: true }), cpuHintsOn({ ...base, cpuHints: false })]).toEqual([true, true, false]);
  });

  test("the file holds the setting only when it is off, so a host that never turned hints off stores what it always did", () => {
    expect(storedRunnerLimits(base)).toEqual(base);
    expect(Object.keys(storedRunnerLimits({ ...base, cpuHints: true }))).toEqual(["cpus", "memoryBytes", "pidsLimit", "hardened"]);
    expect(storedRunnerLimits({ ...base, cpuHints: false })).toEqual({ ...base, cpuHints: false });
  });

  test("a worker says whether hints are on only where there is a CPU limit to hint at", () => {
    expect(withCpuHints(base)).toEqual({ ...base, cpuHints: true });
    expect(withCpuHints({ ...base, cpuHints: false })).toEqual({ ...base, cpuHints: false });
    // Without a CPU limit the report is, key for key, what it was before there were hints — also with hints stored off.
    expect(Object.keys(withCpuHints({ ...base, cpus: null }))).toEqual(["cpus", "memoryBytes", "pidsLimit", "hardened"]);
    expect(withCpuHints({ ...base, cpus: null, cpuHints: false })).toEqual({ ...base, cpus: null });
  });

  test("said as on with the number, or off; nothing is said where there is no CPU limit or the worker did not say", () => {
    expect(cpuHintsText({ ...base, cpuHints: true })).toBe("CPU hints: on (4)");
    expect(cpuHintsText({ ...base, cpus: 1, cpuHints: true })).toBe("CPU hints: on (1)");
    expect(cpuHintsText({ ...base, cpuHints: false })).toBe("CPU hints: off");
    // A report from a worker before there were hints: it gives none, and none is claimed.
    expect(cpuHintsText(base)).toBeNull();
    expect(cpuHintsText({ ...base, cpus: null, cpuHints: true })).toBeNull();
    // The line of limits itself is what it was, whatever is said of hints.
    expect(runnerLimitsText({ ...base, cpuHints: false })).toBe(runnerLimitsText(base));
    expect(runnerLimitsText({ ...base, cpuHints: true })).toBe("4 CPUs, no memory limit, 4096 processes; hardened: yes");
  });

  test("a report is read with or without it; anything but true or false is not a valid description", () => {
    expect(parseRunnerLimits(base)).toEqual(base);
    expect("cpuHints" in parseRunnerLimits(base)!).toBe(false);
    expect(parseRunnerLimits({ ...base, cpuHints: true })).toEqual({ ...base, cpuHints: true });
    expect(parseRunnerLimits({ ...base, cpuHints: false })).toEqual({ ...base, cpuHints: false });
    for (const bad of ["on", 1, null, {}]) expect(parseRunnerLimits({ ...base, cpuHints: bad })).toBeNull();
    // A part this server does not know is still ignored, as before.
    expect(parseRunnerLimits({ ...base, cpuHints: true, somethingLater: 1 })).toEqual({ ...base, cpuHints: true });
  });
});
