import { describe, expect, test } from "bun:test";
import { addDestination, choose, cloud, cloudHarness, cloudReady, events, eventTypes, HOSTED, OWN_LABELS, PROVIDER, refresh, run, VARIABLE } from "../../tests/cloud-support";
import { createHarness, hostPath, selectRepo } from "../../tests/support";
import { getCloudSettings, writeCloud } from "../db/cloud";
import { currentState, readVariable, recordGood, requestSwitch, serial } from "./cloud-switch";

const MIN = 60_000;

describe("reading the variable", () => {
  test("with no access to variables nothing is asked, and the state says why it is not known", async () => {
    const h = createHarness();
    await selectRepo(h);
    await run(h, 3 * MIN);
    expect(h.github.count("getVariable")).toBe(0);
    expect(getCloudSettings(h.db)).toMatchObject({ readingAccess: "none", readingAt: null, goodAt: null });
    expect(currentState(h.core)).toEqual({ kind: "unknown", reason: "permission", lastKnown: null, stale: true });
    // An App of an earlier release has no such permission: nothing is recorded about it.
    expect(eventTypes(h)).toEqual([]);
  });

  test("the level is stored, and a change of level is recorded", async () => {
    const h = createHarness();
    await selectRepo(h);
    await h.reconciler.tick();
    h.github.grantVariables("read");
    await run(h, 2 * MIN);
    expect(getCloudSettings(h.db).readingAccess).toBe("read");
    h.github.grantVariables("write");
    await run(h, 2 * MIN);
    expect(getCloudSettings(h.db).readingAccess).toBe("write");
    expect(events(h).map((event) => [event.type, event.cause, event.detail.from, event.detail.to])).toEqual([
      ["access_changed", "system", "none", "read"],
      ["access_changed", "system", "read", "write"],
    ]);
  });

  test("is read once a minute, not on every tick", async () => {
    const h = await cloudHarness();
    const before = h.github.count("getVariable");
    await run(h, 10 * MIN);
    expect(h.github.count("getVariable") - before).toBe(10);
  });

  test("a failed attempt keeps the last good reading and marks it stale; after five minutes the state is unknown with the last known beside it", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    expect((await choose(h, id)).status).toBe(200);
    const goodAt = getCloudSettings(h.db).goodAt!;
    h.github.failing.add("getVariable");
    await run(h, MIN);
    expect(getCloudSettings(h.db)).toMatchObject({ readingOk: false, readingError: "github_unreachable", goodAt, goodValue: JSON.stringify(PROVIDER.labels) });
    expect(currentState(h.core)).toEqual({ kind: "destination", destinationId: id, stale: true });
    await run(h, 4 * MIN + 5_000);
    expect(currentState(h.core)).toEqual({ kind: "unknown", reason: "github_unreachable", lastKnown: { kind: "destination", destinationId: id }, stale: true });
    // It answers again: the state is known again, and not stale.
    h.github.failing.delete("getVariable");
    await run(h, MIN);
    expect(currentState(h.core)).toEqual({ kind: "destination", destinationId: id, stale: false });
  });

  test("a refusal of the request budget is a failed attempt, not a reading", async () => {
    const h = await cloudHarness();
    while (h.core.requests.charge("operator"));
    expect(await readVariable(h.core)).toEqual({ ok: false, reason: "rate_limited" });
    expect(getCloudSettings(h.db)).toMatchObject({ readingOk: false, readingError: "rate_limited" });
  });

  test("the value is never written to the log: its length and what it means only", async () => {
    const h = await cloudHarness();
    h.github.changeOutside(VARIABLE, '["very-private-label"]');
    await run(h, MIN);
    expect(h.logs.join("\n")).not.toContain("very-private-label");
    expect(h.logs.some((line) => line.includes("cloud_reading") && line.includes('"state":"unrecognised"') && line.includes('"length":22'))).toBe(true);
  });
});

