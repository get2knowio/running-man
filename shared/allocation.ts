/**
 * For which target each slot of one host offering is registered (specs/010-several-repositories,
 * research R3). A host offering's capacity is one pool. `planCapacity` says how many runners the
 * offering may hold and when one may be launched; this says for whom, and which idle runners give
 * way. Pure: the caller does all I/O.
 *
 * The rule, by demand with a small standing minimum:
 *   1. every serving target keeps its minimum of standing (idle or not yet online) runners,
 *      wherever the pool can hold them — targets with a job waiting first;
 *   2. what is left follows waiting jobs, one slot per target per round, oldest waiting job first;
 *   3. what is still left keeps the pool full: runners stay where they are, free slots are spread.
 * A slot moves only by withdrawing a standing runner of one target and registering one for
 * another. A busy runner is never in the result.
 */

/** Idle runners a target keeps on each host offering unless the operator says otherwise. */
export const DEFAULT_MIN = 1;
export const MIN_LIMIT = 8;
/** The most slots moved between targets on one host offering in one step. */
export const MAX_MOVES = 2;
/** A slot moved from one target to another is not moved back between the same two within this time. */
export const HYSTERESIS_MS = 120_000;

export interface StandingRunner {
  runnerId: string;
  /** Not yet online: asked for, being verified or starting. */
  pending: boolean;
  createdAt: number;
}

export interface AllocationTarget {
  id: string;
  /** Stable: breaks ties, and nothing else. */
  order: number;
  /** May be registered for now. One that is not has its standing runners withdrawn. */
  serving: boolean;
  /** Cannot be reached: nothing is added, nothing withdrawn, and what it holds stays counted. */
  frozen: boolean;
  min: number;
  max: number | null;
  busy: number;
  /** Its runners here that could still be withdrawn: idle or not yet online, and not already leaving. */
  standing: StandingRunner[];
  /** Jobs waiting that this offering's labels can serve, not covered by a standing runner elsewhere. */
  waiting: number;
  /** When the oldest of them was queued. */
  oldestWaitingAt: number | null;
}

export interface Move {
  from: string;
  to: string;
  at: number;
}

export interface AllocationInput {
  /** What the offering may hold in all. */
  capacity: number;
  /** Launches allowed now: never more than the slots that are free. */
  free: number;
  /** Slots on their way out: withdrawn, or ended and not yet confirmed removed. */
  leaving: number;
  targets: AllocationTarget[];
  recentMoves: Move[];
  now: number;
  maxMoves?: number;
  hysteresisMs?: number;
}

export type WithdrawReason = "not_serving" | "over_maximum" | "moved";

export interface Withdrawal {
  runnerId: string;
  from: string;
  /** The target the slot is meant for; null when it is not a move. */
  to: string | null;
  why: WithdrawReason;
}

export interface Allocation {
  /** One target id per registration to make now. */
  add: string[];
  withdraw: Withdrawal[];
  /** The standing runners each serving target should hold here. */
  want: Map<string, number>;
}

/** Not yet online first, then the newest: what costs least to give up. */
const cheapestFirst = (a: StandingRunner, b: StandingRunner) =>
  Number(b.pending) - Number(a.pending) || b.createdAt - a.createdAt || (a.runnerId < b.runnerId ? 1 : -1);

