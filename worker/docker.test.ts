import { describe, expect, test } from "bun:test";
import { DEFAULT_RUNNER_LIMITS, type RunnerLimits } from "../shared/resources";
import { cpusOf, createDocker, ENGINE_PLATFORMS, HEADER_PROBE_CONFINEMENT, PROBE_CONFINEMENT, JIT_CONFIG_ENV, parseContainerList, parseCpusets, parseHeldSlots, parseNetworkList, parseSlots } from "./docker";
import { FakeMac } from "./testing";

describe("docker commands", () => {
  test("finds by label, and removes and waits by id only", async () => {
    const mac = new FakeMac();
    const docker = createDocker(mac);
    await docker.list();
    await docker.list("rnr_a");
    await docker.networks("rnr_a");
    await docker.remove("c1");
    await docker.wait("c1");
    await docker.networkRemove("n1");
    expect(mac.dockerCalls).toEqual([
      ["docker", "ps", "-a", "--filter", "label=running-man.runner", "--format", expect.stringContaining("{{.ID}}\t")],
      ["docker", "ps", "-a", "--filter", "label=running-man.runner=rnr_a", "--format", expect.any(String)],
      ["docker", "network", "ls", "--filter", "label=running-man.runner=rnr_a", "--format", '{{.ID}}\t{{.Label "running-man.runner"}}'],
      ["docker", "rm", "-f", "c1"],
      ["docker", "wait", "c1"],
      ["docker", "network", "rm", "n1"],
    ]);
  });

  test("reads ids, state, exit code and the host mark", () => {
    const listed = 'abc\trnr_a\trunning\thost_1\tUp 3 minutes\ndef\trnr_b\texited\t\tExited (137) 1 minute ago\n';
    expect(parseContainerList(listed)).toEqual([
      { containerId: "abc", runnerId: "rnr_a", state: "running", hostLabel: "host_1" },
      { containerId: "def", runnerId: "rnr_b", state: "exited", exitCode: 137, hostLabel: null },
    ]);
    expect(parseNetworkList("n1\trnr_a\n")).toEqual([{ networkId: "n1", runnerId: "rnr_a" }]);
  });

  test("reads the slot each listed container holds, and none from one without the mark", () => {
    const listed = [
      "abc\trnr_a\trunning\thost_1\tUp 3 minutes\t1",
      "def\trnr_b\texited\t\tExited (137) 1 minute ago\t0",
      "ghi\trnr_c\trunning\thost_1\tUp 3 minutes\t",
      "jkl\trnr_d\trunning\thost_1\tUp 3 minutes\t-1",
      "mno\trnr_e\trunning\thost_1\tUp 3 minutes\ttwo",
    ].join("\n");
    expect(parseSlots(listed)).toEqual([1, 0]);
    // The list itself reads as before.
    expect(parseContainerList(listed).map((c) => c.runnerId)).toEqual(["rnr_a", "rnr_b", "rnr_c", "rnr_d", "rnr_e"]);
    expect(parseContainerList(listed)[1]).toEqual({ containerId: "def", runnerId: "rnr_b", state: "exited", exitCode: 137, hostLabel: null });
  });
});

