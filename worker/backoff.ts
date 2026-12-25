/** Retrying a server that cannot be reached: forever, never in a tight loop (FR-005). */
import { reconnectDelay } from "../shared/recovery";

export function createBackoff(random: () => number = Math.random) {
  let failures = 0;
  return {
    /** Milliseconds to wait after one more failure. */
    next: () => reconnectDelay(++failures, random),
    reset: () => {
      failures = 0;
    },
  };
}
