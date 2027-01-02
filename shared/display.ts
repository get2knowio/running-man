/**
 * What the operator is told (specs/003-mac-capacity-control/data-model.md
 * "Derived values"). Pure, so the words on screen cannot drift from the rules.
 */
import type {
  Agreement,
  ContactEpisode,
  CountsView,
  InterruptionCause,
  JobResult,
  PoolStatus,
  RunnerDisplay,
  RunnerOutcome,
  RunnerState,
} from "./snapshot";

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
  /**
   * How many runners of this kind what is served asks for here in all, by its maximums (`askedInAll`,
   * shared/allocation.ts), when that is fewer than `effective`: the pool is then full at this number, and the
   * slots beyond it are free and not "starting" (issue #323). Left out, or null: as many as `effective`.
   */
  asked?: number | null;
  /** Whether scale sets are on: what a slot left free is said to be free for. */
  scaleSets?: boolean;
  occupied: number;
  actual: { starting: number; idle: number; busy: number };
  nextLaunchAt: number | null;
  lastFailureReason: string | null;
  waitingFor: string[];
  holdSentence: string | null;
  /** What the operator has to put right before anything can start again. */
  needsAction: string | null;
  /** Why nothing is being started although the host is in contact: it has not said what it has. */
  reconciling?: string | null;
  /**
   * The host is held for an update of its worker: what to say of it. Not the operator's Drain, and not runners
   * that are "starting": nothing is started here until the update is over, and what was asked for is kept.
   */
  updating?: { phase: "draining" | "restarting"; targetVersion: string } | null;
  /** When an out-of-contact Mac's idle runners are, or were, withdrawn from GitHub. */
  withdrawal?: { at: number; done: boolean } | null;
  now: number;
}

const counts = ({ starting, idle, busy }: PoolStatusInput["actual"]) => `${starting} starting, ${idle} idle, ${busy} busy`;

