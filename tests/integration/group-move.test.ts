/**
 * An organization's repositories served on their own become members of its ONE runner group, the primary
 * repository like any other (0.8.2). Through the real routes and the reconciler, against stand-in workers, a
 * fake GitHub and a manual clock. SIMULATED: nothing here says what GitHub does; every live check is
 * LIVE VALIDATION PENDING (specs/010-several-repositories/evidence/README.md).
 */
import { describe, expect, test } from "bun:test";
import type { SpendView } from "../../shared/cloud-view";
import { listTargetEvents, listTargets } from "../../src/db/targets";
import { add, move, OCTO, organization, primaryBesideGroup, registered, rowOf, rows, SECOND, shown, THIRD } from "../group-move-support";
import { ACME, ALICE, fleet, JOB_LABELS, serve, severalAccounts, standing } from "../targets-support";

const MIN = 60_000;

describe("the owner's sequence: the primary repository of an organization, a second one added before the permission was granted", () => {
  test("served alone, then a second without the permission, then the permission, then the move: one group, one runner per host for both, jobs of either taken, savings per repository", async () => {
    const h = await organization();
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64", "linux-arm64"], 2);
    await hosts.pass(2 * MIN);
    // Served alone: one repository-level row, as 0.6.x had it, and nothing is offered.
    expect(rows(h)).toEqual([{ kind: "repository", repositories: [1], fallback: null, leaving: false }]);
    expect((await shown(h))[0]!.groupMove).toBeNull();
    expect(registered(h)).toEqual(Array(4).fill("octo/private-repo"));

    // A second repository while the organization has not granted the permission: served on its own, with the reason.
    const added = await add(h, SECOND.id);
    expect(added.status).toBe(200);
    expect(((await added.json()) as { added: unknown[] }).added).toMatchObject([{ fullName: "octo/second", kind: "repository", fallback: "permission_missing" }]);
    expect(h.github.groups.size).toBe(0);
    await hosts.pass(3 * MIN);
    expect(rows(h)).toEqual([
      { kind: "repository", repositories: [1], fallback: null, leaving: false },
      { kind: "repository", repositories: [SECOND.id], fallback: "permission_missing", leaving: false },
    ]);
    // Each keeps its own standing runner on each host.
    expect(registered(h)).toEqual(["octo/private-repo", "octo/private-repo", "octo/second", "octo/second"]);
    for (const row of await shown(h)) expect(row.groupMove).toEqual({ state: "permission_missing", repositories: ["octo/private-repo", "octo/second"], group: null });

    // The permission is granted at GitHub. Nothing moves by itself; within ten minutes the rows offer it.
    h.github.grantOrgRunners(OCTO);
    await hosts.pass(10 * MIN);
    expect(h.github.groups.size).toBe(0);
    expect(rows(h).map((row) => row.kind)).toEqual(["repository", "repository"]);
    for (const row of await shown(h)) expect(row.groupMove?.state).toBe("ready");

    // The operator moves them, from the row of the second repository.
    const before = h.github.log.length;
    const moved = await move(h, rowOf(h, SECOND.id));
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as { moved: Array<{ fullName: string }> }).moved.map((entry) => entry.fullName)).toEqual(["octo/private-repo", "octo/second"]);
    // ONE group, created by Running Man, for exactly the two repositories, closed to public ones.
    expect(h.github.groups.size).toBe(1);
    const [group] = [...h.github.groups.values()];
    expect(group).toMatchObject({ org: "octo", visibility: "selected", allowsPublicRepositories: false, restrictedToWorkflows: false, repositoryIds: [1, SECOND.id] });
    expect(h.github.log.slice(before).filter((entry) => entry.method === "createRunnerGroup")).toHaveLength(1);
    const target = listTargets(h.db).find((candidate) => candidate.kind === "organization")!;
    expect(target).toMatchObject({ account: "octo", runnerGroupId: group!.id, groupWritten: [1, SECOND.id], min: 1, max: null, position: 1, fallbackReason: null });

    // The rows the repositories had are on their way out; the pool exchanges their idle runners for the group's.
    await hosts.pass(4 * MIN);
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
    expect(registered(h)).toEqual(Array(4).fill(`org:${group!.id}`));
    expect(standing(h)).toEqual({ octo: 4 });
    for (const host of hosts.hosts()) expect(standing(h, host.hostId)).toEqual({ octo: 2 });
    // The group was read before every registration into it.
    const log = h.github.log;
    const registrations = h.github.orgJitCalls.length;
    expect(registrations).toBeGreaterThanOrEqual(4);
    log.forEach((entry, index) => {
      if (entry.method !== "generateJitConfig" || index < before) return;
      const read = log.slice(0, index).findLast((earlier) => earlier.method === "getRunnerGroup");
      expect(read && entry.at - read.at).toBeLessThanOrEqual(10_000);
    });
    // The primary repository is still the primary one: the switch, the budgets and the heartbeat act on it.
    const state = await h.json(h.operator("GET", "/api/state"));
    expect(state.repo).toMatchObject({ id: 1, fullName: "octo/private-repo" });
    expect(state.targets).toMatchObject([{ kind: "organization", primary: true, groupMove: null, state: "serving", repositories: [{ id: 1, primary: true }, { id: SECOND.id, primary: false }] }]);

    // A job of either repository is taken by a runner of the organization's group.
    const jobs = [h.github.queueJob(JOB_LABELS, { repoFullName: "octo/private-repo" }), h.github.queueJob(JOB_LABELS, { repoFullName: "octo/second" }), h.github.queueJob(JOB_LABELS, { repoFullName: "octo/second" })];
    const unserved = h.github.queueJob(JOB_LABELS, { repoFullName: THIRD.fullName });
    await hosts.pass(2 * MIN);
    const assigned = await hosts.runJobs();
    expect(assigned.map((entry) => entry.repoFullName).sort()).toEqual(["octo/private-repo", "octo/second", "octo/second"]);
    for (const entry of assigned) expect(h.github.runners.get([...h.github.runners.values()].find((runner) => runner.name === entry.runnerName)!.id)!.org).toBe("octo");
    expect(h.github.workflowJobs.get(unserved)!.status).toBe("queued");
    await hosts.pass(4 * MIN);
    for (const id of jobs) await hosts.finish(id);
    await hosts.pass(12 * MIN);
    // Savings are attributed to the repository of each job.
    const spend = (await h.json(h.operator("GET", "/api/cloud/spend"))) as SpendView;
    expect(spend.ownRunners.all!.repositories.map((entry) => [entry.repository, entry.primary, entry.served, entry.jobs])).toEqual([
      ["octo/private-repo", true, true, 1],
      ["octo/second", false, true, 2],
    ]);
    expect(spend.ownRunners.all!.total.jobs).toBe(3);
    // The headline is that total (014 increment B), and by host counts both repositories.
    expect(spend.ownRunners.jobs).toBe(3);
    expect(spend.ownRunners.byHost.reduce((sum, line) => sum + line.jobs, 0)).toBe(3);
    // No host ever held more than it may, and the pool is full again.
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);
    expect(standing(h)).toEqual({ octo: 4 });
  });

  test("what the rows had is kept: events of each, what was observed of the second repository, and nothing is left behind", async () => {
    const h = await organization();
    await add(h, SECOND.id);
    const [first, second] = [rowOf(h, 1), rowOf(h, SECOND.id)];
    h.db.run("UPDATE target_repositories SET observer_complete_since = 111, observer_swept_to = 222 WHERE repo_id = ?", [SECOND.id]);
    h.github.grantOrgRunners(OCTO);
    // GitHub lists no runs just now, so nothing new is observed while the rows move: what is there afterwards was carried over.
    h.github.failing.add("listRuns");
    expect((await move(h, first)).status).toBe(200);
    const group = rowOf(h, 1);
    expect(rowOf(h, SECOND.id)).toBe(group);
    expect(h.db.query("SELECT observer_complete_since, observer_swept_to FROM target_repositories WHERE repo_id = ? AND removed_at IS NULL").get(SECOND.id)).toEqual({ observer_complete_since: 111, observer_swept_to: 222 });
    expect(listTargetEvents(h.db, first).map((event) => event.type)).toEqual(["moved_to_group", "repository_removed", "repository_added", "created"]);
    expect(listTargetEvents(h.db, second).map((event) => event.type)).toEqual(["moved_to_group", "repository_removed", "repository_added", "created"]);
    expect(listTargetEvents(h.db, group).map((event) => event.type).sort()).toEqual(["created", "limits_merged", "repository_added", "repository_added", "repository_moved_in", "repository_moved_in"]);
    // With no runner of theirs left, the two rows go at the next pass; the group is the one target.
    h.github.failing.delete("listRuns");
    await h.reconciler.tick();
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
    expect(h.db.query("SELECT COUNT(*) AS n FROM targets WHERE removed_at IS NULL").get()).toEqual({ n: 1 });
    expect(h.db.query("SELECT COUNT(*) AS n FROM target_repositories WHERE removed_at IS NULL").get()).toEqual({ n: 2 });
    // Asking again changes nothing, here or at GitHub.
    const writes = h.github.writes().length;
    for (const id of [first, second, group]) {
      const again = await move(h, id);
      expect([404, 409]).toContain(again.status);
    }
    expect(h.github.writes().length).toBe(writes);
    expect(h.github.groups.size).toBe(1);
  });
});

