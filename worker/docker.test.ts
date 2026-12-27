import { describe, expect, test } from "bun:test";
import { DEFAULT_RUNNER_LIMITS } from "../shared/resources";
import { createDocker, JIT_CONFIG_ENV, parseContainerList, parseNetworkList, parseSlots } from "./docker";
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
  const launch = { name: "rm-test-1", runnerId: "rnr_a", hostId: "host_1", imageId: IMAGE, jitConfig: JIT };
  const GIB = 1024 ** 3;

  async function argvOf(slot: number, limits: Partial<typeof DEFAULT_RUNNER_LIMITS> = {}) {
    const mac = new FakeMac();
    // Not awaited: the fake's `docker run` returns when the runner ends.
    void createDocker(mac).runRunner({ ...launch, slot, limits: { ...DEFAULT_RUNNER_LIMITS, ...limits } });
    const [call] = mac.calls;
    // Whatever is asked for, the launch secret travels in the child environment only.
    expect(call!.env).toEqual({ [JIT_CONFIG_ENV]: JIT });
    expect(call!.argv.join(" ")).not.toContain(JIT);
    for (const flag of ["--privileged", "--volume", "--mount", "-v", "--user", "--cap-add"]) expect(call!.argv).not.toContain(flag);
    return call!.argv;
  }

  const head = (slot: number) => [
    "docker", "run", "--rm", "--name", "rm-test-1", "--platform", "linux/arm64",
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
});
