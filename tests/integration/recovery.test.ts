/**
 * Sleep, lost contact, restarts and holds (spec 004, cases a to v), against a
 * fake GitHub and a fake Mac. Simulated: see evidence/qualification-report.md.
 */
import { describe, expect, test } from "bun:test";
import { getCapacity } from "../../src/db/capacity";
import { getPairedHost } from "../../src/db/hosts";
import { listReconciliations } from "../../src/db/reconciliations";
import { RUNNER_LABEL_KEY } from "../../worker/docker";
import { until } from "../../worker/testing";
import { setCapacity, view } from "../support";
import { deployment, type Deployment } from "./recovery-harness";

const snapshot = (d: Deployment) => view(d.h);
const reconciliations = (d: Deployment) => listReconciliations(d.h.db, getPairedHost(d.h.db)!.id);
const record = (d: Deployment, id: string) => d.records().find((r) => r.id === id)!;
const jit = (d: Deployment) => d.h.github.jitCalls.length;

/** The oldest idle runner takes a job. */
async function busy(d: Deployment) {
  const runner = (await d.active())[0]!;
  d.h.github.takeJob(runner.name);
  await d.settle(() => record(d, runner.id).state === "busy" && record(d, runner.id).jobId !== null);
  return runner;
}

describe("sleep and lost contact", () => {
  test("(a) a three-minute sleep keeps both idle runners and starts none", async () => {
    const d = await deployment();
    await d.fill();
    const [before, started] = [d.runnerNames(), jit(d)];
    await d.away(3 * 60_000, { asleep: true });
    expect((await snapshot(d)).capacity).toMatchObject({ status: "offline", agreement: "unconfirmed" });
    d.back();
    await d.ready();
    await d.agree(2);
    expect(d.runnerNames()).toEqual(before);
    expect(jit(d)).toBe(started);
    expect((await snapshot(d)).contactEpisodes[0]).toMatchObject({ cause: "wake", reconciliation: { kept: 2, removed: 0 } });
  });

  test("(b) a thirty-minute sleep: withdrawn at ten minutes, leftovers removed before two fresh runners", async () => {
    const d = await deployment();
    await d.fill();
    const before = d.runnerNames();
    const started = jit(d);
    await d.away(30 * 60_000, { asleep: true });
    expect(d.registrations()).toHaveLength(0);
    expect(d.records().map((r) => [r.state, r.containerRemoved])).toEqual([
      ["failed", null],
      ["failed", null],
    ]);
    expect(jit(d)).toBe(started);
    let most = 0;
    const run = d.mac.run.bind(d.mac);
    d.mac.run = async (argv, options) => {
      const result = run(argv, options);
      most = Math.max(most, d.containers().length);
      return result;
    };
    d.back();
    await d.idle(2);
    await d.agree(2);
    expect(most).toBe(2);
    expect(d.runnerNames().filter((name) => before.includes(name))).toEqual([]);
  });

  test("(c) a launch in flight when contact was lost is cancelled and withdrawn before its replacement", async () => {
    const d = await deployment({ target: 1 });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const run = d.mac.run.bind(d.mac);
    let hold = false;
    d.mac.run = async (argv, options) => {
      // The launch is claimed and registered, and then the Mac freezes.
      // The runner's network, by its mark: the isolation probe makes networks too.
      if (hold && argv[1] === "network" && argv[2] === "create" && argv.some((a) => a.startsWith(`${RUNNER_LABEL_KEY}=`))) await held;
      return run(argv, options);
    };
    d.startWorker();
    await d.ready();
    hold = true;
    await setCapacity(d.h, { enabled: true, target: 1 });
    await d.settle(() => jit(d) === 1);
    const first = d.records()[0]!;
    await d.away(30 * 60_000, { asleep: true });
    expect(record(d, first.id).state).toBe("failed");
    hold = false;
    d.back();
    release();
    await d.idle(1);
    await d.agree(1);
    expect(d.registrations().map((r) => r.name)).not.toContain(first.name);
    expect(d.containers()[0]!.runnerId).not.toBe(first.id);
  });

  test("(d) a drain asked for while offline is carried out before anything starts", async () => {
    const d = await deployment();
    await d.fill();
    const started = jit(d);
    await d.away(3 * 60_000, { asleep: true });
    expect((await setCapacity(d.h, { enabled: false })).status).toBe(200);
    expect((await snapshot(d)).capacity).toMatchObject({ agreement: "unconfirmed", desired: { enabled: false } });
    d.back();
    await d.settle(async () => (await snapshot(d)).capacity!.status === "drained");
    await d.agree(0);
    expect(jit(d)).toBe(started);
  });

  test("(e) drain then resume while offline: reconciled, then filled", async () => {
    const d = await deployment();
    await d.fill();
    await d.away(3 * 60_000, { asleep: true });
    await setCapacity(d.h, { enabled: false });
    await setCapacity(d.h, { enabled: true });
    const before = reconciliations(d).length;
    d.back();
    await d.ready();
    await d.idle(2);
    await d.agree(2);
    expect(reconciliations(d).length).toBeGreaterThan(before);
  });

  test("(f) a five-second network loss reconnects by itself with no reconciliation", async () => {
    const d = await deployment();
    await d.fill();
    const [before, started] = [reconciliations(d).length, jit(d)];
    await d.away(5_000);
    d.back();
    await d.settle(() => d.h.clock.now() - getPairedHost(d.h.db)!.lastSeenAt! < 100);
    await d.agree(2);
    expect(reconciliations(d)).toHaveLength(before);
    expect(jit(d)).toBe(started);
  });
});

