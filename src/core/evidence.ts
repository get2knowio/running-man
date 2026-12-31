/**
 * The redacted records of one run (002 data-model.md) and of the pool
 * (003 data-model.md). Built from an explicit list of fields, then scrubbed
 * again as a whole.
 */
import { listUpdates } from "../db/updates";
import { getTarget, listEverServed, listRepositories, type Target } from "../db/targets";
import { listCapacityEvents, SYSTEM_ACTORS as LIMIT_ACTORS } from "../db/capacity";
import { listRunnerEvents, listSecurityEvents, scrubText } from "../db/events";
import { contactEpisodes, listHostEvents } from "../db/host-events";
import { getHost, listActiveHosts, listHosts, type Host } from "../db/hosts";
import { listOfferings } from "../db/offerings";
import { listReconciliations } from "../db/reconciliations";
import { isReservedLabel } from "../../shared/offerings";
import { VERSION } from "../../shared/version";
import { getRunner, listHostRunners, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import { POOL } from "./backoff";
import type { Core } from "./context";
import { counts } from "./snapshot";

const REDACTED_REPO = "<owner>/<repo>";
/** Names the system writes where an operator's identity could stand. */
const SYSTEM_ACTORS = new Set([POOL, ...LIMIT_ACTORS]);
/** What stands where a deployment label was: the operator chose it, and it may identify. */
export const WITHHELD_LABEL = "<deployment-label>";

type Scrub = (value: unknown) => unknown;

/**
 * Stable replacements for the hosts' names: `host-1`, `host-2`, … in the order they were
 * paired, revoked ones included, so that a host keeps its replacement from one export to the next.
 */
export function replacementNames(core: Pick<Core, "db">): Map<string, string> {
  return new Map(listHosts(core.db).map((host, index) => [host.id, `host-${index + 1}`]));
}

/** What stands where an extra label was: the operator chose it too. */
export const WITHHELD_EXTRA_LABEL = "<extra-label>";

/**
 * A runner's labels with every label an operator chose withheld, unless they are asked for: the
 * host's own label, and after it the extra labels the runner was registered with. What Running Man
 * assigns itself is kept. Told from the labels themselves, so a host relabelled since is covered.
 */
function shownLabels(labels: string[], include: boolean): string[] {
  if (include) return labels;
  let chosen = 0;
  return labels.map((label) => (isReservedLabel(label) ? label : chosen++ === 0 ? WITHHELD_LABEL : WITHHELD_EXTRA_LABEL));
}

/** A host's extra labels, or as many placeholders: how many there are identifies nobody. */
const shownExtraLabels = (host: Host, include: boolean): string[] => (include ? host.extraLabels : host.extraLabels.map(() => WITHHELD_EXTRA_LABEL));

/** What a host offers, as it reported: no name, no label. */
const offeringsOf = (core: Core, host: Host) =>
  listOfferings(core.db, host.id).map((offering) => ({
    offering: offering.offering,
    operatingSystem: offering.os,
    architecture: offering.arch,
    executionMethod: offering.method,
    source: offering.source,
    withdrawnAt: offering.withdrawnAt,
    maximum: offering.offeringMax,
    measured: offering.measured,
  }));

function scrubber(people: Array<string | null | undefined>, names: Array<string | null>, includeRepo: boolean): Scrub {
  const repoNames = names.filter((name): name is string => Boolean(name));
  const identities = new Set(people.filter((v): v is string => Boolean(v) && !SYSTEM_ACTORS.has(v as string)));
  // Image references repeat the name in lowercase.
  const repos = [...new Set(repoNames)].map((name) => new RegExp(name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "gi"));
  const scrub: Scrub = (value) => {
    if (typeof value === "string") {
      let text = scrubText(value)
        // The host account name appears in socket paths.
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

export function buildEvidence(core: Core, runnerId: string, includeRepo: boolean, includeLabels = false) {
  const runner = getRunner(core.db, runnerId)!;
  const host = getHost(core.db, runner.hostId);
  const events = listRunnerEvents(core.db, runnerId);
  const { repo } = getSettings(core.db);
  const scrub = scrubber(
    [runner.createdBy, runner.stopRequestedBy, host?.pairedBy],
    // The repository may have been renamed since. A runner of an organization's group has none of its own: the one
    // its job was found in, and every served name, are withheld with it.
    [runner.repoFullName, runner.jobRepoFullName, ...(repo ? [repo.fullName] : []), ...servedNames(core)],
    includeRepo
  );

  return scrub({
    generatedAt: new Date(core.clock.now()).toISOString(),
    // The four facts kept apart (FR-033).
    host: host && {
      id: host.id,
      // A stable replacement for the name the operator gave it.
      name: replacementNames(core).get(host.id),
      operatingSystem: host.os,
      hardwareIdHashPrefix: host.hardwareIdHash.slice(0, 8),
      model: host.model,
      chip: host.chip,
      osVersion: host.osVersion,
      hardwareArchitecture: host.hwArch,
      workerVersion: host.workerVersion,
    },
    offering: runner.offering,
    operatingSystem: runner.runnerOs,
    architecture: runner.runnerArch,
    executionMethod: runner.executionMethod,
    runner: {
      id: runner.id,
      name: runner.name,
      repository: includeRepo ? runner.jobRepoFullName || runner.repoFullName || null : REDACTED_REPO,
      labels: shownLabels(runner.labels, includeLabels),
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

/** Every repository ever served: none of their names leaves in a record. */
const servedNames = (core: Core): string[] => listEverServed(core.db).map((served) => served.fullName);
const listEveryTarget = (core: Core): Target[] =>
  core.db.query<{ id: string }, []>("SELECT id FROM targets ORDER BY position, created_at, id").all().flatMap(({ id }) => getTarget(core.db, id) ?? []);
/** A target is "target-1", "target-2", … in the order it was first served. */
const targetPlaceholders = (core: Core): Map<string, string> => new Map(listEveryTarget(core).map((target, index) => [target.id, `target-${index + 1}`]));

/**
 * The updates of a host's worker asked for in the dashboard (009 increment B), oldest first: which versions, who
 * asked (replaced like every operator), how each ended. The checksum is public and is left out as noise.
 */
const updatesOf = (core: Core, host: Host, since: number) =>
  listUpdates(core.db, host.id, 200)
    .filter((update) => update.requestedAt >= since)
    .reverse()
    .map((update) => ({
      from: update.fromVersion,
      to: update.targetVersion,
      state: update.state,
      cause: update.code,
      detail: update.detail,
      requestedBy: update.requestedBy,
      requestedAt: update.requestedAt,
      finishedAt: update.finishedAt,
      startedFrom: update.origin,
      heldTheHost: update.hold,
      drainedAt: update.drainAt,
      restoredAt: update.restoredAt,
      downgrade: update.downgrade,
      partOfUpdateAll: update.runId !== null,
    }));

/** The redacted record of one host's pool since `since` (003 data-model.md "Redacted pool evidence"; 008: of one host, by a replacement name). */
export function buildPoolEvidence(core: Core, host: Host, since: number, includeLabels = false) {
  const all = listHostRunners(core.db, host.id);
  const runners = all.filter((r) => r.createdAt >= since);
  const events = listCapacityEvents(core.db, host.id, { since });
  const { repo } = getSettings(core.db);
  const scrub = scrubber(
    [host.pairedBy, ...events.map((e) => e.by), ...runners.flatMap((r) => [r.createdBy, r.stopRequestedBy]), ...listUpdates(core.db, host.id, 200).flatMap((update) => (update.origin === "dashboard" ? [update.requestedBy, update.releasedBy] : [update.releasedBy]))],
    // An event can quote a runner older than `since`.
    [...all.flatMap((r) => [r.repoFullName, r.jobRepoFullName]), ...(repo ? [repo.fullName] : []), ...servedNames(core)],
    false
  );
  const targetNames = targetPlaceholders(core);
  return scrub({
    generatedAt: new Date(core.clock.now()).toISOString(),
    since,
    host: {
      id: host.id,
      name: replacementNames(core).get(host.id),
      kind: host.kind,
      operatingSystem: host.os,
      deploymentLabel: includeLabels ? host.deploymentLabel : WITHHELD_LABEL,
      extraLabels: shownExtraLabels(host, includeLabels),
      offerings: offeringsOf(core, host),
      chip: host.chip,
      osVersion: host.osVersion,
      workerVersion: host.workerVersion,
      localMaximum: host.maxRunners,
      // Measured on the host; null when it never reported one.
      runnerIsolation: host.isolation?.result ?? null,
    },
    // Each account served, by a placeholder: neither its name nor its repositories' names (0.7.0).
    targets: listEveryTarget(core).map((target) => ({
      target: targetNames.get(target.id),
      kind: target.kind,
      repositories: listRepositories(core.db, target.id).length,
      minimum: target.min,
      maximum: target.max,
      removed: target.removedAt !== null,
    })),
    workerUpdates: updatesOf(core, host, since),
    peakConcurrent: peakConcurrent(core, runners),
    capacityEvents: events.map(({ at, type, by, offering, detail }) => ({ at, type, by, offering, detail })),
    runners: runners.map((runner) => ({
      name: runner.name,
      target: runner.targetId === null ? null : (targetNames.get(runner.targetId) ?? null),
      offering: runner.offering,
      operatingSystem: runner.runnerOs,
      architecture: runner.runnerArch,
      executionMethod: runner.executionMethod,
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
export function buildQualificationEvidence(core: Core, since: number, includeRepo: boolean, includeLabels = false) {
  const hosts = listHosts(core.db);
  const names = replacementNames(core);
  const active = new Set(listActiveHosts(core.db).map((host) => host.id));
  const runners = hosts.flatMap((host) => listHostRunners(core.db, host.id));
  const events = hosts.map((host) => listCapacityEvents(core.db, host.id, { since }));
  const { repo } = getSettings(core.db);
  const scrub = scrubber(
    [
      ...hosts.map((h) => h.pairedBy),
      ...events.flat().map((e) => e.by),
      ...hosts.flatMap((h) => listHostEvents(core.db, h.id).map((e) => (typeof e.detail.by === "string" ? e.detail.by : null))),
      ...runners.flatMap((r) => [r.createdBy, r.stopRequestedBy]),
      ...hosts.flatMap((h) => listUpdates(core.db, h.id, 200).flatMap((update) => (update.origin === "dashboard" ? [update.requestedBy, update.releasedBy] : [update.releasedBy]))),
    ],
    [...runners.flatMap((r) => [r.repoFullName, r.jobRepoFullName]), ...(repo ? [repo.fullName] : []), ...servedNames(core)],
    includeRepo
  );

  const refusals: Record<string, number> = {};
  for (const event of listSecurityEvents(core.db, -1)) {
    if (event.at >= since) refusals[event.kind] = (refusals[event.kind] ?? 0) + 1;
  }
  // The repository the job was found in: a runner of an organization's group has no repository of its own, and its
  // name is empty. A run whose repository is not known has no link, rather than one with no repository in it.
  const link = (runner: Runner) => {
    const repository = runner.jobRepoFullName || runner.repoFullName;
    if (runner.jobRunId === null || repository === "") return null;
    return `https://github.com/${includeRepo ? repository : REDACTED_REPO}/actions/runs/${runner.jobRunId}`;
  };

  return scrub({
    generatedAt: new Date(core.clock.now()).toISOString(),
    since,
    serverVersion: VERSION,
    securityRefusals: refusals,
    hosts: hosts.map((host, index) => ({
      id: host.id,
      name: names.get(host.id),
      kind: host.kind,
      operatingSystem: host.os,
      deploymentLabel: includeLabels ? host.deploymentLabel : WITHHELD_LABEL,
      extraLabels: shownExtraLabels(host, includeLabels),
      offerings: offeringsOf(core, host),
      // The three counts of a host that is still paired; a revoked one has none to compare.
      counts: active.has(host.id) ? counts(core, host) : null,
      model: host.model,
      chip: host.chip,
      osVersion: host.osVersion,
      workerVersion: host.workerVersion,
      revoked: host.revokeReason,
      engine: host.engine?.facts ? { serverVersion: host.engine.facts.serverVersion, architecture: host.engine.facts.architecture } : null,
      image: host.lastCheck ? { ref: host.lastCheck.imageRef, id: host.lastCheck.facts.image.id, checkedAt: host.lastCheckAt } : null,
      contactEpisodes: contactEpisodes(core.db, host.id).filter((e) => e.lostAt >= since),
      events: listHostEvents(core.db, host.id, { since }).map(({ at, type, detail }) => ({ at, type, detail })),
      workerUpdates: updatesOf(core, host, since),
      reconciliations: listReconciliations(core.db, host.id, since).map(({ hostId: _host, sessionId: _session, ...record }) => record),
      capacityEvents: events[index]!.map(({ at, type, by, offering, detail }) => ({ at, type, by, offering, detail })),
      runners: listHostRunners(core.db, host.id)
        .filter((r) => r.createdAt >= since || (r.endedAt ?? since) >= since)
        .map((runner) => ({
          name: runner.name,
          offering: runner.offering,
          operatingSystem: runner.runnerOs,
          architecture: runner.runnerArch,
          executionMethod: runner.executionMethod,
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
