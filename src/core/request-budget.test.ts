import { describe, expect, test } from "bun:test";
import { createRequestBudget, REQUESTS_PER_HOUR, type RequestPriority } from "./request-budget";

class FakeClock {
  time = 1_800_000_000_000;
  now = () => this.time;
  advance(ms: number) {
    this.time += ms;
  }
}

const drain = (budget: ReturnType<typeof createRequestBudget>, priority: RequestPriority, most = 10_000) => {
  let taken = 0;
  while (taken < most && budget.charge(priority)) taken++;
  return taken;
};

describe("the request budget", () => {
  test("never more than 600 charges in any rolling hour, however they are asked for", () => {
    const clock = new FakeClock();
    const budget = createRequestBudget(clock);
    const charges: number[] = [];
    // Three hours of every use asking far more often than it would.
    for (let second = 0; second < 3 * 3600; second++) {
      for (const priority of ["sweep", "jobs", "runs", "variable", "operator"] as const) {
        if (budget.charge(priority)) charges.push(clock.time);
      }
      clock.advance(1_000);
    }
    expect(charges.length).toBeGreaterThan(REQUESTS_PER_HOUR);
    let start = 0;
    for (let end = 0; end < charges.length; end++) {
      while (charges[end]! - charges[start]! >= 3_600_000) start++;
      expect(end - start + 1).toBeLessThanOrEqual(REQUESTS_PER_HOUR);
    }
  });

  test("a charge frees an hour later, not sooner", () => {
    const clock = new FakeClock();
    const budget = createRequestBudget(clock, 5);
    expect(drain(budget, "operator")).toBe(5);
    clock.advance(3_599_999);
    expect(budget.charge("operator")).toBe(false);
    clock.advance(1);
    expect(budget.charge("operator")).toBe(true);
    expect(budget.used()).toBe(1);
  });

  test("under pressure the order of sacrifice is sweeps, per-run jobs, run listings, and the variable last", () => {
    const clock = new FakeClock();
    const budget = createRequestBudget(clock);
    const order: RequestPriority[] = ["sweep", "jobs", "runs", "variable"];
    const refusedAt: Partial<Record<RequestPriority, number>> = {};
    // Everything asks in turn until nothing is given any more.
    for (let round = 0; round < 1000; round++) {
      for (const priority of order) {
        if (!budget.charge(priority) && refusedAt[priority] === undefined) refusedAt[priority] = budget.used();
      }
    }
    expect(refusedAt.sweep!).toBeLessThan(refusedAt.jobs!);
    expect(refusedAt.jobs!).toBeLessThan(refusedAt.runs!);
    expect(refusedAt.runs!).toBeLessThan(refusedAt.variable!);
    // The variable keeps its sixty an hour to the end: at least sixty are left when the run listings stop.
    expect(REQUESTS_PER_HOUR - refusedAt.runs!).toBeGreaterThanOrEqual(60);
    // What an operator asked for is refused only when the hour is spent.
    expect(drain(budget, "operator")).toBe(REQUESTS_PER_HOUR - refusedAt.variable!);
    expect(budget.used()).toBe(REQUESTS_PER_HOUR);
  });

  test("a refusal is an answer, not an error, and says since when that use has been skipped", () => {
    const clock = new FakeClock();
    const budget = createRequestBudget(clock, 400);
    expect(drain(budget, "sweep")).toBe(80);
    expect(budget.skipped()).toEqual({ sweep: clock.time });
    const since = clock.time;
    clock.advance(60_000);
    expect(budget.charge("sweep")).toBe(false);
    expect(budget.skipped()).toEqual({ sweep: since });
    // Once the hour has passed it is given again, and no longer reported as skipped.
    clock.advance(3_600_000);
    expect(budget.charge("sweep")).toBe(true);
    expect(budget.skipped()).toEqual({});
  });
});
