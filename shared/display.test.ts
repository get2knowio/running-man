import { describe, expect, test } from "bun:test";
import { jobResult, poolStatus, runnerDisplay, runnerOutcome, type DisplayRunner, type PoolStatusInput, agreement, countsView, episodeSentence } from "./display";

const pool = (extra: Partial<PoolStatusInput> = {}): PoolStatusInput => ({
  inContact: true,
  lastSeenAt: 0,
  enabled: true,
  everEnabled: true,
  drainRequestedAt: null,
  drainedConfirmedAt: null,
  target: 2,
  effective: 2,
  occupied: 2,
  actual: { starting: 0, idle: 2, busy: 0 },
  nextLaunchAt: null,
  lastFailureReason: null,
  waitingFor: [],
  holdSentence: null,
  needsAction: null,
  now: 1000,
  ...extra,
});

describe("poolStatus", () => {
  test.each([
    ["offline", { inContact: false, enabled: false, drainedConfirmedAt: 5 }, "Not confirmed."],
    ["drained", { enabled: false, drainRequestedAt: 1, drainedConfirmedAt: 2, occupied: 0 }, "Resume restores 2."],
    ["draining", { enabled: false, drainRequestedAt: 1, waitingFor: ["the job running on x"] }, "the job running on x"],
    ["draining", { enabled: false, everEnabled: false, occupied: 1 }, "Draining"],
    ["stopped", { enabled: false, everEnabled: false, occupied: 0 }, "Not started."],
    ["failing", { nextLaunchAt: 2000, lastFailureReason: "start_failed: no space.", actual: { starting: 0, idle: 0, busy: 1 } }, "no space."],
    ["needs_action", { needsAction: "Make it private.", nextLaunchAt: 2000, actual: { starting: 0, idle: 0, busy: 1 } }, "Make it private."],
    ["draining", { enabled: false, drainRequestedAt: 1, needsAction: "Make it private." }, "Draining"],
    ["busy", { actual: { starting: 0, idle: 1, busy: 1 } }, "1 of 2"],
    ["starting", { actual: { starting: 1, idle: 1, busy: 0 } }, "1 of 2 ready"],
    ["idle", { nextLaunchAt: 500 }, "2 ready"],
  ] as const)("is %s", (status, extra, words) => {
    const result = poolStatus(pool(extra as Partial<PoolStatusInput>));
    expect(result.status).toBe(status);
    expect(result.sentence).toContain(words);
  });

  test("ready is compared with the standing runners that are asked for, not with the slots the kind may hold (issue #323)", () => {
    // As reported: a maximum of 1 on what is served, two slots on the host, one runner idle. Nothing is starting.
    const one = { actual: { starting: 0, idle: 1, busy: 0 }, asked: 1 };
    expect(poolStatus(pool(one))).toEqual({
      status: "idle",
      sentence: "Idle — 1 ready. What is served asks for 1 of the 2 wanted here, by the maximum of each repository or organization: the other slot is left free, and nothing more is started.",
    });
    expect(poolStatus(pool({ ...one, scaleSets: true })).sentence).toContain("the other slot is left free for a scale set's job, and nothing more is started.");
    expect(poolStatus(pool({ ...one, target: 4, effective: 4 })).sentence).toContain("asks for 1 of the 4 wanted here, by the maximum of each repository or organization: the other 3 slots are left free");
    // The one that is asked for is not there yet: starting, of what is asked for.
    expect(poolStatus(pool({ actual: { starting: 1, idle: 0, busy: 0 }, asked: 1, holdSentence: "Waiting." }))).toEqual({ status: "starting", sentence: "Starting — 0 of 1 ready. Waiting." });
    // Busy is said as before: a job may be a scale set's, in a slot no standing runner is asked for.
    expect(poolStatus(pool({ actual: { starting: 0, idle: 0, busy: 1 }, asked: 1 })).sentence).toBe("Busy — 1 of 2 running a job.");
    // Asked for as many as the kind may hold, more, or not said: every sentence as it always was.
    for (const asked of [2, 5, null, undefined]) {
      expect(poolStatus(pool({ actual: { starting: 1, idle: 1, busy: 0 }, asked })).sentence).toBe("Starting — 1 of 2 ready.");
      expect(poolStatus(pool({ asked })).sentence).toBe("Idle — 2 ready.");
    }
    // Nothing is asked for at all (every target at a maximum of 0, or none served): idle, and it says so.
    expect(poolStatus(pool({ actual: { starting: 0, idle: 0, busy: 0 }, asked: 0 })).sentence).toContain("Idle — 0 ready. What is served asks for 0 of the 2 wanted here");
  });

  test("a silent Mac is never shown as stopped or drained", () => {
    for (const extra of [{ enabled: false, everEnabled: false, occupied: 0 }, { enabled: false, drainedConfirmedAt: 1 }]) {
      expect(poolStatus(pool({ inContact: false, ...extra })).status).toBe("offline");
    }
  });
});

const runner = (extra: Partial<DisplayRunner> = {}): DisplayRunner => ({
  state: "waiting",
  stateReason: null,
  contactLost: false,
  retireRequestedAt: null,
  stopRequestedAt: null,
  containerRemoved: null,
  registrationRetired: null,
  ...extra,
});

