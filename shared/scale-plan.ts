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
 *     that add nothing to the number.
 *
 * How free slots are offered when several scale sets could use them is the `offer` rule. With one scale set of a
 * kind the three rules give the same answer.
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
  /** Under "turns": since when it holds the offer of a free slot. */
  offeredSince: number | null;
}

export interface PlanAccount {
  id: number;
  /** The most live runners the account may have; null: no maximum. */
  max: number | null;
  /** Its live runners, whichever way they were started. */
  live: number;
}

export type OfferRule = "all" | "turns" | "all_then_turns";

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

  // ── Starts ──────────────────────────────────────────────────────────────────
  const starts: Start[] = [];
  const startedFor = new Set<string>();
  for (;;) {
    if (freeInAll() === 0) break;
    const waiting = sets.filter((set) => owed(set) > 0 && roomOf(set.accountId) > 0);
    if (waiting.length === 0) break;
    // One set per account in a round: the account's set that has been owed longest.
    const perAccount = new Map<number, PlanSet>();
    const first = (a: PlanSet, b: PlanSet) =>
      oldest(startedFor.has(a.id) ? null : a.owedSince, startedFor.has(b.id) ? null : b.owedSince) || earliest(a.lastStartedAt, b.lastStartedAt) || a.order - b.order || byText(a.id, b.id);
    for (const set of [...waiting].sort(first)) if (!perAccount.has(set.accountId)) perAccount.set(set.accountId, set);
    let made = 0;
    for (const set of [...perAccount.values()].sort(first)) {
      const host = [...hosts].filter((candidate) => candidate.free > 0).sort((a, b) => b.free - a.free || a.busy - b.busy || a.order - b.order || byText(a.hostId, b.hostId))[0];
      if (!host) break;
      host.free--;
      host.busy++;
      live.set(set.id, live.get(set.id)! + 1);
      accountLive.set(set.accountId, (accountLive.get(set.accountId) ?? 0) + 1);
      starts.push({ setId: set.id, hostId: host.hostId });
      startedFor.add(set.id);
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
  if (free > 0 && eligible.length > 0) {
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
    // no slot must not keep a place open for itself at GitHub, or it would be assigned again the moment it is taken
    // back, with still no runner, and use up its three assignments (reported 2026-12-30) waiting for a slot.
    capacity[set.id] = Math.max(mine, Math.min(mine + offeredTo[set.id]!, room));
  }

  return { starts, capacity, offeredTo, offeredSince, contendedSince, waitingBecause };
}
