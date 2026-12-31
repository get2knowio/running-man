import { describe, expect, test } from "bun:test";
import { planScaleSets, type OfferRule, type PlanAccount, type PlanHost, type PlanInput, type PlanSet } from "./scale-plan";

const host = (hostId: string, free: number, busy = 0, order = 0): PlanHost => ({ hostId, order, free, busy });
const set = (id: string, accountId: number, fields: Partial<PlanSet> = {}): PlanSet => ({
  id,
  accountId,
  order: 0,
  serving: true,
  assigned: 0,
  live: 0,
  owedSince: null,
  lastStartedAt: null,
  offeredSince: null,
  ...fields,
});
const account = (id: number, live = 0, max: number | null = null): PlanAccount => ({ id, max, live });
const input = (fields: Partial<PlanInput>): PlanInput => ({ hosts: [], sets: [], accounts: [], now: 1_000_000, offer: "all", dwellMs: 20_000, contendedSince: null, ...fields });

describe("starts", () => {
  test("nothing is assigned: nothing is started, and the free slots are the capacity", () => {
    const plan = planScaleSets(input({ hosts: [host("h1", 2)], sets: [set("a", 1)], accounts: [account(1)] }));
    expect(plan.starts).toEqual([]);
    expect(plan.capacity).toEqual({ a: 2 });
    expect(plan.waitingBecause).toEqual({ a: null });
  });

  test("as many as GitHub counts as assigned less those it has, and never more", () => {
    const plan = planScaleSets(input({ hosts: [host("h1", 5)], sets: [set("a", 1, { assigned: 3, live: 1, owedSince: 10 })], accounts: [account(1, 1)] }));
    expect(plan.starts).toEqual([{ setId: "a", hostId: "h1" }, { setId: "a", hostId: "h1" }]);
    // Three held, and the three slots left free are on offer.
    expect(plan.capacity).toEqual({ a: 6 });
  });

  test("more live runners than assigned jobs starts nothing and never reports less than what lives", () => {
    const plan = planScaleSets(input({ hosts: [host("h1", 0)], sets: [set("a", 1, { assigned: 0, live: 2 })], accounts: [account(1, 2)] }));
    expect(plan.starts).toEqual([]);
    expect(plan.capacity.a).toBe(2);
  });

  test("the host with the most free slots, then the fewest busy, then the stable order", () => {
    const sets = [set("a", 1, { assigned: 1, owedSince: 1 })];
    expect(planScaleSets(input({ hosts: [host("h1", 1, 0, 1), host("h2", 3, 2, 2)], sets, accounts: [account(1)] })).starts[0]!.hostId).toBe("h2");
    expect(planScaleSets(input({ hosts: [host("h1", 2, 3, 1), host("h2", 2, 1, 2)], sets, accounts: [account(1)] })).starts[0]!.hostId).toBe("h2");
    expect(planScaleSets(input({ hosts: [host("h2", 2, 1, 2), host("h1", 2, 1, 1)], sets, accounts: [account(1)] })).starts[0]!.hostId).toBe("h1");
  });

  test("two accounts, one slot: the one owed longest; ties to the one least recently started for", () => {
    const hosts = [host("h1", 1)];
    const accounts = [account(1), account(2)];
    const older = planScaleSets(input({ hosts, accounts, sets: [set("a", 1, { assigned: 1, owedSince: 50 }), set("b", 2, { assigned: 1, owedSince: 20 })] }));
    expect(older.starts).toEqual([{ setId: "b", hostId: "h1" }]);
    expect(older.waitingBecause).toEqual({ a: "no_free_slot", b: null });
    const tie = planScaleSets(input({ hosts, accounts, sets: [set("a", 1, { assigned: 1, owedSince: 20, lastStartedAt: 9 }), set("b", 2, { assigned: 1, owedSince: 20, lastStartedAt: 5 })] }));
    expect(tie.starts).toEqual([{ setId: "b", hostId: "h1" }]);
  });

  test("a burst of twenty in one account does not delay another's first owed job by more than one start", () => {
    const plan = planScaleSets(
      input({ hosts: [host("h1", 4)], accounts: [account(1), account(2)], sets: [set("a", 1, { assigned: 20, owedSince: 1 }), set("b", 2, { assigned: 1, owedSince: 2 })] })
    );
    expect(plan.starts.map((start) => start.setId)).toEqual(["a", "b", "a", "a"]);
  });

  test("an account at its maximum is started for no more, and is offered nothing", () => {
    const plan = planScaleSets(input({ hosts: [host("h1", 3)], accounts: [account(1, 1, 2)], sets: [set("a", 1, { assigned: 4, live: 1, owedSince: 1 })] }));
    expect(plan.starts).toHaveLength(1);
    expect(plan.waitingBecause.a).toBe("account_max");
    expect(plan.capacity.a).toBe(2);
    expect(plan.offeredTo.a).toBe(0);
  });

  test("the capacity is the scale set's own runners and the free slots, never the jobs GitHub has already assigned", () => {
    // Three assigned, one runner, the pool full: 1, not 3.
    const full = planScaleSets(input({ hosts: [host("h1", 0, 1)], accounts: [account(1)], sets: [set("a", 1, { assigned: 3, live: 1, owedSince: 1 })] }));
    expect(full.starts).toEqual([]);
    expect(full.capacity.a).toBe(1);
    expect(full.waitingBecause.a).toBe("no_free_slot");
    // One slot frees: a runner is started on it, and the capacity is the two runners. The third job still adds nothing.
    const freed = planScaleSets(input({ hosts: [host("h1", 1, 1)], accounts: [account(1)], sets: [set("a", 1, { assigned: 3, live: 1, owedSince: 1 })] }));
    expect(freed.starts).toHaveLength(1);
    expect(freed.capacity.a).toBe(2);
    // Nothing assigned, nothing live, no slot: 0, which holds every job at GitHub (reported 2026-12-30).
    expect(planScaleSets(input({ hosts: [host("h1", 0, 2)], accounts: [account(1)], sets: [set("a", 1)] })).capacity.a).toBe(0);
  });

  test("a set that is not serving gets no start and no offer, reports what lives, and says why its jobs wait", () => {
    const plan = planScaleSets(input({ hosts: [host("h1", 3)], accounts: [account(1, 1)], sets: [set("a", 1, { serving: false, notServing: "held", assigned: 2, live: 1 })] }));
    expect(plan.starts).toEqual([]);
    expect(plan.capacity.a).toBe(1);
    expect(plan.offeredTo.a).toBe(0);
    expect(plan.waitingBecause.a).toBe("held");
  });
});

