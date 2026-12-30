/**
 * Applies `planScaleSets` (011, data-model.md): for which scale set a runner is started, on which host, and what
 * each scale set reports to GitHub as its capacity. Runs in the reconciler's pass, after every host's capacity
 * step, with the slots the standing runners left free.
 *
 * A runner is started only for a job GitHub counts as assigned to the scale set and that no runner of the set
 * already answers for. The count is read again at the claim. Nothing here asks GitHub anything except to remove
 * the registration of a runner no job is left for.
 */
import { planScaleSets, type OfferRule, type PlanHost, type PlanSet } from "../../shared/scale-plan";
import { getActiveHost } from "../db/hosts";
import { getRunner, listSlotRunners, type Runner } from "../db/runners";
import { appendScaleSetEvent, getScaleSet, LAST_ASSIGNMENT, listScaleSets, liveRunners, noticeNoRunner, updateScaleSet, type ScaleSet } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import { retire } from "./capacity";
import type { Core } from "./context";
import { offeringState } from "./offerings";
import { assignedNow } from "./scale-set-runners";
import { renewPoll } from "./scale-set-session";
import { scaleSetStatus } from "./scale-sets";
import { launchRunner } from "./start";

/** How free slots are offered to several scale sets of a kind. With one, as in this release, every rule gives the same. */
export const OFFER_RULE: OfferRule = "all_then_turns";
export const OFFER_DWELL_MS = 60_000;
/** What a capacity step found is used for this long; an older finding says nothing. */
export const ROOM_FRESH_MS = 30_000;
/** A host whose launch for a scale set was not claimed is passed over for this long, while another host has room. */
export const AVOID_HOST_MS = 10 * 60_000;
/** A launch for a scale set that ended without a registration delays the next one: 5 s, 10 s … 5 min. */
export const START_DELAY_FIRST_MS = 5_000;
export const START_DELAY_MAX_MS = 5 * 60_000;

const liveOf = (core: Core, setId: string): Runner[] =>
  core.db
    .query<{ id: string }, [string]>("SELECT id FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed') ORDER BY created_at, rowid")
    .all(setId)
    .flatMap(({ id }) => getRunner(core.db, id) ?? []);

/** Launches for a scale set that ended before they held a registration, since its last runner that did: newest first. */
function noteStartTrouble(core: Core, set: ScaleSet, now: number): number | null {
  const rows = core.db
    .query<{ state: string; github_runner_id: number | null; ended_at: number | null; state_reason: string | null }, [string]>(
      "SELECT state, github_runner_id, ended_at, state_reason FROM runners WHERE scale_set_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 12"
    )
    .all(set.id);
  let failures = 0;
  let last: number | null = null;
  for (const row of rows) {
    if (row.state !== "failed" && row.state !== "finished") continue;
    // One that held a registration, or was let go because its job went away, says nothing against starting another.
    if (row.github_runner_id !== null || /^(no_job_assigned|stopped_|retired_)/.test(row.state_reason ?? "")) break;
    failures++;
    last ??= row.ended_at;
  }
  if (failures === 0 || last === null) {
    core.scaleSets.startTrouble.delete(set.id);
    return null;
  }
  const notBefore = last + Math.min(START_DELAY_MAX_MS, START_DELAY_FIRST_MS * 2 ** Math.min(failures - 1, 10));
  core.scaleSets.startTrouble.set(set.id, { failures, notBefore });
  return now < notBefore ? notBefore : null;
}

/** Hosts whose last launch for this kind's scale sets was never claimed. */
function unclaimedHosts(core: Core, kind: string, now: number): Set<string> {
  const rows = core.db
    .query<{ host_id: string }, [string, number]>(
      "SELECT DISTINCT host_id FROM runners WHERE scale_set_id IS NOT NULL AND offering = ? AND state = 'failed' AND launch_claimed_at IS NULL AND ended_at >= ? AND state_reason LIKE 'launch_expired%'"
    )
    .all(kind, now - AVOID_HOST_MS);
  return new Set(rows.map((row) => row.host_id));
}

/** The free slots of one host offering now: what its capacity step found, less what has been taken since. */
function roomNow(core: Core, kind: string, now: number): PlanHost[] {
  const hosts: PlanHost[] = [];
  let order = 0;
  for (const room of core.scaleSets.room.values()) {
    if (room.offering !== kind) continue;
    order++;
    const host = getActiveHost(core.db, room.hostId);
    if (!host || !room.available || now - room.at > ROOM_FRESH_MS) continue;
    const taken = Math.max(0, listSlotRunners(core.db, room.hostId, kind).length - room.occupied);
    hosts.push({ hostId: room.hostId, order, free: Math.max(0, room.free - taken), busy: room.busy });
  }
  return hosts;
}

/**
 * A job that sits assigned with no runner started is not a normal state: GitHub takes it back after about 300
 * seconds, assigns it again, and after the third assignment leaves it — while its run shows "queued" at GitHub
 * (reported 2026-12-30). Each assignment that has waited longer than the setting is written down once, and logged.
 */
function noteWaiting(core: Core, set: ScaleSet, now: number): boolean {
  const after = core.config.scaleSets.assignedNoticeMs;
  if (after <= 0) return false;
  const late = noticeNoRunner(core.db, set.id, now - after, now);
  for (const job of late) {
    const assignment = job.takeBacks + 1;
    appendScaleSetEvent(core.db, set.id, "no_runner", now, null, { assignment, seconds: Math.round((now - (job.assignmentSeenAt ?? job.firstSeenAt)) / 1000), last: assignment >= LAST_ASSIGNMENT, because: core.scaleSets.waitingBecause.get(set.id) ?? null });
    core.log.warn("scale_set_job_without_runner", { scaleSetId: set.id, assignment, last: assignment >= LAST_ASSIGNMENT });
  }
  return late.length > 0;
}

