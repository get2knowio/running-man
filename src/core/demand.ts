/**
 * Waiting jobs, per target and host offering (specs/010-several-repositories, research R3): what the
 * allocation follows. Read from what the job observer wrote down; nothing here asks GitHub.
 */
import { askOf, asksForOwn, type Ask, type KnownDestination, type OwnLabelSets } from "../../shared/cloud";
import { isGitHubHostedName } from "../../shared/labels";
import { isReservedLabel, labelsOf, SELF_HOSTED } from "../../shared/offerings";
import { listDestinations } from "../db/cloud";
import type { Host } from "../db/hosts";
import { queuedJobs } from "../db/jobs";
import { listActiveRunners, type Runner } from "../db/runners";
import { listRepositories, type Target } from "../db/targets";
import { ownSetsOf } from "./cloud-switch";
import type { Core } from "./context";
import { scaleSetLabelSets } from "./scale-sets";

/** A job that has waited longer than this is not waited for: its record is stale, or nothing here will ever take it. */
export const WAITING_HORIZON_MS = 6 * 60 * 60_000;

const lower = (labels: readonly string[]) => labels.map((label) => label.toLowerCase());

/** Whether a runner with these labels may take a job that asks for those. A job that does not ask for self-hosted runners is not ours to take. */
export function canServe(runnerLabels: readonly string[], jobLabels: readonly string[]): boolean {
  const own = new Set([SELF_HOSTED, ...lower(runnerLabels)]);
  const asked = lower(jobLabels);
  return asked.includes(SELF_HOSTED) && asked.every((label) => own.has(label));
}

/** What is known, as things stand now, of whose runners a label set names: the own label sets and the declared destinations. */
export interface AskContext {
  own: OwnLabelSets;
  destinations: readonly KnownDestination[];
}

/**
 * A job that names a scale set of ours asked for our runners, although no host carries that label (011): the job
 * observer writes it down so, and every count of waiting jobs — the home page, Availability, Activity — reads it so.
 * With scale sets off, or none created, nothing is added.
 */
export const askContext = (core: Pick<Core, "db"> & Partial<Pick<Core, "scaleSetPort">>): AskContext => ({
  own: [...ownSetsOf(core), ...(core.scaleSetPort ? scaleSetLabelSets({ db: core.db, scaleSetPort: core.scaleSetPort }) : [])],
  destinations: listDestinations(core.db),
});

/** Whom a job with these labels waits for. The one classification behind every list and count of waiting jobs. */
export const askFor = (labels: readonly string[], context: AskContext): Ask =>
  askOf(labels, context.own, context.destinations, { isReserved: isReservedLabel, isGitHubHostedName });

/**
 * Jobs of one repository that wait for the operator's own runners and have no runner yet, whether or not a host
 * offers what they name. A job that names a cloud runner, or a label nobody knows, is not one of them. The one
 * count behind the "waiting" of a row of the accounts table, of the Availability card and of Activity, so they
 * cannot disagree.
 */
export const waitingSelfHosted = (core: Pick<Core, "db"> & Partial<Pick<Core, "scaleSetPort">>, repoId: number, context: AskContext = askContext(core)): number =>
  queuedJobs(core.db, repoId).filter((job) => asksForOwn(askFor(job.labels, context))).length;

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
  // A job that names a scale set is GitHub's to assign to it: no standing runner is moved or started for it (011).
  const scaleSetNames = new Set(scaleSetLabelSets(core).map(([name]) => name!.toLowerCase()));
  const forScaleSet = (job: { labels: string[] }) => scaleSetNames.size > 0 && job.labels.some((label) => scaleSetNames.has(label.toLowerCase()));
  const jobs = listRepositories(core.db, target.id)
    .flatMap((repo) => queuedJobs(core.db, repo.repoId))
    .filter((job) => now - job.createdAt <= WAITING_HORIZON_MS && canServe(labels, job.labels) && !forScaleSet(job))
    .sort((a, b) => a.createdAt - b.createdAt || a.jobId - b.jobId);
  // Idle runners of the target elsewhere each stand by for one of them, the oldest first.
  const elsewhere = active.filter(
    // A scale set's runner stands by for its own job and for no other.
    (runner) => runner.scaleSetId === null && runner.targetId === target.id && (runner.hostId !== host.id || runner.offering !== offering) && runner.state === "waiting" && runner.retireRequestedAt === null && runner.stopRequestedAt === null
  );
  const uncovered = [...jobs];
  for (const runner of elsewhere) {
    const index = uncovered.findIndex((job) => canServe(runner.labels, job.labels));
    if (index >= 0) uncovered.splice(index, 1);
  }
  return { waiting: uncovered.length, oldestWaitingAt: uncovered[0]?.createdAt ?? null };
}
