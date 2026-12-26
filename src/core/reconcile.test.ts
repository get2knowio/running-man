import { describe, expect, test } from "bun:test";
import { nativeFacts } from "../../shared/verification.fixtures";
import { claim, createHarness, launch, ready, reconcileMac, record, SESSION, startAndDeliver, view, type Harness } from "../../tests/support";
import { getPairedHost, markAllReconcileRequired } from "../db/hosts";
import { latestReconciliation } from "../db/reconciliations";
import { launchGate } from "./reconcile";

const state = async (h: Harness, id: string) => (await record(h, id)).runner;
const gate = (h: Harness) => launchGate(h.core, getPairedHost(h.db)!);

async function running() {
  const context = await ready();
  const runner = await launch(context.h, context.token);
  context.h.github.goOnline(runner.name);
  await context.h.reconciler.tick();
  return { ...context, runner };
}

/** Both halves of the exchange, of a Mac with nothing on it unless said otherwise. */
async function exchange(h: Harness, token: string, request: object, result: object = {}) {
  const { host, engine } = nativeFacts();
  const nothing = { inventoryOk: true, containers: [], networks: [] };
  const answer = await h.json(
    h.worker(
      "/reconcile",
      {
        workerVersion: "0.4.0",
        sessionId: SESSION,
        cause: "server_requested",
        gapMs: 0,
        maxRunners: 1,
        host,
        engine: { facts: engine, errors: [] },
        launching: [],
        journal: [],
        ...nothing,
        ...request,
      },
      token
    )
  );
  expect((await h.worker(`/reconcile/${answer.reconciliationId}/result`, { removed: [], ...nothing, ...result }, token)).status).toBe(204);
  return answer;
}

describe("reconciliation", () => {
  test("keeps what the Mac still runs", async () => {
    const { h, token, runner } = await running();
    const answer = await reconcileMac(h, token, { running: [runner.id] });
    expect(answer.decisions).toMatchObject([{ runnerId: runner.id, action: "keep" }]);
    expect((await state(h, runner.id)).state).toBe("waiting");
    expect((await state(h, runner.id)).lastConfirmedAt).toBe(h.clock.now());
  });

  test("ends a runner whose container is gone and withdraws its registration", async () => {
    const { h, token, runner } = await running();
    await reconcileMac(h, token);
    expect(await state(h, runner.id)).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect(h.github.runners.size).toBe(0);
  });

  test("with GitHub unreachable keeps running containers, holds the gate, and finishes later", async () => {
    const { h, token, runner } = await running();
    h.github.unreachable = true;
    const answer = await reconcileMac(h, token, { running: [runner.id] });
    expect(answer).toMatchObject({ state: "waiting_for_github", decisions: [{ action: "keep" }] });
    expect(gate(h)).toBe("waiting_for_github");
    expect((await state(h, runner.id)).state).toBe("waiting");
    h.github.unreachable = false;
    await h.reconciler.tick();
    expect(getPairedHost(h.db)!.reconcileState).toBe("required");
    await reconcileMac(h, token, { running: [runner.id] });
    expect(getPairedHost(h.db)!.reconcileState).toBe("complete");
  });

  test("a removal that failed completes the reconciliation and leaves the slot held", async () => {
    const { h, token, runner } = await running();
    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
    const containers = [{ runnerId: runner.id, containerId: "c1", state: "running", hostLabel: null }];
    const { host, engine } = nativeFacts();
    const answer = await h.json(
      h.worker(
        "/reconcile",
        {
          workerVersion: "0.4.0",
          sessionId: "test-worker-session-0001",
          cause: "start",
          gapMs: 0,
          maxRunners: 1,
          host,
          engine: { facts: engine, errors: [] },
          inventoryOk: true,
          containers,
          networks: [],
          launching: [],
          journal: [],
        },
        token
      )
    );
    expect(answer.decisions).toMatchObject([{ action: "remove" }]);
    const result = { removed: [{ runnerId: runner.id, removed: false }], inventoryOk: true, containers, networks: [] };
    expect((await h.worker(`/reconcile/${answer.reconciliationId}/result`, result, token)).status).toBe(204);
    expect(latestReconciliation(h.db, getPairedHost(h.db)!.id)!.state).toBe("complete");
    expect((await state(h, runner.id)).containerRemoved).not.toBe(true);
  });

  test("a clean exit GitHub has not caught up with is left to it, not called a loss", async () => {
    const { h, token, runner } = await running();
    await exchange(h, token, { journal: [{ runnerId: runner.id, event: { type: "container_exited", exitCode: 0 }, at: 1 }] });
    expect(await state(h, runner.id)).toMatchObject({ state: "waiting", containerRemoved: true });
    h.github.takeJob(runner.name);
    h.github.completeJob(runner.name);
    await h.reconciler.tick();
    expect(await state(h, runner.id)).toMatchObject({ state: "finished", interruption: null });
  });

  test("a launch that has only its network so far goes on", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await claim(h, token, runner)).status).toBe(200);
    const networks = [{ runnerId: runner.id, networkId: "n1" }];
    await exchange(h, token, { networks, launching: [runner.id] }, { networks });
    expect((await state(h, runner.id)).state).toBe("starting");
    expect(h.github.runners.size).toBe(1);
  });

  test("a runner GitHub saw busy had started, whether or not the Mac got to say so", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    await claim(h, token, runner);
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    await h.reconciler.tick();
    expect((await state(h, runner.id)).state).toBe("busy");
    await exchange(h, token, { cause: "start" });
    expect(await state(h, runner.id)).toMatchObject({ state: "failed", interruption: { interrupted: true, cause: "worker_restart" } });
  });

  test("a registration that is gone because the job succeeded is not a failure", async () => {
    const { h, token, runner } = await running();
    h.github.takeJob(runner.name);
    h.github.completeJob(runner.name);
    await reconcileMac(h, token, { running: [runner.id] });
    expect(await state(h, runner.id)).toMatchObject({ state: "finished", stateReason: null, interruption: null });
  });

  test("another round keeps why the Mac came back, and when", async () => {
    const { h, token, runner } = await running();
    h.github.takeJob(runner.name);
    await h.reconciler.tick();
    h.clock.advance(3 * 60_000);
    // Nothing has ticked since: this request is the first anyone hears of the gap.
    h.github.unreachable = true;
    await exchange(h, token, { cause: "wake", gapMs: 180_000 });
    const back = h.clock.now();
    h.clock.advance(20_000);
    h.github.unreachable = false;
    await h.reconciler.tick();
    await exchange(h, token, { cause: "server_requested" });
    expect(getPairedHost(h.db)!.reconcileState).toBe("complete");
    expect((await view(h)).contactEpisodes).toMatchObject([{ cause: "wake", restoredAt: back, reconciliation: { interrupted: 1 } }]);
    expect((await state(h, runner.id)).interruption).toMatchObject({ interrupted: true, cause: "mac_sleep" });
  });

  test("without a list of containers to begin with, it is not complete", async () => {
    const { h, token } = await running();
    await exchange(h, token, { inventoryOk: false });
    expect(getPairedHost(h.db)!.reconcileState).toBe("waiting_for_engine");
    expect(await h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: SESSION, inventoryOk: true, runners: [] }, token))).toEqual({
      command: "resync",
    });
  });
});

