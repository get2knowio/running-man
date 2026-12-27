import { describe, expect, test } from "bun:test";
import { FakeGitHub } from "./fake";

describe("FakeGitHub", () => {
  test("lists only private repositories", async () => {
    const github = new FakeGitHub();
    expect((await github.listPrivateRepos()).map((r) => r.id)).toEqual([1]);
    expect((await github.getRepo(2))!.private).toBe(false);
    expect(await github.getRepo(3)).toBeNull();
  });

  test("registers, reports and deletes runners, counting every registration", async () => {
    const github = new FakeGitHub();
    const { runnerId } = await github.generateJitConfig("octo/private-repo", { name: "rm-a", labels: [] });
    expect(github.jitCalls).toHaveLength(1);
    expect(await github.getRunner("octo/private-repo", runnerId)).toMatchObject({ status: "offline", busy: false });
    github.takeJob("rm-a");
    expect(await github.getRunner("octo/private-repo", runnerId)).toMatchObject({ status: "online", busy: true });
    expect((await github.findJobForRunner("octo/private-repo", "rm-a"))!.jobId).toBe(22);
    await github.deleteRunner("octo/private-repo", runnerId);
    await github.deleteRunner("octo/private-repo", runnerId);
    expect(await github.getRunner("octo/private-repo", runnerId)).toBeNull();
  });

  test("can be made to fail and to lack access", async () => {
    const github = new FakeGitHub();
    github.failing.add("generateJitConfig");
    expect(github.generateJitConfig("octo/private-repo", { name: "rm-b", labels: [] })).rejects.toThrow("failed");
    expect((await github.checkRunnerAccess("octo/unknown")).ok).toBe(false);
  });
});

describe("fake pool methods", () => {
  test("a job arriving just before the delete makes the runner busy, and it stays", async () => {
    const github = new FakeGitHub();
    const { runnerId } = await github.generateJitConfig("o/r", { name: "rm-a", labels: [] });
    expect(await github.listRunners("o/r")).toEqual([{ id: runnerId, name: "rm-a", status: "offline", busy: false }]);
    github.beforeRetire = () => github.takeJob("rm-a");
    expect(await github.retireIdleRunner("o/r", runnerId)).toBe("busy");
    expect(await github.listRunners("o/r")).toHaveLength(1);
    expect([...(await github.findJobsForRunners("o/r", ["rm-a", "rm-b"])).keys()]).toEqual(["rm-a"]);
    github.completeJob("rm-a");
    github.beforeRetire = null;
    expect(await github.retireIdleRunner("o/r", runnerId)).toBe("retired");
    expect(await github.listRunners("o/r")).toEqual([]);
  });
});

describe("fake recovery controls", () => {
  test("holds a registration Running Man did not make, can be unreachable, and can act during a registration", async () => {
    const github = new FakeGitHub();
    const foreign = github.addForeign("rm-mac-zzzzzz");
    expect((await github.listRunners("octo/private-repo")).map((r) => r.id)).toEqual([foreign]);
    let during = 0;
    github.duringJit = () => {
      during = github.runners.size;
    };
    await github.generateJitConfig("octo/private-repo", { name: "rm-b", labels: [] });
    expect(during).toBe(2);
    github.unreachable = true;
    await expect(github.listRunners("octo/private-repo")).rejects.toThrow("failed");
  });
});

