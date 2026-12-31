import { describe, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";
import { createHarness } from "../tests/support";
import { DEFAULT_RUNNER_LIMITS } from "../shared/resources";
import { cli } from "./harness";
import { readLimit } from "./limits";
import { EXIT, main } from "./main";
import { readResources, resourcesPath } from "./resources";

/** None of these needs a paired Mac. */
const worker = () => cli(createHarness());
const GIB = 1024 ** 3;
const stored = async (c: ReturnType<typeof worker>) => (await readResources(c.io.home)).limits;

describe("resources", () => {
  test("nothing is limited by default, and runners are hardened", async () => {
    const c = worker();
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([
      "Per runner: no CPU limit, no memory limit, 4096 processes; hardened: yes",
      `Stored in: ${resourcesPath(c.io.home)}`,
      "Note: Runners have no CPU limit and no memory limit. With one runner at a time no other job is starved; set it with `running-man-worker resources --cpus <n> --memory <size>` before the maximum is raised.",
      "",
      "Kind               Maximum  CPUs each  Memory each  Memory together",
      "container runners  1        not set    not set      no bound",
      "Total                                               none bounded",
      "Host: ? CPUs, memory not measured",
      "Not in the total: container runners, which no memory limit bounds.",
    ]);
    expect(await stored(c)).toEqual(DEFAULT_RUNNER_LIMITS);
    // Reading writes nothing, and asks only what the table needs: which system this is, and what the engine has.
    expect(c.mac.calls.map((call) => call.argv.join(" "))).toEqual(["uname -s", "docker info --format {{json .}}"]);
  });

  test("sets CPUs, memory and processes, in a file only its owner can read", async () => {
    const c = worker();
    expect(await main(["resources", "--cpus", "4", "--memory", "8g"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toBe("Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes");
    expect(await stored(c)).toEqual({ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true });
    expect(statSync(resourcesPath(c.io.home)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(resourcesPath(c.io.home), "utf8"))).toEqual({ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true });
    // What it has is asked of the engine, and of nothing else.
    expect(c.mac.dockerCalls).toEqual([["docker", "info", "--format", "{{json .}}"]]);
  });

  test("one value at a time leaves the others as they were", async () => {
    const c = worker();
    await main(["resources", "--cpus", "4", "--memory", "8g"], c.io);
    expect(await main(["resources", "--pids", "512"], c.io)).toBe(EXIT.ok);
    expect(await stored(c)).toEqual({ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 512, hardened: true });
    expect(await main(["resources", "--memory=2g"], c.io)).toBe(EXIT.ok);
    expect(await stored(c)).toEqual({ cpus: 4, memoryBytes: 2 * GIB, pidsLimit: 512, hardened: true });
  });

  test("--clear removes the limits and keeps the hardening choice", async () => {
    const c = worker();
    await main(["resources", "--cpus", "4", "--memory", "8g", "--pids", "512"], c.io);
    await main(["hardening", "off"], c.io);
    expect(await main(["resources", "--clear"], c.io)).toBe(EXIT.ok);
    expect(await stored(c)).toEqual({ cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: false });
    expect(c.out.at(-2)).toBe("Per runner: no CPU limit, no memory limit, 4096 processes; hardened: no");
  });

  test.each([
    [["--cpus", "0"], "`--cpus` is a whole number of CPUs"],
    [["--cpus", "2.5"], "`--cpus` is a whole number of CPUs"],
    [["--cpus", "four"], "`--cpus` is a whole number of CPUs"],
    [["--cpus=-1"], "`--cpus` is a whole number of CPUs"],
    [["--cpus", ""], "`--cpus` is a whole number of CPUs"],
    [["--cpus", "0-3"], "`--cpus` is a whole number of CPUs"],
    [["--memory", "lots"], "`--memory` is a size such as 8g or 512m"],
    [["--memory", "1m"], "`--memory` is a size such as 8g or 512m"],
    [["--memory", "8g --privileged"], "`--memory` is a size such as 8g or 512m"],
    [["--pids", "10"], "`--pids` is a whole number from 64 to 4194304"],
    [["--pids=-1"], "`--pids` is a whole number from 64 to 4194304"],
    [["--pids", "unlimited"], "`--pids` is a whole number from 64 to 4194304"],
    [["--clear", "--cpus", "2"], "`--clear` removes the limits"],
  ])("refuses %p and changes nothing", async (args, reason) => {
    const c = worker();
    await main(["resources", "--cpus", "2", "--memory", "4g"], c.io);
    expect(await main(["resources", ...args], c.io)).toBe(EXIT.refused);
    expect(c.err.join("\n")).toContain(reason);
    expect(c.err.join("\n")).toContain("Nothing was changed.");
    expect(await stored(c)).toEqual({ cpus: 2, memoryBytes: 4 * GIB, pidsLimit: 4096, hardened: true });
  });

  test("refuses an argument it does not know, and one too many", async () => {
    const c = worker();
    expect(await main(["resources", "--swap", "1g"], c.io)).toBe(EXIT.refused);
    expect(await main(["resources", "4"], c.io)).toBe(EXIT.refused);
    expect(await main(["hardening", "on", "off"], c.io)).toBe(EXIT.refused);
    expect(await stored(c)).toEqual(DEFAULT_RUNNER_LIMITS);
  });

  test("refuses more CPUs for one runner than the engine reports", async () => {
    const c = worker();
    expect(await main(["resources", "--cpus", "12"], c.io)).toBe(EXIT.refused);
    expect(c.err).toEqual([
      "Each runner is given 12 CPUs, but the container engine has 10. Set fewer with `running-man-worker resources --cpus <n>`, or give the engine more. Nothing was changed.",
    ]);
    expect(await stored(c)).toEqual(DEFAULT_RUNNER_LIMITS);
  });

  test("refuses CPUs that the allowed runners could not each have to themselves", async () => {
    const c = worker();
    await main(["limit", "3"], c.io);
    c.err.length = 0;
    expect(await main(["resources", "--cpus", "4"], c.io)).toBe(EXIT.refused);
    expect(c.err).toEqual([
      "3 runners at once with 4 CPUs each need 12 CPUs, but the container engine has 10. Lower `running-man-worker limit` or `resources --cpus`, or give the engine more. Nothing was changed.",
    ]);
    expect(await main(["resources", "--cpus", "3"], c.io)).toBe(EXIT.ok);
    expect((await stored(c)).cpus).toBe(3);
  });

  test("refuses more memory for one runner than the engine reports, and says when the sum is more", async () => {
    const c = worker();
    expect(await main(["resources", "--memory", "32g"], c.io)).toBe(EXIT.refused);
    expect(c.err.join("\n")).toContain("Each runner is given 32 GiB of memory, but the container engine has 16 GiB.");
    await main(["limit", "3"], c.io);
    c.err.length = 0;
    expect(await main(["resources", "--memory", "8g"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([
      "Note: 3 runners at once with 8 GiB each could ask for 24 GiB, and the container engine has 16 GiB. Each stays within its own limit, but together they can exhaust the engine.",
    ]);
  });

  test("what the engine reports is what counts, not what the Mac is called", async () => {
    const c = worker();
    c.mac.engine.NCPU = 4;
    c.mac.engine.MemTotal = 4 * GIB;
    expect(await main(["resources", "--cpus", "6"], c.io)).toBe(EXIT.refused);
    expect(await main(["resources", "--memory", "8g"], c.io)).toBe(EXIT.refused);
    expect(await main(["resources", "--cpus", "4", "--memory", "4g"], c.io)).toBe(EXIT.ok);
  });

  test("an engine that does not answer cannot be asked: the values are kept and checked before every start", async () => {
    const c = worker();
    c.mac.failures.set("docker info", "Cannot connect to the Docker daemon");
    expect(await main(["resources", "--cpus", "64"], c.io)).toBe(EXIT.ok);
    expect(c.err.join("\n")).toContain("the container engine did not answer");
    expect((await stored(c)).cpus).toBe(64);
  });

  test("a raised limit is refused where the runners could no longer each have their CPUs", async () => {
    const c = worker();
    await main(["limit", "2"], c.io);
    await main(["resources", "--cpus", "4"], c.io);
    c.err.length = 0;
    expect(await main(["limit", "3"], c.io)).toBe(EXIT.refused);
    expect(c.err).toEqual([
      "3 runners at once with 4 CPUs each need 12 CPUs, but the container engine has 10. Lower `running-man-worker limit` or `resources --cpus`, or give the engine more. Nothing was changed.",
    ]);
    expect((await readLimit(c.io.home)).maxRunners).toBe(2);
    // Lowering is never in the way.
    expect(await main(["limit", "1"], c.io)).toBe(EXIT.ok);
  });

  test("a file that is not valid limits is said, and replaced by the next setting", async () => {
    const c = worker();
    mkdirSync(dirname(resourcesPath(c.io.home)), { recursive: true });
    for (const text of ["{ not json", '{"cpus":"many"}', '{"cpus":4,"hardened":"no"}', "[]", "null"]) {
      writeFileSync(resourcesPath(c.io.home), text);
      c.err.length = 0;
      expect(await main(["resources"], c.io)).toBe(EXIT.error);
      expect(c.err.join("\n")).toContain("does not hold valid runner limits");
      expect(c.err.join("\n")).toContain("no runner is started until then");
    }
    expect(await main(["resources", "--cpus", "2"], c.io)).toBe(EXIT.ok);
    expect(await readResources(c.io.home)).toEqual({ limits: { cpus: 2, memoryBytes: null, pidsLimit: 4096, hardened: true } });
  });

  test("a file written by hand may leave out what it does not set", async () => {
    const c = worker();
    mkdirSync(dirname(resourcesPath(c.io.home)), { recursive: true });
    writeFileSync(resourcesPath(c.io.home), '{"cpus":2}');
    expect(await readResources(c.io.home)).toEqual({ limits: { cpus: 2, memoryBytes: null, pidsLimit: 4096, hardened: true } });
  });
});

describe("a file that names something this worker does not know", () => {
  test("is not valid limits: a limit written under another name is never silently left out", async () => {
    const c = worker();
    mkdirSync(dirname(resourcesPath(c.io.home)), { recursive: true });
    for (const text of ['{"cpus":2,"memory":"8g"}', '{"memoryMb":8192}', '{"Cpus":4}']) {
      writeFileSync(resourcesPath(c.io.home), text);
      expect((await readResources(c.io.home)).problem).toContain("does not hold valid runner limits");
    }
  });

  test("hardening replaces a file that cannot be read, and says that its limits are gone", async () => {
    const c = worker();
    mkdirSync(dirname(resourcesPath(c.io.home)), { recursive: true });
    writeFileSync(resourcesPath(c.io.home), '{"cpus":4,"memoryBytes":"8g"}');
    expect(await main(["hardening", "off"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([
      "Note: the stored limits could not be read and were replaced. Per runner: no CPU limit, no memory limit, 4096 processes; hardened: no. Set CPU and memory again with `running-man-worker resources` if they were limited.",
    ]);
    expect(await readResources(c.io.home)).toEqual({ limits: { cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: false } });
    // One that could be read is built on, with nothing more to say.
    await main(["resources", "--cpus", "2"], c.io);
    c.err.length = 0;
    expect(await main(["hardening", "on"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([]);
    expect(await readResources(c.io.home)).toEqual({ limits: { cpus: 2, memoryBytes: null, pidsLimit: 4096, hardened: true } });
  });
});

describe("resources --cpu-hints", () => {
  const HINT_ON = (n: number) =>
    `CPU hints: on (${n}). Each runner's environment is given PYTEST_XDIST_AUTO_NUM_WORKERS=${n} PYTHON_CPU_COUNT=${n}; a job's own \`env:\` wins. Turn them off with \`running-man-worker resources --cpu-hints off\`.`;
  const HINT_OFF =
    "CPU hints: off. Tools that count the system's CPUs see the container engine's, not the runner's. Turn them on with `running-man-worker resources --cpu-hints on`.";
  const file = (c: ReturnType<typeof worker>) => readFileSync(resourcesPath(c.io.home), "utf8");

  test("are on once a CPU limit is set, and said with the variable and the number; with no CPU limit nothing is said", async () => {
    const c = worker();
    expect(await main(["resources", "--memory", "8g"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([
      "Per runner: no CPU limit, 8 GiB, no swap, 4096 processes; hardened: yes",
      "It applies to runners started from now on; those already running keep what they were started with.",
    ]);
    c.out.length = 0;
    expect(await main(["resources", "--cpus", "4"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([
      "Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes",
      HINT_ON(4),
      "It applies to runners started from now on; those already running keep what they were started with.",
    ]);
    c.out.length = 0;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([
      "Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes",
      HINT_ON(4),
      `Stored in: ${resourcesPath(c.io.home)}`,
      "",
      "Kind               Maximum  CPUs each  Memory each  Memory together",
      "container runners  1        4          8 GiB        8 GiB",
      "Total                       4 in all                8 GiB",
      "Host: ? CPUs, memory not measured",
    ]);
    // Nothing of it is in the file: it is what 0.11.0 wrote for these limits, byte for byte.
    expect(file(c)).toBe(JSON.stringify({ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true }, null, 2) + "\n");
  });

  test("off and on again round-trip through the file, keep every limit, and ask nothing of the engine", async () => {
    const c = worker();
    await main(["resources", "--cpus", "2", "--memory", "4g", "--pids", "512"], c.io);
    const before = file(c);
    c.mac.calls.length = 0;
    c.out.length = 0;
    expect(await main(["resources", "--cpu-hints", "off"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([
      "Per runner: 2 CPUs, 4 GiB, no swap, 512 processes; hardened: yes",
      HINT_OFF,
      "It applies to runners started from now on; those already running keep what they were started with.",
    ]);
    expect(await readResources(c.io.home)).toEqual({ limits: { cpus: 2, memoryBytes: 4 * GIB, pidsLimit: 512, hardened: true, cpuHints: false } });
    expect(JSON.parse(file(c))).toEqual({ cpus: 2, memoryBytes: 4 * GIB, pidsLimit: 512, hardened: true, cpuHints: false });
    expect(statSync(resourcesPath(c.io.home)).mode & 0o777).toBe(0o600);
    // It stays off through a change of limits, of hardening, and through `--clear`.
    await main(["resources", "--cpus", "4"], c.io);
    await main(["hardening", "off"], c.io);
    expect(await stored(c)).toEqual({ cpus: 4, memoryBytes: 4 * GIB, pidsLimit: 512, hardened: false, cpuHints: false });
    await main(["resources", "--clear"], c.io);
    expect(await stored(c)).toEqual({ cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: false, cpuHints: false });
    c.out.length = 0;
    expect(await main(["resources"], c.io)).toBe(EXIT.ok);
    expect(c.out[1]).toBe("CPU hints: off. There is no CPU limit, so there would be nothing to hint at.");
    // On again: the file is the one it was before hints were ever mentioned.
    await main(["hardening", "on"], c.io);
    await main(["resources", "--cpus", "2", "--memory", "4g", "--pids", "512"], c.io);
    c.mac.calls.length = 0;
    expect(await main(["resources", "--cpu-hints", "on"], c.io)).toBe(EXIT.ok);
    expect(file(c)).toBe(before);
    expect(await stored(c)).toEqual({ cpus: 2, memoryBytes: 4 * GIB, pidsLimit: 512, hardened: true });
    expect(c.out.at(-2)).toBe(HINT_ON(2));
    // Turning hints on or off measures nothing: only a limit asks the engine what it has.
    expect(c.mac.calls).toEqual([]);
  });

  test("may be set together with a limit, which is then measured against the engine as ever", async () => {
    const c = worker();
    expect(await main(["resources", "--cpus", "4", "--cpu-hints", "off"], c.io)).toBe(EXIT.ok);
    expect(await stored(c)).toEqual({ cpus: 4, memoryBytes: null, pidsLimit: 4096, hardened: true, cpuHints: false });
    expect(c.mac.dockerCalls).toEqual([["docker", "info", "--format", "{{json .}}"]]);
  });

  test.each([[["--cpu-hints", "yes"]], [["--cpu-hints", "OFF"]], [["--cpu-hints", ""]], [["--cpu-hints", "4"]], [["--cpu-hints=true"]], [["--clear", "--cpu-hints", "off"]]])(
    "refuses %p and changes nothing",
    async (args) => {
      const c = worker();
      await main(["resources", "--cpus", "2"], c.io);
      const before = file(c);
      expect(await main(["resources", ...args], c.io)).toBe(EXIT.refused);
      expect(c.err.join("\n")).toContain("Nothing was changed.");
      expect(file(c)).toBe(before);
    }
  );

  test("a stored value that is not true or false is a file that cannot be used: nothing is started on a guess", async () => {
    const c = worker();
    mkdirSync(dirname(resourcesPath(c.io.home)), { recursive: true });
    writeFileSync(resourcesPath(c.io.home), JSON.stringify({ cpus: 2, memoryBytes: null, pidsLimit: 4096, hardened: true, cpuHints: "off" }));
    expect((await readResources(c.io.home)).problem).toContain("does not hold valid runner limits");
    // Written by hand as true: read as on, which is not stored.
    writeFileSync(resourcesPath(c.io.home), JSON.stringify({ cpus: 2, cpuHints: true }));
    expect(await readResources(c.io.home)).toEqual({ limits: { cpus: 2, memoryBytes: null, pidsLimit: 4096, hardened: true } });
  });

  test("status and check say it on a line of its own, only where there is a CPU limit; check --json says it with the limits", async () => {
    const c = worker();
    await main(["status"], c.io);
    await main(["check"], c.io);
    expect(c.output()).not.toContain("CPU hints");
    await main(["resources", "--cpus", "4", "--memory", "8g"], c.io);
    c.out.length = 0;
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.out.slice(c.out.indexOf("Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes")).slice(0, 2)).toEqual([
      "Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes",
      "CPU hints: on (4)",
    ]);
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out.slice(c.out.indexOf("INFO  Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes")).slice(0, 2)).toEqual([
      "INFO  Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes",
      "INFO  CPU hints: on (4)",
    ]);
    await main(["resources", "--cpu-hints", "off"], c.io);
    c.out.length = 0;
    await main(["status"], c.io);
    await main(["check"], c.io);
    expect(c.out).toContain("CPU hints: off");
    expect(c.out).toContain("INFO  CPU hints: off");
    c.out.length = 0;
    expect(await main(["check", "--json"], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(c.out.join("\n")).perRunner).toEqual({ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true, cpuHints: false });
  });
});

describe("hardening", () => {
  test("is on by default, and can be turned off and on again for this Mac", async () => {
    const c = worker();
    expect(await main(["hardening"], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual(["Per runner: no CPU limit, no memory limit, 4096 processes; hardened: yes"]);
    c.out.length = 0;
    expect(await main(["hardening", "off"], c.io)).toBe(EXIT.ok);
    expect(c.out[0]).toContain("Hardening is off: runners can gain privileges (`sudo` works in an image that has it)");
    expect((await stored(c)).hardened).toBe(false);
    expect(await main(["hardening", "on"], c.io)).toBe(EXIT.ok);
    expect(c.out.join("\n")).toContain("`sudo` does not work in them");
    expect((await stored(c)).hardened).toBe(true);
    // No engine is needed to decide it.
    expect(c.mac.calls).toEqual([]);
  });

  test("keeps the limits that were set", async () => {
    const c = worker();
    await main(["resources", "--cpus", "4", "--memory", "8g", "--pids", "512"], c.io);
    await main(["hardening", "off"], c.io);
    expect(await stored(c)).toEqual({ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 512, hardened: false });
  });

  test.each(["yes", "true", "0", "OFF", ""])("refuses %p and changes nothing", async (value) => {
    const c = worker();
    await main(["hardening", "off"], c.io);
    expect(await main(["hardening", value], c.io)).not.toBe(EXIT.ok);
    expect((await stored(c)).hardened).toBe(false);
  });
});

describe("status and check", () => {
  test("status shows what each runner is given", async () => {
    const c = worker();
    await main(["status"], c.io);
    expect(c.output()).toContain("Per runner: no CPU limit, no memory limit, 4096 processes; hardened: yes");
    await main(["resources", "--cpus", "4", "--memory", "8g"], c.io);
    await main(["hardening", "off"], c.io);
    c.out.length = 0;
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain("Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: no");
  });

  test("check shows the image's configured user and the limits", async () => {
    const c = worker();
    await main(["resources", "--cpus", "4", "--memory", "8g"], c.io);
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain("INFO  Image user: runner (not root)");
    expect(c.out).toContain("INFO  Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes");
    expect(c.out.at(-1)).toBe("Ready: this Mac can run a native linux/arm64 runner.");
    // Read from the image by its id, not from its name.
    expect(c.mac.dockerCalls).toContainEqual(["docker", "image", "inspect", "--format", "{{json .}}", c.mac.imageId]);
  });

  test.each([
    ["", 'WARN  Image user: root (the image names no user); hardening takes root\'s capabilities away.'],
    [undefined, 'WARN  Image user: root (the image names no user); hardening takes root\'s capabilities away.'],
    ["root", 'WARN  Image user: root ("root"); hardening takes root\'s capabilities away.'],
    ["0:0", 'WARN  Image user: root ("0:0"); hardening takes root\'s capabilities away.'],
  ])("check warns about an image configured to run as root (%p), whatever it is called", async (user, line) => {
    const c = worker();
    c.mac.imageUser = user;
    // A warning, not a refusal: the image still passes its checks.
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain(`${line} An image with a non-root USER is safer.`);
  });

  test("check says that a root image keeps its capabilities where hardening is off", async () => {
    const c = worker();
    c.mac.imageUser = "root";
    await main(["hardening", "off"], c.io);
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out.join("\n")).toContain("hardening is off, so it keeps root's usual capabilities");
    expect(c.out.join("\n")).toContain("Note: Hardening is off");
  });

  test("check notes a user it could not read, and prints it with --json", async () => {
    const c = worker();
    const run = c.mac.run.bind(c.mac);
    c.mac.run = async (argv, options) => {
      const result = await run(argv, options);
      // The second look at the image, by its id, comes back unreadable.
      return argv[1] === "image" && argv.at(-1) === c.mac.imageId ? { ...result, stdout: "not json" } : result;
    };
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out).toContain("NOTE  Image user: could not be read from the image");
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).imageUser).toBeNull();
  });

  test("check fails on limits the engine cannot carry, and says which", async () => {
    const c = worker();
    await main(["resources", "--cpus", "4", "--memory", "8g"], c.io);
    // The engine was given fewer CPUs afterwards.
    c.mac.engine.NCPU = 2;
    c.out.length = 0;
    expect(await main(["check"], c.io)).toBe(EXIT.checkFailed);
    expect(c.out).toContain(
      "FAIL  Per-runner limits: Each runner is given 4 CPUs, but the container engine has 2. Set fewer with `running-man-worker resources --cpus <n>`, or give the engine more."
    );
    expect(c.out.at(-1)).toBe("Refused: no runner is started with these per-runner limits.");
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    expect(JSON.parse(c.out.join("\n")).limitsRefusal).toContain("Each runner is given 4 CPUs");
  });
});