/** The primary repository and a second one, each on its own for want of the permission, with runners on one host; then the permission is granted. */
async function fallen(maximum = 2) {
  const h = await organization();
  const hosts = fleet(h, maximum);
  await hosts.pair(["linux-arm64"], maximum);
  expect((await add(h, SECOND.id)).status).toBe(200);
  await hosts.pass(3 * MIN);
  h.github.grantOrgRunners(OCTO);
  return { h, hosts };
}

/** What a refused or failed request must leave as it was: what is served and through what, every target's state, and GitHub's groups. */
const everything = (h: Awaited<ReturnType<typeof organization>>) => ({
  served: h.db.query("SELECT target_id, repo_id, removed_at, removed_reason FROM target_repositories ORDER BY added_at, repo_id").all(),
  targets: h.db.query("SELECT id, kind, runner_group_id, group_written, min_idle, max_runners, position, fallback_reason, remove_requested_at, removed_at FROM targets ORDER BY id").all(),
  groups: [...h.github.groups.values()].map((group) => [group.id, group.name, [...group.repositoryIds]]),
});

describe("the permission was there from the start", () => {
  test("adding the second repository puts BOTH in the group: the primary repository joins like any other", async () => {
    const h = await organization({ granted: true });
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await hosts.pass(2 * MIN);
    // Alone, the primary repository is served as 0.6.x served it, whatever the organization granted.
    expect(rows(h)).toEqual([{ kind: "repository", repositories: [1], fallback: null, leaving: false }]);
    expect(h.github.groups.size).toBe(0);
    const before = [...h.github.runners.values()].map((runner) => runner.name);

    const added = await add(h, SECOND.id);
    expect(added.status).toBe(200);
    const body = (await added.json()) as { added: unknown[]; moved: unknown[] };
    expect(body.added).toMatchObject([{ fullName: "octo/second", kind: "organization", fallback: null }]);
    expect(body.moved).toMatchObject([{ fullName: "octo/private-repo" }]);
    const [group] = [...h.github.groups.values()];
    expect(group).toMatchObject({ org: "octo", visibility: "selected", allowsPublicRepositories: false, repositoryIds: [1, SECOND.id] });
    // The row the primary repository had serves nothing more and says where its repository went.
    const leaving = (await shown(h)).find((row) => row.kind === "repository")!;
    expect(leaving).toMatchObject({ state: "removing", repositories: [], primary: false, was: { repository: "octo/private-repo", movedToGroup: true }, groupMove: null });
    expect(leaving.line).toContain("served from the organization's runner group now");

    await hosts.pass(4 * MIN);
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
    expect(registered(h)).toEqual([`org:${group!.id}`, `org:${group!.id}`]);
    // The runners registered for the repository alone were idle: each was withdrawn at GitHub, none left behind.
    expect([...h.github.runners.values()].some((runner) => before.includes(runner.name))).toBe(false);
    expect(h.db.query("SELECT COUNT(*) AS n FROM runners WHERE ended_at IS NOT NULL AND registration_retired IS NOT 1").get()).toEqual({ n: 0 });
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);

    // A third repository extends the same group, and creates no other.
    expect((await add(h, THIRD.id)).status).toBe(200);
    expect(h.github.groups.size).toBe(1);
    expect(group!.repositoryIds).toEqual([1, SECOND.id, THIRD.id]);
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id, THIRD.id], fallback: null, leaving: false }]);
  });

  test("from two back to one: the primary repository stays in the group, which shrinks to it; nothing is moved back", async () => {
    const h = await organization({ granted: true });
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await add(h, SECOND.id);
    await hosts.pass(4 * MIN);
    const [group] = [...h.github.groups.values()];
    const names = [...h.github.runners.values()].map((runner) => runner.name).sort();
    const stopped = await h.operator("PUT", "/api/served-repositories", { add: [], remove: [SECOND.id] });
    expect(stopped.status).toBe(200);
    await hosts.pass(4 * MIN);
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1], fallback: null, leaving: false }]);
    expect(group!.repositoryIds).toEqual([1]);
    expect(h.github.groups.size).toBe(1);
    // The same runners stand: none was withdrawn for it.
    expect([...h.github.runners.values()].map((runner) => runner.name).sort()).toEqual(names);
    expect((await shown(h))[0]).toMatchObject({ state: "serving", primary: true });
    // And a job of the primary repository is taken by one of them.
    h.github.queueJob(JOB_LABELS, { repoFullName: "octo/private-repo" });
    expect(await hosts.runJobs()).toHaveLength(1);
  });

  test("choosing another primary repository among the members moves no runner", async () => {
    const h = await organization({ granted: true });
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await add(h, SECOND.id);
    await hosts.pass(4 * MIN);
    const picture = () => JSON.stringify([h.db.query("SELECT id, target_id, state, retire_requested_at FROM runners WHERE ended_at IS NULL ORDER BY id").all(), [...h.github.runners.keys()], rows(h), h.github.retireCalls.length]);
    const before = picture();
    const chosen = await h.operator("PUT", "/api/github/repo", { repoId: SECOND.id });
    expect(chosen.status).toBe(200);
    await hosts.pass(3 * MIN);
    expect(picture()).toBe(before);
    const state = await h.json(h.operator("GET", "/api/state"));
    expect(state.repo).toMatchObject({ id: SECOND.id });
    expect(state.targets).toMatchObject([{ kind: "organization", primary: true, repositories: [{ id: 1, primary: false }, { id: SECOND.id, primary: true }] }]);
    // The former primary repository can now be stopped like any other; the primary one cannot.
    expect((await h.operator("PUT", "/api/served-repositories", { add: [], remove: [SECOND.id] })).status).toBe(409);
    expect((await h.operator("PUT", "/api/served-repositories", { add: [], remove: [1] })).status).toBe(200);
  });

  test("a lone primary repository inside a group, replaced in Settings as 0.6.x replaced the connected repository: the group goes, at GitHub too", async () => {
    const h = await organization({ granted: true });
    await add(h, SECOND.id);
    await h.operator("PUT", "/api/served-repositories", { add: [], remove: [SECOND.id] });
    await h.reconciler.tick();
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1], fallback: null, leaving: false }]);
    const replaced = await h.operator("PUT", "/api/github/repo", { repoId: THIRD.id });
    expect(replaced.status).toBe(200);
    await h.reconciler.tick();
    expect(rows(h)).toEqual([{ kind: "repository", repositories: [THIRD.id], fallback: null, leaving: false }]);
    expect(h.github.groups.size).toBe(0);
    expect(h.db.query("SELECT COUNT(*) AS n FROM target_repositories WHERE removed_at IS NULL").get()).toEqual({ n: 1 });
  });
});

