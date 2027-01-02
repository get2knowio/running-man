/** The dashboard snapshot (data-model.md). Types only; contains no secrets. */
import type { CannotUpdate, UpdatePhase, UpdateState } from "./update";
import type { Isolation } from "./isolation";
import type { EngineView } from "./separation";
import type { Reserved, RunnerLimits } from "./resources";
import type { CheckResult, Facts, Reason } from "./verification";
import type { CloudSummary, NotLookedAt } from "./cloud-view";
import type { HeartbeatView } from "./heartbeat";

export type RunnerState = "requested" | "verifying" | "starting" | "waiting" | "busy" | "finished" | "failed";

export interface RunnerView {
  id: string;
  name: string;
  state: RunnerState;
  stateReason: string | null;
  contactLost: boolean;
  hostId: string;
  /** The operator's name for the host it ran on. */
  hostName: string;
  repoFullName: string;
  labels: string[];
  /** The offering of its host it was started for. */
  offering: string;
  runnerOs: string;
  runnerArch: string;
  executionMethod: string;
  imageRef: string;
  imageId: string | null;
  imageDigest: string | null;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  stopRequestedAt: number | null;
  containerRemoved: boolean | null;
  registrationRetired: boolean | null;
  /** Plain-language state, computed by `shared/display.ts`. */
  display: RunnerDisplay;
  stateChangedAt: number;
  startCause: StartCause;
  retireRequestedAt: number | null;
  retireReason: RetireReason | null;
  /** Which target it was registered for (0.7.0); null for history from before. `repository` is null for an organization's runner until its job is known. */
  target?: { id: string; account: string; kind: "organization" | "repository"; repository: string | null; /** The scale set it was started for (011): only on such a runner. */ scaleSet?: string } | null;
  /**
   * Where the job it is running, or ran, comes from (0.9.0); null when it has taken none. `repository` is null while
   * that is not known yet: a runner of an organization's group is busy before its job has been found in one of the
   * group's repositories. `workflow` and `url` are what the server has already read of the job, and null until it has.
   * `job` is the job's own name within its workflow, cut at 80 characters: held in the server's memory while the job
   * is queued or running, so absent for a job that has ended, and for a short while after a restart.
   */
  jobFrom: { repository: string | null; workflow: string | null; job?: string; url: string | null } | null;
  processExitCode: number | null;
  /** How the runner itself ended; null while it has not. Never the job's result. */
  outcome: RunnerOutcome | null;
  whatToDo: string | null;
  job: JobResult;
  /** A job that did not get to conclude normally. Null when there is none to report. */
  interruption: InterruptionView | null;
  /** The latest inventory that listed its container. */
  lastConfirmedAt: number | null;
  /** The worker re-attached to it after restarting. */
  adopted: boolean;
}

export type InterruptionCause =
  | "mac_sleep"
  | "engine_restart"
  | "engine_stopped"
  | "worker_restart"
  | "container_lost"
  | "contact_lost"
  | "operator_stop"
  | "revoked";

/** Never an action: re-running is done in GitHub, by a person. */
export interface InterruptionView {
  /** False when the runner was lost and no job could be matched: it may have been interrupted. */
  interrupted: boolean;
  cause: InterruptionCause | null;
  at: number | null;
  run: { known: true; runId: number; jobId: number | null; url: string | null; conclusion: string | null } | { known: false; runsUrl: string };
}

export type RunnerDisplay = "starting" | "idle" | "busy" | "draining" | "offline" | "failed" | "finished";
/** `job`: started for a job GitHub assigned to a scale set (011). */
export type StartCause = "operator" | "fill" | "replacement" | "job";
import type { GroupMoveState, TargetState } from "./targets";

export type RetireReason =
  | "capacity_reduced"
  | "drain"
  | "local_limit"
  | "repository_untrusted"
  | "repository_renamed"
  /** Its host stopped reporting the offering it was started for. */
  | "offering_withdrawn"
  /** Its slot went to another target that has jobs waiting, or a standing minimum to hold (0.7.0). */
  | "moved_to_another_target"
  /** Its target is paused, held, being removed, or may not be served. */
  | "target_not_serving"
  | "target_maximum"
  /** A scale set's runner that no assigned job is left for (011). */
  | "no_job_assigned"
  /** Its host is held for an update of its worker (009 increment B): withdrawn while idle, never while it has a job. */
  | "host_updating";
