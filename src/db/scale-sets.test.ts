import { describe, expect, test } from "bun:test";
import { openDatabase } from "./schema";
import {
  accountMaximum,
  appendScaleSetEvent,
  lastTakenBackAt,
  setAccountMaximum,
  closeAsGone,
  getScaleSet,
  getScaleSetJob,
  insertScaleSet,
  jobCounts,
  listScaleSetEvents,
  listScaleSets,
  mayMove,
  recordAnnounced,
  recordAssigned,
  recordCompleted,
  recordOutside,
  recordStarted,
  scaleSetsOfTarget,
  setRestJob,
  updateScaleSet,
  type JobFacts,
  type ScaleSetJobState,
} from "./scale-sets";

const T0 = 1_700_000_000_000;

function fresh() {
  const db = openDatabase(":memory:");
  db.run("INSERT INTO github_apps (id, app_id, slug, private_key, created_public, created_owner, created_at, updated_at, created_by) VALUES ('app2', '2', 's', 'k', 0, '', 0, 0, 't')");
  for (const [id, account] of [["tgt_a", "acme"], ["tgt_b", "bolt"]] as const) {
    db.run("INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, position, created_at, created_by) VALUES (?, 'organization', 'app2', ?, ?, 'Organization', 1, ?, 0, 't')", [
      id,
      id === "tgt_a" ? 20 : 40,
      account,
      id === "tgt_a" ? 1 : 2,
    ]);
  }
  const make = (targetId: string, githubId: number | null = 5) =>
    insertScaleSet(db, { targetId, offering: "linux/arm64/docker-container", name: "running-man-linux-arm64", githubId, runnerGroupId: 3, written: { name: "running-man-linux-arm64", runnerGroupId: 3, labels: ["running-man-linux-arm64"] }, createdBy: "alice" }, T0);
  return { db, make };
}

const facts = (id: string, over: Partial<JobFacts> = {}): JobFacts => ({
  messageJobId: id,
  requestId: "0",
  repoId: 21,
  repoFullName: "acme/api",
  runId: "900",
  workflowRef: "acme/api/.github/workflows/ci.yml@refs/heads/main",
  displayName: "build",
  eventName: "push",
  queuedAt: T0,
  assignedAt: T0 + 1_000,
  runnerAssignedAt: null,
  finishedAt: null,
  ...over,
});

describe("scale sets", () => {
  test("two organizations hold a scale set of the same name as two records, each found by its target and GitHub's id", () => {
    const { db, make } = fresh();
    const a = make("tgt_a", 5);
    const b = make("tgt_b", 9);
    expect(a.name).toBe(b.name);
    expect(a.id).not.toBe(b.id);
    expect(scaleSetsOfTarget(db, "tgt_a").map((set) => set.githubId)).toEqual([5]);
    expect(scaleSetsOfTarget(db, "tgt_b").map((set) => set.githubId)).toEqual([9]);
    expect(listScaleSets(db)).toHaveLength(2);
  });

  test("one per target and kind, and one per target and name, among those not removed", () => {
    const { db, make } = fresh();
    const first = make("tgt_a");
    expect(() => make("tgt_a")).toThrow();
    updateScaleSet(db, first.id, { removedAt: T0 + 1 });
    expect(() => make("tgt_a")).not.toThrow();
    expect(listScaleSets(db)).toHaveLength(1);
  });

  test("a patch writes what it names and nothing else; statistics and the written record survive a round trip", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    updateScaleSet(db, set.id, { statistics: { available: 0, acquired: 0, assigned: 2, running: 1, registered: 1, busy: 1, idle: 0 }, statisticsAt: T0 + 5, sessionId: "s-1", holdCode: "outside_job" });
    const after = getScaleSet(db, set.id)!;
    expect(after.statistics?.assigned).toBe(2);
    expect(after.sessionId).toBe("s-1");
    expect(after.holdCode).toBe("outside_job");
    expect(after.written).toEqual(set.written);
    expect(after.githubId).toBe(5);
  });

  test("an event's detail is scrubbed of anything that looks like a credential", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    appendScaleSetEvent(db, set.id, "held", T0, "alice", { detail: "Authorization: Bearer ghs_abcdefghijklmnopqrstuvwxyz0123456789" });
    const stored = JSON.stringify(listScaleSetEvents(db, set.id));
    expect(stored).not.toContain("ghs_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(listScaleSetEvents(db, set.id)[0]!.by).toBe("alice");
  });
});

