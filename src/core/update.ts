/**
 * Updating a host's worker from the dashboard (009 increment B; contracts/worker-api.md "Threat model").
 *
 * Only an operator starts one. The server says which version — always its own — and the checksum it was
 * built with for the worker that host takes; the host fetches the program from the project's release
 * itself, checks it against the release's checksums and against this one, and replaces itself. Nothing
 * here holds an address, and nothing executable is served.
 *
 * A host is never restarted while it has a runner: the worker switches only when it holds none, the
 * server tells it to only on a poll that reports none, and a job is never ended for an update.
 *
 * Draining for the update (issue #119). The server owns capacity, and it alone drains: once the host has
 * staged and verified the version, the update row itself (`hold`, `drain_at`) makes the plan leave room for
 * none of that host's runners, of every kind it offers. Nothing is written to `capacity`, so the operator's
 * target, Drain and Resume are as they were at every moment, and "restoring" is no more than the row no
 * longer holding: there is nothing to put back that could be put back wrongly. One host at a time has that
 * turn, from its drain until it is seen with a runner again (or wants none, or an operator says to go on).
 */
import type { Inventory, PollResponse } from "../../shared/protocol";
import { isReleaseVersion, isSha256 } from "../../shared/release";
import { scrubText } from "../../shared/scrub";
import type { HostUpdateView, UpdatePlan, UpdateRunView, WorkerView } from "../../shared/snapshot";
import {
  byHandCommand,
  byHandNote,
  CANNOT_UPDATE,
  CONTACT_LOST_DEADLINE_MS,
  DRAIN_LONG_MS,
  HOST_REQUESTED_BY,
  LOCAL_UPDATE_ID,
  notReturnedAdvice,
  PREPARE_DEADLINE_MS,
  RESTORE_LONG_MS,
  RETURN_DEADLINE_MS,
  UPDATE_DETAIL_MAX,
  updateFailure,
  type CannotUpdate,
  type HostUpdateStatus,
  type UpdateEvent,
  type UpdateInstruction,
  type UpdateState,
} from "../../shared/update";
import { compareVersions, supportsReconcile, VERSION } from "../../shared/version";
import { appendHostEvent } from "../db/host-events";
import { getActiveHost, getHost, isInContact, listActiveHosts, type Host } from "../db/hosts";
import { isTerminal, listHostRunners } from "../db/runners";
import {
  awaitingTurn,
  createRun,
  createUpdate,
  endRun,
  getInstall,
  getRun,
  getUpdate,
  giveTurn,
  inFlightUpdate,
  latestRun,
  listInFlight,
  listRunUpdates,
  moveUpdate,
  owedCancel,
  patchUpdate,
  runningRun,
  shownUpdate,
  takeTurn,
  turnHolder,
  type HostUpdate,
  type UpdateRun,
} from "../db/updates";
import { AppError, type Core } from "./context";
import { isLaunchable, offeringStates } from "./offerings";
import { readManifest, setupOffer, workerChecksums, type ReleaseManifest } from "./setup-command";

/** A worker still polling this long after an instruction was sent, with nothing heard of it, did not get it. Repeating one is harmless. */
export const UPDATE_RESEND_MS = 30_000;
/** For how long a `cancel` is offered to a worker that has not said it dropped what it fetched. After that it is left: the worker drops it at its next prepare. */
export const CANCEL_FOR_MS = 10 * 60_000;

interface Runtime {
  manifest: { path: string; value: ReleaseManifest | null } | null;
}
const runtimes = new WeakMap<object, Runtime>();
const runtimeOf = (core: Core): Runtime => {
  let runtime = runtimes.get(core.sent);
  if (!runtime) runtimes.set(core.sent, (runtime = { manifest: null }));
  return runtime;
};

/** The checksum file this server's image was built with, read once. */
function manifestOf(core: Core): ReleaseManifest | null {
  const runtime = runtimeOf(core);
  if (runtime.manifest?.path !== core.config.releaseManifest) runtime.manifest = { path: core.config.releaseManifest, value: readManifest(core.config.releaseManifest) };
  return runtime.manifest.value;
}

export type Relation = WorkerView["relation"];
export function relationOf(workerVersion: string): Relation {
  const compared = compareVersions(workerVersion, VERSION);
  return compared === null ? "unknown" : compared < 0 ? "behind" : compared > 0 ? "ahead" : "same";
}

export type Ability = { able: true; asset: string; sha256: string } | { able: false; reason: CannotUpdate; message: string; byHand: string | null };