describe("the organization's plan refuses runner groups", () => {
  test("the repositories stay on their own with the reason, trying again is offered, and it works once GitHub allows it", async () => {
    const h = await organization({ granted: true });
    h.github.groupsRefused.add("octo");
    const added = await add(h, SECOND.id);
    expect(((await added.json()) as { added: unknown[] }).added).toMatchObject([{ kind: "repository", fallback: "group_refused" }]);
    expect(rows(h)).toEqual([
      { kind: "repository", repositories: [1], fallback: null, leaving: false },
      { kind: "repository", repositories: [SECOND.id], fallback: "group_refused", leaving: false },
    ]);
    for (const row of await shown(h)) expect(row.groupMove).toMatchObject({ state: "group_refused", group: null });
    const before = everything(h);
    const again = await move(h, rowOf(h, SECOND.id));
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "group_refused" });
    expect(everything(h)).toEqual(before);
    // A third repository added meanwhile is served on its own too, with the same reason.
    expect(((await (await add(h, THIRD.id)).json()) as { added: unknown[] }).added).toMatchObject([{ kind: "repository", fallback: "group_refused" }]);
    h.github.groupsRefused.delete("octo");
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    await h.reconciler.tick();
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id, THIRD.id], fallback: null, leaving: false }]);
    expect([...h.github.groups.values()].map((group) => group.repositoryIds)).toEqual([[1, SECOND.id, THIRD.id]]);
  });

  test("the permission is granted but the plan refuses: the move falls back cleanly, and the row says what GitHub said this time", async () => {
    const h = await organization();
    await add(h, SECOND.id);
    h.github.grantOrgRunners(OCTO);
    h.github.groupsRefused.add("octo");
    const refused = await move(h, rowOf(h, SECOND.id));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "group_refused" });
    expect(rows(h)).toEqual([
      { kind: "repository", repositories: [1], fallback: null, leaving: false },
      { kind: "repository", repositories: [SECOND.id], fallback: "group_refused", leaving: false },
    ]);
    expect(h.github.groups.size).toBe(0);
    expect((await shown(h))[1]!.groupMove?.state).toBe("group_refused");
  });

  test("the permission still missing when the move is asked for: refused with what to do, nothing changed", async () => {
    const h = await organization();
    await add(h, SECOND.id);
    const before = everything(h);
    const refused = await move(h, rowOf(h, 1));
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as { error: string; message: string };
    expect(body.error).toBe("permission_missing");
    expect(body.message).toContain("Self-hosted runners: Read and write");
    expect(everything(h)).toEqual(before);
  });
});

