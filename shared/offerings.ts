/**
 * Offerings: what a host can provide, as it measured and reported (specs/008-runner-host-pool,
 * contracts/labels.md §1-2). No function here takes a name or an image reference, and none reads a
 * label to learn an operating system or an architecture. No I/O.
 */

export type OfferingArch = "arm64" | "x64";
export type OfferingKind = "container" | "engine" | "guest";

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
  /** What the engine is asked for when a container of this offering is pulled, checked or run. Null for a kind that asks the host's engine for nothing. */
  platform: string | null;
  /**
   * What a runner of it is: a `container` of the host's own engine, or an `engine` runner, whose job has a
   * machine of its own with a container engine inside (013). The two carry different labels, on purpose.
   * A `guest` is a virtual machine of another operating system made for one job (005): it carries the host's
   * labels as a container does, and the labels of what it was measured to be.
   */
  kind: OfferingKind;
  /**
   * How long a launch of this offering may take from the server's `start` to the worker's claim, where two
   * minutes are not enough: a method that must clone and boot a machine before it asks for the launch secret
   * (worker/method.ts `ready`). Absent: two minutes, as every offering had before.
   */
  launchTtlMs?: number;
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
/** An engine runner in a Docker Sandboxes sandbox, on an Apple Silicon Mac (013, increment B). */
export const LINUX_ARM64_SBX = "linux/arm64/sbx-sandbox";
export const SBX_METHOD = "sbx-sandbox";
/** A macOS job in a virtual machine made for it and destroyed after it, on an Apple Silicon Mac (005). */
export const MACOS_ARM64_TART = "macos/arm64/tart-vm";
export const TART_METHOD = "tart-vm";
/** The label every engine runner carries in place of `linux`: an ordinary job names `linux`, and so is never given one. */
export const ENGINE_KIND_LABEL = "linux-sandbox";
/** What follows a host's own label on its engine runners. */
export const ENGINE_LABEL_SUFFIX = "-sandbox";

const known = (
  key: string,
  arch: OfferingArch,
  labels: KnownOffering["labels"],
  platform: string | null,
  kind: OfferingKind = "container"
): KnownOffering => ({ key, ...parseOffering(key)!, arch, labels, platform, kind });

/** What this release can verify and launch. A further row here is the only way a further offering is ever started. */
const KNOWN = new Map<string, KnownOffering>([
  [LINUX_ARM64, known(LINUX_ARM64, "arm64", ["linux", "ARM64", "docker-container"], "linux/arm64")],
  [LINUX_X64, known(LINUX_X64, "x64", ["linux", "X64", "docker-container"], "linux/amd64")],
  // The ordinary two-minute launch ticket: a guest was reported to answer in about half a minute (005 research R9).
  [MACOS_ARM64_TART, known(MACOS_ARM64_TART, "arm64", ["macOS", "ARM64", TART_METHOD], null, "guest")],
  [LINUX_ARM64_SBX, known(LINUX_ARM64_SBX, "arm64", [ENGINE_KIND_LABEL, "ARM64", SBX_METHOD], null, "engine")],
]);

export const KNOWN_OFFERINGS: ReadonlyMap<string, KnownOffering> = KNOWN;

export const knownOffering = (key: string): KnownOffering | null => KNOWN.get(key.toLowerCase()) ?? null;
export const isKnown = (key: string): boolean => knownOffering(key) !== null;
/** The kind of a known offering; a container for anything else, which is what every offering was before 013. */
export const kindOf = (key: string): OfferingKind => knownOffering(key)?.kind ?? "container";
export const isEngineKind = (key: string): boolean => kindOf(key) === "engine";
/**
 * Whether a kind is held by measurements of its own, which its method makes and reports with the offering:
 * every kind but a container of the host's engine. Such a kind has a check of its own, made again by itself
 * while it is held, and said with the kind rather than as the host's.
 */
export const hasOwnGates = (key: string): boolean => kindOf(key) !== "container";
/**
 * Whether a runner of this kind ends with no exit status to read: a guest that shuts itself down, or is gone,
 * says nothing by a number. What became of its job is then GitHub's record alone (005 FR-030).
 */
/**
 * The most runners one host may ever hold of a kind, where the kind itself has such a number: a constant of the
 * kind, the same for the worker that reports a maximum and for the server that reads one. Null: the kind has none.
 */
export const MACOS_GUEST_CEILING = 2;
export const ceilingOf = (key: string): number | null => (kindOf(key) === "guest" ? MACOS_GUEST_CEILING : null);

export const endsWithoutStatus = (key: string): boolean => kindOf(key) === "guest";

/**
 * The label an engine runner carries for its host: the host's own label and `-sandbox`. Null where that would
 * pass GitHub's 64 characters, or would be a label every runner of a kind or method carries (a host labelled
 * `sbx` would otherwise name every sandbox runner of the fleet by "its own" label): the runner is then
 * registered without it, and can be named only by its kind.
 */
export const engineHostLabel = (deploymentLabel: string): string | null => {
  const label = `${deploymentLabel}${ENGINE_LABEL_SUFFIX}`;
  return label.length <= 64 && !isReservedLabel(label) ? label : null;
};

