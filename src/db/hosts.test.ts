import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { LINUX_ARM64 } from "../../shared/offerings";
import { machine, pairedAs } from "../../tests/hosts";
import {
  assertLabelFree,
  assertNameFree,
  completeHostReconciliation,
  countActiveHosts,
  createHost as create,
  findActiveByHardware,
  findEarlierPairings,
  freeDeploymentLabel,
  freeHostName,
  getActiveHost,
  HOST_CEILING,
  HostConflictError,
  listActiveHosts,
  renameHost,
  setDeploymentLabel,
  setHostOs,
  findHostByToken,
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

const description = machine(1, { displayName: "Build Mac", workerVersion: "0.2.0" });
const createHost = (db: Database, _description: unknown, _operator: string, now: number) => create(db, description, pairedAs(1), now);
/** The one host there is, for the tests that are about one. */
const soleHost = (db: Database) => listActiveHosts(db)[0] ?? null;
const refusal = (work: () => unknown): string | null => {
  try {
    work();
    return null;
  } catch (error) {
    if (error instanceof HostConflictError) return error.code;
    throw error;
  }
};

describe("hosts", () => {
  test("stores only the token hash and finds the host by token", () => {
    const { hostId, token } = createHost(db, description, "op", 1);
    expect(JSON.stringify(db.query("SELECT * FROM hosts").all())).not.toContain(token);
    expect(findHostByToken(db, token)!.id).toBe(hostId);
    expect(findHostByToken(db, "wrong")).toBeNull();
  });

  test("one machine is paired once; revoking removes the credential and frees it to pair again", () => {
    const first = createHost(db, description, "op", 1);
    expect(refusal(() => createHost(db, description, "op", 2))).toBe("machine_already_paired");
    revokeHost(db, first.hostId, 3);
    expect(findHostByToken(db, first.token)).toBeNull();
    expect(db.query("SELECT token_hash FROM hosts").get()).toEqual({ token_hash: null });
    expect(soleHost(db)).toBeNull();
    createHost(db, description, "op", 4);
    expect(soleHost(db)).not.toBeNull();
  });

  test("is in contact for 60 seconds after the last call", () => {
    const { hostId } = createHost(db, description, "op", 0);
    expect(isInContact(soleHost(db)!, 0)).toBe(false);
    touchHost(db, hostId, 1000);
    expect(isInContact(soleHost(db)!, 61_000)).toBe(true);
    expect(isInContact(soleHost(db)!, 61_001)).toBe(false);
  });
});

describe("a pool of hosts (008)", () => {
  test("each host is its own row, with its own name, label, kind and measured operating system", () => {
    const a = create(db, machine(1), pairedAs(1), 1);
    const b = create(db, machine(2, { hwArch: "x86_64" }), pairedAs(2, { os: "linux" }), 2);
    const c = create(db, machine(3), pairedAs(3, { os: null }), 3);
    expect(listActiveHosts(db).map((host) => [host.id, host.name, host.deploymentLabel, host.kind, host.os])).toEqual([
      [a.hostId, "host-1", "rm-host-1", "paired", "darwin"],
      [b.hostId, "host-2", "rm-host-2", "paired", "linux"],
      [c.hostId, "host-3", "rm-host-3", "paired", null],
    ]);
    expect(countActiveHosts(db)).toBe(3);
    expect(getActiveHost(db, b.hostId)!.name).toBe("host-2");
    expect(findActiveByHardware(db, machine(2).hardwareIdHash)!.id).toBe(b.hostId);
    // Pairing one changed nothing of another.
    expect(findHostByToken(db, a.token)!.id).toBe(a.hostId);
    // Revoking one leaves the others exactly as they were.
    const before = getActiveHost(db, a.hostId);
    revokeHost(db, b.hostId, 9);
    expect(getActiveHost(db, b.hostId)).toBeNull();
    expect(getActiveHost(db, a.hostId)).toEqual(before);
    expect(findActiveByHardware(db, machine(2).hardwareIdHash)).toBeNull();
    expect(countActiveHosts(db)).toBe(2);
  });

  test("a name and a label are each one host's, without regard to case, among hosts that are not revoked", () => {
    const a = create(db, machine(1), pairedAs(1), 1);
    expect(refusal(() => create(db, machine(2), pairedAs(2, { name: "HOST-1" }), 2))).toBe("name_taken");
    expect(refusal(() => create(db, machine(2), pairedAs(2, { deploymentLabel: "RM-Host-1" }), 2))).toBe("label_taken");
    expect(countActiveHosts(db)).toBe(1);
    // A revoked host holds neither any longer.
    revokeHost(db, a.hostId, 3);
    expect(refusal(() => create(db, machine(2), pairedAs(1), 4))).toBeNull();
  });

  test.each([["self-hosted"], ["linux"], ["LINUX"], ["macOS"], ["windows"], ["ARM64"], ["arm"], ["X64"], ["docker-container"], ["tart-vm"], [""], ["has space"]])(
    "the label %p is refused",
    (label) => {
      expect(refusal(() => create(db, machine(1), pairedAs(1, { deploymentLabel: label }), 1))).toBe("label_invalid");
      expect(countActiveHosts(db)).toBe(0);
    }
  );

  test("the unique indexes say the same as the checks, should two pairings race", () => {
    const insert = (id: string, name: string, label: string, hardware: string) =>
      db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, name, deployment_label)
         VALUES (?, 'm', ?, 'm', 'c', 'o', 'arm64', '1', 1, 'op', ?, ?)`,
        [id, hardware, name, label]
      );
    insert("h1", "one", "label-one", "a");
    expect(() => insert("h2", "ONE", "label-two", "b")).toThrow();
    expect(() => insert("h2", "two", "LABEL-ONE", "b")).toThrow();
    expect(() => insert("h2", "two", "label-two", "a")).toThrow();
    insert("h2", "two", "label-two", "b");
  });

  test("renaming and relabelling touch one host, and are refused when another has what is asked", () => {
    const a = create(db, machine(1), pairedAs(1), 1);
    const b = create(db, machine(2), pairedAs(2), 2);
    renameHost(db, a.hostId, "  the studio  ");
    setDeploymentLabel(db, a.hostId, "studio");
    setHostOs(db, a.hostId, "linux");
    expect(getActiveHost(db, a.hostId)).toMatchObject({ name: "the studio", deploymentLabel: "studio", os: "linux" });
    expect(getActiveHost(db, b.hostId)).toMatchObject({ name: "host-2", deploymentLabel: "rm-host-2", os: "darwin" });
    expect(refusal(() => renameHost(db, b.hostId, "The Studio"))).toBe("name_taken");
    expect(refusal(() => setDeploymentLabel(db, b.hostId, "STUDIO"))).toBe("label_taken");
    expect(refusal(() => setDeploymentLabel(db, b.hostId, "linux"))).toBe("label_invalid");
    expect(refusal(() => renameHost(db, b.hostId, " "))).toBe("name_invalid");
    // Its own name and label, in any case, are no conflict.
    expect(refusal(() => assertNameFree(db, "THE STUDIO", a.hostId))).toBeNull();
    expect(refusal(() => assertLabelFree(db, "Studio", a.hostId))).toBeNull();
  });

  test("defaults are the first that is free", () => {
    expect(freeDeploymentLabel(db, "running-man-mac")).toBe("running-man-mac");
    expect(freeHostName(db, "Build Mac")).toBe("Build Mac");
    create(db, machine(1), pairedAs(1, { name: "Build Mac", deploymentLabel: "running-man-mac" }), 1);
    expect(freeDeploymentLabel(db, "running-man-mac")).toBe("running-man-2");
    expect(freeHostName(db, "build mac")).toBe("build mac 2");
    create(db, machine(2), pairedAs(2, { name: "build mac 2", deploymentLabel: "running-man-2" }), 2);
    expect(freeDeploymentLabel(db, "running-man-mac")).toBe("running-man-3");
    expect(freeHostName(db, "Build Mac")).toBe("Build Mac 3");
  });

  test(`a host over the ceiling of ${HOST_CEILING} is refused, and one fewer makes room`, () => {
    const ids: string[] = [];
    for (let n = 1; n <= HOST_CEILING; n++) ids.push(create(db, machine(n), pairedAs(n), n).hostId);
    expect(refusal(() => create(db, machine(99), pairedAs(99), 100))).toBe("host_ceiling");
    expect(countActiveHosts(db)).toBe(HOST_CEILING);
    revokeHost(db, ids[0]!, 101);
    expect(refusal(() => create(db, machine(99), pairedAs(99), 102))).toBeNull();
  });
});

describe("host reports", () => {
  test("store the limit, the inventory and the engine, dated when it was measured", () => {
    const { hostId } = createHost(db, description, "op", 1);
    expect(getCapacity(db, hostId, LINUX_ARM64)).toMatchObject({ enabled: false, target: 1 });
    const facts = nativeFacts().engine;
    const inventory = { ok: true, runners: [{ runnerId: "rnr_a", container: "running" as const }] };
    recordHostReport(db, hostId, { maxRunners: 3, inventory, engine: { measuredAgoMs: 400, facts, errors: [] } }, 1000);
    expect(soleHost(db)).toMatchObject({ maxRunners: 3, inventory, inventoryReportedAt: 1000, engineReportedAt: 600 });
    // The engine is not measured on every poll.
    recordHostReport(db, hostId, { maxRunners: 3, inventory, engine: null }, 2000);
    expect(soleHost(db)!.engine!.facts).toEqual(facts);
    // A worker that reports no limit cannot vouch for an older measurement either.
    recordHostReport(db, hostId, { maxRunners: null, inventory: { ok: false, runners: [] }, engine: null }, 3000);
    expect(soleHost(db)).toMatchObject({ maxRunners: null, engine: null, engineReportedAt: null });
  });
});

describe("reconciliation and revocation columns", () => {
  test("follow the pairing through contact loss, completion and revocation", () => {
    const first = createHost(db, description, "op", 0);
    expect(soleHost(db)!.reconcileState).toBe("required");
    setReconcileState(db, first.hostId, "in_progress", "session-a");
    completeHostReconciliation(db, first.hostId, 10);
    expect(soleHost(db)).toMatchObject({ reconcileState: "complete", reconcileSession: "session-a", checkRequestedAt: 10 });
    setContactLost(db, first.hostId, 100);
    setContactLost(db, first.hostId, 200);
    expect(soleHost(db)).toMatchObject({ contactLostAt: 100, reconcileState: "required" });
    completeHostReconciliation(db, first.hostId, 300);
    markAllReconcileRequired(db);
    expect(soleHost(db)).toMatchObject({ contactLostAt: null, reconcileState: "required" });

    revokeHost(db, first.hostId, 400, "revoked");
    expect(isRevokedToken(db, first.token)!.id).toBe(first.hostId);
    const second = createHost(db, description, "op", 500);
    expect([...findEarlierPairings(db, description.hardwareIdHash)]).toEqual([first.hostId]);
    revokeHost(db, second.hostId, 600);
    expect(isRevokedToken(db, second.token)).toBeNull();
  });
});
