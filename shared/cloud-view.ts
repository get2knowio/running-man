/** What the operator API returns for the cloud switch and for spend (contracts/operator-api.md). No secret in any of it. */
import type { Access, Confirmation, DeclaredArch, DestinationKind, PermissionComparison, UnknownReason } from "./cloud";
import type { AllowanceLeft, BreakdownLine, BudgetStatus, CategoryLine, Estimate, Figure, StoredBasis, Total, UsageFailure, UsageSourceKind } from "./spend";

export type { Confirmation };

export interface ValueView {
  kind: "own" | "destination" | "unrecognised";
  /** For `own`: the variable exists and holds labels that some own runner carries in full. */
  explicit?: boolean;
  /** For an explicit `own`: the hosts whose runners carry every label the variable holds. */
  reaches?: Array<{ hostId: string; name: string }>;
  destinationId?: string;
  /** The destination's name. */
  name?: string;
  /** For `unrecognised`: whether it is a usable list of labels. */
  usable?: boolean;
  /** The labels GitHub holds; null when the variable is absent or not a usable list. */
  labels: string[] | null;
  /** For `unrecognised`: the value word for word, cut at 200 characters, credentials masked. */
  value?: string;
  truncated?: boolean;
}

export interface StateView {
  kind: "own" | "destination" | "unrecognised" | "unknown";
  /** Set unless `unknown`. */
  current?: ValueView;
  /** For `unknown`: why, and what the last good reading showed. */
  reason?: UnknownReason;
  lastKnown?: ValueView | null;
  changedOutside: boolean;
  /** Who made the change, when it was made here. */
  changedBy: { cause: "operator" | "timer" | "budget"; by: string | null; at: number } | null;
  since: number | null;
  /** `github`: GitHub's own time of the last change. `observed`: when Running Man first read it so. */
  sinceFrom: "github" | "observed" | null;
  durationMs: number | null;
  /** The good reading this rests on. */
  readingAt: number | null;
  /** The latest attempt, good or not. */
  attemptAt: number | null;
  stale: boolean;
  /** Why the latest attempt failed, as a class. */
  error: string | null;
}

export interface DestinationView {
  id: string;
  name: string;
  kind: DestinationKind;
  labels: string[];
  /** As the operator declared it. Running Man does not measure it. */
  declaredArch: DeclaredArch;
  rateMicrosPerMinute: number | null;
  budgetMicros: number | null;
  included: { kind: "none" | "minutes" | "amount"; value: number | null };
  usageSource: UsageSourceKind;
  usageUrl: string | null;
  /** Never the credential: only that one is stored, by whom and when. */
  credential: { configured: boolean; savedBy: string | null; savedAt: number | null };
  on: boolean;
}

export type OwnReason =
  | "not_paired"
  | "not_in_contact"
  | "reconciling"
  | "pool_off"
  | "draining"
  | "held"
  | "all_busy"
  /** The host reports nothing this release can run. */
  | "nothing_offered";

/** Whether one host can take a job now. */
export interface HostAvailability {
  hostId: string;
  name: string;
  canTakeWork: boolean;
  /** Why not; null when it can. */
  reason: OwnReason | null;
  idle: number;
}

/** A host some of whose runners carry every label a job names, and why it cannot take the job now, if it cannot. */
export interface EligibleHost {
  hostId: string;
  name: string;
  reason: OwnReason | null;
}

export interface Availability {
  /** Some host can take a job now. */
  ownCanTakeWork: boolean;
  /** Why none can: the reason of the host nearest to serving. */
  reason: OwnReason | null;
  /** Idle runners on every host together. */
  idle: number;
  /** Each host by itself, in pairing order. */
  hosts: HostAvailability[];
  /** Jobs queued asking for the own-runner labels. */
  waiting: number;
  oldestWaitingSince: number | null;
}

export interface JobView {
  jobId: number;
  labels: string[];
  /** `own`, `dst:<id>` or `other`. */
  askedFor: string;
  /** The destination's name, when it asked for one. */
  askedForName: string | null;
  workflowName: string | null;
  since: number;
  waitedMs: number;
  url: string | null;
  /** The hosts whose runners carry every label it names, as things stand now; each with why it cannot take it, if it cannot. */
  eligible: EligibleHost[];
  /** No host offers what it names and no destination holds exactly its labels: Running Man can neither serve nor move it. */
  noHostOffers: boolean;
}

export type CloudWarning =
  | { code: "permission_lost"; readingAt: number | null; lastKnown: string }
  | { code: "jobs_will_fail" }
  | { code: "on_without_switch_back"; since: number }
  | { code: "switch_back_overdue"; since: number; canAct: boolean }
  | { code: "not_picking_up"; destinationId: string; name: string; waitedMs: number; jobs: number }
  | { code: "cloud_would_help"; reason: "own_cannot_take_work" | "own_job_waiting"; waitedMs: number | null }
  | { code: "not_routed"; jobs: number }
  /** A destination's labels are all carried by a host's runners, so a job for it can run on that host. */
  | { code: "destination_also_served_by_host"; destinationId: string; name: string; hosts: Array<{ hostId: string; name: string }> }
  | { code: "threshold"; budget: string; name: string | null; threshold: number; figureMicros: number; budgetMicros: number; basis: StoredBasis | "estimate" }
  | { code: "over_budget"; budget: string; name: string | null; figureMicros: number; budgetMicros: number; basis: StoredBasis | "estimate"; acted: boolean; canAct: boolean }
  | { code: "observation_behind"; since: number };