describe("a busy runner during the move", () => {
  test("is left alone and finishes its job on the repository it was registered for; only then does its row go", async () => {
    const { h, hosts } = await fallen();
    const jobId = h.github.queueJob(JOB_LABELS, { repoFullName: "octo/private-repo" });
    const [taken] = await hosts.runJobs();
    await hosts.pass(MIN);
    const busy = h.db.query<{ id: string; target_id: string; github_runner_id: number }, [string]>("SELECT id, target_id, github_runner_id FROM runners WHERE name = ?").get(taken!.runnerName)!;
    expect(h.db.query("SELECT state FROM runners WHERE id = ?").get(busy.id)).toEqual({ state: "busy" });

    expect((await move(h, rowOf(h, SECOND.id))).status).toBe(200);
    await hosts.pass(5 * MIN);
    // Still running its job, never asked to go; its row waits for it, the second repository's row is gone.
    expect(h.db.query("SELECT state, retire_requested_at, stop_requested_at FROM runners WHERE id = ?").get(busy.id)).toEqual({ state: "busy", retire_requested_at: null, stop_requested_at: null });
    expect(h.github.retireCalls.some((call) => call.runnerId === busy.github_runner_id)).toBe(false);
    expect(h.github.runners.get(busy.github_runner_id)).toMatchObject({ busy: true, repoFullName: "octo/private-repo" });
    expect(rows(h)).toEqual([
      { kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false },
      { kind: "repository", repositories: [], fallback: null, leaving: true },
    ]);
    // The other slot already holds a runner of the group, and the host never held more than it may.
    expect(registered(h).filter((place) => place.startsWith("org:"))).toHaveLength(1);
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);

    await hosts.finish(jobId);
    await hosts.pass(4 * MIN);
    expect(h.db.query("SELECT state, job_conclusion FROM runners WHERE id = ?").get(busy.id)).toEqual({ state: "finished", job_conclusion: "success" });
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
    expect(registered(h)).toHaveLength(2);
    expect(registered(h).every((place) => place.startsWith("org:"))).toBe(true);
    // Its job is counted for its repository.
    const spend = (await h.json(h.operator("GET", "/api/cloud/spend"))) as SpendView;
    expect(spend.ownRunners.all!.repositories.map((entry) => [entry.repository, entry.jobs])).toEqual([["octo/private-repo", 1], ["octo/second", 0]]);
  });
});

