/**
 * Noticing that this Mac was asleep, without waiting for a request to time out.
 * The monotonic clock does not advance during sleep and the wall clock does; a
 * timer that fired very late says the same where that is not so. Whether macOS
 * behaves as assumed is unverified (research R2).
 */
import { SLEEP_THRESHOLD_MS, WAKE_EVERY_MS } from "../shared/recovery";

export interface WakeClocks {
  wall: () => number;
  monotonic: () => number;
}

export const systemClocks: WakeClocks = { wall: Date.now, monotonic: () => performance.now() };

export function createWakeDetector(clocks: WakeClocks = systemClocks, everyMs = WAKE_EVERY_MS, thresholdMs = SLEEP_THRESHOLD_MS) {
  let wall = clocks.wall();
  let monotonic = clocks.monotonic();
  return {
    /** How long this Mac was asleep since the last look, or null. */
    check(): number | null {
      const [nowWall, nowMonotonic] = [clocks.wall(), clocks.monotonic()];
      const [passed, ran] = [nowWall - wall, nowMonotonic - monotonic];
      [wall, monotonic] = [nowWall, nowMonotonic];
      if (passed - ran > thresholdMs) return passed - ran;
      return passed - everyMs > thresholdMs ? passed - everyMs : null;
    },
  };
}
