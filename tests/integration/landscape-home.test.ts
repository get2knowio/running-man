/**
 * The home page's statement of the whole landscape (specs/014-whole-landscape, increment A): `landscape` in
 * `GET /api/state`, the first repository through `PUT /api/served-repositories`, and one way of counting.
 * SIMULATED against the in-memory GitHub: it shows what the logic does, and nothing about GitHub.
 */
import { describe, expect, test } from "bun:test";
import type { ActivityView } from "../../shared/activity";
import type { CloudView } from "../../shared/cloud-view";
import type { LandscapeView, Snapshot } from "../../shared/snapshot";
import { MIN, X64, landscape, ownJob } from "../landscape-support";
import { createHarness, pairHosts, TEST_PRIVATE_KEY, type Harness } from "../support";
import { ACME, ALICE, JOB_LABELS, ORG_PERMISSIONS, fleet, serve, severalAccounts, state } from "../targets-support";

const land = async (h: Harness): Promise<LandscapeView> => (await state(h)).landscape!;
const repositories = (view: LandscapeView) => view.senders.flatMap((sender) => sender.targets.flatMap((target) => target.repositories));
const repository = (view: LandscapeView, fullName: string) => repositories(view).find((repo) => repo.fullName === fullName)!;

/** The header's numbers are the sums of the sections beneath it, and the waiting figures are the one count of increment B. */
async function expectOneCount(h: Harness) {
  const snapshot: Snapshot = await state(h);
  const view = snapshot.landscape!;
  const cloud: CloudView = await h.json(h.operator("GET", "/api/cloud"));
  const listed = repositories(view);
  const { totals } = view;
  expect(totals.hosts).toBe(snapshot.hosts.length);
  expect(totals.runners).toBe(snapshot.runners.length);
  expect(totals.busy + totals.idle + totals.starting + totals.other).toBe(totals.runners);
  expect(totals.busy).toBe(snapshot.runners.filter((runner) => runner.state === "busy").length);
  expect(totals.repositories).toBe(listed.length);
  expect(totals.repositories).toBe(snapshot.targets.reduce((sum, target) => sum + target.repositories.length, 0));
  expect(totals.accounts).toBe(view.senders.length);
  expect(totals.accounts).toBe(new Set(snapshot.targets.filter((target) => target.repositories.length > 0).map((target) => target.account.toLowerCase())).size);
  expect(totals.waiting).toBe(listed.reduce((sum, repo) => sum + (repo.waiting ?? 0), 0));
  // The same count as the Availability card's, repository by repository; one that is not looked at has no figure in either.
  const byRepository = new Map((cloud.waitingByRepository ?? []).map((entry) => [entry.repository, entry.waiting]));
  for (const repo of listed) expect([repo.fullName, repo.waiting]).toEqual([repo.fullName, repo.notLookedAt === null ? (byRepository.get(repo.fullName) ?? 0) : null]);
  expect(totals.waiting).toBe([...byRepository.values()].reduce((sum, n) => sum + n, 0));
  // The merged classification, one source of truth: a job that names a cloud runner waits for nobody here. It is in
  // no repository's figure, in no entry of the strip, and never among the jobs listed as unserved.
  expect(cloud.unservedJobs.every((job) => job.ask !== "cloud")).toBe(true);
  const key = (labels: readonly string[]) => labels.map((label) => label.toLowerCase()).sort().join(",");
  for (const job of cloud.unservedJobs.filter((entry) => entry.ask === "no_host")) {
    const repo = listed.find((entry) => entry.fullName === job.repository)!;
    expect(repo.waiting).toBeGreaterThanOrEqual(1);
    expect(repo.noHostOffers.map(key)).toContain(key(job.labels));
  }
  for (const repo of listed) expect(repo.noHostOffers.length).toBeLessThanOrEqual(repo.waiting ?? 0);
  const strip = view.attention.filter((entry) => entry.kind === "job");
  expect(strip.map((entry) => entry.name).sort()).toEqual(listed.filter((repo) => repo.waiting && repo.oldestWaitingSince !== null && view.at - repo.oldestWaitingSince > 2 * MIN).map((repo) => repo.fullName).sort());
  // A lower bound is said as one, as Activity says it.
  const activity = (await h.json(h.operator("GET", "/api/activity?window=1h"))) as ActivityView;
  if (activity.waitingAtLeast || listed.some((repo) => repo.notLookedAt !== null)) expect(totals.waitingAtLeast).toBe(true);
  if (totals.waitingAtLeast) expect(activity.waitingAtLeast || listed.some((repo) => repo.notLookedAt !== null)).toBe(true);
  // Every runner that is registered for a target is counted once under it, and no target's runners exceed the header's.
  for (const sender of view.senders) {
    for (const target of sender.targets) {
      const mine = snapshot.runners.filter((runner) => runner.target?.id === target.id);
      expect(target.runners.busy + target.runners.idle + target.runners.starting).toBeLessThanOrEqual(mine.length);
      expect(target.hosts.map((host) => host.id).sort()).toEqual([...new Set(mine.map((runner) => runner.hostId))].sort());
      // A job said to be running in a repository is a busy runner of this target.
      for (const job of target.repositories.flatMap((repo) => repo.running)) expect(mine.find((runner) => runner.id === job.runnerId)?.state).toBe("busy");
    }
  }
  return view;
}

