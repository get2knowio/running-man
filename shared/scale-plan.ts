/**
 * For which scale set a runner is started, on which host, and what each scale set reports to GitHub as its
 * capacity (specs/011-scale-sets, data-model.md "planScaleSets", research R23.3). Pure: the caller does all I/O.
 *
 * GitHub assigns jobs to a scale set; nothing is taken. So the two things decided here are:
 *   - starts: as many runners as GitHub counts as assigned less those the scale set already has, never more,
 *     one per account per round, the account longest owed first, on the host with the most free slots;
 *   - capacity: the slots the scale set's own runners hold, plus the free slots it is offered — and nothing else.
 *     Never below its live runners, and never above them by more than what is free right now: a job GitHub is
 *     allowed to assign is a job a runner can be started for at once. Jobs GitHub has already assigned beyond
 *     that add nothing to the number. (What is sent to GitHub is this number less the set's runners on hosts
 *     that can start nothing now: `capacityToSend` in src/core/scale-set-session.ts, issue #298.)
 *
 * How free slots are offered when several scale sets could use them is the `offer` rule. With one scale set of a
 * kind every rule gives the same answer. The rule in use is `one_at_a_time` (the owner's decision 3, 2026-12-30):
 * a free slot is never promised to two organizations at once.
 *   - While there are at least as many free slots as scale sets that could use one, each has one on offer all the
 *     time (and the slots beyond that are shared out, each to one set).
 *   - When there are fewer, the free slots go round in turns of `dwellMs`: whoever was served longest ago is next.
 *   - A scale set that already has a job assigned and no runner is started for first, before anything is offered.
 *   - An offer is moved in two steps: the set that loses it reports the lower number first, and only when that
 *     number has been sent (`reported`) is the other's raised. So the sum over sets of what GitHub was last told
 *     beyond each set's own runners never exceeds the free slots by this function's doing.
 * `all`, `turns` and `all_then_turns` are the three rules weighed before that decision; they are kept as tested
 * alternatives and are not the default.
 */

export interface PlanHost {
  hostId: string;
  /** Stable: breaks ties, and nothing else. */
  order: number;
  /** Slots of the kind that could hold a new runner now. */
  free: number;
  busy: number;
}

export type NotServing = "no_host" | "paused" | "held";

export interface PlanSet {
  id: string;
  accountId: number;
  order: number;
  /** Listening, not held, account not paused, its target beside or instead of registration, a host of the kind in contact. */
  serving: boolean;
  /** Why not, when it is not: said back as the reason a job waits. */
  notServing?: NotServing | null;
  /** GitHub's last count of jobs assigned to the set: waiting for a runner, or running. */
  assigned: number;
  /** Its runner rows that have not ended. */
  live: number;
  /** Since when it has been owed a runner; null when it is owed none. */
  owedSince: number | null;
  lastStartedAt: number | null;
  /** Under "turns" and "one_at_a_time": since when it holds the offer of a free slot. */
  offeredSince: number | null;
  /** "one_at_a_time": the capacity GitHub was last sent for it and may still act on. null: none stands. */
  reported?: number | null;
  /** "one_at_a_time": when its last turn at a free slot began. */
  lastOfferedAt?: number | null;
  /** "one_at_a_time" with `yieldInTurn`: how many free slots the last plan offered it. Jobs given beyond that came by themselves. */
  offered?: number;
  /** "one_at_a_time": a job of it is known to wait at GitHub (taken back since its last turn): one turn ahead of the others. */
  knownWaiting?: boolean;
}

export interface PlanAccount {
  id: number;
  /** The most live runners the account may have; null: no maximum. */
  max: number | null;
  /** Its live runners, whichever way they were started. */
  live: number;
}

export type OfferRule = "one_at_a_time" | "all" | "turns" | "all_then_turns";

/**
 * What a serving scale set is to the free slots now. `on_offer`: GitHub has been (or is being) told of a free slot
 * for it. `waiting_turn`: a slot is free and is another's for now. `owed`: a job is assigned to it and has no runner.
 * `no_free_slot`: nothing is free. `account_max`: its account is at its maximum.
 */
