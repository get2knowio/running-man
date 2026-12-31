/**
 * A first target whose account is not its repository's owner (0.8.1), through the real routes.
 * SIMULATED against the fake GitHub: it shows what this server does with such a database, and nothing
 * about GitHub. The state itself was reported by an operator and has not been seen by us
 * (specs/010-several-repositories/evidence/owner-mismatch-0.8.1.md).
 */
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "../../src/db/schema";
import { accountTypeOf } from "../../src/db/installations";
import { createRepositoryTarget, getTarget, listServed, listTargets, organizationTarget, reachedThrough } from "../../src/db/targets";
import { throughText } from "../../shared/targets";
import type { Snapshot } from "../../shared/snapshot";
import { cloud, cloudHarness } from "../cloud-support";
import { mismatched, OLD_REPO, ORG, ORG_API, ORG_INSTALLATION, ORG_WEB, PERSON, shown } from "../mismatch-support";
import { bringUp, createHarness, evidencePath, pairHosts, pollMac, ready, selectRepo, setCapacity, type Harness } from "../support";
import { OTHER_ACCOUNT_REMEDY } from "../../src/core/snapshot";
import { WHAT_TO_DO } from "../../shared/reasons";
import { serve } from "../targets-support";

const LINE = `Reached through an App installed on ${ORG}, which cannot see it.`;
type Listed = { id: number; fullName: string; private: boolean; account: string; installationId: number; served?: boolean; primary?: boolean };
const listed = async (h: Harness): Promise<Listed[]> => h.json(h.operator("GET", "/api/github/repos"));
const rows = (h: Harness) => h.db.query<{ id: string; kind: string; account_login: string; account_type: string | null; removed_at: number | null }, []>("SELECT id, kind, account_login, account_type, removed_at FROM targets ORDER BY position").all();
const brief = (snapshot: Snapshot) => snapshot.targets.map((target) => [target.account, target.kind, target.primary, target.state, target.through?.account ?? null, target.repositories.map((repo) => repo.fullName)]);

/** Nothing is left over: every live repository belongs to a live target, every live target has one, and no runner is counted for a target that is gone. */
function expectNoOrphans(h: Harness) {
  expect(h.db.query("SELECT r.repo_id FROM target_repositories r JOIN targets t ON t.id = r.target_id WHERE r.removed_at IS NULL AND t.removed_at IS NOT NULL").all()).toEqual([]);
  expect(h.db.query("SELECT t.id FROM targets t WHERE t.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM target_repositories r WHERE r.target_id = t.id AND r.removed_at IS NULL)").all()).toEqual([]);
  expect(h.db.query("SELECT r.id FROM runners r JOIN targets t ON t.id = r.target_id WHERE t.removed_at IS NOT NULL AND r.ended_at IS NULL").all()).toEqual([]);
  expect(h.db.query("SELECT id FROM targets WHERE removed_at IS NULL AND remove_requested_at IS NOT NULL").all()).toEqual([]);
}