describe("the runner container", () => {
  const JIT = "the-launch-secret";
  const IMAGE = "sha256:" + "a".repeat(64);
  const launch = { name: "rm-test-1", runnerId: "rnr_a", hostId: "host_1", imageId: IMAGE, jitConfig: JIT, platform: "linux/arm64" };
  const GIB = 1024 ** 3;

  async function argvOf(slot: number, limits: Partial<typeof DEFAULT_RUNNER_LIMITS> = {}, platform = "linux/arm64") {
    const mac = new FakeMac();
    // Not awaited: the fake's `docker run` returns when the runner ends.
    void createDocker(mac).runRunner({ ...launch, platform, slot, limits: { ...DEFAULT_RUNNER_LIMITS, ...limits } });
    const [call] = mac.calls;
    // Whatever is asked for, the launch secret travels in the child environment only.
    expect(call!.env).toEqual({ [JIT_CONFIG_ENV]: JIT });
    expect(call!.argv.join(" ")).not.toContain(JIT);
    for (const flag of ["--privileged", "--volume", "--mount", "-v", "--user", "--cap-add"]) expect(call!.argv).not.toContain(flag);
    return call!.argv;
  }

  const head = (slot: number, platform = "linux/arm64") => [
    "docker", "run", "--rm", "--name", "rm-test-1", "--platform", platform,
    "--label", "running-man.runner=rnr_a", "--label", "running-man.host=host_1", "--label", `running-man.slot=${slot}`,
    "--network", "rm-rnr_a",
  ];
  const tail = ["--entrypoint", "/home/runner/run.sh", "-e", "ACTIONS_RUNNER_INPUT_JITCONFIG", IMAGE];
  const hardened = ["--security-opt", "no-new-privileges", "--cap-drop", "ALL"];

  test("by default is hardened, with a process limit and no CPU or memory limit", async () => {
    expect(await argvOf(0)).toEqual([...head(0), "--pids-limit", "4096", ...hardened, ...tail]);
  });

  test("with limits set is pinned to its slot's CPUs and given memory with no swap on top", async () => {
    const limits = { cpus: 4, memoryBytes: 8 * GIB };
    const resources = (cpuset: string) => ["--cpus", "4", "--cpuset-cpus", cpuset, "--memory", "8589934592", "--memory-swap", "8589934592"];
    expect(await argvOf(0, limits)).toEqual([...head(0), "--pids-limit", "4096", ...hardened, ...resources("0-3"), ...tail]);
    expect(await argvOf(1, limits)).toEqual([...head(1), "--pids-limit", "4096", ...hardened, ...resources("4-7"), ...tail]);
    expect(await argvOf(2, limits)).toEqual([...head(2), "--pids-limit", "4096", ...hardened, ...resources("8-11"), ...tail]);
  });

  test("each limit stands by itself", async () => {
    expect(await argvOf(1, { cpus: 2 })).toEqual([...head(1), "--pids-limit", "4096", ...hardened, "--cpus", "2", "--cpuset-cpus", "2-3", ...tail]);
    expect(await argvOf(0, { memoryBytes: GIB, pidsLimit: 512 })).toEqual([
      ...head(0), "--pids-limit", "512", ...hardened, "--memory", "1073741824", "--memory-swap", "1073741824", ...tail,
    ]);
  });

  test("with hardening off keeps the process limit and drops only the two confinement flags", async () => {
    expect(await argvOf(0, { hardened: false })).toEqual([...head(0), "--pids-limit", "4096", ...tail]);
    expect(await argvOf(1, { hardened: false, cpus: 4, memoryBytes: 8 * GIB })).toEqual([
      ...head(1), "--pids-limit", "4096", "--cpus", "4", "--cpuset-cpus", "4-7", "--memory", "8589934592", "--memory-swap", "8589934592", ...tail,
    ]);
  });

  test("on a Linux x64 host is confined and limited in exactly the same way: only the platform named differs", async () => {
    const limits = { cpus: 4, memoryBytes: 8 * GIB };
    const resources = ["--cpus", "4", "--cpuset-cpus", "4-7", "--memory", "8589934592", "--memory-swap", "8589934592"];
    expect(await argvOf(0, {}, "linux/amd64")).toEqual([...head(0, "linux/amd64"), "--pids-limit", "4096", ...hardened, ...tail]);
    expect(await argvOf(1, limits, "linux/amd64")).toEqual([...head(1, "linux/amd64"), "--pids-limit", "4096", ...hardened, ...resources, ...tail]);
    expect(await argvOf(0, { hardened: false }, "linux/amd64")).toEqual([...head(0, "linux/amd64"), "--pids-limit", "4096", ...tail]);
    // The platform is the one given, and nothing in the argument list names the other.
    expect(await argvOf(1, limits, "linux/amd64")).not.toContain("linux/arm64");
    expect(await argvOf(1, limits, "linux/arm64")).not.toContain("linux/amd64");
  });
});

