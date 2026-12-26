/** The paired physical machine, kept separate from what it runs (FR-033). */
import type { Database } from "bun:sqlite";
import type { EngineReport, HostDescription, InventoryEntry, ParsedPoll } from "../../shared/protocol";
import { HOST_TOKEN_PREFIX } from "../../shared/scrub";
import type { Isolation } from "../../shared/isolation";
import type { Facts } from "../../shared/verification";
import { hashSecret, randomId, randomSecret } from "../secrets";

export const CONTACT_WINDOW_MS = 60 * 1000;

export type ReconcileState = "required" | "in_progress" | "waiting_for_github" | "waiting_for_engine" | "complete";

/** The latest preflight: observations only; the verdict is computed on read. */
export interface LastCheck {
  imageRef: string;
  facts: Facts;
  trigger: "requested" | "image_changed";
}

export interface Host {
  id: string;
  displayName: string;
  hardwareIdHash: string;
  model: string;
  chip: string;
  osVersion: string;
  hwArch: string;
  workerVersion: string;
  pairedAt: number;
  pairedBy: string;
  revokedAt: number | null;
  lastSeenAt: number | null;
  /** As reported in the latest poll; null is read as 1. */
  maxRunners: number | null;
  maxRunnersReportedAt: number | null;
  /** Observations only; the server computes the verdict. */
  engine: Omit<EngineReport, "measuredAgoMs"> | null;
  engineReportedAt: number | null;
  inventory: { ok: boolean; runners: InventoryEntry[] } | null;
  inventoryReportedAt: number | null;
  reconcileState: ReconcileState;
  /** The worker process the latest reconciliation was with. */
  reconcileSession: string | null;
  reconciledAt: number | null;
  /** The start of the current contact episode; cleared by a completed reconciliation. */
  contactLostAt: number | null;
  lastCheck: LastCheck | null;
  lastCheckAt: number | null;
  /** When a preflight is wanted; not before then. */
  checkRequestedAt: number | null;
  revokeReason: "unpaired" | "revoked" | null;
  /** The latest measurement of whether runners here can reach each other; null when none was ever reported. */
  isolation: (Isolation & { at: number }) | null;
}

interface HostRow {
  id: string;
  display_name: string;
  hardware_id_hash: string;
  model: string;
  chip: string;
  os_version: string;
  hw_arch: string;
  worker_version: string;
  paired_at: number;
  paired_by: string;
  revoked_at: number | null;
  last_seen_at: number | null;
  max_runners: number | null;
  max_runners_reported_at: number | null;
  engine: string | null;
  engine_reported_at: number | null;
  inventory: string | null;
  inventory_reported_at: number | null;
  reconcile_state: ReconcileState;
  reconcile_session: string | null;
  reconciled_at: number | null;
  contact_lost_at: number | null;
  last_check: string | null;
  last_check_at: number | null;
  check_requested_at: number | null;
  revoke_reason: "unpaired" | "revoked" | null;
  isolation: string | null;
  isolation_at: number | null;
}

const toHost = (row: HostRow): Host => ({
  id: row.id,
  displayName: row.display_name,
  hardwareIdHash: row.hardware_id_hash,
  model: row.model,
  chip: row.chip,
  osVersion: row.os_version,
  hwArch: row.hw_arch,
  workerVersion: row.worker_version,
  pairedAt: row.paired_at,
  pairedBy: row.paired_by,
  revokedAt: row.revoked_at,
  lastSeenAt: row.last_seen_at,
  maxRunners: row.max_runners,
  maxRunnersReportedAt: row.max_runners_reported_at,
  engine: row.engine ? JSON.parse(row.engine) : null,
  engineReportedAt: row.engine_reported_at,
  inventory: row.inventory ? JSON.parse(row.inventory) : null,
  inventoryReportedAt: row.inventory_reported_at,
  reconcileState: row.reconcile_state,
  reconcileSession: row.reconcile_session,
  reconciledAt: row.reconciled_at,
  contactLostAt: row.contact_lost_at,
  lastCheck: row.last_check ? JSON.parse(row.last_check) : null,
  lastCheckAt: row.last_check_at,
  checkRequestedAt: row.check_requested_at,
  revokeReason: row.revoke_reason,
  isolation: row.isolation && row.isolation_at !== null ? { ...JSON.parse(row.isolation), at: row.isolation_at } : null,
});

export const isInContact = (host: Host, now: number) => host.lastSeenAt !== null && now - host.lastSeenAt <= CONTACT_WINDOW_MS;

export function getHost(db: Database, id: string): Host | null {
  const row = db.query<HostRow, [string]>("SELECT * FROM hosts WHERE id = ?").get(id);
  return row ? toHost(row) : null;
}

/** The one un-revoked host, if any. */
export function getPairedHost(db: Database): Host | null {
  const row = db.query<HostRow, []>("SELECT * FROM hosts WHERE revoked_at IS NULL").get();
  return row ? toHost(row) : null;
}

