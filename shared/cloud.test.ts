import { describe, expect, test } from "bun:test";
import {
  anyOwnContains,
  classifyLabels,
  comparePermissions,
  confirmationsFor,
  containsLabels,
  deriveState,
  isValidVariableName,
  parseVariableValue,
  sameLabelSet,
  stateKey,
  variableAccessOf,
  wasRouted,
  UNKNOWN_AFTER_MS,
  type DestinationLabels,
  type VariableReading,
} from "./cloud";

/** The four labels a 0.5.0 workflow names. */
const OWN_4 = ["self-hosted", "linux", "ARM64", "running-man-mac"];
/** The one own label set of an upgraded installation: one host, one offering, five labels. */
const OWN_5 = ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"];
const OWN = [OWN_5];
const HOSTED: DestinationLabels = { id: "dst_hosted", labels: ["ubuntu-24.04-arm"], declaredArch: "arm64" };
const PROVIDER: DestinationLabels = { id: "dst_provider", labels: ["fast-4cpu", "Linux"], declaredArch: "x64" };
const DESTINATIONS = [HOSTED, PROVIDER];
const NOW = 1_800_000_000_000;

const reading = (overrides: Partial<VariableReading> = {}): VariableReading => ({
  goodAt: NOW - 1_000,
  goodPresent: false,
  goodValue: null,
  goodTruncated: false,
  readingOk: true,
  readingAccess: "write",
  readingError: null,
  now: NOW,
  ...overrides,
});
const holding = (value: string, overrides: Partial<VariableReading> = {}) => reading({ goodPresent: true, goodValue: value, ...overrides });
const derive = (value: VariableReading) => deriveState(value, OWN, DESTINATIONS);

describe("label sets", () => {
  test.each([
    [["a", "b"], ["b", "a"], true],
    [["ARM64", "Linux"], ["linux", "arm64"], true],
    [["a", "a", "b"], ["b", "a"], true],
    [["a"], ["a", "b"], false],
    [[], [], true],
    [["a"], [], false],
  ])("%j and %j are the same set: %p", (a, b, expected) => {
    expect(sameLabelSet(a, b)).toBe(expected);
  });
});

describe("the value of the variable", () => {
  test.each([
    ['["ubuntu-24.04-arm"]', { kind: "labels", labels: ["ubuntu-24.04-arm"] }],
    ['["a","b"]', { kind: "labels", labels: ["a", "b"] }],
    ["not json", { kind: "unusable", why: "not_json" }],
    ['"ubuntu-latest"', { kind: "unusable", why: "not_a_list" }],
    ['{"labels":["a"]}', { kind: "unusable", why: "not_a_list" }],
    ["[]", { kind: "unusable", why: "empty_list" }],
    [JSON.stringify(Array.from({ length: 11 }, (_, i) => `l${i}`)), { kind: "unusable", why: "too_many" }],
    ['["a", 3]', { kind: "unusable", why: "not_text" }],
    ['["a", ""]', { kind: "unusable", why: "not_text" }],
    [JSON.stringify(["x".repeat(65)]), { kind: "unusable", why: "label_too_long" }],
  ])("%s", (value, expected) => {
    expect(parseVariableValue(value)).toEqual(expected as never);
  });
});