describe("a first target whose account is not its repository's owner", () => {
  test("there is no migration for it: migration 9 wrote the installation's account, the row stays as written, and it is read as the repository owner's", async () => {
    const h = mismatched();
    // 0.8.1 added none; the tenth (0.9.0, 012) and the eleventh (009 increment B) add tables of their own and touch no
    // row here; the twelfth (011) adds `mode` to the row, as "registration", and nothing that is read below.
    expect(SCHEMA_VERSION).toBe(12);
    expect(h.db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    // As released: the account of the installation, beside a repository of somebody else.
    expect(rows(h)).toEqual([{ id: "tgt_1", kind: "repository", account_login: ORG, account_type: "Organization", removed_at: null }]);
    expect(h.db.query("SELECT repo_full_name FROM target_repositories").all()).toEqual([{ repo_full_name: OLD_REPO.fullName }]);
    const target = getTarget(h.db, "tgt_1")!;
    expect(target).toMatchObject({ account: PERSON, installedOn: ORG, accountType: null, installationId: ORG_INSTALLATION });
    expect(reachedThrough(target)).toBe(ORG);
    // Reading it wrote nothing.
    await h.reconciler.tick();
    await shown(h);
    expect(rows(h)).toEqual([{ id: "tgt_1", kind: "repository", account_login: ORG, account_type: "Organization", removed_at: null }]);
  });

  test("the dashboard's state lists it under its owner, says in one line which account the App is on, and keeps the state it had", async () => {
    const h = mismatched();
    await h.reconciler.tick();
    const snapshot = await shown(h);
    expect(snapshot.targets).toHaveLength(1);
    expect(snapshot.targets[0]).toMatchObject({
      id: "tgt_1",
      kind: "repository",
      account: PERSON,
      accountType: null,
      through: { account: ORG, line: LINE },
      primary: true,
      repositories: [{ id: OLD_REPO.id, fullName: OLD_REPO.fullName, primary: true }],
      state: "repo_unavailable",
      label: "App cannot see it",
      attention: true,
    });
    expect(snapshot.repo).toEqual(OLD_REPO);
    // The connection is the organization's, and is said to be: that is where the App is installed.
    expect(snapshot.github).toMatchObject({ connected: true, owner: ORG, accessOk: false });
    // The figures of GitHub's billing are asked for the repository's owner, whose kind the installation does not tell.
    expect((await cloud(h)).githubUsage).toMatchObject({ account: PERSON, accountType: null });
  });

  test("the list the dialog and Settings choose from holds what the App can reach, each under its owner; the repository out of reach is not offered and cannot be chosen", async () => {
    const h = mismatched();
    expect(await listed(h)).toEqual([
      { ...ORG_API, private: true, installationId: ORG_INSTALLATION, account: ORG },
      { ...ORG_WEB, private: true, installationId: ORG_INSTALLATION, account: ORG },
    ]);
    // GitHub is asked, and does not know it through this installation.
    const refused = await h.operator("PUT", "/api/github/repo", { repoId: OLD_REPO.id });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: "runner_access_missing", message: "The GitHub connection cannot access that repository." });
    // An account written down under a stale name does not decide where a repository is listed: its full name does.
    h.db.run("UPDATE github_installations SET account_login = 'acme-old' WHERE id = ?", [ORG_INSTALLATION]);
    h.core.cloud.installations = { ...h.core.cloud.installations!, list: h.core.cloud.installations!.list.map((entry) => ({ ...entry, account: "acme-old" })), at: h.clock.now() };
    expect((await listed(h)).map((repo) => repo.account)).toEqual([ORG, ORG]);
  });

  test("a runner of it is shown as serving that repository of its owner, and the redacted records name neither account", async () => {
    const h = mismatched();
    const [host] = await pairHosts(h, ["linux-arm64"]);
    h.db.run(
      `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method, image_ref, state, launch_id, launch_issued_at, launch_expires_at,
         created_at, created_by, updated_at, ended_at, container_removed, registration_retired, target_id, offering)
       VALUES ('rnr_old', 'rm-old', ?, ?, ?, '[]', 'linux', 'arm64', 'docker-container', 'ghcr.io/actions/actions-runner:latest', 'finished', 'l', 1, 2, 1, 'pool', 3, 3, 1, 1, 'tgt_1', 'linux/arm64/docker-container')`,
      [host!.hostId, OLD_REPO.id, OLD_REPO.fullName]
    );
    const record = await h.json(h.operator("GET", "/api/runners/rnr_old"));
    expect(record.runner.target).toEqual({ id: "tgt_1", account: PERSON, kind: "repository", repository: OLD_REPO.fullName });
    for (const path of [evidencePath(h, host!.hostId), "/api/runners/rnr_old/evidence", "/api/cloud/evidence"]) {
      const response = await h.operator("GET", path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(new RegExp(`\\b(${ORG}|${PERSON})\\b`));
    }
    expect(await (await h.operator("GET", evidencePath(h, host!.hostId))).text()).toContain("target-1");
  });

  test("refusals on the way say what to do: the repository the cloud switch is kept in is not removed before another is chosen", async () => {
    const h = mismatched();
    const refused = await serve(h, [], [OLD_REPO.id]);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "primary_repository",
      message: "The cloud switch is kept in this repository, and the budgets and the heartbeat still act on it alone. Stop serving it last, or keep the cloud switch in another repository first (Settings).",
    });
    expect(rows(h)).toHaveLength(1);
  });
});