export function allocate(input: AllocationInput): Allocation {
  const maxMoves = input.maxMoves ?? MAX_MOVES;
  const hysteresisMs = input.hysteresisMs ?? HYSTERESIS_MS;
  const all = [...input.targets].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  const serving = all.filter((t) => t.serving && !t.frozen);
  /** Oldest waiting job first, then the stable order. */
  const waitingFirst = [...serving].sort(
    (a, b) =>
      Number(b.waiting > 0) - Number(a.waiting > 0) ||
      (a.waiting > 0 && b.waiting > 0 ? (a.oldestWaitingAt ?? 0) - (b.oldestWaitingAt ?? 0) : 0) ||
      a.order - b.order ||
      (a.id < b.id ? -1 : 1)
  );

  const room = (t: AllocationTarget) => (t.max === null ? Infinity : Math.max(0, t.max - t.busy));
  const floor = (t: AllocationTarget) => Math.min(Math.max(0, t.min), room(t));
  /** What minimum and demand together call for. */
  const need = (t: AllocationTarget) => Math.min(Math.max(t.min, t.waiting), room(t));

  // What can be standing for serving targets once everything in transit has settled.
  const fixed = all.reduce((sum, t) => sum + t.busy + (t.frozen ? t.standing.length : 0), 0);
  let remaining = Math.max(0, input.capacity - fixed);
  const want = new Map<string, number>(serving.map((t) => [t.id, 0]));
  const give = (t: AllocationTarget) => {
    want.set(t.id, want.get(t.id)! + 1);
    remaining--;
  };

  // 1. Minimums, a round per level.
  const levels = Math.max(0, ...serving.map(floor));
  for (let level = 1; level <= levels && remaining > 0; level++) {
    for (const t of waitingFirst) if (remaining > 0 && want.get(t.id)! === level - 1 && floor(t) >= level) give(t);
  }
  /** What each must hold by minimum and demand: only this ever moves a slot. */
  const must = new Map<string, number>();
  // 2. Waiting jobs, one per target per round.
  for (let changed = true; changed && remaining > 0; ) {
    changed = false;
    for (const t of waitingFirst) {
      if (remaining > 0 && t.waiting > 0 && want.get(t.id)! < need(t)) {
        give(t);
        changed = true;
      }
    }
  }
  for (const t of serving) must.set(t.id, want.get(t.id)!);
  // 3. Spare: what a target already holds stays, in turn; then free slots to whoever holds least.
  for (let changed = true; changed && remaining > 0; ) {
    changed = false;
    const holders = serving
      .filter((t) => t.standing.length > want.get(t.id)! && want.get(t.id)! < room(t))
      .sort((a, b) => want.get(a.id)! - want.get(b.id)! || a.order - b.order);
    if (holders[0]) {
      give(holders[0]);
      changed = true;
    }
  }
  while (remaining > 0) {
    const next = serving.filter((t) => want.get(t.id)! < room(t)).sort((a, b) => want.get(a.id)! - want.get(b.id)! || a.order - b.order)[0];
    if (!next) break;
    give(next);
  }

  const withdraw: Withdrawal[] = [];
  const have = new Map<string, number>(serving.map((t) => [t.id, t.standing.length]));

  // A target that may not be served gives up everything that is not running a job.
  for (const t of all) {
    if (t.serving || t.frozen) continue;
    for (const runner of [...t.standing].sort(cheapestFirst)) withdraw.push({ runnerId: runner.runnerId, from: t.id, to: null, why: "not_serving" });
  }
  // A maximum that was lowered.
  const left = new Map<string, StandingRunner[]>(serving.map((t) => [t.id, [...t.standing].sort(cheapestFirst)]));
  for (const t of serving) {
    const over = t.max === null ? 0 : Math.min(t.standing.length, t.busy + t.standing.length - t.max);
    for (let i = 0; i < over; i++) {
      const runner = left.get(t.id)!.shift()!;
      withdraw.push({ runnerId: runner.runnerId, from: t.id, to: null, why: "over_maximum" });
      have.set(t.id, have.get(t.id)! - 1);
    }
  }
  const inTransit = input.leaving + withdraw.length;

  /** The serving target that should get the next slot, or null: minimum, then demand, then spare. */
  const given = new Map<string, number>();
  const passed = new Set<string>();
  const neediest = (onlyMust: boolean): AllocationTarget | null => {
    const open = waitingFirst.filter((t) => !passed.has(t.id));
    const belowFloor = open.filter((t) => have.get(t.id)! < Math.min(floor(t), want.get(t.id)!));
    if (belowFloor.length) return belowFloor.sort((a, b) => have.get(a.id)! - have.get(b.id)!)[0]!;
    const belowMust = open.filter((t) => have.get(t.id)! < must.get(t.id)!);
    if (belowMust.length) return belowMust.sort((a, b) => (given.get(a.id) ?? 0) - (given.get(b.id) ?? 0))[0]!;
    if (onlyMust) return null;
    const belowWant = serving.filter((t) => have.get(t.id)! < want.get(t.id)!);
    return belowWant.sort((a, b) => have.get(a.id)! - have.get(b.id)! || a.order - b.order)[0] ?? null;
  };
  const grant = (t: AllocationTarget) => {
    have.set(t.id, have.get(t.id)! + 1);
    given.set(t.id, (given.get(t.id) ?? 0) + 1);
  };

  const add: string[] = [];
  for (let i = 0; i < Math.max(0, input.free); i++) {
    const t = neediest(false);
    if (!t) break;
    add.push(t.id);
    grant(t);
  }

  // Moves: only for a minimum or a waiting job that nothing free or in transit will cover.
  const blocked = (from: string, to: string) =>
    input.recentMoves.some((move) => move.from === to && move.to === from && input.now - move.at < hysteresisMs);
  let covered = inTransit;
  for (let moves = 0; moves < maxMoves; ) {
    const receiver = neediest(true);
    if (!receiver) break;
    if (covered > 0) {
      // A slot already on its way out will be this target's.
      covered--;
      grant(receiver);
      continue;
    }
    const surplus = (t: AllocationTarget) => have.get(t.id)! - want.get(t.id)!;
    const donor = serving
      .filter((t) => t.id !== receiver.id && surplus(t) > 0 && left.get(t.id)!.length > 0 && !blocked(t.id, receiver.id))
      .sort((a, b) => surplus(b) - surplus(a) || b.order - a.order)[0];
    if (!donor) {
      // Nobody can give to this one now.
      passed.add(receiver.id);
      continue;
    }
    const runner = left.get(donor.id)!.shift()!;
    withdraw.push({ runnerId: runner.runnerId, from: donor.id, to: receiver.id, why: "moved" });
    have.set(donor.id, have.get(donor.id)! - 1);
    grant(receiver);
    moves++;
  }

  return { add, withdraw, want };
}

/**
 * How many runners the targets ask of one host offering in all, once everything has settled: what `allocate`
 * would hold there — busy and standing together — and so the number a pool's "ready" is to be compared with.
 * A pool that may hold more than this is not starting anything for the rest: every target is at its maximum,
 * and the slots beyond are free (for a scale set's job, where there is one).
 *
 * By the same rule as `allocate`: a target that is served and can be reached asks for as many as its maximum
 * allows (no maximum: as many as there are), and never fewer than are running its jobs now; one that cannot be
 * reached keeps what it holds; one that may not be served keeps only its running jobs. Never more than
 * `capacity`. (A test holds the two to each other.)
 */
export function askedInAll(capacity: number, targets: ReadonlyArray<Pick<AllocationTarget, "serving" | "frozen" | "max" | "busy"> & { standing: number }>): number {
  let asked = 0;
  for (const target of targets) {
    if (target.frozen) asked += target.busy + target.standing;
    else if (!target.serving) asked += target.busy;
    else asked += target.max === null ? Infinity : Math.max(target.max, target.busy);
  }
  return Math.max(0, Math.min(capacity, asked));
}
