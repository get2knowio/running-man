/**
 * The hold on a budget that counting every repository alone carried past its amount (specs/014-whole-landscape,
 * increment B, FR-023): how long it lasts, what ends it, and that it never keeps another budget from acting.
 * Each upgrade here is a server stopped and started on a database in which one repository was counted.
 * SIMULATED against the in-memory GitHub: it shows what the logic does, and nothing about GitHub.
 */
import { describe, expect, test } from "bun:test";
import { heldByExcess, periodOf } from "../../shared/spend";
import { appendCloudEvent } from "../../src/db/cloud-events";
import { writeCloud } from "../../src/db/cloud";
import { HOSTED, cloud, events, spend } from "../cloud-support";
import { FIRST, MIN, cloudMinutes, cloudSpend, restarted, upgraded as upgradedAfter, type Landscape } from "../landscape-support";
import type { Harness } from "../support";
import { ACME } from "../targets-support";

/** An upgrade of a server that had counted $0.025 of the $0.075 stored: the first repository's 5 minutes of 15. */
const upgraded = (totalMicros: number, before?: (context: Landscape) => unknown) => upgradedAfter(totalMicros, {}, before, cloudSpend);

const widenings = (h: Harness) => events(h).filter((event) => event.type === "counting_widened");
const widenedAt = (h: Harness) => h.db.query<{ at: number }, []>("SELECT at FROM cloud_events WHERE type = 'counting_widened'").get()!.at;
const switchBacks = (h: Harness) => events(h).filter((event) => event.type === "budget_switch_back");
const overBudget = async (h: Harness, budget = "total") => (await cloud(h)).warnings.find((entry) => entry.code === "over_budget" && entry.budget === budget);
const ON = JSON.stringify(HOSTED.labels);

describe("the rule", () => {
  test("a budget is held only while its figure less the excess is under its amount; with no excess it is never held", () => {
    expect(heldByExcess(75_000, 60_000, 50_000)).toBe(true);
    expect(heldByExcess(109_999, 60_000, 50_000)).toBe(true);
    expect(heldByExcess(110_000, 60_000, 50_000)).toBe(false);
    expect(heldByExcess(75_000, 60_000, 0)).toBe(false);
  });
});

