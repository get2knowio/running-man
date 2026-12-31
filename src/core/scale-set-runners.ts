/**
 * A scale set's runners at GitHub (011, contracts/scale-set-session.md §4 and §8).
 *
 * A runner started for a scale set is in the organization's REST runner list, so everything that reads the list
 * goes on working for it. What changes its registration does not go through REST: a one-job configuration is
 * asked for, and a registration removed, through the scale-set interface and nowhere else. Every REST path that
 * would remove a registration asks `ofScaleSet` first and comes here.
 */
import type { Runner } from "../db/runners";
import { getScaleSet, getScaleSetJob, takenBackSince } from "../db/scale-sets";
import type { ScaleSetPort } from "../github/scale-sets";
import type { JitRegistration } from "../github/client";
import type { Core } from "./context";
import { checkGuards } from "./scale-set-guards";
import { holdScaleSet, placeOfScaleSet } from "./scale-sets";

export const ofScaleSet = (runner: Pick<Runner, "scaleSetId">): boolean => runner.scaleSetId !== null;

/**
 * `removed`: GitHub no longer has the registration (gone counts). `busy`: a job is running on it, so it stays.
 * `unknown`: not answered, refused, or scale sets are switched off — nothing is assumed, and REST is not used instead.
 */
export type Removal = "removed" | "busy" | "unknown";

/** Refusals in a row, per scale set, of a removal GitHub answered but did not carry out. */
export const REMOVAL_REFUSALS_BEFORE_HOLD = 5;
const refusals = new WeakMap<ScaleSetPort, Map<string, number>>();

/** Removes a scale-set runner's registration: the only place that does. */
export async function removeScaleSetRegistration(core: Core, runner: Runner): Promise<Removal> {
  // With the switch off, what is left of a scale set is still taken away through this interface (`scale-set-off.ts`).
  const port = core.scaleSetPort ?? core.scaleSetWindDown;
  const set = runner.scaleSetId === null ? null : getScaleSet(core.db, runner.scaleSetId);
  const found = set ? placeOfScaleSet(core, set) : null;
  // Never claimed: nothing was ever asked of GitHub for it.
  if (runner.githubRunnerId === null && runner.launchClaimedAt === null) return "removed";
  if (!port || !set || !found) return "unknown";
  let id = runner.githubRunnerId;
  // GitHub may have registered a claimed runner although its answer never arrived.
  if (id === null) {
    const named = await port.findScaleSetRunner(found.place, runner.name);
    if (!named.ok) return "unknown";
    if (named.value === null) return "removed";
    id = named.value.id;
  }
  const answer = await port.removeScaleSetRunner(found.place, id);
  const counts = refusals.get(port) ?? new Map<string, number>();
  refusals.set(port, counts);
  if (answer.ok) {
    counts.delete(set.id);
    return answer.value;
  }
  core.log.warn("scale_set_call_failed", { scaleSetId: set.id, call: "remove runner", failure: answer.failure });
  // GitHub answered and would not: after a few times a person has to look. Silence and limits are waited out.
  if (answer.failure === "unexpected" || answer.failure === "conflict") {
    const times = (counts.get(set.id) ?? 0) + 1;
    counts.set(set.id, times);
    if (times >= REMOVAL_REFUSALS_BEFORE_HOLD) holdScaleSet(core, set, "removal_refused", runner.name);
  }
  return "unknown";
}

/** Whether GitHub still has the registration, asked through the scale-set interface. null: not answered. */
export async function scaleSetRunnerExists(core: Core, runner: Runner): Promise<boolean | null> {
  const port = core.scaleSetPort ?? core.scaleSetWindDown;
  const set = runner.scaleSetId === null ? null : getScaleSet(core.db, runner.scaleSetId);
  const found = set ? placeOfScaleSet(core, set) : null;
  if (!port || !found || runner.githubRunnerId === null) return null;
  const answer = await port.getScaleSetRunner(found.place, runner.githubRunnerId);
  return answer.ok ? answer.value !== null : null;
}

/**
 * Jobs GitHub counts as assigned to the set and that still need a runner or have one: its last count, less the
 * jobs that count still includes although their runner has ended here. A host says that its runner is over
 * before the message that the job completed has been read, and a runner started on the count as it stood then
 * would be one too many. Known only while a session is held.
 */
export function assignedNow(core: Core, setId: string): number | null {
  const held = core.scaleSets.held.get(setId);
  const set = getScaleSet(core.db, setId);
  if (!set || !held || held.session === null || set.statistics === null) return null;
  // Told as running on a runner that has since ended, and not yet told as completed.
  const over = core.db
    .query<{ n: number }, [string]>(
      `SELECT COUNT(*) AS n FROM scale_set_jobs j JOIN runners r ON r.id = j.runner_id
       WHERE j.scale_set_id = ? AND j.state = 'running' AND r.state IN ('finished','failed')`
    )
    .get(setId)!.n;
  // Took a job, as REST showed, and ended since the count was read, before any message named it.
  const unseen = core.db
    .query<{ n: number }, [string, number]>(
      `SELECT COUNT(*) AS n FROM runners r WHERE r.scale_set_id = ?1 AND r.state IN ('finished','failed') AND r.job_id IS NOT NULL AND r.ended_at >= ?2
         AND NOT EXISTS (SELECT 1 FROM scale_set_jobs j WHERE j.scale_set_id = ?1 AND j.runner_id = r.id)`
    )
    .get(setId, set.statisticsAt ?? 0)!.n;
  return Math.max(0, set.statistics.assigned - over - unseen);
}

/** The set's runners that hold or are about to hold a registration, other than this one. */
/**
 * The set's other runners that a job is already spoken for: registered, or claimed before this one (the same
 * moment: the one recorded first). Not one that claimed after this one and is not registered yet: two claims that
 * arrive together would otherwise each count the other and both be refused, for a job that is there for one of
 * them. The order is the same from both sides, so exactly as many pass as there are jobs.
 */
