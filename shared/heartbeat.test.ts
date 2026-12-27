import { describe, expect, test } from "bun:test";
import { HEARTBEAT_STOPS, heartbeatReasonText, isValidInterval, isValidRef, isValidWorkflowFile, type HeartbeatReason } from "./heartbeat";

describe("a workflow file name", () => {
  test.each(["runner-heartbeat.yml", "heartbeat.yaml", "a.yml", "A_b.c-d.yml", "9.yaml"])("%s is one", (name) => {
    expect(isValidWorkflowFile(name)).toBe(true);
  });

  test.each([
    "", ".yml", "a", "a.yml ", " a.yml", "a/b.yml", "a\\b.yml", "../a.yml", "a..yml", "a.yml/..", "a%2fb.yml", "a.yml?x", "a.yml#x", "a.YML", "a.yml\n", "a.yml\u0000", "ä.yml", "-a.yml",
    `${"a".repeat(97)}.yml`,
  ])("%p is not", (name) => {
    expect(isValidWorkflowFile(name)).toBe(false);
  });

  test("only text is", () => {
    for (const value of [null, undefined, 1, {}, ["a.yml"]]) expect(isValidWorkflowFile(value)).toBe(false);
  });

  test("a valid name is unchanged by URL encoding: it cannot address anything but one file", () => {
    for (const name of ["runner-heartbeat.yml", "A_b.c-d.yaml"]) expect(encodeURIComponent(name)).toBe(name);
  });
});

describe("a ref", () => {
  test.each(["main", "release/1.x", "v1.2.3", "feature/a_b-c"])("%s is one", (ref) => expect(isValidRef(ref)).toBe(true));
  test.each(["", "a b", "a..b", "-a", "/a", "a/", "a//b", "a.", "a.lock", "a?b", "a&b", "a#b", "a:b", "a~1", "a^", "a\n"])("%p is not", (ref) => expect(isValidRef(ref)).toBe(false));
});

describe("an interval", () => {
  test("is a whole number of minutes from 5 to 60", () => {
    expect([5, 10, 60].every(isValidInterval)).toBe(true);
    expect([4, 61, 5.5, "10", null, undefined, NaN, Infinity, -10].some(isValidInterval)).toBe(false);
  });
});

describe("reasons", () => {
  const all: HeartbeatReason[] = [
    "not_paired", "not_in_contact", "reconciling", "pool_off", "draining", "held", "all_busy",
    "run_in_progress", "last_run_failed", "github_unreachable", "rate_limited", "request_budget", "permission_missing", "workflow_missing", "not_dispatchable",
  ];

  test("each has words of its own", () => {
    const texts = all.map(heartbeatReasonText);
    expect(new Set(texts).size).toBe(all.length);
    expect(texts.every((text) => text.length > 5 && !text.includes("_"))).toBe(true);
    expect(heartbeatReasonText("all_busy")).toBe("no idle runner");
    expect(heartbeatReasonText("not_dispatchable")).toContain("422");
  });

  test("three of them stop it until someone acts", () => {
    expect([...HEARTBEAT_STOPS].sort()).toEqual(["not_dispatchable", "permission_missing", "workflow_missing"]);
  });
});
