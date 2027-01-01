/**
 * The timings and the hold rules of recovery (specs/004-sleep-recovery-qualification,
 * research R2, R5, R9). Pure.
 */

export const RECONNECT_FIRST_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;
export const RECONNECT_JITTER = 0.2;
/** How often the worker looks at its clocks, and how much lost time means it was asleep. */
export const WAKE_EVERY_MS = 5_000;
export const SLEEP_THRESHOLD_MS = 30_000;
/** How long an out-of-contact Mac keeps its idle registrations. */
export const OFFLINE_WITHDRAW_MS = 10 * 60 * 1000;
/** A preflight that was asked for and not answered is asked for again after this long. */
export const CHECK_RESEND_MS = 30_000;
/**
 * How long before a kind of runner the host holds is checked again by itself: its check may make test machines
 * (013). Not for a host that validates every sandbox before it is given a runner (`validates = each`): that
 * host is not asked by the clock, held or passing — it makes its full check when something changes, and sends it.
 */
export const HELD_CHECK_RESEND_MS = 5 * 60_000;
/**
 * How often a kind whose separation is measured by stand-ins on a timer is checked again while it passes — a
 * macOS guest's, and a sandbox worker's of 0.14.1 or before: its test must stay minutes old (013).
 */
export const ENGINE_CHECK_EVERY_MS = 5 * 60_000;
/** A reconciliation whose result has not arrived after this long is started over. */
export const RECONCILE_RESULT_MS = 30_000;

export const SAME_CODE_LIMIT = 3;
export const ANY_FAILURE_LIMIT = 10;

/** 1 s doubling to 30 s, ±20 %, never outside those bounds. No limit in time or count. */
export function reconnectDelay(failures: number, random: () => number = Math.random): number {
  const base = Math.min(RECONNECT_FIRST_MS * 2 ** Math.min(Math.max(failures, 1) - 1, 20), RECONNECT_MAX_MS);
  const jittered = base * (1 + (random() * 2 - 1) * RECONNECT_JITTER);
  return Math.round(Math.min(RECONNECT_MAX_MS, Math.max(RECONNECT_FIRST_MS, jittered)));
}

export type HoldKind = "image" | "architecture" | "permission" | "too_many_failures";
export type FailureClass = "image" | "architecture" | "permission" | "transient";

const CLASSES: Record<string, FailureClass> = {
  image_missing_arm64: "image",
  image_not_arm64: "image",
  runner_binary_not_arm64: "image",
  emulation_required: "image",
  host_not_apple_silicon: "architecture",
  worker_translated: "architecture",
  engine_remote: "architecture",
  engine_not_arm64: "architecture",
  image_missing_native: "image",
  image_not_native: "image",
  runner_binary_not_native: "image",
  host_arch_unsupported: "architecture",
  engine_not_native: "architecture",
  runner_access_missing: "permission",
  repo_not_private: "permission",
  repo_unavailable: "permission",
  registration_refused: "permission",
};

/** Which failures retrying cannot fix. Anything not listed is taken to pass by itself. */
export const classify = (code: string): FailureClass => (Object.hasOwn(CLASSES, code) ? CLASSES[code]! : "transient");

export interface FailureState {
  /** Consecutive launch failures of any kind, this one included. */
  failures: number;
  /** The code of the previous failure and how many in a row had it. */
  lastCode: string | null;
  sameCode: number;
  /** The kind of hold just cleared, while its one retry is out. */
  retryOf: HoldKind | null;
}

/** What one more launch failure means: the new count for its code, and the hold to set if any. */
export function nextHold(state: FailureState, code: string): { sameCode: number; hold: HoldKind | null } {
  const sameCode = state.lastCode === code ? state.sameCode + 1 : 1;
  const failureClass = classify(code);
  let hold: HoldKind | null = null;
  if (failureClass === "permission") hold = "permission";
  else if (failureClass !== "transient") {
    // A retry that fails the same way restores the hold at once, without counting to three again.
    if (state.retryOf !== null || sameCode >= SAME_CODE_LIMIT) hold = failureClass;
  }
  if (!hold && (state.retryOf === "too_many_failures" || state.failures >= ANY_FAILURE_LIMIT)) hold = "too_many_failures";
  return { sameCode, hold };
}
