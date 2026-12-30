/** The change record of the cloud switch and its settings: append-only, through the redaction guard. */
import type { Database } from "bun:sqlite";
import { scrubText } from "./events";

export type CloudEventCause = "operator" | "timer" | "budget" | "outside" | "system";

export type CloudEventType =
  | "switch_requested"
  | "switch_confirmed"
  | "switch_unconfirmed"
  | "switch_refused"
  | "external_change"
  | "auto_switch_back"
  | "budget_switch_back"
  | "threshold_crossed"
  | "switch_back_time_set"
  | "switch_back_time_cleared"
  | "destination_created"
  | "destination_updated"
  | "destination_removed"
  | "budget_changed"
  | "usage_source_changed"
  | "credential_saved"
  | "credential_removed"
  | "variable_name_changed"
  | "access_changed"
  | "repository_left_with_variable"
  | "installation_accepted"
  | "overbudget_confirmed"
  | "reading_entered"
  /** The availability heartbeat's setting (0.6.0): the newest entry of this type is the setting. */
  | "heartbeat_changed"
  /** Written once (014 increment B): from here on, figures count every repository served, not one of them. */
  | "counting_widened"
  /** An operator changed a budget whose switch-back was waiting on the wider count: it waits no longer this period. */
  | "counting_hold_released";

export interface CloudEvent {
  id: number;
  at: number;
  type: CloudEventType;
  cause: CloudEventCause;
  /** The signed-in identity, for cause `operator` only. */
  by: string | null;
  detail: Record<string, unknown>;
}

export const CLOUD_EVENTS_PAGE = 50;

/** There is no function that updates or deletes an entry. */
export function appendCloudEvent(
  db: Database,
  event: { at: number; type: CloudEventType; cause: CloudEventCause; by?: string | null; detail?: Record<string, unknown> }
): number {
  const by = event.cause === "operator" ? (event.by ?? null) : null;
  const result = db.run("INSERT INTO cloud_events (at, type, cause, by, detail) VALUES (?, ?, ?, ?, ?)", [
    event.at,
    event.type,
    event.cause,
    by,
    scrubText(JSON.stringify(event.detail ?? {})),
  ]);
  return Number(result.lastInsertRowid);
}

const eventOf = (row: any): CloudEvent => ({ id: row.id, at: row.at, type: row.type, cause: row.cause, by: row.by, detail: JSON.parse(row.detail) });

/** Newest first, fifty at a time; `before` is the id of the oldest entry already shown. */
export function listCloudEvents(db: Database, options: { before?: number; limit?: number } = {}): CloudEvent[] {
  const limit = options.limit ?? CLOUD_EVENTS_PAGE;
  return db
    .query<any, [number, number]>("SELECT * FROM cloud_events WHERE id < ? ORDER BY id DESC LIMIT ?")
    .all(options.before ?? Number.MAX_SAFE_INTEGER, limit)
    .map(eventOf);
}

/**
 * Every entry of the given types, oldest first. There is no index on the type: this reads the whole record, and is
 * for what is read once in the life of the process, never on every tick.
 */
export function cloudEventsOfTypes(db: Database, types: readonly CloudEventType[]): CloudEvent[] {
  return db
    .query<any, string[]>(`SELECT * FROM cloud_events WHERE type IN (${types.map(() => "?").join(", ")}) ORDER BY id`)
    .all(...types)
    .map(eventOf);
}

/** Oldest first, for the export. */
export function listCloudEventsSince(db: Database, since: number): CloudEvent[] {
  return db.query<any, [number]>("SELECT * FROM cloud_events WHERE at >= ? ORDER BY id").all(since).map(eventOf);
}

const CHANGES = "('switch_confirmed','external_change','auto_switch_back','budget_switch_back')";

export interface HeldChange {
  /** When the value took effect: GitHub's own stamp for a value set, else when it was read. */
  effectiveAt: number;
  held: string[] | null;
  heldBefore: string[] | null | undefined;
  heldBeforeSince: number | undefined;
}

/** Every recorded change of the variable's value, oldest first by when it took effect. */
export function heldChanges(db: Database, limit = 500): HeldChange[] {
  return db
    .query<any, [number]>(`SELECT at, detail FROM cloud_events WHERE type IN ${CHANGES} ORDER BY id DESC LIMIT ?`)
    .all(limit)
    .map((row) => {
      const detail = JSON.parse(row.detail);
      return {
        effectiveAt: typeof detail.effectiveAt === "number" ? Math.min(detail.effectiveAt, row.at) : row.at,
        held: detail.held ?? null,
        heldBefore: detail.heldBefore,
        heldBeforeSince: detail.heldBeforeSince,
      };
    })
    .sort((a, b) => a.effectiveAt - b.effectiveAt);
}

/** Whether the variable's value is recorded as having changed after a moment. */
export function changedAfter(db: Database, at: number): boolean {
  return (
    db
      .query(
        `SELECT 1 FROM cloud_events WHERE at > ? AND type IN ${CHANGES} LIMIT 1`
      )
      .get(at) !== null
  );
}
