/**
 * Always-on reconciliation of runner state with GitHub and each host's contact,
 * followed by each host's capacity step, independent of any connected browser.
 * Everything it needs is in the database, so it resumes where it left off.
 * GitHub is listed once per repository for every host (008 research R5); what
 * is then done for one host is fenced off, so that one host's failure never
 * stops another's step.
 */
import { listCovers } from "../../shared/protocol";
import { recordFleetState } from "./activity";
import { cloudTick } from "./cloud-guards";
import { listCapacities } from "../db/capacity";
import { appendRunnerEvent, listRunnerEvents } from "../db/events";
import { getActiveHost, isInContact, listActiveHosts, setReconcileState, type Host } from "../db/hosts";
import { appendHostEvent } from "../db/host-events";
import { OFFLINE_WITHDRAW_MS } from "../../shared/recovery";
import { getRunner, isTerminal, listActiveRunners, ticketText, listEndedSince, transition, updateRunner, type Runner } from "../db/runners";
import { reposWithOpenJobs } from "../db/jobs";
import { getSettings } from "../db/settings";
import type { ListedRunner } from "../github/client";
import { noteRunnerAvailable } from "./backoff";
import { runCapacityStep, type Listing } from "./capacity";
import { runScaleSetStep } from "./scale-set-plan";
import { jobOfRunner, ofScaleSet, removeScaleSetRegistration, scaleSetRunnerExists } from "./scale-set-runners";
import { somethingLeftHeld, windDownScaleSets } from "./scale-set-off";
import { scaleSetsActive } from "./scale-sets";
import { stepUpdates } from "./update";
import type { Core } from "./context";
import {
  correlateJob,
  endRunner,
  EXIT_SETTLE_MS,
  failUnlaunched,
  finalizeExit,
  logState,
  recordJob,
  repoName,
  placeOf,
  jobPlaces,
  requestCleanup,
  yieldToJob,
} from "./lifecycle";
import { markInterrupted } from "./interrupted";
import { isSettled, noteContactLost } from "./reconcile";
import { retryRevocations } from "./revoke";
import { errorMessage } from "./log";

export const TICK_MS = 5_000;
export const CONTAINER_START_TIMEOUT_MS = 2 * 60 * 1000;
export const OFFLINE_GRACE_MS = 2 * 60 * 1000;
import { listRepositories, listTargets } from "../db/targets";
import { placeKey, repositoryOf, type Where } from "../github/client";
import { isSingle, refreshTargets, settleTargets } from "./targets";
import { listingTrouble, listPlace, placeDeferred } from "./listing";
/** How long after a runner ends we still look for its job and the job's conclusion. */
export const CONCLUSION_WINDOW_MS = 5 * 60 * 1000;
/** The least time between two searches of a repository, however many runners are looked for. */
const CORRELATE_EVERY_MS = 15_000;
/** The host never reported a container, so there is no job to find: a pool that keeps failing must not keep searching GitHub. */
const NEVER_STARTED = /^(start_failed|container_start_timeout):/;
/** How it ended when the server withdrew it while it had no job: GitHub removes the registration of an idle runner only, so there is no job to look for. */
const WITHDRAWN_IDLE = /^(retired|stopped)_before_(job|start):/;
/** How many repositories of a group are searched in one pass for one runner whose job is not known. */
export const GROUP_REPOSITORIES_PER_PASS = 3;
const LOST_WITH_JOB = "container_lost: Contact with the host was lost and the job did not finish.";

