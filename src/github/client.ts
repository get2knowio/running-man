/**
 * Everything the server asks of GitHub, repository-scoped only. The Octokit
 * implementation is below; tests use the in-memory fake in fake.ts.
 */
import { Octokit } from "@octokit/rest";
import { variableAccessOf } from "../../shared/cloud";
import { systemClock, type Clock } from "../clock";
import { isValidRef, isValidWorkflowFile } from "../../shared/heartbeat";
import type { ListedJob } from "../db/jobs";
import { GITHUB_TIMEOUT_MS, type AppInfo, type CredentialStore, type InstallationInfo } from "./credentials";

export type { AppInfo, InstallationInfo, ListedJob };

export interface RepoInfo {
  id: number;
  fullName: string;
  private: boolean;
}

export interface AccessResult {
  ok: boolean;
  missing: string[];
}

export interface JitRegistration {
  /** The launch secret. Returned to the claiming worker and nowhere else. */
  jitConfig: string;
  runnerId: number;
}

export interface RunnerStatus {
  id: number;
  status: "online" | "offline";
  busy: boolean;
}

export interface ListedRunner extends RunnerStatus {
  name: string;
}

export interface JobMatch {
  runId: number;
  jobId: number;
  url: string;
  conclusion: string | null;
}

/** Why a request of 006 did not succeed. Never GitHub's own message text. */
export type GitHubFailure = "not_permitted" | "rate_limited" | "gone" | "unreachable";
/** `truncated`: GitHub had more than the one page that was asked for, so `value` is not all there is. */
export type GitHubResult<T> = { ok: true; value: T; truncated?: true } | GitHubRefusal;
/**
 * `credential`: set on a `gone` that is about who is asking and not about what was asked for. GitHub did
 * not accept the token (401), or issues none for the installation (suspended, uninstalled or deleted).
 */
export interface GitHubRefusal<F = GitHubFailure> {
  ok: false;
  failure: F;
  credential?: true;
}

/** An Actions variable as GitHub holds it. GitHub does not say who changed it. */
export interface VariableValue {
  value: string;
  updatedAt: number | null;
}

export interface ListedRun {
  id: number;
  runAttempt: number;
  status: string;
  createdAt: number;
}

/** One run of one workflow, as GitHub lists it. */
export interface WorkflowRun {
  id: number;
  /** `queued`, `in_progress`, `completed`, or another of GitHub's words for a run that has not finished. */
  status: string;
  conclusion: string | null;
  /** What started it, in GitHub's word: `workflow_dispatch` for a run a dispatch started, `push`, `schedule` and so on. */
  event: string;
  createdAt: number;
  /** For a completed run: about when it finished. */
  updatedAt: number;
}

/** Why a dispatch did not happen. `not_dispatchable` is GitHub's 422: no `workflow_dispatch` trigger on that ref, or no such ref. */
export type DispatchResult = { ok: true } | GitHubRefusal<GitHubFailure | "not_dispatchable">;

export type RunFilter = { status: "queued" | "in_progress" } | { completedSince: number };

/** One line of GitHub's billing usage report, as reported. */
export interface BillingUsageItem {
  date: string;
  product: string;
  sku: string;
  quantity: number;
  unitType: string;
  grossAmount: number;
  discountAmount: number;
  netAmount: number;
  repositoryName: string | null;
}

/**
 * Where a runner is registered. A bare repository name is the primary repository through its
 * installation, as 0.6.x called it; every other target names its installation.
 */
export type Place =
  | { kind: "repository"; installationId?: number; repoFullName: string }
  | { kind: "organization"; installationId: number; org: string; groupId: number };
export type Where = string | Place;

export const installationOf = (where: Where): number | undefined => (typeof where === "string" ? undefined : where.installationId);
/** The repository of a repository place; null for an organization's group. */
export const repositoryOf = (where: Where): string | null =>
  typeof where === "string" ? where : where.kind === "repository" ? where.repoFullName : null;
/** One line for a log or a map key. Never shown to an operator. */
export const placeKey = (where: Where): string =>
  typeof where === "string"
    ? where
    : where.kind === "repository"
      ? where.installationId === undefined
        ? where.repoFullName
        : `${where.installationId}:${where.repoFullName}`
      : `${where.installationId}:org:${where.org}:${where.groupId}`;

/** A runner group as GitHub describes it. */
export interface RunnerGroupInfo {
  id: number;
  name: string;
  /** `selected`, `all` or `private`, in GitHub's word. */
  visibility: string;
  allowsPublicRepositories: boolean;
  restrictedToWorkflows: boolean;
  isDefault: boolean;
  inherited: boolean;
}

/** What GitHub last said of an installation's request allowance. */
export interface RateReading {
  limit: number | null;
  remaining: number | null;
  resetAt: number | null;
  readAt: number;
}

