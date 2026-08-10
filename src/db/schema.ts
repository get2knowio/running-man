import { Database } from "bun:sqlite";
import { join } from "path";

/**
 * Resolved lazily (not at module load) so tests can set `DATABASE_PATH=:memory:`
 * at any point before the first `getDb()` call and have it take effect,
 * regardless of import order. Production behavior (DATA_DIR-based path) is
 * unchanged when the override isn't set.
 */
function resolveDbPath(): string {
  if (process.env.DATABASE_PATH === ":memory:") return ":memory:";
  const dataDir = process.env.DATA_DIR ?? join(import.meta.dir, "../../data");
  return join(dataDir, "running-man.db");
}

let _db: Database | null = null;

export function getDb(): Database {
  if (_db) return _db;
  _db = new Database(resolveDbPath(), { create: true });
  _db.run("PRAGMA journal_mode=WAL");
  _db.run("PRAGMA foreign_keys=ON");
  migrate(_db);
  return _db;
}

/**
 * Clears the cached singleton so the next `getDb()` call opens a fresh
 * database. Intended for tests — call this (with `DATABASE_PATH=:memory:`
 * set) between test files/cases to start from a clean schema.
 */
export function resetDb(): void {
  if (_db) {
    try {
      _db.close();
    } catch {
      // Already closed or unusable — fine to drop the reference either way.
    }
  }
  _db = null;
}

function migrate(db: Database) {
  db.run(`
    CREATE TABLE IF NOT EXISTS pools (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      target_type TEXT NOT NULL CHECK(target_type IN ('org','repo')),
      target TEXT NOT NULL,
      runner_url TEXT NOT NULL,
      runner_name_prefix TEXT NOT NULL DEFAULT 'running-man',
      runner_labels TEXT NOT NULL DEFAULT 'self-hosted',
      runner_group TEXT NOT NULL DEFAULT '',
      runner_image TEXT NOT NULL DEFAULT 'ghcr.io/actions/actions-runner:latest',
      desired_count INTEGER NOT NULL DEFAULT 1 CHECK(desired_count BETWEEN 1 AND 20),
      runner_workdir TEXT NOT NULL,
      disable_update INTEGER NOT NULL DEFAULT 0,

      -- Docker host connection. NULL = local Unix socket.
      -- TCP example: "tcp://build-server.internal:2376"
      docker_host TEXT,
      -- Paths to TLS files on the running-man host (only used when docker_host is set).
      -- Leave all three NULL to connect without TLS (e.g. plain tcp:// on a trusted LAN).
      docker_tls_ca_path TEXT,
      docker_tls_cert_path TEXT,
      docker_tls_key_path TEXT,

      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS github_app (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      app_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      private_key TEXT NOT NULL,
      installation_id INTEGER,
      installation_owner TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
}

export interface PoolRow {
  id: string;
  name: string;
  target_type: "org" | "repo";
  target: string;
  runner_url: string;
  runner_name_prefix: string;
  runner_labels: string;
  runner_group: string;
  runner_image: string;
  desired_count: number;
  runner_workdir: string;
  disable_update: 0 | 1;
  /** NULL = local Unix socket. "tcp://host:port" for remote. */
  docker_host: string | null;
  /** Paths to TLS files on the running-man host. All three must be set together, or all null. */
  docker_tls_ca_path: string | null;
  docker_tls_cert_path: string | null;
  docker_tls_key_path: string | null;
  created_at: string;
  updated_at: string;
}
