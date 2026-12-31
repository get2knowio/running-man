/** How a runner ends: registration retirement, job correlation and worker reports. */
import type { RunnerEventReport } from "../../shared/protocol";
import type { InterruptionCause, RetireReason } from "../../shared/snapshot";
import type { JobMatch } from "../github/client";
import { appendRunnerEvent, listRunnerEvents, scrubText } from "../db/events";
import { ACTIVE_STATES, getRunner, isTerminal, transition, updateRunner, type Runner, type RunnerPatch } from "../db/runners";
import { getSettings } from "../db/settings";
import { getHost } from "../db/hosts";
import { endsWithoutStatus, normalizeArch } from "../../shared/offerings";
import { evaluateEngine } from "../../shared/verification";
import { noteRunnerAvailable, noteRunnerEnded } from "./backoff";
import type { Core } from "./context";
import { markInterrupted } from "./interrupted";
import { errorMessage } from "./log";

/**
 * How long after a clean exit GitHub may still be catching up: the job not yet
 * listed, the registration not yet removed. Until then the exit is not judged.
 */
import { listRepositories } from "../db/targets";
import { repositoryOf, type Where } from "../github/client";
import { placeOfRunner } from "./targets";
import { ofScaleSet, removeScaleSetRegistration, scaleSetRunnerExists } from "./scale-set-runners";
import { setRestJob } from "../db/scale-sets";
export const EXIT_SETTLE_MS = 30_000;

/** Cleanup flags of a runner that never had a container or a registration. */
export const NEVER_LAUNCHED: RunnerPatch = { containerRemoved: true, registrationRetired: true };

/**
 * What to call the runner's repository when asking GitHub. After a rename the
 * name it was launched under may belong to another repository.
 */
export function repoName(core: Core, runner: Pick<Runner, "repoId" | "repoFullName">): string {
  const { repo } = getSettings(core.db);
  return repo?.id === runner.repoId ? repo.fullName : runner.repoFullName;
}

/** Where the runner is registered: its repository, or its organization's runner group (0.7.0). */
export function placeOf(core: Core, runner: Pick<Runner, "targetId" | "repoId" | "repoFullName">): Where {
  return placeOfRunner(core, runner) ?? repoName(core, runner);
}

/**
 * The repositories in which the runner's job is to be looked for. A runner of an organization's group
 * has no repository of its own: its job is in one of those the group serves, and once found, in that one.
 */
export function jobPlaces(core: Core, runner: Pick<Runner, "targetId" | "repoId" | "repoFullName" | "jobRepoFullName">): Where[] {
  const place = placeOf(core, runner);
  if (typeof place === "string" || place.kind === "repository") return [place];
  const names = runner.jobRepoFullName !== null ? [runner.jobRepoFullName] : listRepositories(core.db, runner.targetId!).map((repo) => repo.fullName);
  return names.map((repoFullName) => ({ kind: "repository" as const, installationId: place.installationId, repoFullName }));
}

/**
 * The first of the runner's repositories that knows a job of its. With one repository to ask, as always
 * before 0.7.0, it is one request and nothing more.
 */
export function findJob(core: Core, runner: Runner): Promise<{ job: JobMatch; where: Where } | null> {
  const places = jobPlaces(core, runner);
  const ask = (where: Where) => core.github.findJobForRunner(where, runner.name, runner.jobRunId).then((job) => (job ? { job, where } : null));
  if (places.length === 1) return ask(places[0]!);
  return places.reduce<Promise<{ job: JobMatch; where: Where } | null>>((found, where) => found.then((earlier) => earlier ?? ask(where)), Promise.resolve(null));
}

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
    noteRunnerEnded(core, getRunner(core.db, runnerId)!);
    logState(core, runnerId);
    core.bus.publish();
  }
  return ended;
}

