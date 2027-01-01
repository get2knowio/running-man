/**
 * The cloud view and its summary on the snapshot. Everything here is read from
 * what was last stored: no field is filled from a request, and building a view
 * contacts nobody.
 */
import {
  NOT_PICKING_UP_AFTER_MS,
  ON_WITHOUT_SWITCH_BACK_MS,
  UNSERVED_AFTER_MS,
  VALUE_SHOWN,
  containsLabels,
  sameLabelSet,
  stateKey,
  type SwitchState,
} from "../../shared/cloud";
import type {
  Availability,
  CloudSummary,
  CloudView,
  CloudWarning,
  DestinationView,
  HostAvailability,
  JobView,
  OwnReason,
  StateView,
  ValueView,
  WaitingForCloud,
} from "../../shared/cloud-view";
import type { CapacityView, HostView } from "../../shared/snapshot";
import { periodOf } from "../../shared/spend";
import { getSettings } from "../db/settings";
import { SELF_HOSTED } from "../../shared/offerings";
import { listCloudEvents } from "../db/cloud-events";
import { getCloudSettings, listDestinations, type CloudSettings, type Destination } from "../db/cloud";
import { notRoutedJobs, queuedJobs, type JobObservation } from "../db/jobs";
import { listTargets } from "../db/targets";
import { servedRepositories, type WatchedRepository } from "./counted";
import { askContext, askFor, waitingSelfHosted, type AskContext } from "./demand";
import { listMarks } from "../db/usage";
import type { Core } from "./context";
import { connectedRepo, heldLabels, hostsReached, lastKnownState, ownLabelSetsOf, stateFrom } from "./cloud-switch";
import { permissionsInUse } from "./installations";
import { REQUESTS_PER_HOUR } from "./request-budget";
import { accountTypeInUse, budgetsNow, spendSummary } from "./spend";

export interface PoolFacts {
  /** Every host as the dashboard already shows it; empty when nothing is paired. */
  hosts: HostView[];
}

/** Every architecture the hosts measured for an offering this release can run. Never from a label. */
export const measuredArchs = (pool: PoolFacts): string[] => [
  ...new Set(pool.hosts.flatMap((host) => host.offerings.filter((offering) => offering.known && offering.withdrawnAt === null).map((offering) => offering.arch))),
];

function valueView(
  state: SwitchState,
  settings: CloudSettings,
  destinations: readonly Destination[],
  reach: (labels: readonly string[]) => Array<{ hostId: string; name: string }>
): ValueView {
  const value = settings.goodPresent ? settings.goodValue : null;
  const labels = heldLabels(value);
  if (state.kind === "own") {
    return { kind: "own", explicit: state.explicit, labels, ...(state.explicit && labels ? { reaches: reach(labels) } : {}) };
  }
  if (state.kind === "destination") {
    return { kind: "destination", destinationId: state.destinationId, name: destinations.find((entry) => entry.id === state.destinationId)?.name, labels };
  }
  return { kind: "unrecognised", usable: state.usable, labels, value: (value ?? "").slice(0, VALUE_SHOWN), truncated: settings.goodTruncated || (value ?? "").length > VALUE_SHOWN };
}

function changedBy(core: Core): StateView["changedBy"] {
  const latest = listCloudEvents(core.db, { limit: 200 }).find((event) =>
    ["switch_confirmed", "external_change", "auto_switch_back", "budget_switch_back"].includes(event.type) && event.detail.outcome !== "overdue"
  );
  if (!latest || latest.type === "external_change") return null;
  return { cause: latest.cause as "operator" | "timer" | "budget", by: latest.by, at: latest.at };
}

