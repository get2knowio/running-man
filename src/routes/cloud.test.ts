import { describe, expect, test } from "bun:test";
import { addDestination, choose, cloud, cloudHarness, cloudReady, events, eventTypes, HOSTED, OWN_LABELS, OWN_RUNNER_LABELS, PROVIDER, refresh, run, spend, VARIABLE } from "../../tests/cloud-support";
import { createHarness, selectRepo, type Harness } from "../../tests/support";
import { getCloudSettings, getDestination, githubTokenSealed, usageCredentialSealed } from "../db/cloud";
import { FakeUsageSource } from "../usage/fake";
import type { CloudView } from "../../shared/cloud-view";

const MIN = 60_000;

const error = async (res: Response) => ({ status: res.status, ...((await res.json()) as Record<string, any>) });
const post = (h: Harness, body: unknown) => h.operator("POST", "/api/cloud/destinations", body);

/** A harness whose usage sources are fakes. */
async function withSources() {
  const github = new FakeUsageSource();
  const http = new FakeUsageSource();
  const h = await cloudHarness({ usageSources: { github_billing: github, http_json: http } });
  return { h, github, http };
}

describe("authentication", () => {
  const routes: Array<[string, string]> = [
    ["GET", "/api/cloud"],
    ["POST", "/api/cloud/refresh"],
    ["PUT", "/api/cloud/switch"],
    ["PUT", "/api/cloud/switch-back"],
    ["GET", "/api/cloud/events"],
    ["GET", "/api/cloud/evidence"],
    ["POST", "/api/cloud/destinations"],
    ["PUT", "/api/cloud/destinations/dst_x"],
    ["DELETE", "/api/cloud/destinations/dst_x"],
    ["PUT", "/api/cloud/destinations/dst_x/credential"],
    ["DELETE", "/api/cloud/destinations/dst_x/credential"],
    ["POST", "/api/cloud/destinations/dst_x/readings"],
    ["PUT", "/api/cloud/budget"],
    ["PUT", "/api/cloud/github-usage"],
    ["PUT", "/api/cloud/variable-name"],
    ["GET", "/api/cloud/spend"],
    ["GET", "/api/github/installations"],
    ["POST", "/api/github/installations/7/accept"],
  ];

  test.each(routes)("%s %s needs a session", async (method, path) => {
    const h = createHarness();
    const res = await h.app.request(path, { method, headers: { "content-type": "application/json", "x-running-man-csrf": "1" }, body: method === "GET" ? undefined : "{}" });
    expect(res.status).toBe(401);
  });
});