export type RunnerOutcome = "finished_after_job" | "retired" | "stopped" | "failed";
export type JobResult =
  | { known: false }
  | { known: true; runId: number; jobId: number | null; url: string | null; conclusion: string | null };

export type PoolStatus =
  | "offline"
  | "reconciling"
  | "draining"
  | "drained"
  | "stopped"
  | "needs_action"
  // Drained for an update of the host's worker, or held while it restarts: the server's doing, for the update only.
  | "updating"
  | "failing"
  | "busy"
  | "starting"
  | "idle";

export type Agreement = "confirmed" | "pending" | "unconfirmed";

export interface CountsView {
  /** Runners of this host that have not ended. */
  records: { active: number; at: number };
  github: { owned: number; unrecognised: number; at: number } | null;
  /** The containers the host itself listed. */
  host: { containers: number; at: number; ok: boolean } | null;
  /** Null when either side is unknown or out of date. */
  agree: boolean | null;
}

export interface ContactEpisode {
  lostAt: number;
  restoredAt: number | null;
  offlineMs: number | null;
  cause: "wake" | "network" | "worker_restart" | "engine_restart" | "server_restart" | "unknown";
  causeSource: "mac" | "server";
  reconciliation: {
    kept: number;
    ended: number;
    interrupted: number;
    removed: number;
    withdrawn: number;
    cancelled: number;
    left: number;
  } | null;
}

export type HoldKind = "image" | "architecture" | "permission" | "too_many_failures";
/** The host is held for an update of its worker: drained before the switch, or held while it restarts. Never the operator's doing. */
export interface UpdateHoldView {
  phase: "draining" | "restarting";
  targetVersion: string;
}

export interface Unrecognised {
  containers: Array<{ runnerId: string; containerId: string; command: string }>;
  registrations: Array<{ name: string; settingsUrl: string }>;
}

export interface RevocationView {
  at: number;
  hostName: string;
  withdrawn: number;
  outstanding: Array<{ runnerName: string; githubStatus: string; settingsUrl: string }>;
  /** What to run on the revoked host itself. */
  hostSteps: string[];
}

export type CapacityEventType =
  | "started"
  | "resumed"
  | "drain_requested"
  | "drained"
  | "target_changed"
  | "limit_reported"
  | "limit_lowered_target"
  | "launch_backoff"
  | "launch_recovered"
  | "access_lost"
  | "access_restored"
  | "hold_set"
  | "hold_cleared";

export interface CapacityEvent {
  id: number;
  at: number;
  type: CapacityEventType;
  by: string | null;
  /** Which offering of the host it concerns; null for the host as a whole and for every event written before 0.6.0. */
  offering: string | null;
  detail: Record<string, unknown>;
}

export interface CapacityView {
  status: PoolStatus;
  sentence: string;
  enabled: boolean;
  /** Distinguishes Start from Resume. */
  everEnabled: boolean;
  target: number;
  effective: number;
  /**
   * How many runners of this kind what is served asks for here in all, by the maximum of each repository or
   * organization, when that is fewer than `effective` (issue #323): the pool is full at this number and starts
   * nothing for the slots beyond it. Absent when it asks for as many as the pool may hold.
   */
  asked?: number;
  localMax: number;
  /**
   * Wanted runners that are not started for now because runners of the host's other kinds, which are finishing,
   * still hold slots of its one maximum: how many runners wait, and how many slots are so held. Absent when none.
   */
  heldBack?: { runners: number; slots: number };
  occupied: number;
  actual: { starting: number; idle: number; busy: number };
  /** What a drain has not yet had confirmed. */
  waitingFor: string[];
  hold: {
    reason: string;
    nextAttemptAt?: number;
    /** Set for a hold that needs a person or a change; `Retry now` applies to these. */
    kind?: HoldKind;
    code?: string;
    detail?: string | null;
    since?: number;
    action?: string;
    link?: string;
    /** Set when this is the hold for an update of the host's worker: a kind of its own, with nothing for the operator to retry. */
    update?: UpdateHoldView;
  } | null;
  desired: { enabled: boolean; target: number; changedAt: number; changedBy: string };
  confirmed: {
    containers: number | null;
    runners: Array<{ id: string; container: "running" | "absent" }>;
    engine: boolean | null;
    maxRunners: number | null;
    at: number | null;
  };
  agreement: Agreement;
  drainRequestedAt: number | null;
  drainedConfirmedAt: number | null;
  recentChanges: CapacityEvent[];
}

