/**
 * Always-on reconciliation of runner state with GitHub and the Mac's contact,
 * followed by the capacity step, independent of any connected browser.
 * Everything it needs is in the database, so it resumes where it left off.
 */
import { getCapacity } from "../db/capacity";
import { appendRunnerEvent, listRunnerEvents } from "../db/events";
import { getPairedHost, isInContact } from "../db/hosts";
import { getRunner, isTerminal, listActiveRunners, listEndedSince, transition, updateRunner, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import type { ListedRunner } from "../github/client";
import { noteRunnerAvailable } from "./backoff";
import { runCapacityStep, type Listing } from "./capacity";
import type { Core } from "./context";
import { correlateJob, endRunner, failUnlaunched, finalizeExit, logState, recordJob, requestCleanup, yieldToJob } from "./lifecycle";
import { errorMessage } from "./log";

export const TICK_MS = 5_000;
export const CONTAINER_START_TIMEOUT_MS = 2 * 60 * 1000;
export const OFFLINE_GRACE_MS = 2 * 60 * 1000;
/** How long after a runner ends we still look for its job and the job's conclusion. */
export const CONCLUSION_WINDOW_MS = 5 * 60 * 1000;
/** The least time between two searches of a repository, however many runners are looked for. */
const CORRELATE_EVERY_MS = 15_000;
/** The Mac never reported a container, so there is no job to find: a pool that keeps failing must not keep searching GitHub. */
const NEVER_STARTED = /^(start_failed|container_start_timeout):/;

export function createReconciler(core: Core) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let lastInContact: boolean | null = null;
  const offlineSince = new Map<string, number>();
  const correlatedAt = new Map<string, number>();
  const searchedAt = new Map<string, number>();

  function trackContact(): boolean {
    const host = getPairedHost(core.db);
    const inContact = host !== null && isInContact(host, core.clock.now());
    if (lastInContact !== null && lastInContact !== inContact) core.bus.publish();
    lastInContact = inContact;
    return inContact;
  }

  /** One listing per repository (in practice one) answers for every runner. */
  async function list(repoFullName: string): Promise<Listing> {
    const at = core.clock.now();
    try {
      return { at, runners: await core.github.listRunners(repoFullName) };
    } catch (error) {
      core.log.warn("runner_lookup_failed", { error: errorMessage(error) });
      return null;
    }
  }

  /** One scan for every runner whose job, or its conclusion, is still unknown. */
  async function correlate(runners: Runner[]) {
    const now = core.clock.now();
    // The longer ago a runner ended, the less likely its job still turns up. One
    // search can cost dozens of calls, and a pool that keeps failing always has one.
    const due = (r: Runner) =>
      now - (correlatedAt.get(r.id) ?? -Infinity) >= Math.max(CORRELATE_EVERY_MS, r.endedAt === null ? 0 : (now - r.endedAt) / 2);
    for (const id of correlatedAt.keys()) if (!runners.some((r) => r.id === id)) correlatedAt.delete(id);
    for (const [repo, group] of Map.groupBy(runners, (r) => r.repoFullName)) {
      if (!group.some(due) || now - (searchedAt.get(repo) ?? -Infinity) < CORRELATE_EVERY_MS) continue;
      searchedAt.set(repo, now);
      for (const runner of group) correlatedAt.set(runner.id, now);
      try {
        const jobs = await core.github.findJobsForRunners(
          repo,
          group.map((r) => r.name),
          group.flatMap((r) => (r.jobRunId === null ? [] : [r.jobRunId]))
        );
        for (const runner of group) {
          const job = jobs.get(runner.name);
          if (job) recordJob(core, runner.id, job);
        }
      } catch (error) {
        core.log.warn("job_correlation_failed", { error: errorMessage(error) });
      }
    }
  }

  /** The Mac listed its containers since this runner last changed state, and has nothing of it. */
  function goneFromMac(runner: Runner): boolean {
    const host = getPairedHost(core.db);
    return (
      host?.id === runner.hostId &&
      host.inventory?.ok === true &&
      (host.inventoryReportedAt ?? 0) > runner.stateChangedAt &&
      !host.inventory.runners.some((entry) => entry.runnerId === runner.id)
    );
  }

  async function reconcile(runner: Runner, inContact: boolean, status: ListedRunner | null | undefined) {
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
      requestCleanup(core, runner.id);
      if (runner.retireRequestedAt !== null) {
        return endRunner(core, runner.id, "finished", "retired_before_start: Withdrawn before it came online.");
      }
      return endRunner(core, runner.id, "failed", "container_start_timeout: The Mac did not start the container within 2 minutes.");
    }
    if (runner.githubRunnerId === null) return;

    const hostLost = async () => {
      requestCleanup(core, runner.id);
      return endRunner(core, runner.id, "failed", "host_lost: Stopped by the operator while neither the Mac nor GitHub could be reached.");
    };
    const stoppedLongAgo = () => {
      const { state, stopRequestedAt } = getRunner(core.db, runner.id)!;
      return !inContact && !isTerminal(state) && stopRequestedAt !== null && now - stopRequestedAt >= OFFLINE_GRACE_MS;
    };

    // Its registration was withdrawn on purpose, so GitHub has nothing more to
    // say about it. Only the Mac can say that the container is gone.
    if (runner.registrationRetired === true) {
      if (stoppedLongAgo()) return hostLost();
      // Kept for a job by the Mac, so no command asks about it any more. Should its
      // worker have died with it, the Mac's own list is the only sign that it went.
      if (inContact && containerStarted && runner.retireRequestedAt === null && goneFromMac(runner)) {
        const { jobConclusion } = await correlateJob(core, runner.id);
        requestCleanup(core, runner.id);
        return jobConclusion !== null
          ? endRunner(core, runner.id, "finished", null)
          : endRunner(core, runner.id, "failed", "container_lost: The Mac no longer has the container and did not report how it ended.");
      }
      return;
    }

    // Not knowing is not the same as the runner being gone.
    if (status === undefined) {
      // With the Mac gone too, nothing would ever end a runner the operator has stopped.
      if (stoppedLongAgo()) return hostLost();
      return;
    }
    const current = getRunner(core.db, runner.id)!;
    if (isTerminal(current.state)) return;

    if (status?.status === "online") {
      offlineSince.delete(runner.id);
      if (transition(core.db, runner.id, ["starting"], "waiting", now, { event: "online" })) {
        noteRunnerAvailable(core, runner.hostId);
        logState(core, runner.id);
        core.bus.publish();
      }
      if (status.busy) {
        if (current.retireRequestedAt !== null) yieldToJob(core, runner.id, "github");
        else if (transition(core.db, runner.id, ["waiting"], "busy", now, { event: "busy" })) {
          logState(core, runner.id);
          core.bus.publish();
        }
      }
      return;
    }

    // Offline, or no longer registered. A runner that is still starting is allowed to be.
    if (current.state === "starting" && !containerStarted) return;
    // One being withdrawn is expected to vanish; its own path ends it.
    if (current.retireRequestedAt !== null) return;
    const since = offlineSince.get(runner.id) ?? now;
    offlineSince.set(runner.id, since);
    if (now - since < OFFLINE_GRACE_MS) return;
    offlineSince.delete(runner.id);
    requestCleanup(core, runner.id);
    return endRunner(
      core,
      runner.id,
      "failed",
      inContact
        ? "runner_lost: GitHub reported the runner gone or offline for 2 minutes."
        : "host_lost: Contact with the Mac was lost and GitHub reports the runner gone or offline."
    );
  }

  /** Whether a drain is waiting for GitHub to confirm it. */
  function drainPending(): string | null {
    const host = getPairedHost(core.db);
    if (!host) return null;
    const capacity = getCapacity(core.db, host.id);
    if (capacity.enabled || capacity.drainRequestedAt === null || capacity.drainedConfirmedAt !== null) return null;
    return getSettings(core.db).repo?.fullName ?? null;
  }

  async function pass(): Promise<void> {
    const inContact = trackContact();
    const active = listActiveRunners(core.db);

    const listings = new Map<string, Listing>();
    for (const runner of active) {
      if (runner.githubRunnerId !== null && !listings.has(runner.repoFullName)) {
        listings.set(runner.repoFullName, await list(runner.repoFullName));
      }
    }
    for (const runner of active) {
      const listing = listings.get(runner.repoFullName);
      const status = listing ? (listing.runners.find((r) => r.id === runner.githubRunnerId) ?? null) : undefined;
      const current = getRunner(core.db, runner.id)!;
      // Registered after the listing was asked for: it says nothing about this one.
      if (!isTerminal(current.state)) await reconcile({ ...current, githubRunnerId: runner.githubRunnerId }, inContact, status);
    }

    // GitHub can list a job, or its conclusion, some time after the runner has gone.
    await correlate([
      ...listActiveRunners(core.db).filter((r) => r.state === "busy" && r.jobId === null),
      ...listEndedSince(core.db, core.clock.now() - CONCLUSION_WINDOW_MS).filter(
        (r) =>
          r.githubRunnerId !== null && !NEVER_STARTED.test(r.stateReason ?? "") && (r.jobId === null || r.jobConclusion === null)
      ),
    ]);

    const repo = drainPending();
    if (repo && !listings.has(repo)) listings.set(repo, await list(repo));
    await runCapacityStep(core, repo ? (listings.get(repo) ?? null) : null);
  }

  /** Never two passes at once; a call during a pass runs one more and waits for it. */
  function tick(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        try {
          await pass();
        } catch (error) {
          core.log.error("reconcile_failed", { error: errorMessage(error) });
        }
      } while (again);
      running = null;
    })();
    return running;
  }

  const kick = () => void tick();
  core.kick = kick;

  return {
    tick,
    kick,
    start() {
      timer ??= setInterval(kick, TICK_MS);
      kick();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
