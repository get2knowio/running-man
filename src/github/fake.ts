/** In-memory `GitHubPort` for tests. */
import { variableAccessOf } from "../../shared/cloud";
import {
  MISSING_REPOSITORY,
  type AccessResult,
  type AppInfo,
  type BillingUsageItem,
  type DispatchResult,
  type GitHubRefusal,
  type GitHubPort,
  type GitHubResult,
  type InstallationInfo,
  type JobMatch,
  type ListedJob,
  type ListedRun,
  type RepoInfo,
  type RunFilter,
  type RunnerStatus,
  type VariableValue,
  type WorkflowRun,
} from "./client";

/** The installation the test support connects. */
export const FAKE_INSTALLATION = 7;
const RUNNER_PERMISSIONS = { administration: "write", actions: "read", metadata: "read" };

export interface FakeRun extends ListedRun {
  repoFullName: string;
  /** Set for a run of a workflow file the fake knows: a dispatched run. */
  workflowFile?: string;
  branch?: string;
  conclusion?: string | null;
  updatedAt?: number;
  /** What started it. A run of a workflow file is a dispatched one unless the test says otherwise. */
  event?: string;
}

/** A workflow file in a repository, as far as dispatching cares. */
export interface FakeWorkflow {
  /** Whether it has a `workflow_dispatch` trigger. */
  dispatchable: boolean;
  /** What its one job asks for. */
  labels: string[];
}

export interface FakeJob extends ListedJob {
  repoFullName: string;
}

export interface LoggedRequest {
  method: keyof GitHubPort;
  at: number;
  /** Set when the request named an installation rather than using the one in use. */
  installationId?: number;
}

/** Requests that change something on GitHub's side. */
const WRITES: ReadonlySet<keyof GitHubPort> = new Set(["generateJitConfig", "deleteRunner", "retireIdleRunner", "setVariable", "deleteVariable", "dispatchWorkflow"]);

export interface FakeRunner extends RunnerStatus {
  name: string;
  labels: string[];
  repoFullName: string;
}

export class FakeGitHub implements GitHubPort {
  repos: RepoInfo[] = [
    { id: 1, fullName: "octo/private-repo", private: true },
    { id: 2, fullName: "octo/public-repo", private: false },
  ];
  access: AccessResult = { ok: true, missing: [] };
  runners = new Map<number, FakeRunner>();
  jobs = new Map<string, JobMatch>();
  /** Every JIT registration request, in order. */
  jitCalls: Array<{ repoFullName: string; name: string; labels: string[] }> = [];
  deleteCalls: number[] = [];
  listCalls = 0;
  repoCalls = 0;
  /** Every attempt to withdraw a registration, in order. */
  retireCalls: Array<{ repoFullName: string; runnerId: number }> = [];
  /** Runs just before a registration is withdrawn, to script a job arriving at that moment. */
  beforeRetire: ((runner: FakeRunner) => void) | null = null;
  /** Method names that should currently fail. */
  failing = new Set<keyof GitHubPort>();
  /** Every call fails, as when the server cannot reach GitHub at all. */
  unreachable = false;
  /** Runs after a registration exists and before its configuration is returned. */
  duringJit: (() => void | Promise<void>) | null = null;
  private nextRunnerId = 100;