describe("offers", () => {
  const two = [set("a", 1, { order: 1 }), set("b", 2, { order: 2 })];
  const accounts = [account(1), account(2)];

  test('"all": every serving set is offered every free slot', () => {
    const plan = planScaleSets(input({ hosts: [host("h1", 2)], sets: two, accounts, offer: "all" }));
    expect(plan.offeredTo).toEqual({ a: 2, b: 2 });
    expect(plan.capacity).toEqual({ a: 2, b: 2 });
  });

  test('"turns": no slot is offered to two sets, and an unused offer passes on after the dwell', () => {
    const first = planScaleSets(input({ hosts: [host("h1", 1)], sets: two, accounts, offer: "turns", now: 100_000 }));
    expect(first.offeredTo).toEqual({ a: 1, b: 0 });
    expect(first.offeredSince).toEqual({ a: 100_000, b: null });
    const held = planScaleSets(input({ hosts: [host("h1", 1)], sets: [{ ...two[0]!, offeredSince: 100_000 }, two[1]!], accounts, offer: "turns", now: 110_000 }));
    expect(held.offeredTo).toEqual({ a: 1, b: 0 });
    expect(held.offeredSince.a).toBe(100_000);
    const passed = planScaleSets(input({ hosts: [host("h1", 1)], sets: [{ ...two[0]!, offeredSince: 100_000 }, two[1]!], accounts, offer: "turns", now: 120_000 }));
    expect(passed.offeredTo).toEqual({ a: 0, b: 1 });
    expect(passed.offeredSince).toEqual({ a: null, b: 120_000 });
  });

  test('"turns" with three sets and two slots: two hold an offer, the third has the next turn', () => {
    const three = [...two, set("c", 3, { order: 3 })];
    const plan = planScaleSets(input({ hosts: [host("h1", 2)], sets: three, accounts: [...accounts, account(3)], offer: "turns" }));
    expect(plan.offeredTo).toEqual({ a: 1, b: 1, c: 0 });
    const next = planScaleSets(
      input({ hosts: [host("h1", 2)], sets: [{ ...three[0]!, offeredSince: 1_000_000 }, { ...three[1]!, offeredSince: 1_000_000 }, three[2]!], accounts: [...accounts, account(3)], offer: "turns", now: 1_020_000 })
    );
    expect(next.offeredTo.c).toBe(1);
    expect(Object.values(next.offeredTo).reduce((sum, n) => sum + n, 0)).toBe(2);
  });

  test('"all_then_turns": all while there is room; turns once the pool has been full; all again after an idle round', () => {
    const roomy = planScaleSets(input({ hosts: [host("h1", 2)], sets: two, accounts, offer: "all_then_turns" }));
    expect(roomy.offeredTo).toEqual({ a: 2, b: 2 });
    expect(roomy.contendedSince).toBeNull();
    const full = planScaleSets(input({ hosts: [host("h1", 0, 2)], sets: two, accounts, offer: "all_then_turns", now: 500 }));
    expect(full.contendedSince).toBe(500);
    const freed = planScaleSets(input({ hosts: [host("h1", 1, 1)], sets: two, accounts, offer: "all_then_turns", now: 600, contendedSince: 500 }));
    expect(freed.offeredTo).toEqual({ a: 1, b: 0 });
    expect(freed.contendedSince).toBe(500);
    // Two sets, twenty seconds each, nobody used a slot.
    const idle = planScaleSets(input({ hosts: [host("h1", 1, 1)], sets: two, accounts, offer: "all_then_turns", now: 500 + 40_000, contendedSince: 500 }));
    expect(idle.contendedSince).toBeNull();
    expect(idle.offeredTo).toEqual({ a: 1, b: 1 });
  });

  test('"all": the number for a set never passes its account\'s maximum, however many slots are free', () => {
    // Account 1 may hold 2 and holds 1 (a's own runner); three slots are free and every set is told of all of them.
    const sets = [set("a", 1, { order: 1, assigned: 1, live: 1 }), set("b", 2, { order: 2 })];
    const plan = planScaleSets(input({ hosts: [host("h1", 3, 1)], sets, accounts: [account(1, 1, 2), account(2)], offer: "all" }));
    expect(plan.offeredTo).toEqual({ a: 3, b: 3 });
    expect(plan.capacity).toEqual({ a: 2, b: 3 });
  });

  test("a set owed a runner it cannot get is offered nothing, and is started for before anything is offered", () => {
    const sets = [set("a", 1, { order: 1, assigned: 2, live: 1, owedSince: 5 }), set("b", 2, { order: 2 })];
    const none = planScaleSets(input({ hosts: [host("h1", 0, 1)], sets, accounts: [account(1, 1), account(2)], offer: "all" }));
    expect(none.offeredTo).toEqual({ a: 0, b: 0 });
    // The hard rule (2026-12-30): its one runner and no free slot is a capacity of 1, although GitHub counts 2 as assigned.
    // The job with no slot keeps no place open for itself: taken back, it is not assigned again until a slot is free.
    expect(none.capacity).toEqual({ a: 1, b: 0 });
    const one = planScaleSets(input({ hosts: [host("h1", 1, 1)], sets, accounts: [account(1, 1), account(2)], offer: "all" }));
    expect(one.starts).toEqual([{ setId: "a", hostId: "h1" }]);
    expect(one.offeredTo).toEqual({ a: 0, b: 0 });
  });

  test("with one scale set the three rules give the same starts and the same capacity", () => {
    const base = { hosts: [host("h1", 2, 1), host("h2", 1)], sets: [set("a", 1, { assigned: 2, live: 1, owedSince: 3 })], accounts: [account(1, 1)] };
    const plans = (["all", "turns", "all_then_turns"] as OfferRule[]).map((offer) => planScaleSets(input({ ...base, offer })));
    for (const plan of plans) {
      expect(plan.starts).toEqual(plans[0]!.starts);
      expect(plan.capacity).toEqual(plans[0]!.capacity);
    }
    expect(plans[0]!.capacity.a).toBe(4);
  });
});

