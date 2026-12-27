import { describe, expect, test } from "bun:test";
import { createHarness, selectRepo } from "../../tests/support";
import { isSingle } from "./targets";

/**
 * `Database.query` keeps the first twenty statements a database is asked for and compiles every
 * later one again on each call. What every pass asks many times over must not depend on having
 * been among the first twenty: it holds its own statement.
 */
describe("what every pass asks", () => {
  test("whether one repository is served, and which installation is in use, compile no statement after the first time", async () => {
    const h = createHarness();
    await selectRepo(h);
    expect(isSingle(h.core)).toBe(true);
    expect(h.credentials.status()).toMatchObject({ created: true, installed: true });

    const compiled: string[] = [];
    const { db } = h;
    const query = db.query.bind(db);
    const prepare = db.prepare.bind(db);
    db.query = ((sql: string) => (compiled.push(sql), query(sql))) as typeof db.query;
    db.prepare = ((sql: string, ...rest: []) => (compiled.push(sql), prepare(sql, ...rest))) as typeof db.prepare;
    for (let i = 0; i < 5; i++) {
      expect(isSingle(h.core)).toBe(true);
      expect(h.credentials.status().installed).toBe(true);
      expect(h.credentials.installationId()).not.toBeNull();
    }
    expect(compiled).toEqual([]);
  });
});
