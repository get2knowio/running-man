/**
 * Several organizations' scale sets of one kind on the same slots (011 slice B2), under the rule the owner chose on
 * 2026-12-30: a free slot is never promised to two organizations at once. A small model of GitHub and of the
 * caller is run around `planScaleSets`, and the invariants are checked after every single event.
 *
 * SIMULATED: the model of GitHub is the reported one — the capacity is an immediate gate, and a job is assigned
 * the moment the capacity allows. It proves the rule against that model, and nothing about GitHub.
 */
import { describe, expect, test } from "bun:test";
import { planScaleSets, type OfferRule, type Plan, type PlanSet } from "./scale-plan";

const TICK = 5_000;
const TURN = 10_000;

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

interface SimSet {
  id: string;
  account: number;
  /** Jobs queued at GitHub that it has given to nobody: invisible to the server. */
  queue: number;
  /** GitHub's count of jobs given to the set: waiting for a runner, or running. */
  assigned: number;
  /** The server's last reading of that count. */
  seen: number;
  /** The capacity GitHub was last sent. */
  reported: number;
  /** The capacity the plan last gave. */
  capacity: number;
  /** Runners, each with the time its job ends. */
  runners: number[];
  serving: boolean;
  offeredSince: number | null;
  lastOfferedAt: number | null;
  lastStartedAt: number | null;
  owedSince: number | null;
  starts: number[];
  /** Moments GitHub gave it a job. */
  given: number[];
  max: number | null;
  /** It was held while a job was assigned to it: that job waits on purpose. */
  heldWithJob?: boolean;
}

interface SimOptions {
  sets: number;
  slots: number;
  offer?: OfferRule;
  yieldInTurn?: boolean;
  /** Every poll that carries a new number is sent at once, and every message read at once. */
  prompt?: boolean;
}

class Sim {
  now = 1_000_000;
  sets: SimSet[];
  slots: number;
  plans = 0;
  renewals = 0;
  last: Plan | null = null;
  constructor(
    private options: SimOptions,
    private random = generator(1)
  ) {
    this.slots = options.slots;
    this.sets = Array.from({ length: options.sets }, (_, index) => ({
      id: `s${index}`,
      account: index + 1,
      queue: 0,
      assigned: 0,
      seen: 0,
      reported: 0,
      capacity: 0,
      runners: [],
      serving: true,
      offeredSince: null,
      lastOfferedAt: null,
      lastStartedAt: null,
      owedSince: null,
      starts: [],
      given: [],
      max: null,
    }));
  }
  get free() {
    return this.slots - this.sets.reduce((sum, set) => sum + set.runners.length, 0);
  }
  exposure() {
    return this.sets.reduce((sum, set) => sum + Math.max(0, set.reported - set.runners.length), 0);
  }
  /** GitHub: a job is given the moment the capacity last sent allows. */
  github() {
    for (const set of this.sets) {
      while (set.queue > 0 && set.assigned < set.reported) {
        set.queue--;
        set.assigned++;
        if (!set.serving) set.heldWithJob = true;
        set.given.push(this.now);
      }
    }
  }
  read(set: SimSet) {
    set.seen = set.assigned;
  }
  send(set: SimSet) {
    if (set.reported !== set.capacity) this.renewals++;
    // The number sent is never below the runners the set holds when it is sent.
    if (set.capacity < set.runners.length) throw new Error(`${set.id} sends ${set.capacity} with ${set.runners.length} runners`);
    set.reported = set.capacity;
    // A poll that is made answers at once with whatever was waiting for the set: a job given before the number changed is read now.
    this.read(set);
    this.github();
  }
  plan() {
    this.plans++;
    const planSets: PlanSet[] = this.sets.map((set, index) => {
      const owed = set.serving && set.seen > set.runners.length;
      set.owedSince = owed ? (set.owedSince ?? this.now) : null;
      return {
        id: set.id,
        accountId: set.account,
        order: index,
        serving: set.serving,
        notServing: "held",
        assigned: set.seen,
        live: set.runners.length,
        owedSince: set.owedSince,
        lastStartedAt: set.lastStartedAt,
        offeredSince: set.offeredSince,
        reported: set.reported,
        lastOfferedAt: set.lastOfferedAt,
        offered: this.last?.offeredTo[set.id] ?? 0,
      };
    });
    const plan = planScaleSets({
      hosts: [{ hostId: "h", order: 0, free: this.free, busy: 0 }],
      sets: planSets,
      accounts: this.sets.map((set) => ({ id: set.account, max: set.max, live: set.runners.length })),
      now: this.now,
      offer: this.options.offer ?? "one_at_a_time",
      dwellMs: TURN,
      contendedSince: null,
      yieldInTurn: this.options.yieldInTurn ?? false,
    });
    this.last = plan;
    for (const start of plan.starts) {
      const set = this.sets.find((candidate) => candidate.id === start.setId)!;
      set.runners.push(this.now + this.jobLength());
      set.lastStartedAt = this.now;
      set.starts.push(this.now);
    }
    for (const set of this.sets) {
      set.capacity = Math.max(plan.capacity[set.id]!, set.runners.length);
      set.offeredSince = plan.offeredSince[set.id] ?? null;
      set.lastOfferedAt = plan.lastOfferedAt[set.id] ?? null;
    }
    return plan;
  }
  jobLength = () => 20_000 + this.random.int(20) * 30_000;
  /** Jobs that have run their time end: the runner is gone, its slot free, and GitHub counts one job less. */
  finish() {
    for (const set of this.sets) {
      const before = set.runners.length;
      set.runners = set.runners.filter((until) => until > this.now);
      const ended = before - set.runners.length;
      set.assigned -= ended;
      set.seen = Math.max(0, set.seen - ended);
    }
    this.github();
  }
  /** One pass of the server with everything prompt: read, plan, send, and plan again while anything changed. */
  pass() {
    this.finish();
    for (let round = 0; round < 6; round++) {
      for (const set of this.sets) this.read(set);
      this.plan();
      const changed = this.sets.filter((set) => set.reported !== set.capacity);
      for (const set of changed) this.send(set);
      if (changed.length === 0 && this.sets.every((set) => set.seen === set.assigned)) break;
    }
  }
}

