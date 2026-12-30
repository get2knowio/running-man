/**
 * Creating one runner for the pool, and the operator's per-runner actions:
 * stop it, retry its cleanup. No route creates a runner (FR-010).
 */
import { generateRunnerName } from "../../shared/labels";
import { labelsOf, type KnownOffering } from "../../shared/offerings";
import type { StartCause } from "../../shared/snapshot";
import { appendRunnerEvent } from "../db/events";
import { getActiveHost, type Host } from "../db/hosts";
import { createRunner, getRunner, isTerminal, transition, updateRunner, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import { randomId, randomSecret } from "../secrets";
import { POOL } from "./backoff";
import { AppError, type Core } from "./context";
import { failUnlaunched, logState, placeOf, requestCleanup, retireRegistration } from "./lifecycle";
import { errorMessage } from "./log";

import { listRepositories, targetOfRepo, type Target } from "../db/targets";
/**
 * Issues a 2-minute launch ticket for one offering of one host. Makes no GitHub call. Only the
 * control step calls this. The labels are the offering's three, as measured, the host's own,
 * and the host's extra labels as they stand now: a runner keeps the ones it was registered with.
 */
/** `created_by` of a runner started for a job GitHub assigned to a scale set (011): never a standing runner of the pool. */
export const SCALE_SET = "scale-set";

export function launchRunner(core: Core, host: Host, offering: KnownOffering, cause: StartCause, target?: Target, scaleSet?: { id: string; name: string }): Runner {
  const { repo: primary, runnerImage } = getSettings(core.db);
  // A runner of an organization's group belongs to no repository until it takes a job; one of a repository target, to that repository.
  const served = target && target.kind === "repository" ? listRepositories(core.db, target.id)[0] : undefined;
  const repo = !target ? primary : target.kind === "organization" ? { id: 0, fullName: "" } : served ? { id: served.repoId, fullName: served.fullName } : null;
  if (!repo) throw new Error("No repository is selected.");
  const runner = createRunner(
    core.db,
    {
      id: randomId("rnr"),
      name: generateRunnerName(host.name),
      hostId: host.id,
      repoId: repo.id,
      repoFullName: repo.fullName,
      targetId: target?.id ?? (primary ? (targetOfRepo(core.db, primary.id)?.id ?? null) : null),
      // A scale set's runner answers to the scale set's name and to nothing else.
      labels: scaleSet ? [scaleSet.name] : labelsOf(offering.key, host.deploymentLabel, host.extraLabels),
      offering,
      imageRef: runnerImage,
      launchId: randomSecret(18),
      createdBy: scaleSet ? SCALE_SET : POOL,
      startCause: cause,
      ...(scaleSet ? { scaleSetId: scaleSet.id } : {}),
    },
    core.clock.now()
  );
  core.log.info("runner_launch", { runnerId: runner.id, hostId: host.id, offering: offering.key, cause, ...(target ? { targetId: target.id } : {}), ...(scaleSet ? { scaleSetId: scaleSet.id } : {}) });
  logState(core, runner.id);
  core.bus.publish();
  return runner;
}

export async function stopRunner(core: Core, runnerId: string, confirmBusy: boolean, operator: string): Promise<void> {
  let runner = getRunner(core.db, runnerId);
  if (!runner) throw new AppError(404, "unknown_runner", "No such runner.");

  // A job may have arrived since the last reconciler tick.
  if (!confirmBusy && (runner.state === "starting" || runner.state === "waiting") && runner.githubRunnerId !== null) {
    try {
      // A scale set's runner is looked up in the list by its name: the id REST gives it is not relied on (011).
      const restId = runner.scaleSetId === null ? runner.githubRunnerId : await core.github.findRunnerId(placeOf(core, runner), runner.name);
      const status = restId === null ? null : await core.github.getRunner(placeOf(core, runner), restId);
      if (status?.busy) {
        transition(core.db, runnerId, ["starting", "waiting"], "busy", core.clock.now(), { event: "busy" });
        core.bus.publish();
      }
    } catch (error) {
      core.log.warn("runner_lookup_failed", { runnerId, error: errorMessage(error) });
    }
    runner = getRunner(core.db, runnerId)!;
  }

  if (isTerminal(runner.state)) throw new AppError(409, "already_ended", "That runner has already ended.");
  if (runner.state === "busy" && !confirmBusy) {
    throw new AppError(409, "confirm_required", "A job is in progress. Stopping abandons it; confirm to continue.");
  }

  const now = core.clock.now();
  updateRunner(core.db, runnerId, { stopRequestedAt: now, stopRequestedBy: operator }, now);
  appendRunnerEvent(core.db, runnerId, "stop_requested", now, { by: operator });
  core.log.info("stop_requested", { runnerId });
  core.sent.delete(`stop:${runnerId}`);

  if (runner.state === "requested" || runner.state === "verifying") {
    failUnlaunched(core, runnerId, "stopped_before_start: Stopped by the operator before the runner came online.");
    core.kick();
    return;
  }
  core.bus.publish();
}

export async function retryCleanup(core: Core, runnerId: string): Promise<void> {
  const runner = getRunner(core.db, runnerId);
  if (!runner) throw new AppError(404, "unknown_runner", "No such runner.");
  if (!isTerminal(runner.state)) throw new AppError(409, "not_ended", "The runner has not ended yet.");
  if (runner.registrationRetired !== true) await retireRegistration(core, runnerId);
  core.log.info("cleanup_retry", { runnerId });
  if (runner.containerRemoved !== true) {
    // Only the pairing that ran it may be sent to, or report about, this container.
    if (!getActiveHost(core.db, runner.hostId)) {
      throw new AppError(
        409,
        "host_not_paired",
        `The pairing that ran this container has been removed. Check on that host: \`docker rm -f ${runner.name}\`.`
      );
    }
    requestCleanup(core, runnerId);
  }
  core.bus.publish();
}
