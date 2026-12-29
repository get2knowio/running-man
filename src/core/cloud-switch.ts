/**
 * The switch variable: reading it, and changing it on request (contracts/switch-variable.md).
 *
 * The state shown is always derived from a GET. A write is followed by a GET, and
 * only that GET moves the state. Nothing here writes on a tick, a restart or a setting change.
 */
import {
  confirmationsFor,
  containsLabels,
  deriveState,
  parseVariableValue,
  stateKey,
  stateOfValue,
  SWITCH_BACK_MAX_MS,
  SWITCH_BACK_MIN_MS,
  VALUE_SHOWN,
  type Access,
  type Confirmation,
  type DerivedState,
  type SwitchState,
} from "../../shared/cloud";
import { isKnown, labelsOf } from "../../shared/offerings";
import { periodOf } from "../../shared/spend";
import { appendCloudEvent, changedAfter, type CloudEventCause } from "../db/cloud-events";
import {
  getCloudSettings,
  getDestination,
  listDestinations,
  storedValue,
  storeFailedReading,
  storeGoodReading,
  writeCloud,
  type CloudSettings,
  type Destination,
  type Pending,
} from "../db/cloud";
import { listActiveHosts } from "../db/hosts";
import { listOfferings } from "../db/offerings";
import { getSettings } from "../db/settings";
import { listMarks, setMark } from "../db/usage";
import type { GitHubFailure, VariableValue } from "../github/client";
import { AppError, type Core } from "./context";
import type { RequestPriority } from "./request-budget";

/** One own label set: what the runners of one offering of one host carry — the five labels, then the host's extra labels. */
export interface OwnLabelSet {
  hostId: string;
  hostName: string;
  offering: string;
  labels: string[];
}

/**
 * "Own runners" (FR-037): one label set for every offering this release can run that a host
 * not revoked still reports. A withdrawn or unknown offering, and a revoked host, give none.
 */
export function ownLabelSetsOf(core: Pick<Core, "db">): OwnLabelSet[] {
  return listActiveHosts(core.db).flatMap((host) =>
    listOfferings(core.db, host.id)
      .filter((offering) => offering.withdrawnAt === null && isKnown(offering.offering))
      .map((offering) => ({
        hostId: host.id,
        hostName: host.name,
        offering: offering.offering,
        labels: labelsOf(offering.offering, host.deploymentLabel, host.extraLabels),
      }))
  );
}

/** The sets alone, for the pure functions of `shared/cloud.ts`. */
export const ownSetsOf = (core: Pick<Core, "db">): string[][] => ownLabelSetsOf(core).map((set) => set.labels);

/** The hosts some of whose runners carry every one of these labels. */
export function hostsReached(core: Pick<Core, "db">, labels: readonly string[]): Array<{ hostId: string; name: string }> {
  const reached = new Map<string, string>();
  for (const set of ownLabelSetsOf(core)) {
    if (labels.length > 0 && containsLabels(set.labels, labels)) reached.set(set.hostId, set.hostName);
  }
  return [...reached].map(([hostId, name]) => ({ hostId, name }));
}

/** The connected repository, while the App is installed. */
export const connectedRepo = (core: Core) => (core.credentials.status().installed ? getSettings(core.db).repo : null);

export function stateFrom(settings: CloudSettings, core: Core, now = core.clock.now()): DerivedState {
  // What the access monitor already knows is not waited for: a repository its App cannot see has no reading that stands,
  // whether or not the variable has been asked for since (after a restart it is the pool that asks about the repository first).
  const gone = core.access.refusal() === "repo_unavailable";
  return deriveState({ ...settings, ...(gone ? { readingOk: false, readingError: "repository_gone" } : {}), now }, ownSetsOf(core), listDestinations(core.db));
}

export const currentState = (core: Core): DerivedState => stateFrom(getCloudSettings(core.db), core);

/** The state of the last good reading, whatever its age. */
export function lastKnownState(core: Core, settings = getCloudSettings(core.db)): SwitchState | null {
  if (settings.goodAt === null) return null;
  return stateOfValue(settings.goodPresent === true, settings.goodValue, settings.goodTruncated, ownSetsOf(core), listDestinations(core.db));
}