/** One thing a host reported it can provide, and what the operator wants of it. */
export interface OfferingView {
  /** `<os>/<arch>/<method>`. */
  offering: string;
  os: string;
  arch: string;
  method: string;
  /** The labels its runners carry: empty when this release cannot start any. */
  labels: string[];
  /** This release can verify and launch it. An offering that is not known is shown and never started. */
  known: boolean;
  /** Since when the host no longer reports it; null while it does. */
  withdrawnAt: number | null;
  /** A maximum of this offering's own, as the host reported it. */
  offeringMax: number | null;
  /** `implied`: the host's worker is older than 0.6.0 and reports no offerings. */
  source: "reported" | "implied";
  /** null for an offering this release does not know. */
  capacity: CapacityView | null;
  /**
   * For an engine offering only (013): what the host measured of a machine of the job's own, and what holds it.
   * Absent for a container offering, which is what tells the two apart.
   */
  engine?: EngineView;
  /**
   * A kind whose runner is a virtual machine of another system made for one job (005, macOS guests): what holds
   * it, in the same shape as an engine kind's hold, and what the host measured of it as a few plain lines —
   * no path and no name of the owner's.
   */
  guest?: { hold: EngineView["hold"]; lines: string[] };
  /**
   * Only on a host with more than one kind this release can start: what the server keeps for this kind alone.
   * Absent on a host with one kind, where the host's `lastCheck` and `counts` are that kind's.
   */
  own?: {
    /** The latest check of this kind, in the shape of the host's `lastCheck`; null when it has had none. */
    check: HostView["lastCheck"];
    /** The three counts for this kind's runners alone. `github.unrecognised` is always 0: what is unrecognised belongs to no kind. */
    counts: CountsView;
    /** The host's latest list could not ask this kind's method: what is said of its runners is not confirmed. */
    cannotAsk: boolean;
  };
}

/** One extra label of a host, with the other hosts that carry it. */
export interface SharedLabelView {
  label: string;
  /** The other hosts, not revoked, that have this extra label; empty when only this host has it. */
  others: Array<{ hostId: string; name: string }>;
  /** The architectures, as measured, of every offering that carries the label on this host and the others. */
  architectures: string[];
  /** More than one architecture: GitHub gives a job that names only this label to an idle runner of either. */
  mixedArchitectures: boolean;
}

/** One update of a host's worker asked for in the dashboard (009 increment B). */
export interface HostUpdateView {
  id: string;
  fromVersion: string;
  targetVersion: string;
  /** Who asked. */
  requestedBy: string;
  requestedAt: number;
  state: Exclude<UpdateState, "queued" | "skipped">;
  /** What the worker last said it was doing, where it said. */
  phase: UpdatePhase | null;
  /** When the state last changed. */
  since: number;
  code: string | null;
  /** The sentence for how it ended, where it did not end well. */
  message: string | null;
  /** What to look at on the machine: for a host that did not come back. */
  advice: string | null;
  /** Asked to drain the host for it: once it is staged and it is this host's turn, nothing new starts and idle runners are withdrawn. */
  hold: boolean;
  /** Started in the dashboard, or by the host's own `update --drain`. */
  origin: "dashboard" | "host";
  /** The host is drained for this update now, and since when: not the operator's Drain, which is untouched. */
  draining: { since: number } | null;
  /** Staged, and waiting for another host's update to be over before this host is drained: never two at once. */
  turn: { hostId: string; name: string; restoring: boolean } | null;
  /** It ended, the host is released, and it is waited for until it has a runner again (the next host is not drained before). */
  restoring: boolean;
  /** The host went out of contact while its update waited: since when, and when the update is cancelled if it stays away. */
  contactLost: { since: number; cancelAt: number } | null;
  /**
   * Why it is not being switched although it is this host's turn and the host is in contact: what is waited for, in
   * the server's words (jobs, what the host cannot list, a worker that is not ready). Null when nothing stands in the way.
   */
  notYet: string | null;
  /** It has to fetch and verify the version once more (its worker started again, or had nothing prepared): the drain is kept meanwhile. */
  again: boolean;
  /** The phrase for the home page's "needs a look", only where a person is needed: it failed, it has waited long, contact was lost. */
  look: string | null;
  /** Runners of this host that have not ended: what the update waits for. */
  runners: number;
  /** Those of them that have a job. */
  waitingFor: Array<{ runnerName: string; jobUrl: string | null }>;
  /** By when the new worker is expected back; null unless it was told to switch. */
  returnBy: number | null;
  canCancel: boolean;
  canHold: boolean;
  canDismiss: boolean;
  /** An operator may say not to wait for this host's runners before the next host is drained. */
  canGoOn: boolean;
  /** Part of an update of all hosts. */
  runId: string | null;
}