describe("a reconciliation overtaken by events", () => {
  const nothing = { inventoryOk: true, containers: [], networks: [] };
  async function begun(h: Harness, token: string) {
    const { host, engine } = nativeFacts();
    const answer = await h.json(
      h.worker(
        "/reconcile",
        {
          workerVersion: "0.4.0", sessionId: SESSION, cause: "wake", gapMs: 0, maxRunners: 1, host,
          engine: { facts: engine, errors: [] }, launching: [], journal: [], ...nothing,
        },
        token
      )
    );
    return (on = h) => on.worker(`/reconcile/${answer.reconciliationId}/result`, { removed: [], ...nothing }, token);
  }

  test("by a restart of the server: its late result opens nothing", async () => {
    const { h, token } = await ready();
    const finish = await begun(h, token);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    // As the server does when it starts.
    markAllReconcileRequired(restarted.db);
    const res = await finish(restarted);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "superseded" });
    expect(gate(restarted)).toBe("reconciling");
  });

  test("by losing contact again before it was over", async () => {
    const { h, token } = await ready();
    h.clock.advance(61_000);
    await h.reconciler.tick();
    const finish = await begun(h, token);
    h.clock.advance(61_000);
    await h.reconciler.tick();
    expect(getPairedHost(h.db)!.reconcileState).toBe("required");
    expect((await finish()).status).toBe(409);
    expect(gate(h)).toBe("reconciling");
  });

  test("says that it is waiting for the engine when the Mac could not list its containers", async () => {
    const { h, token } = await ready();
    expect(await exchange(h, token, { inventoryOk: false }, { inventoryOk: false })).toMatchObject({ state: "waiting_for_engine" });
    expect(gate(h)).toBe("waiting_for_engine");
  });
});
