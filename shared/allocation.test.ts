import { describe, expect, test } from "bun:test";
import { allocate, askedInAll, HYSTERESIS_MS, MAX_MOVES, type AllocationInput, type AllocationTarget, type Move } from "./allocation";

let serial = 0;
const runners = (n: number, pending = false, createdAt = 0) =>
  Array.from({ length: n }, () => ({ runnerId: `r${++serial}`, pending, createdAt: createdAt + serial }));

const target = (id: string, order: number, over: Partial<AllocationTarget> & { idle?: number } = {}): AllocationTarget => ({
  id,
  order,
  serving: true,
  frozen: false,
  min: 1,
  max: null,
  busy: 0,
  standing: runners(over.idle ?? 0),
  waiting: 0,
  oldestWaitingAt: null,
  ...over,
});

const input = (capacity: number, targets: AllocationTarget[], over: Partial<AllocationInput> = {}): AllocationInput => {
  const occupied = targets.reduce((sum, t) => sum + t.busy + t.standing.length, 0) + (over.leaving ?? 0);
  return { capacity, free: Math.max(0, capacity - occupied), leaving: 0, targets, recentMoves: [], now: 1_000_000, ...over };
};

const count = (list: string[]) => Object.fromEntries([...new Set(list)].sort().map((id) => [id, list.filter((entry) => entry === id).length]));

describe("one target is 0.6.1", () => {
  for (let capacity = 0; capacity <= 8; capacity++) {
    test(`capacity ${capacity}: every launch is for it and nothing is withdrawn`, () => {
      const result = allocate(input(capacity, [target("a", 1)]));
      expect(result.add).toEqual(Array(capacity).fill("a"));
      expect(result.withdraw).toEqual([]);
    });
  }

  test("a full pool is left alone", () => {
    const result = allocate(input(3, [target("a", 1, { idle: 2, busy: 1 })]));
    expect(result).toMatchObject({ add: [], withdraw: [] });
  });
});

describe("the standing minimum", () => {
  test("two targets and nothing waiting: one each first, and the pool is full", () => {
    const result = allocate(input(3, [target("a", 1), target("b", 2)]));
    expect(count(result.add)).toEqual({ a: 2, b: 1 });
    expect(result.add.slice(0, 2).sort()).toEqual(["a", "b"]);
  });

  test("three targets on two slots: the first two in order", () => {
    expect(allocate(input(2, [target("a", 1), target("b", 2), target("c", 3)])).add).toEqual(["a", "b"]);
  });

  test("a minimum of two is kept before any spare", () => {
    const result = allocate(input(4, [target("a", 1, { min: 0 }), target("b", 2, { min: 2 })]));
    expect(count(result.add)).toEqual({ a: 2, b: 2 });
    expect(result.add.slice(0, 2)).toEqual(["b", "b"]);
    expect(result.want.get("b")).toBeGreaterThanOrEqual(2);
  });

  test("a waiting job never takes another target's minimum", () => {
    const a = target("a", 1, { idle: 1 });
    const b = target("b", 2, { idle: 1, busy: 1, waiting: 5, oldestWaitingAt: 1 });
    const result = allocate(input(3, [a, b]));
    expect(result.withdraw).toEqual([]);
  });

  test("when the pool cannot hold every minimum, the slot is where the job waits", () => {
    const a = target("a", 1, { idle: 1 });
    const b = target("b", 2, { waiting: 1, oldestWaitingAt: 5 });
    const result = allocate(input(1, [a, b]));
    expect(result.withdraw).toEqual([{ runnerId: a.standing[0]!.runnerId, from: "a", to: "b", why: "moved" }]);
    expect(result.add).toEqual([]);
  });

  test("and it stays where it is when both wait", () => {
    const a = target("a", 1, { idle: 1, waiting: 1, oldestWaitingAt: 9 });
    const b = target("b", 2, { waiting: 1, oldestWaitingAt: 5 });
    // b's job is older, but a's runner is about to take a's job: one slot, one move at most, and never both ways.
    const result = allocate(input(1, [a, b]));
    expect(result.withdraw.length).toBeLessThanOrEqual(1);
  });
});

