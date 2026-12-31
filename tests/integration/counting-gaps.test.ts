/**
 * A total is never shown as complete while a repository it counts is not being looked at, and nothing is said to
 * be able to act when it cannot (specs/014-whole-landscape, increment B; review findings 3, 6 and 7).
 * SIMULATED against the in-memory GitHub: it shows what the logic does, and nothing about GitHub.
 */
import { describe, expect, test } from "bun:test";
import { buildCloudEvidence } from "../../src/core/cloud-evidence";
import { writeCloud } from "../../src/db/cloud";
import { FakeUsageSource } from "../../src/usage/fake";
import { HOSTED, VARIABLE, addDestination, cloud, events, refresh, spend } from "../cloud-support";
import { FIRST, MIN, X64, auditRun, cloudJob, landscape, upgraded } from "../landscape-support";
import { createHarness, selectRepo } from "../support";
import { ACME, fleet, state } from "../targets-support";

describe("finding 3: a repository served and not being looked at marks the total", () => {
  test("(a) the first repository's App is removed: it is named, the total reads incomplete, and nothing of it is listed as waiting", async () => {
    const { h, hosts } = await landscape();
    await cloudJob(h, hosts, "acme/web", 4, 9002);
    h.github.queueJob(X64, { repoFullName: FIRST, workflowName: "x64 tests" });
    await hosts.pass(6 * MIN);
    expect((await spend(h)).total).toMatchObject({ valueMicros: 20_000, incomplete: false });
    expect((await cloud(h)).unservedJobs.map((job) => job.repository)).toEqual([FIRST]);
    h.credentials.removeApp(h.credentials.apps()[0]!.id, "alice");
    // A cloud job runs in the first repository meanwhile: nobody can see it.
    await cloudJob(h, hosts, FIRST, 10, 9012);
    await hosts.pass(10 * MIN);
    const view = await spend(h);
    expect(view.missing).toEqual([{ kind: "not_looked_at", repository: FIRST, reason: "app_not_installed" }]);
    expect(view.total).toMatchObject({ valueMicros: 20_000, incomplete: true });
    expect((await state(h)).cloud!.spend).toMatchObject({ totalMicros: 20_000, incomplete: true });
    const page = await cloud(h);
    expect(page.notLookedAt).toEqual([{ repository: FIRST, reason: "app_not_installed" }]);
    expect(page.warnings).toContainEqual({ code: "not_looked_at", repositories: [{ repository: FIRST, reason: "app_not_installed" }] });
    // What was last seen waiting in it says nothing about now.
    expect(page.unservedJobs).toEqual([]);
    expect(page.waitingByRepository.map((entry) => entry.repository)).toEqual(["acme/api", "acme/web"]);
    expect(page.observation.repositories.map((entry) => entry.repository)).toEqual(["acme/api", "acme/web"]);
  });

  test("(b) an account's installation is suspended: its repositories are named, the total reads incomplete, and their waiting jobs are not listed", async () => {
    const { h, hosts } = await landscape();
    await cloudJob(h, hosts, "acme/web", 4, 9002);
    h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    await hosts.pass(6 * MIN);
    expect((await cloud(h)).unservedJobs.map((job) => job.repository)).toEqual(["acme/api"]);
    const suspendedAt = h.clock.now();
    h.github.installations.find((entry) => entry.id === ACME)!.suspended = true;
    await cloudJob(h, hosts, "acme/web", 20, 9013);
    await hosts.pass(20 * MIN);
    expect((await state(h)).targets.map((target) => [target.account, target.state])).toEqual([["octo", "serving"], ["acme", "suspended"]]);
    const view = await spend(h);
    // Since when: the time the account's record has for it, which is after the jobs were queued and not after now.
    const since = h.db.query<{ at: number }, []>("SELECT unreachable_since AS at FROM targets WHERE unreachable_reason = 'suspended'").get()!.at;
    expect(since).toBeGreaterThanOrEqual(suspendedAt);
    expect(since).toBeLessThanOrEqual(h.clock.now());
    expect(view.missing).toEqual([
      { kind: "not_looked_at", repository: "acme/api", reason: "installation_suspended", since },
      { kind: "not_looked_at", repository: "acme/web", reason: "installation_suspended", since },
    ]);
    expect((await cloud(h)).notLookedAt).toEqual([
      { repository: "acme/api", reason: "installation_suspended", since },
      { repository: "acme/web", reason: "installation_suspended", since },
    ]);
    expect((await state(h)).landscape!.senders.flatMap((sender) => sender.targets.flatMap((target) => target.repositories)).map((repo) => [repo.fullName, repo.notLookedAtSince])).toEqual([
      [FIRST, undefined],
      ["acme/api", since],
      ["acme/web", since],
    ]);
    expect(view.total).toMatchObject({ valueMicros: 20_000, incomplete: true });
    expect((await state(h)).cloud!.spend.incomplete).toBe(true);
    const page = await cloud(h);
    expect(page.warnings).toContainEqual({
      code: "not_looked_at",
      repositories: [{ repository: "acme/api", reason: "installation_suspended", since }, { repository: "acme/web", reason: "installation_suspended", since }],
    });
    expect(page.unservedJobs).toEqual([]);
    expect(page.unserved).toBe(0);
    expect(page.waitingByRepository).toEqual([{ repository: FIRST, waiting: 0 }]);
    // It answers again: the minutes that ran meanwhile are found, and nothing is missing.
    h.github.installations.find((entry) => entry.id === ACME)!.suspended = false;
    await hosts.pass(20 * MIN);
    const after = await spend(h);
    expect(after.missing).toEqual([]);
    expect(after.total).toMatchObject({ valueMicros: 120_000, incomplete: false });
    expect((await cloud(h)).unservedJobs.map((job) => job.repository)).toEqual(["acme/api"]);
  });

  test("(c) GitHub's figure was read for the first repository's account, and that App is removed: other accounts' minutes are still named as not in it", async () => {
    const github = new FakeUsageSource();
    const { h, hosts, hosted } = await auditRun({ usageSources: { github_billing: github, http_json: new FakeUsageSource() } });
    github.reports("*", { minutes: 5, valueMicros: 25_000 });
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" })).status).toBe(200);
    await hosts.pass(2 * MIN);
    expect((await spend(h)).missing.map((gap) => gap.kind)).toEqual(["account_not_read"]);
    h.credentials.removeApp(h.credentials.apps()[0]!.id, "alice");
    await cloudJob(h, hosts, "acme/api", 6, 9003);
    await hosts.pass(4 * MIN);
    const view = await spend(h);
    expect(view.destinations.find((entry) => entry.id === hosted)!.figure).toMatchObject({ basis: "reported", valueMicros: 25_000 });
    expect(view.missing).toEqual([
      { kind: "account_not_read", destinationId: hosted, name: HOSTED.name, readFor: "octo", accounts: ["acme"], repositories: ["acme/api", "acme/web"], jobs: 2, minutes: 16, valueMicros: 80_000 },
    ]);
    expect(view.total).toMatchObject({ valueMicros: 25_000, incomplete: true });
    expect((await state(h)).cloud!.spend.incomplete).toBe(true);
  });

  test("the oldest look among the repositories served is the estimate's time, not the newest", async () => {
    const { h, hosts, hosted } = await auditRun();
    // The organization's repositories cannot be looked at for a while; the first one goes on being looked at.
    h.github.rateLimitedFor.add(ACME);
    await hosts.pass(3 * MIN);
    const seen = new Map(h.db.query<{ repo_id: number; at: number }, []>("SELECT repo_id, MAX(last_seen_at) AS at FROM job_observations GROUP BY repo_id").all().map((row) => [row.repo_id, row.at]));
    const oldest = Math.min(...seen.values());
    expect(oldest).toBeLessThan(Math.max(...seen.values()));
    const view = await spend(h);
    expect(view.ownRunners.observedAt).toBe(oldest);
    expect(view.destinations.find((entry) => entry.id === hosted)!.estimate.observedAt).toBe(oldest);
  });
});

