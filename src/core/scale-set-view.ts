/** Scale sets as the operator sees them (011): `GET /api/scale-sets`, and the same list in the snapshot. Asks nothing. */
import type { ScaleSetView } from "../../shared/snapshot";
import { githubPage } from "../../shared/github-url";
import { getRunner } from "../db/runners";
import { getScaleSet, jobCounts, listScaleSetJobs, listScaleSets, type ScaleSet, type ScaleSetJobState } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import { AppError, type Core } from "./context";
import { portOf, scaleSetStatus } from "./scale-sets";

const RECREATABLE = ["name_in_use", "scale_set_gone", "scale_set_changed"];
const CLEARABLE = ["group_identity", "outside_job", "not_understood", "removal_refused"];

export function scaleSetView(core: Core, set: ScaleSet): ScaleSetView {
  const target = getTarget(core.db, set.targetId);
  const status = scaleSetStatus(core, set);
  const counts = jobCounts(core.db, set.id);
  const runners = core.db
    .query<{ state: string; n: number }, [string]>("SELECT state, COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed') GROUP BY state")
    .all(set.id);
  const of = (...states: string[]) => runners.filter((row) => states.includes(row.state)).reduce((sum, row) => sum + row.n, 0);
  const listening = core.scaleSets.held.get(set.id)?.session != null;
  return {
    id: set.id,
    targetId: set.targetId,
    account: target?.account ?? "",
    kind: set.offering,
    runsOn: set.name,
    mode: target?.mode ?? "registration",
    state: status.state,
    sentence: status.sentence,
    action: status.action,
    holdCode: set.holdCode,
    experimental: true,
    session: { since: listening ? set.sessionSince : null, lostAt: set.sessionLostAt, lastMessageAt: set.lastMessageAt, failures: set.failures, lastError: set.lastErrorCode },
    totals: set.statistics && set.statisticsAt !== null ? { assigned: set.statistics.assigned, running: set.statistics.running, at: set.statisticsAt } : null,
    jobs: { waiting: counts.waiting, running: counts.running, oldestWaitingAt: counts.oldestWaitingAt, takenBack: counts.takenBack, waitingBecause: core.scaleSets.waitingBecause.get(set.id) ?? null },
    capacity: { reported: set.capacityReported, offered: core.scaleSets.offered.get(set.id) ?? 0 },
    runners: { starting: of("requested", "verifying", "starting"), idle: of("waiting"), busy: of("busy") },
    canRecreate: set.removeRequestedAt === null && set.holdCode !== null && RECREATABLE.includes(set.holdCode),
    canClear: set.holdCode !== null && CLEARABLE.includes(set.holdCode),
  };
}

export const scaleSetsView = (core: Core): ScaleSetView[] => listScaleSets(core.db).map((set) => scaleSetView(core, set));

const JOB_STATES: readonly ScaleSetJobState[] = ["announced", "assigned", "running", "completed", "taken_back", "gone", "outside"];

/** The job records of one scale set, newest first. */
export function scaleSetJobsView(core: Core, id: string, state: string | undefined) {
  portOf(core);
  const set = getScaleSet(core.db, id);
  if (!set) throw new AppError(404, "scale_set_not_found", "No such scale set.");
  if (state !== undefined && !JOB_STATES.includes(state as ScaleSetJobState)) throw new AppError(400, "invalid_request", `state is one of ${JOB_STATES.join(", ")}.`);
  return listScaleSetJobs(core.db, id, state as ScaleSetJobState | undefined)
    .slice(0, 200)
    .map((job) => {
      const runner = job.runnerId === null ? null : getRunner(core.db, job.runnerId);
      return {
        id: job.messageJobId,
        state: job.state,
        arrived: job.arrived,
        repository: job.repoFullName,
        workflow: job.workflowRef,
        name: job.displayName,
        runId: job.runId,
        queuedAt: job.queuedAt,
        assignedAt: job.assignedAt,
        startedAt: job.runnerAssignedAt,
        finishedAt: job.finishedAt,
        result: job.result,
        takeBacks: job.takeBacks,
        runner: job.githubRunnerName,
        runnerId: job.runnerId,
        hostId: runner?.hostId ?? null,
        url: githubPage(job.restJobUrl),
      };
    });
}
