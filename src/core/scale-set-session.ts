/**
 * One session per scale set, held by the server (011, contracts/scale-set-session.md §2, §5, §6).
 *
 * `stepScaleSet` is one turn of the loop: make sure a session is held, hold one poll, record what came, and
 * acknowledge it after the record is committed. The service below runs it for every scale set, one loop each,
 * never two for the same one. A loop that fails touches nothing of another.
 *
 * GitHub assigns jobs; nothing is taken, except a job that is announced first, which is taken at once and is from
 * then on an assigned one. A message changes job records and a runner's job fields, and never a runner's state:
 * that stays the reconciler's, from the host's reports and the place's listing.
 *
 * EXPERIMENTAL: built against a stand-in, not validated live.
 */
import { OFFER_HANDOVER_MS } from "./scale-set-promise";
import type { JobMessage, ScaleSetMessage, ScaleSetStatistics } from "../../shared/scale-set-wire";
import { getRunner, updateRunner } from "../db/runners";
import {
  appendScaleSetEvent,
  closeAsGone,
  getScaleSet,
  getScaleSetJob,
  jobCounts,
  LAST_ASSIGNMENT,
  listScaleSetJobs,
  listScaleSets,
  liveRunners,
  recordAnnounced,
  recordAssigned,
  recordCompleted,
  recordOutside,
  recordStarted,
  runnersForWaitingJobs,
  setRestJob,
  updateScaleSet,
  type JobFacts,
  type ScaleSet,
} from "../db/scale-sets";
import { listRepositories } from "../db/targets";
import type { ScaleSetRefusal } from "../github/scale-sets";
import type { Core, ScaleSetHeld } from "./context";
import { errorMessage } from "./log";
import { guardsPass } from "./scale-set-guards";
import { freeNow, runnersToCount } from "./scale-set-room";
import { holdScaleSet, placeOfScaleSet, scaleSetStatus, sessionOwner, settleRemoval } from "./scale-sets";

/** How long before a session answered `conflict` is asked for again. */
export const TAKE_OVER_RETRY_MS = 30_000;
/** Failures in a row after which the session is dropped and opened afresh. */
export const FAILURES_BEFORE_REOPEN = 3;
export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;
/** A capacity is not sent more often than this by ending a poll. */
export const RENEW_AT_MOST_EVERY_MS = 1_000;
/**
 * The floor between polls. GitHub holds a poll that has nothing to say for about 50 seconds; an empty answer that
 * comes sooner than this is followed by a wait, so that a service (or a proxy in front of it) that answers at once
 * is asked a bounded number of times and this process does nothing else but ask. The wait doubles while empty
 * answers keep coming quickly, up to the longest, and starts again at the floor once a message has come.
 */
export const POLL_FLOOR_MS = 1_000;
export const POLL_QUICK_MAX_MS = 30_000;
export const quickPollWaitMs = (quick: number): number => Math.min(POLL_QUICK_MAX_MS, POLL_FLOOR_MS * 2 ** Math.max(0, Math.min(quick - 1, 10)));

/** GitHub ends a job that has waited this long; a row taken back or announced that long ago waits for nothing. */
export const JOB_WAIT_LIMIT_MS = 24 * 60 * 60_000;

/** 1 s, 2 s, 4 s … 60 s. The jitter of the contract is the caller's (`ScaleSetService`), so that a test's clock decides alone. */
export const backoffMs = (failures: number): number => Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.max(0, Math.min(failures - 1, 10)));

const fresh = (now: number): ScaleSetHeld => ({
  session: null,
  lastMessageId: 0,
  phase: "connecting",
  since: now,
  failures: 0,
  nextAttemptAt: 0,
  poll: null,
  pollCapacity: null,
  renewing: false,
  renewedAt: -Infinity,
  stepping: false,
});

const heldOf = (core: Core, setId: string): ScaleSetHeld => {
  let held = core.scaleSets.held.get(setId);
  if (!held) core.scaleSets.held.set(setId, (held = fresh(core.clock.now())));
  return held;
};