export interface GitHubPort {
  /** Of the installation in use, unless another is named. */
  listPrivateRepos(installationId?: number): Promise<RepoInfo[]>;
  /** Every repository of an installation, public ones too: one listing answers for all its targets. Throws when it cannot be had whole. */
  listRepos(installationId?: number): Promise<RepoInfo[]>;
  /** A repository the connection can access, or null. */
  getRepo(repoId: number, installationId?: number): Promise<RepoInfo | null>;
  checkRunnerAccess(repoFullName: string, installationId?: number): Promise<AccessResult>;
  /** The permissions an installation's token holds now; `refresh` asks GitHub for a new token first. */
  installationPermissions(installationId: number, options?: { refresh?: boolean }): Promise<GitHubResult<Record<string, string>>>;
  // ── Cloud switch, job observation, spend and installations (006: contracts/github-port.md) ──
  /** The installation's level for Actions variables, from its token. `refresh` asks GitHub for a new token first. */
  variableAccess(options?: { refresh?: boolean }): Promise<GitHubResult<"none" | "read" | "write">>;
  /** Null when the variable does not exist. */
  getVariable(repoFullName: string, name: string): Promise<GitHubResult<VariableValue | null>>;
  /** Changes the variable, creating it when it does not exist. */
  setVariable(repoFullName: string, name: string, value: string): Promise<GitHubResult<null>>;
  /** A variable that is already gone counts as done. */
  deleteVariable(repoFullName: string, name: string): Promise<GitHubResult<null>>;
  listRuns(repoFullName: string, filter: RunFilter, installationId?: number): Promise<GitHubResult<ListedRun[]>>;
  listRunJobs(repoFullName: string, runId: number, installationId?: number): Promise<GitHubResult<ListedJob[]>>;
  /** Needs the optional Organization permission "Administration: read". */
  organizationBillingUsage(org: string, year: number, month: number): Promise<GitHubResult<BillingUsageItem[]>>;
  // ── The availability heartbeat (0.6.0) ──
  /** The repository's default branch. Needs only "Metadata: read". */
  getDefaultBranch(repoFullName: string): Promise<GitHubResult<string>>;
  /** The newest run of one workflow file on a branch (at most one), or the newest that succeeded. `gone`: no such workflow. */
  listWorkflowRuns(repoFullName: string, workflowFile: string, filter: { branch: string; status?: "success" }): Promise<GitHubResult<WorkflowRun[]>>;
  /** Starts one run of one workflow file on a ref. Needs "Actions: write". The only request that starts anything in a repository. */
  dispatchWorkflow(repoFullName: string, workflowFile: string, ref: string): Promise<DispatchResult>;
  /** With an App's own credentials: the primary repository's App unless one is named. */
  listInstallations(appRef?: string): Promise<GitHubResult<InstallationInfo[]>>;
  getApp(appRef?: string): Promise<GitHubResult<AppInfo>>;
  /** Creates the registration immediately: call only after verification passed. */
  generateJitConfig(where: Where, runner: { name: string; labels: string[] }): Promise<JitRegistration>;
  getRunner(where: Where, runnerId: number): Promise<RunnerStatus | null>;
  /** A runner that is already gone counts as success. */
  deleteRunner(where: Where, runnerId: number): Promise<void>;
  /** The registration with exactly this name, or null. */
  findRunnerId(where: Where, runnerName: string): Promise<number | null>;
  /** Jobs are a repository's: `where` is the repository to look in. */
  findJobForRunner(where: Where, runnerName: string, knownRunId?: number | null): Promise<JobMatch | null>;
  /** Every self-hosted runner of the repository, or of the organization's runner group. */
  listRunners(where: Where): Promise<ListedRunner[]>;
  /**
   * Withdraws an idle runner's registration. `busy` when GitHub refuses because
   * a job is running; throws on anything else, which permits nothing.
   */
  retireIdleRunner(where: Where, runnerId: number): Promise<"retired" | "busy">;
  /** One scan for several runners, by name. Runners with no job found are absent. `where` is the repository to look in. */
  findJobsForRunners(where: Where, runnerNames: string[], knownRunIds?: number[]): Promise<Map<string, JobMatch>>;
  // ── Runner groups of an organization (010). No call can open a group to all repositories or to public ones. ──
  /** Creates a group only selected repositories can use and public repositories cannot. A refusal (the plan, the permission) is an answer. */
  createRunnerGroup(installationId: number, org: string, group: { name: string; repositoryIds: number[] }): Promise<GitHubResult<RunnerGroupInfo>>;
  /** Null when the group does not exist. */
  getRunnerGroup(installationId: number, org: string, groupId: number): Promise<GitHubResult<RunnerGroupInfo | null>>;
  /** Only to find whether a name is taken. */
  listRunnerGroups(installationId: number, org: string): Promise<GitHubResult<Array<{ id: number; name: string }>>>;
  /** The ids of the group's member repositories; `truncated` when GitHub had more than could be listed. */
  listRunnerGroupRepositories(installationId: number, org: string, groupId: number): Promise<GitHubResult<number[]>>;
  /** Writes the whole member list. */
  setRunnerGroupRepositories(installationId: number, org: string, groupId: number, repositoryIds: number[]): Promise<GitHubResult<null>>;
  /** Puts the group's settings back: selected repositories only, no public repositories, no workflow restriction. */
  restoreRunnerGroup(installationId: number, org: string, groupId: number): Promise<GitHubResult<null>>;
  /** A group that is already gone counts as done. */
  deleteRunnerGroup(installationId: number, org: string, groupId: number): Promise<GitHubResult<null>>;
  /** GitHub's last word on an installation's request allowance (the primary repository's when none is named); null before any answer. */
  rateOf(installationId?: number): RateReading | null;
}