export interface WorkerView {
  version: string;
  match: boolean;
  supported: boolean;
  /** The worker's version against the server's. `unknown`: it is not MAJOR.MINOR.PATCH. */
  relation: "behind" | "same" | "ahead" | "unknown";
  /** Whether this host can be updated from here, and if not, why and the one line to run on the machine. */
  selfUpdate: { able: true } | { able: false; reason: CannotUpdate; message: string; byHand: string | null };
  /** How the worker says it is installed; null when it does not say (older than 0.8.0). */
  install: { layout: "managed" | "manual"; service: "managed" | "manual" | "none" } | null;
  update: HostUpdateView | null;
}

/** An update of every host that is behind, one at a time (009 increment B). */
export interface UpdateRunView {
  id: string;
  targetVersion: string;
  state: "running" | "done" | "stopped" | "cancelled";
  requestedBy: string;
  requestedAt: number;
  finishedAt: number | null;
  /**
   * The host the run is at now: never null while the run is running. `restoring`: its update has ended and it is
   * waited for until it has a runner again (`canGoOn`: an operator may end that wait). `waitsFor`: what the run
   * waits for there, in the server's words.
   */
  current: { hostId: string; name: string; restoring: boolean; waitsFor: string; canGoOn: boolean } | null;
  done: Array<{ hostId: string; name: string }>;
  pending: Array<{ hostId: string; name: string }>;
  skipped: Array<{ hostId: string; name: string; reason: string; message: string }>;
  /** The host whose update stopped the run, and why. */
  stoppedBy: { hostId: string; name: string; message: string } | null;
}

/** What "update all" would do, before it is asked for. */
export interface UpdatePlan {
  targetVersion: string;
  order: Array<{ hostId: string; name: string; fromVersion: string; busy: number }>;
  skipped: Array<{ hostId: string; name: string; reason: string; message: string; byHand: string | null }>;
}

