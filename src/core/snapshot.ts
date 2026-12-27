import { cloudSummary, type PoolFacts } from "./cloud-view";
import { heartbeatView } from "./heartbeat";
import { installationsSummary } from "./installations";
import { effectiveCapacity, holdReason, type HoldCode } from "../../shared/capacity";
import { agreement, countsView, jobResult, poolStatus, runnerDisplay, runnerOutcome } from "../../shared/display";
import { PERMISSION_LINK, WHAT_TO_DO, whatToDo } from "../../shared/reasons";
import { ownsRegistration, looksLikeOurs } from "../../shared/reconcile";
import { OFFLINE_WITHDRAW_MS } from "../../shared/recovery";
import type {
  CapacityView,
  HostView,
  InterruptionView,
  RevocationView,
  RunnerRecord,
  RunnerView,
  Snapshot,
  Unrecognised,
} from "../../shared/snapshot";
import { supportsReconcile, VERSION } from "../../shared/version";
import { getCapacity, listCapacityEvents } from "../db/capacity";
import { listRunnerEvents } from "../db/events";
import { contactEpisodes, listHostEvents } from "../db/host-events";
import { getHost, getPairedHost, isInContact, listRevokedHosts, type Host } from "../db/hosts";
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
import { engineVerdict } from "./capacity";
import type { Core } from "./context";
import { repoName } from "./lifecycle";
import { GATE_SENTENCES, launchGate, preflight } from "./reconcile";

const RECENT_LIMIT = 20;
const RECENT_CHANGES = 10;

function interruption(core: Core, runner: Runner): InterruptionView | null {
  if (runner.jobInterruptedAt === null && !runner.jobMayBeInterrupted) return null;
  const run: InterruptionView["run"] =
    runner.jobRunId !== null
      ? { known: true, runId: runner.jobRunId, jobId: runner.jobId, url: runner.jobUrl, conclusion: runner.jobConclusion }
      : { known: false, runsUrl: `https://github.com/${repoName(core, runner)}/actions` };
  return {
    interrupted: runner.jobInterruptedAt !== null,
    cause: runner.interruptionCause,
    at: runner.jobInterruptedAt,
    run,
  };
}

export function runnerView(core: Core, runner: Runner): RunnerView {
  const enabled = getCapacity(core.db, runner.hostId).enabled;
  const display = runnerDisplay(runner, { enabled });
  const cleanupLeft = isTerminal(runner.state) && (runner.containerRemoved === false || runner.registrationRetired === false);
  return {
    id: runner.id,
    name: runner.name,
    state: runner.state,
    stateReason: runner.stateReason,
    contactLost: runner.contactLost,
    hostId: runner.hostId,
    hostName: getHost(core.db, runner.hostId)?.displayName ?? "unknown",
    repoFullName: runner.repoFullName,
    labels: runner.labels,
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
    processExitCode: runner.processExitCode,
    outcome: runnerOutcome(runner),
    whatToDo: cleanupLeft
      ? `Use Retry cleanup. If it keeps failing, check the GitHub connection and run \`docker rm -f ${runner.name}\` on the Mac.`
      : runner.state === "failed"
        ? whatToDo(runner.stateReason)
        : null,
    job: jobResult(runner),
    interruption: interruption(core, runner),
    lastConfirmedAt: runner.lastConfirmedAt,
    adopted: runner.adoptedAt !== null,
  };
}

function reconcileView(core: Core, host: Host): HostView["reconcile"] {
  const state = host.reconcileState === "waiting_for_engine" ? "in_progress" : host.reconcileState;
  const gate = launchGate(core, host);
  return {
    state,
    reason: gate ? GATE_SENTENCES[gate] : null,
    since: host.contactLostAt ?? latestReconciliation(core.db, host.id)?.startedAt ?? null,
  };
}

