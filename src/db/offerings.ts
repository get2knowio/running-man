/**
 * What each host offers, as its worker reported it (008 data-model.md `host_offerings`).
 * The server stores what a host says; whether an offering can be launched is `KNOWN_OFFERINGS`,
 * never anything stored here.
 */
import type { Database } from "bun:sqlite";
import { LINUX_ARM64, offeringKey, parseOffering } from "../../shared/offerings";
import type { ParsedOffering } from "../../shared/protocol";
import { MAX_OFFERINGS } from "../../shared/protocol";
import { scrubText } from "../../shared/scrub";

export interface HostOffering {
  hostId: string;
  /** `<os>/<arch>/<method>`, lower case. */
  offering: string;
  os: string;
  arch: string;
  method: string;
  /** `implied`: the worker is older than 0.6.0 and reports no offerings (FR-017). */
  source: "reported" | "implied";
  firstReportedAt: number;
  lastReportedAt: number;
  /** Set while the host's reports no longer list it. */
  withdrawnAt: number | null;
  /** A maximum of this offering's own, as the host reported it. */
  offeringMax: number | null;
  offeringMaxReportedAt: number | null;
  /** The measurements behind it, redacted. */
  measured: Record<string, string>;
}

const MEASURED_BYTES = 2048;

const toOffering = (row: any): HostOffering => ({
  hostId: row.host_id,
  offering: row.offering,
  os: row.runner_os,
  arch: row.runner_arch,
  method: row.execution_method,
  source: row.source,
  firstReportedAt: row.first_reported_at,
  lastReportedAt: row.last_reported_at,
  withdrawnAt: row.withdrawn_at,
  offeringMax: row.offering_max,
  offeringMaxReportedAt: row.offering_max_reported_at,
  measured: JSON.parse(row.measured),
});

/** Through the redaction guard, and never more than 2 KB: entries are dropped whole from the end until it fits. */
export function redactMeasured(evidence: Record<string, string>): string {
  const entries = Object.entries(evidence).map(([key, value]) => [scrubText(key), scrubText(String(value))] as const);
  for (;;) {
    const text = JSON.stringify(Object.fromEntries(entries));
    if (Buffer.byteLength(text, "utf8") <= MEASURED_BYTES) return text;
    const last = entries.pop();
    // One value alone is too long: keep its start.
    if (!entries.length && last) return JSON.stringify({ [last[0].slice(0, 100)]: last[1].slice(0, 1000) });
  }
}

/** In the order they were first reported. */
export const listOfferings = (db: Database, hostId: string): HostOffering[] =>
  db
    .query("SELECT * FROM host_offerings WHERE host_id = ? ORDER BY first_reported_at, rowid")
    .all(hostId)
    .map(toOffering);

export function getOffering(db: Database, hostId: string, offering: string): HostOffering | null {
  const row = db.query("SELECT * FROM host_offerings WHERE host_id = ? AND offering = ?").get(hostId, offering);
  return row ? toOffering(row) : null;
}

export interface OfferingChanges {
  added: string[];
  withdrawn: string[];
  restored: string[];
  /** Offerings whose own maximum changed. */
  maxChanged: string[];
}

/**
 * The set a host reports **replaces** what it offered: listed ones are stored or refreshed, a
 * stored one that is missing is withdrawn, a withdrawn one that is listed again is restored.
 * A host never has more than `MAX_OFFERINGS`; the parser refuses a longer report before this.
 */
export function replaceOfferings(db: Database, hostId: string, reports: ParsedOffering[], now: number, unable: readonly string[] = []): OfferingChanges {
  return db.transaction(() => {
    const changes: OfferingChanges = { added: [], withdrawn: [], restored: [], maxChanged: [] };
    const before = new Map(listOfferings(db, hostId).map((o) => [o.offering, o]));
    const listed = new Set<string>();
    for (const report of reports.slice(0, MAX_OFFERINGS)) {
      const key = offeringKey(report);
      if (!parseOffering(key) || listed.has(key)) continue;
      listed.add(key);
      const measuredAt = now - report.measuredAgoMs;
      const measured = redactMeasured(report.evidence);
      const existing = before.get(key);
      if (!existing) {
        db.run(
          `INSERT INTO host_offerings (host_id, offering, runner_os, runner_arch, execution_method, source, first_reported_at,
             last_reported_at, offering_max, offering_max_reported_at, measured)
           VALUES (?, ?, ?, ?, ?, 'reported', ?, ?, ?, ?, ?)`,
          [hostId, key, report.os, report.arch, report.method, now, now, report.max, report.max === null ? null : measuredAt, measured]
        );
        changes.added.push(key);
        continue;
      }
      if (existing.withdrawnAt !== null) changes.restored.push(key);
      if (existing.offeringMax !== report.max) changes.maxChanged.push(key);
      db.run(
        `UPDATE host_offerings SET source = 'reported', last_reported_at = ?, withdrawn_at = NULL, offering_max = ?,
           offering_max_reported_at = ?, measured = ? WHERE host_id = ? AND offering = ?`,
        [now, report.max, report.max === null ? null : measuredAt, measured, hostId, key]
      );
    }
    for (const existing of before.values()) {
      if (listed.has(existing.offering) || existing.withdrawnAt !== null) continue;
      // A launch method that cannot answer now has not said that it offers nothing: what it offered stands.
      if (unable.includes(existing.method.toLowerCase())) continue;
      db.run("UPDATE host_offerings SET withdrawn_at = ? WHERE host_id = ? AND offering = ?", [now, hostId, existing.offering]);
      changes.withdrawn.push(existing.offering);
    }
    return changes;
  })();
}

/**
 * The one offering of a host whose worker reports none: what every release before 0.6.0
 * could verify, Linux ARM64 in a container (FR-017). Returns whether the row was created.
 */
export function impliedOffering(db: Database, hostId: string, now: number): boolean {
  return (
    db.run(
      `INSERT OR IGNORE INTO host_offerings (host_id, offering, runner_os, runner_arch, execution_method, source, first_reported_at, last_reported_at)
       VALUES (?, ?, 'linux', 'arm64', 'docker-container', 'implied', ?, ?)`,
      [hostId, LINUX_ARM64, now, now]
    ).changes === 1
  );
}
