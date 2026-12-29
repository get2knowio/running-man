/**
 * What the move into a runner group must not leave behind (0.8.2, after the independent review): a row that
 * reads "Removing" for good, a primary repository with no target, a group at GitHub with no record of it.
 * SIMULATED against stand-in workers, a fake GitHub and a manual clock; nothing here says what GitHub does.
 */
import { describe, expect, test } from "bun:test";
import { add, move, OCTO, organization, primaryBesideGroup, registered, rowOf, rows, SECOND, shown, THIRD } from "../group-move-support";
import { fleet, JOB_LABELS, serve } from "../targets-support";

const MIN = 60_000;

/** The primary repository and a second one, each on its own for want of the permission, with runners on one host; then the permission is granted. */
async function fallen() {
  const h = await organization();
  const hosts = fleet(h, 2);
  await hosts.pair(["linux-arm64"], 2);
  expect((await add(h, SECOND.id)).status).toBe(200);
  await hosts.pass(3 * MIN);
  h.github.grantOrgRunners(OCTO);
  return { h, hosts };
}

/** The primary repository and a second one in the organization's group from the start, with runners on one host. */
async function grouped() {
  const h = await organization({ granted: true });
  const hosts = fleet(h, 2);
  await hosts.pair(["linux-arm64"], 2);
  expect((await add(h, SECOND.id)).status).toBe(200);
  await hosts.pass(4 * MIN);
  return { h, hosts };
}

const GROUP = { kind: "organization" as const, repositories: [1, SECOND.id], fallback: null, leaving: false };

describe("a row that moved does not read \"Removing\" for good", () => {
  test("its busy runner ends while GitHub does not answer for the registration: asked again by the row itself, and the row goes", async () => {
    const { h, hosts } = await fallen();
    const jobId = h.github.queueJob(JOB_LABELS, { repoFullName: "octo/private-repo" });
    await hosts.runJobs();
    await hosts.pass(MIN);
    expect((await move(h, rowOf(h, SECOND.id))).status).toBe(200);
    await hosts.pass(2 * MIN);
    for (const method of ["deleteRunner", "getRunner", "listRunners"] as const) h.github.failing.add(method);
    await hosts.finish(jobId);
    await hosts.pass(MIN);
    // The runner has ended, and its registration is not recorded as removed: the row waits.
    expect(rows(h)).toEqual([GROUP, { kind: "repository", repositories: [], fallback: null, leaving: true }]);
    h.github.failing.clear();
    await hosts.pass(2 * MIN);
    expect(rows(h)).toEqual([GROUP]);
    expect(h.db.query("SELECT COUNT(*) AS n FROM runners WHERE registration_retired IS NOT 1 AND ended_at IS NOT NULL").get()).toEqual({ n: 0 });
  });

  test("a runner that ended long ago, whose registration was never recorded as removed, does not keep the row: GitHub lists none of it", async () => {
    const { h, hosts } = await fallen();
    const first = rowOf(h, 1);
    const old = h.db.query<{ id: string }, [string]>("SELECT id FROM runners WHERE target_id = ? AND ended_at IS NULL LIMIT 1").get(first)!;
    // As a release before registrations were tracked left it: ended, and nothing said about its registration.
    const [host] = hosts.hosts();
    const mine = hosts.running.get(host!.hostId)!;
    mine.splice(mine.findIndex((runner) => runner.id === old.id), 1);
    h.db.run("UPDATE runners SET state = 'finished', ended_at = ?, registration_retired = NULL, container_removed = 1 WHERE id = ?", [h.clock.now() - 90 * 24 * 60 * MIN, old.id]);
    for (const [id, runner] of h.github.runners) if (runner.name === h.db.query<{ name: string }, [string]>("SELECT name FROM runners WHERE id = ?").get(old.id)!.name) h.github.runners.delete(id);
    expect((await move(h, first)).status).toBe(200);
    const lists = () => h.github.log.filter((entry) => entry.method === "listRunners").length;
    await hosts.pass(4 * MIN);
    expect(rows(h)).toEqual([GROUP]);
    expect(h.db.query("SELECT registration_retired FROM runners WHERE id = ?").get(old.id)).toEqual({ registration_retired: 1 });
    // And nothing goes on being asked for it afterwards.
    const before = lists();
    await hosts.pass(2 * MIN);
    expect(lists() - before).toBeLessThanOrEqual((2 * MIN) / 10_000 * 2 + 2);
  });

  test("a place GitHub does not answer for is not asked about more than once a minute for the row", async () => {
    const { h, hosts } = await fallen();
    const first = rowOf(h, 1);
    expect((await move(h, first)).status).toBe(200);
    await hosts.pass(3 * MIN);
    expect(rows(h)).toEqual([GROUP]);
    // Put one ended runner of the row back as "not recorded as removed", and the row back as leaving, with GitHub refusing its removal.
    h.db.run("UPDATE targets SET removed_at = NULL WHERE id = ?", [first]);
    const ended = h.db.query<{ id: string; github_runner_id: number; name: string }, [string]>("SELECT id, github_runner_id, name FROM runners WHERE target_id = ? AND github_runner_id IS NOT NULL LIMIT 1").get(first)!;
    h.db.run("UPDATE runners SET registration_retired = 0 WHERE id = ?", [ended.id]);
    h.github.runners.set(ended.github_runner_id, { id: ended.github_runner_id, repoFullName: "octo/private-repo", name: ended.name, labels: [], status: "offline", busy: false });
    h.github.failing.add("deleteRunner");
    const deletes = () => h.github.log.filter((entry) => entry.method === "deleteRunner").length;
    const before = deletes();
    await hosts.pass(10 * MIN);
    expect(rows(h)).toHaveLength(2);
    expect(deletes() - before).toBeLessThanOrEqual(11);
    h.github.failing.clear();
    await hosts.pass(2 * MIN);
    expect(rows(h)).toEqual([GROUP]);
    expect(h.github.runners.has(ended.github_runner_id)).toBe(false);
  });
});

