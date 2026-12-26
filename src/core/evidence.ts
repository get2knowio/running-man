/**
 * The redacted records of one run (002 data-model.md) and of the pool
 * (003 data-model.md). Built from an explicit list of fields, then scrubbed
 * again as a whole.
 */
import { listCapacityEvents, MAC_LIMIT } from "../db/capacity";
import { listRunnerEvents, listSecurityEvents, scrubText } from "../db/events";
import { contactEpisodes, listHostEvents } from "../db/host-events";
import { getHost, getPairedHost, listHosts, type Host } from "../db/hosts";
import { listReconciliations } from "../db/reconciliations";
import { VERSION } from "../../shared/version";
import { getRunner, listHostRunners, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import { POOL } from "./backoff";
import type { Core } from "./context";
import { counts } from "./snapshot";

const REDACTED_REPO = "<owner>/<repo>";
/** Names the system writes where an operator's identity could stand. */
const SYSTEM_ACTORS = new Set([POOL, MAC_LIMIT]);

type Scrub = (value: unknown) => unknown;

function scrubber(people: Array<string | null | undefined>, repoNames: string[], includeRepo: boolean): Scrub {
  const identities = new Set(people.filter((v): v is string => Boolean(v) && !SYSTEM_ACTORS.has(v as string)));
  // Image references repeat the name in lowercase.
  const repos = [...new Set(repoNames)].map((name) => new RegExp(name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "gi"));
  const scrub: Scrub = (value) => {
    if (typeof value === "string") {
      let text = scrubText(value)
        // The Mac account name appears in socket paths.
        .replace(/\/Users\/[^/]+/g, "/Users/<user>");
      if (!includeRepo) for (const repo of repos) text = text.replace(repo, REDACTED_REPO);
      return identities.has(text) ? "operator" : text;
    }
    if (Array.isArray(value)) return value.map(scrub);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          key === "by" && entry !== null && !SYSTEM_ACTORS.has(entry as string) ? "operator" : scrub(entry),
        ])
      );
    }
    return value;
  };
  return scrub;
}

export function buildEvidence(core: Core, runnerId: string, includeRepo: boolean) {
  const runner = getRunner(core.db, runnerId)!;
  const host = getHost(core.db, runner.hostId);
  const events = listRunnerEvents(core.db, runnerId);
  const { repo } = getSettings(core.db);
  const scrub = scrubber(
    [runner.createdBy, runner.stopRequestedBy, host?.pairedBy],
    // The repository may have been renamed since.
    [runner.repoFullName, ...(repo ? [repo.fullName] : [])],
    includeRepo
  );

  return scrub({
    generatedAt: new Date(core.clock.now()).toISOString(),
    // The four facts kept apart (FR-033).
    host: host && {
      id: host.id,
      hardwareIdHashPrefix: host.hardwareIdHash.slice(0, 8),
      model: host.model,
      chip: host.chip,
      osVersion: host.osVersion,
      hardwareArchitecture: host.hwArch,
      workerVersion: host.workerVersion,
    },
    operatingSystem: runner.runnerOs,
    architecture: runner.runnerArch,
    executionMethod: runner.executionMethod,
    runner: {
      id: runner.id,
      name: runner.name,
      repository: includeRepo ? runner.repoFullName : REDACTED_REPO,
      labels: runner.labels,
      state: runner.state,
      stateReason: runner.stateReason,
      githubRunnerId: runner.githubRunnerId,
      createdBy: SYSTEM_ACTORS.has(runner.createdBy) ? runner.createdBy : "operator",
      createdAt: runner.createdAt,
      endedAt: runner.endedAt,
      containerRemoved: runner.containerRemoved,
      registrationRetired: runner.registrationRetired,
    },
    image: { ref: runner.imageRef, id: runner.imageId, digest: runner.imageDigest },
    verification: runner.verification,
    job:
      runner.jobRunId === null
        ? null
        : {
            runId: runner.jobRunId,
            jobId: runner.jobId,
            // The URL names the repository.
            url: includeRepo ? runner.jobUrl : null,
            conclusion: runner.jobConclusion,
          },
    events: events.map(({ at, type, detail }) => ({ at, type, detail })),
  }) as Record<string, any>;
}

/** The most runner containers present at once, from their started and exited events. */
function peakConcurrent(core: Core, runners: Runner[]): number {
  const edges: Array<[number, 1 | -1]> = [];
  for (const runner of runners) {
    const events = listRunnerEvents(core.db, runner.id);
    const started = events.find((e) => e.type === "container_started");
    if (!started) continue;
    edges.push([started.at, 1]);
    const exited = events.find((e) => e.type === "container_exited")?.at ?? runner.endedAt;
    if (exited !== null) edges.push([exited, -1]);
  }
  // At the same instant an exit comes first: the slot it freed is what the start used.
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let peak = 0;
  for (const [, change] of edges) peak = Math.max(peak, (now += change));
  return peak;
}