describe("capacity follows waiting jobs", () => {
  test("free slots go to the target with jobs waiting before any spare", () => {
    const a = target("a", 1, { idle: 1 });
    const b = target("b", 2, { idle: 1, waiting: 3, oldestWaitingAt: 1 });
    expect(allocate(input(4, [a, b])).add).toEqual(["b", "b"]);
  });

  test("with no free slot, idle runners above the other's minimum give way, two a step", () => {
    const a = target("a", 1, { idle: 4 });
    const b = target("b", 2, { busy: 1, waiting: 3, oldestWaitingAt: 1 });
    const result = allocate(input(5, [a, b]));
    expect(result.add).toEqual([]);
    expect(result.withdraw.map((entry) => [entry.from, entry.to, entry.why])).toEqual(Array(MAX_MOVES).fill(["a", "b", "moved"]));
  });

  test("slots already on their way out count: one need, one withdrawal", () => {
    const a = target("a", 1, { idle: 2 });
    const b = target("b", 2, { busy: 1, waiting: 1, oldestWaitingAt: 1 });
    expect(allocate(input(4, [a, b], { leaving: 1 })).withdraw).toEqual([]);
  });

  test("the newest runner that is not yet online gives way first", () => {
    const a = target("a", 1, { standing: [{ runnerId: "old", pending: false, createdAt: 1 }, { runnerId: "new", pending: false, createdAt: 5 }, { runnerId: "starting", pending: true, createdAt: 3 }] });
    const b = target("b", 2, { busy: 1, waiting: 1, oldestWaitingAt: 1 });
    expect(allocate(input(4, [a, b])).withdraw.map((entry) => entry.runnerId)).toEqual(["starting"]);
  });

  test("under contention slots are given in turn, the oldest waiting job first", () => {
    const a = target("a", 1, { busy: 1, waiting: 4, oldestWaitingAt: 50 });
    const b = target("b", 2, { busy: 1, waiting: 4, oldestWaitingAt: 10 });
    const c = target("c", 3, { busy: 1, waiting: 4, oldestWaitingAt: 30 });
    expect(allocate(input(8, [a, b, c])).add).toEqual(["b", "c", "a", "b", "c"]);
  });

  test("one free slot goes to the target whose job has waited longest", () => {
    const a = target("a", 1, { idle: 1, waiting: 2, oldestWaitingAt: 50 });
    const b = target("b", 2, { idle: 1, waiting: 2, oldestWaitingAt: 10 });
    expect(allocate(input(3, [a, b])).add).toEqual(["b"]);
  });

  test("a job no offering here can serve is not in the input, so it moves nothing", () => {
    const a = target("a", 1, { idle: 2 });
    const b = target("b", 2, { idle: 1 });
    expect(allocate(input(3, [a, b]))).toMatchObject({ add: [], withdraw: [] });
  });
});

describe("anti-thrash", () => {
  const a = () => target("a", 1, { idle: 1, waiting: 2, oldestWaitingAt: 1 });
  const b = () => target("b", 2, { idle: 3 });

  test("a slot moved from a to b is not moved back within the window", () => {
    const recent: Move[] = [{ from: "a", to: "b", at: 1_000_000 - HYSTERESIS_MS + 1 }];
    expect(allocate(input(4, [a(), b()], { recentMoves: recent })).withdraw).toEqual([]);
  });

  test("and is once the window has passed", () => {
    const recent: Move[] = [{ from: "a", to: "b", at: 1_000_000 - HYSTERESIS_MS }];
    expect(allocate(input(4, [a(), b()], { recentMoves: recent })).withdraw).toHaveLength(1);
  });

  test("a move the same way again is not held back", () => {
    const recent: Move[] = [{ from: "b", to: "a", at: 1_000_000 - 5 }];
    expect(allocate(input(4, [a(), b()], { recentMoves: recent })).withdraw).toHaveLength(1);
  });

  test("a free slot is still given during the window", () => {
    const recent: Move[] = [{ from: "a", to: "b", at: 1_000_000 - 5 }];
    expect(allocate(input(5, [a(), b()], { recentMoves: recent })).add).toEqual(["a"]);
  });

  test("spare runners are never rebalanced for evenness", () => {
    expect(allocate(input(5, [target("a", 1, { idle: 4 }), target("b", 2, { idle: 1 })]))).toMatchObject({ add: [], withdraw: [] });
  });
});