describe("the primary repository inside a group stops being one that may be served", () => {
  test("it becomes public: it leaves the group and is a row of its own that says so; nothing is registered for it; private again, it is served on its own and offered the group", async () => {
    const { h, hosts } = await grouped();
    const [group] = [...h.github.groups.values()];
    h.github.repos.find((repo) => repo.id === 1)!.private = false;
    await hosts.pass(6 * MIN);
    // The boundary: the group holds the other repository only, here and at GitHub.
    expect(group!.repositoryIds).toEqual([SECOND.id]);
    expect(rows(h)).toEqual([
      { kind: "organization", repositories: [SECOND.id], fallback: null, leaving: false },
      { kind: "repository", repositories: [1], fallback: null, leaving: false },
    ]);
    const [, own] = await shown(h);
    expect(own).toMatchObject({ kind: "repository", primary: true, state: "repo_not_private", attention: true, runners: { idle: 0, busy: 0 } });
    expect(registered(h)).toEqual([`org:${group!.id}`, `org:${group!.id}`]);
    expect(registered(h)).not.toContain("octo/private-repo");

    h.github.repos.find((repo) => repo.id === 1)!.private = true;
    await hosts.pass(6 * MIN);
    const [, again] = await shown(h);
    expect(again).toMatchObject({ kind: "repository", primary: true, state: "serving", groupMove: { state: "ready", repositories: ["octo/private-repo"] } });
    // Nothing joined the group by itself.
    expect(group!.repositoryIds).toEqual([SECOND.id]);
    expect((await move(h, again!.id)).status).toBe(200);
    await hosts.pass(4 * MIN);
    expect(rows(h)).toEqual([GROUP]);
    expect([...group!.repositoryIds].sort()).toEqual([1, SECOND.id]);
  });

  test("alone in its group, it leaves the App's reach and comes back: the group goes, the repository keeps a row, and its runners belong to that row", async () => {
    const { h, hosts } = await grouped();
    expect((await serve(h, [], [SECOND.id])).status).toBe(200);
    await hosts.pass(3 * MIN);
    const repo = h.github.repos.find((candidate) => candidate.id === 1)!;
    h.github.repos.splice(h.github.repos.indexOf(repo), 1);
    await hosts.pass(6 * MIN);
    expect(rows(h)).toEqual([{ kind: "repository", repositories: [1], fallback: null, leaving: false }]);
    expect(h.github.groups.size).toBe(0);
    expect(registered(h)).toEqual([]);
    expect((await shown(h))[0]).toMatchObject({ primary: true, state: "repo_unavailable" });

    h.github.repos.push(repo);
    await hosts.pass(12 * MIN);
    expect(registered(h)).toEqual(["octo/private-repo", "octo/private-repo"]);
    expect(h.db.query("SELECT COUNT(*) AS n FROM runners WHERE ended_at IS NULL AND target_id IS NOT ?").get(rowOf(h, 1))).toEqual({ n: 0 });
    expect((await shown(h))[0]).toMatchObject({ primary: true, state: "serving", runners: { idle: 2 } });
  });
});

describe("the organization's earlier group is still on its way out", () => {
  test("no second group is asked for: the move and an addition are refused before anything is written, and go through once the row has gone", async () => {
    const h = await organization();
    expect((await add(h, SECOND.id)).status).toBe(200);
    primaryBesideGroup(h, [THIRD]);
    h.github.grantOrgRunners(OCTO);
    await h.reconciler.tick();
    // The group's one repository is no longer served, and GitHub does not delete the group yet.
    h.github.failing.add("deleteRunnerGroup");
    expect((await serve(h, [], [THIRD.id])).status).toBe(200);
    await h.reconciler.tick();
    expect(rows(h).filter((row) => row.leaving)).toEqual([{ kind: "organization", repositories: [], fallback: null, leaving: true }]);
    for (const row of await shown(h)) expect(row.groupMove ?? null).toBeNull();

    const groups = () => JSON.stringify([...h.github.groups.values()].map((group) => [group.id, group.name, group.repositoryIds]));
    const before = [groups(), JSON.stringify(rows(h))];
    for (const refused of [await move(h, rowOf(h, 1)), await add(h, THIRD.id)]) {
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: "target_removing" });
    }
    expect([groups(), JSON.stringify(rows(h))]).toEqual(before);

    h.github.failing.clear();
    h.clock.advance(MIN);
    await h.reconciler.tick();
    expect(h.github.groups.size).toBe(0);
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    expect(h.github.groups.size).toBe(1);
  });
});
