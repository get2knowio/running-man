import { describe, expect, test } from "bun:test";
import { nextLaunchDelay, planCapacity, type PlanInput, type PlanRunner } from "./capacity";
import type { RunnerState } from "./snapshot";

const runner = (id: string, state: RunnerState, createdAt = 0, extra: Partial<PlanRunner> = {}): PlanRunner => ({
  id,
  state,
  createdAt,
  containerRemoved: null,
  leaving: false,
  renamed: false,
  ...extra,
});

const input = (extra: Partial<PlanInput> = {}): PlanInput => ({
  enabled: true,
  drainRequested: false,
  target: 3,
  localMax: 3,
  hostInContact: true,
  engineOk: true,
  accessOk: true,
  nextLaunchAt: null,
  now: 1000,
  runners: [],
  ...extra,
});

describe("planCapacity", () => {
  test("fills to the target", () => {
    expect(planCapacity(input())).toEqual({ launch: 3, retire: [], lowerTargetTo: null, hold: null });
    expect(planCapacity(input({ runners: [runner("a", "waiting"), runner("b", "busy")] })).launch).toBe(1);
  });

  test.each([
    [{ enabled: false }, null],
    [{ hostInContact: false }, "host_offline"],
    [{ engineOk: false }, "engine_unavailable"],
    [{ accessOk: false }, "access_unavailable"],
    [{ accessOk: null }, "access_unavailable"],
    [{ nextLaunchAt: 1001 }, "backoff"],
  ] as const)("launches nothing with %p", (extra, hold) => {
    expect(planCapacity(input(extra))).toMatchObject({ launch: 0, hold });
  });

  test("an engine the Mac has not reported holds nothing, and a past back-off is over", () => {
    expect(planCapacity(input({ engineOk: null, nextLaunchAt: 1000 })).launch).toBe(3);
  });

  test("counts ended runners whose container is unconfirmed", () => {
    const runners = [
      runner("a", "failed", 0, { containerRemoved: null }),
      runner("b", "finished", 0, { containerRemoved: false }),
      runner("c", "finished", 0, { containerRemoved: true }),
    ];
    expect(planCapacity(input({ runners }))).toMatchObject({ launch: 1, retire: [] });
  });

  test("retires the least available first, newest first, and never a busy one", () => {
    const runners = [
      runner("busy", "busy", 9),
      runner("idle-old", "waiting", 1),
      runner("idle-new", "waiting", 5),
      runner("starting", "starting", 4),
      runner("verifying", "verifying", 3),
      runner("requested", "requested", 2),
    ];
    const plan = planCapacity(input({ target: 1, runners }));
    expect(plan.retire).toEqual(["requested", "verifying", "starting", "idle-new", "idle-old"]);
    expect(planCapacity(input({ target: 1, runners: [runner("x", "busy"), runner("y", "busy")] })).retire).toEqual([]);
  });

  test("does not count a runner already on its way out, nor an unconfirmed container, as excess", () => {
    const runners = [
      runner("a", "waiting"),
      runner("b", "waiting", 1, { leaving: true }),
      runner("c", "failed", 2),
    ];
    expect(planCapacity(input({ target: 1, localMax: 1, runners })).retire).toEqual([]);
  });

  test("a drain retires everything idle; a pool never started retires nothing", () => {
    const runners = [runner("a", "waiting"), runner("b", "busy")];
    expect(planCapacity(input({ enabled: false, drainRequested: true, runners })).retire).toEqual(["a"]);
    expect(planCapacity(input({ enabled: false, runners })).retire).toEqual([]);
  });

  test("a repository GitHub has refused keeps nothing but running jobs; not knowing withdraws nothing", () => {
    const runners = [runner("a", "waiting"), runner("b", "busy"), runner("c", "starting"), runner("d", "waiting", 0, { leaving: true })];
    expect(planCapacity(input({ accessOk: false, runners }))).toMatchObject({ launch: 0, retire: ["c", "a"], hold: "access_unavailable" });
    expect(planCapacity(input({ accessOk: null, runners })).retire).toEqual([]);
    // Even one left over from before the pool was ever started.
    expect(planCapacity(input({ enabled: false, accessOk: false, runners })).retire).toEqual(["c", "a"]);
  });

  test("a runner launched under the repository's old name is replaced, whatever the capacity", () => {
    const runners = [runner("old", "waiting", 0, { renamed: true }), runner("busy", "busy", 1, { renamed: true }), runner("new", "waiting", 2)];
    expect(planCapacity(input({ runners }))).toMatchObject({ launch: 0, retire: ["old"] });
    expect(planCapacity(input({ target: 1, runners })).retire).toEqual(["old", "new"]);
  });

  test("a local maximum below the target lowers it", () => {
    expect(planCapacity(input({ localMax: 2 }))).toMatchObject({ lowerTargetTo: 2, launch: 2 });
    // Nothing reported counts as one.
    expect(planCapacity(input({ localMax: null }))).toMatchObject({ lowerTargetTo: 1, launch: 1 });
  });

  test("launches never take occupied slots above min(target, local maximum)", () => {
    const states: RunnerState[] = ["requested", "verifying", "starting", "waiting", "busy", "finished", "failed"];
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const runners = Array.from({ length: random(10) }, (_, i) =>
        runner(`r${i}`, states[random(states.length)]!, i, { containerRemoved: [null, true, false][random(3)]! })
      );
      const target = 1 + random(8);
      const localMax = 1 + random(8);
      const plan = planCapacity(input({ target, localMax, runners }));
      const occupied = runners.filter((r) => !(["finished", "failed"].includes(r.state) && r.containerRemoved === true)).length;
      if (plan.launch > 0) expect(occupied + plan.launch).toBeLessThanOrEqual(Math.min(target, localMax));
      for (const id of plan.retire) expect(runners.find((r) => r.id === id)!.state).not.toBe("busy");
    }
  });
});

