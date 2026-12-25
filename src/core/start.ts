/** Operator use-cases: start one runner, stop it, retry its cleanup. */
import { buildLabels, generateRunnerName } from "../../shared/labels";
import { appendRunnerEvent } from "../db/events";
import { getPairedHost, isInContact } from "../db/hosts";
import { createRunner, getActiveRunner, getRunner, isTerminal, transition, updateRunner, type Runner } from "../db/runners";
import { getSettings, setRepo } from "../db/settings";
import { MISSING_REPOSITORY } from "../github/client";
import { randomId, randomSecret } from "../secrets";
import { AppError, githubUnavailable, type Core } from "./context";
import { failUnlaunched, logState, retireRegistration } from "./lifecycle";
import { errorMessage } from "./log";

const runnerActive = () =>
  new AppError(409, "runner_active", "A runner is already active. This release runs one runner at a time.");

/** Issues a 2-minute launch ticket. Makes no GitHub registration call. */
export async function startRunner(core: Core, operator: string): Promise<Runner> {
  const { repo } = getSettings(core.db);
  if (!repo || !core.credentials.status().installed) {
    throw new AppError(409, "repo_not_selected", "Connect GitHub and select a private repository first.");
  }
  const notPaired = () => new AppError(409, "host_not_paired", "Pair a Mac first.");
  const host = getPairedHost(core.db);
  if (!host) throw notPaired();
  if (!isInContact(host, core.clock.now())) {
    throw new AppError(409, "host_not_in_contact", "The paired Mac is not in contact. Start `running-man-worker run` on it.");
  }
  if (getActiveRunner(core.db)) throw runnerActive();

  let current;
  try {
    current = await core.github.getRepo(repo.id);
    if (!current) {
      core.access.record(repo.id, { ok: false, missing: [MISSING_REPOSITORY] });
      throw new AppError(422, "runner_access_missing", "The GitHub connection can no longer access the repository.", {
        missing: [MISSING_REPOSITORY],
      });
    }
    if (!current.private) {
      throw new AppError(422, "repo_not_private", "The repository is no longer private. Running Man only serves private repositories.");
    }
    const access = await core.github.checkRunnerAccess(current.fullName);
    core.access.record(repo.id, access);
    if (!access.ok) {
      throw new AppError(422, "runner_access_missing", `The GitHub connection is missing: ${access.missing.join(", ")}.`, {
        missing: access.missing,
      });
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw githubUnavailable(core, error);
  }

  // The checks above yielded to other requests, so look again.
  if (getActiveRunner(core.db)) throw runnerActive();
  if (getPairedHost(core.db)?.id !== host.id) throw notPaired();
  const { repo: selected, deploymentLabel, runnerImage } = getSettings(core.db);
  if (selected?.id !== repo.id) {
    throw new AppError(409, "repo_not_selected", "The selected repository has just changed. Start the runner again.");
  }
  // Renamed since it was selected; the old name may belong to another repository by now.
  if (current.fullName !== selected.fullName) setRepo(core.db, current, operator, core.clock.now());
  const runner = createRunner(
    core.db,
    {
      id: randomId("rnr"),
      name: generateRunnerName(host.displayName),
      hostId: host.id,
      repoId: repo.id,
      repoFullName: current.fullName,
      labels: buildLabels(deploymentLabel),
      imageRef: runnerImage,
      launchId: randomSecret(18),
      createdBy: operator,
    },
    core.clock.now()
  );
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
      const status = await core.github.getRunner(runner.repoFullName, runner.githubRunnerId);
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
  core.commands.stopsDelivered.delete(runnerId);

  if (runner.state === "requested" || runner.state === "verifying") {
    failUnlaunched(core, runnerId, "stopped_before_start: Stopped by the operator before the runner came online.");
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
    if (getPairedHost(core.db)?.id !== runner.hostId) {
      throw new AppError(
        409,
        "host_not_paired",
        `The pairing that ran this container has been removed. Check on that Mac: \`docker rm -f ${runner.name}\`.`
      );
    }
    core.commands.cleanups.add(runnerId);
  }
  core.bus.publish();
}
