/**
 * Everything the server asks of GitHub, repository-scoped only. The Octokit
 * implementation is below; tests use the in-memory fake in fake.ts.
 */
import { Octokit } from "@octokit/rest";
import { GITHUB_TIMEOUT_MS, type CredentialStore } from "./credentials";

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

export interface GitHubPort {
  listPrivateRepos(): Promise<RepoInfo[]>;
  /** A repository the connection can access, or null. */
  getRepo(repoId: number): Promise<RepoInfo | null>;
  checkRunnerAccess(repoFullName: string): Promise<AccessResult>;
  /** Creates the registration immediately: call only after verification passed. */
  generateJitConfig(repoFullName: string, runner: { name: string; labels: string[] }): Promise<JitRegistration>;
  getRunner(repoFullName: string, runnerId: number): Promise<RunnerStatus | null>;
  /** A runner that is already gone counts as success. */
  deleteRunner(repoFullName: string, runnerId: number): Promise<void>;
  /** The registration with exactly this name, or null. */
  findRunnerId(repoFullName: string, runnerName: string): Promise<number | null>;
  findJobForRunner(repoFullName: string, runnerName: string, knownRunId?: number | null): Promise<JobMatch | null>;
  /** Every self-hosted runner of the repository. */
  listRunners(repoFullName: string): Promise<ListedRunner[]>;
  /**
   * Withdraws an idle runner's registration. `busy` when GitHub refuses because
   * a job is running; throws on anything else, which permits nothing.
   */
  retireIdleRunner(repoFullName: string, runnerId: number): Promise<"retired" | "busy">;
  /** One scan for several runners, by name. Runners with no job found are absent. */
  findJobsForRunners(repoFullName: string, runnerNames: string[], knownRunIds?: number[]): Promise<Map<string, JobMatch>>;
}

export const MISSING_ADMINISTRATION = "Repository permission “Administration: read and write”";
export const MISSING_ACTIONS = "Repository permission “Actions: read”";
export const MISSING_REPOSITORY = "Access to the repository for the GitHub App installation";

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

export function createOctokitGitHub(
  credentials: Pick<CredentialStore, "installationToken" | "forgetToken">,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {}
): GitHubPort {
  const { fetch: fetchImpl = fetch, timeoutMs = GITHUB_TIMEOUT_MS } = options;
  const request = {
    fetch: (url: string, init?: RequestInit) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
  };

  async function client() {
    const { token, permissions } = await credentials.installationToken().catch((error) => {
      if (isHttpStatus(error, 401, 403, 404) && !isRateLimited(error)) throw new InstallationRevokedError(error.message);
      throw error;
    });
    const octokit = new Octokit({
      auth: token,
      request,
      // Expected 404s are handled by the callers; keep them out of the log.
      log: { debug() {}, info() {}, warn: console.warn, error() {} },
    });
    return { octokit, permissions };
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

  async function listRepos(): Promise<RepoInfo[]> {
    const { octokit } = await client();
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
    listPrivateRepos: async () => (await listRepos()).filter((repo) => repo.private),

    getRepo: (repoId) =>
      unlessRevoked(null, async () => {
        const repos = await listRepos();
        const found = repos.find((repo) => repo.id === repoId);
        // Missing from a partial list is not the same as out of reach.
        if (!found && repos.length >= MAX_REPO_PAGES * 100) throw new Error("The installation has more repositories than can be listed.");
        return found ?? null;
      }),

    checkRunnerAccess: (repoFullName) =>
      unlessRevoked({ ok: false, missing: [MISSING_REPOSITORY] }, async () => {
        // Permissions may have been approved since the cached token was issued.
        let { octokit, permissions } = await client();
        if (permissions.administration !== undefined && permissions.administration !== "write") {
          credentials.forgetToken();
          ({ octokit, permissions } = await client());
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

    async generateJitConfig(repoFullName, runner) {
      const { octokit } = await client();
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig", {
        ...split(repoFullName),
        name: runner.name,
        labels: runner.labels,
        runner_group_id: DEFAULT_RUNNER_GROUP_ID,
        work_folder: JIT_WORK_FOLDER,
      });
      return { jitConfig: data.encoded_jit_config, runnerId: Number(data.runner.id) };
    },

    async getRunner(repoFullName, runnerId) {
      const { octokit } = await client();
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runners/{runner_id}", {
          ...split(repoFullName),
          runner_id: runnerId,
        });
        return { id: Number(data.id), status: data.status === "online" ? "online" : "offline", busy: data.busy };
      } catch (error) {
        if (isHttpStatus(error, 404)) return null;
        throw error;
      }
    },

    async deleteRunner(repoFullName, runnerId) {
      const { octokit } = await client();
      try {
        await octokit.request("DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}", {
          ...split(repoFullName),
          runner_id: runnerId,
        });
      } catch (error) {
        if (!isHttpStatus(error, 404)) throw error;
      }
    },

    async findRunnerId(repoFullName, runnerName) {
      const { octokit } = await client();
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runners", {
        ...split(repoFullName),
        name: runnerName,
        per_page: 100,
      });
      const found = data.runners.find((runner) => runner.name === runnerName);
      return found ? Number(found.id) : null;
    },

    async findJobForRunner(repoFullName, runnerName, knownRunId) {
      const { octokit } = await client();
      const wanted = new Set([runnerName]);
      const found = new Map<string, JobMatch>();
      if (knownRunId) await matchRun(octokit, repoFullName, knownRunId, wanted, found);
      else await scanForJobs(octokit, repoFullName, wanted, found, new Set());
      return found.get(runnerName) ?? null;
    },

    async listRunners(repoFullName) {
      const { octokit } = await client();
      const runners: ListedRunner[] = [];
      for (let page = 1; page <= 20; page++) {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/actions/runners", {
          ...split(repoFullName),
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

    async retireIdleRunner(repoFullName, runnerId) {
      const { octokit } = await client();
      try {
        await octokit.request("DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}", {
          ...split(repoFullName),
          runner_id: runnerId,
        });
      } catch (error) {
        // Verify in the live run: the status GitHub gives for a runner that is executing a job.
        if (isHttpStatus(error, 422)) return "busy";
        if (!isHttpStatus(error, 404)) throw error;
      }
      return "retired";
    },

    async findJobsForRunners(repoFullName, runnerNames, knownRunIds = []) {
      const { octokit } = await client();
      const wanted = new Set(runnerNames);
      const found = new Map<string, JobMatch>();
      const seen = new Set<number>();
      for (const runId of knownRunIds) {
        if (seen.has(runId) || !wanted.size) continue;
        seen.add(runId);
        await matchRun(octokit, repoFullName, runId, wanted, found);
      }
      if (wanted.size) await scanForJobs(octokit, repoFullName, wanted, found, seen);
      return found;
    },
  };
}
