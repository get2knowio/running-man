/**
 * The redacted record of one run (data-model.md, FR-037, SC-011). Built from an
 * explicit list of fields, then scrubbed again as a whole.
 */
import { listRunnerEvents, scrubText } from "../db/events";
import { getHost } from "../db/hosts";
import { getRunner } from "../db/runners";
import type { Core } from "./context";

const REDACTED_REPO = "<owner>/<repo>";

export function buildEvidence(core: Core, runnerId: string, includeRepo: boolean) {
  const runner = getRunner(core.db, runnerId)!;
  const host = getHost(core.db, runner.hostId);
  const events = listRunnerEvents(core.db, runnerId);

  const identities = new Set(
    [runner.createdBy, runner.stopRequestedBy, host?.pairedBy].filter((v): v is string => Boolean(v))
  );
  // Image references repeat the name in lowercase.
  const repoName = new RegExp(runner.repoFullName.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "gi");
  const scrub = (value: unknown): unknown => {
    if (typeof value === "string") {
      let text = scrubText(value)
        // The Mac account name appears in socket paths.
        .replace(/\/Users\/[^/]+/g, "/Users/<user>");
      if (!includeRepo) text = text.replace(repoName, REDACTED_REPO);
      return identities.has(text) ? "operator" : text;
    }
    if (Array.isArray(value)) return value.map(scrub);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === "by" ? "operator" : scrub(entry)]));
    }
    return value;
  };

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
      createdBy: "operator",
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
