/** Jobs of every served repository as the observer has seen them (data-model.md `job_observations`). */
import type { Database } from "bun:sqlite";
import { jobMinutes, periodBefore, periodOf, PERIODS_KEPT } from "../../shared/spend";

const MAX_LABELS_KEPT = 20;
/** GitHub cancels a job that waited a day; a queued row not seen for longer than that is dropped. */
export const QUEUED_FORGOTTEN_MS = 26 * 60 * 60_000;

export type JobStatus = "queued" | "in_progress" | "completed";

/** A job as GitHub lists it. */
export interface ListedJob {
  id: number;
  runId: number;
  runAttempt: number;
  workflowName: string | null;
  /** The job's own name, as the listing gives it. Not stored: the observer keeps it in memory while the job is open. */
  name?: string | null;
  htmlUrl: string | null;
  labels: string[];
  status: string;
  conclusion: string | null;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  runnerId: number | null;
  runnerName: string | null;
  runnerGroupName: string | null;
}

export interface JobObservation {
  jobId: number;
  runId: number;
  runAttempt: number;
  repoId: number;
  workflowName: string | null;
  htmlUrl: string | null;
  labels: string[];
  /** `own`, `dst:<id>` or `other`, as classified when first seen. */
  askedFor: string;
  /** Null: the state of the switch when the job was queued is not known. */
  routed: boolean | null;
  status: JobStatus;
  conclusion: string | null;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  runnerId: number | null;
  runnerName: string | null;
  runnerGroupName: string | null;
  /** The record of the runner of ours that ran it; the only way a job counts as run on own runners. */
  ownRunner: string | null;
  /** The host of that runner, written when the runner was matched and never worked out again. */
  ownHostId: string | null;
  minutes: number | null;
  period: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
}

