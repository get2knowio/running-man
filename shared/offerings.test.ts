import { describe, expect, test } from "bun:test";
import * as offerings from "./offerings";
import {
  isKnown,
  isReservedLabel,
  KNOWN_OFFERINGS,
  labelsOf,
  LINUX_ARM64,
  LINUX_X64,
  normalizeArch,
  offeringKey,
  parseOffering,
  platformOf,
  RESERVED_LABELS,
} from "./offerings";

describe("offerings", () => {
  test("a key is the three measured parts, lower case", () => {
    expect(offeringKey({ os: "Linux", arch: "ARM64", method: "docker-container" })).toBe(LINUX_ARM64);
    expect(parseOffering("macos/arm64/tart-vm")).toEqual({ os: "macos", arch: "arm64", method: "tart-vm" });
    for (const bad of ["", "linux/arm64", "linux/arm64/docker/x", "linux//docker", "LINUX/arm64/docker-container", "a b/c/d", 3, null]) {
      expect(parseOffering(bad)).toBeNull();
    }
  });

  test("this release knows exactly two offerings", () => {
    expect([...KNOWN_OFFERINGS.keys()]).toEqual([LINUX_ARM64, LINUX_X64]);
    expect(isKnown("macos/arm64/tart-vm")).toBe(false);
  });

  test.each([
    [LINUX_ARM64, ["self-hosted", "linux", "ARM64", "docker-container", "mini"], "linux/arm64"],
    [LINUX_X64, ["self-hosted", "linux", "X64", "docker-container", "mini"], "linux/amd64"],
  ])("%s carries the five labels in order and its engine platform", (key, labels, platform) => {
    expect(labelsOf(key, "mini")).toEqual(labels);
    expect(platformOf(key)).toBe(platform);
  });

  test("an unknown offering has no labels and no platform: nothing can be registered for it", () => {
    expect(labelsOf("macos/arm64/tart-vm", "mini")).toEqual([]);
    expect(platformOf("macos/arm64/tart-vm")).toBeNull();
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
    expect(RESERVED_LABELS).toEqual(["self-hosted", "linux", "macOS", "windows", "ARM64", "ARM", "X64", "docker-container", "tart-vm"]);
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
