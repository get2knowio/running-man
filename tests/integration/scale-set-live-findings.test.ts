/**
 * What the first run of scale sets with Running Man itself found (REPORTED by the operator on 2027-01-01, one
 * organization: specs/011-scale-sets/evidence/live-run-2027-01-01.md), played against the stand-in:
 *
 *  - #298: the number GitHub is sent does not count a runner on a host that starts nothing, so the next job is not
 *    given to that host in the instant the running one ends (one host here and two; the drain for an update of a
 *    worker is in scale-set-update-drain.test.ts);
 *  - #299: a run cancelled while its job's runner was starting is not "waited for a slot; GitHub took it back", and
 *    a take-back that is shown lapses: with the next job that starts, after a day, or when the operator has seen it;
 *  - #300: a job whose runner is busy counts as running before GitHub's message says so, and "given … with no
 *    runner started" is not said of a job whose runner was started.
 *
 * SIMULATED: it shows what the logic does, and nothing about GitHub. Time is the harness's clock, moved by hand.
 */
import { describe, expect, test } from "bun:test";
import { LINUX_ARM64 } from "../../shared/offerings";
import { capacityToSend } from "../../src/core/scale-set-session";
import { getScaleSetJob, listScaleSetEvents, listScaleSetJobs, TAKE_BACK_SHOWN_MS, takeBackMark } from "../../src/db/scale-sets";
import { exited, NAME, restart, runnersOf, snapshotOf, theSet, turn, viewOf, withScaleSet, type S } from "../scale-set-support";
import { pollMac } from "../support";

const SEC = 1000;
const MIN = 60 * SEC;

const fakeOf = (s: Pick<S, "h">) => s.h.github.actions;
const atGitHub = (s: Pick<S, "h">) => fakeOf(s).scaleSets.get(theSet(s.h).githubId!)!;
const eventsOf = (s: Pick<S, "h">, type: string) => listScaleSetEvents(s.h.db, theSet(s.h).id, 200).filter((event) => event.type === type);
const strip = async (s: Pick<S, "h">) => (await snapshotOf(s.h)).landscape!.attention.filter((entry) => entry.kind === "scale_set").map((entry) => entry.line);
const drain = async (s: Pick<S, "h">, hostId: string, on: boolean) => expect((await s.h.operator("PUT", `/api/hosts/${hostId}/capacity`, { drain: on })).status).toBe(200);

/** Every host asks and is told, and starts nothing: in contact, and not doing as it is told. */
async function askOnly(s: Pick<S, "h" | "f" | "maximum">) {
  for (const host of s.f.hosts()) await pollMac(s.h, host.token, s.maximum, s.f.running.get(host.hostId)!.map((runner) => runner.id));
}

/** The hosts and the reconciler go on; the scale set's loop does not: no message from GitHub is read. */
async function withoutMessages(s: Pick<S, "h" | "f">, ms = 0) {
  s.h.clock.advance(ms);
  await s.h.reconciler.tick();
  for (const host of s.f.hosts()) await s.f.work(host);
  await s.h.reconciler.tick();
}

/** A job is given, its runner started, and the job runs on it. Every message has been read. */
async function running(s: S) {
  const job = fakeOf(s).queueJob("acme/api", NAME);
  for (let i = 0; i < 6 && (job.state as string) !== "running"; i++) {
    s.h.clock.advance(5 * SEC);
    await turn(s);
  }
  expect(job.state as string).toBe("running");
  return job;
}

/** The running job ends at GitHub, in one instant there; then its host says its runner is over. */
async function ends(s: S, job: { requestId: string }) {
  const runner = fakeOf(s).runners.get(fakeOf(s).jobs.get(job.requestId)!.runnerId!)!;
  fakeOf(s).finishJob(job.requestId);
  return () => exited(s, runner.name);
}

