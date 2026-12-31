import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import { dirname, join } from "path";

export function databasePath(dataDir: string): string {
  return join(dataDir, "running-man.db");
}

/**
 * The database was written by a release newer than this one. An older server does not know what the newer one
 * moved or renamed (migration 9 moved the GitHub App out of the table 0.6.x reads), so it must not guess:
 * it refuses to start, and changes nothing.
 */
export class DatabaseNewerError extends Error {
  constructor(
    readonly databaseVersion: number,
    readonly serverVersion: number
  ) {
    super(
      `This database is at schema version ${databaseVersion}, written by a newer Running Man; this server knows schema version ${serverVersion} and will not open it. ` +
        "Run the newer server, or restore the copy of DATA_DIR taken before the upgrade. Nothing in the database was changed."
    );
    this.name = "DatabaseNewerError";
  }
}

const versionOf = (db: Database): number => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

/**
 * Opens (creating if needed) and migrates a database. `":memory:"` for tests.
 * Throws `DatabaseNewerError`, having written nothing, when the database is newer than this server.
 */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  // Read before anything is set or written: a database of a newer release is left exactly as it was found.
  const found = versionOf(db);
  if (found > SCHEMA_VERSION) {
    db.close();
    throw new DatabaseNewerError(found, SCHEMA_VERSION);
  }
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
  // 4: reconciliation after interruptions, interrupted jobs, holds and revocation.
  [
    `ALTER TABLE hosts ADD COLUMN reconcile_state TEXT NOT NULL DEFAULT 'required'`,
    `ALTER TABLE hosts ADD COLUMN reconcile_session TEXT`,
    `ALTER TABLE hosts ADD COLUMN reconciled_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN contact_lost_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN last_check TEXT`,
    `ALTER TABLE hosts ADD COLUMN last_check_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN check_requested_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN host_facts TEXT`,
    `ALTER TABLE hosts ADD COLUMN host_facts_at INTEGER`,
    `ALTER TABLE hosts ADD COLUMN revoke_reason TEXT`,
    `ALTER TABLE hosts ADD COLUMN revoked_token_hash TEXT`,
    `ALTER TABLE runners ADD COLUMN job_interrupted_at INTEGER`,
    `ALTER TABLE runners ADD COLUMN interruption_cause TEXT`,
    `ALTER TABLE runners ADD COLUMN job_may_be_interrupted INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE runners ADD COLUMN adopted_at INTEGER`,
    `ALTER TABLE runners ADD COLUMN last_confirmed_at INTEGER`,
    `ALTER TABLE capacity ADD COLUMN hold_kind TEXT`,
    `ALTER TABLE capacity ADD COLUMN hold_code TEXT`,
    `ALTER TABLE capacity ADD COLUMN hold_detail TEXT`,
    `ALTER TABLE capacity ADD COLUMN hold_since INTEGER`,
    `ALTER TABLE capacity ADD COLUMN hold_image_id TEXT`,
    `ALTER TABLE capacity ADD COLUMN last_failure_code TEXT`,
    `ALTER TABLE capacity ADD COLUMN same_code_failures INTEGER NOT NULL DEFAULT 0`,
    // The kind of the hold just cleared, while its one retry is out.
    `ALTER TABLE capacity ADD COLUMN retry_of TEXT`,
    `CREATE TABLE host_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      host_id TEXT NOT NULL REFERENCES hosts(id),
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
    `CREATE INDEX host_events_by_host ON host_events (host_id, id)`,
    `CREATE TABLE reconciliations (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES hosts(id),
      session_id TEXT NOT NULL,
      cause TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      completed_at INTEGER,
      state TEXT NOT NULL CHECK (state IN ('in_progress','waiting_for_github','complete','superseded')),
      github_listed INTEGER NOT NULL,
      inventory_ok INTEGER NOT NULL,
      decisions TEXT NOT NULL DEFAULT '[]',
      unrecognised TEXT NOT NULL DEFAULT '{"containers":[],"registrations":[]}'
    )`,
    `CREATE INDEX reconciliations_by_host ON reconciliations (host_id, started_at)`,
    // Nothing starts after the upgrade until an updated worker has said what it has.
    `UPDATE hosts SET reconcile_state = 'required' WHERE revoked_at IS NULL`,
  ],
  // 5: whether runners on the host can reach each other, as measured. Information only.
  [`ALTER TABLE hosts ADD COLUMN isolation TEXT`, `ALTER TABLE hosts ADD COLUMN isolation_at INTEGER`],
  // 6: the cloud switch, spend against a budget, observed jobs, and accepted installations. Additive; contacts nothing.
  [
    `ALTER TABLE github_app ADD COLUMN created_public INTEGER`,
    `ALTER TABLE github_app ADD COLUMN created_owner TEXT`,
    `CREATE TABLE github_installations (
      id INTEGER PRIMARY KEY,
      account_login TEXT NOT NULL,
      account_type TEXT CHECK (account_type IS NULL OR account_type IN ('User','Organization')),
      accepted_at INTEGER NOT NULL,
      accepted_by TEXT NOT NULL,
      gone_at INTEGER
    )`,
    `CREATE TABLE cloud_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      variable_name TEXT NOT NULL DEFAULT 'RUNNING_MAN_RUNS_ON',
      reading_at INTEGER,
      reading_ok INTEGER NOT NULL DEFAULT 0,
      reading_access TEXT NOT NULL DEFAULT 'unknown' CHECK (reading_access IN ('unknown','none','read','write')),
      reading_error TEXT,
      good_at INTEGER,
      good_present INTEGER,
      good_value TEXT,
      good_truncated INTEGER NOT NULL DEFAULT 0,
      good_github_updated_at INTEGER,
      state_key TEXT,
      state_since INTEGER,
      changed_outside INTEGER NOT NULL DEFAULT 0,
      pending TEXT,
      switch_back_at INTEGER,
      switch_back_set_by TEXT,
      switch_back_set_at INTEGER,
      switch_back_overdue_since INTEGER,
      switch_back_next_try_at INTEGER,
      budget_total_micros INTEGER CHECK (budget_total_micros IS NULL OR budget_total_micros >= 0),
      thresholds TEXT NOT NULL DEFAULT '[50,80,100]',
      budget_action TEXT NOT NULL DEFAULT 'warn' CHECK (budget_action IN ('warn','switch_back')),
      comparison_destination_id TEXT,
      github_usage_via TEXT NOT NULL DEFAULT 'none' CHECK (github_usage_via IN ('none','installation','token')),
      github_token_enc TEXT,
      github_token_scopes TEXT,
      github_token_saved_by TEXT,
      github_token_saved_at INTEGER,
      github_excluded_skus TEXT NOT NULL DEFAULT '[]',
      observer_complete_since INTEGER,
      observer_behind_since INTEGER,
      observer_swept_to INTEGER,
      updated_at INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL DEFAULT ''
    )`,
    `INSERT INTO cloud_settings (id) VALUES (1)`,
    `CREATE TABLE cloud_destinations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('github_hosted','provider')),
      labels TEXT NOT NULL,
      declared_arch TEXT NOT NULL CHECK (declared_arch IN ('arm64','x64','unstated')),
      rate_micros_per_minute INTEGER CHECK (rate_micros_per_minute IS NULL OR rate_micros_per_minute BETWEEN 0 AND 100000000),
      budget_micros INTEGER CHECK (budget_micros IS NULL OR budget_micros >= 0),
      included_kind TEXT NOT NULL DEFAULT 'none' CHECK (included_kind IN ('none','minutes','amount')),
      included_value INTEGER,
      usage_source TEXT NOT NULL CHECK (usage_source IN ('github_billing','none','manual','http_json')),
      usage_url TEXT,
      usage_credential_enc TEXT,
      usage_credential_saved_by TEXT,
      usage_credential_saved_at INTEGER,
      created_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL,
      removed_at INTEGER
    )`,
    `CREATE TABLE cloud_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      cause TEXT NOT NULL CHECK (cause IN ('operator','timer','budget','outside','system')),
      by TEXT,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
    `CREATE TABLE usage_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      destination_id TEXT NOT NULL REFERENCES cloud_destinations(id),
      period TEXT NOT NULL CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      read_at INTEGER NOT NULL,
      applies_at INTEGER NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('github_billing','manual','http_json')),
      basis TEXT NOT NULL CHECK (basis IN ('reported','entered')),
      ok INTEGER NOT NULL,
      failure TEXT,
      minutes INTEGER,
      value_micros INTEGER,
      billed_micros INTEGER,
      covered_micros INTEGER,
      by_category TEXT,
      by_repository TEXT,
      by_workflow TEXT,
      entered_by TEXT,
      CHECK ((basis = 'entered') = (source = 'manual'))
    )`,
    `CREATE INDEX usage_readings_by_destination ON usage_readings (destination_id, period, id)`,
    `CREATE TABLE budget_marks (
      period TEXT NOT NULL,
      budget TEXT NOT NULL,
      mark TEXT NOT NULL CHECK (mark GLOB 't[0-9]*' OR mark IN ('action','override')),
      at INTEGER NOT NULL,
      figure_micros INTEGER NOT NULL,
      basis TEXT NOT NULL CHECK (basis IN ('reported','entered','estimate')),
      PRIMARY KEY (period, budget, mark)
    )`,
    `CREATE TABLE job_observations (
      job_id INTEGER PRIMARY KEY,
      run_id INTEGER NOT NULL,
      run_attempt INTEGER NOT NULL,
      repo_id INTEGER NOT NULL,
      workflow_name TEXT,
      html_url TEXT,
      labels TEXT NOT NULL,
      asked_for TEXT NOT NULL,
      routed INTEGER,
      status TEXT NOT NULL CHECK (status IN ('queued','in_progress','completed')),
      conclusion TEXT,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      completed_at INTEGER,
      runner_id INTEGER,
      runner_name TEXT,
      runner_group_name TEXT,
      own_runner TEXT,
      minutes INTEGER,
      period TEXT,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    )`,
    `CREATE INDEX job_observations_by_status ON job_observations (status)`,
    `CREATE INDEX job_observations_by_asked ON job_observations (period, asked_for)`,
    `CREATE INDEX job_observations_by_own ON job_observations (period, own_runner)`,
    // The installation already in use is the operator's by definition. Its account kind is read from GitHub later.
    `INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by)
       SELECT installation_id, COALESCE(installation_owner, ''), NULL, CAST(strftime('%s','now') AS INTEGER) * 1000, 'upgrade'
       FROM github_app WHERE installation_id IS NOT NULL`,
  ],
  // 7: a pool of hosts, each with the offerings it measured (008, increment A). Starts nothing; contacts nothing.
  [
    `DROP INDEX hosts_one_active`,
    `ALTER TABLE hosts ADD COLUMN name TEXT`,
    `ALTER TABLE hosts ADD COLUMN deployment_label TEXT`,
    `ALTER TABLE hosts ADD COLUMN kind TEXT NOT NULL DEFAULT 'paired' CHECK (kind IN ('paired','built_in'))`,
    `ALTER TABLE hosts ADD COLUMN os TEXT CHECK (os IS NULL OR os IN ('darwin','linux'))`,
    `ALTER TABLE hosts ADD COLUMN offerings_reported_at INTEGER`,
    // Labels a host's runners carry besides its own, which several hosts may share. None after an upgrade.
    `ALTER TABLE hosts ADD COLUMN extra_labels TEXT NOT NULL DEFAULT '[]'`,
    // The one host keeps the name it reported and the label the installation had.
    `UPDATE hosts SET name = display_name, deployment_label = (SELECT deployment_label FROM settings WHERE id = 1)`,
    `CREATE UNIQUE INDEX hosts_name_active ON hosts (name COLLATE NOCASE) WHERE revoked_at IS NULL`,
    `CREATE UNIQUE INDEX hosts_label_active ON hosts (deployment_label COLLATE NOCASE) WHERE revoked_at IS NULL`,
    `CREATE UNIQUE INDEX hosts_hardware_active ON hosts (hardware_id_hash) WHERE revoked_at IS NULL`,
    `CREATE UNIQUE INDEX hosts_one_built_in ON hosts (kind) WHERE revoked_at IS NULL AND kind = 'built_in'`,
    `CREATE TABLE host_offerings (
      host_id TEXT NOT NULL REFERENCES hosts(id),
      offering TEXT NOT NULL,
      runner_os TEXT NOT NULL,
      runner_arch TEXT NOT NULL,
      execution_method TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('reported','implied')),
      first_reported_at INTEGER NOT NULL,
      last_reported_at INTEGER NOT NULL,
      withdrawn_at INTEGER,
      offering_max INTEGER CHECK (offering_max IS NULL OR offering_max BETWEEN 0 AND 8),
      offering_max_reported_at INTEGER,
      measured TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (host_id, offering)
    )`,
    // A worker older than this release reports no offerings: it has the one it could always verify.
    `INSERT INTO host_offerings (host_id, offering, runner_os, runner_arch, execution_method, source, first_reported_at, last_reported_at)
       SELECT id, 'linux/arm64/docker-container', 'linux', 'arm64', 'docker-container', 'implied', paired_at, paired_at
       FROM hosts WHERE revoked_at IS NULL`,
    `CREATE TABLE capacity_v7 (
      host_id TEXT NOT NULL REFERENCES hosts(id),
      offering TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      target INTEGER NOT NULL DEFAULT 1 CHECK (target BETWEEN 1 AND 8),
      ever_enabled INTEGER NOT NULL DEFAULT 0,
      drain_requested_at INTEGER,
      drained_confirmed_at INTEGER,
      launch_failures INTEGER NOT NULL DEFAULT 0,
      next_launch_at INTEGER,
      last_failure_reason TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT NOT NULL DEFAULT '',
      hold_kind TEXT,
      hold_code TEXT,
      hold_detail TEXT,
      hold_since INTEGER,
      hold_image_id TEXT,
      last_failure_code TEXT,
      same_code_failures INTEGER NOT NULL DEFAULT 0,
      retry_of TEXT,
      PRIMARY KEY (host_id, offering)
    )`,
    `INSERT INTO capacity_v7 (host_id, offering, enabled, target, ever_enabled, drain_requested_at, drained_confirmed_at,
        launch_failures, next_launch_at, last_failure_reason, updated_at, updated_by, hold_kind, hold_code, hold_detail,
        hold_since, hold_image_id, last_failure_code, same_code_failures, retry_of)
       SELECT host_id, 'linux/arm64/docker-container', enabled, target, ever_enabled, drain_requested_at, drained_confirmed_at,
        launch_failures, next_launch_at, last_failure_reason, updated_at, updated_by, hold_kind, hold_code, hold_detail,
        hold_since, hold_image_id, last_failure_code, same_code_failures, retry_of
       FROM capacity`,
    `DROP TABLE capacity`,
    `ALTER TABLE capacity_v7 RENAME TO capacity`,
    `ALTER TABLE runners ADD COLUMN offering TEXT NOT NULL DEFAULT 'linux/arm64/docker-container'`,
    `ALTER TABLE capacity_events ADD COLUMN offering TEXT`,
    `ALTER TABLE pairing_codes ADD COLUMN name TEXT`,
    `ALTER TABLE pairing_codes ADD COLUMN deployment_label TEXT`,
    `ALTER TABLE job_observations ADD COLUMN own_host_id TEXT`,
    `UPDATE job_observations SET own_host_id = (SELECT host_id FROM runners WHERE runners.id = job_observations.own_runner)
       WHERE own_runner IS NOT NULL`,
  ],
  // 8 (0.6.1): the extra labels chosen in the pairing dialog, kept with the code until the host pairs.
  // One column with a default and nothing else: a 0.6.0 server that opens this database ignores it.
  [`ALTER TABLE pairing_codes ADD COLUMN extra_labels TEXT NOT NULL DEFAULT '[]'`],
  // 9 (0.7.0): several GitHub Apps, served repositories and the targets runners are registered for (010).
  // Contacts nothing, starts nothing, stops nothing; no row of hosts, offerings, capacity or pairing is touched.
  [
    `CREATE TABLE github_apps (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      private_key TEXT NOT NULL,
      created_public INTEGER,
      created_owner TEXT,
      owner_login TEXT,
      owner_type TEXT CHECK (owner_type IS NULL OR owner_type IN ('User','Organization')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      removed_at INTEGER,
      removed_by TEXT
    )`,
    `CREATE UNIQUE INDEX github_apps_app_id_live ON github_apps (app_id) WHERE removed_at IS NULL`,
    // The sealed key is moved as stored; it is not opened.
    `INSERT INTO github_apps (id, app_id, slug, private_key, created_public, created_owner, created_at, updated_at, created_by)
       SELECT 'app_1', app_id, slug, private_key, created_public, created_owner, created_at, updated_at, 'upgrade' FROM github_app WHERE id = 1`,
    `ALTER TABLE github_installations ADD COLUMN app_ref TEXT`,
    `UPDATE github_installations SET app_ref = 'app_1'`,
    `ALTER TABLE settings ADD COLUMN instance_id TEXT`,
    `UPDATE settings SET instance_id = lower(hex(randomblob(4)))`,
    // The installation through which the primary repository is reached: the one that was in use.
    `ALTER TABLE settings ADD COLUMN primary_installation_id INTEGER`,
    `UPDATE settings SET primary_installation_id = (SELECT installation_id FROM github_app WHERE id = 1)`,
    `CREATE TABLE targets (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('organization','repository')),
      app_ref TEXT NOT NULL,
      installation_id INTEGER NOT NULL,
      account_login TEXT NOT NULL,
      account_type TEXT CHECK (account_type IS NULL OR account_type IN ('User','Organization')),
      runner_group_id INTEGER,
      runner_group_name TEXT,
      group_written TEXT,
      min_idle INTEGER NOT NULL DEFAULT 1 CHECK (min_idle BETWEEN 0 AND 8),
      max_runners INTEGER CHECK (max_runners IS NULL OR max_runners BETWEEN 1 AND 8),
      position INTEGER NOT NULL,
      fallback_reason TEXT,
      paused_at INTEGER,
      paused_by TEXT,
      hold_code TEXT,
      hold_detail TEXT,
      hold_since INTEGER,
      unreachable_since INTEGER,
      unreachable_reason TEXT,
      answered_at INTEGER,
      launch_failures INTEGER NOT NULL DEFAULT 0,
      next_launch_at INTEGER,
      last_failure_code TEXT,
      created_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      remove_requested_at INTEGER,
      removed_at INTEGER
    )`,
    `CREATE UNIQUE INDEX targets_one_org_per_account ON targets (account_login COLLATE NOCASE) WHERE kind = 'organization' AND removed_at IS NULL`,
    `CREATE TABLE target_repositories (
      target_id TEXT NOT NULL REFERENCES targets(id),
      repo_id INTEGER NOT NULL,
      repo_full_name TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      added_by TEXT NOT NULL,
      removed_at INTEGER,
      removed_by TEXT,
      removed_reason TEXT,
      observer_complete_since INTEGER,
      observer_behind_since INTEGER,
      observer_swept_to INTEGER,
      PRIMARY KEY (target_id, repo_id, added_at)
    )`,
    `CREATE UNIQUE INDEX target_repositories_live ON target_repositories (repo_id) WHERE removed_at IS NULL`,
    `CREATE TABLE target_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      by TEXT,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
    `CREATE INDEX target_events_by_target ON target_events (target_id, id)`,
    // The connected repository becomes one served repository with a repository-level target.
    `INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, position, created_at, created_by)
       SELECT 'tgt_1', 'repository', 'app_1', a.installation_id, COALESCE(NULLIF(a.installation_owner, ''), substr(s.repo_full_name, 1, instr(s.repo_full_name, '/') - 1)),
              i.account_type, 1, 1, CAST(strftime('%s','now') AS INTEGER) * 1000, 'upgrade'
       FROM github_app a JOIN settings s ON s.id = 1 LEFT JOIN github_installations i ON i.id = a.installation_id
       WHERE a.id = 1 AND a.installation_id IS NOT NULL AND s.repo_id IS NOT NULL AND s.repo_full_name IS NOT NULL`,
    `INSERT INTO target_repositories (target_id, repo_id, repo_full_name, added_at, added_by, observer_complete_since, observer_behind_since, observer_swept_to)
       SELECT t.id, s.repo_id, s.repo_full_name, t.created_at, 'upgrade', c.observer_complete_since, c.observer_behind_since, c.observer_swept_to
       FROM targets t JOIN settings s ON s.id = 1 JOIN cloud_settings c ON c.id = 1 WHERE t.id = 'tgt_1'`,
    `ALTER TABLE runners ADD COLUMN target_id TEXT`,
    `ALTER TABLE runners ADD COLUMN job_repo_id INTEGER`,
    `ALTER TABLE runners ADD COLUMN job_repo_full_name TEXT`,
    `UPDATE runners SET target_id = 'tgt_1'
       WHERE EXISTS (SELECT 1 FROM targets WHERE id = 'tgt_1') AND repo_id = (SELECT repo_id FROM settings WHERE id = 1)`,
    `CREATE INDEX runners_by_target_active ON runners (target_id) WHERE state NOT IN ('finished','failed')`,
    // The key exists once: the old row goes. The table stays, unused, for a server that is rolled back to find no App.
    `DELETE FROM github_app`,
  ],
  // 10: what the hosts are doing over time (012). New tables only: nothing an earlier release reads is changed.
  [
    // One point of one host at one resolution. Runner counts come from the server's own records at each tick;
    // CPU, memory and disk from the host's worker. A count of zero samples means "not measured", never zero.
    `CREATE TABLE activity_points (
      host_id TEXT NOT NULL,
      tier INTEGER NOT NULL CHECK (tier IN (0, 1, 2)),
      at INTEGER NOT NULL,
      ticks INTEGER NOT NULL DEFAULT 0,
      contact INTEGER NOT NULL DEFAULT 0,
      slots_sum INTEGER NOT NULL DEFAULT 0,
      busy_sum INTEGER NOT NULL DEFAULT 0,
      busy_max INTEGER NOT NULL DEFAULT 0,
      idle_sum INTEGER NOT NULL DEFAULT 0,
      starting_sum INTEGER NOT NULL DEFAULT 0,
      cpu_n INTEGER NOT NULL DEFAULT 0,
      cpu_sum REAL NOT NULL DEFAULT 0,
      cpu_max REAL NOT NULL DEFAULT 0,
      mem_n INTEGER NOT NULL DEFAULT 0,
      mem_sum REAL NOT NULL DEFAULT 0,
      mem_max REAL NOT NULL DEFAULT 0,
      disk_n INTEGER NOT NULL DEFAULT 0,
      disk_sum REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (host_id, tier, at)
    ) WITHOUT ROWID`,
    `CREATE INDEX activity_points_by_age ON activity_points (tier, at)`,
    // The fleet as a whole: jobs waiting for a runner of ours, where the server knew.
    `CREATE TABLE activity_fleet (
      tier INTEGER NOT NULL CHECK (tier IN (0, 1, 2)),
      at INTEGER NOT NULL,
      ticks INTEGER NOT NULL DEFAULT 0,
      waiting_n INTEGER NOT NULL DEFAULT 0,
      waiting_sum INTEGER NOT NULL DEFAULT 0,
      busy_max INTEGER NOT NULL DEFAULT 0,
      waiting_max INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tier, at)
    ) WITHOUT ROWID`,
    // What a host last said of the machine itself. No row: its worker has never reported.
    `CREATE TABLE host_activity (
      host_id TEXT PRIMARY KEY,
      reported_at INTEGER NOT NULL,
      last_sample_at INTEGER,
      cores INTEGER,
      mem_total_bytes INTEGER,
      disk_total_bytes INTEGER,
      engine_cpus INTEGER,
      engine_memory_bytes INTEGER,
      cpu_source TEXT,
      memory_source TEXT,
      disk_source TEXT
    )`,
  ],
  // 11: updates of a host's worker asked for in the dashboard (009 increment B). Additive: no row is changed, and no
  // host is held, started or stopped by it.
  [
    // What the worker last said of how it is installed. Null: it never said (a worker older than 0.8.0).
    `ALTER TABLE hosts ADD COLUMN install TEXT`,
    `ALTER TABLE hosts ADD COLUMN install_at INTEGER`,
    `CREATE TABLE update_runs (
      id TEXT PRIMARY KEY,
      target_version TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running','done','stopped','cancelled')),
      stopped_host_id TEXT,
      requested_by TEXT NOT NULL,
      requested_at INTEGER NOT NULL,
      finished_at INTEGER
    )`,
    `CREATE UNIQUE INDEX update_runs_one_running ON update_runs (state) WHERE state = 'running'`,
    // One row per update asked of one host: who asked, for which version, and how it ended. Never deleted.
    `CREATE TABLE host_updates (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES hosts(id),
      run_id TEXT REFERENCES update_runs(id),
      position INTEGER,
      from_version TEXT NOT NULL,
      target_version TEXT NOT NULL,
      sha256 TEXT,
      asset TEXT,
      downgrade INTEGER NOT NULL DEFAULT 0,
      hold INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK (state IN ('queued','requested','preparing','waiting','applying','not_returned','done','failed','rolled_back','cancelled','skipped')),
      phase TEXT,
      cancel_requested_at INTEGER,
      code TEXT,
      detail TEXT,
      requested_by TEXT NOT NULL,
      requested_at INTEGER NOT NULL,
      state_at INTEGER NOT NULL,
      finished_at INTEGER,
      dismissed_at INTEGER,
      -- Who started it: an operator in the dashboard, or the host's own update --drain (issue #119).
      origin TEXT NOT NULL DEFAULT 'dashboard' CHECK (origin IN ('dashboard','host')),
      -- The drain for the update, kept here and never in the capacity table: when it began, when the host was seen to have what
      -- it had before (or to want nothing), and who said to go on without waiting for that.
      drain_at INTEGER,
      restored_at INTEGER,
      released_by TEXT,
      -- The worker process (its session) that was last told to prepare: one that started again since has lost what it
      -- staged and is told again. And how often the host was told again because it answered that nothing was prepared.
      session TEXT,
      prepare_again INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX host_updates_by_host ON host_updates (host_id, requested_at)`,
    `CREATE UNIQUE INDEX host_updates_one_in_flight ON host_updates (host_id)
       WHERE state IN ('requested','preparing','waiting','applying','not_returned')`,
    // Never two hosts drained for an update at once: one row at a time holds the turn, from the drain until it is restored.
    `CREATE UNIQUE INDEX host_updates_one_draining ON host_updates ((1)) WHERE drain_at IS NOT NULL AND restored_at IS NULL`,
  ],
  // 12: runner scale sets (011, slice B1). New tables and new columns with defaults only: no existing row is rewritten,
  // every target is served as before (`mode = 'registration'`) and no runner belongs to a scale set.
  [
    `ALTER TABLE targets ADD COLUMN mode TEXT NOT NULL DEFAULT 'registration' CHECK (mode IN ('registration','beside','scale_set'))`,
    `ALTER TABLE targets ADD COLUMN mode_changed_at INTEGER`,
    `ALTER TABLE targets ADD COLUMN mode_changed_by TEXT`,
    // An account's optional maximum and pause, for when several accounts share slots (slice B2). Unused until then.
    `ALTER TABLE github_installations ADD COLUMN max_runners INTEGER CHECK (max_runners IS NULL OR max_runners BETWEEN 1 AND 64)`,
    `ALTER TABLE github_installations ADD COLUMN paused_at INTEGER`,
    `ALTER TABLE github_installations ADD COLUMN paused_by TEXT`,
    // One per place and kind. Never a token, a queue address or a one-job configuration: `session_id` is an identifier.
    `CREATE TABLE scale_sets (
      id TEXT PRIMARY KEY,
      target_id TEXT NOT NULL REFERENCES targets(id),
      repo_id INTEGER,
      offering TEXT NOT NULL,
      name TEXT NOT NULL,
      github_id INTEGER,
      runner_group_id INTEGER NOT NULL,
      written TEXT NOT NULL,
      session_id TEXT,
      session_since INTEGER,
      session_lost_at INTEGER,
      statistics TEXT,
      statistics_at INTEGER,
      last_message_at INTEGER,
      last_heard_at INTEGER,
      capacity_reported INTEGER,
      capacity_reported_at INTEGER,
      offered_since INTEGER,
      last_offered_at INTEGER,
      last_started_at INTEGER,
      owed_since INTEGER,
      hold_code TEXT,
      hold_detail TEXT,
      hold_since INTEGER,
      last_error_code TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      created_at INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      remove_requested_at INTEGER,
      removed_at INTEGER
    )`,
    `CREATE UNIQUE INDEX scale_sets_one_per_kind ON scale_sets (target_id, offering) WHERE removed_at IS NULL`,
    `CREATE UNIQUE INDEX scale_sets_one_per_name ON scale_sets (target_id, name) WHERE removed_at IS NULL`,
    // One per job GitHub gave to a scale set, by the job id its first messages carried: not the REST job id, and not
    // the job's identity either (see scale_set_job_ids). `current_job_id` is the id of its latest assignment.
    `CREATE TABLE scale_set_jobs (
      scale_set_id TEXT NOT NULL REFERENCES scale_sets(id),
      message_job_id TEXT NOT NULL,
      request_id TEXT,
      arrived TEXT NOT NULL CHECK (arrived IN ('assigned','announced')),
      state TEXT NOT NULL CHECK (state IN ('announced','assigned','running','completed','taken_back','gone','outside')),
      repo_id INTEGER,
      repo_full_name TEXT,
      run_id TEXT,
      workflow_ref TEXT,
      display_name TEXT,
      event_name TEXT,
      queued_at INTEGER,
      assigned_at INTEGER,
      runner_assigned_at INTEGER,
      finished_at INTEGER,
      result TEXT,
      take_backs INTEGER NOT NULL DEFAULT 0,
      current_job_id TEXT,
      assignment_seen_at INTEGER,
      no_runner_noticed_at INTEGER,
      runner_id TEXT,
      github_runner_id INTEGER,
      github_runner_name TEXT,
      rest_job_id INTEGER,
      rest_job_url TEXT,
      minutes INTEGER,
      period TEXT,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      PRIMARY KEY (scale_set_id, message_job_id)
    ) WITHOUT ROWID`,
    `CREATE INDEX scale_set_jobs_by_state ON scale_set_jobs (scale_set_id, state)`,
    // GitHub gives a job a new id in its messages each time it assigns it again (reported 2026-12-30). Every id a job
    // has ever been told under, and the row it belongs to: the row keeps the first.
    `CREATE TABLE scale_set_job_ids (
      scale_set_id TEXT NOT NULL,
      alias TEXT NOT NULL,
      message_job_id TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scale_set_id, alias)
    ) WITHOUT ROWID`,
    `CREATE INDEX scale_set_jobs_by_period ON scale_set_jobs (period, repo_id)`,
    `CREATE INDEX scale_set_jobs_by_rest_job ON scale_set_jobs (rest_job_id) WHERE rest_job_id IS NOT NULL`,
    `CREATE TABLE scale_set_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scale_set_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      by TEXT,
      detail TEXT NOT NULL DEFAULT '{}'
    )`,
    `CREATE INDEX scale_set_events_by_set ON scale_set_events (scale_set_id, id)`,
    // The mark by which the allocation of standing runners, the REST removal of a registration and demand skip a row.
    `ALTER TABLE runners ADD COLUMN scale_set_id TEXT`,
    `ALTER TABLE runners ADD COLUMN job_workflow TEXT`,
    `ALTER TABLE runners ADD COLUMN job_name TEXT`,
    `CREATE INDEX runners_by_scale_set_active ON runners (scale_set_id) WHERE scale_set_id IS NOT NULL AND state NOT IN ('finished','failed')`,
  ],
];


export const SCHEMA_VERSION = MIGRATIONS.length;

/** `upTo` is for tests of the upgrade path. */
export function migrate(db: Database, upTo = MIGRATIONS.length): void {
  const current = versionOf(db);
  if (current > MIGRATIONS.length) throw new DatabaseNewerError(current, MIGRATIONS.length);
  for (let version = current; version < upTo; version++) {
    db.transaction(() => {
      for (const statement of MIGRATIONS[version]!) db.run(statement);
      db.run(`PRAGMA user_version = ${version + 1}`);
    })();
  }
}
