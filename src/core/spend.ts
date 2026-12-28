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
  type Figure,
  type StoredReading,
} from "../../shared/spend";
import type { DestinationSpend, SpendSummary, SpendView } from "../../shared/cloud-view";
import { appendCloudEvent } from "../db/cloud-events";
import { getCloudSettings, getDestination, listDestinations, type Destination } from "../db/cloud";
import { accountTypeOf, getAccepted } from "../db/installations";
import { getHost, pairingOrder } from "../db/hosts";
import { getSettings } from "../db/settings";
import { lastObservedAt, minutesAskedFor, minutesByWorkflow, ownRunnerTotals, ownRunnerTotalsByHost } from "../db/jobs";
import { goodReadings, insertFailure, insertReading, lastAttemptAt, latestFailure, listMarks, setMark } from "../db/usage";
import type { Core } from "./context";
import { connectedRepo, currentState } from "./cloud-switch";

import type { AllRepositoriesSpend } from "../../shared/cloud-view";
import { listEverServed } from "../db/targets";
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
}

function parts(core: Core, period: string): Part[] {
  const repo = connectedRepo(core);
  const now = core.clock.now();
  const observedAt = repo ? lastObservedAt(core.db, repo.id) : null;
  const current = period === periodOf(now);
  const via = getCloudSettings(core.db).githubUsageVia;
  return listDestinations(core.db, { includeRemoved: true })
    .map((destination) => {
      const kept = goodReadings(core.db, destination.id, period);
      // In the running period a destination is represented by the source it has now: figures read from one it no longer
      // has (another address's, a source set to "none", GitHub's once that is no longer read) would stand in for it
      // unrefreshed, ahead of what is entered or estimated since. A closed period keeps the figures it ended on.
      const readings =
        current && destination.removedAt === null
          ? kept.filter((reading) => reading.source === destination.usageSource && (reading.source !== "github_billing" || via !== "none"))
          : kept;
      const observed = repo ? minutesAskedFor(core.db, repo.id, period, `dst:${destination.id}`) : { jobs: 0, minutes: 0 };
      const estimate = estimateOf(observed, destination.rateMicrosPerMinute, observedAt);
      // A closed period's figure does not grow old: it is what the period ended on.
      const figure = chooseFigure(readings, estimate, now);
      if (!current) figure.old = false;
      const reading = figure.basis === "reported" || figure.basis === "entered" ? (readings.filter((entry) => entry.basis === figure.basis).at(-1) ?? null) : null;
      return { destination, figure, reading, readings: readings.length, observed: observed.jobs };
    })
    .filter((part) => part.destination.removedAt === null || part.readings > 0 || part.observed > 0)
    .map(({ destination, figure, reading }) => ({ destination, figure, reading }));
}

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
  const list = parts(core, period);
  const settings = getCloudSettings(core.db);
  const { total } = evaluateBudgets(inputs(list), settings, [], { kind: "own" });
  const times = list.map((part) => part.figure.readAt).filter((at): at is number => at !== null && at !== undefined);
  return {
    period,
    totalMicros: total.valueMicros,
    budgetMicros: settings.budgetTotalMicros,
    includesEstimate: total.includesEstimate,
    incomplete: total.incomplete,
    readAt: times.length ? Math.min(...times) : null,
  };
}