describe("GET /api/cloud", () => {
  test("with nothing connected: asks nobody, and says what is not known", async () => {
    const h = createHarness({ connected: false });
    const view = await cloud(h);
    expect(view).toMatchObject({
      access: "unknown",
      repository: null,
      variableName: VARIABLE,
      state: { kind: "unknown", reason: "never_read", lastKnown: null, stale: true },
      destinations: [],
      pending: null,
      switchBack: null,
      events: [],
      budget: { totalMicros: null, thresholds: [50, 80, 100], action: "warn" },
      githubUsage: { via: "none", tokenConfigured: false },
    });
    expect(h.github.log).toEqual([]);
  });

  test("is served from stored readings: a hundred requests ask GitHub nothing", async () => {
    const h = await cloudHarness();
    const asked = h.github.log.length;
    for (let n = 0; n < 100; n++) await cloud(h);
    await spend(h);
    await h.operator("GET", "/api/cloud/events");
    await h.operator("GET", "/api/cloud/evidence");
    expect(h.github.log.length).toBe(asked);
  });

  test("gives the line a workflow needs; its fallback names one host by its own label, and the own label sets are the hosts'", async () => {
    // Nothing has paired: no runner carries anything, and the line names the label the first host will be offered.
    const none = await cloud(await cloudHarness());
    expect(none.ownLabelSets).toEqual([]);
    expect(none.ownMeasuredArchs).toEqual([]);
    expect(none.workflowLine).toBe(`runs-on: \${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","running-man-mac"]') }}`);
    expect(none.repository).toBe("octo/private-repo");

    const { h, hostId } = await cloudReady();
    const view = await cloud(h);
    expect(view.ownLabelSets).toEqual([{ hostId, hostName: "Build Mac", offering: "linux/arm64/docker-container", labels: OWN_RUNNER_LABELS }]);
    // What a 0.5.0 workflow names is all carried by that runner.
    expect(OWN_LABELS.every((label) => OWN_RUNNER_LABELS.includes(label))).toBe(true);
    expect(view.ownMeasuredArchs).toEqual(["arm64"]);
    expect(view.workflowLine).toBe(`runs-on: \${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","running-man-mac"]') }}`);
  });

  test.each([
    ["the four labels of 0.5.0, in any order and case", ["running-man-mac", "arm64", "LINUX", "self-hosted"]],
    ["all five labels of its runners", ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"]],
    ["any Linux ARM64 runner", ["self-hosted", "linux", "ARM64"]],
    ["the host's own label alone", ["Running-Man-Mac"]],
  ])("refuses a destination whose labels a host's runners carry: %s", async (_name, labels) => {
    const { h } = await cloudReady();
    expect(await error(await post(h, { ...PROVIDER, labels }))).toMatchObject({ status: 422, error: "invalid_destination", field: "labels", reason: "not_distinct" });
    expect((await cloud(h)).destinations).toEqual([]);
    // One label more than any runner carries is not an own target.
    expect((await post(h, { ...PROVIDER, labels: [...labels, "gpu"] })).status).toBe(201);
  });

  test("POST /cloud/refresh reads again at once", async () => {
    const h = await cloudHarness();
    h.github.changeOutside(VARIABLE, '["x"]');
    expect((await cloud(h)).state.kind).toBe("own");
    expect((await refresh(h)).state.kind).toBe("unrecognised");
  });
});

describe("destinations", () => {
  test("is created with what the operator declared, and recorded", async () => {
    const h = await cloudHarness();
    const res = await post(h, { ...PROVIDER, budgetMicros: 20_000_000, included: { kind: "minutes", value: 3000 } });
    expect(res.status).toBe(201);
    const view = (await res.json()) as CloudView;
    expect(view.destinations).toMatchObject([
      {
        name: "Provider A",
        kind: "provider",
        labels: PROVIDER.labels,
        declaredArch: "arm64",
        rateMicrosPerMinute: 2_500,
        budgetMicros: 20_000_000,
        included: { kind: "minutes", value: 3000 },
        usageSource: "none",
        usageUrl: null,
        credential: { configured: false },
        on: false,
      },
    ]);
    expect(events(h).at(-1)).toMatchObject({ type: "destination_created", cause: "operator", by: "alice", detail: { name: "Provider A", labels: PROVIDER.labels, declaredArch: "arm64" } });
    // A GitHub-hosted destination reads GitHub's billing, whatever is asked.
    await post(h, HOSTED);
    expect((await cloud(h)).destinations.find((d) => d.kind === "github_hosted")!.usageSource).toBe("github_billing");
  });

  test.each([
    ["no name", { name: " " }, "invalid_destination", "name", "length"],
    ["a name of 41 characters", { name: "n".repeat(41) }, "invalid_destination", "name", "length"],
    ["an unknown kind", { kind: "cloud" }, "invalid_destination", "kind", "unknown"],
    ["no labels", { labels: [] }, "invalid_destination", "labels", "count"],
    ["eleven labels", { labels: Array.from({ length: 11 }, (_, n) => `l${n}`) }, "invalid_destination", "labels", "count"],
    ["a label with a space", { labels: ["two words"] }, "invalid_destination", "labels", "form"],
    ["a label that is an expression", { labels: ["${{ secrets.X }}"] }, "invalid_destination", "labels", "form"],
    ["a label listed twice", { labels: ["a", "A"] }, "invalid_destination", "labels", "duplicate"],
    ["an unknown architecture", { declaredArch: "riscv" }, "invalid_destination", "declaredArch", "unknown"],
    ["a negative rate", { rateMicrosPerMinute: -1 }, "invalid_destination", "rateMicrosPerMinute", "range"],
    ["a rate that is not whole", { rateMicrosPerMinute: 0.5 }, "invalid_destination", "rateMicrosPerMinute", "range"],
    ["a budget that is not an amount", { budgetMicros: "ten" }, "invalid_destination", "budgetMicros", "not_an_amount"],
    ["an unknown allowance", { included: { kind: "hours", value: 1 } }, "invalid_destination", "included", "unknown"],
    ["an http address", { usageSource: "http_json", usageUrl: "http://usage.example.com" }, "invalid_usage_source", "usageUrl", expect.any(String)],
    ["an address with credentials in it", { usageSource: "http_json", usageUrl: "https://u:p@usage.example.com" }, "invalid_usage_source", "usageUrl", expect.any(String)],
    ["an address that is this server itself", { usageSource: "http_json", usageUrl: "https://localhost:8443/u" }, "invalid_usage_source", "usageUrl", expect.any(String)],
    ["a loopback address", { usageSource: "http_json", usageUrl: "https://127.0.0.1/u" }, "invalid_usage_source", "usageUrl", expect.any(String)],
    ["a link-local address", { usageSource: "http_json", usageUrl: "https://169.254.169.254/latest/meta-data" }, "invalid_usage_source", "usageUrl", expect.any(String)],
    ["an unknown source", { usageSource: "magic" }, "invalid_usage_source", "usageSource", expect.any(String)],
    ["GitHub's billing for a provider", { usageSource: "github_billing" }, "invalid_usage_source", "usageSource", expect.any(String)],
  ])("refuses %s, naming the field", async (_name, change, code, field, reason) => {
    const h = await cloudHarness();
    const res = await error(await post(h, { ...PROVIDER, ...change }));
    expect(res).toMatchObject({ status: 422, error: code, field, reason });
    expect((await cloud(h)).destinations).toEqual([]);
    expect(eventTypes(h)).not.toContain("destination_created");
  });

  test("refuses a second destination with the same name or the same set of labels", async () => {
    const h = await cloudHarness();
    await addDestination(h, PROVIDER);
    expect(await error(await post(h, { ...PROVIDER, name: "provider a", labels: ["other"] }))).toMatchObject({ status: 422, field: "name", reason: "not_unique" });
    expect(await error(await post(h, { ...PROVIDER, name: "Second", labels: [PROVIDER.labels[0]!.toUpperCase()] }))).toMatchObject({ status: 422, field: "labels", reason: "not_distinct" });
  });

  test("one GitHub-hosted destination and eight providers at most", async () => {
    const h = await cloudHarness();
    await addDestination(h, HOSTED);
    expect(await error(await post(h, { ...HOSTED, name: "Hosted 2", labels: ["ubuntu-latest"] }))).toMatchObject({ status: 409, error: "destination_limit", reason: "one_github_hosted" });
    for (let n = 0; n < 8; n++) await addDestination(h, { ...PROVIDER, name: `P${n}`, labels: [`p${n}`] });
    expect(await error(await post(h, { ...PROVIDER, name: "P9", labels: ["p9"] }))).toMatchObject({ status: 409, error: "destination_limit", reason: "eight_providers" });
    // A removed one makes room.
    const first = (await cloud(h)).destinations.find((d) => d.name === "P0")!.id;
    expect((await h.operator("DELETE", `/api/cloud/destinations/${first}`)).status).toBe(200);
    expect((await post(h, { ...PROVIDER, name: "P9", labels: ["p9"] })).status).toBe(201);
  });

  test("is changed field by field; the record names the fields and never the address", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    const res = await h.operator("PUT", `/api/cloud/destinations/${id}`, { name: "Renamed", usageSource: "http_json", usageUrl: "https://usage.example.com/private-path?key=abc" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as CloudView).destinations[0]).toMatchObject({ name: "Renamed", labels: PROVIDER.labels, usageSource: "http_json", usageUrl: "https://usage.example.com/private-path?key=abc" });
    const recorded = events(h).at(-1)!;
    expect(recorded).toMatchObject({ type: "destination_updated", by: "alice", detail: { fields: ["name", "usageSource", "usageUrl"] } });
    expect(JSON.stringify(recorded.detail)).not.toContain("private-path");
    expect(await error(await h.operator("PUT", `/api/cloud/destinations/${id}`, { kind: "github_hosted" }))).toMatchObject({ status: 422, field: "kind", reason: "immutable" });
    expect((await h.operator("PUT", "/api/cloud/destinations/dst_nope", { name: "x" })).status).toBe(404);
  });

  test("while GitHub holds its labels they cannot be changed and it cannot be removed; other fields can", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    await choose(h, id);
    expect(await error(await h.operator("PUT", `/api/cloud/destinations/${id}`, { labels: ["other"] }))).toMatchObject({ status: 409, error: "destination_in_use" });
    expect(await error(await h.operator("DELETE", `/api/cloud/destinations/${id}`))).toMatchObject({ status: 409, error: "destination_in_use" });
    expect((await h.operator("PUT", `/api/cloud/destinations/${id}`, { rateMicrosPerMinute: 3_000, labels: PROVIDER.labels })).status).toBe(200);
    await choose(h, "own");
    expect((await h.operator("DELETE", `/api/cloud/destinations/${id}`)).status).toBe(200);
    expect((await cloud(h)).destinations).toEqual([]);
    expect(events(h).at(-1)).toMatchObject({ type: "destination_removed", detail: { name: PROVIDER.name } });
    // Kept for the record and for past periods, not offered any more.
    expect(getDestination(h.db, id)!.removedAt).not.toBeNull();
    expect((await choose(h, id)).status).toBe(404);
  });

  test("changing a destination never writes to GitHub: the value it held is then unrecognised", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    h.github.changeOutside(VARIABLE, JSON.stringify(["someone", "elses"]));
    await refresh(h);
    const writes = h.github.writes().length;
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { labels: ["elses", "someone"] });
    expect((await cloud(h)).state).toMatchObject({ kind: "destination", current: { destinationId: id } });
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { declaredArch: "x64" });
    expect(h.github.writes().length).toBe(writes);
  });
});

