/**
 * Every figure counts every repository served (specs/014-whole-landscape, increment B; quickstart B-1 to B-6).
 * The run of research.md R1: two accounts, three repositories, two stand-in hosts, one GitHub-hosted destination.
 * SIMULATED against the in-memory GitHub: it shows what the logic does, and nothing about GitHub.
 */
import { describe, expect, test } from "bun:test";
import type { Snapshot } from "../../shared/snapshot";
import { getCloudSettings } from "../../src/db/cloud";
import { FakeUsageSource } from "../../src/usage/fake";
import { HOSTED, OWN_LABELS, VARIABLE, addDestination, cloud, cloudHarness, events, run, spend } from "../cloud-support";
import { FIRST, MIN, X64, auditRun, cloudJob, landscape, upgraded } from "../landscape-support";
import type { Harness } from "../support";
import { ACME, JOB_LABELS, serve, state, targetOf } from "../targets-support";

const widenings = (h: Harness) => events(h).filter((event) => event.type === "counting_widened");

describe("the run of the audit: two accounts, three repositories", () => {
  test("B-1: the estimate counts the cloud minutes of every repository, each repository's part listed, and the budget is compared with all of it", async () => {
    const { h, hosted } = await auditRun();
    expect((await h.operator("PUT", "/api/cloud/budget", { totalMicros: 20_000_000 })).status).toBe(200);
    const view = await spend(h);
    const entry = view.destinations.find((destination) => destination.id === hosted)!;
    // 15 minutes at the declared rate, not the first repository's 5.
    expect(entry.estimate).toMatchObject({ jobs: 2, minutes: 15, valueMicros: 15 * HOSTED.rateMicrosPerMinute });
    expect(entry.figure).toMatchObject({ basis: "estimate", minutes: 15, valueMicros: 75_000 });
    expect(entry.observedByRepository).toEqual([
      { repository: FIRST, account: "octo", jobs: 1, minutes: 5, valueMicros: 25_000 },
      { repository: "acme/web", account: "acme", jobs: 1, minutes: 10, valueMicros: 50_000 },
    ]);
    expect(entry.observedByWorkflow).toEqual([{ name: "build", jobs: 2, minutes: 15, valueMicros: 75_000 }]);
    expect(view.total).toMatchObject({ valueMicros: 75_000, minutes: 15, includesEstimate: true, incomplete: false });
    expect(view.budgets).toEqual([expect.objectContaining({ budget: "total", figureMicros: 75_000, budgetMicros: 20_000_000 })]);
    // No one repository is named for the page: three are counted, each from when it was first looked at.
    expect(view.repository).toBeNull();
    expect(view.counted.map((repo) => [repo.repository, repo.served, repo.completeSince !== null, repo.behindSince])).toEqual([
      [FIRST, true, true, null],
      ["acme/api", true, true, null],
      ["acme/web", true, true, null],
    ]);
    expect(view.missing).toEqual([]);
    // The summary on the dashboard is the same figure.
    const snapshot = await state(h);
    expect(snapshot.cloud!.spend).toMatchObject({ totalMicros: 75_000, budgetMicros: 20_000_000, incomplete: false, repositoriesCounted: 3 });
  });

  test("B-2: three jobs waiting more than two minutes, each with its repository; the card and the repositories table count the same", async () => {
    const { h } = await auditRun();
    const view = await cloud(h);
    expect(view.unserved).toBe(3);
    expect(view.unservedJobs.map((job) => [job.repository, job.workflowName, job.noHostOffers])).toEqual([
      [FIRST, "x64 tests", true],
      ["acme/api", "x64 tests", true],
      ["acme/web", "x64 tests", true],
    ]);
    for (const job of view.unservedJobs) expect(job.url).toContain(`https://github.com/${job.repository}/`);
    expect(view.waitingByRepository).toEqual([
      { repository: FIRST, waiting: 1 },
      { repository: "acme/api", waiting: 1 },
      { repository: "acme/web", waiting: 1 },
    ]);
    // The rows of the table say 1 and 2: the same jobs, counted by the same rule.
    const snapshot = await state(h);
    expect(snapshot.targets.map((target) => [target.account, target.waiting])).toEqual([["octo", 1], ["acme", 2]]);
    expect(snapshot.targets.reduce((sum, target) => sum + target.waiting, 0)).toBe(view.waitingByRepository.reduce((sum, entry) => sum + entry.waiting, 0));
    expect(snapshot.cloud!.unserved).toBe(3);
    // Observation is said per repository, and requests per installation.
    expect(view.observation.repositories.map((repo) => repo.repository)).toEqual([FIRST, "acme/api", "acme/web"]);
    expect(view.observation.repositories.every((repo) => repo.completeSince !== null && repo.behindSince === null)).toBe(true);
    expect(view.observation.installations.map((entry) => entry.account)).toEqual(["octo", "acme"]);
    expect(view.observation.installations.every((entry) => entry.requestsThisHour > 0 && entry.requestsThisHour < entry.requestsLimit)).toBe(true);
  });

  test("counting every repository asks GitHub for nothing more: the pages are built from what the observer stored", async () => {
    const { h } = await auditRun();
    const before = h.github.log.length;
    for (const path of ["/api/state", "/api/cloud", "/api/cloud/spend"]) expect((await h.operator("GET", path)).status).toBe(200);
    expect(h.github.log.length).toBe(before);
  });

  test("a job waiting for own runners in a second repository is counted as waiting for them, and named", async () => {
    const { h, hosts } = await landscape();
    // Both hosts busy with nothing: stop them taking it by asking for a label set they carry while GitHub hands it to nobody.
    const job = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web", workflowName: "deploy" });
    await hosts.pass(4 * MIN);
    const view = await cloud(h);
    expect(view.availability.waiting).toBe(1);
    expect(view.availability.oldestWaitingSince).toBe(h.github.workflowJobs.get(job)!.createdAt);
    expect(view.unservedJobs.map((entry) => [entry.repository, entry.askedFor, entry.eligible.length > 0])).toEqual([["acme/web", "own", true]]);
    // The hint to use the switch is not given for it: the switch acts on the first repository only, and would not move it.
    expect(view.warnings.filter((warning) => warning.code === "cloud_would_help" && warning.reason === "own_job_waiting")).toEqual([]);
    expect(view.repository).toBe(FIRST);
  });

  test("B-3: own runners, 2 jobs as the headline, and by host counts both repositories", async () => {
    const { h } = await auditRun();
    const own = (await spend(h)).ownRunners;
    const all = own.all!;
    expect(all.repositories.map((repo) => [repo.repository, repo.jobs])).toEqual([[FIRST, 1], ["acme/api", 1], ["acme/web", 0]]);
    expect(own.jobs).toBe(2);
    expect(own.minutes).toBe(all.total.minutes);
    expect(own.minutes).toBe(all.repositories.reduce((sum, repo) => sum + repo.minutes, 0));
    expect(own.byHost.reduce((sum, line) => sum + line.jobs, 0)).toBe(2);
    expect(own.byHost.reduce((sum, line) => sum + line.minutes, 0)).toBe(own.minutes);
    expect(all.incomplete).toBe(false);
    expect(own.completeSince).toBe(Math.max(...all.repositories.map((repo) => repo.completeSince!)));
  });

  test("that more is counted is written down once, when a second repository is first counted, and never again", async () => {
    const { h, hosts } = await auditRun();
    const written = widenings(h);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ cause: "system", by: null });
    // Written when the second repository was first served: nothing of it had been observed, so nothing rose.
    expect(written[0]!.detail).toEqual({
      period: expect.stringMatching(/^\d{4}-\d{2}$/),
      repositories: 3,
      repositoriesServed: 3,
      beforeMicros: null,
      afterMicros: null,
      heldBudgets: [],
      heldExcessMicros: [],
      heldUntilMicros: [],
      noticedAt: expect.any(Number),
      // Written once each of the three had been looked at completely.
      afterFirstLook: true,
      repositoriesLookedAt: 3,
      repositoriesNotLookedAt: 0,
    });
    expect(JSON.stringify(written[0]!.detail)).not.toContain("acme");
    await hosts.pass(10 * MIN);
    expect(widenings(h)).toHaveLength(1);
    // The page says a figure rose only where one did.
    expect((await spend(h)).countingWidenedAt).toBeNull();
  });
});