describe("maximum, and targets that are not serving", () => {
  test("a maximum caps busy and standing together", () => {
    const result = allocate(input(6, [target("a", 1, { max: 2, busy: 1, waiting: 5, oldestWaitingAt: 1 }), target("b", 2)]));
    expect(count(result.add)).toEqual({ a: 1, b: 4 });
  });

  test("a lowered maximum withdraws idle runners only", () => {
    const a = target("a", 1, { max: 1, busy: 1, idle: 2 });
    const result = allocate(input(3, [a]));
    expect(result.withdraw.map((entry) => entry.why)).toEqual(["over_maximum", "over_maximum"]);
  });

  test("a target that is not serving gives up every standing runner, uncapped, and gets nothing", () => {
    const a = target("a", 1, { serving: false, idle: 4, busy: 1, waiting: 3, oldestWaitingAt: 1 });
    const b = target("b", 2, { idle: 1 });
    const result = allocate(input(6, [a, b]));
    expect(result.withdraw.map((entry) => [entry.from, entry.why])).toEqual(Array(4).fill(["a", "not_serving"]));
    expect(result.add).toEqual([]);
    expect(result.want.has("a")).toBe(false);
  });

  test("a target that cannot be reached is left alone, and its runners still count", () => {
    const a = target("a", 1, { frozen: true, idle: 2 });
    const b = target("b", 2);
    const result = allocate(input(3, [a, b]));
    expect(result).toMatchObject({ add: ["b"], withdraw: [] });
  });

  test("no target: nothing", () => {
    expect(allocate(input(4, []))).toMatchObject({ add: [], withdraw: [] });
  });
});

// ── Properties ────────────────────────────────────────────────────────────────────────────────