describe("PUT /api/cloud/switch", () => {
  test("refuses an unknown target and a malformed switch-back choice before asking GitHub", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    const asked = h.github.log.length;
    expect(await error(await choose(h, "dst_missing"))).toMatchObject({ status: 404, error: "unknown_destination" });
    for (const switchBack of [undefined, { afterMinutes: 4 }, { afterMinutes: 43_201 }, { afterMinutes: 1.5 }, { at: 12 }, "later", {}]) {
      const res = await h.operator("PUT", "/api/cloud/switch", { target: id, shownReadingAt: (await cloud(h)).state.readingAt, switchBack });
      expect(await error(res)).toMatchObject({ status: 400, error: "invalid_switch_back" });
    }
    expect(h.github.log.length).toBe(asked);
    expect(eventTypes(h)).toEqual(["access_changed", "destination_created"]);
  });

  test("refuses when GitHub holds something other than what the operator was shown, with the view as it is now", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    const shown = (await cloud(h)).state.readingAt;
    h.clock.advance(10_000);
    h.github.changeOutside(VARIABLE, '["changed","meanwhile"]');
    const res = await error(await choose(h, id, { shownReadingAt: shown }));
    expect(res).toMatchObject({ status: 409, error: "state_changed", view: { state: { kind: "unrecognised", changedOutside: true } } });
    expect(h.github.writes()).toEqual([]);
    expect(eventTypes(h).slice(-2)).toEqual(["external_change", "switch_refused"]);
    // Shown the new state, the operator can decide again.
    expect((await choose(h, id, { confirm: ["replaces_unrecognised"] })).status).toBe(200);
  });

  test("refuses when it was never told what the operator was looking at", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    expect((await choose(h, id, { shownReadingAt: null })).status).toBe(409);
    expect((await h.operator("PUT", "/api/cloud/switch", { target: id, switchBack: null })).status).toBe(409);
    expect(h.github.writes()).toEqual([]);
  });

  test("refuses a reading time later than any reading there was: it cannot stand for what the operator was shown", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    h.clock.advance(10_000);
    h.github.changeOutside(VARIABLE, '["changed","meanwhile"]');
    for (const shownReadingAt of [Number.MAX_SAFE_INTEGER, h.clock.now() + 60_000]) {
      expect(await error(await choose(h, id, { shownReadingAt, confirm: ["replaces_unrecognised"] }))).toMatchObject({ status: 409, error: "state_changed" });
    }
    expect(h.github.writes()).toEqual([]);
    expect(h.github.variable()).toBe('["changed","meanwhile"]');
  });

  test("refuses with 502 and writes nothing when GitHub cannot be read first", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    const shown = (await cloud(h)).state.readingAt;
    h.github.failing.add("getVariable");
    expect(await error(await choose(h, id, { shownReadingAt: shown }))).toMatchObject({ status: 502, error: "github_unavailable" });
    expect(h.github.writes()).toEqual([]);
  });

  test("a change of architecture must be confirmed, and says which side is measured and which declared", async () => {
    const { h } = await cloudReady();
    const id = await addDestination(h, { ...PROVIDER, declaredArch: "x64" });
    const res = await error(await choose(h, id));
    expect(res).toMatchObject({
      status: 409,
      error: "confirmation_required",
      needed: ["architecture_changes"],
      details: [{ code: "architecture_changes", from: { arch: "arm64", basis: "measured" }, to: { arch: "x64", basis: "declared" } }],
    });
    expect(h.github.writes()).toEqual([]);
    expect((await choose(h, id, { confirm: ["architecture_changes"] })).status).toBe(200);
    expect(events(h).at(-2)).toMatchObject({ type: "switch_requested", detail: { confirmed: ["architecture_changes"] } });
    // Back to own runners needs no confirmation.
    expect((await choose(h, "own")).status).toBe(200);
  });

  test("the same architecture needs no confirmation; an unstated one always does", async () => {
    const { h } = await cloudReady();
    const same = await addDestination(h, PROVIDER);
    const unstated = await addDestination(h, { ...HOSTED, kind: "provider", name: "Unstated", declaredArch: "unstated" });
    expect((await choose(h, same)).status).toBe(200);
    expect(await error(await choose(h, unstated))).toMatchObject({ status: 409, needed: ["architecture_unstated"] });
    expect((await choose(h, unstated, { confirm: ["architecture_unstated"] })).status).toBe(200);
  });

  test("between two destinations the comparison is declared against declared", async () => {
    const h = await cloudHarness();
    const arm = await addDestination(h, PROVIDER);
    const x64 = await addDestination(h, { ...HOSTED, declaredArch: "x64" });
    // No Mac is paired, so nothing is measured: nothing to compare the first choice with.
    expect((await choose(h, arm)).status).toBe(200);
    expect(await error(await choose(h, x64))).toMatchObject({ details: [{ code: "architecture_changes", from: { arch: "arm64", basis: "declared" }, to: { arch: "x64", basis: "declared" } }] });
  });

  test("replacing a value Running Man does not recognise must be confirmed, with the value shown; also when switching to own runners", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    h.github.changeOutside(VARIABLE, '["left","by","someone"]');
    await refresh(h);
    for (const target of [id, "own"]) {
      expect(await error(await choose(h, target))).toMatchObject({ status: 409, needed: ["replaces_unrecognised"], details: [{ code: "replaces_unrecognised", value: '["left","by","someone"]' }] });
    }
    expect(h.github.writes()).toEqual([]);
    expect((await choose(h, "own", { confirm: ["replaces_unrecognised"] })).status).toBe(200);
    expect(h.github.variable()).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "switch_confirmed", detail: { previousValue: '["left","by","someone"]' } });
  });

  test("a confirmation that is not needed is ignored; one that is missing is still asked for", async () => {
    const { h } = await cloudReady();
    const id = await addDestination(h, { ...PROVIDER, declaredArch: "x64" });
    expect(await error(await choose(h, id, { confirm: ["over_budget", "replaces_unrecognised"] }))).toMatchObject({ status: 409, needed: ["architecture_changes"] });
  });

  test("each operator's choice is recorded under their own name", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    await choose(h, id, { user: "bob" });
    expect(events(h).slice(-2).map((event) => event.by)).toEqual(["bob", "bob"]);
    expect((await cloud(h)).state.changedBy).toMatchObject({ cause: "operator", by: "bob" });
  });
});