describe("the state of the switch, row by row (contracts/switch-variable.md)", () => {
  test("1: no read access is unknown, with the last good state beside it", () => {
    expect(derive(holding('["ubuntu-24.04-arm"]', { readingAccess: "none", readingOk: false }))).toEqual({
      kind: "unknown",
      reason: "permission",
      lastKnown: { kind: "destination", destinationId: "dst_hosted" },
      stale: true,
    });
    expect(derive(reading({ goodAt: null, goodPresent: null, readingAccess: "none", readingOk: false }))).toEqual({
      kind: "unknown",
      reason: "permission",
      lastKnown: null,
      stale: true,
    });
  });

  test("2: no good reading yet, or one older than five minutes, is unknown with the reason of the failed attempt", () => {
    expect(derive(reading({ goodAt: null, goodPresent: null, readingOk: false, readingAccess: "unknown" }))).toMatchObject({
      kind: "unknown",
      reason: "never_read",
      lastKnown: null,
    });
    const old = holding('["fast-4cpu","linux"]', { goodAt: NOW - UNKNOWN_AFTER_MS - 1, readingOk: false, readingError: "rate_limited" });
    expect(derive(old)).toEqual({ kind: "unknown", reason: "rate_limited", lastKnown: { kind: "destination", destinationId: "dst_provider" }, stale: true });
    // Exactly five minutes is still the reading.
    expect(derive({ ...old, goodAt: NOW - UNKNOWN_AFTER_MS })).toMatchObject({ kind: "destination", stale: true });
  });

  test("a repository GitHub says its App cannot see is not known at once: the earlier reading is the earlier one, however fresh (0.8.2)", () => {
    // Read a second ago as "own runners"; the latest attempt was told the repository is out of reach.
    const gone = reading({ goodAt: NOW - 1_000, readingOk: false, readingError: "repository_gone" });
    expect(derive(gone)).toEqual({ kind: "unknown", reason: "repository_gone", lastKnown: { kind: "own", explicit: false }, stale: true });
    expect(derive(holding('["fast-4cpu","linux"]', { readingOk: false, readingError: "repository_gone" }))).toEqual({
      kind: "unknown",
      reason: "repository_gone",
      lastKnown: { kind: "destination", destinationId: "dst_provider" },
      stale: true,
    });
    // Any other failure leaves a reading that is not yet five minutes old standing, marked as the last reading: GitHub is asked again.
    for (const readingError of ["github_unreachable", "rate_limited", "installation_gone"]) {
      expect(derive(reading({ readingOk: false, readingError }))).toEqual({ kind: "own", explicit: false, stale: true });
    }
    // And an error left over from an attempt that a good reading followed says nothing.
    expect(derive(reading({ readingOk: true, readingError: "repository_gone" }))).toEqual({ kind: "own", explicit: false, stale: false });
  });

  test("3: the variable absent is own runners", () => {
    expect(derive(reading())).toEqual({ kind: "own", explicit: false, stale: false });
  });

  test("4: an empty value is own runners, since the workflow's fallback applies", () => {
    for (const value of ["", "   ", "\n"]) expect(derive(holding(value))).toEqual({ kind: "own", explicit: false, stale: false });
  });

  test("5: labels that some own runner carries all of is own runners, said to be explicit", () => {
    expect(derive(holding('["self-hosted","linux","ARM64","running-man-mac"]'))).toEqual({ kind: "own", explicit: true, stale: false });
    expect(derive(holding(JSON.stringify(OWN_5)))).toEqual({ kind: "own", explicit: true, stale: false });
    expect(derive(holding('["self-hosted","running-man-mac"]'))).toEqual({ kind: "own", explicit: true, stale: false });
    // One label more than any own runner carries is not own runners.
    expect(derive(holding('["self-hosted","linux","ARM64","running-man-mac","gpu"]'))).toEqual({ kind: "unrecognised", usable: true, stale: false });
    // With no host there is no own runner to carry anything.
    expect(deriveState(holding(JSON.stringify(OWN_4)), [], DESTINATIONS)).toEqual({ kind: "unrecognised", usable: true, stale: false });
    // Order, letter case and repetition do not matter.
    expect(derive(holding('["running-man-mac","arm64","LINUX","Self-Hosted","linux"]'))).toMatchObject({ kind: "own", explicit: true });
  });

  test("6: exactly a destination's labels is that destination", () => {
    expect(derive(holding('["ubuntu-24.04-arm"]'))).toEqual({ kind: "destination", destinationId: "dst_hosted", stale: false });
    expect(derive(holding('["LINUX","Fast-4CPU"]'))).toMatchObject({ kind: "destination", destinationId: "dst_provider" });
  });

  test("7: labels matching nothing are unrecognised but usable", () => {
    expect(derive(holding('["something-else"]'))).toEqual({ kind: "unrecognised", usable: true, stale: false });
    // A subset of a destination's labels is not that destination.
    expect(derive(holding('["fast-4cpu"]'))).toMatchObject({ kind: "unrecognised", usable: true });
  });

  test("8: anything workflows cannot use, or a value that was cut, is unrecognised and unusable", () => {
    for (const value of ["not json", "[]", '"ubuntu"', '["a", 1]']) {
      expect(derive(holding(value))).toEqual({ kind: "unrecognised", usable: false, stale: false });
    }
    expect(derive(holding('["ubuntu-24.04-arm"]', { goodTruncated: true }))).toEqual({ kind: "unrecognised", usable: false, stale: false });
  });

  test("between a good reading and a newer failed attempt the state stands, marked stale", () => {
    expect(derive(holding('["ubuntu-24.04-arm"]', { readingOk: false, readingError: "github_unreachable" }))).toEqual({
      kind: "destination",
      destinationId: "dst_hosted",
      stale: true,
    });
  });

  test("a destination that no longer exists leaves its labels unrecognised", () => {
    expect(deriveState(holding('["ubuntu-24.04-arm"]'), OWN, [PROVIDER])).toMatchObject({ kind: "unrecognised", usable: true });
  });

  test("state keys", () => {
    expect(stateKey({ kind: "own", explicit: true })).toBe("own");
    expect(stateKey({ kind: "destination", destinationId: "dst_x" })).toBe("dst:dst_x");
    expect(stateKey({ kind: "unrecognised", usable: false })).toBe("unrecognised");
  });
});