export const MISSING_ADMINISTRATION = "Repository permission “Administration: read and write”";
export const MISSING_ACTIONS = "Repository permission “Actions: read”";
export const MISSING_REPOSITORY = "Access to the repository for the GitHub App installation";
export const MISSING_ORG_RUNNERS = "Organization permission “Self-hosted runners: Read and write”";
/** The key GitHub reports that permission under. */
export const ORG_RUNNERS_PERMISSION = "organization_self_hosted_runners";

/** The repository's default runner group. */
export const DEFAULT_RUNNER_GROUP_ID = 1;
export const JIT_WORK_FOLDER = "_work";
const MAX_REPO_PAGES = 20;

export const isHttpStatus = (error: unknown, ...statuses: number[]) =>
  typeof error === "object" && error !== null && statuses.includes((error as { status?: number }).status ?? 0);

/** GitHub answers 403 when it is asked too often as well. That says nothing about access. */
export function isRateLimited(error: unknown): boolean {
  if (!isHttpStatus(error, 403)) return false;
  const { message, response } = error as { message?: string; response?: { headers?: Record<string, unknown> } };
  const headers = response?.headers ?? {};
  return headers["retry-after"] !== undefined || String(headers["x-ratelimit-remaining"]) === "0" || /rate limit/i.test(message ?? "");
}

/** GitHub no longer issues tokens for the installation: uninstalled, suspended or deleted. */
class InstallationRevokedError extends Error {}

function split(fullName: string): { owner: string; repo: string } {
  const [owner, repo, ...rest] = fullName.split("/");
  if (!owner || !repo || rest.length) throw new Error(`Invalid repository name "${fullName}".`);
  return { owner, repo };
}

/** A failure class for a request that threw. The error's text goes nowhere. */
export function failureOf(error: unknown): GitHubFailure {
  if (error instanceof InstallationRevokedError) return "gone";
  if (isRateLimited(error) || isHttpStatus(error, 429)) return "rate_limited";
  if (isHttpStatus(error, 403)) return "not_permitted";
  if (isHttpStatus(error, 401, 404, 410)) return "gone";
  return "unreachable";
}

/** The same as an answer, saying when it was the credential that GitHub turned down. */
export function refusalOf(error: unknown): GitHubRefusal {
  const failure = failureOf(error);
  return failure === "gone" && (error instanceof InstallationRevokedError || isHttpStatus(error, 401)) ? { ok: false, failure, credential: true } : { ok: false, failure };
}

const time = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

