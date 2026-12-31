import { isReservedLabel, LINUX_ARM64 } from "../../shared/offerings";
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { getCapacity } from "./capacity";
import { DatabaseNewerError, migrate, openDatabase, SCHEMA_VERSION } from "./schema";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function tempDb() {
  const directory = mkdtempSync(join(tmpdir(), "rm-schema-"));
  directories.push(directory);
  return join(directory, "running-man.db");
}

const tables = (db: Database) =>
  db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);

const version = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

const EXPECTED = [
  "activity_fleet", "activity_points", "budget_marks", "capacity", "capacity_events", "cloud_destinations", "cloud_events", "cloud_settings", "github_app", "github_apps", "github_installations",
  "host_activity", "host_events", "host_offerings", "host_updates", "hosts", "job_observations", "pairing_codes", "reconciliations", "runner_events", "runners", "scale_set_events", "scale_set_job_ids", "scale_set_jobs", "scale_sets",
  "security_events", "sessions", "settings", "target_events", "target_repositories", "targets", "update_runs", "usage_readings",
];

describe("migrations", () => {
  test("create the current schema on a fresh database", () => {
    const db = openDatabase(":memory:");
    expect(tables(db).filter((t) => !t.startsWith("sqlite_"))).toEqual(EXPECTED);
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(db.query("SELECT deployment_label, runner_image FROM settings").get()).toEqual({
      deployment_label: "running-man-mac",
      runner_image: "ghcr.io/actions/actions-runner:latest",
    });
  });

  test.each([[0], [1]])("upgrade a previous database (user_version %i), dropping pools and keeping the App", (from) => {
    const path = tempDb();
    const old = new Database(path, { create: true });
    old.run("CREATE TABLE pools (id TEXT PRIMARY KEY, name TEXT NOT NULL, desired_count INTEGER)");
    old.run("INSERT INTO pools VALUES ('p1', 'old pool', 2)");
    old.run(`CREATE TABLE github_app (id INTEGER PRIMARY KEY, app_id TEXT NOT NULL, slug TEXT NOT NULL,
      private_key TEXT NOT NULL, installation_id INTEGER, installation_owner TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    old.run("INSERT INTO github_app VALUES (1, '42', 'app', 'encrypted', 7, 'owner', 1, 1)");
    old.run(`PRAGMA user_version = ${from}`);
    old.close();

    const db = openDatabase(path);
    expect(tables(db)).not.toContain("pools");
    expect(tables(db)).toContain("runners");
    // Since migration 9 the App is one row of several, its sealed key as it was stored.
    expect(db.query("SELECT app_id, private_key FROM github_apps").all()).toEqual([{ app_id: "42", private_key: "encrypted" }]);
    expect(db.query("SELECT COUNT(*) AS n FROM github_app").get()).toEqual({ n: 0 });
    expect(version(db)).toBe(SCHEMA_VERSION);
    db.close();

    // Reopening is a no-op.
    const again = openDatabase(path);
    expect(version(again)).toBe(SCHEMA_VERSION);
    again.close();
  });

  test("allows several un-revoked hosts, one per machine, name and label, and several non-terminal runners", () => {
    const db = openDatabase(":memory:");
    const host = (id: string, revoked: number | null, hardware = id, name = id, label = `label-${id}`) =>
      db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, revoked_at, name, deployment_label)
         VALUES (?, 'm', ?, 'm', 'c', 'o', 'arm64', '1', 1, 'op', ?, ?, ?)`,
        [id, hardware, revoked, name, label]
      );
    host("a", 5);
    host("b", 6);
    host("c", null);
    host("d", null);
    // One machine, one name and one label each belong to one un-revoked host; a revoked host holds none of them.
    expect(() => host("e", null, "c")).toThrow();
    expect(() => host("e", null, "e", "C")).toThrow();
    expect(() => host("e", null, "e", "e", "LABEL-C")).toThrow();
    host("e", null, "a", "A", "label-a");
    expect(() => db.run("UPDATE hosts SET kind = 'robot' WHERE id = 'c'")).toThrow();
    expect(() => db.run("UPDATE hosts SET os = 'windows' WHERE id = 'c'")).toThrow();
    const runner = (id: string, state: string) =>
      db.run(
        `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
          image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at)
         VALUES (?, ?, 'c', 1, 'o/r', '[]', 'linux', 'arm64', 'docker-container', 'img', ?, 'l', 1, 2, 1, 'op', 1)`,
        [id, id, state]
      );
    runner("r1", "finished");
    runner("r2", "failed");
    runner("r3", "waiting");
    runner("r4", "requested");
    expect(db.query("SELECT COUNT(*) AS n FROM runners WHERE state = 'requested'").get()).toEqual({ n: 1 });
  });

  test("upgrade a paired 002 database: a capacity row, not enabled, and no runner changes state", () => {
    const db = new Database(":memory:");
    migrate(db, 2);
    const host = (id: string, revoked: number | null) =>
      db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, revoked_at)
         VALUES (?, 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op', ?)`,
        [id, revoked]
      );
    host("old", 5);
    host("now", null);
    db.run(
      `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
        image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at)
       VALUES ('r', 'r', 'now', 1, 'o/r', '[]', 'linux', 'arm64', 'docker-container', 'img', 'busy', 'l', 1, 2, 1, 'op', 77)`
    );
    migrate(db);
    expect(db.query("SELECT host_id, offering, enabled, target FROM capacity").all()).toEqual([
      { host_id: "now", offering: LINUX_ARM64, enabled: 0, target: 1 },
    ]);
    expect(getCapacity(db, "now", LINUX_ARM64)).toMatchObject({ everEnabled: false, drainRequestedAt: null });
    expect(db.query("SELECT state, start_cause, state_changed_at FROM runners").get()).toEqual({
      state: "busy",
      start_cause: "operator",
      state_changed_at: 77,
    });
  });

  test("refuses a capacity outside 1 to 8", () => {
    const db = openDatabase(":memory:");
    db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by)
       VALUES ('h', 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op')`
    );
    const row = (offering: string, target: number) =>
      db.run("INSERT INTO capacity (host_id, offering, target) VALUES ('h', ?, ?)", [offering, target]);
    for (const target of [0, 9]) expect(() => row(LINUX_ARM64, target)).toThrow();
    row(LINUX_ARM64, 8);
    // One row per host and offering.
    expect(() => row(LINUX_ARM64, 2)).toThrow();
    row("linux/x64/docker-container", 2);
  });

  test("upgrade a 003 database: everything is kept and nothing starts until the host reports", () => {
    const db = new Database(":memory:");
    migrate(db, 3);
    db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by)
       VALUES ('h', 'm', 'h', 'm', 'c', 'o', 'arm64', '0.3.0', 'hash', 1, 'op')`
    );
    db.run("INSERT INTO capacity (host_id, enabled, target, ever_enabled) VALUES ('h', 1, 3, 1)");
    db.run(
      `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
        image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at)
       VALUES ('r', 'r', 'h', 1, 'o/r', '[]', 'linux', 'arm64', 'docker-container', 'img', 'busy', 'l', 1, 2, 1, 'op', 77)`
    );
    migrate(db);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(db.query("SELECT reconcile_state, token_hash, reconciled_at FROM hosts").get()).toEqual({
      reconcile_state: "required",
      token_hash: "hash",
      reconciled_at: null,
    });
    expect(getCapacity(db, "h", LINUX_ARM64)).toMatchObject({ enabled: true, target: 3, holdKind: null, retryOf: null, sameCodeFailures: 0 });
    expect(db.query("SELECT state, job_interrupted_at, job_may_be_interrupted FROM runners").get()).toEqual({
      state: "busy",
      job_interrupted_at: null,
      job_may_be_interrupted: 0,
    });
  });

  describe("migration 6 (cloud runners)", () => {
    /** A database as release 0.4.0 leaves it. */
    function v040(installed: boolean) {
      const db = new Database(":memory:");
      db.run("PRAGMA foreign_keys=ON");
      migrate(db, 5);
      db.run("UPDATE settings SET repo_id = 1, repo_full_name = 'octo/private-repo', deployment_label = 'mini'");
      db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by)
         VALUES ('h', 'm', 'h', 'm', 'c', 'o', 'arm64', '0.4.0', 'hash', 1, 'op')`
      );
      db.run("INSERT INTO capacity (host_id, enabled, target, ever_enabled) VALUES ('h', 1, 2, 1)");
      db.run(
        `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
          image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at, github_runner_id)
         VALUES ('r', 'r', 'h', 1, 'o/r', '[]', 'linux', 'arm64', 'docker-container', 'img', 'busy', 'l', 1, 2, 1, 'op', 77, 501)`
      );
      db.run(
        `INSERT INTO github_app (id, app_id, slug, private_key, installation_id, installation_owner, created_at, updated_at)
         VALUES (1, '42', 'app', 'encrypted', ?, ?, 1, 1)`,
        installed ? [7, "octo"] : [null, null]
      );
      return db;
    }

    test("keeps every existing row and adds nothing derived", () => {
      const db = v040(true);
      migrate(db, 6);
      expect(version(db)).toBe(6);
      expect(db.query("SELECT repo_id, deployment_label FROM settings").get()).toEqual({ repo_id: 1, deployment_label: "mini" });
      expect(db.query("SELECT id, token_hash FROM hosts").all()).toEqual([{ id: "h", token_hash: "hash" }]);
      expect(db.query("SELECT enabled, target FROM capacity").get()).toEqual({ enabled: 1, target: 2 });
      expect(db.query("SELECT state, github_runner_id FROM runners").get()).toEqual({ state: "busy", github_runner_id: 501 });
      expect(db.query("SELECT app_id, private_key, installation_id, created_public, created_owner FROM github_app").get()).toEqual({
        app_id: "42",
        private_key: "encrypted",
        installation_id: 7,
        // Not known here: the App was created by an earlier release.
        created_public: null,
        created_owner: null,
      });
      for (const table of ["cloud_destinations", "cloud_events", "usage_readings", "budget_marks", "job_observations"]) {
        expect(db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n).toBe(0);
      }
      expect(
        db
          .query(
            `SELECT variable_name, reading_at, reading_access, good_at, state_key, pending, switch_back_at, budget_total_micros,
              thresholds, budget_action, github_usage_via, github_token_enc, github_excluded_skus FROM cloud_settings`
          )
          .all()
      ).toEqual([
        {
          variable_name: "RUNNING_MAN_RUNS_ON",
          reading_at: null,
          reading_access: "unknown",
          good_at: null,
          state_key: null,
          pending: null,
          switch_back_at: null,
          budget_total_micros: null,
          thresholds: "[50,80,100]",
          budget_action: "warn",
          github_usage_via: "none",
          github_token_enc: null,
          github_excluded_skus: "[]",
        },
      ]);
    });

    test("accepts the installation already in use, and none when the App was never installed", () => {
      const installed = v040(true);
      migrate(installed, 6);
      expect(installed.query("SELECT id, account_login, account_type, accepted_by, gone_at FROM github_installations").all()).toEqual([
        { id: 7, account_login: "octo", account_type: null, accepted_by: "upgrade", gone_at: null },
      ]);
      const never = v040(false);
      migrate(never, 6);
      expect(never.query("SELECT COUNT(*) AS n FROM github_installations").get()).toEqual({ n: 0 });
    });

    test("refuses values outside what each column may hold", () => {
      const db = openDatabase(":memory:");
      const refused = (sql: string) => expect(() => db.run(sql)).toThrow();
      refused("INSERT INTO cloud_settings (id) VALUES (2)");
      refused("UPDATE cloud_settings SET reading_access = 'admin'");
      refused("UPDATE cloud_settings SET budget_action = 'cancel_jobs'");
      refused("UPDATE cloud_settings SET github_usage_via = 'scrape'");
      refused("UPDATE cloud_settings SET budget_total_micros = -1");
      refused("INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by) VALUES (1, 'a', 'Bot', 1, 'op')");
      const destination = (columns: string, values: string) =>
        `INSERT INTO cloud_destinations (id, name, labels, created_at, created_by, updated_at, updated_by, ${columns})
         VALUES ('d' || abs(random()), 'n', '["x"]', 1, 'op', 1, 'op', ${values})`;
      refused(destination("kind, declared_arch, usage_source", "'vendor', 'arm64', 'none'"));
      refused(destination("kind, declared_arch, usage_source", "'provider', 'riscv', 'none'"));
      refused(destination("kind, declared_arch, usage_source", "'provider', 'arm64', 'cli'"));
      refused(destination("kind, declared_arch, usage_source, included_kind", "'provider', 'arm64', 'none', 'credits'"));
      refused(destination("kind, declared_arch, usage_source, rate_micros_per_minute", "'provider', 'arm64', 'none', -1"));
      refused(destination("kind, declared_arch, usage_source, budget_micros", "'provider', 'arm64', 'none', -5"));
      db.run(destination("id, kind, declared_arch, usage_source", "'dst_ok', 'provider', 'unstated', 'manual'").replace("(id, name", "(name").replace("'d' || abs(random()), ", ""));
      refused("INSERT INTO cloud_events (at, type, cause) VALUES (1, 'x', 'robot')");
      const reading = (period: string, source: string, basis: string) =>
        `INSERT INTO usage_readings (destination_id, period, read_at, applies_at, source, basis, ok) VALUES ('dst_ok', '${period}', 1, 1, '${source}', '${basis}', 1)`;
      refused(reading("2026-1", "manual", "entered"));
      refused(reading("2026-12", "provider_cli", "reported"));
      refused(reading("2026-12", "manual", "estimate"));
      // Entered if and only if typed by hand.
      refused(reading("2026-12", "manual", "reported"));
      refused(reading("2026-12", "http_json", "entered"));
      db.run(reading("2026-12", "manual", "entered"));
      const mark = (name: string, basis: string) =>
        `INSERT INTO budget_marks (period, budget, mark, at, figure_micros, basis) VALUES ('2026-12', 'total', '${name}', 1, 1, '${basis}')`;
      refused(mark("warned", "reported"));
      refused(mark("t80", "guess"));
      db.run(mark("t80", "estimate"));
      db.run(mark("action", "reported"));
      refused(
        `INSERT INTO job_observations (job_id, run_id, run_attempt, repo_id, labels, asked_for, status, created_at, first_seen_at, last_seen_at)
         VALUES (1, 1, 1, 1, '[]', 'own', 'waiting', 1, 1, 1)`
      );
    });
  });
});

