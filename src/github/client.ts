import { Octokit } from "@octokit/rest";
import type { PoolRow } from "../db/schema";

export interface GitHubRunner {
  id: number;
  name: string;
  status: string;
  busy: boolean;
  labels: Array<{ id: number; name: string; type: string }>;
}

/**
 * Returns an Octokit instance.
 * The caller supplies a short-lived GitHub App installation token.
 */
export function getOctokit(token?: string | null): Octokit {
  if (!token) throw new Error("No GitHub App installation token is available.");
  return new Octokit({ auth: token });
}

function parseRepoTarget(target: string): { owner: string; repo: string } {
  const idx = target.indexOf("/");
  if (idx === -1)
    throw new Error(`Invalid repo target "${target}". Expected "owner/repo".`);
  return { owner: target.slice(0, idx), repo: target.slice(idx + 1) };
}

export async function mintRegistrationToken(
  pool: PoolRow,
  token?: string | null
): Promise<string> {
  const octokit = getOctokit(token);

  if (pool.target_type === "org") {
    const { data } = await octokit.request(
      "POST /orgs/{org}/actions/runners/registration-token",
      { org: pool.target }
    );
    return data.token;
  } else {
    const { owner, repo } = parseRepoTarget(pool.target);
    const { data } = await octokit.request(
      "POST /repos/{owner}/{repo}/actions/runners/registration-token",
      { owner, repo }
    );
    return data.token;
  }
}

export async function listRunners(
  pool: PoolRow,
  token?: string | null
): Promise<GitHubRunner[]> {
  const octokit = getOctokit(token);

  if (pool.target_type === "org") {
    const { data } = await octokit.request(
      "GET /orgs/{org}/actions/runners",
      { org: pool.target, per_page: 100 }
    );
    return data.runners as GitHubRunner[];
  } else {
    const { owner, repo } = parseRepoTarget(pool.target);
    const { data } = await octokit.request(
      "GET /repos/{owner}/{repo}/actions/runners",
      { owner, repo, per_page: 100 }
    );
    return data.runners as GitHubRunner[];
  }
}

export async function deleteRunner(
  pool: PoolRow,
  runnerId: number,
  token?: string | null
): Promise<void> {
  const octokit = getOctokit(token);

  if (pool.target_type === "org") {
    await octokit.request(
      "DELETE /orgs/{org}/actions/runners/{runner_id}",
      { org: pool.target, runner_id: runnerId }
    );
  } else {
    const { owner, repo } = parseRepoTarget(pool.target);
    await octokit.request(
      "DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}",
      { owner, repo, runner_id: runnerId }
    );
  }
}
