/** The single cloud settings row, the stored reading of the switch variable, and the destinations (data-model.md). */
import type { Database } from "bun:sqlite";
import {
  isValidVariableName,
  anyOwnContains,
  sameLabelSet,
  type OwnLabelSets,
  MAX_LABELS,
  VALUE_LIMIT,
  type Access,
  type DeclaredArch,
  type DestinationKind,
  type DestinationLabels,
} from "../../shared/cloud";
import { isValidLabelForm } from "../../shared/labels";
import { isValidThresholds, type UsageSourceKind } from "../../shared/spend";
import { randomId } from "../secrets";
import { isForbiddenHost } from "../usage/address";
import { scrubText } from "./events";

export const MAX_PROVIDERS = 8;
export const MAX_GITHUB_HOSTED = 1;
export const MAX_RATE_MICROS = 100_000_000;
const MAX_EXCLUDED_SKUS = 50;
const MAX_URL = 500;

/** A refused input, with the field and why. `destination_limit` is a conflict; the rest are validation errors. */
export class CloudInputError extends Error {
  constructor(
    public readonly code: "invalid_destination" | "invalid_budget" | "invalid_usage_source" | "invalid_variable_name" | "destination_limit",
    public readonly field: string,
    public readonly reason: string,
    message: string
  ) {
    super(message);
  }

  get status(): 409 | 422 {
    return this.code === "destination_limit" ? 409 : 422;
  }
}

export interface Pending {
  /** `own` or a destination id. */
  target: string;
  /** What was written; null for a removal. */
  value: string | null;
  /** The signed-in identity for an operator's request. */
  by: string | null;
  at: number;
  cause: "operator" | "timer" | "budget";
  /** For a destination: the switch-back time chosen with the request; null for none. */
  switchBackAt?: number | null;
  /** For the budget action: the budget, the figure and its basis. */
  budget?: { budget: string; figureMicros: number; budgetMicros: number; basis: string };
}

export interface CloudSettings {
  variableName: string;
  readingAt: number | null;
  readingOk: boolean;
  readingAccess: Access;
  readingError: string | null;
  goodAt: number | null;
  goodPresent: boolean | null;
  goodValue: string | null;
  goodTruncated: boolean;
  goodGithubUpdatedAt: number | null;
  stateKey: string | null;
  stateSince: number | null;
  changedOutside: boolean;
  pending: Pending | null;
  switchBackAt: number | null;
  switchBackSetBy: string | null;
  switchBackSetAt: number | null;
  switchBackOverdueSince: number | null;
  switchBackNextTryAt: number | null;
  budgetTotalMicros: number | null;
  thresholds: number[];
  budgetAction: "warn" | "switch_back";
  comparisonDestinationId: string | null;
  githubUsageVia: "none" | "installation" | "token";
  /** Whether a token is stored. The token itself is read only by `githubTokenSealed`. */
  githubTokenConfigured: boolean;
  githubTokenScopes: string | null;
  githubTokenSavedBy: string | null;
  githubTokenSavedAt: number | null;
  githubExcludedSkus: string[];
  observerCompleteSince: number | null;
  observerBehindSince: number | null;
  observerSweptTo: number | null;
  updatedAt: number;
  updatedBy: string;
}

const COLUMNS = {
  variableName: "variable_name",
  readingAt: "reading_at",
  readingOk: "reading_ok",
  readingAccess: "reading_access",
  readingError: "reading_error",
  goodAt: "good_at",
  goodPresent: "good_present",
  goodValue: "good_value",
  goodTruncated: "good_truncated",
  goodGithubUpdatedAt: "good_github_updated_at",
  stateKey: "state_key",
  stateSince: "state_since",
  changedOutside: "changed_outside",
  pending: "pending",
  switchBackAt: "switch_back_at",
  switchBackSetBy: "switch_back_set_by",
  switchBackSetAt: "switch_back_set_at",
  switchBackOverdueSince: "switch_back_overdue_since",
  switchBackNextTryAt: "switch_back_next_try_at",
  budgetTotalMicros: "budget_total_micros",
  thresholds: "thresholds",
  budgetAction: "budget_action",
  comparisonDestinationId: "comparison_destination_id",
  githubUsageVia: "github_usage_via",
  githubTokenSealed: "github_token_enc",
  githubTokenScopes: "github_token_scopes",
  githubTokenSavedBy: "github_token_saved_by",
  githubTokenSavedAt: "github_token_saved_at",
  githubExcludedSkus: "github_excluded_skus",
  observerCompleteSince: "observer_complete_since",
  observerBehindSince: "observer_behind_since",
  observerSweptTo: "observer_swept_to",
  updatedAt: "updated_at",
  updatedBy: "updated_by",
} as const;

