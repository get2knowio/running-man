/**
 * Runner scale sets (011, slice B1): what one is here, its name, its state, and the operator's actions on it —
 * create, remove, create again, and how its target is served. The session is `scale-set-session.ts`; who gets
 * a runner is `scale-set-plan.ts`.
 *
 * EXPERIMENTAL, and not validated live by this project: everything here was built against a stand-in for
 * GitHub's Actions service. See docs/scale-sets.md for what was reported from live runs and what was not measured.
 *
 * A scale set is found by its target and by the id GitHub gave it when Running Man created it. Its name is the
 * same in every organization, so a name alone never identifies one, and a scale set of our name that we did not
 * create is never adopted, changed or deleted.
 */
import { parseOffering, isKnown, kindOf } from "../../shared/offerings";
import { listActiveHosts } from "../db/hosts";
import { listOfferings } from "../db/offerings";
import {
  anyScaleSet,
  appendScaleSetEvent,
  getScaleSet,
  insertScaleSet,
  jobCounts,
  listScaleSets,
  liveRunners,
  SCALE_SET_CEILING,
  scaleSetsOfTarget,
  updateScaleSet,
  type ScaleSet,
} from "../db/scale-sets";
import { appendTargetEvent, getTarget, instanceId, setTargetMode, type Target, type TargetMode } from "../db/targets";
import type { ScaleSetPlace, ScaleSetPort, ScaleSetRefusal, ScaleSetResult } from "../github/scale-sets";
import { AppError, type Core } from "./context";
import { targetStatus } from "./targets";

/** What every scale set's name begins with, after the installation's optional prefix. */
export const SCALE_SET_BASE = "running-man";
/**
 * What a way of running adds to a scale set's name, on which operating systems. A fixed table, agreed with the
 * owner on 2026-12-30 (`running-man-linux-arm64`, `running-man-macos-arm64`, `running-man-linux-arm64-sbx`): a
 * name cannot be changed once workflows use it, so none is ever made up from what a host reports. A way of running
 * that is not in the table has no name, and no scale set is created for it until a row is added here.
 */
const METHOD_SUFFIX: ReadonlyArray<{ method: string; os: readonly string[]; suffix: string }> = [
  // A Linux container of the host's engine: the plain name.
  { method: "docker-container", os: ["linux"], suffix: "" },
  // A Tart virtual machine is the only way macOS jobs run, so macOS needs no suffix. On any other system it has no name.
  // The kind is written as it was built (005): `macos/arm64/tart-vm`.
  { method: "tart-vm", os: ["macos"], suffix: "" },
  // A Docker sandbox (`sbx`), by the name its method was built with (013): `linux/arm64/sbx-sandbox`.
  { method: "sbx-sandbox", os: ["linux"], suffix: "-sbx" },
  // A Proxmox virtual machine.
  { method: "proxmox-vm", os: ["linux"], suffix: "-vm" },
];

/**
 * The name of the scale set of a kind: the one word a workflow writes after `runs-on`. It follows from the kind
 * and nothing else — not the account, the host, the runner group or anything random — so the same line is right
 * in every organization: `running-man-<os>-<arch>` and the short suffix of `METHOD_SUFFIX`. macOS is written
 * `macos`, as GitHub's own labels write it. Null for what is not a kind, and for a way of running the table does
 * not hold: creating is then refused rather than a name invented.
 */
export function scaleSetNameOf(kind: string, prefix = ""): string | null {
  const parts = parseOffering(kind.toLowerCase());
  if (!parts || !/^[a-z0-9]+$/.test(parts.os) || !/^[a-z0-9]+$/.test(parts.arch)) return null;
  const row = METHOD_SUFFIX.find((entry) => entry.method === parts.method && entry.os.includes(parts.os));
  if (!row) return null;
  const name = `${prefix}${SCALE_SET_BASE}-${parts.os}-${parts.arch}${row.suffix}`;
  return name.length <= 64 ? name : null;
}

/** The port, or the refusal every route of the feature gives while it is switched off. */
export function portOf(core: Core): ScaleSetPort {
  if (!core.scaleSetPort) throw new AppError(404, "not_found", "Scale sets are not switched on for this server.");
  return core.scaleSetPort;
}

