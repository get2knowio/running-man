import { describe, expect, test } from "bun:test";
import { addDestination, choose, cloud, cloudHarness, cloudReady, events, eventTypes, HOSTED, OWN_LABELS, PROVIDER, refresh, run, spend, takeElsewhere, VARIABLE } from "../../tests/cloud-support";
import { createHarness, type Harness } from "../../tests/support";
import { getCloudSettings } from "../db/cloud";
import { listMarks } from "../db/usage";
import { periodOf } from "../../shared/spend";
import { currentState, switchBackNow } from "./cloud-switch";

const MIN = 60_000;
const HOUR = 60 * MIN;

const warnings = async (h: Harness) => (await cloud(h)).warnings;
const codes = async (h: Harness) => (await warnings(h)).map((warning) => warning.code);

/** A destination on, with a switch-back time an hour away. */
async function on(switchBack: unknown = { afterMinutes: 60 }, paired = false) {
  const h = paired ? (await cloudReady()).h : await cloudHarness();
  const id = await addDestination(h, PROVIDER);
  expect((await choose(h, id, { switchBack })).status).toBe(200);
  return { h, id };
}

/** A manual figure for a destination, in dollars. */
const enter = (h: Harness, id: string, dollars: number, minutes = 100) =>
  h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes, valueMicros: Math.round(dollars * 1_000_000) });

