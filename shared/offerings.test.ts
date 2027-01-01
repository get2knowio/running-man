import { describe, expect, test } from "bun:test";
import * as offerings from "./offerings";
import {
  isKnown,
  isReservedLabel,
  KNOWN_OFFERINGS,
  labelsOf,
  LINUX_ARM64,
  LINUX_X64,
  MACOS_ARM64_TART,
  normalizeArch,
  offeringKey,
  parseOffering,
  platformOf,
  RESERVED_LABELS,
} from "./offerings";

/** Something a later worker might report that this release cannot judge. */
const UNKNOWN = "macos/arm64/some-later-vm";

describe("offerings", () => {
  test("no two offerings of this release carry labels a job could not tell apart, and only a container offering waits on the engine", () => {
    expect(offerings.confusable([...KNOWN_OFFERINGS.keys()])).toEqual([]);
    expect(offerings.usesEngine(LINUX_ARM64)).toBe(true);
    expect(offerings.usesEngine(MACOS_ARM64_TART)).toBe(false);
    expect(offerings.usesEngine("not an offering")).toBe(false);
    // Every offering of this release has the two-minute launch ticket it always had.
    expect([...KNOWN_OFFERINGS.values()].map((offering) => offering.launchTtlMs)).toEqual([undefined, undefined, undefined]);
  });

  test("on a host with one kind its label alone names it; with several, the kind is named too", () => {
    expect(offerings.hostOnlyLabels(LINUX_ARM64, "rm-a", [LINUX_ARM64])).toEqual(["self-hosted", "rm-a"]);
    // An offering this release does not know is not a kind it starts: it changes nothing.
    expect(offerings.hostOnlyLabels(LINUX_ARM64, "rm-a", [LINUX_ARM64, UNKNOWN])).toEqual(["self-hosted", "rm-a"]);
    // A Mac that also offers macOS guests has two kinds that carry its label: a job that names the host alone could land in either, so the kind is named.
    expect(offerings.hostOnlyLabels(LINUX_ARM64, "rm-a", [LINUX_ARM64, MACOS_ARM64_TART])).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-a"]);
    expect(offerings.hostOnlyLabels(MACOS_ARM64_TART, "rm-a", [LINUX_ARM64, MACOS_ARM64_TART])).toEqual(["self-hosted", "macOS", "ARM64", "tart-vm", "rm-a"]);
    // A macOS guest is a kind with gates of its own and no engine runner: it carries the host's labels as a container does.
    expect([offerings.kindOf(MACOS_ARM64_TART), offerings.hasOwnGates(MACOS_ARM64_TART), offerings.isEngineKind(MACOS_ARM64_TART), offerings.endsWithoutStatus(MACOS_ARM64_TART)]).toEqual(["guest", true, false, true]);
    expect([offerings.hasOwnGates(LINUX_ARM64), offerings.endsWithoutStatus(LINUX_ARM64), offerings.hasOwnGates("linux/arm64/sbx-sandbox"), offerings.endsWithoutStatus("linux/arm64/sbx-sandbox")]).toEqual([false, false, true, false]);
    expect(offerings.hostOnlyLabels(LINUX_ARM64, "rm-a", [LINUX_ARM64, LINUX_X64])).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-a"]);
  });

  test("a key is the three measured parts, lower case", () => {
    expect(offeringKey({ os: "Linux", arch: "ARM64", method: "docker-container" })).toBe(LINUX_ARM64);
    expect(parseOffering("macos/arm64/tart-vm")).toEqual({ os: "macos", arch: "arm64", method: "tart-vm" });
    for (const bad of ["", "linux/arm64", "linux/arm64/docker/x", "linux//docker", "LINUX/arm64/docker-container", "a b/c/d", 3, null]) {
      expect(parseOffering(bad)).toBeNull();
    }
  });

  test("this release knows exactly four offerings: the two containers, the engine kind of 013, and macOS guests on an Apple Silicon Mac (005)", () => {
    expect(new Set(KNOWN_OFFERINGS.keys())).toEqual(new Set([LINUX_ARM64, LINUX_X64, "linux/arm64/sbx-sandbox", MACOS_ARM64_TART]));
    expect(isKnown(UNKNOWN)).toBe(false);
    // There is no macOS guest on an Intel machine: Tart runs on Apple Silicon only.
    expect(isKnown("macos/x64/tart-vm")).toBe(false);
  });

  test.each([
    [LINUX_ARM64, ["self-hosted", "linux", "ARM64", "docker-container", "mini"], "linux/arm64"],
    [LINUX_X64, ["self-hosted", "linux", "X64", "docker-container", "mini"], "linux/amd64"],
    // The labels GitHub's own macOS runners carry, and the kind: `runs-on: [self-hosted, macOS, ARM64]` finds it. It asks the host's engine for nothing.
    [MACOS_ARM64_TART, ["self-hosted", "macOS", "ARM64", "tart-vm", "mini"], null],
  ])("%s carries the five labels in order and its engine platform", (key, labels, platform) => {
    expect(labelsOf(key, "mini")).toEqual(labels);
    expect(platformOf(key)).toBe(platform);
  });

  test("an unknown offering has no labels and no platform: nothing can be registered for it", () => {
    expect(labelsOf(UNKNOWN, "mini")).toEqual([]);
    expect(platformOf(UNKNOWN)).toBeNull();
  });

  test("extra labels follow the five, in the order given, and never change the measured labels", () => {
    expect(labelsOf(LINUX_ARM64, "mini", ["team-ci", "gpu"])).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "mini", "team-ci", "gpu"]);
    // An extra label that names another architecture is only a handle too.
    expect(labelsOf(LINUX_X64, "rack", ["arm-builds"]).slice(0, 4)).toEqual(["self-hosted", "linux", "X64", "docker-container"]);
    expect(labelsOf(LINUX_ARM64, "mini", [])).toEqual(labelsOf(LINUX_ARM64, "mini"));
    // Nothing is registered for an offering this release does not know, whatever extra labels its host has.
    expect(labelsOf(UNKNOWN, "mini", ["team-ci"])).toEqual([]);
    // A macOS runner carries the host's extra labels too, as a container's does.
    expect(labelsOf(MACOS_ARM64_TART, "mini", ["team-ci"])).toEqual(["self-hosted", "macOS", "ARM64", "tart-vm", "mini", "team-ci"]);
  });

  test("the deployment label never changes the measured labels, whatever it says", () => {
    // A label that names another architecture is only a handle.
    expect(labelsOf(LINUX_ARM64, "my-x64-box").slice(0, 4)).toEqual(["self-hosted", "linux", "ARM64", "docker-container"]);
  });

  test("no function takes a name or an image reference", () => {
    const source = Object.entries(offerings)
      .filter(([, value]) => typeof value === "function")
      .map(([name, value]) => `${name}:${String(value)}`)
      .join("\n");
    expect(source).not.toMatch(/displayName|imageRef|hostName/);
    // labelsOf: an offering key and the host's own label, nothing else.
    expect(labelsOf.length).toBe(2);
    expect(platformOf.length).toBe(1);
  });

  test("reserved labels, in any letter case", () => {
    expect(RESERVED_LABELS).toEqual(["self-hosted", "linux", "macOS", "windows", "ARM64", "ARM", "X64", "docker-container", "tart-vm", "linux-sandbox", "sbx-sandbox", "proxmox-vm"]);
    for (const label of ["SELF-HOSTED", "Linux", "macos", "Windows", "arm64", "arm", "x64", "Docker-Container", "TART-VM"]) {
      expect(isReservedLabel(label)).toBe(true);
    }
    expect(isReservedLabel("running-man-mac")).toBe(false);
  });

  test("architectures are read from measurements in either spelling", () => {
    expect(normalizeArch("arm64")).toBe("arm64");
    expect(normalizeArch("aarch64")).toBe("arm64");
    expect(normalizeArch("x86_64")).toBe("x64");
    expect(normalizeArch("amd64")).toBe("x64");
    expect(normalizeArch("riscv64")).toBeNull();
    expect(normalizeArch(null)).toBeNull();
  });
});