describe("GitHub failing at each step of the move", () => {
  test.each(["listRepos", "installationPermissions", "listRunnerGroups", "createRunnerGroup"] as const)("a new group, %s fails: the request says GitHub could not be reached, nothing is recorded, and the next attempt succeeds", async (method) => {
    const { h, hosts } = await fallen();
    const before = everything(h);
    const runners = registered(h);
    h.github.failing.add(method);
    const failed = await move(h, rowOf(h, SECOND.id));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ error: "github_unavailable" });
    expect(everything(h)).toEqual(before);
    await hosts.pass(2 * MIN);
    // The repositories go on being served as they were.
    expect(registered(h)).toEqual(runners);
    h.github.failing.delete(method);
    expect((await move(h, rowOf(h, SECOND.id))).status).toBe(200);
    await hosts.pass(4 * MIN);
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
    expect(h.github.groups.size).toBe(1);
  });

  test.each([
    ["getRunnerGroup", 409, "target_held"],
    ["listRunnerGroupRepositories", 409, "target_held"],
    ["setRunnerGroupRepositories", 502, "github_unavailable"],
  ] as const)("joining a group that exists, %s fails: the group and the record stay as they were, and the next attempt succeeds", async (method, status, code) => {
    const h = primaryBesideGroup(await organization({ granted: true }));
    const served = () => [h.db.query("SELECT target_id, repo_id FROM target_repositories WHERE removed_at IS NULL ORDER BY repo_id").all(), h.db.query("SELECT id, group_written, remove_requested_at FROM targets ORDER BY id").all(), [...h.github.groups.values()].map((group) => [...group.repositoryIds])];
    const before = served();
    h.github.failing.add(method);
    const failed = await move(h, rowOf(h, 1));
    expect(failed.status).toBe(status);
    expect(await failed.json()).toMatchObject({ error: code });
    expect(served()).toEqual(before);
    h.github.failing.delete(method);
    h.clock.advance(MIN);
    await h.reconciler.tick();
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    await h.reconciler.tick();
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id, THIRD.id], fallback: null, leaving: false }]);
    expect([...h.github.groups.values()].map((group) => [...group.repositoryIds].sort())).toEqual([[1, SECOND.id, THIRD.id]]);
  });

  test("two requests at once make one group, not two", async () => {
    const { h } = await fallen();
    const [a, b] = await Promise.all([move(h, rowOf(h, 1)), move(h, rowOf(h, SECOND.id))]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(h.github.groups.size).toBe(1);
    expect(listTargets(h.db).filter((target) => target.kind === "organization")).toHaveLength(1);
  });
});

