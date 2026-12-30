/**
 * Updates of a host's worker asked for in the dashboard (009 increment B, migration 11): who asked, for which
 * version, and how it ended. One in flight per host; one run of "all hosts" at a time. Rows are never deleted.
 */
import type { Database } from "bun:sqlite";
import { randomBytes } from "crypto";
import { parseInstallReport, type InstallReport } from "../../shared/protocol";
import { UPDATE_IN_FLIGHT, type UpdatePhase, type UpdateState } from "../../shared/update";

export interface HostUpdate {
  id: string;
  hostId: string;
  runId: string | null;
  position: number | null;
  fromVersion: string;
  targetVersion: string;
  /** What the host is told to expect of the worker it downloads; null for a row that was never sent (skipped). */
  sha256: string | null;
  asset: string | null;
  /** The operator confirmed going to an older version. */
  downgrade: boolean;
  /** Nothing new is started on the host while it waits, and its idle runners are withdrawn. */
  hold: boolean;
  state: UpdateState;
  phase: UpdatePhase | null;
  cancelRequestedAt: number | null;
  code: string | null;
  detail: string | null;
  requestedBy: string;
  requestedAt: number;
  stateAt: number;
  finishedAt: number | null;
  dismissedAt: number | null;
  /** An operator in the dashboard, or the host's own `update --drain`. */
  origin: "dashboard" | "host";
  /** When the host began to be drained for this update; null while it has not (it was never held, or waits its turn). */
  drainAt: number | null;
  /** When the host was seen to have a runner again, or to want none; null while that is waited for. */
  restoredAt: number | null;
  /** The operator who said to go on without waiting for that. */
  releasedBy: string | null;
  /** The worker process that was last told to prepare; null until one was. */
  session: string | null;
  /** How often the host was told to prepare again because it answered that nothing was prepared. Bounded. */
  prepareAgain: number;
}

export interface UpdateRun {
  id: string;
  targetVersion: string;
  state: "running" | "done" | "stopped" | "cancelled";
  stoppedHostId: string | null;
  requestedBy: string;
  requestedAt: number;
  finishedAt: number | null;
}

const toUpdate = (row: any): HostUpdate => ({
  id: row.id,
  hostId: row.host_id,
  runId: row.run_id,
  position: row.position,
  fromVersion: row.from_version,
  targetVersion: row.target_version,
  sha256: row.sha256,
  asset: row.asset,
  downgrade: row.downgrade === 1,
  hold: row.hold === 1,
  state: row.state,
  phase: row.phase,
  cancelRequestedAt: row.cancel_requested_at,
  code: row.code,
  detail: row.detail,
  requestedBy: row.requested_by,
  requestedAt: row.requested_at,
  stateAt: row.state_at,
  finishedAt: row.finished_at,
  dismissedAt: row.dismissed_at,
  origin: row.origin,
  drainAt: row.drain_at,
  restoredAt: row.restored_at,
  releasedBy: row.released_by,
  session: row.session,
  prepareAgain: row.prepare_again,
});

const toRun = (row: any): UpdateRun => ({
  id: row.id,
  targetVersion: row.target_version,
  state: row.state,
  stoppedHostId: row.stopped_host_id,
  requestedBy: row.requested_by,
  requestedAt: row.requested_at,
  finishedAt: row.finished_at,
});

const IN_FLIGHT = UPDATE_IN_FLIGHT.map((state) => `'${state}'`).join(",");
const ENDED: readonly UpdateState[] = ["done", "failed", "rolled_back", "cancelled", "skipped"];

export interface NewUpdate {
  hostId: string;
  runId?: string;
  position?: number;
  fromVersion: string;
  targetVersion: string;
  sha256: string | null;
  asset: string | null;
  downgrade?: boolean;
  hold?: boolean;
  state: "queued" | "requested" | "skipped";
  code?: string;
  requestedBy: string;
  origin?: "dashboard" | "host";
}

