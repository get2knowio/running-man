/** What the operator API returns for the cloud switch and for spend (contracts/operator-api.md). No secret in any of it. */
import type { Access, AskKind, Confirmation, DeclaredArch, DestinationKind, PermissionComparison, UnknownReason } from "./cloud";
import type { AllowanceLeft, BreakdownLine, BudgetStatus, CategoryLine, CountingHold, Estimate, Figure, StoredBasis, Total, UsageFailure, UsageSourceKind } from "./spend";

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
  /** Drained for an update of the host's worker, or held while it restarts: over by itself when the update is. */
  | "updating"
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
  /** Jobs queued that name labels some own runner carries (`ask` is `own`), in every repository served. */
  waiting: number;
  oldestWaitingSince: number | null;
}

export interface JobView {
  jobId: number;
  /** The repository the job belongs to: any of those served (014 increment B). */
  repository: string;
  labels: string[];
  /** `own`, `dst:<id>` or `other`. */
  askedFor: string;
  /** The destination's name, when it asked for one. */
  askedForName: string | null;
  workflowName: string | null;
  /** The job's own name within its workflow, cut at 80 characters; absent when the server does not hold it (it is not stored: see `jobFrom.job`). */
  jobName?: string;
  since: number;
  waitedMs: number;
  url: string | null;
  /** The hosts whose runners carry every label it names, as things stand now; each with why it cannot take it, if it cannot. */
  eligible: EligibleHost[];
  /** No host offers what it names and no destination holds exactly its labels: Running Man can neither serve nor move it. */
  noHostOffers: boolean;
  /**
   * Whom it waits for, as things stand now: own runners that a host offers (`own`), own runners that no host
   * offers (`no_host`), runners that are not the operator's (`cloud`), or a label Running Man does not know (`unknown`).
   */
  ask: AskKind;
  /** Where it stands at GitHub. A job the switch did not route may have started or finished since. */
  state: "queued" | "in_progress" | "completed";
}

/** Jobs queued for runners that are not the operator's: counted, never listed as unserved. */
export interface WaitingForCloud {
  jobs: number;
  oldestSince: number | null;
  /** By whose runners: a declared destination by its name, or `GitHub` with no destination. Most jobs first. */
  by: Array<{ name: string; destinationId: string | null; jobs: number }>;
}

export type CloudWarning =
  | { code: "permission_lost"; readingAt: number | null; lastKnown: string }
  | { code: "jobs_will_fail" }
  | { code: "on_without_switch_back"; since: number }
  | { code: "switch_back_overdue"; since: number; canAct: boolean }
  /** `repositories`: where those jobs are, when more than one repository is served. */
  | { code: "not_picking_up"; destinationId: string; name: string; waitedMs: number; jobs: number; repositories?: string[] }
  /**
   * Said of the repository the switch acts on only: for any other, a destination would not take its new jobs,
   * because the switch cannot send them there yet.
   */
  | { code: "cloud_would_help"; reason: "own_cannot_take_work" | "own_job_waiting"; waitedMs: number | null }
  | { code: "not_routed"; jobs: number }
  /** A destination's labels are all carried by a host's runners, so a job for it can run on that host. */
  | { code: "destination_also_served_by_host"; destinationId: string; name: string; hosts: Array<{ hostId: string; name: string }> }
  | { code: "threshold"; budget: string; name: string | null; threshold: number; figureMicros: number; budgetMicros: number; basis: StoredBasis | "estimate" }
  /**
   * `canAct`: the first repository is connected and its variable may be written; without both nothing can switch back.
   *
   * `sinceCounting`, with `heldExcessMicros` and `heldUntilMicros`: the budget was reached because every repository
   * began to be counted then (an upgrade), which added `heldExcessMicros` to its figure without more being spent.
   * Its switch-back waits until the figure reaches `heldUntilMicros` (the budget and that excess), or until an
   * operator changes the budget. Present only where a switch-back is what would otherwise happen: the action is
   * "switch back", new jobs are not on own runners, and it has not acted. `holdSettling`: each repository is still
   * having its first complete look, so the excess may still change.
   */
  | {
      code: "over_budget";
      budget: string;
      name: string | null;
      figureMicros: number;
      budgetMicros: number;
      basis: StoredBasis | "estimate";
      acted: boolean;
      canAct: boolean;
      sinceCounting?: number;
      heldExcessMicros?: number;
      heldUntilMicros?: number;
      holdSettling?: true;
    }
  /** `repositories`: which are behind, when more than one repository is served. */
  | { code: "observation_behind"; since: number; repositories?: string[] }
  /** Repositories served whose jobs are not being looked at, each with why: their waiting jobs are not listed, and an estimate that counts them is short. */
  | { code: "not_looked_at"; repositories: Array<{ repository: string; reason: NotLookedAt; since?: number }> };

/**
 * Why the jobs of a repository served now are not being looked at. While any is so, what was last seen of it is
 * not shown as waiting, and a total that counts it is marked incomplete.
 */
export type NotLookedAt =
  /** The first repository's GitHub App is not installed (it was removed, or never set up). */
  | "app_not_installed"
  /** The account's installation of the App is suspended. */
  | "installation_suspended"
  /** The account's installation has not answered for some time. */
  | "installation_unreachable"
  /** The account is being removed from Running Man. */
  | "being_removed";