describe("the group is still the boundary after the move", () => {
  test("a repository added to the group at GitHub stops the account: nothing is registered, idle runners are withdrawn, and only the operator puts it back", async () => {
    const { h, hosts } = await fallen();
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    await hosts.pass(4 * MIN);
    const [group] = [...h.github.groups.values()];
    expect(registered(h)).toEqual([`org:${group!.id}`, `org:${group!.id}`]);
    // Somebody opens the group to another repository of the organization.
    group!.repositoryIds.push(THIRD.id);
    const registrations = h.github.orgJitCalls.length;
    await hosts.pass(4 * MIN);
    const [row] = await shown(h);
    expect(row).toMatchObject({ kind: "organization", state: "group_changed", attention: true, restorable: true, primary: true, runners: { idle: 0, busy: 0 } });
    expect(row!.detail).toContain("a repository was added to it");
    expect(registered(h)).toEqual([]);
    expect(h.github.orgJitCalls.length).toBe(registrations);
    // Nothing was written to the group, and the job of the repository that was let in is not taken.
    expect(group!.repositoryIds).toEqual([1, SECOND.id, THIRD.id]);
    h.github.queueJob(JOB_LABELS, { repoFullName: THIRD.fullName });
    expect(await hosts.runJobs()).toEqual([]);
    const restored = await h.operator("POST", `/api/targets/${row!.id}/group/restore`, {});
    expect(restored.status).toBe(200);
    expect(group!.repositoryIds).toEqual([1, SECOND.id]);
    await hosts.pass(4 * MIN);
    expect((await shown(h))[0]).toMatchObject({ state: "serving" });
    expect(registered(h)).toEqual([`org:${group!.id}`, `org:${group!.id}`]);
  });

  test("a group changed before the primary repository joins it is not written to", async () => {
    const h = primaryBesideGroup(await organization({ granted: true }));
    const [group] = [...h.github.groups.values()];
    group!.allowsPublicRepositories = true;
    const refused = await move(h, rowOf(h, 1));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "target_held" });
    expect(group!.repositoryIds).toEqual([SECOND.id, THIRD.id]);
    expect(rowOf(h, 1)).not.toBe(rowOf(h, SECOND.id));
  });
});