/** The labels a value hands to workflows; null when it is absent, empty or not a usable list. */
export function heldLabels(value: string | null): string[] | null {
  if (value === null || value.trim() === "") return null;
  const parsed = parseVariableValue(value);
  return parsed.kind === "labels" ? parsed.labels : null;
}

/** One at a time: a reading never lands in the middle of a request, a write and its read-back. */
export function serial<T>(core: Core, run: () => Promise<T>): Promise<T> {
  const next = core.cloud.queue.then(run, run);
  core.cloud.queue = next.catch(() => {});
  return next;
}

const READ_ERROR: Record<GitHubFailure, string> = {
  not_permitted: "permission",
  rate_limited: "rate_limited",
  gone: "repository_gone",
  unreachable: "github_unreachable",
};

/** The installation's level for variables, as its token says. An unanswered question leaves the stored level. */
export async function refreshAccess(core: Core, refresh = false): Promise<Access> {
  const before = getCloudSettings(core.db).readingAccess;
  const result = await core.github.variableAccess({ refresh });
  if (!result.ok || result.value === before) return before;
  writeCloud(core.db, { readingAccess: result.value });
  // An App of an earlier release simply has no such permission: that is not a change worth a record.
  if (before !== "unknown" || result.value !== "none") {
    appendCloudEvent(core.db, { at: core.clock.now(), type: "access_changed", cause: "system", detail: { from: before, to: result.value } });
  }
  core.log.info("cloud_access_changed", { from: before, to: result.value });
  core.bus.publish();
  return result.value;
}

export type ReadOutcome = { ok: true; variable: VariableValue | null } | { ok: false; reason: string };

/** Reads the variable now. At level `none` no request is made at all. */
export function readVariable(core: Core, options: { refresh?: boolean; priority?: RequestPriority } = {}): Promise<ReadOutcome> {
  return serial(core, () => readNow(core, options));
}

/**
 * `readBack`: this is the reading that follows a write, whose caller says what became of the request.
 * Any other good reading that does not show a request still pending ends it: the request was not confirmed,
 * and nothing GitHub holds later is put down to it.
 */
async function readNow(core: Core, options: { refresh?: boolean; priority?: RequestPriority; readBack?: boolean } = {}): Promise<ReadOutcome> {
  const outcome = await readOnce(core, options);
  const pending = outcome.ok && !options.readBack ? getCloudSettings(core.db).pending : null;
  if (pending) {
    writeCloud(core.db, { pending: null });
    appendCloudEvent(core.db, {
      at: core.clock.now(),
      type: "switch_unconfirmed",
      cause: pending.cause,
      by: pending.by,
      detail: { target: pending.target, reason: "later_reading_differs", requestedAt: pending.at },
    });
    core.bus.publish();
  }
  return outcome;
}

async function readOnce(core: Core, options: { refresh?: boolean; priority?: RequestPriority } = {}): Promise<ReadOutcome> {
  const repo = connectedRepo(core);
  if (!repo) return { ok: false, reason: "no_repository" };
  const access = await refreshAccess(core, options.refresh);
  if (access !== "read" && access !== "write") return { ok: false, reason: "permission" };
  // Each reading has a time of its own, later than the one before: "changed since the reading at T" is then exact.
  const asked = core.clock.now();
  const at = Math.max(asked, (getCloudSettings(core.db).goodAt ?? -1) + 1);
  if (!core.requests.charge(options.priority ?? "variable")) {
    storeFailedReading(core.db, asked, "rate_limited");
    return { ok: false, reason: "rate_limited" };
  }
  const result = await core.github.getVariable(repo.fullName, getCloudSettings(core.db).variableName);
  if (!result.ok) {
    const before = getCloudSettings(core.db);
    storeFailedReading(core.db, asked, READ_ERROR[result.failure]);
    if (before.readingOk) {
      core.log.warn("cloud_read_failed", { failure: result.failure });
      core.bus.publish();
    }
    return { ok: false, reason: READ_ERROR[result.failure] };
  }
  // GitHub answers "not found" alike for a variable that is not set and for a repository its App cannot see.
  // Only the first is a reading: where the repository itself was just said to be out of reach, nothing was read.
  if (result.value === null && (await repositoryOutOfReach(core))) {
    const before = getCloudSettings(core.db);
    storeFailedReading(core.db, asked, READ_ERROR.gone);
    if (before.readingOk) {
      core.log.warn("cloud_read_failed", { failure: "gone" });
      core.bus.publish();
    }
    return { ok: false, reason: READ_ERROR.gone };
  }
  recordGood(core, result.value, at, asked);
  return { ok: true, variable: result.value };
}