describe("nothing yet", () => {
  test("nothing connected at all: every figure is nought and nothing is made up", async () => {
    const h = createHarness({ connected: false });
    const view = await land(h);
    expect(view.totals).toEqual({ hosts: 0, runners: 0, busy: 0, idle: 0, starting: 0, other: 0, wanted: 0, repositories: 0, accounts: 0, waiting: 0, waitingAtLeast: false });
    expect([view.senders, view.attention, view.nothingServed, view.actsOn]).toEqual([[], [], [], null]);
  });

  test("an App installed and a host paired, no repository served: the first one is added like any other, on a database that never had one", async () => {
    const h = createHarness();
    await pairHosts(h, ["linux-arm64"]);
    const before = await expectOneCount(h);
    expect([before.totals.hosts, before.totals.repositories, before.senders, before.actsOn]).toEqual([1, 0, [], null]);
    const installationId = h.credentials.installationId() ?? h.github.installations[0]!.id;
    const added = await serve(h, [{ installationId, repoId: 1 }]);
    expect(added.status).toBe(200);
    expect(((await added.json()) as { added: Array<{ fullName: string }> }).added.map((entry: { fullName: string }) => entry.fullName)).toEqual(["octo/private-repo"]);
    const after = await expectOneCount(h);
    expect(after.totals.repositories).toBe(1);
    expect(after.totals.accounts).toBe(1);
    // Until the switch covers every repository it is kept in the first one served.
    expect(after.actsOn).toBe("octo/private-repo");
    expect((await state(h)).repo?.fullName).toBe("octo/private-repo");
  });
});

