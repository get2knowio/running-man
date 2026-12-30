import { describe, expect, test } from "bun:test";
import {
  forgetUnfinished,
  getJob,
  lastObservedAt,
  minutesAskedFor,
  minutesByWorkflow,
  notRoutedJobs,
  ownRunnerQuarters,
  ownRunnerTotals,
  pruneJobs,
  queuedJobs,
  runIsComplete,
  statusOf,
  unfinishedRunIds,
  upsertJob,
  type ListedJob,
} from "./jobs";
import { openDatabase } from "./schema";

const REPO = 1;
const T0 = Date.parse("2026-12-10T10:00:00Z");
const MIN = 60_000;

const job = (id: number, change: Partial<ListedJob> = {}): ListedJob => ({
  id,
  runId: 500,
  runAttempt: 1,
  workflowName: "ci",
  htmlUrl: `https://github.com/o/r/actions/runs/500/job/${id}`,
  labels: ["self-hosted", "linux"],
  status: "queued",
  conclusion: null,
  createdAt: T0,
  startedAt: null,
  completedAt: null,
  runnerId: null,
  runnerName: null,
  runnerGroupName: null,
  ...change,
});

const own = () => ({ askedFor: "own", routed: true });

describe("observed jobs", () => {
  test("what a job asked for is decided when it is first seen and never again", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1), T0, () => ({ askedFor: "dst:a", routed: false }), null);
    upsertJob(db, REPO, job(1, { status: "in_progress", startedAt: T0 + MIN, runnerId: 9, runnerName: "r" }), T0 + MIN, () => {
      throw new Error("asked again");
    }, null);
    expect(getJob(db, 1)).toMatchObject({ askedFor: "dst:a", routed: false, status: "in_progress", runnerId: 9, firstSeenAt: T0, lastSeenAt: T0 + MIN });
  });

  test("routed can be unknown, and stays so", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1), T0, () => ({ askedFor: "other", routed: null }), null);
    expect(getJob(db, 1)!.routed).toBeNull();
  });

  test("minutes are rounded up per job, at least one, and belong to the period the job completed in", () => {
    const db = openDatabase(":memory:");
    const done = (id: number, startedAt: number, completedAt: number) =>
      upsertJob(db, REPO, job(id, { status: "completed", conclusion: "success", startedAt, completedAt, runnerId: 1 }), completedAt, own, null);
    done(1, T0, T0 + 1_000);
    done(2, T0, T0 + MIN + 1);
    done(3, T0, T0 + 10 * MIN);
    // Started in December, completed in January.
    done(4, Date.parse("2026-12-31T23:59:00Z"), Date.parse("2027-01-01T00:00:30Z"));
    expect([1, 2, 3, 4].map((id) => getJob(db, id)!.minutes)).toEqual([1, 2, 10, 2]);
    expect(getJob(db, 4)!.period).toBe("2027-01");
    expect(minutesAskedFor(db, REPO, "2026-12", "own")).toEqual({ jobs: 3, minutes: 13 });
    expect(minutesAskedFor(db, REPO, "2027-01", "own")).toEqual({ jobs: 1, minutes: 2 });
  });

  test("a job cancelled before it started has no minutes and is counted nowhere", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1, { status: "completed", conclusion: "cancelled", completedAt: T0 + MIN }), T0 + MIN, own, null);
    expect(getJob(db, 1)).toMatchObject({ status: "completed", minutes: null, period: "2026-12" });
    expect(minutesAskedFor(db, REPO, "2026-12", "own")).toEqual({ jobs: 0, minutes: 0 });
    expect(queuedJobs(db, REPO)).toEqual([]);
  });

  test("a job no runner ever took is not charged a minute, though GitHub stamps a start on it", () => {
    const db = openDatabase(":memory:");
    // As GitHub lists them: skipped, and cancelled while waiting, both with a start time equal to the end.
    upsertJob(db, REPO, job(1, { status: "completed", conclusion: "skipped", startedAt: T0, completedAt: T0 }), T0, own, null);
    upsertJob(db, REPO, job(2, { status: "completed", conclusion: "cancelled", startedAt: T0 + MIN, completedAt: T0 + MIN }), T0 + MIN, own, null);
    // One a runner did take, cancelled while it ran, used its minutes.
    upsertJob(db, REPO, job(3, { status: "completed", conclusion: "cancelled", startedAt: T0, completedAt: T0 + 90_000, runnerId: 12, runnerName: "r" }), T0 + 2 * MIN, own, null);
    expect([1, 2, 3].map((id) => getJob(db, id)!.minutes)).toEqual([null, null, 2]);
    expect(minutesAskedFor(db, REPO, "2026-12", "own")).toEqual({ jobs: 1, minutes: 2 });
  });

  test("own-runner minutes count only jobs matched to a runner record, and a match is kept", () => {
    const db = openDatabase(":memory:");
    const done = { status: "completed", conclusion: "success", startedAt: T0, completedAt: T0 + 5 * MIN, runnerId: 7, runnerName: "rm-looks-like-ours" };
    upsertJob(db, REPO, job(1, done), T0, own, "rnr_1");
    upsertJob(db, REPO, job(2, done), T0, own, null);
    // Seen again after the runner record is no longer matched: the match stands.
    upsertJob(db, REPO, job(1, done), T0 + MIN, own, null);
    expect(ownRunnerTotals(db, REPO, "2026-12")).toEqual({ jobs: 1, minutes: 5 });
    expect(getJob(db, 1)!.ownRunner).toBe("rnr_1");
    expect(getJob(db, 2)!.ownRunner).toBeNull();
  });

  test("served lately: jobs ended on own runners since a moment, by the quarter of an hour they ended in, of this repository only", () => {
    const db = openDatabase(":memory:");
    const ended = (at: number) => ({ status: "completed" as const, conclusion: "success", runnerId: 9, runnerName: "rm-a", startedAt: at - 5 * MIN, completedAt: at });
    upsertJob(db, REPO, job(1, ended(T0 - MIN)), T0, own, "rnr_1");
    upsertJob(db, REPO, job(2, ended(T0)), T0, own, "rnr_1");
    upsertJob(db, REPO, job(3, ended(T0 + MIN)), T0 + MIN, own, "rnr_2");
    upsertJob(db, REPO, job(7, ended(T0 + 16 * MIN)), T0 + 16 * MIN, own, "rnr_2");
    // Not on a runner of ours, still running, and another repository's: none of them is counted.
    upsertJob(db, REPO, job(4, ended(T0 + MIN)), T0 + MIN, own, null);
    upsertJob(db, REPO, job(5, { status: "in_progress", runnerId: 9, startedAt: T0 }), T0, own, "rnr_1");
    upsertJob(db, 2, job(6, ended(T0 + MIN)), T0 + MIN, own, "rnr_1");
    // T0 is on the hour: two jobs in its quarter, one in the next.
    expect(ownRunnerQuarters(db, REPO, T0)).toEqual([{ at: T0, jobs: 2, minutes: 10 }, { at: T0 + 15 * MIN, jobs: 1, minutes: 5 }]);
    expect(ownRunnerQuarters(db, REPO, T0 - MIN).map((entry) => [entry.at, entry.jobs])).toEqual([[T0 - 15 * MIN, 1], [T0, 2], [T0 + 15 * MIN, 1]]);
    expect(ownRunnerQuarters(db, REPO, T0 + 17 * MIN)).toEqual([]);
    expect(ownRunnerQuarters(db, 2, T0)).toEqual([{ at: T0, jobs: 1, minutes: 5 }]);
  });

  test("queued jobs are those with no runner, oldest first, of this repository only", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1, { createdAt: T0 + 2 }), T0, own, null);
    upsertJob(db, REPO, job(2, { createdAt: T0 + 1 }), T0, () => ({ askedFor: "dst:a", routed: true }), null);
    upsertJob(db, REPO, job(3, { status: "in_progress", runnerId: 4, startedAt: T0 }), T0, own, null);
    upsertJob(db, 2, job(4), T0, own, null);
    expect(queuedJobs(db, REPO).map((entry) => entry.jobId)).toEqual([2, 1]);
    expect(unfinishedRunIds(db, REPO)).toEqual([500]);
  });

  test("a status GitHub may add is treated as waiting until a runner has the job", () => {
    expect(statusOf({ status: "waiting", runnerId: null })).toBe("queued");
    expect(statusOf({ status: "pending", runnerId: null })).toBe("queued");
    expect(statusOf({ status: "requested", runnerId: 3 })).toBeNull();
    expect(statusOf({ status: "completed", runnerId: null })).toBe("completed");
  });

  test("a run is complete when every job seen of that attempt is", () => {
    const db = openDatabase(":memory:");
    expect(runIsComplete(db, REPO, 500, 1)).toBe(false);
    upsertJob(db, REPO, job(1, { status: "completed", startedAt: T0, completedAt: T0 + MIN }), T0, own, null);
    upsertJob(db, REPO, job(2), T0, own, null);
    expect(runIsComplete(db, REPO, 500, 1)).toBe(false);
    upsertJob(db, REPO, job(2, { status: "completed", startedAt: T0, completedAt: T0 + MIN }), T0, own, null);
    expect(runIsComplete(db, REPO, 500, 1)).toBe(true);
    expect(runIsComplete(db, REPO, 500, 2)).toBe(false);
  });

  test("minutes per workflow, largest first", () => {
    const db = openDatabase(":memory:");
    const done = (id: number, workflowName: string | null, minutes: number) =>
      upsertJob(db, REPO, job(id, { workflowName, status: "completed", startedAt: T0, completedAt: T0 + minutes * MIN }), T0, () => ({ askedFor: "dst:a", routed: true }), null);
    done(1, "ci", 3);
    done(2, "ci", 4);
    done(3, "release", 20);
    done(4, null, 1);
    expect(minutesByWorkflow(db, REPO, "2026-12", "dst:a")).toEqual([
      { name: "release", jobs: 1, minutes: 20 },
      { name: "ci", jobs: 2, minutes: 7 },
      { name: "(unnamed)", jobs: 1, minutes: 1 },
    ]);
  });

  test("jobs the switch did not route, newest first, since a moment", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1, { createdAt: T0 }), T0, () => ({ askedFor: "other", routed: false }), null);
    upsertJob(db, REPO, job(2, { createdAt: T0 + MIN }), T0, () => ({ askedFor: "dst:a", routed: false }), null);
    upsertJob(db, REPO, job(3, { createdAt: T0 + MIN }), T0, own, null);
    upsertJob(db, REPO, job(4, { createdAt: T0 + MIN }), T0, () => ({ askedFor: "other", routed: null }), null);
    expect(notRoutedJobs(db, REPO, 0).map((entry) => entry.jobId)).toEqual([2, 1]);
    expect(notRoutedJobs(db, REPO, T0 + 1).map((entry) => entry.jobId)).toEqual([2]);
  });

  test("at most twenty labels of a job are kept", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1, { labels: Array.from({ length: 30 }, (_, i) => `l${i}`) }), T0, own, null);
    expect(getJob(db, 1)!.labels).toHaveLength(20);
  });

  test("retention: thirteen periods of completed jobs, and a waiting job not seen for 26 hours is dropped", () => {
    const db = openDatabase(":memory:");
    const now = Date.parse("2026-12-26T12:00:00Z");
    const done = (id: number, when: string) =>
      upsertJob(db, REPO, job(id, { status: "completed", startedAt: Date.parse(when), completedAt: Date.parse(when) + MIN }), Date.parse(when), own, null);
    done(1, "2025-11-30T10:00:00Z");
    done(2, "2025-12-01T10:00:00Z");
    upsertJob(db, REPO, job(3), now - 27 * 3_600_000, own, null);
    upsertJob(db, REPO, job(4), now - 25 * 3_600_000, own, null);
    pruneJobs(db, now);
    expect([1, 2, 3, 4].map((id) => getJob(db, id) !== null)).toEqual([false, true, false, true]);
    expect(lastObservedAt(db, REPO)).toBe(now - 25 * 3_600_000);
  });

  test("the unfinished jobs of a run GitHub no longer has are forgotten; its completed ones stay", () => {
    const db = openDatabase(":memory:");
    upsertJob(db, REPO, job(1), T0, own, null);
    upsertJob(db, REPO, job(2, { status: "completed", startedAt: T0, completedAt: T0 + MIN }), T0, own, null);
    forgetUnfinished(db, REPO, 500);
    expect(getJob(db, 1)).toBeNull();
    expect(getJob(db, 2)).not.toBeNull();
  });
});