describe("the upgrade: a database in which only the first repository was counted", () => {
  test("B-4: a budget the wider figure carries past its amount is recorded once and switches nothing back", async () => {
    // The first repository's 5 minutes are $0.025; with the second repository's 10, $0.075.
    const { h, hosts } = await upgraded(60_000);
    await hosts.pass(3 * MIN);
    const written = widenings(h);
    expect(written).toHaveLength(1);
    expect(written[0]!.detail).toMatchObject({ repositories: 3, beforeMicros: 25_000, afterMicros: 75_000, heldBudgets: ["total"] });
    // The thresholds are recorded, each once, at the wider figure.
    const crossed = events(h).filter((event) => event.type === "threshold_crossed");
    expect(crossed.map((event) => [event.detail.budget, event.detail.threshold, event.detail.figureMicros])).toEqual([["total", 50, 75_000], ["total", 80, 75_000], ["total", 100, 75_000]]);
    // Nothing was switched back by it: the variable is as it was, and no action is recorded.
    expect(h.github.variable()).toBe(JSON.stringify(HOSTED.labels));
    expect(events(h).filter((event) => event.type === "budget_switch_back")).toEqual([]);
    expect(h.github.variableDeletes).toBe(0);
    const view = await cloud(h);
    expect(view.state.kind).toBe("destination");
    const warning = view.warnings.find((entry) => entry.code === "over_budget")!;
    expect(warning).toMatchObject({ budget: "total", figureMicros: 75_000, budgetMicros: 60_000, acted: false, sinceCounting: h.db.query<{ at: number }, []>("SELECT at FROM cloud_events WHERE type = 'counting_widened'").get()!.at });
    // And it stays so for the rest of the period, however often the tick runs.
    await hosts.pass(15 * MIN);
    expect(widenings(h)).toHaveLength(1);
    expect(events(h).filter((event) => event.type === "threshold_crossed")).toHaveLength(3);
    expect(h.github.variable()).toBe(JSON.stringify(HOSTED.labels));
    const page = await spend(h);
    expect(page.total.valueMicros).toBe(75_000);
    expect(page.countingWidenedAt).toBe(h.db.query<{ at: number }, []>("SELECT at FROM cloud_events WHERE type = 'counting_widened'").get()!.at);
  });

  test("a budget that was not reached by the wider count still acts when spend reaches it afterwards", async () => {
    const { h, hosts } = await upgraded(100_000);
    await hosts.pass(3 * MIN);
    expect(widenings(h)[0]!.detail).toMatchObject({ beforeMicros: 25_000, afterMicros: 75_000, heldBudgets: [] });
    expect(h.github.variable()).toBe(JSON.stringify(HOSTED.labels));
    // Ten more minutes in a second repository: $0.125 of $0.10. The budget action is what it always was.
    await cloudJob(h, hosts, "acme/api", 10, 9003);
    await hosts.pass(8 * MIN);
    expect(events(h).filter((event) => event.type === "budget_switch_back")).toHaveLength(1);
    expect(h.github.variable()).toBeNull();
  });

  test("a budget the first repository alone had already reached is not held back: the action is as before the upgrade", async () => {
    const { h, hosts } = await upgraded(20_000);
    await hosts.pass(3 * MIN);
    expect(widenings(h)[0]!.detail).toMatchObject({ heldBudgets: [] });
    expect(events(h).filter((event) => event.type === "budget_switch_back")).toHaveLength(1);
    expect(h.github.variable()).toBeNull();
  });
});

