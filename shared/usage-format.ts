/**
 * The neutral usage format `running-man-usage/1` (contracts/usage-source.md). No I/O.
 * What produces such a document is not Running Man's concern.
 */
import { hasAtMostSixPlaces, microsFromDecimal, type BreakdownLine, type CategoryLine, type UsageFailure, type UsageReading } from "./spend";

export const USAGE_FORMAT = "running-man-usage/1";
const MAX_ENTRIES = 200;
const MAX_NAME = 200;
const FUTURE_TOLERANCE_MS = 5 * 60_000;
/** A breakdown may exceed the total by this much before it is called inconsistent. */
const BREAKDOWN_SLACK_MICROS = 10_000;

type Result = { ok: true; reading: UsageReading } | { ok: false; failure: UsageFailure };
const fail = (failure: UsageFailure): Result => ({ ok: false, failure });

/** A number of dollars, at least zero, with at most six decimal places. */
function money(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || !hasAtMostSixPlaces(value)) return null;
  return microsFromDecimal(value);
}

const wholeMinutes = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

type Lines = { ok: true; lines: BreakdownLine[] | null } | { ok: false; failure: UsageFailure };

function breakdown(value: unknown, totalMicros: number): Lines {
  if (value === undefined || value === null) return { ok: true, lines: null };
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return { ok: false, failure: "malformed" };
  const lines: BreakdownLine[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return { ok: false, failure: "malformed" };
    const { name, minutes, value: amount } = entry as Record<string, unknown>;
    const valueMicros = money(amount);
    if (typeof name !== "string" || name === "" || name.length > MAX_NAME || !wholeMinutes(minutes) || valueMicros === null) {
      return { ok: false, failure: "malformed" };
    }
    lines.push({ name, minutes, valueMicros });
  }
  if (lines.reduce((sum, line) => sum + line.valueMicros, 0) > totalMicros + BREAKDOWN_SLACK_MICROS) return { ok: false, failure: "inconsistent" };
  return { ok: true, lines };
}

/** Checks one document, field by field. Anything not named in the contract is ignored. */
export function parseUsageDocument(body: unknown, period: string, now: number): Result {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("malformed");
  const doc = body as Record<string, unknown>;
  if (doc.format !== USAGE_FORMAT) return fail("malformed");
  if (doc.period !== period) return fail("wrong_period");
  const appliesAt = typeof doc.as_of === "string" ? Date.parse(doc.as_of) : NaN;
  if (!Number.isFinite(appliesAt) || appliesAt > now + FUTURE_TOLERANCE_MS) return fail("malformed");
  if (doc.currency !== "USD") return fail("currency");
  if (!wholeMinutes(doc.minutes)) return fail("malformed");
  const valueMicros = money(doc.value);
  if (valueMicros === null) return fail("malformed");
  const optional = (value: unknown): number | null | undefined => (value === undefined || value === null ? null : (money(value) ?? undefined));
  const billedMicros = optional(doc.billed);
  const coveredMicros = optional(doc.covered);
  if (billedMicros === undefined || coveredMicros === undefined) return fail("malformed");

  const [categories, repositories, workflows] = [doc.by_category, doc.by_repository, doc.by_workflow].map((lines) => breakdown(lines, valueMicros));
  for (const lines of [categories!, repositories!, workflows!]) if (!lines.ok) return fail(lines.failure);
  const lines = (found: Lines) => (found.ok ? found.lines : null);
  const byCategory: CategoryLine[] | null = lines(categories!)?.map((line) => ({ ...line, billedMicros: null })) ?? null;
  return {
    ok: true,
    reading: {
      period,
      appliesAt,
      minutes: doc.minutes,
      valueMicros,
      billedMicros,
      coveredMicros,
      byCategory,
      byRepository: lines(repositories!),
      byWorkflow: lines(workflows!),
    },
  };
}