/** Whether GitHub says its App cannot see the primary repository. Asked once when there is no answer yet; not knowing is no. */
async function repositoryOutOfReach(core: Core): Promise<boolean> {
  if (core.access.current().accessOk === null) await core.access.refreshIfStale();
  return core.access.refusal() === "repo_unavailable";
}

const describe = (state: SwitchState | null) => (state === null ? "not_read" : stateKey(state));

/**
 * A good reading: stored, compared with the one before, and anything it shows is recorded.
 * This is the only place the state moves.
 */
export function recordGood(core: Core, variable: VariableValue | null, at: number, asked = at): void {
  const before = getCloudSettings(core.db);
  // A late answer to an earlier question says nothing about now.
  if (before.goodAt !== null && at < before.goodAt) return;
  const own = ownSetsOf(core);
  const destinations = listDestinations(core.db);
  const previous = lastKnownState(core, before);
  const kept = variable ? storedValue(variable.value) : null;
  const next = stateOfValue(variable !== null, kept?.value ?? null, kept?.truncated ?? false, own, destinations);
  const changed = before.goodAt === null || before.goodPresent !== (variable !== null) || before.goodValue !== (kept?.value ?? null);
  const since = variable ? (variable.updatedAt ?? at) : at;
  const held = heldLabels(variable?.value ?? null);
  // What a later reader needs to tell what the variable held at a moment in the past.
  const trail = {
    from: describe(previous),
    to: describe(next),
    held,
    heldBefore: before.goodAt === null ? undefined : heldLabels(before.goodPresent ? before.goodValue : null),
    heldBeforeSince: before.stateSince ?? undefined,
    effectiveAt: since,
  };
  const shown = (value: string | null | undefined) => (value == null ? null : value.slice(0, VALUE_SHOWN));

  storeGoodReading(core.db, at, variable, asked);
  const pending = before.pending;
  const explains = pending !== null && (pending.value ?? null) === (variable?.value ?? null);
  const patch: Parameters<typeof writeCloud>[1] = {};

  if (explains) {
    // The request made here is what GitHub now holds.
    patch.pending = null;
    patch.stateKey = stateKey(next);
    if (changed) patch.stateSince = since;
    patch.changedOutside = false;
    // What a value nobody here recognised said is kept in the record of the change that replaced it.
    const replaced = before.stateKey === "unrecognised" && before.goodPresent ? { previousValue: shown(before.goodValue) } : {};
    const base = { target: pending.target, ...trail, ...replaced, requestedAt: pending.at };
    if (next.kind === "own") {
      Object.assign(patch, { switchBackAt: null, switchBackSetBy: null, switchBackSetAt: null, switchBackOverdueSince: null, switchBackNextTryAt: null });
      core.cloud.switchBackRetryMs = 0;
    } else if (pending.cause === "operator") {
      const switchBackAt = pending.switchBackAt ?? null;
      Object.assign(patch, {
        switchBackAt,
        switchBackSetBy: switchBackAt === null ? null : pending.by,
        switchBackSetAt: switchBackAt === null ? null : at,
        switchBackOverdueSince: null,
        switchBackNextTryAt: null,
      });
    }
    if (pending.cause === "timer") {
      appendCloudEvent(core.db, { at, type: "auto_switch_back", cause: "timer", detail: { ...base, outcome: "done", dueAt: before.switchBackAt } });
    } else if (pending.cause === "budget") {
      appendCloudEvent(core.db, { at, type: "budget_switch_back", cause: "budget", detail: { ...base, outcome: "done", ...pending.budget } });
    } else {
      appendCloudEvent(core.db, {
        at,
        type: "switch_confirmed",
        cause: "operator",
        by: pending.by,
        detail: { ...base, switchBackAt: next.kind === "own" ? null : (pending.switchBackAt ?? null), switchBackCleared: next.kind === "own" && before.switchBackAt !== null },
      });
    }
  } else if (changed) {
    patch.stateKey = stateKey(next);
    patch.stateSince = since;
    if (before.goodAt === null) {
      // The first reading. A value already there was not put there by anything recorded here.
      patch.changedOutside = next.kind !== "own";
      if (next.kind !== "own") {
        appendCloudEvent(core.db, { at, type: "external_change", cause: "outside", detail: { ...trail, first: true, value: shown(kept?.value) } });
      }
    } else {
      patch.changedOutside = true;
      appendCloudEvent(core.db, {
        at,
        type: "external_change",
        cause: "outside",
        detail: { ...trail, previousValue: shown(before.goodPresent ? before.goodValue : null), value: shown(kept?.value) },
      });
      if (next.kind === "own" && before.switchBackAt !== null) {
        Object.assign(patch, { switchBackAt: null, switchBackSetBy: null, switchBackSetAt: null, switchBackOverdueSince: null, switchBackNextTryAt: null });
        core.cloud.switchBackRetryMs = 0;
        appendCloudEvent(core.db, { at, type: "switch_back_time_cleared", cause: "outside", detail: { reason: "changed_to_own_runners_outside", was: before.switchBackAt } });
      }
    }
  } else if (before.stateKey !== stateKey(next)) {
    // The same value means something else since a destination or the own-runner labels changed.
    patch.stateKey = stateKey(next);
  }
  writeCloud(core.db, patch);
  if (changed || explains || !before.readingOk) {
    // The value itself is never logged: its length and what it derives to.
    core.log.info("cloud_reading", { state: describe(next), length: variable?.value.length ?? 0, changed });
    core.bus.publish();
  }
}