/**
 * What the scale set reports with its next poll, as the plan last gave it: the runners of it that count, and the
 * free slots it was offered beyond them.
 *
 * The runners that count are those on a host where another could be started now (`runnersToCount`). GitHub gives a
 * scale set its next queued job in the instant one of its jobs ends, for as long as the number it holds covers
 * that runner. So a runner on a host that is draining for an update, held, drained, stopped or out of contact is
 * left out of the number from the moment the host stops starting runners, while its job goes on: the next job
 * then stays queued at GitHub until a slot can be used, instead of being assigned to a host that starts nothing
 * (issue #298). ASSUMED, not measured: that a number below the jobs already assigned ends none of them.
 */
export function capacityToReport(core: Core, set: ScaleSet): number {
  const live = liveRunners(core.db, set.id);
  const counted = runnersToCount(core, set);
  if (!scaleSetStatus(core, set).serving) return counted;
  return counted + Math.max(0, (core.scaleSets.capacity.get(set.id) ?? live) - live);
}

/**
 * The number that goes out with a poll: what the plan gave, looked at again at the moment it is sent. The plan is a
 * few seconds old by then, and a slot it counted may have been taken since — by a standing runner, by another
 * scale set's start, or because its host was drained, held or is being updated. So no more is said to be free than
 * is free at this instant (`roomNow`, read from the database with nothing awaited), and the scale set's own runners
 * are counted only where another could be started now.
 */
export function capacityToSend(core: Core, set: ScaleSet): number {
  const counted = runnersToCount(core, set);
  const offered = capacityToReport(core, set) - counted;
  if (offered <= 0) return counted;
  return counted + Math.min(offered, freeNow(core, set.offering, { fresh: false }));
}

/**
 * Ends the poll a scale set is holding when the capacity to report is no longer the one that poll carries, so that
 * the new number reaches GitHub at once. What the ended poll would have brought is delivered again.
 */
export function renewPoll(core: Core, setId: string): boolean {
  if (!core.config.scaleSets.renewPollOnCapacityChange) return false;
  const held = core.scaleSets.held.get(setId);
  const set = getScaleSet(core.db, setId);
  if (!held || !set || held.poll === null || held.pollCapacity === null) return false;
  const now = core.monotonic();
  if (capacityToSend(core, set) === held.pollCapacity || now - held.renewedAt < RENEW_AT_MOST_EVERY_MS) return false;
  held.renewing = true;
  held.renewedAt = now;
  held.poll.abort(new Error("capacity changed"));
  return true;
}

// ── record(message) ───────────────────────────────────────────────────────────