describe("a total that cannot be complete says so, and names what is missing", () => {
  test("B-5: a repository whose observation is behind marks the estimate incomplete and is named", async () => {
    const { h, hosts } = await auditRun();
    expect((await spend(h)).total.incomplete).toBe(false);
    // GitHub limits the organization's installation: its repositories cannot be looked at.
    h.github.rateLimitedFor.add(ACME);
    await hosts.pass(4 * MIN);
    const view = await spend(h);
    expect(view.missing.map((gap) => [gap.kind, gap.kind === "observation_behind" ? gap.repository : null])).toEqual([
      ["observation_behind", "acme/api"],
      ["observation_behind", "acme/web"],
    ]);
    expect(view.total).toMatchObject({ valueMicros: 75_000, incomplete: true, unknownParts: [] });
    expect((await state(h)).cloud!.spend).toMatchObject({ totalMicros: 75_000, incomplete: true });
    expect(view.ownRunners.all!.incomplete).toBe(true);
    expect(view.ownRunners.behindSince).not.toBeNull();
    const warning = (await cloud(h)).warnings.find((entry) => entry.code === "observation_behind")!;
    expect(warning).toMatchObject({ repositories: ["acme/api", "acme/web"] });
    // It answers again: nothing is missing any more.
    h.github.rateLimitedFor.delete(ACME);
    await hosts.pass(8 * MIN);
    expect((await spend(h)).missing).toEqual([]);
    expect((await spend(h)).total.incomplete).toBe(false);
  });

  test("one repository served follows the same rule: behind, its estimate reads incomplete and it is named; caught up, it does not", async () => {
    const h = await cloudHarness();
    await addDestination(h, HOSTED);
    const job = h.github.queueJob(HOSTED.labels, { workflowName: "build" });
    h.github.assign(job, { id: 9001, name: "GitHub Actions 9001" });
    await run(h, 5 * MIN, 10_000);
    h.github.complete(job);
    await run(h, 3 * MIN, 10_000);
    const before = await spend(h);
    expect(before.counted.map((repo) => repo.repository)).toEqual([FIRST]);
    expect(before.missing).toEqual([]);
    expect(before.total).toMatchObject({ valueMicros: 25_000, incomplete: false });
    // A matrix of 101 jobs in one run: GitHub hands over one page of 100, and the repository's jobs are not all seen.
    const first = h.github.queueJob(OWN_LABELS);
    const runId = h.github.workflowJobs.get(first)!.runId;
    const rest = Array.from({ length: 100 }, () => h.github.queueJob(OWN_LABELS, { runId }));
    await run(h, MIN, 10_000);
    const view = await spend(h);
    expect(view.ownRunners.behindSince).not.toBeNull();
    expect(view.missing).toEqual([{ kind: "observation_behind", repository: FIRST, since: view.ownRunners.behindSince! }]);
    // The figure is the one it was, and no longer stands as the whole of it: here and on the dashboard.
    expect(view.total).toMatchObject({ valueMicros: 25_000, incomplete: true, unknownParts: [] });
    expect((await state(h)).cloud!.spend).toMatchObject({ totalMicros: 25_000, incomplete: true, missing: view.missing });
    for (const id of [first, ...rest]) h.github.complete(id);
    h.github.workflowJobs.delete(rest.at(-1)!);
    await run(h, 2 * MIN, 10_000);
    expect((await spend(h)).missing).toEqual([]);
    expect((await spend(h)).total.incomplete).toBe(false);
  });

  test("a repository served and not looked at yet is named until it has been", async () => {
    const { h, hosts } = await landscape();
    expect((await serve(h, [{ installationId: ACME, repoId: 24 }])).status).toBe(200);
    // GitHub limits the organization's installation before the new repository has been looked at once.
    h.github.rateLimitedFor.add(ACME);
    await hosts.pass(2 * MIN);
    const view = await spend(h);
    expect(view.missing).toContainEqual({ kind: "not_observed_yet", repository: "acme/tools" });
    expect(view.total.incomplete).toBe(true);
    expect(view.counted.find((repo) => repo.repository === "acme/tools")).toMatchObject({ served: true, completeSince: null });
    h.github.rateLimitedFor.delete(ACME);
    await hosts.pass(12 * MIN);
    expect((await spend(h)).missing).toEqual([]);
  });

  test("GitHub's figures are read for the first repository's account only: minutes seen in another account's repository are named as not in them", async () => {
    const github = new FakeUsageSource();
    const { h, hosts, hosted } = await auditRun({ usageSources: { github_billing: github, http_json: new FakeUsageSource() } });
    // What GitHub reports for the account that owns the first repository: its 5 minutes.
    github.reports("*", { minutes: 5, valueMicros: 25_000 });
    expect((await h.operator("PUT", "/api/cloud/github-usage", { via: "installation" })).status).toBe(200);
    await hosts.pass(2 * MIN);
    const view = await spend(h);
    const entry = view.destinations.find((destination) => destination.id === hosted)!;
    // The reported figure is the account's own, and is not added to.
    expect(entry.figure).toMatchObject({ basis: "reported", source: "github_billing", valueMicros: 25_000 });
    expect(entry.account).toBe("octo");
    expect(view.missing).toEqual([
      { kind: "account_not_read", destinationId: hosted, name: HOSTED.name, readFor: "octo", accounts: ["acme"], repositories: ["acme/web"], jobs: 1, minutes: 10, valueMicros: 50_000 },
    ]);
    expect(view.total).toMatchObject({ valueMicros: 25_000, incomplete: true });
    expect((await state(h)).cloud!.spend.incomplete).toBe(true);
    // Which account is asked has not changed in this increment: one reading, for one account.
    expect(github.calls.every((call) => call.destinationId === hosted)).toBe(true);
  });
});