describe("the record of changes", () => {
  test("is newest first, fifty at a time, with a cursor", async () => {
    const h = await cloudHarness();
    for (let n = 0; n < 60; n++) await h.operator("PUT", "/api/cloud/budget", { totalMicros: n * 1_000_000 });
    const first = (await h.json(h.operator("GET", "/api/cloud/events"))) as { events: Array<{ id: number; type: string }> };
    expect(first.events).toHaveLength(50);
    expect(first.events[0]!.id).toBeGreaterThan(first.events[49]!.id);
    const rest = (await h.json(h.operator("GET", `/api/cloud/events?before=${first.events[49]!.id}`))) as { events: Array<{ id: number }> };
    expect(rest.events).toHaveLength(11);
    expect((await cloud(h)).events).toHaveLength(50);
  });

  test("every route that changes something records it once, with who and when", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual" });
    const other = await addDestination(h, { ...HOSTED, kind: "provider", name: "Addressed", usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(other, { minutes: 1, valueMicros: 1 });
    await choose(h, id, { switchBack: { afterMinutes: 60 } });
    const steps: Array<[string, string, unknown, string]> = [
      ["PUT", "/api/cloud/switch-back", { afterMinutes: 30 }, "switch_back_time_set"],
      ["PUT", "/api/cloud/switch-back", null, "switch_back_time_cleared"],
      ["PUT", `/api/cloud/destinations/${id}`, { rateMicrosPerMinute: 1 }, "destination_updated"],
      ["POST", `/api/cloud/destinations/${id}/readings`, { minutes: 1, valueMicros: 1 }, "reading_entered"],
      ["PUT", `/api/cloud/destinations/${other}/credential`, { credential: "c" }, "credential_saved"],
      ["DELETE", `/api/cloud/destinations/${other}/credential`, undefined, "credential_removed"],
      ["DELETE", `/api/cloud/destinations/${other}`, undefined, "destination_removed"],
      ["PUT", "/api/cloud/budget", { totalMicros: 5_000_000 }, "budget_changed"],
    ];
    for (const [method, path, body, type] of steps) {
      const before = events(h).length;
      h.clock.advance(1000);
      const res = await h.operator(method, path, body);
      expect([path, res.status < 300]).toEqual([path, true]);
      const added = events(h).slice(before);
      expect(added.map((event) => event.type)).toEqual([type]);
      expect(added[0]).toMatchObject({ cause: "operator", by: "alice" });
    }
    // A refused request records nothing.
    const before = events(h).length;
    await h.operator("PUT", "/api/cloud/budget", { totalMicros: -1 });
    await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: -1, valueMicros: 1 });
    expect(events(h)).toHaveLength(before);
  });
});