describe("what a job asked for", () => {
  test.each([
    [["self-hosted", "linux", "ARM64", "running-man-mac"], "own"],
    [["Running-Man-Mac", "arm64", "linux", "SELF-HOSTED"], "own"],
    [["ubuntu-24.04-arm"], "dst:dst_hosted"],
    [["linux", "fast-4cpu"], "dst:dst_provider"],
    [["ubuntu-latest"], "other"],
    // 0.5.0 compared for equality and called this "other"; a runner that carries every label named is eligible (labels.md §4).
    [["self-hosted", "linux", "ARM64"], "own"],
    [["self-hosted", "linux", "X64"], "other"],
    [["self-hosted", "linux", "ARM64", "running-man-mac", "gpu"], "other"],
    [[], "other"],
  ])("%j → %s", (labels, expected) => {
    expect(classifyLabels(labels, OWN, DESTINATIONS)).toBe(expected);
  });

  test("no pattern on any name: a label that only looks like a destination's is not it", () => {
    expect(classifyLabels(["ubuntu-24.04-arm64"], OWN, DESTINATIONS)).toBe("other");
    expect(classifyLabels(["running-man-mac-2"], OWN, DESTINATIONS)).toBe("other");
    // The host's own label, whole, is carried by its runners.
    expect(classifyLabels(["running-man-mac"], OWN, DESTINATIONS)).toBe("own");
  });

  test("routed: the own-runner labels, or what the variable held when the job was queued", () => {
    expect(wasRouted(OWN_4, OWN, null)).toBe(true);
    expect(wasRouted(OWN_4, OWN, ["ubuntu-24.04-arm"])).toBe(true);
    expect(wasRouted(["self-hosted", "linux"], OWN, null)).toBe(true);
    expect(wasRouted(OWN_4, [], null)).toBe(false);
    expect(wasRouted(["ubuntu-24.04-arm"], OWN, ["ubuntu-24.04-arm"])).toBe(true);
    expect(wasRouted(["ubuntu-24.04-arm"], OWN, null)).toBe(false);
    expect(wasRouted(["ubuntu-latest"], OWN, ["ubuntu-24.04-arm"])).toBe(false);
  });
});

