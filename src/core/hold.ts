/**
 * Stopping retries that cannot succeed (FR-038 to FR-041). A repository the
 * access monitor refuses is held by that refusal itself (003 FR-042), which
 * clears by itself; what is saved here is everything else.
 */
import { nextLaunchDelay } from "../../shared/capacity";
import { CHECK_RESEND_MS, classify, nextHold } from "../../shared/recovery";
import type { CheckId, Reason, Verdict } from "../../shared/verification";
import { clearBackoff, clearHold, getCapacity, setBackoff, setFailureCode, setHold } from "../db/capacity";
import type { Host } from "../db/hosts";
import type { Runner } from "../db/runners";
import type { Core } from "./context";

/** The repository refusals the access monitor owns. */
const MONITORED = new Set(["repo_not_private", "repo_unavailable", "runner_access_missing"]);
/** Endings that say nothing about whether the next launch would work. */
const INTERRUPTIONS = new Set([
  "launch_abandoned",
  "launch_interrupted",
  "withdrawn_while_offline",
  "container_lost_while_offline",
  "host_revoked",
]);

export const reasonCodeOf = (runner: Pick<Runner, "stateReason">) => /^([a-z0-9_]+):/.exec(runner.stateReason ?? "")?.[1] ?? "start_failed";

export const isInterruptionEnd = (runner: Pick<Runner, "stateReason">) => INTERRUPTIONS.has(reasonCodeOf(runner));

const IMAGE_CHECKS = new Set<CheckId>(["image", "runner_binary", "emulation"]);

/** Whether a check of the image could not be completed, which may pass by itself. An engine that is away is not counted. */
export const isImageUnread = (reason: Pick<Reason, "code" | "check">) =>
  IMAGE_CHECKS.has(reason.check) && classify(reason.code) === "transient";

/**
 * Such a check keeps every launch back, so it counts as a failed launch does: the wait
 * grows, and there is an end to trying (FR-039). Returns when to check again, null once held.
 */
export function noteUnreadImage(core: Core, hostId: string, offering: string, reason: Reason, imageId: string | null): number | null {
  const now = core.clock.now();
  const capacity = getCapacity(core.db, hostId, offering);
  const failures = capacity.launchFailures + 1;
  const nextAt = now + Math.max(CHECK_RESEND_MS, nextLaunchDelay(failures));
  setBackoff(core.db, hostId, offering, failures, nextAt, `${reason.code}: ${reason.message}`);
  const next = nextHold(
    { failures, lastCode: capacity.lastFailureCode, sameCode: capacity.sameCodeFailures, retryOf: capacity.retryOf },
    reason.code
  );
  setFailureCode(core.db, hostId, offering, reason.code, next.sameCode);
  // A hold of another kind can end with a check that passes, so it goes on being checked.
  if (!next.hold || (capacity.holdKind !== null && capacity.holdKind !== next.hold)) return nextAt;
  if (setHold(core.db, hostId, offering, { kind: next.hold, code: reason.code, detail: reason.observed, imageId }, now)) {
    core.log.warn("hold_set", { hostId, offering, kind: next.hold, code: reason.code });
    core.bus.publish();
  }
  return null;
}

/** The count starts over once a check that could not be completed passes. */
export function noteCheckPassed(core: Core, hostId: string, offering: string): void {
  const { lastFailureCode, launchFailures } = getCapacity(core.db, hostId, offering);
  // A refused engine is the same kind of thing: it could not be measured, and now it can.
  if (launchFailures > 0 && (lastFailureCode === "check_incomplete" || lastFailureCode === "engine_not_permitted")) clearBackoff(core.db, hostId, offering);
}

/** One more launch failure, `failures` in a row including it. */
export function noteFailure(core: Core, runner: Runner, failures: number): void {
  const capacity = getCapacity(core.db, runner.hostId, runner.offering);
  const code = reasonCodeOf(runner);
  const next = nextHold(
    { failures, lastCode: capacity.lastFailureCode, sameCode: capacity.sameCodeFailures, retryOf: capacity.retryOf },
    code
  );
  setFailureCode(core.db, runner.hostId, runner.offering, code, next.sameCode);
  if (!next.hold || MONITORED.has(code)) return;
  // A hold that names its cause is not replaced by one that only counts.
  if (next.hold === "too_many_failures" && capacity.holdKind !== null) return;
  const observed = runner.verification?.verdict.reasons[0]?.observed ?? null;
  const hold = { kind: next.hold, code, detail: observed ?? runner.stateReason, imageId: runner.imageId };
  if (setHold(core.db, runner.hostId, runner.offering, hold, core.clock.now())) {
    core.log.warn("hold_set", { hostId: runner.hostId, offering: runner.offering, kind: next.hold, code });
    core.bus.publish();
  }
}

/** Releases the hold of one offering of one host. No other is touched. */
export function releaseHold(
  core: Core,
  hostId: string,
  offering: string,
  by: "operator" | "setting_changed" | "condition_changed",
  operator?: string
): boolean {
  const cleared = clearHold(core.db, hostId, offering, by, core.clock.now(), operator ?? null);
  if (cleared) {
    core.log.info("hold_cleared", { hostId, offering, by });
    core.bus.publish();
  }
  return cleared;
}

/**
 * What a measurement made outside a launch says of one offering. A failed image or
 * architecture check holds at once; a passing one of a kind that had failed releases.
 */
export function applyVerdict(
  core: Core,
  host: Host,
  offering: string,
  verdict: Pick<Verdict, "pass" | "reasons">,
  imageId: string | null
): void {
  const capacity = getCapacity(core.db, host.id, offering);
  if (verdict.pass) {
    if (capacity.holdKind === "image" && imageId !== null && imageId !== capacity.holdImageId) {
      releaseHold(core, host.id, offering, "condition_changed");
    } else if (capacity.holdKind === "architecture") releaseHold(core, host.id, offering, "condition_changed");
    return;
  }
  const reason = verdict.reasons[0]!;
  const failureClass = classify(reason.code);
  if (failureClass !== "image" && failureClass !== "architecture") return;
  const hold = { kind: failureClass, code: reason.code, detail: reason.observed, imageId };
  if (setHold(core.db, host.id, offering, hold, core.clock.now())) {
    core.log.warn("hold_set", { hostId: host.id, offering, kind: failureClass, code: reason.code });
    core.bus.publish();
  }
}
