/**
 * One owner for every fact (011 slice B1, T056 to T058). A scale set's runner is in the REST runner list as any
 * other runner is, so everything that reads that list sees it; each guard below keeps one of them from handling
 * it a second time. Each test was run against the code with its guard taken out and failed there; the guard it
 * is for is named in its title. SIMULATED against the stand-in; nothing here was validated live.
 */
import { describe, expect, test } from "bun:test";
import { getScaleSetJob, listScaleSetJobs } from "../../src/db/scale-sets";
import { getRunner, listActiveRunners } from "../../src/db/runners";
import { getHost } from "../../src/db/hosts";
import { getTarget } from "../../src/db/targets";
import { LINUX_ARM64 } from "../../shared/offerings";
import { waitingFor } from "../../src/core/demand";
import { standing } from "../targets-support";
import { report } from "../support";
import { finish, NAME, runnersOf, snapshotOf, theSet, turn, withScaleSet, type S } from "../scale-set-support";

const MIN = 60_000;
/** REST calls that remove a registration of a scale set's runner: by the id the Actions service gave it, or by the id REST lists it under. */
const restRemovals = (s: Pick<S, "h">) => {
  const ids = new Set(
    s.h.db
      .query<{ github_runner_id: number | null }, []>("SELECT github_runner_id FROM runners WHERE scale_set_id IS NOT NULL")
      .all()
      .flatMap((row) => (row.github_runner_id === null ? [] : [row.github_runner_id, row.github_runner_id + s.h.github.actions.restRunnerIdOffset]))
  );
  return [...s.h.github.deleteCalls, ...s.h.github.retireCalls.map((call) => call.runnerId)].filter((id) => ids.has(id)).length;
};
const scaleSetRemovals = (s: Pick<S, "h">) => s.h.github.actions.requests.filter((request) => request.method === "DELETE" && /\/agents\/\d+/.test(request.path));
const retiring = (s: Pick<S, "h">) => s.h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE retire_requested_at IS NOT NULL OR stop_requested_at IS NOT NULL").get()!.n;

/** A scale-set runner that is registered and online with no job: its job was cancelled as it came up. */
async function idleRunner(options: Parameters<typeof withScaleSet>[0] = {}, before: (s: S) => void = () => {}) {
  const s = await withScaleSet(options);
  before(s);
  s.h.github.actions.jobRunsMs = null;
  const job = s.h.github.actions.queueJob("acme/api", NAME);
  await s.service.stepAll();
  await s.h.reconciler.tick();
  const online = s.h.github.goOnline;
  s.h.github.goOnline = () => {};
  for (const host of s.f.hosts()) await s.f.work(host);
  s.h.github.goOnline = online;
  s.h.github.actions.cancelJob(job.requestId);
  const [runner] = runnersOf(s.h);
  s.h.github.goOnline(runner!.name);
  await turn(s);
  expect(runnersOf(s.h)[0]).toMatchObject({ state: "waiting" });
  return { s, runner: runner! };
}

