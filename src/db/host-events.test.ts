import { describe, expect, test } from "bun:test";
import { appendHostEvent, contactEpisodes, listHostEvents } from "./host-events";
import { createHost } from "./hosts";
import { openDatabase } from "./schema";

function db() {
  const database = openDatabase(":memory:");
  const { hostId } = createHost(
    database,
    { displayName: "m", hardwareIdHash: "h", model: "m", chip: "c", osVersion: "o", hwArch: "arm64", workerVersion: "0.4.0" },
    "op",
    1
  );
  return { database, hostId };
}

describe("host events", () => {
  test("appends through the redaction guard and lists oldest first", () => {
    const { database, hostId } = db();
    appendHostEvent(database, hostId, "server_started", 5, { note: "ghs_abcdefghij" });
    appendHostEvent(database, hostId, "revoked", 6, { by: "op" });
    expect(listHostEvents(database, hostId).map((e) => [e.type, e.detail])).toEqual([
      ["server_started", { note: "[redacted]" }],
      ["revoked", { by: "op" }],
    ]);
    expect(listHostEvents(database, hostId, { limit: 1 })[0]!.type).toBe("revoked");
    expect(() => appendHostEvent(database, hostId, "revoked", 7, { token: "x" })).toThrow();
  });

  test("groups a loss, a return and a reconciliation into one episode, newest first", () => {
    const { database, hostId } = db();
    const counts = { kept: 2, ended: 0, interrupted: 0, removed: 0, withdrawn: 0, cancelled: 0, left: 0 };
    // A reconciliation with no loss before it is no episode.
    appendHostEvent(database, hostId, "reconciled", 1, { reconciliationId: "rec_0", ...counts });
    appendHostEvent(database, hostId, "contact_lost", 100, { lastSeenAt: 40 });
    appendHostEvent(database, hostId, "contact_restored", 200, { offlineMs: 160, cause: "wake", causeSource: "mac" });
    appendHostEvent(database, hostId, "reconciled", 201, { reconciliationId: "rec_1", ...counts });
    appendHostEvent(database, hostId, "contact_lost", 500, { lastSeenAt: 450 });
    expect(contactEpisodes(database, hostId)).toEqual([
      { lostAt: 450, restoredAt: null, offlineMs: null, cause: "unknown", causeSource: "server", reconciliation: null },
      { lostAt: 40, restoredAt: 200, offlineMs: 160, cause: "wake", causeSource: "mac", reconciliation: counts },
    ]);
    expect(contactEpisodes(database, hostId, 1)).toHaveLength(1);
  });
});
