import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { listRunnerEvents } from "./events";
import { createHost } from "./hosts";
import {
  claimLaunchTicket,
  createRunner,
  getActiveRunner,
  getRunner,
  LAUNCH_TTL_MS,
  listEndedRunners,
  transition,
  updateRunner,
} from "./runners";

let db: Database;
let hostId: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  hostId = createHost(
    db,
    { displayName: "m", hardwareIdHash: "h", model: "m", chip: "c", osVersion: "o", hwArch: "arm64", workerVersion: "1" },
    "op",
    0
  ).hostId;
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
      imageRef: "img",
      launchId: "ticket",
      createdBy: "op",
    },
    now
  );

describe("runners", () => {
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

  test("allow only one non-terminal runner", () => {
    make("r1");
    expect(() => make("r2")).toThrow();
    transition(db, "r1", ["requested"], "failed", 200, { event: "failed" });
    make("r2", 300);
    expect(getActiveRunner(db)!.id).toBe("r2");
    expect(listEndedRunners(db).map((r) => r.id)).toEqual(["r1"]);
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
