/**
 * Always-on reconciliation of runner state with GitHub and the Mac's contact,
 * independent of any connected browser. Everything it needs is in the database,
 * so it resumes where it left off after a restart.
 */
import { appendRunnerEvent, listRunnerEvents } from "../db/events";
import { getPairedHost, isInContact } from "../db/hosts";
import { getActiveRunner, getRunner, isTerminal, listEndedRunners, transition, updateRunner, type Runner } from "../db/runners";
import type { RunnerStatus } from "../github/client";
import type { Core } from "./context";
import { correlateJob, endRunner, failUnlaunched, finalizeExit, logState } from "./lifecycle";
import { errorMessage } from "./log";

export const TICK_MS = 5_000;
export const CONTAINER_START_TIMEOUT_MS = 2 * 60 * 1000;
export const OFFLINE_GRACE_MS = 2 * 60 * 1000;
/** How long after a runner ends we still look for its job and the job's conclusion. */
export const CONCLUSION_WINDOW_MS = 5 * 60 * 1000;
const RECENTLY_ENDED = 5;
const CORRELATE_EVERY_MS = 15_000;

export function createReconciler(core: Core) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;
  let lastInContact: boolean | null = null;
  const offlineSince = new Map<string, number>();
  const correlatedAt = new Map<string, number>();

  async function correlateThrottled(runnerId: string) {
    const last = correlatedAt.get(runnerId);
    if (last !== undefined && core.clock.now() - last < CORRELATE_EVERY_MS) return;
    correlatedAt.set(runnerId, core.clock.now());
    await correlateJob(core, runnerId);
  }

  function trackContact(): boolean {
    const host = getPairedHost(core.db);
    const inContact = host !== null && isInContact(host, core.clock.now());
    if (lastInContact !== null && lastInContact !== inContact) core.bus.publish();
    lastInContact = inContact;
    return inContact;
  }

  async function reconcile(runner: Runner, inContact: boolean) {
    const now = core.clock.now();
    const events = listRunnerEvents(core.db, runner.id);

    // The server stopped between recording the exit and finishing the runner.
    const exited = events.find((event) => event.type === "container_exited");
    if (exited) return finalizeExit(core, runner.id, Number(exited.detail.exitCode));

    if (runner.contactLost === inContact) {
      updateRunner(core.db, runner.id, { contactLost: !inContact }, now);
      appendRunnerEvent(core.db, runner.id, inContact ? "contact_restored" : "contact_lost", now);
      core.log.warn(inContact ? "contact_restored" : "contact_lost", { runnerId: runner.id });
      core.bus.publish();
    }

    if (runner.state === "requested" || runner.state === "verifying") {
      if (now >= runner.launchExpiresAt) {
        failUnlaunched(core, runner.id, "launch_expired: The launch ticket was not claimed within 2 minutes.");
      }
      return;
    }

    const containerStarted = events.some((event) => event.type === "container_started");
    if (runner.state === "starting" && !containerStarted && now - runner.launchClaimedAt! >= CONTAINER_START_TIMEOUT_MS) {
      core.commands.cleanups.add(runner.id);
      return endRunner(core, runner.id, "failed", "container_start_timeout: The Mac did not start the container within 2 minutes.");
    }
    if (runner.githubRunnerId === null) return;

    let status: RunnerStatus | null;
    try {
      status = await core.github.getRunner(runner.repoFullName, runner.githubRunnerId);
    } catch (error) {
      // Not knowing is not the same as the runner being gone.
      core.log.warn("runner_lookup_failed", { runnerId: runner.id, error: errorMessage(error) });
      // With the Mac gone too, nothing would ever end a runner the operator has stopped.
      const { state, stopRequestedAt } = getRunner(core.db, runner.id)!;
      if (inContact || isTerminal(state) || stopRequestedAt === null || now - stopRequestedAt < OFFLINE_GRACE_MS) return;
      core.commands.cleanups.add(runner.id);
      return endRunner(core, runner.id, "failed", "host_lost: Stopped by the operator while neither the Mac nor GitHub could be reached.");
    }
    const current = getRunner(core.db, runner.id)!;
    if (isTerminal(current.state)) return;

    if (status?.status === "online") {
      offlineSince.delete(runner.id);
      if (transition(core.db, runner.id, ["starting"], "waiting", now, { event: "online" })) {
        logState(core, runner.id);
        core.bus.publish();
      }
      if (status.busy) {
        if (transition(core.db, runner.id, ["waiting"], "busy", now, { event: "busy" })) {
          logState(core, runner.id);
          core.bus.publish();
        }
        if (getRunner(core.db, runner.id)!.jobId === null) await correlateThrottled(runner.id);
      }
      return;
    }

    // Offline, or no longer registered. A runner that is still starting is allowed to be.
    if (current.state === "starting" && !containerStarted) return;
    const since = offlineSince.get(runner.id) ?? now;
    offlineSince.set(runner.id, since);
    if (now - since < OFFLINE_GRACE_MS) return;
    offlineSince.delete(runner.id);
    core.commands.cleanups.add(runner.id);
    return endRunner(
      core,
      runner.id,
      "failed",
      inContact
        ? "runner_lost: GitHub reported the runner gone or offline for 2 minutes."
        : "host_lost: Contact with the Mac was lost and GitHub reports the runner gone or offline."
    );
  }

  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      const inContact = trackContact();
      const runner = getActiveRunner(core.db);
      if (runner) await reconcile(runner, inContact);

      // GitHub can list a job, or its conclusion, some time after the runner has gone.
      for (const ended of listEndedRunners(core.db, RECENTLY_ENDED)) {
        if (ended.githubRunnerId === null || core.clock.now() - ended.endedAt! >= CONCLUSION_WINDOW_MS) continue;
        if (ended.jobId === null || ended.jobConclusion === null) await correlateThrottled(ended.id);
      }
    } catch (error) {
      core.log.error("reconcile_failed", { error: errorMessage(error) });
    } finally {
      ticking = false;
    }
  }

  return {
    tick,
    start() {
      timer ??= setInterval(() => void tick(), TICK_MS);
      void tick();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