/** After the own-runner labels or a destination changed: what the stored value means now. No request, no record. */
export function rederive(core: Core): void {
  const settings = getCloudSettings(core.db);
  const state = lastKnownState(core, settings);
  if (state && settings.stateKey !== stateKey(state)) {
    writeCloud(core.db, { stateKey: stateKey(state) });
    core.bus.publish();
  }
}

// ── Changing it ──────────────────────────────────────────────────────────────

export type SwitchBackChoice = { afterMinutes: number } | { at: number } | null;

/** The moment chosen, or an error: from 5 minutes to 30 days from now. */
export function switchBackTime(choice: unknown, now: number): number | null {
  if (choice === null) return null;
  const refuse = () => new AppError(400, "invalid_switch_back", "The switch-back time must be from 5 minutes to 30 days from now, or null for none.");
  if (typeof choice !== "object" || choice === undefined) throw refuse();
  const { afterMinutes, at } = choice as { afterMinutes?: unknown; at?: unknown };
  const when = typeof afterMinutes === "number" && Number.isFinite(afterMinutes) ? now + Math.round(afterMinutes * 60_000) : typeof at === "number" && Number.isFinite(at) ? at : null;
  if (when === null || when - now < SWITCH_BACK_MIN_MS || when - now > SWITCH_BACK_MAX_MS) throw refuse();
  return when;
}

/** Budgets whose action fired this period and that the operator has not overridden since. */
export function actedBudgets(core: Core): string[] {
  const marks = listMarks(core.db, periodOf(core.clock.now()));
  const overridden = new Set(marks.filter((mark) => mark.mark === "override").map((mark) => mark.budget));
  return marks.filter((mark) => mark.mark === "action" && !overridden.has(mark.budget)).map((mark) => mark.budget);
}

export interface SwitchRequest {
  target: unknown;
  shownReadingAt: unknown;
  switchBack?: unknown;
  confirm?: unknown;
  by: string;
  /** Every architecture the own hosts measured for what they offer; never read from a label. */
  ownMeasuredArchs: readonly (string | null)[];
}

const permissionMissing = (access: Access) =>
  new AppError(
    409,
    "cloud_permission_missing",
    'The GitHub App installation in use may not write Actions variables. Approve "Variables: Read and write" for it in GitHub, then refresh.',
    { access }
  );

async function write(core: Core, repoFullName: string, name: string, value: string | null) {
  if (!core.requests.charge("operator")) return { ok: false as const, failure: "rate_limited" as const };
  return value === null ? core.github.deleteVariable(repoFullName, name) : core.github.setVariable(repoFullName, name, value);
}

