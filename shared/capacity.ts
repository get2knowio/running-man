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
  /** null when the Mac has reported none. */
  localMax: number | null;
  hostInContact: boolean;
  /** null when the Mac has reported nothing about its engine, which holds nothing. */
  engineOk: boolean | null;
  accessOk: boolean | null;
  nextLaunchAt: number | null;
  now: number;
  /** The launch gate: true until the Mac has reconciled and passed its checks. */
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
