/**
 * Targets, as an operator reads them (specs/010-several-repositories). A target is where runners
 * are registered before a job exists: one repository, or the one runner group Running Man created
 * in an organization. Pure: the same sentences on the server and in the dashboard.
 */

export type TargetKind = "organization" | "repository";

export type TargetState =
  /** Runners are registered for it. */
  | "serving"
  /** GitHub has not answered about it yet, or not for a while: what stands, stands; nothing new is registered. */
  | "checking"
  | "paused"
  | "removing"
  /** The runner group is not as Running Man left it. Only the operator puts it back. */
  | "group_changed"
  | "group_missing"
  /** The organization has not granted "Self-hosted runners: Read and write". */
  | "permission_missing"
  /** The App is suspended or no longer installed on the account. */
  | "suspended"
  /** GitHub has not answered for this account for ten minutes. */
  | "unreachable"
  | "repo_not_private"
  | "repo_unavailable"
  | "runner_access_missing";

/** States an operator ends by a button on the target. */
export const RESTORABLE: readonly TargetState[] = ["group_changed", "group_missing"];

export const needsAttention = (state: TargetState): boolean => state !== "serving" && state !== "checking" && state !== "paused" && state !== "removing";

export interface TargetText {
  /** A word or two for the table. */
  label: string;
  /** One short line: what is so, and what to do. Null when nothing needs saying. */
  line: string | null;
}

export function targetText(state: TargetState, kind: TargetKind): TargetText {
  switch (state) {
    case "serving":
      return { label: "Serving", line: null };
    case "checking":
      return { label: "Checking", line: null };
    case "paused":
      return { label: "Paused", line: "Paused here. Its idle runners are withdrawn; running jobs finish." };
    case "removing":
      return { label: "Removing", line: "Being removed. Running jobs finish first." };
    case "group_changed":
      return { label: "Runner group changed", line: "The runner group was changed in GitHub. No runner is registered until you put it back." };
    case "group_missing":
      return { label: "Runner group deleted", line: "The runner group was deleted in GitHub. Putting it back creates it again." };
    case "permission_missing":
      return { label: "Permission missing", line: "The organization has not approved “Self-hosted runners: Read and write” for the App." };
    case "suspended":
      return { label: "App suspended", line: "The GitHub App is suspended or no longer installed on this account. Other accounts are not affected." };
    case "unreachable":
      return { label: "No answer", line: "GitHub has not answered for this account for 10 minutes. Its idle runners are withdrawn until it does." };
    case "repo_not_private":
      return { label: "Not private", line: "The repository is no longer private, so it is not served." };
    case "repo_unavailable":
      return { label: "App cannot see it", line: "Its GitHub App cannot see this repository. Give the App access to it, or choose repositories it can reach." };
    case "runner_access_missing":
      return {
        label: "Permission missing",
        line: kind === "repository" ? "The App may not register runners for the repository." : "The App may not register runners for the organization.",
      };
  }
}

/**
 * One short line for a repository whose owner is not the account its App installation is on (0.8.1).
 * Such an App cannot be given access to the repository: only an installation on the owner's account can reach it.
 */
export const throughText = (installedOn: string, state: TargetState): string =>
  state === "repo_unavailable" ? `Reached through an App installed on ${installedOn}, which cannot see it.` : `Reached through an App installed on ${installedOn}.`;

/** A runner group as GitHub describes it, as far as Running Man cares. */
export interface GroupReading {
  visibility: string;
  allowsPublicRepositories: boolean;
  restrictedToWorkflows: boolean;
  repositoryIds: readonly number[];
}

export type GroupDifference = "visibility" | "public_allowed" | "workflows_restricted" | "members_added" | "members_removed";

/** How a group differs from what Running Man wrote: selected repositories only, no public ones, exactly these members. */
export function groupDifferences(expected: readonly number[], actual: GroupReading): GroupDifference[] {
  const differences: GroupDifference[] = [];
  if (actual.visibility !== "selected") differences.push("visibility");
  if (actual.allowsPublicRepositories) differences.push("public_allowed");
  if (actual.restrictedToWorkflows) differences.push("workflows_restricted");
  // With "all repositories" the member list means nothing.
  if (actual.visibility === "selected") {
    if (actual.repositoryIds.some((id) => !expected.includes(id))) differences.push("members_added");
    if (expected.some((id) => !actual.repositoryIds.includes(id))) differences.push("members_removed");
  }
  return differences;
}

const DIFFERENCE_TEXT: Record<GroupDifference, string> = {
  visibility: "it is open to more than the selected repositories",
  public_allowed: "public repositories are allowed",
  workflows_restricted: "it is restricted to certain workflows",
  members_added: "a repository was added to it",
  members_removed: "a repository was taken out of it",
};

export const differenceText = (differences: readonly GroupDifference[]): string => differences.map((difference) => DIFFERENCE_TEXT[difference]).join("; ");

/** The name of the runner group of this installation of Running Man. */
export const groupName = (instanceId: string, attempt = 1): string => `running-man-${instanceId}${attempt > 1 ? `-${attempt}` : ""}`;

/** The bounds of a target's standing minimum and maximum, per host offering. */
export const MIN_BOUNDS = { least: 0, most: 8 } as const;
export const MAX_BOUNDS = { least: 1, most: 8 } as const;

export const isValidMin = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= MIN_BOUNDS.least && (value as number) <= MIN_BOUNDS.most;
export const isValidMax = (value: unknown): value is number | null =>
  value === null || (Number.isInteger(value) && (value as number) >= MAX_BOUNDS.least && (value as number) <= MAX_BOUNDS.most);

/**
 * The minimum and maximum of a runner group made of repositories that were served on their own (0.8.2).
 * The stricter of what was set: the smallest maximum anybody gave (none when nobody gave one), and the
 * largest minimum, lowered to that maximum if need be. Several repositories that each kept one runner
 * ready share one, since one runner of the group can take a job of any of them.
 */
export function mergedLimits(rows: ReadonlyArray<{ min: number; max: number | null }>): { min: number; max: number | null } {
  const given = rows.flatMap((row) => (row.max === null ? [] : [row.max]));
  const max = given.length ? Math.min(...given) : null;
  const min = Math.max(0, ...rows.map((row) => row.min));
  return { min: max === null ? min : Math.min(min, max), max };
}

/**
 * Whether a repository of an organization that is served on its own can join the organization's runner group (0.8.2):
 * `ready` — the group exists or can be asked for; `permission_missing` — the organization has not granted the
 * permission as far as GitHub last said; `group_refused` — GitHub refused to create a group there, and may be asked again.
 */
export type GroupMoveState = "ready" | "permission_missing" | "group_refused";