/** Whether this host can be told to update, and if not why, with the one line to type on the machine. */
export function abilityOf(core: Core, host: Host): Ability {
  const manifest = manifestOf(core);
  const cannot = (reason: CannotUpdate): Ability => {
    // The setup line with no pairing code in it: run on a paired machine it keeps the pairing and asks for none.
    const offer = manifest ? setupOffer(manifest, { token: "", workerUrl: core.config.workerUrl }) : null;
    const setupLine = offer?.available ? offer.askOnMachine : null;
    const stated = { account: install?.account, root: install?.root };
    const note = byHandNote(reason, host.os, stated);
    return { able: false, reason, message: `${CANNOT_UPDATE[reason](VERSION)}${note ? ` ${note}` : ""}`, byHand: byHandCommand(reason, host.os, VERSION, setupLine, stated) };
  };
  const install = host.kind === "built_in" ? null : getInstall(core.db, host.id);
  if (host.kind === "built_in") return cannot("built_in");
  if (!install) return cannot("worker_too_old");
  if (!install.selfUpdate) return cannot(install.reason ?? "layout_not_managed");
  if (!install.remoteUpdate) return cannot("not_from_dashboard");
  const checksums = workerChecksums(manifest);
  if (!checksums) return cannot("no_checksum");
  const sha256 = install.asset ? checksums[install.asset] : undefined;
  if (!install.asset || !sha256) return cannot("asset_unknown");
  return { able: true, asset: install.asset, sha256 };
}

const unfinished = (core: Core, hostId: string) => listHostRunners(core.db, hostId).filter((runner) => !isTerminal(runner.state));

function record(core: Core, update: HostUpdate, type: Parameters<typeof appendHostEvent>[2], detail: Record<string, unknown> = {}): void {
  appendHostEvent(core.db, update.hostId, type, core.clock.now(), { updateId: update.id, from: update.fromVersion, to: update.targetVersion, ...detail });
  core.log.info(type, { hostId: update.hostId, updateId: update.id, from: update.fromVersion, to: update.targetVersion, ...detail });
}

/** The update that keeps anything from being started on this host now, or null. The operator's desired state is not touched by it. */
export function updateHold(core: Pick<Core, "db">, hostId: string): HostUpdate | null {
  const update = inFlightUpdate(core.db, hostId);
  if (!update) return null;
  if (update.state === "applying" || update.state === "not_returned") return update;
  // Staged, asked to drain, and its turn: a host that waits for another host's update to be over goes on serving.
  return update.state === "waiting" && update.hold && update.drainAt !== null ? update : null;
}

export const holdSentenceOf = (update: HostUpdate): string =>
  update.state === "waiting"
    ? `Draining for an update of this host's worker to ${update.targetVersion}: nothing new starts here, idle runners are withdrawn, and a running job finishes first. This is not your Drain: what you asked for is kept as it is and is served again afterwards.`
    : `Held while this host's worker restarts on ${update.targetVersion}. What you asked for is kept and resumes when it is back.`;

/** How many runners the operator wants on this host now: none where every kind is drained, stopped or cannot be started. */
function wantedOn(core: Core, hostId: string): number {
  return offeringStates(core.db, hostId)
    .filter((state) => isLaunchable(state) && state.capacity.enabled && state.capacity.drainRequestedAt === null)
    .reduce((sum, state) => sum + state.capacity.target, 0);
}

/**
 * Gives the turn to drain to the update that has waited longest for it, if nobody has it. Never two hosts
 * drained for an update at once: the next only when the one before is back with a runner.
 */
function grantTurn(core: Core): void {
  const next = awaitingTurn(core.db)[0];
  if (!next || !takeTurn(core.db, next.id, core.clock.now())) return;
  const runners = unfinished(core, next.hostId);
  record(core, next, "update_draining", { by: next.requestedBy, runners: runners.length, busy: runners.filter((runner) => runner.state === "busy").length, wanted: wantedOn(core, next.hostId) });
  core.bus.publish();
  core.kick();
}

/**
 * The update that has the turn and has ended gives it back when its host is seen to serve again: it has a
 * runner that is idle or has a job, or the operator wants none there (a host drained or stopped before the
 * update is not resumed by it, and is not waited for), or the host is gone.
 */
function settleTurn(core: Core): void {
  const holder = turnHolder(core.db);
  if (!holder || holder.finishedAt === null) return;
  const host = getActiveHost(core.db, holder.hostId);
  const seen = !host
    ? "host_removed"
    : wantedOn(core, host.id) === 0
      ? "nothing_wanted"
      : unfinished(core, host.id).some((runner) => runner.state === "waiting" || runner.state === "busy")
        ? "runner_back"
        : null;
  if (seen) released(core, holder, { seen });
}

function released(core: Core, holder: HostUpdate, detail: Record<string, unknown>, by: string | null = null): void {
  if (!giveTurn(core.db, holder.id, core.clock.now(), by)) return;
  record(core, holder, "update_restored", detail);
  if (holder.runId) advanceRun(core, holder.runId);
  grantTurn(core);
  core.bus.publish();
  core.kick();
}

/**
 * An operator says to go on: the host that was drained for its update is no longer waited for, so the next may
 * be drained. Nothing about the host itself changes: it was released when its update ended.
 */
export function goOn(core: Core, operator: string, hostId: string): void {
  const holder = turnHolder(core.db);
  if (!holder || holder.hostId !== hostId || holder.finishedAt === null) throw new AppError(409, "nothing_to_go_on_from", "This host is not being waited for after an update.");
  released(core, holder, { seen: "operator", by: operator }, operator);
}

export interface UpdateRequest {
  confirm?: unknown;
  hold?: unknown;
  downgrade?: unknown;
}

