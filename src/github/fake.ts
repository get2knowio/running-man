/** In-memory `GitHubPort` for tests. */
import { variableAccessOf } from "../../shared/cloud";
import {
  MISSING_ORG_RUNNERS,
  MISSING_REPOSITORY,
  ORG_RUNNERS_PERMISSION,
  installationOf,
  repositoryOf,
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
  type Place,
  type RateReading,
  type RepoInfo,
  type RunnerGroupInfo,
  type Where,
  type RunFilter,
  type RunnerStatus,
  type VariableValue,
  type WorkflowRun,
} from "./client";
import { FakeActionsService } from "./fake-actions";
import { createScaleSetPort, type PollOptions, type ScaleSetPlace, type ScaleSetPort, type ScaleSetRefusal, type ScaleSetSession } from "./scale-sets";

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
const WRITES: ReadonlySet<keyof GitHubPort> = new Set([
  "generateJitConfig",
  "deleteRunner",
  "retireIdleRunner",
  "setVariable",
  "deleteVariable",
  "dispatchWorkflow",
  "createRunnerGroup",
  "setRunnerGroupRepositories",
  "restoreRunnerGroup",
  "deleteRunnerGroup",
]);

export interface FakeRunner extends RunnerStatus {
  name: string;
  labels: string[];
  /** The repository it is registered for; `""` for a runner of an organization's group. */
  repoFullName: string;
  /** Set for a runner registered at organization level: the organization and the group it is in. */
  org?: string;
  groupId?: number;
}

/** A runner group of an organization, as GitHub holds it. Anyone with access may change it there. */
export interface FakeGroup extends RunnerGroupInfo {
  org: string;
  repositoryIds: number[];
}


export class FakeGitHub implements GitHubPort, ScaleSetPort {
  repos: RepoInfo[] = [
    { id: 1, fullName: "octo/private-repo", private: true },
    { id: 2, fullName: "octo/public-repo", private: false },
  ];
  access: AccessResult = { ok: true, missing: [] };
  runners = new Map<number, FakeRunner>();
  jobs = new Map<string, JobMatch>();
  /** Every JIT registration request for a repository, in order. */
  jitCalls: Array<{ repoFullName: string; name: string; labels: string[] }> = [];
  /** Every JIT registration request for an organization's group, in order. */
  orgJitCalls: Array<{ org: string; groupId: number; name: string; labels: string[] }> = [];
  // ── 010: several Apps, organizations, runner groups ─────────────────────────
  /** Runner groups by id. Id 1 is every organization's default group and is never in here. */
  groups = new Map<number, FakeGroup>();
  /** Organizations whose plan refuses to create a runner group. */
  groupsRefused = new Set<string>();
  /** Installations for which every request fails, as when GitHub cannot be reached for that account alone. */
  unreachableFor = new Set<number>();
  /** Installations GitHub is limiting: asked too often, which is not a refusal. */
  rateLimitedFor = new Set<number>();
  /** What GitHub last said of each installation's allowance. */
  rates = new Map<number, RateReading>();
  /** Registrations of further Apps, by the local reference the store gave them. */
  appsByRef = new Map<string, AppInfo>();
  /** The reference of the App of requests that name none. The test support points it at the credential store. */
  primaryAppRef: () => string | undefined = () => undefined;
  /** Which repository each job a runner took belongs to, when `matchJobs` assigned it. */
  private jobRepo = new Map<string, string>();
  private nextGroupId = 2;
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

  private guard(method: keyof GitHubPort, installationId?: number) {
    if (this.unreachable || this.failing.has(method)) throw Object.assign(new Error(`GitHub ${method} failed`), { status: 500 });
    // A request that names its installation is answered as GitHub answers that installation.
    if (installationId === undefined) return;
    if (this.unreachableFor.has(installationId)) throw Object.assign(new Error(`GitHub ${method} failed`), { status: 500 });
    if (this.rateLimitedFor.has(installationId)) {
      throw Object.assign(new Error("API rate limit exceeded"), { status: 403, response: { headers: { "retry-after": "60" } } });
    }
    const installation = this.installation(installationId);
    // No token is issued for an installation that is suspended or gone.
    if (!installation || installation.suspended) throw Object.assign(new Error("Bad credentials"), { status: 401 });
  }

