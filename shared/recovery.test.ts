import { describe, expect, test } from "bun:test";
import { classify, nextHold, reconnectDelay, type FailureState } from "./recovery";

describe("reconnectDelay", () => {
  test("doubles from 1 s to a 30 s ceiling", () => {
    const middle = () => 0.5;
    expect([1, 2, 3, 4, 5, 6, 7, 50].map((n) => reconnectDelay(n, middle))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  test("jitters within a fifth and never leaves 1 s to 30 s", () => {
    for (let n = 1; n <= 12; n++) {
      const base = reconnectDelay(n, () => 0.5);
      for (const r of [0, 0.999999]) {
        const delay = reconnectDelay(n, () => r);
        expect(delay).toBeGreaterThanOrEqual(1000);
        expect(delay).toBeLessThanOrEqual(30000);
        expect(Math.abs(delay - base)).toBeLessThanOrEqual(base * 0.2 + 1);
      }
    }
  });
});

const state = (overrides: Partial<FailureState> = {}): FailureState => ({
  failures: 1,
  lastCode: null,
  sameCode: 0,
  retryOf: null,
  ...overrides,
});

describe("holds", () => {
  test.each([
    ["image_not_arm64", "image"],
    ["image_missing_arm64", "image"],
    ["engine_not_arm64", "architecture"],
    ["worker_translated", "architecture"],
    ["runner_access_missing", "permission"],
    ["registration_refused", "permission"],
    ["github_unavailable", "transient"],
    ["check_incomplete", "transient"],
    ["launch_abandoned", "transient"],
    ["something_new", "transient"],
  ] as const)("classifies %s as %s", (code, expected) => expect(classify(code)).toBe(expected));

  test("three identical image failures hold, two do not, and a different code starts over", () => {
    expect(nextHold(state(), "image_not_arm64")).toEqual({ sameCode: 1, hold: null });
    expect(nextHold(state({ lastCode: "image_not_arm64", sameCode: 1, failures: 2 }), "image_not_arm64").hold).toBeNull();
    expect(nextHold(state({ lastCode: "image_not_arm64", sameCode: 2, failures: 3 }), "image_not_arm64")).toEqual({
      sameCode: 3,
      hold: "image",
    });
    expect(nextHold(state({ lastCode: "image_not_arm64", sameCode: 2, failures: 3 }), "emulation_required").hold).toBeNull();
  });

  test("a permission failure holds at once", () => {
    expect(nextHold(state(), "registration_refused").hold).toBe("permission");
  });

  test("ten failures of any kind hold", () => {
    expect(nextHold(state({ failures: 9, lastCode: "start_failed", sameCode: 8 }), "start_failed").hold).toBeNull();
    expect(nextHold(state({ failures: 10, lastCode: "start_failed", sameCode: 9 }), "launch_expired").hold).toBe("too_many_failures");
  });

  test("a failed retry restores the hold without counting again", () => {
    expect(nextHold(state({ retryOf: "image" }), "image_not_arm64").hold).toBe("image");
    expect(nextHold(state({ retryOf: "too_many_failures" }), "start_failed").hold).toBe("too_many_failures");
    // A passing failure after an image hold is not the image's fault.
    expect(nextHold(state({ retryOf: "image" }), "github_unavailable").hold).toBeNull();
  });
});
