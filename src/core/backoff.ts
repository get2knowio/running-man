/** Spacing out replacements while they keep failing to start (FR-020, research R4). */
import { nextLaunchDelay } from "../../shared/capacity";
import { appendCapacityEvent, clearBackoff, clearRetry, getCapacity, setBackoff } from "../db/capacity";
import { listRunnerEvents } from "../db/events";
import type { Runner } from "../db/runners";
import { getTarget, updateTarget } from "../db/targets";
import { isSingle } from "./targets";
import type { Core } from "./context";
import { isInterruptionEnd, noteFailure } from "./hold";

/** Ends that are about where the runner was to be registered, not about the host that was to run it. */
const TARGET_CAUSES =
  /^(group_changed|group_missing|permission_missing|suspended|unreachable|repo_not_private|repo_unavailable|repo_renamed|runner_access_missing|registration_refused|github_unavailable|target_removed|paused|removing|checking):/;

/** `created_by` of the runners the pool starts. */
export const POOL = "capacity";

/** A launch failure is a runner that ended `failed` without ever having become available. */
export function noteRunnerEnded(core: Core, runner: Runner): void {
  if (runner.createdBy !== POOL || runner.state !== "failed" || runner.stateReason?.startsWith("stopped_")) return;
  // Sleep and the like end runners without saying anything about launching.
  if (isInterruptionEnd(runner)) return;
  // A job it took says so too, when it came and went between two ticks.
  if (runner.jobId !== null) return;
  if (listRunnerEvents(core.db, runner.id).some((event) => event.type === "online" || event.type === "busy")) return;
  const now = core.clock.now();
  // A registration GitHub refused for one target says nothing about the host: that target waits, and no other (0.7.0).
  const target = runner.targetId === null ? null : getTarget(core.db, runner.targetId);
  if (target && !isSingle(core) && TARGET_CAUSES.test(runner.stateReason ?? "")) {
    const failures = target.launchFailures + 1;
    updateTarget(core.db, target.id, { launchFailures: failures, nextLaunchAt: now + nextLaunchDelay(failures), lastFailureCode: /^[a-z0-9_]+/.exec(runner.stateReason ?? "")?.[0] ?? null });
    core.log.warn("target_launch_backoff", { targetId: target.id, runnerId: runner.id, failures });
    return;
  }
  const failures = getCapacity(core.db, runner.hostId, runner.offering).launchFailures + 1;
  const nextAt = now + nextLaunchDelay(failures);
  setBackoff(core.db, runner.hostId, runner.offering, failures, nextAt, runner.stateReason);
  appendCapacityEvent(core.db, runner.hostId, runner.offering, "launch_backoff", now, { failures, nextAt, reason: runner.stateReason });
  core.log.warn("launch_backoff", { runnerId: runner.id, failures, nextAt });
  noteFailure(core, runner, failures);
}

/** A runner became available: its own offering's back-off ends, and no other's. */
export function noteRunnerAvailable(core: Core, runner: Pick<Runner, "hostId" | "offering"> & Partial<Pick<Runner, "targetId">>): void {
  const { hostId, offering } = runner;
  const target = runner.targetId ? getTarget(core.db, runner.targetId) : null;
  if (target && target.launchFailures > 0) updateTarget(core.db, target.id, { launchFailures: 0, nextLaunchAt: null, lastFailureCode: null });
  const capacity = getCapacity(core.db, hostId, offering);
  if (capacity.retryOf !== null) clearRetry(core.db, hostId, offering);
  if (capacity.launchFailures === 0) return;
  clearBackoff(core.db, hostId, offering);
  appendCapacityEvent(core.db, hostId, offering, "launch_recovered", core.clock.now());
  core.log.info("launch_recovered", { hostId, offering });
}
