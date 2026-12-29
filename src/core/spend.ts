/**
 * Spend against a budget: reading the sources, choosing the figure that represents
 * each destination, and saying on what basis (research R9). A failure is never a zero.
 */
import {
  allowanceLeft,
  budgetLeft,
  chooseFigure,
  estimateOf,
  evaluateBudgets,
  periodBefore,
  periodOf,
  viewablePeriods,
  type BudgetEvaluation,
  type BudgetInput,
  type Estimate,
  type Figure,
  type StoredReading,
} from "../../shared/spend";
import type { DestinationSpend, SpendMissing, SpendSummary, SpendView } from "../../shared/cloud-view";
import { appendCloudEvent, firstCloudEvent } from "../db/cloud-events";
import { getCloudSettings, getDestination, listDestinations, type Destination } from "../db/cloud";
import { accountTypeOf, getAccepted } from "../db/installations";
import { getHost, pairingOrder } from "../db/hosts";
import { getSettings } from "../db/settings";
import { lastObservedAtByRepo, minutesAskedForByRepo, minutesByWorkflow, ownRunnerTotals, ownRunnerTotalsByHostIn, type MinuteTotals } from "../db/jobs";
import { goodReadings, insertFailure, insertReading, lastAttemptAt, latestFailure, listMarks, setMark } from "../db/usage";
import type { Core } from "./context";
import { connectedRepo, currentState } from "./cloud-switch";

import type { AllRepositoriesSpend } from "../../shared/cloud-view";
import { ownerOf, sameAccount } from "../db/targets";
import { countedRepositories, type CountedRepository } from "./counted";
export const READ_USAGE_EVERY_MS = 60 * 60_000;
/** A source is never asked more often than this, whoever asks. */
export const READ_USAGE_AT_MOST_EVERY_MS = 60_000;

const reads = (destination: Destination, via: string) =>
  destination.usageSource === "http_json" || (destination.usageSource === "github_billing" && via !== "none");

/** Reads each destination's source that is due: hourly, or now when asked (but never twice within a minute). */
export async function readUsage(core: Core, options: { now?: boolean; only?: string } = {}): Promise<void> {
  const settings = getCloudSettings(core.db);
  for (const destination of listDestinations(core.db)) {
    if (options.only && destination.id !== options.only) continue;
    if (!reads(destination, settings.githubUsageVia)) continue;
    const now = core.clock.now();
    const last = lastAttemptAt(core.db, destination.id);
    if (last !== null && now - last < (options.now ? READ_USAGE_AT_MOST_EVERY_MS : READ_USAGE_EVERY_MS)) continue;
    const source = destination.usageSource as "github_billing" | "http_json";
    if (source === "github_billing" && settings.githubUsageVia === "installation" && !core.requests.charge("billing")) continue;
    const period = periodOf(now);
    // The first reading of a new period also takes the closing figure of the one before.
    const periods = last !== null && periodOf(last) !== period ? [periodBefore(period), period] : [period];
    for (const wanted of periods) {
      const result = await core.usageSources[source].read(destination, wanted, now);
      if (result.ok) insertReading(core.db, destination.id, source, result.reading, now);
      else {
        insertFailure(core.db, destination.id, source, wanted, result.failure, now);
        // The class only: never the address, the credential or the source's own words.
        core.log.warn("usage_read_failed", { destination: destination.id, source, failure: result.failure });
      }
    }
    core.bus.publish();
  }
}

interface Part {
  destination: Destination;
  figure: Figure;
  reading: StoredReading | null;
  /** Observed in every repository counted, and each repository's part of it. */
  observed: MinuteTotals;
  byRepo: Array<{ repo: CountedRepository } & MinuteTotals>;
  estimate: Estimate;
}

interface Counting {
  list: Part[];
  /** The repositories counted for the period: served now, or with a job in it. */
  counted: CountedRepository[];
  missing: SpendMissing[];
  /** When a job behind the estimates was last looked at. */
  observedAt: number | null;
}

const sumOf = (lines: readonly MinuteTotals[]): MinuteTotals => ({ jobs: lines.reduce((n, line) => n + line.jobs, 0), minutes: lines.reduce((n, line) => n + line.minutes, 0) });

