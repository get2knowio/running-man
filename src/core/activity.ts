/**
 * What the fleet is doing over time (specs/012-activity-graphs): the server's own record of each host's runners at
 * every tick, what each host measured of itself, and the view the dashboard reads. Nothing is decided from any of
 * it: no runner is started, stopped or placed by a number kept here.
 */
import {
  bucketOf,
  LOW_SPACE_BYTES,
  MIN_ACTIVITY_WORKER,
  SAMPLE_EVERY_MS,
  TIERS,
  WINDOWS,
  type ActivityHostView,
  type ActivityView,
  type ActivityWindow,
  type HostSpace,
  type ParsedActivity,
  type Series,
} from "../../shared/activity";
import { addFleetState, addHostSample, addHostState, getHostFacts, listFleet, listPoints, newestMeasuredPoint, pruneActivity, storeHostFacts, type PointRow } from "../db/activity";
import { isInContact, listActiveHosts } from "../db/hosts";
import { lastJobSeenAt, queuedJobs, QUEUED_FORGOTTEN_MS, type JobObservation } from "../db/jobs";
import { listActiveRunners } from "../db/runners";
import type { Core } from "./context";
import { servedRepositories, type WatchedRepository } from "./counted";
import { askContext, askFor, WAITING_HORIZON_MS } from "./demand";
import { asksForOwn } from "../../shared/cloud";
import { hostWanted } from "./offerings";

const PRUNE_EVERY_MS = 10 * 60_000;
/** The queue is believed for this long after the jobs of a repository were last listed. */
const QUEUE_KNOWN_FOR_MS = 10 * 60_000;
/** Two samples of one host closer together than this are one sample sent twice. */
const SAMPLE_SPACING_MS = SAMPLE_EVERY_MS / 2;

/**
 * The finest point a sample belongs to. A worker takes one sample an interval, and the interval is as wide as a point;
 * but the moment a sample is placed at is the poll's arrival less the age the worker gave, so it moves with every
 * poll's time on the wire. Placed by that moment alone, samples near a point's edge fall two into one point and none
 * into the next, and the line breaks though nothing was missed. So a sample that follows the host's last one by about
 * a whole number of intervals goes as many points after the point that one went to — as long as it was taken no more
 * than half a point outside it, so that the record never drifts from the time, and never into a point that has not begun.
 */
export function placeSample(at: number, before: { at: number; point: number } | null, now: number): number {
  const width = TIERS[0]!.bucketMs;
  const natural = bucketOf(at, width);
  if (before === null) return natural;
  const within = (moment: number, point: number) => moment >= point - width / 2 && moment < point + width * 1.5;
  const steps = Math.round((at - before.at) / width);
  const point = before.point + steps * width;
  return steps >= 1 && within(before.at, before.point) && within(at, point) && point <= bucketOf(now, width) ? point : natural;
}

/**
 * Takes what a host measured of itself. Untrusted: it was parsed and clamped already, and here each sample is placed
 * by the server's clock, never the host's, and only after the newest one already taken from that host, so that a
 * report sent twice counts once and a host cannot write into what is already recorded. It says nothing of any other host.
 */
export function recordActivityReport(core: Core, hostId: string, report: ParsedActivity): void {
  const now = core.clock.now();
  core.db.transaction(() => {
    let last = getHostFacts(core.db, hostId)?.lastSampleAt ?? null;
    // A newest sample later than now was placed by a clock that has since been set back. It is no bound on anything:
    // believed, it would silently drop this host's measurements until real time passed it.
    if (last !== null && last > now) last = null;
    let point = last === null ? null : newestMeasuredPoint(core.db, hostId);
    for (const sample of report.samples) {
      const at = now - sample.agoMs;
      if (last !== null && at < last + SAMPLE_SPACING_MS) continue;
      point = placeSample(at, last === null || point === null ? null : { at: last, point }, now);
      // The coarser points are those the finest one lies in, so that every resolution tells of the same samples.
      addHostSample(core.db, hostId, sample, point);
      last = at;
    }
    storeHostFacts(core.db, hostId, report, last, now);
  })();
  noteSpace(core, hostId, report, now);
}

/** Keeps what the newest sample that measured a volume said of its free space. A report that measured none leaves what is held. */
function noteSpace(core: Core, hostId: string, report: ParsedActivity, now: number): void {
  const newest = <T,>(pick: (sample: ParsedActivity["samples"][number]) => T | null | undefined): T | null => {
    for (let index = report.samples.length - 1; index >= 0; index--) {
      const value = pick(report.samples[index]!);
      if (value) return value;
    }
    return null;
  };
  const disk = newest((sample) => sample.disk);
  const engine = disk && { freeBytes: Math.round((1 - disk.used) * disk.totalBytes), totalBytes: disk.totalBytes };
  const machine = newest((sample) => sample.machineDisk);
  if (!engine && !machine) return;
  core.activity.space.set(hostId, { engine, machine, low: [engine, machine].some((volume) => volume !== null && volume.freeBytes < LOW_SPACE_BYTES), at: now });
}

