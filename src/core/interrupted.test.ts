import { describe, expect, test } from "bun:test";
import { launch, ready, record, report } from "../../tests/support";
import { markInterrupted } from "./interrupted";

async function running() {
  const context = await ready();
  const runner = await launch(context.h, context.token);
  await context.h.reconciler.tick();
  const view = async () => (await record(context.h, runner.id)).runner;
  return { ...context, runner, view };
}

describe("interrupted jobs", () => {
  test("a job matched only at the last look is marked, once", async () => {
    const { h, runner, view } = await running();
    h.github.takeJob(runner.name);
    await markInterrupted(h.core, runner.id, "mac_sleep");
    const first = await view();
    expect(first.interruption).toMatchObject({ interrupted: true, cause: "mac_sleep", run: { known: true } });
    h.clock.advance(1000);
    await markInterrupted(h.core, runner.id, "engine_stopped");
    expect((await view()).interruption).toEqual(first.interruption);
  });

  test("an idle runner with no job is not marked, unless GitHub could not be asked", async () => {
    const { h, runner, view } = await running();
    await markInterrupted(h.core, runner.id, "container_lost");
    expect((await view()).interruption).toBeNull();
    h.github.unreachable = true;
    await markInterrupted(h.core, runner.id, "container_lost");
    expect((await view()).interruption).toMatchObject({ interrupted: false, run: { known: false } });
  });
});

describe("an adopted runner", () => {
  test("is recorded as adopted when the worker says so", async () => {
    const { h, token, runner, view } = await running();
    expect((await report(h, token, runner.id, { type: "adopted", containerId: "abc123" })).status).toBeLessThan(300);
    expect((await view()).adopted).toBe(true);
  });
});
