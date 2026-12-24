import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { createPairingCode, findPairingCode, PAIRING_TTL_MS, redeemPairingCode } from "./pairing";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

describe("pairing codes", () => {
  test("are stored hashed and expire 10 minutes after creation", () => {
    const { code, expiresAt } = createPairingCode(db, "op", 1000);
    expect(expiresAt).toBe(1000 + 10 * 60 * 1000);
    expect(JSON.stringify(db.query("SELECT * FROM pairing_codes").all())).not.toContain(code);
    expect(findPairingCode(db, code)).toMatchObject({ createdBy: "op", expiresAt, usedAt: null });
    expect(findPairingCode(db, "other")).toBeNull();
  });

  test("redeem once", () => {
    const { code } = createPairingCode(db, "op", 0);
    const { id } = findPairingCode(db, code)!;
    expect(redeemPairingCode(db, id, 5)).toBe(true);
    expect(redeemPairingCode(db, id, 6)).toBe(false);
    expect(findPairingCode(db, code)!.usedAt).toBe(5);
  });

  test("cannot be redeemed at or after expiry", () => {
    const { code } = createPairingCode(db, "op", 0);
    expect(redeemPairingCode(db, findPairingCode(db, code)!.id, PAIRING_TTL_MS)).toBe(false);
  });

  test("a newer code retires the older unused one", () => {
    const first = createPairingCode(db, "op", 0);
    createPairingCode(db, "op", 10);
    expect(redeemPairingCode(db, findPairingCode(db, first.code)!.id, 11)).toBe(false);
  });
});
