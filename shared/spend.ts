/**
 * Money, periods, minutes and budgets, as pure functions (data-model.md "Derived values"). No I/O.
 *
 * Money is whole micro-dollars. Periods are calendar months in UTC, written YYYY-MM.
 * A figure never changes basis: reported by a source, entered by the operator,
 * or an estimate worked out here and always labelled as one.
 */

export const MICROS_PER_DOLLAR = 1_000_000;
/** A reading older than this is marked old (FR-045). It still represents the destination. */
export const OLD_AFTER_MS = 6 * 60 * 60_000;
export const PERIODS_KEPT = 13;
export const DEFAULT_THRESHOLDS: readonly number[] = [50, 80, 100];

/** Rounds half away from zero. Null for anything that is not a finite number. */
export function microsFromDecimal(amount: unknown): number | null {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const scaled = Math.abs(amount) * MICROS_PER_DOLLAR;
  // What binary floating point adds to a decimal with six places is far below half a micro-dollar.
  const rounded = Math.floor(scaled + 0.5 + 1e-7);
  const micros = amount < 0 ? -rounded : rounded;
  return Number.isSafeInteger(micros) ? micros + 0 : null;
}

/** Whether a number is written with at most six decimal places. */
export function hasAtMostSixPlaces(amount: number): boolean {
  if (!Number.isFinite(amount)) return false;
  const scaled = Math.abs(amount) * MICROS_PER_DOLLAR;
  return Math.abs(scaled - Math.round(scaled)) < 1e-4;
}

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isPeriod = (value: unknown): value is string => typeof value === "string" && PERIOD.test(value);

/** The calendar month, in UTC, that a moment falls in. */
export function periodOf(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear().toString().padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The first millisecond of the period and of the next. */
export function periodBounds(period: string): { start: number; end: number } {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return { start: Date.UTC(year, month - 1, 1), end: Date.UTC(year, month, 1) };
}

/** The period `back` months before. */
export function periodBefore(period: string, back = 1): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return periodOf(Date.UTC(year, month - 1 - back, 1));
}

/** The period and the twelve before it, newest first. */
export const viewablePeriods = (current: string): string[] => Array.from({ length: PERIODS_KEPT }, (_, back) => periodBefore(current, back));

/** As GitHub bills: each job rounded up to a whole minute, at least one. */
export function jobMinutes(startedAt: number, completedAt: number): number {
  return Math.max(1, Math.ceil((completedAt - startedAt) / 60_000));
}

// ── Readings and figures ─────────────────────────────────────────────────────

export type UsageSourceKind = "github_billing" | "none" | "manual" | "http_json";
export type ReadingSource = Exclude<UsageSourceKind, "none">;
export type UsageFailure =
  | "unreachable"
  | "refused"
  | "not_permitted"
  | "malformed"
  | "inconsistent"
  | "currency"
  | "wrong_period"
  | "too_large";

export interface CategoryLine {
  name: string;
  minutes: number;
  valueMicros: number;
  billedMicros: number | null;
  /** False for a category the operator excluded from the count. */
  counted?: boolean;
}

export interface BreakdownLine {
  name: string;
  minutes: number;
  valueMicros: number;
}

/** One period's figures from a source (contracts/usage-source.md). Never an estimate. */
export interface UsageReading {
  period: string;
  appliesAt: number;
  minutes: number;
  /** Listed value before any allowance. */
  valueMicros: number;
  /** Null: not reported by this source. */
  billedMicros: number | null;
  coveredMicros: number | null;
  byCategory: CategoryLine[] | null;
  byRepository: BreakdownLine[] | null;
  byWorkflow: BreakdownLine[] | null;
}

export type UsageResult = { ok: true; reading: UsageReading } | { ok: false; failure: UsageFailure };

export type StoredBasis = "reported" | "entered";
export type Basis = StoredBasis | "estimate" | "unknown";