describe("#298: the number GitHub is sent counts no runner on a host that starts nothing (SIMULATED)", () => {
  test("one host, drained by the operator under a running job: the number goes to 0 while the job runs, a job queued meanwhile is not given when the running one ends, and is given and started when the host is resumed", async () => {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    const first = await running(s);
    expect(atGitHub(s).capacity).toBeGreaterThanOrEqual(1);
    const host = s.f.hosts()[0]!;

    await drain(s, host.hostId, true);
    s.h.clock.advance(5 * SEC);
    await turn(s);
    // The job goes on; the number no longer counts its runner, and nothing is offered.
    expect(runnersOf(s.h).map((runner) => runner.state)).toEqual(["busy"]);
    expect(capacityToSend(s.h.core, theSet(s.h))).toBe(0);
    expect(atGitHub(s).capacity).toBe(0);
    expect(await viewOf(s.h)).toMatchObject({ state: "no_host", capacity: { reported: 0, offered: 0 } });

    const next = fakeOf(s).queueJob("acme/api", NAME);
    s.h.clock.advance(5 * SEC);
    await turn(s);
    expect(next.state).toBe("waiting");

    // The instant the running job ends: GitHub holds a 0, so it gives nothing, before anybody here knows of the end.
    const hostSays = await ends(s, first);
    expect(next.state).toBe("waiting");
    await hostSays();
    for (let i = 0; i < 6; i++) {
      s.h.clock.advance(10 * SEC);
      await turn(s);
      expect(next.state).toBe("waiting");
      expect(atGitHub(s).capacity).toBe(0);
    }
    const shown = await viewOf(s.h);
    expect(shown.place).toMatchObject({ waiting: 0, line: null, takenBack: 0 });
    expect(shown.jobs).toMatchObject({ waiting: 0, running: 0 });
    expect(shown.jobs.noRunner.count).toBe(0);
    expect(listScaleSetJobs(s.h.db, theSet(s.h).id, "assigned")).toEqual([]);

    // The drain ends: the capacity returns, the job is given on it and started, on its first assignment.
    await drain(s, host.hostId, false);
    for (let i = 0; i < 8 && (next.state as string) !== "running"; i++) {
      s.h.clock.advance(5 * SEC);
      await turn(s);
    }
    expect(next.state as string).toBe("running");
    expect(next.requeues).toBe(0);
    expect(atGitHub(s).capacity).toBeGreaterThanOrEqual(1);
    expect(fakeOf(s).violations).toEqual([]);
  });

  test("two hosts, the one with the running job drained: its runner is not in the number, the other host's free slots are; the next job is given at once and started on the other host, and the number does not move when the drained host's runner ends", async () => {
    const s = await withScaleSet({ hosts: ["linux-arm64", "linux-arm64"] });
    fakeOf(s).jobRunsMs = null;
    const first = await running(s);
    const [runner] = runnersOf(s.h);
    const drained = s.f.hosts().find((host) => host.hostId === runner!.host_id)!;
    const other = s.f.hosts().find((host) => host.hostId !== runner!.host_id)!;
    const freeElsewhere = () => s.h.core.scaleSets.room.get(`${other.hostId}/${LINUX_ARM64}`)!.free;

    await drain(s, drained.hostId, true);
    s.h.clock.advance(5 * SEC);
    await turn(s);
    expect(runnersOf(s.h).map((entry) => [entry.host_id, entry.state])).toEqual([[drained.hostId, "busy"]]);
    // Still listening: the other host can start a runner. What is sent is that host's free slots, and nothing for the runner that is live.
    const offered = freeElsewhere();
    expect(offered).toBeGreaterThanOrEqual(1);
    expect(await viewOf(s.h)).toMatchObject({ state: "listening", capacity: { reported: offered } });
    expect(atGitHub(s).capacity).toBe(offered);

    // A job queued now has a slot that can be used: it is given, and started on the host that starts runners.
    const next = fakeOf(s).queueJob("acme/api", NAME);
    for (let i = 0; i < 6 && (next.state as string) !== "running"; i++) {
      s.h.clock.advance(5 * SEC);
      await turn(s);
    }
    expect(next.state as string).toBe("running");
    const live = runnersOf(s.h);
    expect(live.map((entry) => entry.host_id).sort()).toEqual([drained.hostId, other.hostId].sort());
    // One runner that counts (the other host's) and that host's free slots: never the drained host's runner.
    expect(atGitHub(s).capacity).toBe(1 + freeElsewhere());
    const before = atGitHub(s).capacity;

    // The drained host's runner ends with a third job queued: the number was not counting it, so nothing changes,
    // and the third job is given against the other host's free slot or not at all — never against the drained one.
    const third = fakeOf(s).queueJob("acme/api", NAME);
    s.h.clock.advance(5 * SEC);
    await turn(s);
    const hostSays = await ends(s, first);
    await hostSays();
    for (let i = 0; i < 4; i++) {
      s.h.clock.advance(5 * SEC);
      await turn(s);
    }
    expect(runnersOf(s.h).filter((entry) => entry.host_id === drained.hostId)).toEqual([]);
    expect(atGitHub(s).capacity).toBeLessThanOrEqual(before!);
    expect(atGitHub(s).capacity).toBe(runnersOf(s.h).length + freeElsewhere());
    if ((third.state as string) === "running") expect(runnersOf(s.h).every((entry) => entry.host_id === other.hostId)).toBe(true);
    expect((await viewOf(s.h)).jobs.noRunner.count).toBe(0);

    // Resumed: the drained host's slots are in the number again.
    await drain(s, drained.hostId, false);
    for (let i = 0; i < 4; i++) {
      s.h.clock.advance(5 * SEC);
      await turn(s);
    }
    expect(atGitHub(s).capacity).toBeGreaterThan(runnersOf(s.h).length + freeElsewhere() - 1);
    expect(capacityToSend(s.h.core, theSet(s.h))).toBe(runnersOf(s.h).length + [...s.h.core.scaleSets.room.values()].reduce((sum, room) => sum + room.free, 0));
    expect(fakeOf(s).violations).toEqual([]);
  });
});