const claimedOthers = (core: Core, setId: string, runnerId: string): number =>
  core.db
    .query<{ n: number }, [string, string]>(
      `SELECT COUNT(*) AS n FROM runners o LEFT JOIN runners me ON me.id = ?2
       WHERE o.scale_set_id = ?1 AND o.id <> ?2 AND o.state NOT IN ('finished', 'failed') AND o.launch_claimed_at IS NOT NULL
         AND (o.github_runner_id IS NOT NULL OR me.launch_claimed_at IS NULL OR o.launch_claimed_at < me.launch_claimed_at
              OR (o.launch_claimed_at = me.launch_claimed_at AND o.rowid < me.rowid))`
    )
    .get(setId, runnerId)!.n;

/** With `SCALE_SET_CLAIM_AFTER_TAKE_BACK=register`: how long after a take-back a runner may still register for the job's return. */
export const REGISTER_FOR_TAKEN_BACK_MS = 15 * 60_000;

export type ClaimRefusal = { code: string; reason: string; retry: boolean };

/**
 * Asked at the claim, immediately before a one-job configuration is requested: everything is read again, and the
 * count that started this runner is looked at again, since the job may have been cancelled or taken back since.
 * Returns why nothing may be registered, or null.
 */
export async function scaleSetClaimRefusal(core: Core, runner: Runner): Promise<ClaimRefusal | null> {
  const set = runner.scaleSetId === null ? null : getScaleSet(core.db, runner.scaleSetId);
  if (!core.scaleSetPort) return { code: "scale_sets_off", reason: "scale_sets_off: Scale sets are switched off, so no runner was registered.", retry: false };
  if (!set || set.removedAt !== null || set.removeRequestedAt !== null) return { code: "scale_set_removed", reason: "scale_set_removed: The scale set is being removed, so no runner was registered.", retry: false };
  const guards = await checkGuards(core, set.id, true);
  core.scaleSets.guards.set(set.id, { at: core.clock.now(), ok: guards.ok });
  if (!guards.ok) {
    if (guards.kind === "unknown") return { code: "github_unavailable", reason: `github_unavailable: The scale set could not be checked, so no runner was registered. ${guards.detail}`, retry: true };
    return { code: guards.code, reason: `scale_set_held: The scale set is not as Running Man left it (${guards.code.replace(/_/g, " ")}), so no runner was registered.`, retry: false };
  }
  const assigned = assignedNow(core, set.id);
  if (assigned === null) return { code: "not_listening", reason: "not_listening: No session is held for the scale set, so nobody knows whether a job still waits. No runner was registered.", retry: true };
  const others = claimedOthers(core, set.id, runner.id);
  if (assigned - others >= 1) return null;
  // GitHub counts no job for this runner at this moment: its job was cancelled, or taken back and not assigned again.
  // By the run reported on 2026-12-30 a job taken back is assigned again within 0 to 2 seconds while the capacity
  // allows, and this runner's slot is in the capacity: so a runner that is late for an assignment finds its job
  // assigned again and passes the count above, whatever this setting says. What is left for the setting is the
  // moment between the two messages, and a job that was cancelled. There a registration would be a guess — a
  // cancelled job and a take-back look the same — and the cost of refusing is one more launch for the job when it
  // is assigned again. So by default nothing is registered. `register` is for a GitHub that assigns again only
  // after a delay (the stand-in can play it): then a runner may wait, for a job taken back in the last quarter of an hour.
  const takenBack = takenBackSince(core.db, set.id, core.clock.now() - REGISTER_FOR_TAKEN_BACK_MS);
  if (core.config.scaleSets.claimAfterTakeBack === "register" && assigned + takenBack - others >= 1) return null;
  return { code: "no_job_assigned", reason: "no_job_assigned: The job this runner was started for is no longer assigned to the scale set, so no runner was registered.", retry: false };
}

/** The one-job configuration, through the scale-set interface. Held only for the answer to the claim. */
export async function scaleSetRegistration(core: Core, runner: Runner): Promise<{ ok: true; value: JitRegistration } | { ok: false; refused: boolean; failure: string }> {
  const set = getScaleSet(core.db, runner.scaleSetId!)!;
  const found = placeOfScaleSet(core, set);
  if (!core.scaleSetPort || !found || set.githubId === null) return { ok: false, refused: true, failure: "gone" };
  const answer = await core.scaleSetPort.generateScaleSetJitConfig(found.place, set.githubId, { name: runner.name });
  if (answer.ok) return answer;
  core.log.warn("scale_set_call_failed", { scaleSetId: set.id, call: "one-job configuration", failure: answer.failure });
  if (answer.failure === "unexpected") holdScaleSet(core, set, "not_understood", "The answer to a request for a one-job configuration could not be read.");
  return { ok: false, refused: answer.failure === "not_permitted" || answer.failure === "gone" || answer.failure === "conflict" || answer.failure === "unexpected", failure: answer.failure };
}

/** The job a scale set's runner is running, as the messages told: what the "For" column and Activity show. */
export function jobOfRunner(core: Pick<Core, "db">, runner: Pick<Runner, "id" | "scaleSetId">) {
  if (runner.scaleSetId === null) return null;
  const row = core.db.query<{ message_job_id: string }, [string, string]>("SELECT message_job_id FROM scale_set_jobs WHERE scale_set_id = ? AND runner_id = ? ORDER BY last_seen_at DESC LIMIT 1").get(runner.scaleSetId, runner.id);
  return row ? getScaleSetJob(core.db, runner.scaleSetId, row.message_job_id) : null;
}
