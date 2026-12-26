/** One row per reconcile exchange (FR-021). Holds runner ids, container ids and names; never a secret. */
import type { Database } from "bun:sqlite";
import { randomId } from "../secrets";
import { serialize } from "./events";

export interface ReconcileDecision {
  runnerId: string;
  item: "container" | "network" | "registration" | "launch";
  action: "keep" | "remove" | "withdraw" | "cancel" | "end" | "leave";
  reason: string;
  /** Null until it is known whether it was carried out. */
  done: boolean | null;
}

export interface UnrecognisedItems {
  containers: Array<{ runnerId: string; containerId: string }>;
  registrations: Array<{ name: string }>;
}

export interface Reconciliation {
  id: string;
  hostId: string;
  sessionId: string;
  cause: string;
  startedAt: number;
  completedAt: number | null;
  state: "in_progress" | "waiting_for_github" | "complete" | "superseded";
  githubListed: boolean;
  inventoryOk: boolean;
  decisions: ReconcileDecision[];
  unrecognised: UnrecognisedItems;
}

const toReconciliation = (row: any): Reconciliation => ({
  id: row.id,
  hostId: row.host_id,
  sessionId: row.session_id,
  cause: row.cause,
  startedAt: row.started_at,
  completedAt: row.completed_at,
  state: row.state,
  githubListed: row.github_listed === 1,
  inventoryOk: row.inventory_ok === 1,
  decisions: JSON.parse(row.decisions),
  unrecognised: JSON.parse(row.unrecognised),
});

/** Opens a new exchange; whatever was open for this host is superseded. */
export function createReconciliation(
  db: Database,
  input: { hostId: string; sessionId: string; cause: string; inventoryOk: boolean },
  now: number
): Reconciliation {
  const id = randomId("rec");
  db.transaction(() => {
    db.run("UPDATE reconciliations SET state = 'superseded' WHERE host_id = ? AND state IN ('in_progress','waiting_for_github')", [
      input.hostId,
    ]);
    db.run(
      `INSERT INTO reconciliations (id, host_id, session_id, cause, started_at, state, github_listed, inventory_ok)
       VALUES (?, ?, ?, ?, ?, 'in_progress', 0, ?)`,
      [id, input.hostId, input.sessionId, input.cause, now, input.inventoryOk ? 1 : 0]
    );
  })();
  return getReconciliation(db, id)!;
}

export function getReconciliation(db: Database, id: string): Reconciliation | null {
  const row = db.query("SELECT * FROM reconciliations WHERE id = ?").get(id);
  return row ? toReconciliation(row) : null;
}

export function latestReconciliation(db: Database, hostId: string): Reconciliation | null {
  const row = db.query("SELECT * FROM reconciliations WHERE host_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1").get(hostId);
  return row ? toReconciliation(row) : null;
}

export function listReconciliations(db: Database, hostId: string, since = 0): Reconciliation[] {
  return db
    .query("SELECT * FROM reconciliations WHERE host_id = ? AND started_at >= ? ORDER BY started_at, rowid")
    .all(hostId, since)
    .map(toReconciliation);
}

export function recordDecisions(
  db: Database,
  id: string,
  decided: { state: "in_progress" | "waiting_for_github"; decisions: ReconcileDecision[]; unrecognised: UnrecognisedItems }
): void {
  db.run(
    "UPDATE reconciliations SET state = ?, github_listed = ?, decisions = ?, unrecognised = ? WHERE id = ? AND state <> 'superseded'",
    [
      decided.state,
      decided.state === "in_progress" ? 1 : 0,
      serialize({ list: decided.decisions }).slice('{"list":'.length, -1),
      serialize({ ...decided.unrecognised }),
      id,
    ]
  );
}

/** False when it was superseded or already complete. */
export function completeReconciliation(db: Database, id: string, decisions: ReconcileDecision[], now: number): boolean {
  return (
    db.run("UPDATE reconciliations SET state = 'complete', completed_at = ?, decisions = ? WHERE id = ? AND state = 'in_progress'", [
      now,
      serialize({ list: decisions }).slice('{"list":'.length, -1),
      id,
    ]).changes === 1
  );
}