function stateView(core: Core, settings: CloudSettings, destinations: readonly Destination[], now: number): StateView {
  const derived = stateFrom(settings, core, now);
  const reach = (labels: readonly string[]) => hostsReached(core, labels);
  const known = derived.kind === "unknown" ? derived.lastKnown : derived;
  const base = {
    changedOutside: settings.changedOutside,
    changedBy: settings.changedOutside ? null : changedBy(core),
    since: known ? settings.stateSince : null,
    // GitHub stamps a value it holds; that the variable is absent is only ever observed.
    sinceFrom: !known || settings.stateSince === null ? null : settings.goodPresent && settings.goodGithubUpdatedAt !== null ? ("github" as const) : ("observed" as const),
    durationMs: known && settings.stateSince !== null ? Math.max(0, now - settings.stateSince) : null,
    readingAt: settings.goodAt,
    attemptAt: settings.readingAt,
    stale: derived.stale,
    error: settings.readingOk ? null : settings.readingError,
  };
  if (derived.kind === "unknown") {
    return { kind: "unknown", reason: derived.reason, lastKnown: derived.lastKnown ? valueView(derived.lastKnown, settings, destinations, reach) : null, ...base };
  }
  return { kind: derived.kind, current: valueView(derived, settings, destinations, reach), ...base };
}

/** Whether one offering can take a job now, from its state as it already stands. Changes nothing. */
export function ownAvailability(capacity: CapacityView | null): { ownCanTakeWork: boolean; reason: OwnReason | null; idle: number } {
  const no = (reason: OwnReason, idle = 0) => ({ ownCanTakeWork: false, reason, idle });
  if (!capacity) return no("not_paired");
  const idle = capacity.actual.idle;
  if (capacity.status === "offline") return no("not_in_contact");
  if (capacity.status === "reconciling") return no("reconciling");
  if (!capacity.enabled) return no(capacity.status === "draining" ? "draining" : "pool_off", idle);
  if (capacity.hold?.kind) return no("held", idle);
  // Not "every runner is busy": nothing is started here for the time of an update of the host's worker.
  if (capacity.status === "updating" || capacity.hold?.update) return no("updating", idle);
  if (idle < 1) return no("all_busy");
  return { ownCanTakeWork: true, reason: null, idle };
}

/** Nearest to serving first: when no host can take work, the reason shown is the one most easily cured. */
const NEAREST: OwnReason[] = ["all_busy", "updating", "held", "draining", "pool_off", "reconciling", "not_in_contact", "nothing_offered", "not_paired"];
export const nearest = (reasons: Array<OwnReason | null>): OwnReason | null =>
  NEAREST.find((reason) => reasons.includes(reason)) ?? null;

/** One host, over the offerings named (all it can run, when none is named). */
export function hostAvailability(host: HostView, offerings?: ReadonlySet<string>): HostAvailability {
  const usable = host.offerings.filter((o) => o.known && o.withdrawnAt === null && (!offerings || offerings.has(o.offering)));
  const each = usable.map((offering) => ownAvailability(offering.capacity));
  const idle = each.reduce((sum, one) => sum + one.idle, 0);
  const canTakeWork = each.some((one) => one.ownCanTakeWork);
  const reason = canTakeWork ? null : usable.length ? nearest(each.map((one) => one.reason)) : "nothing_offered";
  return { hostId: host.id, name: host.name, canTakeWork, reason, idle };
}

/** Every host by itself, and whether any can take a job. With one host this is what 0.5.0 showed. */
export function poolAvailability(pool: PoolFacts): Pick<Availability, "ownCanTakeWork" | "reason" | "idle" | "hosts"> {
  const hosts = pool.hosts.map((host) => hostAvailability(host));
  const ownCanTakeWork = hosts.some((host) => host.canTakeWork);
  return {
    ownCanTakeWork,
    reason: ownCanTakeWork ? null : hosts.length ? nearest(hosts.map((host) => host.reason)) : "not_paired",
    idle: hosts.reduce((sum, host) => sum + host.idle, 0),
    hosts,
  };
}

