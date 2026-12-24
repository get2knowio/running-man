import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { createHost, findHostByToken, getPairedHost, isInContact, revokeHost, touchHost } from "./hosts";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

const description = {
  displayName: "Build Mac",
  hardwareIdHash: "a".repeat(64),
  model: "Mac14,12",
  chip: "Apple M2",
  osVersion: "15.1",
  hwArch: "arm64",
  workerVersion: "0.2.0",
};

describe("hosts", () => {
  test("stores only the token hash and finds the host by token", () => {
    const { hostId, token } = createHost(db, description, "op", 1);
    expect(JSON.stringify(db.query("SELECT * FROM hosts").all())).not.toContain(token);
    expect(findHostByToken(db, token)!.id).toBe(hostId);
    expect(findHostByToken(db, "wrong")).toBeNull();
  });

  test("allows one un-revoked host; revoking removes the credential", () => {
    const first = createHost(db, description, "op", 1);
    expect(() => createHost(db, description, "op", 2)).toThrow();
    revokeHost(db, first.hostId, 3);
    expect(findHostByToken(db, first.token)).toBeNull();
    expect(db.query("SELECT token_hash FROM hosts").get()).toEqual({ token_hash: null });
    expect(getPairedHost(db)).toBeNull();
    createHost(db, description, "op", 4);
    expect(getPairedHost(db)).not.toBeNull();
  });

  test("is in contact for 60 seconds after the last call", () => {
    const { hostId } = createHost(db, description, "op", 0);
    expect(isInContact(getPairedHost(db)!, 0)).toBe(false);
    touchHost(db, hostId, 1000);
    expect(isInContact(getPairedHost(db)!, 61_000)).toBe(true);
    expect(isInContact(getPairedHost(db)!, 61_001)).toBe(false);
  });
});