describe("registrations, in every place runners are registered", () => {
  test("B-6: a registration that looks like ours in the organization's runner group is listed as not ours, with a link to the organization's runners", async () => {
    const { h, hosts } = await landscape();
    const group = targetOf(h, "acme").runnerGroupId!;
    h.github.runners.set(990_001, { id: 990_001, name: "rm-stray-build-0a1b2c", labels: JOB_LABELS, repoFullName: "", org: "acme", groupId: group, status: "offline", busy: false });
    h.github.addForeign("rm-stray-first-3d4e5f", FIRST, 990_002);
    await hosts.pass(2 * MIN);
    const snapshot = (await state(h)) as Snapshot;
    for (const host of snapshot.hosts) {
      expect(host.recovery.unrecognised.registrations).toEqual([
        { name: "rm-stray-first-3d4e5f", settingsUrl: `https://github.com/${FIRST}/settings/actions/runners` },
        { name: "rm-stray-build-0a1b2c", settingsUrl: "https://github.com/organizations/acme/settings/actions/runners" },
      ]);
      // Looked for, and counted: not written as none without looking.
      expect(host.counts.github).toMatchObject({ unrecognised: 2 });
    }
    // Nothing of it was touched.
    expect(h.github.runners.has(990_001)).toBe(true);
    expect(h.github.runners.has(990_002)).toBe(true);
    expect(h.github.deleteCalls).not.toContain(990_001);
  });

  test("after a revocation, a registration left in the organization's group has its status read from the group's listing and links to the organization", async () => {
    const { h, hosts } = await landscape();
    const paired = hosts.hosts()[0]!;
    const mine = h.db
      .query<{ name: string; github_runner_id: number }, [string, string]>("SELECT name, github_runner_id FROM runners WHERE host_id = ? AND target_id = ? AND ended_at IS NULL AND github_runner_id IS NOT NULL")
      .all(paired.hostId, targetOf(h, "acme").id);
    expect(mine.length).toBeGreaterThan(0);
    // GitHub does not let the registrations go: they stay listed after the host is revoked.
    h.github.failing.add("deleteRunner");
    h.github.failing.add("retireIdleRunner");
    expect((await h.operator("POST", `/api/hosts/${paired.hostId}/revoke`, { confirm: true })).status).toBe(200);
    await hosts.pass(2 * MIN, [paired.hostId]);
    const revocation = ((await state(h)) as Snapshot).lastRevocation!;
    const left = revocation.outstanding.filter((entry) => mine.some((runner) => runner.name === entry.runnerName));
    expect(left.length).toBeGreaterThan(0);
    for (const entry of left) {
      expect(entry.settingsUrl).toBe("https://github.com/organizations/acme/settings/actions/runners");
      expect(entry.githubStatus).not.toBe("unknown");
    }
  });
});

