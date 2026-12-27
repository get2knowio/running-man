/**
 * Offerings: what a host can provide, as it measured and reported (specs/008-runner-host-pool,
 * contracts/labels.md §1-2). No function here takes a name or an image reference, and none reads a
 * label to learn an operating system or an architecture. No I/O.
 */

export type OfferingArch = "arm64" | "x64";

/** One of a host's `<os>/<arch>/<method>` triples. */
export interface Offering {
  os: string;
  arch: string;
  method: string;
}

export interface KnownOffering extends Offering {
  key: string;
  arch: OfferingArch;
  /** The three labels that follow from the measurement, in the order a runner carries them. */
  labels: readonly [os: string, arch: string, method: string];
  /** What the engine is asked for when a container of this offering is pulled, checked or run. */
  platform: string;
}

const PART = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export const offeringKey = (offering: Offering): string => `${offering.os}/${offering.arch}/${offering.method}`.toLowerCase();

/** The three parts of a key, or null when it is not one. */
export function parseOffering(key: unknown): Offering | null {
  if (typeof key !== "string") return null;
  const parts = key.split("/");
  if (parts.length !== 3 || !parts.every((part) => PART.test(part))) return null;
  return { os: parts[0]!, arch: parts[1]!, method: parts[2]! };
}

export const LINUX_ARM64 = "linux/arm64/docker-container";
export const LINUX_X64 = "linux/x64/docker-container";

const known = (
  key: string,
  arch: OfferingArch,
  labels: KnownOffering["labels"],
  platform: string
): KnownOffering => ({ key, ...parseOffering(key)!, arch, labels, platform });

/** What this release can verify and launch. A further row here is the only way a further offering is ever started. */
const KNOWN = new Map<string, KnownOffering>([
  [LINUX_ARM64, known(LINUX_ARM64, "arm64", ["linux", "ARM64", "docker-container"], "linux/arm64")],
  [LINUX_X64, known(LINUX_X64, "x64", ["linux", "X64", "docker-container"], "linux/amd64")],
]);

export const KNOWN_OFFERINGS: ReadonlyMap<string, KnownOffering> = KNOWN;

export const knownOffering = (key: string): KnownOffering | null => KNOWN.get(key.toLowerCase()) ?? null;
export const isKnown = (key: string): boolean => knownOffering(key) !== null;

export const SELF_HOSTED = "self-hosted";

/**
 * The labels of a runner, in order: the five every runner has, then its host's extra labels as the
 * operator listed them. Empty for an offering this release does not know: nothing is registered for it.
 */
export function labelsOf(offering: string, deploymentLabel: string, extraLabels: readonly string[] = []): string[] {
  const found = knownOffering(offering);
  return found ? [SELF_HOSTED, ...found.labels, deploymentLabel, ...extraLabels] : [];
}

/** The engine platform of a known offering, or null. */
export const platformOf = (offering: string): string | null => knownOffering(offering)?.platform ?? null;

/** Labels Running Man assigns itself, or that GitHub gives a meaning to. A deployment label may be none of them, in any letter case. */
export const RESERVED_LABELS: readonly string[] = [
  SELF_HOSTED,
  "linux",
  "macOS",
  "windows",
  "ARM64",
  "ARM",
  "X64",
  "docker-container",
  "tart-vm",
];

export const isReservedLabel = (label: string): boolean => RESERVED_LABELS.some((reserved) => reserved.toLowerCase() === label.toLowerCase());

/** `uname -m` and its relatives, as one of the two architectures this release knows; null for anything else. */
export function normalizeArch(value: string | null | undefined): OfferingArch | null {
  const text = (value ?? "").toLowerCase();
  if (text === "arm64" || text === "aarch64") return "arm64";
  if (text === "x86_64" || text === "amd64" || text === "x64") return "x64";
  return null;
}

/**
 * For tests of "a further offering needs no change to how hosts are stored" (FR-016) only:
 * registers a known offering and returns what takes it away again.
 */
export function registerOfferingForTest(offering: KnownOffering): () => void {
  KNOWN.set(offering.key, offering);
  return () => void KNOWN.delete(offering.key);
}