type Json = "pending" | "thresholds" | "githubExcludedSkus";
export type CloudPatch = Partial<
  Omit<CloudSettings, "githubTokenConfigured"> & {
    /** The token as sealed by the secret box; null removes it. */
    githubTokenSealed: string | null;
  }
>;

const JSON_COLUMNS: ReadonlySet<string> = new Set<Json>(["pending", "thresholds", "githubExcludedSkus"]);

export function getCloudSettings(db: Database): CloudSettings {
  const row = db.query<Record<string, any>, []>("SELECT * FROM cloud_settings WHERE id = 1").get()!;
  const bool = (value: number | null) => (value === null ? null : value === 1);
  return {
    variableName: row.variable_name,
    readingAt: row.reading_at,
    readingOk: row.reading_ok === 1,
    readingAccess: row.reading_access,
    readingError: row.reading_error,
    goodAt: row.good_at,
    goodPresent: bool(row.good_present),
    goodValue: row.good_value,
    goodTruncated: row.good_truncated === 1,
    goodGithubUpdatedAt: row.good_github_updated_at,
    stateKey: row.state_key,
    stateSince: row.state_since,
    changedOutside: row.changed_outside === 1,
    pending: row.pending ? JSON.parse(row.pending) : null,
    switchBackAt: row.switch_back_at,
    switchBackSetBy: row.switch_back_set_by,
    switchBackSetAt: row.switch_back_set_at,
    switchBackOverdueSince: row.switch_back_overdue_since,
    switchBackNextTryAt: row.switch_back_next_try_at,
    budgetTotalMicros: row.budget_total_micros,
    thresholds: JSON.parse(row.thresholds),
    budgetAction: row.budget_action,
    comparisonDestinationId: row.comparison_destination_id,
    githubUsageVia: row.github_usage_via,
    githubTokenConfigured: row.github_token_enc !== null,
    githubTokenScopes: row.github_token_scopes,
    githubTokenSavedBy: row.github_token_saved_by,
    githubTokenSavedAt: row.github_token_saved_at,
    githubExcludedSkus: JSON.parse(row.github_excluded_skus),
    observerCompleteSince: row.observer_complete_since,
    observerBehindSince: row.observer_behind_since,
    observerSweptTo: row.observer_swept_to,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

/** Writes the named columns as given. Validation belongs to the callers below. */
export function writeCloud(db: Database, patch: CloudPatch): void {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (!entries.length) return;
  const assignments = entries.map(([name]) => `${COLUMNS[name as keyof typeof COLUMNS]} = ?`).join(", ");
  const values = entries.map(([name, value]) => {
    if (JSON_COLUMNS.has(name)) return value === null ? null : JSON.stringify(value);
    return typeof value === "boolean" ? (value ? 1 : 0) : (value as string | number | null);
  });
  db.run(`UPDATE cloud_settings SET ${assignments} WHERE id = 1`, values);
}

/** The supplied GitHub token as sealed. Opened only to make a billing request. */
export const githubTokenSealed = (db: Database): string | null =>
  db.query<{ github_token_enc: string | null }, []>("SELECT github_token_enc FROM cloud_settings WHERE id = 1").get()!.github_token_enc;

/** A value as kept: anything shaped like a credential masked, and cut at the limit. */
export function storedValue(value: string): { value: string; truncated: boolean } {
  const scrubbed = scrubText(value);
  return scrubbed.length > VALUE_LIMIT ? { value: scrubbed.slice(0, VALUE_LIMIT), truncated: true } : { value: scrubbed, truncated: false };
}

/** An attempt to read the variable that did not succeed. The last good reading stands. */
export function storeFailedReading(db: Database, at: number, error: string): void {
  writeCloud(db, { readingAt: at, readingOk: false, readingError: error });
}

/** `at` is the reading's own time; `attemptAt` the clock when GitHub was asked (the same unless given). */
export function storeGoodReading(db: Database, at: number, variable: { value: string; updatedAt: number | null } | null, attemptAt = at): void {
  const kept = variable ? storedValue(variable.value) : null;
  writeCloud(db, {
    readingAt: attemptAt,
    readingOk: true,
    readingError: null,
    goodAt: at,
    goodPresent: variable !== null,
    goodValue: kept?.value ?? null,
    goodTruncated: kept?.truncated ?? false,
    goodGithubUpdatedAt: variable?.updatedAt ?? null,
  });
}

/** Everything read about the variable of a repository that is no longer the connected one. */
export function clearReadings(db: Database): void {
  writeCloud(db, {
    readingAt: null,
    readingOk: false,
    readingAccess: "unknown",
    readingError: null,
    goodAt: null,
    goodPresent: null,
    goodValue: null,
    goodTruncated: false,
    goodGithubUpdatedAt: null,
    stateKey: null,
    stateSince: null,
    changedOutside: false,
    pending: null,
    switchBackAt: null,
    switchBackSetBy: null,
    switchBackSetAt: null,
    switchBackOverdueSince: null,
    switchBackNextTryAt: null,
    observerCompleteSince: null,
    observerBehindSince: null,
    observerSweptTo: null,
  });
}

export function setVariableName(db: Database, name: unknown, by: string, now: number): string {
  if (!isValidVariableName(name)) {
    throw new CloudInputError(
      "invalid_variable_name",
      "name",
      "form",
      "A variable name is letters, digits and underscores, at most 100, not starting with a digit or with GITHUB_."
    );
  }
  writeCloud(db, { variableName: name, updatedAt: now, updatedBy: by });
  return name;
}

const isMicros = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export interface BudgetChange {
  totalMicros?: unknown;
  thresholds?: unknown;
  action?: unknown;
  comparisonDestinationId?: unknown;
}

/** Validates and writes the budget fields that were sent. Returns what changed, before and after. */
export function setBudget(db: Database, change: BudgetChange, by: string, now: number) {
  const before = getCloudSettings(db);
  const patch: CloudPatch = {};
  const refuse = (field: string, reason: string, message: string) => new CloudInputError("invalid_budget", field, reason, message);
  if (change.totalMicros !== undefined) {
    if (change.totalMicros !== null && !isMicros(change.totalMicros)) {
      throw refuse("totalMicros", "not_an_amount", "The budget is a whole number of micro-dollars, zero or more, or null for none.");
    }
    patch.budgetTotalMicros = change.totalMicros as number | null;
  }
  if (change.thresholds !== undefined) {
    if (!isValidThresholds(change.thresholds)) {
      throw refuse("thresholds", "form", "Thresholds are 1 to 5 different whole percentages from 1 to 100, in ascending order.");
    }
    patch.thresholds = change.thresholds;
  }
  if (change.action !== undefined) {
    if (change.action !== "warn" && change.action !== "switch_back") throw refuse("action", "unknown", "The action is warn or switch_back.");
    patch.budgetAction = change.action;
  }
  if (change.comparisonDestinationId !== undefined) {
    const id = change.comparisonDestinationId;
    if (id !== null && (typeof id !== "string" || !getDestination(db, id) || getDestination(db, id)!.removedAt !== null)) {
      throw refuse("comparisonDestinationId", "unknown_destination", "The comparison must be a destination that has not been removed.");
    }
    patch.comparisonDestinationId = id as string | null;
  }
  writeCloud(db, { ...patch, updatedAt: now, updatedBy: by });
  const after = getCloudSettings(db);
  const pick = (settings: CloudSettings) => ({
    totalMicros: settings.budgetTotalMicros,
    thresholds: settings.thresholds,
    action: settings.budgetAction,
    comparisonDestinationId: settings.comparisonDestinationId,
  });
  return { before: pick(before), after: pick(after) };
}

export function validateExcludedSkus(value: unknown): string[] {
  const ok =
    Array.isArray(value) &&
    value.length <= MAX_EXCLUDED_SKUS &&
    value.every((sku) => typeof sku === "string" && sku.trim() !== "" && sku.length <= 100) &&
    new Set(value.map((sku: string) => sku.toLowerCase())).size === value.length;
  if (!ok) {
    throw new CloudInputError("invalid_usage_source", "excludedSkus", "form", "Excluded categories are up to 50 different names.");
  }
  return value as string[];
}

// ── Destinations ─────────────────────────────────────────────────────────────

export interface Destination extends DestinationLabels {
  name: string;
  kind: DestinationKind;
  rateMicrosPerMinute: number | null;
  budgetMicros: number | null;
  included: { kind: "none" | "minutes" | "amount"; value: number | null };
  usageSource: UsageSourceKind;
  usageUrl: string | null;
  /** Whether a credential is stored. The credential itself is read only by `usageCredentialSealed`. */
  credentialConfigured: boolean;
  credentialSavedBy: string | null;
  credentialSavedAt: number | null;
  createdAt: number;
  createdBy: string;
  updatedAt: number;
  updatedBy: string;
  removedAt: number | null;
}

function destinationOf(row: Record<string, any>): Destination {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    labels: JSON.parse(row.labels),
    declaredArch: row.declared_arch,
    rateMicrosPerMinute: row.rate_micros_per_minute,
    budgetMicros: row.budget_micros,
    included: { kind: row.included_kind, value: row.included_value },
    usageSource: row.usage_source,
    usageUrl: row.usage_url,
    credentialConfigured: row.usage_credential_enc !== null,
    credentialSavedBy: row.usage_credential_saved_by,
    credentialSavedAt: row.usage_credential_saved_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    removedAt: row.removed_at,
  };
}

/** Live destinations in the order they were defined; removed ones too when asked. */
export function listDestinations(db: Database, options: { includeRemoved?: boolean } = {}): Destination[] {
  return db
    .query<Record<string, any>, []>(
      `SELECT * FROM cloud_destinations ${options.includeRemoved ? "" : "WHERE removed_at IS NULL"} ORDER BY created_at, rowid`
    )
    .all()
    .map(destinationOf);
}

/** Also a removed one: it stays readable in the change record and in past figures. */
export function getDestination(db: Database, id: string): Destination | null {
  const row = db.query<Record<string, any>, [string]>("SELECT * FROM cloud_destinations WHERE id = ?").get(id);
  return row ? destinationOf(row) : null;
}

export const usageCredentialSealed = (db: Database, id: string): string | null =>
  db.query<{ usage_credential_enc: string | null }, [string]>("SELECT usage_credential_enc FROM cloud_destinations WHERE id = ?").get(id)
    ?.usage_credential_enc ?? null;

export function setUsageCredential(db: Database, id: string, sealed: string | null, by: string, now: number): void {
  db.run(
    "UPDATE cloud_destinations SET usage_credential_enc = ?, usage_credential_saved_by = ?, usage_credential_saved_at = ? WHERE id = ?",
    [sealed, sealed === null ? null : by, sealed === null ? null : now, id]
  );
}

type Fields = Pick<
  Destination,
  "name" | "kind" | "labels" | "declaredArch" | "rateMicrosPerMinute" | "budgetMicros" | "included" | "usageSource" | "usageUrl"
>;

const invalid = (field: string, reason: string, message: string) => new CloudInputError("invalid_destination", field, reason, message);

/** An `https://` address with no credentials in it, at most 500 characters, that is not this machine or its own link. */
export function isValidUsageUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.hostname !== "" && !isForbiddenHost(url.hostname);
  } catch {
    return false;
  }
}

