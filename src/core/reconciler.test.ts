import { describe, expect, test } from "bun:test";
import { listActiveRunners } from "../db/runners";
import { bringUp, claim, createHarness, enable, launch, poll, pollMac, ready, record, reconcileMac, report, startAndDeliver, type Harness, capacityPath, hostPath, pairHosts, selectRepo, type StandInKind } from "../../tests/support";

const state = async (h: Harness, id: string) => (await record(h, id)).runner;

/** Time passes while the worker keeps polling. */
async function elapse(h: Harness, token: string, ms: number) {
  for (let passed = 0; passed < ms; passed += 30_000) {
    h.clock.advance(Math.min(30_000, ms - passed));
    await poll(h, token, undefined);
    await h.reconciler.tick();
  }
}

describe("reconciler", () => {
  test("advances starting -> waiting -> busy and records the job", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("starting");

    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("waiting");

    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    const busy = await state(h, runner.id);
    expect(busy.state).toBe("busy");
    expect(busy.job).toMatchObject({ runId: 11, jobId: 22 });

    h.github.completeJob(runner.name, "failure");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    const done = await state(h, runner.id);
    // The job's own result is recorded apart from the runner's.
    expect(done).toMatchObject({ state: "finished", stateReason: null, registrationRetired: true });
    expect(done.job.conclusion).toBe("failure");
    const events = (await record(h, runner.id)).events.map((e: any) => e.type);
    for (const type of ["online", "busy", "job_matched", "container_exited", "cleanup_registration"]) expect(events).toContain(type);
  });

  test("advances several runners independently from one listing per tick", async () => {
    const { h, token } = await ready();
    await enable(h, token, 3);
    const [a, b, c] = await bringUp(h, token, 3, { online: false });
    h.github.goOnline(a!.name);
    h.github.takeJob(b!.name);
    const before = h.github.listCalls;
    await h.reconciler.tick();
    expect(h.github.listCalls - before).toBe(1);
    expect((await Promise.all([a, b, c].map((r) => state(h, r!.id)))).map((r) => r.state)).toEqual(["waiting", "busy", "starting"]);
  });

  test("one tick with four hosts asks GitHub for the runner list exactly as often as with one", async () => {
    const listed = async (kinds: StandInKind[]) => {
      const h = createHarness();
      await selectRepo(h);
      const hosts = await pairHosts(h, kinds);
      for (const host of hosts) {
        await enable(h, host.token, 1, 1, host.hostId);
        await bringUp(h, host.token);
      }
      const counts: number[] = [];
      for (let tick = 0; tick < 5; tick++) {
        h.clock.advance(5_000);
        const before = h.github.count("listRunners");
        await h.reconciler.tick();
        counts.push(h.github.count("listRunners") - before);
      }
      return counts;
    };
    const one = await listed(["mac"]);
    const four = await listed(["mac", "linux-x64", "linux-arm64", "linux-x64"]);
    expect(one).toEqual([1, 1, 1, 1, 1]);
    expect(four).toEqual(one);
  });

  test("collects the conclusions of several ended runners", async () => {
    const { h, token } = await ready();
    await enable(h, token, 3);
    const up = await bringUp(h, token, 3);
    for (const runner of up) h.github.takeJob(runner.name);
    await h.reconciler.tick();
    for (const runner of up) await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    for (const runner of up) h.github.jobs.set(runner.name, { ...h.github.jobs.get(runner.name)!, conclusion: "success" });
    h.clock.advance(20_000);
    await h.reconciler.tick();
    for (const runner of up) expect((await state(h, runner.id)).job.conclusion).toBe("success");
  });

  test("keeps the exit code, and a GitHub error changes no state", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    h.github.failing.add("listRunners");
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("waiting");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
    expect((await state(h, runner.id)).processExitCode).toBe(137);
  });

  test("goes straight to busy when the job arrives between ticks", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("busy");
  });

  test("counts a job that started and ended between ticks", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    h.github.takeJob(runner.name);
    h.github.completeJob(runner.name);
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    expect((await state(h, runner.id)).state).toBe("finished");
  });

  test("fails a runner that exits before taking a job", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    await report(h, token, runner.id, { type: "container_exited", exitCode: 3 });
    const after = await state(h, runner.id);
    expect(after.state).toBe("failed");
    expect(after.stateReason).toStartWith("exited_before_job: The runner exited (code 3)");
    expect(h.github.runners.size).toBe(0);
  });

  test("fails a runner the worker could not start", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    await claim(h, token, runner);
    await report(h, token, runner.id, { type: "start_failed", reason: "docker: no space left" });
    expect((await state(h, runner.id)).stateReason).toBe("start_failed: docker: no space left");
    expect(h.github.runners.size).toBe(0);
  });

  test("expires an unclaimed ticket without calling GitHub", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    await elapse(h, token, 2 * 60 * 1000);
    expect((await state(h, runner.id)).stateReason).toStartWith("launch_expired");
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("retires the registration when the container never starts", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    await claim(h, token, runner);
    await elapse(h, token, 2 * 60 * 1000);
    const after = await state(h, runner.id);
    expect(after.stateReason).toStartWith("container_start_timeout");
    expect(after.registrationRetired).toBe(true);
    expect(h.github.runners.size).toBe(0);
  });

  test("fails a runner whose registration stays gone or offline", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    h.github.runners.clear();
    await h.reconciler.tick();
    await elapse(h, token, 90_000);
    expect((await state(h, runner.id)).state).toBe("waiting");
    await elapse(h, token, 60_000);
    expect((await state(h, runner.id)).stateReason).toStartWith("runner_lost");
  });

  test("does not fail a runner just because GitHub cannot be asked", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    h.github.failing.add("listRunners");
    await elapse(h, token, 10 * 60 * 1000);
    expect((await state(h, runner.id)).state).toBe("waiting");
  });

  test("ends a stopped runner when neither the host nor GitHub can be asked", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    for (const method of ["getRunner", "listRunners", "deleteRunner", "retireIdleRunner"] as const) h.github.failing.add(method);
    h.clock.advance(10 * 60 * 1000);
    await h.reconciler.tick();
    // Without a stop the job may well still be running.
    expect((await state(h, runner.id)).state).toBe("waiting");

    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("waiting");
    h.clock.advance(2 * 60 * 1000);
    await h.reconciler.tick();
    const after = await state(h, runner.id);
    expect(after).toMatchObject({ state: "failed", registrationRetired: false, containerRemoved: null });
    expect(after.stateReason).toStartWith("host_lost");

    // The container may still be up and registered: unpairing now would leave it taking jobs unseen.
    const refused = await h.operator("DELETE", hostPath(h));
    expect(refused.status).toBe(409);
    expect((await h.json(refused)).message).toContain(`registration of ${runner.name}`);
    h.github.failing.clear();
    await h.operator("POST", `/api/runners/${runner.id}/cleanup`, {});
    expect(h.github.runners.size).toBe(0);
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
  });

  test("flags lost contact, withdraws an idle runner after ten minutes, and has it removed on return", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();

    h.clock.advance(61_000);
    await h.reconciler.tick();
    expect(await state(h, runner.id)).toMatchObject({ state: "waiting", contactLost: true });

    // Silence and an offline runner are what a sleeping Mac looks like.
    h.github.runners.forEach((r) => (r.status = "offline"));
    h.clock.advance(5 * 60 * 1000);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("waiting");
    h.clock.advance(5 * 60 * 1000);
    await h.reconciler.tick();
    const after = await state(h, runner.id);
    expect(after.stateReason).toStartWith("withdrawn_while_offline");
    expect(after).toMatchObject({ state: "failed", registrationRetired: true, containerRemoved: null });

    // The host comes back with the container still running: it is told to remove it.
    const exchange = await reconcileMac(h, token, { running: [runner.id] });
    expect(exchange.decisions).toMatchObject([{ runnerId: runner.id, action: "remove" }]);
    expect((await state(h, runner.id)).containerRemoved).toBe(true);
  });

  test("resumes from database state after a restart", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();

    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    h.github.takeJob(runner.name);
    // The restarted server asks the host what it has, and the host still has it.
    await poll(restarted, token, { runnerId: runner.id, container: "running" });
    await restarted.reconciler.tick();
    expect((await state(restarted, runner.id)).state).toBe("busy");
    expect(listActiveRunners(restarted.db)).toHaveLength(1);
  });

  test("finishes a run whose exit was recorded just before a restart", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    h.db.run("INSERT INTO runner_events (runner_id, at, type, detail) VALUES (?, ?, 'container_exited', ?)", [
      runner.id,
      h.clock.now(),
      '{"exitCode":0}',
    ]);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await restarted.reconciler.tick();
    expect((await state(restarted, runner.id)).state).toBe("finished");
  });

  test("fills in the job conclusion that arrives after the runner exits", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    expect((await state(h, runner.id)).job.conclusion).toBeNull();
    h.github.jobs.set(runner.name, { ...h.github.jobs.get(runner.name)!, conclusion: "success" });
    h.clock.advance(20_000);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).job.conclusion).toBe("success");
  });

  test("links a job that GitHub lists only after the runner has finished", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    // GitHub has removed the runner, but does not list its job yet.
    h.github.runners.clear();
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    const ended = await state(h, runner.id);
    expect(ended.state).toBe("finished");
    expect(ended.job).toEqual({ known: false });

    h.clock.advance(60_000);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).job).toEqual({ known: false });

    h.github.jobs.set(runner.name, { runId: 11, jobId: 22, url: "https://github.test/job", conclusion: "success" });
    h.clock.advance(60_000);
    await h.reconciler.tick();
    expect((await state(h, runner.id)).job).toMatchObject({ runId: 11, jobId: 22, conclusion: "success" });
  });

  test("searches GitHub for no job on a runner whose container never started", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    await claim(h, token, runner);
    await report(h, token, runner.id, { type: "start_failed", reason: "docker: no space left" });
    let scans = 0;
    const scan = h.github.findJobsForRunners.bind(h.github);
    h.github.findJobsForRunners = (...args) => (scans++, scan(...args));
    await elapse(h, token, 2 * 60 * 1000);
    expect(scans).toBe(0);
  });

  test("searches a repository at most every 15 seconds, and less often the longer ago a runner ended", async () => {
    const { h, token } = await ready();
    await enable(h, token, 3);
    const up = await bringUp(h, token, 3);
    // Not drained first: a runner the server withdrew while idle had no job, and none is looked for (0.9.0). These end by themselves.
    const scans: number[] = [];
    const scan = h.github.findJobsForRunners.bind(h.github);
    h.github.findJobsForRunners = (...args) => (scans.push(h.clock.now()), scan(...args));
    // They end one tick apart, so none is due when another is.
    for (const runner of up) {
      await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
      await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
      h.clock.advance(5000);
      await h.reconciler.tick();
    }
    const ended = h.clock.now();
    while (h.clock.now() < ended + 5 * 60_000) {
      h.clock.advance(5000);
      await h.reconciler.tick();
    }
    const gaps = scans.slice(1).map((at, i) => at - scans[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(15_000);
    // Every 15 seconds for 5 minutes would be 20.
    expect(scans.length).toBeLessThanOrEqual(15);
    expect(scans.at(-1)! - ended).toBeGreaterThan(2 * 60_000);
  });

  test("waits for GitHub to catch up before judging a clean exit", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    // The job ran, but GitHub still lists the runner and no job.
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    expect((await state(h, runner.id)).state).toBe("waiting");

    h.clock.advance(10_000);
    h.github.takeJob(runner.name);
    h.github.completeJob(runner.name);
    await h.reconciler.tick();
    const done = await state(h, runner.id);
    expect(done).toMatchObject({ state: "finished", stateReason: null });
    expect(done.job.conclusion).toBe("success");
  });

  test("fails a clean exit that GitHub never matches to a job", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    h.clock.advance(31_000);
    await h.reconciler.tick();
    const after = await state(h, runner.id);
    expect(after.state).toBe("failed");
    expect(after.stateReason).toStartWith("exited_before_job");
    expect(h.github.runners.size).toBe(0);
  });

  test("fails a busy runner whose container was killed", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
    const after = await state(h, runner.id);
    expect(after.state).toBe("failed");
    expect(after.stateReason).toStartWith("container_lost");
  });

  test("sends no stop for a container that has already exited", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    h.github.completeJob(runner.name);
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    // The poll was sent before the exit.
    expect(await poll(h, token, { runnerId: runner.id, container: "running" })).toEqual({ command: "none" });
  });
});

