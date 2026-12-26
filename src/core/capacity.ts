/**
 * The operator's desired state, and the control step that closes the gap
 * between it and what exists (research R1, R4-R6). The decision itself is
 * `planCapacity`; everything here is its I/O.
 */
import { effectiveCapacity, isSlotCount, planCapacity, type PlanRunner } from "../../shared/capacity";
import { isValidImageRef } from "../../shared/labels";
import { ownsRegistration } from "../../shared/reconcile";
import type { RetireReason, StartCause } from "../../shared/snapshot";
import { evaluateEngine, type EngineVerdict } from "../../shared/verification";
import {
  appendCapacityEvent,
  getAccessLoss,
  getCapacity,
  lowerTarget,
  MAC_LIMIT,
  setDesiredCapacity,
  setDrainedConfirmed,
  type Capacity,
} from "../db/capacity";
import { appendRunnerEvent, listRunnerEvents } from "../db/events";
import { getPairedHost, isInContact, type Host } from "../db/hosts";
import { getRunner, isTerminal, listHostRunners, listSlotRunners, updateRunner, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import type { ListedRunner } from "../github/client";
import { POOL } from "./backoff";
import { releaseHold } from "./hold";
import { isSettled, launchGate } from "./reconcile";
import { AppError, securityEvent, type Core } from "./context";
import { cancelUnlaunched, repoName, requestCleanup, retireRegistration, yieldToJob } from "./lifecycle";
import { errorMessage } from "./log";
import { launchRunner } from "./start";

/** How long the Mac's own cleanup report may take before the server asks for it. */
export const CLEANUP_OVERDUE_MS = 60_000;
/** The least time between two attempts at a withdrawal that GitHub, having revoked access, may go on refusing. */
export const WITHDRAW_RETRY_MS = 15_000;

/** A listing of the repository's runners and when it was asked for; null when it could not be had. */
export type Listing = { at: number; runners: ListedRunner[] } | null;

export const engineVerdict = (host: Host): EngineVerdict | null =>
  host.engine ? evaluateEngine(host.engine.facts, host.engine.errors) : null;

/** `PUT /api/capacity`: states what should be true. Starts nothing itself. */
export function setDesired(core: Core, operator: string, body: Record<string, unknown>): boolean {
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
  const host = getPairedHost(core.db);
  if (!host) throw new AppError(409, "host_not_paired", "Pair a runner host first.");
  const max = host.maxRunners ?? 1;
  if (target !== undefined && target > max) {
    throw new AppError(
      422,
      "above_local_maximum",
      `This Mac allows at most ${max}. That limit is set on the Mac, with \`running-man-worker limit <n>\`.`,
      { max }
    );
  }
  if (enabled === true) {
    const { repo, runnerImage } = getSettings(core.db);
    if (!repo || !core.credentials.status().installed || !isValidImageRef(runnerImage)) {
      throw new AppError(409, "repo_not_selected", "Connect GitHub and select a private repository first.");
    }
  }
  const occupied = listSlotRunners(core.db, host.id).length;
  const changed = setDesiredCapacity(core.db, host.id, { enabled, target }, operator, core.clock.now(), occupied);
  if (changed) {
    const now = getCapacity(core.db, host.id);
    core.log.info("desired_state_changed", { hostId: host.id, enabled: now.enabled, target: now.target });
    core.bus.publish();
  }
  return changed;
}

/** Stores a lowered limit's effect on the target. Called where a report is stored. */
export function applyLocalMaximum(core: Core, host: Host, reported: number | null): boolean {
  const now = core.clock.now();
  if (reported !== host.maxRunners) {
    appendCapacityEvent(core.db, host.id, "limit_reported", now, { from: host.maxRunners, to: reported });
    core.log.info("limit_reported", { hostId: host.id, from: host.maxRunners, to: reported });
  }
  const lowered = lowerTarget(core.db, host.id, reported ?? 1, now);
  if (lowered) core.log.warn("limit_lowered_target", { hostId: host.id, target: reported ?? 1 });
  return lowered;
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

/** Takes the runner's listener away from GitHub. Never the container: the Mac decides that. */
async function withdraw(core: Core, runnerId: string): Promise<void> {
  const runner = getRunner(core.db, runnerId)!;
  // Without an id the claim is still under way, and withdraws the registration itself.
  if (isTerminal(runner.state) || runner.registrationRetired === true || runner.githubRunnerId === null) return;
  const key = `withdraw:${runnerId}`;
  const failedAt = core.sent.get(key);
  if (failedAt !== undefined && core.clock.now() - failedAt < WITHDRAW_RETRY_MS) return;
  let result;
  try {
    result = await core.github.retireIdleRunner(repoName(core, runner), runner.githubRunnerId);
  } catch (error) {
    // Not knowing permits nothing; asked again at the next tick, or later when it may never be allowed.
    if (core.access.refusal()) core.sent.set(key, core.clock.now());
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

async function retire(core: Core, runnerId: string, reason: RetireReason): Promise<void> {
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
 * An ended runner holds its slot until the Mac answers for its container. Asks
 * when that answer never came; one that says "failed" is left to the operator.
 */
function askAboutUnconfirmed(core: Core, host: Host): void {
  for (const runner of listSlotRunners(core.db, host.id)) {
    if (!isTerminal(runner.state) || runner.containerRemoved !== null || runner.cleanupRequestedAt !== null) continue;
    if (core.clock.now() - runner.stateChangedAt >= CLEANUP_OVERDUE_MS) requestCleanup(core, runner.id);
  }
}

/**
 * "Drained" is a confirmation, never an absence of news (research R6): GitHub
 * and a report from the Mac, made afterwards, must both say nothing is left.
 */
async function confirmDrain(core: Core, host: Host, listing: Listing): Promise<void> {
  const capacity = getCapacity(core.db, host.id);
  if (capacity.enabled || capacity.drainRequestedAt === null) return;

  const repoId = getSettings(core.db).repo?.id;
  const listedHere = (runner: Runner) => runner.repoId === repoId;
  const fresh = listing && listing.at >= capacity.drainRequestedAt ? listing.runners : null;
  if (listing && fresh) {
    for (const runner of listHostRunners(core.db, host.id)) {
      // What changed since the listing was asked for, the next one tells.
      if (!isTerminal(runner.state) || runner.updatedAt > listing.at) continue;
      // Ids and names mean something only in the runner's own repository, and this is not it.
      if (!listedHere(runner)) {
        await retireRegistration(core, runner.id);
        continue;
      }
      const record = { name: runner.name, githubRunnerId: runner.githubRunnerId, claimed: runner.launchClaimedAt !== null };
      if (fresh.some((r) => ownsRegistration(r, [record]) !== null)) {
        // Recorded as removed, but GitHub still has it: ask again.
        if (runner.registrationRetired === true) updateRunner(core.db, runner.id, { registrationRetired: false }, core.clock.now());
        await retireRegistration(core, runner.id);
      } else if (runner.registrationRetired !== true) {
        // Its removal failed, and GitHub no longer lists it: it is gone.
        updateRunner(core.db, runner.id, { registrationRetired: true }, core.clock.now());
      }
    }
  }

  // Everything below is read after the last await.
  const now = core.clock.now();
  const current = getCapacity(core.db, host.id);
  const reported = getPairedHost(core.db);
  if (current.enabled || current.drainRequestedAt === null || reported?.id !== host.id) return;
  const runners = listHostRunners(core.db, host.id);
  const allEnded = runners.every((r) => isTerminal(r.state));
  const allCleaned = runners.every((r) => r.registrationRetired === true && r.containerRemoved === true);
  const lastEnded = Math.max(current.drainRequestedAt, ...runners.map((r) => r.endedAt ?? 0));
  const inventory = reported.inventory;
  const macSaysEmpty =
    inventory?.ok === true &&
    (reported.inventoryReportedAt ?? 0) > lastEnded &&
    inventory.runners.every((entry) => entry.container !== "running");

  if (current.drainedConfirmedAt !== null) {
    if (!allEnded || !allCleaned || !macSaysEmpty) {
      setDrainedConfirmed(core.db, host.id, null);
      core.log.warn("drain_unconfirmed", { hostId: host.id });
      core.bus.publish();
    }
    return;
  }
  const githubSaysEmpty =
    fresh !== null && !fresh.some((listed) => runners.some((r) => listedHere(r) && (r.githubRunnerId === listed.id || r.name === listed.name)));
  if (!allEnded || !allCleaned || !macSaysEmpty || !githubSaysEmpty || !isInContact(reported, now)) return;
  // A Mac that is back but has not reconciled has not yet been heard out.
  if (!isSettled(reported)) return;
  setDrainedConfirmed(core.db, host.id, now);
  appendCapacityEvent(core.db, host.id, "drained", now);
  core.log.info("drain_confirmed", { hostId: host.id });
  core.bus.publish();
}

/** Writes down that the repository stopped being one to serve, or is one again. Once per change. */
function noteAccess(core: Core, host: Host): void {
  const { accessOk } = core.access.current();
  const refusal = core.access.refusal();
  const recorded = getAccessLoss(core.db, host.id);
  const now = core.clock.now();
  if (refusal && refusal !== recorded) {
    const unfinished = listSlotRunners(core.db, host.id).filter((r) => !isTerminal(r.state));
    if (!getCapacity(core.db, host.id).enabled && !unfinished.length) return;
    const busy = unfinished.filter((r) => r.state === "busy").length;
    appendCapacityEvent(core.db, host.id, "access_lost", now, { reason: refusal, withdrawing: unfinished.length - busy, busy });
    securityEvent(core, "repository_untrusted", { hostId: host.id, detail: { error: refusal } });
  } else if (accessOk === true && recorded !== null) {
    appendCapacityEvent(core.db, host.id, "access_restored", now);
    core.log.info("access_restored", { hostId: host.id });
    if (getCapacity(core.db, host.id).holdKind === "permission") releaseHold(core, host.id, "condition_changed");
  } else return;
  core.bus.publish();
}

/** One pass: lower, launch, retire, confirm. Safe to run at any time. */
export async function runCapacityStep(core: Core, listing: Listing = null): Promise<void> {
  const host = getPairedHost(core.db);
  if (!host) return;
  lowerTarget(core.db, host.id, host.maxRunners ?? 1, core.clock.now());
  askAboutUnconfirmed(core, host);

  const before = getCapacity(core.db, host.id);
  const wanted = effectiveCapacity(before.enabled, before.target, host.maxRunners);
  const slots = listSlotRunners(core.db, host.id);
  // Ask about the repository when something could be launched, and keep asking while a
  // runner could take a job from it. A drain withdraws them whatever the answer.
  if (isInContact(host, core.clock.now()) && slots.length < wanted) await core.access.refreshIfStale();
  else if ((before.enabled || before.drainRequestedAt === null) && slots.some((r) => !isTerminal(r.state))) {
    await core.access.watch();
  }

  // No await between deciding and launching.
  const current = getPairedHost(core.db);
  if (current?.id !== host.id) return;
  noteAccess(core, host);
  const capacity = getCapacity(core.db, host.id);
  const plan = planCapacity({
    enabled: capacity.enabled,
    drainRequested: capacity.drainRequestedAt !== null,
    target: capacity.target,
    localMax: current.maxRunners,
    hostInContact: isInContact(current, core.clock.now()),
    engineOk: engineVerdict(current)?.pass ?? null,
    accessOk: core.access.current().accessOk,
    nextLaunchAt: capacity.nextLaunchAt,
    now: core.clock.now(),
    gateClosed: launchGate(core, current) !== null,
    held: capacity.holdKind !== null,
    retryOnce: capacity.retryOf !== null,
    runners: listSlotRunners(core.db, host.id).map((runner) => toPlanRunner(core, runner)),
  });
  for (let i = 0; i < plan.launch; i++) {
    launchRunner(core, current, startCause(listHostRunners(core.db, host.id), capacity));
  }

  const untrusted = core.access.refusal() !== null;
  const draining = !capacity.enabled && capacity.drainRequestedAt !== null;
  const reasonFor = (runner: Runner): RetireReason => {
    if (draining) return "drain";
    if (untrusted) return "repository_untrusted";
    if (repoName(core, runner) !== runner.repoFullName) return "repository_renamed";
    return capacity.updatedBy === MAC_LIMIT ? "local_limit" : "capacity_reduced";
  };
  // Withdrawals that did not get an answer are asked again.
  const pending = listSlotRunners(core.db, host.id).filter((r) => !isTerminal(r.state) && r.retireRequestedAt !== null);
  for (const runner of pending) await withdraw(core, runner.id);
  for (const id of plan.retire) {
    // Each withdrawal waits for GitHub. A Resume or another capacity since then has its own pass coming.
    const { enabled, target } = getCapacity(core.db, host.id);
    const changed = enabled !== capacity.enabled || target !== capacity.target;
    // What the operator asks for does not make an untrusted repository one to serve.
    if (untrusted ? core.access.refusal() === null : changed) break;
    await retire(core, id, reasonFor(getRunner(core.db, id)!));
  }

  await confirmDrain(core, host, listing);
}