/** The account GitHub's billing figures are read for: still the one that owns the first repository (increment D changes that). */
const billingAccount = (core: Core): string | null => {
  const repo = connectedRepo(core);
  return repo ? ownerOf(repo.fullName) : null;
};

/**
 * Each destination's figure for a period, from the observed jobs of every repository counted (014 increment B).
 * `only`: as releases before it counted, one repository alone; used once, to say what the wider count changed.
 */
function counting(core: Core, period: string, only?: number): Counting {
  const now = core.clock.now();
  const current = period === periodOf(now);
  const via = getCloudSettings(core.db).githubUsageVia;
  const everyone = countedRepositories(core).filter((entry) => only === undefined || entry.repoId === only);
  const seen = lastObservedAtByRepo(core.db);
  const account = billingAccount(core);
  // When a job behind the estimates was last looked at, in any of the repositories.
  const looked = everyone.map((repo) => seen.get(repo.repoId) ?? null).filter((at): at is number => at !== null);
  const observedAt = looked.length ? Math.max(...looked) : null;
  const withJobs = new Set<number>();
  const list = listDestinations(core.db, { includeRemoved: true })
    .map((destination) => {
      const kept = goodReadings(core.db, destination.id, period);
      // In the running period a destination is represented by the source it has now: figures read from one it no longer
      // has (another address's, a source set to "none", GitHub's once that is no longer read) would stand in for it
      // unrefreshed, ahead of what is entered or estimated since. A closed period keeps the figures it ended on.
      const readings =
        current && destination.removedAt === null
          ? kept.filter((reading) => reading.source === destination.usageSource && (reading.source !== "github_billing" || via !== "none"))
          : kept;
      const minutes = minutesAskedForByRepo(core.db, period, `dst:${destination.id}`);
      const byRepo = everyone.flatMap((repo) => {
        const totals = minutes.get(repo.repoId);
        return totals && totals.jobs > 0 ? [{ repo, ...totals }] : [];
      });
      for (const line of byRepo) withJobs.add(line.repo.repoId);
      const observed = sumOf(byRepo);
      const estimate = estimateOf(observed, destination.rateMicrosPerMinute, observedAt);
      // A closed period's figure does not grow old: it is what the period ended on.
      const figure = chooseFigure(readings, estimate, now);
      if (!current) figure.old = false;
      const reading = figure.basis === "reported" || figure.basis === "entered" ? (readings.filter((entry) => entry.basis === figure.basis).at(-1) ?? null) : null;
      return { destination, figure, reading, readings: readings.length, observed, byRepo, estimate };
    })
    .filter((part) => part.destination.removedAt === null || part.readings > 0 || part.observed.jobs > 0)
    .map(({ readings: _readings, ...part }) => part);

  const ownJobs = new Set(everyone.filter((repo) => !repo.served && ownRunnerTotals(core.db, repo.repoId, period).jobs > 0).map((repo) => repo.repoId));
  // A repository that is no longer served stays for the periods it has figures in.
  const counted = everyone.filter((repo) => repo.served || withJobs.has(repo.repoId) || ownJobs.has(repo.repoId));

  // What belongs in the total and is not in it. With one repository nothing is added here: how far its figures can be
  // relied on is said beside each of them, as before.
  const missing: SpendMissing[] = [];
  if (counted.length > 1) {
    if (list.some((part) => part.figure.basis === "estimate")) {
      for (const repo of counted) {
        if (!repo.served) continue;
        if (repo.completeSince === null) missing.push({ kind: "not_observed_yet", repository: repo.fullName });
        else if (current && repo.behindSince !== null) missing.push({ kind: "observation_behind", repository: repo.fullName, since: repo.behindSince });
      }
    }
    for (const part of list) {
      // GitHub bills an account, and its figures are read for one. Jobs seen in a repository of another account are not in them.
      if (part.figure.basis !== "reported" || part.figure.source !== "github_billing" || account === null) continue;
      const others = part.byRepo.filter((line) => !sameAccount(line.repo.account, account));
      if (!others.length) continue;
      const totals = sumOf(others);
      const rate = part.destination.rateMicrosPerMinute;
      missing.push({
        kind: "account_not_read",
        destinationId: part.destination.id,
        name: part.destination.name,
        readFor: account,
        accounts: [...new Set(others.map((line) => line.repo.account))],
        repositories: others.map((line) => line.repo.fullName),
        jobs: totals.jobs,
        minutes: totals.minutes,
        valueMicros: rate === null ? null : totals.minutes * rate,
      });
    }
  }
  return { list, counted, missing, observedAt };
}