describe("#300: what Running Man itself knows of a job between its assignment and GitHub's message that it started (SIMULATED)", () => {
  test("the runner is busy and the message has not been read: the job counts as running, not as waiting; nothing is said of a job with no runner, on the row, in the strip, in the events or in the log — for as long as the message stays away; the message then confirms it", async () => {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    const job = fakeOf(s).queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    // Assigned, and a runner asked for: no host has taken the launch yet.
    expect((await viewOf(s.h)).jobs).toMatchObject({ waiting: 1, running: 0, runningUnconfirmed: 0 });

    // The host starts the runner and the job begins on it. GitHub's message that it started is not read.
    await withoutMessages(s);
    await withoutMessages(s, 5 * SEC);
    expect(job.state as string).toBe("running");
    expect(runnersOf(s.h).map((runner) => runner.state)).toEqual(["busy"]);
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, job.jobId)).toMatchObject({ state: "assigned", runnerId: null });
    let shown = await viewOf(s.h);
    expect(shown.jobs).toMatchObject({ waiting: 0, running: 1, runningUnconfirmed: 1 });
    expect(shown.runners).toMatchObject({ busy: 1 });

    // Two minutes on, the message still away: twice the time after which a job with no runner is a finding.
    for (let i = 0; i < 12; i++) {
      await withoutMessages(s, 10 * SEC);
      shown = await viewOf(s.h);
      expect(shown.jobs.noRunner).toEqual({ count: 0, since: null, lastOffer: 0, line: null });
      expect(shown.jobs).toMatchObject({ waiting: 0, running: 1, runningUnconfirmed: 1 });
      expect(await strip(s)).toEqual([]);
    }
    expect(eventsOf(s, "no_runner")).toEqual([]);
    expect(s.h.logs.some((line) => line.includes("scale_set_job_without_runner"))).toBe(false);

    // GitHub's message: the same job, now named, and no longer "as its runner reports".
    await s.service.stepAll();
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, job.jobId)).toMatchObject({ state: "running", runnerId: runnersOf(s.h)[0]!.id });
    expect((await viewOf(s.h)).jobs).toMatchObject({ waiting: 0, running: 1, runningUnconfirmed: 0 });
    expect(eventsOf(s, "no_runner")).toEqual([]);
  });

  test("a job that waited 54 seconds for its host and whose runner is then busy: at 60 seconds from its assignment nothing says \"for 1 min with no runner started\" (as the row did on 2027-01-01)", async () => {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    const host = s.f.hosts()[0]!;
    const job = fakeOf(s).queueJob("acme/api", NAME);
    // Given, and in that instant the host stops starting runners.
    const kick = s.h.core.kick;
    s.h.core.kick = () => {};
    await s.service.stepAll();
    s.h.core.kick = kick;
    expect(job.state).toBe("assigned");
    await drain(s, host.hostId, true);
    for (let elapsed = 0; elapsed < 50 * SEC; elapsed += 10 * SEC) {
      s.h.clock.advance(10 * SEC);
      await turn(s);
    }
    expect(runnersOf(s.h)).toEqual([]);
    expect((await viewOf(s.h)).jobs).toMatchObject({ waiting: 1, running: 0 });
    expect((await viewOf(s.h)).jobs.noRunner.count).toBe(0);

    // 54 seconds after the assignment the host is back and the runner is started and busy; no message is read.
    s.h.clock.advance(4 * SEC);
    await drain(s, host.hostId, false);
    await withoutMessages(s);
    await withoutMessages(s);
    expect(runnersOf(s.h).map((runner) => runner.state)).toEqual(["busy"]);
    // Six seconds later: 60 seconds since the assignment was recorded.
    await withoutMessages(s, 6 * SEC);
    let shown = await viewOf(s.h);
    expect(shown.jobs.noRunner).toEqual({ count: 0, since: null, lastOffer: 0, line: null });
    expect(shown.jobs).toMatchObject({ waiting: 0, running: 1, runningUnconfirmed: 1 });
    expect(await strip(s)).toEqual([]);
    await withoutMessages(s, 40 * SEC);
    shown = await viewOf(s.h);
    expect(shown.jobs.noRunner.line).toBeNull();
    expect(eventsOf(s, "no_runner")).toEqual([]);
  });

  test("the finding is still made when it is true: the host is told to start and does not — and its time is counted from when the assignment was recorded", async () => {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    fakeOf(s).queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const recorded = s.h.clock.now();
    for (let elapsed = 0; elapsed < 50 * SEC; elapsed += 10 * SEC) {
      s.h.clock.advance(10 * SEC);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await askOnly(s);
    }
    // A launch nobody has taken is not a runner started.
    expect(runnersOf(s.h).map((runner) => runner.state)).toEqual(["verifying"]);
    expect((await viewOf(s.h)).jobs.noRunner.count).toBe(0);
    s.h.clock.advance(10 * SEC);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const shown = await viewOf(s.h);
    expect(shown.jobs.noRunner).toMatchObject({ count: 1, since: recorded });
    expect(shown.jobs.noRunner.line).toContain("1 job has been given to this scale set for 1 min with no runner started");
    expect(eventsOf(s, "no_runner")).toHaveLength(1);
  });
});