  // ── 006: variables, runs and jobs, installations, billing ───────────────────
  /** The time GitHub stamps on what it stores. The test support points it at its clock. */
  now: () => number = () => 1_700_000_000_000;
  /** Which installation requests that name none are made as. The test support points it at the credential store. */
  inUse: () => number = () => FAKE_INSTALLATION;
  /** As an App created before 0.5.0 has them: no permission for variables. */
  installations: InstallationInfo[] = [
    {
      id: FAKE_INSTALLATION,
      account: "octo",
      accountType: "Organization",
      repositorySelection: "selected",
      permissions: { ...RUNNER_PERMISSIONS },
      suspended: false,
      htmlUrl: "https://github.com/organizations/octo/settings/installations/7",
    },
  ];
  /** Repositories of installations other than the first, which has `repos`. */
  reposOf = new Map<number, RepoInfo[]>();
  app: AppInfo = { slug: "running-man-test", owner: "octo", ownerType: "Organization", permissions: { ...RUNNER_PERMISSIONS } };
  /** By `owner/repo/NAME`. */
  variables = new Map<string, VariableValue>();
  variableWrites = 0;
  variableDeletes = 0;
  workflowRuns = new Map<number, FakeRun>();
  workflowJobs = new Map<number, FakeJob>();
  /** By `owner/repo/file`. A workflow that is not here does not exist. */
  workflows = new Map<string, FakeWorkflow>();
  /** By `owner/repo`; `main` when not set. */
  defaultBranches = new Map<string, string>();
  /** Every run a dispatch started, in order. */
  dispatches: Array<{ repoFullName: string; workflowFile: string; ref: string; runId: number; jobId: number }> = [];
  /** By `org/YYYY-MM`. */
  billing = new Map<string, BillingUsageItem[]>();
  /** How many runs and how many jobs of a run one listing holds, as the real port asks GitHub for them. */
  runsPage = 50;
  jobsPage = 100;
  /** Methods GitHub currently refuses for want of a permission. */
  notPermitted = new Set<keyof GitHubPort>();
  /** Every request, in order, by method. */
  log: LoggedRequest[] = [];
  private nextRunId = 9000;
  private nextJobId = 70000;

  private note(method: keyof GitHubPort, installationId?: number) {
    this.log.push({ method, at: this.now(), ...(installationId === undefined ? {} : { installationId }) });
  }

  /** How many requests of the given methods were made (all of them when none is named). */
  count(...methods: Array<keyof GitHubPort>): number {
    return methods.length ? this.log.filter((entry) => methods.includes(entry.method)).length : this.log.length;
  }

  /** Requests that changed something on GitHub's side. */
  writes(): LoggedRequest[] {
    return this.log.filter((entry) => WRITES.has(entry.method));
  }

  private guard(method: keyof GitHubPort) {
    if (this.unreachable || this.failing.has(method)) throw Object.assign(new Error(`GitHub ${method} failed`), { status: 500 });
  }

  /** The answer of a 006 method that is switched to fail, or null to go on. */
  private refusal(method: keyof GitHubPort): GitHubRefusal | null {
    if (this.unreachable || this.failing.has(method)) return { ok: false, failure: "unreachable" };
    if (this.notPermitted.has(method)) return { ok: false, failure: "not_permitted" };
    const installation = this.installation(this.inUse());
    // No token is issued for an installation that is suspended or gone: the credential, not the thing asked for.
    if (!installation || installation.suspended) return { ok: false, failure: "gone", credential: true };
    return null;
  }

  private installation(id: number): InstallationInfo | undefined {
    return this.installations.find((candidate) => candidate.id === id);
  }

  private reposFor(installationId?: number): RepoInfo[] {
    const id = installationId ?? this.inUse();
    return id === this.installations[0]?.id ? this.repos : (this.reposOf.get(id) ?? []);
  }

  async listPrivateRepos(installationId?: number) {
    this.note("listPrivateRepos", installationId);
    this.guard("listPrivateRepos");
    return this.reposFor(installationId).filter((repo) => repo.private);
  }

  async getRepo(repoId: number, installationId?: number) {
    this.repoCalls++;
    this.note("getRepo", installationId);
    this.guard("getRepo");
    return this.reposFor(installationId).find((repo) => repo.id === repoId) ?? null;
  }

  async checkRunnerAccess(repoFullName: string, installationId?: number) {
    this.note("checkRunnerAccess", installationId);
    this.guard("checkRunnerAccess");
    if (!this.reposFor(installationId).some((repo) => repo.fullName === repoFullName)) return { ok: false, missing: [MISSING_REPOSITORY] };
    return this.access;
  }

