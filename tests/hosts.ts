/** Rows for database tests: a machine as its worker describes it, and how an operator pairs it. No server. */
import type { NewHost } from "../src/db/hosts";
import type { HostDescription } from "../shared/protocol";

/** The n-th machine: its hardware identity differs from every other's. */
export const machine = (n = 1, extra: Partial<HostDescription> = {}): HostDescription => ({
  displayName: `Build Mac ${n}`,
  hardwareIdHash: n.toString(16).padStart(2, "0").repeat(32),
  model: "Mac14,12",
  chip: "Apple M2",
  osVersion: "15.1",
  hwArch: "arm64",
  workerVersion: "0.6.0",
  ...extra,
});

/** How the n-th host is paired: its own name and its own label. */
export const pairedAs = (n = 1, extra: Partial<NewHost> = {}): NewHost => ({
  name: `host-${n}`,
  deploymentLabel: `rm-host-${n}`,
  kind: "paired",
  os: "darwin",
  operator: "op",
  ...extra,
});