function lastCheck(core: Core, host: Host): HostView["lastCheck"] {
  const check = preflight(core, host);
  if (!check) return null;
  return {
    pass: check.verdict.pass,
    imageRef: host.lastCheck!.imageRef,
    imageId: host.lastCheck!.facts.image.id,
    at: host.lastCheckAt!,
    reasons: check.verdict.reasons.map((r) => `${r.code}: ${r.message}`),
    stale: host.lastCheckAt! < (host.reconciledAt ?? Infinity),
  };
}

function architecture(core: Core, host: Host): HostView["architecture"] {
  // The latest runner that passed: measured on this Mac, never read from a label or name.
  const passed = listHostRunners(core.db, host.id)
    .filter((r) => r.verification?.verdict.pass && r.launchClaimedAt !== null)
    .at(-1);
  const measured = passed?.verification!.facts.host.unameM;
  if (passed && measured) {
    return { value: measured, source: "runner_verification", verifiedAt: passed.launchClaimedAt!, runnerId: passed.id };
  }
  return { value: host.hwArch, source: "pairing", verifiedAt: host.pairedAt };
}

export function hostView(core: Core): HostView | null {
  const host = getPairedHost(core.db);
  if (!host) return null;
  const verdict = engineVerdict(host);
  return {
    id: host.id,
    displayName: host.displayName,
    model: host.model,
    chip: host.chip,
    osVersion: host.osVersion,
    hwArch: host.hwArch,
    workerVersion: host.workerVersion,
    pairedAt: host.pairedAt,
    lastSeenAt: host.lastSeenAt,
    inContact: isInContact(host, core.clock.now()),
    maxRunners: host.maxRunners ?? 1,
    maxRunnersKnown: host.maxRunners !== null,
    architecture: architecture(core, host),
    engine: {
      available: verdict?.pass ?? null,
      observed: verdict?.observed ?? null,
      reason: verdict && !verdict.pass ? verdict.message : null,
      reportedAt: host.engineReportedAt,
    },
    perRunner: host.engine?.perRunner ?? null,
    reconcile: reconcileView(core, host),
    lastCheck: lastCheck(core, host),
    isolation: host.isolation,
  };
}

/** What a drain has not yet had confirmed, in words (research R6). */
function waitingFor(core: Core, host: Host, slots: Runner[]): string[] {
  const waiting: string[] = [];
  for (const runner of slots) {
    if (isTerminal(runner.state)) waiting.push(`the Mac to confirm that the container of ${runner.name} is gone`);
    else if (runner.state === "busy" && runner.registrationRetired === true) {
      waiting.push(`${runner.name}, which the Mac says may be running a job (Stop it if it is not)`);
    } else if (runner.state === "busy") waiting.push(`the job running on ${runner.name}`);
    else waiting.push(`${runner.name} to be withdrawn`);
  }
  if (listHostRunners(core.db, host.id).some((r) => isTerminal(r.state) && r.registrationRetired !== true)) {
    waiting.push("GitHub to remove a runner registration");
  }
  if (host.maxRunners === null) waiting.push("this Mac's worker to be updated: it cannot confirm that nothing is left");
  else if (host.inventory?.ok === false) waiting.push("the Mac to be able to list its containers");
  if (!waiting.length) waiting.push("GitHub and the Mac to confirm that nothing is left");
  return waiting;
}