describe("several own label sets (008 contracts/labels.md §5)", () => {
  const set = (arch: "ARM64" | "X64", label: string) => ["self-hosted", "linux", arch, "docker-container", label];
  const A = set("ARM64", "studio");
  const B = set("ARM64", "mini");
  const X = set("X64", "rack");
  const eligible = (labels: string[], own: string[][]) => own.filter((candidate) => containsLabels(candidate, labels));

  test("one host, one offering: every result for the four 0.5.0 labels is 0.5.0's", () => {
    expect(classifyLabels(OWN_4, OWN, DESTINATIONS)).toBe("own");
    expect(wasRouted(OWN_4, OWN, null)).toBe(true);
    expect(derive(holding(JSON.stringify(OWN_4)))).toEqual({ kind: "own", explicit: true, stale: false });
    expect(derive(reading())).toEqual({ kind: "own", explicit: false, stale: false });
    expect(classifyLabels(["ubuntu-24.04-arm"], OWN, DESTINATIONS)).toBe("dst:dst_hosted");
    expect(classifyLabels(["ubuntu-latest"], OWN, DESTINATIONS)).toBe("other");
  });

  test("two hosts, the same offering: the kind is eligible for both, each deployment label for one", () => {
    expect(eligible(["self-hosted", "linux", "ARM64"], [A, B])).toEqual([A, B]);
    expect(eligible(["self-hosted", "studio"], [A, B])).toEqual([A]);
    expect(eligible(["self-hosted", "mini"], [A, B])).toEqual([B]);
    expect(classifyLabels(["self-hosted", "mini"], [A, B], [])).toBe("own");
    // Both labels at once are carried by no one runner.
    expect(eligible(["studio", "mini"], [A, B])).toEqual([]);
    expect(classifyLabels(["studio", "mini"], [A, B], [])).toBe("other");
  });

  test("two hosts, different architectures: any Linux is eligible for both, X64 for one", () => {
    expect(eligible(["self-hosted", "linux"], [A, X])).toEqual([A, X]);
    expect(eligible(["self-hosted", "linux", "X64"], [A, X])).toEqual([X]);
    expect(eligible(["self-hosted", "linux", "ARM64"], [A, X])).toEqual([A]);
    expect(anyOwnContains([A, X], ["self-hosted", "linux", "X64"])).toBe(true);
  });

  test("a label no host carries is other; no host at all carries nothing", () => {
    expect(classifyLabels(["self-hosted", "macOS", "ARM64"], [A, X], [])).toBe("other");
    expect(classifyLabels(["self-hosted", "linux", "ARM64"], [], [])).toBe("other");
    expect(anyOwnContains([], ["self-hosted"])).toBe(false);
    // Naming nothing is asking for nothing of ours.
    expect(anyOwnContains([A], [])).toBe(false);
  });

  test("letter case, order and repetition are ignored", () => {
    expect(containsLabels(A, ["STUDIO", "arm64", "Self-Hosted", "studio"])).toBe(true);
    expect(classifyLabels(["Rack", "x64", "LINUX"], [A, X], [])).toBe("own");
  });

  test("an extra label two hosts share: a job naming it is eligible for both, of either architecture, and each own label still for one", () => {
    const shared = "team-ci";
    const AS = [...A, shared];
    const XS = [...X, shared, "gpu"];
    expect(eligible(["self-hosted", shared], [AS, B, XS])).toEqual([AS, XS]);
    expect(eligible([shared], [AS, B, XS])).toEqual([AS, XS]);
    expect(eligible(["self-hosted", "studio"], [AS, B, XS])).toEqual([AS]);
    // With the architecture named as well, only the hosts of that architecture.
    expect(eligible(["self-hosted", shared, "X64"], [AS, B, XS])).toEqual([XS]);
    expect(eligible(["self-hosted", shared, "gpu"], [AS, B, XS])).toEqual([XS]);
    expect(classifyLabels(["self-hosted", shared], [AS, B, XS], [])).toBe("own");
    expect(classifyLabels(["TEAM-CI", "Self-Hosted"], [AS, B, XS], [])).toBe("own");
    expect(wasRouted(["self-hosted", shared], [AS, B, XS], null)).toBe(true);
    // The variable, or a workflow's fallback, naming the extra label is own runners, said to be explicit.
    expect(deriveState(holding(JSON.stringify(["self-hosted", shared])), [AS, B, XS], [])).toEqual({ kind: "own", explicit: true, stale: false });
    // Without the extra label on any host, the same job is nobody's.
    expect(classifyLabels(["self-hosted", shared], [A, B, X], [])).toBe("other");
    expect(deriveState(holding(JSON.stringify(["self-hosted", shared])), [A, B, X], [])).toMatchObject({ kind: "unrecognised", usable: true });
  });

  test("a destination whose labels equal the job's wins over containment", () => {
    const also: DestinationLabels = { id: "dst_also", labels: ["linux", "self-hosted"], declaredArch: "arm64" };
    expect(classifyLabels(["self-hosted", "linux"], [A], [also])).toBe("dst:dst_also");
    expect(deriveState(holding('["self-hosted","linux"]'), [A], [also])).toMatchObject({ kind: "destination", destinationId: "dst_also" });
    // More labels than the destination has: not the destination, and still ours.
    expect(classifyLabels(["self-hosted", "linux", "ARM64"], [A], [also])).toBe("own");
  });

  test("the architecture question names every architecture the own hosts measured", () => {
    const base = { currentValue: null, destinations: DESTINATIONS, actedBudgets: [] as string[], current: { kind: "own" as const, explicit: false } };
    // Both measured: a destination of either is a change for some jobs, and both are named.
    expect(confirmationsFor({ ...base, target: HOSTED, ownMeasuredArchs: ["arm64", "x86_64"] })).toEqual([
      { code: "architecture_changes", from: { arch: "arm64 and x64", basis: "measured", archs: ["arm64", "x64"] }, to: { arch: "arm64", basis: "declared" } },
    ]);
    // Two hosts of one architecture are one architecture.
    expect(confirmationsFor({ ...base, target: HOSTED, ownMeasuredArchs: ["arm64", "aarch64"] })).toEqual([]);
    expect(confirmationsFor({ ...base, target: PROVIDER, ownMeasuredArchs: ["amd64"] })).toEqual([]);
    // Nothing measured: nothing to compare with, as with no host in 0.5.0.
    expect(confirmationsFor({ ...base, target: HOSTED, ownMeasuredArchs: [] })).toEqual(confirmationsFor({ ...base, target: HOSTED, ownMeasuredArchs: [null] }));
  });
});