export interface SpendSummary {
  period: string;
  totalMicros: number | null;
  budgetMicros: number | null;
  includesEstimate: boolean;
  /** A destination's spend is unknown, or something that belongs in the total could not be counted (`SpendView.missing`). */
  incomplete: boolean;
  /** The oldest reading time among the figures in the total. */
  readAt: number | null;
  /** How many repositories' observed jobs the estimates count (014 increment B). */
  repositoriesCounted: number;
  /** What belongs in the total and could not be counted, as `SpendView.missing` lists it. */
  missing: SpendMissing[];
  /** The destinations whose spend is unknown and is not in the total, by name. */
  unknownDestinations: string[];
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
  /** Jobs waiting more than two minutes that are not waiting for a cloud runner: the length of `unservedJobs`. */
  unserved: number;
  /** Jobs queued for runners that are not the operator's, in every repository served. */
  waitingForCloud: WaitingForCloud;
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
  /**
   * Jobs waiting more than two minutes, of every repository served, each naming its repository. Never one that
   * waits for a cloud runner (`waitingForCloud` counts those), and never one that has a runner.
   */
  unservedJobs: JobView[];
  /** Jobs since the state last changed whose labels were not what the switch held: queued, running or finished (`state`). */
  notRouted: JobView[];
  /**
   * Jobs that wait for own runners (`ask` is `own` or `no_host`) and have no runner yet, per repository served: the same count as the
   * rows of the accounts table, so the two agree. A repository with none waiting is listed with zero.
   */
  waitingByRepository: Array<{ repository: string; waiting: number }>;
  /**
   * Repositories served whose jobs are not being looked at, each with why. They are in none of the lists above:
   * what was last seen of them says nothing about now.
   */
  notLookedAt: Array<{ repository: string; reason: NotLookedAt; /** Since when, where a time is kept for it (not for the first repository's App). */ since?: number }>;
  observation: {
    /** Of the repository the switch acts on, as before 014; `repositories` has every one. */
    completeSince: number | null;
    behindSince: number | null;
    requestsThisHour: number;
    requestsLimit: number;
    /** Every repository served: since when its jobs are all counted, and whether it is behind now. */
    repositories: Array<{ repository: string; completeSince: number | null; behindSince: number | null }>;
    /** Requests to GitHub in the last hour for each installation a served repository is reached through. */
    installations: Array<{ account: string; requestsThisHour: number; requestsLimit: number }>;
  };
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
  /** Worked out by Running Man from the jobs it observed in every repository served. Always shown as an estimate. */
  estimate: Estimate;
  /**
   * Each repository's part of that estimate (014 increment B): their sums are the estimate's jobs and minutes.
   * Only repositories with a job in it are listed. Empty while one repository is all that is counted.
   */
  observedByRepository: Array<{ repository: string; account: string; jobs: number; minutes: number; valueMicros: number | null }>;
  budgetMicros: number | null;
  budgetLeftMicros: number | null;
  allowance: AllowanceLeft | null;
  /** Null: not reported by this source. */
  byCategory: CategoryLine[] | null;
  byRepository: BreakdownLine[] | null;
  byWorkflow: BreakdownLine[] | null;
  /** Observed in every repository served; money is an estimate at the declared rate. */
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
   * Since 014 increment B the figures above are this total too, and `byHost` counts every repository.
   * Absent while one repository is all that is counted.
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

/**
 * Something that belongs in the total and could not be counted (014 increment B). While any is listed the total is
 * marked incomplete: it is a lower bound, never shown as if it were everything.
 */
export type SpendMissing =
  /** Jobs of this repository have not all been looked at since then: an estimate that counts it is short. */
  | { kind: "observation_behind"; repository: string; since: number }
  /** A repository served now whose jobs have not been looked at yet. */
  | { kind: "not_observed_yet"; repository: string }
  /** A repository served now whose jobs are not being looked at: whatever runs in it is in no estimate. */
  | { kind: "not_looked_at"; repository: string; reason: NotLookedAt; since?: number }
  /**
   * GitHub's figures are read for one account, and jobs of this destination were observed in repositories of
   * other accounts. Their minutes are not in the reported figure; what they would cost at the declared rate is
   * `valueMicros` (an estimate, not added to the figure). `readFor` is null when the account the figures were
   * read for is no longer known: then no repository's minutes can be said to be in them.
   */
  | {
      kind: "account_not_read";
      destinationId: string;
      name: string;
      readFor: string | null;
      accounts: string[];
      repositories: string[];
      jobs: number;
      minutes: number;
      valueMicros: number | null;
    };

export interface SpendView {
  at: number;
  period: string;
  current: boolean;
  /** The periods that can be asked for, newest first. */
  periods: string[];
  currency: "USD";
  /** The one repository whose jobs are counted; null when several are (see `counted`) or none is. */
  repository: string | null;
  /**
   * Every repository whose observed jobs the estimates and the own-runner figures count (014 increment B): served
   * now, or served earlier with jobs in this period. Each from when Running Man first looked at it, and no earlier.
   */
  counted: Array<{ repository: string; account: string; served: boolean; completeSince: number | null; behindSince: number | null }>;
  /** When every repository began to be counted and the figure of this period rose by it (an upgrade); null where nothing rose. */
  countingWidenedAt: number | null;
  /** What belongs in the total and is not in it. Empty: nothing is known to be missing. */
  missing: SpendMissing[];
  destinations: DestinationSpend[];
  /** `incomplete` is also true while `missing` lists anything. */
  total: Total;
  /** `held`: the budget's switch-back waits because counting every repository is what reached it (only where budgets switch back). */
  budgets: Array<BudgetStatus & { name: string | null; held?: CountingHold }>;
  thresholds: number[];
  action: "warn" | "switch_back";
  crossed: Array<{ budget: string; name: string | null; mark: string; at: number; figureMicros: number; basis: StoredBasis | "estimate" }>;
  ownRunners: OwnRunnerSpend;
}