  /** The same for a method that answers rather than throws. */
  private refusedFor(method: keyof GitHubPort, installationId: number): GitHubRefusal | null {
    if (this.unreachable || this.failing.has(method) || this.unreachableFor.has(installationId)) return { ok: false, failure: "unreachable" };
    if (this.rateLimitedFor.has(installationId)) return { ok: false, failure: "rate_limited" };
    if (this.notPermitted.has(method)) return { ok: false, failure: "not_permitted" };
    const installation = this.installation(installationId);
    if (!installation || installation.suspended) return { ok: false, failure: "gone", credential: true };
    return null;
  }

  private orgRunners(installationId: number): boolean {
    return this.installation(installationId)?.permissions[ORG_RUNNERS_PERMISSION] === "write";
  }

  /** Every repository GitHub knows, of every installation. */
  allRepos(): RepoInfo[] {
    return [...this.repos, ...[...this.reposOf.values()].flat()];
  }

  /** The answer of a 006 method that is switched to fail, or null to go on. */
  private refusal(method: keyof GitHubPort, installationId?: number): GitHubRefusal | null {
    if (installationId !== undefined) return this.refusedFor(method, installationId);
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
    this.guard("listPrivateRepos", installationId);
    return this.reposFor(installationId).filter((repo) => repo.private);
  }

  async listRepos(installationId?: number) {
    this.note("listRepos", installationId);
    this.guard("listRepos", installationId);
    return this.reposFor(installationId).map((repo) => ({ ...repo }));
  }

  async installationPermissions(installationId: number): Promise<GitHubResult<Record<string, string>>> {
    // Read from the installation's token: not a request of the rate limit.
    const refused = this.refusedFor("installationPermissions", installationId);
    if (refused) return refused;
    return { ok: true, value: { ...this.installation(installationId)!.permissions } };
  }

  async getRepo(repoId: number, installationId?: number) {
    this.repoCalls++;
    this.note("getRepo", installationId);
    this.guard("getRepo", installationId);
    return this.reposFor(installationId).find((repo) => repo.id === repoId) ?? null;
  }

  async checkRunnerAccess(repoFullName: string, installationId?: number) {
    this.note("checkRunnerAccess", installationId);
    this.guard("checkRunnerAccess", installationId);
    if (!this.reposFor(installationId).some((repo) => repo.fullName === repoFullName)) return { ok: false, missing: [MISSING_REPOSITORY] };
    return this.access;
  }

  /** The runners a place lists: a repository's own, or those of an organization's group, its scale sets' runners among them. */
  private runnersAt(where: Where): FakeRunner[] {
    const all = [...this.runners.values()];
    if (typeof where !== "string" && where.kind === "organization") {
      return [...all.filter((runner) => runner.org === where.org && runner.groupId === where.groupId), ...this.scaleSetRunnersAt(where.org, where.groupId)];
    }
    return all.filter((runner) => !runner.org && runner.repoFullName === repositoryOf(where));
  }

  /** A scale set's runners as REST lists them (REPORTED 2026-12-30: they are in the organization's runner list). */
  private scaleSetRunnersAt(org: string, groupId: number): FakeRunner[] {
    if (this.groups.get(groupId)?.org !== org) return [];
    return this.actions.restRunners(groupId).map((runner) => ({ ...runner, labels: [], repoFullName: "", org, groupId }));
  }