describe("migration 7 (a pool of hosts)", () => {
  /** A database as release 0.5.0 leaves it: one Mac paired, serving, with history; and a host revoked before it. */
  function v050() {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 6);
    db.run("UPDATE settings SET repo_id = 1, repo_full_name = 'octo/private-repo', deployment_label = 'mini'");
    const host = (id: string, name: string, hardware: string, token: string | null, revoked: number | null) =>
      db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by,
          revoked_at, max_runners, reconcile_state, reconciled_at)
         VALUES (?, ?, ?, 'Mac14,12', 'Apple M2', '15.1', 'arm64', '0.5.0', ?, 10, 'op', ?, 4, 'complete', 50)`,
        [id, name, hardware, token, revoked]
      );
    host("gone", "Old Mac", "hw-old", null, 5);
    host("h", "Build Mac", "hw-now", "hash", null);
    db.run(
      `INSERT INTO capacity (host_id, enabled, target, ever_enabled, launch_failures, next_launch_at, last_failure_reason, updated_at, updated_by,
        hold_kind, hold_code, hold_detail, hold_since, hold_image_id, last_failure_code, same_code_failures, retry_of)
       VALUES ('h', 1, 3, 1, 2, 900, 'why', 40, 'alice', 'image', 'image_not_arm64', 'linux/amd64', 41, 'sha256:x', 'image_not_arm64', 2, NULL)`
    );
    db.run("INSERT INTO capacity (host_id, enabled, target, ever_enabled, updated_at, updated_by) VALUES ('gone', 0, 2, 1, 4, 'bob')");
    const runner = (id: string, hostId: string, state: string) =>
      db.run(
        `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
          image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at, github_runner_id)
         VALUES (?, ?, ?, 1, 'o/r', '["self-hosted","linux","ARM64","mini"]', 'linux', 'arm64', 'docker-container', 'img', ?, 'l', 1, 2, 1, 'op', 77, 501)`,
        [id, id, hostId, state]
      );
    runner("r-busy", "h", "busy");
    runner("r-idle", "h", "waiting");
    runner("r-old", "gone", "finished");
    db.run("INSERT INTO capacity_events (host_id, at, type, by, detail) VALUES ('h', 40, 'started', 'alice', '{}')");
    db.run("INSERT INTO capacity_events (host_id, at, type, by, detail) VALUES ('h', 41, 'limit_lowered_target', 'mac-limit', '{\"from\":4,\"to\":3,\"limit\":3}')");
    db.run("INSERT INTO host_events (host_id, at, type, detail) VALUES ('h', 42, 'contact_lost', '{}')");
    db.run("INSERT INTO pairing_codes (id, code_hash, created_at, created_by, expires_at, used_at, host_id) VALUES ('p', 'c', 9, 'op', 99, 10, 'h')");
    const job = (id: number, runner: string | null) =>
      db.run(
        `INSERT INTO job_observations (job_id, run_id, run_attempt, repo_id, labels, asked_for, status, created_at, first_seen_at, last_seen_at, own_runner)
         VALUES (?, 1, 1, 1, '[]', 'own', 'completed', 1, 1, 1, ?)`,
        [id, runner]
      );
    job(1, "r-busy");
    job(2, "r-old");
    job(3, null);
    return db;
  }

  const snapshotOf = (db: Database, sql: string) => JSON.stringify(db.query(sql).all());

  test("the one Mac keeps its pairing, its name, the installation's label, its limit and its place in the reconciliation", () => {
    const db = v050();
    migrate(db);
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(
      db.query("SELECT id, name, deployment_label, kind, os, token_hash, revoked_at, max_runners, reconcile_state, reconciled_at, offerings_reported_at FROM hosts ORDER BY paired_at, id").all()
    ).toEqual([
      { id: "gone", name: "Old Mac", deployment_label: "mini", kind: "paired", os: null, token_hash: null, revoked_at: 5, max_runners: 4, reconcile_state: "complete", reconciled_at: 50, offerings_reported_at: null },
      { id: "h", name: "Build Mac", deployment_label: "mini", kind: "paired", os: null, token_hash: "hash", revoked_at: null, max_runners: 4, reconcile_state: "complete", reconciled_at: 50, offerings_reported_at: null },
    ]);
    // No host has an extra label after the upgrade: nothing matches a job that it did not match before.
    expect(db.query("SELECT id, extra_labels FROM hosts ORDER BY paired_at, id").all()).toEqual([
      { id: "gone", extra_labels: "[]" },
      { id: "h", extra_labels: "[]" },
    ]);
    // The installation's label stays as the default for the next host.
    expect(db.query("SELECT deployment_label FROM settings").get()).toEqual({ deployment_label: "mini" });
  });

  test.each(["linux", "ARM64", "self-hosted"])("a label that 0.6.0 reserves (%s) is carried over letter for letter: the upgrade renames nothing (#69)", (label) => {
    const db = v050();
    db.run("UPDATE settings SET deployment_label = ?", [label]);
    migrate(db);
    expect(isReservedLabel(label)).toBe(true);
    expect(db.query("SELECT id, deployment_label FROM hosts ORDER BY paired_at, id").all()).toEqual([
      { id: "gone", deployment_label: label },
      { id: "h", deployment_label: label },
    ]);
    expect(db.query("SELECT deployment_label FROM settings").get()).toEqual({ deployment_label: label });
  });

  test("its worker never reported offerings: it has the one it could always verify, implied; a revoked host has none", () => {
    const db = v050();
    migrate(db);
    expect(db.query("SELECT host_id, offering, runner_os, runner_arch, execution_method, source, withdrawn_at, offering_max, measured FROM host_offerings").all()).toEqual([
      { host_id: "h", offering: LINUX_ARM64, runner_os: "linux", runner_arch: "arm64", execution_method: "docker-container", source: "implied", withdrawn_at: null, offering_max: null, measured: "{}" },
    ]);
  });

  test("capacity moves to that offering with every column as it was: enabled stays enabled, a hold stays held", () => {
    const db = v050();
    const columns = `host_id, enabled, target, ever_enabled, drain_requested_at, drained_confirmed_at, launch_failures, next_launch_at,
      last_failure_reason, updated_at, updated_by, hold_kind, hold_code, hold_detail, hold_since, hold_image_id, last_failure_code,
      same_code_failures, retry_of`;
    const before = snapshotOf(db, `SELECT ${columns} FROM capacity ORDER BY host_id`);
    migrate(db);
    expect(snapshotOf(db, `SELECT ${columns} FROM capacity ORDER BY host_id`)).toBe(before);
    expect(db.query("SELECT DISTINCT offering FROM capacity").all()).toEqual([{ offering: LINUX_ARM64 }]);
    expect(getCapacity(db, "h", LINUX_ARM64)).toMatchObject({ enabled: true, target: 3, holdKind: "image", launchFailures: 2, updatedBy: "alice" });
  });

  test("no runner changes state, labels or host; each is of the offering it was always started for", () => {
    const db = v050();
    const columns = "id, host_id, state, labels, runner_os, runner_arch, execution_method, github_runner_id, updated_at";
    const before = snapshotOf(db, `SELECT ${columns} FROM runners ORDER BY id`);
    migrate(db);
    expect(snapshotOf(db, `SELECT ${columns} FROM runners ORDER BY id`)).toBe(before);
    expect(db.query("SELECT DISTINCT offering FROM runners").all()).toEqual([{ offering: LINUX_ARM64 }]);
  });

  test("history is kept as written: events name no offering, and the limit's old actor is not rewritten", () => {
    const db = v050();
    const events = snapshotOf(db, "SELECT host_id, at, type, by, detail FROM capacity_events ORDER BY id");
    const journal = snapshotOf(db, "SELECT host_id, at, type, detail FROM host_events ORDER BY id");
    migrate(db);
    expect(snapshotOf(db, "SELECT host_id, at, type, by, detail FROM capacity_events ORDER BY id")).toBe(events);
    expect(snapshotOf(db, "SELECT host_id, at, type, detail FROM host_events ORDER BY id")).toBe(journal);
    expect(db.query("SELECT offering FROM capacity_events").all()).toEqual([{ offering: null }, { offering: null }]);
    expect(db.query("SELECT id, name, deployment_label, used_at, host_id FROM pairing_codes").all()).toEqual([
      { id: "p", name: null, deployment_label: null, used_at: 10, host_id: "h" },
    ]);
  });

  test("a job an own runner ran is attributed to that runner's host, revoked or not", () => {
    const db = v050();
    migrate(db);
    expect(db.query("SELECT job_id, own_runner, own_host_id FROM job_observations ORDER BY job_id").all()).toEqual([
      { job_id: 1, own_runner: "r-busy", own_host_id: "h" },
      { job_id: 2, own_runner: "r-old", own_host_id: "gone" },
      { job_id: 3, own_runner: null, own_host_id: null },
    ]);
  });

  test("the rule that there is one host is gone, and nothing else about the upgraded host stops a second", () => {
    const db = v050();
    migrate(db);
    const indexes = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'hosts'").all().map((r) => r.name);
    expect(indexes).not.toContain("hosts_one_active");
    expect(indexes).toEqual(expect.arrayContaining(["hosts_name_active", "hosts_label_active", "hosts_hardware_active", "hosts_one_built_in"]));
    db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, name, deployment_label)
       VALUES ('second', 'm', 'hw-second', 'm', 'c', 'o', 'x86_64', '0.6.0', 20, 'op', 'second', 'second')`
    );
    expect(db.query("SELECT COUNT(*) AS n FROM hosts WHERE revoked_at IS NULL").get()).toEqual({ n: 2 });
  });

  test("an install with no host, and one upgraded twice, come to the same schema", () => {
    const empty = new Database(":memory:");
    migrate(empty, 6);
    migrate(empty);
    migrate(empty);
    expect(version(empty)).toBe(SCHEMA_VERSION);
    expect(empty.query("SELECT COUNT(*) AS n FROM host_offerings").get()).toEqual({ n: 0 });
    const columns = (db: Database, table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((r) => r.name).sort();
    const fresh = openDatabase(":memory:");
    for (const table of ["hosts", "capacity", "host_offerings", "runners", "capacity_events", "pairing_codes", "job_observations"]) {
      expect(columns(empty, table)).toEqual(columns(fresh, table));
    }
  });
});

