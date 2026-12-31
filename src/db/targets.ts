/**
 * Targets — where runners are registered before a job exists — and the served repositories
 * they are derived from (specs/010-several-repositories/data-model.md). An organization target
 * is one runner group Running Man created; a repository target is one repository.
 */
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { DEFAULT_MIN } from "../../shared/allocation";
import { randomId } from "../secrets";

export type TargetKind = "organization" | "repository";
export type AccountType = "User" | "Organization";

/** The most targets and served repositories this release is tested with. */
export const TARGET_CEILING = 16;
export const SERVED_CEILING = 50;

export interface Target {
  id: string;
  kind: TargetKind;
  appRef: string;
  installationId: number;
  /**
   * Whose it is. An organization target's is the organization; a repository target's is the owner in
   * its repository's full name, read each time: never the account its installation happens to be on.
   */
  account: string;
  /** Not known (null) for a repository whose owner is not the account its installation is on. */
  accountType: AccountType | null;
  /** The account the installation it is reached through is on. The same as `account`, unless the two came apart. */
  installedOn: string;
  /** The repository a repository target serves, or served last: what a row that serves nothing any more was. */
  lastRepository: string | null;
  runnerGroupId: number | null;
  runnerGroupName: string | null;
  /** The repository ids last written as the group's members. */
  groupWritten: number[] | null;
  min: number;
  max: number | null;
  position: number;
  /** Why an organization's repository is served at repository level. */
  fallbackReason: "group_refused" | "permission_missing" | null;
  pausedAt: number | null;
  pausedBy: string | null;
  holdCode: string | null;
  holdDetail: string | null;
  holdSince: number | null;
  unreachableSince: number | null;
  unreachableReason: string | null;
  answeredAt: number | null;
  launchFailures: number;
  nextLaunchAt: number | null;
  lastFailureCode: string | null;
  createdAt: number;
  createdBy: string;
  removeRequestedAt: number | null;
  removedAt: number | null;
  /**
   * How the place is served (011). `registration`: as before, and no scale set of it listens. `beside`: its scale
   * sets listen as well, and nothing else about it changes. `scale_set` is kept for a later release and not set by this one.
   */
  mode: TargetMode;
}

export type TargetMode = "registration" | "beside" | "scale_set";

export interface ServedRepository {
  targetId: string;
  repoId: number;
  fullName: string;
  addedAt: number;
  addedBy: string;
  removedAt: number | null;
  removedBy: string | null;
  removedReason: string | null;
  observerCompleteSince: number | null;
  observerBehindSince: number | null;
  observerSweptTo: number | null;
}

/** The owner in `owner/name`. */
export const ownerOf = (fullName: string): string => fullName.slice(0, Math.max(fullName.indexOf("/"), 0));
/** Account names are compared as GitHub compares them: without regard to case. */
export const sameAccount = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * A target row with what is read beside it: the full name of the repository a repository target is
 * (the one it serves; the last it served once it serves none) and the account of its installation.
 */
const TARGETS = `SELECT t.*,
    (SELECT r.repo_full_name FROM target_repositories r WHERE r.target_id = t.id ORDER BY r.removed_at IS NOT NULL, r.added_at DESC LIMIT 1) AS repo_name,
    (SELECT i.account_login FROM github_installations i WHERE i.id = t.installation_id) AS installed_on,
    (SELECT i.account_type FROM github_installations i WHERE i.id = t.installation_id) AS installed_on_type
  FROM targets t`;