/** A good reading as kept. */
export interface StoredReading extends UsageReading {
  id: number;
  readAt: number;
  source: ReadingSource;
  basis: StoredBasis;
  enteredBy: string | null;
}

/** Observed job minutes of the connected repository times the declared rate. Never stored as a reading. */
export interface Estimate {
  jobs: number;
  minutes: number;
  /** Null: no rate declared, so no money estimate. */
  rateMicrosPerMinute: number | null;
  valueMicros: number | null;
  /** When the jobs behind it were last observed. */
  observedAt: number | null;
}

export function estimateOf(observed: { jobs: number; minutes: number }, rateMicrosPerMinute: number | null, observedAt: number | null): Estimate {
  return {
    jobs: observed.jobs,
    minutes: observed.minutes,
    rateMicrosPerMinute,
    valueMicros: rateMicrosPerMinute === null ? null : observed.minutes * rateMicrosPerMinute,
    observedAt,
  };
}

/** The figure that represents a destination for a period, with the basis it rests on. */
export interface Figure {
  basis: Basis;
  minutes: number | null;
  valueMicros: number | null;
  billedMicros: number | null;
  coveredMicros: number | null;
  /** When the figure was obtained: the reading, or the latest observation behind an estimate. */
  readAt: number | null;
  appliesAt: number | null;
  /** `observed` for an estimate. */
  source: ReadingSource | "observed" | null;
  old: boolean;
  /** Who entered it, for a figure entered by hand. */
  enteredBy: string | null;
  /** Set with basis `estimate`: what it was worked out from. */
  rateMicrosPerMinute: number | null;
}

const latest = (readings: readonly StoredReading[], basis: StoredBasis) =>
  readings.filter((reading) => reading.basis === basis).reduce<StoredReading | null>((best, reading) => (!best || reading.id > best.id ? reading : best), null);

/**
 * In order: the latest reported reading; the latest entered one; the estimate; unknown.
 * `readings` are the good readings of the period: a failed one is never passed and never chosen.
 * The estimate is never added to a reported or entered figure.
 */
export function chooseFigure(readings: readonly StoredReading[], estimate: Estimate, now: number): Figure {
  const reading = latest(readings, "reported") ?? latest(readings, "entered");
  if (reading) {
    return {
      basis: reading.basis,
      minutes: reading.minutes,
      valueMicros: reading.valueMicros,
      billedMicros: reading.billedMicros,
      coveredMicros: reading.coveredMicros,
      readAt: reading.readAt,
      appliesAt: reading.appliesAt,
      source: reading.source,
      old: now - reading.readAt > OLD_AFTER_MS,
      enteredBy: reading.enteredBy,
      rateMicrosPerMinute: null,
    };
  }
  const base = { billedMicros: null, coveredMicros: null, readAt: estimate.observedAt, appliesAt: estimate.observedAt, old: false, enteredBy: null };
  if (estimate.valueMicros === null) {
    return { ...base, basis: "unknown", minutes: null, valueMicros: null, source: null, rateMicrosPerMinute: null };
  }
  return {
    ...base,
    basis: "estimate",
    minutes: estimate.minutes,
    valueMicros: estimate.valueMicros,
    source: "observed",
    rateMicrosPerMinute: estimate.rateMicrosPerMinute,
  };
}

/** May be negative: shown as "over by". Null when either side is not known. */
export const budgetLeft = (budgetMicros: number | null, valueMicros: number | null): number | null =>
  budgetMicros === null || valueMicros === null ? null : budgetMicros - valueMicros;

export interface AllowanceLeft {
  kind: "minutes" | "amount";
  included: number;
  left: number;
  /** True when the source reported no covered amount and it was worked out from the value. */
  workedOut: boolean;
}