describe("the budget", () => {
  test("is set, changed and cleared; thresholds and the action are validated", async () => {
    const h = await cloudHarness();
    const put = (body: unknown) => h.operator("PUT", "/api/cloud/budget", body);
    expect(((await (await put({ totalMicros: 25_000_000, thresholds: [25, 90], action: "switch_back" })).json()) as CloudView).budget).toMatchObject({ totalMicros: 25_000_000, thresholds: [25, 90], action: "switch_back" });
    expect(events(h).at(-1)).toMatchObject({ type: "budget_changed", detail: { budgetMicros: 25_000_000, was: null, action: "switch_back" } });
    for (const body of [{ totalMicros: -1 }, { totalMicros: 1.5 }, { thresholds: [] }, { thresholds: [0] }, { thresholds: [50, 50] }, { thresholds: [1, 2, 3, 4, 5, 6] }, { action: "delete_everything" }]) {
      expect(await error(await put(body))).toMatchObject({ status: 422, error: "invalid_budget" });
    }
    expect(((await (await put({ totalMicros: null })).json()) as CloudView).budget.totalMicros).toBeNull();
  });

  test("the comparison destination for own-runner savings must exist", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, HOSTED);
    expect((await h.operator("PUT", "/api/cloud/budget", { comparisonDestinationId: id })).status).toBe(200);
    expect((await cloud(h)).budget.comparisonDestinationId).toBe(id);
    expect(await error(await h.operator("PUT", "/api/cloud/budget", { comparisonDestinationId: "dst_none" }))).toMatchObject({ status: 422, error: "invalid_budget" });
  });
});

