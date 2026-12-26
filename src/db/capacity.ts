/**
 * Desired capacity of one offering of one host, and the record of its changes (003 FR-009, FR-038;
 * 008 FR-020). Every function names both the host and the offering: no row answers for another.
 */
import type { Database } from "bun:sqlite";
import type { CapacityEvent, CapacityEventType, HoldKind } from "../../shared/snapshot";
import { serialize } from "./events";

export interface Capacity {
  hostId: string;
  offering: string;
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
  holdKind: HoldKind | null;
  holdCode: string | null;
  holdDetail: string | null;
  holdSince: number | null;
  /** The image id an image hold failed on, so that another one can clear it. */
  holdImageId: string | null;
  lastFailureCode: string | null;
  sameCodeFailures: number;
  /** The kind of the hold just cleared, while its one retry is out. */
  retryOf: HoldKind | null;
}

/** `updated_by` on rows written before 0.6.0 when the host's limit, not the operator, changed the target. */
export const MAC_LIMIT = "mac-limit";
/** `updated_by` when a host's own maximum changed the target. */
export const HOST_LIMIT = "host-limit";
/** `updated_by` when an offering's own maximum changed the target. */
export const OFFERING_LIMIT = "offering-limit";
/** The actors that are not a person. */
export const SYSTEM_ACTORS: readonly string[] = [MAC_LIMIT, HOST_LIMIT, OFFERING_LIMIT];
export const isLimitActor = (actor: string | null): boolean => actor !== null && SYSTEM_ACTORS.includes(actor);

/** A new row wants nothing: not enabled, target 1 (FR-020). Returns whether it was created. */
export function ensureCapacityRow(db: Database, hostId: string, offering: string, now = 0, by = ""): boolean {
  return (
    db.run("INSERT OR IGNORE INTO capacity (host_id, offering, updated_at, updated_by) VALUES (?, ?, ?, ?)", [hostId, offering, now, by])
      .changes === 1
  );
}

/** Every desired state of a host, one per offering it has or had. */
export const listCapacities = (db: Database, hostId: string): Capacity[] =>
  db
    .query<{ offering: string }, [string]>("SELECT offering FROM capacity WHERE host_id = ? ORDER BY rowid")
    .all(hostId)
    .map((row) => getCapacity(db, hostId, row.offering));

export function getCapacity(db: Database, hostId: string, offering: string): Capacity {
  ensureCapacityRow(db, hostId, offering);
  const row = db.query<any, [string, string]>("SELECT * FROM capacity WHERE host_id = ? AND offering = ?").get(hostId, offering)!;
  return {
    hostId: row.host_id,
    offering: row.offering,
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
    holdKind: row.hold_kind,
    holdCode: row.hold_code,
    holdDetail: row.hold_detail,
    holdSince: row.hold_since,
    holdImageId: row.hold_image_id,
    lastFailureCode: row.last_failure_code,
    sameCodeFailures: row.same_code_failures,
    retryOf: row.retry_of,
  };
}

/** `offering` is null for an event about the host as a whole. */
export function appendCapacityEvent(
  db: Database,
  hostId: string,
  offering: string | null,
  type: CapacityEventType,
  at: number,
  detail: Record<string, unknown> = {},
  by: string | null = null
): void {
  db.run("INSERT INTO capacity_events (host_id, offering, at, type, by, detail) VALUES (?, ?, ?, ?, ?, ?)", [
    hostId,
    offering,
    at,
    type,
    by,
    serialize(detail),
  ]);
}

/**
 * Oldest first. `limit` keeps the newest. With `offering`, the events of that offering and those
 * of the host as a whole: rows written before 0.6.0 name no offering and were all Linux ARM64.
 */