  /** A runner by its id, as far as the place asked through can see it: ids mean something only where they were given. */
  private runnerAt(where: Where, runnerId: number): FakeRunner | undefined {
    if (typeof where !== "string" && where.kind === "organization" && !this.runners.has(runnerId)) {
      return this.scaleSetRunnersAt(where.org, where.groupId).find((candidate) => candidate.id === runnerId);
    }
    const runner = this.runners.get(runnerId);
    if (!runner) return undefined;
    if (typeof where === "string") return runner;
    if (where.kind === "organization") return runner.org === where.org ? runner : undefined;
    return where.installationId === undefined || (!runner.org && runner.repoFullName === where.repoFullName) ? runner : undefined;
  }

  async generateJitConfig(where: Where, runner: { name: string; labels: string[] }) {
    const installationId = installationOf(where);
    this.note("generateJitConfig", installationId);
    if (typeof where !== "string" && where.kind === "organization") {
      this.orgJitCalls.push({ org: where.org, groupId: where.groupId, ...runner });
      this.guard("generateJitConfig", installationId);
      // As GitHub's permission tables say: organization-level registration needs the organization permission.
      if (!this.orgRunners(where.installationId)) throw Object.assign(new Error("Resource not accessible by integration"), { status: 403 });
      const group = this.groups.get(where.groupId);
      if (!group || group.org !== where.org) throw Object.assign(new Error("Not Found"), { status: 404 });
      const runnerId = this.nextRunnerId++;
      this.runners.set(runnerId, { id: runnerId, repoFullName: "", org: where.org, groupId: where.groupId, ...runner, status: "offline", busy: false });
      await this.duringJit?.();
      return { jitConfig: `fake-jit-config-for-${runner.name}`, runnerId };
    }
    const repoFullName = repositoryOf(where)!;
    this.jitCalls.push({ repoFullName, ...runner });
    this.guard("generateJitConfig", installationId);
    const runnerId = this.nextRunnerId++;
    this.runners.set(runnerId, { id: runnerId, repoFullName, ...runner, status: "offline", busy: false });
    await this.duringJit?.();
    return { jitConfig: `fake-jit-config-for-${runner.name}`, runnerId };
  }

  async getRunner(where: Where, runnerId: number) {
    this.note("getRunner", installationOf(where));
    this.guard("getRunner", installationOf(where));
    const runner = this.runnerAt(where, runnerId);
    return runner ? { id: runner.id, status: runner.status, busy: runner.busy } : null;
  }

  async deleteRunner(where: Where, runnerId: number) {
    this.deleteCalls.push(runnerId);
    this.note("deleteRunner", installationOf(where));
    this.guard("deleteRunner", installationOf(where));
    if (this.runnerAt(where, runnerId)) this.forget(runnerId);
  }

  /** REST removes a registration, whichever way it was made. */
  private forget(runnerId: number) {
    if (this.runners.delete(runnerId)) return;
    this.actions.runners.delete(runnerId - this.actions.restRunnerIdOffset);
  }

  async findRunnerId(where: Where, runnerName: string) {
    this.note("findRunnerId", installationOf(where));
    this.guard("findRunnerId", installationOf(where));
    const pool = typeof where === "string" ? [...this.runners.values()] : this.runnersAt(where);
    return pool.find((runner) => runner.name === runnerName)?.id ?? null;
  }

  async findJobForRunner(where: Where, runnerName: string) {
    this.note("findJobForRunner", installationOf(where));
    this.guard("findJobForRunner", installationOf(where));
    return this.jobIn(where, runnerName);
  }

  /** The job a runner took, when it is a job of the repository asked about. */
  private jobIn(where: Where, runnerName: string): JobMatch | null {
    const repo = this.jobRepo.get(runnerName);
    if (repo !== undefined && repo !== repositoryOf(where)) return null;
    return this.jobs.get(runnerName) ?? null;
  }