export const invariants = (sim: Sim, label: string, mode: { yielding?: boolean } = {}) => {
  const fail = (what: string): never => {
    throw new Error(`${label} at ${sim.now}: ${what}\n${JSON.stringify(sim.sets)}`);
  };
  // 1. No slot is on offer twice: what GitHub was last told beyond each set's own runners fits into what is free.
  if (!mode.yielding && sim.exposure() > sim.free) fail(`GitHub was told of ${sim.exposure()} free slots and ${sim.free} are free`);
  // With giving way switched on a job may sit assigned on purpose; what must still hold is that GitHub can give no MORE jobs than slots are free.
  const open = sim.sets.reduce((sum, set) => sum + Math.max(0, set.reported - Math.max(set.runners.length, set.assigned)), 0);
  if (open > sim.free) fail(`GitHub may still give ${open} jobs and ${sim.free} slots are free`);
  for (const set of sim.sets) {
    // 2. Never a capacity below the runners the set holds.
    if (set.capacity < set.runners.length) fail(`${set.id} plans capacity ${set.capacity} with ${set.runners.length} runners`);
    // 3. Never more runners than jobs GitHub gave the set.
    if (set.runners.length > set.assigned) fail(`${set.id} has ${set.runners.length} runners for ${set.assigned} jobs`);
    if (set.max !== null && set.runners.length > set.max) fail(`${set.id} is over its account's maximum`);
  }
  // 4. No job sits assigned without a slot for it, by the server's doing.
  if (!mode.yielding && !sim.sets.some((set) => set.heldWithJob)) {
    const waitingAssigned = sim.sets.reduce((sum, set) => sum + (set.serving ? set.assigned - set.runners.length : 0), 0);
    if (waitingAssigned > sim.free) fail(`${waitingAssigned} jobs are assigned with no runner and ${sim.free} slots are free`);
  }
};