describe("the cloud switch while the primary repository is out of its App's reach", () => {
  test("GitHub's \"not found\" for the variable is not taken for a variable that is not set: nothing was read, and the panel says the repository cannot be reached", async () => {
    const h = mismatched();
    await h.reconciler.tick();
    // What GitHub answers there for any variable: not found. Nothing is held under that name, set or not.
    expect(h.github.variables.size).toBe(0);
    expect(h.github.log.map((entry) => entry.method)).toContain("getVariable");
    const view = await cloud(h);
    expect(view.state).toMatchObject({ kind: "unknown", reason: "repository_gone", lastKnown: null, stale: true });
    expect(h.db.query("SELECT good_at, good_present, reading_ok, reading_error FROM cloud_settings").get()).toEqual({ good_at: null, good_present: null, reading_ok: 0, reading_error: "repository_gone" });
    // No change of the switch is recorded for a reading that was none.
    expect(h.db.query("SELECT type FROM cloud_events WHERE type IN ('state_changed', 'changed_outside', 'first_reading')").all()).toEqual([]);
  });

  test("a good reading 0.8.0 took there as \"not set\" grows old and is not renewed", async () => {
    const h = mismatched();
    h.db.run("UPDATE cloud_settings SET reading_access = 'write', reading_at = ?, reading_ok = 1, good_at = ?, good_present = 0", [h.clock.now(), h.clock.now()]);
    for (let minute = 0; minute < 7; minute++) {
      h.clock.advance(60_000);
      await h.reconciler.tick();
    }
    expect((await cloud(h)).state).toMatchObject({ kind: "unknown", reason: "repository_gone", lastKnown: { kind: "own" } });
  });

  // 0.8.2. Before it, that earlier reading stayed the main line ("New jobs: Own runners · last reading · the latest attempt failed")
  // until it was five minutes old, as a reading does while GitHub merely fails to answer.
  test("after a restart, a reading taken a moment before as \"not set\" is not shown as where new jobs go: not known at once, the earlier reading as the earlier one", async () => {
    const h = mismatched();
    h.db.run("UPDATE cloud_settings SET reading_access = 'write', reading_at = ?, reading_ok = 1, good_at = ?, good_present = 0, state_since = ?", [h.clock.now(), h.clock.now(), h.clock.now()]);
    // Before anything was asked, the stored reading is all there is.
    expect((await cloud(h)).state).toMatchObject({ kind: "own", stale: false });
    // The first pass after the start: the variable is asked for, and the repository is found out of reach.
    await h.reconciler.tick();
    const shown = (await cloud(h)).state;
    expect(shown).toMatchObject({ kind: "unknown", reason: "repository_gone", stale: true, lastKnown: { kind: "own" } });
    expect(shown.readingAt).toBe(h.clock.now());
    // No minute has passed: it did not take the reading growing old, nor the variable being asked for again.
    expect(h.github.count("getVariable")).toBe(0);
    expect(h.clock.now() - (h.db.query("SELECT good_at FROM cloud_settings").get() as { good_at: number }).good_at).toBe(0);
  });

  test("what the pool already found out about the repository is not waited for: not known before the variable is asked for again", async () => {
    const h = mismatched();
    h.db.run("UPDATE cloud_settings SET reading_access = 'write', reading_at = ?, reading_ok = 1, good_at = ?, good_present = 0", [h.clock.now(), h.clock.now()]);
    const before = h.github.count("getVariable");
    await h.core.access.askAgain();
    expect(h.core.access.refusal()).toBe("repo_unavailable");
    expect(h.github.count("getVariable")).toBe(before);
    expect((await cloud(h)).state).toMatchObject({ kind: "unknown", reason: "repository_gone", lastKnown: { kind: "own" } });
  });

  test("a repository the App does see, whose variable is not set, is read as before: own runners, the variable not set", async () => {
    const h = await cloudHarness();
    h.clock.advance(61_000);
    await h.reconciler.tick();
    expect((await cloud(h)).state).toMatchObject({ kind: "own", current: { kind: "own", explicit: false }, stale: false });
    expect(h.db.query("SELECT good_present, reading_ok, reading_error FROM cloud_settings").get()).toEqual({ good_present: 0, reading_ok: 1, reading_error: null });
  });

  test("with no answer yet about the repository, it is asked about once before \"not set\" is believed", async () => {
    const h = mismatched();
    // The first thing asked after a start is the variable: no tick has looked at the repository.
    expect(h.core.access.current().accessOk).toBeNull();
    expect((await h.operator("POST", "/api/cloud/refresh", {})).status).toBe(200);
    expect((await cloud(h)).state).toMatchObject({ kind: "unknown", reason: "repository_gone" });
  });
});

