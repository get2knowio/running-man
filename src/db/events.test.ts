import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { appendRunnerEvent, appendSecurityEvent, listRunnerEvents, listSecurityEvents, scrubText } from "./events";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
  db.run("PRAGMA foreign_keys=OFF");
});

describe("events", () => {
  test("appends and reads back in order", () => {
    appendRunnerEvent(db, "r1", "requested", 1, { by: "op" });
    appendRunnerEvent(db, "r1", "claimed", 2);
    appendRunnerEvent(db, "r2", "requested", 3);
    expect(listRunnerEvents(db, "r1").map((e) => [e.type, e.at, e.detail])).toEqual([
      ["requested", 1, { by: "op" }],
      ["claimed", 2, {}],
    ]);
    appendSecurityEvent(db, { at: 4, kind: "claim_replayed", hostId: "h", runnerId: "r1" });
    expect(listSecurityEvents(db)).toMatchObject([{ kind: "claim_replayed", hostId: "h", runnerId: "r1", at: 4 }]);
  });

  test.each([["token"], ["jitConfig"], ["client_secret"], ["password"], ["privateKey"], ["Authorization"]])(
    "rejects a detail with a secret-like key: %s",
    (key) => {
      expect(() => appendRunnerEvent(db, "r1", "failed", 1, { nested: [{ [key]: "x" }] })).toThrow("secret-like");
      expect(() => appendSecurityEvent(db, { at: 1, kind: "pair_invalid", detail: { [key]: "x" } })).toThrow("secret-like");
      expect(listRunnerEvents(db, "r1")).toEqual([]);
    }
  );

  test("masks credential-looking text in values", () => {
    const blob = "A".repeat(400);
    appendRunnerEvent(db, "r1", "failed", 1, { reason: `boom ghs_abc123 ${blob}` });
    expect(listRunnerEvents(db, "r1")[0]!.detail.reason).toBe("boom [redacted] [redacted]");
    expect(scrubText("sha256:" + "a".repeat(64))).toBe("sha256:" + "a".repeat(64));
  });
});