/** The method whose runners are containers of the host's container engine. */
export const ENGINE_METHOD = "docker-container";

/**
 * Whether runners of this offering need the host's container engine. Only those are held when the engine
 * is away or refused: an offering started another way (a virtual machine, say) goes on serving (issue #59).
 */
/** The launch method of an offering key: its third part. Empty for what is not a key. */
export const methodOf = (offering: string): string => parseOffering(offering.toLowerCase())?.method ?? "";

export const usesEngine = (offering: string): boolean => parseOffering(offering.toLowerCase())?.method === ENGINE_METHOD;

export const SELF_HOSTED = "self-hosted";

/**
 * Whether a runner with the first label set could be given a job meant for the second: GitHub gives a job
 * to a runner that has every label the job names, in any letter case.
 */
const covers = (runner: readonly string[], asked: readonly string[]): boolean => {
  const own = new Set(runner.map((label) => label.toLowerCase()));
  return asked.every((label) => own.has(label.toLowerCase()));
};

/**
 * The offerings among these whose runners could take a job that names every label of another's: two
 * offerings of one host that GitHub cannot tell apart. Two known offerings never are — each carries the
 * three labels of what was measured, and no two keys agree in all three — so this returns nothing for
 * any set this release can launch; it is what a test of a further offering asks, and what `registerOfferingForTest` refuses.
 */
export function confusable(offerings: readonly string[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  const known = offerings.map(knownOffering).filter((found): found is KnownOffering => found !== null);
  for (const a of known) for (const b of known) if (a.key < b.key && (covers(a.labels, b.labels) || covers(b.labels, a.labels))) pairs.push([a.key, b.key]);
  return pairs;
}

/**
 * What a job names to run on this host and nowhere else. A host with one kind of runner: `self-hosted` and
 * the host's own label, as since 0.6.0. A host with several: the three measured labels of the kind as well,
 * because the host's own label is on every runner of the host, whatever it runs — a job that named only
 * that label could be given to either kind (issue #59).
 */
export function hostOnlyLabels(offering: string, deploymentLabel: string, siblings: readonly string[]): string[] {
  const found = knownOffering(offering);
  // An engine runner carries a label of its own for its host and none of the host's others: that one names it.
  if (found?.kind === "engine") {
    const own = engineHostLabel(deploymentLabel);
    return own === null ? [] : [SELF_HOSTED, own];
  }
  // Only the host's other container kinds carry the host's label: an engine kind is no reason to name more.
  const others = siblings.filter((key) => key.toLowerCase() !== offering.toLowerCase() && isKnown(key) && !isEngineKind(key));
  return [SELF_HOSTED, ...kindOnHostLabels(found?.labels ?? [], others.length), deploymentLabel];
}

/**
 * The rule itself, for whoever has a kind's own labels in hand (the dashboard has them from the server): what
 * is named besides `self-hosted` and a label of the host — nothing where the host has no other kind, the
 * kind's measured labels where it has.
 */
export const kindOnHostLabels = (kindLabels: readonly string[], otherKinds: number): string[] => (otherKinds > 0 ? [...kindLabels] : []);

/**
 * The labels of a runner, in order: the five every runner has, then its host's extra labels as the
 * operator listed them. Empty for an offering this release does not know: nothing is registered for it.
 */
export function labelsOf(offering: string, deploymentLabel: string, extraLabels: readonly string[] = []): string[] {
  const found = knownOffering(offering);
  if (!found) return [];
  if (found.kind === "engine") {
    // Not `linux`, not the host's label, not its extra labels: GitHub gives a job to any runner that carries every
    // label the job names, so an engine runner must lack one that every ordinary request names (013 FR-005, FR-006).
    const own = engineHostLabel(deploymentLabel);
    return [SELF_HOSTED, ...found.labels, ...(own === null ? [] : [own])];
  }
  return [SELF_HOSTED, ...found.labels, deploymentLabel, ...extraLabels];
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
  ENGINE_KIND_LABEL,
  SBX_METHOD,
  "proxmox-vm",
];

export const isReservedLabel = (label: string): boolean => RESERVED_LABELS.some((reserved) => reserved.toLowerCase() === label.toLowerCase());

/** Whether a label ends as a host's engine label does: from 013 no host's own or extra label may, in any letter case. */
export const hasEngineSuffix = (label: string): boolean => label.toLowerCase().endsWith(ENGINE_LABEL_SUFFIX);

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
export function registerOfferingForTest(given: Omit<KnownOffering, "kind"> & { kind?: OfferingKind }): () => void {
  const offering: KnownOffering = { kind: "container", ...given };
  const clash = [...KNOWN.values()].find((other) => other.key !== offering.key && (covers(other.labels, offering.labels) || covers(offering.labels, other.labels)));
  if (clash) throw new Error(`The labels of ${offering.key} cannot be told from those of ${clash.key}.`);
  KNOWN.set(offering.key, offering);
  return () => void KNOWN.delete(offering.key);
}