function jobView(core: Core, pool: PoolFacts, job: JobObservation, destinations: readonly Destination[], now: number, repository: string, context: AskContext): JobView {
  const ask = askFor(job.labels, context);
  // As things stand now: which hosts carry every label the job names, and whether each can take it.
  const sets = ownLabelSetsOf(core).filter((set) => job.labels.length > 0 && containsLabels(set.labels, job.labels));
  const eligible = pool.hosts
    .filter((host) => sets.some((set) => set.hostId === host.id))
    .map((host) => {
      const one = hostAvailability(host, new Set(sets.filter((set) => set.hostId === host.id).map((set) => set.offering)));
      return { hostId: host.id, name: host.name, reason: one.reason };
    });
  const destination = destinations.some((entry) => sameLabelSet(entry.labels, job.labels));
  return {
    jobId: job.jobId,
    repository,
    labels: job.labels,
    askedFor: job.askedFor,
    // The destination it was queued for; else whose cloud runners its labels name now.
    askedForName: job.askedFor.startsWith("dst:") ? (destinations.find((entry) => `dst:${entry.id}` === job.askedFor)?.name ?? null) : ask.cloudName,
    workflowName: job.workflowName,
    ...(core.targets.jobNames.has(job.jobId) ? { jobName: core.targets.jobNames.get(job.jobId)! } : {}),
    since: job.createdAt,
    waitedMs: Math.max(0, now - job.createdAt),
    url: job.htmlUrl,
    eligible,
    noHostOffers: eligible.length === 0 && !destination,
    ask: ask.kind,
    state: job.status,
  };
}

interface Parts {
  settings: CloudSettings;
  destinations: Destination[];
  state: StateView;
  known: SwitchState | null;
  availability: Availability;
  unserved: JobView[];
  waitingForCloud: WaitingForCloud;
  notRouted: JobView[];
  warnings: CloudWarning[];
  /** Every repository served, and those of them that are being looked at: only theirs are jobs waiting now. */
  everyServed: WatchedRepository[];
  served: WatchedRepository[];
}

const NOT_ROUTED_SHOWN = 20;