describe("what needs confirming before a change", () => {
  const base = { currentValue: null, destinations: DESTINATIONS, ownMeasuredArchs: ["arm64"] as (string | null)[], actedBudgets: [] as string[] };
  const own = { kind: "own" as const, explicit: false };

  test("nothing, to a destination declared with the architecture measured on the host", () => {
    expect(confirmationsFor({ ...base, current: own, target: HOSTED })).toEqual([]);
    expect(confirmationsFor({ ...base, current: own, target: HOSTED, ownMeasuredArchs: ["aarch64"] })).toEqual([]);
  });

  test("an architecture change names both and says which is declared", () => {
    expect(confirmationsFor({ ...base, current: own, target: PROVIDER })).toEqual([
      { code: "architecture_changes", from: { arch: "arm64", basis: "measured" }, to: { arch: "x64", basis: "declared" } },
    ]);
    expect(confirmationsFor({ ...base, current: { kind: "destination", destinationId: "dst_provider" }, target: HOSTED })).toEqual([
      { code: "architecture_changes", from: { arch: "x64", basis: "declared" }, to: { arch: "arm64", basis: "declared" } },
    ]);
  });

  test("a target that declares no architecture always needs confirming", () => {
    const unstated: DestinationLabels = { id: "dst_u", labels: ["u"], declaredArch: "unstated" };
    expect(confirmationsFor({ ...base, current: own, target: unstated })).toEqual([{ code: "architecture_unstated" }]);
    expect(confirmationsFor({ ...base, current: { kind: "destination", destinationId: "dst_hosted" }, target: unstated })).toEqual([
      { code: "architecture_unstated" },
    ]);
  });

  test("replacing an unrecognised value shows the value, also when going to own runners", () => {
    const current = { kind: "unrecognised" as const, usable: true };
    expect(confirmationsFor({ ...base, current, currentValue: '["something-else"]', target: "own" })).toEqual([
      { code: "replaces_unrecognised", value: '["something-else"]' },
    ]);
    expect(confirmationsFor({ ...base, current, currentValue: "x".repeat(500), target: HOSTED })).toEqual([
      { code: "replaces_unrecognised", value: "x".repeat(200) },
    ]);
  });

  test("a budget whose action fired this period: the total, or the target's own", () => {
    expect(confirmationsFor({ ...base, current: own, target: HOSTED, actedBudgets: ["total", "dst_provider"] })).toEqual([
      { code: "over_budget", budgets: ["total"] },
    ]);
    expect(confirmationsFor({ ...base, current: own, target: HOSTED, actedBudgets: ["dst_hosted"] })).toEqual([
      { code: "over_budget", budgets: ["dst_hosted"] },
    ]);
    expect(confirmationsFor({ ...base, current: own, target: HOSTED, actedBudgets: ["dst_provider"] })).toEqual([]);
    // Going back to own runners never needs it.
    expect(confirmationsFor({ ...base, current: { kind: "destination", destinationId: "dst_hosted" }, target: "own", actedBudgets: ["total"] })).toEqual([]);
  });

  test("the architecture is never read from a label", () => {
    const misleading: DestinationLabels = { id: "dst_m", labels: ["ubuntu-24.04-x64"], declaredArch: "arm64" };
    expect(confirmationsFor({ ...base, current: own, target: misleading })).toEqual([]);
  });
});