export interface SpendSummary {
  period: string;
  totalMicros: number | null;
  budgetMicros: number | null;
  includesEstimate: boolean;
  incomplete: boolean;
  /** The oldest reading time among the figures in the total. */
  readAt: number | null;
}

export interface CloudEventView {
  id: number;
  at: number;
  type: string;
  cause: "operator" | "timer" | "budget" | "outside" | "system";
  by: string | null;
  detail: Record<string, unknown>;
}

/** The summary on the dashboard snapshot (data-model.md "Dashboard snapshot"). */
export interface CloudSummary {
  access: Access;
  state: StateView;
  pending: { target: string; name: string | null; at: number } | null;
  switchBack: { at: number; overdueSince: number | null } | null;
  warnings: CloudWarning[];
  availability: Availability;
  unserved: number;
  spend: SpendSummary;
}

export interface CloudView extends CloudSummary {
  at: number;
  repository: string | null;
  variableName: string;
  /** The line a workflow needs. Its fallback is that workflow's own choice among own targets: here, the first host by its own label. */
  workflowLine: string;
  /** One label set per host and offering this release can run. A job asks for own runners when one of them contains all its labels. */
  ownLabelSets: Array<{ hostId: string; hostName: string; offering: string; labels: string[] }>;
  /** Every architecture the hosts measured for what they offer. Empty when nothing has reported. */
  ownMeasuredArchs: string[];
  /** For the installation in use; null until GitHub has been asked. */
  permissions: PermissionComparison[] | null;
  pendingDetail: { target: string; name: string | null; at: number; by: string | null; cause: "operator" | "timer" | "budget" } | null;
  switchBackDetail: { at: number; setBy: string | null; setAt: number | null; overdueSince: number | null } | null;
  destinations: DestinationView[];
  unservedJobs: JobView[];
  notRouted: JobView[];
  observation: { completeSince: number | null; behindSince: number | null; requestsThisHour: number; requestsLimit: number };
  budget: { totalMicros: number | null; thresholds: number[]; action: "warn" | "switch_back"; comparisonDestinationId: string | null };
  githubUsage: {
    via: "none" | "installation" | "token";
    account: string | null;
    accountType: "User" | "Organization" | null;
    tokenConfigured: boolean;
    /** What GitHub reported about the token; null when it did not say. */
    tokenScopes: string | null;
    tokenSavedBy: string | null;
    tokenSavedAt: number | null;
    excludedSkus: string[];
  };
  events: CloudEventView[];
}

export interface DestinationSpend {
  id: string;
  name: string;
  kind: DestinationKind;
  removed: boolean;
  /** The figure that represents the destination for the period, with its basis, source and reading time. */
  figure: Figure;
  usageSource: UsageSourceKind;
  /** The account GitHub's billing was read for. */
  account: string | null;
  /** The latest failure of the source, while no good reading has followed it. */
  failure: { failure: UsageFailure; at: number } | null;
  /** Worked out by Running Man from the jobs it observed in the connected repository. Always shown as an estimate. */
  estimate: Estimate;
  budgetMicros: number | null;
  budgetLeftMicros: number | null;
  allowance: AllowanceLeft | null;
  /** Null: not reported by this source. */
  byCategory: CategoryLine[] | null;
  byRepository: BreakdownLine[] | null;
  byWorkflow: BreakdownLine[] | null;
  /** Observed in the connected repository only; money is an estimate at the declared rate. */
  observedByWorkflow: Array<{ name: string; jobs: number; minutes: number; valueMicros: number | null }>;
  /** What would make an unknown figure known. */
  toKnow: "set_a_rate_or_a_source" | "choose_how_github_figures_are_read" | null;
}

export interface OwnRunnerSpend {
  jobs: number;
  minutes: number;
  comparison: { id: string; name: string; rateMicrosPerMinute: number | null } | null;
  /** Always an estimate: minutes times the comparison's declared rate. */
  savingMicros: number | null;
  /** The same per host, by the record of the runner that ran each job; never by labels. Their sums are the totals above. */
  byHost: Array<{ hostId: string; name: string; revoked: boolean; jobs: number; minutes: number; savingMicros: number | null }>;
  basis: "estimate";
  completeSince: number | null;
  /** Since when jobs have not all been looked at; null while observation keeps up. Figures from observed jobs are incomplete meanwhile. */
  behindSince: number | null;
  observedAt: number | null;
  /**
   * Every repository served in the period (0.7.0): each repository, a subtotal per account, and the total.
   * The figures above stay those of the primary repository. Absent while it is the only one.
   */
  all?: AllRepositoriesSpend;
}

export interface SpendLine {
  jobs: number;
  minutes: number;
  savingMicros: number | null;
}

export interface AllRepositoriesSpend {
  repositories: Array<SpendLine & { repoId: number; repository: string; account: string; primary: boolean; served: boolean; completeSince: number | null; behindSince: number | null }>;
  accounts: Array<SpendLine & { account: string }>;
  total: SpendLine;
  /** Some repository's figures are not complete for the period: the total is a lower bound. */
  incomplete: boolean;
}

export interface SpendView {
  at: number;
  period: string;
  current: boolean;
  /** The periods that can be asked for, newest first. */
  periods: string[];
  currency: "USD";
  repository: string | null;
  destinations: DestinationSpend[];
  total: Total;
  budgets: Array<BudgetStatus & { name: string | null }>;
  thresholds: number[];
  action: "warn" | "switch_back";
  crossed: Array<{ budget: string; name: string | null; mark: string; at: number; figureMicros: number; basis: StoredBasis | "estimate" }>;
  ownRunners: OwnRunnerSpend;
}