const toTarget = (row: any): Target => {
  // The account written down is the installation's for a target made by migration 9 or by a release before 0.8.1.
  const installedOn: string = row.installed_on || row.account_login;
  const owner = row.kind === "repository" && row.repo_name ? ownerOf(row.repo_name) : "";
  const account: string = owner || row.account_login;
  return {
  id: row.id,
  kind: row.kind,
  appRef: row.app_ref,
  installationId: row.installation_id,
  account,
  // The kind is the installation's account's: it is the target's only while the two are the same account.
  accountType: sameAccount(account, installedOn) ? (row.account_type ?? row.installed_on_type ?? null) : null,
  installedOn,
  lastRepository: row.kind === "repository" ? (row.repo_name ?? null) : null,
  runnerGroupId: row.runner_group_id,
  runnerGroupName: row.runner_group_name,
  groupWritten: row.group_written ? JSON.parse(row.group_written) : null,
  min: row.min_idle,
  max: row.max_runners,
  position: row.position,
  fallbackReason: row.fallback_reason,
  pausedAt: row.paused_at,
  pausedBy: row.paused_by,
  holdCode: row.hold_code,
  holdDetail: row.hold_detail,
  holdSince: row.hold_since,
  unreachableSince: row.unreachable_since,
  unreachableReason: row.unreachable_reason,
  answeredAt: row.answered_at,
  launchFailures: row.launch_failures,
  nextLaunchAt: row.next_launch_at,
  lastFailureCode: row.last_failure_code,
  createdAt: row.created_at,
  createdBy: row.created_by,
  removeRequestedAt: row.remove_requested_at,
  removedAt: row.removed_at,
  mode: row.mode ?? "registration",
  };
};

/** The account a repository target is reached through, when that is not the repository's owner; else null. */
export const reachedThrough = (target: Pick<Target, "kind" | "account" | "installedOn">): string | null =>
  target.kind === "repository" && target.installedOn !== "" && !sameAccount(target.account, target.installedOn) ? target.installedOn : null;

const toRepo = (row: any): ServedRepository => ({
  targetId: row.target_id,
  repoId: row.repo_id,
  fullName: row.repo_full_name,
  addedAt: row.added_at,
  addedBy: row.added_by,
  removedAt: row.removed_at,
  removedBy: row.removed_by,
  removedReason: row.removed_reason,
  observerCompleteSince: row.observer_complete_since,
  observerBehindSince: row.observer_behind_since,
  observerSweptTo: row.observer_swept_to,
});

/**
 * Targets not removed, in their stable order. A runner group made of rows that were served on their own takes
 * the place of the first of them (0.8.2): while such a row is on its way out it shares that place, after the group.
 */
export const listTargets = (db: Database): Target[] =>
  db.query<any, []>(`${TARGETS} WHERE t.removed_at IS NULL ORDER BY t.position, t.kind = 'repository' AND t.remove_requested_at IS NOT NULL, t.created_at, t.id`).all().map(toTarget);

export function getTarget(db: Database, id: string): Target | null {
  const row = db.query<any, [string]>(`${TARGETS} WHERE t.id = ?`).get(id);
  return row ? toTarget(row) : null;
}

/** The repositories a target serves now. */
export const listRepositories = (db: Database, targetId: string): ServedRepository[] =>
  db.query<any, [string]>("SELECT * FROM target_repositories WHERE target_id = ? AND removed_at IS NULL ORDER BY added_at, repo_id").all(targetId).map(toRepo);

/** Whether any repository but this one is served. */
export const servesOthers = (db: Database, repoId: number): boolean =>
  db.query<unknown, [number]>("SELECT 1 FROM target_repositories WHERE removed_at IS NULL AND repo_id != ? LIMIT 1").get(repoId) !== null;

/** Every repository served now, across targets. */
export const listServed = (db: Database): ServedRepository[] =>
  db
    .query<any, []>(
      `SELECT r.* FROM target_repositories r JOIN targets t ON t.id = r.target_id
       WHERE r.removed_at IS NULL AND t.removed_at IS NULL ORDER BY t.position, r.added_at, r.repo_id`
    )
    .all()
    .map(toRepo);

/** Every repository that was ever served, the latest row of each: for figures of a past period. */
export const listEverServed = (db: Database): ServedRepository[] => {
  const seen = new Map<number, ServedRepository>();
  for (const row of db.query<any, []>("SELECT * FROM target_repositories ORDER BY added_at").all()) seen.set(row.repo_id, toRepo(row));
  return [...seen.values()];
};

export function servedRepository(db: Database, repoId: number): ServedRepository | null {
  const row = db.query<any, [number]>("SELECT * FROM target_repositories WHERE repo_id = ? AND removed_at IS NULL").get(repoId);
  return row ? toRepo(row) : null;
}