describe("migration 8 (0.6.1: extra labels chosen with a pairing)", () => {
  test("adds one column to pairing codes, empty for every code there is, and changes no other table", () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 7);
    db.run("INSERT INTO pairing_codes (id, code_hash, created_at, created_by, expires_at, name, deployment_label) VALUES ('p', 'c', 9, 'op', 99, 'studio', 'studio-arm')");
    const tables = () =>
      JSON.stringify(db.query("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'pairing_codes' ORDER BY name").all());
    const before = tables();
    migrate(db, 8);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(8);
    expect(db.query("SELECT id, name, deployment_label, extra_labels FROM pairing_codes").all()).toEqual([{ id: "p", name: "studio", deployment_label: "studio-arm", extra_labels: "[]" }]);
    expect(tables()).toBe(before);
  });

  test("a 0.6.0 server opened on the migrated database still writes a pairing code: the column has a default", () => {
    const db = new Database(":memory:");
    migrate(db, 8);
    // The statement 0.6.0 runs, which does not name the new column.
    db.run("INSERT INTO pairing_codes (id, code_hash, created_at, created_by, expires_at, name, deployment_label) VALUES ('p', 'c', 9, 'op', 99, NULL, 'x')");
    expect(db.query("SELECT extra_labels FROM pairing_codes").get()).toEqual({ extra_labels: "[]" });
    // And its own migrations find nothing to do.
    migrate(db, 7);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 8 });
  });
});