describe("what the move does not touch", () => {
  test("a personal account is unaffected: each repository is its own row, nothing is offered, and a move is refused", async () => {
    const { h } = await severalAccounts();
    h.github.reposOf.get(ALICE)!.push({ id: 32, fullName: "alice/notes", private: true });
    expect((await serve(h, [{ installationId: ALICE, repoId: 31 }, { installationId: ALICE, repoId: 32 }])).status).toBe(200);
    const alice = (await shown(h)).filter((row) => row.account === "alice");
    expect(alice.map((row) => [row.kind, row.fallback, row.groupMove])).toEqual([["repository", null, null], ["repository", null, null]]);
    const refused = await move(h, alice[0]!.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "not_an_organization" });
    // Adding a third repository of the person moves nothing either.
    h.github.reposOf.get(ALICE)!.push({ id: 33, fullName: "alice/more", private: true });
    const added = (await (await serve(h, [{ installationId: ALICE, repoId: 33 }])).json()) as { moved: unknown[] };
    expect(added.moved).toEqual([]);
    expect(listTargets(h.db).filter((target) => target.account === "alice").map((target) => target.kind)).toEqual(["repository", "repository", "repository"]);
    expect(h.github.groups.size).toBe(0);
  });

  test("another organization's group, and the primary repository of a different account, are left as they are when an organization's repositories move", async () => {
    const { h } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 22 }])).status).toBe(200);
    const before = JSON.stringify([rows(h), [...h.github.groups.values()].map((group) => [group.org, [...group.repositoryIds]])]);
    // `octo/private-repo` is the primary repository, of the organization `octo`; `acme` gets a third member.
    expect((await serve(h, [{ installationId: ACME, repoId: 24 }])).status).toBe(200);
    expect(rows(h)).toEqual([
      { kind: "repository", repositories: [1], fallback: null, leaving: false },
      { kind: "organization", repositories: [21, 22, 24], fallback: null, leaving: false },
    ]);
    expect(JSON.parse(before)[0][0]).toEqual(rows(h)[0]);
    expect((await shown(h))[0]!.groupMove).toBeNull();
  });

  test("an organization of which only the primary repository is served: nothing is offered and a move is refused, as a lone repository is served on its own", async () => {
    const h = await organization({ granted: true });
    expect((await shown(h))[0]!.groupMove).toBeNull();
    const refused = await move(h, rowOf(h, 1));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "nothing_to_move" });
    expect(h.github.groups.size).toBe(0);
  });

  test("a paused repository is left where it is, and says so when its own move is asked for", async () => {
    const h = await organization();
    await add(h, SECOND.id, THIRD.id);
    h.github.grantOrgRunners(OCTO);
    const paused = rowOf(h, THIRD.id);
    expect((await h.operator("PUT", `/api/targets/${paused}`, { paused: true })).status).toBe(200);
    expect((await move(h, paused)).status).toBe(409);
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    await h.reconciler.tick();
    expect(rows(h)).toEqual([
      { kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false },
      { kind: "repository", repositories: [THIRD.id], fallback: "permission_missing", leaving: false },
    ]);
    // Resumed, it is offered the group that exists, and joins it.
    await h.operator("PUT", `/api/targets/${paused}`, { paused: false });
    expect((await shown(h))[1]!.groupMove).toMatchObject({ state: "ready", repositories: ["octo/third"] });
    expect((await move(h, paused)).status).toBe(200);
    await h.reconciler.tick();
    expect(rows(h)).toEqual([{ kind: "organization", repositories: [1, SECOND.id, THIRD.id], fallback: null, leaving: false }]);
  });

  test("the minimum and maximum of the rows merge by the stricter rule: the largest minimum, the smallest maximum anybody set", async () => {
    const h = await organization();
    await add(h, SECOND.id, THIRD.id);
    h.github.grantOrgRunners(OCTO);
    await h.operator("PUT", `/api/targets/${rowOf(h, 1)}`, { min: 2, max: 4 });
    await h.operator("PUT", `/api/targets/${rowOf(h, SECOND.id)}`, { min: 0, max: 3 });
    expect((await move(h, rowOf(h, THIRD.id))).status).toBe(200);
    const group = listTargets(h.db).find((target) => target.kind === "organization")!;
    expect([group.min, group.max]).toEqual([2, 3]);
    expect(listTargetEvents(h.db, group.id).find((event) => event.type === "limits_merged")!.detail).toMatchObject({ min: 2, max: 3, from: [{ min: 2, max: 4 }, { min: 0, max: 3 }, { min: 1, max: null }] });
  });
});