const HOLDS: Record<HoldCode, string> = {
  host_offline: "Nothing will start until the Mac is back in contact.",
  reconciling: "Nothing will start until this Mac has reconciled and passed its check.",
  needs_action: "Nothing will start until the cause is fixed and you choose Retry now.",
  engine_unavailable: "The container engine on the Mac is not available (engine_unavailable).",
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
function needsAction(refusal: AccessRefusal, slots: Runner[]): string {
  const parts = [REFUSALS[refusal], WHAT_TO_DO[refusal]];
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

export function capacityView(core: Core): CapacityView | null {
  const host = getPairedHost(core.db);
  if (!host) return null;
  const capacity = getCapacity(core.db, host.id);
  const now = core.clock.now();
  const inContact = isInContact(host, now);
  const slots = listSlotRunners(core.db, host.id);
  const count = (...states: Runner["state"][]) => slots.filter((r) => states.includes(r.state)).length;
  const actual = { starting: count("requested", "verifying", "starting"), idle: count("waiting"), busy: count("busy") };
  const effective = effectiveCapacity(capacity.enabled, capacity.target, host.maxRunners);

  const refusal = core.access.refusal();
  const gate = launchGate(core, host);
  const outdated = gate === "worker_update_required";
  const action = refusal
    ? needsAction(refusal, slots)
    : capacity.holdKind
      ? holdSentence(capacity)
      : outdated && capacity.enabled
        ? GATE_SENTENCES.worker_update_required
        : null;
  let hold: CapacityView["hold"] = null;
  if (capacity.enabled && refusal) {
    hold = {
      reason: action!,
      kind: "permission",
      code: refusal,
      action: WHAT_TO_DO[refusal],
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
      action: recoveryAction(capacity),
      ...(capacity.holdKind === "permission" ? { link: PERMISSION_LINK } : {}),
    };
  } else if (capacity.enabled) {
    const code = holdReason({
      hostInContact: inContact,
      engineOk: engineVerdict(host)?.pass ?? null,
      accessOk: core.access.current().accessOk,
      nextLaunchAt: capacity.nextLaunchAt,
      now,
    });
    const unconfirmed = slots.find((r) => isTerminal(r.state));
    if (code === "backoff") {
      hold = { reason: capacity.lastFailureReason ?? HOLDS.backoff, nextAttemptAt: capacity.nextLaunchAt! };
    } else if (code) {
      const verdict = code === "engine_unavailable" ? engineVerdict(host) : null;
      hold = { reason: verdict ? `${HOLDS[code]} ${verdict.message}` : HOLDS[code] };
    } else if (gate) {
      hold = { reason: GATE_SENTENCES[gate] };
    } else if (unconfirmed && slots.length >= effective && actual.starting + actual.idle + actual.busy < effective) {
      hold = { reason: `A slot is held until the Mac confirms that the container of ${unconfirmed.name} is gone.` };
    }
  }

  // A preflight that is merely under way matters only to a pool that wants to launch.
  const reconciling =
    gate && !outdated && (gate !== "check_pending" || (capacity.enabled && !action)) ? GATE_SENTENCES[gate] : null;
  const offline = host.lastSeenAt === null ? null : host.lastSeenAt + OFFLINE_WITHDRAW_MS;
  const idle = slots.some((r) => r.state === "waiting" || r.state === "starting");
  const withdrawn = listHostEvents(core.db, host.id, { since: host.contactLostAt ?? now }).some((e) => e.type === "offline_withdrawal");
  const withdrawal = offline !== null && (idle || withdrawn) ? { at: offline, done: withdrawn } : null;

  const draining = !capacity.enabled && capacity.drainedConfirmedAt === null && (capacity.drainRequestedAt !== null || slots.length > 0);
  const waiting = draining ? waitingFor(core, host, slots) : [];
  const { status, sentence } = poolStatus({
    inContact,
    lastSeenAt: host.lastSeenAt,
    enabled: capacity.enabled,
    everEnabled: capacity.everEnabled,
    drainRequestedAt: capacity.drainRequestedAt,
    drainedConfirmedAt: capacity.drainedConfirmedAt,
    target: capacity.target,
    effective,
    occupied: slots.length,
    actual,
    nextLaunchAt: capacity.nextLaunchAt,
    lastFailureReason: capacity.lastFailureReason,
    waitingFor: waiting,
    holdSentence: hold?.reason ?? null,
    needsAction: action,
    reconciling,
    withdrawal,
    now,
  });
  return {
    status,
    sentence,
    enabled: capacity.enabled,
    everEnabled: capacity.everEnabled,
    target: capacity.target,
    effective,
    localMax: host.maxRunners ?? 1,
    occupied: slots.length,
    actual,
    waitingFor: waiting,
    hold,
    drainRequestedAt: capacity.drainRequestedAt,
    drainedConfirmedAt: capacity.drainedConfirmedAt,
    recentChanges: listCapacityEvents(core.db, host.id, { limit: RECENT_CHANGES }),
    desired: { enabled: capacity.enabled, target: capacity.target, changedAt: capacity.updatedAt, changedBy: capacity.updatedBy },
    confirmed: {
      containers: host.inventory?.ok ? running(host).length : null,
      runners: (host.inventory?.runners ?? []).map((r) => ({ id: r.runnerId, container: r.container })),
      engine: engineVerdict(host)?.pass ?? null,
      maxRunners: host.maxRunners,
      at: host.inventoryReportedAt,
    },
    agreement: agreement({
      inContact,
      reconciled: gate === null || gate === "check_pending" || gate === "worker_update_required",
      desiredChangedAt: capacity.updatedAt,
      inventoryAt: host.inventoryReportedAt,
      containers: host.inventory?.ok ? running(host).length : null,
      wanted: effective,
    }),
  };
}

const running = (host: Host) => (host.inventory?.runners ?? []).filter((r) => r.container === "running");

function recoveryAction(capacity: { holdKind: string | null; holdCode: string | null }): string {
  if (capacity.holdKind === "too_many_failures") return WHAT_TO_DO.too_many_failures;
  return Object.hasOwn(WHAT_TO_DO, capacity.holdCode!)
    ? WHAT_TO_DO[capacity.holdCode as keyof typeof WHAT_TO_DO]
    : WHAT_TO_DO.too_many_failures;
}

function holdSentence(capacity: { holdKind: string | null; holdCode: string | null; holdDetail: string | null }): string {
  const what =
    capacity.holdKind === "too_many_failures"
      ? "Ten attempts in a row have failed"
      : `Launching has stopped: ${capacity.holdCode}`;
  const observed = capacity.holdDetail ? ` (observed: ${capacity.holdDetail})` : "";
  return `${what}${observed}. ${recoveryAction(capacity)}`;
}

/** What a listed registration can belong to: ids are the repository's own, so only its runners. */
function ownersIn(core: Core, repoFullName: string) {
  const { repo } = getSettings(core.db);
  return listAllRunners(core.db)
    .filter((r) => (r.repoId === repo?.id ? repo.fullName : r.repoFullName) === repoFullName)
    .map((r) => ({ name: r.name, githubRunnerId: r.githubRunnerId, claimed: r.launchClaimedAt !== null, hostId: r.hostId }));
}

export function counts(core: Core, host: Host): Snapshot["counts"] {
  const now = core.clock.now();
  const runners = listHostRunners(core.db, host.id);
  const listing = core.listing;
  let github = null;
  if (listing) {
    const all = ownersIn(core, listing.repoFullName);
    const owned = listing.runners.map((entry) => ownsRegistration(entry, all));
    github = {
      owned: owned.filter((r) => r?.hostId === host.id).length,
      unrecognised: listing.runners.filter((entry, i) => !owned[i] && looksLikeOurs(entry.name)).length,
      at: listing.at,
    };
  }
  return countsView({
    active: runners.filter((r) => !isTerminal(r.state)).length,
    changedAt: Math.max(0, ...runners.map((r) => r.stateChangedAt)),
    now,
    github,
    mac: host.inventoryReportedAt === null ? null : {
      containers: running(host).length,
      at: host.inventoryReportedAt,
      ok: host.inventory?.ok === true,
    },
  });
}

/** What looks like ours and cannot be shown to be. Listed, never touched. */
function unrecognised(core: Core, host: Host): Unrecognised {
  const latest = latestReconciliation(core.db, host.id);
  const settingsUrl = (repo: string) => `https://github.com/${repo}/settings/actions/runners`;
  let registrations: Unrecognised["registrations"] = [];
  const listing = core.listing;
  if (listing) {
    const all = ownersIn(core, listing.repoFullName);
    registrations = listing.runners
      .filter((entry) => looksLikeOurs(entry.name) && !ownsRegistration(entry, all))
      .map((entry) => ({ name: entry.name, settingsUrl: settingsUrl(listing.repoFullName) }));
  } else {
    const repo = getSettings(core.db).repo?.fullName;
    registrations = (latest?.unrecognised.registrations ?? []).map((entry) => ({ name: entry.name, settingsUrl: settingsUrl(repo ?? "") }));
  }
  return {
    containers: (latest?.unrecognised.containers ?? []).map((c) => ({ ...c, command: `docker rm -f ${c.containerId}` })),
    registrations,
  };
}

/** The latest revocation, until another Mac is paired and nothing of it is left in GitHub. */
function lastRevocation(core: Core): RevocationView | null {
  const host = listRevokedHosts(core.db).at(-1);
  if (!host) return null;
  const event = listHostEvents(core.db, host.id).findLast((e) => e.type === "revoked")!;
  const runners = listHostRunners(core.db, host.id).filter((r) => r.stateReason?.startsWith("host_revoked:"));
  const outstanding = runners.filter((r) => r.registrationRetired !== true);
  if (!outstanding.length && getPairedHost(core.db)) return null;
  const listed = (name: string) => core.listing?.runners.find((r) => r.name === name);
  return {
    at: event.at,
    hostName: host.displayName,
    withdrawn: runners.length - outstanding.length,
    outstanding: outstanding.map((r) => {
      const entry = listed(r.name);
      return {
        runnerName: r.name,
        githubStatus: entry ? (entry.busy ? "busy with a job" : entry.status) : "unknown",
        settingsUrl: `https://github.com/${repoName(core, r)}/settings/actions/runners`,
      };
    }),
    macSteps: [
      "running-man-worker service stop (or Ctrl-C where `run` is running)",
      "running-man-worker cleanup",
      "running-man-worker unpair",
    ],
  };
}

/** What the cloud view takes from the pool: its state as shown, and the architecture measured on the Mac. */
export function poolFacts(core: Core): PoolFacts {
  return { capacity: capacityView(core), measuredArch: hostView(core)?.architecture.value ?? null };
}

export function buildSnapshot(core: Core, operator: string): Snapshot {
  const github = core.credentials.status();
  const settings = getSettings(core.db);
  const host = getPairedHost(core.db);
  const workerVersion = host?.workerVersion ?? null;
  return {
    operator,
    versions: {
      server: VERSION,
      worker: workerVersion,
      match: workerVersion === null || workerVersion === VERSION,
      workerSupported: workerVersion === null || supportsReconcile(workerVersion),
    },
    counts: host ? counts(core, host) : null,
    contactEpisodes: host ? contactEpisodes(core.db, host.id) : [],
    unrecognised: host ? unrecognised(core, host) : { containers: [], registrations: [] },
    lastRevocation: lastRevocation(core),
    github: {
      appCreated: github.created,
      connected: github.installed,
      owner: github.owner,
      ...core.access.current(),
      installations: installationsSummary(core),
    },
    cloud: cloudSummary(core, poolFacts(core)),
    heartbeat: heartbeatView(core, poolFacts(core)),
    repo: settings.repo,
    settings: { deploymentLabel: settings.deploymentLabel, runnerImage: settings.runnerImage },
    host: hostView(core),
    capacity: capacityView(core),
    runners: host ? listSlotRunners(core.db, host.id).map((runner) => runnerView(core, runner)) : [],
    recentRunners: listEndedRunners(core.db, RECENT_LIMIT).map((runner) => runnerView(core, runner)),
  };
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