describe("the switch-back time", () => {
  test("when it falls due the variable is removed, read back and the change recorded, within one tick", async () => {
    const { h } = await on();
    await run(h, HOUR - 5_000);
    expect(h.github.variable()).not.toBeNull();
    const from = h.github.log.length;
    await run(h, 5_000);
    // The tick's own reading may come first; the switch-back itself is GET, DELETE, GET.
    expect(h.github.log.slice(from).filter((entry) => entry.method.endsWith("Variable")).map((entry) => entry.method).slice(-3)).toEqual(["getVariable", "deleteVariable", "getVariable"]);
    expect(h.github.variable()).toBeNull();
    expect(currentState(h.core)).toEqual({ kind: "own", explicit: false, stale: false });
    expect(events(h).at(-1)).toMatchObject({ type: "auto_switch_back", cause: "timer", by: null, detail: { outcome: "done", target: "own", to: "own" } });
    expect(getCloudSettings(h.db)).toMatchObject({ switchBackAt: null, switchBackOverdueSince: null, changedOutside: false });
    expect((await cloud(h)).state.changedBy).toMatchObject({ cause: "timer", by: null });
    // Once: nothing more is written afterwards.
    await run(h, HOUR);
    expect(h.github.variableDeletes).toBe(1);
  });

  test("an unrecognised value counts as not own runners: it is removed when the time falls due", async () => {
    const { h } = await on();
    h.github.changeOutside(VARIABLE, "not a list at all");
    await run(h, HOUR);
    expect(h.github.variable()).toBeNull();
    expect(eventTypes(h).slice(-2)).toEqual(["external_change", "auto_switch_back"]);
  });

  // One value a test: each pairs a host of its own, and a tick with a host paired does the pool's work as well.
  test.each([JSON.stringify(OWN_LABELS), "  "])("a value that already means own runners when the time falls due is left exactly as it is: %j", async (value) => {
    // With a host paired: the labels mean own runners because its runners carry them.
    const { h } = await on(undefined, true);
    // Set outside since the last reading: the stored state still says the destination is on.
    h.github.changeOutside(VARIABLE, value);
    expect(await switchBackNow(h.core, "timer")).toBe("already_own");
    expect(h.github.variable()).toBe(value);
    expect(h.github.writes().filter((entry) => entry.method === "deleteVariable")).toEqual([]);
    expect(currentState(h.core).kind).toBe("own");
    expect(eventTypes(h)).not.toContain("auto_switch_back");
    // And the time is cleared, as for any change to own runners.
    expect(getCloudSettings(h.db).switchBackAt).toBeNull();
    // Two hours on, well past the time that was set: a tick each minute, which is as often as the variable is read
    // and takes in the minute the time would have fallen due. Twelve times as many ticks would show nothing more.
    await run(h, 2 * HOUR, MIN);
    expect(h.github.variable()).toBe(value);
    expect(h.github.writes().filter((entry) => entry.method === "deleteVariable")).toEqual([]);
  });

  test("while GitHub cannot be reached it tries again no more often than every 15 s and no less often than every 60 s, and says since when it is overdue", async () => {
    const { h } = await on();
    await run(h, HOUR - 5_000);
    h.github.failing.add("deleteVariable");
    const attempts: number[] = [];
    const remove = h.github.deleteVariable.bind(h.github);
    h.github.deleteVariable = async (repo, name) => {
      attempts.push(h.clock.now());
      return remove(repo, name);
    };
    await run(h, 10 * MIN);
    const gaps = attempts.slice(1).map((at, index) => at - attempts[index]!);
    expect(attempts.length).toBeGreaterThan(8);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(15_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60_000);
    const settings = getCloudSettings(h.db);
    expect(settings.switchBackOverdueSince).toBe(attempts[0]!);
    expect(await warnings(h)).toContainEqual({ code: "switch_back_overdue", since: attempts[0]!, canAct: true });
    // Recorded once as overdue, not once per attempt.
    expect(events(h).filter((event) => event.type === "auto_switch_back").map((event) => event.detail.outcome)).toEqual(["overdue"]);

    h.github.failing.delete("deleteVariable");
    await run(h, MIN);
    expect(h.github.variable()).toBeNull();
    expect(events(h).filter((event) => event.type === "auto_switch_back").map((event) => event.detail.outcome)).toEqual(["overdue", "done"]);
    expect(getCloudSettings(h.db).switchBackOverdueSince).toBeNull();
    expect(await codes(h)).not.toContain("switch_back_overdue");
  });

  test("due while the server was down: done on the first tick after it starts", async () => {
    const { h } = await on();
    h.clock.advance(5 * HOUR);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await restarted.reconciler.tick();
    expect(h.github.variable()).toBeNull();
    expect(events(restarted).at(-1)).toMatchObject({ type: "auto_switch_back", detail: { outcome: "done" } });
  });

  test("a change to own runners made outside clears the time; a change to anything else keeps it", async () => {
    const { h } = await on();
    h.github.changeOutside(VARIABLE, JSON.stringify(HOSTED.labels));
    await run(h, MIN);
    expect(getCloudSettings(h.db).switchBackAt).not.toBeNull();
    h.github.changeOutside(VARIABLE, null);
    await run(h, MIN);
    expect(getCloudSettings(h.db).switchBackAt).toBeNull();
    // Set again outside: there is no time any more, and nothing is removed at the old one.
    h.github.changeOutside(VARIABLE, JSON.stringify(PROVIDER.labels));
    await run(h, 2 * HOUR);
    expect(h.github.variable()).toBe(JSON.stringify(PROVIDER.labels));
    expect(h.github.variableDeletes).toBe(0);
  });

  test("the operator switching back clears the time; choosing again sets the one chosen then", async () => {
    const { h, id } = await on({ afterMinutes: 30 });
    const first = getCloudSettings(h.db);
    expect(first).toMatchObject({ switchBackSetBy: "alice" });
    expect(first.switchBackAt! - h.clock.now()).toBe(30 * MIN);
    await choose(h, "own");
    expect(getCloudSettings(h.db)).toMatchObject({ switchBackAt: null, switchBackSetBy: null });
    expect(events(h).at(-1)).toMatchObject({ type: "switch_confirmed", detail: { switchBackCleared: true } });
    await choose(h, id, { switchBack: null });
    expect(getCloudSettings(h.db).switchBackAt).toBeNull();
    await run(h, 3 * HOUR);
    expect(h.github.variable()).not.toBeNull();
  });

  test("with no switch-back time, a warning appears once the state has lasted 24 hours", async () => {
    const { h } = await on(null);
    await run(h, 23 * HOUR, MIN);
    expect(await codes(h)).not.toContain("on_without_switch_back");
    await run(h, HOUR, MIN);
    expect(await warnings(h)).toContainEqual({ code: "on_without_switch_back", since: getCloudSettings(h.db).stateSince! });
    // Setting a time takes the warning away.
    expect((await h.operator("PUT", "/api/cloud/switch-back", { afterMinutes: 10 })).status).toBe(200);
    expect(await codes(h)).not.toContain("on_without_switch_back");
  });

  // A day of ticks of its own, so a test of its own.
  test("the same warning appears for a value set outside", async () => {
    const other = await cloudHarness();
    other.github.changeOutside(VARIABLE, '["set","outside"]');
    await run(other, 25 * HOUR, MIN);
    expect(await codes(other)).toContain("on_without_switch_back");
  });

  test("without write access nothing is attempted, and the view says the guard cannot act", async () => {
    const { h } = await on();
    h.github.grantVariables("read");
    await run(h, 2 * HOUR);
    expect(h.github.count("deleteVariable")).toBe(0);
    expect(h.github.variable()).not.toBeNull();
    const view = await cloud(h);
    expect(view.warnings).toContainEqual({ code: "switch_back_overdue", since: expect.any(Number), canAct: false });
    expect(events(h).filter((event) => event.type === "auto_switch_back")).toMatchObject([{ detail: { outcome: "overdue", reason: "no_write_access" } }]);

    // The permission is taken away altogether: the last reading and its age stay on show.
    h.github.grantVariables("none");
    await run(h, 10 * MIN);
    const lost = await cloud(h);
    expect(lost.state).toMatchObject({ kind: "unknown", reason: "permission", lastKnown: { kind: "destination" } });
    expect(lost.warnings).toContainEqual({ code: "permission_lost", readingAt: lost.state.readingAt, lastKnown: expect.stringContaining("dst:") });
    // It returns: the overdue switch-back is carried out.
    h.github.grantVariables("write");
    await run(h, 3 * MIN);
    expect(h.github.variable()).toBeNull();
  });

  test("the time can be set, changed and cleared while a destination is on, and each is recorded; not while on own runners", async () => {
    const { h } = await on(null);
    const put = (body: unknown) => h.operator("PUT", "/api/cloud/switch-back", body);
    expect((await put({ afterMinutes: 4 })).status).toBe(400);
    expect((await put({ afterMinutes: 30 * 24 * 60 + 1 })).status).toBe(400);
    expect((await put({ at: h.clock.now() - 1 })).status).toBe(400);
    expect((await put("soon")).status).toBe(400);
    expect((await put({ afterMinutes: 5 })).status).toBe(200);
    expect((await put({ at: h.clock.now() + 2 * HOUR })).status).toBe(200);
    expect((await put(null)).status).toBe(200);
    expect(events(h).slice(-3).map((event) => [event.type, event.cause, event.by])).toEqual([
      ["switch_back_time_set", "operator", "alice"],
      ["switch_back_time_set", "operator", "alice"],
      ["switch_back_time_cleared", "operator", "alice"],
    ]);
    await choose(h, "own");
    const refused = await put({ afterMinutes: 60 });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "not_applicable" });
  });
});

