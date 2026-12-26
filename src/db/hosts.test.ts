import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import {
  completeHostReconciliation,
  createHost,
  findEarlierPairings,
  findHostByToken,
  getPairedHost,
  isInContact,
  isRevokedToken,
  markAllReconcileRequired,
  recordHostReport,
  revokeHost,
  setContactLost,
  setReconcileState,
  touchHost,
} from "./hosts";
import { getCapacity } from "./capacity";
import { nativeFacts } from "../../shared/verification.fixtures";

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

describe("host reports", () => {
  test("store the limit, the inventory and the engine, dated when it was measured", () => {
    const { hostId } = createHost(db, description, "op", 1);
    expect(getCapacity(db, hostId)).toMatchObject({ enabled: false, target: 1 });
    const facts = nativeFacts().engine;
    const inventory = { ok: true, runners: [{ runnerId: "rnr_a", container: "running" as const }] };
    recordHostReport(db, hostId, { maxRunners: 3, inventory, engine: { measuredAgoMs: 400, facts, errors: [] } }, 1000);
    expect(getPairedHost(db)).toMatchObject({ maxRunners: 3, inventory, inventoryReportedAt: 1000, engineReportedAt: 600 });
    // The engine is not measured on every poll.
    recordHostReport(db, hostId, { maxRunners: 3, inventory, engine: null }, 2000);
    expect(getPairedHost(db)!.engine!.facts).toEqual(facts);
    // A worker that reports no limit cannot vouch for an older measurement either.
    recordHostReport(db, hostId, { maxRunners: null, inventory: { ok: false, runners: [] }, engine: null }, 3000);
    expect(getPairedHost(db)).toMatchObject({ maxRunners: null, engine: null, engineReportedAt: null });
  });
});

describe("reconciliation and revocation columns", () => {
  test("follow the pairing through contact loss, completion and revocation", () => {
    const first = createHost(db, description, "op", 0);
    expect(getPairedHost(db)!.reconcileState).toBe("required");
    setReconcileState(db, first.hostId, "in_progress", "session-a");
    completeHostReconciliation(db, first.hostId, 10);
    expect(getPairedHost(db)).toMatchObject({ reconcileState: "complete", reconcileSession: "session-a", checkRequestedAt: 10 });
    setContactLost(db, first.hostId, 100);
    setContactLost(db, first.hostId, 200);
    expect(getPairedHost(db)).toMatchObject({ contactLostAt: 100, reconcileState: "required" });
    completeHostReconciliation(db, first.hostId, 300);
    markAllReconcileRequired(db);
    expect(getPairedHost(db)).toMatchObject({ contactLostAt: null, reconcileState: "required" });

    revokeHost(db, first.hostId, 400, "revoked");
    expect(isRevokedToken(db, first.token)!.id).toBe(first.hostId);
    const second = createHost(db, description, "op", 500);
    expect([...findEarlierPairings(db, description.hardwareIdHash)]).toEqual([first.hostId]);
    revokeHost(db, second.hostId, 600);
    expect(isRevokedToken(db, second.token)).toBeNull();
  });
});