function assemble(core: Core, pool: PoolFacts): Parts {
  const now = core.clock.now();
  const settings = getCloudSettings(core.db);
  const destinations = listDestinations(core.db);
  const state = stateView(core, settings, destinations, now);
  const known = lastKnownState(core, settings);
  // Every repository served, not one of them (014 increment B): each job says which it belongs to.
  // Of those being looked at: what was last seen of any other says nothing about now, and is not shown as waiting.
  const everyServed = servedRepositories(core);
  const served = everyServed.filter((entry) => entry.notLookedAt === null);
  const nameOf = new Map(served.map((entry) => [entry.repoId, entry.fullName]));
  const oldestFirst = (a: JobObservation, b: JobObservation) => a.createdAt - b.createdAt || a.jobId - b.jobId;
  const queued = served.flatMap((entry) => queuedJobs(core.db, entry.repoId)).sort(oldestFirst);
  // One classification, as things stand now, for every list and count below.
  const context = askContext(core);
  const asks = new Map(queued.map((job) => [job.jobId, askFor(job.labels, context)]));
  const view = (job: JobObservation) => jobView(core, pool, job, destinations, now, nameOf.get(job.repoId) ?? "", context);
  const waitingOwn = queued.filter((job) => asks.get(job.jobId)!.kind === "own");
  // A job that names a cloud runner was never meant for these hosts: counted, by whose runners, and not listed.
  const forCloud = queued.filter((job) => asks.get(job.jobId)!.kind === "cloud");
  const byCloud = new Map<string, { name: string; destinationId: string | null; jobs: number }>();
  for (const job of forCloud) {
    const ask = asks.get(job.jobId)!;
    const entry = byCloud.get(ask.destinationId ?? "") ?? { name: ask.cloudName ?? "", destinationId: ask.destinationId, jobs: 0 };
    entry.jobs += 1;
    byCloud.set(ask.destinationId ?? "", entry);
  }
  const waitingForCloud: WaitingForCloud = {
    jobs: forCloud.length,
    oldestSince: forCloud[0]?.createdAt ?? null,
    by: [...byCloud.values()].sort((a, b) => b.jobs - a.jobs || a.name.localeCompare(b.name)),
  };
  const availability: Availability = {
    ...poolAvailability(pool),
    waiting: waitingOwn.length,
    oldestWaitingSince: waitingOwn[0]?.createdAt ?? null,
  };
  const unserved = queued.filter((job) => now - job.createdAt > UNSERVED_AFTER_MS && asks.get(job.jobId)!.kind !== "cloud").map(view);
  // Since the state last changed: what the switch did not hand out. Told only where the switch is read (the first repository).
  const notRouted = served
    .flatMap((entry) => notRoutedJobs(core.db, entry.repoId, settings.stateSince ?? 0, NOT_ROUTED_SHOWN))
    .sort((a, b) => -oldestFirst(a, b))
    .slice(0, NOT_ROUTED_SHOWN)
    .map(view);
  const several = served.length > 1;
  // The switch is one variable of the first repository: with that repository not connected nothing can act, whatever was last read of its access.
  const canAct = settings.readingAccess === "write" && connectedRepo(core) !== null;
  const notOwn = known !== null && known.kind !== "own";
  const warnings: CloudWarning[] = [];

  if (notOwn && settings.readingAccess !== "write" && settings.readingAccess !== "read") {
    warnings.push({ code: "permission_lost", readingAt: settings.goodAt, lastKnown: stateKey(known) });
  }
  if (known?.kind === "unrecognised" && !known.usable) warnings.push({ code: "jobs_will_fail" });
  if (notOwn && settings.switchBackOverdueSince !== null) warnings.push({ code: "switch_back_overdue", since: settings.switchBackOverdueSince, canAct });
  if (notOwn && settings.switchBackAt === null && settings.stateSince !== null && now - settings.stateSince >= ON_WITHOUT_SWITCH_BACK_MS) {
    warnings.push({ code: "on_without_switch_back", since: settings.stateSince });
  }
  if (known?.kind === "destination") {
    // The destination new jobs are sent to does not take them: told here, where the switch is, not as a job no host offers.
    const stuck = queued
      .filter((job) => job.askedFor === `dst:${known.destinationId}` && now - job.createdAt > NOT_PICKING_UP_AFTER_MS)
      .map((job) => ({ waitedMs: now - job.createdAt, repository: nameOf.get(job.repoId) ?? "" }));
    if (stuck.length) {
      warnings.push({
        code: "not_picking_up",
        destinationId: known.destinationId,
        name: destinations.find((entry) => entry.id === known.destinationId)?.name ?? "",
        waitedMs: Math.max(...stuck.map((job) => job.waitedMs)),
        jobs: stuck.length,
        ...(several ? { repositories: [...new Set(stuck.map((job) => job.repository))] } : {}),
      });
    }
  }
  // Only when there is somewhere else to send them: without a destination the hint would offer nothing.
  // And only of the repository the switch acts on: a destination would not take another repository's new jobs,
  // because the switch cannot send them there yet. Those jobs are listed with their repository all the same.
  if (known?.kind === "own" && destinations.length > 0) {
    const first = served.find((entry) => entry.first);
    const mine = waitingOwn.find((job) => job.repoId === first?.repoId);
    const oldest = mine ? now - mine.createdAt : null;
    if (oldest !== null && oldest > NOT_PICKING_UP_AFTER_MS) warnings.push({ code: "cloud_would_help", reason: "own_job_waiting", waitedMs: oldest });
    else if (!availability.ownCanTakeWork) warnings.push({ code: "cloud_would_help", reason: "own_cannot_take_work", waitedMs: oldest });
  }
  // Said of the jobs that named a cloud runner themselves: a job that names own-runner labels no host offers, or a
  // label nobody knows, asked for no destination, and is told where waiting jobs are listed.
  const namedCloud = notRouted.filter((job) => job.ask === "cloud").length;
  if (known?.kind === "own" && namedCloud) warnings.push({ code: "not_routed", jobs: namedCloud });
  // A host was paired or relabelled after the destination was defined: its runners now carry all the destination's labels (FR-038).
  for (const destination of destinations) {
    const hosts = hostsReached(core, destination.labels);
    if (hosts.length) warnings.push({ code: "destination_also_served_by_host", destinationId: destination.id, name: destination.name, hosts });
  }

  // Budgets: the highest threshold crossed of each, and any that is reached.
  const marks = listMarks(core.db, periodOf(now));
  const acted = new Set(marks.filter((mark) => mark.mark === "action").map((mark) => mark.budget));
  const name = (budget: string) => (budget === "total" ? null : (listDestinations(core.db, { includeRemoved: true }).find((entry) => entry.id === budget)?.name ?? null));
  const standing = budgetsNow(core);
  // A hold is something the budget action waits for: said only where there is such an action to wait, which is when
  // budgets switch back, new jobs are not on own runners, and the budget is one that would act in this state.
  const wouldAct = (budget: string) => settings.budgetAction === "switch_back" && notOwn && (budget === "total" || (known.kind === "destination" && known.destinationId === budget));
  for (const budget of standing.budgets) {
    if (budget.figureMicros === null || budget.basis === "unknown") continue;
    const basis = budget.basis;
    if (budget.reached) {
      const hold = acted.has(budget.budget) || !wouldAct(budget.budget) ? undefined : standing.holds.get(budget.budget);
      warnings.push({
        code: "over_budget",
        budget: budget.budget,
        name: name(budget.budget),
        figureMicros: budget.figureMicros,
        budgetMicros: budget.budgetMicros,
        basis,
        acted: acted.has(budget.budget),
        canAct,
        ...(hold ? { sinceCounting: hold.since, heldExcessMicros: hold.excessMicros, heldUntilMicros: hold.untilMicros, ...(hold.settled ? {} : { holdSettling: true as const }) } : {}),
      });
      continue;
    }
    const crossed = settings.thresholds.filter((threshold) => budget.figureMicros! * 100 >= threshold * budget.budgetMicros).at(-1);
    if (crossed !== undefined) {
      warnings.push({ code: "threshold", budget: budget.budget, name: name(budget.budget), threshold: crossed, figureMicros: budget.figureMicros, budgetMicros: budget.budgetMicros, basis });
    }
  }
  const behind = served.filter((entry) => entry.behindSince !== null);
  if (behind.length) {
    warnings.push({
      code: "observation_behind",
      since: Math.min(...behind.map((entry) => entry.behindSince!)),
      ...(several ? { repositories: behind.map((entry) => entry.fullName) } : {}),
    });
  }
  const unwatched = everyServed.filter((entry) => entry.notLookedAt !== null);
  if (unwatched.length) warnings.push({ code: "not_looked_at", repositories: unwatched.map((entry) => ({ repository: entry.fullName, reason: entry.notLookedAt!, ...(entry.notLookedAtSince === null ? {} : { since: entry.notLookedAtSince }) })) });

  return { settings, destinations, state, known, availability, unserved, waitingForCloud, notRouted, warnings, everyServed, served };
}