/** The redacted record of the pool since `since` (data-model.md "Redacted pool evidence"). */
export function buildPoolEvidence(core: Core, host: Host, since: number) {
  const all = listHostRunners(core.db, host.id);
  const runners = all.filter((r) => r.createdAt >= since);
  const events = listCapacityEvents(core.db, host.id, { since });
  const { repo } = getSettings(core.db);
  const scrub = scrubber(
    [host.pairedBy, ...events.map((e) => e.by), ...runners.flatMap((r) => [r.createdBy, r.stopRequestedBy])],
    // An event can quote a runner older than `since`.
    [...all.map((r) => r.repoFullName), ...(repo ? [repo.fullName] : [])],
    false
  );
  return scrub({
    generatedAt: new Date(core.clock.now()).toISOString(),
    since,
    host: {
      id: host.id,
      chip: host.chip,
      osVersion: host.osVersion,
      workerVersion: host.workerVersion,
      localMaximum: host.maxRunners,
      // Measured on the Mac; null when it never reported one.
      runnerIsolation: host.isolation?.result ?? null,
    },
    peakConcurrent: peakConcurrent(core, runners),
    capacityEvents: events.map(({ at, type, by, detail }) => ({ at, type, by, detail })),
    runners: runners.map((runner) => ({
      name: runner.name,
      startCause: runner.startCause,
      state: runner.state,
      stateReason: runner.stateReason,
      retireReason: runner.retireReason,
      processExitCode: runner.processExitCode,
      containerRemoved: runner.containerRemoved,
      registrationRetired: runner.registrationRetired,
      job:
        runner.jobRunId === null
          ? { known: false }
          : { known: true, runId: runner.jobRunId, jobId: runner.jobId, conclusion: runner.jobConclusion },
      events: listRunnerEvents(core.db, runner.id).map(({ at, type }) => ({ at, type })),
    })),
  }) as Record<string, any>;
}

/**
 * What a qualification run needs (FR-056): every pairing's contact losses,
 * reconciliations, interrupted jobs, holds, refusals and the three counts.
 */
export function buildQualificationEvidence(core: Core, since: number, includeRepo: boolean) {
  const paired = getPairedHost(core.db);
  const hosts = listHosts(core.db);
  const runners = hosts.flatMap((host) => listHostRunners(core.db, host.id));
  const events = hosts.map((host) => listCapacityEvents(core.db, host.id, { since }));
  const { repo } = getSettings(core.db);
  const scrub = scrubber(
    [
      ...hosts.map((h) => h.pairedBy),
      ...events.flat().map((e) => e.by),
      ...hosts.flatMap((h) => listHostEvents(core.db, h.id).map((e) => (typeof e.detail.by === "string" ? e.detail.by : null))),
      ...runners.flatMap((r) => [r.createdBy, r.stopRequestedBy]),
    ],
    [...runners.map((r) => r.repoFullName), ...(repo ? [repo.fullName] : [])],
    includeRepo
  );

  const refusals: Record<string, number> = {};
  for (const event of listSecurityEvents(core.db, -1)) {
    if (event.at >= since) refusals[event.kind] = (refusals[event.kind] ?? 0) + 1;
  }
  const link = (runner: Runner) =>
    runner.jobRunId === null ? null : `https://github.com/${includeRepo ? runner.repoFullName : REDACTED_REPO}/actions/runs/${runner.jobRunId}`;

  return scrub({
    generatedAt: new Date(core.clock.now()).toISOString(),
    since,
    serverVersion: VERSION,
    counts: paired ? counts(core, paired) : null,
    securityRefusals: refusals,
    hosts: hosts.map((host, index) => ({
      id: host.id,
      model: host.model,
      chip: host.chip,
      osVersion: host.osVersion,
      workerVersion: host.workerVersion,
      revoked: host.revokeReason,
      engine: host.engine?.facts ? { serverVersion: host.engine.facts.serverVersion, architecture: host.engine.facts.architecture } : null,
      image: host.lastCheck ? { ref: host.lastCheck.imageRef, id: host.lastCheck.facts.image.id, checkedAt: host.lastCheckAt } : null,
      contactEpisodes: contactEpisodes(core.db, host.id).filter((e) => e.lostAt >= since),
      events: listHostEvents(core.db, host.id, { since }).map(({ at, type, detail }) => ({ at, type, detail })),
      reconciliations: listReconciliations(core.db, host.id, since).map(({ hostId: _host, sessionId: _session, ...record }) => record),
      capacityEvents: events[index]!.map(({ at, type, by, detail }) => ({ at, type, by, detail })),
      runners: listHostRunners(core.db, host.id)
        .filter((r) => r.createdAt >= since || (r.endedAt ?? since) >= since)
        .map((runner) => ({
          name: runner.name,
          state: runner.state,
          stateReason: runner.stateReason,
          containerRemoved: runner.containerRemoved,
          registrationRetired: runner.registrationRetired,
          interruption:
            runner.jobInterruptedAt === null && !runner.jobMayBeInterrupted
              ? null
              : { at: runner.jobInterruptedAt, cause: runner.interruptionCause, mayHaveBeen: runner.jobMayBeInterrupted },
          job: runner.jobRunId === null ? null : { runId: runner.jobRunId, conclusion: runner.jobConclusion, url: link(runner) },
        })),
    })),
  }) as Record<string, any>;
}