export function listCapacityEvents(
  db: Database,
  hostId: string,
  options: { since?: number; limit?: number; offering?: string } = {}
): CapacityEvent[] {
  return db
    .query<any, [string, number, string | null, number]>(
      `SELECT * FROM capacity_events WHERE host_id = ?1 AND at >= ?2 AND (?3 IS NULL OR offering IS NULL OR offering = ?3)
       ORDER BY id DESC LIMIT ?4`
    )
    .all(hostId, options.since ?? 0, options.offering ?? null, options.limit ?? -1)
    .reverse()
    .map((row) => ({ id: row.id, at: row.at, type: row.type, by: row.by, offering: row.offering, detail: JSON.parse(row.detail) }));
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

const WHERE = "WHERE host_id = ? AND offering = ?";

/**
 * Writes what should be true. Writing what is already true changes nothing and
 * records nothing. Returns whether anything changed.
 */
export function setDesiredCapacity(
  db: Database,
  hostId: string,
  offering: string,
  desired: { enabled?: boolean; target?: number },
  by: string,
  now: number,
  occupied: number
): boolean {
  return db.transaction(() => {
    const before = getCapacity(db, hostId, offering);
    const target = desired.target ?? before.target;
    const enabled = desired.enabled ?? before.enabled;
    if (target === before.target && enabled === before.enabled) return false;
    if (target !== before.target) appendCapacityEvent(db, hostId, offering, "target_changed", now, { from: before.target, to: target }, by);
    db.run(`UPDATE capacity SET target = ?, updated_at = ?, updated_by = ? ${WHERE}`, [target, now, by, hostId, offering]);
    if (enabled && !before.enabled) {
      db.run(`UPDATE capacity SET enabled = 1, ever_enabled = 1, drain_requested_at = NULL, drained_confirmed_at = NULL ${WHERE}`, [
        hostId,
        offering,
      ]);
      appendCapacityEvent(db, hostId, offering, before.everEnabled ? "resumed" : "started", now, { target }, by);
    } else if (!enabled && before.enabled) {
      db.run(`UPDATE capacity SET enabled = 0, drain_requested_at = ?, drained_confirmed_at = NULL ${WHERE}`, [now, hostId, offering]);
      appendCapacityEvent(db, hostId, offering, "drain_requested", now, { target, occupied }, by);
    }
    clearBackoff(db, hostId, offering);
    return true;
  })();
}

/** 003 FR-015, 008 FR-024: a maximum lowers the saved target; nothing ever raises it. `cause` says whose maximum. */
export function lowerTarget(
  db: Database,
  hostId: string,
  offering: string,
  limit: number,
  now: number,
  cause: typeof HOST_LIMIT | typeof OFFERING_LIMIT = HOST_LIMIT,
  to: number = limit
): boolean {
  return db.transaction(() => {
    const before = getCapacity(db, hostId, offering);
    if (before.target <= to) return false;
    db.run(`UPDATE capacity SET target = ?, updated_at = ?, updated_by = ? ${WHERE}`, [to, now, cause, hostId, offering]);
    appendCapacityEvent(db, hostId, offering, "limit_lowered_target", now, { from: before.target, to, limit, cause }, cause);
    return true;
  })();
}

export function setBackoff(db: Database, hostId: string, offering: string, failures: number, nextAt: number, reason: string | null): void {
  db.run(`UPDATE capacity SET launch_failures = ?, next_launch_at = ?, last_failure_reason = ? ${WHERE}`, [
    failures,
    nextAt,
    reason,
    hostId,
    offering,
  ]);
}

export function clearBackoff(db: Database, hostId: string, offering: string): void {
  db.run(
    `UPDATE capacity SET launch_failures = 0, next_launch_at = NULL, last_failure_reason = NULL, last_failure_code = NULL,
       same_code_failures = 0 ${WHERE}`,
    [hostId, offering]
  );
}

export function setFailureCode(db: Database, hostId: string, offering: string, code: string, sameCode: number): void {
  db.run(`UPDATE capacity SET last_failure_code = ?, same_code_failures = ? ${WHERE}`, [code, sameCode, hostId, offering]);
}

export interface Hold {
  kind: HoldKind;
  code: string;
  detail: string | null;
  imageId?: string | null;
}

/** Setting the hold that is already set records nothing. Returns whether it changed. */
export function setHold(db: Database, hostId: string, offering: string, hold: Hold, now: number): boolean {
  return db.transaction(() => {
    const before = getCapacity(db, hostId, offering);
    db.run(`UPDATE capacity SET retry_of = NULL ${WHERE}`, [hostId, offering]);
    if (before.holdKind === hold.kind && before.holdCode === hold.code) return false;
    db.run(`UPDATE capacity SET hold_kind = ?, hold_code = ?, hold_detail = ?, hold_since = ?, hold_image_id = ? ${WHERE}`, [
      hold.kind,
      hold.code,
      hold.detail,
      now,
      hold.imageId ?? null,
      hostId,
      offering,
    ]);
    appendCapacityEvent(db, hostId, offering, "hold_set", now, { kind: hold.kind, code: hold.code, detail: hold.detail });
    return true;
  })();
}

/** Clears a hold and allows one launch; the back-off starts over. */
export function clearHold(
  db: Database,
  hostId: string,
  offering: string,
  by: "operator" | "setting_changed" | "condition_changed",
  now: number,
  operator: string | null = null
): boolean {
  return db.transaction(() => {
    const before = getCapacity(db, hostId, offering);
    if (before.holdKind === null) return false;
    db.run(
      `UPDATE capacity SET hold_kind = NULL, hold_code = NULL, hold_detail = NULL, hold_since = NULL, hold_image_id = NULL,
         retry_of = ? ${WHERE}`,
      [before.holdKind, hostId, offering]
    );
    clearBackoff(db, hostId, offering);
    appendCapacityEvent(db, hostId, offering, "hold_cleared", now, { by, kind: before.holdKind }, operator);
    return true;
  })();
}

export function clearRetry(db: Database, hostId: string, offering: string): void {
  db.run(`UPDATE capacity SET retry_of = NULL ${WHERE}`, [hostId, offering]);
}

export function setDrainedConfirmed(db: Database, hostId: string, offering: string, at: number | null): void {
  db.run(`UPDATE capacity SET drained_confirmed_at = ? ${WHERE}`, [at, hostId, offering]);
}
