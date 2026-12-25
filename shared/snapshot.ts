/** The dashboard snapshot (data-model.md). Types only; contains no secrets. */
import type { CheckResult, Facts, Reason } from "./verification";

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
}

export type RunnerDisplay = "starting" | "idle" | "busy" | "draining" | "offline" | "failed" | "finished";
export type StartCause = "operator" | "fill" | "replacement";
export type RetireReason = "capacity_reduced" | "drain" | "local_limit" | "repository_untrusted" | "repository_renamed";
export type RunnerOutcome = "finished_after_job" | "retired" | "stopped" | "failed";
export type JobResult =
  | { known: false }
  | { known: true; runId: number; jobId: number | null; url: string | null; conclusion: string | null };

export type PoolStatus = "offline" | "draining" | "drained" | "stopped" | "needs_action" | "failing" | "busy" | "starting" | "idle";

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
  | "access_restored";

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
  hold: { reason: string; nextAttemptAt?: number } | null;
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
  };
  repo: { id: number; fullName: string } | null;
  settings: { deploymentLabel: string; runnerImage: string };
  host: HostView | null;
  /** null when no Mac is paired. */
  capacity: CapacityView | null;
  /** Every runner occupying a slot. */
  runners: RunnerView[];
  recentRunners: RunnerView[];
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
