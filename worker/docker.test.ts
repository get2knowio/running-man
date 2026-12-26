import { describe, expect, test } from "bun:test";
import { createDocker, ENGINE_PLATFORMS, parseContainerList, parseNetworkList } from "./docker";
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
});

/**
 * Every argument list the module can produce: each function of `createDocker`, called once for
 * each platform it may name. A function added to the module and not to this list fails the first test.
 */
function everyCommand(platform: string) {
  const mac = new FakeMac();
  const docker = createDocker(mac);
  const calls: Record<keyof typeof docker, () => unknown> = {
    contextInspect: () => docker.contextInspect(),
    info: () => docker.info(),
    imageInspect: () => docker.imageInspect("ghcr.io/actions/actions-runner:latest"),
    pull: () => docker.pull("ghcr.io/actions/actions-runner:latest", platform),
    probe: () => docker.probe("sha256:abc", platform),
    runRunner: () => docker.runRunner({ name: "rm-a-b", runnerId: "rnr_a", hostId: "host_a", imageId: "sha256:abc", jitConfig: "SECRET-JIT", platform }),
    list: () => (docker.list(), docker.list("rnr_a")),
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

describe("every engine command the worker can build (008 contracts/worker-cli.md)", () => {
  /** Never, in any command: what would let a job reach the machine, another container, or a secret on a command line. */
  const FORBIDDEN = [/^-v$/, /^--volume/, /^--mount/, /^--privileged/, /^--cap-add/, /^--device/, /^--pid/, /^--security-opt/, /^--ipc/, /^--userns/, /^--volumes-from/];

  test("the list here is every function the module has", () => {
    const { names, all } = everyCommand("linux/arm64");
    expect(names.sort()).toEqual(all.sort());
  });

  test.each([...ENGINE_PLATFORMS] as string[])("%s: no command carries a forbidden flag, a host network, or a value for an environment variable", (platform) => {
    const { mac } = everyCommand(platform);
    expect(mac.dockerCalls.length).toBeGreaterThan(20);
    for (const argv of mac.dockerCalls) {
      for (const argument of argv) for (const forbidden of FORBIDDEN) expect(argument).not.toMatch(forbidden);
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
      expect(() => docker.runRunner({ name: "n", runnerId: "r", hostId: "h", imageId: "i", jitConfig: "j", platform })).toThrow();
      expect(() => docker.probePeer("n", 1, "i", platform)).toThrow();
      expect(() => docker.probeConnect("n", 1, "i", "172.30.0.2", platform)).toThrow();
      expect(mac.calls).toEqual([]);
    }
  );
});
