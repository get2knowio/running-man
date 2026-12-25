import { describe, expect, test } from "bun:test";
import { nativeFacts } from "../../shared/verification.fixtures";
import { launch, ready, reconcileMac, record, type Harness } from "../../tests/support";
import { getPairedHost } from "../db/hosts";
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
});
