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
 * Priority: provided token (from OAuth session) → GITHUB_TOKEN env var.
 */
export function getOctokit(token?: string | null): Octokit {
  const resolvedToken = token ?? process.env.GITHUB_TOKEN;
  if (!resolvedToken) {
    throw new Error(
      "No GitHub token available. Configure GITHUB_TOKEN or log in via GitHub OAuth."
    );
  }
  return new Octokit({ auth: resolvedToken });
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

/** Get OAuth scopes for the given token (for settings page). */
export async function getTokenScopes(
  token?: string | null
): Promise<string[] | null> {
  try {
    const octokit = getOctokit(token);
    const response = await octokit.request("GET /");
    const scopesHeader = (response.headers as Record<string, string>)[
      "x-oauth-scopes"
    ];
    if (!scopesHeader) return null;
    return scopesHeader.split(", ").map((s: string) => s.trim());
  } catch {
    return null;
  }
}
