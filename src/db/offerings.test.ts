import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { LINUX_ARM64, LINUX_X64 } from "../../shared/offerings";
import type { ParsedOffering } from "../../shared/protocol";
import { MAX_OFFERINGS } from "../../shared/protocol";
import { machine, pairedAs } from "../../tests/hosts";
import { createHost } from "./hosts";
import { getOffering, impliedOffering, listOfferings, redactMeasured, replaceOfferings } from "./offerings";
import { openDatabase } from "./schema";

let db: Database;
let hostId: string;
let other: string;

const report = (os: string, arch: string, method: string, extra: Partial<ParsedOffering> = {}): ParsedOffering => ({
  os,
  arch,
  method,
  max: null,
  measuredAgoMs: 0,
  evidence: {},
  ...extra,
});
const DOCKER = report("linux", "arm64", "docker-container");
const TART = report("macos", "arm64", "tart-vm");
const keys = (id = hostId) => listOfferings(db, id).map((o) => [o.offering, o.source, o.withdrawnAt]);

beforeEach(() => {
  db = openDatabase(":memory:");
  hostId = createHost(db, machine(1), pairedAs(1), 1).hostId;
  other = createHost(db, machine(2), pairedAs(2), 1).hostId;
});

describe("what a host reports replaces what it offered", () => {
  test("reported offerings are stored as the host named them, known to this release or not", () => {
    const changes = replaceOfferings(db, hostId, [DOCKER, TART], 100);
    expect(changes).toEqual({ added: [LINUX_ARM64, "macos/arm64/tart-vm"], withdrawn: [], restored: [], maxChanged: [] });
    expect(keys()).toEqual([
      [LINUX_ARM64, "reported", null],
      ["macos/arm64/tart-vm", "reported", null],
    ]);
    expect(getOffering(db, hostId, "macos/arm64/tart-vm")).toMatchObject({ os: "macos", arch: "arm64", method: "tart-vm", firstReportedAt: 100, lastReportedAt: 100 });
    // Another host's set is its own.
    expect(keys(other)).toEqual([]);
  });

  test("one that is no longer listed is withdrawn, kept, and restored when it is listed again", () => {
    replaceOfferings(db, hostId, [DOCKER, TART], 100);
    expect(replaceOfferings(db, hostId, [TART], 200)).toMatchObject({ added: [], withdrawn: [LINUX_ARM64], restored: [] });
    expect(keys()).toEqual([
      [LINUX_ARM64, "reported", 200],
      ["macos/arm64/tart-vm", "reported", null],
    ]);
    // Reported again without it: the time of withdrawal is the first, not the latest.
    expect(replaceOfferings(db, hostId, [TART], 250).withdrawn).toEqual([]);
    expect(getOffering(db, hostId, LINUX_ARM64)!.withdrawnAt).toBe(200);
    expect(replaceOfferings(db, hostId, [DOCKER, TART], 300)).toMatchObject({ added: [], withdrawn: [], restored: [LINUX_ARM64] });
    expect(getOffering(db, hostId, LINUX_ARM64)).toMatchObject({ withdrawnAt: null, firstReportedAt: 100, lastReportedAt: 300 });
  });

  test("an empty report withdraws everything and removes nothing", () => {
    replaceOfferings(db, hostId, [DOCKER], 100);
    expect(replaceOfferings(db, hostId, [], 200).withdrawn).toEqual([LINUX_ARM64]);
    expect(keys()).toEqual([[LINUX_ARM64, "reported", 200]]);
  });

  test("an offering's own maximum is stored with when it was measured, and a change is named", () => {
    replaceOfferings(db, hostId, [report("linux", "arm64", "docker-container", { max: 2, measuredAgoMs: 40 })], 100);
    expect(getOffering(db, hostId, LINUX_ARM64)).toMatchObject({ offeringMax: 2, offeringMaxReportedAt: 60 });
    expect(replaceOfferings(db, hostId, [report("linux", "arm64", "docker-container", { max: 2 })], 200).maxChanged).toEqual([]);
    expect(replaceOfferings(db, hostId, [report("linux", "arm64", "docker-container", { max: 1 })], 300).maxChanged).toEqual([LINUX_ARM64]);
    expect(replaceOfferings(db, hostId, [DOCKER], 400).maxChanged).toEqual([LINUX_ARM64]);
    expect(getOffering(db, hostId, LINUX_ARM64)).toMatchObject({ offeringMax: null, offeringMaxReportedAt: null });
  });

  test("a host never has more than eight, and the same one twice is one", () => {
    const many = Array.from({ length: MAX_OFFERINGS + 3 }, (_, i) => report("linux", "arm64", `method-${i}`));
    replaceOfferings(db, hostId, many, 100);
    expect(listOfferings(db, hostId)).toHaveLength(MAX_OFFERINGS);
    replaceOfferings(db, other, [DOCKER, DOCKER, TART], 100);
    expect(keys(other).map(([key]) => key)).toEqual([LINUX_ARM64, "macos/arm64/tart-vm"]);
  });
});