describe("jobs that were running", () => {
  test("(g) a busy runner survives a one-minute sleep and its job's own conclusion is recorded", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    await d.away(90_000, { asleep: true });
    d.back();
    await d.ready();
    expect(record(d, runner.id)).toMatchObject({ state: "busy", jobInterruptedAt: null });
    d.h.github.completeJob(runner.name, "success");
    d.mac.exitRunner(0, runner.name);
    await d.settle(() => record(d, runner.id).state === "finished");
    expect(record(d, runner.id)).toMatchObject({ jobConclusion: "success", jobInterruptedAt: null });
    await d.idle(2);
    await d.agree(2);
  });

  test("(h) a busy runner whose container is gone at wake: interrupted, linked, replaced once, never re-run", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    const started = jit(d);
    await d.away(3 * 60_000, { asleep: true });
    d.mac.exitRunner(137, runner.name);
    d.back();
    await d.ready();
    await d.settle(() => record(d, runner.id).jobInterruptedAt !== null);
    await d.idle(2);
    await d.agree(2);
    expect(jit(d)).toBe(started + 1);
    const view = (await snapshot(d)).recentRunners.find((r) => r.id === runner.id)!;
    expect(view.interruption).toMatchObject({ interrupted: true, cause: "mac_sleep", run: { known: true, runId: 11 } });
  });

  test("(i) a runner idle at sleep that took a job during the gap is found and reported", async () => {
    const d = await deployment();
    await d.fill();
    const runner = (await d.active())[0]!;
    await d.away(3 * 60_000, { asleep: true });
    d.h.github.takeJob(runner.name);
    d.mac.exitRunner(137, runner.name);
    d.back();
    await d.settle(() => record(d, runner.id).jobInterruptedAt !== null);
    expect(record(d, runner.id).jobRunId).toBe(11);
  });

  test("(j) a job that fails by itself is not an interruption", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    d.h.github.completeJob(runner.name, "failure");
    d.mac.exitRunner(0, runner.name);
    await d.settle(() => record(d, runner.id).state === "finished" && record(d, runner.id).jobConclusion === "failure");
    expect(record(d, runner.id).jobInterruptedAt).toBeNull();
  });

  test("(k) with no matching job, it may have been interrupted and the runs page is offered", async () => {
    const d = await deployment();
    await d.fill();
    const runner = (await d.active())[0]!;
    // GitHub says busy, and never lists which job.
    Object.assign([...d.h.github.runners.values()].find((r) => r.name === runner.name)!, { busy: true });
    await d.settle(() => record(d, runner.id).state === "busy");
    await d.away(3 * 60_000, { asleep: true });
    d.mac.exitRunner(137, runner.name);
    d.back();
    await d.settle(() => record(d, runner.id).state === "failed");
    const view = (await snapshot(d)).recentRunners.find((r) => r.id === runner.id)!;
    expect(view.interruption).toMatchObject({ run: { known: false, runsUrl: "https://github.com/octo/private-repo/actions" } });
  });
});

