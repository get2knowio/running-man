/**
 * The operator's desired state, and the control step that closes the gap
 * between it and what exists (003 research R1, R4-R6). The decision itself is
 * `planCapacity`; everything here is its I/O. Since 008 the step is taken for
 * one host, and within it for each of that host's offerings: no host's state
 * is read to decide anything for another.
 */
import { effectiveCapacity, isSlotCount, loweredTargets, planCapacity, wanted, type PlanRunner } from "../../shared/capacity";
import { isValidImageRef } from "../../shared/labels";
import { methodOf, usesEngine } from "../../shared/offerings";
import { listCovers } from "../../shared/protocol";
import { ownsRegistration } from "../../shared/reconcile";
import type { RetireReason, StartCause } from "../../shared/snapshot";
import { evaluateEngine, type EngineVerdict } from "../../shared/verification";
import {
  appendCapacityEvent,
  getAccessLoss,
  getCapacity,
  HOST_LIMIT,
  isLimitActor,
  lowerTarget,
  OFFERING_LIMIT,
  setDesiredCapacity,
  setDrainedConfirmed,
  type Capacity,
} from "../db/capacity";
import { appendRunnerEvent, listRunnerEvents } from "../db/events";
import { getActiveHost, isInContact, type Host } from "../db/hosts";
import { getRunner, isTerminal, listActiveRunners, listHostRunners, listSlotRunners, updateRunner, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import { placeKey, type ListedRunner, type Where } from "../github/client";
import { POOL } from "./backoff";
import { releaseHold } from "./hold";
import { isSettled, launchGate } from "./reconcile";
import { AppError, securityEvent, type Core } from "./context";
import { cancelUnlaunched, endRunner, placeOf, repoName, requestCleanup, retireRegistration, yieldToJob } from "./lifecycle";
import { errorMessage } from "./log";
import { effectiveOf, hostArch, hostMaximum, isLaunchable, makesRoomForTest, offeringState, offeringStates, sharesOf, toDemand, type OfferingState } from "./offerings";
import { launchRunner } from "./start";
import { updateHold } from "./update";
import { placeDeferred } from "./listing";

import { allocate, HYSTERESIS_MS, type Allocation, type StandingRunner } from "../../shared/allocation";
import { getTarget, listTargets } from "../db/targets";
import { waitingFor } from "./demand";
import { isPrimaryTarget, isSingle, targetStatus, UNREACHABLE_AFTER_MS } from "./targets";
import { ofScaleSet, removeScaleSetRegistration } from "./scale-set-runners";
import { promisedOfKind } from "./scale-set-promise";
import { freeNow, owedOfKind } from "./scale-set-room";
/** How long a host's own cleanup report may take before the server asks for it. */
export const CLEANUP_OVERDUE_MS = 60_000;
/** The least time between two attempts at a withdrawal that GitHub, having revoked access, may go on refusing. */
export const WITHDRAW_RETRY_MS = 15_000;

/** A listing of the repository's runners and when it was asked for; null when it could not be had. */
export type Listing = { at: number; runners: ListedRunner[] } | null;
/** The listing of any one place, asked for at most once in a pass. */
export type ListingOf = (where: Where) => Promise<Listing>;

/**
 * The places other than the primary repository in which a drain of this offering has runners to see gone:
 * each runner that was still there when the drain was asked for, and each whose registration is not yet
 * recorded as removed. A target that has been removed altogether has nothing left to ask about.
 */
export function drainPlaces(core: Core, hostId: string, offering: string, drainRequestedAt: number): Array<{ key: string; where: Where; account: string; runners: Runner[] }> {
  const primary = getSettings(core.db).repo?.id;
  const places = new Map<string, { key: string; where: Where; account: string; runners: Runner[] }>();
  for (const runner of listHostRunners(core.db, hostId, offering)) {
    if (runner.repoId === primary || runner.targetId === null) continue;
    if (isTerminal(runner.state) && runner.registrationRetired === true && (runner.endedAt ?? 0) < drainRequestedAt) continue;
    const target = getTarget(core.db, runner.targetId);
    if (!target || target.removedAt !== null) continue;
    const where = placeOf(core, runner);
    const key = placeKey(where);
    if (!places.has(key)) places.set(key, { key, where, account: target.account, runners: [] });
    places.get(key)!.runners.push(runner);
  }
  return [...places.values()];
}

/** What the host's engine report says, judged for the architecture the host offers. */
export const engineVerdict = (core: Pick<Core, "db">, host: Host): EngineVerdict | null =>
  host.engine ? evaluateEngine(host.engine.facts, host.engine.errors, hostArch(core.db, host)) : null;

/** How to change a maximum: said for the host it is about, by what was measured of it and never by its name. */
export function whereMaximumIsSet(host: Pick<Host, "os">): string {
  return host.os === "linux"
    ? "That limit is set on the host, with `running-man-worker limit <n>`."
    : "That limit is set on the Mac, with `running-man-worker limit <n>`.";
}

/** `PUT /api/hosts/:hostId/offerings/:os/:arch/:method/capacity`: states what should be true of one offering. Starts nothing itself. */
export function setDesired(core: Core, operator: string, hostId: string, offering: string, body: Record<string, unknown>): boolean {
  const { enabled, target } = body;
  if (
    (enabled === undefined && target === undefined) ||
    (enabled !== undefined && typeof enabled !== "boolean") ||
    (target !== undefined && typeof target !== "number")
  ) {
    throw new AppError(400, "invalid_request", "Send `enabled` (true or false), `target` (a number), or both.");
  }
  if (target !== undefined && !isSlotCount(target)) {
    throw new AppError(422, "invalid_target", "The capacity is a whole number from 1 to 8. To run nothing, Drain.");
  }
  const host = getActiveHost(core.db, hostId);
  if (!host) throw new AppError(404, "host_not_found", "No such host.");
  const states = offeringStates(core.db, host.id);
  const state = states.find((candidate) => candidate.key === offering);
  if (!state) throw new AppError(404, "offering_not_found", "This host has never reported that offering.");
  // Draining and lowering are always allowed: they start nothing.
  const asksForMore = enabled === true || (target !== undefined && target > state.capacity.target);
  if (asksForMore && state.known === null) {
    throw new AppError(409, "offering_not_supported", `This release cannot start runners for ${offering}. Nothing is started for it.`);
  }
  if (asksForMore && state.reported.withdrawnAt !== null) {
    throw new AppError(409, "offering_withdrawn", `${host.name} no longer offers ${offering}. What you set is kept for when it does.`);
  }
  const max = hostMaximum(host);
  const offeringMax = state.reported.offeringMax;
  if (target !== undefined && offeringMax !== null && target > offeringMax) {
    throw new AppError(409, "over_offering_maximum", `${host.name} allows at most ${offeringMax} of ${offering}.`, { max: offeringMax });
  }
  if (target !== undefined && target > max) {
    throw new AppError(409, "over_host_maximum", `${host.name} allows at most ${max}. ${whereMaximumIsSet(host)}`, {
      max,
      requested: target,
      others: 0,
    });
  }
  // The offerings of one host share its maximum (FR-021).
  const after = { ...toDemand(state), enabled: enabled ?? state.capacity.enabled, target: target ?? state.capacity.target };
  const others = states.filter((other) => other.key !== offering).reduce((sum, other) => sum + wanted(toDemand(other)), 0);
  if (asksForMore && wanted(after) + others > max) {
    throw new AppError(
      409,
      "over_host_maximum",
      `${host.name} allows at most ${max} runners in all, and its other offerings already have ${others}. ${whereMaximumIsSet(host)}`,
      { max, requested: wanted(after), others }
    );
  }
  if (enabled === true) {
    const { repo, runnerImage } = getSettings(core.db);
    if (!repo || !core.credentials.status().installed || !isValidImageRef(runnerImage)) {
      throw new AppError(409, "repo_not_selected", "Connect GitHub and add a private repository to serve first.");
    }
  }
  const occupied = listSlotRunners(core.db, host.id, offering).length;
  const changed = setDesiredCapacity(core.db, host.id, offering, { enabled, target }, operator, core.clock.now(), occupied);
  if (changed) {
    const now = getCapacity(core.db, host.id, offering);
    core.log.info("desired_state_changed", { hostId: host.id, offering, enabled: now.enabled, target: now.target });
    core.bus.publish();
  }
  return changed;
}

/**
 * `PUT /api/hosts/:hostId/capacity`: Drain or Resume every offering of one host. Resume
 * applies only to offerings that were started before and can be launched now; nothing is
 * ever started that the operator did not start.
 */
export function setHostDraining(core: Core, operator: string, hostId: string, drain: boolean): boolean {
  const host = getActiveHost(core.db, hostId);
  if (!host) throw new AppError(404, "host_not_found", "No such host.");
  let changed = false;
  for (const state of offeringStates(core.db, host.id)) {
    if (drain ? !state.capacity.enabled : state.capacity.enabled || !state.capacity.everEnabled || !isLaunchable(state)) continue;
    try {
      changed = setDesired(core, operator, host.id, state.key, { enabled: !drain }) || changed;
    } catch (error) {
      // An offering that would exceed the host's maximum stays drained; the rest resume.
      if (!(error instanceof AppError) || drain) throw error;
      if (error.code === "repo_not_selected") throw error;
    }
  }
  return changed;
}

/** Lowers what a fallen maximum no longer allows: each offering to its own and to the host's, the latest change first. */
function lowerTargets(core: Core, host: Host): boolean {
  const now = core.clock.now();
  const lowered = loweredTargets(hostMaximum(host), offeringStates(core.db, host.id).map(toDemand));
  for (const entry of lowered) {
    const cause = entry.cause === "offering-limit" ? OFFERING_LIMIT : HOST_LIMIT;
    if (lowerTarget(core.db, host.id, entry.offering, entry.limit, now, cause, entry.to)) {
      core.log.warn("limit_lowered_target", { hostId: host.id, offering: entry.offering, target: entry.to, cause });
    }
  }
  return lowered.length > 0;
}

/** Stores a lowered limit's effect on the targets. Called where a report is stored. `host` is as it was before the report. */
export function applyLocalMaximum(core: Core, host: Host, reported: number | null): boolean {
  const now = core.clock.now();
  if (reported !== host.maxRunners) {
    appendCapacityEvent(core.db, host.id, null, "limit_reported", now, { from: host.maxRunners, to: reported });
    core.log.info("limit_reported", { hostId: host.id, from: host.maxRunners, to: reported });
  }
  return lowerTargets(core, { ...host, maxRunners: reported });
}

/** Why the next launch in an enabled pool is a replacement rather than a first fill. */
function startCause(runners: Runner[], capacity: Capacity): StartCause {
  const since = runners.filter((r) => r.createdBy === POOL);
  const ended = since.filter((r) => r.endedAt !== null && r.endedAt >= capacity.updatedAt && r.retireRequestedAt === null);
  const replaced = since.filter((r) => r.startCause === "replacement" && r.createdAt >= capacity.updatedAt);
  return ended.length > replaced.length ? "replacement" : "fill";
}

const toPlanRunner = (core: Core, runner: Runner): PlanRunner => ({
  id: runner.id,
  state: runner.state,
  containerRemoved: runner.containerRemoved,
  createdAt: runner.createdAt,
  leaving:
    runner.retireRequestedAt !== null ||
    runner.stopRequestedAt !== null ||
    listRunnerEvents(core.db, runner.id).some((event) => event.type === "container_exited"),
  renamed: repoName(core, runner) !== runner.repoFullName,
});

/** Takes the runner's listener away from GitHub. Never the container: its host decides that. */
async function withdraw(core: Core, runnerId: string): Promise<void> {
  const runner = getRunner(core.db, runnerId)!;
  // Without an id the claim is still under way, and withdraws the registration itself.
  if (isTerminal(runner.state) || runner.registrationRetired === true || runner.githubRunnerId === null) return;
  const key = `withdraw:${runnerId}`;
  const failedAt = core.sent.get(key);
  if (failedAt !== undefined && core.clock.now() - failedAt < WITHDRAW_RETRY_MS) return;
  const place = placeOf(core, runner);
  // GitHub refuses this place or does not answer for it: asked again when its listing is, not once per runner and tick.
  if (placeDeferred(core, place)) return;
  let result;
  try {
    if (ofScaleSet(runner)) {
      // A scale set's runner is in this place's REST list, and its registration is not REST's to remove (011).
      const removal = await removeScaleSetRegistration(core, runner);
      if (removal === "unknown") {
        core.sent.set(key, core.clock.now());
        core.log.warn("retirement", { runnerId, outcome: "unknown" });
        return;
      }
      result = removal === "busy" ? ("busy" as const) : ("retired" as const);
    } else result = await core.github.retireIdleRunner(place, runner.githubRunnerId);
  } catch (error) {
    // Not knowing permits nothing; asked again at the next tick, or later when it may never be allowed.
    const target = runner.targetId === null ? null : getTarget(core.db, runner.targetId);
    const refused = target && !isPrimaryTarget(core, target) ? !targetStatus(core, target).serving : core.access.refusal() !== null;
    if (refused) core.sent.set(key, core.clock.now());
    core.log.warn("retirement", { runnerId, outcome: "unknown", error: errorMessage(error) });
    return;
  }
  const after = getRunner(core.db, runnerId)!;
  if (isTerminal(after.state) || after.retireRequestedAt === null) return;
  if (result === "busy") return yieldToJob(core, runnerId, "github");
  const now = core.clock.now();
  updateRunner(core.db, runnerId, { registrationRetired: true }, now);
  appendRunnerEvent(core.db, runnerId, "cleanup_registration", now, { retired: true });
  core.log.info("retirement", { runnerId, outcome: "withdrawn" });
  core.bus.publish();
}

/**
 * An idle runner whose target GitHub has refused or not answered for ten minutes cannot be withdrawn there.
 * Its container is stopped on its host and its slot freed for the other targets; the registration stays
 * listed as not confirmed removed, and is asked about again once GitHub answers (FR-048). A busy runner is left.
 */
async function stopUnanswered(core: Core, runnerId: string): Promise<void> {
  const runner = getRunner(core.db, runnerId)!;
  if (isTerminal(runner.state) || runner.state === "busy" || runner.retireRequestedAt === null || runner.registrationRetired === true) return;
  const target = runner.targetId === null ? null : getTarget(core.db, runner.targetId);
  if (!target || target.unreachableSince === null) return;
  const state = targetStatus(core, target).state;
  if (state !== "suspended" && state !== "unreachable") return;
  if (core.clock.now() - target.unreachableSince < UNREACHABLE_AFTER_MS) return;
  updateRunner(core.db, runnerId, { registrationRetired: false }, core.clock.now());
  appendRunnerEvent(core.db, runnerId, "cleanup_registration", core.clock.now(), { retired: false, reason: "target_unreachable" });
  await endRunner(core, runnerId, "finished", "target_unreachable: GitHub did not answer for this runner's account for 10 minutes, so it was stopped without its registration being confirmed removed.");
  if (isTerminal(getRunner(core.db, runnerId)!.state)) requestCleanup(core, runnerId);
  core.log.warn("retirement", { runnerId, outcome: "stopped_unanswered", targetId: target.id });
}

export async function retire(core: Core, runnerId: string, reason: RetireReason): Promise<void> {
  const runner = getRunner(core.db, runnerId)!;
  if (runner.state === "requested" || runner.state === "verifying") {
    cancelUnlaunched(core, runnerId, reason);
    return;
  }
  if (runner.state !== "starting" && runner.state !== "waiting") return;
  const now = core.clock.now();
  updateRunner(core.db, runnerId, { retireRequestedAt: now, retireReason: reason }, now);
  appendRunnerEvent(core.db, runnerId, "retire_requested", now, { reason });
  core.log.info("retirement", { runnerId, reason, outcome: "requested" });
  core.bus.publish();
  await withdraw(core, runnerId);
}

/**
 * An ended runner holds its slot until its host answers for its container. Asks
 * when that answer never came; one that says "failed" is left to the operator.
 */
function askAboutUnconfirmed(core: Core, host: Host): void {
  for (const runner of listSlotRunners(core.db, host.id)) {
    if (!isTerminal(runner.state) || runner.containerRemoved !== null || runner.cleanupRequestedAt !== null) continue;
    if (core.clock.now() - runner.stateChangedAt >= CLEANUP_OVERDUE_MS) requestCleanup(core, runner.id);
  }
}

/**
 * "Drained" is a confirmation, never an absence of news (003 research R6): GitHub
 * and a report from the host, made afterwards, must both say nothing of this
 * offering is left. Only this host's report and this offering's runners count.
 */
async function confirmDrain(core: Core, host: Host, offering: string, listing: Listing, listingOf?: ListingOf): Promise<void> {
  const capacity = getCapacity(core.db, host.id, offering);
  if (capacity.enabled || capacity.drainRequestedAt === null) return;
  const requestedAt = capacity.drainRequestedAt;

  const repoId = getSettings(core.db).repo?.id;
  const listedHere = (runner: Runner) => runner.repoId === repoId;
  const fresh = listing && listing.at >= requestedAt ? listing.runners : null;
  /**
   * A terminal runner against the listing of its own place: still listed is asked about again, no longer listed is gone.
   * Returns a promise only when GitHub is asked, so that nothing else waits a turn.
   */
  const settle = (runner: Runner, listed: ListedRunner[], at: number): Promise<unknown> | null => {
    // What changed since the listing was asked for, the next one tells.
    if (!isTerminal(runner.state) || runner.updatedAt > at) return null;
    const record = { name: runner.name, githubRunnerId: runner.githubRunnerId, claimed: runner.launchClaimedAt !== null, scaleSet: runner.scaleSetId !== null };
    if (listed.some((r) => ownsRegistration(r, [record]) !== null)) {
      // Recorded as removed, but GitHub still has it: ask again.
      if (runner.registrationRetired === true) updateRunner(core.db, runner.id, { registrationRetired: false }, core.clock.now());
      return retireRegistration(core, runner.id);
    }
    // Its removal failed, and GitHub no longer lists it: it is gone.
    if (runner.registrationRetired !== true) updateRunner(core.db, runner.id, { registrationRetired: true }, core.clock.now());
    return null;
  };
  if (listing && fresh) {
    // Ids and names mean something only in the runner's own place: the others are settled below, each against its own listing.
    for (const runner of listHostRunners(core.db, host.id, offering)) {
      const asked = listedHere(runner) ? settle(runner, fresh, listing.at) : null;
      if (asked) await asked;
    }
  }
  // Runners of other targets: each place answers for its own, and one that does not answer leaves the drain unconfirmed.
  const elsewhere: Array<{ runners: Runner[]; listed: ListedRunner[] | null }> = [];
  for (const place of drainPlaces(core, host.id, offering, requestedAt)) {
    const theirs = listingOf ? await listingOf(place.where) : null;
    const listed = theirs && theirs.at >= requestedAt ? theirs.runners : null;
    elsewhere.push({ runners: place.runners, listed });
    if (!theirs || !listed) continue;
    for (const runner of place.runners) {
      const asked = settle(getRunner(core.db, runner.id)!, listed, theirs.at);
      if (asked) await asked;
    }
  }

  // Everything below is read after the last await.
  const now = core.clock.now();
  const current = getCapacity(core.db, host.id, offering);
  const reported = getActiveHost(core.db, host.id);
  if (current.enabled || current.drainRequestedAt === null || !reported) return;
  const runners = listHostRunners(core.db, host.id, offering);
  const allEnded = runners.every((r) => isTerminal(r.state));
  const allCleaned = runners.every((r) => r.registrationRetired === true && r.containerRemoved === true);
  const lastEnded = Math.max(current.drainRequestedAt, ...runners.map((r) => r.endedAt ?? 0));
  const inventory = reported.inventory;
  const ours = new Set(runners.map((r) => r.id));
  const hostSaysEmpty =
    // The list must speak for this offering's own method; another method that cannot answer does not hold this drain.
    listCovers(inventory, methodOf(offering)) &&
    (reported.inventoryReportedAt ?? 0) > lastEnded &&
    // A container of another offering of the same host says nothing about this one.
    inventory!.runners.every((entry) => entry.container !== "running" || !isOfThisOffering(core, entry.runnerId, ours, host.id, offering));

  if (current.drainedConfirmedAt !== null) {
    if (!allEnded || !allCleaned || !hostSaysEmpty) {
      setDrainedConfirmed(core.db, host.id, offering, null);
      core.log.warn("drain_unconfirmed", { hostId: host.id, offering });
      core.bus.publish();
    }
    return;
  }
  const githubSaysEmpty =
    fresh !== null &&
    !fresh.some((listed) => runners.some((r) => listedHere(r) && (r.githubRunnerId === listed.id || r.name === listed.name))) &&
    // Every other place a runner of this drain was registered in has answered since, and lists none of them.
    elsewhere.every((place) => place.listed !== null && !place.listed.some((listed) => place.runners.some((r) => r.githubRunnerId === listed.id || r.name === listed.name)));
  if (!allEnded || !allCleaned || !hostSaysEmpty || !githubSaysEmpty || !isInContact(reported, now)) return;
  // A host that is back but has not reconciled has not yet been heard out.
  if (!isSettled(reported)) return;
  setDrainedConfirmed(core.db, host.id, offering, now);
  appendCapacityEvent(core.db, host.id, offering, "drained", now);
  core.log.info("drain_confirmed", { hostId: host.id, offering });
  core.bus.publish();
}

/**
 * Whether something running on the host counts against this offering's drain. A runner with a
 * record counts for the offering it was started for; one without a record is not known to be
 * of another offering, so it counts here, as it did when a host had one pool.
 */
function isOfThisOffering(core: Core, runnerId: string, ours: ReadonlySet<string>, hostId: string, offering: string): boolean {
  if (ours.has(runnerId)) return true;
  const record = getRunner(core.db, runnerId);
  return !record || record.hostId !== hostId || record.offering === offering;
}

/** Writes down that the repository stopped being one to serve, or is one again. Once per change, for each host. */
function noteAccess(core: Core, host: Host): void {
  const { accessOk } = core.access.current();
  const refusal = core.access.refusal();
  const recorded = getAccessLoss(core.db, host.id);
  const now = core.clock.now();
  const states = offeringStates(core.db, host.id);
  if (refusal && refusal !== recorded) {
    const unfinished = listSlotRunners(core.db, host.id).filter((r) => !isTerminal(r.state));
    if (!states.some((state) => state.capacity.enabled) && !unfinished.length) return;
    const busy = unfinished.filter((r) => r.state === "busy").length;
    appendCapacityEvent(core.db, host.id, null, "access_lost", now, { reason: refusal, withdrawing: unfinished.length - busy, busy });
    securityEvent(core, "repository_untrusted", { hostId: host.id, detail: { error: refusal } });
  } else if (accessOk === true && recorded !== null) {
    appendCapacityEvent(core.db, host.id, null, "access_restored", now);
    core.log.info("access_restored", { hostId: host.id });
    for (const state of states) {
      if (state.capacity.holdKind === "permission") releaseHold(core, host.id, state.key, "condition_changed");
    }
  } else return;
  core.bus.publish();
}

/** What one offering may hold: nothing new unless it is known and still offered. */

/**
 * One pass for one host: lower, launch, retire, confirm, for each of its offerings.
 * Safe to run at any time. Reads and writes nothing of any other host.
 */
export async function runCapacityStep(core: Core, hostId: string, listing: Listing = null, listingOf?: ListingOf): Promise<void> {
  const host = getActiveHost(core.db, hostId);
  if (!host) return;
  // With nothing but the one connected repository, every decision below is 0.6.1's.
  const single = isSingle(core);
  const targets = single ? [] : listTargets(core.db);
  lowerTargets(core, host);
  askAboutUnconfirmed(core, host);

  const before = offeringStates(core.db, host.id);
  const sharesBefore = sharesOf(host, before);
  const wantedInAll = before.reduce((sum, state) => sum + effectiveOf(state, sharesBefore.get(state.key) ?? 0), 0);
  const slots = listSlotRunners(core.db, host.id);
  // Ask about the repository when something could be launched, and keep asking while a
  // runner could take a job from it. A drain withdraws them whatever the answer.
  if (isInContact(host, core.clock.now()) && slots.length < wantedInAll) await core.access.refreshIfStale();
  else if (
    before.some((state) => state.capacity.enabled || state.capacity.drainRequestedAt === null) &&
    slots.some((r) => !isTerminal(r.state))
  ) {
    await core.access.watch();
  }

  // No await between deciding and launching.
  const current = getActiveHost(core.db, host.id);
  if (!current) return;
  noteAccess(core, host);
  const states = offeringStates(core.db, host.id);
  const shares = sharesOf(current, states);
  const inContact = isInContact(current, core.clock.now());
  const engineOk = engineVerdict(core, current)?.pass ?? null;
  const statuses = new Map(single ? [] : targets.map((target) => [target.id, targetStatus(core, target)]));
  // Several targets: the offering is served while any of them may be; each one's own trouble is settled by the allocation.
  const anyServing = [...statuses.values()].some((status) => status.serving);
  const anyUnknown = [...statuses.values()].some((status) => status.unknown);
  const accessOk = single ? core.access.current().accessOk : anyServing ? true : anyUnknown ? null : false;
  const untrusted = single ? core.access.refusal() !== null : accessOk === false;
  const active = single ? [] : listActiveRunners(core.db);

  // Held for an update of its worker: emptied as a drained host is, without the operator's desired state being written.
  const updating = updateHold(core, host.id) !== null;
  for (const state of states) {
    const { key, capacity } = state;
    const launchable = isLaunchable(state);
    const gate = launchGate(core, current, key);
    const planInput = {
      enabled: capacity.enabled && launchable && !updating,
      // An offering the host no longer reports is emptied as a drained one is (FR-018).
      drainRequested: capacity.drainRequestedAt !== null || !launchable || updating,
      target: capacity.target,
      localMax: makesRoomForTest(state) ? 0 : (shares.get(key) ?? 0),
      hostInContact: inContact,
      // An engine that is away holds the offerings that are started with it, and no other.
      engineOk: usesEngine(key) ? engineOk : null,
      accessOk,
      nextLaunchAt: capacity.nextLaunchAt,
      now: core.clock.now(),
      gateClosed: gate !== null,
      held: capacity.holdKind !== null,
      retryOnce: capacity.retryOf !== null,
      runners: listSlotRunners(core.db, host.id, key).map((runner) => toPlanRunner(core, runner)),
    };
    const plan = planCapacity(planInput);
    let shared: Allocation | null = null;
    let mayMove = false;
    let withheld = 0;
    let withheldForJobs = 0;
    if (single) {
      for (let i = 0; i < plan.launch; i++) {
        launchRunner(core, current, state.known!, startCause(listHostRunners(core.db, host.id, key), capacity));
      }
    } else if (!plan.retire.length) {
      // How many is settled; for whom is the allocation's to say. No await before the launches.
      // A scale set's runner holds a slot of the pool and is nobody's standing runner: the allocation neither counts
      // it for its target nor may withdraw or move it (011). The slot it holds is simply not part of what is shared.
      const slotRunners = listSlotRunners(core.db, host.id, key).filter((runner) => !ofScaleSet(runner));
      const now = core.clock.now();
      const leavingIds = new Set(planInput.runners.filter((runner) => runner.leaving).map((runner) => runner.id));
      const byTarget = new Map(targets.map((target) => [target.id, { busy: 0, standing: [] as StandingRunner[] }]));
      let leaving = 0;
      for (const runner of slotRunners) {
        const mine = runner.targetId === null ? undefined : byTarget.get(runner.targetId);
        if (isTerminal(runner.state) || leavingIds.has(runner.id) || !mine) leaving++;
        else if (runner.state === "busy") mine.busy++;
        else mine.standing.push({ runnerId: runner.id, pending: runner.state !== "waiting", createdAt: runner.createdAt });
      }
      const moveKey = `${host.id}/${key}`;
      const recentMoves = (core.targets.moves.get(moveKey) ?? []).filter((move) => now - move.at < HYSTERESIS_MS);
      core.targets.moves.set(moveKey, recentMoves);
      // A slot is given up for another target only when one could be started in its place.
      mayMove = planCapacity({ ...planInput, runners: [] }).launch > 0;
      shared = allocate({
        capacity: slotRunners.length + plan.launch,
        free: plan.launch,
        leaving,
        targets: targets.map((target) => {
          const status = statuses.get(target.id)!;
          // A target whose registrations keep being refused waits its own delay; the offering does not.
          const delayed = target.nextLaunchAt !== null && now < target.nextLaunchAt;
          return {
            id: target.id,
            order: target.position,
            serving: status.serving || status.unknown,
            frozen: status.unknown || (status.serving && delayed),
            min: target.min,
            max: target.max,
            ...byTarget.get(target.id)!,
            ...(status.serving ? waitingFor(core, target, current, key, active) : { waiting: 0, oldestWaitingAt: null }),
          };
        }),
        recentMoves,
        now,
      });
      // An assigned job comes before a standing runner (011, the owner's rule of 2026-12-31): while a job that GitHub
      // has given to a scale set of this kind has no runner, and a runner would be started for it, no standing runner
      // takes a place it needs. Read here, at the launch, with nothing awaited in between. The place is left in the
      // room below, and the plan for scale sets, which runs after every host's step, starts the job's runner on it.
      // Under `one_at_a_time` only: a place GitHub has been told is free for a scale set is not taken either, before
      // the lower number has gone out; that place is counted out of the room, so that the offer ends.
      if (core.scaleSetPort && shared.add.length > 0) {
        const owed = owedOfKind(core, key, now);
        const promised = core.config.scaleSets.offer === "one_at_a_time" ? promisedOfKind(core, key, now) : 0;
        if (owed > 0 || promised > 0) {
          const elsewhere = freeNow(core, key, { except: host.id });
          const due = shared.add.length;
          const spare = plan.launch - due;
          const kept = (places: number) => Math.min(due, Math.max(0, places - elsewhere - spare));
          withheldForJobs = kept(owed);
          withheld = Math.max(withheldForJobs, kept(Math.max(owed, promised)));
        }
      }
      for (const targetId of shared.add.slice(0, shared.add.length - withheld)) {
        launchRunner(core, current, state.known!, startCause(listHostRunners(core.db, host.id, key), capacity), targets.find((target) => target.id === targetId));
      }
    }
    // What the standing runners left free, for scale sets to be offered: counted here, where the pool is decided.
    if (core.scaleSetPort) {
      const slots = listSlotRunners(core.db, host.id, key);
      // The first cause that applies. An update's drain is said as that and not as the operator's Drain; a hold of
      // the kind (on the offering, or one its own measurements name) before what merely is not ready yet.
      const why = !inContact
        ? ("out_of_contact" as const)
        : updating
          ? ("updating" as const)
          : planInput.held || gate === "offering_held"
            ? ("held" as const)
            : makesRoomForTest(state)
              ? ("testing" as const)
              : !planInput.enabled || planInput.drainRequested
                ? ("drained" as const)
                : planInput.gateClosed || planInput.engineOk === false
                  ? ("not_ready" as const)
                  : null;
      core.scaleSets.room.set(`${host.id}/${key}`, {
        hostId: host.id,
        offering: key,
        // A place kept from a standing runner for an assigned job is free, for that job.
        free: single || plan.retire.length ? 0 : Math.max(0, plan.launch - (shared?.add.length ?? 0)) + withheldForJobs,
        busy: slots.filter((runner) => runner.state === "busy").length,
        occupied: slots.length,
        available: why === null,
        why,
        at: core.monotonic(),
      });
    }

    const draining = !capacity.enabled && capacity.drainRequestedAt !== null;
    const reasonFor = (runner: Runner): RetireReason => {
      if (draining) return "drain";
      if (!launchable) return "offering_withdrawn";
      if (updating) return "host_updating";
      if (untrusted) return "repository_untrusted";
      if (repoName(core, runner) !== runner.repoFullName) return "repository_renamed";
      return isLimitActor(capacity.updatedBy) ? "local_limit" : "capacity_reduced";
    };
    // Withdrawals that did not get an answer are asked again.
    const pending = listSlotRunners(core.db, host.id, key).filter((r) => !isTerminal(r.state) && r.retireRequestedAt !== null);
    for (const runner of pending) {
      await withdraw(core, runner.id);
      if (!single) await stopUnanswered(core, runner.id);
    }
    for (const id of plan.retire) {
      // Each withdrawal waits for GitHub. A Resume or another capacity since then has its own pass coming.
      const now = offeringState(core.db, host.id, key);
      if (!now) break;
      const changed =
        now.capacity.enabled !== capacity.enabled || now.capacity.target !== capacity.target || isLaunchable(now) !== launchable || (updateHold(core, host.id) !== null) !== updating;
      // What the operator asks for does not make an untrusted repository one to serve.
      // With several targets, or a primary repository inside its organization's group (0.8.2), "untrusted" is that no
      // target may be served, which `core.access` does not tell: it answers for the primary repository alone.
      const stillUntrusted = single ? core.access.refusal() !== null : !listTargets(core.db).some((target) => ((status) => status.serving || status.unknown)(targetStatus(core, target)));
      if (untrusted ? !stillUntrusted : changed) break;
      await retire(core, id, reasonFor(getRunner(core.db, id)!));
    }

    // Between targets: a target that may not be served, one over its maximum, or a slot another target needs more.
    for (const withdrawal of shared?.withdraw ?? []) {
      if (withdrawal.why === "moved" && !mayMove) continue;
      const runner = getRunner(core.db, withdrawal.runnerId);
      if (!runner || isTerminal(runner.state) || runner.state === "busy" || runner.retireRequestedAt !== null) continue;
      const reason: RetireReason = withdrawal.why === "moved" ? "moved_to_another_target" : withdrawal.why === "over_maximum" ? "target_maximum" : "target_not_serving";
      await retire(core, withdrawal.runnerId, reason);
      if (withdrawal.why === "moved" && withdrawal.to !== null) {
        const moveKey = `${host.id}/${key}`;
        core.targets.moves.set(moveKey, [...(core.targets.moves.get(moveKey) ?? []), { from: withdrawal.from, to: withdrawal.to, at: core.clock.now() }]);
        core.log.info("slot_moved", { hostId: host.id, offering: key, from: withdrawal.from, to: withdrawal.to, runnerId: withdrawal.runnerId });
      }
    }

    // A drain of runners that are all of other targets has nothing to ask the primary repository's listing:
    // each of their own targets' listings is asked instead.
    const nothingListedHere = !single && !listHostRunners(core.db, host.id, key).some((runner) => runner.repoId === getSettings(core.db).repo?.id);
    await confirmDrain(core, host, key, listing ?? (nothingListedHere ? { at: core.clock.now(), runners: [] } : null), listingOf);
    // The host may have been revoked while GitHub was asked.
    if (!getActiveHost(core.db, host.id)) return;
  }
}
