import { effectiveCapacity, holdReason, type HoldCode } from "../../shared/capacity";
import { jobResult, poolStatus, runnerDisplay, runnerOutcome } from "../../shared/display";
import { WHAT_TO_DO, whatToDo } from "../../shared/reasons";
import type { CapacityView, HostView, RunnerRecord, RunnerView, Snapshot } from "../../shared/snapshot";
import { getCapacity, listCapacityEvents } from "../db/capacity";
import { listRunnerEvents } from "../db/events";
import { getHost, getPairedHost, isInContact, type Host } from "../db/hosts";
import { getRunner, isTerminal, listEndedRunners, listHostRunners, listSlotRunners, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import type { AccessRefusal } from "./access";
import { engineVerdict } from "./capacity";
import type { Core } from "./context";

const RECENT_LIMIT = 20;
const RECENT_CHANGES = 10;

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

function hostView(core: Core): HostView | null {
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

function capacityView(core: Core): CapacityView | null {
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
  const action = refusal && needsAction(refusal, slots);
  let hold: CapacityView["hold"] = null;
  if (capacity.enabled && action) hold = { reason: action };
  else if (capacity.enabled) {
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
    } else if (unconfirmed && slots.length >= effective && actual.starting + actual.idle + actual.busy < effective) {
      hold = { reason: `A slot is held until the Mac confirms that the container of ${unconfirmed.name} is gone.` };
    }
  }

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
  };
}

export function buildSnapshot(core: Core, operator: string): Snapshot {
  const github = core.credentials.status();
  const settings = getSettings(core.db);
  const host = getPairedHost(core.db);
  return {
    operator,
    github: {
      appCreated: github.created,
      connected: github.installed,
      owner: github.owner,
      ...core.access.current(),
    },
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