describe("finding 6: one repository, and its App is removed", () => {
  async function removed() {
    const h = createHarness();
    await selectRepo(h);
    h.github.grantVariables("write");
    await refresh(h);
    await addDestination(h, HOSTED);
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await hosts.pass(3 * MIN);
    await cloudJob(h, hosts, FIRST, 10, 9001);
    await hosts.pass(8 * MIN);
    h.github.changeOutside(VARIABLE, JSON.stringify(HOSTED.labels));
    await hosts.pass(3 * MIN);
    writeCloud(h.db, { budgetTotalMicros: 40_000, budgetAction: "switch_back" });
    h.credentials.removeApp(h.credentials.apps()[0]!.id, "alice");
    return { h, hosts };
  }

  test("the warning does not say the budget action can act, the attempt is not repeated, and what blocks it is said once", async () => {
    const { h, hosts } = await removed();
    const requests = h.github.log.filter((request) => request.method.endsWith("Variable")).length;
    await hosts.pass(20 * MIN);
    const warning = (await cloud(h)).warnings.find((entry) => entry.code === "over_budget")!;
    expect(warning).toMatchObject({ budget: "total", figureMicros: 50_000, budgetMicros: 40_000, acted: false, canAct: false });
    // Nothing was tried: no wait for a next attempt was ever set, and the variable was neither read nor written.
    expect(h.core.cloud.budgetRetryAt).toBe(0);
    expect(h.github.log.filter((request) => request.method.endsWith("Variable")).length).toBe(requests);
    expect(h.github.variable()).toBe(JSON.stringify(HOSTED.labels));
    expect(events(h).filter((event) => event.type === "budget_switch_back")).toEqual([]);
    const said = h.logs.map((line) => JSON.parse(line)).filter((line) => line.message === "cloud_budget_action_blocked");
    expect(said).toEqual([expect.objectContaining({ level: "warn", budget: "total", reason: "no_repository_connected" })]);
  });

  test("its figures are not shown as complete: nobody is looking at it", async () => {
    const { h, hosts } = await removed();
    await hosts.pass(2 * MIN);
    const view = await spend(h);
    expect(view.repository).toBe(FIRST);
    expect(view.missing).toEqual([{ kind: "not_looked_at", repository: FIRST, reason: "app_not_installed" }]);
    expect(view.total).toMatchObject({ valueMicros: 50_000, incomplete: true });
    expect((await cloud(h)).notLookedAt).toEqual([{ repository: FIRST, reason: "app_not_installed" }]);
  });
});

