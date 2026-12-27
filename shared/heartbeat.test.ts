import { describe, expect, test } from "bun:test";
import { HEARTBEAT_STOPS, branchOfRef, heartbeatReasonText, isValidHeartbeatLabel, isValidInterval, isValidRef, isValidWorkflowFile, type HeartbeatReason } from "./heartbeat";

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

describe("the branch a typed ref names (#81)", () => {
  test("a branch written out in full is the branch; a short name is itself", () => {
    expect(branchOfRef("refs/heads/main")).toBe("main");
    expect(branchOfRef("refs/heads/release/1.x")).toBe("release/1.x");
    expect(branchOfRef("main")).toBe("main");
    expect(branchOfRef("heads/main")).toBe("heads/main");
    expect(branchOfRef("refs-and-more")).toBe("refs-and-more");
  });

  test.each(["refs/tags/v1", "refs/pull/7/merge", "refs/remotes/origin/main", "refs/main", "refs"])("%s names no branch", (ref) => expect(branchOfRef(ref)).toBeNull());
});

describe("an interval", () => {
  test("is a whole number of minutes from 5 to 60", () => {
    expect([5, 10, 60].every(isValidInterval)).toBe(true);
    expect([4, 61, 5.5, "10", null, undefined, NaN, Infinity, -10].some(isValidInterval)).toBe(false);
  });
});

describe("the label the heartbeat's job asks for", () => {
  test("has the form of any runner label: a host's own, an extra label, or a built-in one", () => {
    expect(["team-ci", "rm-host-a", "linux", "ARM64", "self-hosted", "a", "a".repeat(64)].every(isValidHeartbeatLabel)).toBe(true);
  });

  test("is refused when it is not one label", () => {
    expect(["", " ", "team ci", "a,b", "-x", ".x", "a".repeat(65), "a/b", "[x]", 5, null, undefined, ["x"]].some(isValidHeartbeatLabel)).toBe(false);
  });
});

describe("reasons", () => {
  const all: HeartbeatReason[] = [
    "not_paired", "not_in_contact", "reconciling", "pool_off", "draining", "held", "all_busy", "nothing_offered", "label_unmatched",
    "run_in_progress", "last_run_failed", "github_unreachable", "rate_limited", "request_budget", "permission_missing", "workflow_missing", "not_dispatchable",
    "credential_refused", "access_refused", "workflow_unconfirmed",
  ];

  test("each has words of its own", () => {
    const texts = all.map((reason) => heartbeatReasonText(reason));
    expect(new Set(texts).size).toBe(all.length);
    expect(texts.every((text) => text.length > 5 && !text.includes("_"))).toBe(true);
    expect(heartbeatReasonText("all_busy")).toBe("no host has an idle runner");
    expect(heartbeatReasonText("not_dispatchable")).toContain("422");
  });

  test("a refused credential is not said to be a missing workflow, nor a passing 404 a stop (#79)", () => {
    expect(heartbeatReasonText("credential_refused")).toBe("GitHub does not accept the App's credential: the installation may be suspended or removed");
    expect(heartbeatReasonText("credential_refused")).not.toContain("workflow");
    expect(heartbeatReasonText("access_refused")).toContain("403");
    expect(heartbeatReasonText("workflow_unconfirmed")).toBe("GitHub did not find the workflow just now; asking again");
    for (const reason of ["credential_refused", "access_refused", "workflow_unconfirmed"] as const) expect(HEARTBEAT_STOPS).not.toContain(reason);
  });

  test("a reason of the hosts' own is one phrase about all of them, however many there are", () => {
    expect(heartbeatReasonText("pool_off")).toBe("every host is drained");
    expect(heartbeatReasonText("draining")).toBe("every host is draining");
    expect(heartbeatReasonText("not_in_contact")).toBe("every host is out of contact");
    expect(heartbeatReasonText("held")).toBe("launches are held on every host");
    expect(heartbeatReasonText("not_paired")).toBe("no host is paired");
  });

  test("when the hosts differ it names the one nearest to taking the heartbeat, and claims nothing of the others", () => {
    const own: HeartbeatReason[] = ["not_in_contact", "reconciling", "pool_off", "draining", "held", "all_busy"];
    const mixed = own.map((reason) => heartbeatReasonText(reason, false));
    expect(new Set(mixed).size).toBe(own.length);
    expect(mixed.some((text) => text.includes("every host"))).toBe(false);
    expect(heartbeatReasonText("pool_off", false)).toBe("no host is ready: the nearest is drained");
    expect(heartbeatReasonText("all_busy", false)).toBe("no started host has an idle runner");
    // Whether the hosts agree changes nothing about a reason that is not theirs.
    expect(heartbeatReasonText("rate_limited", false)).toBe(heartbeatReasonText("rate_limited"));
  });

  test("with a label, it speaks of the hosts that carry it, and says so when none does", () => {
    expect(heartbeatReasonText("pool_off", true, "team-ci")).toBe("every host is drained among those that carry the label team-ci");
    expect(heartbeatReasonText("all_busy", false, "team-ci")).toBe("no started host has an idle runner among those that carry the label team-ci");
    expect(heartbeatReasonText("label_unmatched", true, "team-ci")).toBe("no host's runners carry the label team-ci");
    expect(heartbeatReasonText("run_in_progress", true, "team-ci")).toBe(heartbeatReasonText("run_in_progress"));
  });

  test("three of them stop it until someone acts", () => {
    expect([...HEARTBEAT_STOPS].sort()).toEqual(["not_dispatchable", "permission_missing", "workflow_missing"]);
  });
});
