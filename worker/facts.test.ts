import { createDocker } from "./docker";
/** Facts built from recorded command output, one Mac configuration per refusal. */
import { describe, expect, test } from "bun:test";
import { evaluate, type RefusalCode } from "../shared/verification";
import { collectFacts, describeHost, measureImageId } from "./facts";
import { FAKE_UUID, FakeMac } from "./testing";

const IMAGE = "ghcr.io/actions/actions-runner:latest";

async function measure(mac: FakeMac, options: { imageRef?: string; env?: Record<string, string>; processArch?: string } = {}) {
  const facts = await collectFacts(mac, {
    imageRef: options.imageRef ?? IMAGE,
    env: options.env ?? {},
    processArch: options.processArch ?? "arm64",
  });
  return { facts, verdict: evaluate(facts) };
}

const pulled = (mac: FakeMac) => mac.dockerCalls.filter((c) => c[1] === "pull");
const ran = (mac: FakeMac) => mac.dockerCalls.filter((c) => c[1] === "run");

describe("collectFacts", () => {
  test("passes a native Apple Silicon Mac and probes the image by id", async () => {
    const mac = new FakeMac();
    const { facts, verdict } = await measure(mac);
    expect(verdict.pass).toBe(true);
    expect(facts.runnerBinary).toEqual({ path: "/home/runner/bin/Runner.Listener", containerUnameM: "aarch64", elfMachine: "b7 00" });
    expect(pulled(mac)).toHaveLength(0);
    const probe = ran(mac)[0]!;
    // A process limit and no new privilege (#75). Its capabilities stay: as root, in an image whose runner
    // directory only its owner may enter, the header is read by one, and this probe decides whether a host launches.
    expect(probe.slice(0, 14)).toEqual([
      "docker", "run", "--rm", "--platform", "linux/arm64", "--network", "none",
      "--pids-limit", "64", "--security-opt", "no-new-privileges",
      "--entrypoint", "/bin/sh", "sha256:" + "a".repeat(64),
    ]);
    expect(probe).not.toContain("--cap-drop");
  });

  test.each([
    ["an ordinary user", "runner", "runner"],
    ["a user and group by number", "1001:123", "1001:123"],
    ["no USER at all, which the engine runs as root", undefined, ""],
    ["root", "root", "root"],
  ] as const)("reads the user the image runs as from the image inspection it makes anyway: %s (#76)", async (_name, configured, user) => {
    const mac = new FakeMac();
    mac.imageUser = configured;
    const { facts } = await measure(mac);
    expect(facts.image.user).toBe(user);
    // No container and no command more than before: one inspection of the image, and the one probe.
    expect(mac.dockerCalls.filter((call) => call[1] === "image")).toHaveLength(1);
    expect(ran(mac)).toHaveLength(1);
  });

  test("pulls linux/arm64 when the image is absent", async () => {
    const mac = new FakeMac();
    mac.images[IMAGE]!.local = null;
    expect((await measure(mac)).verdict.pass).toBe(true);
    expect(pulled(mac)).toEqual([["docker", "pull", "--platform", "linux/arm64", IMAGE]]);
  });

  const refusals: Array<[string, (mac: FakeMac) => Parameters<typeof measure>[1] | void, RefusalCode]> = [
    [
      "Intel host",
      (mac) => {
        mac.host = { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, chip: "Intel(R) Core(TM) i9" };
        return { processArch: "x64" };
      },
      "host_not_apple_silicon",
    ],
    [
      "translated worker",
      (mac) => {
        mac.host.unameM = "x86_64";
        mac.host.procTranslated = "1";
        return { processArch: "x64" };
      },
      "worker_translated",
    ],
    ["remote tcp context", (mac) => void (mac.endpoint = "tcp://builder:2376"), "engine_remote"],
    ["remote DOCKER_HOST", () => ({ env: { DOCKER_HOST: "tcp://10.0.0.9:2375" } }), "engine_remote"],
    ["amd64 engine", (mac) => void (mac.engine.Architecture = "x86_64"), "engine_not_arm64"],
    ["amd64-only image", (mac) => {
      mac.images["amd64/ubuntu:24.04"] = { local: null, remote: ["amd64"] };
      return { imageRef: "amd64/ubuntu:24.04" };
    }, "image_missing_arm64"],
    ["local amd64 image", (mac) => void (mac.images[IMAGE] = { local: "amd64", remote: ["amd64"] }), "image_not_arm64"],
    ["x86_64 runner program", (mac) => void (mac.binary.elf = " 3e 00"), "runner_binary_not_arm64"],
    ["emulated container", (mac) => void (mac.binary.uname = "x86_64"), "emulation_required"],
    ["docker info failure", (mac) => void mac.failures.set("docker info", "Cannot connect to the Docker daemon"), "check_incomplete"],
    ["context failure", (mac) => void mac.failures.set("docker context", "boom"), "check_incomplete"],
    ["inspect failure", (mac) => void mac.failures.set("docker image inspect", "permission denied"), "check_incomplete"],
    ["probe failure", (mac) => void mac.failures.set("docker run", "exec format error"), "check_incomplete"],
    ["sysctl failure", (mac) => void mac.failures.set("sysctl -n hw.optional.arm64", "not permitted"), "check_incomplete"],
  ];

  test.each(refusals)("refuses: %s", async (_name, arrange, code) => {
    const mac = new FakeMac();
    const options = arrange(mac) || {};
    const { verdict } = await measure(mac, options);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons[0]!.code).toBe(code);
  });

  test("never pulls or runs anything on an engine that already failed", async () => {
    for (const arrange of [
      (mac: FakeMac) => (mac.endpoint = "ssh://user@builder"),
      (mac: FakeMac) => (mac.engine.Architecture = "x86_64"),
    ]) {
      const mac = new FakeMac();
      mac.images[IMAGE]!.local = null;
      arrange(mac);
      await measure(mac);
      expect(pulled(mac)).toHaveLength(0);
      expect(ran(mac)).toHaveLength(0);
    }
  });

  test("uses only the allowed docker commands", async () => {
    const mac = new FakeMac();
    mac.images[IMAGE]!.local = null;
    await measure(mac);
    for (const call of mac.dockerCalls) {
      expect(["context inspect", "info --format", "image inspect", "pull --platform", "run --rm"]).toContain(`${call[1]} ${call[2]}`);
      expect(call).not.toContain("--privileged");
      expect(call).not.toContain("-v");
    }
  });
});

describe("describeHost", () => {
  test("hashes the hardware UUID and never returns it", async () => {
    const host = await describeHost(new FakeMac());
    expect(host).toMatchObject({ displayName: "Build-Mac.local", model: "Mac14,12", chip: "Apple M2", osVersion: "15.1", hwArch: "arm64" });
    expect(host.hardwareIdHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(host)).not.toContain(FAKE_UUID);
  });
});

describe("measureImageId", () => {
  test("inspects only, and says nothing when it cannot", async () => {
    const mac = new FakeMac();
    const docker = createDocker(mac);
    expect(await measureImageId(docker, "ghcr.io/actions/actions-runner:latest")).toBe(mac.imageId);
    expect(await measureImageId(docker, "absent:1")).toBeNull();
    expect(mac.dockerCalls.map((call) => call[1])).toEqual(["image", "image"]);
  });
});
