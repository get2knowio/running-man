import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { getCapacity, listCapacityEvents, appendCapacityEvent, lowerTarget, setBackoff, setDesiredCapacity, setDrainedConfirmed } from "./capacity";
import { createHost } from "./hosts";
import { openDatabase } from "./schema";

let db: Database;
let host: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  host = createHost(
    db,
    { displayName: "m", hardwareIdHash: "h", model: "m", chip: "c", osVersion: "o", hwArch: "arm64", workerVersion: "1" },
    "op",
    0
  ).hostId;
});

const types = () => listCapacityEvents(db, host).map((e) => e.type);

describe("desired capacity", () => {
  test("starts not enabled, at one", () => {
    expect(getCapacity(db, host)).toMatchObject({ enabled: false, target: 1, everEnabled: false, launchFailures: 0 });
  });

  test("records a change once, and a repeat not at all", () => {
    expect(setDesiredCapacity(db, host, { enabled: true, target: 3 }, "alice", 10, 0)).toBe(true);
    expect(setDesiredCapacity(db, host, { enabled: true, target: 3 }, "bob", 20, 0)).toBe(false);
    expect(getCapacity(db, host)).toMatchObject({ enabled: true, target: 3, everEnabled: true, updatedAt: 10, updatedBy: "alice" });
    expect(types()).toEqual(["target_changed", "started"]);
    expect(listCapacityEvents(db, host)[0]).toMatchObject({ by: "alice", detail: { from: 1, to: 3 } });
  });

  test("drain keeps the target; enabling again is a resume", () => {
    setDesiredCapacity(db, host, { enabled: true, target: 2 }, "a", 1, 0);
    setDesiredCapacity(db, host, { enabled: false }, "a", 2, 2);
    expect(getCapacity(db, host)).toMatchObject({ enabled: false, target: 2, drainRequestedAt: 2 });
    setDrainedConfirmed(db, host, 3);
    setDesiredCapacity(db, host, { enabled: true }, "a", 4, 0);
    expect(getCapacity(db, host)).toMatchObject({ drainRequestedAt: null, drainedConfirmedAt: null, target: 2 });
    expect(types().slice(-2)).toEqual(["drain_requested", "resumed"]);
    expect(listCapacityEvents(db, host, { limit: 2 }).map((e) => e.type)).toEqual(["drain_requested", "resumed"]);
    expect(listCapacityEvents(db, host, { since: 4 }).map((e) => e.type)).toEqual(["resumed"]);
  });

  test("only a change clears the back-off", () => {
    setDesiredCapacity(db, host, { enabled: true }, "a", 1, 0);
    setBackoff(db, host, 2, 100, "why");
    setDesiredCapacity(db, host, { enabled: true }, "a", 2, 0);
    expect(getCapacity(db, host)).toMatchObject({ launchFailures: 2, nextLaunchAt: 100, lastFailureReason: "why" });
    setDesiredCapacity(db, host, { target: 2 }, "a", 3, 0);
    expect(getCapacity(db, host)).toMatchObject({ launchFailures: 0, nextLaunchAt: null, lastFailureReason: null });
  });

  test("a limit only ever lowers the target", () => {
    setDesiredCapacity(db, host, { target: 3 }, "a", 1, 0);
    expect(lowerTarget(db, host, 3, 2)).toBe(false);
    expect(lowerTarget(db, host, 1, 3)).toBe(true);
    expect(lowerTarget(db, host, 8, 4)).toBe(false);
    expect(getCapacity(db, host)).toMatchObject({ target: 1, updatedBy: "mac-limit" });
    expect(listCapacityEvents(db, host).at(-1)).toMatchObject({ type: "limit_lowered_target", by: "mac-limit", detail: { from: 3, to: 1, limit: 1 } });
  });

  test("event details refuse secret-like fields", () => {
    expect(() => appendCapacityEvent(db, host, "drained", 1, { token: "x" })).toThrow();
  });
});