describe("the way out of it, step by step", () => {
  /** A host paired and started while nothing could be served: held, with nothing running. */
  async function stranded(options: { orgRunners?: boolean } = {}) {
    const h = mismatched(options);
    await h.reconciler.tick();
    const [host] = await pairHosts(h, ["linux-arm64"]);
    await pollMac(h, host!.token, 1);
    expect((await setCapacity(h, { enabled: true, target: 1 }, host!.hostId)).status).toBe(200);
    await h.reconciler.tick();
    expect((await pollMac(h, host!.token, 1)).command).toBe("none");
    const budget = await h.operator("PUT", "/api/cloud/budget", { totalMicros: 5_000_000 });
    expect(budget.status).toBe(200);
    return { h, host: host! };
  }

  test.each([
    ["the organization's App may create a runner group: its repository is served from the group", true, "organization"],
    ["the organization's App lacks the runner-group permission: its repository is served at repository level", false, "repository"],
  ] as const)("%s", async (_name, orgRunners, kind) => {
    const { h, host } = await stranded({ orgRunners });
    expect((await shown(h)).hosts[0]!.offerings[0]!.capacity).toMatchObject({ status: "needs_action", actual: { starting: 0, idle: 0, busy: 0 } });

    // 1. "Add repositories", while the primary one is out of reach and owned by another account.
    const added = await serve(h, [{ installationId: ORG_INSTALLATION, repoId: ORG_API.id }]);
    expect(added.status).toBe(200);
    const result = (await added.json()) as { added: Array<Record<string, unknown> & { targetId: string }> };
    expect(result.added).toEqual([{ repoId: ORG_API.id, fullName: ORG_API.fullName, targetId: expect.any(String), kind, fallback: orgRunners ? null : "permission_missing" }]);
    const fresh = result.added[0]!.targetId;
    await h.reconciler.tick();
    // The stale target, whose written account is the organization's, was not taken for the organization's own.
    expect(rows(h)).toEqual([
      { id: "tgt_1", kind: "repository", account_login: ORG, account_type: "Organization", removed_at: null },
      { id: fresh, kind, account_login: ORG, account_type: "Organization", removed_at: null },
    ]);
    expect(organizationTarget(h.db, ORG.toUpperCase())?.id ?? null).toBe(orgRunners ? fresh : null);
    expect(h.github.groups.size).toBe(orgRunners ? 1 : 0);
    expect(brief(await shown(h))).toEqual([
      [PERSON, "repository", true, "repo_unavailable", ORG, [OLD_REPO.fullName]],
      [ORG, kind, false, "serving", null, [ORG_API.fullName]],
    ]);

    // 2. Settings: the newly served repository becomes the primary one. Nothing is drained for it.
    // The variable of the repository being left cannot be read, and is not said to be unset: leaving it is the operator's to confirm.
    const asked = await h.operator("PUT", "/api/github/repo", { repoId: ORG_API.id });
    expect(asked.status).toBe(409);
    expect(await asked.json()).toEqual({ error: "cloud_state_unknown", message: `What the switch variable holds in ${OLD_REPO.fullName} cannot be read just now. Confirm to leave it as it is.`, lastKnown: null });
    expect((await shown(h)).repo).toEqual(OLD_REPO);
    const chosen = await h.operator("PUT", "/api/github/repo", { repoId: ORG_API.id, leaveVariable: true });
    expect(chosen.status).toBe(200);
    expect(((await chosen.json()) as Snapshot).repo).toEqual(ORG_API);
    await h.reconciler.tick();
    expect(brief(await shown(h))).toEqual([
      [PERSON, "repository", false, "repo_unavailable", ORG, [OLD_REPO.fullName]],
      [ORG, kind, true, "serving", null, [ORG_API.fullName]],
    ]);
    // The dialog unticks it from what is served: GitHub's list does not hold it.
    expect((await listed(h)).map((repo) => [repo.fullName, repo.served ?? false, repo.primary ?? false])).toEqual([[ORG_API.fullName, true, true], [ORG_WEB.fullName, false, false]]);

    // 3. "Add repositories" again: stop serving the old one.
    const stopped = await serve(h, [], [OLD_REPO.id]);
    expect(stopped.status).toBe(200);
    expect(((await stopped.json()) as { removed: number[] }).removed).toEqual([OLD_REPO.id]);
    await h.reconciler.tick();

    // One coherent target, and nothing left of the other but its history.
    const after = await shown(h);
    expect(brief(after)).toEqual([[ORG, kind, true, "serving", null, [ORG_API.fullName]]]);
    expect(listTargets(h.db).map((target) => [target.id, target.account, target.installedOn, target.accountType])).toEqual([[fresh, ORG, ORG, "Organization"]]);
    expect(listServed(h.db).map((repo) => [repo.targetId, repo.fullName])).toEqual([[fresh, ORG_API.fullName]]);
    expect(getTarget(h.db, "tgt_1")).toMatchObject({ account: PERSON, removedAt: expect.any(Number) });
    expectNoOrphans(h);
    expect(h.db.query("SELECT repo_id, repo_full_name, primary_installation_id FROM settings").get()).toEqual({ repo_id: ORG_API.id, repo_full_name: ORG_API.fullName, primary_installation_id: ORG_INSTALLATION });
    expect((await listed(h)).map((repo) => repo.fullName)).toEqual([ORG_API.fullName, ORG_WEB.fullName]);

    // The host starts by itself: nobody retried, drained or paired anything.
    const up = await bringUp(h, host.token, 1);
    expect(up).toHaveLength(1);
    if (orgRunners) expect(h.github.orgJitCalls.map((call) => [call.org, call.groupId])).toEqual([[ORG, [...h.github.groups.keys()][0]!]]);
    else expect(h.github.jitCalls.map((call) => call.repoFullName)).toEqual([ORG_API.fullName]);
    const running = await shown(h);
    expect(running.hosts[0]!.offerings[0]!.capacity).toMatchObject({ status: "idle", sentence: "Idle — 1 ready.", actual: { idle: 1 } });
    expect(running.runners.map((runner) => runner.target?.account)).toEqual([ORG]);
    expect(running.github).toMatchObject({ owner: ORG, accessOk: true, missing: [] });

    // The cloud switch and the budgets follow the primary repository; the heartbeat is a setting of each repository and is off until set.
    const view = await cloud(h);
    expect(view.repository).toBe(ORG_API.fullName);
    expect(view.budget.totalMicros).toBe(5_000_000);
    expect(view.githubUsage).toMatchObject({ account: ORG, accountType: "Organization" });
    expect(running.heartbeat).toMatchObject({ setting: null, status: "off" });
  });

  test("a host held there is not told to give the App access, which cannot be done: it is told the way out, in words that name no account", async () => {
    const { h } = await stranded();
    const capacity = (await shown(h)).hosts[0]!.offerings[0]!.capacity!;
    expect(capacity.hold).toMatchObject({ kind: "permission", code: "repo_unavailable", action: OTHER_ACCOUNT_REMEDY });
    expect(capacity.hold!.reason).toContain(OTHER_ACCOUNT_REMEDY);
    expect(capacity.hold!.reason).not.toContain("Give the GitHub App access");
    expect(OTHER_ACCOUNT_REMEDY).not.toMatch(new RegExp(`\\b(${ORG}|${PERSON})\\b`));
  });

  test("a repository of the App's own account that left its reach keeps the advice it had: access can be given again", async () => {
    const { h, hostId } = await ready();
    expect((await setCapacity(h, { enabled: true, target: 1 }, hostId)).status).toBe(200);
    h.github.repos = [];
    h.clock.advance(61_000);
    await h.reconciler.tick();
    const capacity = (await shown(h)).hosts[0]!.offerings[0]!.capacity!;
    expect(capacity.hold).toMatchObject({ code: "repo_unavailable", action: WHAT_TO_DO.repo_unavailable });
    expect(capacity.hold!.reason).toContain("Give the GitHub App access to the repository again");
  });

  test("a heartbeat that was set for the repository left behind does not go on in the new one: it is off there until it is set", async () => {
    const { h } = await stranded();
    const set = await h.operator("PUT", "/api/heartbeat", { enabled: true, workflow: "runner-heartbeat.yml", ref: "main" });
    expect(set.status).toBe(200);
    expect((await shown(h)).heartbeat.setting).toMatchObject({ enabled: true, workflow: "runner-heartbeat.yml" });
    expect((await serve(h, [{ installationId: ORG_INSTALLATION, repoId: ORG_API.id }])).status).toBe(200);
    expect((await h.operator("PUT", "/api/github/repo", { repoId: ORG_API.id, leaveVariable: true })).status).toBe(200);
    for (let step = 0; step < 30; step++) {
      h.clock.advance(60_000);
      await h.reconciler.tick();
    }
    expect((await shown(h)).heartbeat).toMatchObject({ setting: null, status: "off" });
    expect(h.github.dispatches).toEqual([]);
  });

  test("the other way, as 0.6.x had it: with nothing else served and the hosts drained, choosing a repository in Settings replaces the target", async () => {
    const h = mismatched();
    const chosen = await h.operator("PUT", "/api/github/repo", { repoId: ORG_WEB.id });
    expect(chosen.status).toBe(200);
    expect(brief(await shown(h))).toEqual([[ORG, "repository", true, "serving", null, [ORG_WEB.fullName]]]);
    expect(rows(h).map((row) => [row.kind, row.account_login, row.removed_at !== null])).toEqual([
      ["repository", ORG, true],
      ["repository", ORG, false],
    ]);
    expectNoOrphans(h);
  });
});