describe("never promise one free slot to two organizations at once (SIMULATED)", () => {
  test("10,000 fuzzed sequences: polls sent late, messages read late, jobs coming and ending — the invariants hold after every event", () => {
    for (let seed = 1; seed <= 10_000; seed++) {
      const random = generator(seed * 104_729);
      const sim = new Sim({ sets: 2 + random.int(2), slots: 1 + random.int(3) }, random);
      for (const set of sim.sets) if (random.chance(0.15)) set.max = 1 + random.int(1);
      const label = `seed ${seed}`;
      for (let step = 0; step < 60; step++) {
        const event = random.int(9);
        const set = sim.sets[random.int(sim.sets.length - 1)]!;
        if (event <= 1) {
          set.queue += 1 + random.int(2);
          sim.github();
        } else if (event === 2) {
          sim.read(set);
        } else if (event <= 4) {
          sim.send(set);
        } else if (event <= 6) {
          const plan = sim.plan();
          // An organization that already has a job assigned is served first: nothing is offered past it.
          for (const one of sim.sets) {
            const owed = one.serving && one.seen > one.runners.length && (one.max === null || one.runners.length < one.max);
            const raised = sim.sets.some((other) => other.id !== one.id && other.capacity > Math.max(other.reported, other.runners.length));
            if (owed && raised) throw new Error(`${label}: ${one.id} is owed a runner and another set's offer was raised\n${JSON.stringify(sim.sets)}\n${JSON.stringify(plan)}`);
          }
        } else if (event === 7) {
          sim.now += random.int(4) * TICK;
          sim.finish();
        } else if (event === 8) {
          set.serving = random.chance(0.8);
          if (!set.serving && set.assigned > set.runners.length) set.heldWithJob = true;
        } else {
          sim.now += TICK;
        }
        invariants(sim, label);
      }
      // Left alone with everything prompt, it settles: every job that has a free slot gets its runner.
      for (const set of sim.sets) {
        if (!set.serving && set.assigned > set.runners.length) set.heldWithJob = true;
        set.serving = true;
      }
      for (let pass = 0; pass < 12; pass++) {
        sim.now += TICK;
        sim.pass();
        invariants(sim, `${label} settling`);
      }
      for (const set of sim.sets) if (set.assigned > set.runners.length && sim.free > 0 && (set.max === null || set.runners.length < set.max)) throw new Error(`${label}: ${set.id} is owed a runner while a slot is free\n${JSON.stringify(sim.sets)}`);
    }
  }, 120_000);

  test("with room for all, each organization has a slot on offer all the time, nothing rotates, and no poll is renewed for it", () => {
    for (const [sets, slots] of [[2, 2], [2, 5], [4, 4], [4, 7], [3, 64]] as const) {
      const sim = new Sim({ sets, slots });
      sim.pass();
      const renewals = sim.renewals;
      for (let pass = 0; pass < 720; pass++) {
        sim.now += TICK;
        sim.pass();
        invariants(sim, `${sets}/${slots}`);
        for (const set of sim.sets) expect(set.reported).toBeGreaterThanOrEqual(1);
        expect(sim.exposure()).toBe(slots);
      }
      expect(sim.renewals).toBe(renewals);
      expect(Object.values(sim.last!.offerState)).toEqual(sim.sets.map(() => "on_offer"));
    }
  });

  test("fewer free slots than organizations: the slots go round in turns, and nobody waits longer than (N − F rounded up to whole turns) × (turn + one pass)", () => {
    for (const [sets, slots] of [[2, 1], [3, 1], [4, 1], [4, 2], [4, 3], [8, 3]] as const) {
      const sim = new Sim({ sets, slots });
      const lastOn = new Map(sim.sets.map((set) => [set.id, sim.now]));
      // Whole turns a set can be made to wait, each lasting the turn and the pass that notices its end.
      const bound = Math.ceil((sets - slots) / slots) * (TURN + TICK);
      let worst = 0;
      for (let pass = 0; pass < 2_000; pass++) {
        sim.now += TICK;
        sim.pass();
        invariants(sim, `${sets}/${slots}`);
        expect(sim.exposure()).toBe(slots);
        for (const set of sim.sets) {
          if (set.reported > 0) lastOn.set(set.id, sim.now);
          worst = Math.max(worst, sim.now - lastOn.get(set.id)!);
        }
      }
      expect(worst).toBeLessThanOrEqual(bound);
      expect(worst).toBeLessThanOrEqual((sets - 1) * (TURN + TICK));
      // Those not on offer say so, with how many others share the slots.
      expect(Object.values(sim.last!.offerState).filter((state) => state === "on_offer")).toHaveLength(slots);
      expect(Object.values(sim.last!.offerState).filter((state) => state === "waiting_turn")).toHaveLength(sets - slots);
      expect(Object.values(sim.last!.sharedWith)).toEqual(sim.sets.map(() => sets - 1));
    }
  }, 120_000);

  test("a job queued for any organization at any moment of the round is given within that bound, and started in the same pass", () => {
    for (const [sets, slots] of [[2, 1], [4, 1], [4, 2]] as const) {
      const bound = Math.ceil((sets - slots) / slots) * (TURN + TICK);
      for (let offset = 0; offset < 24; offset++) {
        for (let which = 0; which < sets; which++) {
          const sim = new Sim({ sets, slots });
          for (let pass = 0; pass < 10 + offset; pass++) {
            sim.now += TICK;
            sim.pass();
          }
          const set = sim.sets[which]!;
          const queuedAt = sim.now;
          set.queue = 1;
          sim.github();
          // A message ends the held poll and the pool is planned at once.
          sim.pass();
          while (set.starts.length === 0) {
            if (sim.now - queuedAt > bound) throw new Error(`${sets}/${slots}: ${set.id} still waits after ${sim.now - queuedAt} ms`);
            sim.now += TICK;
            sim.pass();
            invariants(sim, `${sets}/${slots}`);
          }
          expect(set.given[0]! - queuedAt).toBeLessThanOrEqual(bound);
          expect(set.starts[0]).toBe(set.given[0]!);
        }
      }
    }
  }, 120_000);

  test("an offer moves in two steps: the one that loses it reports the lower number first, and only then is the other's raised", () => {
    const sim = new Sim({ sets: 2, slots: 1 });
    sim.pass();
    const [a, b] = sim.sets as [SimSet, SimSet];
    expect([a.reported, b.reported]).toEqual([1, 0]);
    sim.now += TURN;
    // The turn is over. The plan lowers the first and does not yet raise the second.
    sim.plan();
    expect([a.capacity, b.capacity]).toEqual([0, 0]);
    // Until the lower number has been sent, nothing changes however often it is planned.
    sim.plan();
    expect([a.capacity, b.capacity]).toEqual([0, 0]);
    expect(sim.last!.offerState).toEqual({ s0: "waiting_turn", s1: "waiting_turn" });
    sim.send(a);
    sim.plan();
    expect([a.capacity, b.capacity]).toEqual([0, 1]);
    expect(sim.last!.offerState).toEqual({ s0: "waiting_turn", s1: "on_offer" });
  });

  test("a job was given on a slot that then went away: its organization is started for first, and nothing is offered to anybody until it has its runner", () => {
    const sim = new Sim({ sets: 3, slots: 2 });
    sim.pass();
    const a = sim.sets.find((set) => set.reported > 0)!;
    a.queue = 1;
    sim.github();
    // Both slots are taken from the pool before the server has read the assignment: a standing runner, a drained host.
    sim.slots = 0;
    for (const set of sim.sets) sim.read(set);
    const plan = sim.plan();
    expect(plan.starts).toEqual([]);
    expect(plan.offerState[a.id]).toBe("owed");
    expect(plan.waitingBecause[a.id]).toBe("no_free_slot");
    // Everybody reports no more than what they hold: the hard rule.
    expect(sim.sets.map((set) => set.capacity)).toEqual([0, 0, 0]);
    for (const set of sim.sets) sim.send(set);
    // One slot comes back: it is the owed organization's, whoever's turn it would have been.
    sim.slots = 1;
    sim.now += TICK;
    const next = sim.plan();
    expect(next.starts).toEqual([{ setId: a.id, hostId: "h" }]);
    expect(Object.values(next.offeredTo)).toEqual([0, 0, 0]);
  });

  test("an organization whose job was taken back is known to wait, and has the next turn — once", () => {
    const base = (fields: Partial<PlanSet>): PlanSet => ({ id: "", accountId: 0, order: 0, serving: true, assigned: 0, live: 0, owedSince: null, lastStartedAt: null, offeredSince: null, reported: 0, lastOfferedAt: null, ...fields });
    const sets = [base({ id: "a", accountId: 1, order: 0, lastOfferedAt: 500 }), base({ id: "b", accountId: 2, order: 1, lastOfferedAt: 900, knownWaiting: true }), base({ id: "c", accountId: 3, order: 2, lastOfferedAt: 700 })];
    const plan = planScaleSets({ hosts: [{ hostId: "h", order: 0, free: 1, busy: 0 }], sets, accounts: [1, 2, 3].map((id) => ({ id, max: null, live: 0 })), now: 100_000, offer: "one_at_a_time", dwellMs: TURN, contendedSince: null });
    expect(plan.offeredTo).toEqual({ a: 0, b: 1, c: 0 });
    // Without that knowledge the turn is the one served longest ago.
    const plain = planScaleSets({ hosts: [{ hostId: "h", order: 0, free: 1, busy: 0 }], sets: sets.map((set) => ({ ...set, knownWaiting: false })), accounts: [1, 2, 3].map((id) => ({ id, max: null, live: 0 })), now: 100_000, offer: "one_at_a_time", dwellMs: TURN, contendedSince: null });
    expect(plain.offeredTo).toEqual({ a: 1, b: 0, c: 0 });
  });

  test("an account at its maximum is offered nothing and started for no more; the others share what is free", () => {
    const sim = new Sim({ sets: 2, slots: 4 });
    sim.sets[0]!.max = 1;
    sim.sets[0]!.queue = 3;
    sim.pass();
    sim.now += TICK;
    sim.pass();
    invariants(sim, "max");
    expect(sim.sets[0]!.runners).toHaveLength(1);
    expect(sim.sets[0]!.queue).toBe(2);
    expect(sim.last!.offerState.s0).toBe("account_max");
    expect(sim.sets[0]!.reported).toBe(1);
    expect(sim.sets[1]!.reported).toBe(3);
  });
});