  async listRunners(where: Where) {
    this.listCalls++;
    this.note("listRunners", installationOf(where));
    this.guard("listRunners", installationOf(where));
    if (typeof where !== "string" && where.kind === "organization") {
      if (!this.orgRunners(where.installationId)) throw Object.assign(new Error("Resource not accessible by integration"), { status: 403 });
      if (!this.groups.has(where.groupId)) throw Object.assign(new Error("Not Found"), { status: 404 });
    }
    return this.runnersAt(where).map(({ id, name, status, busy }) => ({ id, name, status, busy }));
  }

  async retireIdleRunner(where: Where, runnerId: number): Promise<"retired" | "busy"> {
    this.retireCalls.push({ repoFullName: repositoryOf(where) ?? "", runnerId });
    this.note("retireIdleRunner", installationOf(where));
    this.guard("retireIdleRunner", installationOf(where));
    const runner = this.runnerAt(where, runnerId);
    if (runner) this.beforeRetire?.(runner);
    // As GitHub is assumed to: a runner executing a job cannot be removed.
    if (this.runnerAt(where, runnerId)?.busy) return "busy";
    if (this.runnerAt(where, runnerId)) this.forget(runnerId);
    return "retired";
  }

  async findJobsForRunners(where: Where, runnerNames: string[]) {
    this.note("findJobsForRunners", installationOf(where));
    this.guard("findJobsForRunners", installationOf(where));
    const found = new Map<string, JobMatch>();
    for (const name of runnerNames) {
      const job = this.jobIn(where, name);
      if (job) found.set(name, job);
    }
    return found;
  }

  // ── Runner groups (010) ─────────────────────────────────────────────────────

  private groupAnswer<T>(method: keyof GitHubPort, installationId: number, org: string, groupId: number | null, run: (group: FakeGroup | null) => GitHubResult<T>): GitHubResult<T> {
    this.note(method, installationId);
    const refused = this.refusedFor(method, installationId);
    if (refused) return refused;
    if (!this.orgRunners(installationId) || this.installation(installationId)!.account !== org) return { ok: false, failure: "not_permitted" };
    const group = groupId === null ? null : (this.groups.get(groupId) ?? null);
    return run(group && group.org === org ? group : null);
  }

  private static info = ({ id, name, visibility, allowsPublicRepositories, restrictedToWorkflows, isDefault, inherited }: FakeGroup): RunnerGroupInfo => ({
    id,
    name,
    visibility,
    allowsPublicRepositories,
    restrictedToWorkflows,
    isDefault,
    inherited,
  });

  async createRunnerGroup(installationId: number, org: string, group: { name: string; repositoryIds: number[] }): Promise<GitHubResult<RunnerGroupInfo>> {
    return this.groupAnswer("createRunnerGroup", installationId, org, null, () => {
      // A plan that does not offer runner groups refuses, whatever the App was granted.
      if (this.groupsRefused.has(org)) return { ok: false, failure: "not_permitted" };
      if ([...this.groups.values()].some((existing) => existing.org === org && existing.name === group.name)) return { ok: false, failure: "not_permitted" };
      const created: FakeGroup = {
        id: this.nextGroupId++,
        org,
        name: group.name,
        visibility: "selected",
        allowsPublicRepositories: false,
        restrictedToWorkflows: false,
        isDefault: false,
        inherited: false,
        repositoryIds: [...group.repositoryIds],
      };
      this.groups.set(created.id, created);
      return { ok: true, value: FakeGitHub.info(created) };
    });
  }

  async getRunnerGroup(installationId: number, org: string, groupId: number): Promise<GitHubResult<RunnerGroupInfo | null>> {
    return this.groupAnswer("getRunnerGroup", installationId, org, groupId, (group) => ({ ok: true, value: group ? FakeGitHub.info(group) : null }));
  }

  async listRunnerGroups(installationId: number, org: string): Promise<GitHubResult<Array<{ id: number; name: string }>>> {
    return this.groupAnswer("listRunnerGroups", installationId, org, null, () => ({
      ok: true,
      value: [{ id: 1, name: "Default" }, ...[...this.groups.values()].filter((group) => group.org === org).map(({ id, name }) => ({ id, name }))],
    }));
  }