/** Whether anything of the feature has to run at all: the switch is on and a scale set is recorded. */
export const scaleSetsActive = (core: Pick<Core, "scaleSetPort" | "db">): boolean => core.scaleSetPort !== null && anyScaleSet(core.db);

/** The label sets of the scale sets there are: each is its name alone. None while the feature is off. */
export const scaleSetLabelSets = (core: Pick<Core, "scaleSetPort" | "db">): string[][] => (core.scaleSetPort ? listScaleSets(core.db).map((set) => [set.name]) : []);

/** Where a scale set lives: its organization and that organization's runner group, through the target's own App. */
export function placeOfScaleSet(core: Pick<Core, "db">, set: Pick<ScaleSet, "targetId">): { place: ScaleSetPlace; target: Target } | null {
  const target = getTarget(core.db, set.targetId);
  if (!target || target.kind !== "organization" || target.runnerGroupId === null) return null;
  return { target, place: { kind: "organization", installationId: target.installationId, org: target.account, groupId: target.runnerGroupId } };
}

/** The name a session is opened under: it carries this installation's id, so that two installations can be told apart. */
export const sessionOwner = (core: Pick<Core, "db">): string => `running-man-${instanceId(core.db)}`;

// ── State ─────────────────────────────────────────────────────────────────────

/** `not_listening`: its target is served by registration only, so no session is held. */
export type ScaleSetState = "removing" | "not_listening" | "held" | "unreachable" | "taking_over" | "connecting" | "no_host" | "paused" | "listening";

export interface ScaleSetStatus {
  state: ScaleSetState;
  /** Runners may be started for it and free slots offered to it. */
  serving: boolean;
  /** A session is to be held. */
  listens: boolean;
  code: string | null;
  sentence: string;
  action: string | null;
}

const HOLD_SENTENCES: Record<string, { sentence: string; action: string }> = {
  name_in_use: {
    sentence: "A scale set of this name already exists in the organization's runner group, and Running Man did not create it. Nothing was adopted, changed or deleted.",
    action: "Remove the other scale set at GitHub and use Create again, or Remove this one.",
  },
  scale_set_gone: { sentence: "GitHub no longer has this scale set.", action: "Create again, or Remove." },
  scale_set_changed: { sentence: "The scale set at GitHub is no longer as Running Man created it.", action: "Create again, or Remove." },
  group_identity: { sentence: "The organization's runner group is not the one this scale set was created in.", action: "Check the runner group at GitHub, then Clear." },
  outside_job: { sentence: "A job from outside the served repositories reached this scale set. No runner is started for it.", action: "Check the runner group's repositories at GitHub, then Clear." },
  not_understood: { sentence: "GitHub answered in a way this release does not understand. This scale set is held; no other is affected.", action: "Set the organization back to registration, or Clear to try again." },
  address_refused: {
    sentence: "GitHub's answer named an address for its Actions service that is not https on a host of GitHub's. Nothing was sent to it, and no token left the server.",
    action: "Check what stands between this server and GitHub (a proxy, a changed DNS answer), then Clear to try again.",
  },
  removal_refused: { sentence: "GitHub did not remove an unused registration of this scale set when asked.", action: "Remove the runner at GitHub, then Clear." },
};

/** Whether any host in contact can start a runner of the kind now, as the last capacity steps found. */
export function hostAvailable(core: Pick<Core, "scaleSets">, kind: string): boolean {
  for (const room of core.scaleSets.room.values()) if (room.offering === kind && room.available) return true;
  return false;
}

/**
 * Why no host can start a runner of the kind now, where the server knows a cause that ends by itself or by one
 * action: a host of the kind is drained for an update of its worker (009 increment B), or the kind is held on its
 * host. Null: some host can, or the cause is another (out of contact, drained or stopped by the operator, not
 * reconciled yet). An update is named before a hold: it is the one that passes without anybody acting.
 */
export function noHostBecause(core: Pick<Core, "scaleSets">, kind: string): "updating" | "held" | null {
  let found: "updating" | "held" | null = null;
  for (const room of core.scaleSets.room.values()) {
    if (room.offering !== kind) continue;
    if (room.available) return null;
    if (room.why === "updating") found = "updating";
    else if (room.why === "held" && found === null) found = "held";
  }
  return found;
}

