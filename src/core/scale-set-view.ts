/** Scale sets as the operator sees them (011): `GET /api/scale-sets`, and the same list in the snapshot. Asks nothing. */
import type { ScaleSetView } from "../../shared/snapshot";
import { githubPage } from "../../shared/github-url";
import { getRunner } from "../db/runners";
import { liveRunners, takeBackMark, assignedWithoutRunner, busyUnconfirmed, LAST_ASSIGNMENT, ACCOUNT_MAX_LIMIT, accountLiveRunners, accountMaximum, appendScaleSetEvent, getScaleSet, jobCounts, setAccountMaximum, jobIdsOf, listScaleSetJobs, listScaleSets, type ScaleSet, type ScaleSetJobState } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import { AppError, type Core } from "./context";
import { assignedNow } from "./scale-set-runners";
import { noHostBecause, portOf, scaleSetStatus } from "./scale-sets";

const RECREATABLE = ["name_in_use", "scale_set_gone", "scale_set_changed"];
const CLEARABLE = ["group_identity", "outside_job", "not_understood", "removal_refused", "address_refused"];

/**
 * What is said of jobs that sit assigned with no runner started for them. Counted from the job records and from
 * the runners Running Man itself started (`assignedWithoutRunner`): a job whose runner is starting, or is already
 * busy while GitHub's message that it started is still on its way, is not one of them (issue #300). Where the
 * server has no job record (it was restarted and only the totals say a job is owed), from since when the scale set
 * has been owed a runner. The time is counted from when this server recorded the assignment, by its own clock.
 */
