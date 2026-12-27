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
} from "../../shared/cloud-view";
import type { CapacityView, HostView } from "../../shared/snapshot";
import { periodOf } from "../../shared/spend";
import { getSettings } from "../db/settings";
import { SELF_HOSTED } from "../../shared/offerings";
import { listCloudEvents } from "../db/cloud-events";
import { getCloudSettings, listDestinations, type CloudSettings, type Destination } from "../db/cloud";
import { notRoutedJobs, queuedJobs, type JobObservation } from "../db/jobs";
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
  if (idle < 1) return no("all_busy");
  return { ownCanTakeWork: true, reason: null, idle };
}

/** Nearest to serving first: when no host can take work, the reason shown is the one most easily cured. */
const NEAREST: OwnReason[] = ["all_busy", "held", "draining", "pool_off", "reconciling", "not_in_contact", "nothing_offered", "not_paired"];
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

function jobView(core: Core, pool: PoolFacts, job: JobObservation, destinations: readonly Destination[], now: number): JobView {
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
    labels: job.labels,
    askedFor: job.askedFor,
    askedForName: job.askedFor.startsWith("dst:") ? (destinations.find((entry) => `dst:${entry.id}` === job.askedFor)?.name ?? null) : null,
    workflowName: job.workflowName,
    since: job.createdAt,
    waitedMs: Math.max(0, now - job.createdAt),
    url: job.htmlUrl,
    eligible,
    noHostOffers: eligible.length === 0 && !destination,
  };
}

interface Parts {
  settings: CloudSettings;
  destinations: Destination[];
  state: StateView;
  known: SwitchState | null;
  availability: Availability;
  unserved: JobView[];
  notRouted: JobView[];
  warnings: CloudWarning[];
}

function assemble(core: Core, pool: PoolFacts): Parts {
  const now = core.clock.now();
  const settings = getCloudSettings(core.db);
  const destinations = listDestinations(core.db);
  const state = stateView(core, settings, destinations, now);
  const known = lastKnownState(core, settings);
  const repo = connectedRepo(core);
  const queued = repo ? queuedJobs(core.db, repo.id) : [];
  const waitingOwn = queued.filter((job) => job.askedFor === "own");
  const availability: Availability = {
    ...poolAvailability(pool),
    waiting: waitingOwn.length,
    oldestWaitingSince: waitingOwn[0]?.createdAt ?? null,
  };
  const unserved = queued.filter((job) => now - job.createdAt > UNSERVED_AFTER_MS).map((job) => jobView(core, pool, job, destinations, now));
  // Since the state last changed: what the switch did not hand out.
  const notRouted = repo ? notRoutedJobs(core.db, repo.id, settings.stateSince ?? 0).map((job) => jobView(core, pool, job, destinations, now)) : [];
  const canAct = settings.readingAccess === "write";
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
    const stuck = unserved.filter((job) => job.askedFor === `dst:${known.destinationId}` && job.waitedMs > NOT_PICKING_UP_AFTER_MS);
    if (stuck.length) {
      warnings.push({
        code: "not_picking_up",
        destinationId: known.destinationId,
        name: destinations.find((entry) => entry.id === known.destinationId)?.name ?? "",
        waitedMs: Math.max(...stuck.map((job) => job.waitedMs)),
        jobs: stuck.length,
      });
    }
  }
  // Only when there is somewhere else to send them: without a destination the hint would offer nothing.
  if (known?.kind === "own" && destinations.length > 0) {
    const oldest = waitingOwn[0] ? now - waitingOwn[0].createdAt : null;
    if (oldest !== null && oldest > NOT_PICKING_UP_AFTER_MS) warnings.push({ code: "cloud_would_help", reason: "own_job_waiting", waitedMs: oldest });
    else if (!availability.ownCanTakeWork) warnings.push({ code: "cloud_would_help", reason: "own_cannot_take_work", waitedMs: oldest });
  }
  if (known?.kind === "own" && notRouted.length) warnings.push({ code: "not_routed", jobs: notRouted.length });
  // A host was paired or relabelled after the destination was defined: its runners now carry all the destination's labels (FR-038).
  for (const destination of destinations) {
    const hosts = hostsReached(core, destination.labels);
    if (hosts.length) warnings.push({ code: "destination_also_served_by_host", destinationId: destination.id, name: destination.name, hosts });
  }

  // Budgets: the highest threshold crossed of each, and any that is reached.
  const marks = listMarks(core.db, periodOf(now));
  const acted = new Set(marks.filter((mark) => mark.mark === "action").map((mark) => mark.budget));
  const name = (budget: string) => (budget === "total" ? null : (listDestinations(core.db, { includeRemoved: true }).find((entry) => entry.id === budget)?.name ?? null));
  for (const budget of budgetsNow(core).budgets) {
    if (budget.figureMicros === null || budget.basis === "unknown") continue;
    const basis = budget.basis;
    if (budget.reached) {
      warnings.push({ code: "over_budget", budget: budget.budget, name: name(budget.budget), figureMicros: budget.figureMicros, budgetMicros: budget.budgetMicros, basis, acted: acted.has(budget.budget), canAct });
      continue;
    }
    const crossed = settings.thresholds.filter((threshold) => budget.figureMicros! * 100 >= threshold * budget.budgetMicros).at(-1);
    if (crossed !== undefined) {
      warnings.push({ code: "threshold", budget: budget.budget, name: name(budget.budget), threshold: crossed, figureMicros: budget.figureMicros, budgetMicros: budget.budgetMicros, basis });
    }
  }
  if (settings.observerBehindSince !== null) warnings.push({ code: "observation_behind", since: settings.observerBehindSince });

  return { settings, destinations, state, known, availability, unserved, notRouted, warnings };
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
    observation: {
      completeSince: settings.observerCompleteSince,
      behindSince: settings.observerBehindSince,
      requestsThisHour: core.requests.used(),
      requestsLimit: REQUESTS_PER_HOUR,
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
