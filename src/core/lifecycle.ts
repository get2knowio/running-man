/** How a runner ends: registration retirement, job correlation and worker reports. */
import type { RunnerEventReport } from "../../shared/protocol";
import { appendRunnerEvent, listRunnerEvents, scrubText } from "../db/events";
import { ACTIVE_STATES, getRunner, isTerminal, transition, updateRunner, type Runner, type RunnerPatch } from "../db/runners";
import type { Core } from "./context";
import { errorMessage } from "./log";

/**
 * How long after a clean exit GitHub may still be catching up: the job not yet
 * listed, the registration not yet removed. Until then the exit is not judged.
 */
export const EXIT_SETTLE_MS = 30_000;

/** Cleanup flags of a runner that never had a container or a registration. */
export const NEVER_LAUNCHED: RunnerPatch = { containerRemoved: true, registrationRetired: true };

export function logState(core: Core, runnerId: string): void {
  const runner = getRunner(core.db, runnerId);
  if (runner) core.log.info("runner_state", { runnerId, name: runner.name, state: runner.state, reason: runner.stateReason });
}

/** Ends a runner that was never launched. No GitHub call. */
export function failUnlaunched(core: Core, runnerId: string, reason: string, patch: RunnerPatch = {}): boolean {
  const ended = transition(core.db, runnerId, ["requested", "verifying"], "failed", core.clock.now(), {
    patch: { ...NEVER_LAUNCHED, ...patch, stateReason: reason },
    event: "failed",
    detail: { reason },
  });
  if (ended) {
    logState(core, runnerId);
    core.bus.publish();
  }
  return ended;
}

/** Deletes the GitHub registration. Safe to repeat; a failure is recorded for retry. */
export async function retireRegistration(core: Core, runnerId: string): Promise<boolean> {
  const runner = getRunner(core.db, runnerId)!;
  if (runner.registrationRetired === true) return true;
  let retired = true;
  const detail: Record<string, unknown> = {};
  try {
    let githubRunnerId = runner.githubRunnerId;
    // GitHub may have registered a claimed runner although its answer never arrived.
    if (githubRunnerId === null && runner.launchClaimedAt !== null) {
      githubRunnerId = await core.github.findRunnerId(runner.repoFullName, runner.name);
    }
    if (githubRunnerId !== null) await core.github.deleteRunner(runner.repoFullName, githubRunnerId);
  } catch (error) {
    retired = false;
    detail.error = errorMessage(error);
  }
  const now = core.clock.now();
  updateRunner(core.db, runnerId, { registrationRetired: retired }, now);
  appendRunnerEvent(core.db, runnerId, "cleanup_registration", now, { retired, ...detail });
  core.log[retired ? "info" : "warn"]("cleanup_registration", { runnerId, retired });
  core.bus.publish();
  return retired;
}

/** Retires the registration, then marks the runner ended. */
export async function endRunner(core: Core, runnerId: string, state: "finished" | "failed", reason: string | null): Promise<void> {
  const runner = getRunner(core.db, runnerId);
  if (!runner || isTerminal(runner.state)) return;
  await retireRegistration(core, runnerId);
  const ended = transition(core.db, runnerId, ACTIVE_STATES, state, core.clock.now(), {
    patch: { stateReason: reason },
    event: state === "failed" ? "failed" : undefined,
    detail: { reason },
  });
  if (!ended) return;
  core.commands.stopsDelivered.delete(runnerId);
  logState(core, runnerId);
  core.bus.publish();
}

/** Best effort: which job did this runner take (FR-034)? Never guessed. */
export async function correlateJob(core: Core, runnerId: string): Promise<Runner> {
  const runner = getRunner(core.db, runnerId)!;
  try {
    const job = await core.github.findJobForRunner(runner.repoFullName, runner.name, runner.jobRunId);
    if (job) {
      const now = core.clock.now();
      updateRunner(
        core.db,
        runnerId,
        { jobRunId: job.runId, jobId: job.jobId, jobUrl: job.url, jobConclusion: job.conclusion },
        now
      );
      if (runner.jobId === null) {
        appendRunnerEvent(core.db, runnerId, "job_matched", now, { runId: job.runId, jobId: job.jobId });
      }
      if (runner.jobId === null || runner.jobConclusion !== job.conclusion) core.bus.publish();
    }
  } catch (error) {
    core.log.warn("job_correlation_failed", { runnerId, error: errorMessage(error) });
  }
  return getRunner(core.db, runnerId)!;
}

