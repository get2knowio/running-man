/**
 * The cloud switch, as pure functions (contracts/switch-variable.md). No I/O.
 *
 * Everything here compares label *sets* with configured sets. Nothing reads a
 * provider, an operating system or an architecture out of a label or a name.
 *
 * Since 008 the own runners have one label set per host and offering, and a job
 * asks for own runners when some set *contains* every label it names
 * (specs/008-runner-host-pool/contracts/labels.md §4). A destination is still
 * matched by equality only.
 */

export const DEFAULT_VARIABLE_NAME = "RUNNING_MAN_RUNS_ON";
/** After this long without a good reading the state is unknown. */
export const UNKNOWN_AFTER_MS = 5 * 60_000;
/** A stored value is cut here; a cut value is always unrecognised. */
export const VALUE_LIMIT = 4096;
/** How much of an unrecognised value a confirmation or an export shows. */
export const VALUE_SHOWN = 200;
export const READ_EVERY_MS = 60_000;
export const UNSERVED_AFTER_MS = 2 * 60_000;
export const NOT_PICKING_UP_AFTER_MS = 5 * 60_000;
export const ON_WITHOUT_SWITCH_BACK_MS = 24 * 60 * 60_000;
export const SWITCH_BACK_MIN_MS = 5 * 60_000;
export const SWITCH_BACK_MAX_MS = 30 * 24 * 60 * 60_000;
export const SWITCH_BACK_DEFAULT_MINUTES = 240;
export const MAX_LABELS = 10;
export const MAX_LABEL_LENGTH = 64;

export type Access = "unknown" | "none" | "read" | "write";
export type DeclaredArch = "arm64" | "x64" | "unstated";
export type DestinationKind = "github_hosted" | "provider";

/** What the switch functions need to know of a destination. */
export interface DestinationLabels {
  id: string;
  labels: string[];
  declaredArch: DeclaredArch;
}

const key = (label: string) => label.toLowerCase();

/** Equal as sets, without regard to order, letter case or repetition. */
export function sameLabelSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a.map(key));
  const right = new Set(b.map(key));
  if (left.size !== right.size) return false;
  for (const label of left) if (!right.has(label)) return false;
  return true;
}

/** One label set per host and offering this release can run. Empty: nothing is paired, or nothing known is offered. */
export type OwnLabelSets = readonly (readonly string[])[];

/** Every label of `labels` is in `set`, without regard to order, letter case or repetition. */
export function containsLabels(set: readonly string[], labels: readonly string[]): boolean {
  const have = new Set(set.map(key));
  return labels.every((label) => have.has(key(label)));
}

/** Some own label set contains every label asked for: an own runner carries them all. */
export const anyOwnContains = (ownSets: OwnLabelSets, labels: readonly string[]): boolean =>
  labels.length > 0 && ownSets.some((set) => containsLabels(set, labels));

export type Unusable = "not_json" | "not_a_list" | "empty_list" | "too_many" | "not_text" | "label_too_long";

export type ParsedValue = { kind: "labels"; labels: string[] } | { kind: "unusable"; why: Unusable };

/** A value workflows can hand to `runs-on`: a JSON array of 1 to 10 non-empty strings of at most 64 characters. */
export function parseVariableValue(value: string): ParsedValue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return { kind: "unusable", why: "not_json" };
  }
  if (!Array.isArray(parsed)) return { kind: "unusable", why: "not_a_list" };
  if (parsed.length === 0) return { kind: "unusable", why: "empty_list" };
  if (parsed.length > MAX_LABELS) return { kind: "unusable", why: "too_many" };
  if (!parsed.every((label) => typeof label === "string" && label.trim() !== "")) return { kind: "unusable", why: "not_text" };
  if (parsed.some((label: string) => label.length > MAX_LABEL_LENGTH)) return { kind: "unusable", why: "label_too_long" };
  return { kind: "labels", labels: parsed as string[] };
}

/** What one good reading of the variable says. */
export type SwitchState =
  | { kind: "own"; explicit: boolean }
  | { kind: "destination"; destinationId: string }
  | { kind: "unrecognised"; usable: boolean };

export type UnknownReason = "permission" | "never_read" | "github_unreachable" | "rate_limited" | "installation_gone" | "repository_gone";

export type DerivedState =
  | (SwitchState & { stale: boolean })
  | { kind: "unknown"; reason: UnknownReason; lastKnown: SwitchState | null; stale: true };

/** The latest attempt and the latest good reading, as stored. */
export interface VariableReading {
  goodAt: number | null;
  goodPresent: boolean | null;
  goodValue: string | null;
  goodTruncated: boolean;
  readingOk: boolean;
  readingAccess: Access;
  readingError: string | null;
  now: number;
}