function validate(db: Database, input: Record<string, unknown>, ownSets: OwnLabelSets, existing: Destination | null): Fields {
  const given = <K extends keyof Fields>(name: K, fallback: Fields[K] | undefined): unknown => (input[name] !== undefined ? input[name] : fallback);
  const others = listDestinations(db).filter((destination) => destination.id !== existing?.id);

  const rawName = given("name", existing?.name);
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (name.length < 1 || name.length > 40) throw invalid("name", "length", "A name is 1 to 40 characters.");
  if (others.some((other) => other.name.toLowerCase() === name.toLowerCase())) {
    throw invalid("name", "not_unique", "Another destination already has that name.");
  }

  const kind = given("kind", existing?.kind);
  if (kind !== "github_hosted" && kind !== "provider") throw invalid("kind", "unknown", "The kind is github_hosted or provider.");
  if (existing && existing.kind !== kind) throw invalid("kind", "immutable", "A destination's kind cannot be changed. Remove it and define another.");
  if (!existing) {
    const same = others.filter((other) => other.kind === kind).length;
    if (kind === "github_hosted" && same >= MAX_GITHUB_HOSTED) {
      throw new CloudInputError("destination_limit", "kind", "one_github_hosted", "There can be one GitHub-hosted destination: its spend comes from one source.");
    }
    if (kind === "provider" && same >= MAX_PROVIDERS) {
      throw new CloudInputError("destination_limit", "kind", "eight_providers", "There can be at most eight provider destinations.");
    }
  }

  const labels = given("labels", existing?.labels);
  if (!Array.isArray(labels) || labels.length < 1 || labels.length > MAX_LABELS) {
    throw invalid("labels", "count", "A destination has 1 to 10 labels.");
  }
  if (!labels.every(isValidLabelForm)) {
    throw invalid("labels", "form", "Each label is 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit.");
  }
  if (new Set(labels.map((label) => label.toLowerCase())).size !== labels.length) {
    throw invalid("labels", "duplicate", "A label is listed twice.");
  }
  // Contained in an own set, a job for this destination could be taken by an own runner.
  // Labels that were accepted before a host came to carry them stay editable; the view warns about them (FR-038).
  const unchanged = existing !== null && sameLabelSet(labels, existing.labels);
  if (!unchanged && anyOwnContains(ownSets, labels)) {
    throw invalid(
      "labels",
      "not_distinct",
      "A runner of your own carries every one of those labels, so it could take the job. A destination must ask for at least one label none of your hosts has."
    );
  }
  if (others.some((other) => sameLabelSet(labels, other.labels))) {
    throw invalid("labels", "not_distinct", "Another destination already has exactly those labels.");
  }

  const declaredArch = given("declaredArch", existing?.declaredArch);
  if (declaredArch !== "arm64" && declaredArch !== "x64" && declaredArch !== "unstated") {
    throw invalid("declaredArch", "unknown", "The declared architecture is arm64, x64 or unstated.");
  }

  const rate = given("rateMicrosPerMinute", existing?.rateMicrosPerMinute) ?? null;
  if (rate !== null && (!isMicros(rate) || rate > MAX_RATE_MICROS)) {
    throw invalid("rateMicrosPerMinute", "range", "The rate is a whole number of micro-dollars a minute, from 0 to 100,000,000.");
  }
  const budget = given("budgetMicros", existing?.budgetMicros) ?? null;
  if (budget !== null && !isMicros(budget)) throw invalid("budgetMicros", "not_an_amount", "The budget is a whole number of micro-dollars, zero or more.");

  const includedInput = (given("included", existing?.included) ?? { kind: "none", value: null }) as { kind?: unknown; value?: unknown };
  if (typeof includedInput !== "object" || !["none", "minutes", "amount"].includes(includedInput.kind as string)) {
    throw invalid("included", "unknown", "The included allowance is none, minutes or amount.");
  }
  const included: Fields["included"] =
    includedInput.kind === "none" ? { kind: "none", value: null } : { kind: includedInput.kind as "minutes" | "amount", value: includedInput.value as number };
  if (included.kind !== "none" && !isMicros(included.value)) {
    throw invalid("included", "value", "The included allowance needs a whole number, zero or more: minutes, or micro-dollars.");
  }

  const usageSource = given("usageSource", existing?.usageSource) ?? (kind === "github_hosted" ? "github_billing" : "none");
  const sourceError = (field: string, reason: string, message: string) => new CloudInputError("invalid_usage_source", field, reason, message);
  if (!["github_billing", "none", "manual", "http_json"].includes(usageSource as string)) {
    throw sourceError("usageSource", "unknown", "The usage source is none, manual or http_json; github_billing for the GitHub-hosted destination.");
  }
  if ((usageSource === "github_billing") !== (kind === "github_hosted")) {
    throw sourceError(
      "usageSource",
      "kind_mismatch",
      "GitHub's billing is the source of the GitHub-hosted destination and of no other. A provider uses none, manual or http_json."
    );
  }
  let usageUrl: string | null = null;
  if (usageSource === "http_json") {
    const url = given("usageUrl", existing?.usageUrl);
    if (!isValidUsageUrl(url)) {
      throw sourceError("usageUrl", "form", "The usage address must be an https:// address of at most 500 characters with no credentials in it, and not this server itself (localhost, a loopback or a link-local address).");
    }
    usageUrl = url;
  }

  return {
    name,
    kind,
    labels: labels as string[],
    declaredArch,
    rateMicrosPerMinute: rate as number | null,
    budgetMicros: budget as number | null,
    included,
    usageSource: usageSource as UsageSourceKind,
    usageUrl,
  };
}

