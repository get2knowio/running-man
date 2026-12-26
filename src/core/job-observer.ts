/**
 * Watches the jobs of the connected repository, within the request budget (research R4).
 * It only looks: nothing here changes a job, a run, a runner or the switch.
 */
import { classifyLabels, wasRouted } from "../../shared/cloud";
import { heldChanges } from "../db/cloud-events";
import { getCloudSettings, listDestinations, writeCloud } from "../db/cloud";
import { forgetUnfinished, runIsComplete, setRouted, unfinishedRunIds, unroutedSince, upsertJob, type ListedJob } from "../db/jobs";
import type { Core } from "./context";
import { connectedRepo, heldLabels, ownLabelsOf } from "./cloud-switch";

export const OBSERVE_EVERY_MS = 60_000;
export const SWEEP_EVERY_MS = 5 * 60_000;
export const RUNS_PER_TICK = 4;
/** Completed runs are looked for this far behind the last sweep, so one that finished meanwhile is not missed. */
const SWEEP_OVERLAP_MS = 10 * 60_000;
/** A sweep that follows the last one by more than this may have missed jobs: figures are complete only from then on. */
export const GAP_MS = 60 * 60_000;
const PAGE = 50;

/** The labels the variable held at a moment, as far as the change record tells. */
export function heldAt(core: Core, at: number): { known: true; held: string[] | null } | { known: false } {
  const changes = heldChanges(core.db);
  const before = changes.filter((change) => change.effectiveAt <= at).at(-1);
  if (before) return { known: true, held: before.held };
  const after = changes[0];
  if (after) {
    return after.heldBefore !== undefined && after.heldBeforeSince !== undefined && after.heldBeforeSince <= at
      ? { known: true, held: after.heldBefore }
      : { known: false };
  }
  const settings = getCloudSettings(core.db);
  if (settings.goodAt === null || settings.stateSince === null || settings.stateSince > at) return { known: false };
  return { known: true, held: heldLabels(settings.goodPresent ? settings.goodValue : null) };
}