/** The container exited: decide finished or failed, and retire the registration. */
export async function finalizeExit(core: Core, runnerId: string, exitCode: number): Promise<void> {
  let runner = getRunner(core.db, runnerId);
  if (!runner || isTerminal(runner.state)) return;

  // A job can start and end between two reconciler ticks.
  if (runner.githubRunnerId !== null && (runner.jobId === null || runner.jobConclusion === null)) {
    runner = await correlateJob(core, runnerId);
  }
  // GitHub removes an ephemeral runner by itself only once it has run its job.
  let removedByGitHub = false;
  if (runner.githubRunnerId !== null && runner.registrationRetired !== true) {
    try {
      removedByGitHub = (await core.github.getRunner(runner.repoFullName, runner.githubRunnerId)) === null;
    } catch (error) {
      core.log.warn("runner_lookup_failed", { runnerId, error: errorMessage(error) });
    }
  }
  runner = getRunner(core.db, runnerId)!;
  const tookJob = runner.state === "busy" || runner.jobId !== null || (removedByGitHub && exitCode === 0);
  const stopped = runner.stopRequestedAt !== null;

  if (tookJob) {
    if (stopped && runner.jobConclusion !== "success") {
      return endRunner(core, runnerId, "failed", "stopped_while_busy: Stopped by the operator while a job was running.");
    }
    // The runner itself exits 0 after its job; anything else means it was killed.
    if (exitCode !== 0 && runner.jobConclusion === null) {
      return endRunner(core, runnerId, "failed", `container_lost: The container ended (code ${exitCode}) while a job was running.`);
    }
    return endRunner(core, runnerId, "finished", null);
  }
  if (stopped) {
    return runner.state === "waiting"
      ? endRunner(core, runnerId, "finished", "stopped_before_job: Stopped by the operator before a job arrived.")
      : endRunner(core, runnerId, "failed", "stopped_before_start: Stopped by the operator before the runner came online.");
  }
  // A one-job runner exits cleanly only after its job. GitHub can take a moment
  // to show that, so the reconciler asks again before this is called a failure.
  if (exitCode === 0) {
    const exited = listRunnerEvents(core.db, runnerId).find((event) => event.type === "container_exited");
    if (exited && core.clock.now() - exited.at < EXIT_SETTLE_MS) return;
  }
  return endRunner(core, runnerId, "failed", `exited_before_job: The runner exited (code ${exitCode}) before taking a job.`);
}

/** Applies a report from the paired Mac about one of its runners. */
export async function applyWorkerReport(core: Core, runnerId: string, report: RunnerEventReport): Promise<void> {
  const runner = getRunner(core.db, runnerId)!;
  const now = core.clock.now();
  // Container reports only make sense once the launch has been claimed.
  const launched = runner.launchClaimedAt !== null && runner.state !== "requested" && runner.state !== "verifying";

  switch (report.type) {
    case "container_started":
      if (!launched || isTerminal(runner.state)) return;
      appendRunnerEvent(core.db, runnerId, "container_started", now, { containerId: report.containerId });
      core.bus.publish();
      return;
    case "container_exited":
      if (!launched) return;
      // Recorded first so the reconciler can finish the job after a restart.
      appendRunnerEvent(core.db, runnerId, "container_exited", now, { exitCode: report.exitCode });
      return finalizeExit(core, runnerId, report.exitCode);
    case "start_failed":
      if (!launched) return;
      return endRunner(core, runnerId, "failed", `start_failed: ${scrubText(report.reason)}`);
    case "cleanup":
      updateRunner(core.db, runnerId, { containerRemoved: report.containerRemoved }, now);
      appendRunnerEvent(core.db, runnerId, "cleanup_container", now, {
        removed: report.containerRemoved,
        ...(report.detail ? { note: report.detail } : {}),
      });
      core.log[report.containerRemoved ? "info" : "warn"]("cleanup_container", { runnerId, removed: report.containerRemoved });
      core.bus.publish();
      return;
  }
}
