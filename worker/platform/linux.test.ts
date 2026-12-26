/** A Linux machine as its own files and programs describe it (worker/platform/fixtures.ts). */
import { describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { evaluateNative } from "../../shared/verification";
import { VERSION } from "../../shared/version";
import { collectFacts, measureEngine } from "../facts";
import { createDocker } from "../docker";
import { FakeLinux } from "../testing";
import { LINUX_MACHINES } from "./fixtures";
import { measureOfferings, PLATFORMS, resolvePlatform, UnsupportedPlatform } from "./index";
import { chipOf, osVersionOf } from "./linux";

const linux = PLATFORMS.linux;
const IMAGE = "ghcr.io/actions/actions-runner:latest";
const ARCHES: Array<"x64" | "arm64"> = ["x64", "arm64"];

const measure = (machine: FakeLinux, imageRef = IMAGE) =>
  collectFacts(machine, { imageRef, env: {}, processArch: machine.arch, platform: linux });

const offered = async (machine: FakeLinux, processArch: string = machine.arch) => {
  const host = await linux.measureHost(machine, processArch, []);
  return measureOfferings(linux, host, await measureEngine(createDocker(machine), {}, []));
};

describe("host facts on Linux", () => {
  test.each(ARCHES)("%s: what the machine is, from uname and /proc/cpuinfo, with nothing in place of what only macOS has", async (arch) => {
    const machine = new FakeLinux(arch);
    const errors: Array<{ check: string; message: string }> = [];
    expect(await linux.measureHost(machine, arch, errors as never)).toEqual({
      hwOptionalArm64: null,
      unameM: LINUX_MACHINES[arch].unameM,
      procTranslated: null,
      processArch: arch,
      chip: LINUX_MACHINES[arch].chip,
      os: "linux",
    });
    expect(errors).toEqual([]);
    // Nothing of macOS is asked of it.
    expect(machine.calls.map((call) => call.argv[0])).toEqual(["uname", "cat"]);
  });

  test("the processor and the release are read from the formats each architecture and distribution prints", () => {
    for (const arch of ARCHES) {
      expect(chipOf(LINUX_MACHINES[arch].cpuinfo)).toBe(LINUX_MACHINES[arch].chip);
      expect(osVersionOf(LINUX_MACHINES[arch].osRelease)).toBe(LINUX_MACHINES[arch].osVersion);
    }
    expect(chipOf("Hardware\t: BCM2835\nModel\t\t: Raspberry Pi 4 Model B Rev 1.4\n")).toBe("Raspberry Pi 4 Model B Rev 1.4");
    expect(chipOf("processor : 0\n")).toBeNull();
    expect(chipOf(null)).toBeNull();
    expect(osVersionOf("ID=alpine\n")).toBeNull();
  });

  test("a machine whose uname does not answer is measured as unknown, with the failure kept", async () => {
    const machine = new FakeLinux("x64");
    machine.failures.set("uname -m", "uname: cannot get system name");
    const errors: Array<{ check: string; message: string }> = [];
    const host = await linux.measureHost(machine, "x64", errors as never);
    expect(host.unameM).toBeNull();
    expect(errors).toEqual([{ check: "host", message: "uname -m: uname: cannot get system name" }]);
    expect(linux.nativeArch(host)).toBeNull();
  });
});

describe("machine identity on Linux", () => {
  test.each(ARCHES)("%s: the machine id is hashed, and never leaves the machine", async (arch) => {
    const machine = new FakeLinux(arch);
    const description = await linux.describeHost(machine);
    const id = LINUX_MACHINES[arch].machineId.trim();
    expect(description).toEqual({
      displayName: "rack-01",
      hardwareIdHash: createHash("sha256").update(id).digest("hex"),
      model: LINUX_MACHINES[arch].unameM,
      chip: LINUX_MACHINES[arch].chip,
      osVersion: LINUX_MACHINES[arch].osVersion,
      hwArch: LINUX_MACHINES[arch].unameM,
      workerVersion: VERSION,
      os: "linux",
    });
    expect(JSON.stringify(description)).not.toContain(id);
  });

  test("two machines have two identities, and one machine always the same", async () => {
    const [a, b] = [await linux.describeHost(new FakeLinux("x64")), await linux.describeHost(new FakeLinux("arm64"))];
    expect(a.hardwareIdHash).not.toBe(b.hardwareIdHash);
    expect((await linux.describeHost(new FakeLinux("x64"))).hardwareIdHash).toBe(a.hardwareIdHash);
  });

  test.each([["missing", undefined], ["empty", "\n"], ["not a machine id", "uninitialized\n"]])("a machine id that is %s stops pairing with a sentence", async (_name, content) => {
    const machine = new FakeLinux("x64");
    if (content === undefined) delete machine.files["/etc/machine-id"];
    else machine.files["/etc/machine-id"] = content;
    expect(linux.describeHost(machine)).rejects.toThrow("/etc/machine-id");
  });
});

describe("what a Linux machine offers", () => {
  test.each(ARCHES)("%s: Linux in a container, of the machine's own architecture, with what was measured", async (arch) => {
    const machine = new FakeLinux(arch);
    expect(await offered(machine)).toEqual([
      {
        os: "linux",
        arch,
        method: "docker-container",
        evidence: {
          "uname -s": "Linux",
          "uname -m": LINUX_MACHINES[arch].unameM,
          "engine os": "linux",
          "engine architecture": LINUX_MACHINES[arch].unameM,
          "engine version": "29.1.0",
        },
      },
    ]);
  });

  test("an engine of another architecture than the machine is no offering: that would be emulation", async () => {
    const machine = new FakeLinux("x64");
    machine.engine.Architecture = "aarch64";
    expect(await offered(machine)).toEqual([]);
    machine.engine = { OSType: "windows", Architecture: "x86_64", ServerVersion: "29.1.0" };
    expect(await offered(machine)).toEqual([]);
  });

  test("a worker built for another architecture than the machine offers nothing", async () => {
    expect(await offered(new FakeLinux("x64"), "arm64")).toEqual([]);
    expect(await offered(new FakeLinux("arm64"), "x64")).toEqual([]);
  });

  test("an engine that does not answer is not measured: nothing is said, which is not `offers nothing`", async () => {
    const machine = new FakeLinux("x64");
    machine.failures.set("docker info", "Cannot connect to the Docker daemon");
    expect(await offered(machine)).toBeNull();
  });

  test("the name of the machine decides nothing", async () => {
    const machine = new FakeLinux("x64");
    machine.hostname = "arm64-mac-mini";
    expect((await offered(machine))!.map((offering) => offering.arch)).toEqual(["x64"]);
  });
});

describe("the checks on Linux", () => {
  test.each(ARCHES)("%s: a native machine, engine, image and runner program pass, and the image is probed for that platform", async (arch) => {
    const machine = new FakeLinux(arch);
    const facts = await measure(machine);
    expect(evaluateNative(arch, facts)).toMatchObject({ pass: true, reasons: [] });
    const platform = arch === "x64" ? "linux/amd64" : "linux/arm64";
    const probe = machine.dockerCalls.find((call) => call[1] === "run")!;
    expect(probe.slice(0, 5)).toEqual(["docker", "run", "--rm", "--platform", platform]);
    // Judged for the other architecture, the same machine is refused at the machine itself.
    expect(evaluateNative(arch === "x64" ? "arm64" : "x64", facts).reasons[0]).toMatchObject({ check: "host" });
  });

  test("x64: an absent image is pulled for linux/amd64, never for another platform", async () => {
    const machine = new FakeLinux("x64");
    machine.images[IMAGE]!.local = null;
    expect(evaluateNative("x64", await measure(machine)).pass).toBe(true);
    expect(machine.dockerCalls.filter((call) => call[1] === "pull")).toEqual([["docker", "pull", "--platform", "linux/amd64", IMAGE]]);
  });

  test("x64: an image with no amd64 build is refused, naming what was measured, and nothing of it is run", async () => {
    const machine = new FakeLinux("x64");
    machine.images["arm-only:1"] = { local: null, remote: ["arm64"] };
    const verdict = evaluateNative("x64", await measure(machine, "arm-only:1"));
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons[0]).toMatchObject({ check: "image", code: "image_missing_native" });
    expect(verdict.reasons[0]!.message).toContain("linux/amd64");
    expect(machine.dockerCalls.filter((call) => call[1] === "run")).toEqual([]);
  });

  test("x64: a local copy for another architecture is replaced by a pull, and refused if the pull brings none", async () => {
    const machine = new FakeLinux("x64");
    machine.images[IMAGE] = { local: "arm64", remote: ["arm64"] };
    const verdict = evaluateNative("x64", await measure(machine));
    expect(verdict.reasons[0]).toMatchObject({ check: "image" });
    expect(machine.dockerCalls.filter((call) => call[1] === "pull")).toHaveLength(1);
    expect(machine.dockerCalls.filter((call) => call[1] === "run")).toEqual([]);
  });

  test("an engine that is not the machine's own architecture is refused before any image is pulled", async () => {
    const machine = new FakeLinux("x64");
    machine.engine.Architecture = "aarch64";
    machine.images[IMAGE]!.local = null;
    const verdict = evaluateNative("x64", await measure(machine));
    expect(verdict.reasons[0]).toMatchObject({ check: "engine_architecture", code: "engine_not_native" });
    expect(machine.dockerCalls.filter((call) => call[1] === "pull" || call[1] === "run")).toEqual([]);
  });
});

describe("choosing the platform", () => {
  test("is by the operating system measured: process.platform, confirmed by uname -s", async () => {
    expect((await resolvePlatform(new FakeLinux("x64"), "linux")).name).toBe("linux");
  });

  test("a program built for one operating system does nothing on another", async () => {
    const machine = new FakeLinux("x64");
    expect(resolvePlatform(machine, "darwin")).rejects.toBeInstanceOf(UnsupportedPlatform);
    machine.unameS = "FreeBSD";
    expect(resolvePlatform(machine, "linux")).rejects.toThrow('`uname -s` says "FreeBSD"');
  });

  test.each(["win32", "freebsd", "sunos", ""])("%p is refused with a sentence, before anything is run", async (name) => {
    const machine = new FakeLinux("x64");
    expect(resolvePlatform(machine, name)).rejects.toThrow("runs on macOS and Linux");
    expect(machine.calls).toEqual([]);
  });
});