  async generateJitConfig(repoFullName: string, runner: { name: string; labels: string[] }) {
    this.jitCalls.push({ repoFullName, ...runner });
    this.note("generateJitConfig");
    this.guard("generateJitConfig");
    const runnerId = this.nextRunnerId++;
    this.runners.set(runnerId, { id: runnerId, repoFullName, ...runner, status: "offline", busy: false });
    await this.duringJit?.();
    return { jitConfig: `fake-jit-config-for-${runner.name}`, runnerId };
  }

  async getRunner(_repoFullName: string, runnerId: number) {
    this.note("getRunner");
    this.guard("getRunner");
    const runner = this.runners.get(runnerId);
    return runner ? { id: runner.id, status: runner.status, busy: runner.busy } : null;
  }

  async deleteRunner(_repoFullName: string, runnerId: number) {
    this.deleteCalls.push(runnerId);
    this.note("deleteRunner");
    this.guard("deleteRunner");
    this.runners.delete(runnerId);
  }

  async findRunnerId(_repoFullName: string, runnerName: string) {
    this.note("findRunnerId");
    this.guard("findRunnerId");
    return [...this.runners.values()].find((runner) => runner.name === runnerName)?.id ?? null;
  }

  async findJobForRunner(_repoFullName: string, runnerName: string) {
    this.note("findJobForRunner");
    this.guard("findJobForRunner");
    return this.jobs.get(runnerName) ?? null;
  }

  async listRunners(repoFullName: string) {
    this.listCalls++;
    this.note("listRunners");
    this.guard("listRunners");
    return [...this.runners.values()]
      .filter((runner) => runner.repoFullName === repoFullName)
      .map(({ id, name, status, busy }) => ({ id, name, status, busy }));
  }

  async retireIdleRunner(repoFullName: string, runnerId: number): Promise<"retired" | "busy"> {
    this.retireCalls.push({ repoFullName, runnerId });
    this.note("retireIdleRunner");
    this.guard("retireIdleRunner");
    const runner = this.runners.get(runnerId);
    if (runner) this.beforeRetire?.(runner);
    // As GitHub is assumed to: a runner executing a job cannot be removed.
    if (this.runners.get(runnerId)?.busy) return "busy";
    this.runners.delete(runnerId);
    return "retired";
  }

  async findJobsForRunners(_repoFullName: string, runnerNames: string[]) {
    this.note("findJobsForRunners");
    this.guard("findJobsForRunners");
    const found = new Map<string, JobMatch>();
    for (const name of runnerNames) {
      const job = this.jobs.get(name);
      if (job) found.set(name, job);
    }
    return found;
  }

  // ── 006 ────────────────────────────────────────────────────────────────────

  private variableLevel(): "none" | "read" | "write" {
    return variableAccessOf(this.installation(this.inUse())?.permissions ?? {});
  }

  async variableAccess(): Promise<GitHubResult<"none" | "read" | "write">> {
    // Read from the installation's token: no request of the rate limit, so not in the log.
    if (this.unreachable || this.failing.has("variableAccess")) return { ok: false, failure: "unreachable" };
    const installation = this.installation(this.inUse());
    if (!installation || installation.suspended) return { ok: false, failure: "gone", credential: true };
    return { ok: true, value: this.variableLevel() };
  }

  async getVariable(repoFullName: string, name: string): Promise<GitHubResult<VariableValue | null>> {
    this.note("getVariable");
    const refused = this.refusal("getVariable");
    if (refused) return refused;
    if (this.variableLevel() === "none") return { ok: false, failure: "not_permitted" };
    const found = this.variables.get(`${repoFullName}/${name}`);
    return { ok: true, value: found ? { ...found } : null };
  }