/** Retires a runner that has no registration yet: no GitHub call, and not a failure. */
export function cancelUnlaunched(core: Core, runnerId: string, reason: RetireReason): boolean {
  const now = core.clock.now();
  const why = "retired_before_start: Withdrawn before it came online.";
  const ended = transition(core.db, runnerId, ["requested", "verifying"], "finished", now, {
    patch: { ...NEVER_LAUNCHED, stateReason: why, retireRequestedAt: now, retireReason: reason },
    event: "retired",
    detail: { reason },
  });
  if (ended) {
    core.log.info("retirement", { runnerId, reason, outcome: "cancelled" });
    logState(core, runnerId);
    core.bus.publish();
  }
  return ended;
}

/** A job arrived before the runner could be withdrawn: the job is honoured (FR-022). */
export function yieldToJob(core: Core, runnerId: string, source: "github" | "mac"): void {
  const runner = getRunner(core.db, runnerId);
  if (!runner || isTerminal(runner.state) || runner.retireRequestedAt === null) return;
  const now = core.clock.now();
  const patch: RunnerPatch = { retireRequestedAt: null, retireReason: null };
  if (!transition(core.db, runnerId, ["starting", "waiting"], "busy", now, { patch, event: "busy" })) {
    updateRunner(core.db, runnerId, patch, now);
  }
  appendRunnerEvent(core.db, runnerId, "retire_yielded_to_job", now, { source });
  noteRunnerAvailable(core, runner);
  core.log.info("retirement", { runnerId, outcome: "yielded_to_job", source });
  logState(core, runnerId);
  core.bus.publish();
}

/** Asks the runner's host to remove its container again and report. Saved, so a restart keeps it. */
export function requestCleanup(core: Core, runnerId: string): void {
  const now = core.clock.now();
  updateRunner(core.db, runnerId, { cleanupRequestedAt: now }, now);
  appendRunnerEvent(core.db, runnerId, "cleanup_requested", now);
  core.sent.delete(`cleanup:${runnerId}`);
  core.bus.publish();
}