/** First match wins. */
export function poolStatus(pool: PoolStatusInput): { status: PoolStatus; sentence: string } {
  if (!pool.inContact) {
    const last = pool.lastSeenAt === null ? "never" : clockTime(pool.lastSeenAt);
    const withdrawal = pool.withdrawal
      ? pool.withdrawal.done
        ? ` Idle runners were withdrawn from GitHub at ${clockTime(pool.withdrawal.at)}.`
        : ` Idle runners will be withdrawn from GitHub at ${clockTime(pool.withdrawal.at)}.`
      : "";
    return { status: "offline", sentence: `Offline — last contact ${last}. Last known: ${counts(pool.actual)}. Not confirmed.${withdrawal}` };
  }
  if (pool.reconciling) return { status: "reconciling", sentence: pool.reconciling };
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
  if (pool.updating) {
    const { phase, targetVersion } = pool.updating;
    const kept = `Your target of ${pool.target} is kept and is served again afterwards.`;
    if (phase === "restarting") return { status: "updating", sentence: `Updating — this host's worker is restarting on ${targetVersion}, and nothing is started here until it is back. ${kept}` };
    const left =
      pool.actual.busy > 0
        ? `waiting for ${pool.actual.busy} ${pool.actual.busy === 1 ? "job" : "jobs"} to finish`
        : pool.occupied > 0
          ? `withdrawing ${pool.occupied} ${pool.occupied === 1 ? "runner" : "runners"} without a job`
          : "no runner is left here";
    return { status: "updating", sentence: `Draining for an update of this host's worker to ${targetVersion} — ${left}. Nothing new is started here until the update is over. ${kept}` };
  }
  if (pool.nextLaunchAt !== null && pool.now < pool.nextLaunchAt) {
    return {
      status: "failing",
      sentence: `Runners are failing to start — ${pool.lastFailureReason ?? "no reason recorded"} Next attempt ${clockTime(pool.nextLaunchAt)}.`,
    };
  }
  if (pool.actual.busy > 0) return { status: "busy", sentence: `Busy — ${pool.actual.busy} of ${pool.target} running a job.` };
  const ready = pool.actual.idle + pool.actual.busy;
  // What "ready" is compared with: the standing runners that are asked for — never the slots the kind may hold
  // here when what is served asks for fewer. Where it asks for as many, the sentences are as they always were.
  const fewer = pool.asked != null && pool.asked < pool.effective;
  const wanted = fewer ? pool.asked! : pool.effective;
  if (ready < wanted) {
    const held = pool.holdSentence ? ` ${pool.holdSentence}` : "";
    return { status: "starting", sentence: `Starting — ${ready} of ${fewer ? wanted : pool.target} ready.${held}` };
  }
  if (!fewer) return { status: "idle", sentence: `Idle — ${pool.target} ready.` };
  const free = pool.effective - wanted;
  return {
    status: "idle",
    sentence: `Idle — ${ready} ready. What is served asks for ${wanted} of the ${pool.target} wanted here, by the maximum of each repository or organization: ${free === 1 ? "the other slot is" : `the other ${free} slots are`} left free${pool.scaleSets ? " for a scale set's job" : ""}, and nothing more is started.`,
  };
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

/** Whether what the host last measured matches what was asked for (spec FR-010). */
export function agreement(input: {
  inContact: boolean;
  reconciled: boolean;
  desiredChangedAt: number;
  inventoryAt: number | null;
  containers: number | null;
  wanted: number;
  /**
   * The most the host may rightly list, where that is more than `wanted`: slots that no standing runner is
   * asked for may hold a scale set's runner, or nothing (issue #323). Left out: exactly `wanted`.
   */
  most?: number;
}): Agreement {
  if (!input.inContact || !input.reconciled) return "unconfirmed";
  if (input.inventoryAt === null || input.containers === null || input.inventoryAt <= input.desiredChangedAt) return "pending";
  return input.containers >= input.wanted && input.containers <= Math.max(input.wanted, input.most ?? input.wanted) ? "confirmed" : "pending";
}

/** The three counts, each from its own source; one that is missing or out of date is null, never substituted. */
export function countsView(input: {
  active: number;
  /** When a record of this host's runners last changed. */
  changedAt: number;
  now: number;
  github: { owned: number; unrecognised: number; at: number } | null;
  /** What the host itself listed. */
  host: { containers: number; at: number; ok: boolean } | null;
}): CountsView {
  const { active, changedAt, now } = input;
  const github = input.github && input.github.at >= changedAt ? input.github : null;
  const host = input.host && input.host.ok && input.host.at >= changedAt ? input.host : null;
  return {
    records: { active, at: now },
    github,
    host,
    agree: github && host ? active === github.owned && active === host.containers : null,
  };
}

const CAUSES: Record<ContactEpisode["cause"], string> = {
  wake: "the host reported it was asleep",
  network: "the host reported that the network or server was out of reach",
  worker_restart: "the worker was restarted",
  engine_restart: "the container engine stopped or restarted",
  server_restart: "the server was restarted",
  unknown: "no cause was reported",
};

const duration = (ms: number) => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 120) return `about ${minutes} min`;
  return `about ${Math.round(minutes / 60)} h`;
};

/** One contact episode in plain words. */
export function episodeSentence(episode: ContactEpisode): string {
  const parts = [`Lost contact ${clockTime(episode.lostAt)}`];
  if (episode.restoredAt === null) return `${parts[0]}; not back yet.`;
  parts.push(
    `back ${clockTime(episode.restoredAt)} after ${duration(episode.restoredAt - episode.lostAt)}: ${CAUSES[episode.cause]}`
  );
  const r = episode.reconciliation;
  if (r) {
    const done = [
      `kept ${r.kept}`,
      r.removed ? `removed ${r.removed} leftover${r.removed === 1 ? "" : "s"}` : "",
      r.withdrawn ? `withdrew ${r.withdrawn} registration${r.withdrawn === 1 ? "" : "s"}` : "",
      r.cancelled ? `cancelled ${r.cancelled} launch${r.cancelled === 1 ? "" : "es"}` : "",
      r.interrupted ? `${r.interrupted} job${r.interrupted === 1 ? "" : "s"} interrupted` : "",
      r.left ? `left ${r.left} unrecognised` : "",
    ].filter(Boolean);
    parts.push(done.join(", "));
  }
  return `${parts.join("; ")}.`;
}

export const INTERRUPTION_CAUSES: Record<InterruptionCause, string> = {
  mac_sleep: "the host was asleep",
  engine_restart: "the container engine restarted",
  engine_stopped: "the container engine stopped",
  worker_restart: "the worker was restarted",
  container_lost: "the runner's container was lost",
  contact_lost: "contact with the host was lost",
  operator_stop: "an operator stopped the runner",
  revoked: "the host was revoked",
};