/** Rows 3 to 8 of the state table: what a value that was read means. */
export function stateOfValue(
  present: boolean,
  value: string | null,
  truncated: boolean,
  ownSets: OwnLabelSets,
  destinations: readonly DestinationLabels[]
): SwitchState {
  if (!present || value === null) return { kind: "own", explicit: false };
  // GitHub hands workflows the empty string, and the workflow's fallback applies.
  if (!truncated && value.trim() === "") return { kind: "own", explicit: false };
  if (truncated) return { kind: "unrecognised", usable: false };
  const parsed = parseVariableValue(value);
  if (parsed.kind === "unusable") return { kind: "unrecognised", usable: false };
  // A destination that holds exactly these labels first: one defined before a host was paired keeps its meaning.
  const destination = destinations.find((candidate) => sameLabelSet(parsed.labels, candidate.labels));
  if (destination) return { kind: "destination", destinationId: destination.id };
  if (anyOwnContains(ownSets, parsed.labels)) return { kind: "own", explicit: true };
  return { kind: "unrecognised", usable: true };
}

const UNKNOWN_REASONS: readonly string[] = ["permission", "github_unreachable", "rate_limited", "installation_gone", "repository_gone"];

/** The only producer of the switch's state. First matching row of the contract's table wins. */
export function deriveState(
  reading: VariableReading,
  ownSets: OwnLabelSets,
  destinations: readonly DestinationLabels[]
): DerivedState {
  const lastKnown =
    reading.goodAt === null
      ? null
      : stateOfValue(reading.goodPresent === true, reading.goodValue, reading.goodTruncated, ownSets, destinations);
  if (reading.readingAccess === "none") return { kind: "unknown", reason: "permission", lastKnown, stale: true };
  // GitHub said the repository itself is out of its App's reach (0.8.2): an earlier reading is then not a reading that
  // merely grew old, which stands for five minutes while GitHub is asked again. It describes a repository that can no
  // longer be read at all, so the state is not known at once, and the earlier reading is shown as the earlier one.
  const gone = !reading.readingOk && reading.readingError === "repository_gone";
  if (reading.goodAt === null || lastKnown === null || gone || reading.now - reading.goodAt > UNKNOWN_AFTER_MS) {
    const reason =
      !reading.readingOk && reading.readingError && UNKNOWN_REASONS.includes(reading.readingError)
        ? (reading.readingError as UnknownReason)
        : reading.goodAt === null
          ? "never_read"
          : "github_unreachable";
    return { kind: "unknown", reason, lastKnown, stale: true };
  }
  return { ...lastKnown, stale: !reading.readingOk };
}

/** `own`, `dst:<id>` or `unrecognised`: kept only to notice a change. */
export function stateKey(state: SwitchState): string {
  if (state.kind === "own") return "own";
  return state.kind === "destination" ? `dst:${state.destinationId}` : "unrecognised";
}

export const isOwn = (state: { kind: string }) => state.kind === "own";

/**
 * What a job asked for: a destination whose labels are exactly the job's; else the own runners,
 * when some own label set contains them all; else neither.
 */
export function classifyLabels(labels: readonly string[], ownSets: OwnLabelSets, destinations: readonly DestinationLabels[]): string {
  const destination = destinations.find((candidate) => sameLabelSet(labels, candidate.labels));
  if (destination) return `dst:${destination.id}`;
  return anyOwnContains(ownSets, labels) ? "own" : "other";
}

/** What a destination must say of itself for a job's labels to be told as meant for it. */
export interface KnownDestination {
  id: string;
  name: string;
  kind: DestinationKind;
  labels: string[];
}

/**
 * Whom a waiting job is waiting for, as things stand now:
 * - `own`: some own label set contains every label it names;
 * - `no_host`: it names `self-hosted`, or a label only own runners carry, and no own set contains them all;
 * - `cloud`: it names runners that are not the operator's (a declared destination, or GitHub's own);
 * - `unknown`: none of these.
 */
export type AskKind = "own" | "no_host" | "cloud" | "unknown";

export interface Ask {
  kind: AskKind;
  /** The declared destination it is meant for, when one is. */
  destinationId: string | null;
  /** That destination's name, or `GitHub` for a name of GitHub's own runners with no GitHub-hosted destination declared. */
  cloudName: string | null;
}

/** What is told from labels alone, beyond the declared destinations and the own label sets: nothing built in but these two. */
export interface LabelKnowledge {
  /** A label Running Man assigns itself (`self-hosted`, `linux`, `ARM64`, …): only self-hosted runners carry it. */
  isReserved(label: string): boolean;
  /** A name GitHub gives its own runners (`ubuntu-latest`, `macos-15`, …). */
  isGitHubHostedName(label: string): boolean;
}