export function buildSpendView(core: Core, period = periodOf(core.clock.now())): SpendView {
  const now = core.clock.now();
  const current = periodOf(now);
  const repo = connectedRepo(core);
  const settings = getCloudSettings(core.db);
  const list = parts(core, period);
  const marks = listMarks(core.db, period);
  const evaluation = evaluateBudgets(inputs(list), settings, marks, { kind: "own" });
  const account = repo ? repo.fullName.split("/")[0]! : null;
  const observedAt = repo ? lastObservedAt(core.db, repo.id) : null;

  const destinations: DestinationSpend[] = list.map(({ destination, figure, reading }) => {
    const observed = repo ? minutesAskedFor(core.db, repo.id, period, `dst:${destination.id}`) : { jobs: 0, minutes: 0 };
    const failure = period === current ? latestFailure(core.db, destination.id) : null;
    const rate = destination.rateMicrosPerMinute;
    return {
      id: destination.id,
      name: destination.name,
      kind: destination.kind,
      removed: destination.removedAt !== null,
      figure,
      usageSource: destination.usageSource,
      account: destination.usageSource === "github_billing" ? account : null,
      failure: failure ? { failure: failure.failure, at: failure.readAt } : null,
      estimate: estimateOf(observed, rate, observedAt),
      budgetMicros: destination.budgetMicros,
      budgetLeftMicros: budgetLeft(destination.budgetMicros, figure.valueMicros),
      allowance: allowanceLeft(destination.included, figure),
      byCategory: reading?.byCategory ?? null,
      byRepository: reading?.byRepository ?? null,
      byWorkflow: reading?.byWorkflow ?? null,
      observedByWorkflow: repo
        ? minutesByWorkflow(core.db, repo.id, period, `dst:${destination.id}`).map((line) => ({ ...line, valueMicros: rate === null ? null : line.minutes * rate }))
        : [],
      toKnow:
        figure.basis !== "unknown"
          ? null
          : destination.usageSource === "github_billing" && settings.githubUsageVia === "none"
            ? "choose_how_github_figures_are_read"
            : "set_a_rate_or_a_source",
    };
  });

  const own = repo ? ownRunnerTotals(core.db, repo.id, period) : { jobs: 0, minutes: 0 };
  const comparison = settings.comparisonDestinationId ? getDestination(core.db, settings.comparisonDestinationId) : null;
  const rate = comparison?.rateMicrosPerMinute ?? null;
  // In pairing order, as hosts are listed everywhere else.
  const order = pairingOrder(core.db);
  const byHost = (repo ? ownRunnerTotalsByHost(core.db, repo.id, period) : [])
    .map((line) => ({ line, host: getHost(core.db, line.hostId) }))
    .sort((left, right) => (order.get(left.line.hostId) ?? 0) - (order.get(right.line.hostId) ?? 0))
    .map(({ line, host }) => ({
      hostId: line.hostId,
      name: host?.name ?? "a host no longer recorded",
      revoked: host ? host.revokedAt !== null : true,
      jobs: line.jobs,
      minutes: line.minutes,
      savingMicros: rate === null ? null : line.minutes * rate,
    }));

  // Every repository served now or earlier, with its own completeness (0.7.0).
  const ever = listEverServed(core.db);
  let all: AllRepositoriesSpend | undefined;
  if (ever.length > 1) {
    const line = (totals: { jobs: number; minutes: number }) => ({ jobs: totals.jobs, minutes: totals.minutes, savingMicros: rate === null ? null : totals.minutes * rate });
    const repositories = ever
      .map((entry) => {
        const primary = entry.repoId === repo?.id;
        return {
          ...line(ownRunnerTotals(core.db, entry.repoId, period)),
          repoId: entry.repoId,
          repository: entry.fullName,
          account: entry.fullName.split("/")[0]!,
          primary,
          served: entry.removedAt === null,
          completeSince: primary ? settings.observerCompleteSince : entry.observerCompleteSince,
          behindSince: period !== current ? null : primary ? settings.observerBehindSince : entry.observerBehindSince,
        };
      })
      // A repository that is no longer served stays for the periods it has figures in.
      .filter((entry) => entry.served || entry.jobs > 0);
    const sum = (lines: Array<{ jobs: number; minutes: number }>) => line({ jobs: lines.reduce((n, entry) => n + entry.jobs, 0), minutes: lines.reduce((n, entry) => n + entry.minutes, 0) });
    all = {
      repositories,
      accounts: [...Map.groupBy(repositories, (entry) => entry.account)].map(([account, lines]) => ({ account, ...sum(lines) })),
      total: sum(repositories),
      incomplete: repositories.some((entry) => entry.served && (entry.completeSince === null || entry.behindSince !== null)),
    };
  }

  return {
    at: now,
    period,
    current: period === current,
    periods: viewablePeriods(current),
    currency: "USD",
    repository: repo?.fullName ?? null,
    destinations,
    total: evaluation.total,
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
      completeSince: settings.observerCompleteSince,
      behindSince: period === current ? settings.observerBehindSince : null,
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