/** A small deterministic generator, so a failure can be found again. */
function random(seed: number) {
  let state = seed >>> 0;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

interface World {
  capacity: number;
  targets: AllocationTarget[];
  leaving: number;
  moves: Move[];
  now: number;
}

function world(seed: number): World {
  const next = random(seed);
  const capacity = next(9);
  let room = capacity;
  const targets: AllocationTarget[] = [];
  const many = 1 + next(5);
  for (let index = 0; index < many; index++) {
    const busy = next(Math.min(room, 3) + 1);
    room -= busy;
    const idle = next(Math.min(room, 4) + 1);
    room -= idle;
    const min = next(4) === 0 ? next(4) : 1;
    const max = next(4) === 0 ? Math.max(1, min, next(5)) : null;
    const waiting = next(3) === 0 ? next(6) : 0;
    targets.push({
      id: `t${index}`,
      order: index,
      serving: next(8) !== 0,
      frozen: next(12) === 0,
      min,
      max,
      busy,
      standing: Array.from({ length: idle }, (_, n) => ({ runnerId: `t${index}-${n}`, pending: next(3) === 0, createdAt: next(100) })),
      waiting,
      oldestWaitingAt: waiting ? next(1000) : null,
    });
  }
  const leaving = next(Math.min(room, 2) + 1);
  return { capacity, targets, leaving, moves: [], now: 10_000_000 };
}

const occupied = (w: World) => w.targets.reduce((sum, t) => sum + t.busy + t.standing.length, 0) + w.leaving;
const inputOf = (w: World): AllocationInput => ({
  capacity: w.capacity,
  free: Math.max(0, w.capacity - occupied(w)),
  leaving: w.leaving,
  targets: w.targets,
  recentMoves: w.moves,
  now: w.now,
});

/** Applies one decision as the pool would: launches come up, withdrawn runners leave and their slots free a step later. */
function step(w: World, serialOf: { n: number }) {
  const result = allocate(inputOf(w));
  const freed = w.leaving;
  w.leaving = 0;
  for (const id of result.add) {
    w.targets.find((t) => t.id === id)!.standing.push({ runnerId: `new-${++serialOf.n}`, pending: false, createdAt: w.now });
  }
  for (const entry of result.withdraw) {
    const from = w.targets.find((t) => t.id === entry.from)!;
    from.standing = from.standing.filter((runner) => runner.runnerId !== entry.runnerId);
    w.leaving++;
    if (entry.to) w.moves.push({ from: entry.from, to: entry.to, at: w.now });
  }
  w.now += 5_000;
  return { result, freed };
}

describe("properties over random pools", () => {
  const SEEDS = 4000;

  test("never more than is free, never a busy runner, minimum and maximum hold", () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const w = world(seed);
      const before = inputOf(w);
      const result = allocate(before);
      const label = `seed ${seed}`;
      // Capacity: what is added fits in what is free.
      expect(result.add.length, label).toBeLessThanOrEqual(before.free);
      const standing = new Map(w.targets.flatMap((t) => t.standing.map((runner) => [runner.runnerId, t] as const)));
      const withdrawn = new Map<string, number>();
      for (const entry of result.withdraw) {
        // Only what is standing is ever withdrawn: a busy runner has no id in the input at all.
        const owner = standing.get(entry.runnerId);
        expect(owner?.id, label).toBe(entry.from);
        expect(owner!.frozen, label).toBe(false);
        withdrawn.set(entry.from, (withdrawn.get(entry.from) ?? 0) + 1);
      }
      expect(new Set(result.withdraw.map((entry) => entry.runnerId)).size, label).toBe(result.withdraw.length);
      expect(result.withdraw.filter((entry) => entry.why === "moved").length, label).toBeLessThanOrEqual(MAX_MOVES);
      const added = count(result.add);
      for (const t of w.targets) {
        const after = t.busy + t.standing.length - (withdrawn.get(t.id) ?? 0) + (added[t.id] ?? 0);
        if (!t.serving || t.frozen) expect(added[t.id], label).toBeUndefined();
        if (t.frozen) expect(withdrawn.get(t.id), label).toBeUndefined();
        // Maximum: nothing is added beyond it.
        if (t.max !== null && added[t.id]) expect(after, label).toBeLessThanOrEqual(t.max);
        // Never added to and taken from at once.
        if (added[t.id]) expect(withdrawn.get(t.id), label).toBeUndefined();
        // A move never takes a target below what it should hold.
        const moved = result.withdraw.filter((entry) => entry.from === t.id && entry.why === "moved").length;
        if (moved) expect(t.standing.length - (withdrawn.get(t.id) ?? 0), label).toBeGreaterThanOrEqual(result.want.get(t.id)!);
      }
      // What should be held never exceeds the pool.
      const fixed = w.targets.reduce((sum, t) => sum + t.busy + (t.frozen ? t.standing.length : 0), 0);
      expect([...result.want.values()].reduce((sum, n) => sum + n, 0), label).toBeLessThanOrEqual(Math.max(0, w.capacity - fixed));
    }
  });

  test("where the pool can hold every minimum, no move takes a target below its minimum", () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const w = world(seed);
      const serving = w.targets.filter((t) => t.serving && !t.frozen);
      const fixed = w.targets.reduce((sum, t) => sum + t.busy + (t.frozen ? t.standing.length : 0), 0);
      const floors = serving.reduce((sum, t) => sum + Math.min(t.min, t.max === null ? Infinity : Math.max(0, t.max - t.busy)), 0);
      if (floors > w.capacity - fixed) continue;
      const result = allocate(inputOf(w));
      for (const t of serving) {
        const moved = result.withdraw.filter((entry) => entry.from === t.id && entry.why === "moved").length;
        if (moved) expect(t.standing.length - moved, `seed ${seed}`).toBeGreaterThanOrEqual(Math.min(t.min, t.standing.length));
        if (moved) expect(t.standing.length - moved, `seed ${seed}`).toBeGreaterThanOrEqual(t.min);
      }
    }
  });

  test("it settles: with nothing changing, it stops adding and withdrawing, and never exceeds the capacity on the way", () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const w = world(seed);
      const serialOf = { n: 0 };
      let quiet = 0;
      const start = occupied(w);
      for (let round = 0; round < 60 && quiet < 3; round++) {
        const { result } = step(w, serialOf);
        // Never above the capacity, unless it began above it (a capacity that was just lowered).
        expect(occupied(w), `seed ${seed} round ${round}`).toBeLessThanOrEqual(Math.max(w.capacity, start));
        quiet = result.add.length + result.withdraw.length === 0 ? quiet + 1 : 0;
      }
      expect(quiet, `seed ${seed} did not settle`).toBe(3);
    }
  });

  test("no thrash: a slot is never moved one way and back within the window, and no runner it added is withdrawn while nothing changes", () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const w = world(seed);
      const serialOf = { n: 0 };
      for (let round = 0; round < 40; round++) {
        const { result } = step(w, serialOf);
        for (const entry of result.withdraw) {
          if (entry.why === "moved") expect(entry.runnerId.startsWith("new-"), `seed ${seed}: withdrew a runner it had just added`).toBe(false);
        }
      }
      for (const move of w.moves) {
        const back = w.moves.find((other) => other.from === move.to && other.to === move.from && other.at >= move.at && other.at - move.at < HYSTERESIS_MS);
        expect(back, `seed ${seed}`).toBeUndefined();
      }
    }
  });

  test("demand that changes: the pool follows it without ever exceeding the capacity or touching a busy runner", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const next = random(seed * 7919);
      const w = world(seed);
      const serialOf = { n: 0 };
      const start = occupied(w);
      for (let round = 0; round < 80; round++) {
        // Jobs arrive, idle runners take them, busy runners finish.
        for (const t of w.targets) {
          if (next(5) === 0) {
            t.waiting = next(5);
            t.oldestWaitingAt = t.waiting ? w.now - next(600_000) : null;
          }
          if (t.waiting && t.standing.some((runner) => !runner.pending) && next(2) === 0) {
            const taken = t.standing.findIndex((runner) => !runner.pending);
            t.standing.splice(taken, 1);
            t.busy++;
            t.waiting--;
            if (!t.waiting) t.oldestWaitingAt = null;
          }
          if (t.busy && next(4) === 0) t.busy--;
        }
        const busyBefore = w.targets.map((t) => t.busy);
        step(w, serialOf);
        expect(w.targets.map((t) => t.busy), `seed ${seed}`).toEqual(busyBefore);
        expect(occupied(w), `seed ${seed} round ${round}`).toBeLessThanOrEqual(Math.max(w.capacity, start));
      }
    }
  });
});

