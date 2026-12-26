import { describe, expect, test } from "bun:test";
import type { UsageReading } from "../../shared/spend";
import { createDestination } from "./cloud";
import { openDatabase } from "./schema";
import { clearMarks, goodReadings, insertFailure, insertReading, lastAttemptAt, latestFailure, listMarks, pruneReadings, setMark } from "./usage";

const DAY = 24 * 60 * 60_000;
const at = (iso: string) => Date.parse(iso);

function setup() {
  const db = openDatabase(":memory:");
  const id = createDestination(db, { name: "p", kind: "provider", labels: ["p"], declaredArch: "arm64", usageSource: "manual" }, [], "alice", 1).id;
  return { db, id };
}

const reading = (period: string, valueMicros: number, extra: Partial<UsageReading> = {}): UsageReading => ({
  period,
  appliesAt: 1,
  minutes: 10,
  valueMicros,
  billedMicros: null,
  coveredMicros: null,
  byCategory: null,
  byRepository: null,
  byWorkflow: null,
  ...extra,
});

describe("usage readings", () => {
  test("a reading comes back as it went in, with its basis from its source", () => {
    const { db, id } = setup();
    insertReading(db, id, "http_json", reading("2026-12", 5_000_000, { billedMicros: 0, coveredMicros: 5_000_000, byCategory: [{ name: "big", minutes: 10, valueMicros: 5_000_000, billedMicros: null }] }), 100);
    insertReading(db, id, "manual", reading("2026-12", 6_000_000), 200, "alice");
    expect(goodReadings(db, id, "2026-12")).toMatchObject([
      { source: "http_json", basis: "reported", readAt: 100, valueMicros: 5_000_000, billedMicros: 0, coveredMicros: 5_000_000, enteredBy: null, byCategory: [{ name: "big" }], byRepository: null },
      { source: "manual", basis: "entered", readAt: 200, valueMicros: 6_000_000, enteredBy: "alice" },
    ]);
    expect(goodReadings(db, id, "2026-11")).toEqual([]);
  });

  test("`entered` goes only with figures typed by hand, and a period is a month", () => {
    const { db, id } = setup();
    const row = (source: string, basis: string, period = "2026-12") =>
      db.run("INSERT INTO usage_readings (destination_id, period, read_at, applies_at, source, basis, ok) VALUES (?, ?, 1, 1, ?, ?, 1)", [id, period, source, basis]);
    expect(() => row("http_json", "entered")).toThrow();
    expect(() => row("manual", "reported")).toThrow();
    expect(() => row("manual", "entered", "2026-1")).toThrow();
    expect(() => row("webhook", "reported")).toThrow();
    row("manual", "entered");
  });

  test("a failure never replaces a good reading, and only the latest failure is kept", () => {
    const { db, id } = setup();
    insertReading(db, id, "http_json", reading("2026-12", 5_000_000), 100);
    insertFailure(db, id, "http_json", "2026-12", "unreachable", 200);
    insertFailure(db, id, "http_json", "2026-12", "malformed", 300);
    expect(goodReadings(db, id, "2026-12").map((entry) => entry.valueMicros)).toEqual([5_000_000]);
    expect(latestFailure(db, id)).toEqual({ failure: "malformed", readAt: 300, source: "http_json", period: "2026-12" });
    expect(db.query("SELECT COUNT(*) AS n FROM usage_readings WHERE ok = 0").get()).toEqual({ n: 1 });
    expect(lastAttemptAt(db, id)).toBe(300);
    // The source answers again: the failure is no longer the news.
    insertReading(db, id, "http_json", reading("2026-12", 5_500_000), 400);
    expect(latestFailure(db, id)).toBeNull();
    expect(goodReadings(db, id, "2026-12").map((entry) => entry.valueMicros)).toEqual([5_000_000, 5_500_000]);
  });

  test("figures typed by hand do not count as asking the source", () => {
    const { db, id } = setup();
    insertReading(db, id, "manual", reading("2026-12", 1), 500, "alice");
    expect(lastAttemptAt(db, id)).toBeNull();
  });

  test("pruning keeps everything of 48 hours, then the last of each day, then the closing figure of 13 periods", () => {
    const { db, id } = setup();
    const now = at("2026-12-26T12:00:00Z");
    // Thirteen earlier periods plus one beyond, three readings each.
    for (let back = 1; back <= 14; back++) {
      const month = new Date(Date.UTC(2026, 11 - back, 10));
      const period = `${month.getUTCFullYear()}-${String(month.getUTCMonth() + 1).padStart(2, "0")}`;
      for (let n = 1; n <= 3; n++) insertReading(db, id, "http_json", reading(period, back * 1000 + n), month.getTime() + n * DAY);
    }
    // This period: four on one old day, and three in the last two days.
    for (let n = 1; n <= 4; n++) insertReading(db, id, "http_json", reading("2026-12", 100 + n), at("2026-12-05T00:00:00Z") + n * 3_600_000);
    for (let n = 1; n <= 3; n++) insertReading(db, id, "http_json", reading("2026-12", 200 + n), now - (4 - n) * 3_600_000);
    pruneReadings(db, now);

    expect(goodReadings(db, id, "2026-12").map((entry) => entry.valueMicros)).toEqual([104, 201, 202, 203]);
    // The previous period keeps the last of each day; older ones only what they closed on.
    expect(goodReadings(db, id, "2026-11").map((entry) => entry.valueMicros)).toEqual([1001, 1002, 1003]);
    expect(goodReadings(db, id, "2026-10").map((entry) => entry.valueMicros)).toEqual([2003]);
    expect(goodReadings(db, id, "2025-12").map((entry) => entry.valueMicros)).toEqual([12003]);
    // Thirteen periods are kept: this one and twelve before it.
    expect(goodReadings(db, id, "2025-11")).toEqual([]);
    expect(goodReadings(db, id, "2025-10")).toEqual([]);
  });
});