describe("no target is recorded with an account that is not its repository's owner", () => {
  test("a repository's own target takes its account from the repository's full name, whatever account the installation is on", () => {
    const h = mismatched();
    const through = { appRef: "app_1", installationId: ORG_INSTALLATION, account: ORG, accountType: "Organization" as const };
    const other = createRepositoryTarget(h.db, through, { id: 90, fullName: `${PERSON}/tools` }, "alice", 5);
    expect(h.db.query("SELECT account_login, account_type FROM targets WHERE id = ?").get(other.id)).toEqual({ account_login: PERSON, account_type: null });
    expect(other).toMatchObject({ account: PERSON, accountType: null });
    // The same account in another case is the same account: its kind is the installation's.
    const same = createRepositoryTarget(h.db, { ...through, account: "ACME" }, { id: 91, fullName: `${ORG}/api` }, "alice", 6);
    expect(h.db.query("SELECT account_login, account_type FROM targets WHERE id = ?").get(same.id)).toEqual({ account_login: ORG, account_type: "Organization" });
    expect(reachedThrough(same)).toBeNull();
  });

  test("connecting the first repository, and choosing another, records the repository's owner even while the installation is written down under another name", async () => {
    // The account was renamed at GitHub; what is written down about the installation is the old name until GitHub is asked again.
    const h = createHarness();
    h.github.repos = [{ id: 1, fullName: "octo-labs/private-repo", private: true }, { id: 3, fullName: "octo-labs/other", private: true }];
    await selectRepo(h);
    expect(h.db.query("SELECT account_login FROM github_installations WHERE id = 7").get()).toEqual({ account_login: "octo" });
    expect(rows(h).map((row) => [row.kind, row.account_login, row.account_type])).toEqual([["repository", "octo-labs", null]]);
    await selectRepo(h, 3);
    expect(rows(h).filter((row) => row.removed_at === null).map((row) => row.account_login)).toEqual(["octo-labs"]);
    expect((await shown(h)).targets.map((target) => [target.account, target.through])).toEqual([["octo-labs", { account: "octo", line: throughText("octo", "serving") }]]);
    // Once GitHub has said what the account is called now, nothing is left to say.
    h.github.installations[0]!.account = "octo-labs";
    expect((await h.operator("GET", "/api/github/installations")).status).toBe(200);
    expect((await shown(h)).targets.map((target) => [target.account, target.through, target.accountType])).toEqual([["octo-labs", null, "Organization"]]);
  });

  test("adding repositories records each one's owner, at repository level and as a fallback alike", async () => {
    const h = mismatched({ orgRunners: false });
    expect((await serve(h, [{ installationId: ORG_INSTALLATION, repoId: ORG_API.id }, { installationId: ORG_INSTALLATION, repoId: ORG_WEB.id }])).status).toBe(200);
    for (const target of listTargets(h.db)) {
      const [repo] = h.db.query<{ repo_full_name: string }, [string]>("SELECT repo_full_name FROM target_repositories WHERE target_id = ?").all(target.id);
      expect(target.account).toBe(repo!.repo_full_name.split("/")[0]!);
    }
    // A second request finds the organization already served one by one, by the owner of what is served: not by the stale target's written account.
    expect(listTargets(h.db).map((target) => [target.account, target.fallbackReason])).toEqual([
      [PERSON, null],
      [ORG, "permission_missing"],
      [ORG, "permission_missing"],
    ]);
  });

  test("the kind of an account is told by an installation only for the account it is on", () => {
    const h = mismatched();
    expect(accountTypeOf(h.db, ORG_INSTALLATION, ORG)).toBe("Organization");
    expect(accountTypeOf(h.db, ORG_INSTALLATION, "Acme")).toBe("Organization");
    expect(accountTypeOf(h.db, ORG_INSTALLATION, PERSON)).toBeNull();
    expect(accountTypeOf(h.db, 999, ORG)).toBeNull();
  });
});

