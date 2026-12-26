/** Append-only runner timeline and security refusals, with a redaction guard. */
import type { Database } from "bun:sqlite";

export type RunnerEventType =
  | "requested"
  | "verification_passed"
  | "verification_refused"
  | "claimed"
  | "container_started"
  | "online"
  | "busy"
  | "job_matched"
  | "container_exited"
  | "cleanup_container"
  | "cleanup_registration"
  | "stop_requested"
  | "failed"
  | "contact_lost"
  | "contact_restored"
  | "retire_requested"
  | "retire_yielded_to_job"
  | "retired"
  | "declined"
  | "cleanup_requested";

export type SecurityEventKind =
  | "claim_unpaired"
  | "claim_replayed"
  | "claim_expired"
  | "claim_wrong_host"
  | "pair_invalid"
  | "pair_expired"
  | "pair_reused"
  | "worker_bad_token"
  | "repository_untrusted";

export interface RunnerEvent {
  id: number;
  runnerId: string;
  at: number;
  type: RunnerEventType;
  detail: Record<string, unknown>;
}

export interface SecurityEvent {
  id: number;
  at: number;
  kind: SecurityEventKind;
  hostId: string | null;
  runnerId: string | null;
  detail: Record<string, unknown>;
}

const SECRET_KEY = /token|secret|jit|passw|private_?key|authorization|credential|cookie/i;
const SECRET_VALUE = /\bgh[oprsu]_[A-Za-z0-9]+|\bgithub_pat_[A-Za-z0-9_]+|rmpair1\.[A-Za-z0-9_-]+|[A-Za-z0-9+/_=-]{100,}/g;

/** Masks anything that looks like a credential in free text. */
export function scrubText(text: string): string {
  return text.replace(SECRET_VALUE, "[redacted]");
}

function guard(value: unknown): unknown {
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map(guard);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => {
        if (SECRET_KEY.test(key)) throw new Error(`Refusing to record secret-like field "${key}".`);
        return [key, guard(entry)];
      })
    );
  }
  return value;
}

/** Event details as stored: scrubbed, and refusing secret-like field names. */
export const serialize = (detail: Record<string, unknown>) => JSON.stringify(guard(detail));

export function appendRunnerEvent(
  db: Database,
  runnerId: string,
  type: RunnerEventType,
  at: number,
  detail: Record<string, unknown> = {}
): void {
  db.run("INSERT INTO runner_events (runner_id, at, type, detail) VALUES (?, ?, ?, ?)", [runnerId, at, type, serialize(detail)]);
}

export function listRunnerEvents(db: Database, runnerId: string): RunnerEvent[] {
  return db
    .query<{ id: number; runner_id: string; at: number; type: RunnerEventType; detail: string }, [string]>(
      "SELECT * FROM runner_events WHERE runner_id = ? ORDER BY id"
    )
    .all(runnerId)
    .map((row) => ({ id: row.id, runnerId: row.runner_id, at: row.at, type: row.type, detail: JSON.parse(row.detail) }));
}

export function appendSecurityEvent(
  db: Database,
  event: { at: number; kind: SecurityEventKind; hostId?: string | null; runnerId?: string | null; detail?: Record<string, unknown> }
): void {
  db.run("INSERT INTO security_events (at, kind, host_id, runner_id, detail) VALUES (?, ?, ?, ?, ?)", [
    event.at,
    event.kind,
    event.hostId ?? null,
    event.runnerId ?? null,
    serialize(event.detail ?? {}),
  ]);
}

export function listSecurityEvents(db: Database, limit = 100): SecurityEvent[] {
  return db
    .query<{ id: number; at: number; kind: SecurityEventKind; host_id: string | null; runner_id: string | null; detail: string }, [number]>(
      "SELECT * FROM security_events ORDER BY id DESC LIMIT ?"
    )
    .all(limit)
    .reverse()
    .map((row) => ({
      id: row.id,
      at: row.at,
      kind: row.kind,
      hostId: row.host_id,
      runnerId: row.runner_id,
      detail: JSON.parse(row.detail),
    }));
}
