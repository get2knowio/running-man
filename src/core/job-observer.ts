/**
 * Watches the jobs of every served repository, each within its installation's request budget (research R4).
 * It only looks: nothing here changes a job, a run, a runner or the switch.
 */
import { classifyLabels, wasRouted } from "../../shared/cloud";
import { heldChanges } from "../db/cloud-events";
import { getCloudSettings, listDestinations, writeCloud } from "../db/cloud";
import { forgetUnfinished, runIsComplete, setRouted, unfinishedRunIds, unroutedSince, upsertJob, type ListedJob } from "../db/jobs";
import { getSettings } from "../db/settings";
import { listServed, listTargets, servedRepository, servesOthers, writeObserver } from "../db/targets";
import type { Core } from "./context";
import { errorMessage } from "./log";
import type { RequestBudget } from "./request-budget";
import { budgetOf } from "./targets";
import { notLookedAt } from "./counted";
import { connectedRepo, heldLabels, ownSetsOf } from "./cloud-switch";
import { scaleSetLabelSets } from "./scale-sets";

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
function ownRunner(core: Core, repoId: number, githubRunnerId: number | null, runnerName: string | null = null): string | null {
  if (githubRunnerId === null) return null;
  // A scale set's runner (011): the id REST gives it is not relied on. Its name is one this server made up for a
  // runner it started for a scale set of the organization that serves this repository; no other name is believed.
  if (core.scaleSetPort && runnerName !== null) {
    const ofScaleSet = core.db
      .query<{ id: string }, [string, number]>(
        `SELECT id FROM runners WHERE scale_set_id IS NOT NULL AND name = ?1
           AND target_id IN (SELECT target_id FROM target_repositories WHERE repo_id = ?2)
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(runnerName, repoId);
    if (ofScaleSet) return ofScaleSet.id;
  }
  return (
    core.db
      .query<{ id: string }, [number, number]>(
        // A runner of an organization's group (0.7.0) has no repository of its own: it is ours for a job of a repository its group serves.
        `SELECT id FROM runners WHERE github_runner_id = ?1
           AND (repo_id = ?2 OR (repo_id = 0 AND target_id IN (SELECT target_id FROM target_repositories WHERE repo_id = ?2)))
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(githubRunnerId, repoId)?.id ?? null
  );
}

/** What is remembered of one repository's observation, in memory only. */
export interface ObserverMemory {
  observedAt: number | null;
  sweptAt: number | null;
  runListedAt: Map<number, number>;
  sweepBacklog: Set<number>;
  /**
   * When this process last looked at the repository completely: its completed runs swept at least once, every run
   * that is open or was swept listed, and nothing left for a later turn. Null until then.
   */
  lookedAt: number | null;
}

export const freshObserver = (): ObserverMemory => ({ observedAt: null, sweptAt: null, runListedAt: new Map(), sweepBacklog: new Set(), lookedAt: null });

/** One repository to watch: the primary one with the cursors 0.6.x kept, any other served one with its own (0.7.0). */
interface Site {
  repo: { id: number; fullName: string };
  /** Undefined: the installation in use, as 0.6.x asked. */
  installationId: number | undefined;
  primary: boolean;
  budget: RequestBudget;
  every: number;
  memory: ObserverMemory;
  cursors(): { observerSweptTo: number | null; observerCompleteSince: number | null; observerBehindSince: number | null };
  write(patch: { observerSweptTo?: number | null; observerCompleteSince?: number | null; observerBehindSince?: number | null }): void;
}

/** A job's name is text GitHub passes on from a workflow file: kept and shown as text only, cut at this length. */
export const JOB_NAME_MAX = 80;
/** No more names than this are kept: the oldest go first. Far above the jobs one pool has open at a time. */
const JOB_NAMES_KEPT = 2000;

/** Keeps the name of a job that is open, and drops it when the job has ended. */
function keepName(core: Core, job: ListedJob): void {
  const names = core.targets.jobNames;
  // Control characters out, white space as one space: one line of text, whatever the workflow file holds.
  const name = (job.name ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  names.delete(job.id);
  if (job.status === "completed" || name === "") return;
  names.set(job.id, name.length > JOB_NAME_MAX ? `${name.slice(0, JOB_NAME_MAX - 1)}…` : name);
  for (const id of names.keys()) {
    if (names.size <= JOB_NAMES_KEPT) break;
    names.delete(id);
  }
}

/** How long after a job is first seen its routing may still be settled by a later reading. */
const SETTLE_WITHIN_MS = 15 * 60_000;

function record(core: Core, repoId: number, jobs: readonly ListedJob[], now: number, site?: Site): void {
  // A job that names a scale set of ours asked for our runners, although no host carries that label (011).
  const own = [...ownSetsOf(core), ...scaleSetLabelSets(core)];
  const destinations = listDestinations(core.db);
  const readAt = getCloudSettings(core.db).goodAt;
  for (const job of jobs) {
    keepName(core, job);
    upsertJob(
      core.db,
      repoId,
      job,
      now,
      () => {
        // A change made in GitHub is known only once it has been read: until a reading follows the job, its routing is not told.
        // The switch variable is the primary repository's: of any other repository's jobs, routing is not told.
        const held = site?.primary !== false && readAt !== null && readAt >= job.createdAt ? heldAt(core, job.createdAt) : { known: false as const };
        return { askedFor: classifyLabels(job.labels, own, destinations), routed: held.known ? wasRouted(job.labels, own, held.held) : null };
      },
      ownRunner(core, repoId, job.runnerId, job.runnerName)
    );
    // Which repository a runner of an organization's group served is learned from the job it took.
    const mine = ownRunner(core, repoId, job.runnerId, job.runnerName);
    if (mine !== null && site) {
      core.db.run("UPDATE runners SET job_repo_id = ?, job_repo_full_name = ? WHERE id = ? AND repo_id = 0 AND job_repo_id IS NULL", [repoId, site.repo.fullName, mine]);
    }
  }
}

/** Jobs seen before the reading that covers them: told now, once. */
function settleRouting(core: Core, repoId: number, now: number): void {
  const readAt = getCloudSettings(core.db).goodAt;
  if (readAt === null) return;
  const own = ownSetsOf(core);
  for (const job of unroutedSince(core.db, repoId, now - SETTLE_WITHIN_MS, readAt)) {
    const held = heldAt(core, job.createdAt);
    if (held.known) setRouted(core.db, job.jobId, wasRouted(job.labels, own, held.held));
  }
}

/** One look, at most once a minute. Makes no request when nothing is connected or served. */
export function observeJobs(core: Core): Promise<void> {
  const repo = connectedRepo(core);
  // No first repository (it is missing, or its App is not installed): whatever else is served is looked at all the same.
  // The first one itself is looked at only while it is connected, with the cursors it has always had.
  if (!repo) return observeServed(core, getSettings(core.db).repo?.id ?? null, false);
  const primary = observeSite(core, {
    repo,
    installationId: undefined,
    primary: true,
    budget: core.requests,
    every: OBSERVE_EVERY_MS,
    memory: core.cloud,
    cursors: () => getCloudSettings(core.db),
    write: (patch) => writeCloud(core.db, patch),
  });
  // With only the connected repository served, this is all there is, as in 0.6.x.
  if (!servesOthers(core.db, repo.id)) return primary;
  // The other repositories are looked at whether or not the primary one could be.
  return primary.then(
    () => observeServed(core, repo.id),
    async (error) => {
      await observeServed(core, repo.id);
      throw error;
    }
  );
}

/**
 * The other served repositories (0.7.0), each within the request budget of its own installation: the more
 * repositories an installation serves, the less often each is looked at. One that fails is logged and the next has its turn.
 */
async function observeServed(core: Core, primaryRepoId: number | null, primaryObserved = true): Promise<void> {
  const served = listServed(core.db).filter((entry) => entry.repoId !== primaryRepoId);
  if (!served.length) return;
  const targets = new Map(listTargets(core.db).map((target) => [target.id, target]));
  const perInstallation = new Map<number, number>();
  const primaryInstallation = core.credentials.installationId();
  if (primaryInstallation !== null && primaryObserved) perInstallation.set(primaryInstallation, 1);
  for (const entry of served) {
    const id = targets.get(entry.targetId)?.installationId;
    if (id !== undefined) perInstallation.set(id, (perInstallation.get(id) ?? 0) + 1);
  }
  for (const id of core.targets.observers.keys()) if (!served.some((entry) => entry.repoId === id)) core.targets.observers.delete(id);
  const reasons = notLookedAt(core);
  for (const entry of served) {
    const target = targets.get(entry.targetId);
    if (!target) continue;
    // An account whose App is suspended, or that does not answer, is not asked for its jobs either. The pages say so
    // of each such repository by the same rule (`notLookedAt`).
    if (reasons.get(entry.repoId)) continue;
    let memory = core.targets.observers.get(entry.repoId);
    if (!memory) core.targets.observers.set(entry.repoId, (memory = freshObserver()));
    try {
      await observeSite(core, {
        repo: { id: entry.repoId, fullName: entry.fullName },
        installationId: target.installationId,
        primary: false,
        budget: budgetOf(core, target.installationId),
        every: OBSERVE_EVERY_MS * (perInstallation.get(target.installationId) ?? 1),
        memory,
        cursors: () => servedRepository(core.db, entry.repoId) ?? { observerSweptTo: null, observerCompleteSince: null, observerBehindSince: null },
        write: (patch) => writeObserver(core.db, entry.repoId, patch),
      });
    } catch (error) {
      core.log.warn("job_observation_failed", { repoId: entry.repoId, error: errorMessage(error) });
    }
  }
}

async function observeSite(core: Core, site: Site): Promise<void> {
  const { repo, installationId } = site;
  const requests = site.budget;
  const runtime = site.memory;
  const now = core.clock.now();
  if (runtime.observedAt !== null && now - runtime.observedAt < site.every) return;
  runtime.observedAt = now;
  let behind = false;
  let seen = false;
  let listed = true;
  let incomplete = false;

  // Runs that are waiting or running, and runs with a job last seen unfinished.
  const open = new Set(unfinishedRunIds(core.db, repo.id));
  for (const status of ["queued", "in_progress"] as const) {
    if (!requests.charge("runs")) {
      behind = true;
      continue;
    }
    const runs = await core.github.listRuns(repo.fullName, { status }, installationId);
    if (!runs.ok) {
      behind = true;
      listed = false;
      continue;
    }
    if (runs.truncated || runs.value.length >= PAGE) behind = true;
    for (const run of runs.value) open.add(run.id);
  }

  // Completed runs, every five minutes: each is taken once.
  const settings = site.cursors();
  if (runtime.sweptAt === null || now - runtime.sweptAt >= SWEEP_EVERY_MS) {
    const from = settings.observerSweptTo ?? now;
    if (!requests.charge("sweep")) behind = true;
    else {
      const runs = await core.github.listRuns(repo.fullName, { completedSince: from - SWEEP_OVERLAP_MS }, installationId);
      if (!runs.ok) behind = true;
      else {
        runtime.sweptAt = now;
        for (const run of runs.value) {
          if (!runIsComplete(core.db, repo.id, run.id, run.runAttempt)) runtime.sweepBacklog.add(run.id);
        }
        // Complete from here when this is the first sweep, when the last one is too long ago, or when GitHub had more than a page.
        const gap = settings.observerSweptTo === null || now - settings.observerSweptTo > GAP_MS || runs.truncated === true || runs.value.length >= PAGE;
        site.write({ observerSweptTo: now, ...(gap || settings.observerCompleteSince === null ? { observerCompleteSince: now } : {}) });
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
    if (!requests.charge(priority)) {
      behind = true;
      continue;
    }
    const jobs = await core.github.listRunJobs(repo.fullName, runId, installationId);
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
    record(core, repo.id, jobs.value, now, site);
    seen = true;
    // More jobs than one listing holds: the rest were not seen, so the figures are not complete up to here.
    if (jobs.truncated) incomplete = true;
  }
  if (incomplete) {
    behind = true;
    site.write({ observerCompleteSince: now });
    core.log.warn("cloud_observation_incomplete", { reason: "more_jobs_than_one_listing" });
  }
  for (const runId of runtime.runListedAt.keys()) if (!open.has(runId)) runtime.runListedAt.delete(runId);
  if (site.primary) settleRouting(core, repo.id, now);

  if (!behind && runtime.sweptAt !== null) runtime.lookedAt = now;
  const stored = site.cursors().observerBehindSince;
  if (behind && stored === null) site.write({ observerBehindSince: now });
  if (!behind && stored !== null) site.write({ observerBehindSince: null });
  // A job now waiting, or one that was taken, changes what the allocation wants: it looks again now rather than at its next tick.
  if (seen && !site.primary) core.kick();
  if (seen || behind !== (stored !== null)) core.bus.publish();
}