export function createUpdate(db: Database, update: NewUpdate, now: number): HostUpdate {
  const id = `upd_${randomBytes(9).toString("base64url")}`;
  db.run(
    `INSERT INTO host_updates (id, host_id, run_id, position, from_version, target_version, sha256, asset, downgrade, hold, state, code, requested_by, requested_at, state_at, finished_at, origin)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      update.hostId,
      update.runId ?? null,
      update.position ?? null,
      update.fromVersion,
      update.targetVersion,
      update.sha256,
      update.asset,
      update.downgrade ? 1 : 0,
      update.hold ? 1 : 0,
      update.state,
      update.code ?? null,
      update.requestedBy,
      now,
      now,
      update.state === "skipped" ? now : null,
      update.origin ?? "dashboard",
    ]
  );
  return getUpdate(db, id)!;
}

export const getUpdate = (db: Database, id: string): HostUpdate | null => {
  const row = db.query("SELECT * FROM host_updates WHERE id = ?").get(id);
  return row ? toUpdate(row) : null;
};

/** The one update of a host that has not ended, if any. */
export const inFlightUpdate = (db: Database, hostId: string): HostUpdate | null => {
  const row = db.query(`SELECT * FROM host_updates WHERE host_id = ? AND state IN (${IN_FLIGHT})`).get(hostId);
  return row ? toUpdate(row) : null;
};

export const listInFlight = (db: Database): HostUpdate[] => db.query(`SELECT * FROM host_updates WHERE state IN (${IN_FLIGHT}) ORDER BY requested_at, id`).all().map(toUpdate);

/** What the host's row shows: the update in flight, else the latest that ended and was not dismissed. A run's skipped and queued rows are the run's to show. */
export const shownUpdate = (db: Database, hostId: string): HostUpdate | null => {
  const current = inFlightUpdate(db, hostId);
  if (current) return current;
  const row = db.query("SELECT * FROM host_updates WHERE host_id = ? AND state NOT IN ('queued','skipped') ORDER BY requested_at DESC, rowid DESC LIMIT 1").get(hostId);
  const latest = row ? toUpdate(row) : null;
  return latest && latest.dismissedAt === null ? latest : null;
};

/** Newest first. */
export const listUpdates = (db: Database, hostId: string, limit = 20): HostUpdate[] =>
  db.query("SELECT * FROM host_updates WHERE host_id = ? ORDER BY requested_at DESC, rowid DESC LIMIT ?").all(hostId, limit).map(toUpdate);

export const listRunUpdates = (db: Database, runId: string): HostUpdate[] =>
  db.query("SELECT * FROM host_updates WHERE run_id = ? ORDER BY position, rowid").all(runId).map(toUpdate);

/**
 * Moves an update from one of `from` to `to`. Guarded: a state that has already moved on is left, and false
 * is returned, so that an event that arrives twice, or late, changes nothing.
 */
export function moveUpdate(
  db: Database,
  id: string,
  from: readonly UpdateState[],
  to: UpdateState,
  now: number,
  patch: { code?: string | null; detail?: string | null } = {}
): boolean {
  const ended = ENDED.includes(to);
  const result = db.run(
    `UPDATE host_updates SET state = ?, state_at = ?, phase = NULL, finished_at = ?, code = ?, detail = ?
     WHERE id = ? AND state IN (${from.map(() => "?").join(",")})`,
    [to, now, ended ? now : null, patch.code ?? null, patch.detail ?? null, id, ...from]
  );
  return result.changes > 0;
}

/**
 * The ended update of a host whose worker was told to prepare and has not yet said that it dropped what it
 * fetched: `cancel_requested_at` is set while the worker is still owed a `cancel`. Kept in the database, so
 * that a server started again in between still tells it.
 */
export function owedCancel(db: Database, hostId: string): HostUpdate | null {
  const row = db
    .query("SELECT * FROM host_updates WHERE host_id = ? AND cancel_requested_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY cancel_requested_at DESC, rowid DESC LIMIT 1")
    .get(hostId);
  return row ? toUpdate(row) : null;
}

/**
 * The update that has the turn: its host is drained for it, or was and is not yet seen restored. At most one
 * (the database refuses a second), so that two hosts are never drained for an update at once.
 */
export const turnHolder = (db: Database): HostUpdate | null => {
  const row = db.query("SELECT * FROM host_updates WHERE drain_at IS NOT NULL AND restored_at IS NULL").get();
  return row ? toUpdate(row) : null;
};

/** Updates that are staged and wait for the turn to drain their host, oldest first. */
export const awaitingTurn = (db: Database): HostUpdate[] =>
  db.query("SELECT * FROM host_updates WHERE state = 'waiting' AND hold = 1 AND drain_at IS NULL ORDER BY state_at, rowid").all().map(toUpdate);

/** How many updates this host itself asked for (`update --drain`) since `since`: what bounds a host that asks without end. */
export const hostRequestsSince = (db: Database, hostId: string, since: number): { count: number; oldest: number | null } => {
  const row = db.query<{ n: number; oldest: number | null }, [string, number]>("SELECT COUNT(*) AS n, MIN(requested_at) AS oldest FROM host_updates WHERE host_id = ? AND origin = 'host' AND requested_at > ?").get(hostId, since)!;
  return { count: row.n, oldest: row.oldest };
};

/** Takes the turn for an update; false when another has it, or this one already does. */
export function takeTurn(db: Database, id: string, now: number): boolean {
  if (turnHolder(db)) return false;
  return db.run("UPDATE host_updates SET drain_at = ? WHERE id = ? AND drain_at IS NULL", [now, id]).changes > 0;
}

/** Gives the turn back. Guarded as `moveUpdate` is: twice changes nothing the second time. */
export function giveTurn(db: Database, id: string, now: number, releasedBy: string | null = null): boolean {
  return db.run("UPDATE host_updates SET restored_at = ?, released_by = ? WHERE id = ? AND drain_at IS NOT NULL AND restored_at IS NULL", [now, releasedBy, id]).changes > 0;
}

export function patchUpdate(
  db: Database,
  id: string,
  patch: { phase?: UpdatePhase | null; hold?: boolean; cancelRequestedAt?: number | null; dismissedAt?: number; code?: string | null; session?: string | null; prepareAgain?: number }
): void {
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.phase !== undefined) sets.push("phase = ?"), values.push(patch.phase);
  if (patch.hold !== undefined) sets.push("hold = ?"), values.push(patch.hold ? 1 : 0);
  if (patch.cancelRequestedAt !== undefined) sets.push("cancel_requested_at = ?"), values.push(patch.cancelRequestedAt);
  if (patch.dismissedAt !== undefined) sets.push("dismissed_at = ?"), values.push(patch.dismissedAt);
  if (patch.code !== undefined) sets.push("code = ?"), values.push(patch.code);
  if (patch.session !== undefined) sets.push("session = ?"), values.push(patch.session);
  if (patch.prepareAgain !== undefined) sets.push("prepare_again = ?"), values.push(patch.prepareAgain);
  if (sets.length) db.run(`UPDATE host_updates SET ${sets.join(", ")} WHERE id = ?`, [...values, id]);
}

export function createRun(db: Database, run: { targetVersion: string; requestedBy: string }, now: number): UpdateRun {
  const id = `run_${randomBytes(9).toString("base64url")}`;
  db.run("INSERT INTO update_runs (id, target_version, state, requested_by, requested_at) VALUES (?, ?, 'running', ?, ?)", [id, run.targetVersion, run.requestedBy, now]);
  return getRun(db, id)!;
}

export const getRun = (db: Database, id: string): UpdateRun | null => {
  const row = db.query("SELECT * FROM update_runs WHERE id = ?").get(id);
  return row ? toRun(row) : null;
};

export const runningRun = (db: Database): UpdateRun | null => {
  const row = db.query("SELECT * FROM update_runs WHERE state = 'running'").get();
  return row ? toRun(row) : null;
};

export const latestRun = (db: Database): UpdateRun | null => {
  const row = db.query("SELECT * FROM update_runs ORDER BY requested_at DESC, rowid DESC LIMIT 1").get();
  return row ? toRun(row) : null;
};

export function endRun(db: Database, id: string, state: "done" | "stopped" | "cancelled", now: number, stoppedHostId: string | null = null): boolean {
  return db.run("UPDATE update_runs SET state = ?, finished_at = ?, stopped_host_id = ? WHERE id = ? AND state = 'running'", [state, now, stoppedHostId, id]).changes > 0;
}

/** What the worker last said of how it is installed; null when it never did (a worker older than 0.8.0), or said something else. */
export function getInstall(db: Database, hostId: string): InstallReport | null {
  const row = db.query<{ install: string | null }, [string]>("SELECT install FROM hosts WHERE id = ?").get(hostId);
  if (!row?.install) return null;
  try {
    return parseInstallReport(JSON.parse(row.install));
  } catch {
    return null;
  }
}

/** Stored at every poll: a worker that stops saying how it is installed is one that was replaced by an older one. */
export function setInstall(db: Database, hostId: string, install: InstallReport | null, now: number): void {
  db.run("UPDATE hosts SET install = ?, install_at = ? WHERE id = ?", [install ? JSON.stringify(install) : null, install ? now : null, hostId]);
}