describe("engine, server and worker restarts", () => {
  test("(l) the engine stops with a busy and an idle runner and comes back", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    const before = d.runnerNames();
    d.mac.failures.set("docker", "Cannot connect to the Docker daemon");
    // The next engine measurement is due.
    d.mac.elapse(31_000);
    await d.settle(() => getPairedHost(d.h.db)!.reconcileState === "waiting_for_engine", 2_000);
    expect(record(d, runner.id).containerRemoved).not.toBe(true);
    d.mac.elapse(60_000);
    // The engine's restart took the containers with it.
    d.mac.exitRunner(137, before[0]);
    d.mac.exitRunner(137, before[1]);
    d.mac.failures.clear();
    await d.settle(() => record(d, runner.id).jobInterruptedAt !== null, 2_000);
    await d.idle(2);
    await d.agree(2);
    expect(d.runnerNames().filter((name) => before.includes(name))).toEqual([]);
  });

  test("(m, q) a server restart mid-job keeps the runner, and repeated requests change nothing", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    const [before, started] = [d.runnerNames(), jit(d)];
    d.restartServer();
    expect(d.gate()).toBe("reconciling");
    for (let i = 0; i < 10; i++) {
      await setCapacity(d.h, { enabled: true });
      await setCapacity(d.h, { enabled: false });
      await setCapacity(d.h, { enabled: true });
      await setCapacity(d.h, { target: 2 });
    }
    await d.ready();
    await d.settle(async () => {
      d.online();
      const states = (await d.active()).map((r) => r.state).sort();
      return d.containers().length === 2 && states.join() === "busy,waiting";
    });
    await d.agree(2);
    // The busy one is untouched. A Drain asked for on the way may retire the idle one, once.
    expect(d.runnerNames()).toContain(runner.name);
    expect(d.runnerNames().filter((name) => before.includes(name)).length).toBeGreaterThanOrEqual(1);
    const after = jit(d);
    expect(after - started).toBeLessThanOrEqual(1);
    d.h.github.completeJob(runner.name);
    d.mac.exitRunner(0, runner.name);
    await d.settle(() => record(d, runner.id).state === "finished");
    await d.idle(2);
    await d.agree(2);
    expect(jit(d)).toBe(after + 1);
  });

  test("(n) a server restarted while the Mac is offline shows the last known state and starts nothing", async () => {
    const d = await deployment();
    await d.fill();
    const started = jit(d);
    d.link.down = true;
    await Bun.sleep(30);
    d.restartServer();
    d.h.clock.advance(2 * 60_000);
    await d.h.reconciler.tick();
    const view = await snapshot(d);
    expect(view.capacity).toMatchObject({ status: "offline", agreement: "unconfirmed" });
    expect(view.runners).toHaveLength(2);
    expect(jit(d)).toBe(started);
  });

  test("(o) a worker restarted while a runner is busy adopts it, and the job finishes", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    // As after a crash: the process goes and its containers stay.
    const survivors = d.containers().map((c) => ({ name: c.name, runnerId: c.runnerId, hostId: c.hostId }));
    await d.stopWorker();
    for (const container of survivors) d.mac.place(container);
    d.h.db.run("UPDATE runners SET state = CASE WHEN id = ? THEN 'busy' ELSE 'waiting' END, ended_at = NULL, state_reason = NULL, container_removed = NULL, registration_retired = NULL WHERE id IN (SELECT id FROM runners)", [runner.id]);
    d.h.db.run("DELETE FROM runner_events WHERE type IN ('container_exited', 'failed')");
    for (const r of d.records()) {
      if ([...d.h.github.runners.values()].some((g) => g.name === r.name)) continue;
      d.h.github.runners.set(r.githubRunnerId!, { id: r.githubRunnerId!, name: r.name, repoFullName: "octo/private-repo", labels: [], status: "online", busy: r.id === runner.id });
    }
    const started = jit(d);
    d.startWorker();
    await d.ready();
    await d.settle(() => record(d, runner.id).adoptedAt !== null);
    d.h.github.completeJob(runner.name);
    d.mac.exitRunner(0, runner.name);
    await d.settle(() => record(d, runner.id).state === "finished");
    await d.idle(2);
    expect(jit(d)).toBe(started + 1);
  });

  test("(p) an exit while the server is down for an hour arrives afterwards", async () => {
    const d = await deployment();
    await d.fill();
    const runner = await busy(d);
    await d.away(60_000);
    d.h.github.completeJob(runner.name);
    d.mac.exitRunner(0, runner.name);
    await until(() => d.out.join("\n").includes("It is kept and will be sent when the server answers"));
    d.h.clock.advance(60 * 60_000);
    d.mac.elapse(60 * 60_000);
    d.back();
    await d.settle(() => record(d, runner.id).state === "finished" && record(d, runner.id).containerRemoved === true);
    expect(record(d, runner.id)).toMatchObject({ jobConclusion: "success", jobInterruptedAt: null });
    await d.idle(2);
  });
});

