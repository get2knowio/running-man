/**
 * The places of a kind that are free at this instant, and the assigned jobs that wait for one (011).
 *
 * Read by three things that must agree: the plan for scale sets, the capacity step when it decides whether a
 * standing runner may be started, and a scale set's loop at the moment it sends its number to GitHub. Everything
 * here reads the database and memory and awaits nothing, so a caller that launches straight after has decided on
 * what is true at the launch.
 */
import type { PlanHost } from "../../shared/scale-plan";
import { getActiveHost, type Host } from "../db/hosts";
import { listSlotRunners } from "../db/runners";
import { accountLiveRunners, accountMaximum, listScaleSets, liveRunners, type ScaleSet } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import type { Core } from "./context";
import { isLaunchable, makesRoomForTest, offeringState } from "./offerings";
import { launchGate } from "./reconcile";
import { assignedNow } from "./scale-set-runners";
import { scaleSetStatus } from "./scale-sets";

/** What a capacity step found is used for this long by the plan; an older finding says nothing. */
export const ROOM_FRESH_MS = 30_000;

/**
 * Whether a runner of the kind may be started on the host at this instant, by everything the capacity step itself
 * holds a start to: the operator's desired state, a hold on the offering, a macOS host making room for a test
 * guest, and the launch gate — which closes for an update of the host's worker (009 increment B: draining, and
 * while it restarts) and for a kind held by its own measurements (013, 005).
 */
export function mayStartNow(core: Core, host: Host, kind: string): boolean {
  const state = offeringState(core.db, host.id, kind);
  if (!state || !isLaunchable(state) || makesRoomForTest(state)) return false;
  const { capacity } = state;
  if (!capacity.enabled || capacity.drainRequestedAt !== null || capacity.holdKind !== null) return false;
  return launchGate(core, host, kind) === null;
}

/**
 * The free slots of each host offering of a kind now: what its capacity step found, less what has been taken
 * since. `fresh: false` also takes a finding older than `ROOM_FRESH_MS`: for a check that may only lower a number.
 */
export function roomNow(core: Core, kind: string, options: { fresh?: boolean } = {}): PlanHost[] {
  const hosts: PlanHost[] = [];
  const now = core.monotonic();
  let order = 0;
  for (const room of core.scaleSets.room.values()) {
    if (room.offering !== kind) continue;
    order++;
    const host = getActiveHost(core.db, room.hostId);
    if (!host || !room.available || (options.fresh !== false && now - room.at > ROOM_FRESH_MS)) continue;
    // What the capacity step found may be a few seconds old, and a slot is promised to GitHub on it. Read again
    // here, from the database and with nothing awaited: a host that has since been drained for an update of its
    // worker, or drained, stopped or held by anybody, offers no slot from this moment, not from its next step.
    if (!mayStartNow(core, host, kind)) continue;
    const taken = Math.max(0, listSlotRunners(core.db, room.hostId, kind).length - room.occupied);
    hosts.push({ hostId: room.hostId, order, free: Math.max(0, room.free - taken), busy: room.busy });
  }
  return hosts;
}

/**
 * Whether a runner of the kind could be started on the host at this instant: its last capacity step found it able
 * to (in contact, reconciled, its check passed), and nothing has closed it since (`mayStartNow`). A host whose
 * step has not run in this process yet — the first seconds after a start — is not one.
 */
export function startsRunnersNow(core: Core, hostId: string, kind: string): boolean {
  const room = core.scaleSets.room.get(`${hostId}/${kind}`);
  if (!room || !room.available) return false;
  const host = getActiveHost(core.db, hostId);
  return host !== null && mayStartNow(core, host, kind);
}

/**
 * The scale set's live runners that stand on a host where another runner of its kind could be started now: the
 * ones GitHub may count on. A runner on a host that is draining for an update of its worker, held, drained,
 * stopped, out of contact or not ready finishes its job and is not followed by another there, so its slot is
 * not one GitHub may give the next job on — not while it runs, and not at the instant it ends (issue #298:
 * REPORTED 2027-01-01, a job was assigned in that instant to a host still draining).
 */
export function runnersToCount(core: Core, set: Pick<ScaleSet, "id" | "offering">): number {
  const rows = core.db
    .query<{ host_id: string; n: number }, [string]>("SELECT host_id, COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed') GROUP BY host_id")
    .all(set.id);
  return rows.reduce((sum, row) => sum + (startsRunnersNow(core, row.host_id, set.offering) ? row.n : 0), 0);
}

/** Free slots of a kind at this instant over the hosts, one host left out when named. */
export function freeNow(core: Core, kind: string, options: { fresh?: boolean; except?: string } = {}): number {
  return roomNow(core, kind, options).reduce((sum, host) => sum + (host.hostId === options.except ? 0 : host.free), 0);
}

/**
 * Jobs GitHub has assigned to the scale sets of a kind that have no runner and that a runner would be started for
 * the moment a slot is free: its scale set is being served (or only lacks a host that can start one), its launches are not waiting out a delay of their
 * own, and its organization is under its maximum. A slot of the kind is theirs before it is a standing runner's
 * or anybody's offer (the owner's rule of 2026-12-31: an assigned job is never left waiting while a place of its
 * kind is free).
 */
export function owedOfKind(core: Core, kind: string, now: number): number {
  let owed = 0;
  const room = new Map<number, number>();
  for (const set of listScaleSets(core.db)) {
    // `no_host` too: what makes it so is the very host whose slots are being given out. A host that comes back from
    // a drain or a hold has its capacity step before the scale sets are planned, and the job that waited through it
    // comes before the standing runners that left with the drain.
    const state = set.offering === kind ? scaleSetStatus(core, set).state : null;
    if (state !== "listening" && state !== "no_host") continue;
    const assigned = assignedNow(core, set.id);
    if (assigned === null) continue;
    const trouble = core.scaleSets.startTrouble.get(set.id);
    if (trouble && now < trouble.notBefore) continue;
    const account = getTarget(core.db, set.targetId)?.installationId;
    if (account === undefined) continue;
    if (!room.has(account)) {
      const max = accountMaximum(core.db, account);
      room.set(account, max === null ? Infinity : Math.max(0, max - accountLiveRunners(core.db, account)));
    }
    const mine = Math.min(room.get(account)!, Math.max(0, assigned - liveRunners(core.db, set.id)));
    room.set(account, room.get(account)! - mine);
    owed += mine;
  }
  return owed;
}