/** Returns the host token exactly once; only its hash is stored. Throws if a host is already paired. */
export function createHost(db: Database, description: HostDescription, operator: string, now: number): { hostId: string; token: string } {
  const hostId = randomId("host");
  const token = HOST_TOKEN_PREFIX + randomSecret(32);
  db.run(
    `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      hostId,
      description.displayName,
      description.hardwareIdHash,
      description.model,
      description.chip,
      description.osVersion,
      description.hwArch,
      description.workerVersion,
      hashSecret(token),
      now,
      operator,
    ]
  );
  // Not enabled, one slot: a newly paired Mac inherits nothing.
  db.run("INSERT INTO capacity (host_id, updated_at, updated_by) VALUES (?, ?, ?)", [hostId, now, operator]);
  return { hostId, token };
}

export function findHostByToken(db: Database, token: string): Host | null {
  const row = db
    .query<HostRow, [string]>("SELECT * FROM hosts WHERE token_hash = ? AND revoked_at IS NULL")
    .get(hashSecret(token));
  return row ? toHost(row) : null;
}

export function touchHost(db: Database, id: string, now: number, workerVersion?: string): void {
  db.run("UPDATE hosts SET last_seen_at = ?, worker_version = COALESCE(?, worker_version) WHERE id = ?", [now, workerVersion ?? null, id]);
}

/** What the Mac says about itself in a poll. */
export function recordHostReport(
  db: Database,
  id: string,
  report: Pick<ParsedPoll, "maxRunners" | "inventory" | "engine">,
  now: number
): void {
  db.run(
    "UPDATE hosts SET max_runners = ?, max_runners_reported_at = ?, inventory = ?, inventory_reported_at = ? WHERE id = ?",
    [report.maxRunners, now, JSON.stringify(report.inventory), now, id]
  );
  if (report.engine) {
    const { measuredAgoMs, ...engine } = report.engine;
    db.run("UPDATE hosts SET engine = ?, engine_reported_at = ? WHERE id = ?", [JSON.stringify(engine), now - measuredAgoMs, id]);
  } else if (report.maxRunners === null) {
    // An older worker: whatever a newer one once said no longer describes this Mac.
    db.run("UPDATE hosts SET engine = NULL, engine_reported_at = NULL WHERE id = ?", [id]);
  }
}

/** Ends the pairing. The token's hash is kept only to tell its later use apart from any other bad token. */
export function revokeHost(db: Database, id: string, now: number, reason: "unpaired" | "revoked" = "unpaired"): void {
  db.run(
    `UPDATE hosts SET revoked_at = ?, revoke_reason = ?, revoked_token_hash = token_hash, token_hash = NULL,
       check_requested_at = NULL, contact_lost_at = NULL
     WHERE id = ? AND revoked_at IS NULL`,
    [now, reason, id]
  );
}

/** A request with the token of a host that was revoked (not merely unpaired). */
export function isRevokedToken(db: Database, token: string): Host | null {
  const row = db
    .query<HostRow, [string]>("SELECT * FROM hosts WHERE revoked_token_hash = ? AND revoke_reason = 'revoked'")
    .get(hashSecret(token));
  return row ? toHost(row) : null;
}

export const listRevokedHosts = (db: Database): Host[] =>
  db.query<HostRow, []>("SELECT * FROM hosts WHERE revoke_reason = 'revoked' ORDER BY revoked_at").all().map(toHost);

/** Every pairing there has been, however it ended; oldest first. */
export const listHosts = (db: Database): Host[] =>
  db.query<HostRow, []>("SELECT * FROM hosts ORDER BY paired_at, rowid").all().map(toHost);

/** Earlier pairings of the same physical machine. */
export const findEarlierPairings = (db: Database, hardwareIdHash: string): Set<string> =>
  new Set(
    db
      .query<{ id: string }, [string]>("SELECT id FROM hosts WHERE hardware_id_hash = ? AND revoked_at IS NOT NULL")
      .all(hardwareIdHash)
      .map((row) => row.id)
  );

/** A poll of this session, or nothing at all, is no longer enough to start anything. */
export function setReconcileState(db: Database, id: string, state: ReconcileState, session?: string): void {
  db.run("UPDATE hosts SET reconcile_state = ?, reconcile_session = COALESCE(?, reconcile_session) WHERE id = ?", [
    state,
    session ?? null,
    id,
  ]);
}

/** Server start: nothing is known until the Mac reports. */
export function markAllReconcileRequired(db: Database): void {
  db.run("UPDATE hosts SET reconcile_state = 'required' WHERE revoked_at IS NULL");
}

export function completeHostReconciliation(db: Database, id: string, now: number): void {
  db.run("UPDATE hosts SET reconcile_state = 'complete', reconciled_at = ?, contact_lost_at = NULL, check_requested_at = ? WHERE id = ?", [
    now,
    now,
    id,
  ]);
}

export function setContactLost(db: Database, id: string, since: number): void {
  db.run("UPDATE hosts SET contact_lost_at = COALESCE(contact_lost_at, ?), reconcile_state = 'required' WHERE id = ?", [since, id]);
}

export function requestCheck(db: Database, id: string, notBefore: number): void {
  db.run("UPDATE hosts SET check_requested_at = ? WHERE id = ?", [notBefore, id]);
}

export function storeCheck(db: Database, id: string, check: LastCheck, now: number, again: number | null): void {
  db.run("UPDATE hosts SET last_check = ?, last_check_at = ?, check_requested_at = ? WHERE id = ?", [
    JSON.stringify(check),
    now,
    again,
    id,
  ]);
}

/** Kept until the next measurement: a check that could not get as far as measuring it says nothing about it. */
export function storeIsolation(db: Database, id: string, isolation: Isolation, now: number): void {
  db.run("UPDATE hosts SET isolation = ?, isolation_at = ? WHERE id = ?", [JSON.stringify(isolation), now, id]);
}

/** The measurements a reconciliation carried. */
export function storeHostFacts(
  db: Database,
  id: string,
  report: { host: Facts["host"]; engine: { facts: Facts["engine"]; errors: Facts["errors"] }; maxRunners: number; workerVersion: string },
  now: number
): void {
  db.run(
    `UPDATE hosts SET host_facts = ?, host_facts_at = ?, engine = ?, engine_reported_at = ?, max_runners = ?,
       max_runners_reported_at = ?, worker_version = ? WHERE id = ?`,
    [JSON.stringify(report.host), now, JSON.stringify(report.engine), now, report.maxRunners, now, report.workerVersion, id]
  );
}