/**
 * Choose a destination or own runners (contracts/operator-api.md `PUT /api/cloud/switch`).
 * GET and compare, record the request, write, GET again. Throws the contract's errors in its order.
 */
export function requestSwitch(core: Core, request: SwitchRequest): Promise<void> {
  return serial(core, async () => {
    const repo = connectedRepo(core);
    const access = repo ? await refreshAccess(core) : "unknown";
    if (!repo || access !== "write") throw permissionMissing(access);

    const destination = typeof request.target === "string" && request.target !== "own" ? getDestination(core.db, request.target) : null;
    if (request.target !== "own" && (!destination || destination.removedAt !== null)) {
      throw new AppError(404, "unknown_destination", "There is no such destination.");
    }
    const now = core.clock.now();
    let switchBackAt: number | null = null;
    if (destination) {
      if (request.switchBack === undefined) {
        throw new AppError(400, "invalid_switch_back", "Choose a switch-back time, or null for no automatic switch-back.");
      }
      switchBackAt = switchBackTime(request.switchBack, now);
    }

    // What GitHub holds now, against what the operator was looking at.
    const readBefore = getCloudSettings(core.db).goodAt;
    const read = await readNow(core, { priority: "operator" });
    if (!read.ok) throw new AppError(502, "github_unavailable", "GitHub could not be asked what the variable holds, so nothing was changed.");
    const shown = typeof request.shownReadingAt === "number" && Number.isFinite(request.shownReadingAt) ? request.shownReadingAt : null;
    // A time later than any reading there was could not have been shown: it would pass every comparison.
    if (shown === null || readBefore === null || shown > readBefore || changedAfter(core.db, shown)) {
      appendCloudEvent(core.db, { at: now, type: "switch_refused", cause: "operator", by: request.by, detail: { target: request.target, reason: "state_changed" } });
      core.bus.publish();
      throw new AppError(409, "state_changed", "This changed while you were looking. Nothing was written; check the state shown now and choose again.");
    }

    const settings = getCloudSettings(core.db);
    const state = lastKnownState(core, settings)!;
    const destinations = listDestinations(core.db);
    const needed = confirmationsFor({
      current: state,
      currentValue: settings.goodPresent ? settings.goodValue : null,
      target: destination ?? "own",
      destinations,
      ownMeasuredArchs: request.ownMeasuredArchs,
      actedBudgets: actedBudgets(core),
    });
    const confirmed = new Set(Array.isArray(request.confirm) ? request.confirm.filter((code) => typeof code === "string") : []);
    const missing = needed.filter((confirmation) => !confirmed.has(confirmation.code));
    if (missing.length) {
      throw new AppError(409, "confirmation_required", "This change needs your confirmation.", {
        needed: missing.map((confirmation) => confirmation.code),
        details: needed,
      });
    }

    const value = destination ? JSON.stringify(destination.labels) : null;
    // Already what GitHub holds: nothing to write, and nothing to record.
    if ((value ?? null) === (read.variable?.value ?? null)) return;

    recordOverride(core, needed, request.by, now);
    const target = destination ? destination.id : "own";
    appendCloudEvent(core.db, {
      at: now,
      type: "switch_requested",
      cause: "operator",
      by: request.by,
      detail: { target, from: describe(state), labels: destination?.labels ?? null, switchBackAt, confirmed: needed.map((confirmation) => confirmation.code) },
    });
    const pending: Pending = { target, value, by: request.by, at: now, cause: "operator", switchBackAt };
    writeCloud(core.db, { pending });
    core.bus.publish();

    const written = await write(core, repo.fullName, settings.variableName, value);
    if (!written.ok) {
      writeCloud(core.db, { pending: null });
      appendCloudEvent(core.db, { at: core.clock.now(), type: "switch_unconfirmed", cause: "operator", by: request.by, detail: { target, reason: "write_failed", failure: written.failure } });
      core.log.warn("cloud_write_failed", { target: destination ? "destination" : "own", failure: written.failure });
      core.bus.publish();
      throw new AppError(502, "github_unavailable", "GitHub did not accept the change. The state shown is the last reading.");
    }
    await readBack(core, target, "operator", request.by);
  });
}