// ── Fuzz ────────────────────────────────────────────────────────────────────────

/** A small generator with a seed, so that a failure can be run again. */
function generator(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  return { int: (max: number) => Math.floor(next() * (max + 1)), chance: (p: number) => next() < p };
}

function check(given: PlanInput, label: string) {
  const plan = planScaleSets(given);
  const accountOf = (one: PlanSet) => given.accounts.find((owner) => owner.id === one.accountId)!;
  const fail = (what: string): never => {
    throw new Error(`${label}: ${what}\n${JSON.stringify(given)}\n${JSON.stringify(plan)}`);
  };
  // Starts never exceed the free slots of a host.
  for (const candidate of given.hosts) {
    const used = plan.starts.filter((start) => start.hostId === candidate.hostId).length;
    if (used > candidate.free) fail(`host ${candidate.hostId} was given ${used} starts for ${candidate.free} free slots`);
  }
  const startsOf = (id: string) => plan.starts.filter((start) => start.setId === id).length;
  for (const one of given.sets) {
    const started = startsOf(one.id);
    // Never more runners than assigned jobs.
    if (started > 0 && one.live + started > one.assigned) fail(`set ${one.id}: live ${one.live} + starts ${started} > assigned ${one.assigned}`);
    if (!one.serving && (started > 0 || plan.offeredTo[one.id] !== 0)) fail(`set ${one.id} is not serving and was started for or offered a slot`);
    if (!one.serving && plan.capacity[one.id] !== one.live) fail(`set ${one.id} is not serving and reports ${plan.capacity[one.id]}, not its live ${one.live}`);
    if (plan.capacity[one.id]! < one.live + started) fail(`set ${one.id} reports less than what lives`);
    // The hard rule: never more than its own runners and the slots that are free right now, whatever GitHub counts as assigned.
    const free = given.hosts.reduce((sum, candidate) => sum + candidate.free, 0) - plan.starts.length;
    if (plan.capacity[one.id]! > one.live + started + free) fail(`set ${one.id} reports ${plan.capacity[one.id]}: more than its ${one.live + started} runners and the ${free} free slots`);
    if (plan.capacity[one.id] !== one.live + started + (one.serving ? plan.offeredTo[one.id]! : 0) && accountOf(one).max === null) fail(`set ${one.id} reports ${plan.capacity[one.id]}, not its runners plus the slots offered to it`);
  }
  for (const owner of given.accounts) {
    const started = given.sets.filter((one) => one.accountId === owner.id).reduce((sum, one) => sum + startsOf(one.id), 0);
    if (owner.max !== null && started > 0 && owner.live + started > owner.max) fail(`account ${owner.id} is over its maximum`);
  }
  // Fair turns: nobody gets a second start while an account that could be started for has had none.
  const freeLeft = given.hosts.reduce((sum, candidate) => sum + candidate.free, 0) - plan.starts.length;
  const startsByAccount = new Map<number, number>();
  for (const start of plan.starts) {
    const owner = given.sets.find((one) => one.id === start.setId)!.accountId;
    startsByAccount.set(owner, (startsByAccount.get(owner) ?? 0) + 1);
  }
  for (const owner of given.accounts) {
    const could = given.sets.some((one) => one.accountId === owner.id && one.serving && one.assigned > one.live) && (owner.max === null || owner.live < owner.max);
    if (!could || (startsByAccount.get(owner.id) ?? 0) > 0) continue;
    if (freeLeft > 0) fail(`account ${owner.id} is owed a runner, a slot is free, and nothing was started for it`);
    if ([...startsByAccount.values()].some((count) => count > 1)) fail(`account ${owner.id} had no start while another had two`);
  }
  if (given.offer === "turns" || given.offer === "one_at_a_time") {
    const offered = Object.values(plan.offeredTo).reduce((sum, count) => sum + count, 0);
    if (offered > Math.max(0, freeLeft)) fail(`"turns" offered ${offered} slots of ${freeLeft} free`);
  }
  // Deterministic, whatever order the input came in.
  const again = planScaleSets({ ...given, hosts: [...given.hosts].reverse(), sets: [...given.sets].reverse(), accounts: [...given.accounts].reverse() });
  if (JSON.stringify(again) !== JSON.stringify(plan)) fail("the same input in another order gave another plan");
  return plan;
}