describe("the cloud tick runs for whatever is served", () => {
  test("with the first repository's App gone, the other repositories are still looked at and counted; the switch is not acted on", async () => {
    const { h, hosts, hosted } = await landscape();
    await cloudJob(h, hosts, "acme/web", 4, 9002);
    await hosts.pass(6 * MIN);
    const before = (await spend(h)).destinations.find((destination) => destination.id === hosted)!.estimate.minutes;
    expect(before).toBe(4);
    // The App the first repository is reached through is removed here: no repository is "connected" any more.
    h.credentials.removeApp(h.credentials.apps()[0]!.id, "alice");
    expect(h.credentials.status().installed).toBe(false);
    const requests = h.github.log.length;
    const variableReads = h.github.count("getVariable");
    await cloudJob(h, hosts, "acme/api", 6, 9003);
    h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    await hosts.pass(8 * MIN);
    // The organization's repositories went on being observed, through their own installation.
    const observed = h.github.log.slice(requests).filter((request) => request.method === "listRuns");
    expect(observed.length).toBeGreaterThan(0);
    expect([...new Set(observed.map((request) => request.installationId))]).toEqual([ACME]);
    const view = await spend(h);
    expect(view.destinations.find((destination) => destination.id === hosted)!.estimate).toMatchObject({ jobs: 2, minutes: 10 });
    expect((await cloud(h)).unservedJobs.map((job) => job.repository)).toEqual(["acme/api"]);
    // The switch is the first repository's: without it nothing is read, written or switched.
    expect(h.github.count("getVariable")).toBe(variableReads);
    expect(h.github.writes().filter((request) => request.at > 0 && (request.method === "setVariable" || request.method === "deleteVariable"))).toEqual([]);
    expect(getCloudSettings(h.db).pending).toBeNull();
  });
});

