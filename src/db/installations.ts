/** Installations of the GitHub App that the operator has accepted as their own (data-model.md `github_installations`). */
import type { Database } from "bun:sqlite";

export type AccountType = "User" | "Organization";

export interface AcceptedInstallation {
  id: number;
  account: string;
  /** Null until GitHub has been asked: an upgrade does not know it. */
  accountType: AccountType | null;
  acceptedAt: number;
  acceptedBy: string;
  goneAt: number | null;
}

const of = (row: any): AcceptedInstallation => ({
  id: row.id,
  account: row.account_login,
  accountType: row.account_type,
  acceptedAt: row.accepted_at,
  acceptedBy: row.accepted_by,
  goneAt: row.gone_at,
});

export const listAccepted = (db: Database): AcceptedInstallation[] =>
  db.query<any, []>("SELECT * FROM github_installations ORDER BY accepted_at, id").all().map(of);

export function getAccepted(db: Database, id: number): AcceptedInstallation | null {
  const row = db.query<any, [number]>("SELECT * FROM github_installations WHERE id = ?").get(id);
  return row ? of(row) : null;
}

/**
 * What kind of account `owner` is, as far as an installation says: its kind is known only for the
 * account the installation is on. A repository's owner that is another account is of no known kind.
 */
export function accountTypeOf(db: Database, installationId: number, owner: string): AccountType | null {
  const accepted = getAccepted(db, installationId);
  if (!accepted) return null;
  return accepted.account === "" || accepted.account.toLowerCase() === owner.toLowerCase() ? accepted.accountType : null;
}

/** True when it was not accepted before. */
export function acceptInstallation(db: Database, installation: { id: number; account: string; accountType: AccountType | null }, by: string, now: number): boolean {
  const result = db.run(
    "INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
    [installation.id, installation.account, installation.accountType, now, by]
  );
  return result.changes > 0;
}

/** What GitHub says now about accepted installations: their account, its kind, and which no longer exist. */
export function reconcileAccepted(db: Database, listed: ReadonlyArray<{ id: number; account: string; accountType: AccountType | null }>, now: number): void {
  const byId = new Map(listed.map((entry) => [entry.id, entry]));
  for (const accepted of listAccepted(db)) {
    const found = byId.get(accepted.id);
    if (!found) {
      if (accepted.goneAt === null) db.run("UPDATE github_installations SET gone_at = ? WHERE id = ?", [now, accepted.id]);
      continue;
    }
    db.run("UPDATE github_installations SET account_login = ?, account_type = COALESCE(?, account_type), gone_at = NULL WHERE id = ?", [
      found.account,
      found.accountType,
      accepted.id,
    ]);
  }
}