/** An operator asks for one host to move to the server's version. There is no field that names another version, a checksum or an address. */
export function requestUpdate(core: Core, operator: string, hostId: string, body: UpdateRequest): HostUpdate {
  const host = getActiveHost(core.db, hostId);
  if (!host) throw new AppError(404, "host_not_found", "No such host.");
  if (body.confirm !== true) throw new AppError(400, "confirmation_required", "An update is started only when it is confirmed.");
  if (host.kind === "built_in") throw new AppError(409, "use_deployment", CANNOT_UPDATE.built_in(VERSION));
  const relation = relationOf(host.workerVersion);
  if (relation === "same") throw new AppError(409, "already_current", `${host.name} already runs ${VERSION}.`);
  if (inFlightUpdate(core.db, host.id)) throw new AppError(409, "update_in_progress", `${host.name} has an update that has not ended.`);
  if (runningRun(core.db)) throw new AppError(409, "run_in_progress", "An update of all hosts is running. Wait for it, or cancel it.");
  const ability = abilityOf(core, host);
  if (!ability.able) throw new AppError(409, "cannot_update", ability.message, { reason: ability.reason, byHand: ability.byHand });
  if (!isInContact(host, core.clock.now())) throw new AppError(409, "out_of_contact", `${host.name} is not in contact, so it cannot be told.`);
  if (relation === "ahead" && body.downgrade !== true) {
    throw new AppError(409, "downgrade_not_confirmed", `${host.name} runs ${host.workerVersion}, which is newer than this server's ${VERSION}. Going back is done only when it is asked for as that.`);
  }
  const update = createUpdate(
    core.db,
    {
      hostId: host.id,
      fromVersion: host.workerVersion,
      targetVersion: VERSION,
      sha256: ability.sha256,
      asset: ability.asset,
      downgrade: relation === "ahead",
      hold: body.hold === true,
      state: "requested",
      requestedBy: operator,
    },
    core.clock.now()
  );
  record(core, update, "update_requested", { by: operator, hold: update.hold, downgrade: update.downgrade });
  core.bus.publish();
  return update;
}

/** "Drain, then update": from now nothing new starts on the host while its update waits. Desired capacity is not written. */
export function holdForUpdate(core: Core, operator: string, hostId: string): void {
  const update = inFlightUpdate(core.db, hostId);
  if (!update || !["requested", "preparing", "waiting"].includes(update.state)) throw new AppError(409, "no_update_waiting", "This host has no update that is waiting.");
  if (update.hold) return;
  patchUpdate(core.db, update.id, { hold: true });
  record(core, update, "update_hold", { by: operator });
  grantTurn(core);
  core.bus.publish();
  core.kick();
}

/**
 * `running-man-worker update --drain`, typed on the machine: the host asks for the operation an operator starts
 * in the dashboard, for itself and for nothing else. It can ask only for the server's own version, and only
 * with the checksum of what it has itself fetched and verified, which must be the one this server was built
 * with. Asked again, it is given the update it already has.
 */
export function requestFromHost(core: Core, host: Host, body: Record<string, unknown>): HostUpdate {
  if (!isReleaseVersion(body.version) || !isSha256(body.sha256)) throw new AppError(400, "invalid_request", "A version and the checksum of the worker that was verified are both required.");
  const current = inFlightUpdate(core.db, host.id);
  if (current && current.targetVersion === body.version && current.sha256 === body.sha256) {
    // The same request again (the answer was lost, or it was typed twice): the same update, drained as asked.
    if (!current.hold && ["requested", "preparing", "waiting"].includes(current.state)) {
      patchUpdate(core.db, current.id, { hold: true });
      record(core, current, "update_hold", { by: HOST_REQUESTED_BY });
      grantTurn(core);
      core.bus.publish();
      core.kick();
    }
    return getUpdate(core.db, current.id)!;
  }
  if (current) throw new AppError(409, "update_in_progress", `${host.name} has an update to ${current.targetVersion} that has not ended.`);
  if (host.kind === "built_in") throw new AppError(409, "use_deployment", CANNOT_UPDATE.built_in(VERSION));
  if (body.version !== VERSION) {
    throw new AppError(409, "not_server_version", `This server is ${VERSION} and drains a host only for an update to its own version, not to ${body.version}. Without --drain, the update is this machine's alone.`);
  }
  const relation = relationOf(host.workerVersion);
  if (relation === "same") throw new AppError(409, "already_current", `${host.name} already runs ${VERSION}.`);
  if (relation === "ahead") throw new AppError(409, "downgrade_not_confirmed", `${host.name} runs ${host.workerVersion}, which is newer than this server's ${VERSION}. Going back is asked for in the dashboard.`);
  if (runningRun(core.db)) throw new AppError(409, "run_in_progress", "An update of all hosts is running. This host is updated in its turn, or after it.");
  const ability = abilityOf(core, host);
  if (!ability.able) throw new AppError(409, "cannot_update", ability.message, { reason: ability.reason });
  if (body.sha256 !== ability.sha256) throw new AppError(409, "checksum_differs", "The worker this host verified is not the one this server was built with, so the server does not drain the host for it.");
  const update = createUpdate(
    core.db,
    { hostId: host.id, fromVersion: host.workerVersion, targetVersion: VERSION, sha256: ability.sha256, asset: ability.asset, hold: true, state: "requested", requestedBy: HOST_REQUESTED_BY, origin: "host" },
    core.clock.now()
  );
  record(core, update, "update_requested", { by: HOST_REQUESTED_BY, origin: "host", hold: true, downgrade: false });
  core.bus.publish();
  return update;
}