describe("10,000 fuzzed sequences for each offer rule", () => {
  test.each([["one_at_a_time"], ["all"], ["turns"], ["all_then_turns"]] as Array<[OfferRule]>)("%s", (offer) => {
    for (let seed = 1; seed <= 10_000; seed++) {
      const random = generator(seed * 7919);
      const accounts: PlanAccount[] = Array.from({ length: 1 + random.int(2) }, (_, index) => ({ id: index + 1, max: random.chance(0.3) ? 1 + random.int(3) : null, live: 0 }));
      const hosts: PlanHost[] = Array.from({ length: 1 + random.int(2) }, (_, index) => ({ hostId: `h${index}`, order: index, free: random.int(3), busy: random.int(2) }));
      let sets: PlanSet[] = accounts.map((owner, index) => set(`s${index}`, owner.id, { order: index, serving: random.chance(0.85), notServing: "no_host" }));
      let contendedSince: number | null = null;
      let now = 1_000_000;
      // A sequence: each step applies the last plan as the caller would, and lets jobs come and go.
      for (let step = 0; step < 4; step++) {
        for (const one of sets) {
          one.assigned = Math.max(0, one.assigned + random.int(3) - 1);
          if (random.chance(0.2)) one.live = Math.max(0, one.live - 1);
          one.owedSince = one.assigned > one.live ? (one.owedSince ?? now) : null;
        }
        for (const owner of accounts) owner.live = sets.filter((one) => one.accountId === owner.id).reduce((sum, one) => sum + one.live, 0);
        const plan = check({ hosts, sets, accounts, now, offer, dwellMs: 20_000, contendedSince }, `${offer} seed ${seed} step ${step}`);
        contendedSince = plan.contendedSince;
        sets = sets.map((one) => {
          const started = plan.starts.filter((start) => start.setId === one.id).length;
          // What GitHub was last sent is left out here: the two-step handover and a late poll are scale-plan-sharing.test.ts.
          return { ...one, live: one.live + started, lastStartedAt: started ? now : one.lastStartedAt, offeredSince: plan.offeredSince[one.id] ?? null, lastOfferedAt: plan.lastOfferedAt[one.id] ?? null };
        });
        for (const candidate of hosts) {
          const used = plan.starts.filter((start) => start.hostId === candidate.hostId).length;
          candidate.free = Math.max(0, candidate.free - used + random.int(1));
          candidate.busy += used;
        }
        now += random.int(3) * 10_000;
      }
    }
  });
});
