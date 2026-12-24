/** Measured facts of a passing Apple Silicon Mac, for tests. */
import type { Facts } from "./verification";

export function nativeFacts(imageRef = "ghcr.io/actions/actions-runner:latest"): Facts {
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
