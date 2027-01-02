/**
 * What the dashboard is shown: every host that has registered, each with its offerings, its
 * counts and its own account of what happened (008 data-model.md "Dashboard snapshot").
 * Nothing here is decided for one host from another's state. No field carries a credential.
 */
import { GITHUB_WEB_HOST, githubPage } from "../../shared/github-url";
import { cloudSummary, type PoolFacts } from "./cloud-view";
import { heartbeatView } from "./heartbeat";
import { landscapeView } from "./landscape";
import { installationsSummary } from "./installations";
import { heldBack, holdReason, type HoldCode } from "../../shared/capacity";
import { agreement, countsView, jobResult, poolStatus, runnerDisplay, runnerOutcome } from "../../shared/display";
import { hasOwnGates, isReservedLabel, labelsOf, methodOf, usesEngine } from "../../shared/offerings";
import { listCovers } from "../../shared/protocol";
import { isPullRefused, PULL_REFUSED_FIX } from "../../shared/runner-image";
import { guidanceFor, PERMISSION_LINK, WHAT_TO_DO, whatToDo, type ReasonCode } from "../../shared/reasons";
import { macosLines } from "../../shared/macos";
import { engineView, type EngineView, type OfferingHold } from "../../shared/separation";
import { ownsRegistration, looksLikeOurs } from "../../shared/reconcile";
import { OFFLINE_WITHDRAW_MS } from "../../shared/recovery";
import type {
  CapacityView,
  CountsView,
  HostView,
  InterruptionView,
  OfferingView,
  RevocationView,
  RunnerRecord,
  RunnerView,
  SharedLabelView,
  Snapshot,
  Unrecognised,
} from "../../shared/snapshot";
import { supportsReconcile, VERSION } from "../../shared/version";
import { getCapacity, listCapacityEvents, type Capacity } from "../db/capacity";
import { listRunnerEvents } from "../db/events";
import { contactEpisodes, listHostEvents } from "../db/host-events";
import { countActiveHosts, getHost, HOST_CEILING, isInContact, listActiveHosts, listRevokedHosts, type Host } from "../db/hosts";
import { latestReconciliation } from "../db/reconciliations";
import {
  getRunner,
  isTerminal,
  listAllRunners,
  listEndedRunners,
  listHostRunners,
  listSlotRunners,
  type Runner,
} from "../db/runners";
import { getSettings } from "../db/settings";
import type { AccessRefusal } from "./access";
import { drainPlaces, engineVerdict, whereMaximumIsSet } from "./capacity";
import { listingTrouble } from "./listing";
import { waitingSelfHosted } from "./demand";
import type { Core } from "./context";
import { needsAttention, RESTORABLE, targetText, throughText } from "../../shared/targets";
import type { NotServedView, TargetView } from "../../shared/snapshot";
import { jobSeen } from "../db/jobs";
import { getTarget, listRepositories, listTargets, reachedThrough, targetOfRepo } from "../db/targets";
import { listActiveRunners } from "../db/runners";
import { groupMoveOf, isPrimaryTarget, isSingle, placeOfTarget, targetStatus } from "./targets";
import { askedInAll } from "../../shared/allocation";
import { ofScaleSet } from "./scale-set-runners";
import { placeOf, repoName } from "./lifecycle";
import { placeKey, type ListedRunner, type Where } from "../github/client";
import { engineHold, engineHoldNote, holdTextOf, hostMaximum, isLaunchable, offeringStates, sharesOf, toDemand, type OfferingState } from "./offerings";
import { checkOf, checkOffering, GATE_SENTENCES, gateSentence, hostGate, launchGate, preflight } from "./reconcile";
import { leftAtGitHubView } from "./scale-set-off";
import { scaleSetsView } from "./scale-set-view";
import { getScaleSet } from "../db/scale-sets";
import { holdPhaseOf, holdSentenceOf, runView, updateHold, workerView } from "./update";

const RECENT_LIMIT = 20;
const RECENT_CHANGES = 10;

/**
 * Where to look for a run that is not known. A runner of an organization's group has no repository of its own
 * (its name is empty until its job is found): the link then goes to the organization, never to an address
 * with no repository in it.
 */
function runsUrlOf(core: Core, runner: Runner): string {
  const repository = runner.jobRepoFullName || repoName(core, runner);
  if (repository) return `https://github.com/${repository}/actions`;
  const account = runner.targetId === null ? null : (getTarget(core.db, runner.targetId)?.account ?? null);
  return account ? `https://github.com/${account}` : "https://github.com";
}

function interruption(core: Core, runner: Runner): InterruptionView | null {
  if (runner.jobInterruptedAt === null && !runner.jobMayBeInterrupted) return null;
  const run: InterruptionView["run"] =
    runner.jobRunId !== null
      ? { known: true, runId: runner.jobRunId, jobId: runner.jobId, url: runner.jobUrl, conclusion: runner.jobConclusion }
      : { known: false, runsUrl: runsUrlOf(core, runner) };
  return {
    interrupted: runner.jobInterruptedAt !== null,
    cause: runner.interruptionCause,
    at: runner.jobInterruptedAt,
    run,
  };
}

export function runnerView(core: Core, runner: Runner): RunnerView {
  const enabled = getCapacity(core.db, runner.hostId, runner.offering).enabled;
  const display = runnerDisplay(runner, { enabled });
  const host = getHost(core.db, runner.hostId);
  const cleanupLeft = isTerminal(runner.state) && (runner.containerRemoved === false || runner.registrationRetired === false);
  return {
    id: runner.id,
    name: runner.name,
    state: runner.state,
    stateReason: runner.stateReason,
    contactLost: runner.contactLost,
    hostId: runner.hostId,
    hostName: host?.name ?? "unknown",
    repoFullName: runner.repoFullName,
    labels: runner.labels,
    offering: runner.offering,
    runnerOs: runner.runnerOs,
    runnerArch: runner.runnerArch,
    executionMethod: runner.executionMethod,
    imageRef: runner.imageRef,
    imageId: runner.imageId,
    imageDigest: runner.imageDigest,
    createdAt: runner.createdAt,
    updatedAt: runner.updatedAt,
    endedAt: runner.endedAt,
    stopRequestedAt: runner.stopRequestedAt,
    containerRemoved: runner.containerRemoved,
    registrationRetired: runner.registrationRetired,
    display,
    stateChangedAt: runner.stateChangedAt,
    startCause: runner.startCause,
    retireRequestedAt: runner.retireRequestedAt,
    retireReason: runner.retireReason,
    target: targetOfRunner(core, runner),
    jobFrom: jobFromOf(core, runner),
    processExitCode: runner.processExitCode,
    outcome: runnerOutcome(runner),
    whatToDo: cleanupLeft
      ? `Use Retry cleanup. If it keeps failing, check the GitHub connection and run \`docker rm -f ${runner.name}\` on the host.`
      : runner.state === "failed"
        ? whatToDo(runner.stateReason, host?.os)
        : null,
    job: jobResult(runner),
    interruption: interruption(core, runner),
    lastConfirmedAt: runner.lastConfirmedAt,
    adopted: runner.adoptedAt !== null,
  };
}