const NO_HOST: Record<"updating" | "held" | "other", string> = {
  updating:
    "Listening, and no runner can be started now: the host that offers this kind is drained for an update of its worker, or restarting on it. Nothing is offered to GitHub meanwhile, so a job that names this scale set waits queued there; a job that is running finishes first. Slots are offered again when the update is over.",
  held: "Listening, and no runner can be started now: this kind is held on the host that offers it. Nothing is offered to GitHub meanwhile, so a job that names this scale set waits queued there. See the host's row for the hold.",
  other: "Listening, and no host that offers this kind can start a runner now.",
};

/** What a scale set is, in the order of contracts/scale-set-session.md §1: the first that applies. Asks nothing. */
export function scaleSetStatus(core: Core, set: ScaleSet): ScaleSetStatus {
  const status = (state: ScaleSetState, sentence: string, action: string | null = null, code: string | null = null, listens = true): ScaleSetStatus => ({
    state,
    serving: state === "listening",
    listens,
    code,
    sentence,
    action,
  });
  const target = getTarget(core.db, set.targetId);
  if (set.removeRequestedAt !== null || !target || target.removedAt !== null || target.removeRequestedAt !== null) {
    return status("removing", "Being removed: no new jobs; a job that is running finishes first.", null, null, false);
  }
  const beside = target.mode !== "registration";
  if (set.holdCode !== null) {
    const text = HOLD_SENTENCES[set.holdCode] ?? { sentence: "Held.", action: "Clear." };
    // Said whatever the organization's mode: a person has to act. With nothing created at GitHub there is nothing to listen to.
    return status("held", set.holdDetail ? `${text.sentence} (${set.holdDetail})` : text.sentence, text.action, set.holdCode, beside && set.githubId !== null);
  }
  if (!beside) {
    return status("not_listening", "Not listening: its organization is served by registration only. Jobs that name it wait at GitHub.", "Set the organization to Beside.", null, false);
  }
  const of = targetStatus(core, target);
  if (of.state === "paused") return status("paused", "Paused with its organization: no runner is started.");
  if (of.state === "unreachable" || of.state === "checking") return status("unreachable", "GitHub has not answered for this organization.");
  if (!of.serving) {
    return status("held", `The organization may not be served right now (${of.state.replace(/_/g, " ")})${of.detail ? `: ${of.detail}` : "."}`, "See the organization's row.", of.state);
  }
  const held = core.scaleSets.held.get(set.id);
  if (held?.phase === "taking_over" && held.superseded) {
    return status(
      "taking_over",
      "Another Running Man process that uses this server's data opened a session for this scale set after this one did. This one starts nothing for it and does not close the other's session; it asks again every 30 seconds.",
      "Run one server only. If the other is gone for good, restart this one."
    );
  }
  if (held?.phase === "taking_over") {
    return status("taking_over", "Another session holds this scale set at GitHub: another installation of Running Man, or a listener of somebody else. Trying again every 30 seconds.", "Stop the other listener, or remove this scale set here.");
  }
  if (!held || held.phase === "connecting" || held.session === null) return status("connecting", "Connecting to GitHub.");
  if (!hostAvailable(core, set.offering)) return status("no_host", NO_HOST[noHostBecause(core, set.offering) ?? "other"]);
  return status("listening", "Listening.");
}

/** Holds a scale set: nothing is started for it and it reports no more than what runs. Written once per cause. */
export function holdScaleSet(core: Core, set: Pick<ScaleSet, "id" | "holdCode" | "holdDetail" | "holdSince">, code: string, detail: string | null): void {
  if (set.holdCode === code && set.holdDetail === detail) return;
  const now = core.clock.now();
  updateScaleSet(core.db, set.id, { holdCode: code, holdDetail: detail, holdSince: set.holdSince ?? now });
  appendScaleSetEvent(core.db, set.id, "held", now, null, { code, ...(detail ? { detail } : {}) });
  core.log.warn("scale_set_held", { scaleSetId: set.id, code });
  core.bus.publish();
  core.kick();
}

// ── Refusals ──────────────────────────────────────────────────────────────────