/** What is left of the allowance the operator declared. */
export function allowanceLeft(included: { kind: "none" | "minutes" | "amount"; value: number | null }, figure: Figure): AllowanceLeft | null {
  if (included.kind === "none" || included.value === null) return null;
  if (included.kind === "minutes") {
    if (figure.minutes === null) return null;
    return { kind: "minutes", included: included.value, left: included.value - figure.minutes, workedOut: false };
  }
  if (figure.coveredMicros !== null) {
    return { kind: "amount", included: included.value, left: included.value - figure.coveredMicros, workedOut: false };
  }
  if (figure.valueMicros === null) return null;
  return { kind: "amount", included: included.value, left: included.value - Math.min(figure.valueMicros, included.value), workedOut: true };
}

// ── Budgets ──────────────────────────────────────────────────────────────────

export interface BudgetMark {
  budget: string;
  mark: string;
}

export interface BudgetInput {
  destinationId: string;
  figure: Figure;
  budgetMicros: number | null;
}

export interface BudgetStatus {
  /** `total` or a destination id. */
  budget: string;
  budgetMicros: number;
  figureMicros: number | null;
  basis: Basis;
  /** Whole percent of the budget used; null when the figure is unknown. */
  percent: number | null;
  reached: boolean;
}

export interface Total {
  /** Null when no part is known. */
  valueMicros: number | null;
  billedMicros: number | null;
  minutes: number | null;
  /** The weakest basis among the parts that are known. */
  basis: Basis;
  includesEstimate: boolean;
  /** Some destination's spend is unknown and is not in the total. */
  incomplete: boolean;
  estimatedParts: string[];
  unknownParts: string[];
}

export interface Crossing {
  budget: string;
  threshold: number;
  figureMicros: number;
  budgetMicros: number;
  basis: StoredBasis | "estimate";
}

export interface BudgetEvaluation {
  total: Total;
  budgets: BudgetStatus[];
  /** Thresholds crossed that have no mark yet. */
  crossed: Crossing[];
  /** The budget whose action should fire now, or null. */
  act: { budget: string; figureMicros: number; budgetMicros: number; basis: StoredBasis | "estimate" } | null;
}

export function totalOf(figures: readonly BudgetInput[]): Total {
  const known = figures.filter((entry) => entry.figure.valueMicros !== null);
  const estimatedParts = figures.filter((entry) => entry.figure.basis === "estimate").map((entry) => entry.destinationId);
  const unknownParts = figures.filter((entry) => entry.figure.valueMicros === null).map((entry) => entry.destinationId);
  const billed = known.filter((entry) => entry.figure.billedMicros !== null);
  const basis: Basis = !known.length
    ? "unknown"
    : estimatedParts.length
      ? "estimate"
      : known.some((entry) => entry.figure.basis === "entered")
        ? "entered"
        : "reported";
  return {
    valueMicros: known.length ? known.reduce((sum, entry) => sum + entry.figure.valueMicros!, 0) : null,
    billedMicros: billed.length ? billed.reduce((sum, entry) => sum + entry.figure.billedMicros!, 0) : null,
    minutes: known.length ? known.reduce((sum, entry) => sum + (entry.figure.minutes ?? 0), 0) : null,
    basis,
    includesEstimate: estimatedParts.length > 0,
    incomplete: unknownParts.length > 0,
    estimatedParts,
    unknownParts,
  };
}

const status = (budget: string, budgetMicros: number, figureMicros: number | null, basis: Basis): BudgetStatus => ({
  budget,
  budgetMicros,
  figureMicros,
  basis,
  percent: figureMicros === null ? null : budgetMicros > 0 ? Math.floor((figureMicros * 100) / budgetMicros) : 100,
  reached: figureMicros !== null && figureMicros >= budgetMicros,
});

/**
 * Whether a budget's action is still withheld because counting every repository is what reached it (014 increment B).
 * `excessMicros` is what the wider count added to the budget's figure when it began: the action waits only until
 * the figure less that excess reaches the budget, which is when the count of one repository would have reached it
 * at the latest. Never longer: spend after the count widened always counts in full.
 */
