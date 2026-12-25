/**
 * Stopping retries that cannot succeed (FR-038 to FR-041). A repository the
 * access monitor refuses is held by that refusal itself (003 FR-042), which
 * clears by itself; what is saved here is everything else.
 */
import { classify, nextHold } from "../../shared/recovery";
import type { Verdict } from "../../shared/verification";
import { clearHold, getCapacity, setFailureCode, setHold } from "../db/capacity";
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

/** One more launch failure, `failures` in a row including it. */
export function noteFailure(core: Core, runner: Runner, failures: number): void {
  const capacity = getCapacity(core.db, runner.hostId);
  const code = reasonCodeOf(runner);
  const next = nextHold(
    { failures, lastCode: capacity.lastFailureCode, sameCode: capacity.sameCodeFailures, retryOf: capacity.retryOf },
    code
  );
  setFailureCode(core.db, runner.hostId, code, next.sameCode);
  if (!next.hold || MONITORED.has(code)) return;
  const observed = runner.verification?.verdict.reasons[0]?.observed ?? null;
  const hold = { kind: next.hold, code, detail: observed ?? runner.stateReason, imageId: runner.imageId };
  if (setHold(core.db, runner.hostId, hold, core.clock.now())) {
    core.log.warn("hold_set", { hostId: runner.hostId, kind: next.hold, code });
    core.bus.publish();
  }
}

export function releaseHold(core: Core, hostId: string, by: "operator" | "setting_changed" | "condition_changed", operator?: string): boolean {
  const cleared = clearHold(core.db, hostId, by, core.clock.now(), operator ?? null);
  if (cleared) {
    core.log.info("hold_cleared", { hostId, by });
    core.bus.publish();
  }
  return cleared;
}

/**
 * What a measurement made outside a launch says. A failed image or architecture
 * check holds at once; a passing one of a kind that had failed releases.
 */
export function applyVerdict(core: Core, host: Host, verdict: Pick<Verdict, "pass" | "reasons">, imageId: string | null): void {
  const capacity = getCapacity(core.db, host.id);
  if (verdict.pass) {
    if (capacity.holdKind === "image" && imageId !== null && imageId !== capacity.holdImageId) releaseHold(core, host.id, "condition_changed");
    else if (capacity.holdKind === "architecture") releaseHold(core, host.id, "condition_changed");
    return;
  }
  const reason = verdict.reasons[0]!;
  const failureClass = classify(reason.code);
  if (failureClass !== "image" && failureClass !== "architecture") return;
  const hold = { kind: failureClass, code: reason.code, detail: reason.observed, imageId };
  if (setHold(core.db, host.id, hold, core.clock.now())) {
    core.log.warn("hold_set", { hostId: host.id, kind: failureClass, code: reason.code });
    core.bus.publish();
  }
}