/** GitHub's refusal as the operator is told it. Never a body, never a token. */
export function refusedBy(result: ScaleSetRefusal, what: string): AppError {
  if (result.failure === "not_permitted") {
    return new AppError(409, "not_permitted", `GitHub refused to ${what}: the App needs the organization permission "Self-hosted runners" (read and write).`);
  }
  if (result.failure === "rate_limited") return new AppError(429, "rate_limited", `GitHub is limiting requests; it did not ${what}. Try again in a minute.`);
  if (result.failure === "address_refused") return new AppError(502, "address_refused", `GitHub's answer named an address that is not GitHub's, so nothing was sent to it and it did not ${what}. ${result.detail ?? ""}`.trim());
  if (result.failure === "unexpected") return new AppError(502, "not_understood", `GitHub answered in a way this release does not understand when asked to ${what}.`);
  return new AppError(502, "github_unavailable", `GitHub could not be reached or refused to ${what}.`);
}

const value = <T>(result: ScaleSetResult<T>, what: string): T => {
  if (!result.ok) throw refusedBy(result, what);
  return result.value;
};

// ── Create, remove, create again ──────────────────────────────────────────────

function organizationTargetOf(core: Core, targetId: string): Target {
  const target = getTarget(core.db, targetId);
  if (!target || target.removedAt !== null) throw new AppError(404, "target_not_found", "No such account.");
  if (target.kind !== "organization") {
    throw new AppError(409, "not_an_organization", "Scale sets are for organizations served through a runner group. A repository served on its own stays on registration.");
  }
  if (target.runnerGroupId === null || target.runnerGroupName === null) throw new AppError(409, "no_runner_group", "This organization has no runner group yet.");
  return target;
}

/**
 * Reads the runner group through the Actions service and compares it with the REST id the target records: the
 * group a scale set goes into must be the one whose repositories Running Man restricted.
 */
async function groupIdOf(core: Core, place: ScaleSetPlace, target: Target): Promise<number> {
  const found = await portOf(core).findRunnerGroupId(place, target.runnerGroupName!);
  if (!found.ok && found.failure !== "conflict") throw refusedBy(found, "read the runner group");
  if (!found.ok) throw new AppError(409, "group_identity", `More than one runner group of ${target.account} is called ${target.runnerGroupName}.`);
  if (found.value === null || found.value !== target.runnerGroupId) {
    throw new AppError(409, "group_identity", `GitHub's Actions service does not know the runner group ${target.runnerGroupName} of ${target.account} under the id Running Man recorded for it.`);
  }
  return found.value;
}

export interface CreateOptions {
  /** A kind no paired host has ever offered. */
  confirm?: boolean;
}

/**
 * Creates the scale set of an organization target and a kind, in the target's runner group. Starts nothing:
 * whether it listens is the target's mode. A scale set of the same name that Running Man did not create is
 * neither adopted nor touched: ours is recorded with no id and held, with the reason.
 */