/** Free space as an active host last reported it; undefined when it has not since the server started, or the report is from before it was last out of contact. */
export function hostSpace(core: Core, hostId: string): HostSpace | undefined {
  return core.activity.space.get(hostId);
}

/** Jobs waiting for own runners, and whether more may be waiting than were counted. */
export interface WaitingNow {
  jobs: number;
  /** Some served repository could not be counted in full: the figure is a lower bound. */
  atLeast: boolean;
}

/**
 * Jobs queued for the operator's own runners in the repositories served now, as the job observer last listed them.
 * The repositories, and how far each has been looked at, are those of `counted.ts`: the one list the Availability
 * card and Spend follow, with the first repository's observation read where it is kept.
 *
 * A repository that is not being looked at, or was not looked at lately, contributes nothing; one whose jobs have
 * not all been looked at contributes those already stored. Either makes the figure a lower bound, never unknown.
 * Null only when there is nothing to count from: nothing is served, or no served repository was looked at lately.
 */
export function waitingNow(core: Core): WaitingNow | null {
  const now = core.clock.now();
  const context = askContext(core);
  let jobs = 0;
  let counted = 0;
  let atLeast = false;
  for (const repo of servedRepositories(core)) {
    const observedAt = repo.first ? core.cloud.observedAt : (core.targets.observers.get(repo.repoId)?.observedAt ?? null);
    if (repo.notLookedAt !== null || observedAt === null || now - observedAt > QUEUE_KNOWN_FOR_MS) {
      atLeast = true;
      continue;
    }
    counted += 1;
    if (repo.behindSince !== null) atLeast = true;
    jobs += queuedJobs(core.db, repo.repoId).filter((job) => now - job.createdAt <= WAITING_HORIZON_MS && asksForOwn(askFor(job.labels, context))).length;
  }
  return counted === 0 ? null : { jobs, atLeast };
}

/**
 * What was waiting in a repository when it was last looked at, and when that was: for one whose account's
 * installation is suspended or does not answer, and for one the observer has not got round to lately (a burst).
 * Never a count of now. Null when it is being looked at and was lately, when it is not looked at for another reason
 * (what was last seen of it then says nothing), when no look is known, or when the look is older than queued jobs are kept.
 */
export function lastKnownQueue(core: Core, repo: WatchedRepository): { jobs: JobObservation[]; at: number } | null {
  if (repo.notLookedAt !== null && repo.notLookedAt !== "installation_suspended" && repo.notLookedAt !== "installation_unreachable") return null;
  const now = core.clock.now();
  // What this process remembers; after a restart, when anything was last written of the repository's jobs.
  const at = (repo.first ? core.cloud.observedAt : core.targets.observers.get(repo.repoId)?.observedAt) ?? lastJobSeenAt(core.db, repo.repoId);
  if (at === null || now - at >= QUEUED_FORGOTTEN_MS) return null;
  if (repo.notLookedAt === null && now - at <= QUEUE_KNOWN_FOR_MS) return null;
  return { jobs: queuedJobs(core.db, repo.repoId).filter((job) => at - job.createdAt <= WAITING_HORIZON_MS), at };
}

/**
 * Beside `waitingNow`: the jobs last known to wait for own runners in the repositories it could not count, with the
 * oldest of the times they were looked at. Null when there is none such, or none of them is known to have had a job waiting.
 */
export function waitingLastKnown(core: Core): { jobs: number; asOf: number } | null {
  const context = askContext(core);
  let jobs = 0;
  let asOf: number | null = null;
  for (const repo of servedRepositories(core)) {
    const last = lastKnownQueue(core, repo);
    if (!last) continue;
    const own = last.jobs.filter((job) => asksForOwn(askFor(job.labels, context))).length;
    if (own === 0) continue;
    jobs += own;
    asOf = Math.min(asOf ?? last.at, last.at);
  }
  return asOf === null ? null : { jobs, asOf };
}

/** The count alone; null when it is not known. */
export const waitingJobs = (core: Core): number | null => waitingNow(core)?.jobs ?? null;

