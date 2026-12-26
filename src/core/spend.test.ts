import { describe, expect, test } from "bun:test";
import { addDestination, cloud, cloudHarness, cloudReady, events, HOSTED, OWN_LABELS, PROVIDER, run, spend, takeElsewhere, takeWithOwnRunner } from "../../tests/cloud-support";
import { bringUp, enable, type Harness } from "../../tests/support";
import { FakeUsageSource } from "../usage/fake";
import { readUsage } from "./spend";

const MIN = 60_000;
const HOUR = 60 * MIN;

async function withSources() {
  const github = new FakeUsageSource();
  const http = new FakeUsageSource();
  const h = await cloudHarness({ usageSources: { github_billing: github, http_json: http } });
  return { h, github, http };
}

/** A job that asked for `labels`, ran elsewhere for `ms` and finished. */
async function ranElsewhere(h: Harness, labels: string[], ms: number, workflowName = "ci") {
  const job = h.github.queueJob(labels, { workflowName });
  await run(h, MIN);
  takeElsewhere(h, job);
  h.clock.advance(ms);
  h.github.complete(job);
  await run(h, 2 * MIN);
  return job;
}

describe("figures and their basis", () => {
  test("with no source and no rate the figure is unknown, never zero, and says what would make it known", async () => {
    const h = await cloudHarness();
    await addDestination(h, { ...PROVIDER, rateMicrosPerMinute: null });
    await addDestination(h, { ...HOSTED, rateMicrosPerMinute: null });
    const view = await spend(h);
    expect(view.destinations.map((entry) => [entry.name, entry.figure.basis, entry.figure.valueMicros, entry.toKnow])).toEqual([
      [PROVIDER.name, "unknown", null, "set_a_rate_or_a_source"],
      [HOSTED.name, "unknown", null, "choose_how_github_figures_are_read"],
    ]);
    expect(view.total).toMatchObject({ valueMicros: null, incomplete: true });
    expect((await cloud(h)).spend).toMatchObject({ totalMicros: null, incomplete: true });
  });

  test("with a rate, the figure is an estimate: observed minutes of the connected repository times the rate, each job rounded up", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    await ranElsewhere(h, PROVIDER.labels, 61_000, "build");
    await ranElsewhere(h, PROVIDER.labels, 4 * MIN, "build");
    await ranElsewhere(h, PROVIDER.labels, 30_000, "deploy");
    // Not this destination's.
    await ranElsewhere(h, ["something-else"], 10 * MIN);
    const entry = (await spend(h)).destinations[0]!;
    expect(entry.figure).toMatchObject({ basis: "estimate", minutes: 7, valueMicros: 7 * 2_500, source: "observed", rateMicrosPerMinute: 2_500, billedMicros: null });
    expect(entry.estimate).toMatchObject({ jobs: 3, minutes: 7, valueMicros: 17_500 });
    expect(entry.observedByWorkflow).toEqual([
      { name: "build", jobs: 2, minutes: 6, valueMicros: 15_000 },
      { name: "deploy", jobs: 1, minutes: 1, valueMicros: 2_500 },
    ]);
    expect(entry.byWorkflow).toBeNull();
    expect(id).toBe(entry.id);
  });

  test("a reported figure is shown instead of the estimate, never added to it; the estimate stays beside it", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    await ranElsewhere(h, PROVIDER.labels, 2 * MIN);
    http.reports(id, { minutes: 500, valueMicros: 9_000_000, billedMicros: 4_000_000, coveredMicros: 5_000_000, byWorkflow: [{ name: "ci.yml", minutes: 500, valueMicros: 9_000_000 }] });
    await run(h, HOUR);
    const entry = (await spend(h)).destinations[0]!;
    expect(entry.figure).toMatchObject({ basis: "reported", source: "http_json", minutes: 500, valueMicros: 9_000_000, billedMicros: 4_000_000, coveredMicros: 5_000_000, old: false });
    expect(entry.estimate).toMatchObject({ jobs: 1, minutes: 2, valueMicros: 5_000 });
    expect(entry.byWorkflow).toEqual([{ name: "ci.yml", minutes: 500, valueMicros: 9_000_000 }]);
    expect((await spend(h)).total).toMatchObject({ valueMicros: 9_000_000, includesEstimate: false, incomplete: false });
  });

  test("a source is read once an hour, and at once when asked, but never twice within a minute", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(id, { minutes: 1, valueMicros: 1 });
    await run(h, 3 * HOUR, MIN);
    expect(http.calls.length).toBeGreaterThanOrEqual(3);
    expect(http.calls.length).toBeLessThanOrEqual(4);
    const before = http.calls.length;
    h.clock.advance(2 * MIN);
    await h.operator("POST", "/api/cloud/refresh", {});
    await h.operator("POST", "/api/cloud/refresh", {});
    expect(http.calls.length - before).toBe(1);
  });

  test("a failed reading is never a zero: the last good figure stays, grows old after six hours, and the failure is named", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(id, { minutes: 100, valueMicros: 2_000_000 });
    await run(h, HOUR, MIN);
    http.fails(id, "unreachable");
    await run(h, 2 * HOUR, MIN);
    let entry = (await spend(h)).destinations[0]!;
    expect(entry.figure).toMatchObject({ basis: "reported", valueMicros: 2_000_000, old: false });
    expect(entry.failure).toMatchObject({ failure: "unreachable" });
    await run(h, 5 * HOUR, MIN);
    entry = (await spend(h)).destinations[0]!;
    expect(entry.figure).toMatchObject({ basis: "reported", valueMicros: 2_000_000, old: true });
    // The log names the class only.
    expect(h.logs.filter((line) => line.includes("usage_read_failed")).every((line) => !line.includes("usage.example.com"))).toBe(true);
    http.reports(id, { minutes: 110, valueMicros: 2_200_000 });
    await run(h, HOUR, MIN);
    entry = (await spend(h)).destinations[0]!;
    expect(entry.figure).toMatchObject({ valueMicros: 2_200_000, old: false });
    expect(entry.failure).toBeNull();
  });

  test("a source that has never answered leaves the figure on the estimate or unknown", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, rateMicrosPerMinute: null, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.fails(id, "malformed");
    await run(h, HOUR, MIN);
    const entry = (await spend(h)).destinations[0]!;
    expect(entry.figure).toMatchObject({ basis: "unknown", valueMicros: null });
    expect(entry.failure).toMatchObject({ failure: "malformed" });
  });

  test("GitHub's figures: per category and per repository as reported, the account named, never per workflow", async () => {
    const { h, github } = await withSources();
    github.reports("*", {
      minutes: 300,
      valueMicros: 2_400_000,
      billedMicros: 400_000,
      coveredMicros: 2_000_000,
      byCategory: [{ name: "Actions Linux", minutes: 300, valueMicros: 2_400_000, billedMicros: 400_000, counted: true }],
      byRepository: [{ name: "octo/private-repo", minutes: 300, valueMicros: 2_400_000 }],
    });
    await addDestination(h, HOSTED);
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" })).status).toBe(200);
    const entry = (await spend(h)).destinations[0]!;
    expect(entry).toMatchObject({ account: "octo", usageSource: "github_billing", byWorkflow: null, toKnow: null });
    expect(entry.figure).toMatchObject({ basis: "reported", source: "github_billing", valueMicros: 2_400_000, billedMicros: 400_000, coveredMicros: 2_000_000 });
    expect(entry.byCategory).toHaveLength(1);
    expect(entry.byRepository).toEqual([{ name: "octo/private-repo", minutes: 300, valueMicros: 2_400_000 }]);
  });

  test("figures of a source the destination no longer has do not go on representing it", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(id, { minutes: 500, valueMicros: 9_000_000 });
    await run(h, HOUR);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "reported", valueMicros: 9_000_000 });

    // Entered by hand from now on: what is entered counts, not what the address said before.
    expect((await h.operator("PUT", `/api/cloud/destinations/${id}`, { usageSource: "manual" })).status).toBe(200);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "estimate", source: "observed" });
    expect((await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 900, valueMicros: 20_000_000 })).status).toBe(201);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "entered", source: "manual", valueMicros: 20_000_000 });
    expect((await spend(h)).total).toMatchObject({ valueMicros: 20_000_000, basis: "entered" });

    // No source at all: the estimate, labelled as one, and no figure from a source that is no longer read.
    expect((await h.operator("PUT", `/api/cloud/destinations/${id}`, { usageSource: "none" })).status).toBe(200);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "estimate", source: "observed", valueMicros: 0 });
  });

  test("a budget acts on what is entered now, not on what a source that was dropped last said", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u", budgetMicros: 10_000_000 });
    http.reports(id, { minutes: 500, valueMicros: 2_000_000 });
    await run(h, HOUR);
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { usageSource: "manual" });
    await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 900, valueMicros: 12_000_000 });
    const budget = (await spend(h)).budgets.find((entry) => entry.budget === id)!;
    expect(budget).toMatchObject({ figureMicros: 12_000_000, basis: "entered", reached: true });
    expect((await cloud(h)).warnings).toContainEqual(expect.objectContaining({ code: "over_budget", budget: id, figureMicros: 12_000_000, basis: "entered" }));
  });

  test("once GitHub's figures are no longer read, the last ones read do not go on standing for the destination", async () => {
    const { h, github } = await withSources();
    const id = await addDestination(h, HOSTED);
    github.reports("*", { minutes: 100, valueMicros: 800_000 });
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" })).status).toBe(200);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "reported", valueMicros: 800_000 });
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "none" })).status).toBe(200);
    const entry = (await spend(h)).destinations.find((destination) => destination.id === id)!;
    expect(entry.figure).toMatchObject({ basis: "estimate", source: "observed" });
  });

  test("set to none, GitHub is not asked for figures at all", async () => {
    const { h, github } = await withSources();
    await addDestination(h, HOSTED);
    await run(h, 3 * HOUR, MIN);
    await readUsage(h.core, { now: true });
    expect(github.calls).toEqual([]);
    expect(h.github.count("organizationBillingUsage")).toBe(0);
  });
});

