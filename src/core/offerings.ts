/**
 * What a host offers, joined with what the operator wants of it and with what this release
 * can launch (008 FR-012 to FR-026). Reads only; the control step and the snapshot share it.
 */
import type { Database } from "bun:sqlite";
import { allocate, DEFAULT_SLOTS, effectiveCapacity, type OfferingDemand } from "../../shared/capacity";
import { evaluateMacos, macosHold, macosHoldText } from "../../shared/macos";
import { engineHoldText } from "../../shared/reasons";
import { hasEngineSuffix, hasOwnGates, isEngineKind, isReservedLabel, kindOf, knownOffering, LINUX_ARM64, normalizeArch, type KnownOffering, type OfferingArch } from "../../shared/offerings";
import { holdNoteText, holdOf, validatesEach, type OfferingHold } from "../../shared/separation";
import { evaluateEngineKind, evaluateNative, type Facts, type Verdict } from "../../shared/verification";
import { getCapacity, type Capacity } from "../db/capacity";
import { listActiveHosts, type Host } from "../db/hosts";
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

/**
 * A Mac that says a test of its own is due and guests are in its way (`test_pending`, `guests_present`): no test
 * guest is ever started beside a guest that holds a runner, so the Mac needs them gone before it can test. The
 * offering then has room for none for now — the runners without a job are withdrawn the usual way (their
 * registration first), the busy ones finish, none is started — and what the operator asked for is left as it is.
 */
export const makesRoomForTest = (state: OfferingState): boolean =>
  kindOf(state.key) === "guest" && state.reported.measured?.hold === "test_pending" && state.reported.measured.hold_detail === "guests_present";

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
 * architecture that offering was measured to have; an engine runner (013) on what its method measured of a
 * machine of the job's own, every gate of which must have been measured true.
 */
export const judge = (offering: string, facts: Facts): Verdict =>
  kindOf(offering) === "guest" ? evaluateMacos(facts) : isEngineKind(offering) ? evaluateEngineKind(archOfOffering(offering), facts) : evaluateNative(archOfOffering(offering), facts);

/**
 * Why an engine offering of this host may serve no job now, or null (013 FR-018): what the host last measured
 * for it — a hold it names, or a gate that was not measured true — and, the server's own, that the label its
 * runners would carry for this host is another host's. Null for a container offering, which has no such gates.
 */
export function engineHold(db: Database, host: Pick<Host, "id" | "deploymentLabel">, state: Pick<OfferingState, "key" | "reported">): OfferingHold | null {
  if (!hasOwnGates(state.key)) return null;
  const guest = kindOf(state.key) === "guest";
  // A host paired before these labels were reserved may still carry one. Its ordinary container runners are
  // registered with it, so a job that asks for an engine runner by that label could be given a plain container.
  // While any host does, no engine runner is started anywhere: the label must mean one thing in the whole fleet.
  for (const other of listActiveHosts(db)) {
    // (A macOS guest carries its host's labels as a container does: only a label with a meaning of its own collides with it.)
    const label = [other.deploymentLabel, ...other.extraLabels].find((carried) => isReservedLabel(carried) || (!guest && hasEngineSuffix(carried)));
    if (label !== undefined) return { code: "label_collision", detail: `${other.name} carries ${label}` };
  }
  if (guest) return macosHold(state.reported.measured);
  // "Not applicable" is the neighbour's finding only on a host that runs one sandbox at a time: said beside a
  // maximum above one, or beside one the host never reported, nothing was measured of a neighbour that may be there.
  if (state.reported.measured["sep.peer"] === "not_applicable" && (state.reported.offeringMax ?? Infinity) > 1) {
    return { code: "separation_not_measured", detail: "sep.peer = not_applicable beside a maximum above 1" };
  }
  return holdOf(state.reported.measured, archOfOffering(state.key));
}

/**
 * Whether the host's worker tests every sandbox of this kind before it is given a runner, and makes its full
 * check when something changes rather than by the clock (`validates = each`; a worker after 0.14.1). Such a kind
 * is not asked for a check every five minutes, held or passing: the worker sends one by itself when it has made
 * one. Said by the host with the kind, or with the check that is being recorded — whichever is at hand. A host
 * that does not say it is asked as it always was, and holds itself on a test older than fifteen minutes.
 */
export const checksItself = (state: Pick<OfferingState, "reported"> | null, measured?: Record<string, string>): boolean =>
  validatesEach(measured) || validatesEach(state?.reported.measured);

/**
 * The name of the note the host sent beside the hold that `engineHold` found — only where that hold IS the host's
 * own word (its code, with that note's sentence), never beside a hold the server found itself. One note changes
 * the hold's own sentence: the test passed and only its clean-up did not (`rules_left_after_test`).
 */
export function engineHoldNote(state: Pick<OfferingState, "key" | "reported">, hold: OfferingHold | null): string | null {
  const { hold: code, hold_detail: note } = state.reported.measured;
  if (hold === null || kindOf(state.key) === "guest" || note === undefined) return null;
  return code === hold.code && hold.detail !== null && hold.detail === holdNoteText(note) ? note : null;
}

/** A hold in words, as suits the kind it holds: what it is, and the command that puts it right. */
export const holdTextOf = (offering: string, code: string, note: string | null = null): { sentence: string; fix: string } =>
  kindOf(offering) === "guest" ? macosHoldText(code) : engineHoldText(code, note);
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
