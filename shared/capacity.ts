/**
 * What should exist: the one capacity decision (specs/003-mac-capacity-control,
 * research R1, R4, R5). Pure; the caller does all I/O.
 */
import type { RunnerState } from "./snapshot";

export const MIN_SLOTS = 1;
export const MAX_SLOTS = 8;
/** What a Mac that has reported no local maximum is taken to allow. */
export const DEFAULT_SLOTS = 1;

export const BACKOFF_FIRST_MS = 10_000;
export const BACKOFF_MAX_MS = 5 * 60 * 1000;

export const isSlotCount = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= MIN_SLOTS && (value as number) <= MAX_SLOTS;

export const effectiveCapacity = (enabled: boolean, target: number, localMax: number | null) =>
  enabled ? Math.min(target, localMax ?? DEFAULT_SLOTS) : 0;

/** How long to wait after this many launch failures in a row. */
export const nextLaunchDelay = (failures: number) =>
  failures <= 0 ? 0 : Math.min(BACKOFF_FIRST_MS * 2 ** Math.min(failures - 1, 20), BACKOFF_MAX_MS);

const isEnded = (state: RunnerState) => state === "finished" || state === "failed";

/** A slot is released by confirmation, not by a state name. */
export const occupiesSlot = (runner: { state: RunnerState; containerRemoved: boolean | null }) =>
  !isEnded(runner.state) || runner.containerRemoved !== true;

export interface PlanRunner {
  id: string;
  state: RunnerState;
  containerRemoved: boolean | null;
  createdAt: number;
  /** Already on its way out: being retired or stopped, or its container has exited. */
  leaving: boolean;
  /** Launched under a name the repository no longer has. */
  renamed: boolean;
}

export interface PlanInput {
  enabled: boolean;
  /** A drain was asked for. A pool that was never started retires nothing. */
  drainRequested: boolean;
  target: number;
  /** null when the host has reported none. */
  localMax: number | null;
  hostInContact: boolean;
  /** null when the host has reported nothing about its engine, which holds nothing. */
  engineOk: boolean | null;
  accessOk: boolean | null;
  nextLaunchAt: number | null;
  now: number;
  /** The launch gate: true until the host has reconciled and passed its checks. */
  gateClosed?: boolean;
  /** A failure retrying cannot fix is waiting for a person or a change. */
  held?: boolean;
  /** A hold was just cleared: one launch at a time until one succeeds. */
  retryOnce?: boolean;
  /** Every runner of the host that occupies a slot. */
  runners: PlanRunner[];
}

export type HoldCode = "host_offline" | "reconciling" | "needs_action" | "engine_unavailable" | "access_unavailable" | "backoff";

export interface Plan {
  launch: number;
  retire: string[];
  lowerTargetTo: number | null;
  /** Why nothing may be launched although the pool is enabled. */
  hold: HoldCode | null;
}

/** Runners that have not yet become available go first. `busy` is never retired. */
const RETIRE_RANK: Partial<Record<RunnerState, number>> = { requested: 0, verifying: 1, starting: 2, waiting: 3 };

export function holdReason(
  input: Pick<PlanInput, "hostInContact" | "engineOk" | "accessOk" | "nextLaunchAt" | "now" | "gateClosed" | "held">
): HoldCode | null {
  if (!input.hostInContact) return "host_offline";
  if (input.held) return "needs_action";
  if (input.gateClosed) return "reconciling";
  if (input.engineOk === false) return "engine_unavailable";
  if (input.accessOk !== true) return "access_unavailable";
  if (input.nextLaunchAt !== null && input.now < input.nextLaunchAt) return "backoff";
  return null;
}

export function planCapacity(input: PlanInput): Plan {
  const localMax = input.localMax ?? DEFAULT_SLOTS;
  const lowerTargetTo = input.target > localMax ? localMax : null;
  const effective = effectiveCapacity(input.enabled, input.target, input.localMax);

  let retire: string[] = [];
  // GitHub has said that the repository may no longer be served, which is not the same as not knowing.
  const untrusted = input.accessOk === false;
  if (input.enabled || input.drainRequested || untrusted) {
    // Containers of ended runners are not counted here: they must not cost a working runner.
    const staying = input.runners.filter((runner) => !isEnded(runner.state) && !runner.leaving);
    const outdated = staying.filter((runner) => runner.renamed && RETIRE_RANK[runner.state] !== undefined);
    const excess = staying.length - outdated.length - (untrusted ? 0 : effective);
    retire = outdated.map((runner) => runner.id);
    if (excess > 0) {
      // Runners come oldest first; reversed, a tie in creation time still goes to the newer.
      retire.push(
        ...staying
          .reverse()
          .filter((runner) => RETIRE_RANK[runner.state] !== undefined && !outdated.includes(runner))
          .sort((a, b) => RETIRE_RANK[a.state]! - RETIRE_RANK[b.state]! || b.createdAt - a.createdAt)
          .slice(0, excess)
          .map((runner) => runner.id)
      );
    }
  }

  const hold = input.enabled ? holdReason(input) : null;
  const occupied = input.runners.filter(occupiesSlot).length;
  let launch = input.enabled && hold === null ? Math.max(0, effective - occupied) : 0;
  if (input.retryOnce) {
    const starting = input.runners.some((r) => !r.leaving && ["requested", "verifying", "starting"].includes(r.state));
    launch = starting ? 0 : Math.min(launch, 1);
  }
  return { launch, retire, lowerTargetTo, hold };
}

