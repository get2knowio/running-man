import { describe, expect, test } from "bun:test";
import { differenceText, groupDifferences, groupName, isValidMax, isValidMin, mergedLimits, needsAttention, RESTORABLE, targetText, type TargetState } from "./targets";

const STATES: TargetState[] = [
  "serving", "checking", "paused", "removing", "group_changed", "group_missing", "permission_missing", "suspended", "unreachable", "repo_not_private", "repo_unavailable", "runner_access_missing",
];

describe("what a target says", () => {
  test.each(STATES)("%s has a label, and one short line when something needs saying", (state) => {
    for (const kind of ["organization", "repository"] as const) {
      const text = targetText(state, kind);
      expect(text.label.length).toBeGreaterThan(0);
      expect(text.label.length).toBeLessThanOrEqual(24);
      if (state === "serving" || state === "checking") expect(text.line).toBeNull();
      else {
        expect(text.line!.length).toBeLessThanOrEqual(120);
        expect(text.line).not.toContain("\n");
      }
    }
  });

  test("only a changed or deleted group is put back by the operator; paused and removing ask for no attention", () => {
    expect(RESTORABLE).toEqual(["group_changed", "group_missing"]);
    expect(STATES.filter((state) => !needsAttention(state))).toEqual(["serving", "checking", "paused", "removing"]);
  });
});

describe("how a runner group differs from what was written", () => {
  const asWritten = { visibility: "selected", allowsPublicRepositories: false, restrictedToWorkflows: false, repositoryIds: [1, 2] };
  test("as written, in any order: nothing", () => {
    expect(groupDifferences([2, 1], asWritten)).toEqual([]);
  });
  test.each([
    [{ visibility: "all" }, ["visibility"]],
    [{ visibility: "private" }, ["visibility"]],
    [{ allowsPublicRepositories: true }, ["public_allowed"]],
    [{ restrictedToWorkflows: true }, ["workflows_restricted"]],
    [{ repositoryIds: [1, 2, 3] }, ["members_added"]],
    [{ repositoryIds: [1] }, ["members_removed"]],
    [{ repositoryIds: [1, 3] }, ["members_added", "members_removed"]],
    [{ visibility: "all", allowsPublicRepositories: true, repositoryIds: [] }, ["visibility", "public_allowed"]],
  ] as const)("%j is %j", (change, differences) => {
    expect(groupDifferences([1, 2], { ...asWritten, ...change })).toEqual([...differences]);
  });
  test("is said in words", () => {
    expect(differenceText(["visibility", "public_allowed"])).toBe("it is open to more than the selected repositories; public repositories are allowed");
  });
});

describe("names and bounds", () => {
  test("the group is named after this installation, with a number when the name is taken", () => {
    expect(groupName("a1b2c3d4")).toBe("running-man-a1b2c3d4");
    expect(groupName("a1b2c3d4", 3)).toBe("running-man-a1b2c3d4-3");
  });
  test.each([[0, true], [1, true], [8, true], [9, false], [-1, false], [1.5, false], ["1", false], [null, false]])("minimum %p: %p", (value, valid) => {
    expect(isValidMin(value)).toBe(valid);
  });
  test.each([[null, true], [1, true], [8, true], [0, false], [9, false], [2.5, false], ["2", false], [undefined, false]])("maximum %p: %p", (value, valid) => {
    expect(isValidMax(value)).toBe(valid);
  });
});

describe("the minimum and maximum of a group made of repositories that were served on their own (0.8.2)", () => {
  test.each([
    // Nobody set anything: what one repository had.
    [[{ min: 1, max: null }, { min: 1, max: null }], { min: 1, max: null }],
    // The largest minimum: no repository gets fewer ready runners than it had asked for.
    [[{ min: 0, max: null }, { min: 3, max: null }], { min: 3, max: null }],
    // The smallest maximum anybody gave: no limit an operator set is exceeded.
    [[{ min: 1, max: 4 }, { min: 1, max: 2 }, { min: 1, max: null }], { min: 1, max: 2 }],
    // The minimum never exceeds the maximum.
    [[{ min: 3, max: null }, { min: 0, max: 2 }], { min: 2, max: 2 }],
    [[{ min: 0, max: 1 }, { min: 0, max: null }], { min: 0, max: 1 }],
    [[{ min: 2, max: 5 }], { min: 2, max: 5 }],
  ])("%j becomes %j", (rows, merged) => {
    expect(mergedLimits(rows)).toEqual(merged);
  });
});