/** What the host's own command is told of its update: enough to say where it is, and nothing of another host. */
export function statusForHost(core: Core, host: Host, updateId: string): HostUpdateStatus {
  const update = getUpdate(core.db, updateId);
  if (!update || update.hostId !== host.id) throw new AppError(404, "unknown_update", "No such update of this host.");
  const runners = update.finishedAt === null ? unfinished(core, host.id) : [];
  const holder = turnHolder(core.db);
  return {
    updateId: update.id,
    version: update.targetVersion,
    state: update.state,
    draining: update.state === "waiting" && update.drainAt !== null,
    waitsItsTurn: update.state === "waiting" && update.hold && update.drainAt === null && holder !== null,
    runners: runners.length,
    busy: runners.filter((runner) => runner.state === "busy").length,
    message: update.state === "failed" || update.state === "rolled_back" || (update.state === "cancelled" && update.code) ? updateFailure(update.code) : null,
  };
}

/** Ends an update that has not been switched in. Serving resumes at once; the worker is told to drop what it staged. */
export function cancelUpdate(core: Core, operator: string, hostId: string): void {
  const update = inFlightUpdate(core.db, hostId);
  if (!update) throw new AppError(409, "no_update", "This host has no update in progress.");
  if (update.state === "applying" || update.state === "not_returned") {
    throw new AppError(409, "too_late", "The host has been told to switch. It either comes back on the new version or puts the previous one back by itself.");
  }
  if (!moveUpdate(core.db, update.id, ["requested", "preparing", "waiting"], "cancelled", core.clock.now())) {
    throw new AppError(409, "too_late", "The update moved on while this was asked.");
  }
  // A worker that was never told has nothing to drop. One that was is owed a `cancel`: written down, so that a server started again still tells it.
  if (update.state !== "requested") patchUpdate(core.db, update.id, { cancelRequestedAt: core.clock.now() });
  ended(core, getUpdate(core.db, update.id)!, { by: operator });
}

/** Takes an outcome off the host's row. A host shown as not returned is given up on: it is no longer held. The record stays. */
export function dismissUpdate(core: Core, operator: string, hostId: string): void {
  const update = shownUpdate(core.db, hostId);
  if (!update) return;
  if (update.state === "not_returned") {
    if (moveUpdate(core.db, update.id, ["not_returned"], "failed", core.clock.now(), { code: "not_returned" })) ended(core, getUpdate(core.db, update.id)!, { by: operator });
  } else if (!["done", "failed", "rolled_back", "cancelled"].includes(update.state)) {
    throw new AppError(409, "update_in_progress", "An update that has not ended cannot be dismissed. Cancel it instead.");
  }
  patchUpdate(core.db, update.id, { dismissedAt: core.clock.now() });
  // Taken off the row by someone who has looked: its host is not waited for any longer either.
  const holder = turnHolder(core.db);
  if (holder?.id === update.id && getUpdate(core.db, update.id)!.finishedAt !== null) released(core, holder, { seen: "operator", by: operator }, operator);
  core.bus.publish();
}

const END_EVENT: Partial<Record<UpdateState, Parameters<typeof appendHostEvent>[2]>> = {
  done: "update_done",
  failed: "update_failed",
  rolled_back: "update_rolled_back",
  cancelled: "update_cancelled",
};

/** An update reached its end: recorded, the run it belongs to moves on, and the host is looked at again. */
function ended(core: Core, update: HostUpdate, detail: Record<string, unknown> = {}): void {
  record(core, update, END_EVENT[update.state]!, { ...(update.code ? { code: update.code } : {}), ...detail });
  settleTurn(core);
  grantTurn(core);
  if (update.runId) advanceRun(core, update.runId);
  core.bus.publish();
  core.kick();
}

const sentRecently = (core: Core, key: string): boolean => {
  const now = core.clock.now();
  const at = core.sent.get(key);
  if (at !== undefined && now - at < UPDATE_RESEND_MS) return true;
  core.sent.set(key, now);
  return false;
};

const instruction = (update: HostUpdate, action: UpdateInstruction["action"]): UpdateInstruction => ({
  command: "update",
  updateId: update.id,
  action,
  version: update.targetVersion,
  sha256: update.sha256!,
  ...(update.downgrade ? { downgrade: true } : {}),
});

/**
 * What this poll is answered with for the host's update, if anything. `apply` only on a poll that itself
 * reports no runner at all, while the server's own records show none that has not ended.
 */