function reconcileView(core: Core, host: Host): HostView["reconcile"] {
  const state = host.reconcileState === "waiting_for_engine" ? "in_progress" : host.reconcileState;
  // The host's own gate first; then that of what it offers, so that a check still under way is said.
  const launchable = offeringStates(core.db, host.id).filter(isLaunchable);
  const gate = hostGate(host) ?? launchable.map((offering) => launchGate(core, host, offering.key)).find((reason) => reason !== null && reason !== "offering_held") ?? null;
  const pending = gate === "check_pending" ? launchable.find((offering) => launchGate(core, host, offering.key) === "check_pending") : undefined;
  return {
    state,
    reason: gate ? gateSentence(gate, pending?.key) : null,
    since: host.contactLostAt ?? latestReconciliation(core.db, host.id)?.startedAt ?? null,
  };
}

function lastCheck(core: Core, host: Host): HostView["lastCheck"] {
  if (!host.lastCheck) return null;
  // The machine's own block shows the check of its containers: their image, its user. An engine kind's check is
  // of another thing altogether, is shown with that kind, and is made again by itself while the kind is held —
  // it must not stand here as "the host's last check failed". Only where the host has no other check is it shown.
  const latest = checkOffering(core, host);
  const others = hasOwnGates(latest) ? Object.entries(host.lastCheck.also ?? {}).filter(([key]) => !hasOwnGates(key)) : [];
  const offering = others.sort((a, b) => b[1].at - a[1].at)[0]?.[0] ?? latest;
  return checkView(core, host, offering);
}

/** The latest check of one offering of the host, judged for that offering; null when it has none. */
function checkView(core: Core, host: Host, offering: string): HostView["lastCheck"] {
  const check = preflight(core, host, offering);
  const stored = checkOf(core, host, offering);
  if (!check || !stored) return null;
  return {
    pass: check.verdict.pass,
    imageRef: stored.imageRef,
    imageId: stored.facts.image.id,
    imageUser: stored.facts.image.user ?? null,
    at: stored.at,
    reasons: check.verdict.reasons.map((r) => `${r.code}: ${r.message}`),
    stale: stored.at < (host.reconciledAt ?? Infinity),
  };
}

function architecture(core: Core, host: Host): HostView["architecture"] {
  // The latest runner that passed: measured on this host, never read from a label or name.
  const passed = listHostRunners(core.db, host.id)
    .filter((r) => r.verification?.verdict.pass && r.launchClaimedAt !== null)
    .at(-1);
  const measured = passed?.verification!.facts.host.unameM;
  if (passed && measured) {
    return { value: measured, source: "runner_verification", verifiedAt: passed.launchClaimedAt!, runnerId: passed.id };
  }
  return { value: host.hwArch, source: "pairing", verifiedAt: host.pairedAt };
}

/** The measured architectures of what a host offers and this release can run. Never read from a label or a name. */
const offeredArchs = (core: Core, host: Host): string[] =>
  offeringStates(core.db, host.id)
    .filter((state) => state.known !== null && state.reported.withdrawnAt === null)
    .map((state) => state.known!.arch);

/** Each extra label of a host against every other host that carries it (FR-075). */
function sharedLabels(core: Core, host: Host): SharedLabelView[] {
  const hosts = listActiveHosts(core.db);
  return host.extraLabels.map((label) => {
    const key = label.toLowerCase();
    const holders = hosts.filter((candidate) => candidate.extraLabels.some((extra) => extra.toLowerCase() === key));
    const architectures = [...new Set(holders.flatMap((holder) => offeredArchs(core, holder)))].sort();
    return {
      label,
      others: holders.filter((holder) => holder.id !== host.id).map((holder) => ({ hostId: holder.id, name: holder.name })),
      architectures,
      mixedArchitectures: architectures.length > 1,
    };
  });
}

export function hostView(core: Core, host: Host): HostView {
  const verdict = engineVerdict(core, host);
  const states = offeringStates(core.db, host.id);
  const shares = sharesOf(host, states);
  // Worked out once for the host's counts and its recovery panel; with one repository they read its listing as before.
  const stray = isSingle(core) ? undefined : unrecognisedRegistrations(core);
  return {
    id: host.id,
    name: host.name,
    deploymentLabel: host.deploymentLabel,
    extraLabels: host.extraLabels,
    reservedLabels: [host.deploymentLabel, ...host.extraLabels].filter(isReservedLabel),
    sharedLabels: sharedLabels(core, host),
    kind: host.kind,
    os: host.os,
    maximum: { value: hostMaximum(host), setOn: "host", known: host.maxRunners !== null },
    offerings: states.map((state) => offeringView(core, host, state, shares.get(state.key) ?? 0, states.filter((other) => other.known !== null).length > 1)),
    counts: counts(core, host, stray),
    recovery: { contactEpisodes: contactEpisodes(core.db, host.id), unrecognised: unrecognised(core, host, stray) },
    worker: workerView(core, host),
    displayName: host.displayName,
    model: host.model,
    chip: host.chip,
    osVersion: host.osVersion,
    hwArch: host.hwArch,
    workerVersion: host.workerVersion,
    pairedAt: host.pairedAt,
    lastSeenAt: host.lastSeenAt,
    inContact: isInContact(host, core.clock.now()),
    maxRunners: hostMaximum(host),
    maxRunnersKnown: host.maxRunners !== null,
    architecture: architecture(core, host),
    engine: {
      available: verdict?.pass ?? null,
      observed: verdict?.observed ?? null,
      reason: verdict && !verdict.pass ? verdict.message : null,
      reportedAt: host.engineReportedAt,
    },
    perRunner: host.engine?.perRunner ?? null,
    reserved: host.engine?.reserved ?? null,
    reconcile: reconcileView(core, host),
    lastCheck: lastCheck(core, host),
    isolation: host.isolation,
  };
}

