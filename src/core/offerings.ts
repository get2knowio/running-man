/**
 * What a host offers, joined with what the operator wants of it and with what this release
 * can launch (008 FR-012 to FR-026). Reads only; the control step and the snapshot share it.
 */
import type { Database } from "bun:sqlite";
import { allocate, DEFAULT_SLOTS, effectiveCapacity, type OfferingDemand } from "../../shared/capacity";
import { evaluateMacos, macosHold, macosHoldText, type OfferingHold } from "../../shared/macos";
import { knownOffering, LINUX_ARM64, methodOf, normalizeArch, TART_METHOD, type KnownOffering, type OfferingArch } from "../../shared/offerings";
import { evaluateNative, type Facts, type Verdict } from "../../shared/verification";
import { getCapacity, type Capacity } from "../db/capacity";
import type { Host } from "../db/hosts";
import { listOfferings, type HostOffering } from "../db/offerings";
import { countSlotRunners } from "../db/runners";

export interface OfferingState {
  key: string;
  reported: HostOffering;
  /** null: this release cannot verify or launch it, so nothing is ever started for it. */
  known: KnownOffering | null;
  capacity: Capacity;
  /** How many slots its runners hold now. */
  occupied: number;
}

/** Every offering the host has or had, in the order first reported, each with its desired state. */
export function offeringStates(db: Database, hostId: string): OfferingState[] {
  const reported = listOfferings(db, hostId);
  // One offering has the whole of the host's maximum, whatever it holds: nothing is read for it.
  const held = reported.length > 1 ? countSlotRunners(db, hostId) : new Map<string, number>();
  return reported.map((entry) => ({
    key: entry.offering,
    reported: entry,
    known: knownOffering(entry.offering),
    capacity: getCapacity(db, hostId, entry.offering),
    occupied: held.get(entry.offering) ?? 0,
  }));
}

export function offeringState(db: Database, hostId: string, offering: string): OfferingState | null {
  return offeringStates(db, hostId).find((state) => state.key === offering) ?? null;
}

export const isLaunchable = (state: OfferingState): boolean => state.known !== null && state.reported.withdrawnAt === null;

/** What a host that has reported no maximum is taken to allow. */
export const hostMaximum = (host: Pick<Host, "maxRunners">): number => host.maxRunners ?? DEFAULT_SLOTS;

export const toDemand = (state: OfferingState): OfferingDemand => ({
  offering: state.key,
  enabled: state.capacity.enabled,
  target: state.capacity.target,
  withdrawn: state.reported.withdrawnAt !== null,
  known: state.known !== null,
  offeringMax: state.reported.offeringMax,
  updatedAt: state.capacity.updatedAt,
  occupied: state.occupied,
});

/** The most each offering of the host may hold now: its share of the host's maximum. */
export const sharesOf = (host: Pick<Host, "maxRunners">, states: OfferingState[]): Map<string, number> =>
  allocate(hostMaximum(host), states.map(toDemand));

/**
 * The offering a measurement that names none is about: the first the host still reports that
 * this release can launch. A worker older than 0.6.0 names none, and has exactly Linux ARM64
 * in a container.
 */
export function primaryOffering(db: Database, hostId: string): string {
  const states = offeringStates(db, hostId);
  return (states.find(isLaunchable) ?? states.find((state) => state.known !== null))?.key ?? LINUX_ARM64;
}

/** The architecture a host's own checks are judged for: that of the offering, which is the machine's own. */
export function archOfOffering(offering: string): OfferingArch {
  return normalizeArch(knownOffering(offering)?.arch ?? offering.split("/")[1]) ?? "arm64";
}

/** The architecture the host's engine and machine are judged for when no offering is named. */
export const hostArch = (db: Database, host: Pick<Host, "id">): OfferingArch => archOfOffering(primaryOffering(db, host.id));

/**
 * The verdict on what a host measured for one offering, at a check and at a claim. One function so that a
 * further launch method brings its own judgement here and nowhere else. A container is judged native for the
 * architecture that offering was measured to have; a macOS guest (005) on what was measured of the Mac and
 * inside the guest itself, every gate of which must have been measured true.
 */
export const judge = (offering: string, facts: Facts): Verdict =>
  methodOf(offering) === TART_METHOD ? evaluateMacos(facts) : evaluateNative(archOfOffering(offering), facts);

/**
 * Why an offering of this host may serve no job now although the host reports it, or null: what the host last
 * measured for it — a hold it names, or a gate that was not measured true. Null for a container offering, which
 * has no such gates. The one place a kind brings its own reading of what the host reported.
 */
export function offeringHold(state: Pick<OfferingState, "key" | "reported">): OfferingHold | null {
  return methodOf(state.key) === TART_METHOD ? macosHold(state.reported.measured) : null;
}

/** A hold in words: what it is, and the command that puts it right. */
export function holdText(offering: string, code: string): { sentence: string; fix: string } {
  return methodOf(offering) === TART_METHOD ? macosHoldText(code) : { sentence: `The host holds this kind of runner (${code.slice(0, 60)}).`, fix: "On the host: `running-man-worker check` says why." };
}
/** How many runners one offering is asked to keep, given its share of the host's maximum. */
export const effectiveOf = (state: OfferingState, share: number): number =>
  isLaunchable(state) ? effectiveCapacity(state.capacity.enabled, state.capacity.target, share) : 0;

/**
 * How many runners a host is asked to keep, over all its offerings: its slots. Not a count of the runners it has —
 * a slot whose runner is being replaced is still a slot — and it falls when the host is drained or its targets lowered.
 */
export function hostWanted(db: Database, host: Host): number {
  const states = offeringStates(db, host.id);
  const shares = sharesOf(host, states);
  return states.reduce((sum, state) => sum + effectiveOf(state, shares.get(state.key) ?? 0), 0);
}