export function noRunnerOf(core: Core, set: ScaleSet, counts = jobCounts(core.db, set.id)): ScaleSetView["jobs"]["noRunner"] {
  const after = core.config.scaleSets.assignedNoticeMs;
  const now = core.clock.now();
  const none = { count: 0, since: null, lastOffer: 0, line: null };
  if (after <= 0) return none;
  const without = counts.waiting > 0 ? assignedWithoutRunner(core.db, set.id, now - after) : [];
  if (counts.waiting > 0 && without.length === 0) return none;
  const seen = (job: (typeof without)[number]) => job.assignmentSeenAt ?? job.firstSeenAt;
  const since = counts.waiting > 0 ? seen(without[0]!) : set.owedSince;
  if (since === null || now - since < after) return none;
  const late =
    counts.waiting > 0
      ? without.filter((job) => seen(job) <= now - after).length
      : Math.max(1, (set.statistics?.assigned ?? 1) - core.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed')").get(set.id)!.n);
  const lastOffer = counts.waiting > 0 ? without.filter((job) => job.takeBacks >= LAST_ASSIGNMENT - 1).length : counts.lastOffer;
  const minutes = Math.floor((now - since) / 60_000);
  const waited = minutes >= 1 ? `${minutes} min` : `${Math.round((now - since) / 1000)} s`;
  const jobs = late === 1 ? "1 job has" : `${late} jobs have`;
  const line =
    lastOffer > 0
      ? `${lastOffer === 1 ? "A job is" : `${lastOffer} jobs are`} on the third assignment with no runner. As reported from a live run, GitHub will not offer such a job again: it stays here, and shows as queued at GitHub, until a runner of this scale set starts or its run is cancelled. Free a slot of this kind, or cancel the run.`
      : `${jobs} been given to this scale set for ${waited} with no runner started. GitHub takes such a job back after about 5 minutes and gives it again, three times in all.`;
  return { count: late, since, lastOffer, line };
}

/** How a scale set stands to the free slots of its kind, in the words the dashboard shows. */
export function offerOf(core: Core, set: ScaleSet): ScaleSetView["offer"] {
  const state = core.scaleSets.offerState.get(set.id) ?? null;
  const sharedWith = core.scaleSets.sharedWith.get(set.id) ?? 0;
  const givingWay = core.scaleSets.yielding.has(set.id);
  const others = `${sharedWith} other organization${sharedWith === 1 ? "" : "s"}`;
  const line =
    state === "on_offer"
      ? "on offer"
      : state === "waiting_turn"
        ? sharedWith > 0
          ? `waiting its turn · ${others}`
          : "waiting its turn"
        : state === "owed"
          ? givingWay
            ? "job assigned, giving way to another organization's turn"
            : "job assigned, waiting for a slot"
          : state === "no_free_slot"
            ? sharedWith > 0
              ? `no free slot · ${others}`
              : "no free slot"
            : state === "account_max"
              ? "organization at its maximum"
              : null;
  return { state, sharedWith, line, givingWay };
}

const SHARING_NOTE: Record<ScaleSetView["sharing"]["rule"], string> = {
  all: "Free slots of this kind are offered to every organization at once. When the slots are full, two organizations can each be given a job for the same slot: one runs, the other waits here as assigned and is started first when a slot frees. If none frees for about 5 minutes (reported, not verified), GitHub takes that job back and queues it again.",
  one_at_a_time: "SCALE_SET_OFFER=one_at_a_time: a free slot is on offer to one organization at a time, in turns, so a job can wait for its organization's turn. Stricter and slower than the default, with known gaps: see docs/scale-sets.md.",
  turns: "SCALE_SET_OFFER=turns: free slots go round the organizations in turns. An alternative that is tested and not the default.",
  all_then_turns: "SCALE_SET_OFFER=all_then_turns: free slots are offered to every organization, then in turns once they are contested. An alternative that is tested and not the default.",
};

const waitedText = (ms: number): string => (ms >= 60_000 ? `${Math.floor(ms / 60_000)} min` : `${Math.max(0, Math.round(ms / 1000))} s`);

/** Jobs given to the scale set that wait for a slot, and those GitHub took back while they waited. */
export function placeOf(core: Core, set: ScaleSet, counts = jobCounts(core.db, set.id)): ScaleSetView["place"] {
  const assigned = assignedNow(core, set.id);
  const waiting = assigned === null ? 0 : Math.max(0, assigned - liveRunners(core.db, set.id));
  const since = waiting > 0 ? set.owedSince : null;
  const line = waiting === 0 ? null : `${waiting === 1 ? "1 job" : `${waiting} jobs`} assigned and waiting for a slot${since === null ? "" : ` · oldest ${waitedText(core.clock.now() - since)}`}`;
  // Given again since: counted on the job. Not given again yet: the row says `taken_back`, and is counted while
  // `takeBackMark` says it is still worth a look (no runner had been started for it, no job has started since, it
  // is less than a day old, and nobody has acknowledged it).
  const mark = takeBackMark(core.db, set.id, core.clock.now());
  const takenBack = mark.count;
  const takenBackLine =
    takenBack === 0
      ? null
      : `Waited for a slot; GitHub took it back ${takenBack === 1 ? "once" : `${takenBack} times`}. GitHub queues such a job and gives it again, three times in all as reported from a live run. (A run cancelled while its job waited with no runner looks the same.)${mark.lapsing > 0 ? " Shown until a job of this scale set starts, for a day at most, or until it is marked as seen." : ""}`;
  return { waiting, since, line, takenBack, takenBackLine, canAcknowledge: mark.lapsing > 0 };
}

/** The operator has seen that a job was taken back while it waited: it is no longer shown. Nothing is asked of GitHub, and no job record changes. */
export function acknowledgeTakeBacks(core: Core, id: string, by: string): ScaleSet {
  portOf(core);
  const set = getScaleSet(core.db, id);
  if (!set || set.removedAt !== null) throw new AppError(404, "scale_set_not_found", "No such scale set.");
  const now = core.clock.now();
  const mark = takeBackMark(core.db, id, now);
  if (mark.lapsing === 0) throw new AppError(409, "nothing_to_acknowledge", "Nothing is shown for this scale set that can be marked as seen. A job that waits now is shown until it runs.");
  appendScaleSetEvent(core.db, id, "take_backs_acknowledged", now, by, { takeBacks: mark.lapsing });
  core.bus.publish();
  return set;
}

/** A removal that has not ended in ten minutes, with what is known to hold it. */
export function removalOf(core: Core, set: ScaleSet): ScaleSetView["removal"] {
  const since = set.removeRequestedAt;
  if (since === null || set.removedAt !== null || core.clock.now() - since < REMOVAL_LATE_MS) return null;
  const live = liveRunners(core.db, set.id);
  const why =
    live > 0
      ? `${live === 1 ? "a runner of it has" : `${live} runners of it have`} not ended`
      : set.lastErrorCode !== null
        ? `GitHub has not let it be removed (${set.lastErrorCode.replace(/_/g, " ")})`
        : "GitHub has not confirmed that it is gone";
  return { since, line: `Being removed for ${waitedText(core.clock.now() - since)}: ${why}. It is asked again by itself; nothing of its organization's runner group is deleted before it is gone.` };
}

/** After this long a removal that has not ended needs a look. */
export const REMOVAL_LATE_MS = 600_000;

export function scaleSetView(core: Core, set: ScaleSet): ScaleSetView {
  const target = getTarget(core.db, set.targetId);
  const status = scaleSetStatus(core, set);
  const counts = jobCounts(core.db, set.id);
  const runners = core.db
    .query<{ state: string; n: number }, [string]>("SELECT state, COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed') GROUP BY state")
    .all(set.id);
  const of = (...states: string[]) => runners.filter((row) => states.includes(row.state)).reduce((sum, row) => sum + row.n, 0);
  const listening = core.scaleSets.held.get(set.id)?.session != null;
  const unconfirmed = busyUnconfirmed(core.db, set.id);
  return {
    id: set.id,
    targetId: set.targetId,
    account: target?.account ?? "",
    kind: set.offering,
    runsOn: set.name,
    mode: target?.mode ?? "registration",
    state: status.state,
    sentence: status.sentence,
    noHostBecause: status.state === "no_host" ? noHostBecause(core, set.offering) : null,
    action: status.action,
    holdCode: set.holdCode,
    experimental: true,
    session: { since: listening ? set.sessionSince : null, lostAt: set.sessionLostAt, lastMessageAt: set.lastMessageAt, failures: set.failures, lastError: set.lastErrorCode },
    totals: set.statistics && set.statisticsAt !== null ? { assigned: set.statistics.assigned, running: set.statistics.running, at: set.statisticsAt } : null,
    jobs: {
      // A runner the host reports busy that no message has named yet runs a job: counted as running from then, and
      // no longer as waiting. GitHub's `JobStarted` confirms it, and says which job it is.
      waiting: Math.max(0, counts.waiting - unconfirmed),
      running: counts.running + unconfirmed,
      runningUnconfirmed: unconfirmed,
      oldestWaitingAt: counts.oldestWaitingAt,
      takenBack: counts.takenBack,
      waitingBecause: core.scaleSets.waitingBecause.get(set.id) ?? null,
      noRunner: noRunnerOf(core, set, counts),
    },
    capacity: { reported: set.capacityReported, offered: core.scaleSets.offered.get(set.id) ?? 0 },
    offer: status.serving ? offerOf(core, set) : { state: null, sharedWith: 0, line: null, givingWay: false },
    sharing: { rule: core.config.scaleSets.offer, note: core.config.scaleSets.offer !== "all" || (core.scaleSets.sharedWith.get(set.id) ?? 0) > 0 ? SHARING_NOTE[core.config.scaleSets.offer] : null },
    place: status.serving || status.state === "no_host" || status.state === "paused" ? placeOf(core, set, counts) : { waiting: 0, since: null, line: null, takenBack: 0, takenBackLine: null, canAcknowledge: false },
    removal: removalOf(core, set),
    accountLimit: { id: target?.installationId ?? 0, max: target ? accountMaximum(core.db, target.installationId) : null, live: target ? accountLiveRunners(core.db, target.installationId) : 0 },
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
        // Every id its messages have carried: GitHub gives a new one with each assignment.
        ids: jobIdsOf(core.db, id, job.messageJobId),
        runner: job.githubRunnerName,
        runnerId: job.runnerId,
        hostId: runner?.hostId ?? null,
        url: githubPage(job.restJobUrl),
      };
    });
}

