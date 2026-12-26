import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import { dirname, join } from "path";

export function databasePath(dataDir: string): string {
  return join(dataDir, "running-man.db");
}

/** Opens (creating if needed) and migrates a database. `":memory:"` for tests. */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.run("PRAGMA journal_mode=WAL");
  db.run("PRAGMA foreign_keys=ON");
  migrate(db);
  return db;
}

// Append only: migration N takes a database from user_version N-1 to N.
const MIGRATIONS: ReadonlyArray<readonly string[]> = [
  // 1: the tables of earlier releases, which never set user_version.
  [
    `CREATE TABLE IF NOT EXISTS pools (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS github_app (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      app_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      private_key TEXT NOT NULL,
      installation_id INTEGER,
      installation_owner TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
  ],
  // 2: pools are retired; one repository, one paired host, one-job runners.
  [
    `DROP TABLE IF EXISTS pools`,
    `CREATE TABLE settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      repo_id INTEGER,
      repo_full_name TEXT,
      repo_selected_at INTEGER,
      repo_selected_by TEXT,
      deployment_label TEXT NOT NULL DEFAULT 'running-man-mac',
      runner_image TEXT NOT NULL DEFAULT 'ghcr.io/actions/actions-runner:latest'
    )`,
    `INSERT INTO settings (id) VALUES (1)`,
    `CREATE TABLE hosts (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      hardware_id_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      chip TEXT NOT NULL,
      os_version TEXT NOT NULL,
      hw_arch TEXT NOT NULL,
      worker_version TEXT NOT NULL,
      token_hash TEXT,
      paired_at INTEGER NOT NULL,
      paired_by TEXT NOT NULL,
      revoked_at INTEGER,
      last_seen_at INTEGER
    )`,
    `CREATE UNIQUE INDEX hosts_one_active ON hosts ((revoked_at IS NULL)) WHERE revoked_at IS NULL`,
    `CREATE TABLE pairing_codes (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      host_id TEXT
    )`,
    `CREATE TABLE runners (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      host_id TEXT NOT NULL REFERENCES hosts(id),
      repo_id INTEGER NOT NULL,
      repo_full_name TEXT NOT NULL,
      labels TEXT NOT NULL,
      runner_os TEXT NOT NULL,
      runner_arch TEXT NOT NULL,
      execution_method TEXT NOT NULL,
      image_ref TEXT NOT NULL,
      image_id TEXT,
      image_digest TEXT,
      state TEXT NOT NULL CHECK (state IN ('requested','verifying','starting','waiting','busy','finished','failed')),
      state_reason TEXT,
      contact_lost INTEGER NOT NULL DEFAULT 0,
      launch_id TEXT NOT NULL,
      launch_issued_at INTEGER NOT NULL,
      launch_expires_at INTEGER NOT NULL,
      launch_claimed_at INTEGER,
      verification TEXT,
      github_runner_id INTEGER,
      job_run_id INTEGER,
      job_id INTEGER,
      job_url TEXT,
      job_conclusion TEXT,
      stop_requested_at INTEGER,
      stop_requested_by TEXT,
      container_removed INTEGER,
      registration_retired INTEGER,
      created_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER
    )`,
    `CREATE UNIQUE INDEX runners_one_active ON runners ((state NOT IN ('finished','failed')))
      WHERE state NOT IN ('finished','failed')`,
    `CREATE TABLE runner_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      runner_id TEXT NOT NULL REFERENCES runners(id),
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
    `CREATE INDEX runner_events_by_runner ON runner_events (runner_id, id)`,
    `CREATE TABLE security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      kind TEXT NOT NULL,
      host_id TEXT,
      runner_id TEXT,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
  ],
  // 3: several runners at once, and the capacity the operator asks for.
  [
    `DROP INDEX runners_one_active`,
    `CREATE INDEX runners_by_host_active ON runners (host_id) WHERE state NOT IN ('finished','failed')`,
    `ALTER TABLE runners ADD COLUMN start_cause TEXT NOT NULL DEFAULT 'operator'`,
    `ALTER TABLE runners ADD COLUMN state_changed_at INTEGER`,
    `ALTER TABLE runners ADD COLUMN retire_requested_at INTEGER`,
    `ALTER TABLE runners ADD COLUMN retire_reason TEXT`,
    `ALTER TABLE runners ADD COLUMN cleanup_requested_at INTEGER`,
    `ALTER TABLE runners ADD COLUMN process_exit_code INTEGER`,
    `UPDATE runners SET state_changed_at = updated_at`,
    `ALTER TABLE hosts ADD COLUMN max_runners INTEGER`,
    `ALTER TABLE hosts ADD COLUMN max_runners_reported_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN engine TEXT`,
    `ALTER TABLE hosts ADD COLUMN engine_reported_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN inventory TEXT`,
    `ALTER TABLE hosts ADD COLUMN inventory_reported_at INTEGER`,
    `CREATE TABLE capacity (
      host_id TEXT PRIMARY KEY REFERENCES hosts(id),
      enabled INTEGER NOT NULL DEFAULT 0,
      target INTEGER NOT NULL DEFAULT 1 CHECK (target BETWEEN 1 AND 8),
      ever_enabled INTEGER NOT NULL DEFAULT 0,
      drain_requested_at INTEGER,
      drained_confirmed_at INTEGER,
      launch_failures INTEGER NOT NULL DEFAULT 0,
      next_launch_at INTEGER,
      last_failure_reason TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE capacity_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      host_id TEXT NOT NULL REFERENCES hosts(id),
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      by TEXT,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
    `CREATE INDEX capacity_events_by_host ON capacity_events (host_id, id)`,
    // Not enabled: an upgrade starts nothing.
    `INSERT INTO capacity (host_id) SELECT id FROM hosts WHERE revoked_at IS NULL`,
  ],
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** `upTo` is for tests of the upgrade path. */
export function migrate(db: Database, upTo = MIGRATIONS.length): void {
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
  for (let version = current; version < upTo; version++) {
    db.transaction(() => {
      for (const statement of MIGRATIONS[version]!) db.run(statement);
      db.run(`PRAGMA user_version = ${version + 1}`);
    })();
  }
}