const safeNumber = (digits: string): number | null => {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** The workflow's file from `owner/repo/.github/workflows/ci.yml@refs/heads/main`: for display only. */
export const workflowOf = (ref: string): string | null => /([^/@]+)@/.exec(ref)?.[1] ?? (ref ? ref : null);

export interface Recorded {
  /** Something a start or a capacity depends on changed. */
  changed: boolean;
  /** Request ids of announced jobs of served repositories, to be taken. */
  announced: string[];
  outside: string[];
}

/**
 * Writes one message into the record, in one transaction. Idempotent by the message's job id and its type: the
 * same message twice leaves the same rows, the take-back count included.
 */
export function recordMessage(core: Core, setId: string, message: Pick<ScaleSetMessage, "jobs" | "statistics">): Recorded {
  const now = core.clock.now();
  const set = getScaleSet(core.db, setId);
  const result: Recorded = { changed: false, announced: [], outside: [] };
  if (!set) return result;
  const served = new Map(listRepositories(core.db, set.targetId).map((repo) => [repo.fullName.toLowerCase(), repo]));
  const events: Array<{ type: string; detail: Record<string, unknown> }> = [];

  core.db.transaction(() => {
    for (const told of message.jobs) {
      // A message with no job id is still about some job: it is known by its run and its name, which is what a job is known by anyway.
      const job = told.jobId ? told : { ...told, jobId: `run:${told.runId}:${told.displayName}` };
      const fullName = `${job.ownerName}/${job.repositoryName}`;
      const repo = served.get(fullName.toLowerCase());
      const facts: JobFacts = {
        messageJobId: job.jobId,
        requestId: job.requestId,
        repoId: repo?.repoId ?? null,
        repoFullName: repo?.fullName ?? fullName,
        runId: job.runId,
        workflowRef: job.workflowRef,
        displayName: job.displayName,
        eventName: job.eventName,
        queuedAt: job.queuedAt,
        assignedAt: job.assignedAt,
        runnerAssignedAt: job.runnerAssignedAt,
        finishedAt: job.finishedAt,
      };
      // The boundary: a job of a repository this place does not serve. It cannot be refused when it is already assigned.
      if (!repo && getScaleSetJob(core.db, setId, job.jobId) === null) {
        if (recordOutside(core.db, setId, facts, job.type === "available" ? "announced" : "assigned", now) === "created") {
          result.outside.push(job.jobId);
          result.changed = true;
        }
        continue;
      }
      if (getScaleSetJob(core.db, setId, job.jobId)?.state === "outside") continue;
      const change = apply(core, set, job, facts, now, events);
      if (change === "created" || change === "changed") result.changed = true;
      if (job.type === "available" && getScaleSetJob(core.db, setId, job.jobId)?.state === "announced") result.announced.push(job.requestId);
    }
    if (message.statistics) {
      if (JSON.stringify(set.statistics) !== JSON.stringify(message.statistics)) result.changed = true;
      updateScaleSet(core.db, setId, { statistics: message.statistics, statisticsAt: now });
    }
    updateScaleSet(core.db, setId, { lastMessageAt: now });
    for (const event of events) appendScaleSetEvent(core.db, setId, event.type, now, null, event.detail);
  })();

  if (result.outside.length > 0) {
    holdScaleSet(core, getScaleSet(core.db, setId)!, "outside_job", `${result.outside.length} job${result.outside.length === 1 ? "" : "s"} of a repository that is not served`);
  }
  return result;
}

function apply(core: Core, set: ScaleSet, job: JobMessage, facts: JobFacts, now: number, events: Array<{ type: string; detail: Record<string, unknown> }>) {
  switch (job.type) {
    case "available":
      return recordAnnounced(core.db, set.id, facts, now);
    case "assigned": {
      const before = getScaleSetJob(core.db, set.id, job.jobId);
      const change = recordAssigned(core.db, set.id, facts, now);
      const after = getScaleSetJob(core.db, set.id, job.jobId);
      // The same job, assigned again: under the id it had, or under a new one, as the run reported on 2026-12-30 showed.
      if (change === "changed" && after && (before === null || before.state === "taken_back")) {
        events.push({ type: "assigned_again", detail: { takeBacks: after.takeBacks, newId: before === null} });
        if (after.takeBacks + 1 >= LAST_ASSIGNMENT) {
          // Louder: by that run GitHub does not take the job back again, and its run shows "queued" at GitHub all the while.
          events.push({ type: "last_assignment", detail: { assignment: after.takeBacks + 1 } });
          core.log.warn("scale_set_last_assignment", { scaleSetId: set.id, assignment: after.takeBacks + 1 });
        }
      }
      return change;
    }
    case "started": {
      // The runner of that name that was started for this scale set. A name alone, from anywhere else, proves nothing.
      const row = core.db.query<{ id: string }, [string, string]>("SELECT id FROM runners WHERE scale_set_id = ? AND name = ? ORDER BY created_at DESC LIMIT 1").get(set.id, job.runnerName);
      const change = recordStarted(core.db, set.id, facts, { runnerId: row?.id ?? null, githubRunnerId: job.runnerId, githubRunnerName: job.runnerName }, now);
      if (change === "unchanged" || change === "refused") return change;
      if (!row) {
        events.push({ type: "unknown_runner", detail: { name: job.runnerName } });
        core.log.warn("scale_set_unknown_runner", { scaleSetId: set.id });
        return change;
      }
      // Which job this runner got, and what the "For" column shows. Never its state: the reconciler's, as before.
      updateRunner(
        core.db,
        row.id,
        { jobRepoId: facts.repoId, jobRepoFullName: facts.repoFullName, jobRunId: safeNumber(job.runId), jobWorkflow: workflowOf(job.workflowRef), jobName: job.displayName || null },
        now
      );
      // The REST job may have been found by the runner's name before this message came.
      const known = getRunner(core.db, row.id);
      if (known && known.jobId !== null) setRestJob(core.db, row.id, known.jobId, known.jobUrl);
      return change;
    }
    case "completed": {
      const ran = job.runnerName !== "" || job.runnerId > 0;
      // `canceled` with no runner named is what GitHub sends when it takes an assignment back and when the job's
      // user cancels the run: the message does not say which (issue #299). What Running Man knows is whether a
      // runner had been started for the job by its host: then it was not waiting for a slot, whichever of the two
      // it was. Read before the record changes: as many runners started for jobs that have not begun as there are
      // such jobs, this one counted whether or not its assignment was ever seen.
      const before = getScaleSetJob(core.db, set.id, job.jobId);
      const waiting = jobCounts(core.db, set.id).waiting + (before?.state === "assigned" ? 0 : 1);
      const hadRunner = runnersForWaitingJobs(core.db, set.id) >= waiting;
      const change = recordCompleted(core.db, set.id, facts, job.result, ran, now);
      const after = getScaleSetJob(core.db, set.id, job.jobId);
      if (change !== "unchanged" && change !== "refused" && after?.state === "taken_back") {
        events.push({ type: "taken_back", detail: { result: job.result, job: after.messageJobId, waited: hadRunner ? "runner" : "slot" } });
      }
      return change;
    }
  }
}

/** The first totals of a session are the truth after any gap (§6): the record is brought into line with them. */
function reconcileTotals(core: Core, set: ScaleSet, totals: ScaleSetStatistics | null, openedAt: number): void {
  if (!totals) return;
  const rows = listScaleSetJobs(core.db, set.id).filter((job) => job.state === "assigned" || job.state === "running").length;
  if (totals.assigned < rows) {
    // Assigned with no start, last heard of before this session: they went away while nobody listened.
    // As many as GitHub no longer counts, the longest unheard-of first: which ones went is not told.
    const closed = closeAsGone(core.db, set.id, ["assigned"], openedAt, openedAt, rows - totals.assigned);
    if (closed > 0) appendScaleSetEvent(core.db, set.id, "jobs_gone", openedAt, null, { closed });
  } else if (totals.assigned > rows) {
    appendScaleSetEvent(core.db, set.id, "totals_differ", openedAt, null, { assigned: totals.assigned, recorded: rows });
  }
}

// ── One turn of the loop ──────────────────────────────────────────────────────

/**
 * `stopped`: no session is to be held (removed, or its target back on registration). `waiting`: nothing to do
 * before `nextAttemptAt`. `polled`: a poll was held and brought nothing. `message`: a message was recorded.
 * `renewed`: the poll was ended to send a new capacity. `failed`: this turn failed and a wait was set.
 */
export type StepOutcome = "stopped" | "waiting" | "polled" | "message" | "renewed" | "failed";

function fail(core: Core, set: ScaleSet, held: ScaleSetHeld, refusal: ScaleSetRefusal | { failure: string }, call: string): StepOutcome {
  const now = core.clock.now();
  held.failures++;
  const wait = "retryAfterMs" in refusal && refusal.retryAfterMs ? Math.max(refusal.retryAfterMs, backoffMs(held.failures)) : backoffMs(held.failures);
  held.nextAttemptAt = now + wait;
  updateScaleSet(core.db, set.id, { lastErrorCode: refusal.failure, failures: held.failures, nextAttemptAt: held.nextAttemptAt });
  // Method and class only: never a header's value or a body.
  core.log.warn("scale_set_call_failed", { scaleSetId: set.id, call, failure: refusal.failure, failures: held.failures });
  // An answer this release cannot read holds this scale set, and no other (FR-041).
  if (refusal.failure === "unexpected") holdScaleSet(core, set, "not_understood", `An answer to ${call} could not be read.`);
  // An address that is not GitHub's (S6): said on the row, with the reason; the token went nowhere.
  if (refusal.failure === "address_refused") holdScaleSet(core, set, "address_refused", "detail" in refusal && refusal.detail ? refusal.detail : null);
  if (held.session !== null && (held.failures >= FAILURES_BEFORE_REOPEN || refusal.failure === "gone" || refusal.failure === "not_permitted")) dropSession(core, set, held, refusal.failure);
  return "failed";
}

/** Forgets the session here. Its id stays written, so that the next start closes it at GitHub first. */
function dropSession(core: Core, set: ScaleSet, held: ScaleSetHeld, why: string): void {
  if (held.session !== null) core.scaleSetPort?.abandonSession(held.session);
  const now = core.clock.now();
  held.session = null;
  held.phase = "connecting";
  held.since = now;
  held.lastMessageId = 0;
  updateScaleSet(core.db, set.id, { sessionLostAt: now });
  appendScaleSetEvent(core.db, set.id, "session_lost", now, null, { why });
  core.log.warn("scale_set_session_lost", { scaleSetId: set.id, why });
  core.bus.publish();
}

/** Closes a session on purpose and forgets its id: shutdown, removal, or the target back on registration. */
async function closeSession(core: Core, set: ScaleSet, held: ScaleSetHeld | undefined): Promise<boolean> {
  const port = core.scaleSetPort;
  const found = placeOfScaleSet(core, set);
  if (held?.poll) {
    held.renewing = true;
    held.poll.abort(new Error("closing"));
  }
  const mine = core.scaleSets.opened.get(set.id);
  // A remembered id that replaced this process's own is another process's session: never closed from here (see `open`).
  if (!port || !found || set.githubId === null || set.sessionId === null || (mine !== undefined && mine !== set.sessionId)) {
    core.scaleSets.held.delete(set.id);
    return true;
  }
  const closed = await port.closeSession(found.place, set.githubId, set.sessionId);
  if (!closed.ok) return false;
  const now = core.clock.now();
  updateScaleSet(core.db, set.id, { sessionId: null, sessionSince: null, sessionLostAt: now });
  appendScaleSetEvent(core.db, set.id, "session_closed", now);
  core.scaleSets.held.delete(set.id);
  core.bus.publish();
  return true;
}

async function open(core: Core, set: ScaleSet, held: ScaleSetHeld): Promise<StepOutcome | null> {
  const port = core.scaleSetPort!;
  const { place } = placeOfScaleSet(core, set)!;
  const githubId = set.githubId!;
  // A session left by a crash is closed first, by its remembered id. Gone counts as done. REPORTED 2026-12-30: an
  // abandoned session still blocks a new one after a minute, and closing it by its id frees the scale set at once.
  // The id is this process's own, or — when this process has opened none yet — its predecessor's. An id that
  // replaced this process's own was written by ANOTHER process using the same data: closing that would end a live
  // listener, which would close ours in turn, for ever. It is left alone; GitHub answers `conflict` below.
  const mine = core.scaleSets.opened.get(set.id);
  const anothers = set.sessionId !== null && mine !== undefined && mine !== set.sessionId;
  if (anothers && !held.superseded) {
    held.superseded = true;
    appendScaleSetEvent(core.db, set.id, "superseded", core.clock.now());
    core.log.warn("scale_set_superseded", { scaleSetId: set.id });
  }
  if (set.sessionId !== null && !anothers) {
    const closed = await port.closeSession(place, githubId, set.sessionId);
    if (!closed.ok) return fail(core, set, held, closed, "close session");
    // Nobody has listened since the dead process last heard from GitHub.
    updateScaleSet(core.db, set.id, { sessionId: null, sessionSince: null, sessionLostAt: set.sessionLostAt ?? set.lastHeardAt ?? set.sessionSince ?? core.clock.now() });
    appendScaleSetEvent(core.db, set.id, "remembered_session_closed", core.clock.now());
  }
  const opened = await port.openSession(place, githubId, sessionOwner(core));
  const now = core.clock.now();
  if (!opened.ok) {
    if (opened.failure !== "conflict") return fail(core, set, held, opened, "open session");
    // Somebody else holds it: asked again every 30 seconds, without limit, and shown with since-when.
    if (held.phase !== "taking_over") {
      held.phase = "taking_over";
      held.since = now;
      appendScaleSetEvent(core.db, set.id, "taking_over", now);
      core.bus.publish();
    }
    held.nextAttemptAt = now + TAKE_OVER_RETRY_MS;
    return "waiting";
  }
  const before = getScaleSet(core.db, set.id)!;
  held.session = opened.value;
  held.superseded = false;
  core.scaleSets.opened.set(set.id, opened.value.sessionId);
  held.phase = "listening";
  held.since = now;
  held.failures = 0;
  held.lastMessageId = 0;
  held.heardAt = core.monotonic();
  // A time with nobody listening is written down: what GitHub does with jobs queued meanwhile has not been measured.
  const gap = before.sessionLostAt === null ? null : now - before.sessionLostAt;
  updateScaleSet(core.db, set.id, {
    sessionId: opened.value.sessionId,
    sessionSince: now,
    sessionLostAt: null,
    lastHeardAt: now,
    lastErrorCode: null,
    failures: 0,
    nextAttemptAt: null,
    ...(opened.value.statistics ? { statistics: opened.value.statistics, statisticsAt: now } : {}),
  });
  appendScaleSetEvent(core.db, set.id, "session_opened", now, null, gap !== null && gap >= core.config.scaleSets.gapNoticeMs ? { gapMs: gap } : {});
  if (gap !== null && gap >= core.config.scaleSets.gapNoticeMs) appendScaleSetEvent(core.db, set.id, "gap", now, null, { gapMs: gap, assigned: opened.value.statistics?.assigned ?? null });
  reconcileTotals(core, before, opened.value.statistics, now);
  core.log.info("scale_set_session_opened", { scaleSetId: set.id });
  core.bus.publish();
  // The first totals are the truth after any gap: runners are started for the difference.
  core.kick();
  return null;
}

export async function stepScaleSet(core: Core, setId: string): Promise<StepOutcome> {
  const port = core.scaleSetPort;
  const set = getScaleSet(core.db, setId);
  if (!port || !set || set.removedAt !== null) return "stopped";
  const held = heldOf(core, setId);
  if (held.stepping) return "waiting";
  held.stepping = true;
  try {
    return await turn(core, set, held);
  } catch (error) {
    // A loop that throws is started again with a wait, and stops no other.
    core.log.error("scale_set_step_failed", { scaleSetId: setId, error: errorMessage(error) });
    return fail(core, set, heldOf(core, setId), { failure: "unreachable" }, "step");
  } finally {
    held.stepping = false;
  }
}

async function turn(core: Core, set: ScaleSet, held: ScaleSetHeld): Promise<StepOutcome> {
  const port = core.scaleSetPort!;
  const status = scaleSetStatus(core, set);
  if (!status.listens) {
    // No session is to be held. One that is, is closed; a removal is finished once nothing of the set runs.
    if ((held.session !== null || set.sessionId !== null) && !(await closeSession(core, set, held))) return fail(core, set, held, { failure: "unreachable" }, "close session");
    if (set.removeRequestedAt !== null) await settleRemoval(core, getScaleSet(core.db, set.id)!);
    core.scaleSets.held.delete(set.id);
    return "stopped";
  }
  const now = core.clock.now();
  if (now < held.nextAttemptAt) return "waiting";

  if (held.session === null) {
    // Nothing is listened to that is not as Running Man left it. Not being answered is not a difference: it waits.
    if (set.holdCode === null && !(await guardsPass(core, set.id))) {
      const after = getScaleSet(core.db, set.id)!;
      if (after.holdCode === null || after.githubId === null) {
        held.nextAttemptAt = core.clock.now() + backoffMs(Math.max(1, ++held.failures));
        return "waiting";
      }
    }
    const outcome = await open(core, set, held);
    if (outcome !== null) return outcome;
  } else if (set.holdCode === null) {
    // Every minute while it listens. A difference holds it; it goes on listening for what already runs.
    await guardsPass(core, set.id);
  }

  const session = held.session!;
  const current = getScaleSet(core.db, set.id)!;
  const capacity = capacityToSend(core, current);
  if (current.capacityReported !== capacity) {
    const lowered = current.capacityReported !== null && capacity < current.capacityReported;
    // A lower number: what it replaces counts as standing a moment longer (`standingCapacity`), and the pool is
    // planned again, because a slot this scale set no longer has on offer may now be another's.
    if (lowered) {
      held.loweredFrom = Math.max(current.capacityReported!, held.loweredFrom != null && held.loweredAt !== undefined && core.monotonic() - held.loweredAt < OFFER_HANDOVER_MS ? held.loweredFrom : 0);
      held.loweredAt = core.monotonic();
    }
    updateScaleSet(core.db, set.id, { capacityReported: capacity, capacityReportedAt: core.clock.now() });
    core.bus.publish();
    if (lowered) core.kick();
  }
  const poll = new AbortController();
  held.poll = poll;
  held.pollCapacity = capacity;
  held.renewing = false;
  let answer;
  try {
    answer = await port.nextMessage(session, { lastMessageId: held.lastMessageId, maxCapacity: capacity, signal: poll.signal });
  } finally {
    held.poll = null;
    held.pollCapacity = null;
  }
  // Ended on purpose, to send another capacity or to close: not a failure, and what it would have brought comes again.
  if (held.renewing) {
    held.renewing = false;
    if (core.scaleSets.held.get(set.id) !== held) return "stopped";
    if (!answer.ok) return "renewed";
  }
  if (!answer.ok) return fail(core, current, held, answer, "next message");
  held.failures = 0;
  held.heardAt = core.monotonic();
  updateScaleSet(core.db, set.id, { lastHeardAt: core.clock.now(), ...(current.failures !== 0 || current.lastErrorCode !== null ? { failures: 0, lastErrorCode: null, nextAttemptAt: null } : {}) });
  const message = answer.value;
  let outcome: StepOutcome = "polled";
  let changed = false;
  if (message !== null) {
    const recorded = recordMessage(core, set.id, message);
    changed = recorded.changed;
    if (message.skipped > 0) appendScaleSetEvent(core.db, set.id, "unknown_message_types", core.clock.now(), null, { skipped: message.skipped });
    // Acknowledged only after the record is committed: a crash in between brings the message again, and the record is the same.
    const acknowledged = await port.acknowledge(session, message.messageId);
    held.lastMessageId = message.messageId;
    if (!acknowledged.ok) return fail(core, current, held, acknowledged, "acknowledge");
    outcome = "message";
  }
  await takeAnnounced(core, set.id, held);
  closeAsGone(core.db, set.id, ["taken_back", "announced"], core.clock.now() - JOB_WAIT_LIMIT_MS, core.clock.now());
  if (changed) {
    core.bus.publish();
    core.kick();
  }
  return outcome;
}

/**
 * A job that was announced is taken at once, as GitHub's own listener does, provided its repository is served.
 * From then on it is an assigned job. No such call is ever made for a job that arrived assigned.
 */
async function takeAnnounced(core: Core, setId: string, held: ScaleSetHeld): Promise<void> {
  const set = getScaleSet(core.db, setId);
  if (!set || held.session === null || set.holdCode !== null) return;
  const ids = listScaleSetJobs(core.db, setId, "announced").flatMap((job) => (job.requestId !== null && job.requestId !== "0" ? [job.requestId] : []));
  if (ids.length === 0) return;
  const taken = await core.scaleSetPort!.acquireJobs(held.session, ids);
  if (!taken.ok) core.log.warn("scale_set_call_failed", { scaleSetId: setId, call: "acquire jobs", failure: taken.failure });
}

// ── The service: one loop per scale set ───────────────────────────────────────

export interface ScaleSetServiceDeps {
  /** Waits between turns. Rejects or resolves early when the signal fires. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  /** How often the service looks for scale sets that have no loop yet. */
  everyMs?: number;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

export function createScaleSetService(core: Core, deps: ScaleSetServiceDeps = {}) {
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const loops = new Map<string, Promise<void>>();
  let stop: AbortController | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function loop(setId: string, signal: AbortSignal): Promise<void> {
    /** Empty answers in a row that came sooner than the floor. */
    let quick = 0;
    while (!signal.aborted) {
      const began = core.monotonic();
      const outcome = await stepScaleSet(core, setId);
      if (outcome === "stopped") return;
      if (outcome === "waiting" || outcome === "failed") {
        const until = core.scaleSets.held.get(setId)?.nextAttemptAt ?? 0;
        // Jitter, so that several loops that failed together do not ask together.
        await sleep(Math.max(250, until - core.clock.now()) * (1 + random() * 0.2), signal);
        continue;
      }
      if (outcome === "message") quick = 0;
      const took = core.monotonic() - began;
      // Nothing came, and sooner than a held poll could: wait before asking again, longer each time it repeats.
      // A turn that brought a message, or ended its poll to send another number, never waits longer than the floor.
      if (took >= POLL_FLOOR_MS) {
        if (outcome === "polled") quick = 0;
        continue;
      }
      if (outcome === "polled") quick++;
      const wait = outcome === "polled" ? quickPollWaitMs(quick) * (1 + random() * 0.2) : POLL_FLOOR_MS - took;
      await sleep(wait, signal);
    }
  }

  function ensure(): void {
    if (!stop || !core.scaleSetPort) return;
    for (const set of listScaleSets(core.db)) {
      if (loops.has(set.id)) continue;
      const status = scaleSetStatus(core, set);
      if (!status.listens && set.sessionId === null && set.removeRequestedAt === null) continue;
      const running = loop(set.id, stop.signal).finally(() => loops.delete(set.id));
      loops.set(set.id, running);
    }
  }

  return {
    /** One turn for one scale set. What a test drives. */
    step: (setId: string) => stepScaleSet(core, setId),
    /** One turn for every scale set there is, in order. */
    async stepAll(): Promise<Record<string, StepOutcome>> {
      const outcomes: Record<string, StepOutcome> = {};
      for (const set of listScaleSets(core.db)) outcomes[set.id] = await stepScaleSet(core, set.id);
      return outcomes;
    },
    start() {
      if (!core.scaleSetPort || stop) return;
      stop = new AbortController();
      ensure();
      timer = setInterval(ensure, deps.everyMs ?? 5_000);
    },
    /** Shutdown: every poll is ended and every session closed at GitHub, so that the next start has none to wait for. */
    async shutdown(): Promise<void> {
      if (timer) clearInterval(timer);
      timer = null;
      stop?.abort();
      stop = null;
      for (const set of listScaleSets(core.db)) {
        const held = core.scaleSets.held.get(set.id);
        if (held?.poll) {
          held.renewing = true;
          held.poll.abort(new Error("shutdown"));
        }
      }
      await Promise.all([...loops.values()]);
      for (const set of listScaleSets(core.db)) {
        if (set.sessionId !== null) await closeSession(core, getScaleSet(core.db, set.id)!, core.scaleSets.held.get(set.id));
      }
    },
  };
}

export type ScaleSetService = ReturnType<typeof createScaleSetService>;
