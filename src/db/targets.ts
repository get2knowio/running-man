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
  account: string;
  accountType: AccountType | null;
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
}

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

const toTarget = (row: any): Target => ({
  id: row.id,
  kind: row.kind,
  appRef: row.app_ref,
  installationId: row.installation_id,
  account: row.account_login,
  accountType: row.account_type,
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
});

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

/** Targets not removed, in their stable order. */
export const listTargets = (db: Database): Target[] =>
  db.query<any, []>("SELECT * FROM targets WHERE removed_at IS NULL ORDER BY position, created_at, id").all().map(toTarget);

export function getTarget(db: Database, id: string): Target | null {
  const row = db.query<any, [string]>("SELECT * FROM targets WHERE id = ?").get(id);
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
  listTargets(db).find((target) => target.kind === "organization" && target.account.toLowerCase() === account.toLowerCase()) ?? null;

export interface NewTarget {
  kind: TargetKind;
  appRef: string;
  installationId: number;
  account: string;
  accountType: AccountType | null;
  fallbackReason?: Target["fallbackReason"];
}

export function createTarget(db: Database, target: NewTarget, by: string, now: number): Target {
  const id = randomId("tgt");
  const position = (db.query<{ top: number | null }, []>("SELECT MAX(position) AS top FROM targets").get()?.top ?? 0) + 1;
  db.run(
    `INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, position, fallback_reason, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, target.kind, target.appRef, target.installationId, target.account, target.accountType, DEFAULT_MIN, position, target.fallbackReason ?? null, now, by]
  );
  appendTargetEvent(db, id, "created", now, by, { kind: target.kind });
  return getTarget(db, id)!;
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
  account: "account_login",
  accountType: "account_type",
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