describe("budget marks", () => {
  test("a mark is set once per budget, mark and period", () => {
    const { db } = setup();
    const mark = { period: "2026-12", budget: "total", mark: "t80", at: 5, figureMicros: 8_000_000, basis: "reported" as const };
    expect(setMark(db, mark)).toBe(true);
    expect(setMark(db, { ...mark, at: 9, figureMicros: 9_000_000 })).toBe(false);
    expect(setMark(db, { ...mark, period: "2027-01" })).toBe(true);
    expect(listMarks(db, "2026-12")).toEqual([mark]);
  });

  test("only thresholds, `action` and `override` are marks, on one of three bases", () => {
    const { db } = setup();
    const base = { period: "2026-12", budget: "total", at: 1, figureMicros: 1 };
    expect(() => setMark(db, { ...base, mark: "warned", basis: "reported" })).toThrow();
    expect(() => setMark(db, { ...base, mark: "action", basis: "unknown" as never })).toThrow();
    for (const mark of ["t50", "t100", "action", "override"]) expect(setMark(db, { ...base, mark, basis: "estimate" })).toBe(true);
  });

  test("changing a budget clears that budget's marks of the period and no other's", () => {
    const { db, id } = setup();
    const base = { at: 1, figureMicros: 1, basis: "entered" as const };
    setMark(db, { ...base, period: "2026-12", budget: "total", mark: "t50" });
    setMark(db, { ...base, period: "2026-12", budget: id, mark: "t50" });
    setMark(db, { ...base, period: "2026-12", budget: id, mark: "action" });
    setMark(db, { ...base, period: "2026-11", budget: id, mark: "t50" });
    clearMarks(db, "2026-12", id);
    expect(listMarks(db, "2026-12").map((mark) => mark.budget)).toEqual(["total"]);
    expect(listMarks(db, "2026-11")).toHaveLength(1);
  });
});
