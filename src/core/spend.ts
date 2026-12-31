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
  heldByExcess,
  periodBefore,
  periodOf,
  viewablePeriods,
  type BudgetEvaluation,
  type BudgetInput,
  type BudgetStatus,
  type CountingHold,
  type CountingMemory,
  type CountingWidened,
  type Estimate,
  type Figure,
  type StoredReading,
} from "../../shared/spend";
import type { DestinationSpend, SpendMissing, SpendSummary, SpendView } from "../../shared/cloud-view";
import { appendCloudEvent, cloudEventsOfTypes, type CloudEvent } from "../db/cloud-events";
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
import { countedRepositories, servedRepositories, unwatched as unwatchedNow, type CountedRepository } from "./counted";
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
  // The account the reported figures were read for: the first repository's owner, whether or not its App is still installed.
  const first = getSettings(core.db).repo;
  const account = billingAccount(core) ?? (first ? ownerOf(first.fullName) : null);
  // When a job behind the estimates was last looked at: the oldest look among the repositories served, since an
  // estimate over several is only as recent as the one looked at longest ago. One no longer served does not hold it back.
  const lookedIn = (repositories: readonly CountedRepository[]) => repositories.map((repo) => seen.get(repo.repoId) ?? null).filter((at): at is number => at !== null);
  const looked = lookedIn(everyone.filter((repo) => repo.served));
  const lookedBefore = lookedIn(everyone);
  const observedAt = looked.length ? Math.min(...looked) : lookedBefore.length ? Math.max(...lookedBefore) : null;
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

  // What belongs in the total and is not in it.
  const missing: SpendMissing[] = [];
  const estimated = list.some((part) => part.figure.basis === "estimate");
  // A repository served and not being looked at: whatever runs in it now is not in an estimate, however complete
  // its last look was. Said of one repository too: it is the one case in which its figures stop without a word.
  const unwatched = current && only === undefined ? unwatchedNow(core) : new Map<number, null>();
  if (estimated) {
    for (const repo of counted) {
      const gap = repo.served ? (unwatched.get(repo.repoId) ?? null) : null;
      if (gap !== null) missing.push({ kind: "not_looked_at", repository: repo.fullName, reason: gap.reason, ...(gap.since === null ? {} : { since: gap.since }) });
    }
  }
  // A repository whose jobs have not all been looked at: its part of an estimate may be short. One rule, however many
  // repositories are served (decided for one repository alone on 2026-12-31; before, it was only said beside the estimate).
  if (estimated) {
    for (const repo of counted) {
      if (!repo.served || (unwatched.get(repo.repoId) ?? null) !== null) continue;
      if (repo.completeSince === null) missing.push({ kind: "not_observed_yet", repository: repo.fullName });
      else if (current && repo.behindSince !== null) missing.push({ kind: "observation_behind", repository: repo.fullName, since: repo.behindSince });
    }
  }
  if (counted.length > 1) {
    for (const part of list) {
      // GitHub bills an account, and its figures are read for one. Jobs seen in a repository of another account are not
      // in them: nor, when the account they were read for is no longer known, are any.
      if (part.figure.basis !== "reported" || part.figure.source !== "github_billing") continue;
      const others = part.byRepo.filter((line) => account === null || !sameAccount(line.repo.account, account));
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

/** How long, at the most, the first complete look at every repository is waited for before the record is written. */
export const COUNTING_SETTLES_WITHIN_MS = 60 * 60_000;

const numberOr = (value: unknown, otherwise: number) => (typeof value === "number" && Number.isFinite(value) ? value : otherwise);

function widenedOf(event: CloudEvent): CountingWidened {
  const { heldBudgets, heldExcessMicros, beforeMicros, afterMicros } = event.detail;
  const rose = typeof afterMicros === "number" && afterMicros !== beforeMicros;
  const ids = Array.isArray(heldBudgets) ? heldBudgets.map(String) : [];
  return {
    at: event.at,
    period: typeof event.detail.period === "string" ? event.detail.period : periodOf(event.at),
    // Only an upgrade finds minutes that were stored and not counted: adding a second repository raises nothing.
    rose,
    held: ids.map((budget, index) => ({
      budget,
      excessMicros: Array.isArray(heldExcessMicros)
        ? numberOr(heldExcessMicros[index], 0)
        : // A record written before the excess was kept names the budgets and gives the total before and after. For
          // the total budget that difference is its excess. For a destination's budget nothing tells it: it is taken
          // as none, which ends that hold, since a budget that acts is the safer mistake.
          budget === "total" && rose
          ? Math.max(0, numberOr(afterMicros, 0) - numberOr(beforeMicros, 0))
          : 0,
    })),
  };
}

const releasedKey = (period: string, budget: string) => `${period} ${budget}`;

/**
 * What the change record says of the widening: the record itself, and the holds an operator has ended. Both are
 * only ever added to, and only by this process, so the change record is read for them once in its life.
 */
function countingMemory(core: Pick<Core, "db" | "cloud">): CountingMemory {
  if (core.cloud.counting) return core.cloud.counting;
  const events = cloudEventsOfTypes(core.db, ["counting_widened", "counting_hold_released"]);
  const first = events.find((event) => event.type === "counting_widened");
  return (core.cloud.counting = {
    record: first ? widenedOf(first) : null,
    released: new Set(events.filter((event) => event.type === "counting_hold_released").map((event) => releasedKey(String(event.detail.period), String(event.detail.budget)))),
  });
}

/** When every repository began to be counted, and what that added to each budget it alone carried past its amount. */
export const countingWidened = (core: Pick<Core, "db" | "cloud">): CountingWidened | null => countingMemory(core).record;

const figuresOf = (budgets: readonly BudgetStatus[]) => new Map(budgets.map((budget) => [budget.budget, budget.figureMicros ?? 0]));

/** Each budget's figure as releases before 014 counted it: the first repository's jobs alone. */
function narrowBudgets(core: Core, period: string): BudgetStatus[] {
  const first = getSettings(core.db).repo;
  return evaluateBudgets(inputs(first ? counting(core, period, first.id).list : []), getCloudSettings(core.db), [], { kind: "own" }).budgets;
}

/**
 * The budgets whose action waits because counting every repository is what reached them (014 increment B, FR-023).
 *
 * The rule: a budget is held only while its figure, less what the wider count added to it without more being spent
 * (its excess), is under its amount. So it acts when the count of one repository would have reached it at the
 * latest, and sooner when spend after the widening is in other repositories. A budget an operator has changed since
 * (`counting_hold_released`) is not held: they set it having seen the wider figure. Only in the period of the widening.
 *
 * Until the record is written the excess is worked out afresh each time, from what one repository counts now:
 * minutes that were stored before the upgrade and are only now being looked at are then excess too, not new spend.
 */
function countingHolds(core: Core, period: string, budgets: readonly BudgetStatus[]): Map<string, CountingHold> {
  const holds = new Map<string, CountingHold>();
  if (period !== periodOf(core.clock.now())) return holds;
  const record = countingWidened(core);
  const noticed = core.cloud.countingNoticedAt;
  let since: number;
  let excessOf: (budget: BudgetStatus) => number;
  if (record) {
    if (record.period !== period || record.held.length === 0) return holds;
    const recorded = new Map(record.held.map((held) => [held.budget, held.excessMicros]));
    since = record.at;
    excessOf = (budget) => recorded.get(budget.budget) ?? 0;
  } else {
    if (noticed === null || !budgets.some((budget) => budget.reached)) return holds;
    const narrow = figuresOf(narrowBudgets(core, period));
    since = noticed;
    excessOf = (budget) => Math.max(0, (budget.figureMicros ?? 0) - (narrow.get(budget.budget) ?? 0));
  }
  const { released } = countingMemory(core);
  for (const budget of budgets) {
    if (!budget.reached || budget.figureMicros === null || budget.basis === "unknown" || released.has(releasedKey(period, budget.budget))) continue;
    const excessMicros = excessOf(budget);
    if (!heldByExcess(budget.figureMicros, budget.budgetMicros, excessMicros)) continue;
    holds.set(budget.budget, { since, excessMicros, untilMicros: budget.budgetMicros + excessMicros, settled: record !== null });
  }
  return holds;
}

export type BudgetsNow = BudgetEvaluation & { holds: Map<string, CountingHold> };

/** The current period's budgets as they stand, with no side effect. A held budget is passed over; any other that is due acts. */
export function budgetsNow(core: Core): BudgetsNow {
  const period = periodOf(core.clock.now());
  const settings = getCloudSettings(core.db);
  const figures = inputs(parts(core, period));
  const marks = listMarks(core.db, period);
  const state = stateForBudgets(core);
  const open = evaluateBudgets(figures, settings, marks, state);
  const holds = countingHolds(core, period, open.budgets);
  return { ...(holds.size ? evaluateBudgets(figures, settings, marks, state, (budget) => holds.has(budget.budget)) : open), holds };
}

/**
 * An operator changed a budget's amount: whatever hold it had from the wider count ends for the period, because
 * they set the amount having seen the wider figure. Recorded only where there is, or may yet be, such a hold.
 */
export function releaseCountingHold(core: Core, budget: string, by: string): void {
  const now = core.clock.now();
  const period = periodOf(now);
  const memory = countingMemory(core);
  if (memory.released.has(releasedKey(period, budget))) return;
  if (memory.record ? memory.record.period !== period || !memory.record.held.some((held) => held.budget === budget) : countedRepositories(core).length < 2) return;
  appendCloudEvent(core.db, { at: now, type: "counting_hold_released", cause: "operator", by, detail: { budget, period, reason: "budget_changed" } });
  memory.released.add(releasedKey(period, budget));
}

/** Records each threshold newly crossed, once per budget, threshold and period. Returns what the budget action should do. */
export function evaluateSpend(core: Core): BudgetsNow {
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
    missing,
    unknownDestinations: list.filter((part) => total.unknownParts.includes(part.destination.id)).map((part) => part.destination.name),
  };
}

/**
 * Before the repositories are looked at in a tick: finds that several are counted and nothing says so yet. From then
 * the budgets are held as `countingHolds` says, and the record waits for each repository's first complete look.
 */
export function noteCountingWidened(core: Core): void {
  if (countingWidened(core)) return;
  if (countedRepositories(core).length < 2) {
    core.cloud.countingNoticedAt = null;
    return;
  }
  core.cloud.countingNoticedAt ??= core.clock.now();
}

/**
 * Written once, when more than one repository is counted (014 increment B, FR-023): from here on the estimate, the
 * budgets and the own-runner figures are of every repository served, where earlier releases counted one.
 *
 * It is written after the repositories were looked at in a tick, and only once every repository served and being
 * looked at has had its first complete look since this was noticed: a job that finished in another repository
 * before an upgrade and is seen only after it is then part of what the wider count added, not spend that followed.
 * A repository that is not being looked at is not waited for, and none is waited for longer than an hour; the
 * record says how many had been looked at and how many had not. Each budget the wider count alone carried past its
 * amount is named with its excess (see `countingHolds`). Asks nothing of GitHub.
 */
export function settleCountingWidened(core: Core): void {
  const noticed = core.cloud.countingNoticedAt;
  if (noticed === null || countingWidened(core)) return;
  const now = core.clock.now();
  const served = servedRepositories(core);
  const lookedAt = (repo: CountedRepository) => (repo.first ? core.cloud.lookedAt : (core.targets.observers.get(repo.repoId)?.lookedAt ?? null));
  const looked = served.filter((repo) => repo.notLookedAt === null && (lookedAt(repo) ?? -1) >= noticed);
  const awaited = served.filter((repo) => repo.notLookedAt === null).length - looked.length;
  // Several were counted once and fewer than two are served now: nothing widened that an operator could see. The
  // record waits until several are served again; what is held meanwhile is worked out afresh, as before any record.
  if (served.length < 2) return;
  if (awaited > 0 && now - noticed < COUNTING_SETTLES_WITHIN_MS) return;
  const period = periodOf(now);
  const settings = getCloudSettings(core.db);
  const wide = evaluateBudgets(inputs(counting(core, period).list), settings, [], { kind: "own" });
  // What the release before would have shown: the first repository's jobs alone.
  const first = getSettings(core.db).repo;
  const narrow = evaluateBudgets(inputs(first ? counting(core, period, first.id).list : []), settings, [], { kind: "own" });
  const held = [...countingHolds(core, period, wide.budgets)];
  const repositories = countedRepositories(core).length;
  appendCloudEvent(core.db, {
    at: now,
    type: "counting_widened",
    cause: "system",
    // Numbers and budgets only: no repository is named in the record.
    detail: {
      period,
      repositories,
      // `repositories` is every repository ever counted; this is how many of them are served now.
      repositoriesServed: served.length,
      beforeMicros: narrow.total.valueMicros,
      afterMicros: wide.total.valueMicros,
      heldBudgets: held.map(([budget]) => budget),
      heldExcessMicros: held.map(([, hold]) => hold.excessMicros),
      heldUntilMicros: held.map(([, hold]) => hold.untilMicros),
      noticedAt: noticed,
      // Whether the figures above are after every repository's first complete look, and of how many they are not.
      afterFirstLook: looked.length === served.length,
      repositoriesLookedAt: looked.length,
      repositoriesNotLookedAt: served.length - looked.length,
    },
  });
  // Read back as written, as a later process will read it.
  core.cloud.counting = undefined;
  core.cloud.countingNoticedAt = null;
  core.log.info("counting_widened", { repositories, heldBudgets: held.length, repositoriesNotLookedAt: served.length - looked.length });
  core.bus.publish();
}

export function buildSpendView(core: Core, period = periodOf(core.clock.now())): SpendView {
  const now = core.clock.now();
  const current = periodOf(now);
  const settings = getCloudSettings(core.db);
  const { list, counted, missing, observedAt } = counting(core, period);
  const marks = listMarks(core.db, period);
  const evaluation = evaluateBudgets(inputs(list), settings, marks, { kind: "own" });
  // Said only where a budget's action is to switch back: with "warn only" there is nothing to wait.
  const holds = settings.budgetAction === "switch_back" ? countingHolds(core, period, evaluation.budgets) : new Map<string, CountingHold>();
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
    budgets: evaluation.budgets.map((budget) => ({ ...budget, name: nameOf(core, budget.budget), ...(holds.has(budget.budget) ? { held: holds.get(budget.budget)! } : {}) })),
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
