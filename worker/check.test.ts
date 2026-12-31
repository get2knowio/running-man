import { describe, expect, test } from "bun:test";
import { createHarness } from "../tests/support";
import { jobProcess } from "./docker";
import { cli } from "./harness";
import { EXIT, main } from "./main";
import { loadLastIsolation } from "./state";
import { ISOLATION_SENTENCES } from "../shared/isolation";

describe("check", () => {
  test("prints one line per check with its observed value and exits 0", async () => {
    const c = cli(createHarness());
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out.filter((line) => line.startsWith("PASS"))).toHaveLength(7);
    expect(c.output()).toContain("linux/aarch64");
    expect(c.output()).toContain("Ready");
  });

  test("exits 3 and names the refusal", async () => {
    const c = cli(createHarness());
    c.mac.images["amd64/ubuntu:24.04"] = { local: null, remote: ["amd64"] };
    expect(await main(["check", "--image", "amd64/ubuntu:24.04"], c.io)).toBe(EXIT.checkFailed);
    expect(c.output()).toContain("FAIL  Image is linux/arm64");
    expect(c.output()).toContain("[image_missing_arm64]");
    expect(c.output()).toContain("SKIP");
  });

  test("--json prints the measured facts", async () => {
    const c = cli(createHarness());
    await main(["check", "--json"], c.io);
    const facts = JSON.parse(c.out.join("\n"));
    expect(Object.keys(facts)).toEqual(["host", "engine", "image", "runnerBinary", "errors", "checkedImage", "isolation", "offerings", "imageUser", "perRunner", "limitsRefusal", "limitsWarning", "reserved"]);
    expect(facts).toMatchObject({ imageUser: "runner", perRunner: { cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: true }, limitsRefusal: null });
    expect(facts.isolation.result).toBe("isolated");
    // What this Mac reports to the server as offered: measured from the machine and its engine.
    expect(facts.offerings).toEqual(["linux/arm64/docker-container"]);
  });

  test("shows the measured isolation as information, and what it made is gone", async () => {
    const c = cli(createHarness());
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("INFO  Runners kept apart on the network: isolated (same network: connection refused (the peer answered); other network: no answer (timed out))");
    expect(c.output()).not.toMatch(/Warning|Note:/);
    expect(c.mac.probeContainers.size + c.mac.probeNetworks.size).toBe(0);
    expect(await loadLastIsolation(c.io.home)).toMatchObject({ result: "isolated", at: c.mac.clocks.wall() });
  });

  test("runners that can reach each other are a warning, never a failed check", async () => {
    const c = cli(createHarness());
    c.mac.crossNetwork = "refused";
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.out.filter((line) => line.startsWith("PASS"))).toHaveLength(7);
    expect(c.output()).not.toContain("FAIL");
    expect(c.output()).toContain("WARN  Runners kept apart on the network: not isolated");
    expect(c.output()).toContain("Ready");
    expect(c.output()).toContain(`Warning: ${ISOLATION_SENTENCES.not_isolated}`);
    expect((await loadLastIsolation(c.io.home))?.result).toBe("not_isolated");
  });

  test("an isolation that could not be measured is a note, never a failed check", async () => {
    const c = cli(createHarness());
    c.mac.failures.set("docker network create", "no free address range");
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("NOTE  Runners kept apart on the network: unknown (docker network create: no free address range)");
    expect(c.output()).toContain(`Note: ${ISOLATION_SENTENCES.unknown}`);
  });

  test("isolation is not measured with an image that failed its checks, and what was known stays", async () => {
    const c = cli(createHarness());
    await main(["check"], c.io);
    c.mac.images["amd64/ubuntu:24.04"] = { local: null, remote: ["amd64"] };
    const before = c.mac.dockerCalls.length;
    expect(await main(["check", "--image", "amd64/ubuntu:24.04"], c.io)).toBe(EXIT.checkFailed);
    expect(c.mac.dockerCalls.slice(before).some((call) => call.join(" ").includes("running-man.probe"))).toBe(false);
    expect((await loadLastIsolation(c.io.home))?.result).toBe("isolated");
  });

  test("contacts no server", async () => {
    const c = cli(createHarness());
    c.io.fetch = async () => {
      throw new Error("must not be called");
    };
    expect(await main(["check"], c.io)).toBe(EXIT.ok);
  });

  test("refuses an image reference that looks like a flag", async () => {
    const c = cli(createHarness());
    expect(await main(["check", "--image=--privileged"], c.io)).toBe(EXIT.refused);
    expect(c.mac.calls).toHaveLength(0);
  });
});

describe("docker top", () => {
  // As `docker top <name>` prints on Linux engines.
  const header = "UID                 PID                 PPID                C                   STIME               TTY                 TIME                CMD\n";
  const listener = "1001                4242                4220                0                   10:00               ?                   00:00:01            /home/runner/bin/Runner.Listener run --jitconfig\n";
  const job = "1001                4300                4242                2                   10:01               ?                   00:00:04            /home/runner/bin/Runner.Worker spawnclient 90 93\n";
  const result = (stdout: string, exitCode = 0) => ({ stdout, stderr: "", exitCode });

  test("tells a job process from an idle listener, and admits when it cannot", () => {
    expect(jobProcess(result(header + listener + job))).toBe("running");
    expect(jobProcess(result(header + listener))).toBe("none");
    expect(jobProcess(result(header))).toBe("unknown");
    expect(jobProcess(result(""))).toBe("unknown");
    expect(jobProcess(result("garbled\noutput\n"))).toBe("unknown");
    expect(jobProcess(result(header + listener, 1))).toBe("unknown");
  });
});