describe("the budget action", () => {
  /** A provider destination with figures entered by hand, on, with the action set to switch back. */
  async function budgeted(options: { total?: number | null; own?: number | null; action?: string } = {}) {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual", budgetMicros: options.own === undefined ? null : options.own === null ? null : options.own * 1_000_000 });
    const other = await addDestination(h, { ...HOSTED, name: "Other", kind: "provider", usageSource: "manual", budgetMicros: 5_000_000 });
    await h.operator("PUT", "/api/cloud/budget", { totalMicros: options.total == null ? null : options.total * 1_000_000, action: options.action ?? "switch_back" });
    await choose(h, id, { switchBack: null });
    return { h, id, other };
  }

  test("fires when the budget of the destination that is on is reached: removes the variable, and records the budget, the figure and its basis", async () => {
    const { h, id } = await budgeted({ own: 10 });
    await enter(h, id, 9.99);
    await run(h, MIN);
    expect(h.github.variable()).not.toBeNull();
    await enter(h, id, 10);
    await h.reconciler.tick();
    expect(h.github.variable()).toBeNull();
    expect(events(h).at(-1)).toMatchObject({
      type: "budget_switch_back",
      cause: "budget",
      by: null,
      detail: { outcome: "done", budget: id, figureMicros: 10_000_000, budgetMicros: 10_000_000, basis: "entered" },
    });
    expect(listMarks(h.db, periodOf(h.clock.now())).filter((mark) => mark.mark === "action")).toMatchObject([{ budget: id, figureMicros: 10_000_000, basis: "entered" }]);
    expect((await cloud(h)).state.changedBy).toMatchObject({ cause: "budget" });
  });

  test("fires for the total, but not for the budget of a destination that is not the one on", async () => {
    const { h, id, other } = await budgeted({ total: 20 });
    await enter(h, other, 6);
    await run(h, MIN);
    // The other destination is over its own budget: a warning, and nothing is switched.
    expect(h.github.variable()).not.toBeNull();
    expect(await warnings(h)).toContainEqual(expect.objectContaining({ code: "over_budget", budget: other, acted: false }));
    await enter(h, id, 14);
    await h.reconciler.tick();
    expect(h.github.variable()).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "budget_switch_back", detail: { budget: "total", figureMicros: 20_000_000 } });
  });

  test("fires once per budget and period: after the operator turns the destination on again it does not fire again", async () => {
    const { h, id } = await budgeted({ own: 10 });
    await enter(h, id, 12);
    await h.reconciler.tick();
    expect(h.github.variableDeletes).toBe(1);

    // Turning it on again needs a confirmation that names the budget.
    const refused = await choose(h, id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "confirmation_required", needed: ["over_budget"], details: [{ code: "over_budget", budgets: [id] }] });
    expect((await choose(h, id, { confirm: ["over_budget"] })).status).toBe(200);
    expect(eventTypes(h).slice(-3)).toEqual(["overbudget_confirmed", "switch_requested", "switch_confirmed"]);
    expect(listMarks(h.db, periodOf(h.clock.now())).map((mark) => mark.mark).sort()).toEqual(["action", "override", "t100", "t50", "t80"]);

    await enter(h, id, 50);
    await run(h, 2 * HOUR);
    expect(h.github.variable()).not.toBeNull();
    expect(h.github.variableDeletes).toBe(1);
    // Confirmed once: choosing it again later in the period asks nothing more.
    await choose(h, "own");
    expect((await choose(h, id)).status).toBe(200);
  });

  test("a new period is a new budget: the action can fire again", async () => {
    const h = await cloudHarness({});
    h.clock.time = Date.parse("2026-11-30T20:00:00Z");
    await refresh(h);
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual", budgetMicros: 10_000_000 });
    await h.operator("PUT", "/api/cloud/budget", { action: "switch_back" });
    await choose(h, id, { switchBack: null });
    await enter(h, id, 11);
    await h.reconciler.tick();
    expect(h.github.variableDeletes).toBe(1);
    await choose(h, id, { confirm: ["over_budget"], switchBack: null });

    h.clock.time = Date.parse("2026-12-01T00:00:01Z");
    await run(h, MIN);
    // December starts from nothing: no figure, so nothing to act on.
    expect(h.github.variable()).not.toBeNull();
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "estimate", valueMicros: 0 });
    await enter(h, id, 10);
    await h.reconciler.tick();
    expect(h.github.variableDeletes).toBe(2);
    // November's figures are still there to read.
    expect((await spend(h, "2026-11")).destinations[0]!.figure).toMatchObject({ basis: "entered", valueMicros: 11_000_000 });
  });

  test("when the figure is an estimate the record says so", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, rateMicrosPerMinute: 1_000_000, budgetMicros: 3_000_000 });
    await h.operator("PUT", "/api/cloud/budget", { action: "switch_back" });
    await choose(h, id, { switchBack: null });
    const job = h.github.queueJob(PROVIDER.labels);
    await run(h, MIN);
    takeElsewhere(h, job);
    h.clock.advance(3 * MIN);
    h.github.complete(job);
    await run(h, 2 * MIN);
    expect(h.github.variable()).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "budget_switch_back", detail: { basis: "estimate", figureMicros: 3_000_000 } });
  });

  test("set to warn, a budget reached warns and nothing is switched", async () => {
    const { h, id } = await budgeted({ own: 10, action: "warn" });
    await enter(h, id, 99);
    await run(h, HOUR);
    expect(h.github.variable()).not.toBeNull();
    expect(await warnings(h)).toContainEqual(expect.objectContaining({ code: "over_budget", budget: id, name: PROVIDER.name, basis: "entered", acted: false }));
    expect(eventTypes(h)).not.toContain("budget_switch_back");
  });

  test("thresholds are recorded once each as they are crossed", async () => {
    const { h, id } = await budgeted({ own: 10, action: "warn" });
    await enter(h, id, 5);
    await run(h, 10 * MIN);
    await enter(h, id, 8.5);
    await run(h, 10 * MIN);
    const crossed = events(h).filter((event) => event.type === "threshold_crossed");
    expect(crossed.map((event) => [event.cause, event.detail.budget, event.detail.threshold, event.detail.basis])).toEqual([
      ["system", id, 50, "entered"],
      ["system", id, 80, "entered"],
    ]);
    expect(await warnings(h)).toContainEqual(expect.objectContaining({ code: "threshold", budget: id, threshold: 80 }));
  });

  test("without write access nothing is attempted, and the warning says the action cannot act", async () => {
    const { h, id } = await budgeted({ own: 10 });
    h.github.grantVariables("read");
    await run(h, 2 * MIN);
    await enter(h, id, 20);
    await run(h, HOUR);
    expect(h.github.count("deleteVariable")).toBe(0);
    expect(await warnings(h)).toContainEqual(expect.objectContaining({ code: "over_budget", budget: id, acted: false, canAct: false }));
    expect(listMarks(h.db, periodOf(h.clock.now())).some((mark) => mark.mark === "action")).toBe(false);
  });

  test("an attempt GitHub does not confirm is tried again, no sooner than fifteen seconds later", async () => {
    const { h, id } = await budgeted({ own: 10 });
    h.github.failing.add("deleteVariable");
    await enter(h, id, 20);
    const before = h.github.count("deleteVariable");
    await run(h, MIN);
    expect(h.github.count("deleteVariable") - before).toBe(4);
    h.github.failing.delete("deleteVariable");
    await run(h, 15_000);
    expect(h.github.variable()).toBeNull();
  });
});