const parts = (core: Core, period: string): Part[] => counting(core, period).list;

const inputs = (list: readonly Part[]): BudgetInput[] =>
  list.map((part) => ({ destinationId: part.destination.id, figure: part.figure, budgetMicros: part.destination.removedAt === null ? part.destination.budgetMicros : null }));

function stateForBudgets(core: Core) {
  const state = currentState(core);
  // The budget action acts on what was last read, as the switch-back does.
  const known = state.kind === "unknown" ? state.lastKnown : state;
  if (!known) return { kind: "unknown" as const };
  return known.kind === "destination" ? { kind: "destination" as const, destinationId: known.destinationId } : { kind: known.kind };
}

/** The current period's budgets as they stand, with no side effect. */
export function budgetsNow(core: Core): BudgetEvaluation {
  const period = periodOf(core.clock.now());
  const settings = getCloudSettings(core.db);
  return evaluateBudgets(inputs(parts(core, period)), settings, listMarks(core.db, period), stateForBudgets(core));
}

/** Records each threshold newly crossed, once per budget, threshold and period. Returns what the budget action should do. */
export function evaluateSpend(core: Core): BudgetEvaluation {
  const now = core.clock.now();
  const period = periodOf(now);
  const evaluation = budgetsNow(core);
  for (const crossing of evaluation.crossed) {
    const fresh = setMark(core.db, { period, budget: crossing.budget, mark: `t${crossing.threshold}`, at: now, figureMicros: crossing.figureMicros, basis: crossing.basis });
    if (!fresh) continue;
    appendCloudEvent(core.db, { at: now, type: "threshold_crossed", cause: "system", detail: { ...crossing, period } });
    core.bus.publish();
  }
  return evaluation;
}

const nameOf = (core: Core, budget: string) => (budget === "total" ? null : (getDestination(core.db, budget)?.name ?? null));

export function spendSummary(core: Core): SpendSummary {
  const period = periodOf(core.clock.now());
  const { list, counted, missing } = counting(core, period);
  const settings = getCloudSettings(core.db);
  const { total } = evaluateBudgets(inputs(list), settings, [], { kind: "own" });
  const times = list.map((part) => part.figure.readAt).filter((at): at is number => at !== null && at !== undefined);
  return {
    period,
    totalMicros: total.valueMicros,
    budgetMicros: settings.budgetTotalMicros,
    includesEstimate: total.includesEstimate,
    // Never silently smaller: what could not be counted marks the total, as an unknown destination does.
    incomplete: total.incomplete || missing.length > 0,
    readAt: times.length ? Math.min(...times) : null,
    repositoriesCounted: counted.length,
  };
}

/**
 * Written once, the first time more than one repository is counted (014 increment B, FR-023): from here on the
 * estimate, the budgets and the own-runner figures are of every repository served, where earlier releases counted
 * one. A budget that this alone carries past its amount is named in the entry, and the budget action is not taken
 * for it in this period: an upgrade switches nothing. Asks nothing of GitHub.
 */
export function noteCountingWidened(core: Core): void {
  if (firstCloudEvent(core.db, "counting_widened")) return;
  const repositories = countedRepositories(core);
  if (repositories.length < 2) return;
  const now = core.clock.now();
  const period = periodOf(now);
  const settings = getCloudSettings(core.db);
  const first = repositories.find((entry) => entry.first);
  const evaluate = (list: Part[]) => evaluateBudgets(inputs(list), settings, [], { kind: "own" });
  const wide = evaluate(counting(core, period).list);
  // What the release before would have shown: the first repository's jobs alone.
  const narrow = evaluate(first ? counting(core, period, first.repoId).list : []);
  const wasReached = new Set(narrow.budgets.filter((budget) => budget.reached).map((budget) => budget.budget));
  const held = wide.budgets.filter((budget) => budget.reached && budget.basis !== "unknown" && !wasReached.has(budget.budget)).map((budget) => budget.budget);
  appendCloudEvent(core.db, {
    at: now,
    type: "counting_widened",
    cause: "system",
    // Numbers only: no repository is named in the record.
    detail: { period, repositories: repositories.length, beforeMicros: narrow.total.valueMicros, afterMicros: wide.total.valueMicros, heldBudgets: held },
  });
  core.log.info("counting_widened", { repositories: repositories.length, heldBudgets: held.length });
  core.bus.publish();
}

