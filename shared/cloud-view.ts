/** What the operator API returns for the cloud switch and for spend (contracts/operator-api.md). No secret in any of it. */
import type { Access, Confirmation, DeclaredArch, DestinationKind, PermissionComparison, UnknownReason } from "./cloud";
import type { AllowanceLeft, BreakdownLine, BudgetStatus, CategoryLine, Estimate, Figure, StoredBasis, Total, UsageFailure, UsageSourceKind } from "./spend";

export type { Confirmation };

export interface ValueView {
  kind: "own" | "destination" | "unrecognised";
  /** For `own`: the variable exists and holds the own-runner labels. */
  explicit?: boolean;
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

export type OwnReason = "not_paired" | "not_in_contact" | "reconciling" | "pool_off" | "draining" | "held" | "all_busy";

export interface Availability {
  ownCanTakeWork: boolean;
  reason: OwnReason | null;
  idle: number;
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
}

export type CloudWarning =
  | { code: "permission_lost"; readingAt: number | null; lastKnown: string }
  | { code: "jobs_will_fail" }
  | { code: "on_without_switch_back"; since: number }
  | { code: "switch_back_overdue"; since: number; canAct: boolean }
  | { code: "not_picking_up"; destinationId: string; name: string; waitedMs: number; jobs: number }
  | { code: "cloud_would_help"; reason: "own_cannot_take_work" | "own_job_waiting"; waitedMs: number | null }
  | { code: "not_routed"; jobs: number }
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
  /** The line a workflow needs, with this installation's own-runner labels as the fallback. */
  workflowLine: string;
  ownLabels: string[];
  /** Measured on the Mac; null when no Mac is paired. */
  ownMeasuredArch: string | null;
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
  basis: "estimate";
  completeSince: number | null;
  /** Since when jobs have not all been looked at; null while observation keeps up. Figures from observed jobs are incomplete meanwhile. */
  behindSince: number | null;
  observedAt: number | null;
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