export function createOctokitGitHub(
  credentials: Pick<CredentialStore, "installationToken" | "forgetToken"> & Partial<Pick<CredentialStore, "listInstallations" | "appInfo" | "installationId">>,
  options: { fetch?: typeof fetch; timeoutMs?: number; /** When an allowance was read. The server's clock; a test's own. */ clock?: Clock } = {}
): GitHubPort {
  const { fetch: fetchImpl = fetch, timeoutMs = GITHUB_TIMEOUT_MS, clock = systemClock } = options;
  const request = {
    fetch: (url: string, init?: RequestInit) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
  };

  /** What each installation's answers last said of its allowance. Read from headers; nothing is requested for it. */
  const rates = new Map<number, RateReading>();
  const rateKey = (installationId?: number) => installationId ?? credentials.installationId?.() ?? 0;
  function noteRate(installationId: number | undefined, headers: Record<string, unknown> | undefined) {
    if (!headers || headers["x-ratelimit-remaining"] === undefined) return;
    const number = (value: unknown) => (Number.isFinite(Number(value)) && value !== undefined ? Number(value) : null);
    const reset = number(headers["x-ratelimit-reset"]);
    rates.set(rateKey(installationId), {
      limit: number(headers["x-ratelimit-limit"]),
      remaining: number(headers["x-ratelimit-remaining"]),
      resetAt: reset === null ? null : reset * 1000,
      readAt: clock.now(),
    });
  }

  async function client(installationId?: number) {
    const { token, permissions } = await credentials.installationToken(installationId).catch((error) => {
      if (isHttpStatus(error, 401, 403, 404) && !isRateLimited(error)) throw new InstallationRevokedError(error.message);
      throw error;
    });
    const octokit = new Octokit({
      auth: token,
      request,
      // Expected 404s are handled by the callers; keep them out of the log.
      log: { debug() {}, info() {}, warn: console.warn, error() {} },
    });
    octokit.hook.after("request", (response) => noteRate(installationId, response.headers as Record<string, unknown>));
    octokit.hook.error("request", (error) => {
      noteRate(installationId, (error as { response?: { headers?: Record<string, unknown> } }).response?.headers);
      throw error;
    });
    return { octokit, permissions };
  }

  /** A request by its route, for the routes of 010: an organization's runners and runner groups. */
  const ask = (octokit: Octokit, route: string, parameters: Record<string, unknown> = {}) =>
    (octokit.request as unknown as (route: string, parameters: Record<string, unknown>) => Promise<{ data: any }>)(route, parameters);

  const groupOf = (data: Record<string, any>): RunnerGroupInfo => ({
    id: Number(data.id),
    name: String(data.name ?? ""),
    visibility: String(data.visibility ?? ""),
    // Only an explicit "no" is a no: a description that does not say is read as allowing them, which holds the target.
    allowsPublicRepositories: data.allows_public_repositories !== false,
    restrictedToWorkflows: data.restricted_to_workflows === true,
    isDefault: data.default === true,
    inherited: data.inherited === true,
  });

  /** Every runner of an organization's group; throws when the list would be partial. */
  async function listGroupRunners(octokit: Octokit, org: string, groupId: number): Promise<ListedRunner[]> {
    const runners: ListedRunner[] = [];
    for (let page = 1; page <= 20; page++) {
      const { data } = await ask(octokit, "GET /orgs/{org}/actions/runner-groups/{runner_group_id}/runners", { org, runner_group_id: groupId, per_page: 100, page });
      const list = (data.runners ?? []) as Array<Record<string, any>>;
      runners.push(...list.map((r) => ({ id: Number(r.id), name: String(r.name), status: r.status === "online" ? ("online" as const) : ("offline" as const), busy: r.busy === true })));
      if (list.length < 100) return runners;
    }
    throw new Error("The runner group has more self-hosted runners than can be listed.");
  }

  /** `read`, or `revoked` once the installation is gone. */
  async function unlessRevoked<T>(revoked: T, read: () => Promise<T>): Promise<T> {
    try {
      return await read().catch((error) => {
        // A cached token outlives its installation: ask for a new one.
        if (!isHttpStatus(error, 401)) throw error;
        credentials.forgetToken();
        return read();
      });
    } catch (error) {
      if (error instanceof InstallationRevokedError) return revoked;
      throw error;
    }
  }

  /** One request of 006 as an answer: its value, or the class of what went wrong. */
  async function attempt<T>(run: (octokit: Octokit) => Promise<T>, installationId?: number): Promise<GitHubResult<T>> {
    try {
      const { octokit } = await client(installationId);
      return { ok: true, value: await run(octokit) };
    } catch (error) {
      // A token that outlived its installation or its permissions: the next request asks for a new one.
      if (isHttpStatus(error, 401)) credentials.forgetToken(installationId);
      return refusalOf(error);
    }
  }

  /** The same for one page of a listing: marked when GitHub says there is more than the page holds. */
  async function attemptPage<T>(run: (octokit: Octokit) => Promise<{ value: T[]; total: unknown }>, installationId?: number): Promise<GitHubResult<T[]>> {
    const result = await attempt(run, installationId);
    if (!result.ok) return result;
    const { value, total } = result.value;
    return typeof total === "number" && total > value.length ? { ok: true, value, truncated: true } : { ok: true, value };
  }

  async function listRepos(installationId?: number): Promise<RepoInfo[]> {
    const { octokit } = await client(installationId);
    const repos: RepoInfo[] = [];
    for (let page = 1; page <= MAX_REPO_PAGES; page++) {
      const { data } = await octokit.request("GET /installation/repositories", { per_page: 100, page });
      repos.push(...data.repositories.map((r) => ({ id: Number(r.id), fullName: r.full_name, private: r.private })));
      if (data.repositories.length < 100) break;
    }
    return repos;
  }

  /** Moves every wanted name that ran a job of this run into `found`. */
  async function matchRun(octokit: Octokit, repoFullName: string, runId: number, wanted: Set<string>, found: Map<string, JobMatch>) {
    const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs", {
      ...split(repoFullName),
      run_id: runId,
      per_page: 100,
    });
    for (const job of data.jobs) {
      if (!job.runner_name || !wanted.delete(job.runner_name)) continue;
      found.set(job.runner_name, { runId, jobId: Number(job.id), url: job.html_url ?? "", conclusion: job.conclusion ?? null });
    }
  }

  async function scanForJobs(octokit: Octokit, repoFullName: string, wanted: Set<string>, found: Map<string, JobMatch>, seen: Set<number>) {
    // A short job may already be complete, so look at recent runs too.
    for (const status of ["in_progress", "completed"] as const) {
      if (!wanted.size) return;
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs", {
        ...split(repoFullName),
        status,
        per_page: status === "in_progress" ? 30 : 10,
      });
      for (const run of data.workflow_runs) {
        if (!wanted.size) return;
        if (!seen.has(Number(run.id))) await matchRun(octokit, repoFullName, Number(run.id), wanted, found);
      }
    }
  }

  return {
    listPrivateRepos: async (installationId) => (await listRepos(installationId)).filter((repo) => repo.private),

    async listRepos(installationId) {
      const repos = await listRepos(installationId);
      // Missing from a partial list is not the same as out of reach.
      if (repos.length >= MAX_REPO_PAGES * 100) throw new Error("The installation has more repositories than can be listed.");
      return repos;
    },

    async installationPermissions(installationId, options = {}) {
      try {
        if (options.refresh) credentials.forgetToken(installationId);
        const { permissions } = await client(installationId);
        return { ok: true, value: permissions };
      } catch (error) {
        return refusalOf(error);
      }
    },

    getRepo: (repoId, installationId) =>
      unlessRevoked(null, async () => {
        const repos = await listRepos(installationId);
        const found = repos.find((repo) => repo.id === repoId);
        // Missing from a partial list is not the same as out of reach.
        if (!found && repos.length >= MAX_REPO_PAGES * 100) throw new Error("The installation has more repositories than can be listed.");
        return found ?? null;
      }),

    // Blind to the Variables permission on purpose: its absence must never fail "runner access" (FR-025).
    checkRunnerAccess: (repoFullName, installationId) =>
      unlessRevoked({ ok: false, missing: [MISSING_REPOSITORY] }, async () => {
        // Permissions may have been approved since the cached token was issued.
        let { octokit, permissions } = await client(installationId);
        if (permissions.administration !== undefined && permissions.administration !== "write") {
          credentials.forgetToken();
          ({ octokit, permissions } = await client(installationId));
        }
        const missing: string[] = [];
        const probe = async (route: "GET /repos/{owner}/{repo}/actions/runners" | "GET /repos/{owner}/{repo}/actions/runs", label: string) => {
          try {
            await octokit.request(route, { ...split(repoFullName), per_page: 1 });
          } catch (error) {
            if (!isHttpStatus(error, 403, 404) || isRateLimited(error)) throw error;
            missing.push(label);
          }
        };
        await probe("GET /repos/{owner}/{repo}/actions/runners", MISSING_ADMINISTRATION);
        // Listing only proves read access; registering needs write.
        if (!missing.length && permissions.administration !== undefined && permissions.administration !== "write") {
          missing.push(MISSING_ADMINISTRATION);
        }
        await probe("GET /repos/{owner}/{repo}/actions/runs", MISSING_ACTIONS);
        return { ok: missing.length === 0, missing };
      }),

    async generateJitConfig(where, runner) {
      const { octokit } = await client(installationOf(where));
      if (typeof where !== "string" && where.kind === "organization") {
        const { data } = await ask(octokit, "POST /orgs/{org}/actions/runners/generate-jitconfig", {
          org: where.org,
          name: runner.name,
          labels: runner.labels,
          // Only ever the group this place names: the one Running Man created and recorded.
          runner_group_id: where.groupId,
          work_folder: JIT_WORK_FOLDER,
        });
        return { jitConfig: data.encoded_jit_config, runnerId: Number(data.runner.id) };
      }
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig", {
        ...split(repositoryOf(where)!),
        name: runner.name,
        labels: runner.labels,
        runner_group_id: DEFAULT_RUNNER_GROUP_ID,
        work_folder: JIT_WORK_FOLDER,
      });
      return { jitConfig: data.encoded_jit_config, runnerId: Number(data.runner.id) };
    },

    async getRunner(where, runnerId) {
      const { octokit } = await client(installationOf(where));
      try {
        if (typeof where !== "string" && where.kind === "organization") {
          const { data } = await ask(octokit, "GET /orgs/{org}/actions/runners/{runner_id}", { org: where.org, runner_id: runnerId });
          return { id: Number(data.id), status: data.status === "online" ? "online" : "offline", busy: data.busy === true };
        }
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runners/{runner_id}", {
          ...split(repositoryOf(where)!),
          runner_id: runnerId,
        });
        return { id: Number(data.id), status: data.status === "online" ? "online" : "offline", busy: data.busy };
      } catch (error) {
        if (isHttpStatus(error, 404)) return null;
        throw error;
      }
    },

    async deleteRunner(where, runnerId) {
      const { octokit } = await client(installationOf(where));
      try {
        if (typeof where !== "string" && where.kind === "organization") {
          await ask(octokit, "DELETE /orgs/{org}/actions/runners/{runner_id}", { org: where.org, runner_id: runnerId });
          return;
        }
        await octokit.request("DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}", {
          ...split(repositoryOf(where)!),
          runner_id: runnerId,
        });
      } catch (error) {
        if (!isHttpStatus(error, 404)) throw error;
      }
    },

    async findRunnerId(where, runnerName) {
      const { octokit } = await client(installationOf(where));
      if (typeof where !== "string" && where.kind === "organization") {
        return (await listGroupRunners(octokit, where.org, where.groupId)).find((runner) => runner.name === runnerName)?.id ?? null;
      }
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runners", {
        ...split(repositoryOf(where)!),
        name: runnerName,
        per_page: 100,
      });
      const found = data.runners.find((runner) => runner.name === runnerName);
      return found ? Number(found.id) : null;
    },

    async findJobForRunner(where, runnerName, knownRunId) {
      const repoFullName = repositoryOf(where);
      // Jobs belong to a repository: an organization's group has none of its own.
      if (repoFullName === null) return null;
      const { octokit } = await client(installationOf(where));
      const wanted = new Set([runnerName]);
      const found = new Map<string, JobMatch>();
      if (knownRunId) await matchRun(octokit, repoFullName, knownRunId, wanted, found);
      else await scanForJobs(octokit, repoFullName, wanted, found, new Set());
      return found.get(runnerName) ?? null;
    },

    async listRunners(where) {
      const { octokit } = await client(installationOf(where));
      if (typeof where !== "string" && where.kind === "organization") return listGroupRunners(octokit, where.org, where.groupId);
      const runners: ListedRunner[] = [];
      for (let page = 1; page <= 20; page++) {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runners", {
          ...split(repositoryOf(where)!),
          per_page: 100,
          page,
        });
        runners.push(
          ...data.runners.map((r) => ({
            id: Number(r.id),
            name: r.name,
            status: r.status === "online" ? ("online" as const) : ("offline" as const),
            busy: r.busy,
          }))
        );
        if (data.runners.length < 100) return runners;
      }
      // A partial list would read as "these registrations are gone".
      throw new Error("The repository has more self-hosted runners than can be listed.");
    },

    async retireIdleRunner(where, runnerId) {
      const { octokit } = await client(installationOf(where));
      try {
        if (typeof where !== "string" && where.kind === "organization") {
          await ask(octokit, "DELETE /orgs/{org}/actions/runners/{runner_id}", { org: where.org, runner_id: runnerId });
        } else {
          await octokit.request("DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}", {
            ...split(repositoryOf(where)!),
            runner_id: runnerId,
          });
        }
      } catch (error) {
        // Verify in the live run: the status GitHub gives for a runner that is executing a job.
        if (isHttpStatus(error, 422)) return "busy";
        if (!isHttpStatus(error, 404)) throw error;
      }
      return "retired";
    },

    async findJobsForRunners(where, runnerNames, knownRunIds = []) {
      const found = new Map<string, JobMatch>();
      const repoFullName = repositoryOf(where);
      if (repoFullName === null) return found;
      const { octokit } = await client(installationOf(where));
      const wanted = new Set(runnerNames);
      const seen = new Set<number>();
      for (const runId of knownRunIds) {
        if (seen.has(runId) || !wanted.size) continue;
        seen.add(runId);
        await matchRun(octokit, repoFullName, runId, wanted, found);
      }
      if (wanted.size) await scanForJobs(octokit, repoFullName, wanted, found, seen);
      return found;
    },

    // ── Runner groups (010) ──────────────────────────────────────────────────

    createRunnerGroup: (installationId, org, group) =>
      attempt(async (octokit) => {
        try {
          const { data } = await ask(octokit, "POST /orgs/{org}/actions/runner-groups", {
            org,
            name: group.name,
            // Never anything else: the parameters to widen a group do not exist in this port.
            visibility: "selected",
            selected_repository_ids: group.repositoryIds,
            allows_public_repositories: false,
            restricted_to_workflows: false,
          });
          return groupOf(data);
        } catch (error) {
          // A plan that does not offer runner groups answers with a refusal of some kind: all of them mean "not here".
          if (isHttpStatus(error, 422, 409)) throw Object.assign(new Error("runner group refused"), { status: 403 });
          throw error;
        }
      }, installationId),

    getRunnerGroup: (installationId, org, groupId) =>
      attempt(async (octokit) => {
        try {
          const { data } = await ask(octokit, "GET /orgs/{org}/actions/runner-groups/{runner_group_id}", { org, runner_group_id: groupId });
          return groupOf(data);
        } catch (error) {
          if (isHttpStatus(error, 404)) return null;
          throw error;
        }
      }, installationId),

    listRunnerGroups: (installationId, org) =>
      attempt(async (octokit) => {
        const { data } = await ask(octokit, "GET /orgs/{org}/actions/runner-groups", { org, per_page: 100 });
        return ((data.runner_groups ?? []) as Array<Record<string, any>>).map((entry) => ({ id: Number(entry.id), name: String(entry.name ?? "") }));
      }, installationId),

    async listRunnerGroupRepositories(installationId, org, groupId) {
      const result = await attempt(async (octokit) => {
        const { data } = await ask(octokit, "GET /orgs/{org}/actions/runner-groups/{runner_group_id}/repositories", { org, runner_group_id: groupId, per_page: 100 });
        return { ids: ((data.repositories ?? []) as Array<{ id: number }>).map((repo) => Number(repo.id)), total: data.total_count as unknown };
      }, installationId);
      if (!result.ok) return result;
      const { ids, total } = result.value;
      return typeof total === "number" && total > ids.length ? { ok: true, value: ids, truncated: true } : { ok: true, value: ids };
    },

    setRunnerGroupRepositories: (installationId, org, groupId, repositoryIds) =>
      attempt(async (octokit) => {
        await ask(octokit, "PUT /orgs/{org}/actions/runner-groups/{runner_group_id}/repositories", { org, runner_group_id: groupId, selected_repository_ids: repositoryIds });
        return null;
      }, installationId),

    restoreRunnerGroup: (installationId, org, groupId) =>
      attempt(async (octokit) => {
        await ask(octokit, "PATCH /orgs/{org}/actions/runner-groups/{runner_group_id}", {
          org,
          runner_group_id: groupId,
          visibility: "selected",
          allows_public_repositories: false,
          restricted_to_workflows: false,
        });
        return null;
      }, installationId),

    deleteRunnerGroup: (installationId, org, groupId) =>
      attempt(async (octokit) => {
        try {
          await ask(octokit, "DELETE /orgs/{org}/actions/runner-groups/{runner_group_id}", { org, runner_group_id: groupId });
        } catch (error) {
          if (!isHttpStatus(error, 404)) throw error;
        }
        return null;
      }, installationId),

    rateOf: (installationId) => rates.get(rateKey(installationId)) ?? null,

    async variableAccess(options = {}) {
      try {
        if (options.refresh) credentials.forgetToken();
        const { permissions } = await client();
        return { ok: true, value: variableAccessOf(permissions) };
      } catch (error) {
        return refusalOf(error);
      }
    },

    getVariable: (repoFullName, name) =>
      attempt(async (octokit) => {
        try {
          const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/variables/{name}", { ...split(repoFullName), name });
          return { value: String(data.value ?? ""), updatedAt: time(data.updated_at) };
        } catch (error) {
          if (isHttpStatus(error, 404)) return null;
          throw error;
        }
      }),

    setVariable: (repoFullName, name, value) =>
      attempt(async (octokit) => {
        try {
          await octokit.request("PATCH /repos/{owner}/{repo}/actions/variables/{name}", { ...split(repoFullName), name, value });
        } catch (error) {
          if (!isHttpStatus(error, 404)) throw error;
          await octokit.request("POST /repos/{owner}/{repo}/actions/variables", { ...split(repoFullName), name, value });
        }
        return null;
      }),

    deleteVariable: (repoFullName, name) =>
      attempt(async (octokit) => {
        try {
          await octokit.request("DELETE /repos/{owner}/{repo}/actions/variables/{name}", { ...split(repoFullName), name });
        } catch (error) {
          if (!isHttpStatus(error, 404)) throw error;
        }
        return null;
      }),

    listRuns: (repoFullName, filter, installationId) =>
      attemptPage(async (octokit) => {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs", {
          ...split(repoFullName),
          ...("status" in filter
            ? { status: filter.status, per_page: 50 }
            : { status: "completed" as const, created: `>=${new Date(filter.completedSince).toISOString()}`, per_page: 50 }),
        });
        const runs = data.workflow_runs.map((run) => ({
          id: Number(run.id),
          runAttempt: Number(run.run_attempt ?? 1),
          status: String(run.status ?? ""),
          createdAt: time(run.created_at) ?? 0,
        }));
        return { value: runs, total: data.total_count };
      }, installationId),

    listRunJobs: (repoFullName, runId, installationId) =>
      attemptPage(async (octokit) => {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs", {
          ...split(repoFullName),
          run_id: runId,
          per_page: 100,
        });
        const jobs = data.jobs.map(
          (job): ListedJob => ({
            id: Number(job.id),
            runId: Number(job.run_id),
            runAttempt: Number(job.run_attempt ?? 1),
            workflowName: job.workflow_name ?? null,
            ...(typeof job.name === "string" && job.name !== "" ? { name: job.name } : {}),
            htmlUrl: job.html_url ?? null,
            labels: Array.isArray(job.labels) ? job.labels.map(String) : [],
            status: String(job.status),
            conclusion: job.conclusion ?? null,
            createdAt: time(job.created_at) ?? time(job.started_at) ?? 0,
            startedAt: time(job.started_at),
            completedAt: time(job.completed_at),
            // A job no runner has taken is listed with a runner id of 0 and empty names, or with nulls.
            runnerId: job.runner_id || null,
            runnerName: job.runner_name || null,
            runnerGroupName: job.runner_group_name || null,
          })
        );
        return { value: jobs, total: data.total_count };
      }, installationId),

    organizationBillingUsage: (org, year, month) =>
      attempt(async (octokit) => {
        const { data } = await octokit.request("GET /organizations/{org}/settings/billing/usage", { org, year, month });
        const items = (data as { usageItems?: Array<Record<string, unknown>> }).usageItems ?? [];
        return items.map(billingItem);
      }),

    getDefaultBranch: (repoFullName) =>
      attempt(async (octokit) => {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}", split(repoFullName));
        return String(data.default_branch);
      }),

    listWorkflowRuns: (repoFullName, workflowFile, filter) =>
      attempt(async (octokit) => {
        // Never a name that could address anything but one workflow file: checked here as well as where it is saved.
        if (!isValidWorkflowFile(workflowFile) || !isValidRef(filter.branch)) throw Object.assign(new Error("Invalid workflow file or branch."), { status: 404 });
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs", {
          ...split(repoFullName),
          workflow_id: workflowFile,
          branch: filter.branch,
          ...(filter.status ? { status: filter.status } : {}),
          per_page: 1,
        });
        return data.workflow_runs.slice(0, 1).map((run) => ({
          id: Number(run.id),
          status: String(run.status ?? ""),
          conclusion: run.conclusion ?? null,
          event: String(run.event ?? ""),
          createdAt: time(run.created_at) ?? 0,
          updatedAt: time(run.updated_at) ?? time(run.created_at) ?? 0,
        }));
      }),

    async dispatchWorkflow(repoFullName, workflowFile, ref) {
      if (!isValidWorkflowFile(workflowFile) || !isValidRef(ref)) return { ok: false, failure: "not_dispatchable" };
      try {
        let { octokit, permissions } = await client();
        // "Actions: Read and write" may have been approved since the cached token was issued, and a token
        // keeps what it was issued with: ask for a new one rather than be refused with the old.
        if (permissions.actions !== undefined && permissions.actions !== "write") {
          credentials.forgetToken();
          ({ octokit, permissions } = await client());
        }
        await octokit.request("POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", { ...split(repoFullName), workflow_id: workflowFile, ref });
        return { ok: true };
      } catch (error) {
        if (isHttpStatus(error, 422)) return { ok: false, failure: "not_dispatchable" };
        // A token says what was granted when it was issued: the next attempt asks for a new one.
        if (isHttpStatus(error, 401, 403) && !isRateLimited(error)) credentials.forgetToken();
        return refusalOf(error);
      }
    },

    async listInstallations(appRef) {
      try {
        if (!credentials.listInstallations) return { ok: false, failure: "unreachable" };
        return { ok: true, value: await credentials.listInstallations(appRef) };
      } catch (error) {
        return { ok: false, failure: failureOf(error) };
      }
    },

    async getApp(appRef) {
      try {
        if (!credentials.appInfo) return { ok: false, failure: "unreachable" };
        return { ok: true, value: await credentials.appInfo(appRef) };
      } catch (error) {
        return { ok: false, failure: failureOf(error) };
      }
    },
  };
}

/** One usage item as GitHub's billing interface writes it. Shared with the supplied-token route. */
export function billingItem(item: Record<string, unknown>): BillingUsageItem {
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : NaN);
  return {
    date: String(item.date ?? ""),
    product: String(item.product ?? ""),
    sku: String(item.sku ?? ""),
    quantity: number(item.quantity),
    unitType: String(item.unitType ?? ""),
    grossAmount: number(item.grossAmount),
    discountAmount: number(item.discountAmount),
    netAmount: number(item.netAmount),
    repositoryName: typeof item.repositoryName === "string" && item.repositoryName !== "" ? item.repositoryName : null,
  };
}