export interface HostView {
  id: string;
  /** The operator's name for the host. A handle: nothing is concluded from it. */
  name: string;
  /** The host's own label, carried by every runner on it. */
  deploymentLabel: string;
  /** Labels its runners carry besides, as the operator listed them. Other hosts may carry the same ones. */
  extraLabels: string[];
  /**
   * Those of its labels, its own or an extra one, that Running Man now assigns to every runner of a
   * kind (`self-hosted`, `linux`, `ARM64`, …). The form refuses such a label today; one chosen before
   * 0.6.0 was carried over by the upgrade as it was, and is shown with a warning, never renamed.
   */
  reservedLabels: string[];
  /** For each extra label: who else carries it, and whether a job naming it alone can land on more than one architecture. */
  sharedLabels: SharedLabelView[];
  /** How it registered. */
  kind: "paired" | "built_in";
  /** The host's own operating system as its worker measured it; null when its worker is too old to say (it was macOS). */
  os: "darwin" | "linux" | null;
  /** The most runners the host allows in all, and where that is set. */
  maximum: { value: number; setOn: "host" | "dashboard"; known: boolean };
  offerings: OfferingView[];
  counts: CountsView;
  /** What happened to this host, and what on it is not ours. */
  recovery: { contactEpisodes: ContactEpisode[]; unrecognised: Unrecognised };
  /** Its worker, against this server. */
  worker: WorkerView;
  /** The machine's own name, as its worker reported it. */
  displayName: string;
  model: string;
  chip: string;
  osVersion: string;
  hwArch: string;
  workerVersion: string;
  pairedAt: number;
  lastSeenAt: number | null;
  inContact: boolean;
  /** 1 until the host reports otherwise. */
  maxRunners: number;
  maxRunnersKnown: boolean;
  /** Measured: by the latest passing runner verification, else at pairing. */
  architecture: { value: string; source: "runner_verification" | "pairing"; verifiedAt: number; runnerId?: string };
  engine: { available: boolean | null; observed: string | null; reason: string | null; reportedAt: number | null };
  /**
   * What each runner on this host is given and whether it is hardened, as the host last reported it.
   * Set on the host only. null when its worker has not said (one before 0.5.1 never does).
   */
  perRunner: RunnerLimits | null;
  /**
   * What every kind of runner on this host reserves together, with what the machine has, as the host last
   * reported it. null when its worker has not said (one before the release that added it never does).
   */
  reserved: Reserved | null;
  reconcile: { state: "required" | "in_progress" | "waiting_for_github" | "complete"; reason: string | null; since: number | null };
  /** The latest preflight of this host. */
  lastCheck: {
    pass: boolean;
    imageRef: string;
    imageId: string | null;
    /**
     * The user that image is configured to run as, read from the image by the host's worker. Empty:
     * the image names none (root). null: not reported (a worker before 0.6.1 never does).
     */
    imageUser: string | null;
    at: number;
    reasons: string[];
    /** It predates the last time the host came back. */
    stale: boolean;
  } | null;
  /**
   * Whether runners on this host can reach each other over the network, as last measured there.
   * null when never reported. Shown as a warning; it limits nothing.
   */
  isolation: (Isolation & { at: number }) | null;
}

export interface Snapshot {
  operator: string;
  github: {
    appCreated: boolean;
    connected: boolean;
    owner: string | null;
    /** null until a repository is selected and has been checked. */
    accessOk: boolean | null;
    missing: string[];
    /** Installations of the App as last listed, and whether any accepted one has a permission awaiting approval. */
    installations: { count: number; approvalPending: boolean };
  };
  /** The cloud switch in brief; the full view is `GET /api/cloud`. No secret. */
  cloud: CloudSummary;
  /** The availability heartbeat: its setting and what it last did. Off unless an operator turned it on. */
  heartbeat: HeartbeatView;
  repo: { id: number; fullName: string } | null;
  /** `defaultDeploymentLabel` is only what is offered for the first host; each host has its own label. */
  /** `defaultRunnerImage`: what `runnerImage` is while the operator has named none (this release's runner image). */
  settings: { runnerImage: string; defaultRunnerImage: string; defaultDeploymentLabel: string };
  /** Every host that is not revoked, in the order they were paired. Empty: nothing has registered. */
  hosts: HostView[];
  /** Totals only. Nothing is decided from them. */
  pool: { hosts: number; hostCeiling: number; runners: { wanted: number; idle: number; busy: number } };
  /** Every runner occupying a slot, of every host. */
  runners: RunnerView[];
  recentRunners: RunnerView[];
  /** What is served and where runners are registered for it (0.7.0). One entry while only the connected repository is served. */
  targets: TargetView[];
  /** Repositories that stopped being served by themselves in the last week. */
  notServed: NotServedView[];
  versions: { server: string };
  /** The update of all hosts that is running, or the last one until another begins; null when there was none. */
  updateRun: UpdateRunView | null;
  lastRevocation: RevocationView | null;
  /** Runner scale sets (011). Absent unless `SCALE_SETS` is on. Experimental: not validated live. */
  scaleSets?: ScaleSetView[];
  /**
   * The whole landscape (014 increment A): every account and repository that sends jobs to the pool, the totals
   * the home page states, and what needs a look. Derived from the same hosts, runners and targets as the fields
   * above, so the header and the lists cannot disagree. Absent from a server before this release.
   */
  landscape?: LandscapeView;
}

export type TargetModeView = "registration" | "beside" | "scale_set";