/** What each installation that reaches a served repository has asked of GitHub in the last hour. Asks nothing. */
function installationRequests(core: Core): CloudView["observation"]["installations"] {
  const first = core.credentials.installationId();
  const seen = new Map<number, string>();
  for (const target of listTargets(core.db)) if (!seen.has(target.installationId)) seen.set(target.installationId, target.installedOn || target.account);
  if (first !== null && !seen.has(first)) seen.set(first, core.credentials.status().owner ?? "");
  return [...seen].map(([id, account]) => ({
    account,
    requestsThisHour: id === first ? core.requests.used() : (core.targets.budgets.get(id)?.used() ?? 0),
    requestsLimit: REQUESTS_PER_HOUR,
  }));
}

const destinationName = (destinations: readonly Destination[], target: string) => (target === "own" ? null : (destinations.find((entry) => entry.id === target)?.name ?? null));

function summaryOf(core: Core, parts: Parts): CloudSummary {
  const { settings, destinations } = parts;
  return {
    access: settings.readingAccess,
    state: parts.state,
    pending: settings.pending ? { target: settings.pending.target, name: destinationName(destinations, settings.pending.target), at: settings.pending.at } : null,
    switchBack: settings.switchBackAt === null ? null : { at: settings.switchBackAt, overdueSince: settings.switchBackOverdueSince },
    warnings: parts.warnings,
    availability: parts.availability,
    unserved: parts.unserved.length,
    waitingForCloud: parts.waitingForCloud,
    spend: spendSummary(core),
  };
}