describe("a budget held at an upgrade acts once spend reaches what one repository's count would have had to", () => {
  test("the record gives the excess, and the warning says at what figure the budget acts", async () => {
    // The first repository's 5 minutes are $0.025; with the second repository's 10, $0.075. The total budget is $0.06.
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(widenings(h)[0]!.detail).toMatchObject({
      beforeMicros: 25_000,
      afterMicros: 75_000,
      heldBudgets: ["total"],
      heldExcessMicros: [50_000],
      heldUntilMicros: [110_000],
      afterFirstLook: true,
      repositoriesLookedAt: 3,
      repositoriesNotLookedAt: 0,
    });
    expect(await overBudget(h)).toMatchObject({ figureMicros: 75_000, budgetMicros: 60_000, acted: false, canAct: true, sinceCounting: widenedAt(h), heldExcessMicros: 50_000, heldUntilMicros: 110_000 });
    expect(await overBudget(h)).not.toHaveProperty("holdSettling");
    expect((await spend(h)).budgets[0]).toMatchObject({ budget: "total", reached: true, held: { since: widenedAt(h), excessMicros: 50_000, untilMicros: 110_000, settled: true } });
  });

  test("blocker 2: spend in the first repository alone that passes the budget switches back, as the release before would have", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    expect(h.github.variable()).toBe(ON);
    // Twenty more minutes in the first repository: it alone now stands at $0.125 of $0.06, the whole count at $0.175.
    await cloudMinutes(h, hosts, FIRST, 20, 9010);
    await hosts.pass(3 * MIN);
    expect((await spend(h)).total.valueMicros).toBe(175_000);
    expect(switchBacks(h)).toHaveLength(1);
    expect(switchBacks(h)[0]!.detail).toMatchObject({ budget: "total", figureMicros: 175_000, budgetMicros: 60_000 });
    expect(h.github.variable()).toBeNull();
    expect(await overBudget(h)).toMatchObject({ acted: true });
    expect(await overBudget(h)).not.toHaveProperty("sinceCounting");
  });

  test("it acts at the figure the record names and not before: spend after the widening counts in full, in whichever repository", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    // Five minutes in another repository: $0.10, less the $0.05 that was only counted, is $0.05 of $0.06. Still held.
    await cloudMinutes(h, hosts, "acme/api", 5, 9010);
    await hosts.pass(3 * MIN);
    expect((await spend(h)).total.valueMicros).toBe(100_000);
    expect(switchBacks(h)).toEqual([]);
    expect(h.github.variable()).toBe(ON);
    expect(await overBudget(h)).toMatchObject({ figureMicros: 100_000, heldUntilMicros: 110_000 });
    // Two more: $0.11. The first repository alone stands at $0.025, and the budget acts all the same.
    await cloudMinutes(h, hosts, "acme/api", 2, 9011);
    await hosts.pass(3 * MIN);
    expect((await spend(h)).total.valueMicros).toBe(110_000);
    expect(switchBacks(h)).toHaveLength(1);
    expect(h.github.variable()).toBeNull();
  });

  test("blocker 2: an operator who raises the budget ends its hold, and spend that passes the new amount switches back", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    expect((await h.operator("PUT", "/api/cloud/budget", { totalMicros: 100_000, action: "switch_back" })).status).toBe(200);
    // Written down, with who did it: the hold ended because the amount was changed.
    expect(events(h).filter((event) => event.type === "counting_hold_released")).toEqual([
      { type: "counting_hold_released", cause: "operator", by: "alice", detail: { budget: "total", period: periodOf(h.clock.now()), reason: "budget_changed" } },
    ]);
    await cloudMinutes(h, hosts, FIRST, 5, 9010);
    await hosts.pass(3 * MIN);
    // $0.10 of $0.10: reached, with nothing held back although $0.05 of it was only counted.
    expect((await spend(h)).total.valueMicros).toBe(100_000);
    expect(switchBacks(h)).toHaveLength(1);
    expect(h.github.variable()).toBeNull();
  });

  test("an operator who sets an amount the figure already exceeds has seen the figure: the budget acts on the next tick", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    expect((await h.operator("PUT", "/api/cloud/budget", { totalMicros: 70_000, action: "switch_back" })).status).toBe(200);
    expect(await overBudget(h)).not.toHaveProperty("sinceCounting");
    await hosts.pass(MIN);
    expect(switchBacks(h)).toHaveLength(1);
    expect(h.github.variable()).toBeNull();
  });

  test("a change that is not of the amount ends nothing", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    expect((await h.operator("PUT", "/api/cloud/budget", { totalMicros: 60_000, action: "switch_back", thresholds: [50, 90] })).status).toBe(200);
    await hosts.pass(3 * MIN);
    expect(await overBudget(h)).toMatchObject({ heldUntilMicros: 110_000 });
    expect(switchBacks(h)).toEqual([]);
  });

  test("the hold is of the month it began in: in the next one the budget is what it always was", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    h.clock.advance(31 * 24 * 60 * MIN);
    await hosts.pass(MIN);
    await cloudMinutes(h, hosts, "acme/api", 12, 9010);
    await hosts.pass(3 * MIN);
    expect((await spend(h)).total.valueMicros).toBe(60_000);
    expect(switchBacks(h)).toHaveLength(1);
  });
});

describe("blocker 1: a held budget keeps no other budget from acting", () => {
  test("the total is held; the budget of the destination that is on is reached by spend that followed, and switches back", async () => {
    const context = await upgraded(60_000, ({ h, hosted }) => h.db.run("UPDATE cloud_destinations SET budget_micros = 100000 WHERE id = ?", [hosted]));
    const { h, hosts, hosted } = context;
    await hosts.pass(3 * MIN);
    // The destination's own figure was $0.075 of $0.10 when counting widened: not reached, so not held.
    expect(widenings(h)[0]!.detail).toMatchObject({ heldBudgets: ["total"], heldExcessMicros: [50_000] });
    await cloudMinutes(h, hosts, FIRST, 5, 9010);
    await hosts.pass(3 * MIN);
    // $0.10: the total is still held (less its excess, $0.05 of $0.06); the destination's budget is reached.
    const view = await spend(h);
    expect(view.budgets.map((budget) => [budget.budget, budget.figureMicros, budget.reached, budget.held !== undefined])).toEqual([
      ["total", 100_000, true, true],
      [hosted, 100_000, true, false],
    ]);
    expect(switchBacks(h)).toHaveLength(1);
    expect(switchBacks(h)[0]!.detail).toMatchObject({ budget: hosted, figureMicros: 100_000, budgetMicros: 100_000 });
    expect(h.github.variable()).toBeNull();
    expect(await overBudget(h, hosted)).toMatchObject({ acted: true });
  });
});

