import { describe, expect, test } from "bun:test";
import { jobResult, poolStatus, runnerDisplay, runnerOutcome, type DisplayRunner, type PoolStatusInput } from "./display";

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