/** The summary carried on the dashboard snapshot. */
export const cloudSummary = (core: Core, pool: PoolFacts): CloudSummary => summaryOf(core, assemble(core, pool));

const destinationView = (destination: Destination, known: SwitchState | null): DestinationView => ({
  id: destination.id,
  name: destination.name,
  kind: destination.kind,
  labels: destination.labels,
  declaredArch: destination.declaredArch,
  rateMicrosPerMinute: destination.rateMicrosPerMinute,
  budgetMicros: destination.budgetMicros,
  included: destination.included,
  usageSource: destination.usageSource,
  usageUrl: destination.usageUrl,
  credential: { configured: destination.credentialConfigured, savedBy: destination.credentialSavedBy, savedAt: destination.credentialSavedAt },
  on: known?.kind === "destination" && known.destinationId === destination.id,
});

/** The full view of `GET /api/cloud`. */
export function buildCloudView(core: Core, pool: PoolFacts): CloudView {
  const parts = assemble(core, pool);
  const { settings, destinations } = parts;
  const repo = connectedRepo(core);
  const own = ownLabelSetsOf(core);
  const pending = settings.pending;
  return {
    ...summaryOf(core, parts),
    at: core.clock.now(),
    repository: repo?.fullName ?? null,
    variableName: settings.variableName,
    // The fallback is each workflow's own choice among own targets (labels.md §3). Offered here: one named host, the
    // first paired, or the label the first host will be offered while none is.
    workflowLine: `runs-on: \${{ fromJSON(vars.${settings.variableName} || '${JSON.stringify([SELF_HOSTED, pool.hosts[0]?.deploymentLabel ?? getSettings(core.db).defaultDeploymentLabel])}') }}`,
    ownLabelSets: own,
    ownMeasuredArchs: measuredArchs(pool),
    permissions: permissionsInUse(core),
    pendingDetail: pending ? { target: pending.target, name: destinationName(destinations, pending.target), at: pending.at, by: pending.by, cause: pending.cause } : null,
    switchBackDetail:
      settings.switchBackAt === null
        ? null
        : { at: settings.switchBackAt, setBy: settings.switchBackSetBy, setAt: settings.switchBackSetAt, overdueSince: settings.switchBackOverdueSince },
    destinations: destinations.map((destination) => destinationView(destination, parts.known)),
    unservedJobs: parts.unserved,
    notRouted: parts.notRouted,
    waitingByRepository: ((context) => parts.served.map((entry) => ({ repository: entry.fullName, waiting: waitingSelfHosted(core, entry.repoId, context) })))(askContext(core)),
    notLookedAt: parts.everyServed.filter((entry) => entry.notLookedAt !== null).map((entry) => ({ repository: entry.fullName, reason: entry.notLookedAt!, ...(entry.notLookedAtSince === null ? {} : { since: entry.notLookedAtSince }) })),
    observation: {
      completeSince: settings.observerCompleteSince,
      behindSince: settings.observerBehindSince,
      requestsThisHour: core.requests.used(),
      requestsLimit: REQUESTS_PER_HOUR,
      repositories: parts.served.map((entry) => ({ repository: entry.fullName, completeSince: entry.completeSince, behindSince: entry.behindSince })),
      installations: installationRequests(core),
    },
    budget: {
      totalMicros: settings.budgetTotalMicros,
      thresholds: settings.thresholds,
      action: settings.budgetAction,
      comparisonDestinationId: settings.comparisonDestinationId,
    },
    githubUsage: {
      via: settings.githubUsageVia,
      account: repo ? repo.fullName.split("/")[0]! : null,
      accountType: accountTypeInUse(core),
      tokenConfigured: settings.githubTokenConfigured,
      tokenScopes: settings.githubTokenScopes,
      tokenSavedBy: settings.githubTokenSavedBy,
      tokenSavedAt: settings.githubTokenSavedAt,
      excludedSkus: settings.githubExcludedSkus,
    },
    events: listCloudEvents(core.db),
  };
}