function observationOf(row: any): JobObservation {
  return {
    jobId: row.job_id,
    runId: row.run_id,
    runAttempt: row.run_attempt,
    repoId: row.repo_id,
    workflowName: row.workflow_name,
    htmlUrl: row.html_url,
    labels: JSON.parse(row.labels),
    askedFor: row.asked_for,
    routed: row.routed === null ? null : row.routed === 1,
    status: row.status,
    conclusion: row.conclusion,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    runnerId: row.runner_id,
    runnerName: row.runner_name,
    runnerGroupName: row.runner_group_name,
    ownRunner: row.own_runner,
    ownHostId: row.own_host_id,
    minutes: row.minutes,
    period: row.period,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

/** GitHub's status as one of ours; null for one to leave out (anything else once a runner is assigned). */
export function statusOf(job: Pick<ListedJob, "status" | "runnerId">): JobStatus | null {
  if (job.status === "queued" || job.status === "in_progress" || job.status === "completed") return job.status;
  return job.runnerId === null ? "queued" : null;
}

/**
 * Records a job as seen now. `first` is asked only for a job never seen before:
 * what it asked for and whether the switch routed it are decided once and never re-derived.
 */
export function upsertJob(
  db: Database,
  repoId: number,
  job: ListedJob,
  now: number,
  first: () => { askedFor: string; routed: boolean | null },
  ownRunner: string | null
): void {
  const status = statusOf(job);
  if (!status) return;
  // GitHub stamps a start on a job that was skipped or cancelled before any runner took it: such a job used no minutes.
  const taken = job.runnerId !== null || job.runnerName !== null;
  const ran = job.conclusion !== "skipped" && (taken || job.conclusion !== "cancelled");
  const completed = status === "completed" && ran && job.startedAt !== null && job.completedAt !== null;
  const minutes = completed ? jobMinutes(job.startedAt!, job.completedAt!) : null;
  const period = status === "completed" && job.completedAt !== null ? periodOf(job.completedAt) : null;
  const existing = db.query<{ own_runner: string | null }, [number]>("SELECT own_runner FROM job_observations WHERE job_id = ?").get(job.id);
  if (existing) {
    db.run(
      `UPDATE job_observations SET status = ?, conclusion = ?, started_at = ?, completed_at = ?, runner_id = ?, runner_name = ?,
         runner_group_name = ?, own_runner = ?, own_host_id = COALESCE(own_host_id, (SELECT host_id FROM runners WHERE id = ?)),
         minutes = ?, period = ?, last_seen_at = ? WHERE job_id = ?`,
      [
        status,
        job.conclusion,
        job.startedAt,
        job.completedAt,
        job.runnerId,
        job.runnerName,
        job.runnerGroupName,
        // Once matched to a record of ours, it stays matched; and so does the host that record names.
        existing.own_runner ?? ownRunner,
        existing.own_runner ?? ownRunner,
        minutes,
        period,
        now,
        job.id,
      ]
    );
    return;
  }
  const { askedFor, routed } = first();
  db.run(
    `INSERT INTO job_observations (job_id, run_id, run_attempt, repo_id, workflow_name, html_url, labels, asked_for, routed, status, conclusion,
       created_at, started_at, completed_at, runner_id, runner_name, runner_group_name, own_runner, own_host_id, minutes, period,
       first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT host_id FROM runners WHERE id = ?), ?, ?, ?, ?)`,
    [
      job.id,
      job.runId,
      job.runAttempt,
      repoId,
      job.workflowName,
      job.htmlUrl,
      JSON.stringify(job.labels.slice(0, MAX_LABELS_KEPT)),
      askedFor,
      routed === null ? null : routed ? 1 : 0,
      status,
      job.conclusion,
      job.createdAt,
      job.startedAt,
      job.completedAt,
      job.runnerId,
      job.runnerName,
      job.runnerGroupName,
      ownRunner,
      ownRunner,
      minutes,
      period,
      now,
      now,
    ]
  );
}

export const getJob = (db: Database, jobId: number): JobObservation | null => {
  const row = db.query<any, [number]>("SELECT * FROM job_observations WHERE job_id = ?").get(jobId);
  return row ? observationOf(row) : null;
};

/** Queued with no runner assigned, oldest first. */
export function queuedJobs(db: Database, repoId: number): JobObservation[] {
  return db
    .query<any, [number]>("SELECT * FROM job_observations WHERE repo_id = ? AND status = 'queued' AND runner_id IS NULL ORDER BY created_at, job_id")
    .all(repoId)
    .map(observationOf);
}

/** The repositories that have a job seen queued or running: where a runner that has just turned busy most likely took its job. */
export function reposWithOpenJobs(db: Database): Set<number> {
  return new Set(
    db
      .query<{ repo_id: number }, []>("SELECT DISTINCT repo_id FROM job_observations WHERE status IN ('queued', 'in_progress')")
      .all()
      .map((row) => row.repo_id)
  );
}

/** Runs with a job that has not been seen completed: each needs looking at again. */
export function unfinishedRunIds(db: Database, repoId: number): number[] {
  return db
    .query<{ run_id: number }, [number]>("SELECT DISTINCT run_id FROM job_observations WHERE repo_id = ? AND status != 'completed'")
    .all(repoId)
    .map((row) => row.run_id);
}

/** Whether every job seen of a run attempt is completed (and at least one was seen). */
export function runIsComplete(db: Database, repoId: number, runId: number, runAttempt: number): boolean {
  const row = db
    .query<{ total: number; open: number }, [number, number, number]>(
      `SELECT COUNT(*) AS total, COALESCE(SUM(status != 'completed'), 0) AS open FROM job_observations
       WHERE repo_id = ? AND run_id = ? AND run_attempt = ?`
    )
    .get(repoId, runId, runAttempt)!;
  return row.total > 0 && row.open === 0;
}

export interface MinuteTotals {
  jobs: number;
  minutes: number;
}

/** Completed in the period, by what was asked for. */
export function minutesAskedFor(db: Database, repoId: number, period: string, askedFor: string): MinuteTotals {
  return db
    .query<MinuteTotals, [number, string, string]>(
      `SELECT COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes FROM job_observations
       WHERE repo_id = ? AND period = ? AND asked_for = ? AND status = 'completed' AND minutes IS NOT NULL`
    )
    .get(repoId, period, askedFor)!;
}

/**
 * Completed in the period, by what was asked for, in each repository that has any (014 increment B): one read
 * for however many repositories are served. The caller keeps the repositories it counts.
 */
export function minutesAskedForByRepo(db: Database, period: string, askedFor: string): Map<number, MinuteTotals> {
  const rows = db
    .query<MinuteTotals & { repoId: number }, [string, string]>(
      `SELECT repo_id AS repoId, COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes FROM job_observations
       WHERE period = ? AND asked_for = ? AND status = 'completed' AND minutes IS NOT NULL GROUP BY repo_id`
    )
    .all(period, askedFor);
  return new Map(rows.map(({ repoId, jobs, minutes }) => [repoId, { jobs, minutes }]));
}

/** The same, per workflow: Running Man's own observation, for one repository. */
export function minutesByWorkflow(db: Database, repoId: number, period: string, askedFor: string): Array<MinuteTotals & { name: string }> {
  return db
    .query<MinuteTotals & { name: string }, [number, string, string]>(
      `SELECT COALESCE(workflow_name, '(unnamed)') AS name, COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes FROM job_observations
       WHERE repo_id = ? AND period = ? AND asked_for = ? AND status = 'completed' AND minutes IS NOT NULL
       GROUP BY 1 ORDER BY minutes DESC, name`
    )
    .all(repoId, period, askedFor);
}

/** Completed in the period on a runner this server has a record of. */
export function ownRunnerTotals(db: Database, repoId: number, period: string): MinuteTotals {
  return db
    .query<MinuteTotals, [number, string]>(
      `SELECT COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes FROM job_observations
       WHERE repo_id = ? AND period = ? AND own_runner IS NOT NULL AND status = 'completed' AND minutes IS NOT NULL`
    )
    .get(repoId, period)!;
}

/** A quarter of an hour: every time zone's midnight falls on one, so a page can sum its own day from these. */
export const QUARTER_MS = 15 * 60_000;

/**
 * Jobs ended since a moment on runners this server has a record of, by the quarter of an hour they ended in,
 * oldest first: what a repository was served lately. Quarters with nothing are left out.
 */
export function ownRunnerQuarters(db: Database, repoId: number, since: number): Array<MinuteTotals & { at: number }> {
  return db
    .query<MinuteTotals & { at: number }, [number, number]>(
      `SELECT (completed_at / ${QUARTER_MS}) * ${QUARTER_MS} AS at, COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes FROM job_observations
       WHERE repo_id = ? AND completed_at >= ? AND own_runner IS NOT NULL AND status = 'completed' AND minutes IS NOT NULL
       GROUP BY at ORDER BY at`
    )
    .all(repoId, since);
}

/**
 * The same, for each host: a job belongs to the host whose runner ran it, by the runner's
 * record and never by its labels (FR-040). A host that has since been revoked keeps its jobs.
 */
export function ownRunnerTotalsByHost(db: Database, repoId: number, period: string): Array<MinuteTotals & { hostId: string }> {
  return db
    .query<MinuteTotals & { hostId: string }, [number, string]>(
      `SELECT own_host_id AS hostId, COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes FROM job_observations
       WHERE repo_id = ? AND period = ? AND own_runner IS NOT NULL AND own_host_id IS NOT NULL AND status = 'completed' AND minutes IS NOT NULL
       GROUP BY own_host_id ORDER BY MIN(created_at), own_host_id`
    )
    .all(repoId, period);
}

/**
 * The same over several repositories (014 increment B): a job is counted once, for the host whose runner ran it,
 * whichever repository it belongs to.
 */
export function ownRunnerTotalsByHostIn(db: Database, repoIds: readonly number[], period: string): Array<MinuteTotals & { hostId: string }> {
  const totals = new Map<string, MinuteTotals & { hostId: string; first: number }>();
  for (const repoId of repoIds) {
    const rows = db
      .query<MinuteTotals & { hostId: string; first: number }, [number, string]>(
        `SELECT own_host_id AS hostId, COUNT(*) AS jobs, COALESCE(SUM(minutes), 0) AS minutes, MIN(created_at) AS first FROM job_observations
         WHERE repo_id = ? AND period = ? AND own_runner IS NOT NULL AND own_host_id IS NOT NULL AND status = 'completed' AND minutes IS NOT NULL
         GROUP BY own_host_id`
      )
      .all(repoId, period);
    for (const row of rows) {
      const sum = totals.get(row.hostId);
      if (!sum) totals.set(row.hostId, { ...row });
      else Object.assign(sum, { jobs: sum.jobs + row.jobs, minutes: sum.minutes + row.minutes, first: Math.min(sum.first, row.first) });
    }
  }
  return [...totals.values()].sort((a, b) => a.first - b.first || a.hostId.localeCompare(b.hostId)).map(({ hostId, jobs, minutes }) => ({ hostId, jobs, minutes }));
}

/** Jobs first seen since a moment whose labels the switch did not hand them. Newest first. */
export function notRoutedJobs(db: Database, repoId: number, since: number, limit = 20): JobObservation[] {
  return db
    .query<any, [number, number, number]>(
      "SELECT * FROM job_observations WHERE repo_id = ? AND routed = 0 AND created_at >= ? ORDER BY created_at DESC, job_id DESC LIMIT ?"
    )
    .all(repoId, since, limit)
    .map(observationOf);
}

export function listJobsSince(db: Database, repoId: number, since: number): JobObservation[] {
  return db
    .query<any, [number, number]>("SELECT * FROM job_observations WHERE repo_id = ? AND last_seen_at >= ? ORDER BY created_at, job_id")
    .all(repoId, since)
    .map(observationOf);
}

/** When any job of the repository was last looked at. */
export const lastObservedAt = (db: Database, repoId: number): number | null =>
  db.query<{ at: number | null }, [number]>("SELECT MAX(last_seen_at) AS at FROM job_observations WHERE repo_id = ?").get(repoId)?.at ?? null;

/** The same for each repository that has any job on record: one read. */
export const lastObservedAtByRepo = (db: Database): Map<number, number> =>
  new Map(
    db
      .query<{ repoId: number; at: number }, []>("SELECT repo_id AS repoId, MAX(last_seen_at) AS at FROM job_observations GROUP BY repo_id")
      .all()
      .map((row) => [row.repoId, row.at])
  );

/** Thirteen periods of completed jobs; queued rows not seen for 26 hours are dropped. */
export function pruneJobs(db: Database, now: number): void {
  const oldest = periodBefore(periodOf(now), PERIODS_KEPT - 1);
  db.run("DELETE FROM job_observations WHERE period IS NOT NULL AND period < ?", [oldest]);
  db.run("DELETE FROM job_observations WHERE status != 'completed' AND last_seen_at < ?", [now - QUEUED_FORGOTTEN_MS]);
}

/** The jobs of a run GitHub no longer has that were never seen completed. */
export function forgetUnfinished(db: Database, repoId: number, runId: number): void {
  db.run("DELETE FROM job_observations WHERE repo_id = ? AND run_id = ? AND status != 'completed'", [repoId, runId]);
}

/** Jobs seen lately whose routing could not be told yet: the variable had not been read since they were queued. */
export function unroutedSince(db: Database, repoId: number, firstSeenSince: number, createdUpTo: number): JobObservation[] {
  return db
    .query<any, [number, number, number]>("SELECT * FROM job_observations WHERE repo_id = ? AND routed IS NULL AND first_seen_at >= ? AND created_at <= ?")
    .all(repoId, firstSeenSince, createdUpTo)
    .map(observationOf);
}

/** Says once whether the switch routed a job. Never changes an answer already given. */
export function setRouted(db: Database, jobId: number, routed: boolean): void {
  db.run("UPDATE job_observations SET routed = ? WHERE job_id = ? AND routed IS NULL", [routed ? 1 : 0, jobId]);
}

/** When anything was last written of a repository's jobs: the latest the observer is known to have looked there. Null: nothing is stored. */
export function lastJobSeenAt(db: Database, repoId: number): number | null {
  return db.query<{ at: number | null }, [number]>("SELECT MAX(last_seen_at) AS at FROM job_observations WHERE repo_id = ?").get(repoId)?.at ?? null;
}

/** What the job observer has read of a job, by its id: the workflow it belongs to and its page. Null when no reading has shown it yet. */
export function jobSeen(db: Database, jobId: number): Pick<JobObservation, "workflowName" | "htmlUrl"> | null {
  const row = db.query<any, [number]>("SELECT workflow_name, html_url FROM job_observations WHERE job_id = ?").get(jobId);
  return row ? { workflowName: row.workflow_name ?? null, htmlUrl: row.html_url ?? null } : null;
}
