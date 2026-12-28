/** A job a runner had taken and that did not get to conclude normally (FR-024 to FR-027). */
import type { InterruptionCause } from "../../shared/snapshot";
import { appendRunnerEvent } from "../db/events";
import { getRunner, updateRunner } from "../db/runners";
import type { Core } from "./context";
import { findJob, recordJob } from "./lifecycle";
import { errorMessage } from "./log";

/**
 * Called before a lost runner is ended. Looks for its job once more: a runner
 * that was idle when contact was lost may have taken one since. A run is named
 * only when it was matched. Nothing here, or anywhere, asks GitHub to run it again.
 */
export async function markInterrupted(core: Core, runnerId: string, cause: InterruptionCause): Promise<void> {
  let runner = getRunner(core.db, runnerId);
  if (!runner || runner.jobInterruptedAt !== null) return;
  const hadJob = runner.state === "busy" || runner.jobId !== null;
  let asked = true;
  if (runner.githubRunnerId !== null && (runner.jobId === null || runner.jobConclusion === null)) {
    try {
      const found = await findJob(core, runner);
      if (found) recordJob(core, runnerId, found.job, found.where);
    } catch (error) {
      asked = false;
      core.log.warn("job_correlation_failed", { runnerId, error: errorMessage(error) });
    }
  }
  runner = getRunner(core.db, runnerId)!;
  if (runner.jobInterruptedAt !== null || runner.jobConclusion === "success") return;
  const now = core.clock.now();
  if (hadJob || runner.jobId !== null) {
    updateRunner(core.db, runnerId, { jobInterruptedAt: now, interruptionCause: cause, jobMayBeInterrupted: false }, now);
    appendRunnerEvent(core.db, runnerId, "job_interrupted", now, { cause });
    core.log.warn("job_interrupted", { runnerId, cause });
  } else if (!asked) {
    updateRunner(core.db, runnerId, { jobMayBeInterrupted: true, interruptionCause: cause }, now);
  } else return;
  core.bus.publish();
}