function offeringView(core: Core, host: Host, state: OfferingState, share: number, several = false): OfferingView {
  const { reported } = state;
  return {
    offering: state.key,
    os: reported.os,
    arch: reported.arch,
    method: reported.method,
    labels: labelsOf(state.key, host.deploymentLabel, host.extraLabels),
    known: state.known !== null,
    withdrawnAt: reported.withdrawnAt,
    offeringMax: reported.offeringMax,
    source: reported.source,
    capacity: state.known === null ? null : capacityView(core, host, state, share),
    ...(state.known?.kind === "engine" ? { engine: engineView(reported.measured, heldView(core, host, state)) } : {}),
    ...(state.known?.kind === "guest" ? { guest: { hold: heldView(core, host, state), lines: macosLines(reported.measured) } } : {}),
    // A host with several kinds keeps a check per kind, and its list may cover one kind and not another (issue #59):
    // each kind says its own. With one kind the host's `lastCheck` and `counts` are that kind's, and nothing is added.
    ...(several && state.known !== null
      ? {
          own: {
            check: host.lastCheck ? checkView(core, host, state.key) : null,
            counts: counts(core, host, [], state.key),
            cannotAsk: host.inventory !== null && !listCovers(host.inventory, methodOf(state.key)),
          },
        }
      : {}),
  };
}

/** A hold of an engine offering, in words: what it is, and the command that puts it right. */
function heldView(core: Core, host: Host, state: OfferingState): EngineView["hold"] {
  const hold = engineHold(core.db, host, state);
  if (hold === null) return null;
  // With the note the host sent, as the worker says it: one note means the test passed and only its clean-up did not.
  const { sentence, fix } = holdTextOf(state.key, hold.code, engineHoldNote(state, hold));
  return { code: hold.code, sentence, fix, detail: hold.detail };
}

/** What a drain has not yet had confirmed, in words (research R6). */
function waitingFor(core: Core, host: Host, offering: string, slots: Runner[]): string[] {
  const waiting: string[] = [];
  for (const runner of slots) {
    if (isTerminal(runner.state)) waiting.push(`the host to confirm that the container of ${runner.name} is gone`);
    else if (runner.state === "busy" && runner.registrationRetired === true) {
      waiting.push(`${runner.name}, which the host says may be running a job (Stop it if it is not)`);
    } else if (runner.state === "busy") waiting.push(`the job running on ${runner.name}`);
    else waiting.push(`${runner.name} to be withdrawn`);
  }
  if (listHostRunners(core.db, host.id, offering).some((r) => isTerminal(r.state) && r.registrationRetired !== true)) {
    waiting.push("GitHub to remove a runner registration");
  }
  // Runners of other accounts are confirmed gone by their own account's listing: one that GitHub refuses or does not answer for holds the drain.
  const requestedAt = getCapacity(core.db, host.id, offering).drainRequestedAt;
  for (const place of requestedAt === null ? [] : drainPlaces(core, host.id, offering, requestedAt)) {
    const trouble = listingTrouble(core, place.where);
    if (!trouble) continue;
    waiting.push(
      trouble.failure === "inaccessible"
        ? `GitHub to let the runners of ${place.account} be listed: its App cannot see them, so they are not confirmed gone`
        : `GitHub to answer for ${place.account}: until it does, its runners are not confirmed gone`
    );
  }
  if (host.maxRunners === null) waiting.push("this host's worker to be updated: it cannot confirm that nothing is left");
  else if (!listCovers(host.inventory, methodOf(offering)) && host.inventory !== null) waiting.push("the host to be able to list its containers");
  if (!waiting.length) waiting.push("GitHub and the host to confirm that nothing is left");
  return waiting;
}

const HOLDS: Record<HoldCode, string> = {
  host_offline: "Nothing will start until the host is back in contact.",
  reconciling: "Nothing will start until this host has reconciled and passed its check.",
  needs_action: "Nothing will start until the cause is fixed and you choose Retry now.",
  engine_unavailable: "The container engine on the host is not available (engine_unavailable).",
  access_unavailable: "The GitHub connection has not yet been confirmed to be able to manage runners for the repository.",
  backoff: "Waiting before the next attempt.",
};

const REFUSALS: Record<AccessRefusal, string> = {
  repo_not_private: "The repository behind the GitHub connection is no longer private, so no runner is kept ready for it.",
  repo_unavailable: "The GitHub connection can no longer reach the repository, so no runner is kept ready for it.",
  runner_access_missing: "The GitHub connection may no longer manage runners for the repository, so no runner is kept ready for it.",
};

const plural = (n: number) => `${n} runner${n === 1 ? "" : "s"}`;

/** What happened to the repository, what to do, and what is still running there (FR-042). */
function needsAction(refusal: AccessRefusal, slots: Runner[], remedy: string): string {
  const parts = [REFUSALS[refusal], remedy];
  const busy = slots.filter((r) => r.state === "busy").length;
  if (busy) parts.push(`${plural(busy)} may finish the job already running.`);
  // Until GitHub has let the registration go, a job can still arrive.
  const exposed = slots.filter((r) => (r.state === "starting" || r.state === "waiting") && r.registrationRetired !== true);
  if (exposed.length) {
    parts.push(
      `Still being withdrawn, and able to take a job until GitHub confirms it: ${exposed.map((r) => r.name).join(", ")}. Stop them if this does not change.`
    );
  }
  parts.push("Runners start again by themselves once a check passes.");
  return parts.join(" ");
}

/**
 * Said in place of "give the App access again" where that cannot be done: the primary repository's owner is
 * not the account its App is installed on (0.8.1). It names no account: the same words go into redacted records.
 */
