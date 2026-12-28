/**
 * What goes wrong for one target stays with that target (spec 010), and the upgrade from 0.6.x.
 * SIMULATED against stand-in workers, a fake GitHub and a manual clock: nothing here says what GitHub does.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Snapshot } from "../../shared/snapshot";
import { LIST_RETRY_MAX_MS, LIST_UNREACHABLE_MAX_MS } from "../../src/core/listing";
import { migrate, openDatabase, SCHEMA_VERSION } from "../../src/db/schema";
import { listTargets } from "../../src/db/targets";
import { bringUp, createHarness, enable, pairHost, pollMac, reconcileMac, selectRepo, TEST_PRIVATE_KEY, type Harness } from "../support";
import { ACME, ALICE, fleet, JOB_LABELS, ORG_PERMISSIONS, serve, severalAccounts, standing, state, targetOf } from "../targets-support";

const MIN = 60_000;
const THREE = [
  { installationId: ACME, repoId: 21 },
  { installationId: ACME, repoId: 22 },
  { installationId: ALICE, repoId: 31 },
];

async function served(maximum = 3) {
  const world = await severalAccounts();
  const { h } = world;
  const added = await serve(h, THREE);
  if (added.status !== 200) throw new Error(`serve failed: ${added.status} ${await added.text()}`);
  const hosts = fleet(h, maximum);
  await hosts.pair(["mac", "linux-arm64"], maximum);
  await hosts.pass(3 * MIN);
  return { ...world, hosts };
}

const targetShown = async (h: Harness, account: string) => (await state(h)).targets.find((target) => target.account === account)!;
const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, n) => sum + n, 0);

describe("the runner group is the boundary", () => {
  test.each([
    ["opened to all repositories", (group: { visibility: string }) => void (group.visibility = "all"), "it is open to more than the selected repositories"],
    ["public repositories allowed", (group: { allowsPublicRepositories: boolean }) => void (group.allowsPublicRepositories = true), "public repositories are allowed"],
    ["a repository added", (group: { repositoryIds: number[] }) => void group.repositoryIds.push(24), "a repository was added to it"],
    ["a repository taken out", (group: { repositoryIds: number[] }) => void group.repositoryIds.pop(), "a repository was taken out of it"],
  ] as const)("%s in GitHub: registration for the organization stops within a minute, its idle runners are withdrawn, the others take the slots, and only the operator puts it back", async (_name, tamper, said) => {
    const { h, hosts } = await served();
    expect(standing(h)).toEqual({ acme: 2, alice: 2, octo: 2 });
    const group = h.github.groups.get(targetOf(h, "acme").runnerGroupId!)!;
    tamper(group as never);
    const registeredBefore = h.github.orgJitCalls.length;
    await hosts.pass(3 * MIN);
    const shown = await targetShown(h, "acme");
    expect(shown).toMatchObject({ state: "group_changed", attention: true, restorable: true, detail: said });
    expect(shown.line).toBe("The runner group was changed in GitHub. No runner is registered until you put it back.");
    // Nothing of the organization stands, nothing was registered into the changed group, and the pool is still full.
    // Each host had one slot to give: it went to the first target in order, on each.
    expect(standing(h)).toEqual({ alice: 2, octo: 4 });
    expect(h.github.orgJitCalls.length).toBe(registeredBefore);
    expect([...h.github.runners.values()].filter((runner) => runner.org === "acme")).toEqual([]);
    // Running Man did not put it back by itself.
    await hosts.pass(15 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("group_changed");
    // The operator does.
    expect((await h.operator("POST", `/api/targets/${shown.id}/group/restore`, {})).status).toBe(200);
    expect(group).toMatchObject({ visibility: "selected", allowsPublicRepositories: false, repositoryIds: [21, 22] });
    await hosts.pass(6 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("serving");
    expect(standing(h)).toEqual({ acme: 2, alice: 2, octo: 2 });
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);
  });

  test("a group deleted in GitHub is created again only when the operator says so, under a name of this installation", async () => {
    const { h, hosts } = await served();
    const before = targetOf(h, "acme").runnerGroupId!;
    h.github.groups.delete(before);
    await hosts.pass(3 * MIN);
    const shown = await targetShown(h, "acme");
    expect(shown.state).toBe("group_missing");
    expect(h.github.groups.size).toBe(0);
    expect((await h.operator("POST", `/api/targets/${shown.id}/group/restore`, {})).status).toBe(200);
    const after = targetOf(h, "acme");
    expect(after.runnerGroupId).not.toBe(before);
    expect(h.github.groups.get(after.runnerGroupId!)).toMatchObject({ visibility: "selected", allowsPublicRepositories: false, repositoryIds: [21, 22] });
    await hosts.pass(6 * MIN);
    expect(standing(h).acme).toBe(2);
  });

  test("a group of the same name that Running Man did not create is never adopted", async () => {
    const { h } = await severalAccounts();
    // Someone made a group with the name Running Man would choose, open to everything.
    const name = `running-man-${h.db.query<{ instance_id: string }, []>("SELECT instance_id FROM settings").get()!.instance_id}`;
    h.github.groups.set(900, { id: 900, org: "acme", name, visibility: "all", allowsPublicRepositories: true, restrictedToWorkflows: false, isDefault: false, inherited: false, repositoryIds: [] });
    expect((await serve(h, THREE)).status).toBe(200);
    const target = targetOf(h, "acme");
    expect(target.runnerGroupId).not.toBe(900);
    expect(target.runnerGroupName).toBe(`${name}-2`);
    expect(h.github.groups.get(900)).toMatchObject({ visibility: "all", repositoryIds: [] });
  });

  test("restoring is refused for a target that is not held, and for a repository's target", async () => {
    const { h } = await severalAccounts();
    await serve(h, THREE);
    expect((await h.operator("POST", `/api/targets/${targetOf(h, "acme").id}/group/restore`, {})).status).toBe(409);
    expect((await h.operator("POST", `/api/targets/${targetOf(h, "alice").id}/group/restore`, {})).status).toBe(409);
    expect((await h.operator("POST", "/api/targets/tgt_nope/group/restore", {})).status).toBe(404);
  });
});

describe("one account's trouble is its own", () => {
  test("an App suspended on one account: the others are served without a pause; its idle runners are stopped after ten minutes and their slots go to the others", async () => {
    const { h, hosts } = await served();
    h.github.installations.find((installation) => installation.id === ALICE)!.suspended = true;
    await hosts.pass(2 * MIN);
    expect(await targetShown(h, "alice")).toMatchObject({ state: "suspended", attention: true, label: "App suspended" });
    // The others take jobs meanwhile.
    const job = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/api" });
    expect((await hosts.runJobs()).map((entry) => entry.jobId)).toEqual([job]);
    await hosts.finish(job);
    await hosts.pass(13 * MIN);
    // Ten minutes on: nothing of the suspended account stands, and the pool is full with the others.
    const now = standing(h);
    expect(now.alice).toBeUndefined();
    expect(total(now)).toBe(6);
    expect((await targetShown(h, "acme")).state).toBe("serving");
    expect((await targetShown(h, "octo")).state).toBe("serving");
    // Their registrations could not be removed, and are kept as such rather than forgotten.
    const unconfirmed = h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners r JOIN targets t ON t.id = r.target_id WHERE t.account_login = 'alice' AND r.registration_retired = 0").get()!.n;
    expect(unconfirmed).toBe(2);
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);
    // Unsuspended: it serves again by itself, and the left-over registrations are removed.
    h.github.installations.find((installation) => installation.id === ALICE)!.suspended = false;
    await hosts.pass(8 * MIN);
    expect((await targetShown(h, "alice")).state).toBe("serving");
    expect(standing(h).alice).toBe(2);
  });

  test("GitHub not answering for one installation: what it has stays for ten minutes, nothing new is registered for it, and no other target waits", async () => {
    const { h, hosts } = await served();
    h.github.unreachableFor.add(ACME);
    await hosts.pass(2 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("checking");
    expect(standing(h)).toEqual({ acme: 2, alice: 2, octo: 2 });
    // A job elsewhere is taken and its runner replaced as always.
    const job = h.github.queueJob(JOB_LABELS, { repoFullName: "alice/dotfiles" });
    await hosts.runJobs();
    await hosts.finish(job);
    await hosts.pass(2 * MIN);
    expect(standing(h).alice).toBe(2);
    await hosts.pass(12 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("unreachable");
    expect(standing(h).acme).toBeUndefined();
    expect(total(standing(h))).toBe(6);
    h.github.unreachableFor.delete(ACME);
    await hosts.pass(10 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("serving");
    expect(standing(h).acme).toBe(2);
  });

  test("being limited by GitHub is not a refusal: the target is not held, and nothing is withdrawn", async () => {
    const { h, hosts } = await served();
    h.github.rateLimitedFor.add(ACME);
    await hosts.pass(5 * MIN);
    expect(["checking", "serving"]).toContain((await targetShown(h, "acme")).state);
    expect(standing(h).acme).toBe(2);
    expect(listTargets(h.db).find((target) => target.account === "acme")!.holdCode).toBeNull();
  });

  test("a paused target gives its idle runners up to the others and takes them back when resumed; a maximum is kept", async () => {
    const { h, hosts } = await served();
    const acme = targetOf(h, "acme");
    expect((await h.operator("PUT", `/api/targets/${acme.id}`, { paused: true })).status).toBe(200);
    await hosts.pass(3 * MIN);
    // Each host had one slot to give: it went to the first target in order, on each.
    expect(standing(h)).toEqual({ alice: 2, octo: 4 });
    expect((await targetShown(h, "acme")).state).toBe("paused");
    expect((await h.operator("PUT", `/api/targets/${acme.id}`, { paused: false, max: 1 })).status).toBe(200);
    await hosts.pass(6 * MIN);
    expect(standing(h).acme).toBe(2);
    // Six jobs wait for it; it never holds more than one runner on a host.
    for (let n = 0; n < 6; n++) h.github.queueJob(JOB_LABELS, { repoFullName: "acme/api" });
    await hosts.pass(5 * MIN);
    expect(standing(h).acme).toBe(2);
  });
});

describe("what is served", () => {
  test("a plan that refuses runner groups: the organization's repositories are served one by one, and the target says so", async () => {
    const { h } = await severalAccounts();
    h.github.groupsRefused.add("acme");
    const res = await serve(h, THREE);
    expect(res.status).toBe(200);
    expect(listTargets(h.db).map((target) => [target.account, target.kind, target.fallbackReason])).toEqual([
      ["octo", "repository", null],
      ["acme", "repository", "group_refused"],
      ["acme", "repository", "group_refused"],
      ["alice", "repository", null],
    ]);
    expect(h.github.groups.size).toBe(0);
    expect((await state(h)).targets.filter((target) => target.fallback === "group_refused").map((target) => target.repositories[0]!.fullName)).toEqual(["acme/api", "acme/web"]);
    // They work: a runner is registered for each repository, in the repository.
    const hosts = fleet(h, 4);
    await hosts.pair(["mac"], 4);
    await hosts.pass(3 * MIN);
    expect(new Set([...h.github.runners.values()].map((runner) => runner.repoFullName))).toEqual(new Set(["octo/private-repo", "acme/api", "acme/web", "alice/dotfiles"]));
    expect(h.github.orgJitCalls).toEqual([]);
  });

  test("an organization that has not granted the permission: its repositories are served one by one, and nothing is asked of the organization", async () => {
    const { h } = await severalAccounts();
    h.github.grantOrgRunners(ACME, false);
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }])).status).toBe(200);
    expect(listTargets(h.db).map((target) => [target.account, target.kind, target.fallbackReason])).toEqual([
      ["octo", "repository", null],
      ["acme", "repository", "permission_missing"],
    ]);
    expect(h.github.log.filter((call) => call.method === "createRunnerGroup")).toEqual([]);
  });

  test("a public repository is refused, and nothing of the request is served or written", async () => {
    const { h } = await severalAccounts();
    const res = await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 23 }]);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "repo_not_private" });
    expect(listTargets(h.db).map((target) => target.account)).toEqual(["octo"]);
    expect(h.github.groups.size).toBe(0);
    // And it is not offered.
    const offered = (await h.json(h.operator("GET", "/api/github/repos"))) as Array<{ fullName: string }>;
    expect(offered.map((repo) => repo.fullName)).toEqual(["octo/private-repo", "acme/api", "acme/web", "acme/tools", "alice/dotfiles"]);
  });

  test("an organization is served through one installation: a second App installed on it adds nothing to the first one's group and writes nothing there", async () => {
    const { h } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }])).status).toBe(200);
    // A further App, installed on the same organization, that reaches the same repositories.
    const OTHER = 40;
    const otherApp = h.credentials.addApp("45", "running-man-acme-2", TEST_PRIVATE_KEY, { public: false, owner: "acme" });
    h.github.appsByRef.set(otherApp, { slug: "running-man-acme-2", owner: "acme", ownerType: "Organization", permissions: { ...ORG_PERMISSIONS } });
    h.github.addInstallation({ id: OTHER, account: "acme", appRef: otherApp, permissions: { ...ORG_PERMISSIONS } }, [
      { id: 21, fullName: "acme/api", private: true },
      { id: 22, fullName: "acme/web", private: true },
    ]);
    expect((await h.operator("POST", `/api/github/installations/${OTHER}/accept`, {})).status).toBe(200);
    const before = h.github.log.length;
    const group = { ...h.github.groups.get(targetOf(h, "acme").runnerGroupId!)! };

    const another = await serve(h, [{ installationId: OTHER, repoId: 22 }]);
    expect(another.status).toBe(409);
    expect(await another.json()).toMatchObject({ error: "already_served" });
    const same = await serve(h, [{ installationId: OTHER, repoId: 21 }]);
    expect(same.status).toBe(409);
    expect(await same.json()).toMatchObject({ error: "already_served" });

    expect(h.github.log.slice(before).filter((call) => /Group/.test(call.method) && call.method !== "getRunnerGroup" && call.method !== "listRunnerGroupRepositories")).toEqual([]);
    expect(h.github.groups.get(group.id)).toEqual(group);
    expect(listTargets(h.db).map((target) => [target.account, target.installationId])).toEqual([["octo", 7], ["acme", ACME]]);
    // Through the installation that serves it, the repository is added as ever.
    expect((await serve(h, [{ installationId: ACME, repoId: 22 }])).status).toBe(200);
    expect(h.github.groups.get(group.id)!.repositoryIds).toEqual([21, 22]);
  });

  test("a served repository that turns public is stopped, taken out of the group, and said on the dashboard", async () => {
    const { h, hosts } = await served();
    h.github.reposOf.get(ACME)!.find((repo) => repo.id === 22)!.private = false;
    await hosts.pass(3 * MIN);
    const shown = await state(h);
    expect(shown.notServed.map(({ fullName, reason }) => ({ fullName, reason }))).toEqual([{ fullName: "acme/web", reason: "became_public" }]);
    expect(shown.targets.find((target) => target.account === "acme")).toMatchObject({ state: "serving", repositories: [{ id: 21, fullName: "acme/api" }] });
    expect(h.github.groups.get(targetOf(h, "acme").runnerGroupId!)!.repositoryIds).toEqual([21]);
    // A job of it is no longer reached by any runner of ours.
    const job = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web" });
    await hosts.runJobs();
    expect(h.github.workflowJobs.get(job)!.status).toBe("queued");
  });

  test.each([
    [{}, 400],
    [{ add: [] }, 400],
    [{ add: "21" }, 400],
    [{ add: [{ installationId: ACME }] }, 400],
    [{ add: [{ installationId: "20", repoId: 21 }] }, 400],
    [{ add: [{ installationId: ACME, repoId: 21.5 }] }, 400],
    [{ remove: ["21"] }, 400],
    [{ add: [{ installationId: 999, repoId: 21 }] }, 404],
    [{ add: [{ installationId: ACME, repoId: 999 }] }, 404],
    [{ remove: [999] }, 404],
    // The primary repository is not removed here: something else is chosen first.
    [{ remove: [1] }, 409],
  ])("PUT /api/served-repositories %j is %i", async (body, status) => {
    const { h } = await severalAccounts();
    expect((await h.operator("PUT", "/api/served-repositories", body)).status).toBe(status);
    expect(listTargets(h.db)).toHaveLength(1);
  });

  test.each([
    [{}, 400],
    [{ min: -1 }, 400],
    [{ min: 9 }, 400],
    [{ min: 1.5 }, 400],
    [{ max: 0 }, 400],
    [{ max: 9 }, 400],
    [{ min: 3, max: 2 }, 400],
    [{ paused: "yes" }, 400],
    [{ min: 0, max: null }, 200],
    [{ min: 2, max: 4, paused: true }, 200],
  ])("PUT /api/targets/:id %j is %i", async (body, status) => {
    const { h } = await severalAccounts();
    await serve(h, THREE);
    expect((await h.operator("PUT", `/api/targets/${targetOf(h, "acme").id}`, body)).status).toBe(status);
    expect((await h.operator("PUT", "/api/targets/tgt_nope", { min: 1 })).status).toBe(404);
  });

  test("removing a repository of the organization rewrites the group; removing its last one drains and deletes the group; the primary repository can be moved without draining anything", async () => {
    const { h, hosts } = await served();
    const groupId = targetOf(h, "acme").runnerGroupId!;
    expect((await serve(h, [], [22])).status).toBe(200);
    expect(h.github.groups.get(groupId)!.repositoryIds).toEqual([21]);
    await hosts.pass(2 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("serving");
    // The primary repository moves to another served one while runners run.
    const runnersBefore = h.db.query("SELECT id FROM runners WHERE ended_at IS NULL ORDER BY id").all();
    expect((await h.operator("PUT", "/api/github/repo", { repoId: 31 })).status).toBe(200);
    expect((await state(h)).repo).toMatchObject({ id: 31, fullName: "alice/dotfiles" });
    expect(h.db.query("SELECT id FROM runners WHERE ended_at IS NULL ORDER BY id").all()).toEqual(runnersBefore);
    // A repository that is not served cannot be made primary while several are.
    expect((await h.operator("PUT", "/api/github/repo", { repoId: 24 })).status).toBe(409);
    await hosts.pass(3 * MIN);
    expect(standing(h)).toEqual({ acme: 2, alice: 2, octo: 2 });
    // The last repository of the organization goes: its runners are withdrawn, then the group is deleted.
    expect((await serve(h, [], [21])).status).toBe(200);
    await hosts.pass(4 * MIN);
    expect(h.github.groups.has(groupId)).toBe(false);
    expect(listTargets(h.db).map((target) => target.account)).toEqual(["octo", "alice"]);
    // Each host had one slot to give: it went to the first target in order, on each.
    expect(standing(h)).toEqual({ alice: 2, octo: 4 });
  });
});

describe("a repository the App cannot see", () => {
  /** A database as 0.6.1 left it: one App, one connected repository, one paired host with an idle runner. */
  async function from061() {
    const dir = mkdtempSync(join(tmpdir(), "rm-061-"));
    const before = createHarness({ db: openDatabase(join(dir, "now.sqlite")) });
    await selectRepo(before);
    const host = await pairHost(before);
    await enable(before, host.token, 1, 1);
    const [runner] = await bringUp(before, host.token, 1);
    const old = new Database(join(dir, "old.sqlite"), { create: true });
    old.run("PRAGMA foreign_keys=OFF");
    migrate(old, 8);
    const source = before.db;
    const app = source.query<Record<string, unknown>, []>("SELECT * FROM github_apps").get()!;
    old.run("DELETE FROM settings");
    for (const { name: table } of old.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
      if (table === "github_app") continue;
      const columns = old.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((column) => column.name);
      for (const row of source.query<Record<string, unknown>, []>(`SELECT ${columns.join(", ")} FROM ${table}`).all()) {
        old.run(`INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, columns.map((column) => row[column] as never));
      }
    }
    old.run("INSERT INTO github_app (id, app_id, slug, private_key, installation_id, installation_owner, created_at, updated_at) VALUES (1, ?, ?, ?, 7, 'octo', 1, 1)", [
      app.app_id as string,
      app.slug as string,
      app.private_key as string,
    ]);
    const sealed = app.private_key as string;
    old.close();
    return { dir, path: join(dir, "old.sqlite"), token: host.token, runner: runner!, sealed, github: before.github, clock: before.clock };
  }

  test("upgrading from 0.6.1: the App with its sealed key, the installation, the repository, the host and its runner are kept; the repository is one served repository; nothing is written to GitHub; the 0.4.0-protocol worker goes on", async () => {
    const old = await from061();
    const writesBefore = old.github.log.length;
    const db = openDatabase(old.path);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(db.query("SELECT id, app_id, slug, private_key FROM github_apps").all()).toEqual([{ id: "app_1", app_id: "42", slug: "running-man-test", private_key: old.sealed }]);
    expect(db.query("SELECT COUNT(*) AS n FROM github_app").get()).toEqual({ n: 0 });
    expect(db.query("SELECT id, app_ref FROM github_installations").all()).toEqual([{ id: 7, app_ref: "app_1" }]);
    expect(db.query("SELECT kind, account_login, installation_id, min_idle, max_runners FROM targets").all()).toEqual([{ kind: "repository", account_login: "octo", installation_id: 7, min_idle: 1, max_runners: null }]);
    expect(db.query("SELECT repo_id, repo_full_name FROM target_repositories").all()).toEqual([{ repo_id: 1, repo_full_name: "octo/private-repo" }]);
    expect(db.query("SELECT target_id FROM runners WHERE id = ?").get(old.runner.id)).toEqual({ target_id: "tgt_1" });
    // Opening it asked GitHub nothing.
    expect(old.github.log.length).toBe(writesBefore);

    const h = createHarness({ db, github: old.github, clock: old.clock, connected: false });
    expect(h.credentials.status()).toEqual({ created: true, installed: true, owner: "octo" });
    await h.reconciler.tick();
    // The host needs no new pairing: the token it had still polls, and its runner is still its runner.
    const command = await pollMac(h, old.token, 1, [old.runner.id]);
    expect(command.command).not.toBe("start");
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts).toHaveLength(1);
    expect(shown.repo).toMatchObject({ id: 1, fullName: "octo/private-repo" });
    expect(shown.targets.map((target) => [target.account, target.kind, target.primary, target.state, target.repositories.map((repo) => repo.fullName)])).toEqual([
      ["octo", "repository", true, "serving", ["octo/private-repo"]],
    ]);
    expect(shown.runners.map((runner) => [runner.id, runner.state, runner.target?.repository])).toEqual([[old.runner.id, "waiting", "octo/private-repo"]]);
    // It takes its job and is replaced, as before the upgrade.
    const writes = h.github.log.filter((call) => /Group|setVariable|deleteVariable/.test(call.method));
    expect(writes).toEqual([]);
  });

  test("upgrading with an App that cannot see the connected repository: said plainly on the target and the host, not as 'waiting for GitHub'; asked again with a growing delay, and logged on change and then slowly", async () => {
    const old = await from061();
    const db = openDatabase(old.path);
    const github = old.github;
    // The App was replaced by one that does not see the repository: GitHub answers "Not Found" for it.
    github.repos = [];
    const notFound = Object.assign(new Error("Not Found"), { status: 404 });
    const list = github.listRunners.bind(github);
    let listings = 0;
    github.listRunners = async (where) => {
      listings++;
      if (where === "octo/private-repo") throw notFound;
      return list(where);
    };
    const h = createHarness({ db, github, clock: old.clock, connected: false });
    // An hour, a tick every five seconds, the host polling throughout.
    for (let elapsed = 0; elapsed < 60 * MIN; elapsed += 5_000) {
      h.clock.advance(5_000);
      if (elapsed % 30_000 === 0) await pollMac(h, old.token, 1, [old.runner.id]);
      await h.reconciler.tick();
    }
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    const target = shown.targets[0]!;
    expect(target).toMatchObject({ state: "repo_unavailable", attention: true, label: "App cannot see it" });
    expect(target.line).toBe("Its GitHub App cannot see this repository. Give the App access to it, or choose repositories it can reach.");
    // The host is not waiting for a GitHub that is in fact answering.
    expect(shown.hosts[0]!.reconcile.state).not.toBe("waiting_for_github");
    expect(JSON.stringify(shown.hosts[0])).not.toContain("waiting for GitHub to be reachable");
    expect(shown.github.accessOk).toBe(false);
    expect(shown.github.missing).toEqual(["Access to the repository for the GitHub App installation"]);
    // The host says the same, as the reason it starts nothing: the repository's access, not GitHub's reachability.
    const capacity = shown.hosts[0]!.offerings[0]!.capacity!;
    expect(capacity.status).toBe("needs_action");
    expect(capacity.sentence).toContain("The GitHub connection can no longer reach the repository");
    expect(capacity.sentence).toContain("Give the GitHub App access to the repository again");
    // 720 ticks: asked at most every five minutes once it kept failing, and warned about a handful of times.
    expect(listings).toBeLessThanOrEqual(60 * MIN / LIST_RETRY_MAX_MS + 12);
    const warned = h.logs.filter((line) => line.includes("runner_lookup_failed"));
    expect(warned.length).toBeGreaterThanOrEqual(1);
    expect(warned.length).toBeLessThanOrEqual(8);
    expect(warned[0]).toContain("inaccessible");
    // The repositories the App can reach are offered: choosing is possible in this state.
    github.repos = [{ id: 5, fullName: "octo/other-private", private: true }];
    const offered = await h.operator("GET", "/api/github/repos");
    expect(offered.status).toBe(200);
    expect(((await offered.json()) as Array<{ fullName: string }>).map((repo) => repo.fullName)).toEqual(["octo/other-private"]);
  });

  test("GitHub not answering at all is still told apart: the host waits for GitHub, and that too is asked with a growing delay", async () => {
    const h = createHarness();
    await selectRepo(h);
    const host = await pairHost(h, { handshake: false });
    h.github.failing.add("listRunners");
    let listings = 0;
    const list = h.github.listRunners.bind(h.github);
    h.github.listRunners = async (where) => {
      listings++;
      return list(where);
    };
    for (let elapsed = 0; elapsed < 30 * MIN; elapsed += 5_000) {
      h.clock.advance(5_000);
      if (elapsed % 30_000 === 0) await reconcileMac(h, host.token);
      await h.reconciler.tick();
    }
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts[0]!.reconcile.state).toBe("waiting_for_github");
    // Silence may end at any moment: it is asked about every thirty seconds at most, a refusal every five minutes.
    expect(listings).toBeLessThanOrEqual(30 * MIN / LIST_UNREACHABLE_MAX_MS + 12);
    expect(h.logs.filter((line) => line.includes("runner_lookup_failed")).length).toBeLessThanOrEqual(5);
  });

  test("with several targets, one whose repository its App cannot see holds up neither a host's reconciliation nor the runners of the others", async () => {
    const { h, hosts } = await served();
    const list = h.github.listRunners.bind(h.github);
    const notFound = Object.assign(new Error("Not Found"), { status: 404 });
    h.github.listRunners = async (where) => {
      if (typeof where !== "string" && where.kind === "repository" && where.repoFullName === "alice/dotfiles") throw notFound;
      return list(where);
    };
    h.github.reposOf.set(ALICE, []);
    await hosts.pass(3 * MIN);
    expect((await targetShown(h, "alice")).state).toBe("repo_unavailable");
    // A host that restarts reconciles and serves the others.
    const [a] = hosts.hosts();
    const mine = hosts.running.get(a!.hostId)!.map((runner) => runner.id);
    const reconciled = await reconcileMac(h, a!.token, { running: mine, maxRunners: 3 });
    expect(reconciled.state).not.toBe("waiting_for_github");
    // Its runners of the targets that answer are kept; what cannot be listed is not concluded about.
    expect(reconciled.decisions.filter((decision: { action: string }) => decision.action === "keep").length).toBeGreaterThanOrEqual(2);
    expect((await state(h)).hosts.find((host) => host.id === a!.hostId)!.reconcile.state).not.toBe("waiting_for_github");
    const job = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/api" });
    expect((await hosts.runJobs()).map((entry) => entry.jobId)).toEqual([job]);
    await hosts.finish(job);
    await hosts.pass(3 * MIN);
    expect((await targetShown(h, "acme")).state).toBe("serving");
    expect(standing(h).acme).toBe(2);
    expect(standing(h).octo).toBeGreaterThanOrEqual(2);
  });
});