/** The record of the runner of ours with this GitHub id in this repository. A name proves nothing. */
function ownRunner(core: Core, repoId: number, githubRunnerId: number | null): string | null {
  if (githubRunnerId === null) return null;
  return (
    core.db
      .query<{ id: string }, [number, number]>("SELECT id FROM runners WHERE github_runner_id = ? AND repo_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(githubRunnerId, repoId)?.id ?? null
  );
}

/** How long after a job is first seen its routing may still be settled by a later reading. */
const SETTLE_WITHIN_MS = 15 * 60_000;

function record(core: Core, repoId: number, jobs: readonly ListedJob[], now: number): void {
  const own = ownLabelsOf(core);
  const destinations = listDestinations(core.db);
  const readAt = getCloudSettings(core.db).goodAt;
  for (const job of jobs) {
    upsertJob(
      core.db,
      repoId,
      job,
      now,
      () => {
        // A change made in GitHub is known only once it has been read: until a reading follows the job, its routing is not told.
        const held = readAt !== null && readAt >= job.createdAt ? heldAt(core, job.createdAt) : { known: false as const };
        return { askedFor: classifyLabels(job.labels, own, destinations), routed: held.known ? wasRouted(job.labels, own, held.held) : null };
      },
      ownRunner(core, repoId, job.runnerId)
    );
  }
}

/** Jobs seen before the reading that covers them: told now, once. */
function settleRouting(core: Core, repoId: number, now: number): void {
  const readAt = getCloudSettings(core.db).goodAt;
  if (readAt === null) return;
  const own = ownLabelsOf(core);
  for (const job of unroutedSince(core.db, repoId, now - SETTLE_WITHIN_MS, readAt)) {
    const held = heldAt(core, job.createdAt);
    if (held.known) setRouted(core.db, job.jobId, wasRouted(job.labels, own, held.held));
  }
}

/** One look, at most once a minute. Makes no request when no repository is connected. */
export async function observeJobs(core: Core): Promise<void> {
  const repo = connectedRepo(core);
  if (!repo) return;
  const runtime = core.cloud;
  const now = core.clock.now();
  if (runtime.observedAt !== null && now - runtime.observedAt < OBSERVE_EVERY_MS) return;
  runtime.observedAt = now;
  let behind = false;
  let seen = false;
  let listed = true;
  let incomplete = false;

  // Runs that are waiting or running, and runs with a job last seen unfinished.
  const open = new Set(unfinishedRunIds(core.db, repo.id));
  for (const status of ["queued", "in_progress"] as const) {
    if (!core.requests.charge("runs")) {
      behind = true;
      continue;
    }
    const runs = await core.github.listRuns(repo.fullName, { status });
    if (!runs.ok) {
      behind = true;
      listed = false;
      continue;
    }
    if (runs.truncated || runs.value.length >= PAGE) behind = true;
    for (const run of runs.value) open.add(run.id);
  }

  // Completed runs, every five minutes: each is taken once.
  const settings = getCloudSettings(core.db);
  if (runtime.sweptAt === null || now - runtime.sweptAt >= SWEEP_EVERY_MS) {
    const from = settings.observerSweptTo ?? now;
    if (!core.requests.charge("sweep")) behind = true;
    else {
      const runs = await core.github.listRuns(repo.fullName, { completedSince: from - SWEEP_OVERLAP_MS });
      if (!runs.ok) behind = true;
      else {
        runtime.sweptAt = now;
        for (const run of runs.value) {
          if (!runIsComplete(core.db, repo.id, run.id, run.runAttempt)) runtime.sweepBacklog.add(run.id);
        }
        // Complete from here when this is the first sweep, when the last one is too long ago, or when GitHub had more than a page.
        const gap = settings.observerSweptTo === null || now - settings.observerSweptTo > GAP_MS || runs.truncated === true || runs.value.length >= PAGE;
        writeCloud(core.db, { observerSweptTo: now, ...(gap || settings.observerCompleteSince === null ? { observerCompleteSince: now } : {}) });
      }
    }
  }

  // Their jobs: the least recently looked at first, a few a tick.
  const due = [...open].sort((a, b) => (runtime.runListedAt.get(a) ?? 0) - (runtime.runListedAt.get(b) ?? 0) || a - b);
  const sweeps = [...runtime.sweepBacklog].filter((id) => !open.has(id));
  const turns: Array<{ runId: number; priority: "jobs" | "sweep" }> = [
    ...due.map((runId) => ({ runId, priority: "jobs" as const })),
    ...sweeps.map((runId) => ({ runId, priority: "sweep" as const })),
  ];
  if (turns.length > RUNS_PER_TICK) behind = true;
  for (const { runId, priority } of turns.slice(0, RUNS_PER_TICK)) {
    if (!core.requests.charge(priority)) {
      behind = true;
      continue;
    }
    const jobs = await core.github.listRunJobs(repo.fullName, runId);
    if (!jobs.ok) {
      // A run that no longer exists has nothing more to say, and its jobs are waiting for nothing.
      if (jobs.failure === "gone" && listed) {
        runtime.sweepBacklog.delete(runId);
        forgetUnfinished(core.db, repo.id, runId);
        seen = true;
      } else behind = true;
      continue;
    }
    runtime.runListedAt.set(runId, now);
    runtime.sweepBacklog.delete(runId);
    record(core, repo.id, jobs.value, now);
    seen = true;
    // More jobs than one listing holds: the rest were not seen, so the figures are not complete up to here.
    if (jobs.truncated) incomplete = true;
  }
  if (incomplete) {
    behind = true;
    writeCloud(core.db, { observerCompleteSince: now });
    core.log.warn("cloud_observation_incomplete", { reason: "more_jobs_than_one_listing" });
  }
  for (const runId of runtime.runListedAt.keys()) if (!open.has(runId)) runtime.runListedAt.delete(runId);
  settleRouting(core, repo.id, now);

  const stored = getCloudSettings(core.db).observerBehindSince;
  if (behind && stored === null) writeCloud(core.db, { observerBehindSince: now });
  if (!behind && stored !== null) writeCloud(core.db, { observerBehindSince: null });
  if (seen || behind !== (stored !== null)) core.bus.publish();
}