const excessSince = new WeakMap<object, Map<string, number>>();

export async function runScaleSetStep(core: Core): Promise<void> {
  if (!core.scaleSetPort) return;
  const now = core.clock.now();
  const sets = listScaleSets(core.db);
  const byKind = new Map<string, ScaleSet[]>();
  for (const set of sets) byKind.set(set.offering, [...(byKind.get(set.offering) ?? []), set]);
  let changed = false;

  for (const [kind, ofKind] of byKind) {
    // Everything below, up to the launches, reads the database and awaits nothing.
    const hosts = roomNow(core, kind, now);
    const avoid = unclaimedHosts(core, kind, now);
    const elsewhere = hosts.filter((host) => !avoid.has(host.hostId) && host.free > 0);
    const usable = elsewhere.length > 0 ? hosts.filter((host) => !avoid.has(host.hostId)) : hosts;
    const planSets: PlanSet[] = ofKind.map((set, index) => {
      const status = scaleSetStatus(core, set);
      const live = liveRunners(core.db, set.id);
      const assigned = assignedNow(core, set.id);
      const delayed = noteStartTrouble(core, set, now) !== null;
      const serving = status.serving && assigned !== null;
      const owed = serving ? Math.max(0, assigned - live) : 0;
      const owedSince = owed > 0 ? (set.owedSince ?? now) : null;
      if (owedSince !== set.owedSince) updateScaleSet(core.db, set.id, { owedSince });
      const target = getTarget(core.db, set.targetId)!;
      const last = core.db.query<{ at: number | null }, [string]>("SELECT MAX(created_at) AS at FROM runners WHERE scale_set_id = ?").get(set.id)?.at ?? null;
      return {
        id: set.id,
        accountId: target.installationId,
        order: index,
        // A scale set whose launches keep failing waits its own delay, and still reports what it holds.
        serving: serving && !delayed,
        notServing: serving ? (delayed ? "held" : null) : status.state === "no_host" ? "no_host" : status.state === "paused" ? "paused" : "held",
        assigned: assigned ?? 0,
        live,
        owedSince,
        lastStartedAt: last,
        offeredSince: set.offeredSince,
      };
    });
    const plan = planScaleSets({
      hosts: usable,
      sets: planSets,
      accounts: [...new Set(planSets.map((set) => set.accountId))].map((id) => ({ id, max: null, live: 0 })),
      now,
      offer: OFFER_RULE,
      dwellMs: OFFER_DWELL_MS,
      contendedSince: core.scaleSets.contendedSince.get(kind) ?? null,
    });
    core.scaleSets.contendedSince.set(kind, plan.contendedSince);

    for (const start of plan.starts) {
      const set = ofKind.find((candidate) => candidate.id === start.setId)!;
      const host = getActiveHost(core.db, start.hostId);
      const state = offeringState(core.db, start.hostId, kind);
      const target = getTarget(core.db, set.targetId);
      if (!host || !state?.known || !target) continue;
      launchRunner(core, host, state.known, "job", target, { id: set.id, name: set.name });
      changed = true;
    }
    for (const set of ofKind) {
      const before = `${core.scaleSets.capacity.get(set.id)}/${core.scaleSets.offered.get(set.id)}/${core.scaleSets.waitingBecause.get(set.id)}`;
      // What was just started is live now: the capacity never says less than what the scale set holds.
      core.scaleSets.capacity.set(set.id, Math.max(plan.capacity[set.id] ?? 0, liveRunners(core.db, set.id)));
      core.scaleSets.offered.set(set.id, plan.offeredTo[set.id] ?? 0);
      core.scaleSets.waitingBecause.set(set.id, plan.waitingBecause[set.id] ?? null);
      const offeredSince = plan.offeredSince[set.id] ?? null;
      if (offeredSince !== set.offeredSince) updateScaleSet(core.db, set.id, { offeredSince });
      if (before !== `${core.scaleSets.capacity.get(set.id)}/${core.scaleSets.offered.get(set.id)}/${core.scaleSets.waitingBecause.get(set.id)}`) changed = true;
      renewPoll(core, set.id);
    }
  }
  for (const set of sets) if (noteWaiting(core, set, now)) changed = true;
  if (changed) core.bus.publish();

  for (const set of sets) await withdrawUnneeded(core, set.id);
}

/**
 * A runner of a scale set that came online and has no job: its job was cancelled, or taken back and given to
 * nobody. Once GitHub has counted fewer assigned jobs than the set has runners for the configured time, the idle
 * ones beyond that count are withdrawn through the scale-set interface. 0 switches this off.
 */
async function withdrawUnneeded(core: Core, setId: string): Promise<void> {
  const after = core.config.scaleSets.idleWithdrawMs;
  const since = excessSince.get(core.scaleSets) ?? new Map<string, number>();
  excessSince.set(core.scaleSets, since);
  const set = getScaleSet(core.db, setId);
  const assigned = assignedNow(core, setId);
  if (!set || after <= 0 || assigned === null) {
    since.delete(setId);
    return;
  }
  const now = core.clock.now();
  const live = liveOf(core, setId);
  const excess = live.length - assigned;
  if (excess <= 0) {
    since.delete(setId);
    return;
  }
  const from = since.get(setId) ?? now;
  since.set(setId, from);
  if (now - from < after) return;
  // Only one that is online and idle, and has been for the whole time: never one a job may be on its way to.
  const idle = live.filter((runner) => runner.state === "waiting" && runner.retireRequestedAt === null && runner.stopRequestedAt === null && now - runner.stateChangedAt >= after);
  for (const runner of idle.slice(-excess)) await retire(core, runner.id, "no_job_assigned");
}