/** Deletes the GitHub registration. Safe to repeat; a failure is recorded for retry. */
export async function retireRegistration(core: Core, runnerId: string): Promise<boolean> {
  const runner = getRunner(core.db, runnerId)!;
  if (runner.registrationRetired === true) return true;
  let retired = true;
  const detail: Record<string, unknown> = {};
  try {
    let githubRunnerId = runner.githubRunnerId;
    if (ofScaleSet(runner)) {
      // Not REST's to remove (011): the scale-set interface, or nothing. A job still running there keeps it.
      const removal = await removeScaleSetRegistration(core, runner);
      if (removal !== "removed") {
        retired = false;
        detail.reason = removal === "busy" ? "job_running" : "not_answered";
      }
      githubRunnerId = null;
    } else if (githubRunnerId === null && runner.launchClaimedAt !== null) {
      // GitHub may have registered a claimed runner although its answer never arrived.
      githubRunnerId = await core.github.findRunnerId(placeOf(core, runner), runner.name);
    }
    if (githubRunnerId !== null) await core.github.deleteRunner(placeOf(core, runner), githubRunnerId);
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
  core.sent.delete(`stop:${runnerId}`);
  core.sent.delete(`retire:${runnerId}`);
  core.sent.delete(`withdraw:${runnerId}`);
  noteRunnerEnded(core, getRunner(core.db, runnerId)!);
  logState(core, runnerId);
  core.bus.publish();
}

/** Saves what GitHub said about the job this runner took. */
export function recordJob(core: Core, runnerId: string, job: JobMatch, where?: Where): void {
  const runner = getRunner(core.db, runnerId)!;
  const now = core.clock.now();
  // A runner of an organization learns its repository from its job.
  const repoFullName = where === undefined ? null : repositoryOf(where);
  if (runner.repoId === 0 && runner.jobRepoFullName === null && repoFullName !== null && runner.targetId !== null) {
    const served = listRepositories(core.db, runner.targetId).find((repo) => repo.fullName === repoFullName);
    updateRunner(core.db, runnerId, { jobRepoFullName: repoFullName, jobRepoId: served?.repoId ?? null }, now);
  }
  // GitHub can say only later that a job believed lost had in fact finished.
  const finished: RunnerPatch =
    job.conclusion === "success" ? { jobInterruptedAt: null, interruptionCause: null, jobMayBeInterrupted: false } : {};
  updateRunner(
    core.db,
    runnerId,
    { jobRunId: job.runId, jobId: job.jobId, jobUrl: job.url, jobConclusion: job.conclusion, ...finished },
    now
  );
  // The same job, as the scale set's messages know it: joined here, by the runner that ran it, so it is counted once (011).
  if (ofScaleSet(runner)) setRestJob(core.db, runnerId, job.jobId, job.url);
  if (runner.jobId === null) appendRunnerEvent(core.db, runnerId, "job_matched", now, { runId: job.runId, jobId: job.jobId });
  if (runner.jobId === null || runner.jobConclusion !== job.conclusion) core.bus.publish();
}

/** Best effort: which job did this runner take (FR-034)? Never guessed. */
export async function correlateJob(core: Core, runnerId: string): Promise<Runner> {
  const runner = getRunner(core.db, runnerId)!;
  try {
    const found = await findJob(core, runner);
    if (found) recordJob(core, runnerId, found.job, found.where);
  } catch (error) {
    core.log.warn("job_correlation_failed", { runnerId, error: errorMessage(error) });
  }
  return getRunner(core.db, runnerId)!;
}

/** What took a container away, as far as its host's latest engine report tells. */
function lossCause(core: Core, runner: Pick<Runner, "hostId" | "runnerArch">): InterruptionCause {
  const engine = getHost(core.db, runner.hostId)?.engine;
  const arch = normalizeArch(runner.runnerArch) ?? "arm64";
  return engine && !evaluateEngine(engine.facts, engine.errors, arch).pass ? "engine_stopped" : "container_lost";
}

/**
 * The container exited: decide finished or failed, and retire the registration.
 * A `null` code means it was gone when looked for.
 */
export async function finalizeExit(core: Core, runnerId: string, exitCode: number | null, cause?: InterruptionCause): Promise<void> {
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
      // A scale set's runner is asked after where it was registered: the id REST lists it under is not relied on (011).
      removedByGitHub = ofScaleSet(runner) ? (await scaleSetRunnerExists(core, runner)) === false : (await core.github.getRunner(placeOf(core, runner), runner.githubRunnerId)) === null;
    } catch (error) {
      core.log.warn("runner_lookup_failed", { runnerId, error: errorMessage(error) });
    }
  }
  runner = getRunner(core.db, runnerId)!;
  // A kind whose end carries no exit status (a guest that shut itself down, or is gone): nothing is read from
  // the missing number. GitHub's record of the job says what became of it (005 FR-030).
  const silent = exitCode === null && endsWithoutStatus(runner.offering);
  const tookJob = runner.state === "busy" || runner.jobId !== null || (removedByGitHub && (exitCode === 0 || silent));
  const stopped = runner.stopRequestedAt !== null;
  const retiring = runner.retireRequestedAt !== null;

  if (tookJob) {
    // It came online, took its job and ended without a tick in between.
    if (runner.state === "starting") noteRunnerAvailable(core, runner);
    if (retiring) yieldToJob(core, runnerId, "github");
    if (stopped && runner.jobConclusion !== "success") {
      await markInterrupted(core, runnerId, "operator_stop");
      return endRunner(core, runnerId, "failed", "stopped_while_busy: Stopped by the operator while a job was running.");
    }
    // The runner itself exits 0 after its job; anything else means it was killed.
    if (silent && runner.jobConclusion === null) {
      // GitHub can take a moment to show how the job ended; the reconciler asks again before it is called lost.
      const exited = listRunnerEvents(core.db, runnerId).find((event) => event.type === "container_exited");
      if (exited && core.clock.now() - exited.at < EXIT_SETTLE_MS) return;
    }
    // A job GitHub records as failed or cancelled ended by itself: it was not interrupted by the guest's end.
    if (silent && runner.jobConclusion !== null) return endRunner(core, runnerId, "finished", null);
    if (exitCode !== 0 && runner.jobConclusion !== "success") {
      await markInterrupted(core, runnerId, cause ?? lossCause(core, runner));
      if (getRunner(core.db, runnerId)!.jobConclusion === null) {
        const code = exitCode === null ? "exit code unknown" : `code ${exitCode}`;
        return endRunner(core, runnerId, "failed", `container_lost: The container ended (${code}) while a job was running.`);
      }
    }
    return endRunner(core, runnerId, "finished", null);
  }
  if (stopped) {
    return runner.state === "waiting"
      ? endRunner(core, runnerId, "finished", "stopped_before_job: Stopped by the operator before a job arrived.")
      : endRunner(core, runnerId, "failed", "stopped_before_start: Stopped by the operator before the runner came online.");
  }
  if (retiring) {
    const reason =
      runner.state === "waiting"
        ? "retired_before_job: Withdrawn by the pool before a job arrived."
        : "retired_before_start: Withdrawn before it came online.";
    appendRunnerEvent(core.db, runnerId, "retired", core.clock.now(), { reason: runner.retireReason });
    core.log.info("retirement", { runnerId, reason: runner.retireReason, outcome: "retired" });
    return endRunner(core, runnerId, "finished", reason);
  }
  // A one-job runner exits cleanly only after its job. GitHub can take a moment
  // to show that, so the reconciler asks again before this is called a failure.
  if (exitCode === 0) {
    const exited = listRunnerEvents(core.db, runnerId).find((event) => event.type === "container_exited");
    if (exited && core.clock.now() - exited.at < EXIT_SETTLE_MS) return;
  }
  const code = exitCode === null ? "exit code unknown" : `code ${exitCode}`;
  return endRunner(core, runnerId, "failed", `exited_before_job: The runner exited (${code}) before taking a job.`);
}

