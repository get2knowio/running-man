import { openDatabase } from "./schema";
import { createHost } from "./hosts";
import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { LINUX_ARM64, LINUX_X64 } from "../../shared/offerings";
import { machine, pairedAs } from "../../tests/hosts";
import {
  appendCapacityEvent,
  clearHold,
  ensureCapacityRow,
  getCapacity,
  HOST_LIMIT,
  isLimitActor,
  listCapacities,
  listCapacityEvents,
  lowerTarget,
  MAC_LIMIT,
  OFFERING_LIMIT,
  setBackoff,
  setDesiredCapacity,
  setDrainedConfirmed,
  setHold,
} from "./capacity";

const O = LINUX_ARM64;
let db: Database;
let host: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  host = createHost(db, machine(1), pairedAs(1), 0).hostId;
});

const types = () => listCapacityEvents(db, host).map((e) => e.type);

describe("desired capacity", () => {
  test("starts not enabled, at one", () => {
    expect(getCapacity(db, host, O)).toMatchObject({ offering: O, enabled: false, target: 1, everEnabled: false, launchFailures: 0 });
  });

  test("records a change once, and a repeat not at all", () => {
    expect(setDesiredCapacity(db, host, O, { enabled: true, target: 3 }, "alice", 10, 0)).toBe(true);
    expect(setDesiredCapacity(db, host, O, { enabled: true, target: 3 }, "bob", 20, 0)).toBe(false);
    expect(getCapacity(db, host, O)).toMatchObject({ enabled: true, target: 3, everEnabled: true, updatedAt: 10, updatedBy: "alice" });
    expect(types()).toEqual(["target_changed", "started"]);
    expect(listCapacityEvents(db, host)[0]).toMatchObject({ by: "alice", offering: O, detail: { from: 1, to: 3 } });
  });

  test("drain keeps the target; enabling again is a resume", () => {
    setDesiredCapacity(db, host, O, { enabled: true, target: 2 }, "a", 1, 0);
    setDesiredCapacity(db, host, O, { enabled: false }, "a", 2, 2);
    expect(getCapacity(db, host, O)).toMatchObject({ enabled: false, target: 2, drainRequestedAt: 2 });
    setDrainedConfirmed(db, host, O, 3);
    setDesiredCapacity(db, host, O, { enabled: true }, "a", 4, 0);
    expect(getCapacity(db, host, O)).toMatchObject({ drainRequestedAt: null, drainedConfirmedAt: null, target: 2 });
    expect(types().slice(-2)).toEqual(["drain_requested", "resumed"]);
    expect(listCapacityEvents(db, host, { limit: 2 }).map((e) => e.type)).toEqual(["drain_requested", "resumed"]);
    expect(listCapacityEvents(db, host, { since: 4 }).map((e) => e.type)).toEqual(["resumed"]);
  });

  test("only a change clears the back-off", () => {
    setDesiredCapacity(db, host, O, { enabled: true }, "a", 1, 0);
    setBackoff(db, host, O, 2, 100, "why");
    setDesiredCapacity(db, host, O, { enabled: true }, "a", 2, 0);
    expect(getCapacity(db, host, O)).toMatchObject({ launchFailures: 2, nextLaunchAt: 100, lastFailureReason: "why" });
    setDesiredCapacity(db, host, O, { target: 2 }, "a", 3, 0);
    expect(getCapacity(db, host, O)).toMatchObject({ launchFailures: 0, nextLaunchAt: null, lastFailureReason: null });
  });

  test("a limit only ever lowers the target, and says whose limit it was", () => {
    setDesiredCapacity(db, host, O, { target: 3 }, "a", 1, 0);
    expect(lowerTarget(db, host, O, 3, 2)).toBe(false);
    expect(lowerTarget(db, host, O, 1, 3)).toBe(true);
    expect(lowerTarget(db, host, O, 8, 4)).toBe(false);
    expect(getCapacity(db, host, O)).toMatchObject({ target: 1, updatedBy: HOST_LIMIT });
    expect(listCapacityEvents(db, host).at(-1)).toMatchObject({
      type: "limit_lowered_target",
      by: "host-limit",
      offering: O,
      detail: { from: 3, to: 1, limit: 1, cause: "host-limit" },
    });
    // An offering's own maximum is its own actor; the name written before 0.6.0 is still one of the system's.
    setDesiredCapacity(db, host, O, { target: 4 }, "a", 5, 0);
    expect(lowerTarget(db, host, O, 2, 6, OFFERING_LIMIT)).toBe(true);
    expect(getCapacity(db, host, O).updatedBy).toBe("offering-limit");
    expect([MAC_LIMIT, HOST_LIMIT, OFFERING_LIMIT].every(isLimitActor)).toBe(true);
    expect(isLimitActor("alice")).toBe(false);
  });

  test("event details refuse secret-like fields", () => {
    expect(() => appendCapacityEvent(db, host, O, "drained", 1, { token: "x" })).toThrow();
  });
});