/** Once per finest point: what the server itself knows of every host, and of the queue. Asks nothing of GitHub or of a host. */
export function recordFleetState(core: Core): void {
  const now = core.clock.now();
  const bucket = bucketOf(now, TIERS[0]!.bucketMs);
  if (core.activity.tickBucket === bucket) return;
  core.activity.tickBucket = bucket;
  const runners = listActiveRunners(core.db);
  core.db.transaction(() => {
    for (const host of listActiveHosts(core.db)) {
      const own = runners.filter((runner) => runner.hostId === host.id);
      const count = (...states: string[]) => own.filter((runner) => states.includes(runner.state)).length;
      addHostState(
        core.db,
        { hostId: host.id, inContact: isInContact(host, now), slots: hostWanted(core.db, host), busy: count("busy"), idle: count("waiting"), starting: count("requested", "verifying", "starting") },
        now
      );
    }
    addFleetState(core.db, waitingJobs(core), runners.filter((runner) => runner.state === "busy").length, now);
    // Also at once when the clock has been set back: what was written ahead of now must not wait to be served.
    if (core.activity.prunedAt === null || now < core.activity.prunedAt || now - core.activity.prunedAt >= PRUNE_EVERY_MS) {
      core.activity.prunedAt = now;
      pruneActivity(core.db, now);
    }
  })();
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The view of one window: one value per point and series, oldest first, null where nothing was recorded. With `after`,
 * only the points from the one that holds that moment on, for a page that already has the rest.
 */
export function buildActivity(core: Core, window: ActivityWindow, after: number | null = null): ActivityView {
  const now = core.clock.now();
  const { tier, spanMs } = WINDOWS[window];
  const end = bucketOf(now, tier.bucketMs) + tier.bucketMs;
  const start = end - spanMs;
  const from = after === null ? start : Math.min(end - tier.bucketMs, Math.max(start, bucketOf(after, tier.bucketMs)));
  const points = Math.round((end - from) / tier.bucketMs);
  const index = (at: number) => Math.round((at - from) / tier.bucketMs);
  const empty = (): Series => Array.from({ length: points }, () => null);

  const rows = new Map<string, PointRow[]>();
  for (const row of listPoints(core.db, tier, from, end)) rows.set(row.hostId, [...(rows.get(row.hostId) ?? []), row]);

  const fleet: ActivityView["fleet"] = { slots: empty(), busy: empty(), idle: empty(), starting: empty(), busyPeak: empty(), waiting: empty(), waitingPeak: empty() };
  const add = (series: Series, i: number, value: number) => (series[i] = round((series[i] ?? 0) + value));

  // The pool's sums are over every host that was recorded at the point, paired still or not: unpairing a host does not
  // rewrite what the pool was doing while it was there. Its slots are those of the hosts in contact.
  for (const of of rows.values()) {
    for (const row of of) {
      if (row.ticks === 0) continue;
      const i = index(row.at);
      add(fleet.busy, i, row.busySum / row.ticks);
      add(fleet.idle, i, row.idleSum / row.ticks);
      add(fleet.starting, i, row.startingSum / row.ticks);
      add(fleet.slots, i, (row.slotsSum / row.ticks) * (row.contact / row.ticks));
    }
  }

  const hosts: ActivityHostView[] = listActiveHosts(core.db).map((host) => {
    const facts = getHostFacts(core.db, host.id);
    const series: ActivityHostView["series"] = {
      contact: empty(),
      slots: empty(),
      busy: empty(),
      busyPeak: empty(),
      idle: empty(),
      starting: empty(),
      cpu: empty(),
      cpuPeak: empty(),
      mem: empty(),
      memPeak: empty(),
      disk: empty(),
    };
    for (const row of rows.get(host.id) ?? []) {
      const i = index(row.at);
      if (row.ticks > 0) {
        series.contact[i] = round(row.contact / row.ticks);
        series.slots[i] = round(row.slotsSum / row.ticks);
        series.busy[i] = round(row.busySum / row.ticks);
        series.busyPeak[i] = row.busyMax;
        series.idle[i] = round(row.idleSum / row.ticks);
        series.starting[i] = round(row.startingSum / row.ticks);
      }
      if (row.cpuN > 0) [series.cpu[i], series.cpuPeak[i]] = [round(row.cpuSum / row.cpuN), round(row.cpuMax)];
      if (row.memN > 0) [series.mem[i], series.memPeak[i]] = [round(row.memSum / row.memN), round(row.memMax)];
      if (row.diskN > 0) series.disk[i] = round(row.diskSum / row.diskN);
    }
    return {
      id: host.id,
      name: host.name,
      os: host.os,
      inContact: isInContact(host, now),
      workerVersion: host.workerVersion,
      reporting: facts === null ? "not_reported" : "reported",
      facts: facts && {
        reportedAt: facts.reportedAt,
        cores: facts.cores,
        memTotalBytes: facts.memTotalBytes,
        diskTotalBytes: facts.diskTotalBytes,
        engine: facts.engine,
        sources: facts.sources,
        ...(core.activity.space.has(host.id) ? { space: core.activity.space.get(host.id)! } : {}),
      },
      series,
    };
  });
  for (const row of listFleet(core.db, tier, from, end)) {
    fleet.busyPeak[index(row.at)] = row.busyMax;
    if (row.waitingN === 0) continue;
    fleet.waiting[index(row.at)] = round(row.waitingSum / row.waitingN);
    fleet.waitingPeak[index(row.at)] = row.waitingMax;
  }
  // Of the count as it stands now: the stored points keep the count alone, so an earlier lower bound is drawn as recorded.
  const lastKnown = waitingLastKnown(core);
  return { window, from, stepMs: tier.bucketMs, points, generatedAt: now, minWorker: MIN_ACTIVITY_WORKER, waitingAtLeast: waitingNow(core)?.atLeast ?? false, ...(lastKnown ? { waitingLastKnown: lastKnown } : {}), fleet, hosts };
}