describe("choosing a destination or own runners", () => {
  test("GET, write, GET; the destination's labels as a compact JSON list, and nothing else", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h, { ...PROVIDER, labels: ["zeta", "Alpha"] });
    const from = h.github.log.length;
    expect((await choose(h, id)).status).toBe(200);
    expect(h.github.log.slice(from).map((entry) => entry.method)).toEqual(["getVariable", "setVariable", "getVariable"]);
    // In the order the operator entered them.
    expect(h.github.variable()).toBe('["zeta","Alpha"]');
    expect(currentState(h.core)).toEqual({ kind: "destination", destinationId: id, stale: false });
    expect(events(h).slice(-2).map((event) => [event.type, event.cause, event.by, event.detail.target])).toEqual([
      ["switch_requested", "operator", "alice", id],
      ["switch_confirmed", "operator", "alice", id],
    ]);
    expect(getCloudSettings(h.db)).toMatchObject({ pending: null, changedOutside: false, stateKey: `dst:${id}` });
  });

  test("own runners is a DELETE, and the variable is absent afterwards: the own labels are never written", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    await choose(h, id);
    const from = h.github.log.length;
    expect((await choose(h, "own")).status).toBe(200);
    expect(h.github.log.slice(from).map((entry) => entry.method)).toEqual(["getVariable", "deleteVariable", "getVariable"]);
    expect(h.github.variable()).toBeNull();
    expect(h.github.variableWrites).toBe(1);
    expect(currentState(h.core)).toEqual({ kind: "own", explicit: false, stale: false });
  });

  test("from one destination directly to another is one write, and exactly one is on", async () => {
    const h = await cloudHarness();
    const first = await addDestination(h, HOSTED);
    const second = await addDestination(h, PROVIDER);
    await choose(h, first);
    const writes = h.github.writes().length;
    expect((await choose(h, second)).status).toBe(200);
    expect(h.github.writes().length - writes).toBe(1);
    expect(h.github.variableDeletes).toBe(0);
    expect(h.github.variable()).toBe(JSON.stringify(PROVIDER.labels));
    const view = await cloud(h);
    expect(view.destinations.filter((destination) => destination.on).map((destination) => destination.id)).toEqual([second]);
  });

  test("choosing what GitHub already holds writes nothing and records nothing", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    await choose(h, id);
    const [writes, recorded] = [h.github.writes().length, eventTypes(h).length];
    expect((await choose(h, id)).status).toBe(200);
    expect((await choose(h, "own")).status).toBe(200);
    expect((await choose(h, "own")).status).toBe(200);
    expect(h.github.writes().length - writes).toBe(1);
    expect(eventTypes(h).slice(recorded)).toEqual(["switch_requested", "switch_confirmed"]);
  });

  test("a write GitHub does not accept leaves the state on the last reading and is recorded as unconfirmed", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    h.github.failing.add("setVariable");
    const res = await choose(h, id);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "github_unavailable" });
    expect(currentState(h.core)).toEqual({ kind: "own", explicit: false, stale: false });
    expect(getCloudSettings(h.db).pending).toBeNull();
    expect(events(h).slice(-2).map((event) => [event.type, event.detail.reason])).toEqual([
      ["switch_requested", undefined],
      ["switch_unconfirmed", "write_failed"],
    ]);
  });

  test("a read-back that shows something else does not move the state to what was asked", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    // GitHub says the write succeeded, but holds something else when read again.
    const set = h.github.setVariable.bind(h.github);
    h.github.setVariable = async (repo, name, value) => {
      const result = await set(repo, name, value);
      h.github.changeOutside(name, '["someone-else"]');
      return result;
    };
    expect((await choose(h, id)).status).toBe(200);
    expect(currentState(h.core)).toEqual({ kind: "unrecognised", usable: true, stale: false });
    expect(getCloudSettings(h.db)).toMatchObject({ pending: null, changedOutside: true });
    expect(eventTypes(h).slice(-3)).toEqual(["switch_requested", "external_change", "switch_unconfirmed"]);
    expect(events(h).at(-1)!.detail.reason).toBe("read_back_differs");
  });

  test("when the read-back cannot be made the request stays pending, and the next reading tells the truth", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    let reads = 0;
    const get = h.github.getVariable.bind(h.github);
    h.github.getVariable = async (repo, name) => (++reads === 2 ? { ok: false, failure: "unreachable" } : get(repo, name));
    expect((await choose(h, id, { switchBack: { afterMinutes: 60 } })).status).toBe(200);
    let view = await cloud(h);
    // Still the last reading; the request is shown as made and not confirmed.
    expect(view.state).toMatchObject({ kind: "own", stale: true });
    expect(view.pending).toMatchObject({ target: id, name: PROVIDER.name });
    expect(eventTypes(h).slice(-2)).toEqual(["switch_requested", "switch_unconfirmed"]);
    expect(getCloudSettings(h.db).switchBackAt).toBeNull();

    await run(h, MIN);
    view = await cloud(h);
    expect(view.state).toMatchObject({ kind: "destination", stale: false, changedOutside: false, changedBy: { cause: "operator", by: "alice" } });
    expect(view.pending).toBeNull();
    expect(events(h).at(-1)).toMatchObject({ type: "switch_confirmed", by: "alice" });
    // The switch-back time chosen with the request applies once the change is seen.
    expect(view.switchBack).not.toBeNull();
  });

  test("a crash between the request and the read-back leaves the request without a confirmation; the next reading tells the truth", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    // As a process that died right after GitHub accepted the write.
    writeCloud(h.db, { pending: { target: id, value: JSON.stringify(PROVIDER.labels), by: "alice", at: h.clock.now(), cause: "operator", switchBackAt: null } });
    h.github.changeOutside(VARIABLE, JSON.stringify(PROVIDER.labels));
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await run(restarted, MIN);
    expect(currentState(restarted.core)).toEqual({ kind: "destination", destinationId: id, stale: false });
    expect(getCloudSettings(h.db)).toMatchObject({ pending: null, changedOutside: false });

    // And one that died before GitHub had it: the reading shows own runners, and the request is not confirmed by it.
    const other = await cloudHarness();
    const otherId = await addDestination(other);
    writeCloud(other.db, { pending: { target: otherId, value: JSON.stringify(PROVIDER.labels), by: "alice", at: other.clock.now(), cause: "operator", switchBackAt: null } });
    await run(other, MIN);
    expect(currentState(other.core)).toMatchObject({ kind: "own" });
    expect(eventTypes(other)).not.toContain("switch_confirmed");
    // The request ends there: it is no longer shown as awaiting confirmation, and it is recorded as not confirmed.
    expect(getCloudSettings(other.db).pending).toBeNull();
    expect((await cloud(other)).pending).toBeNull();
    expect(events(other).at(-1)).toMatchObject({ type: "switch_unconfirmed", cause: "operator", by: "alice", detail: { target: otherId, reason: "later_reading_differs" } });
    const recorded = eventTypes(other).length;
    await run(other, 5 * MIN);
    expect(eventTypes(other).length).toBe(recorded);
    // What somebody sets in GitHub an hour later is theirs, not the operator's request come true.
    other.clock.advance(60 * MIN);
    other.github.changeOutside(VARIABLE, JSON.stringify(PROVIDER.labels));
    await run(other, MIN);
    expect(events(other).at(-1)).toMatchObject({ type: "external_change", cause: "outside", by: null });
    expect(getCloudSettings(other.db)).toMatchObject({ changedOutside: true, switchBackAt: null });
    expect((await cloud(other)).state.changedBy).toBeNull();
  });

  test("two requests at once are made one after the other, never interleaved", async () => {
    const h = await cloudHarness();
    const first = await addDestination(h, HOSTED);
    const second = await addDestination(h, PROVIDER);
    const shown = (await cloud(h)).state.readingAt;
    const from = h.github.log.length;
    const [a, b] = await Promise.all([choose(h, first, { shownReadingAt: shown }), choose(h, second, { shownReadingAt: shown })]);
    // The second was looking at a state the first has since changed.
    expect([a.status, b.status]).toEqual([200, 409]);
    expect(h.github.log.slice(from).map((entry) => entry.method)).toEqual(["getVariable", "setVariable", "getVariable", "getVariable"]);
    expect(h.github.variable()).toBe(JSON.stringify(HOSTED.labels));
  });

  test("the queue keeps going after a step that threw", async () => {
    const h = await cloudHarness();
    await serial(h.core, async () => {
      throw new Error("boom");
    }).catch(() => {});
    expect(await serial(h.core, async () => "next")).toBe("next");
  });

  test("without write access nothing is written, whatever is asked", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    h.github.grantVariables("read");
    await refresh(h);
    const res = await choose(h, id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "cloud_permission_missing", access: "read" });
    expect(h.github.writes()).toEqual([]);
    await expect(requestSwitch(h.core, { target: "own", shownReadingAt: 0, by: "alice", ownMeasuredArchs: [] })).rejects.toMatchObject({ code: "cloud_permission_missing" });
  });
});

