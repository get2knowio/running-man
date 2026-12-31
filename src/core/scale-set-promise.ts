/**
 * What GitHub has been promised (011, slice B2): for each scale set, the capacity last sent to it that it may
 * still act on, and how much of it no runner of the scale set stands for yet. A slot promised this way is not
 * given to anybody else — another scale set or a standing runner — before the lower number has gone out.
 *
 * ONLY FOR `SCALE_SET_OFFER=one_at_a_time`, which is not the default (the owner relaxed the rule on 2026-12-31:
 * research.md R28). Under the default, `all`, nothing here is read: no place is held for a number.
 *
 * KNOWN GAPS of this option, found in review and deliberately left open (docs/scale-sets.md, "The stricter
 * option"): the three bounds below give a number up on a timer, while GitHub may still hold it — after a poll
 * that carried the lower number failed (`OFFER_HANDOVER_MS`), after a session was lost (`OFFER_STALE_MS`), and
 * after two minutes without an answer (`OFFER_UNHEARD_MS`); and a remembered session that is closed at a restart
 * gives its number up before the new session's first totals say whether a job was given on it meanwhile.
 */
import { listScaleSets, liveRunners, type ScaleSet } from "../db/scale-sets";
import type { Core } from "./context";

/**
 * A capacity that was replaced by a lower one counts as still standing at GitHub for this long: a job given
 * against the higher number just before is read with the answer to the new poll, and the slot is not promised
 * to another scale set before that.
 */
export const OFFER_HANDOVER_MS = 2_000;
/** What a scale set that has lost its session last reported counts for this long; after that it is taken to stand for nothing. */
export const OFFER_STALE_MS = 60_000;
/** A session that is held and has had no answer from GitHub for this long (a poll is held for 50 seconds) counts as promising nothing. */
export const OFFER_UNHEARD_MS = 120_000;
/**
 * The capacity GitHub was last sent for a scale set and may still act on (011 slice B2). Null: none stands — its
 * session was closed, or was lost long enough ago. A lower number counts only once it has been out for
 * `OFFER_HANDOVER_MS`.
 */
export function standingCapacity(core: Core, set: ScaleSet, now: number): number | null {
  if (set.sessionId === null || set.capacityReported === null) return null;
  const held = core.scaleSets.held.get(set.id);
  if (!held || held.session === null) {
    const since = set.sessionLostAt ?? set.lastHeardAt;
    // Counted from this process's own start at the earliest (as `heardSince` does for a host's silence, #128): the
    // time the server was down is not time in which the number stopped standing. A server that was killed left its
    // session open at GitHub with this number on it (reported 2026-12-30: such a session outlives a minute); the
    // number is given up when that session is closed or replaced, or when this process has itself been up for the
    // whole bound without managing either — never because the clock moved while nothing ran.
    return since !== null && now - Math.max(since, core.startedAt) < OFFER_STALE_MS ? set.capacityReported : null;
  }
  // A loop that has not been answered for two polls' time is in trouble and says so on its line; its number is not
  // let stand in the way of everybody else for ever. Both times are this process's own and are measured by a clock
  // that only goes forward: a step of the wall clock, or a machine that slept, ends no promise.
  const mono = core.monotonic();
  if (held.heardAt !== undefined && mono - held.heardAt >= OFFER_UNHEARD_MS) return null;
  const before = held.loweredFrom != null && held.loweredAt !== undefined && mono - held.loweredAt < OFFER_HANDOVER_MS ? held.loweredFrom : 0;
  return Math.max(set.capacityReported, before);
}

/** Runners GitHub may still be given jobs for by the scale sets of a kind: over all of them, capacity standing − live runners. */
export function promisedOfKind(core: Core, kind: string, now: number): number {
  let promised = 0;
  for (const set of listScaleSets(core.db)) {
    if (set.offering !== kind) continue;
    const standing = standingCapacity(core, set, now);
    if (standing !== null) promised += Math.max(0, standing - liveRunners(core.db, set.id));
  }
  return promised;
}