describe("lookups and constraints keyed on the account", () => {
  test("the organization's one target is unique whatever the case, and the stale repository target with the same written account is neither found as it nor in its way", async () => {
    const h = mismatched();
    expect(organizationTarget(h.db, ORG)).toBeNull();
    expect((await serve(h, [{ installationId: ORG_INSTALLATION, repoId: ORG_API.id }])).status).toBe(200);
    const organization = organizationTarget(h.db, "ACME")!;
    expect(organization).toMatchObject({ kind: "organization", account: ORG });
    expect(organization.id).not.toBe("tgt_1");
    // A second repository of the organization joins the same group: no second target, and none at repository level.
    expect((await serve(h, [{ installationId: ORG_INSTALLATION, repoId: ORG_WEB.id }])).status).toBe(200);
    expect(listTargets(h.db).map((target) => [target.kind, target.account])).toEqual([["repository", PERSON], ["organization", ORG]]);
    expect(h.github.groups.get(organization.runnerGroupId!)!.repositoryIds).toEqual([ORG_API.id, ORG_WEB.id]);
    // The index is on organization targets alone, without regard to case.
    expect(() => h.db.run("INSERT INTO targets (id, kind, app_ref, installation_id, account_login, position, created_at, created_by) VALUES ('tgt_x', 'organization', 'app_1', 7, 'ACME', 9, 1, 'test')")).toThrow();
    h.db.run("INSERT INTO targets (id, kind, app_ref, installation_id, account_login, position, created_at, created_by) VALUES ('tgt_y', 'repository', 'app_1', 7, 'ACME', 9, 1, 'test')");
  });
});