export const OTHER_ACCOUNT_REMEDY =
  "Its GitHub App is installed on another account than the repository's owner, so it cannot be given access to this repository. On the dashboard, choose repositories the App does reach, keep the cloud switch in one of them (Settings), then stop serving this one.";

/** What to do about a refusal for the primary repository. */
function remedyOf(core: Core, refusal: AccessRefusal): string {
  if (refusal !== "repo_unavailable") return WHAT_TO_DO[refusal];
  const primary = getSettings(core.db).repo;
  const target = primary ? targetOfRepo(core.db, primary.id) : null;
  return target && reachedThrough(target) !== null ? OTHER_ACCOUNT_REMEDY : WHAT_TO_DO[refusal];
}

/** The state of one offering of one host, as 003 and 004 showed the one pool. `share` is what it may hold of the host's maximum. */
export function capacityView(core: Core, host: Host, state: OfferingState, share: number): CapacityView {
  const { capacity, key } = state;
  const launchable = isLaunchable(state);
  const now = core.clock.now();
  const inContact = isInContact(host, now);
  const slots = listSlotRunners(core.db, host.id, key);
  const count = (...states: Runner["state"][]) => slots.filter((r) => states.includes(r.state)).length;
  const actual = { starting: count("requested", "verifying", "starting"), idle: count("waiting"), busy: count("busy") };
  const effective = launchable && capacity.enabled ? Math.min(capacity.target, share) : 0;
  // What the standing runners are asked for, where that is fewer than the pool may hold (issue #323): read, never stored.
  const inAll = effective > 0 ? askedOf(core, host, key, effective) : null;
  const asked = inAll !== null && inAll < effective ? inAll : null;
  const waitingOnOthers = launchable && capacity.enabled ? heldBack(hostMaximum(host), offeringStates(core.db, host.id).map(toDemand), key) : null;
  // The most the operator may ask of this offering: its own maximum and the host's.
  const localMax = Math.min(hostMaximum(host), state.reported.offeringMax ?? hostMaximum(host));

  const refusal = core.access.refusal();
  const gate = launchGate(core, host, key);
  const outdated = gate === "worker_update_required";
  // An engine kind the host holds: said with its own reason and the command that puts it right, never as "reconciling".
  const held = gate === "offering_held" ? heldView(core, host, state) : null;
  const remedy = refusal ? remedyOf(core, refusal) : null;
  const action = refusal
    ? needsAction(refusal, slots, remedy!)
    : capacity.holdKind
      ? holdSentence(capacity, host)
      : outdated && capacity.enabled
        ? GATE_SENTENCES.worker_update_required
        : held && capacity.enabled
          ? held.sentence
          : null;
  let hold: CapacityView["hold"] = null;
  if (capacity.enabled && refusal) {
    hold = {
      reason: action!,
      kind: "permission",
      code: refusal,
      action: remedy!,
      link: PERMISSION_LINK,
    };
  } else if (capacity.enabled && capacity.holdKind) {
    const code = capacity.holdCode!;
    hold = {
      reason: action!,
      kind: capacity.holdKind,
      code,
      detail: capacity.holdDetail,
      since: capacity.holdSince!,
      action: recoveryAction(capacity, host),
      ...(capacity.holdKind === "permission" ? { link: PERMISSION_LINK } : {}),
    };
  } else if (capacity.enabled) {
    const code = holdReason({
      hostInContact: inContact,
      engineOk: usesEngine(key) ? (engineVerdict(core, host)?.pass ?? null) : null,
      accessOk: core.access.current().accessOk,
      nextLaunchAt: capacity.nextLaunchAt,
      now,
    });
    const unconfirmed = slots.find((r) => isTerminal(r.state));
    if (code === "backoff") {
      hold = { reason: capacity.lastFailureReason ?? HOLDS.backoff, nextAttemptAt: capacity.nextLaunchAt! };
    } else if (code) {
      const verdict = code === "engine_unavailable" ? engineVerdict(core, host) : null;
      hold = { reason: verdict ? `${HOLDS[code]} ${verdict.message}` : HOLDS[code] };
    } else if (held) {
      hold = { reason: held.sentence, code: held.code, action: held.fix, detail: held.detail };
    } else if (gate) {
      hold = { reason: gateSentence(gate, key) };
    } else if (waitingOnOthers) {
      // Accepted, and said: runners of another kind that are finishing still hold slots of the one maximum.
      const { runners, slots: heldSlots } = waitingOnOthers;
      hold = {
        reason: `${runners} of the ${capacity.target} asked for ${runners === 1 ? "starts" : "start"} as runners of ${host.name}'s other kinds finish: ${heldSlots === 1 ? "one that is no longer wanted still holds 1" : `those that are no longer wanted still hold ${heldSlots}`} of the ${hostMaximum(host)} it allows in all. Nothing is ended for it.`,
      };
    } else if (share < capacity.target && share < hostMaximum(host)) {
      // The host's other offerings were given their slots first.
      hold = {
        reason: `${host.name} allows ${hostMaximum(host)} in all, and its other offerings have the rest: ${share} of the ${capacity.target} asked for can run. ${whereMaximumIsSet(host)}`,
      };
    } else if (unconfirmed && slots.length >= effective && actual.starting + actual.idle + actual.busy < effective) {
      hold = { reason: `A slot is held until the host confirms that the container of ${unconfirmed.name} is gone.` };
    }
  }

  // Held for an update of the host's worker: a hold of its own kind, said before any lesser reason for the same
  // empty slots (a host that is merely away, or being reconciled, is said by its status). Nothing for the operator to retry.
  const updating = gate === "updating" ? updateHold(core, host.id) : null;
  const updateHoldView = updating ? { phase: holdPhaseOf(updating), targetVersion: updating.targetVersion } : null;
  if (updating && capacity.enabled && !hold?.kind) hold = { reason: holdSentenceOf(updating), code: "updating", update: updateHoldView! };

  // A preflight that is merely under way matters only to a pool that wants to launch.
  const reconciling =
    gate && !outdated && gate !== "offering_unavailable" && gate !== "offering_held" && gate !== "updating" && (gate !== "check_pending" || (capacity.enabled && !action))
      ? gateSentence(gate, key)
      : null;
  const offline = host.lastSeenAt === null ? null : host.lastSeenAt + OFFLINE_WITHDRAW_MS;
  const idle = slots.some((r) => r.state === "waiting" || r.state === "starting");
  const withdrawn = listHostEvents(core.db, host.id, { since: host.contactLostAt ?? now }).some((e) => e.type === "offline_withdrawal");
  const withdrawal = offline !== null && (idle || withdrawn) ? { at: offline, done: withdrawn } : null;

  const draining = !capacity.enabled && capacity.drainedConfirmedAt === null && (capacity.drainRequestedAt !== null || slots.length > 0);
  const waiting = draining ? waitingFor(core, host, key, slots) : [];
  const { status, sentence } = poolStatus({
    inContact,
    lastSeenAt: host.lastSeenAt,
    enabled: capacity.enabled,
    everEnabled: capacity.everEnabled,
    drainRequestedAt: capacity.drainRequestedAt,
    drainedConfirmedAt: capacity.drainedConfirmedAt,
    target: capacity.target,
    effective,
    asked,
    scaleSets: core.scaleSetPort !== null,
    occupied: slots.length,
    actual,
    nextLaunchAt: capacity.nextLaunchAt,
    lastFailureReason: capacity.lastFailureReason,
    waitingFor: waiting,
    holdSentence: hold?.reason ?? null,
    needsAction: action,
    reconciling,
    updating: updateHoldView,
    withdrawal,
    now,
  });
  const containers = listCovers(host.inventory, methodOf(key)) ? running(host).filter((entry) => isOfOffering(core, host, key, entry.runnerId)).length : null;
  return {
    status,
    sentence,
    enabled: capacity.enabled,
    everEnabled: capacity.everEnabled,
    target: capacity.target,
    effective,
    ...(asked === null ? {} : { asked }),
    localMax,
    ...(waitingOnOthers ? { heldBack: waitingOnOthers } : {}),
    occupied: slots.length,
    actual,
    waitingFor: waiting,
    hold,
    drainRequestedAt: capacity.drainRequestedAt,
    drainedConfirmedAt: capacity.drainedConfirmedAt,
    recentChanges: listCapacityEvents(core.db, host.id, { limit: RECENT_CHANGES, offering: key }),
    desired: { enabled: capacity.enabled, target: capacity.target, changedAt: capacity.updatedAt, changedBy: capacity.updatedBy },
    confirmed: {
      containers,
      runners: (host.inventory?.runners ?? [])
        .filter((entry) => isOfOffering(core, host, key, entry.runnerId))
        .map((r) => ({ id: r.runnerId, container: r.container })),
      engine: engineVerdict(core, host)?.pass ?? null,
      maxRunners: host.maxRunners,
      at: host.inventoryReportedAt,
    },
    agreement: agreement({
      inContact,
      reconciled: gate === null || gate === "check_pending" || gate === "method_unable" || gate === "offering_held" || gate === "worker_update_required" || gate === "offering_unavailable" || gate === "updating",
      desiredChangedAt: capacity.updatedAt,
      inventoryAt: host.inventoryReportedAt,
      containers,
      // Where fewer standing runners are asked for than the pool may hold, the slots beyond may hold a scale set's runner, or nothing.
      wanted: asked ?? effective,
      most: effective,
    }),
  };
}