export async function createScaleSet(core: Core, targetId: string, kind: unknown, by: string, options: CreateOptions = {}): Promise<ScaleSet> {
  const port = portOf(core);
  const target = organizationTargetOf(core, targetId);
  const key = typeof kind === "string" ? kind.toLowerCase() : "";
  if (!parseOffering(key) || !isKnown(key)) throw new AppError(422, "kind_unsupported", "This release cannot start runners of that kind.");
  // Only a container of the host's engine. A macOS guest (005) and a sandboxed runner (013) are held and counted by
  // measurements of their own — a ceiling of guests, room made for a test guest, a hold the host names — and no scale
  // set has been run with either. Their names are kept in the table above, and nothing is created under them yet.
  if (kindOf(key) !== "container") {
    throw new AppError(
      422,
      "kind_not_yet",
      `Scale sets are built for Linux containers only in this release. ${key} is served by standing runners as before; its scale set name (${scaleSetNameOf(key, core.config.scaleSets.namePrefix) ?? "none yet"}) is kept for it and nothing is created under it.`
    );
  }
  const name = scaleSetNameOf(key, core.config.scaleSets.namePrefix);
  if (!name) throw new AppError(422, "no_name_for_kind", "No scale set name is defined for that way of running, and none is made up: a name cannot be changed once workflows use it.");
  const all = listScaleSets(core.db);
  if (all.some((set) => set.targetId === target.id && set.offering === key)) throw new AppError(409, "exists", `${target.account} already has a scale set for ${key}.`);
  if (all.length >= SCALE_SET_CEILING) throw new AppError(409, "ceiling", `This release holds at most ${SCALE_SET_CEILING} scale sets.`);
  const hosts = listActiveHosts(core.db);
  const label = hosts.find((host) => [host.deploymentLabel, ...host.extraLabels].some((own) => own.toLowerCase() === name.toLowerCase()));
  if (label) throw new AppError(409, "name_is_host_label", `${name} is a label of the host ${label.name}. A job naming it could not be told from a job for that host.`);
  const offered = hosts.some((host) => listOfferings(core.db, host.id).some((offering) => offering.offering === key));
  if (!offered && options.confirm !== true) throw new AppError(409, "kind_unknown", `No paired host has ever offered ${key}. Jobs naming ${name} would wait. Confirm to create it anyway.`);

  const { place } = placeOfScaleSet(core, { targetId: target.id })!;
  const runnerGroupId = await groupIdOf(core, place, target);
  const written = { name, runnerGroupId, labels: [name] };
  const now = () => core.clock.now();
  const heldAsTaken = (detail: string): ScaleSet => {
    const set = insertScaleSet(core.db, { targetId: target.id, offering: key, name, githubId: null, runnerGroupId, written, createdBy: by }, now());
    appendScaleSetEvent(core.db, set.id, "created", now(), by, { name, kind: key, created: false });
    holdScaleSet(core, set, "name_in_use", detail);
    return getScaleSet(core.db, set.id)!;
  };

  const existing = await port.findScaleSet(place, runnerGroupId, name);
  if (!existing.ok && existing.failure !== "conflict") throw refusedBy(existing, "look for a scale set of that name");
  if (!existing.ok || existing.value !== null) return heldAsTaken(`${name} in the runner group ${target.runnerGroupName} of ${target.account}`);
  const created = await port.createScaleSet(place, { name, runnerGroupId });
  // Somebody created one of that name in between.
  if (!created.ok && created.failure === "conflict") return heldAsTaken(`${name} in the runner group ${target.runnerGroupName} of ${target.account}`);
  const info = value(created, "create the scale set");
  const set = insertScaleSet(core.db, { targetId: target.id, offering: key, name, githubId: info.id, runnerGroupId, written, createdBy: by }, now());
  appendScaleSetEvent(core.db, set.id, "created", now(), by, { name, kind: key, created: true });
  core.log.info("scale_set_created", { scaleSetId: set.id, targetId: target.id, kind: key });
  core.bus.publish();
  core.kick();
  return set;
}

/**
 * Asks for a scale set's removal: no new jobs, running ones finish, then the session is closed and the scale set
 * deleted at GitHub (`settleRemoval`). Refused while GitHub counts jobs as assigned to it, unless forced.
 */
export function removeScaleSet(core: Core, id: string, by: string, force: boolean): ScaleSet {
  portOf(core);
  const set = getScaleSet(core.db, id);
  if (!set || set.removedAt !== null) throw new AppError(404, "scale_set_not_found", "No such scale set.");
  const assigned = set.statistics?.assigned ?? 0;
  if (assigned > 0 && !force) {
    throw new AppError(409, "jobs_assigned", `GitHub counts ${assigned} job${assigned === 1 ? "" : "s"} as given to ${set.name}. Removing it now leaves any that has no runner waiting at GitHub with nobody to take it. Confirm to remove it anyway.`, { assigned });
  }
  if (set.removeRequestedAt === null) {
    updateScaleSet(core.db, id, { removeRequestedAt: core.clock.now() });
    appendScaleSetEvent(core.db, id, "remove_requested", core.clock.now(), by, { assigned, force });
    core.log.info("scale_set_remove_requested", { scaleSetId: id });
    core.bus.publish();
    core.kick();
  }
  return getScaleSet(core.db, id)!;
}

/**
 * Finishes a removal once nothing of the scale set runs: the session is closed by its remembered id, the scale
 * set deleted at GitHub by the id recorded at creation (gone counts as done), and the row kept as removed.
 * Returns whether it is gone. A failure leaves everything for the next attempt.
 */