describe("figures entered by hand", () => {
  test("are stored with who entered them and when they applied, and become the destination's figure", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual" });
    const appliesAt = h.clock.now() - 60 * MIN;
    const res = await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 120, valueMicros: 4_200_000, billedMicros: 1_000_000, appliesAt });
    expect(res.status).toBe(201);
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "entered", minutes: 120, valueMicros: 4_200_000, billedMicros: 1_000_000, appliesAt, enteredBy: "alice" });
    expect(events(h).at(-1)).toMatchObject({ type: "reading_entered", by: "alice", detail: { minutes: 120, valueMicros: 4_200_000 } });
  });

  test.each([
    ["minutes that are not whole", { minutes: 1.5, valueMicros: 1 }, "minutes"],
    ["a negative value", { minutes: 1, valueMicros: -1 }, "valueMicros"],
    ["no value", { minutes: 1 }, "valueMicros"],
    ["a billed amount that is text", { minutes: 1, valueMicros: 1, billedMicros: "1" }, "billedMicros"],
    ["a time in the future", { minutes: 1, valueMicros: 1, appliesAt: 1_700_000_000_000 + 86_400_000 }, "appliesAt"],
    ["a time in another period", { minutes: 1, valueMicros: 1, appliesAt: 1_600_000_000_000 }, "appliesAt"],
  ])("refuses %s", async (_name, body, field) => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "manual" });
    expect(await error(await h.operator("POST", `/api/cloud/destinations/${id}/readings`, body))).toMatchObject({ status: 422, error: "invalid_reading", field });
    expect((await spend(h)).destinations[0]!.figure.basis).not.toBe("entered");
  });

  test("only for a destination whose figures are entered by hand", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    expect(await error(await h.operator("POST", `/api/cloud/destinations/${id}/readings`, { minutes: 1, valueMicros: 1 }))).toMatchObject({ status: 422, error: "invalid_reading", reason: "not_manual" });
  });
});

