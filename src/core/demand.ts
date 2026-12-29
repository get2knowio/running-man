/**
 * Waiting jobs, per target and host offering (specs/010-several-repositories, research R3): what the
 * allocation follows. Read from what the job observer wrote down; nothing here asks GitHub.
 */
import { labelsOf, SELF_HOSTED } from "../../shared/offerings";
import type { Host } from "../db/hosts";
import { queuedJobs } from "../db/jobs";
import { listActiveRunners, type Runner } from "../db/runners";
import { listRepositories, type Target } from "../db/targets";
import type { Core } from "./context";

/** A job that has waited longer than this is not waited for: its record is stale, or nothing here will ever take it. */
export const WAITING_HORIZON_MS = 6 * 60 * 60_000;

const lower = (labels: readonly string[]) => labels.map((label) => label.toLowerCase());

/** Whether a runner with these labels may take a job that asks for those. A job that does not ask for self-hosted runners is not ours to take. */
export function canServe(runnerLabels: readonly string[], jobLabels: readonly string[]): boolean {
  const own = new Set([SELF_HOSTED, ...lower(runnerLabels)]);
  const asked = lower(jobLabels);
  return asked.includes(SELF_HOSTED) && asked.every((label) => own.has(label));
}

/**
 * Jobs of one repository that ask for self-hosted runners and have no runner yet. The one count behind the
 * "waiting" of a row of the accounts table and of the Availability card, so the two cannot disagree.
 */
export const waitingSelfHosted = (core: Pick<Core, "db">, repoId: number): number =>
  queuedJobs(core.db, repoId).filter((job) => job.labels.some((label) => label.toLowerCase() === SELF_HOSTED)).length;

export interface Waiting {
  waiting: number;
  oldestWaitingAt: number | null;
}

/**
 * Jobs of the target's repositories that are queued, that this host offering's labels can serve, and
 * that no idle runner of the same target on another host offering is already standing by for.
 */
export function waitingFor(core: Core, target: Target, host: Pick<Host, "id" | "deploymentLabel" | "extraLabels">, offering: string, active: Runner[] = listActiveRunners(core.db)): Waiting {
  const now = core.clock.now();
  const labels = labelsOf(offering, host.deploymentLabel, host.extraLabels);
  const jobs = listRepositories(core.db, target.id)
    .flatMap((repo) => queuedJobs(core.db, repo.repoId))
    .filter((job) => now - job.createdAt <= WAITING_HORIZON_MS && canServe(labels, job.labels))
    .sort((a, b) => a.createdAt - b.createdAt || a.jobId - b.jobId);
  // Idle runners of the target elsewhere each stand by for one of them, the oldest first.
  const elsewhere = active.filter(
    (runner) => runner.targetId === target.id && (runner.hostId !== host.id || runner.offering !== offering) && runner.state === "waiting" && runner.retireRequestedAt === null && runner.stopRequestedAt === null
  );
  const uncovered = [...jobs];
  for (const runner of elsewhere) {
    const index = uncovered.findIndex((job) => canServe(runner.labels, job.labels));
    if (index >= 0) uncovered.splice(index, 1);
  }
  return { waiting: uncovered.length, oldestWaitingAt: uncovered[0]?.createdAt ?? null };
}
