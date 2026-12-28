import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHarness, pairHost } from "../tests/support";
import { databasePath, openDatabase, SCHEMA_VERSION } from "./db/schema";
import { start, StartRefused } from "./server";

describe("app composition", () => {
  test("serves /health without authentication", async () => {
    const h = createHarness();
    const res = await h.app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok" });
  });

  test("an operator identity is not accepted on the worker channel", async () => {
    const h = createHarness();
    const res = await h.worker("/poll", { workerVersion: "1" }, undefined, { "Remote-User": "alice" });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("operator middleware is not mounted on /worker/v1", async () => {
    // With forward auth off every operator route is refused, yet the worker channel still works.
    const paired = createHarness();
    const { token } = await pairHost(paired);
    const h = createHarness({ db: paired.db, env: { FORWARD_AUTH_ENABLED: "false" } });
    expect((await h.operator("GET", "/api/state")).status).toBe(401);
    expect((await h.worker("/poll", { workerVersion: "1" }, token)).status).toBe(200);
  });

  test("a worker token grants nothing on the operator API", async () => {
    const h = createHarness();
    const { token } = await pairHost(h);
    const res = await h.app.request("/api/state", { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });

  test("unknown API and worker paths are 404, not the SPA", async () => {
    const h = createHarness();
    expect((await h.app.request("/worker/v2/poll", { method: "POST" })).status).toBe(404);
    expect((await h.operator("GET", "/api/pools")).status).toBe(404);
  });

  test("state-changing operator requests must be JSON", async () => {
    const h = createHarness();
    const res = await h.app.request("/api/pairing", { method: "POST", headers: { "Remote-User": "alice" } });
    expect(res.status).toBe(400);
  });
});

describe("starting on a database of a newer release", () => {
  test("the server refuses to start, says so in one line naming both schema versions and what to do, and leaves the database as it was", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "rm-newer-"));
    try {
      const path = databasePath(dataDir);
      openDatabase(path).close();
      const newer = new Database(path);
      newer.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
      newer.close();
      const before = readFileSync(path);

      const lines: string[] = [];
      let outcome: unknown = null;
      try {
        // Had it started, it is stopped again: nothing is left listening.
        outcome = start({ APP_URL: "https://rm.example.com", APP_SECRET: "test-secret", DATA_DIR: dataDir, PORT: "39217" }, (line) => lines.push(line));
        (outcome as { stop(force: boolean): void }).stop(true);
      } catch (error) {
        outcome = error;
      }
      expect(outcome).toBeInstanceOf(StartRefused);
      expect(lines).toHaveLength(1);
      const line = JSON.parse(lines[0]!);
      expect(line).toMatchObject({ level: "error", message: "database_newer", databaseSchema: SCHEMA_VERSION + 1, serverSchema: SCHEMA_VERSION });
      expect(line.reason).toContain(`schema version ${SCHEMA_VERSION + 1}`);
      expect(line.reason).toContain(`knows schema version ${SCHEMA_VERSION}`);
      expect(line.reason).toContain("Run the newer server, or restore the copy of DATA_DIR taken before the upgrade");
      expect(readFileSync(path).equals(before)).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