export function updateCommand(core: Core, host: Host, inventory: Inventory): PollResponse | null {
  const update = inFlightUpdate(core.db, host.id);
  const cancel = owedCancel(core.db, host.id);
  if (cancel && !update) {
    if (core.clock.now() - cancel.cancelRequestedAt! >= CANCEL_FOR_MS) patchUpdate(core.db, cancel.id, { cancelRequestedAt: null });
    // Only to a worker that takes the instruction; the throttle is in memory, so a server started again tells it at once.
    else if (abilityOf(core, host).able && !sentRecently(core, `update:${cancel.id}:cancel`)) return instruction(cancel, "cancel");
    return null;
  }
  if (!update || update.sha256 === null) return null;
  // Asked again before it was told: it does not know of the other one, and what it staged for it goes at this prepare.
  if (cancel) patchUpdate(core.db, cancel.id, { cancelRequestedAt: null });
  // Never to a worker that has not said, in this very contact, that it acts on the instruction.
  if (!abilityOf(core, host).able) return null;
  const now = core.clock.now();
  if (update.state === "requested") {
    if (!moveUpdate(core.db, update.id, ["requested"], "preparing", now)) return null;
    core.sent.set(`update:${update.id}:prepare`, now);
    core.bus.publish();
    return instruction(update, "prepare");
  }
  if (update.state === "preparing") {
    // Nothing heard of it since it was sent: the answer may not have arrived.
    if (update.phase !== null || sentRecently(core, `update:${update.id}:prepare`)) return null;
    return instruction(update, "prepare");
  }
  if (update.state === "waiting") {
    // Asked to drain first, and another host has the turn: it is not switched before its own turn either.
    if (update.hold && update.drainAt === null) return null;
    if (inventory.ok !== true || inventory.runners.length > 0 || unfinished(core, host.id).length > 0) return null;
    if (!moveUpdate(core.db, update.id, ["waiting"], "applying", now)) return null;
    core.sent.set(`update:${update.id}:apply`, now);
    record(core, update, "update_applying");
    core.bus.publish();
    return instruction(update, "apply");
  }
  if (update.state === "applying") {
    if (update.phase !== null || host.workerVersion === update.targetVersion || sentRecently(core, `update:${update.id}:apply`)) return null;
    return instruction(update, "apply");
  }
  return null;
}

/** The version a host reports at a contact: one that is the target while its update is switching is the confirmation, if that was lost. */
export function noteWorkerVersion(core: Core, hostId: string, version: string): void {
  const update = inFlightUpdate(core.db, hostId);
  if (!update || version !== update.targetVersion) return;
  if (moveUpdate(core.db, update.id, ["applying", "not_returned"], "done", core.clock.now())) ended(core, getUpdate(core.db, update.id)!, { seen: "version" });
}

/** What a worker says about an update. Only about its own host's; the same event twice changes nothing the second time. */
export function applyUpdateEvent(core: Core, host: Host, updateId: string, event: UpdateEvent): void {
  const now = core.clock.now();
  if (LOCAL_UPDATE_ID.test(updateId)) {
    // An update typed on the machine: nobody asked for it here, and it is recorded as what the host said it did.
    if (event.type === "confirmed") appendHostEvent(core.db, host.id, "update_done", now, { updateId, to: event.version, local: true });
    else if (event.type === "rolled_back") appendHostEvent(core.db, host.id, "update_rolled_back", now, { updateId, from: event.from, to: event.to, code: event.cause, local: true });
    return;
  }
  const update = getUpdate(core.db, updateId);
  if (!update || update.hostId !== host.id) throw new AppError(404, "unknown_update", "No such update of this host.");
  const move = (from: UpdateState[], to: UpdateState, patch: { code?: string; detail?: string } = {}) => moveUpdate(core.db, update.id, from, to, now, patch);
  const after = () => getUpdate(core.db, update.id)!;
  switch (event.type) {
    case "progress": {
      const preparing = event.phase === "fetching" || event.phase === "verifying";
      if (update.state === (preparing ? "preparing" : "applying") && update.phase !== event.phase) {
        patchUpdate(core.db, update.id, { phase: event.phase });
        core.bus.publish();
      }
      return;
    }
    case "prepared":
      if (!move(["requested", "preparing"], "waiting")) return;
      record(core, update, "update_prepared");
      // Only now, with the version fetched, verified and tried, is any capacity given up for it.
      grantTurn(core);
      core.bus.publish();
      core.kick();
      return;
    case "prepare_failed":
      if (move(["requested", "preparing"], "failed", { code: event.code, detail: event.detail ? scrubText(event.detail).slice(0, UPDATE_DETAIL_MAX) : undefined })) ended(core, after());
      return;
    case "apply_refused":
      if (event.code === "busy") {
        // It found a runner the server did not know of. Nothing was switched: it waits again.
        if (move(["applying"], "waiting")) {
          record(core, update, "update_waiting", { runners: event.runners ?? null });
          core.bus.publish();
        }
      } else if (move(["waiting", "applying"], "failed", { code: "not_prepared" })) ended(core, after());
      return;
    case "cancelled":
      if (update.cancelRequestedAt !== null) patchUpdate(core.db, update.id, { cancelRequestedAt: null });
      if (move(["requested", "preparing", "waiting"], "cancelled")) ended(core, after(), { by: "host" });
      return;
    case "confirmed":
      if (event.version === update.targetVersion && move(["applying", "not_returned"], "done")) ended(core, after());
      return;
    case "rolled_back":
      if (move(["applying", "not_returned"], "rolled_back", { code: event.cause })) ended(core, after());
      return;
  }
}