describe("credentials", () => {
  const SECRET = "usage-credential-0123456789";
  const TOKEN = "github_pat_supplied_0123456789";

  test("a usage credential is tried once, sealed, and never returned or recorded", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(id, { minutes: 10, valueMicros: 250_000 });
    const res = await h.operator("PUT", `/api/cloud/destinations/${id}/credential`, { credential: SECRET });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain(SECRET);
    expect((JSON.parse(body) as CloudView).destinations[0]!.credential).toEqual({ configured: true, savedBy: "alice", savedAt: h.clock.now() });
    expect(http.calls.at(-1)!.trial).toEqual({ credential: SECRET });
    // Sealed at rest; the same box opens it.
    const sealed = usageCredentialSealed(h.db, id)!;
    expect(sealed).not.toContain(SECRET);
    expect(h.core.credentials.box.open(sealed)).toBe(SECRET);
    // The trial reading is kept: the figure is there at once.
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "reported", valueMicros: 250_000 });
    for (const text of [JSON.stringify(events(h)), h.logs.join("\n"), await (await h.operator("GET", "/api/cloud")).text(), await (await h.operator("GET", "/api/cloud/evidence?includeNames=1")).text(), await (await h.operator("GET", "/api/dashboard")).text()]) {
      expect(text).not.toContain(SECRET);
    }
  });

  test("a credential the address does not accept is not stored", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.fails(id, "not_permitted");
    expect(await error(await h.operator("PUT", `/api/cloud/destinations/${id}/credential`, { credential: SECRET }))).toMatchObject({ status: 422, error: "credential_rejected", failure: "not_permitted" });
    expect(usageCredentialSealed(h.db, id)).toBeNull();
    expect(eventTypes(h)).not.toContain("credential_saved");
    for (const credential of ["", " ", 12, "x".repeat(4097)]) {
      expect((await h.operator("PUT", `/api/cloud/destinations/${id}/credential`, { credential })).status).toBe(422);
    }
  });

  test("changing the address or the source drops the credential: it was for the other address", async () => {
    const { h, http } = await withSources();
    const id = await addDestination(h, { ...PROVIDER, usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    http.reports(id, { minutes: 1, valueMicros: 1 });
    await h.operator("PUT", `/api/cloud/destinations/${id}/credential`, { credential: SECRET });
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { usageUrl: "https://elsewhere.example.com/u" });
    expect(usageCredentialSealed(h.db, id)).toBeNull();
    expect(events(h).at(-1)!.detail).toMatchObject({ fields: ["usageUrl"], credentialRemoved: true });
  });

  test("a supplied GitHub token is tried, sealed, and never returned; a broad one must be confirmed", async () => {
    const { h, github } = await withSources();
    await addDestination(h, HOSTED);
    github.reports("*", { minutes: 300, valueMicros: 2_400_000, billedMicros: 0 });
    github.report = { scopes: "repo, admin:org" };
    const put = (body: unknown) => h.operator("PUT", "/api/cloud/github-usage", body);
    const refused = await error(await put({ via: "token", token: TOKEN }));
    expect(refused).toMatchObject({ status: 409, error: "confirmation_required", needed: ["broad_token"], scopes: "repo, admin:org" });
    expect(githubTokenSealed(h.db)).toBeNull();

    const res = await put({ via: "token", token: TOKEN, confirmBroadToken: true });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain(TOKEN);
    expect((JSON.parse(body) as CloudView).githubUsage).toMatchObject({ via: "token", tokenConfigured: true, tokenScopes: "repo, admin:org", tokenSavedBy: "alice", account: "octo" });
    expect(h.core.credentials.box.open(githubTokenSealed(h.db)!)).toBe(TOKEN);
    expect(githubTokenSealed(h.db)).not.toContain(TOKEN);
    expect(github.calls.at(-1)!.trial).toMatchObject({ via: "token", token: TOKEN });
    expect((await spend(h)).destinations[0]!.figure).toMatchObject({ basis: "reported", minutes: 300, source: "github_billing" });
    for (const text of [JSON.stringify(events(h)), h.logs.join("\n"), await (await h.operator("GET", "/api/cloud/evidence?includeNames=1")).text(), await (await h.operator("GET", "/api/dashboard")).text()]) {
      expect(text).not.toContain(TOKEN);
    }
    // Moving away from the token removes it.
    expect((await put({ via: "none" })).status).toBe(200);
    expect(githubTokenSealed(h.db)).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "usage_source_changed", detail: { via: "none", was: "token", tokenRemoved: true } });
  });

  test("a token GitHub refuses, or a route that gives no figures, stores nothing", async () => {
    const { h, github } = await withSources();
    github.fails("*", "not_permitted");
    expect(await error(await h.operator("PUT", "/api/cloud/github-usage", { via: "token", token: TOKEN }))).toMatchObject({ status: 422, error: "credential_rejected", failure: "not_permitted" });
    expect(getCloudSettings(h.db)).toMatchObject({ githubUsageVia: "none", githubTokenConfigured: false });
    expect(await error(await h.operator("PUT", "/api/cloud/github-usage", { via: "token" }))).toMatchObject({ status: 422, field: "token", reason: "missing" });
    expect(await error(await h.operator("PUT", "/api/cloud/github-usage", { via: "magic" }))).toMatchObject({ status: 422, field: "via" });
  });

  test("through the installation: refused for a personal account, with the way that does work", async () => {
    const { h, github } = await withSources();
    github.reports("*", { minutes: 1, valueMicros: 1 });
    h.github.installations[0]!.accountType = "User";
    await refresh(h);
    expect(await error(await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" }))).toMatchObject({ status: 422, error: "invalid_usage_source", field: "via", reason: "personal_account" });
    expect(getCloudSettings(h.db).githubUsageVia).toBe("none");
    h.github.installations[0]!.accountType = "Organization";
    await refresh(h);
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" })).status).toBe(200);
    expect((await cloud(h)).githubUsage).toMatchObject({ via: "installation", accountType: "Organization", tokenConfigured: false });
  });

  test("excluded categories are a list of up to fifty names", async () => {
    const { h } = await withSources();
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "none", excludedSkus: ["Actions macOS"] })).status).toBe(200);
    expect((await cloud(h)).githubUsage.excludedSkus).toEqual(["Actions macOS"]);
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "none", excludedSkus: "all" })).status).toBe(422);
  });
});