/**
 * How many runners what is served asks of one host offering in all (`askedInAll`): from each target's maximum,
 * whether it is served now, and what it holds here — the figures the pool's own step gives the allocation
 * (`src/core/capacity.ts`). Null while there is one repository served on its own, which has no maximum.
 */
function askedOf(core: Core, host: Host, offering: string, capacity: number): number | null {
  if (isSingle(core)) return null;
  const now = core.clock.now();
  const held = new Map<string, { busy: number; standing: number }>();
  // A scale set's runner is nobody's standing runner, and one that has ended or is leaving holds nothing.
  for (const runner of listSlotRunners(core.db, host.id, offering)) {
    if (ofScaleSet(runner) || runner.targetId === null || isTerminal(runner.state) || runner.retireRequestedAt !== null) continue;
    const mine = held.get(runner.targetId) ?? { busy: 0, standing: 0 };
    if (runner.state === "busy") mine.busy++;
    else mine.standing++;
    held.set(runner.targetId, mine);
  }
  return askedInAll(
    capacity,
    listTargets(core.db).map((target) => {
      const status = targetStatus(core, target);
      const delayed = target.nextLaunchAt !== null && now < target.nextLaunchAt;
      return { serving: status.serving || status.unknown, frozen: status.unknown || (status.serving && delayed), max: target.max, ...(held.get(target.id) ?? { busy: 0, standing: 0 }) };
    })
  );
}

/** A container the host lists counts for the offering its runner was started for; one with no record of this host, for each. */
function isOfOffering(core: Core, host: Host, offering: string, runnerId: string): boolean {
  const record = getRunner(core.db, runnerId);
  return !record || record.hostId !== host.id || record.offering === offering;
}

const running = (host: Host) => (host.inventory?.runners ?? []).filter((r) => r.container === "running");

function recoveryAction(capacity: Pick<Capacity, "holdKind" | "holdCode" | "holdDetail">, host: Pick<Host, "os">): string {
  if (capacity.holdKind === "too_many_failures") return WHAT_TO_DO.too_many_failures;
  // The image may be exactly right and the registry not let this host have it: choosing another image is not the fix.
  if ((capacity.holdCode === "image_missing_native" || capacity.holdCode === "image_missing_arm64") && isPullRefused(capacity.holdDetail)) return PULL_REFUSED_FIX;
  return Object.hasOwn(WHAT_TO_DO, capacity.holdCode!) ? guidanceFor(capacity.holdCode as ReasonCode, host.os) : WHAT_TO_DO.too_many_failures;
}

function holdSentence(capacity: Pick<Capacity, "holdKind" | "holdCode" | "holdDetail">, host: Pick<Host, "os">): string {
  const what =
    capacity.holdKind === "too_many_failures"
      ? "Ten attempts in a row have failed"
      : `Launching has stopped: ${capacity.holdCode}`;
  const observed = capacity.holdDetail ? ` (observed: ${capacity.holdDetail})` : "";
  return `${what}${observed}. ${recoveryAction(capacity, host)}`;
}