/**
 * The most live runners an account may have over all hosts, kinds and both ways of serving it (decision 11):
 * 1 to 64, or none. Below what lives it stops starts and offers and never a running job.
 */
export function setAccountLimit(core: Core, installationId: number, max: unknown, by: string): { id: number; max: number | null; live: number } {
  portOf(core);
  if (max !== null && (!Number.isInteger(max) || (max as number) < 1 || (max as number) > ACCOUNT_MAX_LIMIT)) {
    throw new AppError(400, "invalid_request", `maxRunners is a whole number from 1 to ${ACCOUNT_MAX_LIMIT}, or null for none.`);
  }
  const before = accountMaximum(core.db, installationId);
  if (!setAccountMaximum(core.db, installationId, max as number | null)) throw new AppError(404, "account_not_found", "No such account.");
  if (before !== max) {
    const now = core.clock.now();
    for (const set of listScaleSets(core.db)) if (getTarget(core.db, set.targetId)?.installationId === installationId) appendScaleSetEvent(core.db, set.id, "account_maximum", now, by, { from: before, to: max as number | null });
    core.log.info("account_maximum_changed", { installationId, from: before, to: max as number | null });
    core.bus.publish();
    core.kick();
  }
  return { id: installationId, max: max as number | null, live: accountLiveRunners(core.db, installationId) };
}
