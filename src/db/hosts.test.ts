import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { LINUX_ARM64 } from "../../shared/offerings";
import { machine, pairedAs } from "../../tests/hosts";
import { createPairingCode } from "./pairing";
import {
  assertExtraLabelsUsable,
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
  setExtraLabels,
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

  describe("extra labels", () => {
    const usable = (id: string, labels: string[], destinationLabels: string[] = [], ownLabel?: string) =>
      refusal(() => assertExtraLabelsUsable(db, id, labels, { destinationLabels, ownLabel: ownLabel ?? getActiveHost(db, id)!.deploymentLabel, now: 10 }));

    test("a host has none until it is given some; they are kept in the order given, and several hosts may have the same one", () => {
      const a = create(db, machine(1), pairedAs(1), 1);
      const b = create(db, machine(2), pairedAs(2), 2);
      expect(getActiveHost(db, a.hostId)!.extraLabels).toEqual([]);
      expect(usable(a.hostId, ["team-ci", "gpu"])).toBeNull();
      setExtraLabels(db, a.hostId, ["team-ci", "gpu"]);
      // The same label on another host, in another letter case: that is what extra labels are for.
      expect(usable(b.hostId, ["Team-CI"])).toBeNull();
      setExtraLabels(db, b.hostId, ["Team-CI"]);
      expect(getActiveHost(db, a.hostId)).toMatchObject({ deploymentLabel: "rm-host-1", extraLabels: ["team-ci", "gpu"] });
      expect(getActiveHost(db, b.hostId)).toMatchObject({ deploymentLabel: "rm-host-2", extraLabels: ["Team-CI"] });
    });

    test.each([["self-hosted"], ["LINUX"], ["macOS"], ["windows"], ["arm64"], ["ARM"], ["X64"], ["docker-container"], ["tart-vm"], ["ubuntu-latest"], ["macos-15"], ["Windows-2022"], [""], ["has space"], ["x".repeat(65)]])(
      "the extra label %p is refused",
      (label) => {
        const a = create(db, machine(1), pairedAs(1), 1);
        expect(usable(a.hostId, ["fine", label])).toBe("extra_labels_invalid");
      }
    );

    test("at most eight, and none twice in any letter case", () => {
      const a = create(db, machine(1), pairedAs(1), 1);
      const eight = Array.from({ length: 8 }, (_, index) => `extra-${index}`);
      expect(usable(a.hostId, eight)).toBeNull();
      expect(usable(a.hostId, [...eight, "one-more"])).toBe("extra_labels_invalid");
      expect(usable(a.hostId, ["team-ci", "TEAM-CI"])).toBe("extra_labels_invalid");
    });

    test("never the own label of any host, this one's included, in any letter case; a revoked host's is free", () => {
      const a = create(db, machine(1), pairedAs(1), 1);
      const b = create(db, machine(2), pairedAs(2), 2);
      expect(usable(a.hostId, ["RM-Host-2"])).toBe("extra_label_taken");
      expect(usable(a.hostId, ["rm-host-1"])).toBe("extra_label_taken");
      // The label this host is about to have counts, and the one it is about to give up does not.
      expect(usable(a.hostId, ["studio"], [], "Studio")).toBe("extra_label_taken");
      expect(usable(a.hostId, ["rm-host-1"], [], "studio")).toBeNull();
      revokeHost(db, b.hostId, 3);
      expect(usable(a.hostId, ["rm-host-2"])).toBeNull();
    });

    test("never the label a pairing still open has promised its host, until that pairing lapses", () => {
      const a = create(db, machine(1), pairedAs(1), 1);
      const { expiresAt } = createPairingCode(db, "op", 5, { name: null, deploymentLabel: "rack" });
      expect(usable(a.hostId, ["Rack"])).toBe("extra_label_taken");
      expect(refusal(() => assertExtraLabelsUsable(db, a.hostId, ["rack"], { destinationLabels: [], ownLabel: "rm-host-1", now: expiresAt }))).toBeNull();
    });

    test("never a label of a cloud destination", () => {
      const a = create(db, machine(1), pairedAs(1), 1);
      expect(usable(a.hostId, ["provider-a-4vcpu"], ["Provider-A-4vcpu", "big"])).toBe("extra_labels_invalid");
      expect(usable(a.hostId, ["team-ci"], ["provider-a-4vcpu"])).toBeNull();
    });

    test("an own label may not be what any other host has as an extra label, at pairing or on a change; the default skips it", () => {
      const a = create(db, machine(1), pairedAs(1), 1);
      const b = create(db, machine(2), pairedAs(2), 2);
      setExtraLabels(db, a.hostId, ["team-ci", "running-man-2"]);
      expect(refusal(() => create(db, machine(3), pairedAs(3, { deploymentLabel: "Team-CI" }), 3))).toBe("label_taken");
      expect(refusal(() => setDeploymentLabel(db, b.hostId, "team-ci"))).toBe("label_taken");
      expect(refusal(() => assertLabelFree(db, "team-ci"))).toBe("label_taken");
      // Its own extra labels are for whoever changes it to weigh: they may be changing in the same request.
      expect(refusal(() => assertLabelFree(db, "team-ci", a.hostId))).toBeNull();
      expect(freeDeploymentLabel(db, "team-ci")).toBe("running-man-3");
      // A revoked host's extra labels hold nothing.
      revokeHost(db, a.hostId, 4);
      expect(refusal(() => setDeploymentLabel(db, b.hostId, "team-ci"))).toBeNull();
    });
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