const recordOf = (r: Runner) => ({ name: r.name, githubRunnerId: r.githubRunnerId, claimed: r.launchClaimedAt !== null, hostId: r.hostId, scaleSet: r.scaleSetId !== null });

/** What a listed registration can belong to: ids are the repository's own, so only its runners. */
function ownersIn(core: Core, repoFullName: string, all = listAllRunners(core.db)) {
  const { repo } = getSettings(core.db);
  return all.filter((r) => (r.repoId === repo?.id ? repo.fullName : r.repoFullName) === repoFullName).map(recordOf);
}

/** Where an operator looks at the runners registered at a place. */
export const placeSettingsUrl = (where: Where): string =>
  typeof where !== "string" && where.kind === "organization"
    ? `https://github.com/organizations/${where.org}/settings/actions/runners`
    : `https://github.com/${typeof where === "string" ? where : where.repoFullName}/settings/actions/runners`;

interface ListedPlace {
  where: Where;
  at: number;
  runners: ListedRunner[];
  /** The records that can own a registration there: ids are the place's own. */
  records: ReturnType<typeof ownersIn>;
}

/**
 * Every place runners are registered at, as each was last listed (014 increment B): the first repository as
 * 0.6.x listed it, and each organization's runner group and each other repository served on its own. A place
 * that has not been listed since the start is absent: nothing is said about it, and nothing is asked here.
 */
function listedPlaces(core: Core): ListedPlace[] {
  const places: ListedPlace[] = [];
  const targets = listTargets(core.db);
  const listing = core.listing;
  const all = listAllRunners(core.db);
  // The first repository's own listing is kept current only while it is served on its own.
  if (listing && (isSingle(core) || targets.some((target) => isPrimaryTarget(core, target)))) {
    places.push({ where: listing.repoFullName, at: listing.at, runners: listing.runners, records: ownersIn(core, listing.repoFullName, all) });
  }
  for (const target of targets) {
    if (isPrimaryTarget(core, target)) continue;
    const where = placeOfTarget(core, target);
    if (where.kind === "repository" && where.repoFullName === "") continue;
    const listed = core.targets.listed.get(placeKey(where));
    if (!listed) continue;
    places.push({ where, at: listed.at, runners: listed.runners, records: all.filter((r) => r.targetId === target.id).map(recordOf) });
  }
  return places;
}

/** Registrations that look like ours and that no record owns, in every place listed. Listed, never touched. */
function unrecognisedRegistrations(core: Core): Unrecognised["registrations"] {
  return listedPlaces(core).flatMap((place) =>
    place.runners
      .filter((entry) => looksLikeOurs(entry.name) && !ownsRegistration(entry, place.records))
      .map((entry) => ({ name: entry.name, settingsUrl: placeSettingsUrl(place.where) }))
  );
}

/** The three counts of one host: its records, GitHub's registrations of its runners, and the containers it lists. */
export function counts(core: Core, host: Host, stray?: Unrecognised["registrations"], offering?: string): CountsView {
  // One kind's counts (`offering`): its own records, their registrations, and the containers of it that the host
  // listed — not known when the list could not ask its method. What is unrecognised belongs to no kind: none is counted.
  const strays = () => (offering !== undefined ? 0 : (stray ?? unrecognisedRegistrations(core)).length);
  const now = core.clock.now();
  const runners = listHostRunners(core.db, host.id, offering);
  const listing = core.listing;
  let github = null;
  // Several targets: GitHub's count is over every place this host's runners are registered in, and is not
  // known until each of them has been listed.
  const active = runners.filter((r) => !isTerminal(r.state));
  const elsewhere = [...new Set(active.map((r) => placeOf(core, r)).filter((where) => typeof where !== "string").map(placeKey))];
  if (elsewhere.length) {
    const lists = elsewhere.map((key) => core.targets.listed.get(key));
    const primary = active.some((r) => typeof placeOf(core, r) === "string") ? listing : { at: now, runners: [], repoFullName: "" };
    if (primary && lists.every((list) => list !== undefined)) {
      const mine = new Map(active.map((r) => [r.name, r]));
      const entries = [...primary.runners, ...lists.flatMap((list) => list!.runners)];
      github = {
        owned: entries.filter((entry) => ((record) => record !== undefined && (record.githubRunnerId === entry.id || record.scaleSetId !== null))(mine.get(entry.name))).length,
        // Looked for in every place listed, not written as none without looking (014 increment B).
        unrecognised: strays(),
        at: Math.min(primary.at, ...lists.map((list) => list!.at)),
      };
    }
  } else if (listing) {
    const all = ownersIn(core, listing.repoFullName);
    const owned = listing.runners.map((entry) => ownsRegistration(entry, all));
    github = {
      owned: offering === undefined
        ? owned.filter((r) => r?.hostId === host.id).length
        : listing.runners.filter((entry, i) => owned[i]?.hostId === host.id && runners.some((r) => r.name === entry.name)).length,
      // With one repository this is its listing alone, as before; with more, every place listed.
      unrecognised: offering !== undefined ? 0 : isSingle(core)
        ? listing.runners.filter((entry, i) => !owned[i] && looksLikeOurs(entry.name)).length
        : strays(),
      at: listing.at,
    };
  }
  return countsView({
    active: runners.filter((r) => !isTerminal(r.state)).length,
    changedAt: Math.max(0, ...runners.map((r) => r.stateChangedAt)),
    now,
    github,
    host: host.inventoryReportedAt === null ? null : offering !== undefined ? {
      containers: running(host).filter((entry) => getRunner(core.db, entry.runnerId)?.offering === offering).length,
      at: host.inventoryReportedAt,
      ok: listCovers(host.inventory, methodOf(offering)),
    } : {
      containers: running(host).length,
      at: host.inventoryReportedAt,
      ok: host.inventory?.ok === true,
    },
  });
}