/** On the control tick: deadlines, hosts that are gone, and the run's next host. Contacts nothing. */
export function stepUpdates(core: Core): void {
  const now = core.clock.now();
  for (const update of listInFlight(core.db)) {
    if (!getActiveHost(core.db, update.hostId)) {
      if (moveUpdate(core.db, update.id, ["requested", "preparing", "waiting", "applying", "not_returned"], "cancelled", now, { code: "host_removed" })) ended(core, getUpdate(core.db, update.id)!);
      continue;
    }
    if ((update.state === "requested" || update.state === "preparing") && now - update.stateAt >= PREPARE_DEADLINE_MS) {
      if (moveUpdate(core.db, update.id, ["requested", "preparing"], "failed", now, { code: "prepare_timeout" })) {
        if (update.state === "preparing") patchUpdate(core.db, update.id, { cancelRequestedAt: now });
        ended(core, getUpdate(core.db, update.id)!);
      }
    } else if (update.state === "waiting" && lostFor(core, update.hostId, now) >= CONTACT_LOST_DEADLINE_MS) {
      // Staged or draining, and the host is gone quiet: not left held with nobody knowing why. Nothing was installed.
      if (moveUpdate(core.db, update.id, ["waiting"], "cancelled", now, { code: "contact_lost" })) {
        patchUpdate(core.db, update.id, { cancelRequestedAt: now });
        ended(core, getUpdate(core.db, update.id)!);
      }
    } else if (update.state === "applying" && now - update.stateAt >= RETURN_DEADLINE_MS) {
      if (moveUpdate(core.db, update.id, ["applying"], "not_returned", now)) {
        record(core, update, "update_not_returned");
        if (update.runId) advanceRun(core, update.runId);
        core.bus.publish();
      }
    }
  }
  settleTurn(core);
  grantTurn(core);
  const run = runningRun(core.db);
  if (run) advanceRun(core, run.id);
}

/** For how long the host has been out of contact; 0 while it is in contact. */
function lostFor(core: Core, hostId: string, now: number): number {
  const host = getHost(core.db, hostId);
  return host && host.lastSeenAt !== null && !isInContact(host, now) ? now - host.lastSeenAt : 0;
}

// ── All hosts that are behind, one at a time ──────────────────────────────────────────────────

/** What "update all" would do: the hosts that are behind and able, idle ones first and then by name; and those left out, with why. */
export function planRun(core: Core): UpdatePlan {
  const now = core.clock.now();
  const order: UpdatePlan["order"] = [];
  const skipped: UpdatePlan["skipped"] = [];
  for (const host of listActiveHosts(core.db)) {
    const relation = relationOf(host.workerVersion);
    if (relation === "same" || host.kind === "built_in") continue;
    const skip = (reason: string, message: string, byHand: string | null = null) => skipped.push({ hostId: host.id, name: host.name, reason, message, byHand });
    if (relation === "ahead") {
      skip("ahead", `Runs ${host.workerVersion}, which is newer than this server. Going back is asked for on the host's own row.`);
      continue;
    }
    if (inFlightUpdate(core.db, host.id)) {
      skip("update_in_progress", "Has an update of its own in progress.");
      continue;
    }
    const ability = abilityOf(core, host);
    if (!ability.able) skip(ability.reason, ability.message, ability.byHand);
    else if (!isInContact(host, now)) skip("out_of_contact", updateFailure("out_of_contact"));
    else order.push({ hostId: host.id, name: host.name, fromVersion: host.workerVersion, busy: unfinished(core, host.id).filter((runner) => runner.state === "busy").length });
  }
  order.sort((a, b) => Math.sign(a.busy) - Math.sign(b.busy) || a.name.localeCompare(b.name));
  return { targetVersion: VERSION, order, skipped };
}

/** Starts the update of every host that is behind and able. Each is held in its turn, so the others go on serving. */
export function startRun(core: Core, operator: string, body: { confirm?: unknown }): { run: UpdateRun; plan: UpdatePlan } {
  if (body.confirm !== true) throw new AppError(400, "confirmation_required", "An update is started only when it is confirmed.");
  if (runningRun(core.db)) throw new AppError(409, "run_in_progress", "An update of all hosts is already running.");
  const plan = planRun(core);
  if (plan.order.length === 0) throw new AppError(409, "nothing_to_update", "No host is behind this server and able to update itself from here.");
  const now = core.clock.now();
  const run = core.db.transaction(() => {
    const created = createRun(core.db, { targetVersion: VERSION, requestedBy: operator }, now);
    plan.order.forEach((entry, position) => {
      const ability = abilityOf(core, getHost(core.db, entry.hostId)!) as Extract<Ability, { able: true }>;
      createUpdate(core.db, { hostId: entry.hostId, runId: created.id, position, fromVersion: entry.fromVersion, targetVersion: VERSION, sha256: ability.sha256, asset: ability.asset, hold: true, state: "queued", requestedBy: operator }, now);
    });
    plan.skipped.forEach((entry, index) => {
      const host = getHost(core.db, entry.hostId)!;
      createUpdate(core.db, { hostId: entry.hostId, runId: created.id, position: plan.order.length + index, fromVersion: host.workerVersion, targetVersion: VERSION, sha256: null, asset: null, state: "skipped", code: entry.reason, requestedBy: operator }, now);
    });
    return created;
  })();
  core.log.info("update_run_started", { runId: run.id, by: operator, hosts: plan.order.length, skipped: plan.skipped.length });
  advanceRun(core, run.id);
  core.bus.publish();
  return { run: getRun(core.db, run.id)!, plan };
}

