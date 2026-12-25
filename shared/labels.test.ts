import { describe, expect, test } from "bun:test";
import { buildLabels, generateRunnerName, isValidDeploymentLabel, isValidImageRef, RUNNER_NAME_PATTERN } from "./labels";

describe("deployment label", () => {
  test("accepts simple labels", () => {
    for (const label of ["running-man-mac", "a", "Mac.mini_2", "x".repeat(64)]) {
      expect(isValidDeploymentLabel(label)).toBe(true);
    }
  });

  test("rejects bad or reserved labels", () => {
    for (const label of ["", "-lead", ".x", "has space", "a,b", "x".repeat(65), "self-hosted", "Linux", "arm64", 3]) {
      expect(isValidDeploymentLabel(label)).toBe(false);
    }
  });

  test("builds the four-label set", () => {
    expect(buildLabels("running-man-mac")).toEqual(["self-hosted", "linux", "ARM64", "running-man-mac"]);
  });
});

describe("image reference", () => {
  test("cannot be mistaken for a flag or contain shell text", () => {
    expect(isValidImageRef("ghcr.io/actions/actions-runner:latest")).toBe(true);
    expect(isValidImageRef("repo/img@sha256:" + "a".repeat(64))).toBe(true);
    for (const ref of ["--privileged", "-v", "a b", "img;rm", "", "$(x)"]) {
      expect(isValidImageRef(ref)).toBe(false);
    }
  });
});

describe("runner name", () => {
  test("is rm-<host-slug>-<6 random>", () => {
    const name = generateRunnerName("Build Mac.local", () => new Uint8Array([0, 1, 2, 3, 4, 5]));
    expect(name).toBe("rm-build-mac-abcdef");
  });

  test("falls back for unusable host names and stays short and unique", () => {
    expect(generateRunnerName("???")).toMatch(/^rm-mac-[a-z0-9]{6}$/);
    const long = generateRunnerName("x".repeat(200));
    expect(long).toMatch(RUNNER_NAME_PATTERN);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(generateRunnerName("a")).not.toBe(generateRunnerName("a"));
  });
});