describe("finding 7: the redacted evidence adds up, and gives what the record of the wider count holds", () => {
  test("the jobs listed are those of every repository counted, each by a placeholder, and their minutes are the estimate's", async () => {
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    const evidence = buildCloudEvidence(h.core, 0, false) as any;
    const stored = h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM job_observations").get()!.n;
    expect(evidence.jobs).toHaveLength(stored);
    expect(new Set(evidence.jobs.map((job: any) => job.repository))).toEqual(new Set(["repository-1", "repository-2", "repository-3"]));
    const cloudMinutes = evidence.jobs.filter((job: any) => job.askedFor === "destination-1").reduce((sum: number, job: any) => sum + (job.minutes ?? 0), 0);
    expect(cloudMinutes).toBe(15);
    expect(evidence.spend.destinations[0].estimate).toEqual({ jobs: 2, minutes: 15, valueMicros: 75_000 });
    expect(evidence.spend).toMatchObject({ repositoriesCounted: 3, missing: [] });
    // No repository, account or destination is named.
    const text = JSON.stringify(evidence);
    for (const name of ["acme", "octo", "private-repo", HOSTED.name]) expect(text).not.toContain(name);
    expect(evidence.changes.find((change: any) => change.type === "counting_widened").detail).toEqual({
      period: evidence.period,
      repositories: 3,
      repositoriesServed: 3,
      beforeMicros: 25_000,
      afterMicros: 75_000,
      heldBudgets: ["total"],
      heldExcessMicros: [50_000],
      heldUntilMicros: [110_000],
      noticedAt: expect.any(Number),
      afterFirstLook: true,
      repositoriesLookedAt: 3,
      repositoriesNotLookedAt: 0,
    });
  });

  test("a destination's budget in the record is given by the destination's placeholder; with names, by what it is", async () => {
    const { h, hosts } = await upgraded(60_000, {}, ({ h, hosted }) => h.db.run("UPDATE cloud_destinations SET budget_micros = 70000 WHERE id = ?", [hosted]));
    await hosts.pass(3 * MIN);
    const record = (names: boolean) => (buildCloudEvidence(h.core, 0, names) as any).changes.find((change: any) => change.type === "counting_widened").detail;
    expect(record(false)).toMatchObject({ heldBudgets: ["total", "destination-1"], heldExcessMicros: [50_000, 50_000], heldUntilMicros: [110_000, 120_000] });
    expect(record(true)).toMatchObject({ heldBudgets: ["total", HOSTED.name] });
    const named = buildCloudEvidence(h.core, 0, true) as any;
    expect(new Set(named.jobs.map((job: any) => job.repository))).toEqual(new Set([FIRST, "acme/api", "acme/web"]));
    // Whoever acted is "operator" all the same.
    expect(JSON.stringify(named)).not.toContain("alice");
  });
});