export function createDestination(db: Database, input: Record<string, unknown>, ownSets: OwnLabelSets, by: string, now: number): Destination {
  const fields = validate(db, input, ownSets, null);
  const id = randomId("dst");
  db.run(
    `INSERT INTO cloud_destinations (id, name, kind, labels, declared_arch, rate_micros_per_minute, budget_micros, included_kind, included_value,
       usage_source, usage_url, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      fields.name,
      fields.kind,
      JSON.stringify(fields.labels),
      fields.declaredArch,
      fields.rateMicrosPerMinute,
      fields.budgetMicros,
      fields.included.kind,
      fields.included.value,
      fields.usageSource,
      fields.usageUrl,
      now,
      by,
      now,
      by,
    ]
  );
  return getDestination(db, id)!;
}

/**
 * Fields left out keep their value. A credential is kept only for the address it was tried against:
 * changing the address or the source removes it.
 */
export function updateDestination(
  db: Database,
  id: string,
  input: Record<string, unknown>,
  ownSets: OwnLabelSets,
  by: string,
  now: number
): { before: Destination; after: Destination; credentialDropped: boolean } {
  const before = getDestination(db, id);
  if (!before || before.removedAt !== null) throw new Error(`No live destination ${id}`);
  const fields = validate(db, input, ownSets, before);
  const credentialDropped = before.credentialConfigured && (fields.usageSource !== "http_json" || fields.usageUrl !== before.usageUrl);
  db.run(
    `UPDATE cloud_destinations SET name = ?, labels = ?, declared_arch = ?, rate_micros_per_minute = ?, budget_micros = ?, included_kind = ?,
       included_value = ?, usage_source = ?, usage_url = ?, updated_at = ?, updated_by = ? WHERE id = ?`,
    [
      fields.name,
      JSON.stringify(fields.labels),
      fields.declaredArch,
      fields.rateMicrosPerMinute,
      fields.budgetMicros,
      fields.included.kind,
      fields.included.value,
      fields.usageSource,
      fields.usageUrl,
      now,
      by,
      id,
    ]
  );
  if (credentialDropped) setUsageCredential(db, id, null, by, now);
  return { before, after: getDestination(db, id)!, credentialDropped };
}

/** Soft: the row stays for the change record and past figures. Its credential does not. */
export function removeDestination(db: Database, id: string, by: string, now: number): void {
  db.run("UPDATE cloud_destinations SET removed_at = ?, updated_at = ?, updated_by = ?, usage_credential_enc = NULL WHERE id = ? AND removed_at IS NULL", [
    now,
    now,
    by,
    id,
  ]);
  db.run("UPDATE cloud_settings SET comparison_destination_id = NULL WHERE comparison_destination_id = ?", [id]);
}