  async listRunnerGroupRepositories(installationId: number, org: string, groupId: number): Promise<GitHubResult<number[]>> {
    return this.groupAnswer("listRunnerGroupRepositories", installationId, org, groupId, (group) => (group ? { ok: true, value: [...group.repositoryIds] } : { ok: false, failure: "gone" }));
  }

  async setRunnerGroupRepositories(installationId: number, org: string, groupId: number, repositoryIds: number[]): Promise<GitHubResult<null>> {
    return this.groupAnswer("setRunnerGroupRepositories", installationId, org, groupId, (group) => {
      if (!group) return { ok: false, failure: "gone" };
      group.repositoryIds = [...repositoryIds];
      return { ok: true, value: null };
    });
  }

  async restoreRunnerGroup(installationId: number, org: string, groupId: number): Promise<GitHubResult<null>> {
    return this.groupAnswer("restoreRunnerGroup", installationId, org, groupId, (group) => {
      if (!group) return { ok: false, failure: "gone" };
      Object.assign(group, { visibility: "selected", allowsPublicRepositories: false, restrictedToWorkflows: false });
      return { ok: true, value: null };
    });
  }

  async deleteRunnerGroup(installationId: number, org: string, groupId: number): Promise<GitHubResult<null>> {
    return this.groupAnswer("deleteRunnerGroup", installationId, org, groupId, (group) => {
      if (group) {
        // GitHub moves a deleted group's runners to the default group; here they simply stop being listed in it.
        for (const runner of this.runners.values()) if (runner.groupId === group.id) runner.groupId = 1;
        this.groups.delete(group.id);
      }
      return { ok: true, value: null };
    });
  }

  rateOf(installationId?: number): RateReading | null {
    return this.rates.get(installationId ?? this.inUse()) ?? null;
  }

  // ── Which runner may take which job (010) ───────────────────────────────────

  /** Whether a job of this repository may be given to this runner: by where the runner is registered, never by its name. */
  reaches(runner: FakeRunner, repoFullName: string): boolean {
    if (!runner.org) return runner.repoFullName === repoFullName;
    const repo = this.allRepos().find((candidate) => candidate.fullName === repoFullName);
    const group = runner.groupId === undefined ? undefined : this.groups.get(runner.groupId);
    if (!repo || !group || repoFullName.split("/")[0] !== runner.org) return false;
    if (!repo.private && !group.allowsPublicRepositories) return false;
    return group.visibility === "all" || (group.visibility === "selected" && group.repositoryIds.includes(repo.id));
  }

  /**
   * GitHub gives each waiting job, oldest first, to an idle online runner that carries every label it asks for
   * AND that its repository can reach. Returns what was assigned.
   */
  matchJobs(): Array<{ jobId: number; runnerName: string; repoFullName: string }> {
    const assigned: Array<{ jobId: number; runnerName: string; repoFullName: string }> = [];
    const waiting = [...this.workflowJobs.values()].filter((job) => job.status === "queued").sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
    for (const job of waiting) {
      const runner = [...this.runners.values()].find(
        (candidate) =>
          candidate.status === "online" &&
          !candidate.busy &&
          job.labels.every((label) => label.toLowerCase() === "self-hosted" || candidate.labels.some((own) => own.toLowerCase() === label.toLowerCase())) &&
          this.reaches(candidate, job.repoFullName)
      );
      if (!runner) continue;
      runner.busy = true;
      const group = runner.groupId === undefined ? undefined : this.groups.get(runner.groupId);
      this.assign(job.id, { id: runner.id, name: runner.name, group: group?.name });
      this.jobs.set(runner.name, { runId: job.runId, jobId: job.id, url: job.htmlUrl ?? "", conclusion: null });
      this.jobRepo.set(runner.name, job.repoFullName);
      assigned.push({ jobId: job.id, runnerName: runner.name, repoFullName: job.repoFullName });
    }
    return assigned;
  }

