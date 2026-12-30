/**
 * Runner scale sets as Running Man records them (specs/011-scale-sets/data-model.md): the scale set of a place
 * and kind, the jobs GitHub gave it, and what happened to it. Nothing here asks GitHub.
 *
 * Never stored: the admin token, the queue's address and token, the registration token, a one-job configuration.
 * `session_id` is an identifier, kept so that a session left open by a crash can be closed.
 */
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { scrubText } from "../../shared/scrub";
import type { ScaleSetStatistics } from "../../shared/scale-set-wire";
import { randomId } from "../secrets";

/** The most scale sets, and so sessions, this release holds. */
export const SCALE_SET_CEILING = 32;

export interface ScaleSetWritten {
  name: string;
  runnerGroupId: number;
  labels: string[];
}

export interface ScaleSet {
  id: string;
  targetId: string;
  repoId: number | null;
  /** The kind: an offering key hosts measured. */
  offering: string;
  /** The `runs-on` value. The same in every organization; a scale set is never looked up by its name alone. */
  name: string;
  /** GitHub's id for it, as recorded when Running Man created it: what makes a scale set of this name ours. Null: none was created. */
  githubId: number | null;
  runnerGroupId: number;
  written: ScaleSetWritten;
  sessionId: string | null;
  sessionSince: number | null;
  /** When the last session ended or was lost; null while one is held or none ever was. */
  sessionLostAt: number | null;
  statistics: ScaleSetStatistics | null;
  statisticsAt: number | null;
  lastMessageAt: number | null;
  /** When GitHub last answered a poll of this scale set, with or without a message: how long nobody listened is counted from here after a crash. */
  lastHeardAt: number | null;
  capacityReported: number | null;
  capacityReportedAt: number | null;
  offeredSince: number | null;
  lastStartedAt: number | null;
  /** Since when GitHub counts more jobs for it than it has runners; null while it is owed none. */
  owedSince: number | null;
  holdCode: string | null;
  holdDetail: string | null;
  holdSince: number | null;
  lastErrorCode: string | null;
  failures: number;
  nextAttemptAt: number | null;
  createdAt: number;
  createdBy: string;
  removeRequestedAt: number | null;
  removedAt: number | null;
}

const toScaleSet = (row: any): ScaleSet => ({
  id: row.id,
  targetId: row.target_id,
  repoId: row.repo_id,
  offering: row.offering,
  name: row.name,
  githubId: row.github_id,
  runnerGroupId: row.runner_group_id,
  written: JSON.parse(row.written),
  sessionId: row.session_id,
  sessionSince: row.session_since,
  sessionLostAt: row.session_lost_at,
  statistics: row.statistics ? JSON.parse(row.statistics) : null,
  statisticsAt: row.statistics_at,
  lastMessageAt: row.last_message_at,
  lastHeardAt: row.last_heard_at,
  capacityReported: row.capacity_reported,
  capacityReportedAt: row.capacity_reported_at,
  offeredSince: row.offered_since,
  lastStartedAt: row.last_started_at,
  owedSince: row.owed_since,
  holdCode: row.hold_code,
  holdDetail: row.hold_detail,
  holdSince: row.hold_since,
  lastErrorCode: row.last_error_code,
  failures: row.failures,
  nextAttemptAt: row.next_attempt_at,
  createdAt: row.created_at,
  createdBy: row.created_by,
  removeRequestedAt: row.remove_requested_at,
  removedAt: row.removed_at,
});