export type OfferState = "on_offer" | "waiting_turn" | "owed" | "no_free_slot" | "account_max";

export interface PlanInput {
  hosts: PlanHost[];
  sets: PlanSet[];
  accounts: PlanAccount[];
  now: number;
  offer: OfferRule;
  /** Under "turns": how long one scale set holds an offer nobody uses. */
  dwellMs: number;
  /** When the pool was last full, a set was owed with no slot, or a runner was started while it was contended. */
  contendedSince: number | null;
  /**
   * "one_at_a_time" only, off unless true. A slot a set's own job has just ended on is given to that set again by
   * GitHub at once (its capacity never goes below its runners), so a set with a queue keeps its slots while others
   * wait. With this on, such a job gives way once to each set that has not been served since this set's last start:
   * it stays assigned without a runner meanwhile, which can cost it one of its assignments.
   */
  yieldInTurn?: boolean;
}

export interface Start {
  setId: string;
  hostId: string;
}

export type WaitingBecause = "no_free_slot" | "account_max" | NotServing;

export interface Plan {
  /** In the order they are to be made. */
  starts: Start[];
  /** Per set: what to report with its next poll. */
  capacity: Record<string, number>;
  /** Per set: how many free slots it is offered. */
  offeredTo: Record<string, number>;
  /** Per set: since when it holds an offer, to be given back in the next call; null when it holds none. */
  offeredSince: Record<string, number | null>;
  /** Carried into the next call. */
  contendedSince: number | null;
  /** Per set that is owed a runner it did not get: why. */
  waitingBecause: Record<string, WaitingBecause | null>;
  /** Per set: when its last turn at a free slot began, to be given back in the next call. */
  lastOfferedAt: Record<string, number | null>;
  /** Per set: what it is to the free slots now; null for one that is not serving. */
  offerState: Record<string, OfferState | null>;
  /** Per set: how many other accounts' serving sets share the slots of the kind with it. */
  sharedWith: Record<string, number>;
  /** Sets whose assigned job gave way to another set's turn in this plan (`yieldInTurn`). */
  yielded: string[];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Earliest first; never (null) before any time. */
const earliest = (a: number | null, b: number | null) => (a ?? -Infinity) - (b ?? -Infinity);
/** Earliest first; none (null) after any time. */
const oldest = (a: number | null, b: number | null) => (a ?? Infinity) - (b ?? Infinity);

export function planScaleSets(input: PlanInput): Plan {
  const hosts = [...input.hosts].map((host) => ({ ...host, free: Math.max(0, Math.floor(host.free)) })).sort((a, b) => a.order - b.order || byText(a.hostId, b.hostId));
  const sets = [...input.sets].sort((a, b) => a.order - b.order || byText(a.id, b.id));
  const accountLive = new Map(input.accounts.map((account) => [account.id, account.live]));
  const accountMax = new Map(input.accounts.map((account) => [account.id, account.max]));
  const roomOf = (accountId: number) => {
    const max = accountMax.get(accountId) ?? null;
    return max === null ? Infinity : max - (accountLive.get(accountId) ?? 0);
  };

  const live = new Map(sets.map((set) => [set.id, set.live]));
  const owed = (set: PlanSet) => (set.serving ? Math.max(0, set.assigned - live.get(set.id)!) : 0);
  const freeInAll = () => hosts.reduce((sum, host) => sum + host.free, 0);

  const strict = input.offer === "one_at_a_time";
  // What GitHub may still act on beyond a set's own runners: the slots it has been told are free for that set.
  const exposure = (set: PlanSet) => (strict ? Math.max(0, (set.reported ?? 0) - live.get(set.id)!) : 0);
  const lastStart = new Map(sets.map((set) => [set.id, set.lastStartedAt]));
  /** When a set was last served: its last turn at a free slot, or its last start. */
  const servedAt = (set: PlanSet) => Math.max(set.lastOfferedAt ?? -Infinity, lastStart.get(set.id) ?? -Infinity);
  const yielded = new Set<string>();
  /** Sets a slot is kept for in this plan, ahead of a job that came to its set by itself (`yieldInTurn`). */
  const reserved: PlanSet[] = [];
  let kept = 0;
  /** How many more of a set's assigned jobs were given against a slot it was offered. */
  const offerLeft = new Map(sets.map((set) => [set.id, set.offered ?? (set.offeredSince !== null ? 1 : 0)]));

  // ── Starts ──────────────────────────────────────────────────────────────────
  const starts: Start[] = [];
  const startedFor = new Set<string>();
  for (;;) {
    if (freeInAll() === 0) break;
    const waiting = sets.filter((set) => owed(set) > 0 && roomOf(set.accountId) > 0 && !yielded.has(set.id));
    if (waiting.length === 0) break;
    // One set per account in a round: the account's set that has been owed longest.
    const perAccount = new Map<number, PlanSet>();
    // With giving way on, a job given against an offer is started before one that came to its set by itself:
    // the slot that was offered is that job's, and is never the one given away.
    const offeredFirst = (set: PlanSet) => Number(!(strict && input.yieldInTurn === true && offerLeft.get(set.id)! > 0));
    const first = (a: PlanSet, b: PlanSet) =>
      offeredFirst(a) - offeredFirst(b) ||
      oldest(startedFor.has(a.id) ? null : a.owedSince, startedFor.has(b.id) ? null : b.owedSince) || earliest(a.lastStartedAt, b.lastStartedAt) || a.order - b.order || byText(a.id, b.id);
    for (const set of [...waiting].sort(first)) if (!perAccount.has(set.accountId)) perAccount.set(set.accountId, set);
    let made = 0;
    for (const set of [...perAccount.values()].sort(first)) {
      if (strict) {
        // Backed: GitHub's number for this set still covers one more runner, so the slot the job was given on is
        // this set's. Not backed (the number was lowered under the job: a slot went away, the set was held, or it
        // gave way): it starts only on a slot that GitHub has been told is free for nobody.
        const backed = (set.reported ?? 0) > live.get(set.id)!;
        const open = sets.reduce((sum, other) => sum + (other.id === set.id ? 0 : exposure(other)), 0);
        // A slot another set has just given way for is this set's to start on.
        const mine = reserved.includes(set);
        const blocked = !backed && freeInAll() - open - (kept - Number(mine)) < 1;
        if (mine && !blocked) {
          reserved.splice(reserved.indexOf(set), 1);
          kept--;
        } else if (input.yieldInTurn && offerLeft.get(set.id)! <= 0 && lastStart.get(set.id) != null) {
          // No slot was offered to it: the job came on the slot its last job ended on.
          if (blocked) {
            // It goes on giving way for as long as the turn it gave way to lasts, and no longer; and a slot that
            // was just kept for another set's turn is not this set's either.
            if (freeInAll() - open >= 1 || sets.some((other) => other.id !== set.id && exposure(other) > 0 && owed(other) === 0 && other.offeredSince !== null && input.now - other.offeredSince < input.dwellMs)) yielded.add(set.id);
            continue;
          }
          // A set that has not been served since this one's last start has the slot first, once: one that waits
          // its turn, or one whose assigned job has no slot of its own.
          const claimant = sets
            .filter(
              (other) =>
                other.accountId !== set.accountId &&
                other.serving &&
                roomOf(other.accountId) > 0 &&
                !reserved.includes(other) &&
                !yielded.has(other.id) &&
                (owed(other) === 0 ? exposure(other) === 0 : (other.reported ?? 0) <= live.get(other.id)!) &&
                servedAt(other) < lastStart.get(set.id)!
            )
            .sort((x, y) => servedAt(x) - servedAt(y) || x.order - y.order || byText(x.id, y.id))[0];
          if (claimant) {
            reserved.push(claimant);
            kept++;
            yielded.add(set.id);
            continue;
          }
        }
        if (blocked) continue;
      }
      const host = [...hosts].filter((candidate) => candidate.free > 0).sort((a, b) => b.free - a.free || a.busy - b.busy || a.order - b.order || byText(a.hostId, b.hostId))[0];
      if (!host) break;
      host.free--;
      host.busy++;
      live.set(set.id, live.get(set.id)! + 1);
      accountLive.set(set.accountId, (accountLive.get(set.accountId) ?? 0) + 1);
      starts.push({ setId: set.id, hostId: host.hostId });
      startedFor.add(set.id);
      lastStart.set(set.id, input.now);
      offerLeft.set(set.id, offerLeft.get(set.id)! - 1);
      made++;
    }
    if (made === 0) break;
  }

  // ── Why a set that is still owed waits ───────────────────────────────────────
  const waitingBecause: Record<string, WaitingBecause | null> = {};
  for (const set of sets) {
    const short = Math.max(0, set.assigned - live.get(set.id)!);
    waitingBecause[set.id] = short === 0 ? null : !set.serving ? (set.notServing ?? "held") : roomOf(set.accountId) <= 0 ? "account_max" : "no_free_slot";
  }

  // ── Offers, over what is still free ──────────────────────────────────────────
  const free = freeInAll();
  const serving = sets.filter((set) => set.serving);
  const owedWithNone = serving.some((set) => owed(set) > 0);
  // A set that is owed and has no slot is offered nothing more; an account at its maximum is offered nothing.
  const eligible = serving.filter((set) => owed(set) === 0 && roomOf(set.accountId) > 0);

  let contendedSince = input.contendedSince;
  if (serving.length > 0 && (free === 0 || owedWithNone)) contendedSince = input.now;
  else if (contendedSince !== null && starts.length > 0) contendedSince = input.now;
  // Back to "all" after one whole round of turns in which nobody used a slot.
  else if (contendedSince !== null && input.now - contendedSince >= input.dwellMs * Math.max(1, eligible.length)) contendedSince = null;

  const inTurns = input.offer === "turns" || (input.offer === "all_then_turns" && contendedSince !== null);
  const offeredTo: Record<string, number> = Object.fromEntries(sets.map((set) => [set.id, 0]));
  const offeredSince: Record<string, number | null> = Object.fromEntries(sets.map((set) => [set.id, null]));
  const lastOfferedAt: Record<string, number | null> = Object.fromEntries(sets.map((set) => [set.id, set.lastOfferedAt ?? null]));
  if (strict) {
    contendedSince = null;
    // Slots that are for a start that could not be made yet stay out of every offer.
    const keptFor = (set: PlanSet) => (set.serving && !yielded.has(set.id) && roomOf(set.accountId) > 0 ? owed(set) : 0);
    const forOffers = Math.max(0, free - sets.reduce((sum, set) => sum + keptFor(set), 0));
    const roomFor = (set: PlanSet) => {
      const max = accountMax.get(set.accountId) ?? null;
      return max === null ? Infinity : Math.max(0, max - (accountLive.get(set.accountId) ?? 0));
    };
    // Enough for everybody: each keeps a slot on offer all the time. Fewer: turns of `dwellMs`.
    const enough = forOffers >= eligible.length;
    const holds = (set: PlanSet) => set.offeredSince !== null && !startedFor.has(set.id) && (enough || input.now - set.offeredSince < input.dwellMs);
    const order = [...eligible].sort(
      (a, b) =>
        Number(reserved.includes(b)) - Number(reserved.includes(a)) ||
        Number(holds(b)) - Number(holds(a)) ||
        (holds(a) && holds(b) ? a.offeredSince! - b.offeredSince! : 0) ||
        Number(b.knownWaiting === true) - Number(a.knownWaiting === true) ||
        servedAt(a) - servedAt(b) ||
        a.order - b.order ||
        byText(a.id, b.id)
    );
    const desired = new Map(order.map((set) => [set.id, 0]));
    const givenToAccount = new Map<number, number>();
    let left = forOffers;
    for (let lap = 0; left > 0; lap++) {
      let given = 0;
      for (const set of order) {
        if (left === 0) break;
        if ((givenToAccount.get(set.accountId) ?? 0) >= roomFor(set)) continue;
        desired.set(set.id, desired.get(set.id)! + 1);
        givenToAccount.set(set.accountId, (givenToAccount.get(set.accountId) ?? 0) + 1);
        left--;
        given++;
      }
      if (given === 0) break;
    }
    // Two steps. What a set already has on offer it keeps or loses at once; more is given only from what no set
    // is still told is free for it and no assigned job is waiting to be started on.
    let spare = free - sets.reduce((sum, set) => sum + Math.max(exposure(set), keptFor(set)), 0);
    for (const set of order) {
      const want = desired.get(set.id)!;
      let granted = Math.min(want, exposure(set));
      const more = Math.min(want - granted, Math.max(0, spare));
      granted += more;
      spare -= more;
      offeredTo[set.id] = granted;
      if (granted > 0) {
        offeredSince[set.id] = holds(set) ? set.offeredSince : input.now;
        lastOfferedAt[set.id] = offeredSince[set.id] ?? null;
      }
    }
  } else if (free > 0 && eligible.length > 0) {
    if (!inTurns) {
      for (const set of eligible) offeredTo[set.id] = free;
    } else {
      const holds = (set: PlanSet) => set.offeredSince !== null && input.now - set.offeredSince < input.dwellMs && !startedFor.has(set.id);
      const hadTurn = (set: PlanSet) => set.offeredSince !== null && !holds(set);
      // Whoever holds an offer keeps it; then those whose turn is furthest back; those whose turn just ended, last.
      const order = [...eligible].sort(
        (a, b) =>
          Number(holds(b)) - Number(holds(a)) ||
          (holds(a) && holds(b) ? a.offeredSince! - b.offeredSince! : 0) ||
          Number(hadTurn(a)) - Number(hadTurn(b)) ||
          earliest(a.lastStartedAt, b.lastStartedAt) ||
          a.order - b.order ||
          byText(a.id, b.id)
      );
      for (let slot = 0; slot < free; slot++) {
        const set = order[slot % order.length]!;
        offeredTo[set.id] = offeredTo[set.id]! + 1;
        if (offeredSince[set.id] === null) offeredSince[set.id] = holds(set) ? set.offeredSince : input.now;
      }
    }
  }

  // ── Capacity ─────────────────────────────────────────────────────────────────
  const capacity: Record<string, number> = {};
  for (const set of sets) {
    const mine = live.get(set.id)!;
    if (!set.serving) {
      capacity[set.id] = mine;
      continue;
    }
    // Room under the account's maximum: what it may hold in all, less what its other sets hold.
    const max = accountMax.get(set.accountId) ?? null;
    const room = max === null ? Infinity : max - ((accountLive.get(set.accountId) ?? 0) - mine);
    // The hard rule: its own runners and the free slots offered to it. Not `assigned`: a job that was given and has
    // no slot must not keep a slot open for itself at GitHub, or it would be assigned again the moment it is taken
    // back, with still no runner, and use up its three assignments (reported 2026-12-30) waiting for a slot.
    capacity[set.id] = Math.max(mine, Math.min(mine + offeredTo[set.id]!, room));
  }

  const offerState: Record<string, OfferState | null> = {};
  const sharedWith: Record<string, number> = {};
  for (const set of sets) {
    sharedWith[set.id] = new Set(serving.filter((other) => other.accountId !== set.accountId).map((other) => other.accountId)).size;
    offerState[set.id] = !set.serving ? null : owed(set) > 0 ? "owed" : roomOf(set.accountId) <= 0 ? "account_max" : offeredTo[set.id]! > 0 ? "on_offer" : free > 0 ? "waiting_turn" : "no_free_slot";
  }

  return { starts, capacity, offeredTo, offeredSince, contendedSince, waitingBecause, lastOfferedAt, offerState, sharedWith, yielded: [...yielded] };
}