  async setVariable(repoFullName: string, name: string, value: string): Promise<GitHubResult<null>> {
    this.note("setVariable");
    const refused = this.refusal("setVariable");
    if (refused) return refused;
    if (this.variableLevel() !== "write") return { ok: false, failure: "not_permitted" };
    this.variableWrites++;
    this.variables.set(`${repoFullName}/${name}`, { value, updatedAt: this.now() });
    return { ok: true, value: null };
  }

  async deleteVariable(repoFullName: string, name: string): Promise<GitHubResult<null>> {
    this.note("deleteVariable");
    const refused = this.refusal("deleteVariable");
    if (refused) return refused;
    if (this.variableLevel() !== "write") return { ok: false, failure: "not_permitted" };
    this.variableDeletes++;
    this.variables.delete(`${repoFullName}/${name}`);
    return { ok: true, value: null };
  }

  async listRuns(repoFullName: string, filter: RunFilter): Promise<GitHubResult<ListedRun[]>> {
    this.note("listRuns");
    const refused = this.refusal("listRuns");
    if (refused) return refused;
    const runs = [...this.workflowRuns.values()].filter((run) => run.repoFullName === repoFullName);
    const wanted = "status" in filter ? runs.filter((run) => run.status === filter.status) : runs.filter((run) => run.status === "completed" && run.createdAt >= filter.completedSince);
    // One page, as the real port asks for it: what does not fit is not there, and the answer says so.
    const page = wanted.slice(0, this.runsPage).map(({ repoFullName: _repo, ...run }) => run);
    return wanted.length > page.length ? { ok: true, value: page, truncated: true } : { ok: true, value: page };
  }

  async listRunJobs(repoFullName: string, runId: number): Promise<GitHubResult<ListedJob[]>> {
    this.note("listRunJobs");
    const refused = this.refusal("listRunJobs");
    if (refused) return refused;
    const jobs = [...this.workflowJobs.values()].filter((job) => job.repoFullName === repoFullName && job.runId === runId);
    const page = jobs.slice(0, this.jobsPage).map(({ repoFullName: _repo, ...job }) => ({ ...job, labels: [...job.labels] }));
    return jobs.length > page.length ? { ok: true, value: page, truncated: true } : { ok: true, value: page };
  }

  async organizationBillingUsage(org: string, year: number, month: number): Promise<GitHubResult<BillingUsageItem[]>> {
    this.note("organizationBillingUsage");
    const refused = this.refusal("organizationBillingUsage");
    if (refused) return refused;
    const installation = this.installation(this.inUse())!;
    // As GitHub's permission tables say: Organization "Administration: read", and an organization's installation.
    if (installation.accountType !== "Organization" || !installation.permissions.organization_administration) {
      return { ok: false, failure: "not_permitted" };
    }
    return { ok: true, value: (this.billing.get(`${org}/${year}-${String(month).padStart(2, "0")}`) ?? []).map((item) => ({ ...item })) };
  }

  // ── The availability heartbeat ──────────────────────────────────────────────

  async getDefaultBranch(repoFullName: string): Promise<GitHubResult<string>> {
    this.note("getDefaultBranch");
    const refused = this.refusal("getDefaultBranch");
    if (refused) return refused;
    if (!this.repos.some((repo) => repo.fullName === repoFullName)) return { ok: false, failure: "gone" };
    return { ok: true, value: this.defaultBranches.get(repoFullName) ?? "main" };
  }

  async listWorkflowRuns(repoFullName: string, workflowFile: string, filter: { branch: string; status?: "success" }): Promise<GitHubResult<WorkflowRun[]>> {
    this.note("listWorkflowRuns");
    const refused = this.refusal("listWorkflowRuns");
    if (refused) return refused;
    if (!this.workflows.has(`${repoFullName}/${workflowFile}`)) return { ok: false, failure: "gone" };
    const newest = [...this.workflowRuns.values()]
      .filter((run) => run.repoFullName === repoFullName && run.workflowFile === workflowFile && run.branch === filter.branch)
      .filter((run) => !filter.status || (run.status === "completed" && run.conclusion === filter.status))
      .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
      .slice(0, 1);
    return { ok: true, value: newest.map((run) => ({ id: run.id, status: run.status, conclusion: run.conclusion ?? null, event: run.event ?? "workflow_dispatch", createdAt: run.createdAt, updatedAt: run.updatedAt ?? run.createdAt })) };
  }