function recordOverride(core: Core, needed: readonly Confirmation[], by: string, now: number): void {
  const over = needed.find((confirmation) => confirmation.code === "over_budget");
  if (!over || over.code !== "over_budget") return;
  const period = periodOf(now);
  const marks = listMarks(core.db, period);
  for (const budget of over.budgets) {
    const action = marks.find((mark) => mark.budget === budget && mark.mark === "action");
    setMark(core.db, { period, budget, mark: "override", at: now, figureMicros: action?.figureMicros ?? 0, basis: action?.basis ?? "estimate" });
  }
  appendCloudEvent(core.db, { at: now, type: "overbudget_confirmed", cause: "operator", by, detail: { budgets: over.budgets, period } });
}

/** The GET after a write. Only it moves the state; when it does not show the request, the request is recorded as unconfirmed. */
async function readBack(core: Core, target: string, cause: CloudEventCause, by: string | null): Promise<boolean> {
  const read = await readNow(core, { priority: "operator", readBack: true });
  const pending = getCloudSettings(core.db).pending;
  if (pending === null) return true;
  // Not read: the request stays pending, and the next good reading says what happened to it.
  if (read.ok) writeCloud(core.db, { pending: null });
  appendCloudEvent(core.db, {
    at: core.clock.now(),
    type: "switch_unconfirmed",
    cause,
    by,
    detail: { target, reason: read.ok ? "read_back_differs" : "read_back_failed" },
  });
  core.bus.publish();
  return false;
}

export type SwitchBackOutcome = "done" | "already_own" | "no_access" | "failed";

/**
 * Removes the variable because a switch-back time fell due or a budget action fired:
 * GET, DELETE, GET, and only if the state is not own runners.
 */
export function switchBackNow(core: Core, cause: "timer" | "budget", budget?: Pending["budget"]): Promise<SwitchBackOutcome> {
  return serial(core, async () => {
    const repo = connectedRepo(core);
    if (!repo || (await refreshAccess(core)) !== "write") return "no_access";
    const read = await readNow(core, { priority: "operator" });
    if (!read.ok) return "failed";
    const settings = getCloudSettings(core.db);
    // As just read, not as last stored: a value that already means own runners (set outside meanwhile) is left exactly as it is.
    if (read.variable === null || lastKnownState(core, settings)?.kind === "own") return "already_own";
    writeCloud(core.db, { pending: { target: "own", value: null, by: null, at: core.clock.now(), cause, budget } });
    const written = await write(core, repo.fullName, settings.variableName, null);
    if (!written.ok) {
      writeCloud(core.db, { pending: null });
      return "failed";
    }
    const after = await readNow(core, { priority: "operator", readBack: true });
    if (getCloudSettings(core.db).pending !== null) {
      if (after.ok) writeCloud(core.db, { pending: null });
      return "failed";
    }
    return "done";
  });
}

/** Sets, changes or clears the switch-back time while a destination (or anything but own runners) is on. */
export function setSwitchBack(core: Core, choice: unknown, by: string): void {
  const state = currentState(core);
  const known = state.kind === "unknown" ? state.lastKnown : state;
  if (!known || known.kind === "own") {
    throw new AppError(
      409,
      "not_applicable",
      known ? "New jobs already go to your own runners: there is nothing to switch back from." : "The cloud switch has never been read, so there is nothing known to switch back from.",
    );
  }
  const now = core.clock.now();
  const at = switchBackTime(choice, now);
  const before = getCloudSettings(core.db).switchBackAt;
  writeCloud(core.db, {
    switchBackAt: at,
    switchBackSetBy: at === null ? null : by,
    switchBackSetAt: at === null ? null : now,
    switchBackOverdueSince: null,
    switchBackNextTryAt: null,
  });
  core.cloud.switchBackRetryMs = 0;
  appendCloudEvent(core.db, {
    at: now,
    type: at === null ? "switch_back_time_cleared" : "switch_back_time_set",
    cause: "operator",
    by,
    detail: at === null ? { reason: "operator", was: before } : { at, was: before },
  });
  core.bus.publish();
}

export type { Destination };