describe("two accounts, three repositories, two hosts", () => {
  test("each account says how it reaches the pool; jobs are counted under their repository; what no host offers is named and needs a look", async () => {
    const { h, hosts } = await landscape();
    await ownJob(h, hosts, "acme/api");
    h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web", workflowName: "tests" });
    await hosts.pass(70_000);
    expect(await hosts.runJobs()).toHaveLength(1);
    await hosts.pass(3 * MIN);

    const view = await expectOneCount(h);
    expect(view.senders.map((sender) => [sender.account, sender.via, sender.app.slug, sender.targets.length, sender.targets[0]!.group !== null])).toEqual([
      ["octo", "each_repository", "running-man-test", 1, false],
      ["acme", "runner_group", "running-man-acme", 1, true],
    ]);
    expect(view.totals).toMatchObject({ hosts: 2, repositories: 3, accounts: 2, waiting: 1, busy: 1 });
    // The header names no repository: what one repository still has to itself is said apart.
    expect(view.actsOn).toBe("octo/private-repo");
    // An account that is connected and sends nothing is said, not listed as a sender.
    expect(view.nothingServed).toEqual([{ account: "alice", app: "running-man-alice" }]);

    const api = repository(view, "acme/api");
    expect([api.waiting, api.noHostOffers, api.running]).toEqual([1, [X64], []]);
    // What was served lately is given by the quarter of an hour, so that the page can sum its own day whatever its time zone.
    expect(api.servedLately.map((entry) => [entry.at % (15 * MIN), entry.jobs, entry.minutes > 0])).toEqual([[0, 1, true]]);
    expect(api.servedLately[0]!.at).toBeLessThanOrEqual(h.clock.now());
    expect(repository(view, "octo/private-repo").servedLately).toEqual([]);
    const web = repository(view, "acme/web");
    expect([web.waiting, web.running.length, web.noHostOffers]).toEqual([0, 1, []]);
    const busy = (await state(h)).runners.find((runner) => runner.state === "busy")!;
    expect(web.running[0]).toMatchObject({ runnerId: busy.id, hostName: busy.hostName });
    expect(busy.jobFrom?.repository).toBe("acme/web");
    expect(repository(view, "octo/private-repo")).toMatchObject({ waiting: 0, running: [], notLookedAt: null });

    expect(view.attention.map((entry) => [entry.kind, entry.name])).toEqual([["job", "acme/api"]]);
    expect(view.attention[0]!.line).toMatch(/^1 job waiting, the oldest \d+ min; no host offers self-hosted, linux, X64$/);
  });

  test("a served repository that is not being looked at has no waiting figure, says why, and is in what needs a look before any job", async () => {
    const { h, hosts } = await landscape();
    h.github.queueJob(X64, { repoFullName: "octo/private-repo", workflowName: "x64 tests" });
    h.github.queueJob(JOB_LABELS.concat("gpu"), { repoFullName: "acme/api", workflowName: "tests" });
    await hosts.pass(3 * MIN);
    expect(repository(await land(h), "acme/api").waiting).toBe(1);
    h.github.installations.find((installation) => installation.id === ACME)!.suspended = true;
    await hosts.pass(15 * MIN);

    const view = await expectOneCount(h);
    expect(repositories(view).map((repo) => [repo.fullName, repo.waiting, repo.notLookedAt])).toEqual([
      ["octo/private-repo", 1, null],
      ["acme/api", null, "installation_suspended"],
      ["acme/web", null, "installation_suspended"],
    ]);
    expect(view.totals.waiting).toBe(1);
    // What was last seen there is kept apart, with when: never as the count of now, and never dropped.
    const seen = repository(view, "acme/api").lastSeen!;
    expect(seen.waiting).toBe(1);
    expect(seen.at).toBeLessThan(h.clock.now() - 10 * MIN);
    expect(seen.at).toBeGreaterThan(h.clock.now() - 20 * MIN);
    expect(repository(view, "acme/web").lastSeen).toMatchObject({ waiting: 0 });
    expect(repository(view, "octo/private-repo").lastSeen).toBeUndefined();
    // A day and more later the queued jobs kept are gone: nothing is said to have been last seen.
    h.clock.advance(27 * 60 * MIN);
    expect(repository(await land(h), "acme/api")).toMatchObject({ waiting: null, notLookedAt: "installation_suspended" });
    expect(repository(await land(h), "acme/api").lastSeen).toBeUndefined();
    // Accounts in trouble come before waiting jobs; the suspended account is said once, not once per repository.
    expect(view.attention.map((entry) => [entry.kind, entry.name])).toEqual([["account", "acme"], ["job", "octo/private-repo"]]);
    expect(view.attention[0]!.line).toBe("App suspended");
  });

  test("a host out of contact leads what needs a look, with the runners that are not confirmed", async () => {
    const { h, hosts } = await landscape();
    const silent = hosts.hosts()[1]!;
    await hosts.pass(5 * MIN, [silent.hostId]);
    const view = await expectOneCount(h);
    expect(view.attention[0]).toMatchObject({ kind: "host", ref: silent.hostId, name: silent.name });
    expect(view.attention[0]!.line).toMatch(/^not in contact for \d+ min, 2 runners not confirmed$/);
  });

  test("stopping to serve an account's repositories takes it out of the senders; a row on its way out is no sender", async () => {
    const { h, hosts } = await landscape();
    expect((await serve(h, [], [21, 22])).status).toBe(200);
    const view = await expectOneCount(h);
    expect(view.senders.map((sender) => sender.account)).toEqual(["octo"]);
    expect(view.totals).toMatchObject({ repositories: 1, accounts: 1 });
    await hosts.pass(3 * MIN);
    await expectOneCount(h);
  });
});