describe("a worker older than 0.6.0", () => {
  test("has exactly the implied one: Linux ARM64 in a container, once", () => {
    expect(impliedOffering(db, hostId, 100)).toBe(true);
    expect(impliedOffering(db, hostId, 200)).toBe(false);
    expect(keys()).toEqual([[LINUX_ARM64, "implied", null]]);
    expect(getOffering(db, hostId, LINUX_ARM64)).toMatchObject({ os: "linux", arch: "arm64", method: "docker-container", firstReportedAt: 100, offeringMax: null, measured: {} });
    expect(listOfferings(db, hostId).some((o) => o.offering === LINUX_X64)).toBe(false);
  });

  test("once the worker is updated and reports it, the same row becomes reported", () => {
    impliedOffering(db, hostId, 100);
    expect(replaceOfferings(db, hostId, [DOCKER], 200)).toEqual({ added: [], withdrawn: [], restored: [], maxChanged: [] });
    expect(keys()).toEqual([[LINUX_ARM64, "reported", null]]);
    expect(getOffering(db, hostId, LINUX_ARM64)!.firstReportedAt).toBe(100);
  });
});

describe("the measurements behind an offering (host_offerings.measured)", () => {
  const TOKEN = `ghp_${"a".repeat(36)}`;

  test("pass the redaction guard before they are stored", () => {
    replaceOfferings(db, hostId, [report("linux", "arm64", "docker-container", { evidence: { engine: "linux/aarch64", note: `token ${TOKEN}`, auth: "Bearer abcdefghijklmnopqrstuvwxyz012345" } })], 100);
    const stored = JSON.stringify(getOffering(db, hostId, LINUX_ARM64)!.measured);
    expect(stored).toContain("linux/aarch64");
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    const raw = db.query("SELECT measured FROM host_offerings WHERE host_id = ?").get(hostId) as { measured: string };
    expect(raw.measured).not.toContain(TOKEN);
  });

  test("are cut at 2 KB by dropping whole entries from the end, and stay valid JSON", () => {
    const evidence = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`fact-${String(i).padStart(2, "0")}`, "measured value ".repeat(20)]));
    const text = redactMeasured(evidence);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(2048);
    const kept = JSON.parse(text) as Record<string, string>;
    expect(Object.keys(kept)).toEqual(Object.keys(evidence).slice(0, Object.keys(kept).length));
    expect(Object.keys(kept).length).toBeGreaterThan(3);
    expect(Object.values(kept).every((value) => value === "measured value ".repeat(20))).toBe(true);
    // One value that alone is too long keeps its start.
    const one = JSON.parse(redactMeasured({ big: "one two ".repeat(700) })) as Record<string, string>;
    expect(one.big).toHaveLength(1000);
    expect(redactMeasured({})).toBe("{}");
  });
});
