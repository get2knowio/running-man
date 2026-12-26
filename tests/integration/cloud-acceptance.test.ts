/**
 * The nine steps of the acceptance (spec.md, User Story 9) in order, against the
 * fake GitHub, fake usage sources and a manual clock.
 *
 * SIMULATED ONLY. This says what Running Man does with the answers it is given.
 * It says nothing about what GitHub, a GitHub-hosted runner or a provider does:
 * every such check is in evidence/acceptance-report.md and is pending.
 */
import { describe, expect, test } from "bun:test";
import { FakeUsageSource } from "../../src/usage/fake";
import { getJob } from "../../src/db/jobs";
import { addDestination, choose, cloud, cloudReady, events, eventTypes, HOSTED, OWN_LABELS, PROVIDER, spend, takeElsewhere, takeWithOwnRunner, VARIABLE } from "../cloud-support";
import { bringUp, enable, pollMac, view } from "../support";

const MIN = 60_000;
const HOUR = 60 * MIN;

describe("acceptance, simulated", () => {
  test("the nine steps in order", async () => {
    const github = new FakeUsageSource();
    const http = new FakeUsageSource();
    const { h, token } = await cloudReady({ usageSources: { github_billing: github, http_json: http } });
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    /** Time passes with the host in contact. */
    const pass = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10_000) {
        h.clock.advance(10_000);
        await pollMac(h, token, 1, [runner!.id]);
        await h.reconciler.tick();
      }
    };
    const variable = () => h.github.variable(VARIABLE);
    const lastEvents = (count: number) => eventTypes(h).slice(-count);

    // ── 1. A job on our own runner, the switch on own runners ───────────────
    expect(variable()).toBeNull();
    expect((await cloud(h)).state).toMatchObject({ kind: "own", stale: false });
    const first = h.github.queueJob(OWN_LABELS);
    await pass(MIN);
    takeWithOwnRunner(h, first, runner!.name);
    await pass(3 * MIN);
    h.github.complete(first);
    h.github.completeJob(runner!.name);
    await pass(MIN);
    expect(getJob(h.db, first)).toMatchObject({ askedFor: "own", routed: true, ownRunner: runner!.id, minutes: 3 });
    expect(h.github.writes().filter((entry) => entry.method.endsWith("Variable"))).toEqual([]);

    // ── 2. GitHub-hosted chosen: a new job asks for its labels; a job queued earlier keeps its own ──
    const hosted = await addDestination(h, { ...HOSTED, rateMicrosPerMinute: 8_000, budgetMicros: 5_000_000 });
    const provider = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u", budgetMicros: 10_000_000 });
    const earlier = h.github.queueJob(OWN_LABELS);
    await pass(MIN);
    expect((await choose(h, hosted, { switchBack: { afterMinutes: 240 } })).status).toBe(200);
    expect(variable()).toBe(JSON.stringify(HOSTED.labels));
    expect((await cloud(h)).state).toMatchObject({ kind: "destination", current: { destinationId: hosted, name: HOSTED.name }, changedBy: { cause: "operator", by: "alice" } });
    expect(lastEvents(2)).toEqual(["switch_requested", "switch_confirmed"]);
    h.clock.advance(5_000);
    // As GitHub would evaluate the workflow's line at queue time: the variable's value.
    const onHosted = h.github.queueJob(JSON.parse(variable()!) as string[]);
    await pass(2 * MIN);
    expect(getJob(h.db, earlier)).toMatchObject({ askedFor: "own", labels: OWN_LABELS, routed: true });
    expect(getJob(h.db, onHosted)).toMatchObject({ askedFor: `dst:${hosted}`, routed: true });
    takeElsewhere(h, onHosted);
    await pass(4 * MIN);
    h.github.complete(onHosted);
    h.github.complete(earlier, "cancelled");
    await pass(MIN);
    expect(getJob(h.db, onHosted)).toMatchObject({ status: "completed", ownRunner: null, minutes: 4 });

    // ── 3. The provider chosen, directly from the other destination ─────────
    const writes = h.github.writes().length;
    expect((await choose(h, provider, { switchBack: { afterMinutes: 60 } })).status).toBe(200);
    expect(h.github.writes().length - writes).toBe(1);
    expect(variable()).toBe(JSON.stringify(PROVIDER.labels));
    expect((await cloud(h)).destinations.map((destination) => [destination.name, destination.on])).toEqual([[HOSTED.name, false], [PROVIDER.name, true]]);
    const onProvider = h.github.queueJob(JSON.parse(variable()!) as string[]);
    await pass(MIN);
    takeElsewhere(h, onProvider, { id: 800_001, name: "provider-runner-1" });
    await pass(6 * MIN);
    h.github.complete(onProvider);
    await pass(MIN);
    expect(getJob(h.db, onProvider)).toMatchObject({ askedFor: `dst:${provider}`, routed: true, minutes: 6 });

    // ── 4. Switched back ────────────────────────────────────────────────────
    expect((await choose(h, "own")).status).toBe(200);
    expect(variable()).toBeNull();
    expect((await cloud(h)).state).toMatchObject({ kind: "own", current: { explicit: false } });
    expect((await cloud(h)).switchBack).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "switch_confirmed", detail: { to: "own", switchBackCleared: true } });

    // ── 5. Switched back by itself at the set time ──────────────────────────
    await choose(h, provider, { switchBack: { afterMinutes: 30 } });
    const due = (await cloud(h)).switchBack!.at;
    await pass(29 * MIN);
    expect(variable()).not.toBeNull();
    await pass(MIN + 10_000);
    expect(variable()).toBeNull();
    const auto = events(h).at(-1)!;
    expect(auto).toMatchObject({ type: "auto_switch_back", cause: "timer", by: null, detail: { outcome: "done", dueAt: due } });
    expect((await cloud(h)).state).toMatchObject({ kind: "own", changedBy: { cause: "timer" } });

    // ── 6. Spend against budget per destination, with source and reading time; the budget action as chosen ──
    github.reports("*", { minutes: 400, valueMicros: 3_200_000, billedMicros: 0, coveredMicros: 3_200_000 });
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" })).status).toBe(200);
    http.reports(provider, { minutes: 3_000, valueMicros: 7_500_000 });
    await pass(HOUR);
    let figures = await spend(h);
    expect(figures.destinations.map((entry) => [entry.name, entry.figure.basis, entry.figure.source, entry.figure.valueMicros, entry.budgetMicros, entry.budgetLeftMicros])).toEqual([
      [HOSTED.name, "reported", "github_billing", 3_200_000, 5_000_000, 1_800_000],
      [PROVIDER.name, "reported", "http_json", 7_500_000, 10_000_000, 2_500_000],
    ]);
    expect(figures.destinations.every((entry) => typeof entry.figure.readAt === "number" && entry.figure.old === false)).toBe(true);
    // Beside the reported figure, what was observed here stays an estimate.
    expect(figures.destinations[0]!.estimate).toMatchObject({ jobs: 1, minutes: 4, valueMicros: 32_000 });
    expect(figures.total).toMatchObject({ valueMicros: 10_700_000, includesEstimate: false });
    expect(eventTypes(h).filter((type) => type === "threshold_crossed")).toHaveLength(2);

    // Chosen: switch back when a budget is reached. The provider is on when its budget is.
    await h.operator("PUT", "/api/cloud/budget", { action: "switch_back" });
    await choose(h, provider, { switchBack: null });
    http.reports(provider, { minutes: 4_100, valueMicros: 10_250_000 });
    await pass(HOUR);
    expect(variable()).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "budget_switch_back", cause: "budget", detail: { outcome: "done", budget: provider, figureMicros: 10_250_000, budgetMicros: 10_000_000, basis: "reported" } });
    figures = await spend(h);
    expect(figures.budgets.find((budget) => budget.budget === provider)).toMatchObject({ reached: true, percent: 102 });
    expect((await cloud(h)).warnings).toContainEqual(expect.objectContaining({ code: "over_budget", budget: provider, acted: true }));
    // Turning it on again takes a confirmation that names the budget, and it is not switched back a second time.
    expect((await choose(h, provider)).status).toBe(409);
    expect((await choose(h, provider, { confirm: ["over_budget"] })).status).toBe(200);
    await pass(HOUR);
    expect(variable()).toBe(JSON.stringify(PROVIDER.labels));
    await choose(h, "own");

    // ── 7. What the own runners did, and what it would have cost at the comparison's rate ──
    expect(figures.ownRunners).toMatchObject({ jobs: 1, minutes: 3, savingMicros: null });
    await h.operator("PUT", "/api/cloud/budget", { comparisonDestinationId: hosted });
    expect((await spend(h)).ownRunners).toMatchObject({ jobs: 1, minutes: 3, comparison: { id: hosted, rateMicrosPerMinute: 8_000 }, savingMicros: 24_000, basis: "estimate" });

    // ── 8. A change made in GitHub directly ─────────────────────────────────
    const recorded = eventTypes(h).length;
    h.github.changeOutside(VARIABLE, JSON.stringify(HOSTED.labels));
    await pass(MIN);
    expect((await cloud(h)).state).toMatchObject({ kind: "destination", current: { destinationId: hosted }, changedOutside: true, changedBy: null, sinceFrom: "github" });
    expect(events(h).slice(recorded)).toMatchObject([{ type: "external_change", cause: "outside", by: null, detail: { from: "own", to: `dst:${hosted}` } }]);
    expect((await view(h)).cloud.state).toMatchObject({ kind: "destination", changedOutside: true });
    // Nothing was written in answer.
    expect(variable()).toBe(JSON.stringify(HOSTED.labels));

    // ── 9. The permission absent ────────────────────────────────────────────
    h.github.grantVariables("none");
    const reads = h.github.count("getVariable");
    const changes = h.github.writes().length;
    await pass(10 * MIN);
    expect(h.github.count("getVariable")).toBe(reads);
    const lost = await cloud(h);
    expect(lost).toMatchObject({ access: "none", state: { kind: "unknown", reason: "permission", lastKnown: { kind: "destination", destinationId: hosted } } });
    expect(lost.warnings.map((warning) => warning.code)).toContain("permission_lost");
    expect((await choose(h, "own")).status).toBe(409);
    expect(h.github.writes().length).toBe(changes);
    expect(events(h).at(-1)).toMatchObject({ type: "access_changed", detail: { from: "write", to: "none" } });
    // The pool is still on and still in agreement with the host: the switch never touched it.
    expect((await view(h)).capacity).toMatchObject({ enabled: true, agreement: "confirmed" });
    // Granted again: the state is known again within two minutes, and can be changed.
    h.github.grantVariables("write");
    await pass(2 * MIN);
    expect((await cloud(h)).state).toMatchObject({ kind: "destination", stale: false });
    expect((await choose(h, "own")).status).toBe(200);
    expect(variable()).toBeNull();

    // Over the whole run: only the variable was ever written, beside the pool's own registrations.
    expect([...new Set(h.github.writes().map((entry) => entry.method))].sort()).toEqual(expect.arrayContaining(["deleteVariable", "setVariable"]));
    expect(h.github.writes().every((entry) => ["setVariable", "deleteVariable", "generateJitConfig", "deleteRunner", "retireIdleRunner"].includes(entry.method))).toBe(true);
  }, 30_000);
});