  async dispatchWorkflow(repoFullName: string, workflowFile: string, ref: string): Promise<DispatchResult> {
    this.note("dispatchWorkflow");
    const refused = this.refusal("dispatchWorkflow");
    if (refused) return refused;
    // As GitHub's permission tables say: creating a workflow dispatch event needs "Actions: write".
    const level = this.installation(this.inUse())?.permissions.actions;
    if (level !== "write") return { ok: false, failure: "not_permitted" };
    const workflow = this.workflows.get(`${repoFullName}/${workflowFile}`);
    if (!workflow) return { ok: false, failure: "gone" };
    if (!workflow.dispatchable) return { ok: false, failure: "not_dispatchable" };
    const jobId = this.queueJob(workflow.labels, { repoFullName, workflowName: workflowFile, workflowFile, branch: ref });
    this.dispatches.push({ repoFullName, workflowFile, ref, runId: this.workflowJobs.get(jobId)!.runId, jobId });
    return { ok: true };
  }

  async listInstallations(): Promise<GitHubResult<InstallationInfo[]>> {
    this.note("listInstallations");
    if (this.unreachable || this.failing.has("listInstallations")) return { ok: false, failure: "unreachable" };
    return { ok: true, value: this.installations.map((entry) => ({ ...entry, permissions: { ...entry.permissions } })) };
  }

  async getApp(): Promise<GitHubResult<AppInfo>> {
    this.note("getApp");
    if (this.unreachable || this.failing.has("getApp")) return { ok: false, failure: "unreachable" };
    return { ok: true, value: { ...this.app, permissions: { ...this.app.permissions } } };
  }

  // ── Test controls ──────────────────────────────────────────────────────────

  /** What the account approved for variables: nothing, reading, or reading and writing. */
  grantVariables(level: "none" | "read" | "write", installationId = this.installations[0]!.id) {
    const permissions = this.installation(installationId)!.permissions;
    if (level === "none") delete permissions.actions_variables;
    else permissions.actions_variables = level;
    if (level !== "none") this.app.permissions.actions_variables = "write";
  }

  /** What the account approved for Actions: reading (as every App has), or reading and writing. */
  grantActions(level: "read" | "write", installationId = this.installations[0]!.id) {
    this.installation(installationId)!.permissions.actions = level;
    if (level === "write") this.app.permissions.actions = "write";
  }

  /** A workflow file exists in the repository. */
  addWorkflow(file: string, options: Partial<FakeWorkflow> & { repoFullName?: string } = {}) {
    this.workflows.set(`${options.repoFullName ?? "octo/private-repo"}/${file}`, { dispatchable: options.dispatchable ?? true, labels: options.labels ?? ["self-hosted"] });
  }

  /** Somebody sets or deletes the variable in GitHub directly. */
  changeOutside(name: string, value: string | null, repoFullName = "octo/private-repo") {
    if (value === null) this.variables.delete(`${repoFullName}/${name}`);
    else this.variables.set(`${repoFullName}/${name}`, { value, updatedAt: this.now() });
  }

  variable(name = "RUNNING_MAN_RUNS_ON", repoFullName = "octo/private-repo"): string | null {
    return this.variables.get(`${repoFullName}/${name}`)?.value ?? null;
  }