/** Moves a run on: nothing while one of its hosts is being updated; stopped by a host that failed, went back or did not return; else the next host. */
function advanceRun(core: Core, runId: string): void {
  const run = getRun(core.db, runId);
  if (!run || run.state !== "running") return;
  const now = core.clock.now();
  for (;;) {
    const items = listRunUpdates(core.db, runId);
    const stopper = items.find((item) => item.state === "failed" || item.state === "rolled_back" || item.state === "not_returned");
    if (stopper) {
      for (const item of items) if (item.state === "queued") moveUpdate(core.db, item.id, ["queued"], "skipped", now, { code: "run_stopped" });
      endRun(core.db, runId, "stopped", now, stopper.hostId);
      core.log.warn("update_run_stopped", { runId, hostId: stopper.hostId, code: stopper.code ?? stopper.state });
      core.bus.publish();
      return;
    }
    if (items.some((item) => ["requested", "preparing", "waiting", "applying"].includes(item.state))) return;
    // The host before is back on the new version but has no runner yet: the next is not begun until it has, or an operator says to go on.
    if (items.some((item) => item.drainAt !== null && item.restoredAt === null)) return;
    const next = items.find((item) => item.state === "queued");
    if (!next) {
      endRun(core.db, runId, "done", now);
      core.log.info("update_run_done", { runId });
      core.bus.publish();
      return;
    }
    const host = getActiveHost(core.db, next.hostId);
    const skip = (code: string) => moveUpdate(core.db, next.id, ["queued"], "skipped", now, { code });
    if (!host) skip("host_removed");
    else if (relationOf(host.workerVersion) === "same") skip("already_current");
    else if (inFlightUpdate(core.db, host.id)) skip("update_in_progress");
    else if (!abilityOf(core, host).able) skip((abilityOf(core, host) as Extract<Ability, { able: false }>).reason);
    else if (!isInContact(host, now)) skip("out_of_contact");
    else {
      moveUpdate(core.db, next.id, ["queued"], "requested", now);
      record(core, next, "update_requested", { by: next.requestedBy, hold: true, runId });
      core.bus.publish();
      return;
    }
  }
}

/** Stops a run: the host being updated is cancelled if it has not been told to switch; the rest are not begun. */
export function cancelRun(core: Core, operator: string, runId: string): void {
  const run = getRun(core.db, runId);
  if (!run) throw new AppError(404, "run_not_found", "No such update of all hosts.");
  if (run.state !== "running") return;
  const now = core.clock.now();
  endRun(core.db, runId, "cancelled", now);
  for (const item of listRunUpdates(core.db, runId)) {
    if (item.state === "queued") moveUpdate(core.db, item.id, ["queued"], "skipped", now, { code: "run_cancelled" });
    else if (["requested", "preparing", "waiting"].includes(item.state)) cancelUpdate(core, operator, item.hostId);
  }
  core.log.info("update_run_cancelled", { runId, by: operator });
  core.bus.publish();
}

// ── What the dashboard shows ──────────────────────────────────────────────────────────────────

const minutes = (ms: number): number => Math.max(1, Math.round(ms / 60_000));