/** One scale set as the dashboard lists it: one dense line. */
export interface ScaleSetView {
  id: string;
  targetId: string;
  account: string;
  /** The kind of runner: an offering key. */
  kind: string;
  /** The one word a workflow writes after `runs-on`. The same in every organization. */
  runsOn: string;
  /** How its organization is served. */
  mode: TargetModeView;
  state: "removing" | "not_listening" | "held" | "unreachable" | "taking_over" | "connecting" | "no_host" | "paused" | "listening";
  sentence: string;
  /**
   * With `no_host`, the cause where it is one that ends by itself or by one action: `updating` (the host that offers
   * the kind is drained for an update of its worker, or restarting on it) or `held` (the kind is held on its host).
   * Null otherwise, and with every other state.
   */
  noHostBecause: "updating" | "held" | null;
  action: string | null;
  holdCode: string | null;
  /** Always true in this release: built against a stand-in, not validated live. */
  experimental: true;
  session: { since: number | null; lostAt: number | null; lastMessageAt: number | null; failures: number; lastError: string | null };
  /** GitHub's own counts, and when they were read. null: never told. */
  totals: { assigned: number; running: number; at: number } | null;
  /**
   * From the job records, and from the runners Running Man started: assigned and not running yet, and running.
   * `runningUnconfirmed`: those of the running whose runner the host reports busy while GitHub's message that the
   * job started has not come yet (REPORTED 2027-01-01: it came about 40 seconds later).
   */
  jobs: {
    waiting: number;
    running: number;
    runningUnconfirmed: number;
    oldestWaitingAt: number | null;
    takenBack: number;
    waitingBecause: string | null;
    /**
     * Jobs that have been assigned for longer than the server's setting (60 seconds unless changed) with no runner
     * started for them by Running Man: not a normal state. A job whose runner is starting or busy is not one. `since`: the longest of them, by the server's clock. `lastOffer`: those of them on
     * their third assignment or later, which by the run reported on 2026-12-30 GitHub does not take back again.
     * `line`: the sentence to show; null while nothing waits that long.
     */
    noRunner: { count: number; since: number | null; lastOffer: number; line: string | null };
  };
  capacity: { reported: number | null; offered: number };
  /**
   * What it is to the free slots of its kind now, where several organizations' scale sets share them (slice B2).
   * `state`: `on_offer` (GitHub has been told of a free slot for it), `waiting_turn` (a slot is free and is another
   * organization's for now), `owed` (a job is assigned to it and has no runner), `no_free_slot`, `account_max`;
   * null while it is not being served. `sharedWith`: how many other organizations share the slots. `line`: the
   * words to show. `givingWay`: its assigned job is waiting through another organization's turn (`SCALE_SET_YIELD=in_turn`).
   */
  offer: { state: "on_offer" | "waiting_turn" | "owed" | "no_free_slot" | "account_max" | null; sharedWith: number; line: string | null; givingWay: boolean };
  /**
   * How the free slots of its kind are shared among organizations (`SCALE_SET_OFFER`). `all`, the default: every
   * organization is told of them at once, so on a full pool two can each be given a job for one slot. `note`: what
   * that means in a sentence, shown where other organizations share the places; with `one_at_a_time`, that it is the
   * stricter option and has known gaps. Null where there is nothing to say.
   */
  sharing: { rule: "all" | "one_at_a_time" | "turns" | "all_then_turns"; note: string | null };
  /**
   * Jobs GitHub has given to this scale set that have no runner because no place of their kind is free: they are
   * started first when one frees, the longest waiting first across organizations. `waiting`: how many, from
   * GitHub's totals and the runners that live, so it is known again after a restart. `since`: since when.
   * `takenBack`: how often GitHub took a job back that waited here with no runner started for it and has not run
   * yet. Of a job that has not been given again it lapses: with the next job of the scale set that starts, after a
   * day, or when the operator marks it as seen (`canAcknowledge`: there is something to mark). `line` and
   * `takenBackLine`: the sentences to show, null with nothing to say.
   */
  place: { waiting: number; since: number | null; line: string | null; takenBack: number; takenBackLine: string | null; canAcknowledge: boolean };
  /** Being removed for longer than ten minutes: since when, and what holds it. Null otherwise. */
  removal: { since: number; line: string } | null;
  /** The account the maximum is set on (its App installation), the maximum (1 to 64, null: none) and its live runners of every kind and way. */
  accountLimit: { id: number; max: number | null; live: number };
  runners: { starting: number; idle: number; busy: number };
  canRecreate: boolean;
  canClear: boolean;
}