describe("changes made outside Running Man", () => {
  async function outside(value: string | null, paired = false) {
    const h = paired ? (await cloudReady()).h : await cloudHarness();
    const id = await addDestination(h, PROVIDER);
    const other = await addDestination(h, HOSTED);
    await choose(h, id, { switchBack: { afterMinutes: 240 } });
    const recorded = eventTypes(h).length;
    h.clock.advance(30_000);
    h.github.changeOutside(VARIABLE, value);
    await run(h, MIN);
    return { h, id, other, since: events(h).slice(recorded) };
  }

  test("to another destination: followed, recorded with both states, marked as changed outside, and the switch-back time kept", async () => {
    const { h, other, id, since } = await outside(JSON.stringify(HOSTED.labels));
    expect(currentState(h.core)).toEqual({ kind: "destination", destinationId: other, stale: false });
    expect(since.map((event) => event.type)).toEqual(["external_change"]);
    expect(since[0]).toMatchObject({ cause: "outside", by: null, detail: { from: `dst:${id}`, to: `dst:${other}`, previousValue: JSON.stringify(PROVIDER.labels), value: JSON.stringify(HOSTED.labels) } });
    const settings = getCloudSettings(h.db);
    expect(settings.changedOutside).toBe(true);
    expect(settings.switchBackAt).not.toBeNull();
    // GitHub's own time of the change, not the time it was noticed.
    expect(settings.stateSince).toBe(settings.goodGithubUpdatedAt);
    expect((await cloud(h)).state).toMatchObject({ changedOutside: true, changedBy: null, sinceFrom: "github" });
  });

  test("to labels no destination has: unrecognised and usable, left exactly as it is", async () => {
    const { h, since } = await outside('["some","other","labels"]');
    expect(currentState(h.core)).toEqual({ kind: "unrecognised", usable: true, stale: false });
    expect(since.map((event) => event.detail.to)).toEqual(["unrecognised"]);
    expect(getCloudSettings(h.db).switchBackAt).not.toBeNull();
    await run(h, 10 * MIN);
    expect(h.github.variable()).toBe('["some","other","labels"]');
  });

  test("to something that is not a list of labels: unrecognised and unusable, shown word for word", async () => {
    const { h } = await outside("ubuntu-latest");
    expect(currentState(h.core)).toEqual({ kind: "unrecognised", usable: false, stale: false });
    const view = await cloud(h);
    expect(view.state.current).toMatchObject({ kind: "unrecognised", usable: false, value: "ubuntu-latest", labels: null });
    expect(view.warnings.map((warning) => warning.code)).toContain("jobs_will_fail");
  });

  test("deleted: own runners from when it was first read absent, and the switch-back time is cleared with the reason", async () => {
    const { h, since } = await outside(null);
    expect(currentState(h.core)).toEqual({ kind: "own", explicit: false, stale: false });
    expect(since.map((event) => [event.type, event.cause])).toEqual([
      ["external_change", "outside"],
      ["switch_back_time_cleared", "outside"],
    ]);
    expect(since[1]!.detail.reason).toBe("changed_to_own_runners_outside");
    const settings = getCloudSettings(h.db);
    expect(settings).toMatchObject({ switchBackAt: null, changedOutside: true, stateSince: settings.goodAt });
    expect((await cloud(h)).state.sinceFrom).toBe("observed");
  });

  test("set to the own-runner labels: own runners, said to be explicit", async () => {
    const { h } = await outside(JSON.stringify([...OWN_LABELS].reverse()), true);
    expect(currentState(h.core)).toEqual({ kind: "own", explicit: true, stale: false });
    expect(getCloudSettings(h.db).switchBackAt).toBeNull();
  });

  test("a value already there at the first reading is recorded as not put there by anything known here", async () => {
    const h = createHarness();
    await selectRepo(h);
    h.github.grantVariables("write");
    h.github.changeOutside(VARIABLE, '["left-by-someone"]');
    await refresh(h);
    expect(events(h).map((event) => [event.type, event.detail.first, event.detail.from])).toEqual([
      ["access_changed", undefined, "unknown"],
      ["external_change", true, "not_read"],
    ]);
    expect(getCloudSettings(h.db).changedOutside).toBe(true);
  });

  test("a late answer to an earlier question is ignored", async () => {
    const h = await cloudHarness();
    const id = await addDestination(h);
    await choose(h, id);
    const before = getCloudSettings(h.db);
    recordGood(h.core, null, before.goodAt! - 1);
    expect(getCloudSettings(h.db)).toEqual(before);
    expect(eventTypes(h).at(-1)).toBe("switch_confirmed");
  });

  test("a reading that shows nothing new records nothing", async () => {
    const h = await cloudHarness();
    const recorded = eventTypes(h).length;
    await run(h, 30 * MIN);
    expect(eventTypes(h)).toHaveLength(recorded);
  });

  test("the same value means something else at once when the host whose label it names removes itself", async () => {
    const { h, token } = await cloudReady();
    h.github.changeOutside(VARIABLE, JSON.stringify(OWN_LABELS));
    await run(h, MIN);
    expect(getCloudSettings(h.db).stateKey).toBe("own");
    const reads = h.github.count("getVariable");
    const left = await h.app.request("/worker/v1/leave", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action: "unpair" }) });
    expect(left.status).toBe(200);
    // As when unpairing in the dashboard: worked out again from what is stored, with no request.
    expect(currentState(h.core)).toMatchObject({ kind: "unrecognised" });
    expect(getCloudSettings(h.db).stateKey).toBe("unrecognised");
    expect(h.github.count("getVariable")).toBe(reads);
  });

  test("the same value means something else at once when the own-runner labels or a destination change", async () => {
    const { h } = await cloudReady();
    h.github.changeOutside(VARIABLE, '["self-hosted","linux","ARM64","other-mac"]');
    await run(h, MIN);
    expect(currentState(h.core)).toMatchObject({ kind: "unrecognised" });
    const reads = h.github.count("getVariable");
    expect((await h.operator("PUT", hostPath(h), { deploymentLabel: "other-mac" })).status).toBe(200);
    expect(currentState(h.core)).toMatchObject({ kind: "own", explicit: true });
    expect(getCloudSettings(h.db).stateKey).toBe("own");
    const id = await addDestination(h, { ...PROVIDER, labels: ["self-hosted", "linux", "ARM64", "running-man-mac"] });
    await h.operator("PUT", hostPath(h), { deploymentLabel: "third-mac" });
    h.github.changeOutside(VARIABLE, '["self-hosted","linux","ARM64","running-man-mac"]');
    await run(h, MIN);
    expect(currentState(h.core)).toEqual({ kind: "destination", destinationId: id, stale: false });
    // Working out again what a value means asks GitHub nothing.
    expect(h.github.count("getVariable") - reads).toBe(1);
  });
});