describe("the row and Settings say the same about the permission", () => {
  const permission = async (h: Awaited<ReturnType<typeof organization>>) => {
    const view = (await h.json(h.operator("GET", "/api/github/installations"))) as { installations: Array<{ id: number; permissions: Array<{ key: string; status: string }> }> };
    return view.installations.find((installation) => installation.id === OCTO)!.permissions.find((entry) => entry.key === "organization_self_hosted_runners")!.status;
  };

  test("missing: both say so. Granted at GitHub: at the next listing of the installations Settings stops saying it is missing and the row offers the move", async () => {
    const h = await organization();
    await add(h, SECOND.id);
    await h.reconciler.tick();
    expect(await permission(h)).toBe("not_requested");
    expect((await shown(h))[1]!.groupMove?.state).toBe("permission_missing");

    h.github.app.permissions.organization_self_hosted_runners = "write";
    h.github.grantOrgRunners(OCTO);
    // Nobody opens Settings: the listing every ten minutes finds it.
    for (let elapsed = 0; elapsed < 10 * MIN; elapsed += 15_000) {
      h.clock.advance(15_000);
      await h.reconciler.tick();
    }
    expect((await shown(h)).map((row) => row.groupMove?.state)).toEqual(["ready", "ready"]);
    expect(await permission(h)).toBe("granted");
    // Nothing was created or moved by that.
    expect(h.github.writes()).toEqual([]);
    expect(rows(h).map((row) => row.kind)).toEqual(["repository", "repository"]);
  });

  test("opening Settings is enough: what it lists as granted, the row offers at once", async () => {
    const h = await organization();
    await add(h, SECOND.id);
    h.github.grantOrgRunners(OCTO);
    h.clock.advance(MIN);
    expect((await shown(h))[1]!.groupMove?.state).toBe("permission_missing");
    await h.operator("GET", "/api/github/installations");
    expect((await shown(h))[1]!.groupMove?.state).toBe("ready");
  });

  test("an organization served repository by repository costs no request more than before: the installations are listed six times an hour", async () => {
    const counted = async (h: Awaited<ReturnType<typeof organization>>) => {
      await h.reconciler.tick();
      const before = h.github.count("listInstallations");
      for (let elapsed = 0; elapsed < 60 * MIN; elapsed += 15_000) {
        h.clock.advance(15_000);
        await h.reconciler.tick();
      }
      return h.github.count("listInstallations") - before;
    };
    const alone = await organization();
    const two = await organization();
    await add(two, SECOND.id);
    expect(await counted(two)).toBe(await counted(alone));
    expect(await counted(two)).toBe(6);
    expect(two.github.writes()).toEqual([]);
  });
});

describe("what is exported about a group that holds the primary repository", () => {
  test("the redacted evidence names neither the organization nor a repository: targets by placeholder, the moved rows as removed ones", async () => {
    const h = await organization();
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await add(h, SECOND.id);
    await hosts.pass(2 * MIN);
    h.github.grantOrgRunners(OCTO);
    h.clock.advance(61_000);
    await h.operator("GET", "/api/github/installations");
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    await hosts.pass(10 * MIN);
    const exported = (await h.json(h.operator("GET", `/api/hosts/${hosts.hosts()[0]!.hostId}/evidence?since=0`))) as { targets: Array<{ target: string; kind: string; repositories: number; removed: boolean }>; runners: Array<{ target: string | null }> };
    const text = JSON.stringify(exported);
    for (const name of ["octo/", "private-repo", SECOND.fullName, "octo/second"]) expect(text).not.toContain(name);
    expect(exported.runners.length).toBeGreaterThanOrEqual(4);
    // Every runner, of the rows that went and of the group, is put down to one of the three placeholders.
    expect(exported.runners.every((runner) => exported.targets.some((target) => target.target === runner.target))).toBe(true);
    expect(exported.targets.filter((target) => !target.removed).map((target) => [target.kind, target.repositories])).toEqual([["organization", 2]]);
    expect(exported.targets.filter((target) => target.removed).map((target) => target.kind)).toEqual(["repository", "repository"]);
    expect(new Set(exported.targets.map((target) => target.target)).size).toBe(3);
  });
});