describe("#299: \"waited for a slot; GitHub took it back\" (SIMULATED)", () => {
  /** A job is given and its runner taken by the host and starting; then the run is cancelled, as on 2027-01-01. */
  async function cancelledAsItsRunnerStarted() {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    const job = fakeOf(s).queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const online = s.h.github.goOnline;
    s.h.github.goOnline = () => {};
    for (const host of s.f.hosts()) await s.f.work(host);
    s.h.github.goOnline = online;
    expect(runnersOf(s.h).map((runner) => runner.state)).toEqual(["starting"]);
    s.h.clock.advance(1 * SEC);
    fakeOf(s).cancelJob(job.requestId);
    await s.service.stepAll();
    return { s, job };
  }

  /** A job is given, no host takes its launch, and after a minute its run is cancelled: as far as anybody can tell, a take-back. */
  async function takenBackWithNoRunner() {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    const job = fakeOf(s).queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    for (let elapsed = 0; elapsed < MIN; elapsed += 10 * SEC) {
      s.h.clock.advance(10 * SEC);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await askOnly(s);
    }
    fakeOf(s).cancelJob(job.requestId);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    return { s, job };
  }

  test("a run cancelled while its job's runner was starting is not one: nothing on the row, nothing in the strip, and not after later jobs, a change of mode or a restart either; the record still says what GitHub sent", async () => {
    const { s, job } = await cancelledAsItsRunnerStarted();
    const set = theSet(s.h);
    // What GitHub sent is what it sends for a take-back: the record is the same, so that a job given again is known.
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "taken_back", result: "canceled", takeBacks: 0 });
    expect(eventsOf(s, "taken_back").map((event) => event.detail)).toEqual([{ result: "canceled", job: job.jobId, waited: "runner" }]);
    let shown = await viewOf(s.h);
    expect(shown.place).toMatchObject({ takenBack: 0, takenBackLine: null, canAcknowledge: false });
    expect(await strip(s)).toEqual([]);

    await turn(s);
    shown = await viewOf(s.h);
    expect(shown.place).toMatchObject({ takenBack: 0, takenBackLine: null });
    // Restarted: what was written down says the same.
    const again = restart(s);
    await turn(again, 2);
    expect((await viewOf(again.h)).place).toMatchObject({ takenBack: 0, takenBackLine: null, canAcknowledge: false });
    expect(await strip(again)).toEqual([]);
    expect((await again.h.operator("POST", `/api/scale-sets/${set.id}/acknowledge`, {})).status).toBe(409);
  });

  test("with no runner started it is shown, as before, and says when it will stop being shown; a restart does not lose it", async () => {
    const { s, job } = await takenBackWithNoRunner();
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, job.jobId)).toMatchObject({ state: "taken_back" });
    expect(eventsOf(s, "taken_back").map((event) => event.detail)).toEqual([{ result: "canceled", job: job.jobId, waited: "slot" }]);
    const shown = await viewOf(s.h);
    expect(shown.place).toMatchObject({ takenBack: 1, canAcknowledge: true });
    expect(shown.place.takenBackLine).toContain("Waited for a slot; GitHub took it back once.");
    expect(shown.place.takenBackLine).toContain("Shown until a job of this scale set starts, for a day at most, or until it is marked as seen.");
    expect(await strip(s)).toEqual(["a job waited for a slot; GitHub took it back once"]);
    const again = restart(s);
    await again.service.stepAll();
    await again.h.reconciler.tick();
    await askOnly(again);
    await again.h.reconciler.tick();
    await again.service.stepAll();
    expect((await viewOf(again.h)).place).toMatchObject({ takenBack: 1, canAcknowledge: true });
  });

  test("it lapses with the next job of the scale set that is assigned and starts", async () => {
    const { s, job } = await takenBackWithNoRunner();
    expect((await viewOf(s.h)).place.takenBack).toBe(1);
    const next = fakeOf(s).queueJob("acme/api", NAME);
    for (let i = 0; i < 60 && (next.state as string) !== "running"; i++) {
      s.h.clock.advance(10 * SEC);
      // Assigned, and its runner not yet up: still shown.
      if ((next.state as string) === "assigned") expect((await viewOf(s.h)).place.takenBack).toBe(1);
      await turn(s);
    }
    expect(next.state as string).toBe("running");
    const shown = await viewOf(s.h);
    expect(shown.place).toMatchObject({ takenBack: 0, takenBackLine: null, canAcknowledge: false });
    expect(await strip(s)).toEqual([]);
    // The record of the job that went is not rewritten by that.
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, job.jobId)).toMatchObject({ state: "taken_back" });
  });

  test("it lapses after a day, by the record alone: whether or not the scale set's loop runs meanwhile", async () => {
    const { s, job } = await takenBackWithNoRunner();
    const set = theSet(s.h);
    const at = getScaleSetJob(s.h.db, set.id, job.jobId)!.lastSeenAt;
    expect((await viewOf(s.h)).place).toMatchObject({ takenBack: 1, canAcknowledge: true });
    expect(takeBackMark(s.h.db, set.id, at + TAKE_BACK_SHOWN_MS - 1)).toEqual({ count: 1, lapsing: 1 });
    expect(takeBackMark(s.h.db, set.id, at + TAKE_BACK_SHOWN_MS)).toEqual({ count: 0, lapsing: 0 });
    // And on the row, a day on, with the loop and the hosts going again.
    s.h.clock.advance(TAKE_BACK_SHOWN_MS);
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(10 * SEC);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await askOnly(s);
    }
    expect(await viewOf(s.h)).toMatchObject({ state: "listening", place: { takenBack: 0, takenBackLine: null, canAcknowledge: false } });
    expect(await strip(s)).toEqual([]);
  });

  test("the operator marks it as seen: it is no longer shown, who did so is written down, and there is nothing to mark twice", async () => {
    const { s, job } = await takenBackWithNoRunner();
    const set = theSet(s.h);
    s.h.clock.advance(5 * SEC);
    const answer = await s.h.operator("POST", `/api/scale-sets/${set.id}/acknowledge`, {});
    expect(answer.status).toBe(200);
    const snapshot = (await answer.json()) as Awaited<ReturnType<typeof snapshotOf>>;
    expect(snapshot.scaleSets![0]!.place).toMatchObject({ takenBack: 0, takenBackLine: null, canAcknowledge: false });
    expect(await strip(s)).toEqual([]);
    const [event] = eventsOf(s, "take_backs_acknowledged");
    expect(event).toMatchObject({ detail: { takeBacks: 1 } });
    expect(event!.by).not.toBeNull();
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "taken_back" });
    const twice = await s.h.operator("POST", `/api/scale-sets/${set.id}/acknowledge`, {});
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { error: string }).error).toBe("nothing_to_acknowledge");
    expect((await s.h.operator("POST", "/api/scale-sets/ss_none/acknowledge", {})).status).toBe(404);
    // Seen is about what was shown then: a later take-back is shown again.
    const later = fakeOf(s).queueJob("acme/api", NAME);
    s.h.clock.advance(10 * SEC);
    await s.service.stepAll();
    expect(later.state).toBe("assigned");
    // Its launch is one no host has taken (the hosts of this test only ask).
    s.h.clock.advance(10 * SEC);
    fakeOf(s).cancelJob(later.requestId);
    await s.service.stepAll();
    expect((await viewOf(s.h)).place).toMatchObject({ takenBack: 1, canAcknowledge: true });
  });

  test("a job that waits now, taken back and given again, is shown until it runs and cannot be marked as seen", async () => {
    const s = await withScaleSet();
    fakeOf(s).jobRunsMs = null;
    const job = fakeOf(s).queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    // No host takes the launch for five minutes: GitHub takes the job back and, with room reported, gives it again.
    for (let elapsed = 0; elapsed < 5 * MIN + 20 * SEC; elapsed += 10 * SEC) {
      s.h.clock.advance(10 * SEC);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await askOnly(s);
    }
    expect(job).toMatchObject({ state: "assigned", requeues: 1 });
    const shown = await viewOf(s.h);
    expect(shown.place).toMatchObject({ takenBack: 1, canAcknowledge: false });
    expect(shown.place.takenBackLine).not.toContain("Shown until");
    expect((await s.h.operator("POST", `/api/scale-sets/${theSet(s.h).id}/acknowledge`, {})).status).toBe(409);
    expect((await viewOf(s.h)).place.takenBack).toBe(1);
  });
});