// ── Host allocation across offerings (008 data-model.md "Host allocation") ────────────────

/** One offering of a host, as far as the allocation needs it. */
export interface OfferingDemand {
  offering: string;
  enabled: boolean;
  target: number;
  /** The host no longer reports it. */
  withdrawn: boolean;
  /** This release can verify and launch it. */
  known: boolean;
  /** The offering's own maximum, as the host reported it; null when it has none. */
  offeringMax: number | null;
  /** When the desired state last changed. */
  updatedAt: number;
  /** How many slots its runners hold now, wanted or not: those of a draining offering are there until they finish. */
  occupied?: number;
}

/** How many runners the operator wants of one offering. Nothing is ever wanted of one that is withdrawn or not known. */
export const wanted = (o: OfferingDemand): number =>
  o.enabled && !o.withdrawn && o.known ? Math.min(o.target, o.offeringMax ?? MAX_SLOTS) : 0;

export type LimitCause = "host-limit" | "offering-limit";

export interface Lowering {
  offering: string;
  from: number;
  to: number;
  limit: number;
  cause: LimitCause;
}

/**
 * The targets a fallen maximum lowers (FR-024), never below 1 and never raising any.
 * First each target on its own, to its offering's maximum and to the host's. Then, while
 * the offerings together still want more than the host allows, the offering whose desired
 * state changed latest gives way first. With one offering this is 003's rule exactly.
 */
export function loweredTargets(hostMax: number, offerings: OfferingDemand[]): Lowering[] {
  const lowered: Lowering[] = [];
  const targets = new Map(offerings.map((o) => [o.offering, o.target]));
  const lower = (o: OfferingDemand, to: number, limit: number, cause: LimitCause) => {
    const from = targets.get(o.offering)!;
    const next = Math.max(MIN_SLOTS, to);
    if (next >= from) return;
    targets.set(o.offering, next);
    lowered.push({ offering: o.offering, from, to: next, limit, cause });
  };
  for (const o of offerings) {
    if (o.offeringMax !== null && o.offeringMax < hostMax) lower(o, o.offeringMax, o.offeringMax, "offering-limit");
    lower(o, hostMax, hostMax, "host-limit");
  }
  const want = (o: OfferingDemand) => wanted({ ...o, target: targets.get(o.offering)! });
  let excess = offerings.reduce((sum, o) => sum + want(o), 0) - hostMax;
  const latestFirst = [...offerings].sort((a, b) => b.updatedAt - a.updatedAt || b.offering.localeCompare(a.offering));
  for (const o of latestFirst) {
    if (excess <= 0) break;
    const before = want(o);
    if (before <= MIN_SLOTS) continue;
    lower(o, before - excess, hostMax, "host-limit");
    excess -= before - want(o);
  }
  // One change per offering is recorded: from where it stood to where it ends.
  const merged = new Map<string, Lowering>();
  for (const entry of lowered) {
    const first = merged.get(entry.offering);
    merged.set(entry.offering, first ? { ...entry, from: first.from } : entry);
  }
  return [...merged.values()];
}

/**
 * What each offering may hold at most: `localMax` for its own plan. The host's maximum is
 * shared out in the order the desired states were set, so that an offering never takes a slot
 * another was already given; an offering's own maximum caps it further. Their sum never
 * exceeds `hostMax` (FR-021, FR-025). With one offering it is the host's maximum.
 */
export function allocate(hostMax: number, offerings: OfferingDemand[]): Map<string, number> {
  const shares = new Map<string, number>();
  let remaining = Math.max(0, hostMax);
  const earliestFirst = [...offerings].sort((a, b) => a.updatedAt - b.updatedAt || a.offering.localeCompare(b.offering));
  // Slots held by runners nobody wants any more — those of an offering that is draining, or was lowered — are
  // still held: the machine has them until they finish. Another offering is given no slot one of them is in.
  const beyond = (o: OfferingDemand) => Math.max(0, (o.occupied ?? 0) - wanted(o));
  const heldBeyond = offerings.reduce((sum, o) => sum + beyond(o), 0);
  for (const o of earliestFirst) {
    const own = Math.min(remaining, o.offeringMax ?? MAX_SLOTS);
    // Its own runners beyond what is wanted do not count against itself, so that one offering alone has the
    // whole maximum as it always had; and it is never given less than it already holds of what is wanted.
    const free = Math.max(0, own - (heldBeyond - beyond(o)));
    const cap = Math.max(free, Math.min(own, wanted(o), o.occupied ?? 0));
    shares.set(o.offering, cap);
    remaining -= Math.min(wanted(o), own);
  }
  return shares;
}

/**
 * How many of an offering's wanted runners are not started for now because runners of the host's other
 * offerings, no longer wanted, still hold slots; and how many slots those are. Null when none is.
 */
export function heldBack(hostMax: number, offerings: OfferingDemand[], offering: string): { runners: number; slots: number } | null {
  const mine = offerings.find((o) => o.offering === offering);
  if (!mine) return null;
  const now = allocate(hostMax, offerings).get(offering) ?? 0;
  const freed = allocate(hostMax, offerings.map((o) => (o.offering === offering ? o : { ...o, occupied: 0 }))).get(offering) ?? 0;
  const runners = Math.min(wanted(mine), freed) - Math.min(wanted(mine), now);
  const slots = offerings.filter((o) => o.offering !== offering).reduce((sum, o) => sum + Math.max(0, (o.occupied ?? 0) - wanted(o)), 0);
  return runners > 0 ? { runners, slots } : null;
}
