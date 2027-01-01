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
  /** Since when it holds the offer of a free slot (several organizations on the same slots); null while it holds none. */
  offeredSince: number | null;
  /** When its last turn at a free slot began. */
  lastOfferedAt: number | null;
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
  lastOfferedAt: row.last_offered_at,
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
  lastOfferedAt: "last_offered_at",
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
  /**
   * The job id its first messages carried: 36 characters, not the REST job id. The row's key, and NOT the job's
   * identity: GitHub gives a job a new id each time it assigns it again (REPORTED 2026-12-30). A job is the same job
   * by its repository, its run and its name.
   */
  messageJobId: string;
  /** The id the messages of its latest assignment carry. A message under an earlier one is an old message come again. */
  currentJobId: string;
  /** When this server recorded the latest assignment, by its own clock: what "assigned for N seconds with no runner" counts from. */
  assignmentSeenAt: number | null;
  /** When it was written down that this assignment had waited too long for a runner; null until then, and again after a new assignment. */
  noRunnerNoticedAt: number | null;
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
  currentJobId: row.current_job_id ?? row.message_job_id,
  assignmentSeenAt: row.assignment_seen_at,
  noRunnerNoticedAt: row.no_runner_noticed_at,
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

/** The job a message's job id belongs to: by the id itself, or by any later id the job was assigned again under. */
export function getScaleSetJob(db: Database, scaleSetId: string, messageJobId: string): ScaleSetJob | null {
  const row =
    db.query("SELECT * FROM scale_set_jobs WHERE scale_set_id = ? AND message_job_id = ?").get(scaleSetId, messageJobId) ??
    db
      .query("SELECT j.* FROM scale_set_job_ids a JOIN scale_set_jobs j ON j.scale_set_id = a.scale_set_id AND j.message_job_id = a.message_job_id WHERE a.scale_set_id = ? AND a.alias = ?")
      .get(scaleSetId, messageJobId);
  return row ? toJob(row) : null;
}

/** Every id a job's messages have carried, the first first. */
export const jobIdsOf = (db: Database, scaleSetId: string, messageJobId: string): string[] => [
  messageJobId,
  ...db.query<{ alias: string }, [string, string]>("SELECT alias FROM scale_set_job_ids WHERE scale_set_id = ? AND message_job_id = ? ORDER BY seq").all(scaleSetId, messageJobId).map((row) => row.alias),
];

/**
 * A job that was taken back and is the one these facts speak of: the same repository, the same run and the same
 * name. GitHub assigns a job again under a new id (REPORTED 2026-12-30: "each re-assignment had a NEW job id"), so
 * the id cannot say it. Without a run id nothing is joined. Of several (two legs of a matrix that show one name),
 * the one taken back first.
 */
function takenBackTwin(db: Database, scaleSetId: string, facts: JobFacts): ScaleSetJob | null {
  if (!facts.runId || facts.runId === "0") return null;
  const row = db
    .query(
      `SELECT * FROM scale_set_jobs WHERE scale_set_id = ? AND state = 'taken_back' AND run_id = ? AND display_name = ? AND lower(repo_full_name) = lower(?)
       ORDER BY finished_at, first_seen_at, message_job_id LIMIT 1`
    )
    .get(scaleSetId, facts.runId, facts.displayName, facts.repoFullName);
  return row ? toJob(row) : null;
}

