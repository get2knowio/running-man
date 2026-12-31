/** The runner state machine (data-model.md). All transitions are guarded updates. */
import type { Database, SQLQueryBindings } from "bun:sqlite";
import type { InterruptionCause, RetireReason, RunnerState, StartCause } from "../../shared/snapshot";
import type { Offering } from "../../shared/offerings";
import type { Verdict, Facts } from "../../shared/verification";
import { appendRunnerEvent, type RunnerEventType } from "./events";

export type { RunnerState };

export const ACTIVE_STATES: readonly RunnerState[] = ["requested", "verifying", "starting", "waiting", "busy"];
export const isTerminal = (state: RunnerState) => state === "finished" || state === "failed";

export const LAUNCH_TTL_MS = 2 * 60 * 1000;

/** How long a runner's launch ticket was good for, in words: two minutes, or its offering's own. */
export function ticketText(runner: Pick<Runner, "launchExpiresAt" | "createdAt">): string {
  const minutes = Math.max(1, Math.round((runner.launchExpiresAt - runner.createdAt) / 60_000));
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export interface Verification {
  facts: Facts;
  verdict: Verdict;
}

export interface Runner {
  id: string;
  name: string;
  hostId: string;
  repoId: number;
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
  state: RunnerState;
  stateReason: string | null;
  contactLost: boolean;
  launchId: string;
  launchIssuedAt: number;
  launchExpiresAt: number;
  launchClaimedAt: number | null;
  verification: Verification | null;
  githubRunnerId: number | null;
  jobRunId: number | null;
  jobId: number | null;
  jobUrl: string | null;
  jobConclusion: string | null;
  stopRequestedAt: number | null;
  stopRequestedBy: string | null;
  containerRemoved: boolean | null;
  registrationRetired: boolean | null;
  createdAt: number;
  createdBy: string;
  updatedAt: number;
  endedAt: number | null;
  startCause: StartCause;
  stateChangedAt: number;
  retireRequestedAt: number | null;
  retireReason: RetireReason | null;
  cleanupRequestedAt: number | null;
  processExitCode: number | null;
  /** A job this runner had taken did not get to conclude normally. */
  jobInterruptedAt: number | null;
  interruptionCause: InterruptionCause | null;
  /** The runner was lost and no job could be matched. */
  jobMayBeInterrupted: boolean;
  adoptedAt: number | null;
  /** The latest inventory that listed its container. */
  lastConfirmedAt: number | null;
  /** The target it was registered for; null only for history from before 0.7.0. */
  targetId: string | null;
  /** The repository of the job it ran, once known. For a runner of an organization this is the only repository it has. */
  jobRepoId: number | null;
  jobRepoFullName: string | null;
  /**
   * The scale set it was started for (011); null for a runner registered the earlier way. The mark by which the
   * allocation of standing runners, the REST removal of a registration and demand leave the row alone.
   */
  scaleSetId: string | null;
  /** From the job's start message, for a scale set's runner: the workflow file and the job's name as GitHub shows it. */
  jobWorkflow: string | null;
  jobName: string | null;
}

/** Property name -> column, for the fields that change after creation. */
const PATCHABLE = {
  imageId: "image_id",
  imageDigest: "image_digest",
  state: "state",
  stateReason: "state_reason",
  contactLost: "contact_lost",
  launchClaimedAt: "launch_claimed_at",
  verification: "verification",
  githubRunnerId: "github_runner_id",
  jobRunId: "job_run_id",
  jobId: "job_id",
  jobUrl: "job_url",
  jobConclusion: "job_conclusion",
  stopRequestedAt: "stop_requested_at",
  stopRequestedBy: "stop_requested_by",
  containerRemoved: "container_removed",
  registrationRetired: "registration_retired",
  endedAt: "ended_at",
  stateChangedAt: "state_changed_at",
  retireRequestedAt: "retire_requested_at",
  retireReason: "retire_reason",
  cleanupRequestedAt: "cleanup_requested_at",
  processExitCode: "process_exit_code",
  jobInterruptedAt: "job_interrupted_at",
  interruptionCause: "interruption_cause",
  jobMayBeInterrupted: "job_may_be_interrupted",
  adoptedAt: "adopted_at",
  lastConfirmedAt: "last_confirmed_at",
  jobRepoId: "job_repo_id",
  jobRepoFullName: "job_repo_full_name",
  jobWorkflow: "job_workflow",
  jobName: "job_name",
} as const;

export type RunnerPatch = Partial<Pick<Runner, keyof typeof PATCHABLE>>;

function toColumnValue(value: unknown): SQLQueryBindings {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return (value ?? null) as SQLQueryBindings;
}

const flag = (value: number | null) => (value === null ? null : value === 1);

function toRunner(row: any): Runner {
  return {
    id: row.id,
    name: row.name,
    hostId: row.host_id,
    repoId: row.repo_id,
    repoFullName: row.repo_full_name,
    labels: JSON.parse(row.labels),
    offering: row.offering,
    runnerOs: row.runner_os,
    runnerArch: row.runner_arch,
    executionMethod: row.execution_method,
    imageRef: row.image_ref,
    imageId: row.image_id,
    imageDigest: row.image_digest,
    state: row.state,
    stateReason: row.state_reason,
    contactLost: row.contact_lost === 1,
    launchId: row.launch_id,
    launchIssuedAt: row.launch_issued_at,
    launchExpiresAt: row.launch_expires_at,
    launchClaimedAt: row.launch_claimed_at,
    verification: row.verification ? JSON.parse(row.verification) : null,
    githubRunnerId: row.github_runner_id,
    jobRunId: row.job_run_id,
    jobId: row.job_id,
    jobUrl: row.job_url,
    jobConclusion: row.job_conclusion,
    stopRequestedAt: row.stop_requested_at,
    stopRequestedBy: row.stop_requested_by,
    containerRemoved: flag(row.container_removed),
    registrationRetired: flag(row.registration_retired),
    createdAt: row.created_at,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    startCause: row.start_cause,
    stateChangedAt: row.state_changed_at ?? row.updated_at,
    retireRequestedAt: row.retire_requested_at,
    retireReason: row.retire_reason,
    cleanupRequestedAt: row.cleanup_requested_at,
    processExitCode: row.process_exit_code,
    jobInterruptedAt: row.job_interrupted_at,
    interruptionCause: row.interruption_cause,
    jobMayBeInterrupted: row.job_may_be_interrupted === 1,
    adoptedAt: row.adopted_at,
    lastConfirmedAt: row.last_confirmed_at,
    targetId: row.target_id ?? null,
    jobRepoId: row.job_repo_id ?? null,
    jobRepoFullName: row.job_repo_full_name ?? null,
    scaleSetId: row.scale_set_id ?? null,
    jobWorkflow: row.job_workflow ?? null,
    jobName: row.job_name ?? null,
  };
}

export interface NewRunner {
  id: string;
  name: string;
  hostId: string;
  /** The repository it is registered for; `0` and `''` for a runner of an organization's group, which has none. */
  repoId: number;
  repoFullName: string;
  targetId?: string | null;
  /** Set for a runner started for a scale set. */
  scaleSetId?: string | null;
  labels: string[];
  /** The offering it is started for; its three parts are stored with it, from the measurement and never as literals. */
  offering: Offering & { key: string; launchTtlMs?: number };
  imageRef: string;
  launchId: string;
  createdBy: string;
  startCause: StartCause;
}

/** Inserts a `requested` runner with its launch ticket. */
export function createRunner(db: Database, runner: NewRunner, now: number): Runner {
  db.transaction(() => {
    db.run(
      `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
        image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at,
        start_cause, state_changed_at, offering, target_id, scale_set_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        runner.id,
        runner.name,
        runner.hostId,
        runner.repoId,
        runner.repoFullName,
        JSON.stringify(runner.labels),
        runner.offering.os,
        runner.offering.arch,
        runner.offering.method,
        runner.imageRef,
        runner.launchId,
        now,
        now + (runner.offering.launchTtlMs ?? LAUNCH_TTL_MS),
        now,
        runner.createdBy,
        now,
        runner.startCause,
        now,
        runner.offering.key,
        runner.targetId ?? null,
        runner.scaleSetId ?? null,
      ]
    );
    appendRunnerEvent(db, runner.id, "requested", now, { by: runner.createdBy });
  })();
  return getRunner(db, runner.id)!;
}

export const listAllRunners = (db: Database): Runner[] =>
  db.query("SELECT * FROM runners ORDER BY created_at, rowid").all().map(toRunner);

export function getRunner(db: Database, id: string): Runner | null {
  const row = db.query("SELECT * FROM runners WHERE id = ?").get(id);
  return row ? toRunner(row) : null;
}

/** Non-terminal runners, oldest first; of one host, or of all. */
export function listActiveRunners(db: Database, hostId?: string): Runner[] {
  return db
    .query(
      `SELECT * FROM runners WHERE state NOT IN ('finished','failed') AND (?1 IS NULL OR host_id = ?1) ORDER BY created_at, rowid`
    )
    .all(hostId ?? null)
    .map(toRunner);
}

/** Runners occupying a slot: non-terminal, or ended with the container not confirmed removed. Of one host, or of one of its offerings. */
export function listSlotRunners(db: Database, hostId: string, offering?: string): Runner[] {
  return db
    .query(
      `SELECT * FROM runners WHERE host_id = ?1 AND (?2 IS NULL OR offering = ?2)
         AND (state NOT IN ('finished','failed') OR container_removed IS NOT 1)
       ORDER BY created_at, rowid`
    )
    .all(hostId, offering ?? null)
    .map(toRunner);
}

/** How many slots each offering of a host holds: the count of `listSlotRunners`, by offering. */
export function countSlotRunners(db: Database, hostId: string): Map<string, number> {
  const rows = db
    .query(
      `SELECT offering, COUNT(*) AS n FROM runners WHERE host_id = ?1
         AND (state NOT IN ('finished','failed') OR container_removed IS NOT 1) GROUP BY offering`
    )
    .all(hostId) as Array<{ offering: string; n: number }>;
  return new Map(rows.map((row) => [row.offering, row.n]));
}

export function listHostRunners(db: Database, hostId: string, offering?: string): Runner[] {
  return db
    .query("SELECT * FROM runners WHERE host_id = ?1 AND (?2 IS NULL OR offering = ?2) ORDER BY created_at, rowid")
    .all(hostId, offering ?? null)
    .map(toRunner);
}

export function listEndedSince(db: Database, since: number): Runner[] {
  return db
    .query("SELECT * FROM runners WHERE state IN ('finished','failed') AND ended_at > ? ORDER BY ended_at, rowid")
    .all(since)
    .map(toRunner);
}

export function listEndedRunners(db: Database, limit = 20): Runner[] {
  return db
    .query("SELECT * FROM runners WHERE state IN ('finished','failed') ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(limit)
    .map(toRunner);
}

export function updateRunner(db: Database, id: string, patch: RunnerPatch, now: number, from?: readonly RunnerState[]): boolean {
  const entries = Object.entries(patch) as Array<[keyof typeof PATCHABLE, unknown]>;
  const assignments = [...entries.map(([key]) => `${PATCHABLE[key]} = ?`), "updated_at = ?"];
  const guard = from ? ` AND state IN (${from.map(() => "?").join(",")})` : "";
  return (
    db.run(`UPDATE runners SET ${assignments.join(", ")} WHERE id = ?${guard}`, [
      ...entries.map(([, value]) => toColumnValue(value)),
      now,
      id,
      ...(from ?? []),
    ]).changes === 1
  );
}

/**
 * Moves a runner to `to` only if it is currently in one of `from`, recording the
 * event in the same transaction. Returns false (and records nothing) otherwise.
 */
export function transition(
  db: Database,
  id: string,
  from: readonly RunnerState[],
  to: RunnerState,
  now: number,
  options: { patch?: RunnerPatch; event?: RunnerEventType; detail?: Record<string, unknown> } = {}
): boolean {
  return db.transaction(() => {
    const patch: RunnerPatch = {
      ...options.patch,
      state: to,
      stateChangedAt: now,
      ...(isTerminal(to) ? { endedAt: now, contactLost: false } : {}),
    };
    if (!updateRunner(db, id, patch, now, from)) return false;
    if (options.event) appendRunnerEvent(db, id, options.event, now, options.detail ?? {});
    return true;
  })();
}

/** Consumes the launch ticket exactly once (atomic compare-and-set). */
export function claimLaunchTicket(db: Database, id: string, launchId: string, now: number): boolean {
  return (
    db.run(
      `UPDATE runners SET launch_claimed_at = ?, updated_at = ?
       WHERE id = ? AND launch_id = ? AND launch_claimed_at IS NULL AND ? < launch_expires_at
         AND state IN ('requested','verifying')`,
      [now, now, id, launchId, now]
    ).changes === 1
  );
}