/** What looks like ours and cannot be shown to be. Listed, never touched. */
function unrecognised(core: Core, host: Host, stray?: Unrecognised["registrations"]): Unrecognised {
  const latest = latestReconciliation(core.db, host.id);
  let registrations: Unrecognised["registrations"] = [];
  const listing = core.listing;
  if (!isSingle(core)) {
    registrations = stray ?? unrecognisedRegistrations(core);
  } else if (listing) {
    const all = ownersIn(core, listing.repoFullName);
    registrations = listing.runners
      .filter((entry) => looksLikeOurs(entry.name) && !ownsRegistration(entry, all))
      .map((entry) => ({ name: entry.name, settingsUrl: placeSettingsUrl(listing.repoFullName) }));
  } else {
    const repo = getSettings(core.db).repo?.fullName;
    registrations = (latest?.unrecognised.registrations ?? []).map((entry) => ({ name: entry.name, settingsUrl: placeSettingsUrl(repo ?? "") }));
  }
  return {
    containers: (latest?.unrecognised.containers ?? []).map((c) => ({ ...c, command: `docker rm -f ${c.containerId}` })),
    registrations,
  };
}

/** The runners a revocation ended, and those of them GitHub has not yet let go. */
function revokedRunners(core: Core, host: Host) {
  const runners = listHostRunners(core.db, host.id).filter((r) => r.stateReason?.startsWith("host_revoked:"));
  return { runners, outstanding: runners.filter((r) => r.registrationRetired !== true) };
}

/**
 * The latest revocation, until a host is paired again and nothing of the revoked one is left in GitHub.
 * A revoked host that GitHub still lists a runner of comes first, however many were revoked after it:
 * a later revocation must not hide what is still registered.
 */
function lastRevocation(core: Core): RevocationView | null {
  const revoked = listRevokedHosts(core.db);
  const host = revoked.findLast((candidate) => revokedRunners(core, candidate).outstanding.length > 0) ?? revoked.at(-1);
  if (!host) return null;
  const event = listHostEvents(core.db, host.id).findLast((e) => e.type === "revoked")!;
  const { runners, outstanding } = revokedRunners(core, host);
  // As before, the notice goes once a host has been paired since and nothing is left to withdraw. Hosts that were
  // already paired do not hide it: what is left to do on the revoked machine is still to be said.
  const pairedSince = listActiveHosts(core.db).some((other) => other.pairedAt > host.revokedAt!);
  if (!outstanding.length && pairedSince) return null;
  // Each registration is looked for where it was made: the first repository's listing, an organization's group, or
  // another repository's own (014 increment B). A place not listed since the start says nothing: "unknown".
  const listed = (runner: Runner) => {
    const where = placeOf(core, runner);
    const listing = typeof where === "string" ? (core.listing?.repoFullName === where ? core.listing : undefined) : core.targets.listed.get(placeKey(where));
    return listing?.runners.find((r) => r.name === runner.name);
  };
  return {
    at: event.at,
    hostName: host.name,
    withdrawn: runners.length - outstanding.length,
    outstanding: outstanding.map((r) => {
      const entry = listed(r);
      return {
        runnerName: r.name,
        githubStatus: entry ? (entry.busy ? "busy with a job" : entry.status) : "unknown",
        settingsUrl: placeSettingsUrl(placeOf(core, r)),
      };
    }),
    hostSteps: [
      "running-man-worker service stop (or Ctrl-C where `run` is running)",
      "running-man-worker cleanup",
      "running-man-worker unpair",
    ],
  };
}

/** What the cloud view takes from the pool: every host as shown, and what each measured of itself. */
export function poolFacts(core: Core): PoolFacts {
  return { hosts: listActiveHosts(core.db).map((host) => hostView(core, host)) };
}

export function buildSnapshot(core: Core, operator: string): Snapshot {
  const github = core.credentials.status();
  const settings = getSettings(core.db);
  const hosts = listActiveHosts(core.db).map((host) => hostView(core, host));
  const capacities = hosts.flatMap((host) => host.offerings.flatMap((offering) => (offering.capacity ? [offering.capacity] : [])));
  const sum = (pick: (capacity: CapacityView) => number) => capacities.reduce((total, capacity) => total + pick(capacity), 0);
  const cloud = cloudSummary(core, { hosts });
  const runners = hosts.flatMap((host) => listSlotRunners(core.db, host.id).map((runner) => runnerView(core, runner)));
  const targets = targetsView(core);
  const revocation = lastRevocation(core);
  const scaleSets = core.scaleSetPort ? scaleSetsView(core) : null;
  // Off, with scale sets recorded: said at the top of the home page, since no other part of it shows them.
  const scaleSetsLeft = core.scaleSetPort ? [] : leftAtGitHubView(core);
  return {
    operator,
    versions: { server: VERSION },
    updateRun: runView(core),
    lastRevocation: revocation,
    github: {
      appCreated: github.created,
      connected: github.installed,
      owner: github.owner,
      ...core.access.current(),
      installations: installationsSummary(core),
    },
    cloud,
    heartbeat: heartbeatView(core, { hosts }),
    repo: settings.repo,
    settings: { runnerImage: settings.runnerImage, defaultRunnerImage: settings.defaultRunnerImage, defaultDeploymentLabel: settings.defaultDeploymentLabel },
    hosts,
    pool: {
      hosts: hosts.length,
      hostCeiling: HOST_CEILING,
      runners: { wanted: sum((c) => c.asked ?? c.effective), idle: sum((c) => c.actual.idle), busy: sum((c) => c.actual.busy) },
    },
    runners,
    recentRunners: listEndedRunners(core.db, RECENT_LIMIT).map((runner) => runnerView(core, runner)),
    targets,
    notServed: notServedView(core),
    ...(scaleSets ? { scaleSets } : {}),
    // The whole landscape, from the very hosts, runners and targets above: the header and the lists cannot disagree.
    landscape: landscapeView(core, { hosts, runners, targets, cloud, lastRevocation: revocation, wanted: sum((c) => c.asked ?? c.effective), ...(scaleSets ? { scaleSets } : scaleSetsLeft.length > 0 ? { scaleSetsLeft } : {}) }),
  };
}

function targetOfRunner(core: Core, runner: Runner): RunnerView["target"] {
  const target = runner.targetId === null ? null : getTarget(core.db, runner.targetId);
  if (!target) return null;
  const repository = target.kind === "organization" ? runner.jobRepoFullName : repoName(core, runner) || runner.repoFullName;
  // A scale set's runner (011) is registered for the scale set, by its name: what a workflow wrote to get it.
  const scaleSet = runner.scaleSetId === null ? null : getScaleSet(core.db, runner.scaleSetId);
  return { id: target.id, account: target.account, kind: target.kind, repository: repository || null, ...(scaleSet ? { scaleSet: scaleSet.name } : {}) };
}

