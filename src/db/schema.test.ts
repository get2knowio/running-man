import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openDatabase, SCHEMA_VERSION } from "./schema";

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

const EXPECTED = ["github_app", "hosts", "pairing_codes", "runner_events", "runners", "security_events", "sessions", "settings"];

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

  test("allows one un-revoked host and one non-terminal runner", () => {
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
    expect(() => runner("r4", "requested")).toThrow();
  });
});