describe("fake variables, jobs, installations and billing (006)", () => {
  const REPO = "octo/private-repo";

  test("an installation of an earlier release has no access to variables, and asking costs no request", async () => {
    const github = new FakeGitHub();
    expect(await github.variableAccess()).toEqual({ ok: true, value: "none" });
    expect(await github.getVariable(REPO, "V")).toEqual({ ok: false, failure: "not_permitted" });
    expect(github.count("variableAccess")).toBe(0);
    github.grantVariables("read");
    expect(await github.variableAccess()).toEqual({ ok: true, value: "read" });
    expect(await github.getVariable(REPO, "V")).toEqual({ ok: true, value: null });
    expect(await github.setVariable(REPO, "V", "x")).toEqual({ ok: false, failure: "not_permitted" });
    expect(await github.deleteVariable(REPO, "V")).toEqual({ ok: false, failure: "not_permitted" });
    expect(github.variableWrites + github.variableDeletes).toBe(0);
  });

  test("variables are per repository, stamped when set, and counted when written or deleted", async () => {
    const github = new FakeGitHub();
    let now = 1_000;
    github.now = () => now;
    github.grantVariables("write");
    await github.setVariable(REPO, "V", '["a"]');
    now = 2_000;
    expect(await github.getVariable(REPO, "V")).toEqual({ ok: true, value: { value: '["a"]', updatedAt: 1_000 } });
    expect(await github.getVariable("octo/other", "V")).toEqual({ ok: true, value: null });
    github.changeOutside("V", "elsewhere");
    expect(github.variable("V")).toBe("elsewhere");
    expect((await github.getVariable(REPO, "V"))).toMatchObject({ value: { updatedAt: 2_000 } });
    await github.deleteVariable(REPO, "V");
    await github.deleteVariable(REPO, "V");
    expect(github.variable("V")).toBeNull();
    // What somebody did in GitHub directly is not a request of ours.
    expect([github.variableWrites, github.variableDeletes]).toEqual([1, 2]);
    expect(github.writes().map((entry) => entry.method)).toEqual(["setVariable", "deleteVariable", "deleteVariable"]);
  });

  test("a method can be made to lack permission or to be unreachable, one at a time", async () => {
    const github = new FakeGitHub();
    github.grantVariables("write");
    github.notPermitted.add("setVariable");
    github.failing.add("getVariable");
    expect(await github.setVariable(REPO, "V", "x")).toEqual({ ok: false, failure: "not_permitted" });
    expect(await github.getVariable(REPO, "V")).toEqual({ ok: false, failure: "unreachable" });
    expect(await github.deleteVariable(REPO, "V")).toEqual({ ok: true, value: null });
    github.installations[0]!.suspended = true;
    // No token for a suspended installation: the credential is what is gone, and the answer says so.
    expect(await github.deleteVariable(REPO, "V")).toEqual({ ok: false, failure: "gone", credential: true });
    expect(await github.variableAccess()).toEqual({ ok: false, failure: "gone", credential: true });
  });

  test("jobs queue with the labels they asked for, are picked up, and complete; the run follows", async () => {
    const github = new FakeGitHub();
    let now = 10_000;
    github.now = () => now;
    const first = github.queueJob(["a"]);
    const runId = github.workflowJobs.get(first)!.runId;
    const second = github.queueJob(["b"], { runId, workflowName: "release" });
    expect((await github.listRuns(REPO, { status: "queued" }))).toMatchObject({ ok: true, value: [{ id: runId, status: "queued", createdAt: 10_000 }] });
    now = 20_000;
    github.assign(first, { id: 5, name: "runner-5" });
    expect((await github.listRuns(REPO, { status: "queued" }))).toEqual({ ok: true, value: [] });
    expect((await github.listRuns(REPO, { status: "in_progress" }))).toMatchObject({ value: [{ id: runId }] });
    now = 80_000;
    github.complete(first);
    github.complete(second, "cancelled");
    expect(await github.listRuns(REPO, { completedSince: 10_000 })).toMatchObject({ value: [{ id: runId, status: "completed" }] });
    expect(await github.listRuns(REPO, { completedSince: 10_001 })).toEqual({ ok: true, value: [] });
    expect(await github.listRunJobs(REPO, runId)).toMatchObject({
      value: [
        { id: first, labels: ["a"], status: "completed", conclusion: "success", startedAt: 20_000, completedAt: 80_000, runnerId: 5, runnerName: "runner-5", runnerGroupName: "Default", workflowName: "ci" },
        { id: second, labels: ["b"], status: "completed", conclusion: "cancelled", startedAt: null, runnerId: null, workflowName: "release" },
      ],
    });
    expect(await github.listRunJobs("octo/other", runId)).toEqual({ ok: true, value: [] });
  });

  test("installations have an account, a kind, a selection and permissions; the App has an owner and what it requests", async () => {
    const github = new FakeGitHub();
    github.installations.push({ id: 9, account: "alice", accountType: "User", repositorySelection: "all", permissions: { administration: "write" }, suspended: false, htmlUrl: null });
    github.reposOf.set(9, [{ id: 30, fullName: "alice/mine", private: true }]);
    expect((await github.listInstallations())).toMatchObject({ ok: true, value: [{ id: 7, account: "octo", accountType: "Organization" }, { id: 9, account: "alice" }] });
    expect(await github.getApp()).toEqual({ ok: true, value: { slug: "running-man-test", owner: "octo", ownerType: "Organization", permissions: { administration: "write", actions: "read", metadata: "read" } } });
    expect((await github.listPrivateRepos(9)).map((repo) => repo.fullName)).toEqual(["alice/mine"]);
    expect((await github.listPrivateRepos()).map((repo) => repo.fullName)).toEqual(["octo/private-repo"]);
    expect(await github.getRepo(30)).toBeNull();
    expect((await github.checkRunnerAccess("alice/mine", 9)).ok).toBe(true);
    // Granting the permission to one installation makes the App request it; the other has not approved it.
    github.grantVariables("write", 9);
    expect(github.app.permissions.actions_variables).toBe("write");
    expect(github.installations[0]!.permissions.actions_variables).toBeUndefined();
    expect(github.log.filter((entry) => entry.installationId === 9).map((entry) => entry.method)).toEqual(["listPrivateRepos", "checkRunnerAccess"]);
  });

  test("billing usage is per organization and month, and needs the optional organization permission", async () => {
    const github = new FakeGitHub();
    const item = { date: "2026-12-01T00:00:00Z", product: "Actions", sku: "Actions Linux", quantity: 10, unitType: "minutes", grossAmount: 0.08, discountAmount: 0, netAmount: 0.08, repositoryName: "octo/private-repo" };
    github.billing.set("octo/2026-12", [item]);
    expect(await github.organizationBillingUsage("octo", 2026, 12)).toEqual({ ok: false, failure: "not_permitted" });
    github.installations[0]!.permissions.organization_administration = "read";
    expect(await github.organizationBillingUsage("octo", 2026, 12)).toEqual({ ok: true, value: [item] });
    expect(await github.organizationBillingUsage("octo", 2026, 11)).toEqual({ ok: true, value: [] });
    github.installations[0]!.accountType = "User";
    expect(await github.organizationBillingUsage("octo", 2026, 12)).toEqual({ ok: false, failure: "not_permitted" });
  });

  test("every request is logged by method, with the time", async () => {
    const github = new FakeGitHub();
    github.now = () => 42;
    github.grantVariables("write");
    await github.getVariable(REPO, "V");
    await github.listRuns(REPO, { status: "queued" });
    await github.listRunners(REPO);
    expect(github.log).toEqual([
      { method: "getVariable", at: 42 },
      { method: "listRuns", at: 42 },
      { method: "listRunners", at: 42 },
    ]);
    expect(github.count("getVariable", "listRuns")).toBe(2);
    expect(github.count()).toBe(3);
  });
  test("a workflow is dispatched only with Actions: write, only if it exists and has the trigger; its run is listed newest first by branch", async () => {
    const github = new FakeGitHub();
    let now = 1_000;
    github.now = () => now;
    const FILE = "runner-heartbeat.yml";
    // As every App is created: it may read Actions and not write.
    expect(await github.dispatchWorkflow(REPO, FILE, "main")).toEqual({ ok: false, failure: "not_permitted" });
    github.grantActions("write");
    expect(github.app.permissions.actions).toBe("write");
    expect(await github.dispatchWorkflow(REPO, FILE, "main")).toEqual({ ok: false, failure: "gone" });
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main" })).toEqual({ ok: false, failure: "gone" });
    github.addWorkflow("ci.yml", { dispatchable: false });
    expect(await github.dispatchWorkflow(REPO, "ci.yml", "main")).toEqual({ ok: false, failure: "not_dispatchable" });
    github.addWorkflow(FILE, { labels: ["self-hosted", "x"] });
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main" })).toEqual({ ok: true, value: [] });
    expect(await github.dispatchWorkflow(REPO, FILE, "main")).toEqual({ ok: true });
    const { runId, jobId } = github.dispatches[0]!;
    expect(github.workflowJobs.get(jobId)).toMatchObject({ labels: ["self-hosted", "x"], status: "queued", workflowName: FILE });
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main" })).toEqual({ ok: true, value: [{ id: runId, status: "queued", conclusion: null, event: "workflow_dispatch", createdAt: 1_000, updatedAt: 1_000 }] });
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main", status: "success" })).toEqual({ ok: true, value: [] });
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "other" })).toEqual({ ok: true, value: [] });
    now = 31_000;
    github.assign(jobId, { id: 5, name: "runner-5" });
    github.complete(jobId);
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main", status: "success" })).toEqual({ ok: true, value: [{ id: runId, status: "completed", conclusion: "success", event: "workflow_dispatch", createdAt: 1_000, updatedAt: 31_000 }] });
    // A later run that fails is the newest, and is not a success.
    now = 60_000;
    await github.dispatchWorkflow(REPO, FILE, "main");
    github.complete(github.dispatches[1]!.jobId, "failure");
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main" })).toMatchObject({ value: [{ id: github.dispatches[1]!.runId, conclusion: "failure" }] });
    expect(await github.listWorkflowRuns(REPO, FILE, { branch: "main", status: "success" })).toMatchObject({ value: [{ id: runId }] });
    // A dispatch is a write, and the only writes here.
    expect(github.writes().map((entry) => entry.method)).toEqual(["dispatchWorkflow", "dispatchWorkflow", "dispatchWorkflow", "dispatchWorkflow", "dispatchWorkflow"]);
    // The job observer sees the dispatched run like any other.
    expect(await github.listRuns(REPO, { completedSince: 0 })).toMatchObject({ value: [{ id: runId }, { id: github.dispatches[1]!.runId }] });
    expect(await github.getDefaultBranch(REPO)).toEqual({ ok: true, value: "main" });
    expect(await github.getDefaultBranch("octo/nowhere")).toEqual({ ok: false, failure: "gone" });
  });
});
