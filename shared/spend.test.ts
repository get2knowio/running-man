import { describe, expect, test } from "bun:test";
import {
  allowanceLeft,
  budgetLeft,
  chooseFigure,
  estimateOf,
  evaluateBudgets,
  hasAtMostSixPlaces,
  isPeriod,
  isValidThresholds,
  jobMinutes,
  microsFromDecimal,
  periodBefore,
  periodBounds,
  periodOf,
  totalOf,
  viewablePeriods,
  OLD_AFTER_MS,
  type Figure,
  type StoredReading,
} from "./spend";

const NOW = Date.UTC(2026, 11, 26, 18, 0, 0);

const stored = (overrides: Partial<StoredReading> = {}): StoredReading => ({
  id: 1,
  period: "2026-12",
  readAt: NOW - 60_000,
  appliesAt: NOW - 60_000,
  source: "http_json",
  basis: "reported",
  enteredBy: null,
  minutes: 100,
  valueMicros: 500_000,
  billedMicros: 0,
  coveredMicros: 500_000,
  byCategory: null,
  byRepository: null,
  byWorkflow: null,
  ...overrides,
});

const noEstimate = estimateOf({ jobs: 0, minutes: 0 }, null, null);

describe("micro-dollars", () => {
  test.each([
    [3.1, 3_100_000],
    [0.005, 5_000],
    [0, 0],
    [0.000001, 1],
    [12, 12_000_000],
    [0.1 + 0.2, 300_000],
    // Half away from zero.
    [0.0000005, 1],
    [0.0000004, 0],
    [-0.0000005, -1],
    [2.675, 2_675_000],
  ])("%p dollars is %p", (amount, expected) => {
    expect(microsFromDecimal(amount)).toBe(expected);
  });

  test("only a finite number converts", () => {
    for (const value of ["3.10", null, undefined, NaN, Infinity]) expect(microsFromDecimal(value)).toBeNull();
  });

  test.each([
    [3.1, true],
    [0.000001, true],
    [1240, true],
    [0.0000001, false],
    [1.2345678, false],
  ])("%p has at most six places: %p", (amount, expected) => {
    expect(hasAtMostSixPlaces(amount)).toBe(expected);
  });
});