describe("out of contact", () => {
  const away = async (h: Harness, ms: number) => {
    h.clock.advance(ms);
    await h.reconciler.tick();
  };

  test("withdraws an idle runner at ten minutes and not before, whatever restarted in between", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    await away(h, 9 * 60_000);
    expect((await state(h, runner.id)).state).toBe("waiting");
    // The ten minutes are counted from the database, not from this process.
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await away(restarted, 60_000);
    expect((await state(restarted, runner.id)).stateReason).toStartWith("withdrawn_while_offline");
  });

  test("a job that ran unseen decides how an idle runner of an absent Mac ends", async () => {
    for (const conclusion of ["success", "failure"]) {
      const { h, token } = await ready();
      const runner = await launch(h, token);
      h.github.goOnline(runner.name);
      await h.reconciler.tick();
      // The server was down for a quarter of an hour, and the job came and went meanwhile.
      h.github.takeJob(runner.name);
      h.github.completeJob(runner.name, conclusion);
      const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
      await away(restarted, 15 * 60_000);
      const after = await state(restarted, runner.id);
      expect(after.job).toMatchObject({ known: true, conclusion });
      if (conclusion === "success") expect(after).toMatchObject({ state: "finished", stateReason: null, interruption: null });
      else expect(after).toMatchObject({ state: "failed", interruption: { interrupted: true, cause: "contact_lost" } });
    }
  });

  test("waits for GitHub to say how a job ended before calling it interrupted", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    await away(h, 61_000);
    // The job is over and GitHub has let the runner go, but does not list the conclusion yet.
    h.github.runners.clear();
    await away(h, 5_000);
    expect(await state(h, runner.id)).toMatchObject({ state: "busy", interruption: null });
    h.github.jobs.set(runner.name, { ...h.github.jobs.get(runner.name)!, conclusion: "success" });
    await away(h, 5_000);
    expect(await state(h, runner.id)).toMatchObject({ state: "finished", stateReason: null, interruption: null });
  });

  test("a job GitHub never concludes is interrupted, until GitHub says that it finished", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    await away(h, 61_000);
    h.github.runners.clear();
    await away(h, 5_000);
    await away(h, 30_000);
    expect(await state(h, runner.id)).toMatchObject({ state: "failed", interruption: { interrupted: true, cause: "contact_lost" } });
    h.github.jobs.set(runner.name, { ...h.github.jobs.get(runner.name)!, conclusion: "success" });
    await away(h, 60_000);
    expect(await state(h, runner.id)).toMatchObject({ job: { conclusion: "success" }, interruption: null });
  });

  test("never withdraws a busy runner on silence", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    h.github.runners.forEach((r) => (r.status = "offline"));
    for (let i = 0; i < 60; i++) await away(h, 60_000);
    expect(await state(h, runner.id)).toMatchObject({ state: "busy", interruption: null });
    expect(h.github.runners.size).toBe(1);
    expect(h.github.retireCalls).toHaveLength(0);
  });

  test("withdraws, by its exact name, a registration whose id the server never got to save", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    await claim(h, token, runner);
    // The server stopped before GitHub's answer was written down.
    h.db.run("UPDATE runners SET github_runner_id = NULL WHERE id = ?", [runner.id]);
    h.github.addForeign(`${runner.name.slice(0, -6)}zzzzzz`, "octo/private-repo", 9000);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await away(restarted, 11 * 60_000);
    expect((await state(restarted, runner.id)).stateReason).toStartWith("withdrawn_while_offline");
    expect([...h.github.runners.keys()]).toEqual([9000]);
  });

  test("a busy runner GitHub no longer has is kept while its Mac reports it, but not for ever", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    h.github.runners.clear();
    const exchange = await reconcileMac(h, token, { running: [runner.id] });
    expect(exchange.decisions).toMatchObject([{ runnerId: runner.id, action: "keep" }]);
    expect((await state(h, runner.id)).state).toBe("busy");
    for (let waited = 0; waited < 150_000; waited += 30_000) {
      h.clock.advance(30_000);
      await pollMac(h, token, 1, [runner.id]);
      await h.reconciler.tick();
    }
    const after = await state(h, runner.id);
    expect(after).toMatchObject({ state: "failed", interruption: { interrupted: true, cause: "container_lost" } });
    expect(after.stateReason).toStartWith("runner_lost");
    // And the host is asked to remove what is left, by the runner's id.
    h.clock.advance(11_000);
    expect(["stop", "cleanup"]).toContain((await pollMac(h, token, 1, [runner.id])).command);
  });
});