export const GITHUB_CLOUD_NAME = "GitHub";

/** The word a label begins with, before its first `-`; null when it has none of at least three characters. */
const familyOf = (label: string): string | null => {
  const at = label.indexOf("-");
  return at >= 3 ? key(label.slice(0, at)) : null;
};

/**
 * The one classification of what a job asked for, for everything that lists or counts waiting jobs.
 * No label table: a cloud runner is known from the destinations the operator declared and from the names
 * GitHub gives its own runners. A provider's other sizes are told by the word its declared labels begin with
 * (`acme-4vcpu-…` declared, `acme-2vcpu-…` asked for). This routes nothing and prices nothing.
 */
export function askOf(labels: readonly string[], ownSets: OwnLabelSets, destinations: readonly KnownDestination[], knowledge: LabelKnowledge): Ask {
  const cloud = (destination: KnownDestination | undefined): Ask => ({ kind: "cloud", destinationId: destination?.id ?? null, cloudName: destination?.name ?? GITHUB_CLOUD_NAME });
  const none = { destinationId: null, cloudName: null };
  // Same order as `classifyLabels`: a destination that holds exactly these labels keeps its meaning.
  const exact = destinations.find((candidate) => sameLabelSet(labels, candidate.labels));
  if (exact) return cloud(exact);
  if (anyOwnContains(ownSets, labels)) return { kind: "own", ...none };
  const carried = new Set(ownSets.flatMap((set) => set.map(key)));
  if (labels.some((label) => knowledge.isReserved(label) || carried.has(key(label)))) return { kind: "no_host", ...none };
  const hosted = labels.some((label) => knowledge.isGitHubHostedName(label));
  if (hosted) return cloud(destinations.find((candidate) => candidate.kind === "github_hosted"));
  const families = new Set(labels.map(familyOf).filter((family) => family !== null));
  const provider = destinations.find((candidate) => candidate.kind === "provider" && candidate.labels.some((label) => families.has(familyOf(label) ?? "")));
  if (provider) return cloud(provider);
  return { kind: "unknown", ...none };
}

/** A job that waits for the operator's own runners, whether or not a host offers what it names. */
export const asksForOwn = (ask: Ask): boolean => ask.kind === "own" || ask.kind === "no_host";

/**
 * Whether a job's labels are what the switch held when it was queued.
 * `held` is the label list in the variable then, null when it was absent or unusable.
 */
export function wasRouted(labels: readonly string[], ownSets: OwnLabelSets, held: readonly string[] | null): boolean {
  if (anyOwnContains(ownSets, labels)) return true;
  return held !== null && sameLabelSet(labels, held);
}

// ── Confirmations ────────────────────────────────────────────────────────────

export type ArchBasis = "measured" | "declared";

export type Confirmation =
  | {
      code: "architecture_changes";
      /** `archs`: every architecture the own hosts measured, when there is more than one. */
      from: { arch: string; basis: ArchBasis; archs?: string[] };
      to: { arch: DeclaredArch; basis: "declared" };
    }
  | { code: "architecture_unstated" }
  | { code: "replaces_unrecognised"; value: string }
  | { code: "over_budget"; budgets: string[] };

export type ConfirmationCode = Confirmation["code"];

/** `aarch64` and `arm64` are one architecture; so are `x86_64`, `amd64` and `x64`. Of a measurement, never of a label. */
export function normaliseArch(arch: string | null | undefined): "arm64" | "x64" | null {
  const text = (arch ?? "").toLowerCase();
  if (text === "arm64" || text === "aarch64") return "arm64";
  if (text === "x64" || text === "x86_64" || text === "amd64") return "x64";
  return null;
}

export interface ConfirmationContext {
  current: SwitchState | { kind: "unknown" };
  /** The value GitHub holds, when the state is unrecognised. */
  currentValue: string | null;
  target: "own" | DestinationLabels;
  destinations: readonly DestinationLabels[];
  /** Every architecture measured for an own offering, on any host; never from a label. Empty when no host has reported. */
  ownMeasuredArchs: readonly (string | null)[];
  /** Budgets whose action fired this period and that the operator has not overridden: `total` or a destination id. */
  actedBudgets: readonly string[];
}

