import { describe, expect, test } from "bun:test";
import { VALUE_LIMIT } from "../../shared/cloud";
import { labelsOf, LINUX_ARM64 } from "../../shared/offerings";
import {
  CloudInputError,
  createDestination,
  getCloudSettings,
  getDestination,
  listDestinations,
  removeDestination,
  setBudget,
  setUsageCredential,
  setVariableName,
  storeFailedReading,
  storeGoodReading,
  updateDestination,
  usageCredentialSealed,
  validateExcludedSkus,
} from "./cloud";
import { openDatabase } from "./schema";

/** One host, one offering: the one own label set of an upgraded installation. */
const OWN = [labelsOf(LINUX_ARM64, "running-man-mac")];
const provider = (name: string, labels: string[] = [`${name}-label`]) => ({ name, kind: "provider", labels, declaredArch: "arm64" });

function refusal(run: () => unknown): { code: string; field: string; reason: string; status: number } {
  try {
    run();
  } catch (error) {
    if (error instanceof CloudInputError) return { code: error.code, field: error.field, reason: error.reason, status: error.status };
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("cloud settings", () => {
  test("start with the default name, nothing read and no budget", () => {
    expect(getCloudSettings(openDatabase(":memory:"))).toMatchObject({
      variableName: "RUNNING_MAN_RUNS_ON",
      readingAt: null,
      readingAccess: "unknown",
      goodAt: null,
      pending: null,
      switchBackAt: null,
      budgetTotalMicros: null,
      thresholds: [50, 80, 100],
      budgetAction: "warn",
      githubUsageVia: "none",
      githubTokenConfigured: false,
    });
  });

  test("a failed attempt leaves the last good reading where it was", () => {
    const db = openDatabase(":memory:");
    storeGoodReading(db, 1_000, { value: '["a"]', updatedAt: 900 });
    storeFailedReading(db, 2_000, "github_unreachable");
    expect(getCloudSettings(db)).toMatchObject({
      readingAt: 2_000,
      readingOk: false,
      readingError: "github_unreachable",
      goodAt: 1_000,
      goodPresent: true,
      goodValue: '["a"]',
      goodGithubUpdatedAt: 900,
    });
    storeGoodReading(db, 3_000, null);
    expect(getCloudSettings(db)).toMatchObject({ readingOk: true, readingError: null, goodAt: 3_000, goodPresent: false, goodValue: null });
  });

  test("a value is kept masked and cut at the limit, and says that it was cut", () => {
    const db = openDatabase(":memory:");
    storeGoodReading(db, 1, { value: `["x"] ghp_${"a".repeat(36)}`, updatedAt: null });
    expect(getCloudSettings(db).goodValue).toBe('["x"] [redacted]');
    storeGoodReading(db, 2, { value: "x, ".repeat(3000), updatedAt: null });
    const settings = getCloudSettings(db);
    expect(settings.goodValue).toHaveLength(VALUE_LIMIT);
    expect(settings.goodTruncated).toBe(true);
  });

  test.each([["1ABC"], ["GITHUB_X"], ["github_x"], ["A-B"], [""], ["A".repeat(101)], [42]])("refuses the variable name %p", (name) => {
    const db = openDatabase(":memory:");
    expect(refusal(() => setVariableName(db, name, "alice", 1))).toMatchObject({ code: "invalid_variable_name", field: "name", status: 422 });
    expect(getCloudSettings(db).variableName).toBe("RUNNING_MAN_RUNS_ON");
  });

  test("accepts a valid variable name", () => {
    const db = openDatabase(":memory:");
    expect(setVariableName(db, "MY_RUNS_ON_2", "alice", 5)).toBe("MY_RUNS_ON_2");
    expect(getCloudSettings(db)).toMatchObject({ variableName: "MY_RUNS_ON_2", updatedBy: "alice", updatedAt: 5 });
  });

  test("each budget field is refused with its name", () => {
    const db = openDatabase(":memory:");
    expect(refusal(() => setBudget(db, { totalMicros: -1 }, "a", 1))).toMatchObject({ code: "invalid_budget", field: "totalMicros" });
    expect(refusal(() => setBudget(db, { totalMicros: 1.5 }, "a", 1))).toMatchObject({ field: "totalMicros" });
    for (const thresholds of [[], [0], [101], [80, 50], [50, 50], [1, 2, 3, 4, 5, 6], [50.5], "50"]) {
      expect(refusal(() => setBudget(db, { thresholds }, "a", 1))).toMatchObject({ code: "invalid_budget", field: "thresholds" });
    }
    expect(refusal(() => setBudget(db, { action: "cap" }, "a", 1))).toMatchObject({ field: "action" });
    expect(refusal(() => setBudget(db, { comparisonDestinationId: "dst_none" }, "a", 1))).toMatchObject({ field: "comparisonDestinationId", reason: "unknown_destination" });
    expect(getCloudSettings(db)).toMatchObject({ budgetTotalMicros: null, thresholds: [50, 80, 100], budgetAction: "warn" });
  });

  test("a budget change writes only the fields sent and says what changed", () => {
    const db = openDatabase(":memory:");
    const id = createDestination(db, provider("p"), OWN, "alice", 1).id;
    const change = setBudget(db, { totalMicros: 20_000_000, thresholds: [75, 100], action: "switch_back", comparisonDestinationId: id }, "alice", 9);
    expect(change.before).toMatchObject({ totalMicros: null, action: "warn" });
    expect(change.after).toEqual({ totalMicros: 20_000_000, thresholds: [75, 100], action: "switch_back", comparisonDestinationId: id });
    setBudget(db, { totalMicros: null }, "alice", 10);
    expect(getCloudSettings(db)).toMatchObject({ budgetTotalMicros: null, thresholds: [75, 100], budgetAction: "switch_back", comparisonDestinationId: id });
  });

  test("a removed destination cannot be the comparison, and stops being it", () => {
    const db = openDatabase(":memory:");
    const id = createDestination(db, provider("p"), OWN, "alice", 1).id;
    setBudget(db, { comparisonDestinationId: id }, "alice", 2);
    removeDestination(db, id, "alice", 3);
    expect(getCloudSettings(db).comparisonDestinationId).toBeNull();
    expect(refusal(() => setBudget(db, { comparisonDestinationId: id }, "alice", 4))).toMatchObject({ field: "comparisonDestinationId" });
  });

  test("excluded categories are a list of different names", () => {
    expect(validateExcludedSkus(["Actions Linux"])).toEqual(["Actions Linux"]);
    for (const bad of ["x", [""], ["a", "A"], [1], Array.from({ length: 51 }, (_, i) => `s${i}`)]) {
      expect(refusal(() => validateExcludedSkus(bad))).toMatchObject({ code: "invalid_usage_source", field: "excludedSkus" });
    }
  });
});

describe("destinations", () => {
  test("a destination is created with what was declared and nothing assumed", () => {
    const db = openDatabase(":memory:");
    const created = createDestination(db, { ...provider("Provider A", ["big-arm"]), rateMicrosPerMinute: 2_500, budgetMicros: 10_000_000, included: { kind: "minutes", value: 3000 } }, OWN, "alice", 7);
    expect(created).toMatchObject({
      name: "Provider A",
      kind: "provider",
      labels: ["big-arm"],
      declaredArch: "arm64",
      rateMicrosPerMinute: 2_500,
      budgetMicros: 10_000_000,
      included: { kind: "minutes", value: 3000 },
      usageSource: "none",
      usageUrl: null,
      credentialConfigured: false,
      createdBy: "alice",
      createdAt: 7,
      removedAt: null,
    });
    expect(created.id).toMatch(/^dst_/);
    expect(createDestination(db, { name: "GH", kind: "github_hosted", labels: ["some-label"], declaredArch: "unstated" }, OWN, "alice", 8).usageSource).toBe("github_billing");
  });

  test.each([
    ["name", { name: "" }, "length"],
    ["name", { name: "x".repeat(41) }, "length"],
    ["kind", { kind: "cloud" }, "unknown"],
    ["labels", { labels: [] }, "count"],
    ["labels", { labels: Array.from({ length: 11 }, (_, i) => `l${i}`) }, "count"],
    ["labels", { labels: ["has space"] }, "form"],
    ["labels", { labels: ["a", "A"] }, "duplicate"],
    ["labels", { labels: "a" }, "count"],
    ["declaredArch", { declaredArch: "riscv" }, "unknown"],
    ["declaredArch", { declaredArch: undefined }, "unknown"],
    ["rateMicrosPerMinute", { rateMicrosPerMinute: -1 }, "range"],
    ["rateMicrosPerMinute", { rateMicrosPerMinute: 100_000_001 }, "range"],
    ["rateMicrosPerMinute", { rateMicrosPerMinute: 0.5 }, "range"],
    ["budgetMicros", { budgetMicros: -5 }, "not_an_amount"],
    ["included", { included: { kind: "hours", value: 1 } }, "unknown"],
    ["included", { included: { kind: "minutes", value: -1 } }, "value"],
    ["included", { included: { kind: "amount" } }, "value"],
  ])("refuses a bad %s", (field, change, reason) => {
    const db = openDatabase(":memory:");
    const input = { ...provider("p"), ...change };
    if ("declaredArch" in change && change.declaredArch === undefined) delete (input as Record<string, unknown>).declaredArch;
    expect(refusal(() => createDestination(db, input, OWN, "alice", 1))).toMatchObject({ code: "invalid_destination", field, reason, status: 422 });
    expect(listDestinations(db)).toEqual([]);
  });

  test("the usage source must fit the kind, and an address must be https with no credentials in it", () => {
    const db = openDatabase(":memory:");
    const refuse = (change: Record<string, unknown>) => refusal(() => createDestination(db, { ...provider("p"), ...change }, OWN, "alice", 1));
    expect(refuse({ usageSource: "github_billing" })).toMatchObject({ code: "invalid_usage_source", field: "usageSource", reason: "kind_mismatch" });
    expect(refuse({ kind: "github_hosted", usageSource: "manual" })).toMatchObject({ field: "usageSource", reason: "kind_mismatch" });
    expect(refuse({ usageSource: "webhook" })).toMatchObject({ field: "usageSource", reason: "unknown" });
    for (const usageUrl of ["http://usage.example.com/u", "https://user:pw@usage.example.com/u", "ftp://x", "not a url", `https://e.example/${"a".repeat(500)}`, undefined]) {
      expect(refuse({ usageSource: "http_json", usageUrl })).toMatchObject({ code: "invalid_usage_source", field: "usageUrl" });
    }
    const made = createDestination(db, { ...provider("p"), usageSource: "http_json", usageUrl: "https://usage.example.com/u" }, OWN, "alice", 1);
    expect(made).toMatchObject({ usageSource: "http_json", usageUrl: "https://usage.example.com/u" });
    // An address is kept only with the source that uses it.
    expect(updateDestination(db, made.id, { usageSource: "manual" }, OWN, "alice", 2).after).toMatchObject({ usageSource: "manual", usageUrl: null });
  });

  test("labels equal to the own runners' or to another destination's are refused, whatever their order or case", () => {
    const db = openDatabase(":memory:");
    expect(refusal(() => createDestination(db, provider("p", ["ARM64", "linux", "RUNNING-MAN-MAC", "Self-Hosted"]), OWN, "alice", 1))).toMatchObject({
      field: "labels",
      reason: "not_distinct",
    });
    createDestination(db, provider("one", ["big", "arm"]), OWN, "alice", 1);
    expect(refusal(() => createDestination(db, provider("two", ["ARM", "Big"]), OWN, "alice", 2))).toMatchObject({ field: "labels", reason: "not_distinct" });
    expect(refusal(() => createDestination(db, provider("ONE", ["other"]), OWN, "alice", 2))).toMatchObject({ field: "name", reason: "not_unique" });
    // A subset or a superset is another request and is allowed.
    expect(createDestination(db, provider("three", ["big"]), OWN, "alice", 3).labels).toEqual(["big"]);
  });

  test("one GitHub-hosted destination and at most eight providers", () => {
    const db = openDatabase(":memory:");
    createDestination(db, { name: "GH", kind: "github_hosted", labels: ["gh"], declaredArch: "arm64" }, OWN, "alice", 1);
    expect(refusal(() => createDestination(db, { name: "GH2", kind: "github_hosted", labels: ["gh2"], declaredArch: "arm64" }, OWN, "alice", 2))).toMatchObject({
      code: "destination_limit",
      status: 409,
    });
    for (let index = 0; index < 8; index++) createDestination(db, provider(`p${index}`), OWN, "alice", 3 + index);
    expect(refusal(() => createDestination(db, provider("p8"), OWN, "alice", 20))).toMatchObject({ code: "destination_limit", status: 409 });
    // Removing one makes room again.
    removeDestination(db, listDestinations(db).find((entry) => entry.name === "p0")!.id, "alice", 21);
    expect(createDestination(db, provider("p8"), OWN, "alice", 22).name).toBe("p8");
  });

  test("an update keeps what is not sent, and the kind cannot change", () => {
    const db = openDatabase(":memory:");
    const made = createDestination(db, { ...provider("p", ["l1"]), rateMicrosPerMinute: 100 }, OWN, "alice", 1);
    const { before, after } = updateDestination(db, made.id, { name: "renamed", rateMicrosPerMinute: null }, OWN, "bob", 5);
    expect(before.name).toBe("p");
    expect(after).toMatchObject({ name: "renamed", labels: ["l1"], rateMicrosPerMinute: null, updatedBy: "bob", updatedAt: 5, createdBy: "alice" });
    expect(refusal(() => updateDestination(db, made.id, { kind: "github_hosted" }, OWN, "bob", 6))).toMatchObject({ field: "kind", reason: "immutable" });
    // Its own labels and name are not "another destination's".
    expect(updateDestination(db, made.id, { labels: ["L1"], name: "RENAMED" }, OWN, "bob", 7).after.labels).toEqual(["L1"]);
  });

  test("a credential goes when the address or the source changes, and never comes back in a destination", () => {
    const db = openDatabase(":memory:");
    const made = createDestination(db, { ...provider("p"), usageSource: "http_json", usageUrl: "https://usage.example.com/a" }, OWN, "alice", 1);
    setUsageCredential(db, made.id, "sealed-form", "alice", 2);
    const stored = getDestination(db, made.id)!;
    expect(stored).toMatchObject({ credentialConfigured: true, credentialSavedBy: "alice", credentialSavedAt: 2 });
    expect(JSON.stringify(stored)).not.toContain("sealed-form");
    expect(usageCredentialSealed(db, made.id)).toBe("sealed-form");

    expect(updateDestination(db, made.id, { name: "same address" }, OWN, "alice", 3).credentialDropped).toBe(false);
    expect(updateDestination(db, made.id, { usageUrl: "https://usage.example.com/b" }, OWN, "alice", 4).credentialDropped).toBe(true);
    expect(usageCredentialSealed(db, made.id)).toBeNull();
    expect(getDestination(db, made.id)).toMatchObject({ credentialConfigured: false, credentialSavedBy: null });
  });

  test("a removed destination stays readable, is not listed, and keeps no credential", () => {
    const db = openDatabase(":memory:");
    const made = createDestination(db, { ...provider("p"), usageSource: "http_json", usageUrl: "https://usage.example.com/a" }, OWN, "alice", 1);
    setUsageCredential(db, made.id, "sealed-form", "alice", 2);
    removeDestination(db, made.id, "bob", 9);
    expect(listDestinations(db)).toEqual([]);
    expect(listDestinations(db, { includeRemoved: true }).map((entry) => entry.id)).toEqual([made.id]);
    expect(getDestination(db, made.id)).toMatchObject({ name: "p", removedAt: 9, credentialConfigured: false });
    expect(usageCredentialSealed(db, made.id)).toBeNull();
    // Its name and labels are free again.
    expect(createDestination(db, provider("p"), OWN, "alice", 10).name).toBe("p");
  });
});