describe("sustained demand from every organization (SIMULATED)", () => {
  const run = (sets: number, slots: number, yieldInTurn: boolean, seed: number) => {
    const sim = new Sim({ sets, slots, yieldInTurn }, generator(seed));
    const order: string[] = [];
    for (let pass = 0; pass < 4_000; pass++) {
      for (const set of sim.sets) set.queue = Math.max(set.queue, 3);
      sim.github();
      sim.now += TICK;
      const before = sim.sets.map((set) => set.starts.length);
      sim.pass();
      invariants(sim, `sustained ${sets}/${slots}`, { yielding: yieldInTurn });
      sim.sets.forEach((set, index) => {
        for (let i = before[index]!; i < set.starts.length; i++) order.push(set.id);
      });
    }
    return { sim, order };
  };
  /** The most starts any other single organization had between two starts of one organization. */
  const worstPassedOver = (order: string[], ids: string[]) => {
    let worst = 0;
    for (const id of ids) {
      const counts = new Map<string, number>();
      for (const started of order) {
        if (started === id) counts.clear();
        else {
          counts.set(started, (counts.get(started) ?? 0) + 1);
          worst = Math.max(worst, counts.get(started)!);
        }
      }
    }
    return worst;
  };

  test("as decided (an assigned job is always served first): a slot a job ends on goes to the same organization again while it has jobs queued, and an organization without a runner is not reached — stated, not hidden", () => {
    const { sim } = run(2, 1, false, 7);
    // GitHub gives the next job of the same scale set the moment its job ends: the capacity cannot go below its runner.
    const [first, second] = [...sim.sets].sort((a, b) => b.starts.length - a.starts.length);
    expect(first!.starts.length).toBeGreaterThan(50);
    expect(second!.starts.length).toBe(0);
  }, 120_000);

  test("with SCALE_SET_YIELD=in_turn nobody is starved: every organization gets the same share, and between two starts for one organization no other is started for more than twice (once, with one slot)", () => {
    for (const [sets, slots] of [[2, 1], [3, 1], [4, 1], [4, 2], [4, 3]] as const) {
      for (const seed of [3, 11, 29]) {
        const { sim, order } = run(sets, slots, true, seed);
        for (const set of sim.sets) expect(set.starts.length).toBeGreaterThan(10);
        const counts = sim.sets.map((set) => set.starts.length);
        expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(3);
        expect(worstPassedOver(order, sim.sets.map((set) => set.id))).toBeLessThanOrEqual(slots === 1 ? 1 : 2);
      }
    }
  }, 120_000);
});

describe("the older rules are still there, and one scale set is served the same under every rule", () => {
  test("one scale set of a kind: the same starts and the same capacity under all four", () => {
    const base = {
      hosts: [{ hostId: "h1", order: 0, free: 2, busy: 1 }],
      sets: [{ id: "a", accountId: 1, order: 0, serving: true, assigned: 2, live: 1, owedSince: 3, lastStartedAt: null, offeredSince: null, reported: 2, lastOfferedAt: null }],
      accounts: [{ id: 1, max: null, live: 1 }],
      now: 1_000_000,
      dwellMs: TURN,
      contendedSince: null,
    };
    const plans = (["one_at_a_time", "all", "turns", "all_then_turns"] as OfferRule[]).map((offer) => planScaleSets({ ...base, offer }));
    for (const plan of plans) {
      expect(plan.starts).toEqual(plans[0]!.starts);
      expect(plan.capacity).toEqual(plans[0]!.capacity);
    }
    expect(plans[0]!.capacity.a).toBe(3);
  });
});