/** When every repository began to be counted, and the budgets that this alone carried past their amount in that period. */
export function countingWidened(core: Pick<Core, "db">): { at: number; period: string; heldBudgets: string[]; rose: boolean } | null {
  const event = firstCloudEvent(core.db, "counting_widened");
  if (!event) return null;
  const held = event.detail.heldBudgets;
  return {
    at: event.at,
    period: typeof event.detail.period === "string" ? event.detail.period : periodOf(event.at),
    heldBudgets: Array.isArray(held) ? held.map(String) : [],
    // Only an upgrade finds minutes that were stored and not counted: adding a second repository raises nothing.
    rose: typeof event.detail.afterMicros === "number" && event.detail.afterMicros !== event.detail.beforeMicros,
  };
}

/** Whether the budget action is withheld for a budget this period because counting more is what reached it. */
export function heldByCounting(core: Pick<Core, "db" | "clock">, budget: string): number | null {
  const widened = countingWidened(core);
  return widened && widened.period === periodOf(core.clock.now()) && widened.heldBudgets.includes(budget) ? widened.at : null;
}

export function buildSpendView(core: Core, period = periodOf(core.clock.now())): SpendView {
  const now = core.clock.now();
  const current = periodOf(now);
  const settings = getCloudSettings(core.db);
  const { list, counted, missing, observedAt } = counting(core, period);
  const marks = listMarks(core.db, period);
  const evaluation = evaluateBudgets(inputs(list), settings, marks, { kind: "own" });
  const account = billingAccount(core);
  const several = counted.length > 1;

  const destinations: DestinationSpend[] = list.map(({ destination, figure, reading, byRepo, estimate }) => {
    const failure = period === current ? latestFailure(core.db, destination.id) : null;
    const rate = destination.rateMicrosPerMinute;
    const value = (minutes: number) => (rate === null ? null : minutes * rate);
    // Per workflow, over every repository counted: the same name in two repositories is one line.
    const workflows = new Map<string, MinuteTotals>();
    for (const { repo } of byRepo) {
      for (const line of minutesByWorkflow(core.db, repo.repoId, period, `dst:${destination.id}`)) {
        const sum = workflows.get(line.name) ?? { jobs: 0, minutes: 0 };
        workflows.set(line.name, { jobs: sum.jobs + line.jobs, minutes: sum.minutes + line.minutes });
      }
    }
    return {
      id: destination.id,
      name: destination.name,
      kind: destination.kind,
      removed: destination.removedAt !== null,
      figure,
      usageSource: destination.usageSource,
      account: destination.usageSource === "github_billing" ? account : null,
      failure: failure ? { failure: failure.failure, at: failure.readAt } : null,
      estimate,
      observedByRepository: several ? byRepo.map((line) => ({ repository: line.repo.fullName, account: line.repo.account, jobs: line.jobs, minutes: line.minutes, valueMicros: value(line.minutes) })) : [],
      budgetMicros: destination.budgetMicros,
      budgetLeftMicros: budgetLeft(destination.budgetMicros, figure.valueMicros),
      allowance: allowanceLeft(destination.included, figure),
      byCategory: reading?.byCategory ?? null,
      byRepository: reading?.byRepository ?? null,
      byWorkflow: reading?.byWorkflow ?? null,
      observedByWorkflow: [...workflows]
        .map(([name, totals]) => ({ name, ...totals, valueMicros: value(totals.minutes) }))
        .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name)),
      toKnow:
        figure.basis !== "unknown"
          ? null
          : destination.usageSource === "github_billing" && settings.githubUsageVia === "none"
            ? "choose_how_github_figures_are_read"
            : "set_a_rate_or_a_source",
    };
  });

  const comparison = settings.comparisonDestinationId ? getDestination(core.db, settings.comparisonDestinationId) : null;
  const rate = comparison?.rateMicrosPerMinute ?? null;
  const line = (totals: MinuteTotals) => ({ jobs: totals.jobs, minutes: totals.minutes, savingMicros: rate === null ? null : totals.minutes * rate });
  // Each repository counted, with its own completeness (0.7.0); their total is the headline (014 increment B).
  const repositories = counted.map((entry) => ({
    ...line(ownRunnerTotals(core.db, entry.repoId, period)),
    repoId: entry.repoId,
    repository: entry.fullName,
    account: entry.account,
    primary: entry.first,
    served: entry.served,
    completeSince: entry.completeSince,
    behindSince: period !== current ? null : entry.behindSince,
  }));
  const own = sumOf(repositories);
  // In pairing order, as hosts are listed everywhere else. A job is its host's, whichever repository it belongs to.
  const order = pairingOrder(core.db);
  const byHost = ownRunnerTotalsByHostIn(
    core.db,
    counted.map((entry) => entry.repoId),
    period
  )
    .map((totals) => ({ totals, host: getHost(core.db, totals.hostId) }))
    .sort((left, right) => (order.get(left.totals.hostId) ?? 0) - (order.get(right.totals.hostId) ?? 0))
    .map(({ totals, host }) => ({
      hostId: totals.hostId,
      name: host?.name ?? "a host no longer recorded",
      revoked: host ? host.revokedAt !== null : true,
      ...line(totals),
    }));

  let all: AllRepositoriesSpend | undefined;
  if (several) {
    all = {
      repositories,
      accounts: [...Map.groupBy(repositories, (entry) => entry.account)].map(([name, lines]) => ({ account: name, ...line(sumOf(lines)) })),
      total: line(own),
      incomplete: repositories.some((entry) => entry.served && (entry.completeSince === null || entry.behindSince !== null)),
    };
  }
  // With several repositories "complete since" is the latest of theirs, and "behind since" the earliest: the figure is
  // only as complete as its least complete part. With one, they are that repository's, as before.
  const live = repositories.filter((entry) => entry.served);
  const sinceAll = live.length > 0 && live.every((entry) => entry.completeSince !== null) ? Math.max(...live.map((entry) => entry.completeSince!)) : null;
  const behindAll = live.filter((entry) => entry.behindSince !== null).map((entry) => entry.behindSince!);
  const widened = countingWidened(core);

  return {
    at: now,
    period,
    current: period === current,
    periods: viewablePeriods(current),
    currency: "USD",
    repository: several ? null : (counted[0]?.fullName ?? null),
    counted: counted.map((entry) => ({
      repository: entry.fullName,
      account: entry.account,
      served: entry.served,
      completeSince: entry.completeSince,
      behindSince: period === current ? entry.behindSince : null,
    })),
    countingWidenedAt: widened && widened.rose && period <= widened.period ? widened.at : null,
    missing,
    destinations,
    total: { ...evaluation.total, incomplete: evaluation.total.incomplete || missing.length > 0 },
    budgets: evaluation.budgets.map((budget) => ({ ...budget, name: nameOf(core, budget.budget) })),
    thresholds: settings.thresholds,
    action: settings.budgetAction,
    crossed: marks.map((mark) => ({ budget: mark.budget, name: nameOf(core, mark.budget), mark: mark.mark, at: mark.at, figureMicros: mark.figureMicros, basis: mark.basis })),
    ownRunners: {
      jobs: own.jobs,
      minutes: own.minutes,
      comparison: comparison ? { id: comparison.id, name: comparison.name, rateMicrosPerMinute: rate } : null,
      savingMicros: rate === null ? null : own.minutes * rate,
      byHost,
      basis: "estimate",
      completeSince: several ? sinceAll : counted[0] ? counted[0].completeSince : settings.observerCompleteSince,
      behindSince: period !== current ? null : several ? (behindAll.length ? Math.min(...behindAll) : null) : counted[0] ? counted[0].behindSince : settings.observerBehindSince,
      observedAt,
      ...(all ? { all } : {}),
    },
  };
}

/**
 * The kind of the account that owns the primary repository, as GitHub reported it for the installation in use.
 * Null when that installation is on another account: its kind says nothing about the repository's owner.
 */
export function accountTypeInUse(core: Core): "User" | "Organization" | null {
  const id = core.credentials.installationId();
  const repo = getSettings(core.db).repo;
  if (id === null) return null;
  return repo ? accountTypeOf(core.db, id, repo.fullName.split("/")[0]!) : (getAccepted(core.db, id)?.accountType ?? null);
}