describe("how many runners the targets ask for in all (issue #323)", () => {
  const asked = (capacity: number, targets: AllocationTarget[]) => askedInAll(capacity, targets.map((t) => ({ ...t, standing: t.standing.length })));

  test("a maximum of 1 on two slots asks for one; no maximum asks for all there is", () => {
    expect(asked(2, [target("a", 1, { max: 1, idle: 1 })])).toBe(1);
    expect(asked(2, [target("a", 1, { max: 1 }), target("b", 2, { max: 1 })])).toBe(2);
    expect(asked(4, [target("a", 1, { max: 1 }), target("b", 2, { max: 2 })])).toBe(3);
    expect(asked(2, [target("a", 1, { max: 1 }), target("b", 2)])).toBe(2);
    expect(asked(2, [target("a", 1, { max: 0 })])).toBe(0);
    expect(asked(2, [])).toBe(0);
  });

  test("a target that is not served asks for nothing but its running jobs; one that cannot be reached keeps what it holds", () => {
    expect(asked(4, [target("a", 1, { max: 2, serving: false, idle: 1, busy: 1 }), target("b", 2, { max: 1 })])).toBe(2);
    expect(asked(4, [target("a", 1, { max: 3, frozen: true, idle: 1, busy: 1 }), target("b", 2, { max: 1 })])).toBe(3);
    // More jobs running than a maximum that was lowered since: they are what it holds.
    expect(asked(4, [target("a", 1, { max: 1, busy: 2 })])).toBe(2);
  });

  test("it is what the allocation itself settles at: busy, what is kept, and what each is to hold", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 400; round++) {
      const capacity = 1 + random(6);
      const targets: AllocationTarget[] = [];
      let room = capacity;
      for (let i = 0; i < 1 + random(4); i++) {
        const max = random(3) === 0 ? null : random(4);
        const busy = Math.min(room, max === null ? random(2) : random(max + 1));
        room -= busy;
        const idle = Math.min(room, max === null ? random(3) : random(Math.max(1, max - busy + 1)));
        room -= idle;
        const state = random(6);
        targets.push(target(`t${i}`, i, { max, busy, idle, min: random(3), waiting: random(3), oldestWaitingAt: 1, serving: state !== 0, frozen: state === 1 }));
      }
      const settled = allocate(input(capacity, targets));
      const kept = targets.reduce((sum, t) => sum + t.busy + (t.frozen ? t.standing.length : 0), 0);
      const want = [...settled.want.values()].reduce((sum, n) => sum + n, 0);
      expect([round, asked(capacity, targets)]).toEqual([round, Math.min(capacity, kept + want)]);
    }
  });
});