export async function settleRemoval(core: Core, set: ScaleSet): Promise<boolean> {
  const port = core.scaleSetPort;
  if (!port || set.removeRequestedAt === null || set.removedAt !== null) return false;
  if (liveRunners(core.db, set.id) > 0) return false;
  const found = placeOfScaleSet(core, set);
  if (found && set.githubId !== null) {
    if (set.sessionId !== null) {
      const closed = await port.closeSession(found.place, set.githubId, set.sessionId);
      if (!closed.ok) return false;
      updateScaleSet(core.db, set.id, { sessionId: null, sessionSince: null, sessionLostAt: core.clock.now() });
    }
    const deleted = await port.deleteScaleSet(found.place, set.githubId);
    if (!deleted.ok) return false;
  }
  const now = core.clock.now();
  updateScaleSet(core.db, set.id, { removedAt: now, sessionId: null, sessionSince: null });
  appendScaleSetEvent(core.db, set.id, "removed", now);
  for (const kept of [core.scaleSets.held, core.scaleSets.capacity, core.scaleSets.offered, core.scaleSets.waitingBecause, core.scaleSets.offerState, core.scaleSets.sharedWith, core.scaleSets.guards, core.scaleSets.startTrouble]) kept.delete(set.id);
  core.log.info("scale_set_removed", { scaleSetId: set.id });
  core.bus.publish();
  return true;
}

/** Hold causes that "Create again" answers. */
const RECREATABLE = new Set(["name_in_use", "scale_set_gone", "scale_set_changed"]);

/**
 * For a scale set held because it is gone, changed, or was never created for want of its name: creates it again
 * under the same name and records the new id. Only what Running Man created is deleted first, by its recorded id.
 */
export async function recreateScaleSet(core: Core, id: string, by: string): Promise<ScaleSet> {
  const port = portOf(core);
  const set = getScaleSet(core.db, id);
  if (!set || set.removedAt !== null || set.removeRequestedAt !== null) throw new AppError(404, "scale_set_not_found", "No such scale set.");
  if (set.holdCode === null || !RECREATABLE.has(set.holdCode)) throw new AppError(409, "not_held", "This scale set is not held for a reason that creating it again answers.");
  if (liveRunners(core.db, set.id) > 0) throw new AppError(409, "runners_live", "A runner of this scale set has not ended yet. Try again when it has.");
  const target = organizationTargetOf(core, set.targetId);
  const { place } = placeOfScaleSet(core, set)!;
  const runnerGroupId = await groupIdOf(core, place, target);
  if (set.githubId !== null) {
    if (set.sessionId !== null) await port.closeSession(place, set.githubId, set.sessionId);
    value(await port.deleteScaleSet(place, set.githubId), "delete the scale set Running Man created");
    updateScaleSet(core.db, set.id, { githubId: null, sessionId: null, sessionSince: null });
    core.scaleSets.held.delete(set.id);
  }
  const existing = await port.findScaleSet(place, runnerGroupId, set.name);
  if (!existing.ok && existing.failure !== "conflict") throw refusedBy(existing, "look for a scale set of that name");
  if (!existing.ok || existing.value !== null) {
    holdScaleSet(core, getScaleSet(core.db, id)!, "name_in_use", `${set.name} in the runner group ${target.runnerGroupName} of ${target.account}`);
    throw new AppError(409, "name_taken", `A scale set called ${set.name} still exists in that runner group, and Running Man did not create it. It was not touched.`);
  }
  const created = await port.createScaleSet(place, { name: set.name, runnerGroupId });
  if (!created.ok && created.failure === "conflict") throw new AppError(409, "name_taken", `A scale set called ${set.name} exists in that runner group. It was not touched.`);
  const info = value(created, "create the scale set");
  const now = core.clock.now();
  updateScaleSet(core.db, id, { githubId: info.id, runnerGroupId, written: { name: set.name, runnerGroupId, labels: [set.name] }, holdCode: null, holdDetail: null, holdSince: null, statistics: null, statisticsAt: null });
  appendScaleSetEvent(core.db, id, "recreated", now, by);
  core.scaleSets.guards.delete(id);
  core.log.info("scale_set_recreated", { scaleSetId: id });
  core.bus.publish();
  core.kick();
  return getScaleSet(core.db, id)!;
}