export const heldByExcess = (figureMicros: number, budgetMicros: number, excessMicros: number): boolean => excessMicros > 0 && figureMicros - excessMicros < budgetMicros;

/** The record that every repository served began to be counted, as the server reads it back. */
export interface CountingWidened {
  at: number;
  period: string;
  /** The period's figure rose by it: an upgrade found minutes that were stored and not counted. */
  rose: boolean;
  /** Each budget the wider count alone carried past its amount, with what that count had added to its figure. */
  held: Array<{ budget: string; excessMicros: number }>;
}

/** What the server remembers of the widening: the record, and the budgets whose hold an operator has ended, by period. */
export interface CountingMemory {
  record: CountingWidened | null;
  /** `period budget`, for each budget an operator changed while it was, or could yet be, held. */
  released: Set<string>;
}

/** A budget whose switch-back waits because counting every repository is what reached it. */
export interface CountingHold {
  /** When every repository began to be counted; while that is still being settled, when it was first found so. */
  since: number;
  /** What the wider count added to this budget's figure, without more being spent. */
  excessMicros: number;
  /** The figure at which the budget acts: its amount and that excess. */
  untilMicros: number;
  /** False while each repository is still having its first complete look: the excess may still change. */
  settled: boolean;
}

/**
 * Each budget's use, the thresholds newly crossed, and whether the action fires:
 * only when it is set to switch back, the state is not own runners, the budget is
 * the total or that of the destination that is on, and it has not fired this period.
 * `withheld`: budgets whose action is held back; they are passed over, and any other budget that is due acts.
 */
export function evaluateBudgets(
  figures: readonly BudgetInput[],
  settings: { budgetTotalMicros: number | null; thresholds: readonly number[]; budgetAction: "warn" | "switch_back" },
  marks: readonly BudgetMark[],
  state: { kind: "own" | "destination" | "unrecognised" | "unknown"; destinationId?: string },
  withheld: (budget: BudgetStatus) => boolean = () => false
): BudgetEvaluation {
  const total = totalOf(figures);
  const budgets: BudgetStatus[] = [];
  if (settings.budgetTotalMicros !== null) budgets.push(status("total", settings.budgetTotalMicros, total.valueMicros, total.basis));
  for (const entry of figures) {
    if (entry.budgetMicros !== null) budgets.push(status(entry.destinationId, entry.budgetMicros, entry.figure.valueMicros, entry.figure.basis));
  }
  const marked = (budget: string, mark: string) => marks.some((entry) => entry.budget === budget && entry.mark === mark);
  const crossed: Crossing[] = [];
  for (const budget of budgets) {
    if (budget.figureMicros === null || budget.basis === "unknown") continue;
    for (const threshold of settings.thresholds) {
      if (budget.figureMicros * 100 < threshold * budget.budgetMicros || marked(budget.budget, `t${threshold}`)) continue;
      crossed.push({ budget: budget.budget, threshold, figureMicros: budget.figureMicros, budgetMicros: budget.budgetMicros, basis: budget.basis });
    }
  }
  let act: BudgetEvaluation["act"] = null;
  if (settings.budgetAction === "switch_back" && (state.kind === "destination" || state.kind === "unrecognised")) {
    const applies = (budget: BudgetStatus) => budget.budget === "total" || (state.kind === "destination" && budget.budget === state.destinationId);
    const due = budgets.find((budget) => applies(budget) && budget.reached && budget.basis !== "unknown" && !marked(budget.budget, "action") && !withheld(budget));
    if (due) act = { budget: due.budget, figureMicros: due.figureMicros!, budgetMicros: due.budgetMicros, basis: due.basis as StoredBasis | "estimate" };
  }
  return { total, budgets, crossed, act };
}

/** 1 to 5 distinct whole percentages from 1 to 100, ascending. */
export function isValidThresholds(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) return false;
  return value.every((entry, index) => Number.isInteger(entry) && entry >= 1 && entry <= 100 && (index === 0 || entry > value[index - 1]));
}