describe("periods are calendar months in UTC", () => {
  test("the month boundary falls at midnight UTC", () => {
    expect(periodOf(Date.UTC(2026, 11, 31, 23, 59, 59, 999))).toBe("2026-12");
    expect(periodOf(Date.UTC(2027, 0, 1, 0, 0, 0, 0))).toBe("2027-01");
    expect(periodBounds("2026-12")).toEqual({ start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
  });

  test("the periods before, across a year", () => {
    expect(periodBefore("2027-01")).toBe("2026-12");
    expect(periodBefore("2026-03", 5)).toBe("2025-10");
    const periods = viewablePeriods("2027-01");
    expect(periods).toHaveLength(13);
    expect(periods[0]).toBe("2027-01");
    expect(periods[12]).toBe("2026-01");
  });

  test.each([
    ["2026-12", true],
    ["2026-13", false],
    ["2026-00", false],
    ["2026-1", false],
    ["December", false],
    [202612, false],
  ])("%p is a period: %p", (value, expected) => {
    expect(isPeriod(value)).toBe(expected);
  });
});

describe("job minutes", () => {
  test.each([
    [0, 1, 1],
    [0, 60_000, 1],
    [0, 60_001, 2],
    [0, 59_999, 1],
    [0, 600_000, 10],
    // Same instant, or a clock that ran backwards: still one minute, as it is billed.
    [5, 5, 1],
    [10, 5, 1],
  ])("from %i to %i is %i", (start, end, expected) => {
    expect(jobMinutes(start, end)).toBe(expected);
  });
});

describe("the figure that represents a destination", () => {
  const estimate = estimateOf({ jobs: 3, minutes: 40 }, 5_000, NOW - 5_000);

  test("reported, then entered, then the estimate, then unknown", () => {
    const reported = stored({ id: 2 });
    const entered = stored({ id: 9, source: "manual", basis: "entered", valueMicros: 777 });
    expect(chooseFigure([entered, reported], estimate, NOW)).toMatchObject({ basis: "reported", valueMicros: 500_000, source: "http_json" });
    expect(chooseFigure([entered], estimate, NOW)).toMatchObject({ basis: "entered", valueMicros: 777, source: "manual" });
    expect(chooseFigure([], estimate, NOW)).toEqual({
      basis: "estimate",
      minutes: 40,
      valueMicros: 200_000,
      billedMicros: null,
      coveredMicros: null,
      readAt: NOW - 5_000,
      appliesAt: NOW - 5_000,
      source: "observed",
      old: false,
      enteredBy: null,
      rateMicrosPerMinute: 5_000,
    });
  });

  test("no rate means no money figure: unknown", () => {
    expect(chooseFigure([], estimateOf({ jobs: 3, minutes: 40 }, null, NOW), NOW)).toMatchObject({
      basis: "unknown",
      valueMicros: null,
      minutes: null,
      source: null,
    });
  });

  test("the latest reading of a basis wins", () => {
    expect(chooseFigure([stored({ id: 1, valueMicros: 1 }), stored({ id: 5, valueMicros: 5 }), stored({ id: 3, valueMicros: 3 })], noEstimate, NOW).valueMicros).toBe(5);
  });

  test("an estimate is never added to a reported figure", () => {
    const figure = chooseFigure([stored({ valueMicros: 500_000, minutes: 100 })], estimate, NOW);
    expect(figure.valueMicros).toBe(500_000);
    expect(figure.minutes).toBe(100);
    expect(figure.rateMicrosPerMinute).toBeNull();
  });

  test("a reading older than six hours is old and still represents the destination", () => {
    expect(chooseFigure([stored({ readAt: NOW - OLD_AFTER_MS })], estimate, NOW).old).toBe(false);
    expect(chooseFigure([stored({ readAt: NOW - OLD_AFTER_MS - 1 })], estimate, NOW)).toMatchObject({ old: true, basis: "reported" });
  });

  test("a failed reading cannot be chosen: only good readings exist as StoredReading, and none gives the estimate", () => {
    // A failure is stored with no figures and is never passed here; with nothing good, the estimate stands, not zero.
    expect(chooseFigure([], estimate, NOW).basis).toBe("estimate");
    expect(chooseFigure([], noEstimate, NOW).valueMicros).toBeNull();
  });
});

describe("what is left", () => {
  const figure = (overrides: Partial<Figure>): Figure => ({ ...chooseFigure([stored()], noEstimate, NOW), ...overrides });

  test("of a budget, which may be overrun", () => {
    expect(budgetLeft(1_000_000, 400_000)).toBe(600_000);
    expect(budgetLeft(1_000_000, 1_400_000)).toBe(-400_000);
    expect(budgetLeft(null, 5)).toBeNull();
    expect(budgetLeft(5, null)).toBeNull();
  });

  test("of an allowance in minutes", () => {
    expect(allowanceLeft({ kind: "minutes", value: 3000 }, figure({ minutes: 1240 }))).toEqual({ kind: "minutes", included: 3000, left: 1760, workedOut: false });
  });

  test("of an allowance as an amount: what the source says was covered, else worked out and said so", () => {
    expect(allowanceLeft({ kind: "amount", value: 12_000_000 }, figure({ coveredMicros: 3_100_000 }))).toEqual({
      kind: "amount",
      included: 12_000_000,
      left: 8_900_000,
      workedOut: false,
    });
    expect(allowanceLeft({ kind: "amount", value: 12_000_000 }, figure({ coveredMicros: null, valueMicros: 20_000_000 }))).toEqual({
      kind: "amount",
      included: 12_000_000,
      left: 0,
      workedOut: true,
    });
    expect(allowanceLeft({ kind: "none", value: null }, figure({}))).toBeNull();
  });
});

describe("totals and budgets", () => {
  const reported = (valueMicros: number): Figure => chooseFigure([stored({ valueMicros })], noEstimate, NOW);
  const estimated = (minutes: number): Figure => chooseFigure([], estimateOf({ jobs: 1, minutes }, 10_000, NOW), NOW);
  const unknown: Figure = chooseFigure([], noEstimate, NOW);
  const settings = { budgetTotalMicros: 10_000_000, thresholds: [50, 80, 100], budgetAction: "switch_back" as const };
  const on = (destinationId: string) => ({ kind: "destination" as const, destinationId });

  test("the total names what part is an estimate and what part is unknown", () => {
    const total = totalOf([
      { destinationId: "a", figure: reported(3_000_000), budgetMicros: null },
      { destinationId: "b", figure: estimated(100), budgetMicros: null },
      { destinationId: "c", figure: unknown, budgetMicros: null },
    ]);
    expect(total).toMatchObject({
      valueMicros: 4_000_000,
      basis: "estimate",
      includesEstimate: true,
      incomplete: true,
      estimatedParts: ["b"],
      unknownParts: ["c"],
    });
  });

  test("with nothing known the total is unknown, never zero", () => {
    expect(totalOf([{ destinationId: "c", figure: unknown, budgetMicros: null }])).toMatchObject({ valueMicros: null, basis: "unknown", incomplete: true });
  });

  test("thresholds are crossed once: a mark stops the second report", () => {
    const figures = [{ destinationId: "a", figure: reported(8_500_000), budgetMicros: null }];
    const first = evaluateBudgets(figures, settings, [], { kind: "own" });
    expect(first.crossed.map((c) => [c.budget, c.threshold])).toEqual([
      ["total", 50],
      ["total", 80],
    ]);
    expect(first.budgets).toEqual([{ budget: "total", budgetMicros: 10_000_000, figureMicros: 8_500_000, basis: "reported", percent: 85, reached: false }]);
    const second = evaluateBudgets(figures, settings, [{ budget: "total", mark: "t50" }, { budget: "total", mark: "t80" }], { kind: "own" });
    expect(second.crossed).toEqual([]);
  });

  test("a destination's own budget is evaluated beside the total", () => {
    const figures = [{ destinationId: "a", figure: reported(2_000_000), budgetMicros: 2_000_000 }];
    const result = evaluateBudgets(figures, settings, [], on("a"));
    expect(result.budgets.map((b) => [b.budget, b.percent, b.reached])).toEqual([
      ["total", 20, false],
      ["a", 100, true],
    ]);
    expect(result.act).toEqual({ budget: "a", figureMicros: 2_000_000, budgetMicros: 2_000_000, basis: "reported" });
  });

  test("the action fires for the total or the budget of the destination that is on, and no other", () => {
    const figures = [
      { destinationId: "a", figure: reported(1_000_000), budgetMicros: null },
      { destinationId: "b", figure: reported(5_000_000), budgetMicros: 4_000_000 },
    ];
    // b is over its budget, but a is on and the total is not reached.
    expect(evaluateBudgets(figures, settings, [], on("a")).act).toBeNull();
    expect(evaluateBudgets(figures, settings, [], on("b")).act).toMatchObject({ budget: "b" });
    // An unrecognised value is not own runners: the total applies to it.
    const over = [{ destinationId: "a", figure: reported(11_000_000), budgetMicros: null }];
    expect(evaluateBudgets(over, settings, [], { kind: "unrecognised" }).act).toMatchObject({ budget: "total" });
  });

  test("the action never fires on own runners, when only warning, or twice in a period", () => {
    const over = [{ destinationId: "a", figure: reported(11_000_000), budgetMicros: null }];
    expect(evaluateBudgets(over, settings, [], { kind: "own" }).act).toBeNull();
    expect(evaluateBudgets(over, { ...settings, budgetAction: "warn" }, [], on("a")).act).toBeNull();
    expect(evaluateBudgets(over, settings, [{ budget: "total", mark: "action" }], on("a")).act).toBeNull();
    expect(evaluateBudgets(over, settings, [], on("a")).act).toMatchObject({ budget: "total", basis: "reported" });
  });

  test("with no reported figure the budget acts on the estimate, and says so", () => {
    const figures = [{ destinationId: "a", figure: estimated(2000), budgetMicros: null }];
    const result = evaluateBudgets(figures, settings, [], on("a"));
    expect(result.act).toEqual({ budget: "total", figureMicros: 20_000_000, budgetMicros: 10_000_000, basis: "estimate" });
    expect(result.crossed.every((c) => c.basis === "estimate")).toBe(true);
  });

  test("an unknown figure crosses nothing and fires nothing", () => {
    const figures = [{ destinationId: "a", figure: unknown, budgetMicros: 1 }];
    const result = evaluateBudgets(figures, { ...settings, budgetTotalMicros: 1 }, [], on("a"));
    expect(result.crossed).toEqual([]);
    expect(result.act).toBeNull();
    expect(result.budgets.map((b) => b.percent)).toEqual([null, null]);
  });

  test("a budget lowered below what is spent crosses every threshold at once", () => {
    const figures = [{ destinationId: "a", figure: reported(5_000_000), budgetMicros: null }];
    expect(evaluateBudgets(figures, { ...settings, budgetTotalMicros: 1_000_000 }, [], { kind: "own" }).crossed.map((c) => c.threshold)).toEqual([50, 80, 100]);
  });
});

describe("thresholds", () => {
  test.each([
    [[50, 80, 100], true],
    [[1], true],
    [[10, 20, 30, 40, 50], true],
    [[], false],
    [[10, 20, 30, 40, 50, 60], false],
    [[80, 50], false],
    [[50, 50], false],
    [[0, 50], false],
    [[101], false],
    [[50.5], false],
    ["50", false],
  ])("%j is valid: %p", (value, expected) => {
    expect(isValidThresholds(value)).toBe(expected);
  });
});
