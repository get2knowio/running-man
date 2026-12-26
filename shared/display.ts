/**
 * What the operator is told (specs/003-mac-capacity-control/data-model.md
 * "Derived values"). Pure, so the words on screen cannot drift from the rules.
 */
import type { JobResult, PoolStatus, RunnerDisplay, RunnerOutcome, RunnerState } from "./snapshot";

/** Times in server-written sentences are unambiguous rather than local. */
const clockTime = (ms: number) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;

export interface PoolStatusInput {
  inContact: boolean;
  lastSeenAt: number | null;
  enabled: boolean;
  everEnabled: boolean;
  drainRequestedAt: number | null;
  drainedConfirmedAt: number | null;
  target: number;
  effective: number;
  occupied: number;
  actual: { starting: number; idle: number; busy: number };
  nextLaunchAt: number | null;
  lastFailureReason: string | null;
  waitingFor: string[];
  holdSentence: string | null;
  /** What the operator has to put right before anything can start again. */
  needsAction: string | null;
  now: number;
}

const counts = ({ starting, idle, busy }: PoolStatusInput["actual"]) => `${starting} starting, ${idle} idle, ${busy} busy`;

/** First match wins. */
export function poolStatus(pool: PoolStatusInput): { status: PoolStatus; sentence: string } {
  if (!pool.inContact) {
    const last = pool.lastSeenAt === null ? "never" : clockTime(pool.lastSeenAt);
    return { status: "offline", sentence: `Offline — last contact ${last}. Last known: ${counts(pool.actual)}. Not confirmed.` };
  }
  if (!pool.enabled) {
    if (pool.drainedConfirmedAt !== null) {
      return { status: "drained", sentence: `Drained — nothing is running. Resume restores ${pool.target}.` };
    }
    if (pool.drainRequestedAt !== null || pool.occupied > 0) {
      const waiting = pool.waitingFor.length ? pool.waitingFor.join("; ") : "confirmation that nothing is left";
      return { status: "draining", sentence: `Draining — waiting for ${waiting}.` };
    }
    return { status: "stopped", sentence: "Not started." };
  }
  if (pool.needsAction !== null) return { status: "needs_action", sentence: `Needs action — ${pool.needsAction}` };
  if (pool.nextLaunchAt !== null && pool.now < pool.nextLaunchAt) {
    return {
      status: "failing",
      sentence: `Runners are failing to start — ${pool.lastFailureReason ?? "no reason recorded"} Next attempt ${clockTime(pool.nextLaunchAt)}.`,
    };
  }
  if (pool.actual.busy > 0) return { status: "busy", sentence: `Busy — ${pool.actual.busy} of ${pool.target} running a job.` };
  const ready = pool.actual.idle + pool.actual.busy;
  if (ready < pool.effective) {
    const held = pool.holdSentence ? ` ${pool.holdSentence}` : "";
    return { status: "starting", sentence: `Starting — ${ready} of ${pool.target} ready.${held}` };
  }
  return { status: "idle", sentence: `Idle — ${pool.target} ready.` };
}

export interface DisplayRunner {
  state: RunnerState;
  stateReason: string | null;
  contactLost: boolean;
  retireRequestedAt: number | null;
  stopRequestedAt: number | null;
  containerRemoved: boolean | null;
  registrationRetired: boolean | null;
}

const isEnded = (state: RunnerState) => state === "finished" || state === "failed";

/** First match wins. */
export function runnerDisplay(runner: DisplayRunner, pool: { enabled: boolean }): RunnerDisplay {
  if (runner.state === "failed") return "failed";
  if (runner.state === "finished") {
    return runner.containerRemoved === false || runner.registrationRetired === false ? "failed" : "finished";
  }
  if (runner.contactLost) return "offline";
  if (runner.retireRequestedAt !== null || !pool.enabled) return "draining";
  if (runner.state === "waiting") return "idle";
  if (runner.state === "busy") return "busy";
  return "starting";
}

/** How the runner itself ended. */
export function runnerOutcome(runner: Pick<DisplayRunner, "state" | "stateReason">): RunnerOutcome | null {
  if (!isEnded(runner.state)) return null;
  if (runner.stateReason?.startsWith("stopped_")) return "stopped";
  if (runner.state === "failed") return "failed";
  return runner.stateReason?.startsWith("retired_") ? "retired" : "finished_after_job";
}

/** Only what GitHub said; never derived from how the runner ended. */
export function jobResult(job: {
  jobRunId: number | null;
  jobId: number | null;
  jobUrl: string | null;
  jobConclusion: string | null;
}): JobResult {
  if (job.jobRunId === null) return { known: false };
  return { known: true, runId: job.jobRunId, jobId: job.jobId, url: job.jobUrl, conclusion: job.jobConclusion };
}