function updateView(core: Core, host: Host, update: HostUpdate): HostUpdateView {
  const now = core.clock.now();
  const runners = update.finishedAt === null ? unfinished(core, host.id) : [];
  const busy = runners.filter((runner) => runner.state === "busy");
  const waiting = update.state === "requested" || update.state === "preparing" || update.state === "waiting";
  const draining = update.state === "waiting" && update.drainAt !== null;
  const restoring = update.finishedAt !== null && update.drainAt !== null && update.restoredAt === null;
  const holder = update.state === "waiting" && update.hold && update.drainAt === null ? turnHolder(core.db) : null;
  const lost = update.state === "waiting" ? lostFor(core, host.id, now) : 0;
  const to = update.targetVersion;
  const jobs = `${busy.length} ${busy.length === 1 ? "job" : "jobs"}`;
  // What the home page's strip says, and only when it needs a person: it failed, it waits long, or contact was lost.
  const look =
    update.dismissedAt !== null
      ? null
      : update.state === "not_returned"
        ? `was told to switch to ${to} and did not come back`
        : update.state === "failed"
          ? `its update to ${to} failed`
          : update.state === "rolled_back"
            ? `its update to ${to} was put back`
            : update.state === "cancelled" && update.code === "contact_lost"
              ? `its update to ${to} was cancelled: contact was lost`
              : lost > 0
                ? `${draining ? "draining for" : "waiting with"} an update to ${to}, and not in contact for ${minutes(lost)} min`
                : draining && now - update.drainAt! >= DRAIN_LONG_MS
                  ? `draining for an update to ${to} for ${minutes(now - update.drainAt!)} min${busy.length > 0 ? `, waiting for ${jobs}` : ""}`
                  : restoring && update.state === "done" && now - update.finishedAt! >= RESTORE_LONG_MS
                    ? `updated to ${to}, and no runner is back after ${minutes(now - update.finishedAt!)} min`
                    : null;
  const message =
    update.state === "failed" || update.state === "rolled_back"
      ? `${update.code === "not_returned" ? "It did not come back, and was given up on." : updateFailure(update.code)}${update.detail ? ` (${update.detail})` : ""}`
      : update.state === "cancelled" && update.code
        ? updateFailure(update.code)
        : update.state === "not_returned"
          ? `The host was told to switch to ${update.targetVersion} and did not come back within ${RETURN_DEADLINE_MS / 60_000} minutes.`
          : null;
  return {
    id: update.id,
    fromVersion: update.fromVersion,
    targetVersion: update.targetVersion,
    requestedBy: update.requestedBy,
    requestedAt: update.requestedAt,
    state: update.state as HostUpdateView["state"],
    phase: update.phase,
    since: update.stateAt,
    code: update.code,
    message,
    advice: update.state === "not_returned" || update.code === "not_returned" ? notReturnedAdvice(host.os, getInstall(core.db, host.id)?.account) : null,
    hold: update.hold,
    origin: update.origin,
    draining: draining ? { since: update.drainAt! } : null,
    turn: holder ? { hostId: holder.hostId, name: getHost(core.db, holder.hostId)?.name ?? holder.hostId, restoring: holder.finishedAt !== null } : null,
    restoring,
    contactLost: lost > 0 ? { since: host.lastSeenAt!, cancelAt: host.lastSeenAt! + CONTACT_LOST_DEADLINE_MS } : null,
    look,
    runners: runners.length,
    waitingFor: busy.map((runner) => ({ runnerName: runner.name, jobUrl: runner.jobUrl })),
    returnBy: update.state === "applying" ? update.stateAt + RETURN_DEADLINE_MS : null,
    canCancel: waiting,
    canHold: waiting && !update.hold,
    canDismiss: update.finishedAt !== null || update.state === "not_returned",
    canGoOn: restoring,
    runId: update.runId,
  };
}

export function workerView(core: Core, host: Host): WorkerView {
  const ability = abilityOf(core, host);
  const install = getInstall(core.db, host.id);
  const update = shownUpdate(core.db, host.id);
  return {
    version: host.workerVersion,
    match: host.workerVersion === VERSION,
    supported: supportsReconcile(host.workerVersion),
    relation: relationOf(host.workerVersion),
    selfUpdate: ability.able ? { able: true } : { able: false, reason: ability.reason, message: ability.message, byHand: ability.byHand },
    install: install ? { layout: install.layout, service: install.service } : null,
    update: update ? updateView(core, host, update) : null,
  };
}

/** The run that is under way, or the last one — until another begins or its outcome has been seen for a day. */
export function runView(core: Core): UpdateRunView | null {
  const run = latestRun(core.db);
  if (!run || (run.finishedAt !== null && core.clock.now() - run.finishedAt > 24 * 60 * 60_000)) return null;
  const items = listRunUpdates(core.db, run.id);
  const named = (item: HostUpdate) => ({ hostId: item.hostId, name: getHost(core.db, item.hostId)?.name ?? item.hostId });
  const stopper = run.stoppedHostId ? items.find((item) => item.hostId === run.stoppedHostId) : undefined;
  const current =
    items.find((item) => ["requested", "preparing", "waiting", "applying", "not_returned"].includes(item.state)) ??
    // Back on the new version, and waited for until it has a runner again.
    items.find((item) => item.state === "done" && item.drainAt !== null && item.restoredAt === null);
  return {
    id: run.id,
    targetVersion: run.targetVersion,
    state: run.state,
    requestedBy: run.requestedBy,
    requestedAt: run.requestedAt,
    finishedAt: run.finishedAt,
    current: current && run.state === "running" ? { ...named(current), restoring: current.state === "done" } : null,
    done: items.filter((item) => item.state === "done" && item !== (run.state === "running" ? current : undefined)).map(named),
    pending: items.filter((item) => item.state === "queued").map(named),
    skipped: items
      .filter((item) => item.state === "skipped" || item.state === "cancelled")
      .map((item) => {
        const reason = item.code ?? item.state;
        const message = reason in CANNOT_UPDATE ? CANNOT_UPDATE[reason as CannotUpdate](run.targetVersion) : reason === "ahead" ? "Runs a newer version than this server." : reason === "cancelled" ? "Its update was cancelled." : updateFailure(reason);
        return { ...named(item), reason, message };
      }),
    stoppedBy: stopper
      ? {
          ...named(stopper),
          message: stopper.state === "not_returned" ? `It was told to switch to ${run.targetVersion} and did not come back within ${RETURN_DEADLINE_MS / 60_000} minutes.` : updateFailure(stopper.code),
        }
      : null,
  };
}