  /** A job a runner took through `matchJobs` ends, and GitHub removes its one-job runner. */
  finishJob(jobId: number, conclusion = "success") {
    const job = this.workflowJobs.get(jobId)!;
    this.complete(jobId, conclusion);
    if (job.runnerName) {
      const match = this.jobs.get(job.runnerName);
      if (match) this.jobs.set(job.runnerName, { ...match, conclusion });
      const runner = [...this.runners.values()].find((candidate) => candidate.name === job.runnerName);
      if (runner) this.runners.delete(runner.id);
    }
  }

  /** An account installs a further App: its installation, its repositories and, for an organization, what it granted. */
  addInstallation(installation: Partial<InstallationInfo> & { id: number; account: string }, repos: RepoInfo[] = []) {
    this.installations.push({
      accountType: "Organization",
      repositorySelection: "selected",
      permissions: { ...RUNNER_PERMISSIONS },
      suspended: false,
      htmlUrl: `https://github.com/settings/installations/${installation.id}`,
      ...installation,
    });
    this.reposOf.set(installation.id, repos);
  }

  /** What the organization approved for self-hosted runners at organization level. */
  grantOrgRunners(installationId = this.installations[0]!.id, granted = true) {
    const permissions = this.installation(installationId)!.permissions;
    if (granted) permissions[ORG_RUNNERS_PERMISSION] = "write";
    else delete permissions[ORG_RUNNERS_PERMISSION];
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

  async listRuns(repoFullName: string, filter: RunFilter, installationId?: number): Promise<GitHubResult<ListedRun[]>> {
    this.note("listRuns", installationId);
    const refused = this.refusal("listRuns", installationId);
    if (refused) return refused;
    const runs = [...this.workflowRuns.values()].filter((run) => run.repoFullName === repoFullName);
    const wanted = "status" in filter ? runs.filter((run) => run.status === filter.status) : runs.filter((run) => run.status === "completed" && run.createdAt >= filter.completedSince);
    // One page, as the real port asks for it: what does not fit is not there, and the answer says so.
    const page = wanted.slice(0, this.runsPage).map(({ repoFullName: _repo, ...run }) => run);
    return wanted.length > page.length ? { ok: true, value: page, truncated: true } : { ok: true, value: page };
  }

  async listRunJobs(repoFullName: string, runId: number, installationId?: number): Promise<GitHubResult<ListedJob[]>> {
    this.note("listRunJobs", installationId);
    const refused = this.refusal("listRunJobs", installationId);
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

  /** An installation is listed only through the App it belongs to; one that names no App is the first App's. */
  async listInstallations(appRef?: string): Promise<GitHubResult<InstallationInfo[]>> {
    this.note("listInstallations");
    if (this.unreachable || this.failing.has("listInstallations")) return { ok: false, failure: "unreachable" };
    const ref = appRef ?? this.primaryAppRef();
    // An App that is not the first one has only the installations that name it.
    const further = ref !== undefined && (this.appsByRef.has(ref) || (appRef !== undefined && this.primaryAppRef() !== undefined && appRef !== this.primaryAppRef()));
    const mine = this.installations.filter((entry) => (entry.appRef === undefined ? !further : entry.appRef === ref));
    return { ok: true, value: mine.map((entry) => ({ ...entry, ...(ref === undefined ? {} : { appRef: ref }), permissions: { ...entry.permissions } })) };
  }

  async getApp(appRef?: string): Promise<GitHubResult<AppInfo>> {
    this.note("getApp");
    if (this.unreachable || this.failing.has("getApp")) return { ok: false, failure: "unreachable" };
    const app = this.appsByRef.get(appRef ?? this.primaryAppRef() ?? "") ?? this.app;
    return { ok: true, value: { ...app, permissions: { ...app.permissions } } };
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
  queueJob(labels: string[], options: { repoFullName?: string; runId?: number; workflowName?: string; jobName?: string; workflowFile?: string; branch?: string; event?: string } = {}): number {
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
      ...(options.jobName === undefined ? {} : { name: options.jobName }),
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
    // A runner of a scale set came up with the one-job configuration its host was given: GitHub may hand it a job at once.
    const ofScaleSet = [...this.actions.runners.values()].find((candidate) => candidate.name === name);
    if (ofScaleSet && ![...this.runners.values()].some((candidate) => candidate.name === name)) {
      this.actions.runnerOnline(ofScaleSet.jitConfig);
      return;
    }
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

  // ── 011: runner scale sets ──────────────────────────────────────────────────
  /**
   * GitHub's Actions service, as far as scale sets go. It speaks the wire, and the calls below go
   * to it through the real port, so what a test exercises is what the server would send.
   */
  actions = new FakeActionsService(this);
  /** Whether REST shows a scale set's jobs at all. Off: only the messages speak of them. */
  scaleSetJobsInRest = true;
  /** The REST job of each scale-set job: a run may hold several, so by the job, not by its run. */
  private restJobOf = new Map<string, number>();
  scaleSetJobQueued(job: { requestId: string; runId: string; repoFullName: string; labels: string[] }): void {
    if (!this.scaleSetJobsInRest) return;
    const runId = Number(job.runId);
    if (!this.workflowRuns.has(runId)) this.workflowRuns.set(runId, { id: runId, runAttempt: 1, status: "queued", createdAt: this.now(), repoFullName: job.repoFullName });
    this.restJobOf.set(job.requestId, this.queueJob(job.labels, { repoFullName: job.repoFullName, runId }));
  }
  /**
   * What REST shows of the scale-set jobs of a repository, oldest first. REPORTED 2026-12-30: a job whose assignment
   * is taken back and given again shows as "queued" at GitHub throughout — a take-back is told in a message and
   * changes nothing here.
   */
  scaleSetRestJobs(repoFullName: string): FakeJob[] {
    const mine = new Set(this.restJobOf.values());
    return [...this.workflowJobs.values()].filter((job) => mine.has(job.id) && job.repoFullName === repoFullName).sort((a, b) => a.id - b.id);
  }
  scaleSetJobStarted(job: { requestId: string; runId: string; repoFullName: string }, runner: { id: number; name: string }): void {
    const restJobId = this.restJobOf.get(job.requestId);
    if (restJobId === undefined) return;
    this.assign(restJobId, runner);
    this.jobs.set(runner.name, { runId: Number(job.runId), jobId: restJobId, url: this.workflowJobs.get(restJobId)!.htmlUrl ?? "", conclusion: null });
    this.jobRepo.set(runner.name, job.repoFullName);
  }
  scaleSetJobEnded(job: { requestId: string; runId: string }, runnerName: string | null, result: string): void {
    const restJobId = this.restJobOf.get(job.requestId);
    if (restJobId === undefined) return;
    const conclusion = result === "succeeded" ? "success" : result === "canceled" ? "cancelled" : "failure";
    this.complete(restJobId, conclusion);
    const match = runnerName === null ? undefined : this.jobs.get(runnerName);
    if (runnerName !== null && match) this.jobs.set(runnerName, { ...match, conclusion });
  }
  /** What the port is given in place of the reviewed list of GitHub's hosts: by default, only the stand-in's own address. */
  serviceAddressRefusal: (address: string) => string | null = (address) => (address.startsWith(`${this.actions.origin}/`) ? null : "it is not the stand-in's");
  private scaleSetPort: ScaleSetPort | null = null;
  private scaleSets(): ScaleSetPort {
    return (this.scaleSetPort ??= createScaleSetPort({
      version: "0.0.0-test",
      clock: { now: () => this.actions.now() },
      // Waiting between attempts takes no time here.
      sleep: async () => {},
      random: () => 0,
      // The stand-in is not at an address of GitHub's. A test of the check itself puts the real one here.
      serviceAddressRefusal: (address) => this.serviceAddressRefusal(address),
      fetch: async (url, init) => {
        if (this.unreachable) throw new TypeError("fetch failed");
        return this.actions.fetch(url, init);
      },
      credentials: {
        installationToken: async (installationId) => {
          const id = installationId ?? this.inUse();
          const installation = this.installation(id);
          if (!installation || installation.suspended) throw Object.assign(new Error("Bad credentials"), { status: 401 });
          return { token: this.actions.issueInstallationToken(id), expiresAt: this.now() + 3_600_000, permissions: installation.permissions };
        },
      },
    }));
  }
  /** The answer for a place GitHub cannot be reached for or is limiting, or null to go on. */
  private scaleSetRefusal(place: ScaleSetPlace): ScaleSetRefusal | null {
    if (this.unreachable || this.unreachableFor.has(place.installationId)) return { ok: false, failure: "unreachable", status: 0 };
    if (this.rateLimitedFor.has(place.installationId)) return { ok: false, failure: "rate_limited", status: 403, retryAfterMs: 60_000 };
    return null;
  }

  connect = async (place: ScaleSetPlace, options?: { fresh?: boolean }) => this.scaleSetRefusal(place) ?? this.scaleSets().connect(place, options);
  findRunnerGroupId = async (place: ScaleSetPlace, groupName: string) => this.scaleSetRefusal(place) ?? this.scaleSets().findRunnerGroupId(place, groupName);
  findScaleSet = async (place: ScaleSetPlace, runnerGroupId: number, name: string) => this.scaleSetRefusal(place) ?? this.scaleSets().findScaleSet(place, runnerGroupId, name);
  getScaleSet = async (place: ScaleSetPlace, id: number) => this.scaleSetRefusal(place) ?? this.scaleSets().getScaleSet(place, id);
  createScaleSet = async (place: ScaleSetPlace, set: { name: string; runnerGroupId: number; labels?: string[] }) => this.scaleSetRefusal(place) ?? this.scaleSets().createScaleSet(place, set);
  deleteScaleSet = async (place: ScaleSetPlace, id: number) => this.scaleSetRefusal(place) ?? this.scaleSets().deleteScaleSet(place, id);
  openSession = async (place: ScaleSetPlace, scaleSetId: number, owner: string) => this.scaleSetRefusal(place) ?? this.scaleSets().openSession(place, scaleSetId, owner);
  closeSession = async (place: ScaleSetPlace, scaleSetId: number, sessionId: string) => this.scaleSetRefusal(place) ?? this.scaleSets().closeSession(place, scaleSetId, sessionId);
  abandonSession = (session: ScaleSetSession) => this.scaleSets().abandonSession(session);
  nextMessage = async (session: ScaleSetSession, options: PollOptions) => this.scaleSets().nextMessage(session, options);
  acknowledge = async (session: ScaleSetSession, messageId: number) => this.scaleSets().acknowledge(session, messageId);
  acquireJobs = async (session: ScaleSetSession, requestIds: string[]) => this.scaleSets().acquireJobs(session, requestIds);
  generateScaleSetJitConfig = async (place: ScaleSetPlace, scaleSetId: number, runner: { name: string }) =>
    this.scaleSetRefusal(place) ?? this.scaleSets().generateScaleSetJitConfig(place, scaleSetId, runner);
  getScaleSetRunner = async (place: ScaleSetPlace, runnerId: number) => this.scaleSetRefusal(place) ?? this.scaleSets().getScaleSetRunner(place, runnerId);
  findScaleSetRunner = async (place: ScaleSetPlace, name: string) => this.scaleSetRefusal(place) ?? this.scaleSets().findScaleSetRunner(place, name);
  removeScaleSetRunner = async (place: ScaleSetPlace, runnerId: number) => this.scaleSetRefusal(place) ?? this.scaleSets().removeScaleSetRunner(place, runnerId);
}