/** One repository that is served, as the home page lists it. */
export interface LandscapeRepository {
  id: number;
  fullName: string;
  /**
   * Jobs that ask for self-hosted runners and have no runner yet: the count the Availability card and
   * `GET /api/cloud` give for the repository. Null while the repository is not being looked at: what was last
   * seen says nothing about now.
   */
  waiting: number | null;
  oldestWaitingSince: number | null;
  /** Jobs running on own runners now, by the runner that has each. */
  running: Array<{ runnerId: string; runnerName: string; hostId: string; hostName: string; since: number; url: string | null }>;
  /**
   * Jobs that ended on own runners in the last 25 hours and their minutes (each job rounded up as savings are), by the
   * quarter of an hour they ended in, oldest first. The page sums those since its own midnight: "served today".
   */
  servedLately: Array<{ at: number; jobs: number; minutes: number }>;
  /** A waiting job asks for labels no host's kind carries: the labels, once per distinct set. */
  noHostOffers: string[][];
  /** Figures before this time are not complete; null when never looked at. */
  completeSince: number | null;
  behind: boolean;
  /** Why its jobs are not being looked at; null while they are. */
  notLookedAt: NotLookedAt | null;
  /** Since when it is not being looked at, where a time is kept for it; absent otherwise. */
  notLookedAtSince?: number;
  /**
   * While its account's installation is suspended or does not answer: what was waiting when it was last looked at,
   * and when that was. Never the count of now. Absent when there is no such look, or it is older than what is kept.
   */
  lastSeen?: { waiting: number; at: number };
}

/** Where runners are registered for an account: its runner group, or one repository. As `targets[]`, by the same id. */
export interface LandscapeTarget {
  id: string;
  group: { name: string } | null;
  runners: { idle: number; busy: number; starting: number };
  /** The hosts that hold a runner for it now. */
  hosts: Array<{ id: string; name: string }>;
  repositories: LandscapeRepository[];
}

/** An account with served repositories, and how they reach the pool. */
export interface LandscapeSender {
  account: string;
  accountType: "User" | "Organization" | null;
  via: "runner_group" | "each_repository";
  /** Why an organization is not served from a group; null otherwise. */
  fallback: "group_refused" | "permission_missing" | null;
  app: { ref: string; slug: string; installedOn: string | null };
  targets: LandscapeTarget[];
}

export interface AttentionEntry {
  kind: "host" | "account" | "repository" | "job" | "budget" | "switch" | "revocation" | "scale_set";
  /** A host id, a target id, "<owner>/<name>", a scale set's id, or "cloud". */
  ref: string;
  /** What to show: the host's name, the account, the repository. */
  name: string;
  /** One phrase. */
  line: string;
  /**
   * Said, and not something that needs a look (#302): the strip keeps the line, without its warning tone and
   * without counting it. Only on a repository's waiting jobs, while each of them waits behind a slot that its own
   * scale set holds with a running job (`waitsBehindOwnSlot`). Absent otherwise.
   */
  quiet?: true;
}

export interface LandscapeView {
  /** The server's clock when this was built: ages on the page are counted from it, not from the browser's clock. */
  at: number;
  /** What the header says. `runners` is every runner occupying a slot; `other` those of them that have ended and are not yet confirmed gone. */
  /**
   * `waiting` is the sum of the repositories' own: jobs that wait for own runners (`ask` is `own` or `no_host`), never one that
   * names a cloud runner. `waitingAtLeast`: it is a lower bound, as Activity's newest count is (`ActivityView.waitingAtLeast`).
   */
  totals: { hosts: number; runners: number; busy: number; idle: number; starting: number; other: number; wanted: number; repositories: number; accounts: number; waiting: number; waitingAtLeast?: boolean };
  /** Everything that needs a look, most pressing first. */
  attention: AttentionEntry[];
  /** Every account that has a served repository, in the stable order of its first target. */
  senders: LandscapeSender[];
  /** Accounts whose App installation was accepted here and that have nothing served. */
  nothingServed: Array<{ account: string; app: string }>;
  /**
   * The one repository the cloud switch and its variable, the heartbeat and GitHub's billing figures still act
   * on, until each is made to cover every repository (014 increments C, D, E). Null when none is connected.
   */
  actsOn: string | null;
}