/** What the operator must confirm before a change (FR-008, FR-018, FR-043). */
export function confirmationsFor(context: ConfirmationContext): Confirmation[] {
  const { current, target } = context;
  const needed: Confirmation[] = [];
  if (target !== "own") {
    if (target.declaredArch === "unstated") needed.push({ code: "architecture_unstated" });
    else {
      const leaving =
        current.kind === "destination" ? context.destinations.find((candidate) => candidate.id === current.destinationId) : undefined;
      // Every architecture the own hosts measured is compared, and every one is named (FR-039).
      const measured = [...new Set(context.ownMeasuredArchs.map(normaliseArch).filter((arch): arch is "arm64" | "x64" => arch !== null))].sort();
      const from: { arch: string; basis: ArchBasis; archs?: string[] } | null = leaving
        ? leaving.declaredArch === "unstated"
          ? null
          : { arch: leaving.declaredArch, basis: "declared" }
        : measured.length === 1
          ? { arch: measured[0]!, basis: "measured" }
          : measured.length > 1
            ? { arch: measured.join(" and "), basis: "measured", archs: measured }
            : null;
      const differs = from && (from.archs ? from.archs.some((arch) => arch !== target.declaredArch) : from.arch !== target.declaredArch);
      if (from && differs) {
        needed.push({ code: "architecture_changes", from, to: { arch: target.declaredArch, basis: "declared" } });
      }
    }
  }
  if (current.kind === "unrecognised") {
    needed.push({ code: "replaces_unrecognised", value: (context.currentValue ?? "").slice(0, VALUE_SHOWN) });
  }
  if (target !== "own") {
    const budgets = context.actedBudgets.filter((budget) => budget === "total" || budget === target.id);
    if (budgets.length) needed.push({ code: "over_budget", budgets });
  }
  return needed;
}

// ── Permissions ──────────────────────────────────────────────────────────────

export type PermissionGroup = "runners" | "switch" | "heartbeat" | "spend" | "organization";
export type PermissionStatus = "granted" | "approval_pending" | "not_requested" | "not_applicable";

export interface PermissionNeed {
  group: PermissionGroup;
  key: string;
  level: "read" | "write";
  /** As GitHub words it on the App's permissions page. */
  label: string;
  organizationsOnly?: boolean;
}

/** What this release uses, and nothing more. */
export const PERMISSIONS_NEEDED: readonly PermissionNeed[] = [
  { group: "runners", key: "administration", level: "write", label: "Repository permissions → Administration: Read and write" },
  { group: "runners", key: "actions", level: "read", label: "Repository permissions → Actions: Read-only" },
  { group: "runners", key: "metadata", level: "read", label: "Repository permissions → Metadata: Read-only" },
  { group: "switch", key: "actions_variables", level: "write", label: "Repository permissions → Variables: Read and write" },
  // Optional: only the availability heartbeat dispatches a workflow, and only when an operator turned it on.
  { group: "heartbeat", key: "actions", level: "write", label: "Repository permissions → Actions: Read and write" },
  // Optional, organizations only (0.7.0): registering runners once for an organization, into the one runner group Running Man creates there.
  {
    group: "organization",
    key: "organization_self_hosted_runners",
    level: "write",
    label: "Organization permissions → Self-hosted runners: Read and write",
    organizationsOnly: true,
  },
  {
    group: "spend",
    key: "organization_administration",
    level: "read",
    label: "Organization permissions → Administration: Read-only",
    organizationsOnly: true,
  },
];

const RANK: Record<string, number> = { read: 1, write: 2, admin: 3 };
const holds = (granted: string | undefined, level: "read" | "write") => (RANK[granted ?? ""] ?? 0) >= RANK[level]!;

export interface PermissionComparison extends PermissionNeed {
  status: PermissionStatus;
}

/**
 * Granted (by this installation) against requested (by the App) against needed (by this release).
 * `requested` is null when the App's own registration could not be read.
 */
export function comparePermissions(
  granted: Record<string, string>,
  requested: Record<string, string> | null,
  accountType: "User" | "Organization" | null
): PermissionComparison[] {
  return PERMISSIONS_NEEDED.map((need) => {
    let status: PermissionStatus;
    if (need.organizationsOnly && accountType !== "Organization") status = "not_applicable";
    else if (holds(granted[need.key], need.level)) status = "granted";
    else if (requested && holds(requested[need.key], need.level)) status = "approval_pending";
    else status = "not_requested";
    return { ...need, status };
  });
}

/** The level an installation holds for the Variables permission. */
export function variableAccessOf(permissions: Record<string, string>): Exclude<Access, "unknown"> {
  const level = permissions.actions_variables;
  return level === "write" || level === "admin" ? "write" : level === "read" ? "read" : "none";
}

/** Letters, digits and `_`; not starting with a digit or with `GITHUB_`; at most 100 characters. */
export function isValidVariableName(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name) && !/^github_/i.test(name);
}
