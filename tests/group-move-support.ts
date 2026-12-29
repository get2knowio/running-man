/**
 * One organization whose primary repository and further repositories are served through the first App (0.8.2):
 * the organization `octo` of the fake GitHub, which has not granted the permission a runner group needs until a
 * test grants it. SIMULATED: it shows what the logic does, and nothing about GitHub.
 */
import type { Snapshot, TargetView } from "../shared/snapshot";
import { addRepository, createOrganizationTarget, instanceId, listTargets, updateTarget } from "../src/db/targets";
import { createHarness, selectRepo, type Harness, type HarnessOptions } from "./support";
import { serve } from "./targets-support";

/** The installation the primary repository is reached through, on the organization `octo`. */
export const OCTO = 7;
export const SECOND = { id: 3, fullName: "octo/second", private: true };
export const THIRD = { id: 4, fullName: "octo/third", private: true };

/** The primary repository `octo/private-repo` served alone, as 0.6.x served it; two more private repositories within the App's reach. */
export async function organization(options: HarnessOptions & { granted?: boolean } = {}): Promise<Harness> {
  const h = createHarness(options);
  h.github.repos.push({ ...SECOND }, { ...THIRD });
  if (options.granted) h.github.grantOrgRunners(OCTO);
  await selectRepo(h);
  return h;
}

export const add = (h: Harness, ...repoIds: number[]) => serve(h, repoIds.map((repoId) => ({ installationId: OCTO, repoId })));

export const move = (h: Harness, targetId: string) => h.operator("POST", `/api/targets/${targetId}/group/move`, {});

/** Every target that is not removed, as written down: kind, repositories, why on its own, on its way out. */
export const rows = (h: Harness) =>
  listTargets(h.db).map((target) => ({
    kind: target.kind,
    repositories: h.db.query<{ id: number }, [string]>("SELECT repo_id AS id FROM target_repositories WHERE target_id = ? AND removed_at IS NULL ORDER BY repo_id").all(target.id).map((row) => row.id),
    fallback: target.fallbackReason,
    leaving: target.removeRequestedAt !== null,
  }));

export const shown = async (h: Harness): Promise<TargetView[]> => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).targets;

/** The target a repository is served through now. */
export const rowOf = (h: Harness, repoId: number): string =>
  h.db.query<{ id: string }, [number]>("SELECT target_id AS id FROM target_repositories WHERE repo_id = ? AND removed_at IS NULL").get(repoId)!.id;

/** Where GitHub has each registered runner: `org:<group id>` or the repository. */
export const registered = (h: Harness): string[] => [...h.github.runners.values()].map((runner) => (runner.org ? `org:${runner.groupId}` : runner.repoFullName)).sort();

/**
 * What 0.8.1 leaves when further repositories of the primary repository's organization were added with the
 * permission granted: they are in the organization's group, and the primary repository is beside it on its own.
 * Written with the same functions 0.8.1 wrote it with; the group exists at the fake GitHub as 0.8.1 created it.
 */
export function primaryBesideGroup(h: Harness, members: Array<{ id: number; fullName: string }> = [SECOND, THIRD]): Harness {
  const group = { id: 900 + h.github.groups.size, org: "octo", name: `running-man-${instanceId(h.db)}`, visibility: "selected", allowsPublicRepositories: false, restrictedToWorkflows: false, isDefault: false, inherited: false, repositoryIds: members.map((repo) => repo.id) };
  h.github.groups.set(group.id, group);
  const now = h.clock.now();
  h.db.run("UPDATE github_installations SET account_type = 'Organization' WHERE id = ?", [OCTO]);
  const target = createOrganizationTarget(h.db, { appRef: h.credentials.appOf(OCTO)!.id, installationId: OCTO, account: "octo", accountType: "Organization" }, "alice", now);
  updateTarget(h.db, target.id, { runnerGroupId: group.id, runnerGroupName: group.name, groupWritten: members.map((repo) => repo.id) });
  for (const repo of members) addRepository(h.db, target.id, repo, "alice", now);
  return h;
}
