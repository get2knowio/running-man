/** The dashboard snapshot (data-model.md). Types only; contains no secrets. */
import type { Isolation } from "./isolation";
import type { RunnerLimits } from "./resources";
import type { CheckResult, Facts, Reason } from "./verification";
import type { CloudSummary } from "./cloud-view";
import type { HeartbeatView } from "./heartbeat";

export type RunnerState = "requested" | "verifying" | "starting" | "waiting" | "busy" | "finished" | "failed";

export interface RunnerView {
  id: string;
  name: string;
  state: RunnerState;
  stateReason: string | null;
  contactLost: boolean;
  hostId: string;
  hostName: string;
  repoFullName: string;
  labels: string[];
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
export type StartCause = "operator" | "fill" | "replacement";
export type RetireReason = "capacity_reduced" | "drain" | "local_limit" | "repository_untrusted" | "repository_renamed";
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
  | "failing"
  | "busy"
  | "starting"
  | "idle";

export type Agreement = "confirmed" | "pending" | "unconfirmed";

export interface CountsView {
  /** Runners of this Mac that have not ended. */
  records: { active: number; at: number };
  github: { owned: number; unrecognised: number; at: number } | null;
  mac: { containers: number; at: number; ok: boolean } | null;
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

export interface Unrecognised {
  containers: Array<{ runnerId: string; containerId: string; command: string }>;
  registrations: Array<{ name: string; settingsUrl: string }>;
}

export interface RevocationView {
  at: number;
  hostName: string;
  withdrawn: number;
  outstanding: Array<{ runnerName: string; githubStatus: string; settingsUrl: string }>;
  macSteps: string[];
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
  localMax: number;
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

export interface HostView {
  id: string;
  displayName: string;
  model: string;
  chip: string;
  osVersion: string;
  hwArch: string;
  workerVersion: string;
  pairedAt: number;
  lastSeenAt: number | null;
  inContact: boolean;
  /** 1 until the Mac reports otherwise. */
  maxRunners: number;
  maxRunnersKnown: boolean;
  /** Measured: by the latest passing runner verification, else at pairing. */
  architecture: { value: string; source: "runner_verification" | "pairing"; verifiedAt: number; runnerId?: string };
  engine: { available: boolean | null; observed: string | null; reason: string | null; reportedAt: number | null };
  /**
   * What each runner is given and whether it is hardened, as the Mac last reported it.
   * Set on the Mac only. null when the worker has not said (one before 0.5.1 never does).
   */
  perRunner: RunnerLimits | null;
  reconcile: { state: "required" | "in_progress" | "waiting_for_github" | "complete"; reason: string | null; since: number | null };
  /** The latest preflight of this Mac. */
  lastCheck: {
    pass: boolean;
    imageRef: string;
    imageId: string | null;
    at: number;
    reasons: string[];
    /** It predates the last time the Mac came back. */
    stale: boolean;
  } | null;
  /**
   * Whether runners on this Mac can reach each other over the network, as last measured there.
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
  settings: { deploymentLabel: string; runnerImage: string };
  host: HostView | null;
  /** null when no Mac is paired. */
  capacity: CapacityView | null;
  /** Every runner occupying a slot. */
  runners: RunnerView[];
  recentRunners: RunnerView[];
  versions: { server: string; worker: string | null; match: boolean; workerSupported: boolean };
  counts: CountsView | null;
  /** Newest first, at most twenty. */
  contactEpisodes: ContactEpisode[];
  unrecognised: Unrecognised;
  lastRevocation: RevocationView | null;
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

export interface PairingOffer {
  command: string;
  token: string;
  expiresAt: number;
}
