/** macOS behind the platform layer: every measurement and every refusal is what it was before there was a layer. */
import { describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { evaluate } from "../../shared/verification";
import { VERSION } from "../../shared/version";
import { createDocker } from "../docker";
import * as facts from "../facts";
import { FAKE_UUID, FakeMac } from "../testing";
import { enginePlatform, measureOfferings, PLATFORMS, resolvePlatform, UnsupportedPlatform } from "./index";

const darwin = PLATFORMS.darwin;
const IMAGE = "ghcr.io/actions/actions-runner:latest";

const offered = async (mac: FakeMac, processArch = "arm64") =>
  measureOfferings(darwin, await darwin.measureHost(mac, processArch, []), await facts.measureEngine(createDocker(mac), {}, []));

describe("macOS behind the platform layer", () => {
  test("host facts are the same four measurements, by the same commands in the same order, with no field added", async () => {
    const mac = new FakeMac();
    expect(await darwin.measureHost(mac, "arm64", [])).toEqual({
      hwOptionalArm64: "1",
      unameM: "arm64",
      procTranslated: "0",
      processArch: "arm64",
      chip: "Apple M2",
    });
    expect(mac.calls.map((call) => call.argv)).toEqual([
      ["sysctl", "-n", "hw.optional.arm64"],
      ["uname", "-m"],
      ["sysctl", "-n", "sysctl.proc_translated"],
      ["sysctl", "-n", "machdep.cpu.brand_string"],
    ]);
  });

  test("the functions other modules import are the platform's own", () => {
    expect(facts.measureHost).toBe(darwin.measureHost);
    expect(facts.describeHost).toBe(darwin.describeHost);
  });

  test("the description is what it was, and now says which operating system was measured", async () => {
    const mac = new FakeMac();
    const description = await darwin.describeHost(mac);
    expect(description).toEqual({
      displayName: "Build-Mac.local",
      hardwareIdHash: createHash("sha256").update(FAKE_UUID).digest("hex"),
      model: "Mac14,12",
      chip: "Apple M2",
      osVersion: "15.1",
      hwArch: "arm64",
      workerVersion: VERSION,
      os: "darwin",
    });
    expect(JSON.stringify(description)).not.toContain(FAKE_UUID);
  });

  test("an Intel Mac lacks the sysctls, and that absence is a measurement and not an error", async () => {
    const mac = new FakeMac();
    mac.host = { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, chip: "Intel(R) Core(TM) i7" };
    const errors: Array<{ check: string; message: string }> = [];
    const host = await darwin.measureHost(mac, "x64", errors as never);
    expect(host).toMatchObject({ hwOptionalArm64: null, unameM: "x86_64", procTranslated: null });
    expect(errors).toEqual([]);
    expect((await darwin.describeHost(mac)).hwArch).toBe("x86_64");
  });

  test.each([
    ["Apple Silicon, native", { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "0" }, "arm64"],
    ["Apple Silicon, under Rosetta", { hwOptionalArm64: "1", unameM: "x86_64", procTranslated: "1" }, null],
    ["Apple Silicon, translated process", { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "1" }, null],
    ["Intel", { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null }, null],
  ] as const)("the machine's own architecture, %s", (_name, measured, expected) => {
    expect(darwin.nativeArch({ ...measured, processArch: "arm64", chip: null })).toBe(expected);
  });

  test("every refusal of a full check is what `evaluate` gave before: the default platform and architecture are the Mac's", async () => {
    for (const change of [
      (_mac: FakeMac) => {},
      (mac: FakeMac) => (mac.host.hwOptionalArm64 = null),
      (mac: FakeMac) => (mac.host.procTranslated = "1"),
      (mac: FakeMac) => (mac.engine.Architecture = "x86_64"),
      (mac: FakeMac) => (mac.endpoint = "tcp://10.0.0.5:2375"),
      (mac: FakeMac) => (mac.images[IMAGE] = { local: null, remote: ["amd64"] }),
      (mac: FakeMac) => (mac.binary = { uname: "x86_64", elf: " 3e 00" }),
    ]) {
      const [implicit, explicit] = [new FakeMac(), new FakeMac()];
      change(implicit);
      change(explicit);
      const options = { imageRef: IMAGE, env: {}, processArch: "arm64" };
      const before = await facts.collectFacts(implicit, options);
      const after = await facts.collectFacts(explicit, { ...options, platform: darwin });
      expect(after).toEqual(before);
      expect(evaluate(after)).toEqual(evaluate(before));
      // The same commands, in the same order.
      expect(explicit.calls.map((call) => call.argv)).toEqual(implicit.calls.map((call) => call.argv));
    }
  });

  test("what a Mac offers: Linux ARM64 in a container on Apple Silicon, and nothing on any other Mac", async () => {
    expect((await offered(new FakeMac()))!.map(({ os, arch, method }) => [os, arch, method])).toEqual([["linux", "arm64", "docker-container"]]);
    const intel = new FakeMac();
    intel.host = { hwOptionalArm64: null, unameM: "x86_64", procTranslated: null, chip: "Intel" };
    intel.engine.Architecture = "x86_64";
    expect(await offered(intel, "x64")).toEqual([]);
    // An x86 engine on Apple Silicon would emulate: not offered.
    const emulating = new FakeMac();
    emulating.engine.Architecture = "x86_64";
    expect(await offered(emulating)).toEqual([]);
  });

  test("is chosen when the process is a macOS one and uname agrees, and refused when it does not", async () => {
    expect((await resolvePlatform(new FakeMac(), "darwin")).name).toBe("darwin");
    expect(resolvePlatform(new FakeMac(), "linux")).rejects.toBeInstanceOf(UnsupportedPlatform);
  });

  test("the keychain and the login service are a Mac's", () => {
    expect(darwin.tokenStores).toEqual(["keychain", "file"]);
    expect(darwin.service).toEqual({ managed: true });
    expect(PLATFORMS.linux.tokenStores).toEqual(["file"]);
    expect(PLATFORMS.linux.service.managed).toBe(false);
    expect([enginePlatform("arm64"), enginePlatform("x64")]).toEqual(["linux/arm64", "linux/amd64"]);
  });
});
