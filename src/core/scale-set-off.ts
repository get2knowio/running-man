/**
 * Scale sets switched off while some are recorded (011, review finding S4).
 *
 * Off means: nothing is created, listened to, offered or started, no route of the feature answers and the Actions
 * service is not asked about anything. One thing is still owed, once: what being on left behind must not stay held.
 * So with the switch off and scale sets recorded, and only then,
 *   - a session whose id is remembered is closed at GitHub (the server that was stopped properly closed it itself;
 *     one that was killed could not);
 *   - a runner of a scale set that is registered and has no job is withdrawn, through the scale-set interface, as
 *     it would have been; one that is running a job finishes it; one that never registered is refused at its claim.
 * When neither is left, nothing more is asked, for as long as the switch stays off.
 *
 * DECIDED: off leaves the scale sets themselves at GitHub. Deleting them would break every workflow that names
 * one, for a switch that may be set back the next minute. The operator is told which are left and how to remove
 * them: at the start, in the log, and at the top of the home page.
 */
import { listActiveRunners } from "../db/runners";
import { appendScaleSetEvent, listScaleSets, updateScaleSet, type ScaleSet } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import { retire } from "./capacity";
import type { Core } from "./context";
import { placeOfScaleSet } from "./scale-sets";

/** A session that GitHub would not let be closed is asked about again no sooner than this. */
export const OFF_RETRY_MS = 60_000;
const askedAt = new WeakMap<object, Map<string, number>>();

/** Scale sets that are still at GitHub, as far as is recorded: created there, and not removed. */
export const leftAtGitHub = (core: Pick<Core, "db">): ScaleSet[] => listScaleSets(core.db).filter((set) => set.githubId !== null);

/** One line for each, for the log and the home page: where it is, and what it is called. No id of GitHub's. */
export function leftAtGitHubView(core: Pick<Core, "db">): Array<{ id: string; account: string; name: string }> {
  return leftAtGitHub(core).map((set) => ({ id: set.id, account: getTarget(core.db, set.targetId)?.account ?? "", name: set.name }));
}

export const LEFT_AT_GITHUB_ACTION = "Set SCALE_SETS=true again, press Remove on each, wait until it is gone, then switch off.";

/** Whether being on left anything held: a session whose id is remembered, or a runner of a scale set that has not ended. Reads the database; asks nothing. */
export const somethingLeftHeld = (core: Pick<Core, "db">): boolean =>
  core.db.query("SELECT 1 FROM scale_sets WHERE session_id IS NOT NULL AND removed_at IS NULL LIMIT 1").get() !== null ||
  core.db.query("SELECT 1 FROM runners WHERE scale_set_id IS NOT NULL AND state NOT IN ('finished','failed') LIMIT 1").get() !== null;

/** Runs in the reconciler's pass while the switch is off. Asks nothing unless something is left to take away. */
export async function windDownScaleSets(core: Core): Promise<void> {
  const port = core.scaleSetWindDown;
  if (!port || core.scaleSetPort) return;
  const sets = listScaleSets(core.db);
  if (sets.length === 0) return;
  const asked = askedAt.get(core.scaleSets) ?? new Map<string, number>();
  askedAt.set(core.scaleSets, asked);
  const now = core.monotonic();

  for (const set of sets) {
    if (set.sessionId === null || set.githubId === null) continue;
    const found = placeOfScaleSet(core, set);
    if (!found) continue;
    const last = asked.get(set.id);
    if (last !== undefined && now - last < OFF_RETRY_MS) continue;
    asked.set(set.id, now);
    const closed = await port.closeSession(found.place, set.githubId, set.sessionId);
    if (!closed.ok) {
      core.log.warn("scale_set_call_failed", { scaleSetId: set.id, call: "close session", failure: closed.failure });
      continue;
    }
    updateScaleSet(core.db, set.id, { sessionId: null, sessionSince: null, sessionLostAt: core.clock.now() });
    appendScaleSetEvent(core.db, set.id, "session_closed", core.clock.now(), null, { switchedOff: true });
    core.log.info("scale_set_session_closed", { scaleSetId: set.id, switchedOff: true });
    asked.delete(set.id);
  }

  // Registered and idle: nobody will give it a job any more. `retire` asks through the scale-set interface, and a
  // runner GitHub says is running a job is left to finish it.
  for (const runner of listActiveRunners(core.db)) {
    if (runner.scaleSetId === null || runner.retireRequestedAt !== null || runner.state !== "waiting") continue;
    await retire(core, runner.id, "no_job_assigned");
  }
}