describe("a run that is not known", () => {
  test("an interrupted job that is not known links to where it can be looked for, never to an address with no repository in it", async () => {
    const { h } = await landscape();
    // A runner of the organization's group that may have had a job when it was lost: its repository is not known.
    const group = h.db.query<{ id: string }, [string]>("SELECT id FROM runners WHERE target_id = ? AND repo_id = 0 LIMIT 1").get(targetOf(h, "acme").id)!;
    h.db.run("UPDATE runners SET job_may_be_interrupted = 1 WHERE id = ?", [group.id]);
    const record = await h.json(h.operator("GET", `/api/runners/${group.id}`));
    expect(record.runner.interruption.run).toEqual({ known: false, runsUrl: "https://github.com/acme" });
    // Once its job's repository is known, that repository's runs.
    h.db.run("UPDATE runners SET job_repo_id = 21, job_repo_full_name = 'acme/api' WHERE id = ?", [group.id]);
    expect((await h.json(h.operator("GET", `/api/runners/${group.id}`))).runner.interruption.run).toEqual({ known: false, runsUrl: "https://github.com/acme/api/actions" });
    // A repository's own runner is as before.
    const own = h.db.query<{ id: string }, []>("SELECT id FROM runners WHERE repo_id = 1 LIMIT 1").get()!;
    h.db.run("UPDATE runners SET job_may_be_interrupted = 1 WHERE id = ?", [own.id]);
    expect((await h.json(h.operator("GET", `/api/runners/${own.id}`))).runner.interruption.run).toEqual({ known: false, runsUrl: `https://github.com/${FIRST}/actions` });
  });
});