describe("the job record", () => {
  const states: ScaleSetJobState[] = ["announced", "assigned", "running", "completed", "taken_back", "gone", "outside"];

  test("the transitions are those of the data model, and no other", () => {
    const allowed = new Set(["announced>assigned", "announced>taken_back", "announced>completed", "announced>gone", "announced>running", "assigned>running", "assigned>completed", "assigned>taken_back", "assigned>gone", "running>completed", "taken_back>assigned", "taken_back>gone", "taken_back>running"]);
    for (const from of states) for (const to of states) expect(`${from}>${to} ${mayMove(from, to)}`).toBe(`${from}>${to} ${allowed.has(`${from}>${to}`)}`);
  });

  test("assigned, started, completed: keyed by the scale set and the message's job id, with minutes and period", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    expect(recordAssigned(db, set.id, facts("job-1"), T0)).toBe("created");
    expect(recordStarted(db, set.id, facts("job-1", { runnerAssignedAt: T0 + 10_000 }), { runnerId: "rnr_1", githubRunnerId: 77, githubRunnerName: "rm-a-1" }, T0 + 10_000)).toBe("changed");
    expect(recordCompleted(db, set.id, facts("job-1", { runnerAssignedAt: T0 + 10_000, finishedAt: T0 + 100_000 }), "succeeded", true, T0 + 100_000)).toBe("changed");
    const job = getScaleSetJob(db, set.id, "job-1")!;
    expect(job).toMatchObject({ state: "completed", arrived: "assigned", result: "succeeded", runnerId: "rnr_1", githubRunnerName: "rm-a-1", minutes: 2, period: "2023-11", takeBacks: 0 });
    // The same id under another scale set is another job.
    const other = make("tgt_b", 9);
    expect(getScaleSetJob(db, other.id, "job-1")).toBeNull();
  });

  test("every message twice leaves the same row", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    const steps = [
      () => recordAssigned(db, set.id, facts("job-1"), T0),
      () => recordStarted(db, set.id, facts("job-1", { runnerAssignedAt: T0 + 10_000 }), { runnerId: "rnr_1", githubRunnerId: 77, githubRunnerName: "rm-a-1" }, T0 + 10_000),
      () => recordCompleted(db, set.id, facts("job-1", { finishedAt: T0 + 70_000 }), "succeeded", true, T0 + 70_000),
    ];
    for (const step of steps) {
      step();
      const once = JSON.stringify(getScaleSetJob(db, set.id, "job-1"));
      expect(step()).toBe("unchanged");
      expect(JSON.stringify(getScaleSetJob(db, set.id, "job-1"))).toBe(once);
    }
  });

  test("a take-back is counted only by a later assignment, never by the same message twice", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    recordAssigned(db, set.id, facts("job-1"), T0);
    expect(recordCompleted(db, set.id, facts("job-1", { finishedAt: T0 + 60_000 }), "canceled", false, T0 + 60_000)).toBe("changed");
    expect(getScaleSetJob(db, set.id, "job-1")).toMatchObject({ state: "taken_back", takeBacks: 0, minutes: null });
    // The first assignment's message again: nothing.
    expect(recordAssigned(db, set.id, facts("job-1"), T0 + 61_000)).toBe("unchanged");
    expect(getScaleSetJob(db, set.id, "job-1")!.state).toBe("taken_back");
    // A later assignment: assigned again, one take-back.
    expect(recordAssigned(db, set.id, facts("job-1", { assignedAt: T0 + 90_000 }), T0 + 90_000)).toBe("changed");
    expect(recordAssigned(db, set.id, facts("job-1", { assignedAt: T0 + 90_000 }), T0 + 91_000)).toBe("unchanged");
    expect(getScaleSetJob(db, set.id, "job-1")).toMatchObject({ state: "assigned", takeBacks: 1, result: null, finishedAt: null });
  });

  test("a job that ran and was cancelled is completed, not taken back", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    recordAssigned(db, set.id, facts("job-1"), T0);
    recordStarted(db, set.id, facts("job-1"), { runnerId: null, githubRunnerId: 77, githubRunnerName: "rm-a-1" }, T0 + 5_000);
    recordCompleted(db, set.id, facts("job-1", { finishedAt: T0 + 9_000 }), "canceled", true, T0 + 9_000);
    expect(getScaleSetJob(db, set.id, "job-1")).toMatchObject({ state: "completed", result: "canceled" });
  });

  test("an illegal transition is refused and leaves the row as it was", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    recordAssigned(db, set.id, facts("job-1"), T0);
    recordStarted(db, set.id, facts("job-1"), { runnerId: null, githubRunnerId: 77, githubRunnerName: "rm-a-1" }, T0 + 5_000);
    recordCompleted(db, set.id, facts("job-1", { finishedAt: T0 + 9_000 }), "succeeded", true, T0 + 9_000);
    const before = JSON.stringify(getScaleSetJob(db, set.id, "job-1"));
    expect(recordAssigned(db, set.id, facts("job-1", { assignedAt: T0 + 99_000 }), T0 + 99_000)).toBe("refused");
    expect(recordStarted(db, set.id, facts("job-1"), { runnerId: null, githubRunnerId: 78, githubRunnerName: "rm-a-2" }, T0 + 99_000)).toBe("refused");
    expect(JSON.stringify(getScaleSetJob(db, set.id, "job-1"))).toBe(before);
  });

  test("announced, then assigned: one row, and it remembers how it arrived", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    expect(recordAnnounced(db, set.id, facts("job-1", { requestId: "9007199254741993", assignedAt: null }), T0)).toBe("created");
    expect(recordAnnounced(db, set.id, facts("job-1", { requestId: "9007199254741993", assignedAt: null }), T0)).toBe("unchanged");
    expect(recordAssigned(db, set.id, facts("job-1", { requestId: "9007199254741993" }), T0 + 1_000)).toBe("changed");
    expect(getScaleSetJob(db, set.id, "job-1")).toMatchObject({ state: "assigned", arrived: "announced", requestId: "9007199254741993" });
  });

  test("a job from outside is recorded once and never becomes anything else", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    expect(recordOutside(db, set.id, facts("job-x", { repoId: null, repoFullName: "acme/other" }), "assigned", T0)).toBe("created");
    expect(recordOutside(db, set.id, facts("job-x"), "assigned", T0)).toBe("unchanged");
    expect(recordAssigned(db, set.id, facts("job-x"), T0)).toBe("refused");
    expect(recordStarted(db, set.id, facts("job-x"), { runnerId: null, githubRunnerId: 1, githubRunnerName: "n" }, T0)).toBe("refused");
    expect(jobCounts(db, set.id)).toMatchObject({ outside: 1, waiting: 0, running: 0 });
  });

  test("the REST job is joined by the runner that ran it; the counts say what waits and what runs", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    recordAssigned(db, set.id, facts("job-1"), T0);
    recordAssigned(db, set.id, facts("job-2", { assignedAt: T0 + 3_000 }), T0);
    recordStarted(db, set.id, facts("job-2"), { runnerId: "rnr_2", githubRunnerId: 77, githubRunnerName: "rm-a-2" }, T0 + 5_000);
    setRestJob(db, "rnr_2", 70001, "https://github.com/acme/api/actions/runs/900/job/70001");
    expect(getScaleSetJob(db, set.id, "job-2")).toMatchObject({ restJobId: 70001 });
    expect(getScaleSetJob(db, set.id, "job-1")!.restJobId).toBeNull();
    expect(jobCounts(db, set.id)).toEqual({ waiting: 1, running: 1, oldestWaitingAt: T0 + 1_000, takenBack: 0, outside: 0, longestAssignedSince: T0, lastOffer: 0 });
  });

  test("rows that wait for nothing are closed, the longest unheard-of first and no more than asked", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    recordAssigned(db, set.id, facts("job-1"), T0);
    recordAssigned(db, set.id, facts("job-2"), T0 + 10);
    recordAssigned(db, set.id, facts("job-3"), T0 + 20);
    expect(closeAsGone(db, set.id, ["assigned"], T0 + 1_000, T0 + 1_000, 1)).toBe(1);
    expect(getScaleSetJob(db, set.id, "job-1")!.state).toBe("gone");
    expect(getScaleSetJob(db, set.id, "job-2")!.state).toBe("assigned");
    expect(closeAsGone(db, set.id, ["assigned"], T0 + 15, T0 + 2_000)).toBe(1);
    expect(getScaleSetJob(db, set.id, "job-3")!.state).toBe("assigned");
  });

  test("nothing is indexed or keyed by a request id", () => {
    const { db } = fresh();
    const indexes = db.query<{ sql: string | null }, []>("SELECT sql FROM sqlite_master WHERE tbl_name = 'scale_set_jobs'").all().map((row) => row.sql ?? "");
    expect(indexes.filter((sql) => /INDEX/.test(sql) && /request_id/.test(sql))).toEqual([]);
    expect(indexes.join("\n")).toContain("PRIMARY KEY (scale_set_id, message_job_id)");
  });
});