describe("runnerDisplay", () => {
  test.each([
    ["failed", { state: "failed", contactLost: true }],
    ["finished", { state: "finished", containerRemoved: true, registrationRetired: true }],
    ["finished", { state: "finished" }],
    ["failed", { state: "finished", containerRemoved: false }],
    ["failed", { state: "finished", registrationRetired: false }],
    ["offline", { contactLost: true, retireRequestedAt: 1 }],
    ["draining", { retireRequestedAt: 1 }],
    ["idle", {}],
    ["busy", { state: "busy" }],
    ["starting", { state: "requested" }],
    ["starting", { state: "verifying" }],
    ["starting", { state: "starting" }],
  ] as const)("is %s for %p", (display, extra) => {
    expect(runnerDisplay(runner(extra as Partial<DisplayRunner>), { enabled: true })).toBe(display);
  });

  test("everything unfinished is draining once the pool is not enabled", () => {
    expect(runnerDisplay(runner({ state: "busy" }), { enabled: false })).toBe("draining");
  });

  test("the outcome is the runner's, and the job's result only what GitHub said", () => {
    expect(runnerOutcome(runner())).toBeNull();
    expect(runnerOutcome({ state: "finished", stateReason: null })).toBe("finished_after_job");
    expect(runnerOutcome({ state: "finished", stateReason: "retired_before_job: x" })).toBe("retired");
    expect(runnerOutcome({ state: "finished", stateReason: "stopped_before_job: x" })).toBe("stopped");
    expect(runnerOutcome({ state: "failed", stateReason: "container_lost: x" })).toBe("failed");
    expect(jobResult({ jobRunId: null, jobId: null, jobUrl: null, jobConclusion: null })).toEqual({ known: false });
    expect(jobResult({ jobRunId: 1, jobId: 2, jobUrl: "u", jobConclusion: null })).toEqual({
      known: true,
      runId: 1,
      jobId: 2,
      url: "u",
      conclusion: null,
    });
  });
});

describe("recovery words", () => {
  const pool: PoolStatusInput = {
    inContact: true,
    lastSeenAt: 0,
    enabled: true,
    everEnabled: true,
    drainRequestedAt: null,
    drainedConfirmedAt: null,
    target: 2,
    effective: 2,
    occupied: 2,
    actual: { starting: 0, idle: 2, busy: 0 },
    nextLaunchAt: null,
    lastFailureReason: null,
    waitingFor: [],
    holdSentence: null,
    needsAction: null,
    now: 0,
  };

  test("offline outranks reconciling, which outranks everything else", () => {
    expect(poolStatus({ ...pool, inContact: false, reconciling: "Checking." }).status).toBe("offline");
    expect(poolStatus({ ...pool, reconciling: "Checking.", needsAction: "x" }).status).toBe("reconciling");
    expect(poolStatus({ ...pool, enabled: false, drainedConfirmedAt: 1, reconciling: "Checking." }).status).toBe("reconciling");
  });

  test("says when idle runners are withdrawn", () => {
    expect(poolStatus({ ...pool, inContact: false, withdrawal: { at: 0, done: false } }).sentence).toContain("will be withdrawn");
    expect(poolStatus({ ...pool, inContact: false, withdrawal: { at: 0, done: true } }).sentence).toContain("were withdrawn");
  });

  const match = { inContact: true, reconciled: true, desiredChangedAt: 10, inventoryAt: 20, containers: 2, wanted: 2 };

  test.each([
    [{}, "confirmed"],
    [{ inContact: false }, "unconfirmed"],
    [{ reconciled: false }, "unconfirmed"],
    [{ inventoryAt: 10 }, "pending"],
    [{ containers: 1 }, "pending"],
    [{ containers: null }, "pending"],
  ] as const)("agreement %o is %s", (change, expected) => expect(agreement({ ...match, ...change })).toBe(expected));

  test("where fewer standing runners are asked for than the kind may hold, the host agrees from that many up to what it may hold (issue #323)", () => {
    const fewer = { ...match, wanted: 1, most: 2 };
    expect([0, 1, 2, 3].map((containers) => agreement({ ...fewer, containers }))).toEqual(["pending", "confirmed", "confirmed", "pending"]);
    // Without it, exactly what is wanted, as before; and a `most` below `wanted` changes nothing.
    expect([1, 2, 3].map((containers) => agreement({ ...match, containers }))).toEqual(["pending", "confirmed", "pending"]);
    expect([1, 2, 3].map((containers) => agreement({ ...match, most: 1, containers }))).toEqual(["pending", "confirmed", "pending"]);
  });

  test("a missing or stale count is null and never substituted", () => {
    const base = { active: 2, changedAt: 10, now: 30 };
    const github = { owned: 2, unrecognised: 1, at: 20 };
    const host = { containers: 2, at: 20, ok: true };
    expect(countsView({ ...base, github, host }).agree).toBe(true);
    expect(countsView({ ...base, github, host: { ...host, containers: 1 } }).agree).toBe(false);
    expect(countsView({ ...base, github: null, host })).toMatchObject({ github: null, agree: null });
    expect(countsView({ ...base, github: { ...github, at: 5 }, host })).toMatchObject({ github: null, agree: null });
    expect(countsView({ ...base, github, host: { ...host, ok: false } })).toMatchObject({ host: null, agree: null });
  });

  test("tells a contact episode", () => {
    const episode = {
      lostAt: 0,
      restoredAt: 1_800_000,
      offlineMs: 1_800_000,
      cause: "wake" as const,
      causeSource: "mac" as const,
      reconciliation: { kept: 1, ended: 1, interrupted: 0, removed: 1, withdrawn: 0, cancelled: 0, left: 0 },
    };
    expect(episodeSentence(episode)).toContain("about 30 min: the host reported it was asleep; kept 1, removed 1 leftover.");
    expect(episodeSentence({ ...episode, restoredAt: null })).toContain("not back yet");
  });
});