/**
 * Where a runner's job comes from, from what is already held: the runner's own record, and what the job observer
 * has read. No request is made for it. A repository's runner can only be running that repository's jobs; a group's
 * runner says its repository once its job has been found, and null — "not known yet" — until then.
 */
function jobFromOf(core: Core, runner: Runner): RunnerView["jobFrom"] {
  if (runner.state !== "busy" && runner.jobRunId === null) return null;
  const seen = runner.jobId === null ? null : jobSeen(core.db, runner.jobId);
  const name = runner.jobId === null ? undefined : core.targets.jobNames.get(runner.jobId);
  const repository = runner.repoId === 0 ? runner.jobRepoFullName : repoName(core, runner) || runner.repoFullName;
  // The address is what GitHub answered; it is passed on as a link only when it is an https page of GitHub's own host.
  // A scale set's runner: the message that said it started named the repository and the run (`workflowRunId`), so the
  // run's page is linked before, and without, the job being looked up. The job's own page replaces it once found.
  const run = runner.scaleSetId !== null && runner.jobRunId !== null && /^[\w.-]+\/[\w.-]+$/.test(repository ?? "") ? `https://${GITHUB_WEB_HOST}/${repository}/actions/runs/${runner.jobRunId}` : null;
  return { repository: repository || null, workflow: seen?.workflowName ?? runner.jobWorkflow ?? null, ...(name === undefined ? {} : { job: name }), url: githubPage(runner.jobUrl) ?? githubPage(seen?.htmlUrl) ?? githubPage(run) };
}

const MOVED_LINE = "Its repository is served from the organization's runner group now. This row goes when the last runner registered for the repository alone has ended; a job in progress finishes first.";

/** Whether the last repository a target served left it for its organization's runner group. */
const movedToGroup = (core: Core, targetId: string): boolean =>
  core.db.query<{ reason: string | null }, [string]>("SELECT removed_reason AS reason FROM target_repositories WHERE target_id = ? ORDER BY removed_at IS NULL, removed_at DESC LIMIT 1").get(targetId)?.reason === "moved_to_group";

/** Every target, in its stable order: what the compact table shows. */
export function targetsView(core: Core): TargetView[] {
  const primaryId = getSettings(core.db).repo?.id ?? null;
  const active = listActiveRunners(core.db);
  return listTargets(core.db).map((target) => {
    const status = targetStatus(core, target);
    const text = targetText(status.state, target.kind);
    const repositories = listRepositories(core.db, target.id);
    // A scale set's runners are counted on its own line, not among the target's standing runners (011).
    const mine = active.filter((runner) => runner.targetId === target.id && runner.retireRequestedAt === null && runner.scaleSetId === null);
    const rate = core.github.rateOf(isPrimaryTarget(core, target) ? undefined : target.installationId);
    const through = reachedThrough(target);
    return {
      id: target.id,
      kind: target.kind,
      account: target.account,
      accountType: target.accountType,
      through: through === null ? null : { account: through, line: throughText(through, status.state) },
      appRef: target.appRef,
      primary: repositories.some((repo) => repo.repoId === primaryId),
      repositories: repositories.map((repo) => ({ id: repo.repoId, fullName: repo.fullName, primary: repo.repoId === primaryId })),
      group: target.runnerGroupId !== null ? { id: target.runnerGroupId, name: target.runnerGroupName ?? "" } : null,
      fallback: target.fallbackReason,
      groupMove: groupMoveOf(core, target),
      was: repositories.length || target.lastRepository === null ? null : { repository: target.lastRepository, movedToGroup: movedToGroup(core, target.id) },
      state: status.state,
      label: text.label,
      line: status.state === "removing" && !repositories.length && movedToGroup(core, target.id) ? MOVED_LINE : text.line,
      detail: status.detail,
      attention: needsAttention(status.state),
      restorable: RESTORABLE.includes(status.state),
      paused: target.pausedAt !== null,
      min: target.min,
      max: target.max,
      runners: {
        idle: mine.filter((runner) => runner.state === "waiting").length,
        busy: mine.filter((runner) => runner.state === "busy").length,
        starting: mine.filter((runner) => runner.state !== "waiting" && runner.state !== "busy").length,
      },
      waiting: repositories.reduce((sum, repo) => sum + waitingSelfHosted(core, repo.repoId), 0),
      rate: rate ? { remaining: rate.remaining, limit: rate.limit, resetAt: rate.resetAt } : null,
      delayedUntil: target.nextLaunchAt !== null && target.nextLaunchAt > core.clock.now() ? target.nextLaunchAt : null,
      ...(core.scaleSetPort ? { mode: target.mode } : {}),
    };
  });
}

const NOT_SERVED_FOR_MS = 7 * 24 * 60 * 60_000;

function notServedView(core: Core): NotServedView[] {
  return core.db
    .query<{ repo_id: number; repo_full_name: string; removed_reason: "became_public" | "out_of_reach"; removed_at: number }, [number]>(
      `SELECT repo_id, repo_full_name, removed_reason, removed_at FROM target_repositories r
       WHERE removed_at > ? AND removed_reason IN ('became_public', 'out_of_reach')
         AND NOT EXISTS (SELECT 1 FROM target_repositories live WHERE live.repo_id = r.repo_id AND live.removed_at IS NULL)
       ORDER BY removed_at DESC`
    )
    .all(core.clock.now() - NOT_SERVED_FOR_MS)
    .map((row) => ({ repoId: row.repo_id, fullName: row.repo_full_name, reason: row.removed_reason, at: row.removed_at }));
}

export function buildRunnerRecord(core: Core, id: string): RunnerRecord | null {
  const runner = getRunner(core.db, id);
  if (!runner) return null;
  return {
    runner: runnerView(core, runner),
    verification: runner.verification,
    githubRunnerId: runner.githubRunnerId,
    events: listRunnerEvents(core.db, id).map(({ runnerId: _runnerId, ...event }) => event),
  };
}
