import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { getCapacity } from "./capacity";
import { migrate, openDatabase, SCHEMA_VERSION } from "./schema";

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
  "budget_marks", "capacity", "capacity_events", "cloud_destinations", "cloud_events", "cloud_settings", "github_app", "github_installations",
  "host_events", "hosts", "job_observations", "pairing_codes", "reconciliations", "runner_events", "runners", "security_events", "sessions",
  "settings", "usage_readings",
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
    expect(db.query("SELECT app_id FROM github_app").get()).toEqual({ app_id: "42" });
    expect(version(db)).toBe(SCHEMA_VERSION);
    db.close();

    // Reopening is a no-op.
    const again = openDatabase(path);
    expect(version(again)).toBe(SCHEMA_VERSION);
    again.close();
  });

  test("allows one un-revoked host and several non-terminal runners", () => {
    const db = openDatabase(":memory:");
    const host = (id: string, revoked: number | null) =>
      db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, revoked_at)
         VALUES (?, 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op', ?)`,
        [id, revoked]
      );
    host("a", 5);
    host("b", 6);
    host("c", null);
    expect(() => host("d", null)).toThrow();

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
    expect(db.query("SELECT host_id, enabled, target FROM capacity").all()).toEqual([{ host_id: "now", enabled: 0, target: 1 }]);
    expect(getCapacity(db, "now")).toMatchObject({ everEnabled: false, drainRequestedAt: null });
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
    for (const target of [0, 9]) expect(() => db.run("INSERT INTO capacity (host_id, target) VALUES ('h', ?)", [target])).toThrow();
    db.run("INSERT INTO capacity (host_id, target) VALUES ('h', 8)");
  });

  test("upgrade a 003 database: everything is kept and nothing starts until the Mac reports", () => {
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
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 6 });
    expect(db.query("SELECT reconcile_state, token_hash, reconciled_at FROM hosts").get()).toEqual({
      reconcile_state: "required",
      token_hash: "hash",
      reconciled_at: null,
    });
    expect(getCapacity(db, "h")).toMatchObject({ enabled: true, target: 3, holdKind: null, retryOf: null, sameCodeFailures: 0 });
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
      migrate(db);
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
      migrate(installed);
      expect(installed.query("SELECT id, account_login, account_type, accepted_by, gone_at FROM github_installations").all()).toEqual([
        { id: 7, account_login: "octo", account_type: null, accepted_by: "upgrade", gone_at: null },
      ]);
      const never = v040(false);
      migrate(never);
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
