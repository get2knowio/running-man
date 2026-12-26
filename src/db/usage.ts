/** Readings of usage sources, and what has already been warned about or acted on (data-model.md). */
import type { Database } from "bun:sqlite";
import { periodBefore, periodOf, PERIODS_KEPT, type ReadingSource, type StoredBasis, type StoredReading, type UsageFailure, type UsageReading } from "../../shared/spend";

const DAY_MS = 24 * 60 * 60_000;
const KEEP_ALL_MS = 2 * DAY_MS;

function readingOf(row: any): StoredReading {
  return {
    id: row.id,
    period: row.period,
    readAt: row.read_at,
    appliesAt: row.applies_at,
    source: row.source,
    basis: row.basis,
    enteredBy: row.entered_by,
    minutes: row.minutes,
    valueMicros: row.value_micros,
    billedMicros: row.billed_micros,
    coveredMicros: row.covered_micros,
    byCategory: row.by_category ? JSON.parse(row.by_category) : null,
    byRepository: row.by_repository ? JSON.parse(row.by_repository) : null,
    byWorkflow: row.by_workflow ? JSON.parse(row.by_workflow) : null,
  };
}

const basisOf = (source: ReadingSource): StoredBasis => (source === "manual" ? "entered" : "reported");

/** A good reading. The source recovered, so its last failure is no longer the news. */
export function insertReading(
  db: Database,
  destinationId: string,
  source: ReadingSource,
  reading: UsageReading,
  readAt: number,
  enteredBy: string | null = null
): number {
  return db.transaction(() => {
    db.run("DELETE FROM usage_readings WHERE destination_id = ? AND ok = 0", [destinationId]);
    const json = (value: unknown) => (value === null ? null : JSON.stringify(value));
    const result = db.run(
      `INSERT INTO usage_readings (destination_id, period, read_at, applies_at, source, basis, ok, minutes, value_micros, billed_micros,
         covered_micros, by_category, by_repository, by_workflow, entered_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        destinationId,
        reading.period,
        readAt,
        reading.appliesAt,
        source,
        basisOf(source),
        reading.minutes,
        reading.valueMicros,
        reading.billedMicros,
        reading.coveredMicros,
        json(reading.byCategory),
        json(reading.byRepository),
        json(reading.byWorkflow),
        source === "manual" ? enteredBy : null,
      ]
    );
    return Number(result.lastInsertRowid);
  })();
}

/** A failed attempt: kept only as the latest failure of the destination, and never in place of a good reading. */
export function insertFailure(db: Database, destinationId: string, source: ReadingSource, period: string, failure: UsageFailure, readAt: number): void {
  db.transaction(() => {
    db.run("DELETE FROM usage_readings WHERE destination_id = ? AND ok = 0", [destinationId]);
    db.run(
      `INSERT INTO usage_readings (destination_id, period, read_at, applies_at, source, basis, ok, failure) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [destinationId, period, readAt, readAt, source, basisOf(source), failure]
    );
  })();
}

/** The good readings of a destination for a period, oldest first. */
export function goodReadings(db: Database, destinationId: string, period: string): StoredReading[] {
  return db
    .query<any, [string, string]>("SELECT * FROM usage_readings WHERE destination_id = ? AND period = ? AND ok = 1 ORDER BY id")
    .all(destinationId, period)
    .map(readingOf);
}

export interface FailedReading {
  failure: UsageFailure;
  readAt: number;
  source: ReadingSource;
  period: string;
}

/** The latest failure, while no good reading has followed it. */
export function latestFailure(db: Database, destinationId: string): FailedReading | null {
  const row = db.query<any, [string]>("SELECT * FROM usage_readings WHERE destination_id = ? AND ok = 0 ORDER BY id DESC LIMIT 1").get(destinationId);
  return row ? { failure: row.failure, readAt: row.read_at, source: row.source, period: row.period } : null;
}

/** When a source of this destination was last asked, whatever the answer. Entries typed by hand do not count. */
export function lastAttemptAt(db: Database, destinationId: string): number | null {
  return (
    db
      .query<{ at: number | null }, [string]>("SELECT MAX(read_at) AS at FROM usage_readings WHERE destination_id = ? AND source != 'manual'")
      .get(destinationId)?.at ?? null
  );
}

/**
 * Every good reading of the last 48 hours; then the last of each UTC day; then, for periods
 * before the previous one, only the closing figure, for 13 periods.
 */
export function pruneReadings(db: Database, now: number): void {
  const current = periodOf(now);
  const previous = periodBefore(current);
  const oldest = periodBefore(current, PERIODS_KEPT - 1);
  db.transaction(() => {
    db.run("DELETE FROM usage_readings WHERE period < ?", [oldest]);
    db.run(
      `DELETE FROM usage_readings WHERE ok = 1 AND period < ? AND id NOT IN (
         SELECT MAX(id) FROM usage_readings WHERE ok = 1 GROUP BY destination_id, period, basis)`,
      [previous]
    );
    db.run(
      `DELETE FROM usage_readings WHERE ok = 1 AND read_at < ? AND id NOT IN (
         SELECT MAX(id) FROM usage_readings WHERE ok = 1 GROUP BY destination_id, period, basis, CAST(read_at / ${DAY_MS} AS INTEGER))`,
      [now - KEEP_ALL_MS]
    );
  })();
}

// ── Budget marks ─────────────────────────────────────────────────────────────

export interface Mark {
  period: string;
  /** `total` or a destination id. */
  budget: string;
  /** `t50`, `t80`, …; `action`; `override`. */
  mark: string;
  at: number;
  figureMicros: number;
  basis: StoredBasis | "estimate";
}

export function listMarks(db: Database, period: string): Mark[] {
  return db
    .query<any, [string]>("SELECT * FROM budget_marks WHERE period = ? ORDER BY at, mark")
    .all(period)
    .map((row) => ({ period: row.period, budget: row.budget, mark: row.mark, at: row.at, figureMicros: row.figure_micros, basis: row.basis }));
}

/** True when the mark is new: what it stands for happens once per budget per period. */
export function setMark(db: Database, mark: Mark): boolean {
  const result = db.run("INSERT INTO budget_marks (period, budget, mark, at, figure_micros, basis) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (period, budget, mark) DO NOTHING", [
    mark.period,
    mark.budget,
    mark.mark,
    mark.at,
    mark.figureMicros,
    mark.basis,
  ]);
  return result.changes > 0;
}

/** A budget whose amount changed is a new budget: its marks of the period go, and no other's. */
export function clearMarks(db: Database, period: string, budget: string): void {
  db.run("DELETE FROM budget_marks WHERE period = ? AND budget = ?", [period, budget]);
}
