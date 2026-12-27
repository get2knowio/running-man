import { describe, expect, test } from "bun:test";
import { events } from "../../tests/cloud-support";
import { createHarness, selectRepo, view, type Harness } from "../../tests/support";
import type { HeartbeatView } from "../../shared/heartbeat";
import { heartbeatSetting } from "../core/heartbeat";
import { refreshInstallations } from "../core/installations";
import { appendCloudEvent } from "../db/cloud-events";
import { latestHeartbeat } from "../db/heartbeat";

const FILE = "runner-heartbeat.yml";
const put = (h: Harness, body: unknown, user?: string) => h.operator("PUT", "/api/heartbeat", body, user);
const error = async (res: Response) => ({ status: res.status, ...((await res.json()) as Record<string, any>) });
/** The heartbeat on the snapshot a change answers with. */
const shownBy = async (res: Response | Promise<Response>): Promise<HeartbeatView> => ((await (await res).json()) as { heartbeat: HeartbeatView }).heartbeat;
const heartbeatEvents = (h: Harness) => events(h).filter((event) => event.type === "heartbeat_changed");

async function connected() {
  const h = createHarness();
  await selectRepo(h);
  return h;
}

describe("authentication", () => {
  test.each([
    ["PUT", "/api/heartbeat"],
    ["POST", "/api/heartbeat/retry"],
  ])("%s %s needs a session", async (method, path) => {
    const h = createHarness();
    const res = await h.app.request(path, { method, headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test("a cross-site form cannot change it", async () => {
    const h = await connected();
    const res = await h.app.request("/api/heartbeat", { method: "PUT", headers: { "Remote-User": "alice", "Content-Type": "text/plain" }, body: JSON.stringify({ enabled: true, workflow: FILE, ref: "main" }) });
    expect(res.status).toBe(400);
    expect(heartbeatEvents(h)).toEqual([]);
  });
});

describe("the heartbeat setting", () => {
  test("is off, with nothing set, until an operator sets it", async () => {
    const h = await connected();
    expect((await view(h)).heartbeat).toEqual({ setting: null, status: "off", reason: null, everyHost: true, lastDispatchedAt: null, lastSuccessAt: null, checkedAt: null, nextAttemptAt: null, permission: null });
    expect(latestHeartbeat(h.db)).toBeNull();
  });

  test("is saved with the file, the ref and the interval, and the snapshot that comes back shows it", async () => {
    const h = await connected();
    const res = await put(h, { enabled: true, workflow: FILE, ref: "main", intervalMinutes: 15 });
    expect(res.status).toBe(200);
    const shown = await shownBy(res);
    expect(shown.setting).toEqual({ enabled: true, workflow: FILE, ref: "main", refIsDefault: false, intervalMinutes: 15, label: null, changedBy: "alice", changedAt: h.clock.now() });
    expect(shown.status).not.toBe("off");
    expect((await view(h)).heartbeat.setting).toEqual(shown.setting);
    // Saving dispatches nothing and asks GitHub nothing about the workflow.
    expect(h.github.count("dispatchWorkflow", "listWorkflowRuns", "getDefaultBranch")).toBe(0);
  });

  test("the answer to saving already says what stands in the way, before any tick has looked", async () => {
    const h = await connected();
    expect(await shownBy(put(h, { enabled: true, workflow: FILE, ref: "main" }))).toMatchObject({ status: "not_dispatching", reason: "not_paired" });
    // GitHub lists the installation without the permission: that comes first, and it is a stop.
    await refreshInstallations(h.core, true);
    expect(await shownBy(put(h, { enabled: true, workflow: FILE, ref: "main" }))).toMatchObject({ status: "stopped", reason: "permission_missing", permission: "not_requested" });
    h.github.grantActions("write");
    await refreshInstallations(h.core, true);
    expect((await view(h)).heartbeat).toMatchObject({ status: "not_dispatching", reason: "not_paired", permission: "granted" });
    expect(h.github.count("dispatchWorkflow", "listWorkflowRuns")).toBe(0);
  });

  test("the interval is ten minutes unless given", async () => {
    const h = await connected();
    expect((await shownBy(put(h, { enabled: true, workflow: FILE, ref: "main" }))).setting?.intervalMinutes).toBe(10);
  });

  test("an empty ref is the repository's default branch, read from GitHub once when it is saved", async () => {
    const h = await connected();
    h.github.defaultBranches.set("octo/private-repo", "trunk");
    const shown = (await shownBy(put(h, { enabled: true, workflow: FILE, ref: "" })));
    expect(shown.setting).toMatchObject({ ref: "trunk", refIsDefault: true });
    expect(h.github.count("getDefaultBranch")).toBe(1);
    // Left out altogether on a later save: read again, so a renamed default branch is followed when the operator saves.
    h.github.defaultBranches.set("octo/private-repo", "main");
    expect((await shownBy(put(h, { enabled: true, intervalMinutes: 20 }))).setting).toMatchObject({ workflow: FILE, ref: "main", refIsDefault: true, intervalMinutes: 20 });
    expect(h.github.count("getDefaultBranch")).toBe(2);
    // Turning it off asks nothing.
    expect((await shownBy(put(h, { enabled: false }))).setting).toMatchObject({ enabled: false, workflow: FILE, ref: "main", refIsDefault: true, intervalMinutes: 20 });
    expect(h.github.count("getDefaultBranch")).toBe(2);
  });

  test("when GitHub cannot name the default branch nothing is saved, and the operator is told to type it", async () => {
    const h = await connected();
    h.github.failing.add("getDefaultBranch");
    expect(await error(await put(h, { enabled: true, workflow: FILE }))).toMatchObject({ status: 502, error: "github_unavailable", message: expect.stringContaining("type the branch") });
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test("turning it off keeps what was set, and turning it on again needs nothing retyped", async () => {
    const h = await connected();
    await put(h, { enabled: true, workflow: FILE, ref: "release", intervalMinutes: 30 });
    const off = (await shownBy(put(h, { enabled: false })));
    expect(off).toMatchObject({ status: "off", setting: { enabled: false, workflow: FILE, ref: "release", intervalMinutes: 30 } });
    const on = (await shownBy(put(h, { enabled: true })));
    expect(on.setting).toMatchObject({ enabled: true, workflow: FILE, ref: "release", refIsDefault: false, intervalMinutes: 30 });
  });

  test("needs a connected repository", async () => {
    const h = createHarness();
    expect(await error(await put(h, { enabled: true, workflow: FILE, ref: "main" }))).toMatchObject({ status: 409, error: "github_not_connected" });
  });

  test("belongs to the repository it was set for: connecting another leaves the heartbeat off there", async () => {
    const h = await connected();
    h.github.repos.push({ id: 3, fullName: "octo/another-private", private: true });
    await put(h, { enabled: true, workflow: FILE, ref: "main" });
    await selectRepo(h, 3);
    expect((await view(h)).heartbeat).toMatchObject({ setting: null, status: "off" });
    await h.reconciler.tick();
    expect(h.github.count("dispatchWorkflow", "listWorkflowRuns")).toBe(0);
    // Back in the first repository the setting is as it was left.
    await selectRepo(h, 1);
    expect((await view(h)).heartbeat.setting).toMatchObject({ enabled: true, workflow: FILE });
  });
});

describe("validation: nothing but a plain workflow file name ever reaches GitHub", () => {
  test.each([
    ["a folder", ".github/workflows/runner-heartbeat.yml"],
    ["a parent folder", "../runner-heartbeat.yml"],
    ["a backslash", "a\\b.yml"],
    ["an encoded separator", "a%2Fb.yml"],
    ["a query", "heartbeat.yml?ref=x"],
    ["a fragment", "heartbeat.yml#x"],
    ["a space", "runner heartbeat.yml"],
    ["no extension", "runner-heartbeat"],
    ["another extension", "runner-heartbeat.json"],
    ["a hidden file", ".yml"],
    ["two dots", "a..yml"],
    ["a newline", "a.yml\n"],
    ["a number, as GitHub's workflow ids are", 12345],
    ["nothing", ""],
    ["too long", `${"a".repeat(100)}.yml`],
  ])("refuses %s as the workflow", async (_name, workflow) => {
    const h = await connected();
    expect(await error(await put(h, { enabled: true, workflow, ref: "main" }))).toMatchObject({ status: 422, error: "invalid_heartbeat", field: "workflow" });
    expect(heartbeatEvents(h)).toEqual([]);
    expect(h.github.count()).toBe(h.github.count("getRepo", "checkRunnerAccess"));
  });

  test.each(["runner-heartbeat.yml", "heartbeat.yaml", "Runner_Heartbeat.2.yml", "_h.yml"])("accepts %s", async (workflow) => {
    const h = await connected();
    expect((await put(h, { enabled: true, workflow, ref: "main" })).status).toBe(200);
  });

  test.each([
    ["below five", 4],
    ["above sixty", 61],
    ["a fraction", 7.5],
    ["text", "10"],
    ["zero", 0],
    ["null", null],
  ])("refuses an interval %s", async (_name, intervalMinutes) => {
    const h = await connected();
    expect(await error(await put(h, { enabled: true, workflow: FILE, ref: "main", intervalMinutes }))).toMatchObject({ status: 422, error: "invalid_heartbeat", field: "intervalMinutes" });
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test.each([5, 10, 60])("accepts an interval of %p minutes", async (intervalMinutes) => {
    const h = await connected();
    expect((await put(h, { enabled: true, workflow: FILE, ref: "main", intervalMinutes })).status).toBe(200);
  });

  test("a branch typed in full, refs/heads/<branch>, is stored and shown as the branch (#81)", async () => {
    const h = await connected();
    expect((await shownBy(put(h, { enabled: true, workflow: FILE, ref: "refs/heads/release/1.x" }))).setting).toMatchObject({ ref: "release/1.x", refIsDefault: false });
    expect(heartbeatEvents(h).at(-1)?.detail).toMatchObject({ ref: "release/1.x" });
  });

  test.each(["refs/tags/v1.2.3", "refs/pull/7/merge", "refs/remotes/origin/main", "refs/heads/", "refs/heads/a..b"])("refuses %s: the ref must be a branch, by its name (#81)", async (ref) => {
    const h = await connected();
    const refused = await error(await put(h, { enabled: true, workflow: FILE, ref }));
    expect(refused).toMatchObject({ status: 422, error: "invalid_heartbeat", field: "ref", message: expect.stringContaining("branch") });
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test("a setting 0.6.0 stored as refs/heads/<branch> is read as the branch, without anyone saving again (#81)", async () => {
    const h = await connected();
    await put(h, { enabled: true, workflow: FILE, ref: "main" });
    const { repoId } = heartbeatEvents(h).at(-1)!.detail as { repoId: number };
    appendCloudEvent(h.core.db, { at: h.clock.now(), type: "heartbeat_changed", cause: "operator", by: "alice", detail: { repoId, enabled: true, workflow: FILE, ref: "refs/heads/trunk", refIsDefault: false, intervalMinutes: 10, label: null } });
    expect(latestHeartbeat(h.db)).toMatchObject({ repoId, enabled: true, ref: "trunk" });
    expect(heartbeatSetting(h.core)).toMatchObject({ enabled: true, ref: "trunk" });
  });

  test.each([
    ["a space", "my branch"],
    ["two dots", "a..b"],
    ["a leading dash", "-x"],
    ["a query", "main?x=1"],
    ["an ampersand", "main&status=success"],
    ["a trailing slash", "release/"],
    ["a number", 7],
  ])("refuses %s as the ref", async (_name, ref) => {
    const h = await connected();
    expect(await error(await put(h, { enabled: true, workflow: FILE, ref }))).toMatchObject({ status: 422, error: "invalid_heartbeat", field: "ref" });
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test.each(["main", "release/1.x", "v1.2.3", "feature/a_b-c"])("accepts %s as the ref", async (ref) => {
    const h = await connected();
    expect((await shownBy(put(h, { enabled: true, workflow: FILE, ref }))).setting?.ref).toBe(ref);
  });

  test("refuses a body that does not say whether it is on", async () => {
    const h = await connected();
    expect(await error(await put(h, { workflow: FILE, ref: "main" }))).toMatchObject({ status: 422, field: "enabled" });
    expect(await error(await put(h, { enabled: "yes", workflow: FILE, ref: "main" }))).toMatchObject({ status: 422, field: "enabled" });
    expect((await put(h, [1])).status).toBe(400);
  });

  test("an entry in the change record that does not hold a usable setting turns nothing on", async () => {
    const h = await connected();
    h.db.run("INSERT INTO cloud_events (at, type, cause, by, detail) VALUES (1, 'heartbeat_changed', 'operator', 'x', ?)", [JSON.stringify({ repoId: 1, enabled: true, workflow: "../../dispatches", ref: "main", intervalMinutes: 10 })]);
    expect(latestHeartbeat(h.db)).toBeNull();
    expect((await view(h)).heartbeat).toMatchObject({ setting: null, status: "off" });
  });
});

describe("the label the heartbeat's job asks for", () => {
  const body = { enabled: true, workflow: FILE, ref: "main" };

  test("is optional: left out, none is set and any host counts", async () => {
    const h = await connected();
    expect((await shownBy(put(h, body))).setting).toMatchObject({ label: null });
  });

  test("is saved as typed, kept by a later save that leaves it out, and cleared by an empty one", async () => {
    const h = await connected();
    expect((await shownBy(put(h, { ...body, label: "team-ci" }))).setting).toMatchObject({ label: "team-ci" });
    expect((await shownBy(put(h, { enabled: true, intervalMinutes: 20 }))).setting).toMatchObject({ label: "team-ci", intervalMinutes: 20 });
    expect((await shownBy(put(h, { enabled: false }))).setting).toMatchObject({ enabled: false, label: "team-ci" });
    expect((await shownBy(put(h, { ...body, label: "" }))).setting).toMatchObject({ label: null });
    expect((await shownBy(put(h, { ...body, label: "team-ci" }))).setting).toMatchObject({ label: "team-ci" });
    expect((await shownBy(put(h, { ...body, label: null }))).setting).toMatchObject({ label: null });
    expect(heartbeatEvents(h).map((event) => event.detail.label)).toEqual(["team-ci", "team-ci", "team-ci", null, "team-ci", null]);
  });

  test("may be any label a runner carries, a built-in one too: the workflow's job is the operator's", async () => {
    const h = await connected();
    for (const label of ["linux", "ARM64", "docker-container", "rm-host-a"]) {
      expect((await shownBy(put(h, { ...body, label }))).setting).toMatchObject({ label });
    }
  });

  test.each([
    ["two labels", "team-ci,linux"],
    ["a space", "team ci"],
    ["a list", ["team-ci"]],
    ["a number", 5],
    ["too long", "a".repeat(65)],
    ["a leading dash", "-team"],
    ["a slash", "team/ci"],
  ])("is refused as %s, and nothing is saved", async (_what, label) => {
    const h = await connected();
    expect(await error(await put(h, { ...body, label }))).toMatchObject({ status: 422, error: "invalid_heartbeat", field: "label", reason: "form" });
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test("an entry stored without a label, as 0.5.x would have written it, is read as naming none; one that is not a label turns no filter on", async () => {
    const h = await connected();
    const insert = (detail: object) => h.db.run("INSERT INTO cloud_events (at, type, cause, by, detail) VALUES (1, 'heartbeat_changed', 'operator', 'x', ?)", [JSON.stringify(detail)]);
    insert({ repoId: 1, enabled: true, workflow: FILE, ref: "main", refIsDefault: false, intervalMinutes: 10 });
    expect(latestHeartbeat(h.db)).toMatchObject({ enabled: true, workflow: FILE, label: null });
    insert({ repoId: 1, enabled: true, workflow: FILE, ref: "main", refIsDefault: false, intervalMinutes: 10, label: "not a label" });
    expect(latestHeartbeat(h.db)).toMatchObject({ enabled: true, label: null });
  });

  test("the redacted export names the label only when names are asked for", async () => {
    const h = await connected();
    await put(h, { ...body, label: "team-ci" }, "alice");
    expect(JSON.stringify(await h.json(h.operator("GET", "/api/cloud/evidence")))).not.toContain("team-ci");
    expect(JSON.stringify(await h.json(h.operator("GET", "/api/cloud/evidence?includeNames=1")))).toContain('"label":"team-ci"');
  });
});

describe("who changed it", () => {
  test("every change is in the change record with the signed-in operator, and the newest is the setting", async () => {
    const h = await connected();
    await put(h, { enabled: true, workflow: FILE, ref: "main" }, "alice");
    h.clock.advance(60_000);
    await put(h, { enabled: true, workflow: FILE, ref: "main", intervalMinutes: 5 }, "bob");
    h.clock.advance(60_000);
    await put(h, { enabled: false }, "carol");
    expect(heartbeatEvents(h)).toEqual([
      { type: "heartbeat_changed", cause: "operator", by: "alice", detail: { repoId: 1, enabled: true, workflow: FILE, ref: "main", refIsDefault: false, intervalMinutes: 10, label: null } },
      { type: "heartbeat_changed", cause: "operator", by: "bob", detail: { repoId: 1, enabled: true, workflow: FILE, ref: "main", refIsDefault: false, intervalMinutes: 5, label: null } },
      { type: "heartbeat_changed", cause: "operator", by: "carol", detail: { repoId: 1, enabled: false, workflow: FILE, ref: "main", refIsDefault: false, intervalMinutes: 5, label: null } },
    ]);
    expect((await view(h)).heartbeat.setting).toMatchObject({ enabled: false, changedBy: "carol", changedAt: h.clock.now() });
    // The same record the dashboard shows for the cloud switch.
    const listed = (await h.json(h.operator("GET", "/api/cloud/events"))).events;
    expect(listed[0]).toMatchObject({ type: "heartbeat_changed", by: "carol" });
  });

  test("a refused change leaves no entry", async () => {
    const h = await connected();
    await put(h, { enabled: true, workflow: "x/y.yml", ref: "main" });
    await put(h, { enabled: true, workflow: FILE, ref: "main", intervalMinutes: 1 });
    expect(heartbeatEvents(h)).toEqual([]);
  });

  test("the redacted export says that it changed and how often it runs, and names the workflow and the ref only when names are asked for", async () => {
    const h = await connected();
    await put(h, { enabled: true, workflow: FILE, ref: "main", intervalMinutes: 15 }, "alice");
    const redacted = JSON.stringify(await h.json(h.operator("GET", "/api/cloud/evidence")));
    expect(redacted).toContain('"heartbeat_changed"');
    expect(redacted).toContain('"intervalMinutes":15');
    expect(redacted).not.toContain(FILE);
    expect(redacted).not.toContain("alice");
    const named = JSON.stringify(await h.json(h.operator("GET", "/api/cloud/evidence?includeNames=1")));
    expect(named).toContain(FILE);
    expect(named).not.toContain("alice");
  });
});