  /** A job enters GitHub's queue asking for these labels: in a new run, or as a later job of an existing one. */
  queueJob(labels: string[], options: { repoFullName?: string; runId?: number; workflowName?: string; workflowFile?: string; branch?: string; event?: string } = {}): number {
    const repoFullName = options.repoFullName ?? "octo/private-repo";
    const at = this.now();
    let runId = options.runId;
    if (runId === undefined) {
      runId = this.nextRunId++;
      this.workflowRuns.set(runId, {
        id: runId,
        runAttempt: 1,
        status: "queued",
        createdAt: at,
        repoFullName,
        ...(options.workflowFile ? { workflowFile: options.workflowFile, branch: options.branch ?? "main", conclusion: null, updatedAt: at, event: options.event ?? "workflow_dispatch" } : {}),
      });
    }
    const id = this.nextJobId++;
    this.workflowJobs.set(id, {
      id,
      runId,
      runAttempt: 1,
      workflowName: options.workflowName ?? "ci",
      htmlUrl: `https://github.com/${repoFullName}/actions/runs/${runId}/job/${id}`,
      labels: [...labels],
      status: "queued",
      conclusion: null,
      createdAt: at,
      startedAt: null,
      completedAt: null,
      runnerId: null,
      runnerName: null,
      runnerGroupName: null,
      repoFullName,
    });
    this.settleRun(runId);
    return id;
  }

  /** A runner picks the job up. */
  assign(jobId: number, runner: { id: number; name: string; group?: string }) {
    const job = this.workflowJobs.get(jobId)!;
    Object.assign(job, { status: "in_progress", startedAt: this.now(), runnerId: runner.id, runnerName: runner.name, runnerGroupName: runner.group ?? "Default" });
    this.settleRun(job.runId);
  }

  /** The job ends: finished by its runner, or cancelled by GitHub while still queued. */
  complete(jobId: number, conclusion = "success") {
    const job = this.workflowJobs.get(jobId)!;
    Object.assign(job, { status: "completed", conclusion, completedAt: this.now() });
    this.settleRun(job.runId);
  }

  private settleRun(runId: number) {
    const run = this.workflowRuns.get(runId);
    if (!run) return;
    const jobs = [...this.workflowJobs.values()].filter((job) => job.runId === runId);
    run.status = jobs.every((job) => job.status === "completed") ? "completed" : jobs.some((job) => job.status === "in_progress") ? "in_progress" : "queued";
    if (run.workflowFile) {
      run.updatedAt = this.now();
      run.conclusion = run.status !== "completed" ? null : jobs.every((job) => job.conclusion === "success") ? "success" : (jobs.find((job) => job.conclusion !== "success")?.conclusion ?? "failure");
    }
  }

  private named(name: string): FakeRunner {
    const runner = [...this.runners.values()].find((candidate) => candidate.name === name);
    if (!runner) throw new Error(`No fake runner named ${name}`);
    return runner;
  }

  /** A registration Running Man did not make, whatever it is called. */
  addForeign(name: string, repoFullName = "octo/private-repo", id = this.nextRunnerId++) {
    this.runners.set(id, { id, name, repoFullName, labels: [], status: "online", busy: false });
    return id;
  }

  /** GitHub keeps the registrations; only the name changes. */
  renameRepo(repoId: number, fullName: string) {
    const repo = this.repos.find((candidate) => candidate.id === repoId)!;
    for (const runner of this.runners.values()) if (runner.repoFullName === repo.fullName) runner.repoFullName = fullName;
    repo.fullName = fullName;
  }

  goOnline(name: string) {
    Object.assign(this.named(name), { status: "online", busy: false });
  }

  takeJob(name: string, job: JobMatch = { runId: 11, jobId: 22, url: "https://github.com/octo/private-repo/actions/runs/11/job/22", conclusion: null }) {
    Object.assign(this.named(name), { status: "online", busy: true });
    this.jobs.set(name, job);
  }

  /** An ephemeral runner finishes its job and GitHub removes it. */
  completeJob(name: string, conclusion = "success") {
    const job = this.jobs.get(name);
    if (job) this.jobs.set(name, { ...job, conclusion });
    this.runners.delete(this.named(name).id);
  }
}
