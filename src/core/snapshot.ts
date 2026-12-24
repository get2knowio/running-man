import type { HostView, RunnerRecord, RunnerView, Snapshot } from "../../shared/snapshot";
import { listRunnerEvents } from "../db/events";
import { getHost, getPairedHost, isInContact } from "../db/hosts";
import { getActiveRunner, getRunner, listEndedRunners, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import type { Core } from "./context";

const RECENT_LIMIT = 20;

export function runnerView(core: Core, runner: Runner): RunnerView {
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
    job:
      runner.jobRunId === null
        ? null
        : { runId: runner.jobRunId, jobId: runner.jobId, url: runner.jobUrl, conclusion: runner.jobConclusion },
  };
}

function hostView(core: Core): HostView | null {
  const host = getPairedHost(core.db);
  if (!host) return null;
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
  };
}

export function buildSnapshot(core: Core, operator: string): Snapshot {
  const github = core.credentials.status();
  const settings = getSettings(core.db);
  const active = getActiveRunner(core.db);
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
    activeRunner: active ? runnerView(core, active) : null,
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
