import { describe, expect, test } from "bun:test";
import * as cloudEvents from "./cloud-events";
import { appendCloudEvent, changedAfter, CLOUD_EVENTS_PAGE, heldChanges, listCloudEvents, listCloudEventsSince } from "./cloud-events";
import { openDatabase } from "./schema";

describe("the change record", () => {
  test("keeps who only for a change an operator made", () => {
    const db = openDatabase(":memory:");
    appendCloudEvent(db, { at: 1, type: "switch_requested", cause: "operator", by: "alice", detail: { target: "own" } });
    appendCloudEvent(db, { at: 2, type: "auto_switch_back", cause: "timer", by: "alice", detail: { outcome: "done" } });
    appendCloudEvent(db, { at: 3, type: "external_change", cause: "outside" });
    expect(listCloudEventsSince(db, 0).map(({ type, cause, by, detail }) => ({ type, cause, by, detail }))).toEqual([
      { type: "switch_requested", cause: "operator", by: "alice", detail: { target: "own" } },
      { type: "auto_switch_back", cause: "timer", by: null, detail: { outcome: "done" } },
      { type: "external_change", cause: "outside", by: null, detail: {} },
    ]);
  });

  test("masks anything shaped like a credential in the detail", () => {
    const db = openDatabase(":memory:");
    appendCloudEvent(db, { at: 1, type: "external_change", cause: "outside", detail: { value: `ghp_${"a".repeat(36)}`, note: `Bearer ${"b".repeat(30)}` } });
    const stored = JSON.stringify(db.query("SELECT * FROM cloud_events").all());
    expect(stored).not.toContain("ghp_a");
    expect(stored).not.toContain("bbbbbbbb");
    expect(listCloudEvents(db)[0]!.detail).toEqual({ value: "[redacted]", note: "[redacted]" });
  });

  test("refuses a cause that is not one of the five", () => {
    const db = openDatabase(":memory:");
    expect(() => appendCloudEvent(db, { at: 1, type: "external_change", cause: "robot" as never })).toThrow();
  });

  test("pages newest first, fifty at a time", () => {
    const db = openDatabase(":memory:");
    for (let index = 1; index <= 120; index++) appendCloudEvent(db, { at: index, type: "threshold_crossed", cause: "system", detail: { index } });
    const first = listCloudEvents(db);
    expect(first).toHaveLength(CLOUD_EVENTS_PAGE);
    expect(first[0]!.detail.index).toBe(120);
    expect(first.at(-1)!.detail.index).toBe(71);
    const second = listCloudEvents(db, { before: first.at(-1)!.id });
    expect(second.map((event) => event.detail.index)).toEqual(Array.from({ length: 50 }, (_, i) => 70 - i));
    expect(listCloudEvents(db, { before: second.at(-1)!.id })).toHaveLength(20);
  });

  test("offers no way to change or remove an entry", () => {
    expect(Object.keys(cloudEvents).filter((name) => /update|delete|remove|clear|prune|set/i.test(name))).toEqual([]);
  });

  test("tells what the variable held over time, by when each value took effect", () => {
    const db = openDatabase(":memory:");
    appendCloudEvent(db, { at: 100, type: "switch_confirmed", cause: "operator", by: "a", detail: { held: ["x"], heldBefore: null, heldBeforeSince: 10, effectiveAt: 95 } });
    appendCloudEvent(db, { at: 200, type: "external_change", cause: "outside", detail: { held: null, heldBefore: ["x"], heldBeforeSince: 95, effectiveAt: 200 } });
    // Recorded, but not a change of the value.
    appendCloudEvent(db, { at: 250, type: "auto_switch_back", cause: "timer", detail: { outcome: "overdue" } });
    appendCloudEvent(db, { at: 300, type: "switch_requested", cause: "operator", by: "a", detail: { target: "own" } });
    expect(heldChanges(db).map(({ effectiveAt, held }) => ({ effectiveAt, held }))).toEqual([
      { effectiveAt: 95, held: ["x"] },
      { effectiveAt: 200, held: null },
      { effectiveAt: 250, held: null },
    ]);
    expect(changedAfter(db, 99)).toBe(true);
    expect(changedAfter(db, 250)).toBe(false);
  });
});