/** A pool that is wanted but whose Mac cannot pass. */
async function held(d: Deployment) {
  await d.settle(async () => (await snapshot(d)).capacity!.hold?.kind !== undefined, 2_000);
  return (await snapshot(d)).capacity!.hold!;
}

describe("holds and re-checks", () => {
  const amd64 = (d: Deployment) => {
    d.mac.images["ghcr.io/actions/actions-runner:latest"] = { local: "amd64", remote: ["amd64"] };
  };
  const native = (d: Deployment) => {
    d.mac.images["ghcr.io/actions/actions-runner:latest"] = { local: "arm64", remote: ["amd64", "arm64"] };
  };

  test("(r, s) an amd64 image holds the pool with no registration, until it is put right and retried", async () => {
    const d = await deployment({ target: 1 });
    amd64(d);
    d.startWorker();
    await d.settle(() => getPairedHost(d.h.db)!.lastCheck !== null);
    await setCapacity(d.h, { enabled: true, target: 1 });
    expect(await held(d)).toMatchObject({ kind: "image", code: "image_not_arm64" });
    expect((await snapshot(d)).capacity!.status).toBe("needs_action");
    for (let i = 0; i < 60; i++) {
      d.h.clock.advance(60_000);
      d.mac.elapse(60_000);
      await d.h.reconciler.tick();
      await Bun.sleep(2);
    }
    expect(jit(d)).toBe(0);
    expect(d.records()).toHaveLength(0);

    // Retry now with the image still wrong: the hold is back at once.
    expect((await d.h.operator("POST", "/api/capacity/retry", {})).status).toBe(200);
    await held(d);
    expect(jit(d)).toBe(0);

    native(d);
    // Nothing looks at the image again until the operator asks.
    expect((await d.h.operator("POST", "/api/capacity/retry", {})).status).toBe(200);
    await d.idle(1);
    await d.agree(1);
  });

  test("(t) access removed holds at once with no launch attempt, and clears when it returns", async () => {
    const d = await deployment({ target: 1 });
    d.startWorker();
    await d.ready();
    d.h.github.access = { ok: false, missing: ["administration: write"] };
    d.h.clock.advance(61_000);
    await setCapacity(d.h, { enabled: true, target: 1 });
    await d.settle(async () => (await snapshot(d)).capacity!.status === "needs_action", 2_000);
    expect(jit(d)).toBe(0);
    d.h.github.access = { ok: true, missing: [] };
    await d.settle(() => d.containers().length === 1, 5_000);
  });

  test("(u) a worker that comes back translated gets nothing to launch", async () => {
    const d = await deployment({ target: 1 });
    d.startWorker();
    await d.ready();
    await d.away(3 * 60_000, { asleep: true });
    d.mac.host.procTranslated = "1";
    d.back();
    await setCapacity(d.h, { enabled: true, target: 1 });
    expect(await held(d)).toMatchObject({ kind: "architecture", code: "worker_translated" });
    expect(jit(d)).toBe(0);
  });

  test("(v) a new image under the same name leaves idle runners alone and is verified at the next launch", async () => {
    const d = await deployment();
    await d.fill();
    const before = d.runnerNames();
    const next = "sha256:" + "d".repeat(64);
    d.mac.imageId = next;
    d.mac.elapse(61_000);
    await d.settle(() => getPairedHost(d.h.db)!.lastCheck!.facts.image.id === next);
    expect(d.runnerNames()).toEqual(before);
    const runner = (await d.active())[0]!;
    d.h.github.takeJob(runner.name);
    d.h.github.completeJob(runner.name);
    d.mac.exitRunner(0, runner.name);
    await d.idle(2);
    expect(d.records().find((r) => !before.includes(r.name))!.imageId).toBe(next);
    expect(getCapacity(d.h.db, getPairedHost(d.h.db)!.id).holdKind).toBeNull();
  });
});

describe("revocation", () => {
  test("a revoked worker removes its containers and stops", async () => {
    const d = await deployment({ lookAlikes: true });
    await d.fill();
    expect((await d.h.operator("POST", "/api/host/revoke", { confirm: true })).status).toBe(200);
    await until(() => d.containers().length === 0);
    await until(() => d.out.join("\n").includes("no longer accepts"));
    expect(d.mac.containers.size).toBe(1);
    expect(d.registrations()).toHaveLength(0);
    // The credential being refused is an error the worker ends on.
    await d.stopWorker(1);
  });
});
