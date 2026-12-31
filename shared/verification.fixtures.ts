/** Measured facts of a passing Apple Silicon Mac, for tests. */
import { DEFAULT_RUNNER_IMAGE } from "./runner-image";
import type { Facts } from "./verification";

export function nativeFacts(imageRef = DEFAULT_RUNNER_IMAGE): Facts {
  return {
    host: { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "0", processArch: "arm64", chip: "Apple M2" },
    engine: {
      contextName: "desktop-linux",
      endpoint: "unix:///Users/someone/.docker/run/docker.sock",
      dockerHostEnv: null,
      osType: "linux",
      architecture: "aarch64",
      serverVersion: "29.1.0",
    },
    image: {
      ref: imageRef,
      present: true,
      id: "sha256:" + "a".repeat(64),
      repoDigests: ["ghcr.io/actions/actions-runner@sha256:" + "b".repeat(64)],
      os: "linux",
      architecture: "arm64",
      pullError: null,
    },
    runnerBinary: { path: "/home/runner/bin/Runner.Listener", containerUnameM: "aarch64", elfMachine: "b7 00" },
    errors: [],
  };
}

/** Measured facts of a passing Linux machine of either architecture, for tests. */
export function linuxFacts(arch: "arm64" | "x64", imageRef = DEFAULT_RUNNER_IMAGE): Facts {
  const x64 = arch === "x64";
  return {
    host: { hwOptionalArm64: null, unameM: x64 ? "x86_64" : "aarch64", procTranslated: null, processArch: arch, chip: x64 ? "Intel(R) Xeon(R)" : "Neoverse-N1", os: "linux" },
    engine: {
      contextName: "default",
      endpoint: "unix:///var/run/docker.sock",
      dockerHostEnv: null,
      osType: "linux",
      architecture: x64 ? "x86_64" : "aarch64",
      serverVersion: "29.1.0",
    },
    image: {
      ref: imageRef,
      present: true,
      id: "sha256:" + (x64 ? "c" : "a").repeat(64),
      repoDigests: ["ghcr.io/actions/actions-runner@sha256:" + "b".repeat(64)],
      os: "linux",
      architecture: x64 ? "amd64" : "arm64",
      pullError: null,
    },
    runnerBinary: { path: "/home/runner/bin/Runner.Listener", containerUnameM: x64 ? "x86_64" : "aarch64", elfMachine: x64 ? "3e 00" : "b7 00" },
    errors: [],
  };
}