describe("budgets and the total", () => {
  test("the total is the sum of what is known; it says when part of it is an estimate and when a part is missing", async () => {
    const h = await cloudHarness();
    const manual = await addDestination(h, { ...PROVIDER, usageSource: "manual", budgetMicros: 10_000_000 });
    await addDestination(h, { ...HOSTED, kind: "provider", name: "Estimated", rateMicrosPerMinute: 1_000_000 });
    await h.operator("POST", `/api/cloud/destinations/${manual}/readings`, { minutes: 10, valueMicros: 4_000_000 });
    await ranElsewhere(h, HOSTED.labels, 2 * MIN);
    await h.operator("PUT", "/api/cloud/budget", { totalMicros: 12_000_000 });
    let view = await spend(h);
    expect(view.total).toMatchObject({ valueMicros: 6_000_000, includesEstimate: true, incomplete: false });
    expect(view.budgets.map((budget) => [budget.budget, budget.name, budget.figureMicros, budget.budgetMicros, budget.percent, budget.reached])).toEqual([
      ["total", null, 6_000_000, 12_000_000, 50, false],
      [manual, PROVIDER.name, 4_000_000, 10_000_000, 40, false],
    ]);
    expect(view.destinations.find((entry) => entry.id === manual)).toMatchObject({ budgetMicros: 10_000_000, budgetLeftMicros: 6_000_000 });
    await addDestination(h, { ...PROVIDER, name: "Unknown", labels: ["u"], rateMicrosPerMinute: null });
    view = await spend(h);
    expect(view.total).toMatchObject({ valueMicros: 6_000_000, incomplete: true });
    expect((await cloud(h)).spend).toMatchObject({ period: "2023-11", totalMicros: 6_000_000, budgetMicros: 12_000_000, includesEstimate: true, incomplete: true });
  });

  test("an included allowance says how much of it is left", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual", included: { kind: "minutes", value: 3000 } });
    await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 1240, valueMicros: 3_100_000 });
    expect((await spend(h)).destinations[0]!.allowance).toMatchObject({ kind: "minutes", left: 1760 });
  });

  test("changing a budget's amount starts its warnings again; changing something else does not", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual", budgetMicros: 10_000_000 });
    await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 1, valueMicros: 9_000_000 });
    await run(h, MIN);
    const crossings = () => events(h).filter((event) => event.type === "threshold_crossed").map((event) => event.detail.threshold);
    expect(crossings()).toEqual([50, 80]);
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { name: "Renamed" });
    await run(h, MIN);
    expect(crossings()).toEqual([50, 80]);
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { budgetMicros: 18_000_000 });
    await run(h, MIN);
    expect(crossings()).toEqual([50, 80, 50]);
    expect((await spend(h)).crossed.map((mark) => mark.mark)).toEqual(["t50"]);
  });

  test("a removed destination keeps its figures for the period and takes no budget", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual", budgetMicros: 1_000_000 });
    await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 1, valueMicros: 3_000_000 });
    await h.operator("DELETE", `/api/cloud/destinations/${id}`);
    const view = await spend(h);
    expect(view.destinations).toMatchObject([{ id, removed: true, figure: { basis: "entered", valueMicros: 3_000_000 } }]);
    expect(view.total.valueMicros).toBe(3_000_000);
    expect(view.budgets).toEqual([]);
  });
});