describe("sharing slots (slice B2)", () => {
  test("whose turn it was is kept: since when it holds the offer, and when its last turn began", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    expect(getScaleSet(db, set.id)).toMatchObject({ offeredSince: null, lastOfferedAt: null });
    updateScaleSet(db, set.id, { offeredSince: T0 + 5, lastOfferedAt: T0 + 5 });
    updateScaleSet(db, set.id, { offeredSince: null });
    expect(getScaleSet(db, set.id)).toMatchObject({ offeredSince: null, lastOfferedAt: T0 + 5 });
  });

  test("an account's maximum is on its installation: none until set, and false for an installation nobody accepted", () => {
    const { db } = fresh();
    db.run("INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by) VALUES (20, 'acme', 'Organization', 0, 't')");
    expect(accountMaximum(db, 20)).toBeNull();
    expect(setAccountMaximum(db, 20, 3)).toBe(true);
    expect(accountMaximum(db, 20)).toBe(3);
    expect(setAccountMaximum(db, 20, null)).toBe(true);
    expect(accountMaximum(db, 20)).toBeNull();
    expect(setAccountMaximum(db, 99, 3)).toBe(false);
    // The schema itself refuses what the route refuses.
    for (const bad of [0, 65]) expect(() => setAccountMaximum(db, 20, bad)).toThrow();
  });

  test("when a job was last taken back and not given again: none while every job is assigned, running or ended", () => {
    const { db, make } = fresh();
    const set = make("tgt_a");
    expect(lastTakenBackAt(db, set.id)).toBeNull();
  });
});
