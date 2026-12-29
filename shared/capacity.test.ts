import { describe, expect, test } from "bun:test";
import {
  allocate,
  heldBack,
  effectiveCapacity,
  loweredTargets,
  nextLaunchDelay,
  planCapacity,
  wanted,
  type OfferingDemand,
  type PlanInput,
  type PlanRunner,
} from "./capacity";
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

  test("an engine the host has not reported holds nothing, and a past back-off is over", () => {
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

describe("host allocation across offerings (008)", () => {
  const demand = (offering: string, extra: Partial<OfferingDemand> = {}): OfferingDemand => ({
    offering,
    enabled: true,
    target: 2,
    withdrawn: false,
    known: true,
    offeringMax: null,
    updatedAt: 0,
    ...extra,
  });
  const total = (hostMax: number, offerings: OfferingDemand[]) => {
    const shares = allocate(hostMax, offerings);
    return offerings.reduce((sum, o) => sum + effectiveCapacity(o.enabled && !o.withdrawn && o.known, o.target, shares.get(o.offering)!), 0);
  };

  test("what is wanted: the target, capped by the offering's own maximum; nothing when off, withdrawn or unknown", () => {
    expect(wanted(demand("a", { target: 3 }))).toBe(3);
    expect(wanted(demand("a", { target: 3, offeringMax: 2 }))).toBe(2);
    expect(wanted(demand("a", { enabled: false }))).toBe(0);
    expect(wanted(demand("a", { withdrawn: true }))).toBe(0);
    expect(wanted(demand("a", { known: false }))).toBe(0);
  });

  test.each([
    [1, 1],
    [1, 3],
    [3, 3],
    [3, 2],
    [8, 8],
    [5, 1],
  ])("one offering, target %i and host maximum %i: exactly 003's arithmetic", (target, hostMax) => {
    const one = demand("a", { target });
    const share = allocate(hostMax, [one]).get("a")!;
    expect(share).toBe(hostMax);
    expect(effectiveCapacity(true, target, share)).toBe(effectiveCapacity(true, target, hostMax));
    const lowered = loweredTargets(hostMax, [one]);
    // 003: a target above the limit is lowered to it; nothing else ever changes.
    expect(lowered).toEqual(target > hostMax ? [{ offering: "a", from: target, to: hostMax, limit: hostMax, cause: "host-limit" }] : []);
    expect(planCapacity({ ...input({ target, localMax: share }) }).launch).toBe(Math.min(target, hostMax));
  });

  test("one offering that is not enabled is still lowered to the host's limit, as 003 did", () => {
    expect(loweredTargets(2, [demand("a", { enabled: false, target: 5 })])).toEqual([
      { offering: "a", from: 5, to: 2, limit: 2, cause: "host-limit" },
    ]);
  });

  test("two offerings never together exceed the host's maximum", () => {
    for (let hostMax = 0; hostMax <= 8; hostMax++) {
      for (let a = 1; a <= 8; a++) {
        for (let b = 1; b <= 8; b++) {
          const offerings = [demand("a", { target: a, updatedAt: 1 }), demand("b", { target: b, updatedAt: 2 })];
          expect(total(hostMax, offerings)).toBeLessThanOrEqual(hostMax);
        }
      }
    }
  });

  test("the offering whose desired state was set first keeps its slots", () => {
    const shares = allocate(3, [demand("late", { target: 3, updatedAt: 9 }), demand("early", { target: 2, updatedAt: 1 })]);
    expect(shares.get("early")).toBe(3);
    expect(shares.get("late")).toBe(1);
  });

  test("slots still held by runners nobody wants any more are not given to another offering; one offering alone keeps the whole maximum", () => {
    // Max 3: the container kind is draining with two runners still there; the other kind is wanted three times.
    const draining = demand("docker", { enabled: false, target: 2, updatedAt: 9, occupied: 2 });
    const raised = demand("vm", { target: 3, updatedAt: 8, occupied: 1 });
    expect(allocate(3, [draining, raised]).get("vm")).toBe(1);
    expect(heldBack(3, [draining, raised], "vm")).toEqual({ runners: 2, slots: 2 });
    // As they finish, the share grows.
    expect(allocate(3, [{ ...draining, occupied: 1 }, { ...raised, occupied: 2 }]).get("vm")).toBe(2);
    expect(allocate(3, [{ ...draining, occupied: 0 }, { ...raised, occupied: 3 }]).get("vm")).toBe(3);
    expect(heldBack(3, [{ ...draining, occupied: 0 }, raised], "vm")).toBeNull();
    // It is never given less than it already holds of what is wanted: nothing of it is ended for another's leftovers.
    expect(allocate(3, [{ ...draining, occupied: 3 }, { ...raised, occupied: 2 }]).get("vm")).toBe(2);
    // One offering: whatever it holds, its share is the host's maximum, as it always was.
    for (let hostMax = 1; hostMax <= 8; hostMax++)
      for (let target = 1; target <= 8; target++)
        for (let occupied = 0; occupied <= 8; occupied++)
          for (const enabled of [true, false]) expect(allocate(hostMax, [demand("only", { enabled, target, occupied })]).get("only")).toBe(hostMax);
  });

  test("an offering's own maximum caps its own share and nobody else's", () => {
    const offerings = [demand("vm", { target: 4, offeringMax: 2, updatedAt: 1 }), demand("docker", { target: 4, updatedAt: 2 })];
    const shares = allocate(6, offerings);
    expect(shares.get("vm")).toBe(2);
    expect(shares.get("docker")).toBe(4);
    expect(loweredTargets(6, offerings)).toEqual([{ offering: "vm", from: 4, to: 2, limit: 2, cause: "offering-limit" }]);
  });

  test("a withdrawn or unknown offering wants nothing and takes no share from the others", () => {
    const offerings = [demand("gone", { withdrawn: true, updatedAt: 1 }), demand("unknown", { known: false, updatedAt: 2 }), demand("docker", { target: 3, updatedAt: 3 })];
    expect(allocate(3, offerings).get("docker")).toBe(3);
    expect(total(3, offerings)).toBe(3);
  });

  test("when the host's maximum falls, the latest change gives way first, and never below one", () => {
    const offerings = [demand("first", { target: 3, updatedAt: 1 }), demand("second", { target: 3, updatedAt: 2 })];
    expect(loweredTargets(4, offerings)).toEqual([{ offering: "second", from: 3, to: 1, limit: 4, cause: "host-limit" }]);
    expect(loweredTargets(2, offerings)).toEqual([
      { offering: "first", from: 3, to: 1, limit: 2, cause: "host-limit" },
      { offering: "second", from: 3, to: 1, limit: 2, cause: "host-limit" },
    ]);
    // Two offerings at one each cannot be lowered further: the shares decide who runs.
    const least = [demand("first", { target: 1, updatedAt: 1 }), demand("second", { target: 1, updatedAt: 2 })];
    expect(loweredTargets(1, least)).toEqual([]);
    expect(total(1, least)).toBe(1);
  });

  test("nothing is ever raised", () => {
    expect(loweredTargets(8, [demand("a", { target: 1 }), demand("b", { target: 2, offeringMax: 8 })])).toEqual([]);
  });
});
