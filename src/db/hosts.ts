/** The paired physical machine, kept separate from what it runs (FR-033). */
import type { Database } from "bun:sqlite";
import type { HostDescription } from "../../shared/protocol";
import { hashSecret, randomId, randomSecret } from "../secrets";

export const CONTACT_WINDOW_MS = 60 * 1000;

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
  const token = randomSecret(32);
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

export function revokeHost(db: Database, id: string, now: number): void {
  db.run("UPDATE hosts SET revoked_at = ?, token_hash = NULL WHERE id = ? AND revoked_at IS NULL", [now, id]);
}
