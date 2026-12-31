/** The account of what happened to each host (004 FR-011). Append-only, and always of one host. */
import type { Database } from "bun:sqlite";
import type { ContactEpisode } from "../../shared/snapshot";
import { serialize } from "./events";

export type HostEventType =
  | "contact_lost"
  | "contact_restored"
  | "server_started"
  | "reconciled"
  | "engine_unavailable"
  | "engine_restored"
  | "check_passed"
  | "check_failed"
  | "image_changed"
  | "offline_withdrawal"
  | "worker_version_changed"
  | "revoked"
  | "offering_reported"
  | "offering_withdrawn"
  | "offering_restored"
  | "renamed"
  | "label_changed"
  | "extra_labels_changed"
  // The host's own `remove` asked to be drained, and was unpaired (009).
  | "leaving"
  | "left"
  // An update of the host's worker asked for in the dashboard (009 increment B): who asked, for which version, how it went.
  | "update_requested"
  | "update_hold"
  // Drained for the update, and seen to serve again afterwards (issue #119): the server's doing, never the operator's Drain.
  | "update_draining"
  | "update_restored"
  | "update_prepared"
  // Told to fetch and verify again while its update waits: its worker started again, or answered that nothing was prepared.
  | "update_prepare_again"
  | "update_waiting"
  | "update_applying"
  | "update_not_returned"
  | "update_done"
  | "update_failed"
  | "update_rolled_back"
  | "update_cancelled";

export interface HostEvent {
  id: number;
  hostId: string;
  at: number;
  type: HostEventType;
  detail: Record<string, any>;
}

export function appendHostEvent(
  db: Database,
  hostId: string,
  type: HostEventType,
  at: number,
  detail: Record<string, unknown> = {}
): void {
  db.run("INSERT INTO host_events (host_id, at, type, detail) VALUES (?, ?, ?, ?)", [hostId, at, type, serialize(detail)]);
}

/** Oldest first. `limit` keeps the newest. */
export function listHostEvents(db: Database, hostId: string, options: { since?: number; limit?: number } = {}): HostEvent[] {
  return db
    .query<any, [string, number, number]>("SELECT * FROM host_events WHERE host_id = ? AND at >= ? ORDER BY id DESC LIMIT ?")
    .all(hostId, options.since ?? 0, options.limit ?? -1)
    .reverse()
    .map((row) => ({ id: row.id, hostId: row.host_id, at: row.at, type: row.type, detail: JSON.parse(row.detail) }));
}

/** A loss of contact, the return that followed it and what was reconciled then; newest first. */
export function contactEpisodes(db: Database, hostId: string, limit = 20): ContactEpisode[] {
  const rows = db
    .query<any, [string, number]>(
      `SELECT * FROM host_events WHERE host_id = ? AND type IN ('contact_lost','contact_restored','reconciled')
       ORDER BY id DESC LIMIT ?`
    )
    .all(hostId, limit * 6)
    .reverse();
  const episodes: ContactEpisode[] = [];
  let open: ContactEpisode | null = null;
  for (const row of rows) {
    const detail = JSON.parse(row.detail);
    if (row.type === "contact_lost") {
      open = {
        lostAt: detail.lastSeenAt ?? row.at,
        restoredAt: null,
        offlineMs: null,
        cause: "unknown",
        causeSource: "server",
        reconciliation: null,
      };
      episodes.push(open);
    } else if (!open) continue;
    else if (row.type === "contact_restored") {
      open.restoredAt = row.at;
      open.offlineMs = detail.offlineMs ?? row.at - open.lostAt;
      open.cause = detail.cause ?? "unknown";
      open.causeSource = detail.causeSource ?? "server";
    } else if (open.restoredAt !== null) {
      const { reconciliationId: _id, ...counts } = detail;
      open.reconciliation = counts as ContactEpisode["reconciliation"];
      open = null;
    }
  }
  return episodes.reverse().slice(0, limit);
}