/** The live target a repository is served through, or null. */
export function targetOfRepo(db: Database, repoId: number): Target | null {
  const served = servedRepository(db, repoId);
  const target = served ? getTarget(db, served.targetId) : null;
  return target && target.removedAt === null ? target : null;
}

export const organizationTarget = (db: Database, account: string): Target | null =>
  listTargets(db).find((target) => target.kind === "organization" && sameAccount(target.account, account)) ?? null;

/**
 * The repositories of an organization that are served on their own and may join its runner group (0.8.2):
 * each a repository-level target reached through this installation, which is on that organization. The
 * primary repository is one of them like any other. A paused one is left where it is, since joining a
 * group that is serving would resume it; one on its way out has nothing left to move.
 */
export function repositoryTargetsOf(db: Database, installation: { id: number; account: string; accountType: AccountType | null }): Target[] {
  if (installation.accountType !== "Organization") return [];
  return listTargets(db).filter(
    (target) =>
      target.kind === "repository" &&
      target.installationId === installation.id &&
      target.removeRequestedAt === null &&
      target.pausedAt === null &&
      sameAccount(target.account, installation.account) &&
      listRepositories(db, target.id).length === 1
  );
}

/** The installation a target is reached through, and the account that installation is on. */
export interface Through {
  appRef: string;
  installationId: number;
  account: string;
  accountType: AccountType | null;
}