describe("finding 4: what was spent before the upgrade and is only seen after it is not spend that followed", () => {
  /** A cloud job of a second repository that ran while the server was down: ten minutes, never looked at. */
  const whileDown = ({ h, hosts }: Landscape) => cloudMinutes(h, hosts, "acme/web", 10, 9011);

  test("the excess is settled after each repository's first complete look, and the budget it carries past its amount is held", async () => {
    // $0.10: the $0.075 stored does not reach it. The ten minutes found by the first look, $0.05 more, do.
    const { h, hosts } = await upgraded(100_000, whileDown);
    await hosts.pass(3 * MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(widenings(h)[0]!.detail).toMatchObject({ beforeMicros: 25_000, afterMicros: 125_000, heldBudgets: ["total"], heldExcessMicros: [100_000], heldUntilMicros: [200_000], afterFirstLook: true });
    expect((await spend(h)).total.valueMicros).toBe(125_000);
    expect(switchBacks(h)).toEqual([]);
    expect(h.github.variable()).toBe(ON);
    expect(h.github.variableDeletes).toBe(0);
  });

  test("while a repository has not had its first complete look nothing is written, and a budget acts only as one repository's count says", async () => {
    const { h, hosts } = await upgraded(60_000, ({ h }) => void h.github.rateLimitedFor.add(ACME));
    await hosts.pass(5 * MIN);
    expect(widenings(h)).toEqual([]);
    expect(switchBacks(h)).toEqual([]);
    expect(await overBudget(h)).toMatchObject({ figureMicros: 75_000, heldExcessMicros: 50_000, heldUntilMicros: 110_000, holdSettling: true });
    expect((await spend(h)).budgets[0]!.held).toMatchObject({ settled: false });
    // The organization's repositories can be looked at again: the record follows their first complete look.
    h.github.rateLimitedFor.delete(ACME);
    await hosts.pass(3 * MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(widenings(h)[0]!.detail).toMatchObject({ heldBudgets: ["total"], heldExcessMicros: [50_000], afterFirstLook: true, repositoriesLookedAt: 3, repositoriesNotLookedAt: 0 });
    expect(switchBacks(h)).toEqual([]);
  });

  test("meanwhile the first repository's own spend still acts: nothing 0.9.0 would have switched back is held", async () => {
    const { h, hosts } = await upgraded(60_000, ({ h }) => void h.github.rateLimitedFor.add(ACME));
    await cloudMinutes(h, hosts, FIRST, 7, 9010);
    await hosts.pass(90_000);
    // The first repository alone: 12 minutes, $0.06 of $0.06. The organization's repositories are still waited for.
    expect(widenings(h)).toEqual([]);
    expect(switchBacks(h)).toHaveLength(1);
    expect(h.github.variable()).toBeNull();
  });

  test("a first complete look is waited for no longer than an hour, and the record says it was written without one", async () => {
    // A job waits in each repository, and GitHub gives no run in a listing and says there are more: every
    // repository is looked at, and none completely.
    const { h, hosts } = await upgraded(60_000, ({ h }) => {
      for (const repoFullName of [FIRST, "acme/api", "acme/web"]) h.github.queueJob(["self-hosted", "linux", "X64"], { repoFullName, workflowName: "x64 tests" });
      h.github.runsPage = 0;
    });
    await hosts.pass(2 * MIN);
    // Nothing needs to tick for the hour to pass: a minute short of it, and then past it.
    h.clock.advance(57 * MIN);
    await hosts.pass(30_000);
    expect(widenings(h)).toEqual([]);
    expect(await overBudget(h)).toMatchObject({ heldUntilMicros: 110_000, holdSettling: true });
    await hosts.pass(MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(widenings(h)[0]!.detail).toMatchObject({ heldBudgets: ["total"], heldExcessMicros: [50_000], afterFirstLook: false, repositoriesLookedAt: 0, repositoriesNotLookedAt: 3 });
    expect(await overBudget(h)).not.toHaveProperty("holdSettling");
    expect(switchBacks(h)).toEqual([]);
  });

  test("a repository that is not being looked at at all is not waited for", async () => {
    const { h, hosts } = await upgraded(60_000, ({ h }) => void (h.github.installations.find((entry) => entry.id === ACME)!.suspended = true));
    await hosts.pass(12 * MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(widenings(h)[0]!.detail).toMatchObject({ heldBudgets: ["total"], afterFirstLook: false, repositoriesLookedAt: 1, repositoriesNotLookedAt: 2 });
  });
});

describe("a record written before the excess was kept", () => {
  /** As the commit that began counting every repository wrote it: the budgets named, the total before and after, no excess. */
  const legacy = (budgets: (hosted: string) => string[], destinationBudget: number | null = null) =>
    async ({ h, hosted }: Landscape) => {
      if (destinationBudget !== null) h.db.run("UPDATE cloud_destinations SET budget_micros = ? WHERE id = ?", [destinationBudget, hosted]);
      appendCloudEvent(h.db, {
        at: h.clock.now(),
        type: "counting_widened",
        cause: "system",
        detail: { period: periodOf(h.clock.now()), repositories: 3, beforeMicros: 25_000, afterMicros: 75_000, heldBudgets: budgets(hosted) },
      });
    };

  test("the total budget's excess is the difference the record gives: held as a new record would hold it, and no longer", async () => {
    const { h, hosts } = await upgraded(60_000, legacy(() => ["total"]));
    await hosts.pass(3 * MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(await overBudget(h)).toMatchObject({ heldExcessMicros: 50_000, heldUntilMicros: 110_000 });
    expect(switchBacks(h)).toEqual([]);
    await cloudMinutes(h, hosts, FIRST, 7, 9010);
    await hosts.pass(3 * MIN);
    expect((await spend(h)).total.valueMicros).toBe(110_000);
    expect(switchBacks(h)).toHaveLength(1);
  });

  test("a destination's budget has no excess on record: its hold ends, and the budget acts", async () => {
    const { h, hosts, hosted } = await upgraded(60_000, legacy((hosted) => ["total", hosted], 70_000));
    await hosts.pass(3 * MIN);
    expect(await overBudget(h, hosted)).not.toHaveProperty("sinceCounting");
    expect(switchBacks(h)).toHaveLength(1);
    expect(switchBacks(h)[0]!.detail).toMatchObject({ budget: hosted, figureMicros: 75_000, budgetMicros: 70_000 });
    expect(h.github.variable()).toBeNull();
  });
});

describe("finding 5: the hold is said only where a switch-back is what would otherwise happen", () => {
  test("with the action set to warn only, nothing is said to wait", async () => {
    const context = await cloudSpend();
    context.h.db.run("DELETE FROM cloud_events WHERE type = 'counting_widened'");
    context.h.db.run("DELETE FROM budget_marks");
    writeCloud(context.h.db, { budgetTotalMicros: 60_000, budgetAction: "warn" });
    context.h.github.changeOutside("RUNNING_MAN_RUNS_ON", ON);
    const { h, hosts } = restarted(context);
    await hosts.pass(3 * MIN);
    expect((await cloud(h)).state.kind).toBe("destination");
    const warning = await overBudget(h);
    expect(warning).toMatchObject({ figureMicros: 75_000, acted: false });
    for (const key of ["sinceCounting", "heldExcessMicros", "heldUntilMicros", "holdSettling"]) expect(warning).not.toHaveProperty(key);
    expect((await spend(h)).budgets[0]).not.toHaveProperty("held");
  });

  test("with new jobs already on own runners, nothing is said to wait", async () => {
    const context = await cloudSpend();
    context.h.db.run("DELETE FROM cloud_events WHERE type = 'counting_widened'");
    context.h.db.run("DELETE FROM budget_marks");
    writeCloud(context.h.db, { budgetTotalMicros: 60_000, budgetAction: "switch_back" });
    const { h, hosts } = restarted(context);
    await hosts.pass(3 * MIN);
    expect((await cloud(h)).state.kind).toBe("own");
    const warning = await overBudget(h);
    expect(warning).toMatchObject({ figureMicros: 75_000, acted: false });
    for (const key of ["sinceCounting", "heldExcessMicros", "heldUntilMicros", "holdSettling"]) expect(warning).not.toHaveProperty(key);
    // The record is the same either way: what would be held, were a destination turned on.
    expect(widenings(h)[0]!.detail).toMatchObject({ heldBudgets: ["total"], heldExcessMicros: [50_000] });
  });
});
