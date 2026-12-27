import { describe, expect, test } from "bun:test";
import { createDocker, PROBE_LABEL_KEY, RUNNER_LABEL_KEY } from "./docker";
import { measureIsolation, PROBE_STALE_MS, sweepProbes } from "./isolation";
import { FakeMac } from "./testing";

const IMAGE = "sha256:" + "a".repeat(64);
const NOW = 1_700_000_000_000;

const probe = (mac: FakeMac, now = NOW) => measureIsolation(createDocker(mac), { imageId: IMAGE, now: () => now, tag: "t1", platform: "linux/arm64" });
const nothingLeft = (mac: FakeMac) => {
  expect(mac.probeContainers.size).toBe(0);
  expect(mac.probeNetworks.size).toBe(0);
};

describe("the isolation probe", () => {
  test("no answer from the other network, an answer within one: isolated", async () => {
    const mac = new FakeMac();
    expect(await probe(mac)).toEqual({
      result: "isolated",
      observed: "same network: connection refused (the peer answered); other network: no answer (timed out)",
    });
    nothingLeft(mac);
  });

  test("a refusal from the other network means the peer answered: not isolated", async () => {
    const mac = new FakeMac();
    mac.crossNetwork = "refused";
    expect((await probe(mac)).result).toBe("not_isolated");
    nothingLeft(mac);
  });

  test("a connection across networks: not isolated", async () => {
    const mac = new FakeMac();
    mac.crossNetwork = "connected";
    expect((await probe(mac)).result).toBe("not_isolated");
  });

  test("no route across networks: isolated", async () => {
    const mac = new FakeMac();
    mac.crossNetwork = "no_route";
    expect((await probe(mac)).result).toBe("isolated");
  });

  test("runs only the verified image, marked as a probe and never as a runner, with no mount and no privilege", async () => {
    const mac = new FakeMac();
    await probe(mac);
    const runs = mac.dockerCalls.filter((call) => call[1] === "run");
    expect(runs).toHaveLength(3);
    for (const run of runs) {
      expect(run).toContain(IMAGE);
      expect(run).toContain(`${PROBE_LABEL_KEY}=${NOW}`);
      expect(run).toContain("--rm");
      expect(run.join(" ")).not.toContain(RUNNER_LABEL_KEY);
      expect(run.some((arg) => ["-v", "--volume", "--mount", "--privileged", "-e", "--env"].includes(arg))).toBe(false);
      // Confined as a hardened runner is, with a process limit (#75). The probe measures as it did: the results above and below are read through these.
      const at = run.indexOf("--pids-limit");
      expect(run.slice(at, at + 6)).toEqual(["--pids-limit", "64", "--security-opt", "no-new-privileges", "--cap-drop", "ALL"]);
      expect(at).toBeLessThan(run.indexOf("--entrypoint"));
    }
    // The control from the peer's own network, then the attempt from the other one.
    expect(runs.map((run) => run[run.indexOf("--network") + 1])).toEqual(["rm-probe-t1-a", "rm-probe-t1-a", "rm-probe-t1-b"]);
    // The address is an argument to a fixed script.
    expect(runs[2]!.slice(-3)).toEqual(["probe", "172.30.0.2", "9"]);
    expect(runs[2]!.at(-4)).not.toContain("172.30.0.2");
    // Nothing of a probe is listed as a runner's.
    expect(mac.networks.size).toBe(0);
    expect(mac.containers.size).toBe(0);
  });

  test.each([
    ["the networks cannot be made", "docker network create", "docker network create: no free address range"],
    ["the peer cannot be started", "docker run -d", "docker run (peer): no free address range"],
    ["the peer's address cannot be read", "docker inspect", "docker inspect (peer address): no free address range"],
  ])("unknown when %s, and what was made is removed", async (_name, prefix, observed) => {
    const mac = new FakeMac();
    mac.failures.set(prefix, "no free address range");
    expect(await probe(mac)).toEqual({ result: "unknown", observed });
    nothingLeft(mac);
  });

  test("unknown when an attempt cannot run, and what was made is removed", async () => {
    const mac = new FakeMac();
    mac.failures.set("docker run --rm", "exec /bin/sh: no such file or directory");
    const measured = await probe(mac);
    expect(measured.result).toBe("unknown");
    expect(measured.observed).toContain("exec /bin/sh: no such file or directory");
    nothingLeft(mac);
  });

  test("an address that is not one never reaches a command line", async () => {
    const mac = new FakeMac();
    const run = mac.run.bind(mac);
    mac.run = async (argv, options) => (argv[1] === "inspect" ? { exitCode: 0, stdout: "$(reboot)\n", stderr: "" } : run(argv, options));
    expect((await probe(mac)).result).toBe("unknown");
    expect(mac.calls.flatMap((call) => call.argv).join(" ")).not.toContain("reboot");
    nothingLeft(mac);
  });

  test("the removal is attempted by id, container before networks, even when the measurement throws", async () => {
    const mac = new FakeMac();
    const run = mac.run.bind(mac);
    mac.run = async (argv, options) => {
      if (argv[1] === "inspect") throw new Error("the engine went away");
      return run(argv, options);
    };
    await expect(probe(mac)).rejects.toThrow("the engine went away");
    const removals = mac.dockerCalls.filter((call) => call[1] === "rm" || (call[1] === "network" && call[2] === "rm")).map((call) => call.slice(1).join(" "));
    expect(removals).toEqual(["rm -f p1", "network rm rm-probe-t1-a", "network rm rm-probe-t1-b"]);
    nothingLeft(mac);
  });

  test("what an earlier probe left when it was cut short is removed; one under way is left alone", async () => {
    const mac = new FakeMac();
    const old = String(NOW - PROBE_STALE_MS);
    const recent = String(NOW - 1000);
    mac.probeNetworks.set("rm-probe-old-a", old);
    mac.probeNetworks.set("rm-probe-new-a", recent);
    mac.probeContainers.set("p-old", { stamp: old, network: "rm-probe-old-a" });
    mac.probeContainers.set("p-new", { stamp: recent, network: "rm-probe-new-a" });
    await sweepProbes(createDocker(mac), NOW);
    expect([...mac.probeContainers.keys()]).toEqual(["p-new"]);
    expect([...mac.probeNetworks.keys()]).toEqual(["rm-probe-new-a"]);
  });

  test("a mark that carries no time is a leftover", async () => {
    const mac = new FakeMac();
    mac.probeNetworks.set("rm-probe-odd", "");
    await sweepProbes(createDocker(mac), NOW);
    expect(mac.probeNetworks.size).toBe(0);
  });
});