describe("permissions granted against requested against needed", () => {
  const all = { administration: "write", actions: "read", metadata: "read", actions_variables: "write" };
  const status = (granted: Record<string, string>, requested: Record<string, string> | null, type: "User" | "Organization" | null) =>
    Object.fromEntries(comparePermissions(granted, requested, type).map((entry) => [entry.key, entry.status]));

  test.each([
    ["granted", { ...all }, { ...all }, "granted"],
    ["requested by the App, not yet approved here", { administration: "write", actions: "read", metadata: "read" }, { ...all }, "approval_pending"],
    ["read only, where write is needed", { ...all, actions_variables: "read" }, { ...all }, "approval_pending"],
    ["not yet requested by the App", { administration: "write" }, { administration: "write", actions: "read", metadata: "read" }, "not_requested"],
    ["the App's request could not be read", { administration: "write" }, null, "not_requested"],
  ])("the Variables permission: %s", (_name, granted, requested, expected) => {
    expect<string | undefined>(status(granted, requested, "Organization").actions_variables).toBe(expected);
  });

  test("the optional organization permission does not apply to a personal account", () => {
    expect(status(all, all, "User").organization_administration).toBe("not_applicable");
    expect(status(all, all, null).organization_administration).toBe("not_applicable");
    expect(status(all, all, "Organization").organization_administration).toBe("not_requested");
    expect(status({ ...all, organization_administration: "read" }, all, "Organization").organization_administration).toBe("granted");
  });

  test("groups: runners, the switch, the heartbeat, and reading spend", () => {
    expect(comparePermissions(all, all, "Organization").map((entry) => [entry.group, entry.key, entry.level])).toEqual([
      ["runners", "administration", "write"],
      ["runners", "actions", "read"],
      ["runners", "metadata", "read"],
      ["switch", "actions_variables", "write"],
      ["heartbeat", "actions", "write"],
      // 0.7.0, optional and for organizations only: registering runners once for the organization, into its one runner group.
      ["organization", "organization_self_hosted_runners", "write"],
      ["spend", "organization_administration", "read"],
    ]);
    // A person's account has no such permission to grant.
    expect(comparePermissions(all, all, "User").find((entry) => entry.group === "organization")?.status).toBe("not_applicable");
    // The same read-back as any added permission: requested by the App and not yet approved by the organization.
    const { organization_self_hosted_runners: _dropped, ...withoutIt } = { ...all, organization_self_hosted_runners: "write" };
    expect(comparePermissions(withoutIt, { ...all, organization_self_hosted_runners: "write" }, "Organization").find((entry) => entry.group === "organization")?.status).toBe("approval_pending");
    expect(comparePermissions({ ...all, organization_self_hosted_runners: "write" }, all, "Organization").find((entry) => entry.group === "organization")?.status).toBe("granted");
  });

  test("the heartbeat needs Actions to be written; reading it, as every App may, is enough for runners only (0.6.0)", () => {
    const of = (granted: Record<string, string>, requested: Record<string, string> | null) =>
      Object.fromEntries(comparePermissions(granted, requested, "Organization").map((entry) => [`${entry.group}:${entry.key}`, entry.status]));
    // An App as Running Man creates it: runners work, and the heartbeat's permission is not requested.
    expect(of(all, all)).toMatchObject({ "runners:actions": "granted", "heartbeat:actions": "not_requested" });
    // Its owner added it; the account has not approved yet.
    expect(of(all, { ...all, actions: "write" })).toMatchObject({ "runners:actions": "granted", "heartbeat:actions": "approval_pending" });
    expect(of({ ...all, actions: "write" }, { ...all, actions: "write" })).toMatchObject({ "runners:actions": "granted", "heartbeat:actions": "granted" });
  });

  test("the level an installation holds for variables", () => {
    expect(variableAccessOf({})).toBe("none");
    expect(variableAccessOf({ actions_variables: "read" })).toBe("read");
    expect(variableAccessOf({ actions_variables: "write" })).toBe("write");
    expect(variableAccessOf({ actions: "write" })).toBe("none");
  });
});

describe("the variable's name", () => {
  test.each([
    ["RUNNING_MAN_RUNS_ON", true],
    ["_x", true],
    ["a".repeat(100), true],
    ["a".repeat(101), false],
    ["1ABC", false],
    ["GITHUB_RUNS_ON", false],
    ["github_runs_on", false],
    ["WITH-DASH", false],
    ["", false],
    [5, false],
  ])("%p is valid: %p", (name, expected) => {
    expect(isValidVariableName(name)).toBe(expected);
  });
});
