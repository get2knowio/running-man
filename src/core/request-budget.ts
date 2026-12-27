/**
 * What 006 may ask of GitHub: at most 600 requests in any rolling hour, with a
 * fixed order of sacrifice (research R4). Under pressure the completed-run sweeps
 * go first, then per-run job listings, then run listings and the availability
 * heartbeat; reading the switch variable is last to starve. The reconciler's own requests are outside it.
 */
import type { Clock } from "../clock";

export const REQUESTS_PER_HOUR = 600;
const HOUR_MS = 60 * 60_000;

/** Highest first. */
export type RequestPriority = "operator" | "variable" | "billing" | "installations" | "heartbeat" | "runs" | "jobs" | "sweep";

/** How many of the hour's requests must still be unspent for a use to be allowed one. */
const RESERVE: Record<RequestPriority, number> = {
  // A change the operator asked for, a due switch-back or a firing budget action.
  operator: 0,
  variable: 20,
  billing: 60,
  installations: 80,
  // The availability heartbeat: a few requests each interval, kept as long as the run listings are.
  heartbeat: 80,
  runs: 80,
  jobs: 200,
  sweep: 320,
};

export interface RequestBudget {
  /** Takes one request for this use. False means: skip it, and try again later. */
  charge(priority: RequestPriority): boolean;
  /** Requests charged in the last hour. */
  used(): number;
  /** Since when each use has been refused without a success in between. */
  skipped(): Partial<Record<RequestPriority, number>>;
}

export function createRequestBudget(clock: Clock, limit = REQUESTS_PER_HOUR): RequestBudget {
  /** When each request of the last hour was charged, oldest first. */
  const charged: number[] = [];
  const skippedSince = new Map<RequestPriority, number>();

  function expire(now: number) {
    while (charged.length && charged[0]! <= now - HOUR_MS) charged.shift();
  }

  return {
    charge(priority) {
      const now = clock.now();
      expire(now);
      if (limit - charged.length <= RESERVE[priority]) {
        if (!skippedSince.has(priority)) skippedSince.set(priority, now);
        return false;
      }
      charged.push(now);
      skippedSince.delete(priority);
      return true;
    },
    used() {
      expire(clock.now());
      return charged.length;
    },
    skipped: () => Object.fromEntries(skippedSince),
  };
}