describe("a database of a newer release", () => {
  /** A database as a later release would leave it: one migration further, with a table this release has never heard of. */
  function newer(by = 1) {
    const path = tempDb();
    const db = openDatabase(path);
    db.run("CREATE TABLE something_later (id INTEGER PRIMARY KEY, note TEXT)");
    db.run("INSERT INTO something_later (note) VALUES ('kept')");
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + by}`);
    db.close();
    return path;
  }

  test("is refused with one line naming both versions and what to do, and is left byte for byte as it was", () => {
    const path = newer();
    const before = readFileSync(path);
    const files = readdirSync(dirname(path)).sort();
    let refused: unknown;
    try {
      openDatabase(path);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DatabaseNewerError);
    const error = refused as DatabaseNewerError;
    expect(error).toMatchObject({ databaseVersion: SCHEMA_VERSION + 1, serverVersion: SCHEMA_VERSION });
    expect(error.message).not.toContain("\n");
    expect(error.message).toContain(`schema version ${SCHEMA_VERSION + 1}`);
    expect(error.message).toContain(`schema version ${SCHEMA_VERSION}`);
    expect(error.message).toContain("Run the newer server, or restore the copy of DATA_DIR taken before the upgrade");
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(readdirSync(dirname(path)).sort()).toEqual(files);
    // The newer server finds everything as it left it.
    const again = new Database(path);
    expect(version(again)).toBe(SCHEMA_VERSION + 1);
    expect(again.query("SELECT note FROM something_later").all()).toEqual([{ note: "kept" }]);
    again.close();
  });

  test("is refused however much newer it is, and migrating it by hand is refused too", () => {
    expect(() => openDatabase(newer(7))).toThrow(DatabaseNewerError);
    const db = new Database(newer());
    expect(() => migrate(db)).toThrow(DatabaseNewerError);
    expect(version(db)).toBe(SCHEMA_VERSION + 1);
    db.close();
  });

  test("a database of this release, and of every earlier one, is opened as before", () => {
    const path = tempDb();
    openDatabase(path).close();
    expect(version(openDatabase(path))).toBe(SCHEMA_VERSION);
    for (let from = 0; from < SCHEMA_VERSION; from++) {
      const old = new Database(tempDb(), { create: true });
      migrate(old, from);
      migrate(old);
      expect(version(old)).toBe(SCHEMA_VERSION);
      old.close();
    }
  });
});

describe("migration 12 (scale sets, 011)", () => {
  /** A database as release 0.12.0 leaves it (migration 11), with an App, an organization target, a host and its runners. */
  function v0120() {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 11);
    db.run("INSERT INTO github_apps (id, app_id, slug, private_key, created_public, created_owner, created_at, updated_at, created_by) VALUES ('app2', '43', 'rm-acme', 'sealed', 0, 'acme', 1, 1, 'op')");
    db.run("INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by, app_ref) VALUES (20, 'acme', 'Organization', 1, 'op', 'app2')");
    db.run(
      `INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, max_runners, position, runner_group_id, runner_group_name, paused_at, paused_by, created_at, created_by)
       VALUES ('tgt_org', 'organization', 'app2', 20, 'acme', 'Organization', 1, 3, 1, 7, 'running-man', 5, 'op', 1, 'op')`
    );
    db.run("INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, position, created_at, created_by) VALUES ('tgt_repo', 'repository', 'app2', 20, 'acme', 'Organization', 1, 2, 1, 'op')");
    db.run("INSERT INTO target_repositories (target_id, repo_id, repo_full_name, added_at, added_by) VALUES ('tgt_org', 21, 'acme/api', 1, 'op')");
    db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by)
       VALUES ('h', 'm', 'h', 'm', 'c', 'o', 'arm64', '0.12.0', 'hash', 1, 'op')`
    );
    for (const [id, state] of [["r1", "busy"], ["r2", "waiting"], ["r3", "finished"]] as const) {
      db.run(
        `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method, image_ref, state, launch_id,
           launch_issued_at, launch_expires_at, created_at, created_by, updated_at, target_id, job_repo_id, job_repo_full_name, github_runner_id)
         VALUES (?1, ?1, 'h', 0, '', '["self-hosted"]', 'linux', 'arm64', 'docker-container', 'img', ?2, ?1, 1, 2, 1, 'capacity', 77, 'tgt_org', 21, 'acme/api', 900)`,
        [id, state]
      );
    }
    return db;
  }
  const OLD_TABLES = ["github_apps", "github_installations", "targets", "target_repositories", "hosts", "runners", "settings", "capacity", "host_updates", "update_runs"];
  const ADDED: Record<string, string[]> = {
    targets: ["mode", "mode_changed_at", "mode_changed_by"],
    github_installations: ["max_runners", "paused_at", "paused_by"],
    runners: ["scale_set_id", "job_workflow", "job_name"],
  };
  const columns = (db: Database, table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((column) => column.name);
  const rows = (db: Database, table: string, only: string[]) => db.query(`SELECT ${only.join(", ")} FROM ${table} ORDER BY rowid`).all();

  test("it is the twelfth, straight after the worker's update (11): no number is left free, and none is skipped", () => {
    // The branch this was built on numbered it one higher, behind two empty migrations. No release carried that
    // numbering and no database was ever written with it, so nothing reads it.
    expect(SCHEMA_VERSION).toBe(12);
    const db = v0120();
    expect(version(db)).toBe(11);
    migrate(db);
    expect(version(db)).toBe(12);
  });

  test("every row a 0.12.0 database holds is as it was, in every column it had", () => {
    const db = v0120();
    const had = Object.fromEntries(OLD_TABLES.map((table) => [table, columns(db, table)]));
    const before = JSON.stringify(OLD_TABLES.map((table) => rows(db, table, had[table]!)));
    migrate(db);
    expect(version(db)).toBe(12);
    expect(JSON.stringify(OLD_TABLES.map((table) => rows(db, table, had[table]!)))).toBe(before);
    // What it added to tables that were there: these columns, after the ones that were, and no other.
    for (const table of OLD_TABLES) expect(columns(db, table)).toEqual([...had[table]!, ...(ADDED[table] ?? [])]);
  });

  test("every target is served by registration, no runner belongs to a scale set, and there is no scale set", () => {
    const db = v0120();
    migrate(db);
    expect(db.query("SELECT id, mode, mode_changed_at, mode_changed_by FROM targets ORDER BY id").all()).toEqual([
      { id: "tgt_org", mode: "registration", mode_changed_at: null, mode_changed_by: null },
      { id: "tgt_repo", mode: "registration", mode_changed_at: null, mode_changed_by: null },
    ]);
    expect(db.query("SELECT DISTINCT scale_set_id, job_workflow, job_name FROM runners").all()).toEqual([{ scale_set_id: null, job_workflow: null, job_name: null }]);
    expect(db.query("SELECT max_runners, paused_at, paused_by FROM github_installations").all()).toEqual([{ max_runners: null, paused_at: null, paused_by: null }]);
    // The target's own maximum and pause are the columns they were: the account's are new ones beside them.
    expect(db.query("SELECT max_runners, paused_at, paused_by FROM targets WHERE id = 'tgt_org'").get()).toEqual({ max_runners: 3, paused_at: 5, paused_by: "op" });
    for (const table of ["scale_sets", "scale_set_jobs", "scale_set_job_ids", "scale_set_events"]) expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });

  test("what it adds beyond those columns: four tables of its own, their indexes, and one index on runners", () => {
    const db = v0120();
    const names = () => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
    const before = names();
    migrate(db);
    expect(names().filter((name) => !before.includes(name))).toEqual([
      "runners_by_scale_set_active",
      "scale_set_events",
      "scale_set_events_by_set",
      "scale_set_job_ids",
      "scale_set_jobs",
      "scale_set_jobs_by_period",
      "scale_set_jobs_by_rest_job",
      "scale_set_jobs_by_state",
      "scale_sets",
      "scale_sets_one_per_kind",
      "scale_sets_one_per_name",
    ]);
  });

  test("a mode other than the three is refused by the database, and so is a job state it does not know", () => {
    const db = v0120();
    migrate(db);
    expect(() => db.run("UPDATE targets SET mode = 'both' WHERE id = 'tgt_org'")).toThrow();
    db.run("INSERT INTO scale_sets (id, target_id, offering, name, github_id, runner_group_id, written, created_at, created_by) VALUES ('ss', 'tgt_org', 'linux/arm64/docker-container', 'running-man-linux-arm64', 5, 7, '{}', 1, 'op')");
    expect(() => db.run("INSERT INTO scale_set_jobs (scale_set_id, message_job_id, arrived, state, first_seen_at, last_seen_at) VALUES ('ss', 'j', 'assigned', 'granting', 1, 1)")).toThrow();
    // Nothing a token, a queue address or a one-job configuration could be written to.
    const all = ["scale_sets", "scale_set_jobs", "scale_set_job_ids", "scale_set_events"].flatMap((table) => columns(db, table));
    expect(all.filter((name) => /token|jit|config|queue_|url$|secret|authorization/i.test(name) && name !== "rest_job_url")).toEqual([]);
  });
});