describe("guard 1: the standing-runner allocation does not count, move or withdraw a scale set's runner (SIMULATED)", () => {
  test("an idle scale-set runner in an organization already at its maximum of standing runners: nothing is withdrawn, and the standing runner stays", async () => {
    // acme may hold one standing runner and holds it. The scale-set runner is acme's too, and idle.
    const { s, runner } = await idleRunner({ env: { SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" } });
    expect(getRunner(s.h.db, runner.id)!.targetId).toBe(s.acme.id);
    const before = standing(s.h);
    for (let i = 0; i < 20; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    expect(standing(s.h)).toEqual(before);
    expect(retiring(s)).toBe(0);
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(runnersOf(s.h)[0]).toMatchObject({ id: runner.id, state: "waiting" });
    expect(restRemovals(s)).toBe(0);
  });

  test("the organization is paused: its standing runner goes, and the scale set's runner and its job do not", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
    expect((await s.h.operator("PUT", `/api/targets/${s.acme.id}`, { paused: true })).status).toBe(200);
    for (let i = 0; i < 6; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    expect(standing(s.h)).toEqual({ octo: 1 });
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
    await finish(s, job.requestId);
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, job.jobId)).toMatchObject({ state: "completed", result: "succeeded" });
  });

  test("a job that names the scale set is not demand for standing runners, and an idle scale-set runner stands by for no standing job", async () => {
    const { s } = await idleRunner({ env: { SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" } });
    const host = getHost(s.h.db, s.f.hosts()[0]!.hostId)!;
    const acme = getTarget(s.h.db, s.acme.id)!;
    // As the observer would have stored it: a queued job of a served repository that asks for the scale set.
    s.h.github.queueJob([NAME], { repoFullName: "acme/api" });
    // And one that asks for a standing runner's labels.
    s.h.github.queueJob(["self-hosted", "linux", "ARM64"], { repoFullName: "acme/api" });
    for (let i = 0; i < 8; i++) {
      s.h.clock.advance(20_000);
      await s.h.reconciler.tick();
    }
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM job_observations WHERE status = 'queued'").get()).toEqual({ n: 2 });
    // One: the standing job. The scale set's job is not counted, and the idle scale-set runner covers nothing.
    expect(waitingFor(s.h.core, acme, host, LINUX_ARM64, listActiveRunners(s.h.db)).waiting).toBe(1);
    // Even should a host later be given the scale set's name as a label of its own (creation refuses the reverse order).
    expect(waitingFor(s.h.core, acme, { ...host, extraLabels: [NAME] }, LINUX_ARM64, listActiveRunners(s.h.db)).waiting).toBe(1);
  });
});

describe("guard 2: a scale-set registration is removed through the scale-set interface, and by nothing else (SIMULATED)", () => {
  test("idle withdrawal where REST knows the runner under another id: the scale-set id is the one removed, and REST removes nothing", async () => {
    const { s, runner } = await idleRunner({}, (made) => {
      made.h.github.actions.restRunnerIdOffset = 5000;
    });
    const scaleSetId = getRunner(s.h.db, runner.id)!.githubRunnerId!;
    // REST lists it under another id: a REST removal by the id held here would miss it, or hit another runner.
    s.h.clock.advance(2 * MIN + 1_000);
    await turn(s, 2);
    expect(runnersOf(s.h)).toEqual([]);
    expect(scaleSetRemovals(s).map((request) => request.path.split("/").pop())).toEqual([String(scaleSetId)]);
    expect(restRemovals(s)).toBe(0);
    expect(s.h.github.actions.runners.size).toBe(0);
  });

  test("stray detection: a scale-set runner in the REST list, under whatever id, is ours and is not deleted as a stranger", async () => {
    for (const offset of [0, 5000]) {
      const s = await withScaleSet();
      s.h.github.actions.restRunnerIdOffset = offset;
      s.h.github.actions.jobRunsMs = null;
      const job = s.h.github.actions.queueJob("acme/api", NAME);
      await turn(s, 2);
      for (let i = 0; i < 10; i++) {
        s.h.clock.advance(MIN);
        await turn(s);
      }
      expect(restRemovals(s)).toBe(0);
      expect(scaleSetRemovals(s)).toEqual([]);
      expect(runnersOf(s.h)).toHaveLength(1);
      expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
      expect(s.h.github.actions.jobs.get(job.requestId)!.state).toBe("running");
      // Not shown as a registration nobody here owns, whichever id REST lists it under.
      const snapshot = await snapshotOf(s.h);
      expect(snapshot.hosts.flatMap((host) => host.recovery.unrecognised.registrations)).toEqual([]);
      expect(snapshot.hosts.map((host) => host.counts.github?.unrecognised ?? null)).toEqual([0]);
      await finish(s, job.requestId);
    }
  });

  test("a runner stopped by the operator while idle: its registration goes through the scale-set interface", async () => {
    const { s, runner } = await idleRunner({ env: { SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" } });
    expect((await s.h.operator("POST", `/api/runners/${runner.id}/stop`, {})).status).toBeLessThan(300);
    for (let i = 0; i < 4; i++) {
      s.h.clock.advance(15_000);
      await turn(s);
    }
    expect(runnersOf(s.h)).toEqual([]);
    expect(scaleSetRemovals(s)).toHaveLength(1);
    expect(restRemovals(s)).toBe(0);
    expect(s.h.github.actions.runners.size).toBe(0);
  });

  test("its host is lost with the runner registered: recovery removes the registration through the scale-set interface, not through REST", async () => {
    const { s, runner } = await idleRunner({ env: { SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" } });
    // The host says nothing more. Recovery is the reconciler's, as for any runner.
    for (let elapsed = 0; elapsed < 30 * MIN && runnersOf(s.h).length > 0; elapsed += 30_000) {
      s.h.clock.advance(30_000);
      await s.service.stepAll();
      await s.h.reconciler.tick();
    }
    const row = s.h.db.query<{ state: string; registration_retired: number | null }, [string]>("SELECT state, registration_retired FROM runners WHERE id = ?").get(runner.id)!;
    expect(restRemovals(s)).toBe(0);
    if (row.registration_retired === 1) {
      expect(scaleSetRemovals(s)).toHaveLength(1);
      expect(s.h.github.actions.runners.size).toBe(0);
    } else {
      // Not removed while its host may still hold it: nothing was removed by any other way either.
      expect(scaleSetRemovals(s)).toEqual([]);
      expect(s.h.github.actions.runners.size).toBe(1);
    }
  });

  test("REST knows the runner under another id: whether it ran a job, and whether it is busy when stopped, is not asked of REST by the id held here", async () => {
    // Idle, and its container exits by itself: it took no job, whatever REST says of the id held here.
    const idle = await idleRunner({ env: { SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" } }, (made) => {
      made.h.github.actions.restRunnerIdOffset = 5000;
    });
    const host = idle.s.f.hosts()[0]!;
    idle.s.f.running.get(host.hostId)!.splice(0);
    const gets = idle.s.h.github.count("getRunner");
    await report(idle.s.h, host.token, idle.runner.id, { type: "container_exited", exitCode: 0 });
    await report(idle.s.h, host.token, idle.runner.id, { type: "cleanup", containerRemoved: true });
    expect(idle.s.h.github.count("getRunner")).toBe(gets);
    // Not called a runner that ran its job: it is asked about again, and then it failed before taking one.
    expect(getRunner(idle.s.h.db, idle.runner.id)).toMatchObject({ state: "waiting", jobId: null });
    for (let i = 0; i < 6; i++) {
      idle.s.h.clock.advance(30_000);
      await idle.s.h.reconciler.tick();
    }
    expect(getRunner(idle.s.h.db, idle.runner.id)).toMatchObject({ state: "failed", jobId: null });
    expect(getRunner(idle.s.h.db, idle.runner.id)!.stateReason).toStartWith("exited_before_job:");

    // Busy, and the operator stops it without confirming: it is found busy by its name, and refused.
    const s = await withScaleSet();
    s.h.github.actions.restRunnerIdOffset = 5000;
    s.h.github.actions.jobRunsMs = null;
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const online = s.h.github.goOnline;
    s.h.github.goOnline = () => {};
    for (const each of s.f.hosts()) await s.f.work(each);
    s.h.github.goOnline = online;
    const [runner] = runnersOf(s.h);
    s.h.core.kick = () => {};
    s.h.github.goOnline(runner!.name);
    expect(getRunner(s.h.db, runner!.id)!.state).toBe("starting");
    const refused = await s.h.operator("POST", `/api/runners/${runner!.id}/stop`, {});
    expect(refused.status).toBe(409);
    expect(getRunner(s.h.db, runner!.id)!.state).toBe("busy");
  });

  test("GitHub refuses the removal because the runner has a job: it is left, asked again later, and never forced through REST", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    const [runner] = runnersOf(s.h);
    // The operator stops the runner while its job runs: the registration cannot be removed yet.
    expect((await s.h.operator("POST", `/api/runners/${runner!.id}/stop`, { confirmBusy: true })).status).toBeLessThan(300);
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(15_000);
      await turn(s);
    }
    expect(restRemovals(s)).toBe(0);
    expect(s.h.github.actions.jobs.get(job.requestId)!.state).toBe("running");
    await finish(s, job.requestId);
    await turn(s, 2);
    expect(runnersOf(s.h)).toEqual([]);
    expect(restRemovals(s)).toBe(0);
    expect(s.h.github.actions.runners.size).toBe(0);
  });
});

describe("guard 3: a message never changes a runner's state (SIMULATED)", () => {
  const stateOf = (s: Pick<S, "h">, id: string) => s.h.db.query<{ state: string; state_changed_at: number; ended_at: number | null }, [string]>("SELECT state, state_changed_at, ended_at FROM runners WHERE id = ?").get(id)!;

  test("started, completed: the row keeps the state the reconciler and its host gave it, through every message about its job", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const set = theSet(s.h);
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    // Registered, and its container not yet reported online: "starting".
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const online = s.h.github.goOnline;
    s.h.github.goOnline = () => {};
    for (const host of s.f.hosts()) await s.f.work(host);
    s.h.github.goOnline = online;
    const [runner] = runnersOf(s.h);
    const starting = stateOf(s, runner!.id);
    expect(starting.state).toBe("starting");

    // It comes online and takes the job at GitHub. Only the messages are read: no reconciler pass, no host.
    s.h.core.kick = () => {};
    s.h.clock.advance(5_000);
    s.h.github.goOnline(runner!.name);
    await s.service.stepAll();
    await s.service.stepAll();
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "running", runnerId: runner!.id });
    // The job is on the row; the state is not touched.
    expect(getRunner(s.h.db, runner!.id)).toMatchObject({ jobRepoFullName: "acme/api", jobName: expect.any(String) });
    expect(stateOf(s, runner!.id)).toEqual(starting);

    // The reconciler sees it busy in the listing: that is where the state comes from.
    await s.h.reconciler.tick();
    const busy = stateOf(s, runner!.id);
    expect(busy.state).toBe("busy");

    // The job completes at GitHub. Only the message is read.
    s.h.clock.advance(60_000);
    s.h.github.actions.finishJob(job.requestId);
    await s.service.stepAll();
    await s.service.stepAll();
    expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "completed", result: "succeeded" });
    expect(stateOf(s, runner!.id)).toEqual(busy);
    expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
  });

  test("a message that says a job completed on a runner whose host never said so does not end the runner, and no second runner is started for it", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    const [runner] = runnersOf(s.h);
    s.h.core.kick = () => {};
    s.h.github.actions.finishJob(job.requestId);
    await s.service.stepAll();
    await s.service.stepAll();
    expect(stateOf(s, runner!.id).ended_at).toBeNull();
    expect(runnersOf(s.h)).toHaveLength(1);
  });
});

describe("a job is counted once (SIMULATED)", () => {
  test("one observation of the REST job, as a job of our own runner; no cloud minutes; the scale set's own record sums nothing", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    const [runner] = runnersOf(s.h);
    for (let i = 0; i < 12; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    await finish(s, job.requestId);
    for (let i = 0; i < 6; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    const row = getScaleSetJob(s.h.db, theSet(s.h).id, job.jobId)!;
    const observed = s.h.db.query<{ job_id: number; own_runner: string | null; status: string; runner_name: string | null }, []>("SELECT job_id, own_runner, status, runner_name FROM job_observations").all();
    const ours = observed.filter((entry) => entry.runner_name === runner!.name);
    expect(ours).toHaveLength(1);
    expect(ours[0]).toMatchObject({ job_id: row.restJobId!, own_runner: runner!.id });
    expect(ours[0]!.status).toBe("completed");
    // It ran on our own runner: no cloud minutes are counted for it, in any period.
    const cloud = JSON.stringify((await snapshotOf(s.h)).cloud ?? null);
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM job_observations WHERE own_runner IS NULL AND status = 'completed'").get()).toEqual({ n: 0 });
    expect(cloud).not.toContain(job.jobId);
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE job_id = ?").get(row.restJobId!)).toEqual({ n: 1 });
  });
});