describe("whom a job waits for", () => {
  test("a job for a cloud runner is in no figure of the home page; one for own runners that no host offers is, and is named", async () => {
    const { h, hosts } = await landscape();
    h.github.queueJob(["ubuntu-latest"], { repoFullName: "acme/api", workflowName: "lint" });
    h.github.queueJob(["macos-15"], { repoFullName: "octo/private-repo", workflowName: "ios" });
    h.github.queueJob(X64, { repoFullName: "acme/web", workflowName: "x64 tests" });
    await hosts.pass(3 * MIN);
    const view = await expectOneCount(h);
    expect(repositories(view).map((repo) => [repo.fullName, repo.waiting, repo.noHostOffers])).toEqual([
      ["octo/private-repo", 0, []],
      ["acme/api", 0, []],
      ["acme/web", 1, [X64]],
    ]);
    expect([view.totals.waiting, view.totals.waitingAtLeast]).toEqual([1, false]);
    expect(view.attention.filter((entry) => entry.kind === "job").map((entry) => entry.name)).toEqual(["acme/web"]);
    // The cloud view counts the two apart, and lists neither as unserved.
    const cloud: CloudView = await h.json(h.operator("GET", "/api/cloud"));
    expect(cloud.waitingForCloud.jobs).toBe(2);
    expect(cloud.unservedJobs.map((job) => [job.repository, job.ask])).toEqual([["acme/web", "no_host"]]);
  });

  test("with a repository not looked at, the header's count is a lower bound", async () => {
    const { h, hosts } = await landscape();
    h.github.installations.find((installation) => installation.id === ACME)!.suspended = true;
    await hosts.pass(15 * MIN);
    const view = await expectOneCount(h);
    expect(repositories(view).some((repo) => repo.notLookedAt !== null)).toBe(true);
    expect(view.totals.waitingAtLeast).toBe(true);
  });
});

describe("an organization served repository by repository, and a personal account", () => {
  test("two repositories of one organization, each on its own, are one account with two places; a person's repository is its own", async () => {
    const { h } = await severalAccounts();
    const app = h.credentials.addApp("45", "running-man-labs", TEST_PRIVATE_KEY, { public: false, owner: "labs" });
    const permissions = { ...ORG_PERMISSIONS, organization_self_hosted_runners: undefined } as unknown as typeof ORG_PERMISSIONS;
    h.github.appsByRef.set(app, { slug: "running-man-labs", owner: "labs", ownerType: "Organization", permissions });
    h.github.addInstallation({ id: 40, account: "labs", appRef: app, permissions }, [{ id: 41, fullName: "labs/firmware", private: true }, { id: 42, fullName: "labs/tools", private: true }]);
    expect((await h.operator("POST", "/api/github/installations/40/accept", {})).status).toBe(200);
    expect((await serve(h, [{ installationId: 40, repoId: 41 }, { installationId: 40, repoId: 42 }, { installationId: ALICE, repoId: 31 }])).status).toBe(200);
    const hosts = fleet(h, 3);
    await hosts.pair(["linux-arm64"], 3);
    await hosts.pass(3 * MIN);

    const view = await expectOneCount(h);
    expect(view.senders.map((sender) => [sender.account, sender.accountType, sender.via, sender.fallback, sender.targets.map((target) => target.repositories.map((repo) => repo.fullName))])).toEqual([
      ["octo", "Organization", "each_repository", null, [["octo/private-repo"]]],
      ["labs", "Organization", "each_repository", "permission_missing", [["labs/firmware"], ["labs/tools"]]],
      ["alice", "User", "each_repository", null, [["alice/dotfiles"]]],
    ]);
    expect(view.totals).toMatchObject({ repositories: 4, accounts: 3 });
    expect(view.nothingServed).toEqual([{ account: "acme", app: "running-man-acme" }]);
  });
});

