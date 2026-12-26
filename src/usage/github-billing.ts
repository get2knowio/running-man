/**
 * `github_billing`: what GitHub's billing reports for the account that owns the
 * connected repository (contracts/usage-source.md). Through the App when the
 * organization granted the optional permission, or with a supplied read-only token.
 */
import type { Destination } from "../db/cloud";
import { billingItem, type BillingUsageItem, type GitHubPort } from "../github/client";
import { MICROS_PER_DOLLAR, periodOf, type BreakdownLine, type CategoryLine, type UsageFailure, type UsageResult } from "../../shared/spend";
import type { GitHubBillingSource, TokenReport, Trial } from "./port";

const TIMEOUT_MS = 20_000;
const API = "https://api.github.com";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface BillingAccount {
  login: string;
  /** As GitHub reported the installation; null when that is not known yet. */
  type: "User" | "Organization" | null;
}

export interface BillingSettings {
  via: "none" | "installation" | "token";
  /** The supplied token, opened; null when none is stored. */
  token: string | null;
  excludedSkus: string[];
}

const micros = (dollars: number) => Math.round(dollars * MICROS_PER_DOLLAR);

/**
 * Counted: Actions items measured in minutes, minus the categories the operator excluded.
 * An excluded category is still listed, marked as not counted.
 */
export function readingFromItems(items: readonly BillingUsageItem[], period: string, now: number, excludedSkus: readonly string[]): UsageResult {
  const excluded = new Set(excludedSkus.map((sku) => sku.toLowerCase()));
  const actions = items.filter((item) => item.product.toLowerCase() === "actions" && item.unitType.toLowerCase() === "minutes");
  const categories = new Map<string, CategoryLine>();
  const repositories = new Map<string, BreakdownLine>();
  let minutes = 0;
  let value = 0;
  let billed = 0;
  let covered = 0;
  let namedRepositories = false;

  for (const item of actions) {
    const figures = [item.quantity, item.grossAmount, item.discountAmount, item.netAmount];
    if (figures.some((figure) => !Number.isFinite(figure) || figure < 0)) return { ok: false, failure: "inconsistent" };
    const gross = micros(item.grossAmount);
    const discount = micros(item.discountAmount);
    const net = micros(item.netAmount);
    if (Math.abs(gross - discount - net) > 1) return { ok: false, failure: "inconsistent" };
    const date = Date.parse(item.date);
    if (Number.isFinite(date) && periodOf(date) !== period) return { ok: false, failure: "wrong_period" };

    const counted = !excluded.has(item.sku.toLowerCase());
    const quantity = Math.round(item.quantity);
    const line = categories.get(item.sku) ?? { name: item.sku, minutes: 0, valueMicros: 0, billedMicros: 0, counted };
    line.minutes += quantity;
    line.valueMicros += gross;
    line.billedMicros = (line.billedMicros ?? 0) + net;
    categories.set(item.sku, line);
    if (!counted) continue;

    minutes += quantity;
    value += gross;
    billed += net;
    covered += discount;
    if (item.repositoryName !== null) namedRepositories = true;
    const name = item.repositoryName ?? "(not named)";
    const repository = repositories.get(name) ?? { name, minutes: 0, valueMicros: 0 };
    repository.minutes += quantity;
    repository.valueMicros += gross;
    repositories.set(name, repository);
  }

  return {
    ok: true,
    reading: {
      period,
      // GitHub does not say as of when its figures apply: the time they were read.
      appliesAt: now,
      minutes,
      valueMicros: value,
      billedMicros: billed,
      coveredMicros: covered,
      byCategory: [...categories.values()].sort((a, b) => b.valueMicros - a.valueMicros || a.name.localeCompare(b.name)),
      byRepository: namedRepositories ? [...repositories.values()].sort((a, b) => b.valueMicros - a.valueMicros || a.name.localeCompare(b.name)) : null,
      // GitHub's billing interface does not report usage per workflow.
      byWorkflow: null,
    },
  };
}

export function createGitHubBillingSource(deps: {
  github: Pick<GitHubPort, "organizationBillingUsage">;
  fetch?: Fetch;
  /** The owner of the connected repository; null when none is connected. */
  account: () => BillingAccount | null;
  settings: () => BillingSettings;
}): GitHubBillingSource {
  const fetchImpl: Fetch = deps.fetch ?? ((url, init) => fetch(url, init));
  let report: TokenReport | null = null;

  async function withToken(account: BillingAccount, token: string, year: number, month: number): Promise<{ ok: true; items: BillingUsageItem[] } | { ok: false; failure: UsageFailure }> {
    const owner = account.type === "Organization" ? `organizations/${encodeURIComponent(account.login)}` : `users/${encodeURIComponent(account.login)}`;
    let response: Response;
    let body: unknown;
    try {
      response = await fetchImpl(`${API}/${owner}/settings/billing/usage?year=${year}&month=${month}`, {
        method: "GET",
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const scopes = response.headers.get("x-oauth-scopes");
      report = { scopes: scopes === null ? null : scopes.trim() };
      if (response.status === 401) return { ok: false, failure: "refused" };
      if (response.status === 403 || response.status === 404) return { ok: false, failure: "not_permitted" };
      if (response.status >= 500) return { ok: false, failure: "unreachable" };
      if (response.status !== 200) return { ok: false, failure: "refused" };
      body = await response.json();
    } catch {
      // Nothing of the error is kept: it could carry the request.
      return { ok: false, failure: response! ? "malformed" : "unreachable" };
    }
    const items = (body as { usageItems?: unknown } | null)?.usageItems;
    if (!Array.isArray(items)) return { ok: false, failure: "malformed" };
    return { ok: true, items: items.map((item) => billingItem(item as Record<string, unknown>)) };
  }

  return {
    async read(_destination: Destination, period: string, now: number, trial?: Trial): Promise<UsageResult> {
      const settings = deps.settings();
      const via = trial?.via ?? settings.via;
      const account = deps.account();
      if (via === "none" || !account) return { ok: false, failure: "refused" };
      const [year, month] = period.split("-").map(Number) as [number, number];
      const excluded = trial?.excludedSkus ?? settings.excludedSkus;

      if (via === "installation") {
        // GitHub's permission tables give this to an organization's installation only.
        if (account.type !== "Organization") return { ok: false, failure: "not_permitted" };
        const result = await deps.github.organizationBillingUsage(account.login, year, month);
        if (!result.ok) {
          return { ok: false, failure: result.failure === "not_permitted" ? "not_permitted" : result.failure === "gone" ? "refused" : "unreachable" };
        }
        return readingFromItems(result.value, period, now, excluded);
      }

      const token = trial?.token ?? settings.token;
      if (!token) return { ok: false, failure: "refused" };
      const result = await withToken(account, token, year, month);
      return result.ok ? readingFromItems(result.items, period, now, excluded) : result;
    },

    lastTokenReport: () => report,
  };
}

/** Whether what GitHub reported about a token says it can do more than read. Null scopes: GitHub did not say. */
export function isBroadToken(scopes: string | null): boolean {
  if (scopes === null) return false;
  return scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean)
    .some((scope) => !scope.startsWith("read:"));
}