export interface RunnerEventView {
  id: number;
  at: number;
  type: string;
  detail: Record<string, unknown>;
}

export interface RunnerRecord {
  runner: RunnerView;
  verification: { facts: Facts; verdict: { pass: boolean; checks: CheckResult[]; reasons: Reason[] } } | null;
  githubRunnerId: number | null;
  events: RunnerEventView[];
}

/** The setup command for a new host (009): one line per kind of machine, or why there is none. */
export type SetupOffer =
  | { available: false; unavailableReason: string; version: string }
  | {
      available: true;
      version: string;
      /** Where the line fetches the script from: the project's release of this server's version. */
      scriptUrl: string;
      /** What the line checks the script against before running it. */
      scriptSha256: string;
      /** What the script checks the release's `SHA256SUMS` against. */
      sumsSha256: string;
      /** The whole command, with the pairing token. */
      oneLine: { linux: string; macos: string };
      /** The same command without the token: the worker asks for it on the machine, without showing it. */
      askOnMachine: { linux: string; macos: string };
    };

export interface PairingOffer {
  /** By hand, for a worker that is already on the machine: the token is typed at its prompt or piped in, never an argument. */
  command: string;
  setup: SetupOffer;
  token: string;
  expiresAt: number;
  /** The name the host will have; null when it takes its machine's own name as it pairs. */
  name: string | null;
  /** The label the host's runners will carry, unless another host takes it first. */
  deploymentLabel: string;
  /** The extra labels its runners will carry from the first one on; none unless they were asked for. */
  extraLabels: string[];
}


// ── Several repositories (0.7.0) ────────────────────────────────────────────

/** A target as the dashboard lists it: one compact row. */
export interface TargetView {
  id: string;
  kind: "organization" | "repository";
  /** Whose it is: the organization, or the owner in the repository's full name. */
  account: string;
  accountType: "User" | "Organization" | null;
  /**
   * Set for a repository whose owner is not the account its App installation is on (0.8.1): that
   * account, and one short line saying so. Null everywhere else.
   */
  through: { account: string; line: string } | null;
  appRef: string;
  /** It holds the primary repository: the one the cloud switch, the budgets and the heartbeat act on. */
  primary: boolean;
  repositories: Array<{ id: number; fullName: string; primary: boolean }>;
  /** The runner group Running Man created, for an organization. */
  group: { id: number; name: string } | null;
  /** Why an organization's repository is served on its own rather than from a group. */
  fallback: "group_refused" | "permission_missing" | null;
  /**
   * Set where this repository, with the organization's other repositories served on their own, can be moved
   * into the organization's runner group (0.8.2): whether that can be asked for now, which repositories would
   * move, and the group they would join when it exists already. Null where it does not apply.
   */
  groupMove?: { state: GroupMoveState; repositories: string[]; group: string | null } | null;
  /** For a row that serves nothing any more: the repository it served, and whether that one is in the organization's group now. */
  was?: { repository: string; movedToGroup: boolean } | null;
  state: TargetState;
  label: string;
  /** One short line when something needs saying; the rest is behind More. */
  line: string | null;
  detail: string | null;
  attention: boolean;
  /** The operator can put its runner group back. */
  restorable: boolean;
  paused: boolean;
  /** Per host offering. */
  min: number;
  max: number | null;
  runners: { idle: number; busy: number; starting: number };
  /** Jobs of its repositories waiting for a self-hosted runner. */
  waiting: number;
  /** GitHub's last word on its installation's request allowance. */
  rate: { remaining: number | null; limit: number | null; resetAt: number | null } | null;
  /** Registrations for it are spaced out until then, after refusals. */
  delayedUntil: number | null;
  /** How it is served (011). Absent unless `SCALE_SETS` is on. */
  mode?: TargetModeView;
}

/** A repository Running Man stopped serving by itself, and why. */
export interface NotServedView {
  repoId: number;
  fullName: string;
  reason: "became_public" | "out_of_reach";
  at: number;
}
