import { describe, expect, test } from "bun:test";
import { MIN_RECONCILING_WORKER, supportsReconcile, VERSION } from "./version";

describe("versions", () => {
  test("this release reconciles", () => {
    expect(VERSION).toBe("0.5.2");
    expect(supportsReconcile(VERSION)).toBe(true);
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
  });

  test("0.5.0 asks nothing new of the worker: a 0.4.0 worker is still given runners to start", () => {
    // Cloud runners (006) are server-side only; the worker and its protocol are unchanged.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.4.0")).toBe(true);
  });

  test("0.5.1 asks nothing new of the server or the worker: either may be upgraded first", () => {
    // What each runner is given travels as an optional part of the engine report (shared/protocol.test.ts).
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.5.0")).toBe(true);
  });

  test("0.5.2 asks nothing new of the worker: the availability heartbeat is the server's alone", () => {
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.5.1")).toBe(true);
  });

  test.each([
    ["0.4.0", true],
    ["0.4.1", true],
    ["0.10.0", true],
    ["1.0.0", true],
    ["0.3.9", false],
    ["0.2.0", false],
    ["", false],
    ["next", false],
  ])("%s reconciles: %p", (version, expected) => {
    expect(supportsReconcile(version)).toBe(expected);
  });
});
