/** In-memory `GitHubPort` for tests. */
import {
  MISSING_REPOSITORY,
  type AccessResult,
  type GitHubPort,
  type JobMatch,
  type RepoInfo,
  type RunnerStatus,
} from "./client";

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

  private guard(method: keyof GitHubPort) {
    if (this.unreachable || this.failing.has(method)) throw Object.assign(new Error(`GitHub ${method} failed`), { status: 500 });
  }

  async listPrivateRepos() {
    this.guard("listPrivateRepos");
    return this.repos.filter((repo) => repo.private);
  }

  async getRepo(repoId: number) {
    this.repoCalls++;
    this.guard("getRepo");
    return this.repos.find((repo) => repo.id === repoId) ?? null;
  }

  async checkRunnerAccess(repoFullName: string) {
    this.guard("checkRunnerAccess");
    if (!this.repos.some((repo) => repo.fullName === repoFullName)) return { ok: false, missing: [MISSING_REPOSITORY] };
    return this.access;
  }

  async generateJitConfig(repoFullName: string, runner: { name: string; labels: string[] }) {
    this.jitCalls.push({ repoFullName, ...runner });
    this.guard("generateJitConfig");
    const runnerId = this.nextRunnerId++;
    this.runners.set(runnerId, { id: runnerId, repoFullName, ...runner, status: "offline", busy: false });
    await this.duringJit?.();
    return { jitConfig: `fake-jit-config-for-${runner.name}`, runnerId };
  }

  async getRunner(_repoFullName: string, runnerId: number) {
    this.guard("getRunner");
    const runner = this.runners.get(runnerId);
    return runner ? { id: runner.id, status: runner.status, busy: runner.busy } : null;
  }

  async deleteRunner(_repoFullName: string, runnerId: number) {
    this.deleteCalls.push(runnerId);
    this.guard("deleteRunner");
    this.runners.delete(runnerId);
  }

  async findRunnerId(_repoFullName: string, runnerName: string) {
    this.guard("findRunnerId");
    return [...this.runners.values()].find((runner) => runner.name === runnerName)?.id ?? null;
  }

  async findJobForRunner(_repoFullName: string, runnerName: string) {
    this.guard("findJobForRunner");
    return this.jobs.get(runnerName) ?? null;
  }

  async listRunners(repoFullName: string) {
    this.listCalls++;
    this.guard("listRunners");
    return [...this.runners.values()]
      .filter((runner) => runner.repoFullName === repoFullName)
      .map(({ id, name, status, busy }) => ({ id, name, status, busy }));
  }

  async retireIdleRunner(repoFullName: string, runnerId: number): Promise<"retired" | "busy"> {
    this.retireCalls.push({ repoFullName, runnerId });
    this.guard("retireIdleRunner");
    const runner = this.runners.get(runnerId);
    if (runner) this.beforeRetire?.(runner);
    // As GitHub is assumed to: a runner executing a job cannot be removed.
    if (this.runners.get(runnerId)?.busy) return "busy";
    this.runners.delete(runnerId);
    return "retired";
  }

  async findJobsForRunners(_repoFullName: string, runnerNames: string[]) {
    this.guard("findJobsForRunners");
    const found = new Map<string, JobMatch>();
    for (const name of runnerNames) {
      const job = this.jobs.get(name);
      if (job) found.set(name, job);
    }
    return found;
  }

  // ── Test controls ──────────────────────────────────────────────────────────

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