describe("what the own runners did", () => {
  test("counts jobs run by runners this server started, in whole minutes, and values them at the comparison's rate as an estimate", async () => {
    const { h, token } = await cloudReady();
    const hosted = await addDestination(h, { ...HOSTED, rateMicrosPerMinute: 8_000 });
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    const job = h.github.queueJob(OWN_LABELS);
    await run(h, MIN);
    takeWithOwnRunner(h, job, runner!.name);
    h.clock.advance(5 * MIN + 1);
    h.github.complete(job);
    await run(h, 2 * MIN);
    let own = (await spend(h)).ownRunners;
    expect(own).toMatchObject({ jobs: 1, minutes: 6, comparison: null, savingMicros: null, basis: "estimate" });
    expect(own.completeSince).not.toBeNull();
    await h.operator("PUT", "/api/cloud/budget", { comparisonDestinationId: hosted });
    own = (await spend(h)).ownRunners;
    expect(own).toMatchObject({ jobs: 1, minutes: 6, comparison: { id: hosted, name: HOSTED.name, rateMicrosPerMinute: 8_000 }, savingMicros: 48_000, basis: "estimate" });
  });

  test("a comparison with no rate gives no saving rather than a zero", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, rateMicrosPerMinute: null });
    await h.operator("PUT", "/api/cloud/budget", { comparisonDestinationId: id });
    expect((await spend(h)).ownRunners).toMatchObject({ jobs: 0, minutes: 0, savingMicros: null });
  });
});

describe("periods", () => {
  test("a period ends on its last figure; the next starts from nothing, and the first reading of a new period also takes the closing figure", async () => {
    const { h, http } = await withSources();
    h.clock.time = Date.parse("2026-11-30T22:30:00Z");
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(id, { minutes: 900, valueMicros: 9_000_000 });
    await run(h, HOUR, MIN);
    expect(http.calls.map((call) => call.period)).toEqual(["2026-11"]);
    h.clock.time = Date.parse("2026-12-01T00:10:00Z");
    http.reports(id, { minutes: 5, valueMicros: 50_000 });
    await run(h, MIN);
    expect(http.calls.slice(1).map((call) => call.period)).toEqual(["2026-11", "2026-12"]);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ valueMicros: 50_000 });
    const november = await spend(h, "2026-11");
    expect(november).toMatchObject({ period: "2026-11", current: false });
    expect(november.destinations[0]!.figure).toMatchObject({ basis: "reported", old: false });
    h.clock.advance(30 * 24 * HOUR);
    expect((await spend(h, "2026-11")).destinations[0]!.figure.old).toBe(false);
  });
});