describe("the variable's name", () => {
  test("can be changed while own runners are on, and what was read under the old name is forgotten", async () => {
    const h = await cloudHarness();
    const res = await h.operator("PUT", "/api/cloud/variable-name", { name: "CI_RUNS_ON" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as CloudView).variableName).toBe("CI_RUNS_ON");
    expect(events(h).at(-1)).toMatchObject({ type: "variable_name_changed", by: "alice", detail: { from: VARIABLE, to: "CI_RUNS_ON" } });
    await run(h, MIN);
    const view = await cloud(h);
    expect(view.workflowLine).toContain("vars.CI_RUNS_ON ||");
    expect(view.state.kind).toBe("own");
    const id = await addDestination(h);
    await choose(h, id);
    expect(h.github.variable("CI_RUNS_ON")).toBe(JSON.stringify(PROVIDER.labels));
    expect(h.github.variable(VARIABLE)).toBeNull();
  });

  test("is refused while anything but own runners is on, and for a name GitHub would not take", async () => {
    const h = await cloudHarness();
    for (const name of ["", "has space", "1STARTS_WITH_DIGIT", "GITHUB_SOMETHING", "x".repeat(256), 7]) {
      expect(await error(await h.operator("PUT", "/api/cloud/variable-name", { name }))).toMatchObject({ status: 422, error: "invalid_variable_name" });
    }
    const id = await addDestination(h);
    await choose(h, id);
    expect(await error(await h.operator("PUT", "/api/cloud/variable-name", { name: "CI_RUNS_ON" }))).toMatchObject({ status: 409, error: "cloud_switch_on" });
    expect((await cloud(h)).variableName).toBe(VARIABLE);
  });
});

describe("GET /api/cloud/spend", () => {
  test("serves the current period by default, and any of the twelve before it", async () => {
    const h = await cloudHarness();
    const view = await spend(h);
    expect(view).toMatchObject({ period: "2023-11", current: true, currency: "USD", repository: "octo/private-repo" });
    expect(view.periods).toHaveLength(13);
    expect(view.periods[0]).toBe("2023-11");
    expect(view.periods[12]).toBe("2022-11");
    expect((await spend(h, "2023-01")).current).toBe(false);
    for (const period of ["2022-10", "2023-12", "2023-13", "last-month", ""]) {
      expect((await h.operator("GET", `/api/cloud/spend?period=${period}`)).status).toBe(period === "" ? 400 : 400);
    }
  });
});

describe("leaving a repository", () => {
  const OTHER = 3;

  async function twoRepos() {
    const h = await cloudHarness();
    h.github.repos.push({ id: OTHER, fullName: "octo/second-private", private: true });
    return h;
  }

  test("is refused while a destination is on or the state is not known, unless the operator says to leave the variable", async () => {
    const h = await twoRepos();
    const id = await addDestination(h);
    await choose(h, id);
    const put = (body: unknown) => h.operator("PUT", "/api/github/repo", body);
    expect(await error(await put({ repoId: OTHER }))).toMatchObject({ status: 409, error: "cloud_switch_on" });
    h.github.failing.add("getVariable");
    await run(h, 6 * MIN);
    expect(await error(await put({ repoId: OTHER }))).toMatchObject({ status: 409, error: "cloud_state_unknown" });
    h.github.failing.delete("getVariable");

    expect((await put({ repoId: OTHER, leaveVariable: true })).status).toBe(200);
    // Left exactly as it was, and said so in the record.
    expect(h.github.variableDeletes).toBe(0);
    expect(h.github.writes().map((entry) => entry.method)).toEqual(["setVariable"]);
    expect(events(h).some((event) => event.type === "repository_left_with_variable" && event.by === "alice")).toBe(true);
    // The new repository has not been read yet: nothing of the old one is shown for it.
    expect(getCloudSettings(h.db)).toMatchObject({ goodAt: null, pending: null, switchBackAt: null });
    await run(h, MIN);
    expect((await cloud(h)).state).toMatchObject({ kind: "own", stale: false });
    expect((await cloud(h)).repository).toBe("octo/second-private");
  });

  test("is allowed without a word while own runners are on", async () => {
    const h = await twoRepos();
    expect((await h.operator("PUT", "/api/github/repo", { repoId: OTHER })).status).toBe(200);
    expect(eventTypes(h)).not.toContain("repository_left_with_variable");
  });

  test("a pre-0.5.0 installation, which cannot read the variable, can still change repository as before", async () => {
    const h = createHarness();
    h.github.repos.push({ id: OTHER, fullName: "octo/second-private", private: true });
    await selectRepo(h);
    await run(h, MIN);
    expect((await h.operator("PUT", "/api/github/repo", { repoId: OTHER })).status).toBe(200);
  });
});