function insertTarget(
  db: Database,
  row: { kind: TargetKind; through: Through; account: string; accountType: AccountType | null; fallbackReason: Target["fallbackReason"] },
  by: string,
  now: number
): string {
  const id = randomId("tgt");
  const position = (db.query<{ top: number | null }, []>("SELECT MAX(position) AS top FROM targets").get()?.top ?? 0) + 1;
  db.run(
    `INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, position, fallback_reason, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, row.kind, row.through.appRef, row.through.installationId, row.account, row.accountType, DEFAULT_MIN, position, row.fallbackReason, now, by]
  );
  appendTargetEvent(db, id, "created", now, by, { kind: row.kind });
  return id;
}

/** An organization's target: the organization is the account its installation is on, and nothing else can be given. */
export function createOrganizationTarget(db: Database, through: Through, by: string, now: number): Target {
  return getTarget(db, insertTarget(db, { kind: "organization", through, account: through.account, accountType: through.accountType, fallbackReason: null }, by, now))!;
}

/**
 * One repository's own target, with the repository in it. Its account is the owner in the repository's
 * full name, whatever account the installation is on; the kind of account is written down only when the
 * two are the same account, since it is the installation's that is known.
 */
export function createRepositoryTarget(
  db: Database,
  through: Through,
  repo: { id: number; fullName: string },
  by: string,
  now: number,
  fallbackReason: Target["fallbackReason"] = null
): Target {
  const account = ownerOf(repo.fullName) || through.account;
  const accountType = sameAccount(account, through.account) ? through.accountType : null;
  // Both or neither: a repository target with no repository would have no owner to show.
  return db.transaction(() => {
    const id = insertTarget(db, { kind: "repository", through, account, accountType, fallbackReason }, by, now);
    addRepository(db, id, repo, by, now);
    return getTarget(db, id)!;
  })();
}

export function addRepository(db: Database, targetId: string, repo: { id: number; fullName: string }, by: string, now: number): void {
  db.run("INSERT INTO target_repositories (target_id, repo_id, repo_full_name, added_at, added_by) VALUES (?, ?, ?, ?, ?)", [targetId, repo.id, repo.fullName, now, by]);
  appendTargetEvent(db, targetId, "repository_added", now, by, { repoId: repo.id });
}

export function removeRepository(db: Database, repoId: number, by: string, reason: string, now: number): ServedRepository | null {
  const served = servedRepository(db, repoId);
  if (!served) return null;
  db.run("UPDATE target_repositories SET removed_at = ?, removed_by = ?, removed_reason = ? WHERE repo_id = ? AND removed_at IS NULL", [now, by, reason, repoId]);
  appendTargetEvent(db, served.targetId, "repository_removed", now, by, { repoId, reason });
  return served;
}

/** The same repository under its new name. */
export function renameServed(db: Database, repoId: number, fullName: string): void {
  db.run("UPDATE target_repositories SET repo_full_name = ? WHERE repo_id = ? AND removed_at IS NULL", [fullName, repoId]);
}

const COLUMNS = {
  runnerGroupId: "runner_group_id",
  runnerGroupName: "runner_group_name",
  groupWritten: "group_written",
  min: "min_idle",
  max: "max_runners",
  position: "position",
  fallbackReason: "fallback_reason",
  pausedAt: "paused_at",
  pausedBy: "paused_by",
  holdCode: "hold_code",
  holdDetail: "hold_detail",
  holdSince: "hold_since",
  unreachableSince: "unreachable_since",
  unreachableReason: "unreachable_reason",
  answeredAt: "answered_at",
  launchFailures: "launch_failures",
  nextLaunchAt: "next_launch_at",
  lastFailureCode: "last_failure_code",
  removeRequestedAt: "remove_requested_at",
  removedAt: "removed_at",
} as const;

export type TargetPatch = Partial<Pick<Target, keyof typeof COLUMNS>>;

export function updateTarget(db: Database, id: string, patch: TargetPatch): void {
  const entries = Object.entries(patch) as Array<[keyof typeof COLUMNS, unknown]>;
  if (!entries.length) return;
  const values = entries.map(([, value]) => (Array.isArray(value) ? JSON.stringify(value) : (value ?? null)) as SQLQueryBindings);
  db.run(`UPDATE targets SET ${entries.map(([key]) => `${COLUMNS[key]} = ?`).join(", ")} WHERE id = ?`, [...values, id]);
}

/** Per-repository cursors of the job observer. */
export function writeObserver(
  db: Database,
  repoId: number,
  patch: Partial<Pick<ServedRepository, "observerCompleteSince" | "observerBehindSince" | "observerSweptTo">>
): void {
  const map = { observerCompleteSince: "observer_complete_since", observerBehindSince: "observer_behind_since", observerSweptTo: "observer_swept_to" } as const;
  const entries = Object.entries(patch) as Array<[keyof typeof map, number | null]>;
  if (!entries.length) return;
  db.run(`UPDATE target_repositories SET ${entries.map(([key]) => `${map[key]} = ?`).join(", ")} WHERE repo_id = ? AND removed_at IS NULL`, [
    ...entries.map(([, value]) => value),
    repoId,
  ]);
}

export interface TargetEvent {
  id: number;
  targetId: string;
  at: number;
  type: string;
  by: string | null;
  detail: Record<string, unknown>;
}

export function appendTargetEvent(db: Database, targetId: string, type: string, at: number, by: string | null = null, detail: Record<string, unknown> = {}): void {
  db.run("INSERT INTO target_events (target_id, at, type, by, detail) VALUES (?, ?, ?, ?, ?)", [targetId, at, type, by, JSON.stringify(detail).slice(0, 2048)]);
}

export const listTargetEvents = (db: Database, targetId: string, limit = 50): TargetEvent[] =>
  db
    .query<any, [string, number]>("SELECT * FROM target_events WHERE target_id = ? ORDER BY id DESC LIMIT ?")
    .all(targetId, limit)
    .map((row) => ({ id: row.id, targetId: row.target_id, at: row.at, type: row.type, by: row.by, detail: JSON.parse(row.detail) }));

export const instanceId = (db: Database): string => {
  const row = db.query<{ instance_id: string | null }, []>("SELECT instance_id FROM settings WHERE id = 1").get();
  if (row?.instance_id) return row.instance_id;
  // A database created by this release has no value until it is first asked for.
  const id = randomId("x").slice(-8).toLowerCase().replace(/[^0-9a-z]/g, "0");
  db.run("UPDATE settings SET instance_id = ? WHERE id = 1 AND instance_id IS NULL", [id]);
  return db.query<{ instance_id: string }, []>("SELECT instance_id FROM settings WHERE id = 1").get()!.instance_id;
};

/** Writes how a target is served, with who said so and when. */
export function setTargetMode(db: Database, targetId: string, mode: TargetMode, by: string, now: number): void {
  db.run("UPDATE targets SET mode = ?, mode_changed_at = ?, mode_changed_by = ? WHERE id = ?", [mode, now, by, targetId]);
}
