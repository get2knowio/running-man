/**
 * What the fleet is doing over time (specs/012-activity-graphs): the server's own record of each host's runners at
 * every tick, what each host measured of itself, and the view the dashboard reads. Nothing is decided from any of
 * it: no runner is started, stopped or placed by a number kept here.
 */
import {
  bucketOf,
  MIN_ACTIVITY_WORKER,
  SAMPLE_EVERY_MS,
  TIERS,
  WINDOWS,
  type ActivityHostView,
  type ActivityView,
  type ActivityWindow,
  type ParsedActivity,
  type Series,
} from "../../shared/activity";
import { addFleetState, addHostSample, addHostState, getHostFacts, listFleet, listPoints, newestMeasuredPoint, pruneActivity, storeHostFacts, type PointRow } from "../db/activity";
import { isInContact, listActiveHosts } from "../db/hosts";
import { queuedJobs } from "../db/jobs";
import { listActiveRunners } from "../db/runners";
import { getSettings } from "../db/settings";
import { listServed } from "../db/targets";
import type { Core } from "./context";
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
}

/**
 * Jobs queued for a self-hosted runner in the served repositories, as the job observer last listed them. Null when
 * that is not known: nothing is served, a repository has not been looked at lately, or the observer is behind.
 */
export function waitingJobs(core: Core): number | null {
  const now = core.clock.now();
  const served = listServed(core.db);
  if (served.length === 0) return null;
  const primary = getSettings(core.db).repo?.id ?? null;
  let waiting = 0;
  const context = askContext(core);
  for (const repo of served) {
    const observedAt = repo.repoId === primary ? core.cloud.observedAt : (core.targets.observers.get(repo.repoId)?.observedAt ?? null);
    if (observedAt === null || now - observedAt > QUEUE_KNOWN_FOR_MS || repo.observerBehindSince !== null) return null;
    waiting += queuedJobs(core.db, repo.repoId).filter((job) => now - job.createdAt <= WAITING_HORIZON_MS && asksForOwn(askFor(job.labels, context))).length;
  }
  return waiting;
}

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
  return { window, from, stepMs: tier.bucketMs, points, generatedAt: now, minWorker: MIN_ACTIVITY_WORKER, fleet, hosts };
}