/**
 * Every argument list the module can produce: each function of `createDocker`, called once for
 * each platform it may name. A function added to the module and not to this list fails the first test.
 */
function everyCommand(platform: string, limits: RunnerLimits = { cpus: 2, memoryBytes: 1024 ** 3, pidsLimit: 512, hardened: true }) {
  const mac = new FakeMac();
  const docker = createDocker(mac);
  const calls: Record<keyof typeof docker, () => unknown> = {
    contextInspect: () => docker.contextInspect(),
    info: () => docker.info(),
    imageInspect: () => docker.imageInspect("ghcr.io/actions/actions-runner:latest"),
    pull: () => docker.pull("ghcr.io/actions/actions-runner:latest", platform),
    imageRemove: () => docker.imageRemove("sha256:abc"),
    probe: () => docker.probe("sha256:abc", platform),
    runRunner: () => docker.runRunner({ name: "rm-a-b", runnerId: "rnr_a", hostId: "host_a", imageId: "sha256:abc", jitConfig: "SECRET-JIT", platform, slot: 1, limits }),
    list: () => (docker.list(), docker.list("rnr_a")),
    cpusets: () => docker.cpusets(["c1", "c2"]),
    remove: () => docker.remove("c1"),
    wait: () => docker.wait("c1"),
    networkCreate: () => docker.networkCreate("rnr_a"),
    networkRemove: () => docker.networkRemove("n1"),
    networks: () => (docker.networks(), docker.networks("rnr_a")),
    top: () => docker.top("c1"),
    probeNetworkCreate: () => docker.probeNetworkCreate("rm-probe-t-a", 1),
    probePeer: () => docker.probePeer("rm-probe-t-a", 1, "sha256:abc", platform),
    containerAddress: () => docker.containerAddress("p1"),
    probeConnect: () => docker.probeConnect("rm-probe-t-b", 1, "sha256:abc", "172.30.0.2", platform),
    probeContainers: () => docker.probeContainers(),
    probeNetworks: () => docker.probeNetworks(),
  };
  for (const call of Object.values(calls)) void call();
  return { mac, names: Object.keys(calls), all: Object.keys(docker) };
}

describe("the CPUs each container is pinned to (#77)", () => {
  test("are asked of the engine for the containers listed, in one command that reads and changes nothing", async () => {
    const mac = new FakeMac();
    await createDocker(mac).cpusets(["abc", "def"]);
    expect(mac.dockerCalls).toEqual([["docker", "inspect", "--format", "{{.Id}}\t{{.HostConfig.CpusetCpus}}", "abc", "def"]]);
  });

  test("are read by container id; a container pinned to none holds none, and a line that cannot be read is left out", () => {
    const full = "abc123abc123" + "0".repeat(52);
    const read = parseCpusets(`${full}\t0-3\ndef456def456\t\nghi789\tsome\n\nError: No such object: gone\n`);
    expect([...read]).toEqual([[full, [0, 1, 2, 3]], ["def456def456", []]]);
    // The list gives the start of the id, the engine all of it.
    expect(cpusOf(read, "abc123abc123")).toEqual([0, 1, 2, 3]);
    expect(cpusOf(read, "def456def456")).toEqual([]);
    expect(cpusOf(read, "ghi789")).toBeNull();
    expect(cpusOf(read, "zzz")).toBeNull();
  });

  test("every container listed is read with its slot, also one without the mark", () => {
    expect(parseHeldSlots("abc\trnr_a\trunning\thost_1\tUp 3 minutes\t1\nghi\trnr_c\trunning\thost_1\tUp 3 minutes\t\n")).toEqual([
      { containerId: "abc", slot: 1 },
      { containerId: "ghi", slot: null },
    ]);
  });
});

