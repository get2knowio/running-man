/**
 * Reconcile before anything starts (research R4). The decisions are `decide`;
 * everything here is its I/O, and the gate that stays shut until it is done.
 */
import { decide, type RunnerRecordView } from "../../shared/reconcile";
import { listCovers, listUsable, type ContainerItem, type ReconcileCause, type ReconcileRequest, type ReconcileResponse, type ReconcileResult } from "../../shared/protocol";
import type { ContactEpisode, InterruptionCause } from "../../shared/snapshot";
import { supportsReconcile } from "../../shared/version";
import { ENGINE_CHECK_EVERY_MS } from "../../shared/recovery";
import { hasOwnGates, LINUX_ARM64, methodOf, usesEngine, type OfferingArch } from "../../shared/offerings";
import { evaluateEngine, evaluateHost, type Verdict } from "../../shared/verification";
import { appendRunnerEvent, listRunnerEvents } from "../db/events";
import { appendHostEvent, listHostEvents } from "../db/host-events";
import {
  completeHostReconciliation,
  findEarlierPairings,
  getHost,
  recordHostReport,
  setContactLost,
  setHostOs,
  setReconcileState,
  storeHostFacts,
  type Host,
  type StoredCheck,
} from "../db/hosts";
import {
  completeReconciliation as closeReconciliation,
  createReconciliation,
  getReconciliation,
  latestReconciliation,
  recordDecisions,
  type ReconcileDecision,
} from "../db/reconciliations";
import { getRunner, isTerminal, listAllRunners, updateRunner, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import type { ListedRunner } from "../github/client";
import { applyLocalMaximum } from "./capacity";
import { AppError, securityEvent, type Core } from "./context";
import { applyVerdict } from "./hold";
import { archOfOffering, checksItself, engineHold, isLaunchable, judge, offeringState, offeringStates, primaryOffering } from "./offerings";
import { markInterrupted } from "./interrupted";
import {
  applyWorkerReport,
  endRunner,
  failUnlaunched,
  repoName,
  placeOf,
  retireRegistration,
} from "./lifecycle";
import { errorMessage } from "./log";
import { updateHold } from "./update";

export type GateReason =
  | "worker_update_required"
  | "reconciling"
  | "waiting_for_github"
  | "waiting_for_engine"
  | "check_pending"
  /** What runs this kind of runner on the host cannot answer now; the host's other kinds are not held by it. */
  | "method_unable"
  /** An engine offering whose gates the host has not measured true, or that it holds itself (013). Nothing is started for it. */
  | "offering_held"
  /** The host no longer reports the offering, or this release cannot launch it. */
  | "offering_unavailable"
  /** The host is held for an update of its worker (009 increment B). The operator's desired state is untouched. */
  | "updating";

const ARCH_NAME: Record<OfferingArch, string> = { arm64: "ARM64", x64: "x64" };

import { placeKey, type Where } from "../github/client";
import { isSingle } from "./targets";
import { listPlace } from "./listing";
/** Why nothing is being started, in words. They name no kind of machine: any host may be meant (FR-033). */
export const GATE_SENTENCES: Record<GateReason, string> = {
  worker_update_required: "The worker on this host must be updated before it can be given anything to start.",
  reconciling: "Reconciling: the host has not yet said what it has. Nothing will start until it has.",
  waiting_for_github: "Reconciling: waiting for GitHub to be reachable. Nothing will start until then.",
  waiting_for_engine: "Reconciling: waiting for the host to be able to list its containers. Nothing will start until then.",
  check_pending: "Waiting for this host to pass the native check of the runner image.",
  method_unable:
    "The host cannot reach what runs this kind of runner now, so it cannot say what it has of it. Nothing will start for it until it can; its runners are kept as they were last known, and the host's other kinds go on.",
  offering_held: "This kind of runner is held on the host: what must be true before a job is given a machine of its own there has not been measured true. Nothing will start for it until it has.",
  offering_unavailable: "The host does not offer this now. Nothing will start for it.",
  updating: "Held for an update of this host's worker. Nothing new starts here until it is back; what you asked for is kept.",
};

/** The sentence for one offering: the check is named by the architecture that offering was measured to have. */
export function gateSentence(reason: GateReason, offering: string = LINUX_ARM64): string {
  if (reason !== "check_pending") return GATE_SENTENCES[reason];
  return `Waiting for this host to pass the native ${ARCH_NAME[archOfOffering(offering)]} check of the runner image.`;
}

/** The offering a stored check was made for. One that names none was made by a worker that has only the one. */
export const checkOffering = (core: Pick<Core, "db">, host: Host): string => host.lastCheck?.offering ?? primaryOffering(core.db, host.id);

/**
 * The check stored for one offering of the host, and when: the latest check where it measured that
 * offering, else the one kept beside it. A check of one offering never answers for another (issue #59).
 */
export function checkOf(core: Pick<Core, "db">, host: Host, offering: string): (StoredCheck & { at: number }) | null {
  const last = host.lastCheck;
  if (!last) return null;
  if (checkOffering(core, host) === offering) return { imageRef: last.imageRef, facts: last.facts, trigger: last.trigger, at: host.lastCheckAt! };
  return last.also?.[offering] ?? null;
}

/**
 * The preflight that the gate asks for: of the configured image, and made since the host last
 * came back. Judged for the offering it measured. Without `offering`: the latest check, whichever it measured.
 */
export function preflight(core: Core, host: Host, offering: string = checkOffering(core, host)): { current: boolean; verdict: Verdict; offering: string } | null {
  const check = checkOf(core, host, offering);
  if (!check) return null;
  return {
    current: check.imageRef === getSettings(core.db).runnerImage && check.at >= (host.reconciledAt ?? Infinity),
    verdict: judge(offering, check.facts),
    offering,
  };
}

const wantedKey = (hostId: string, offering: string) => `checkof/${offering}:${hostId}`;

/**
 * Asks for one offering of the host to be checked again although it has a check: it was reported again, or
 * the operator released its hold. Remembered until that check arrives or the host reconciles, which asks
 * for every offering anyway; the caller says when (`requestCheck`).
 */
export function wantCheckOf(core: Core, hostId: string, offering: string): void {
  core.sent.set(wantedKey(hostId, offering), core.clock.now());
}

/** The check of this offering has arrived. */
export const checkArrived = (core: Core, hostId: string, offering: string): void => void core.sent.delete(wantedKey(hostId, offering));

/**
 * The offering the next check is asked for. The first, in the order reported, that this release can
 * launch and that has no check of the configured image since the host came back; where each has one, the
 * first that was asked to be checked again; then the one whose check failed longest ago (it is being
 * asked again); otherwise the one a measurement that names no offering is about. With one offering this
 * is always that offering.
 */
export function offeringToCheck(core: Core, host: Host): string {
  const checks = offeringStates(core.db, host.id)
    .filter(isLaunchable)
    .map((state) => ({ key: state.key, check: preflight(core, host, state.key), at: checkOf(core, host, state.key)?.at ?? 0, unasked: checksItself(state, checkOf(core, host, state.key)?.facts.measured) }));
  const unchecked = checks.find((entry) => !entry.check?.current);
  if (unchecked) return unchecked.key;
  const wanted = checks.find((entry) => core.sent.has(wantedKey(host.id, entry.key)));
  if (wanted) return wanted.key;
  // A kind whose separation is measured by stand-ins on a timer is measured again every few minutes, passing or held: the one longest ago first.
  const now = core.clock.now();
  // (Not one whose host tests every sandbox before it is given a runner: that host sends its check when it has made one.)
  const due = checks.filter((entry) => hasOwnGates(entry.key) && !entry.unasked && now - entry.at >= ENGINE_CHECK_EVERY_MS).sort((a, b) => a.at - b.at)[0];
  if (due) return due.key;
  const failed = checks.filter((entry) => !entry.check!.verdict.pass).sort((a, b) => a.at - b.at)[0];
  return failed?.key ?? primaryOffering(core.db, host.id);
}

/** Whether an offering other than this one still waits for its check, on a host that has been heard out. */
export const othersUnchecked = (core: Core, host: Host, offering: string): boolean =>
  host.reconcileState === "complete" &&
  host.reconciledAt !== null &&
  offeringStates(core.db, host.id).some(
    (state) => state.key !== offering && isLaunchable(state) && (!preflight(core, host, state.key)?.current || core.sent.has(wantedKey(host.id, state.key)))
  );

/** Why nothing may be started on this host at all, or null: 004's gate, for this host alone. */
export function hostGate(host: Host): GateReason | null {
  if (!supportsReconcile(host.workerVersion)) return "worker_update_required";
  if (host.reconcileState === "waiting_for_github" || host.reconcileState === "waiting_for_engine") return host.reconcileState;
  if (host.reconcileState !== "complete") return "reconciling";
  return null;
}

/**
 * Why nothing may be started for one offering of this host, or null. Per host, then per
 * offering: reconciled; the offering known and still reported; its check of this image passed
 * since the host came back. Without `offering`: the one a measurement that names none is about.
 */
export function launchGate(core: Core, host: Host, offering: string = primaryOffering(core.db, host.id)): GateReason | null {
  const gate = hostGate(host);
  if (gate) return gate;
  if (updateHold(core, host.id)) return "updating";
  const state = offeringState(core.db, host.id, offering);
  if (!state || state.known === null || state.reported.withdrawnAt !== null) return "offering_unavailable";
  if (methodUnable(host, offering)) return "method_unable";
  // What the host measures now, at every report: a setting turned unsafe since the check holds at once.
  if (engineHold(core.db, host, state) !== null) return "offering_held";
  const check = preflight(core, host, offering);
  return check?.current && check.verdict.pass ? null : "check_pending";
}

/** Whether the host said, with its latest list, that the launch method of this offering could not answer (issue #59). */
export const methodUnable = (host: Pick<Host, "inventory">, offering: string): boolean =>
  (host.inventory?.unable ?? []).includes(methodOf(offering));

/** Whether what the host says now can be relied on: it has been reconciled with, or cannot be. */
export const isSettled = (host: Host) => host.reconcileState === "complete" || !supportsReconcile(host.workerVersion);

/** Recorded once per episode. Lost again before it was reconciled, the host has to begin again. */
export function noteContactLost(core: Core, host: Host): void {
  if (host.lastSeenAt === null) return;
  if (host.contactLostAt !== null) {
    if (host.reconcileState === "required") return;
    setReconcileState(core.db, host.id, "required");
    core.bus.publish();
    return;
  }
  setContactLost(core.db, host.id, host.lastSeenAt);
  appendHostEvent(core.db, host.id, "contact_lost", core.clock.now(), { lastSeenAt: host.lastSeenAt });
  core.log.warn("host_contact_lost", { hostId: host.id });
  core.bus.publish();
}

const INTERRUPTION: Record<ReconcileCause, InterruptionCause> = {
  start: "worker_restart",
  wake: "mac_sleep",
  contact_restored: "container_lost",
  engine_restored: "engine_restart",
  engine_stopped: "engine_stopped",
  server_requested: "container_lost",
};

function episodeCause(core: Core, host: Host, cause: ReconcileCause): ContactEpisode["cause"] {
  if (cause === "wake") return "wake";
  if (cause === "contact_restored") return "network";
  if (cause === "start") return "worker_restart";
  if (cause === "engine_restored" || cause === "engine_stopped") return "engine_restart";
  const restarted = listHostEvents(core.db, host.id, { since: host.contactLostAt! }).some((e) => e.type === "server_started");
  return restarted ? "server_restart" : "unknown";
}

/** The host has reported that this runner's container ended. */
export const hasExited = (core: Core, runnerId: string) =>
  listRunnerEvents(core.db, runnerId).some((e) => e.type === "container_exited");

/** An episode has one return, however many rounds it takes to reconcile. */
function returnNoted(core: Core, host: Host): boolean {
  const last = listHostEvents(core.db, host.id, { since: host.contactLostAt! }).findLast(
    (e) => e.type === "contact_lost" || e.type === "contact_restored"
  );
  return last?.type === "contact_restored";
}

function recordView(
  core: Core,
  runner: Runner,
  listedRepoId: number | null,
  listedTargets: ReadonlySet<string> = new Set(),
  inventory?: { ok: boolean; unable?: string[] }
): RunnerRecordView {
  return {
    // Said only where a method could not be listed: everywhere else the list speaks for all or for none, as before.
    ...(inventory?.unable?.length ? { listed: listCovers(inventory, runner.executionMethod) } : {}),
    id: runner.id,
    name: runner.name,
    hostId: runner.hostId,
    githubRunnerId: runner.githubRunnerId,
    inListedRepo: typeof placeOf(core, runner) === "string" ? runner.repoId === listedRepoId : runner.targetId !== null && listedTargets.has(runner.targetId),
    claimed: runner.launchClaimedAt !== null,
    ...(runner.scaleSetId !== null ? { scaleSet: true } : {}),
    state: runner.state,
    stopRequested: runner.stopRequestedAt !== null,
    // One that GitHub has seen online did start, even if the worker died before it could say so.
    containerStarted:
      runner.state === "waiting" ||
      runner.state === "busy" ||
      (runner.state === "starting" &&
        listRunnerEvents(core.db, runner.id).some((e) => e.type === "container_started" || e.type === "adopted")),
    hadJob: runner.state === "busy" || runner.jobId !== null,
    withdrawn: runner.registrationRetired === true,
    containerRemoved: runner.containerRemoved,
  };
}

/** A runner whose container is not there any more, and how it came to that. */
async function endLost(core: Core, runnerId: string, exit: ContainerItem | undefined, cause: InterruptionCause): Promise<void> {
  const runner = getRunner(core.db, runnerId)!;
  if (isTerminal(runner.state)) return;
  // The host has said how it ended. GitHub may still be catching up, and the reconciler asks again.
  if (hasExited(core, runnerId)) return;
  if (exit?.exitCode !== undefined && exit.exitCode !== null) {
    return applyWorkerReport(core, runnerId, { type: "container_exited", exitCode: exit.exitCode }, cause);
  }
  await markInterrupted(core, runnerId, cause);
  const after = getRunner(core.db, runnerId)!;
  if (after.jobConclusion === "success") return endRunner(core, runnerId, "finished", null);
  return endRunner(
    core,
    runnerId,
    "failed",
    after.jobInterruptedAt !== null
      ? "container_lost: The host no longer has the container, and its job did not finish."
      : "container_lost_while_offline: The host no longer has the container."
  );
}

function inventoryReport(core: Core, host: Host, request: { inventoryOk: boolean; unable?: string[]; containers: ContainerItem[] }) {
  const running = request.containers.filter((c) => c.state === "running").map((c) => c.runnerId);
  const current = getHost(core.db, host.id)!;
  recordHostReport(
    core.db,
    host.id,
    {
      maxRunners: current.maxRunners,
      inventory: {
        ok: request.inventoryOk,
        runners: [...new Set(running)].map((runnerId) => ({ runnerId, container: "running" as const })),
        ...(request.unable?.length ? { unable: request.unable } : {}),
      },
      engine: null,
    },
    core.clock.now()
  );
  const now = core.clock.now();
  for (const runnerId of running) {
    if (getRunner(core.db, runnerId)?.hostId === host.id) updateRunner(core.db, runnerId, { lastConfirmedAt: now }, now);
  }
}

/**
 * The primary repository's runners as GitHub lists them. `null`: GitHub did not answer, and the host waits.
 * `inaccessible`: GitHub says the App cannot see the repository; that is an answer, nothing of it is listed,
 * and the host is not kept waiting for a GitHub that is in fact reachable.
 */
function listing(core: Core): Promise<{ runners: ListedRunner[] | null; inaccessible: boolean }> {
  const repo = getSettings(core.db).repo;
  if (!repo) return Promise.resolve({ runners: [], inaccessible: false });
  return listPlace(core, repo.fullName, (answer) =>
    answer.ok ? { runners: answer.runners, inaccessible: false } : answer.failure === "inaccessible" ? { runners: [], inaccessible: true } : { runners: null, inaccessible: false }
  );
}

export async function beginReconciliation(core: Core, host: Host, request: ReconcileRequest): Promise<ReconcileResponse> {
  const now = core.clock.now();
  // Another round of one that is still open: why the host came back has not changed.
  const previous = latestReconciliation(core.db, host.id);
  const continued =
    request.cause === "server_requested" &&
    previous?.sessionId === request.sessionId &&
    (previous.state === "in_progress" || previous.state === "waiting_for_github");
  const reportedCause = continued ? (previous.cause as ReconcileCause) : request.cause;
  const cause = INTERRUPTION[reportedCause];
  storeHostFacts(core.db, host.id, request, now);
  applyLocalMaximum(core, host, request.maxRunners);
  noteHostOs(core, host, request.host);
  inventoryReport(core, host, request);
  if (host.workerVersion !== request.workerVersion) {
    appendHostEvent(core.db, host.id, "worker_version_changed", now, { from: host.workerVersion, to: request.workerVersion });
  }
  if (host.contactLostAt !== null && !returnNoted(core, host)) {
    appendHostEvent(core.db, host.id, "contact_restored", now, {
      offlineMs: now - host.contactLostAt,
      cause: episodeCause(core, host, reportedCause),
      causeSource: "mac",
    });
  }
  const record = createReconciliation(
    core.db,
    { hostId: host.id, sessionId: request.sessionId, cause: reportedCause, inventoryOk: listUsable({ ok: request.inventoryOk, unable: request.unable }) },
    now
  );
  setReconcileState(core.db, host.id, "in_progress", request.sessionId);
  forgetSent(core, host.id);
  core.bus.publish();
  const superseded = () => {
    if (getReconciliation(core.db, record.id)!.state === "superseded") {
      throw new AppError(409, "superseded", "A newer reconciliation of this host has begun.");
    }
  };

  // What happened while nobody could be told comes first.
  let journalAccepted = 0;
  for (const entry of request.journal) {
    if (getRunner(core.db, entry.runnerId)?.hostId !== host.id) continue;
    await applyWorkerReport(core, entry.runnerId, entry.event, cause);
    journalAccepted++;
  }

  const primary = await listing(core);
  let listed = primary.runners;
  superseded();
  const runners = listAllRunners(core.db);
  const single = isSingle(core);
  // What the App cannot see is not listed: nothing is concluded about those registrations.
  const listedRepoId = !primary.inaccessible && (single || listed !== null) ? (getSettings(core.db).repo?.id ?? null) : null;
  // Runners of other targets (0.7.0) are listed where they are registered. A place that does not answer
  // leaves its own runners unlisted, which permits nothing about them, and holds up no other place.
  const listedTargets = new Set<string>();
  if (!single) {
    const places = new Map<string, { where: Where; targetId: string }>();
    for (const runner of runners) {
      if (runner.hostId !== host.id || runner.targetId === null || runner.registrationRetired === true) continue;
      const where = placeOf(core, runner);
      if (typeof where !== "string") places.set(placeKey(where), { where, targetId: runner.targetId });
    }
    const merged: ListedRunner[] = [...(listed ?? [])];
    let answered = listed !== null;
    for (const { where, targetId } of places.values()) {
      const answer = await listPlace(core, where);
      if (answer.ok) {
        merged.push(...answer.runners);
        listedTargets.add(targetId);
      }
      // A refusal is an answer about that place; only silence from every place keeps the host waiting.
      if (answer.ok || answer.failure === "inaccessible") answered = true;
    }
    superseded();
    if (answered) listed = merged;
  }
  const earlierHostIds = findEarlierPairings(core.db, host.hardwareIdHash);
  const decisions = decide({
    hostId: host.id,
    earlierHostIds,
    records: runners.map((runner) => recordView(core, runner, listedRepoId, listedTargets, { ok: request.inventoryOk, unable: request.unable })),
    inventory: { ok: request.inventoryOk, containers: request.containers, networks: request.networks },
    listing: listed,
    launching: request.launching,
  });

  const log: ReconcileDecision[] = decisions.items.map((item) => ({
    ...item,
    item: request.containers.some((c) => c.runnerId === item.runnerId) ? "container" : "network",
    done: item.action === "remove" ? null : true,
  }));

  for (const runnerId of decisions.cancel) {
    const runner = getRunner(core.db, runnerId)!;
    if (runner.state === "requested" || runner.state === "verifying") {
      failUnlaunched(core, runnerId, "launch_abandoned: The launch had not been claimed when the host reported back.");
    } else {
      updateRunner(core.db, runnerId, { containerRemoved: true }, core.clock.now());
      await endRunner(core, runnerId, "failed", "launch_interrupted: The host has no container for this launch.");
    }
    appendRunnerEvent(core.db, runnerId, "launch_cancelled", core.clock.now(), { reason: "reconciliation" });
    log.push({ runnerId, item: "launch", action: "cancel", reason: "not in progress on the host", done: true });
  }

  for (const entry of decisions.end) {
    if (entry.why === "registration_gone") {
      await markInterrupted(core, entry.runnerId, cause);
      if (getRunner(core.db, entry.runnerId)!.jobConclusion === "success") await endRunner(core, entry.runnerId, "finished", null);
      else await endRunner(core, entry.runnerId, "failed", "runner_lost: GitHub no longer has this runner.");
    } else {
      const exit = request.containers.find((c) => c.runnerId === entry.runnerId && c.state === "exited");
      await endLost(core, entry.runnerId, exit, cause);
    }
    log.push({ runnerId: entry.runnerId, item: "launch", action: "end", reason: entry.why, done: true });
  }

  const handled = new Set([...decisions.cancel, ...decisions.end.map((e) => e.runnerId)]);
  for (const runnerId of decisions.withdraw) {
    const done = handled.has(runnerId) ? getRunner(core.db, runnerId)!.registrationRetired === true : await withdrawEnded(core, runnerId);
    log.push({ runnerId, item: "registration", action: "withdraw", reason: "the runner has ended", done });
  }

  superseded();
  const state = listed === null ? "waiting_for_github" : "in_progress";
  if (listed === null) setReconcileState(core.db, host.id, "waiting_for_github");
  recordDecisions(core.db, record.id, { state, decisions: log, unrecognised: decisions.unrecognised });
  core.log.info("reconcile_started", { hostId: host.id, cause: reportedCause, state });
  core.bus.publish();
  return {
    reconciliationId: record.id,
    state: state === "in_progress" && !listUsable({ ok: request.inventoryOk, unable: request.unable }) ? "waiting_for_engine" : state,
    decisions: decisions.items,
    cancelled: decisions.cancel,
    journalAccepted,
  };
}

/** An ended runner GitHub still lists. One it says is busy is left and asked about again. */
async function withdrawEnded(core: Core, runnerId: string): Promise<boolean> {
  const runner = getRunner(core.db, runnerId)!;
  updateRunner(core.db, runnerId, { registrationRetired: false }, core.clock.now());
  if (runner.githubRunnerId === null) return retireRegistration(core, runnerId);
  try {
    if ((await core.github.retireIdleRunner(placeOf(core, runner), runner.githubRunnerId)) === "busy") return false;
  } catch (error) {
    core.log.warn("retirement", { runnerId, outcome: "unknown", error: errorMessage(error) });
    return false;
  }
  updateRunner(core.db, runnerId, { registrationRetired: true }, core.clock.now());
  appendRunnerEvent(core.db, runnerId, "cleanup_registration", core.clock.now(), { retired: true });
  return true;
}

export async function completeReconciliation(core: Core, host: Host, id: string, result: ReconcileResult): Promise<void> {
  const record = getReconciliation(core.db, id);
  if (!record) throw new AppError(404, "unknown_reconciliation", "No such reconciliation.");
  if (record.hostId !== host.id) throw new AppError(403, "wrong_host", "That reconciliation belongs to another host.");
  const open = record.state === "in_progress" || record.state === "waiting_for_github";
  if (!open) {
    securityEvent(core, "reconcile_replayed", { hostId: host.id, detail: { reconciliationId: id } });
    throw new AppError(409, "superseded", "That reconciliation is no longer open.");
  }
  // The server restarted, or contact was lost again, since this one began.
  const outdated = () => {
    if (getHost(core.db, host.id)!.reconcileState !== "required") return;
    throw new AppError(409, "superseded", "The host has to be reconciled with again.");
  };
  outdated();

  inventoryReport(core, host, result);
  const present = new Set([...result.containers].map((c) => c.runnerId));
  const cause = INTERRUPTION[record.cause as ReconcileCause];
  // A list that is whole but for a method that could not answer concludes nothing about that method's runners:
  // they are neither confirmed gone nor declared lost, and are settled when the method answers again.
  const list = { ok: result.inventoryOk, unable: result.unable };
  const covered = (runnerId: string) => {
    const runner = getRunner(core.db, runnerId);
    return runner ? listCovers(list, runner.executionMethod) : result.inventoryOk;
  };
  const decisions = record.decisions.map((decision) =>
    decision.action === "remove" ? { ...decision, done: covered(decision.runnerId) && !present.has(decision.runnerId) } : decision
  );

  if (listUsable(list)) {
    const now = core.clock.now();
    for (const decision of decisions) {
      const runner = getRunner(core.db, decision.runnerId);
      if (!runner || decision.action !== "remove" || !covered(runner.id)) continue;
      if (!decision.done) updateRunner(core.db, runner.id, { containerRemoved: false }, now);
      // Removed because the operator stopped it: the runner ends now.
      else if (!isTerminal(runner.state) && runner.stopRequestedAt !== null) {
        await applyWorkerReport(core, runner.id, { type: "container_exited", exitCode: 137 }, "operator_stop");
      }
    }
    // Measured: what is not listed is gone.
    const pairings = new Set([host.id, ...findEarlierPairings(core.db, host.hardwareIdHash)]);
    for (const runner of listAllRunners(core.db)) {
      if (!pairings.has(runner.hostId) || runner.containerRemoved === true || present.has(runner.id)) continue;
      if (!listCovers(list, runner.executionMethod)) continue;
      if (!isTerminal(runner.state) && !hasExited(core, runner.id)) continue;
      updateRunner(core.db, runner.id, { containerRemoved: true, cleanupRequestedAt: null }, core.clock.now());
      appendRunnerEvent(core.db, runner.id, "cleanup_container", core.clock.now(), { removed: true });
    }
    // A container said to be kept that is not there after all. A launch that so far
    // has only its network has lost nothing.
    for (const decision of decisions) {
      if (decision.action !== "keep" || decision.item !== "container" || present.has(decision.runnerId) || !covered(decision.runnerId)) continue;
      await endLost(core, decision.runnerId, undefined, cause);
    }
  }

  if (getReconciliation(core.db, id)!.state === "superseded") {
    throw new AppError(409, "superseded", "A newer reconciliation of this host has begun.");
  }
  outdated();
  // Without a list to begin with, nothing was concluded from what is missing and nothing was adopted.
  if (!record.inventoryOk || !listUsable(list)) {
    setReconcileState(core.db, host.id, "waiting_for_engine");
    core.bus.publish();
    return;
  }
  // GitHub has not been heard: the gate stays shut and the reconciler asks for another round.
  if (record.state === "waiting_for_github") return;

  const now = core.clock.now();
  if (!closeReconciliation(core.db, id, decisions, now)) throw new AppError(409, "superseded", "That reconciliation is no longer open.");
  completeHostReconciliation(core.db, host.id, now);
  const count = (action: ReconcileDecision["action"], done = false) =>
    decisions.filter((d) => d.action === action && (!done || d.done)).length;
  appendHostEvent(core.db, host.id, "reconciled", now, {
    reconciliationId: id,
    kept: count("keep"),
    ended: count("end"),
    interrupted: listAllRunners(core.db).filter((r) => r.hostId === host.id && (r.jobInterruptedAt ?? 0) >= record.startedAt).length,
    removed: count("remove", true),
    withdrawn: count("withdraw", true),
    cancelled: count("cancel"),
    left: count("leave"),
  });
  core.log.info("reconcile_completed", { hostId: host.id, cause: record.cause });
  applyMachineVerdict(core, getHost(core.db, host.id)!);
  core.bus.publish();
  core.kick();
}

/** The host and engine as just measured. A failure holds before a single launch is tried, for each offering it concerns. */
export function applyMachineVerdict(core: Core, host: Host): void {
  const facts = core.db.query<{ host_facts: string | null }, [string]>("SELECT host_facts FROM hosts WHERE id = ?").get(host.id)!;
  if (!facts.host_facts || !host.engine) return;
  for (const state of offeringStates(core.db, host.id)) {
    if (state.known === null || state.reported.withdrawnAt !== null) continue;
    const machine = evaluateHost(JSON.parse(facts.host_facts), [], state.known.arch);
    // The engine says nothing of an offering that is not started with it.
    const engine = usesEngine(state.key) ? evaluateEngine(host.engine.facts, host.engine.errors, state.known.arch) : null;
    const failed = [machine, ...(engine ? [engine] : [])].find((verdict) => !verdict.pass);
    const reasons = failed ? [{ check: "host" as const, code: failed.code!, observed: failed.observed, message: failed.message }] : [];
    // Passing releases an architecture hold only: the image was not looked at.
    applyVerdict(core, host, state.key, { pass: !failed, reasons }, checkOf(core, host, state.key)?.facts.image.id ?? null);
  }
}

/** What the host's own operating system was measured to be, stored once it says. Never taken from a name. */
export function noteHostOs(core: Core, host: Host, facts: { os?: string | null } | null | undefined): void {
  const os = facts?.os;
  if ((os === "linux" || os === "darwin") && os !== host.os) setHostOs(core.db, host.id, os);
}

/** The resend throttle of this host's commands only: a reconciliation of one host says nothing of another's. */
function forgetSent(core: Core, hostId: string): void {
  for (const key of [...core.sent.keys()]) {
    const id = key.slice(key.indexOf(":") + 1);
    if (id === hostId || getRunner(core.db, id)?.hostId === hostId) core.sent.delete(key);
  }
}