/** Hold causes only a person can end, once they have looked. */
const CLEARABLE = new Set(["group_identity", "outside_job", "not_understood", "removal_refused", "address_refused"]);

export function clearScaleSetHold(core: Core, id: string, by: string): ScaleSet {
  portOf(core);
  const set = getScaleSet(core.db, id);
  if (!set || set.removedAt !== null) throw new AppError(404, "scale_set_not_found", "No such scale set.");
  if (set.holdCode === null || !CLEARABLE.has(set.holdCode)) throw new AppError(409, "not_held", "This scale set is not held for a reason that clearing answers.");
  updateScaleSet(core.db, id, { holdCode: null, holdDetail: null, holdSince: null });
  appendScaleSetEvent(core.db, id, "cleared", core.clock.now(), by, { code: set.holdCode });
  core.scaleSets.guards.delete(id);
  core.bus.publish();
  core.kick();
  return getScaleSet(core.db, id)!;
}

// ── A target's mode ───────────────────────────────────────────────────────────

export interface ModeView {
  mode: TargetMode;
  scaleSets: Array<{ id: string; kind: string; runsOn: string; listening: boolean }>;
  /** What a change to each other position would do, in sentences. */
  change: Partial<Record<TargetMode, string[]>>;
}

export function modeView(core: Core, targetId: string): ModeView {
  portOf(core);
  const target = getTarget(core.db, targetId);
  if (!target || target.removedAt !== null) throw new AppError(404, "target_not_found", "No such account.");
  const sets = scaleSetsOfTarget(core.db, targetId);
  const waiting = sets.reduce((sum, set) => sum + jobCounts(core.db, set.id).waiting, 0);
  const names = sets.map((set) => set.name).join(", ");
  return {
    mode: target.mode,
    scaleSets: sets.map((set) => ({ id: set.id, kind: set.offering, runsOn: set.name, listening: scaleSetStatus(core, set).listens })),
    change: {
      ...(target.mode !== "beside"
        ? { beside: [`${names || "The scale set"} begins to listen, and is given the slots of its kind that no standing runner holds.`, "Standing runners, their allocation and the job observer stay exactly as they are.", `A workflow moves by changing its \`runs-on\` to ${names || "the scale set's name"}.`] }
        : {}),
      ...(target.mode !== "registration"
        ? {
            registration: [
              "The scale set is given no new jobs and its session is closed; a job that is running finishes.",
              `The scale set stays at GitHub until it is removed: a job that still names ${names || "it"} waits there, with nobody to take it.`,
              ...(waiting > 0 ? [`${waiting} job${waiting === 1 ? " has" : "s have"} been given to it and ${waiting === 1 ? "has" : "have"} no runner yet.`] : []),
            ],
          }
        : {}),
    },
  };
}

/** Moves one organization between `registration` and `beside`. Nothing is asked of GitHub here: the sessions follow. */
export function changeTargetMode(core: Core, targetId: string, mode: unknown, by: string): ModeView {
  portOf(core);
  const target = getTarget(core.db, targetId);
  if (!target || target.removedAt !== null) throw new AppError(404, "target_not_found", "No such account.");
  if (mode !== "registration" && mode !== "beside" && mode !== "scale_set") throw new AppError(400, "invalid_request", "`mode` is registration or beside.");
  if (mode === "scale_set") throw new AppError(409, "not_in_this_release", "Serving an organization through its scale set alone is not built yet. Beside keeps its standing runners.");
  if (target.kind !== "organization") throw new AppError(409, "not_an_organization", "Only an organization served through a runner group can have a scale set.");
  const sets = scaleSetsOfTarget(core.db, targetId);
  if (mode === "beside" && sets.length === 0) throw new AppError(409, "no_scale_set", "Create a scale set for this organization first.");
  if (target.mode !== mode) {
    const now = core.clock.now();
    setTargetMode(core.db, targetId, mode, by, now);
    appendTargetEvent(core.db, targetId, "mode_changed", now, by, { from: target.mode, to: mode });
    for (const set of sets) appendScaleSetEvent(core.db, set.id, "mode_changed", now, by, { from: target.mode, to: mode });
    core.log.info("target_mode_changed", { targetId, from: target.mode, to: mode });
    core.bus.publish();
    core.kick();
  }
  return modeView(core, targetId);
}