test("the delay doubles from 10 seconds up to 5 minutes", () => {
  expect([0, 1, 2, 3, 4, 5, 6, 60].map(nextLaunchDelay)).toEqual([0, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]);
});

describe("the gate and the hold", () => {
  const input = (overrides: Partial<PlanInput> = {}): PlanInput => ({
    enabled: true,
    drainRequested: false,
    target: 3,
    localMax: 3,
    hostInContact: true,
    engineOk: true,
    accessOk: true,
    nextLaunchAt: null,
    now: 0,
    runners: [],
    ...overrides,
  });
  const runner = (id: string, state: PlanInput["runners"][number]["state"]) => ({
    id,
    state,
    containerRemoved: null,
    createdAt: 1,
    leaving: false,
    renamed: false,
  });

  test.each([
    ["the gate is closed", { gateClosed: true }, "reconciling"],
    ["a hold is set", { held: true }, "needs_action"],
    ["both", { gateClosed: true, held: true }, "needs_action"],
  ] as const)("launches nothing while %s", (_name, overrides, hold) => {
    expect(planCapacity(input(overrides))).toMatchObject({ launch: 0, hold, retire: [] });
  });

  test("a hold never retires anything or changes what drain does", () => {
    const runners = [runner("a", "busy"), runner("b", "waiting")];
    expect(planCapacity(input({ held: true, runners })).retire).toEqual([]);
    expect(planCapacity(input({ held: true, enabled: false, drainRequested: true, runners })).retire).toEqual(["b"]);
  });

  test("after a hold is cleared, one launch at a time", () => {
    expect(planCapacity(input({ retryOnce: true })).launch).toBe(1);
    expect(planCapacity(input({ retryOnce: true, runners: [runner("a", "starting")] })).launch).toBe(0);
    expect(planCapacity(input({ retryOnce: true, runners: [runner("a", "waiting")] })).launch).toBe(1);
  });
});
