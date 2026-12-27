/** Single-use, expiring pairing codes (FR-012). Only the hash is stored. */
import type { Database } from "bun:sqlite";
import { hashSecret, randomId, randomSecret } from "../secrets";

export const PAIRING_TTL_MS = 10 * 60 * 1000;
/** 160-bit codes. */
const CODE_BYTES = 20;

export interface PairingCode {
  id: string;
  createdBy: string;
  expiresAt: number;
  usedAt: number | null;
  /** What the operator chose for the host this code will pair; null: the machine's own name, or the next free label. */
  name: string | null;
  deploymentLabel: string | null;
  /** The extra labels the operator chose for that host; none unless chosen. */
  extraLabels: string[];
}

export function createPairingCode(
  db: Database,
  operator: string,
  now: number,
  host: { name?: string | null; deploymentLabel?: string | null; extraLabels?: readonly string[] } = {}
): { code: string; expiresAt: number } {
  const code = randomSecret(CODE_BYTES);
  const expiresAt = now + PAIRING_TTL_MS;
  db.transaction(() => {
    // Only the newest unused code stays valid.
    db.run("UPDATE pairing_codes SET expires_at = ? WHERE used_at IS NULL AND expires_at > ?", [now, now]);
    db.run(
      "INSERT INTO pairing_codes (id, code_hash, created_at, created_by, expires_at, name, deployment_label, extra_labels) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [randomId("pair"), hashSecret(code), now, operator, expiresAt, host.name ?? null, host.deploymentLabel ?? null, JSON.stringify(host.extraLabels ?? [])]
    );
  })();
  return { code, expiresAt };
}

export function findPairingCode(db: Database, code: string): PairingCode | null {
  const row = db
    .query<
      { id: string; created_by: string; expires_at: number; used_at: number | null; name: string | null; deployment_label: string | null; extra_labels: string },
      [string]
    >("SELECT id, created_by, expires_at, used_at, name, deployment_label, extra_labels FROM pairing_codes WHERE code_hash = ?")
    .get(hashSecret(code));
  return row
    ? {
        id: row.id,
        createdBy: row.created_by,
        expiresAt: row.expires_at,
        usedAt: row.used_at,
        name: row.name,
        deploymentLabel: row.deployment_label,
        extraLabels: JSON.parse(row.extra_labels),
      }
    : null;
}

/** Atomically consumes the code; false if it is unknown, used or expired. */
export function redeemPairingCode(db: Database, id: string, now: number): boolean {
  return db.run("UPDATE pairing_codes SET used_at = ? WHERE id = ? AND used_at IS NULL AND ? < expires_at", [now, id, now]).changes === 1;
}

export function setPairingCodeHost(db: Database, id: string, hostId: string): void {
  db.run("UPDATE pairing_codes SET host_id = ? WHERE id = ?", [hostId, id]);
}