export function insertScaleSet(
  db: Database,
  set: { targetId: string; offering: string; name: string; githubId: number | null; runnerGroupId: number; written: ScaleSetWritten; createdBy: string },
  now: number
): ScaleSet {
  const id = randomId("ss");
  db.run(
    `INSERT INTO scale_sets (id, target_id, offering, name, github_id, runner_group_id, written, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, set.targetId, set.offering, set.name, set.githubId, set.runnerGroupId, JSON.stringify(set.written), now, set.createdBy]
  );
  return getScaleSet(db, id)!;
}

export function getScaleSet(db: Database, id: string): ScaleSet | null {
  const row = db.query("SELECT * FROM scale_sets WHERE id = ?").get(id);
  return row ? toScaleSet(row) : null;
}

/** Scale sets not removed, oldest first. */
export const listScaleSets = (db: Database): ScaleSet[] => db.query("SELECT * FROM scale_sets WHERE removed_at IS NULL ORDER BY created_at, id").all().map(toScaleSet);

export const scaleSetsOfTarget = (db: Database, targetId: string): ScaleSet[] =>
  db.query("SELECT * FROM scale_sets WHERE removed_at IS NULL AND target_id = ? ORDER BY created_at, id").all(targetId).map(toScaleSet);

/** Whether any scale set is recorded. One read, asked on every pass. */
export const anyScaleSet = (db: Database): boolean => db.query("SELECT 1 FROM scale_sets WHERE removed_at IS NULL LIMIT 1").get() !== null;

const COLUMNS = {
  githubId: "github_id",
  runnerGroupId: "runner_group_id",
  written: "written",
  sessionId: "session_id",
  sessionSince: "session_since",
  sessionLostAt: "session_lost_at",
  statistics: "statistics",
  statisticsAt: "statistics_at",
  lastMessageAt: "last_message_at",
  lastHeardAt: "last_heard_at",
  capacityReported: "capacity_reported",
  capacityReportedAt: "capacity_reported_at",
  offeredSince: "offered_since",
  lastStartedAt: "last_started_at",
  owedSince: "owed_since",
  holdCode: "hold_code",
  holdDetail: "hold_detail",
  holdSince: "hold_since",
  lastErrorCode: "last_error_code",
  failures: "failures",
  nextAttemptAt: "next_attempt_at",
  removeRequestedAt: "remove_requested_at",
  removedAt: "removed_at",
} as const;

export type ScaleSetPatch = Partial<Pick<ScaleSet, keyof typeof COLUMNS>>;

export function updateScaleSet(db: Database, id: string, patch: ScaleSetPatch): void {
  const entries = Object.entries(patch) as Array<[keyof typeof COLUMNS, unknown]>;
  if (!entries.length) return;
  const values = entries.map(([, value]) => (typeof value === "object" && value !== null ? JSON.stringify(value) : (value ?? null)) as SQLQueryBindings);
  db.run(`UPDATE scale_sets SET ${entries.map(([key]) => `${COLUMNS[key]} = ?`).join(", ")} WHERE id = ?`, [...values, id]);
}

// ── Events ────────────────────────────────────────────────────────────────────

export interface ScaleSetEvent {
  id: number;
  scaleSetId: string;
  at: number;
  type: string;
  by: string | null;
  detail: Record<string, unknown>;
}

/** What happened to a scale set. Free text in the detail is scrubbed: no token is ever written here. */
export function appendScaleSetEvent(db: Database, scaleSetId: string, type: string, at: number, by: string | null = null, detail: Record<string, unknown> = {}): void {
  db.run("INSERT INTO scale_set_events (scale_set_id, at, type, by, detail) VALUES (?, ?, ?, ?, ?)", [scaleSetId, at, type, by, scrubText(JSON.stringify(detail)).slice(0, 2048)]);
}

export const listScaleSetEvents = (db: Database, scaleSetId: string, limit = 50): ScaleSetEvent[] =>
  db
    .query<any, [string, number]>("SELECT * FROM scale_set_events WHERE scale_set_id = ? ORDER BY id DESC LIMIT ?")
    .all(scaleSetId, limit)
    .map((row) => ({ id: row.id, scaleSetId: row.scale_set_id, at: row.at, type: row.type, by: row.by, detail: JSON.parse(row.detail) }));

// ── Jobs ──────────────────────────────────────────────────────────────────────

/** `announced`: told of and not yet taken (the announced way only). `outside`: of a repository the place does not serve. */
export type ScaleSetJobState = "announced" | "assigned" | "running" | "completed" | "taken_back" | "gone" | "outside";

export interface ScaleSetJob {
  scaleSetId: string;
  /** The job id its messages carry: 36 characters, not the REST job id. */
  messageJobId: string;
  /** As received, as digits. 0 for a job that was assigned directly. Identifies nothing; used only to take an announced job. */
  requestId: string | null;
  arrived: "assigned" | "announced";
  state: ScaleSetJobState;
  repoId: number | null;
  repoFullName: string | null;
  runId: string | null;
  workflowRef: string | null;
  displayName: string | null;
  eventName: string | null;
  queuedAt: number | null;
  assignedAt: number | null;
  runnerAssignedAt: number | null;
  finishedAt: number | null;
  result: string | null;
  takeBacks: number;
  runnerId: string | null;
  githubRunnerId: number | null;
  githubRunnerName: string | null;
  restJobId: number | null;
  restJobUrl: string | null;
  minutes: number | null;
  period: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
}

const toJob = (row: any): ScaleSetJob => ({
  scaleSetId: row.scale_set_id,
  messageJobId: row.message_job_id,
  requestId: row.request_id,
  arrived: row.arrived,
  state: row.state,
  repoId: row.repo_id,
  repoFullName: row.repo_full_name,
  runId: row.run_id,
  workflowRef: row.workflow_ref,
  displayName: row.display_name,
  eventName: row.event_name,
  queuedAt: row.queued_at,
  assignedAt: row.assigned_at,
  runnerAssignedAt: row.runner_assigned_at,
  finishedAt: row.finished_at,
  result: row.result,
  takeBacks: row.take_backs,
  runnerId: row.runner_id,
  githubRunnerId: row.github_runner_id,
  githubRunnerName: row.github_runner_name,
  restJobId: row.rest_job_id,
  restJobUrl: row.rest_job_url,
  minutes: row.minutes,
  period: row.period,
  firstSeenAt: row.first_seen_at,
  lastSeenAt: row.last_seen_at,
});

export function getScaleSetJob(db: Database, scaleSetId: string, messageJobId: string): ScaleSetJob | null {
  const row = db.query("SELECT * FROM scale_set_jobs WHERE scale_set_id = ? AND message_job_id = ?").get(scaleSetId, messageJobId);
  return row ? toJob(row) : null;
}

export const listScaleSetJobs = (db: Database, scaleSetId: string, state?: ScaleSetJobState): ScaleSetJob[] =>
  db
    .query("SELECT * FROM scale_set_jobs WHERE scale_set_id = ?1 AND (?2 IS NULL OR state = ?2) ORDER BY first_seen_at, message_job_id")
    .all(scaleSetId, state ?? null)
    .map(toJob);

/** What one job message says of a job, as far as the record keeps it. Times are null where the message gave none. */
export interface JobFacts {
  messageJobId: string;
  requestId: string;
  repoId: number | null;
  repoFullName: string;
  runId: string;
  workflowRef: string;
  displayName: string;
  eventName: string;
  queuedAt: number | null;
  assignedAt: number | null;
  runnerAssignedAt: number | null;
  finishedAt: number | null;
}

/**
 * The transitions a job may make (data-model.md "State machines: Job"). Anything else is refused: the row is
 * left as it was. A message that comes twice asks for a transition from a state to itself, which changes nothing.
 */
const ALLOWED: Record<ScaleSetJobState, readonly ScaleSetJobState[]> = {
  announced: ["assigned", "taken_back", "completed", "gone", "running"],
  assigned: ["running", "completed", "taken_back", "gone"],
  running: ["completed"],
  taken_back: ["assigned", "gone", "running"],
  completed: [],
  gone: [],
  outside: [],
};

export const mayMove = (from: ScaleSetJobState, to: ScaleSetJobState): boolean => ALLOWED[from].includes(to);

export type JobChange = "created" | "changed" | "unchanged" | "refused";

const insertJob = (db: Database, scaleSetId: string, facts: JobFacts, arrived: "assigned" | "announced", state: ScaleSetJobState, now: number): void => {
  db.run(
    `INSERT INTO scale_set_jobs (scale_set_id, message_job_id, request_id, arrived, state, repo_id, repo_full_name, run_id, workflow_ref, display_name, event_name,
       queued_at, assigned_at, runner_assigned_at, finished_at, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [scaleSetId, facts.messageJobId, facts.requestId, arrived, state, facts.repoId, facts.repoFullName, facts.runId, facts.workflowRef, facts.displayName, facts.eventName,
      facts.queuedAt, facts.assignedAt, facts.runnerAssignedAt, facts.finishedAt, now, now]
  );
};

const setJob = (db: Database, scaleSetId: string, messageJobId: string, assignments: string, values: SQLQueryBindings[], now: number): void => {
  db.run(`UPDATE scale_set_jobs SET ${assignments}, last_seen_at = ? WHERE scale_set_id = ? AND message_job_id = ?`, [...values, now, scaleSetId, messageJobId]);
};

/** A job of a repository the place does not serve. Recorded once, and never anything else afterwards. */
export function recordOutside(db: Database, scaleSetId: string, facts: JobFacts, arrived: "assigned" | "announced", now: number): JobChange {
  const existing = getScaleSetJob(db, scaleSetId, facts.messageJobId);
  if (existing) return existing.state === "outside" ? "unchanged" : "refused";
  insertJob(db, scaleSetId, facts, arrived, "outside", now);
  return "created";
}

/** `JobAvailable`: told of, to be taken. A job already known is left as it is. */
export function recordAnnounced(db: Database, scaleSetId: string, facts: JobFacts, now: number): JobChange {
  const existing = getScaleSetJob(db, scaleSetId, facts.messageJobId);
  if (!existing) {
    insertJob(db, scaleSetId, facts, "announced", "announced", now);
    return "created";
  }
  // Announced again after an assignment was taken back: it is to be taken again, and counts as waiting until it is.
  if (existing.state === "taken_back" || existing.state === "announced") {
    if (existing.requestId !== facts.requestId) setJob(db, scaleSetId, facts.messageJobId, "request_id = ?", [facts.requestId], now);
    return "unchanged";
  }
  return existing.state === "outside" ? "refused" : "unchanged";
}

/**
 * `JobAssigned`. A row that was taken back becomes assigned again and counts one more take-back, but only when
 * this assignment is later than the one the row holds: the same message twice counts nothing.
 */
export function recordAssigned(db: Database, scaleSetId: string, facts: JobFacts, now: number): JobChange {
  const existing = getScaleSetJob(db, scaleSetId, facts.messageJobId);
  if (!existing) {
    insertJob(db, scaleSetId, facts, "assigned", "assigned", now);
    return "created";
  }
  if (existing.state === "assigned") return "unchanged";
  if (!mayMove(existing.state, "assigned")) return "refused";
  const again = existing.state === "taken_back";
  // The time GitHub gave is what tells a new assignment from an old message; without one, the message is taken at its word.
  if (again && facts.assignedAt !== null && existing.assignedAt !== null && facts.assignedAt <= existing.assignedAt) return "unchanged";
  setJob(
    db,
    scaleSetId,
    facts.messageJobId,
    "state = 'assigned', assigned_at = ?, finished_at = NULL, result = NULL, take_backs = take_backs + ?",
    [facts.assignedAt ?? existing.assignedAt, again ? 1 : 0],
    now
  );
  return "changed";
}

/** `JobStarted`: which runner got the job. Creates the row when the job's assignment was never seen (a session lost in between). */
export function recordStarted(
  db: Database,
  scaleSetId: string,
  facts: JobFacts,
  runner: { runnerId: string | null; githubRunnerId: number; githubRunnerName: string },
  now: number
): JobChange {
  const existing = getScaleSetJob(db, scaleSetId, facts.messageJobId);
  if (!existing) insertJob(db, scaleSetId, facts, "assigned", "assigned", now);
  else if (existing.state === "running") return "unchanged";
  else if (!mayMove(existing.state, "running")) return "refused";
  setJob(
    db,
    scaleSetId,
    facts.messageJobId,
    "state = 'running', runner_assigned_at = ?, runner_id = ?, github_runner_id = ?, github_runner_name = ?, finished_at = NULL, result = NULL",
    [facts.runnerAssignedAt ?? now, runner.runnerId, runner.githubRunnerId, runner.githubRunnerName],
    now
  );
  return existing ? "changed" : "created";
}

/** Billing counts a started minute as a whole one. */
const minutesOf = (from: number | null, to: number | null): number | null => (from === null || to === null || to < from ? null : Math.max(1, Math.ceil((to - from) / 60_000)));
const periodOf = (at: number): string => new Date(at).toISOString().slice(0, 7);

/**
 * `JobCompleted`. With the result `canceled` and no runner named, the assignment was taken back by GitHub or the
 * job was cancelled by its user: the two cannot be told apart at this moment, and the row says `taken_back`.
 */
export function recordCompleted(db: Database, scaleSetId: string, facts: JobFacts, result: string, ranOnRunner: boolean, now: number): JobChange {
  const existing = getScaleSetJob(db, scaleSetId, facts.messageJobId);
  const to: ScaleSetJobState = result === "canceled" && !ranOnRunner && existing?.state !== "running" ? "taken_back" : "completed";
  if (!existing) {
    insertJob(db, scaleSetId, facts, "assigned", to, now);
  } else if (existing.state === to) return "unchanged";
  else if (!mayMove(existing.state, to)) return "refused";
  const finishedAt = facts.finishedAt ?? now;
  const started = facts.runnerAssignedAt ?? existing?.runnerAssignedAt ?? null;
  const minutes = to === "completed" ? minutesOf(started, finishedAt) : null;
  setJob(db, scaleSetId, facts.messageJobId, "state = ?, finished_at = ?, result = ?, minutes = ?, period = ?", [to, finishedAt, result, minutes, to === "completed" ? periodOf(finishedAt) : null], now);
  return existing ? "changed" : "created";
}

/** The existing correlation found the job's REST record by the runner's name: the join to `job_observations`. */
export function setRestJob(db: Database, runnerId: string, restJobId: number, restJobUrl: string | null): void {
  db.run("UPDATE scale_set_jobs SET rest_job_id = ?1, rest_job_url = ?2 WHERE runner_id = ?3 AND (rest_job_id IS NOT ?1 OR rest_job_url IS NOT ?2)", [restJobId, restJobUrl, runnerId]);
}

/** Closes rows that wait for nothing any more, the longest unheard-of first and at most `limit`. Returns how many. */
export function closeAsGone(db: Database, scaleSetId: string, states: readonly ScaleSetJobState[], seenBefore: number, now: number, limit = -1): number {
  return db.run(
    `UPDATE scale_set_jobs SET state = 'gone', last_seen_at = ?1 WHERE scale_set_id = ?2 AND message_job_id IN (
       SELECT message_job_id FROM scale_set_jobs WHERE scale_set_id = ?2 AND state IN (${states.map((state) => `'${state}'`).join(",")}) AND last_seen_at < ?3
       ORDER BY last_seen_at, message_job_id LIMIT ?4)`,
    [now, scaleSetId, seenBefore, limit]
  ).changes;
}

export interface JobCounts {
  /** Assigned with no runner yet. */
  waiting: number;
  running: number;
  oldestWaitingAt: number | null;
  /** Take-backs over the jobs now waiting or taken back. */
  takenBack: number;
  outside: number;
}

export function jobCounts(db: Database, scaleSetId: string): JobCounts {
  const row = db
    .query<{ waiting: number | null; running: number | null; oldest: number | null; taken: number | null; outside: number | null }, [string]>(
      `SELECT SUM(state = 'assigned') AS waiting, SUM(state = 'running') AS running,
              MIN(CASE WHEN state = 'assigned' THEN COALESCE(assigned_at, first_seen_at) END) AS oldest,
              SUM(CASE WHEN state IN ('assigned','taken_back','announced') THEN take_backs ELSE 0 END) AS taken,
              SUM(state = 'outside') AS outside
       FROM scale_set_jobs WHERE scale_set_id = ?`
    )
    .get(scaleSetId)!;
  return { waiting: row.waiting ?? 0, running: row.running ?? 0, oldestWaitingAt: row.oldest, takenBack: row.taken ?? 0, outside: row.outside ?? 0 };
}

// ── Runners of a scale set ────────────────────────────────────────────────────

/** How many runner rows of the set have not ended: what "live" means wherever starts and capacity are decided. */
export const liveRunners = (db: Database, scaleSetId: string): number =>
  db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed')").get(scaleSetId)!.n;

/** Those of them that are registered or about to be: claimed and not ended. */
export const registeredRunners = (db: Database, scaleSetId: string): number =>
  db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state IN ('starting','waiting','busy')").get(scaleSetId)!.n;
