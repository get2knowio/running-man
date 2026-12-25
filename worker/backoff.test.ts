import { describe, expect, test } from "bun:test";
import { createBackoff } from "./backoff";

describe("back-off", () => {
  test("doubles from a second to a ceiling of thirty, and starts over on success", () => {
    const backoff = createBackoff(() => 0.5);
    expect(Array.from({ length: 8 }, backoff.next)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    backoff.reset();
    expect(backoff.next()).toBe(1000);
  });

  test.each([0, 0.999999])("keeps the jitter within a fifth and never below a second (random %p)", (random) => {
    const backoff = createBackoff(() => random);
    const delays = Array.from({ length: 10 }, backoff.next);
    for (const [index, delay] of delays.entries()) {
      const base = Math.min(1000 * 2 ** index, 30000);
      expect(delay).toBeGreaterThanOrEqual(Math.max(1000, Math.round(base * 0.8)));
      expect(delay).toBeLessThanOrEqual(Math.min(30000, Math.round(base * 1.2)));
    }
  });
});