/** Applies a report from a paired host about one of its own runners. */
export async function applyWorkerReport(
  core: Core,
  runnerId: string,
  report: RunnerEventReport,
  cause?: InterruptionCause
): Promise<void> {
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
      updateRunner(core.db, runnerId, { processExitCode: report.exitCode }, now);
      await finalizeExit(core, runnerId, report.exitCode, cause);
      core.kick();
      return;
    case "adopted":
      if (!launched || isTerminal(runner.state)) return;
      updateRunner(core.db, runnerId, { adoptedAt: now }, now);
      appendRunnerEvent(core.db, runnerId, "adopted", now, { containerId: report.containerId });
      core.bus.publish();
      return;
    case "start_failed":
      if (!launched) return;
      await endRunner(core, runnerId, "failed", `start_failed: ${scrubText(report.reason)}`);
      core.kick();
      return;
    case "declined": {
      if (runner.state !== "requested" && runner.state !== "verifying") return;
      const detail = report.detail ? scrubText(report.detail) : null;
      appendRunnerEvent(core.db, runnerId, "declined", now, { reason: report.reason, ...(detail ? { note: detail } : {}) });
      failUnlaunched(
        core,
        runnerId,
        detail ? `runner_limits: The host declined: ${detail}` : "local_limit: The host declined: it is at its local maximum of runners."
      );
      core.kick();
      return;
    }
    case "retire_declined":
      // The host is asked only after GitHub let the registration go, so that stays recorded.
      if (runner.retireRequestedAt !== null && runner.registrationRetired === true) yieldToJob(core, runnerId, "mac");
      return;
    case "cleanup":
      // A failure answers the request too: the operator decides whether to ask again.
      updateRunner(
        core.db,
        runnerId,
        { containerRemoved: report.containerRemoved, ...(report.containerRemoved ? {} : { cleanupRequestedAt: null }) },
        now
      );
      appendRunnerEvent(core.db, runnerId, "cleanup_container", now, {
        removed: report.containerRemoved,
        ...(report.detail ? { note: report.detail } : {}),
      });
      core.log[report.containerRemoved ? "info" : "warn"]("cleanup_container", { runnerId, removed: report.containerRemoved });
      core.bus.publish();
      core.kick();
      return;
  }
}
