import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { listRunnerEvents } from "./events";
import { createHost } from "./hosts";
import { machine, pairedAs } from "../../tests/hosts";
import { knownOffering, LINUX_ARM64 } from "../../shared/offerings";
import {
  claimLaunchTicket,
  createRunner,
  listActiveRunners,
  listSlotRunners,
  getRunner,
  LAUNCH_TTL_MS,
  ticketText,
  listEndedRunners,
  transition,
  updateRunner,
} from "./runners";

let db: Database;
let hostId: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  hostId = createHost(db, machine(1), pairedAs(1), 0).hostId;
});

const make = (id: string, now = 100) =>
  createRunner(
    db,
    {
      id,
      name: id,
      hostId,
      repoId: 1,
      repoFullName: "o/r",
      labels: ["self-hosted", "linux", "ARM64", "x"],
      offering: knownOffering(LINUX_ARM64)!,
      imageRef: "img",
      launchId: "ticket",
      createdBy: "op",
      startCause: "fill",
    },
    now
  );

describe("runners", () => {
  test("an offering that needs longer than two minutes to be made ready is given the ticket it asks for, and no other is", () => {
    const slow = createRunner(
      db,
      { id: "slow", name: "slow", hostId, repoId: 1, repoFullName: "o/r", labels: ["self-hosted"], offering: { ...knownOffering(LINUX_ARM64)!, launchTtlMs: 10 * 60_000 }, imageRef: "img", launchId: "t2", createdBy: "op", startCause: "fill" },
      100
    );
    expect(slow.launchExpiresAt).toBe(100 + 10 * 60_000);
    expect(make("usual").launchExpiresAt).toBe(100 + LAUNCH_TTL_MS);
    // What is said when a ticket runs out names the ticket the runner had, not two minutes for everyone.
    expect(ticketText(slow)).toBe("10 minutes");
    expect(ticketText(getRunner(db, "usual")!)).toBe("2 minutes");
  });

  test("are created requested with a 2-minute ticket and the fixed offering", () => {
    const runner = make("r1");
    expect(runner).toMatchObject({
      state: "requested",
      runnerOs: "linux",
      runnerArch: "arm64",
      executionMethod: "docker-container",
      labels: ["self-hosted", "linux", "ARM64", "x"],
      launchExpiresAt: 100 + LAUNCH_TTL_MS,
      launchClaimedAt: null,
      containerRemoved: null,
      registrationRetired: null,
    });
    expect(listRunnerEvents(db, "r1").map((e) => e.type)).toEqual(["requested"]);
  });

  test("lists several active runners, and the slots still occupied", () => {
    make("r1");
    make("r2", 200);
    make("r3", 300);
    expect(listActiveRunners(db, hostId).map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
    expect(listActiveRunners(db, "other")).toEqual([]);
    transition(db, "r1", ["requested"], "failed", 400, { event: "failed" });
    transition(db, "r2", ["requested"], "finished", 500, { patch: { containerRemoved: true } });
    expect(listActiveRunners(db).map((r) => r.id)).toEqual(["r3"]);
    // r1 ended, but nothing confirmed its container gone.
    expect(listSlotRunners(db, hostId).map((r) => r.id)).toEqual(["r1", "r3"]);
    expect(listEndedRunners(db).map((r) => r.id)).toEqual(["r2", "r1"]);
  });

  test("remembers why it was started and when its state last changed", () => {
    expect(make("r1", 100)).toMatchObject({ startCause: "fill", stateChangedAt: 100, retireRequestedAt: null, processExitCode: null });
    transition(db, "r1", ["requested"], "verifying", 250);
    updateRunner(db, "r1", { retireRequestedAt: 260, retireReason: "drain" }, 260);
    expect(getRunner(db, "r1")).toMatchObject({ stateChangedAt: 250, retireRequestedAt: 260, retireReason: "drain" });
  });

  test("guard transitions and record events only when they happen", () => {
    make("r1");
    expect(transition(db, "r1", ["waiting"], "busy", 200, { event: "busy" })).toBe(false);
    expect(getRunner(db, "r1")!.state).toBe("requested");
    expect(transition(db, "r1", ["requested"], "verifying", 200)).toBe(true);
    expect(transition(db, "r1", ["verifying"], "finished", 250)).toBe(true);
    expect(getRunner(db, "r1")!.endedAt).toBe(250);
    expect(listRunnerEvents(db, "r1").map((e) => e.type)).toEqual(["requested"]);
  });

  test("claim the launch ticket once, only before expiry and with the right id", () => {
    make("r1");
    expect(claimLaunchTicket(db, "r1", "wrong", 101)).toBe(false);
    expect(claimLaunchTicket(db, "r1", "ticket", 100 + LAUNCH_TTL_MS)).toBe(false);
    expect(claimLaunchTicket(db, "r1", "ticket", 101)).toBe(true);
    expect(claimLaunchTicket(db, "r1", "ticket", 102)).toBe(false);
  });

  test("round-trip booleans and JSON", () => {
    make("r1");
    updateRunner(db, "r1", { containerRemoved: false, registrationRetired: true, contactLost: true }, 5);
    expect(getRunner(db, "r1")).toMatchObject({ containerRemoved: false, registrationRetired: true, contactLost: true });
  });
});

describe("recovery columns", () => {
  test("start empty and round-trip", () => {
    const runner = make("r1");
    expect(runner).toMatchObject({ jobInterruptedAt: null, interruptionCause: null, jobMayBeInterrupted: false, adoptedAt: null, lastConfirmedAt: null });
    updateRunner(db, "r1", { jobInterruptedAt: 5, interruptionCause: "mac_sleep", jobMayBeInterrupted: true, adoptedAt: 6, lastConfirmedAt: 7 }, 8);
    expect(getRunner(db, "r1")).toMatchObject({
      jobInterruptedAt: 5,
      interruptionCause: "mac_sleep",
      jobMayBeInterrupted: true,
      adoptedAt: 6,
      lastConfirmedAt: 7,
    });
  });
});