describe("one row per host and offering (008)", () => {
  test("a new row wants nothing, and creating it twice changes nothing", () => {
    expect(ensureCapacityRow(db, host, LINUX_X64, 7)).toBe(true);
    expect(ensureCapacityRow(db, host, LINUX_X64, 9)).toBe(false);
    expect(getCapacity(db, host, LINUX_X64)).toMatchObject({ enabled: false, target: 1, everEnabled: false, updatedAt: 7 });
  });

  test("what is written for one offering of one host is not written for any other", () => {
    const other = createHost(db, machine(2), pairedAs(2), 0).hostId;
    for (const [id, offering] of [[host, O], [host, LINUX_X64], [other, O]] as const) ensureCapacityRow(db, id, offering);
    const untouched = () => [getCapacity(db, host, LINUX_X64), getCapacity(db, other, O)];
    const before = untouched();

    setDesiredCapacity(db, host, O, { enabled: true, target: 4 }, "alice", 10, 0);
    setBackoff(db, host, O, 3, 500, "why");
    setHold(db, host, O, { kind: "image", code: "image_not_arm64", detail: "linux/amd64" }, 11);
    lowerTarget(db, host, O, 2, 12);
    setDesiredCapacity(db, host, O, { enabled: false }, "alice", 13, 1);
    setDrainedConfirmed(db, host, O, 14);
    clearHold(db, host, O, "operator", 15, "alice");

    expect(untouched()).toEqual(before);
    expect(listCapacityEvents(db, other)).toEqual([]);
    expect(listCapacities(db, host).map((row) => row.offering).sort()).toEqual([O, LINUX_X64].sort());
  });

  test("an offering's events are its own and the host's; events from before 0.6.0 name no offering and belong to the one there was", () => {
    ensureCapacityRow(db, host, LINUX_X64);
    setDesiredCapacity(db, host, O, { target: 2 }, "a", 1, 0);
    setDesiredCapacity(db, host, LINUX_X64, { target: 3 }, "a", 2, 0);
    appendCapacityEvent(db, host, null, "limit_reported", 3, { from: null, to: 4 });
    const of = (offering: string) => listCapacityEvents(db, host, { offering }).map((e) => [e.type, e.offering]);
    expect(of(O)).toEqual([["target_changed", O], ["limit_reported", null]]);
    expect(of(LINUX_X64)).toEqual([["target_changed", LINUX_X64], ["limit_reported", null]]);
    expect(listCapacityEvents(db, host)).toHaveLength(3);
  });
});

describe("holds", () => {
  const image = { kind: "image" as const, code: "image_not_arm64", detail: "linux/amd64", imageId: "sha256:x" };
  const setup = () => {
    const db = openDatabase(":memory:");
    const { hostId } = createHost(db, machine(1, { workerVersion: "0.4.0" }), pairedAs(1), 1);
    return { db, hostId, types: () => listCapacityEvents(db, hostId).map((e) => e.type) };
  };

  test("setting the same hold twice writes one event", () => {
    const { db, hostId, types } = setup();
    expect(setHold(db, hostId, O, image, 5)).toBe(true);
    expect(setHold(db, hostId, O, image, 9)).toBe(false);
    expect(getCapacity(db, hostId, O)).toMatchObject({ holdKind: "image", holdSince: 5, holdImageId: "sha256:x" });
    expect(types()).toEqual(["hold_set"]);
  });

  test("clearing allows one retry and starts the back-off over", () => {
    const { db, hostId, types } = setup();
    setBackoff(db, hostId, O, 3, 100, "image_not_arm64: no");
    setHold(db, hostId, O, image, 5);
    expect(clearHold(db, hostId, O, "operator", 6, "alice")).toBe(true);
    expect(clearHold(db, hostId, O, "operator", 7)).toBe(false);
    expect(getCapacity(db, hostId, O)).toMatchObject({
      holdKind: null,
      retryOf: "image",
      launchFailures: 0,
      nextLaunchAt: null,
      sameCodeFailures: 0,
    });
    expect(types()).toEqual(["hold_set", "hold_cleared"]);
  });
});
