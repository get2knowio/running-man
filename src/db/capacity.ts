/** Desired capacity of one host's runner pool, and the record of its changes (FR-009, FR-038). */
import type { Database } from "bun:sqlite";
import type { CapacityEvent, CapacityEventType } from "../../shared/snapshot";
import { serialize } from "./events";

export interface Capacity {
  hostId: string;
  enabled: boolean;
  target: number;
  everEnabled: boolean;
  drainRequestedAt: number | null;
  drainedConfirmedAt: number | null;
  launchFailures: number;
  nextLaunchAt: number | null;
  lastFailureReason: string | null;
  /** When the desired state last changed. */
  updatedAt: number;
  updatedBy: string;
}

/** `updated_by` when the Mac's limit, not the operator, changed the target. */
export const MAC_LIMIT = "mac-limit";

export function getCapacity(db: Database, hostId: string): Capacity {
  db.run("INSERT OR IGNORE INTO capacity (host_id) VALUES (?)", [hostId]);
  const row = db.query<any, [string]>("SELECT * FROM capacity WHERE host_id = ?").get(hostId)!;
  return {
    hostId: row.host_id,
    enabled: row.enabled === 1,
    target: row.target,
    everEnabled: row.ever_enabled === 1,
    drainRequestedAt: row.drain_requested_at,
    drainedConfirmedAt: row.drained_confirmed_at,
    launchFailures: row.launch_failures,
    nextLaunchAt: row.next_launch_at,
    lastFailureReason: row.last_failure_reason,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

export function appendCapacityEvent(
  db: Database,
  hostId: string,
  type: CapacityEventType,
  at: number,
  detail: Record<string, unknown> = {},
  by: string | null = null
): void {
  db.run("INSERT INTO capacity_events (host_id, at, type, by, detail) VALUES (?, ?, ?, ?, ?)", [
    hostId,
    at,
    type,
    by,
    serialize(detail),
  ]);
}

/** Oldest first. `limit` keeps the newest. */
export function listCapacityEvents(db: Database, hostId: string, options: { since?: number; limit?: number } = {}): CapacityEvent[] {
  return db
    .query<any, [string, number, number]>("SELECT * FROM capacity_events WHERE host_id = ? AND at >= ? ORDER BY id DESC LIMIT ?")
    .all(hostId, options.since ?? 0, options.limit ?? -1)
    .reverse()
    .map((row) => ({ id: row.id, at: row.at, type: row.type, by: row.by, detail: JSON.parse(row.detail) }));
}

/** The code of the last recorded loss of the repository, or null when none stands. */
export function getAccessLoss(db: Database, hostId: string): string | null {
  const row = db
    .query<{ type: string; detail: string }, [string]>(
      "SELECT type, detail FROM capacity_events WHERE host_id = ? AND type IN ('access_lost', 'access_restored') ORDER BY id DESC LIMIT 1"
    )
    .get(hostId);
  return row?.type === "access_lost" ? JSON.parse(row.detail).reason : null;
}

/**
 * Writes what should be true. Writing what is already true changes nothing and
 * records nothing. Returns whether anything changed.
 */
export function setDesiredCapacity(
  db: Database,
  hostId: string,
  desired: { enabled?: boolean; target?: number },
  by: string,
  now: number,
  occupied: number
): boolean {
  return db.transaction(() => {
    const before = getCapacity(db, hostId);
    const target = desired.target ?? before.target;
    const enabled = desired.enabled ?? before.enabled;
    if (target === before.target && enabled === before.enabled) return false;
    if (target !== before.target) appendCapacityEvent(db, hostId, "target_changed", now, { from: before.target, to: target }, by);
    db.run("UPDATE capacity SET target = ?, updated_at = ?, updated_by = ? WHERE host_id = ?", [target, now, by, hostId]);
    if (enabled && !before.enabled) {
      db.run(
        "UPDATE capacity SET enabled = 1, ever_enabled = 1, drain_requested_at = NULL, drained_confirmed_at = NULL WHERE host_id = ?",
        [hostId]
      );
      appendCapacityEvent(db, hostId, before.everEnabled ? "resumed" : "started", now, { target }, by);
    } else if (!enabled && before.enabled) {
      db.run("UPDATE capacity SET enabled = 0, drain_requested_at = ?, drained_confirmed_at = NULL WHERE host_id = ?", [now, hostId]);
      appendCapacityEvent(db, hostId, "drain_requested", now, { target, occupied }, by);
    }
    clearBackoff(db, hostId);
    return true;
  })();
}

/** FR-015: the Mac's limit lowers the saved target; nothing ever raises it. */
export function lowerTarget(db: Database, hostId: string, limit: number, now: number): boolean {
  return db.transaction(() => {
    const before = getCapacity(db, hostId);
    if (before.target <= limit) return false;
    db.run("UPDATE capacity SET target = ?, updated_at = ?, updated_by = ? WHERE host_id = ?", [limit, now, MAC_LIMIT, hostId]);
    appendCapacityEvent(db, hostId, "limit_lowered_target", now, { from: before.target, to: limit, limit }, MAC_LIMIT);
    return true;
  })();
}

export function setBackoff(db: Database, hostId: string, failures: number, nextAt: number, reason: string | null): void {
  db.run("UPDATE capacity SET launch_failures = ?, next_launch_at = ?, last_failure_reason = ? WHERE host_id = ?", [
    failures,
    nextAt,
    reason,
    hostId,
  ]);
}

export function clearBackoff(db: Database, hostId: string): void {
  db.run("UPDATE capacity SET launch_failures = 0, next_launch_at = NULL, last_failure_reason = NULL WHERE host_id = ?", [hostId]);
}

export function setDrainedConfirmed(db: Database, hostId: string, at: number | null): void {
  db.run("UPDATE capacity SET drained_confirmed_at = ? WHERE host_id = ?", [at, hostId]);
}