describe("one way of counting, over generated landscapes", () => {
  /** A small generator with a seed: the same landscapes every run. */
  const random = (seed: number) => () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const CHOICES = [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 22 }, { installationId: ACME, repoId: 24 }, { installationId: ALICE, repoId: 31 }];
  const NAMES: Record<number, string> = { 1: "octo/private-repo", 21: "acme/api", 22: "acme/web", 24: "acme/tools", 31: "alice/dotfiles" };

  test.each([1, 2, 3, 4, 5, 6])("seed %i: the header's numbers equal the sections' sums at every step", async (seed) => {
    const next = random(seed);
    const { h } = await severalAccounts();
    const add = CHOICES.filter(() => next() < 0.6);
    if (add.length) expect((await serve(h, add)).status).toBe(200);
    const hosts = fleet(h, 2);
    await hosts.pair(next() < 0.5 ? ["linux-arm64"] : ["linux-arm64", "linux-arm64"], 2);
    await hosts.pass(2 * MIN);
    await expectOneCount(h);

    const served = [1, ...add.map((entry) => entry.repoId)];
    let queued = 0;
    for (const repoId of served) {
      for (let n = Math.floor(next() * 3); n > 0; n--, queued++) h.github.queueJob(next() < 0.5 ? JOB_LABELS : X64, { repoFullName: NAMES[repoId]!, workflowName: "tests" });
      // A job for GitHub's own runners, and one for a label nobody knows: neither waits for these hosts.
      if (next() < 0.4) h.github.queueJob(["ubuntu-latest"], { repoFullName: NAMES[repoId]!, workflowName: "lint" });
      if (next() < 0.2) h.github.queueJob(["gpu-box"], { repoFullName: NAMES[repoId]!, workflowName: "train" });
    }
    await hosts.pass(70_000);
    const waitingAtFirst = await expectOneCount(h);
    expect(waitingAtFirst.totals.waiting).toBeLessThanOrEqual(queued);

    await hosts.runJobs();
    await hosts.pass(3 * MIN);
    const view = await expectOneCount(h);
    expect(view.totals.repositories).toBe(served.length);
    // A job is waiting or running, never both: what runs is no longer in a waiting figure.
    expect(view.totals.waiting + repositories(view).reduce((sum, repo) => sum + repo.running.length, 0)).toBeLessThanOrEqual(queued);

    if (add.length && next() < 0.5) {
      expect((await serve(h, [], [add[0]!.repoId])).status).toBe(200);
      await hosts.pass(2 * MIN);
      expect((await expectOneCount(h)).totals.repositories).toBe(served.length - 1);
    }
  });
});

describe("reading the landscape asks GitHub nothing", () => {
  test("ten readings of the state and of the cloud view make no request", async () => {
    const { h, hosts } = await landscape();
    await hosts.pass(2 * MIN);
    const before = h.github.log.length;
    for (let n = 0; n < 10; n++) {
      await state(h);
      await h.json(h.operator("GET", "/api/cloud"));
    }
    expect(h.github.log.length).toBe(before);
  });
});