/** The job goes on under a new id: the row keeps its key, and the new id leads to it. */
function adopt(db: Database, job: ScaleSetJob, messageJobId: string): void {
  db.run(
    "INSERT OR IGNORE INTO scale_set_job_ids (scale_set_id, alias, message_job_id, seq) VALUES (?1, ?2, ?3, (SELECT COUNT(*) FROM scale_set_job_ids WHERE scale_set_id = ?1 AND message_job_id = ?3))",
    [job.scaleSetId, messageJobId, job.messageJobId]
  );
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
       queued_at, assigned_at, runner_assigned_at, finished_at, first_seen_at, last_seen_at, current_job_id, assignment_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [scaleSetId, facts.messageJobId, facts.requestId, arrived, state, facts.repoId, facts.repoFullName, facts.runId, facts.workflowRef, facts.displayName, facts.eventName,
      facts.queuedAt, facts.assignedAt, facts.runnerAssignedAt, facts.finishedAt, now, now, facts.messageJobId, state === "assigned" ? now : null]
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
    if (existing.requestId !== facts.requestId) setJob(db, scaleSetId, existing.messageJobId, "request_id = ?", [facts.requestId], now);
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
    // An id never seen. The job it names may be one that was taken back: then it is that job, assigned again.
    const twin = takenBackTwin(db, scaleSetId, facts);
    if (!twin) {
      insertJob(db, scaleSetId, facts, "assigned", "assigned", now);
      return "created";
    }
    adopt(db, twin, facts.messageJobId);
    setJob(
      db,
      scaleSetId,
      twin.messageJobId,
      "state = 'assigned', current_job_id = ?, request_id = ?, assigned_at = ?, assignment_seen_at = ?, no_runner_noticed_at = NULL, finished_at = NULL, result = NULL, take_backs = take_backs + 1",
      [facts.messageJobId, facts.requestId, facts.assignedAt ?? twin.assignedAt, now],
      now
    );
    return "changed";
  }
  // Under an id of an earlier assignment: that message has been here before.
  if (facts.messageJobId !== existing.currentJobId) return "unchanged";
  if (existing.state === "assigned") return "unchanged";
  if (!mayMove(existing.state, "assigned")) return "refused";
  const again = existing.state === "taken_back";
  // The time GitHub gave is what tells a new assignment from an old message; without one, the message is taken at its word.
  if (again && facts.assignedAt !== null && existing.assignedAt !== null && facts.assignedAt <= existing.assignedAt) return "unchanged";
  setJob(
    db,
    scaleSetId,
    existing.messageJobId,
    "state = 'assigned', assigned_at = ?, assignment_seen_at = ?, no_runner_noticed_at = NULL, finished_at = NULL, result = NULL, take_backs = take_backs + ?",
    [facts.assignedAt ?? existing.assignedAt, now, again ? 1 : 0],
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
  let existing = getScaleSetJob(db, scaleSetId, facts.messageJobId);
  if (!existing) {
    // Its assignment was never seen (a session lost in between). If it is a job that was taken back, it is that job.
    const twin = takenBackTwin(db, scaleSetId, facts);
    if (twin) {
      adopt(db, twin, facts.messageJobId);
      setJob(db, scaleSetId, twin.messageJobId, "take_backs = take_backs + 1, assigned_at = ?, assignment_seen_at = ?", [facts.assignedAt ?? twin.assignedAt, now], now);
      existing = twin;
    } else insertJob(db, scaleSetId, facts, "assigned", "assigned", now);
  } else if (existing.state === "running") return "unchanged";
  else if (!mayMove(existing.state, "running")) return "refused";
  setJob(
    db,
    scaleSetId,
    existing?.messageJobId ?? facts.messageJobId,
    "state = 'running', current_job_id = ?, runner_assigned_at = ?, runner_id = ?, github_runner_id = ?, github_runner_name = ?, finished_at = NULL, result = NULL",
    [facts.messageJobId, facts.runnerAssignedAt ?? now, runner.runnerId, runner.githubRunnerId, runner.githubRunnerName],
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
  // The end of an earlier assignment, told again after the job was assigned anew: it says nothing about the job now.
  if (existing && !ranOnRunner && facts.messageJobId !== existing.currentJobId) return "unchanged";
  if (!existing) {
    insertJob(db, scaleSetId, facts, "assigned", to, now);
  } else if (existing.state === to) return "unchanged";
  else if (!mayMove(existing.state, to)) return "refused";
  const finishedAt = facts.finishedAt ?? now;
  const started = facts.runnerAssignedAt ?? existing?.runnerAssignedAt ?? null;
  const minutes = to === "completed" ? minutesOf(started, finishedAt) : null;
  setJob(db, scaleSetId, existing?.messageJobId ?? facts.messageJobId, "state = ?, finished_at = ?, result = ?, minutes = ?, period = ?", [to, finishedAt, result, minutes, to === "completed" ? periodOf(finishedAt) : null], now);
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
  /** Since when the job that has waited longest has waited: for one that was taken back and assigned again, since it was first seen. */
  oldestWaitingAt: number | null;
  /** Take-backs over the jobs now waiting or taken back. */
  takenBack: number;
  outside: number;
  /** Since when the job longest assigned with no runner has been so, by this server's clock; null when none waits. */
  longestAssignedSince: number | null;
  /**
   * Waiting jobs on their third assignment or a later one. By the run REPORTED on 2026-12-30 GitHub does not take
   * such a job back again: it stays assigned, and shows as queued at GitHub, until a runner comes or its run is cancelled.
   */
  lastOffer: number;
}

/** The assignment after which, as reported, GitHub does not take a job back again. */
export const LAST_ASSIGNMENT = 3;

export function jobCounts(db: Database, scaleSetId: string): JobCounts {
  const row = db
    .query<{ waiting: number | null; running: number | null; oldest: number | null; taken: number | null; outside: number | null; since: number | null; last: number | null }, [string]>(
      `SELECT SUM(state = 'assigned') AS waiting, SUM(state = 'running') AS running,
              MIN(CASE WHEN state = 'assigned' THEN CASE WHEN take_backs > 0 THEN first_seen_at ELSE COALESCE(assigned_at, first_seen_at) END END) AS oldest,
              SUM(CASE WHEN state IN ('assigned','taken_back','announced') THEN take_backs ELSE 0 END) AS taken,
              SUM(state = 'outside') AS outside,
              MIN(CASE WHEN state = 'assigned' THEN COALESCE(assignment_seen_at, first_seen_at) END) AS since,
              SUM(state = 'assigned' AND take_backs >= ${LAST_ASSIGNMENT - 1}) AS last
       FROM scale_set_jobs WHERE scale_set_id = ?`
    )
    .get(scaleSetId)!;
  return { waiting: row.waiting ?? 0, running: row.running ?? 0, oldestWaitingAt: row.oldest, takenBack: row.taken ?? 0, outside: row.outside ?? 0, longestAssignedSince: row.since, lastOffer: row.last ?? 0 };
}

/**
 * The scale set's runners that a host has started for a job that has not begun, as far as the messages say: the
 * host took the launch (starting, online or busy), the runner has not ended or been told to leave, and no job
 * record names it. What Running Man itself knows of a job between its assignment and GitHub's message that it
 * started — which came about 40 seconds after the runner was busy in the run REPORTED on 2027-01-01 (issue #300).
 * A launch no host has taken yet is not one: a host that is told to start and does not is exactly what the
 * finding "no runner started" is for. A runner is started for the scale set and not for a job, so this is a count.
 *
 * `idleSince`: a runner that has been online with no job since before then is not counted. GitHub hands a waiting
 * job to an idle runner within seconds; one that has stood longer while a job stays assigned is not getting it
 * (not measured: whether GitHub gives a job on its third assignment to a runner that comes late).
 */
export const runnersForWaitingJobs = (db: Database, scaleSetId: string, idleSince = -Infinity): number =>
  db
    .query<{ n: number }, [string, number]>(
      `SELECT COUNT(*) AS n FROM runners r WHERE r.scale_set_id = ?1 AND r.state IN ('starting','waiting','busy') AND r.retire_requested_at IS NULL AND r.stop_requested_at IS NULL
         AND (r.state <> 'waiting' OR r.state_changed_at > ?2)
         AND NOT EXISTS (SELECT 1 FROM scale_set_jobs j WHERE j.scale_set_id = ?1 AND j.runner_id = r.id)`
    )
    .get(scaleSetId, Number.isFinite(idleSince) ? idleSince : -1)!.n;

/** Those of them the host reports as running a job: a job is running that no message has named yet. */
export const busyUnconfirmed = (db: Database, scaleSetId: string): number =>
  db
    .query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM runners r WHERE r.scale_set_id = ?1 AND r.state = 'busy'
         AND NOT EXISTS (SELECT 1 FROM scale_set_jobs j WHERE j.scale_set_id = ?1 AND j.runner_id = r.id)`
    )
    .get(scaleSetId)!.n;

/**
 * The jobs that are assigned and that no runner has been started for, the longest assigned first. The runners that
 * were started are taken to be for the jobs that came first, which is the order they were started in; so of the
 * assigned jobs, as many as there are such runners are left out, from the oldest.
 */
export function assignedWithoutRunner(db: Database, scaleSetId: string, idleSince = -Infinity): ScaleSetJob[] {
  const assigned = db
    .query("SELECT * FROM scale_set_jobs WHERE scale_set_id = ? AND state = 'assigned' ORDER BY COALESCE(assignment_seen_at, first_seen_at), first_seen_at, message_job_id")
    .all(scaleSetId)
    .map(toJob);
  return assigned.length === 0 ? assigned : assigned.slice(runnersForWaitingJobs(db, scaleSetId, idleSince));
}

/** Jobs assigned since before `before` with no runner started, that have not been written down as such yet. Marks them, and returns them. */
export function noticeNoRunner(db: Database, scaleSetId: string, before: number, now: number): ScaleSetJob[] {
  const rows = assignedWithoutRunner(db, scaleSetId, before).filter((job) => job.noRunnerNoticedAt === null && (job.assignmentSeenAt ?? job.firstSeenAt) <= before);
  for (const job of rows) db.run("UPDATE scale_set_jobs SET no_runner_noticed_at = ? WHERE scale_set_id = ? AND message_job_id = ?", [now, scaleSetId, job.messageJobId]);
  return rows;
}

/** How many of the scale set's jobs were taken back at or after `since` and have not been assigned again. */
export const takenBackSince = (db: Database, scaleSetId: string, since: number): number =>
  db.query<{ n: number }, [string, number]>("SELECT COUNT(*) AS n FROM scale_set_jobs WHERE scale_set_id = ? AND state = 'taken_back' AND last_seen_at >= ?").get(scaleSetId, since)!.n;

// ── Runners of a scale set ────────────────────────────────────────────────────

/** How many runner rows of the set have not ended: what "live" means wherever starts and capacity are decided. */
export const liveRunners = (db: Database, scaleSetId: string): number =>
  db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed')").get(scaleSetId)!.n;

/** Those of them that are registered or about to be: claimed and not ended. */
export const registeredRunners = (db: Database, scaleSetId: string): number =>
  db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state IN ('starting','waiting','busy')").get(scaleSetId)!.n;

// ── An account's maximum (decision 11): the most live runners it may have, whichever way they were started ──

export const ACCOUNT_MAX_LIMIT = 64;

/** The account's maximum of live runners over all hosts and kinds; null: none. */
export const accountMaximum = (db: Database, installationId: number): number | null =>
  db.query<{ max_runners: number | null }, [number]>("SELECT max_runners FROM github_installations WHERE id = ?").get(installationId)?.max_runners ?? null;

/** False when no such installation was accepted. */
export function setAccountMaximum(db: Database, installationId: number, max: number | null): boolean {
  return db.run("UPDATE github_installations SET max_runners = ? WHERE id = ?", [max, installationId]).changes > 0;
}

/** The account's runners that have not ended, standing ones and scale-set ones alike. */
export const accountLiveRunners = (db: Database, installationId: number): number =>
  db
    .query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM runners r JOIN targets t ON t.id = r.target_id WHERE t.installation_id = ? AND r.state NOT IN ('finished','failed')")
    .get(installationId)!.n;

/** When a job of the scale set was last taken back and has not been given again: it waits at GitHub, unseen. */
export const lastTakenBackAt = (db: Database, scaleSetId: string): number | null =>
  db.query<{ at: number | null }, [string]>("SELECT MAX(last_seen_at) AS at FROM scale_set_jobs WHERE scale_set_id = ? AND state = 'taken_back'").get(scaleSetId)?.at ?? null;

// ── "Waited for a slot; GitHub took it back" (issue #299) ─────────────────────

/** For how long a take-back of a job that has not come again is shown. Also GitHub's own limit for a waiting job. */
export const TAKE_BACK_SHOWN_MS = 24 * 60 * 60_000;

/** How many of the latest `taken_back` events are read for it: far more than a day of them. */
const TAKE_BACK_EVENTS_READ = 500;

export interface TakeBackMark {
  /** Take-backs to show: those of jobs that wait now, and those of jobs that were taken back and have not come again. */
  count: number;
  /** How many of them the operator can acknowledge: those of jobs that are not waiting here now. */
  lapsing: number;
}

/**
 * How often GitHub took back a job that waited here for a slot, as far as it is still worth a look.
 *
 * Always counted: the take-backs of a job that is assigned (or announced) now. It waits, or is about to run.
 *
 * A job that was taken back and has not been given again is counted only while all of this holds:
 *  - no runner had been started for it when GitHub ended the assignment. `JobCompleted` with `canceled` and no
 *    runner is what GitHub sends for a take-back and for a run its user cancelled alike; with a runner already
 *    started the job was not waiting for a slot, whichever it was (the `taken_back` event says which, `waited`);
 *  - no job of the scale set has started since: the next job that is assigned and starts ends it;
 *  - it is less than `TAKE_BACK_SHOWN_MS` old;
 *  - the operator has not acknowledged it since (the event `take_backs_acknowledged`).
 * The job's record stays as it is either way, so a job that does come again is still known as the same job.
 */
export function takeBackMark(db: Database, scaleSetId: string, now: number): TakeBackMark {
  const waiting =
    db.query<{ n: number | null }, [string]>("SELECT SUM(take_backs) AS n FROM scale_set_jobs WHERE scale_set_id = ? AND state IN ('assigned','announced')").get(scaleSetId)!.n ?? 0;
  const rows = db
    .query<{ message_job_id: string; take_backs: number; finished_at: number | null; last_seen_at: number }, [string, number]>(
      "SELECT message_job_id, take_backs, finished_at, last_seen_at FROM scale_set_jobs WHERE scale_set_id = ? AND state = 'taken_back' AND last_seen_at > ?"
    )
    .all(scaleSetId, now - TAKE_BACK_SHOWN_MS);
  if (rows.length === 0) return { count: waiting, lapsing: 0 };
  const startedAt =
    db.query<{ at: number | null }, [string]>("SELECT MAX(runner_assigned_at) AS at FROM scale_set_jobs WHERE scale_set_id = ? AND state IN ('running','completed') AND github_runner_name IS NOT NULL").get(scaleSetId)!.at ?? -Infinity;
  const acknowledgedAt =
    db.query<{ at: number | null }, [string]>("SELECT MAX(at) AS at FROM scale_set_events WHERE scale_set_id = ? AND type = 'take_backs_acknowledged'").get(scaleSetId)!.at ?? -Infinity;
  // What was written down when each was taken back, the latest first: whether a runner had been started for it.
  const hadRunner = new Set<string>();
  const seen = new Set<string>();
  for (const event of db
    .query<{ detail: string }, [string, number]>("SELECT detail FROM scale_set_events WHERE scale_set_id = ? AND type = 'taken_back' ORDER BY id DESC LIMIT ?")
    .all(scaleSetId, TAKE_BACK_EVENTS_READ)) {
    const detail = JSON.parse(event.detail) as { job?: unknown; waited?: unknown };
    if (typeof detail.job !== "string" || seen.has(detail.job)) continue;
    seen.add(detail.job);
    if (detail.waited === "runner") hadRunner.add(detail.job);
  }
  let lapsing = 0;
  for (const row of rows) {
    if (hadRunner.has(row.message_job_id) || row.last_seen_at <= acknowledgedAt || (row.finished_at ?? row.last_seen_at) < startedAt) continue;
    lapsing += row.take_backs + 1;
  }
  return { count: waiting + lapsing, lapsing };
}