export function createReconciler(core: Core) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  /** Whether each host was in contact at the last pass, to tell the dashboard when that changes. */
  const lastInContact = new Map<string, boolean>();
  const offlineSince = new Map<string, number>();
  /** When GitHub was first seen to have let go of a busy runner whose host is away. */
  const letGoSince = new Map<string, number>();
  const correlatedAt = new Map<string, number>();
  const searchedAt = new Map<string, number>();
  /** For a group's runner whose job is not found: the repositories already searched for it in the current round. */
  const triedPlaces = new Map<string, Set<string>>();
  /** And how many such rounds have found nothing. */
  const fruitlessRounds = new Map<string, number>();

  /** Notes for one host whether it is in contact. Says nothing of any other. */
  function trackContact(host: Host): boolean {
    const inContact = isInContact(host, core.clock.now());
    if (!inContact) noteContactLost(core, host);
    const before = lastInContact.get(host.id);
    if (before !== undefined && before !== inContact) core.bus.publish();
    lastInContact.set(host.id, inContact);
    return inContact;
  }

  /** What is done for one host is fenced: its failure is logged and the next host still has its turn. */
  async function fenced(host: Host, step: string, work: () => Promise<void> | void): Promise<void> {
    try {
      await work();
    } catch (error) {
      core.log.error("host_step_failed", { hostId: host.id, step, error: errorMessage(error) });
    }
  }

  /** One listing per repository (in practice one) answers for every runner. */
  function list(where: Where): Promise<Listing> {
    // A place GitHub refuses or does not answer for is asked again with a growing delay, not every tick.
    return listPlace(core, where, (answer) => (answer.ok ? { at: answer.at, runners: answer.runners } : null));
  }

  /**
   * Looks for the job of every runner whose job, or its conclusion, is still unknown: one search of a repository
   * answers for all the runners looked for there.
   *
   * A repository's runner, or a group's runner whose job has been found, has one repository to search. A group's
   * runner whose job is not known could have taken it in any repository of the group, and a fruitless search of one
   * repository can cost dozens of requests. So, for such a runner: the repositories the job observer last saw a
   * queued or running job in come first; at most `GROUP_REPOSITORIES_PER_PASS` are searched for it in one pass, a
   * different lot each time until every one has had its turn; and it is looked for no further once a search has
   * found its job.
   */
  async function correlate(runners: Runner[]) {
    const now = core.clock.now();
    // The longer ago a runner ended, the less likely its job still turns up. One
    // search can cost dozens of calls, and a pool that keeps failing always has one.
    // And each round through a group's repositories that found nothing makes the next less urgent: twice as long between
    // passes, up to a minute. A job GitHub lists late is still found; a runner whose job is never listed stops costing.
    const due = (r: Runner) =>
      now - (correlatedAt.get(r.id) ?? -Infinity) >=
      Math.max(CORRELATE_EVERY_MS * Math.min(4, 2 ** (fruitlessRounds.get(r.id) ?? 0)), r.endedAt === null ? 0 : (now - r.endedAt) / 2);
    for (const kept of [correlatedAt, triedPlaces, fruitlessRounds]) {
      for (const id of kept.keys()) if (!runners.some((r) => r.id === id)) kept.delete(id);
    }
    // Decided once, before any search: a search marks its runners as looked for, and a group's runner is looked for in
    // several repositories in the same pass.
    const dueNow = runners.filter(due);
    if (dueNow.length === 0) return;

    let open: Set<number> | null = null;
    const searches = new Map<string, { where: Where; group: Runner[] }>();
    for (const runner of dueNow) {
      let places = jobPlaces(core, runner);
      if (places.length > 1) {
        const tried = triedPlaces.get(runner.id) ?? new Set<string>();
        triedPlaces.set(runner.id, tried);
        // Every repository has had its turn: a new round, for a job GitHub lists late.
        if (places.every((place) => tried.has(placeKey(place)))) {
          tried.clear();
          fruitlessRounds.set(runner.id, (fruitlessRounds.get(runner.id) ?? 0) + 1);
        }
        open ??= reposWithOpenJobs(core.db);
        const busy = new Set(listRepositories(core.db, runner.targetId!).filter((repo) => open!.has(repo.repoId)).map((repo) => repo.fullName));
        const likely = (place: Where) => (busy.has(repositoryOf(place) ?? "") ? 0 : 1);
        places = places
          .filter((place) => !tried.has(placeKey(place)))
          .sort((a, b) => likely(a) - likely(b))
          .slice(0, GROUP_REPOSITORIES_PER_PASS);
      }
      for (const where of places) {
        const key = placeKey(where);
        if (!searches.has(key)) searches.set(key, { where, group: [] });
        searches.get(key)!.group.push(runner);
      }
    }

    const found = new Set<string>();
    for (const [key, { where: repo, group: all }] of searches) {
      // A runner whose job an earlier search of this pass found is not looked for again; with none left, nothing is asked.
      const group = all.filter((runner) => !found.has(runner.id));
      if (group.length === 0 || now - (searchedAt.get(key) ?? -Infinity) < CORRELATE_EVERY_MS) continue;
      searchedAt.set(key, now);
      for (const runner of group) {
        correlatedAt.set(runner.id, now);
        triedPlaces.get(runner.id)?.add(key);
      }
      try {
        const jobs = await core.github.findJobsForRunners(
          repo,
          group.map((r) => r.name),
          group.flatMap((r) => (r.jobRunId === null ? [] : [r.jobRunId]))
        );
        for (const runner of group) {
          const job = jobs.get(runner.name);
          if (!job) continue;
          recordJob(core, runner.id, job, repo);
          found.add(runner.id);
        }
      } catch (error) {
        core.log.warn("job_correlation_failed", { error: errorMessage(error) });
      }
    }
  }

  /** The host listed its containers since this runner last changed state, and has nothing of it. */
  function goneFromHost(runner: Runner): boolean {
    const host = getActiveHost(core.db, runner.hostId);
    return (
      host !== null &&
      listCovers(host.inventory, runner.executionMethod) &&
      (host.inventoryReportedAt ?? 0) > runner.stateChangedAt &&
      !host.inventory!.runners.some((entry) => entry.runnerId === runner.id)
    );
  }

  async function reconcile(runner: Runner, inContact: boolean, status: ListedRunner | null | undefined) {
    const now = core.clock.now();
    const events = listRunnerEvents(core.db, runner.id);

    // The server stopped between recording the exit and finishing the runner.
    const exited = events.find((event) => event.type === "container_exited");
    if (exited) return finalizeExit(core, runner.id, exited.detail.exitCode === null ? null : Number(exited.detail.exitCode));

    if (runner.contactLost === inContact) {
      updateRunner(core.db, runner.id, { contactLost: !inContact }, now);
      appendRunnerEvent(core.db, runner.id, inContact ? "contact_restored" : "contact_lost", now);
      core.log.warn(inContact ? "contact_restored" : "contact_lost", { runnerId: runner.id });
      core.bus.publish();
    }

    if (runner.state === "requested" || runner.state === "verifying") {
      if (now >= runner.launchExpiresAt) {
        failUnlaunched(core, runner.id, `launch_expired: The launch ticket was not claimed within ${ticketText(runner)}.`);
      }
      return;
    }

    const containerStarted = events.some((event) => event.type === "container_started" || event.type === "adopted");
    // What the host has is only known once it has said so.
    const host = getActiveHost(core.db, runner.hostId);
    const settled = inContact && host !== null && isSettled(host);
    if (settled && runner.state === "starting" && !containerStarted && now - runner.launchClaimedAt! >= CONTAINER_START_TIMEOUT_MS) {
      requestCleanup(core, runner.id);
      if (runner.retireRequestedAt !== null) {
        return endRunner(core, runner.id, "finished", "retired_before_start: Withdrawn before it came online.");
      }
      return endRunner(core, runner.id, "failed", "container_start_timeout: The host did not start the container within 2 minutes.");
    }
    if (runner.githubRunnerId === null) return;

    const hostLost = async () => {
      requestCleanup(core, runner.id);
      if (getRunner(core.db, runner.id)!.state === "busy") await markInterrupted(core, runner.id, "operator_stop");
      return endRunner(core, runner.id, "failed", "host_lost: Stopped by the operator while neither the host nor GitHub could be reached.");
    };
    const stoppedLongAgo = () => {
      const { state, stopRequestedAt } = getRunner(core.db, runner.id)!;
      return !inContact && !isTerminal(state) && stopRequestedAt !== null && now - stopRequestedAt >= OFFLINE_GRACE_MS;
    };

    // Its registration was withdrawn on purpose, so GitHub has nothing more to
    // say about it. Only the host can say that the container is gone.
    if (runner.registrationRetired === true) {
      if (stoppedLongAgo()) return hostLost();
      // Kept for a job by the host, so no command asks about it any more. Should its
      // worker have died with it, the host's own list is the only sign that it went.
      if (settled && containerStarted && runner.retireRequestedAt === null && goneFromHost(runner)) {
        const { jobConclusion } = await correlateJob(core, runner.id);
        requestCleanup(core, runner.id);
        if (jobConclusion !== "success") await markInterrupted(core, runner.id, "container_lost");
        return jobConclusion !== null
          ? endRunner(core, runner.id, "finished", null)
          : endRunner(core, runner.id, "failed", "container_lost: The host no longer has the container and did not report how it ended.");
      }
      return;
    }

    // Not knowing is not the same as the runner being gone.
    if (status === undefined) {
      // With the host gone too, nothing would ever end a runner the operator has stopped.
      if (stoppedLongAgo()) return hostLost();
      return;
    }
    const current = getRunner(core.db, runner.id)!;
    if (isTerminal(current.state)) return;

    if (status?.status === "online") {
      offlineSince.delete(runner.id);
      if (transition(core.db, runner.id, ["starting"], "waiting", now, { event: "online" })) {
        noteRunnerAvailable(core, runner);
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
    if (!inContact) {
      offlineSince.delete(runner.id);
      // Silence never takes a busy runner away: only GitHub saying it is over does.
      if (current.state === "busy") await endedWhileOffline(runner.id, status === null);
      return;
    }
    letGoSince.delete(runner.id);
    // Back but not yet reconciled: it says what happened itself.
    if (!settled) {
      offlineSince.delete(runner.id);
      return;
    }
    const since = offlineSince.get(runner.id) ?? now;
    offlineSince.set(runner.id, since);
    if (now - since < OFFLINE_GRACE_MS) return;
    offlineSince.delete(runner.id);
    requestCleanup(core, runner.id);
    if (getRunner(core.db, runner.id)!.state === "busy") await markInterrupted(core, runner.id, "container_lost");
    return endRunner(core, runner.id, "failed", "runner_lost: GitHub reported the runner gone or offline for 2 minutes.");
  }

  /** A busy runner of an out-of-contact host ends when its job has concluded or GitHub has let it go. */
  async function endedWhileOffline(runnerId: string, unregistered: boolean): Promise<void> {
    const { jobConclusion } = await correlateJob(core, runnerId);
    if (jobConclusion === null) {
      if (!unregistered) return;
      // GitHub lets a one-job runner go as its job ends, and may say how it ended only later.
      const now = core.clock.now();
      const since = letGoSince.get(runnerId) ?? now;
      letGoSince.set(runnerId, since);
      if (now - since < EXIT_SETTLE_MS) return;
    }
    letGoSince.delete(runnerId);
    if (isTerminal(getRunner(core.db, runnerId)!.state)) return;
    requestCleanup(core, runnerId);
    if (jobConclusion === "success") return endRunner(core, runnerId, "finished", null);
    await markInterrupted(core, runnerId, "contact_lost");
    return endRunner(core, runnerId, "failed", LOST_WITH_JOB);
  }

  /** Ends a runner that took a job while nobody could see it. False when no job is found. */
  async function tookJobUnseen(runnerId: string): Promise<boolean> {
    await markInterrupted(core, runnerId, "contact_lost");
    const { jobId, jobConclusion } = getRunner(core.db, runnerId)!;
    if (jobId === null) return false;
    requestCleanup(core, runnerId);
    if (jobConclusion === "success") await endRunner(core, runnerId, "finished", null);
    else await endRunner(core, runnerId, "failed", LOST_WITH_JOB);
    return true;
  }

  /**
   * Ten minutes without the host: its idle registrations go, so that GitHub does
   * not list runners nobody answers for. Their containers stay unconfirmed.
   */
  async function withdrawIdle(host: Host): Promise<void> {
    const now = core.clock.now();
    if (host.lastSeenAt === null || now - host.lastSeenAt < OFFLINE_WITHDRAW_MS) return;
    const withdrawn: string[] = [];
    // A place GitHub refuses or does not answer for is asked about once, by its listing and on the listing's clock,
    // not once per runner and tick (0.8.2): what cannot be listed cannot be withdrawn either. `false`: not this pass.
    const answering = new Map<string, boolean>();
    const relisted = new Set<string>();
    const answers = async (place: Where): Promise<boolean> => {
      const key = placeKey(place);
      const known = answering.get(key);
      if (known !== undefined) return known;
      // In trouble and due again: the listing is what is asked, and it alone says the trouble is over.
      const fine = !placeDeferred(core, place) && (listingTrouble(core, place) === null || (await listPlace(core, place, (answer) => answer.ok)));
      answering.set(key, fine);
      return fine;
    };
    for (const runner of listActiveRunners(core.db, host.id)) {
      if ((runner.state !== "waiting" && runner.state !== "starting") || runner.launchClaimedAt === null) continue;
      if (runner.retireRequestedAt !== null) continue;
      let gone = false;
      if (runner.registrationRetired !== true && ofScaleSet(runner)) {
        // A scale set's runner: withdrawn through the scale-set interface, never through REST (011).
        const removal = await removeScaleSetRegistration(core, runner);
        if (removal === "unknown") continue;
        if (removal === "busy") {
          if (transition(core.db, runner.id, ["starting", "waiting"], "busy", core.clock.now(), { event: "busy" })) {
            logState(core, runner.id);
            core.bus.publish();
          }
          continue;
        }
        // The messages said it was given a job: it took one unseen.
        gone = jobOfRunner(core, runner) !== null;
      } else if (runner.registrationRetired !== true) {
        const repo = placeOf(core, runner);
        if (!(await answers(repo))) continue;
        try {
          // The server may have stopped before GitHub's answer to the claim was saved.
          const githubRunnerId = runner.githubRunnerId ?? (await core.github.findRunnerId(repo, runner.name));
          gone = runner.githubRunnerId !== null && (await core.github.getRunner(repo, runner.githubRunnerId)) === null;
          if (githubRunnerId !== null && runner.githubRunnerId === null) updateRunner(core.db, runner.id, { githubRunnerId }, now);
          if (githubRunnerId !== null && !gone && (await core.github.retireIdleRunner(repo, githubRunnerId)) === "busy") {
            // It took a job just before the host went away.
            if (transition(core.db, runner.id, ["starting", "waiting"], "busy", core.clock.now(), { event: "busy" })) {
              logState(core, runner.id);
              core.bus.publish();
            }
            continue;
          }
        } catch (error) {
          core.log.warn("retirement", { runnerId: runner.id, outcome: "unknown", error: errorMessage(error) });
          // The place's listing is asked, once in a pass: if it fails too, the place is in trouble and its other runners
          // wait for its clock. If it answers, the trouble is this runner's own and holds up no other.
          const key = placeKey(repo);
          if (!relisted.has(key)) {
            relisted.add(key);
            answering.set(key, await listPlace(core, repo, (answer) => answer.ok));
          }
          continue;
        }
      }
      // The host came back while GitHub was answering: reconciliation settles the rest.
      updateRunner(core.db, runner.id, { registrationRetired: true }, core.clock.now());
      // GitHub lets a one-job runner go by itself only after its job: it took one unseen (FR-027).
      if (gone && (await tookJobUnseen(runner.id))) continue;
      appendRunnerEvent(core.db, runner.id, "withdrawn_offline", core.clock.now());
      await endRunner(core, runner.id, "failed", "withdrawn_while_offline: The host had been out of contact for 10 minutes.");
      withdrawn.push(runner.id);
    }
    if (!withdrawn.length) return;
    appendHostEvent(core.db, host.id, "offline_withdrawal", core.clock.now(), { runnerIds: withdrawn });
    core.log.warn("offline_withdrawal", { hostId: host.id, runners: withdrawn.length });
  }

  /** Whether a drain, of any offering of any host, is waiting for GitHub to confirm it. */
  function drainPending(hosts: Host[]): string | null {
    const pending = hosts.some((host) =>
      listCapacities(core.db, host.id).some(
        (capacity) => !capacity.enabled && capacity.drainRequestedAt !== null && capacity.drainedConfirmedAt === null
      )
    );
    return pending ? (getSettings(core.db).repo?.fullName ?? null) : null;
  }

  async function pass(): Promise<void> {
    // Updates of workers asked for in the dashboard: deadlines and the next host of a run. Contacts nothing.
    try {
      stepUpdates(core);
    } catch (error) {
      core.log.error("update_step_failed", { error: errorMessage(error) });
    }
    const hosts = listActiveHosts(core.db);
    const inContact = new Map<string, boolean>();
    for (const host of hosts) {
      await fenced(host, "contact", async () => {
        inContact.set(host.id, trackContact(host));
        if (!inContact.get(host.id)) await withdrawIdle(host);
      });
    }
    for (const id of lastInContact.keys()) if (!hosts.some((host) => host.id === id)) lastInContact.delete(id);
    await retryRevocations(core);
    const active = listActiveRunners(core.db);

    // One listing per place (a repository, or an organization's group) answers for the runners of every host.
    // A place that does not answer says nothing of any other.
    const listings = new Map<string, Listing>();
    for (const runner of active) {
      const where = placeOf(core, runner);
      const key = placeKey(where);
      if (runner.githubRunnerId !== null && !listings.has(key)) listings.set(key, await list(where));
    }
    for (const runner of active) {
      const listing = listings.get(placeKey(placeOf(core, runner)));
      // A scale set's runner is in the same list under its name; the id REST gives it is not relied on (011).
      let status = listing ? (listing.runners.find((r) => (ofScaleSet(runner) ? r.name === runner.name : r.id === runner.githubRunnerId)) ?? null) : undefined;
      // Not in the list: whether GitHub still has it is asked where it was registered, before it is called gone.
      if (status === null && ofScaleSet(runner) && (await scaleSetRunnerExists(core, runner)) !== false) status = undefined;
      const current = getRunner(core.db, runner.id)!;
      // Registered after the listing was asked for: it says nothing about this one.
      if (isTerminal(current.state)) continue;
      try {
        // A runner's host is its own: no other host's contact is asked about.
        await reconcile({ ...current, githubRunnerId: runner.githubRunnerId }, inContact.get(runner.hostId) ?? false, status);
      } catch (error) {
        core.log.error("runner_step_failed", { runnerId: runner.id, hostId: runner.hostId, error: errorMessage(error) });
      }
    }

    // GitHub can list a job, or its conclusion, some time after the runner has gone.
    await correlate([
      ...listActiveRunners(core.db).filter((r) => r.state === "busy" && r.jobId === null),
      ...listEndedSince(core.db, core.clock.now() - CONCLUSION_WINDOW_MS).filter(
        (r) =>
          r.githubRunnerId !== null &&
          !NEVER_STARTED.test(r.stateReason ?? "") &&
          !(r.registrationRetired === true && r.jobId === null && WITHDRAWN_IDLE.test(r.stateReason ?? "")) &&
          (r.jobId === null || r.jobConclusion === null)
      ),
    ]);

    // A reconciliation that could not reach GitHub is begun again once it can.
    const selected = getSettings(core.db).repo?.fullName;
    const waiting = listActiveHosts(core.db).filter((host) => inContact.get(host.id) && host.reconcileState === "waiting_for_github");
    // "The App cannot see the repository" is an answer too: the host goes on, and is told so, rather than waiting for GitHub.
    if (waiting.length && selected && (await listPlace(core, selected, (answer) => answer.ok || answer.failure === "inaccessible"))) {
      for (const host of waiting) setReconcileState(core.db, host.id, "required");
      core.bus.publish();
    }

    const repo = drainPending(hosts);
    if (repo && !listings.has(repo)) listings.set(repo, await list(repo));
    const listing = repo ? (listings.get(repo) ?? null) : null;
    // Targets other than the primary repository: each asked about on its own, and none for another's sake.
    if (!isSingle(core)) {
      try {
        await refreshTargets(core, listTargets(core.db));
        await settleTargets(core);
      } catch (error) {
        core.log.error("targets_step_failed", { error: errorMessage(error) });
      }
    }
    // A drain asks each place its runners were registered in; a place already listed in this pass is not asked twice.
    const listingOf = async (where: Where): Promise<Listing> => {
      const key = placeKey(where);
      if (!listings.has(key)) listings.set(key, await list(where));
      return listings.get(key) ?? null;
    };
    for (const host of hosts) await fenced(host, "capacity", () => runCapacityStep(core, host.id, listing, listingOf));
    // Scale sets (011): after the pool, with what it left free. Nothing runs, and nothing is asked, without one.
    if (scaleSetsActive(core)) {
      try {
        await runScaleSetStep(core);
      } catch (error) {
        core.log.error("scale_set_step_failed", { error: errorMessage(error) });
      }
    } else if (core.scaleSetWindDown && somethingLeftHeld(core)) {
      // Switched off with scale sets recorded: what they left held is taken away, and then nothing more is asked.
      // With nothing left held this pass is, to the instruction, the pass of a server that never had the feature.
      try {
        await windDownScaleSets(core);
      } catch (error) {
        core.log.error("scale_set_step_failed", { error: errorMessage(error) });
      }
    }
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
        // The record of what the fleet is doing: the server's own knowledge, written before and whatever GitHub answers.
        try {
          recordFleetState(core);
        } catch (error) {
          core.log.error("activity_record_failed", { error: errorMessage(error) });
        }
        try {
          await pass();
        } catch (error) {
          core.log.error("reconcile_failed", { error: errorMessage(error) });
        }
        // The cloud switch and spend: after the pool, apart from it, and never in its way.
        await cloudTick(core);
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
