import { describe, expect, test } from "bun:test";
import { createHost } from "./hosts";
import { completeReconciliation, createReconciliation, getReconciliation, latestReconciliation, recordDecisions } from "./reconciliations";
import { openDatabase } from "./schema";

function db() {
  const database = openDatabase(":memory:");
  const { hostId } = createHost(
    database,
    { displayName: "m", hardwareIdHash: "h", model: "m", chip: "c", osVersion: "o", hwArch: "arm64", workerVersion: "0.4.0" },
    "op",
    1
  );
  return { database, input: { hostId, sessionId: "s", cause: "start", inventoryOk: true } };
}

const decision = { runnerId: "rnr_a", item: "container" as const, action: "remove" as const, reason: "the runner has ended", done: null };

describe("reconciliations", () => {
  test("at most one is open per host, and a superseded one cannot be completed", () => {
    const { database, input } = db();
    const first = createReconciliation(database, input, 10);
    const second = createReconciliation(database, input, 20);
    expect(getReconciliation(database, first.id)!.state).toBe("superseded");
    expect(completeReconciliation(database, first.id, [], 30)).toBe(false);
    recordDecisions(database, second.id, { state: "in_progress", decisions: [decision], unrecognised: { containers: [], registrations: [] } });
    expect(latestReconciliation(database, input.hostId)!.decisions).toEqual([decision]);
    expect(completeReconciliation(database, second.id, [{ ...decision, done: true }], 30)).toBe(true);
    expect(completeReconciliation(database, second.id, [], 31)).toBe(false);
    expect(getReconciliation(database, second.id)).toMatchObject({ state: "complete", completedAt: 30, decisions: [{ done: true }] });
  });
});