describe("every engine command the worker can build (008 contracts/worker-cli.md)", () => {
  /** Never, in any command: what would let a job reach the machine, another container, or a secret on a command line. */
  const FORBIDDEN = [/^-v$/, /^--volume/, /^--mount/, /^--privileged/, /^--cap-add/, /^--device/, /^--pid$/, /^--pid=/, /^--security-opt=/, /^--ipc/, /^--userns/, /^--volumes-from/];
  /**
   * From 0.5.1 the runner is started with flags that take something away from it. Each may carry
   * only the value that confines: a `--security-opt` that loosens (`seccomp=unconfined`,
   * `apparmor=unconfined`, `label=disable`) is as forbidden as it was.
   */
  const CONFINING: Record<string, RegExp> = {
    "--security-opt": /^no-new-privileges$/,
    "--cap-drop": /^ALL$/,
    "--pids-limit": /^[1-9]\d*$/,
    "--cpus": /^[1-9]\d*$/,
    "--cpuset-cpus": /^\d+(-\d+)?$/,
    "--memory": /^[1-9]\d*$/,
    "--memory-swap": /^[1-9]\d*$/,
  };
  const UNLIMITED: RunnerLimits = { ...DEFAULT_RUNNER_LIMITS, hardened: false };

  test("the list here is every function the module has", () => {
    const { names, all } = everyCommand("linux/arm64");
    expect(names.sort()).toEqual(all.sort());
  });

  test.each([...ENGINE_PLATFORMS] as string[])("%s: no command carries a forbidden flag, a host network, or a value for an environment variable", (platform) => {
    // With every limit set and hardened, and with none and hardening off: every flag the runner can be started with.
    const [mac, loose] = [everyCommand(platform).mac, everyCommand(platform, UNLIMITED).mac];
    expect(mac.dockerCalls.length).toBeGreaterThan(20);
    const confined = (argv: string[]) => argv.filter((argument) => argument in CONFINING);
    const isRunner = (argv: string[]) => argv.includes("--name");
    const starts = (calls: string[][]) => calls.filter((argv) => argv[1] === "run");
    // Nothing but a `docker run` carries any of them, and every `docker run` is confined: the runner and the three probes.
    expect(mac.dockerCalls.filter((argv) => confined(argv).length > 0)).toEqual(starts(mac.dockerCalls));
    expect(starts(mac.dockerCalls)).toHaveLength(4);
    // The runner with all of them; with hardening off and no limits, only its process limit stays.
    expect(starts(mac.dockerCalls).filter(isRunner).map((argv) => confined(argv).sort())).toEqual([Object.keys(CONFINING).sort()]);
    expect(starts(loose.dockerCalls).filter(isRunner).map(confined)).toEqual([["--pids-limit"]]);
    // The isolation probe's containers are started as a hardened runner is, whatever the runner's hardening is set to (#75).
    const hardening = (argv: string[]) => argv.filter((argument, index) => ["--security-opt", "--cap-drop"].includes(argument) || ["--security-opt", "--cap-drop"].includes(argv[index - 1]!));
    const hardenedRunner = starts(mac.dockerCalls).find(isRunner)!;
    expect(hardening(hardenedRunner)).toEqual(["--security-opt", "no-new-privileges", "--cap-drop", "ALL"]);
    for (const calls of [mac.dockerCalls, loose.dockerCalls]) {
      const probes = starts(calls).filter((argv) => !isRunner(argv));
      expect(probes).toHaveLength(3);
      // The one that reads the runner program's header has no network; the other two are the isolation probe's.
      const isHeader = (argv: string[]) => argv[argv.indexOf("--network") + 1] === "none";
      expect(probes.filter(isHeader)).toHaveLength(1);
      for (const probe of probes) {
        const confinement = isHeader(probe) ? HEADER_PROBE_CONFINEMENT : PROBE_CONFINEMENT;
        const at = probe.indexOf("--pids-limit");
        expect(probe.slice(at, at + confinement.length)).toEqual([...confinement]);
        expect(probe[at + 1]).toBe("64");
        // Before the entrypoint and the image: options of the engine, not arguments of the probe's script.
        expect(probe[at + confinement.length]).toBe("--entrypoint");
        // The header probe gates every launch and reads a file as the image's user, root included: it keeps
        // its capabilities, as in 0.6.0, and is given the process limit and no-new-privileges.
        expect(hardening(probe)).toEqual(isHeader(probe) ? ["--security-opt", "no-new-privileges"] : hardening(hardenedRunner));
      }
    }
    expect([...PROBE_CONFINEMENT]).toEqual(["--pids-limit", "64", "--security-opt", "no-new-privileges", "--cap-drop", "ALL"]);
    expect([...HEADER_PROBE_CONFINEMENT]).toEqual(["--pids-limit", "64", "--security-opt", "no-new-privileges"]);
    for (const argv of [...mac.dockerCalls, ...loose.dockerCalls]) {
      for (const argument of argv) for (const forbidden of FORBIDDEN) expect(argument).not.toMatch(forbidden);
      argv.forEach((argument, index) => {
        if (argument in CONFINING) expect(argv[index + 1]).toMatch(CONFINING[argument]!);
      });
      const networks = argv.flatMap((argument, index) => (argument === "--network" ? [argv[index + 1]] : []));
      expect(networks).not.toContain("host");
      expect(argv.some((argument) => argument.startsWith("--network=") || argument === "--net" || argument.startsWith("--net="))).toBe(false);
      // `-e NAME` only: the value travels in the child's environment.
      const variables = argv.flatMap((argument, index) => (argument === "-e" || argument === "--env" ? [argv[index + 1]!] : []));
      for (const variable of variables) expect(variable).toMatch(/^[A-Z_][A-Z0-9_]*$/);
      expect(argv.some((argument) => argument.startsWith("--env=") || argument.startsWith("--env-file"))).toBe(false);
      expect(argv.join(" ")).not.toContain("SECRET-JIT");
    }
    // The secret reached the one command that needs it, in its environment.
    expect(mac.calls.filter((call) => call.env).map((call) => call.env)).toEqual([{ ACTIONS_RUNNER_INPUT_JITCONFIG: "SECRET-JIT" }]);
  });

  test.each([...ENGINE_PLATFORMS] as string[])("%s: every command that pulls or runs an image names that platform, and no command names another", (platform) => {
    const { mac } = everyCommand(platform);
    const named = mac.dockerCalls.filter((argv) => argv.includes("--platform"));
    // pull, the runner-program probe, the runner itself, and the two kinds of isolation-probe container.
    expect(named.map((argv) => argv[1])).toEqual(["pull", "run", "run", "run", "run"]);
    for (const argv of named) {
      expect(argv.filter((argument) => argument === "--platform")).toHaveLength(1);
      expect(argv[argv.indexOf("--platform") + 1]).toBe(platform);
    }
    // Everything that pulls or runs is among them.
    expect(mac.dockerCalls.filter((argv) => argv[1] === "pull" || argv[1] === "run")).toEqual(named);
    const other = [...ENGINE_PLATFORMS].find((candidate) => candidate !== platform)!;
    expect(mac.dockerCalls.flat()).not.toContain(other);
  });

  test.each(["linux/386", "linux/arm/v7", "windows/amd64", "darwin/arm64", "", "linux/arm64 --privileged"])(
    "a platform of %p is refused before the engine is asked anything",
    (platform) => {
      const mac = new FakeMac();
      const docker = createDocker(mac);
      expect(() => docker.pull("image", platform)).toThrow("Refusing to name the platform");
      expect(() => docker.probe("sha256:abc", platform)).toThrow();
      expect(() => docker.runRunner({ name: "n", runnerId: "r", hostId: "h", imageId: "i", jitConfig: "j", platform, slot: 0, limits: DEFAULT_RUNNER_LIMITS })).toThrow();
      expect(() => docker.probePeer("n", 1, "i", platform)).toThrow();
      expect(() => docker.probeConnect("n", 1, "i", "172.30.0.2", platform)).toThrow();
      expect(mac.calls).toEqual([]);
    }
  );
});
