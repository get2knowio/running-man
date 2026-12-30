/** The cloud switch, destinations, budgets, usage sources and spend (006 contracts/operator-api.md). */
import type { Hono } from "hono";
import { periodOf, isPeriod, viewablePeriods, type UsageReading } from "../../shared/spend";
import { stateKey } from "../../shared/cloud";
import { buildCloudEvidence } from "../core/cloud-evidence";
import { connectedRepo, currentState, lastKnownState, ownSetsOf, readVariable, rederive, refreshAccess, requestSwitch, setSwitchBack } from "../core/cloud-switch";
import { buildCloudView, measuredArchs } from "../core/cloud-view";
import { AppError, type Core } from "../core/context";
import { permissionsInUse, refreshInstallations } from "../core/installations";
import { poolFacts } from "../core/snapshot";
import { accountTypeInUse, buildSpendView, evaluateSpend, readUsage, releaseCountingHold } from "../core/spend";
import { appendCloudEvent, listCloudEvents } from "../db/cloud-events";
import {
  createDestination,
  getCloudSettings,
  getDestination,
  listDestinations,
  removeDestination,
  setBudget,
  setUsageCredential,
  setVariableName,
  updateDestination,
  validateExcludedSkus,
  writeCloud,
  type Destination,
} from "../db/cloud";
import { clearMarks, insertReading } from "../db/usage";
import type { OperatorEnv } from "../middleware/auth";
import { isBroadToken } from "../usage/github-billing";

const MAX_SECRET = 4096;

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  throw new AppError(400, "invalid_request", "The request body must be a JSON object.");
}

export function registerCloudRoutes(api: Hono<OperatorEnv>, core: Core): void {
  const view = () => buildCloudView(core, poolFacts(core));
  const who = (c: { get(key: "session"): { userId: string } }) => c.get("session").userId;
  const record = (type: Parameters<typeof appendCloudEvent>[1]["type"], by: string, detail: Record<string, unknown>) =>
    appendCloudEvent(core.db, { at: core.clock.now(), type, cause: "operator", by, detail });

  function liveDestination(id: string): Destination {
    const destination = getDestination(core.db, id);
    if (!destination || destination.removedAt !== null) throw new AppError(404, "unknown_destination", "There is no such destination.");
    return destination;
  }

  /** The destination GitHub currently holds, as last read. */
  const heldDestination = () => {
    const state = lastKnownState(core);
    return state?.kind === "destination" ? state.destinationId : null;
  };

  // Served from the last readings: asks nobody.
  api.get("/cloud", (c) => c.json(view()));

  api.post("/cloud/refresh", async (c) => {
    if (connectedRepo(core)) {
      await refreshInstallations(core, true);
      // Permissions approved since the token was issued are picked up now.
      await readVariable(core, { refresh: true, priority: "operator" });
      await readUsage(core, { now: true });
      evaluateSpend(core);
    }
    return c.json(view());
  });

  api.put("/cloud/switch", async (c) => {
    const body = await jsonBody(c.req.raw);
    try {
      await requestSwitch(core, {
        target: body.target,
        shownReadingAt: body.shownReadingAt,
        switchBack: body.switchBack,
        confirm: body.confirm,
        by: who(c),
        ownMeasuredArchs: measuredArchs(poolFacts(core)),
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "cloud_permission_missing") {
        throw new AppError(409, error.code, error.message, { ...error.extra, permissions: permissionsInUse(core) });
      }
      if (error instanceof AppError && error.code === "state_changed") throw new AppError(409, error.code, error.message, { view: view() });
      throw error;
    }
    return c.json(view());
  });

  api.put("/cloud/switch-back", async (c) => {
    const text = await c.req.raw.text();
    let choice: unknown;
    try {
      choice = JSON.parse(text);
    } catch {
      throw new AppError(400, "invalid_request", "The request body must be JSON.");
    }
    setSwitchBack(core, choice, who(c));
    return c.json(view());
  });

  api.get("/cloud/events", (c) => {
    const before = Number(c.req.query("before"));
    return c.json({ events: listCloudEvents(core.db, Number.isSafeInteger(before) && before > 0 ? { before } : {}) });
  });

  api.get("/cloud/evidence", (c) => {
    const since = Number(c.req.query("since") ?? 0);
    if (!Number.isFinite(since) || since < 0) throw new AppError(400, "invalid_request", "since must be a time in milliseconds.");
    return c.json(buildCloudEvidence(core, since, c.req.query("includeNames") === "1"));
  });

  // ── Destinations ───────────────────────────────────────────────────────────

  api.post("/cloud/destinations", async (c) => {
    const body = await jsonBody(c.req.raw);
    const now = core.clock.now();
    const destination = createDestination(core.db, body, ownSetsOf(core), who(c), now);
    record("destination_created", who(c), {
      destinationId: destination.id,
      name: destination.name,
      kind: destination.kind,
      labels: destination.labels,
      declaredArch: destination.declaredArch,
      source: destination.usageSource,
    });
    rederive(core);
    core.bus.publish();
    return c.json(view(), 201);
  });

  api.put("/cloud/destinations/:id", async (c) => {
    const existing = liveDestination(c.req.param("id"));
    const body = await jsonBody(c.req.raw);
    const labels = body.labels;
    if (heldDestination() === existing.id && labels !== undefined && JSON.stringify(labels) !== JSON.stringify(existing.labels)) {
      throw new AppError(409, "destination_in_use", "GitHub currently holds this destination's labels. Switch to your own runners before changing them.");
    }
    const now = core.clock.now();
    const { before, after, credentialDropped } = updateDestination(core.db, existing.id, body, ownSetsOf(core), who(c), now);
    const fields = (["name", "labels", "declaredArch", "rateMicrosPerMinute", "budgetMicros", "included", "usageSource", "usageUrl"] as const).filter(
      (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field])
    );
    // A budget whose amount changed is a new budget: what was warned about it no longer stands.
    if (fields.includes("budgetMicros")) {
      clearMarks(core.db, periodOf(now), existing.id);
      releaseCountingHold(core, existing.id, who(c));
    }
    record("destination_updated", who(c), {
      destinationId: existing.id,
      name: after.name,
      // The address itself is not recorded: only that it changed.
      fields,
      ...(fields.includes("budgetMicros") ? { budgetMicros: after.budgetMicros, was: before.budgetMicros } : {}),
      ...(fields.includes("labels") ? { labels: after.labels } : {}),
      ...(credentialDropped ? { credentialRemoved: true } : {}),
    });
    rederive(core);
    evaluateSpend(core);
    core.bus.publish();
    return c.json(view());
  });

  api.delete("/cloud/destinations/:id", (c) => {
    const existing = liveDestination(c.req.param("id"));
    if (heldDestination() === existing.id) {
      throw new AppError(409, "destination_in_use", "GitHub currently holds this destination's labels. Switch to your own runners before removing it.");
    }
    removeDestination(core.db, existing.id, who(c), core.clock.now());
    record("destination_removed", who(c), { destinationId: existing.id, name: existing.name });
    rederive(core);
    core.bus.publish();
    return c.json(view());
  });

  api.put("/cloud/destinations/:id/credential", async (c) => {
    const destination = liveDestination(c.req.param("id"));
    const { credential } = await jsonBody(c.req.raw);
    if (destination.usageSource !== "http_json") {
      throw new AppError(422, "invalid_usage_source", "Only a destination read from a usage address takes a credential.", { field: "usageSource", reason: "not_http_json" });
    }
    if (typeof credential !== "string" || credential.trim() === "" || credential.length > MAX_SECRET) {
      throw new AppError(422, "invalid_usage_source", "The credential must be 1 to 4,096 characters.", { field: "credential", reason: "form" });
    }
    // Tried once before it is kept.
    const now = core.clock.now();
    const trial = await core.usageSources.http_json.read(destination, periodOf(now), now, { credential });
    if (!trial.ok) throw new AppError(422, "credential_rejected", "The usage address did not answer with usable figures for that credential. Nothing was stored.", { failure: trial.failure });
    setUsageCredential(core.db, destination.id, core.credentials.box.seal(credential), who(c), now);
    insertReading(core.db, destination.id, "http_json", trial.reading, now);
    record("credential_saved", who(c), { destinationId: destination.id, name: destination.name, source: "http_json" });
    evaluateSpend(core);
    core.bus.publish();
    return c.json(view());
  });

  api.delete("/cloud/destinations/:id/credential", (c) => {
    const destination = liveDestination(c.req.param("id"));
    if (destination.credentialConfigured) {
      setUsageCredential(core.db, destination.id, null, who(c), core.clock.now());
      record("credential_removed", who(c), { destinationId: destination.id, name: destination.name, source: "http_json" });
      core.bus.publish();
    }
    return c.json(view());
  });

  api.post("/cloud/destinations/:id/readings", async (c) => {
    const destination = liveDestination(c.req.param("id"));
    const body = await jsonBody(c.req.raw);
    const now = core.clock.now();
    const refuse = (field: string, reason: string, message: string) => new AppError(422, "invalid_reading", message, { field, reason });
    if (destination.usageSource !== "manual") throw refuse("usageSource", "not_manual", 'Figures can be entered only for a destination whose usage source is "entered by hand".');
    const whole = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
    if (!whole(body.minutes)) throw refuse("minutes", "form", "Minutes must be a whole number, zero or more.");
    if (!whole(body.valueMicros)) throw refuse("valueMicros", "form", "The value must be a whole number of micro-dollars, zero or more.");
    if (body.billedMicros !== undefined && body.billedMicros !== null && !whole(body.billedMicros)) {
      throw refuse("billedMicros", "form", "The billed amount must be a whole number of micro-dollars, zero or more.");
    }
    const appliesAt = body.appliesAt === undefined ? now : body.appliesAt;
    if (typeof appliesAt !== "number" || !Number.isFinite(appliesAt) || appliesAt > now) throw refuse("appliesAt", "future", "The time the figures applied cannot be in the future.");
    if (periodOf(appliesAt) !== periodOf(now)) throw refuse("appliesAt", "other_period", "Figures can be entered for the current period only.");
    const reading: UsageReading = {
      period: periodOf(now),
      appliesAt,
      minutes: body.minutes as number,
      valueMicros: body.valueMicros as number,
      billedMicros: (body.billedMicros as number | null | undefined) ?? null,
      coveredMicros: null,
      byCategory: null,
      byRepository: null,
      byWorkflow: null,
    };
    insertReading(core.db, destination.id, "manual", reading, now, who(c));
    record("reading_entered", who(c), { destinationId: destination.id, name: destination.name, minutes: reading.minutes, valueMicros: reading.valueMicros, billedMicros: reading.billedMicros, at: appliesAt });
    evaluateSpend(core);
    core.bus.publish();
    return c.json(view(), 201);
  });

  // ── Budget, GitHub's figures, the variable's name ──────────────────────────

  api.put("/cloud/budget", async (c) => {
    const body = await jsonBody(c.req.raw);
    const now = core.clock.now();
    const { before, after } = setBudget(core.db, body, who(c), now);
    const fields = (Object.keys(after) as Array<keyof typeof after>).filter((field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]));
    if (fields.includes("totalMicros")) {
      clearMarks(core.db, periodOf(now), "total");
      releaseCountingHold(core, "total", who(c));
    }
    record("budget_changed", who(c), { fields, budgetMicros: after.totalMicros, was: before.totalMicros, thresholds: after.thresholds, action: after.action });
    evaluateSpend(core);
    core.bus.publish();
    return c.json(view());
  });

  api.put("/cloud/github-usage", async (c) => {
    const body = await jsonBody(c.req.raw);
    const { via, token } = body;
    const refuse = (field: string, reason: string, message: string) => new AppError(422, "invalid_usage_source", message, { field, reason });
    if (via !== "none" && via !== "installation" && via !== "token") throw refuse("via", "unknown", "GitHub's figures are read through none, installation or token.");
    const settings = getCloudSettings(core.db);
    const excludedSkus = body.excludedSkus === undefined ? settings.githubExcludedSkus : validateExcludedSkus(body.excludedSkus);
    const now = core.clock.now();
    const by = who(c);
    const hosted = listDestinations(core.db).find((destination) => destination.kind === "github_hosted") ?? null;
    const period = periodOf(now);
    let scopes: string | null = settings.githubTokenScopes;
    let sealed: string | null | undefined;
    let trialReading: UsageReading | null = null;

    if (via !== "none") {
      if (!connectedRepo(core)) throw new AppError(409, "github_not_connected", "Connect a repository first: the figures are read for the account that owns it.");
      await refreshInstallations(core);
      if (via === "installation" && accountTypeInUse(core) !== "Organization") {
        throw refuse("via", "personal_account", "GitHub gives an App installation billing figures for an organization only. For a personal account, supply a read-only token.");
      }
      if (via === "token") {
        if (token !== undefined && (typeof token !== "string" || token.trim() === "" || token.length > MAX_SECRET)) throw refuse("token", "form", "The token must be 1 to 4,096 characters.");
        if (token === undefined && !settings.githubTokenConfigured) throw refuse("token", "missing", "Supply the token to use.");
      }
      // One trial reading before anything is stored.
      const source = core.usageSources.github_billing;
      const trial = await source.read(hosted ?? ({ id: "github" } as Destination), period, now, { via, ...(typeof token === "string" ? { token } : {}), excludedSkus });
      if (!trial.ok) {
        throw new AppError(422, "credential_rejected", "GitHub did not give usable billing figures that way. Nothing was stored.", { failure: trial.failure });
      }
      trialReading = trial.reading;
      if (via === "token" && typeof token === "string") {
        scopes = source.lastTokenReport()?.scopes ?? null;
        if (isBroadToken(scopes) && body.confirmBroadToken !== true) {
          throw new AppError(409, "confirmation_required", "GitHub reports that this token can do more than read. A read-only token is enough.", { needed: ["broad_token"], scopes });
        }
        sealed = core.credentials.box.seal(token);
      }
    }

    const tokenChange =
      via === "token"
        ? sealed === undefined
          ? {}
          : { githubTokenSealed: sealed, githubTokenScopes: scopes, githubTokenSavedBy: by, githubTokenSavedAt: now }
        : // A token that is no longer used is not kept.
          { githubTokenSealed: null, githubTokenScopes: null, githubTokenSavedBy: null, githubTokenSavedAt: null };
    writeCloud(core.db, { githubUsageVia: via, githubExcludedSkus: excludedSkus, ...tokenChange, updatedAt: now, updatedBy: by });
    if (trialReading && hosted) insertReading(core.db, hosted.id, "github_billing", trialReading, now);
    const sourceChanged = via !== settings.githubUsageVia || JSON.stringify(excludedSkus) !== JSON.stringify(settings.githubExcludedSkus);
    if (sourceChanged || sealed === undefined) {
      record("usage_source_changed", by, {
        source: "github_billing",
        via,
        was: settings.githubUsageVia,
        excluded: excludedSkus.length,
        ...(sealed !== undefined ? { tokenSaved: true } : {}),
        ...(via !== "token" && settings.githubTokenConfigured ? { tokenRemoved: true } : {}),
      });
    } else record("credential_saved", by, { source: "github_billing" });
    evaluateSpend(core);
    core.bus.publish();
    return c.json(view());
  });

  api.put("/cloud/variable-name", async (c) => {
    const { name } = await jsonBody(c.req.raw);
    const settings = getCloudSettings(core.db);
    const state = currentState(core);
    // Under another name Running Man would no longer see what it left behind.
    if (settings.goodAt !== null && state.kind !== "own") {
      throw new AppError(409, "cloud_switch_on", "The name can be changed only while new jobs go to your own runners, as read from GitHub just now.", { state: state.kind === "unknown" ? "unknown" : stateKey(state) });
    }
    const now = core.clock.now();
    const before = settings.variableName;
    const after = setVariableName(core.db, name, who(c), now);
    if (after !== before) {
      // What was read was read under the old name.
      writeCloud(core.db, {
        readingAt: null, readingOk: false, readingError: null, goodAt: null, goodPresent: null, goodValue: null, goodTruncated: false,
        goodGithubUpdatedAt: null, stateKey: null, stateSince: null, changedOutside: false, pending: null,
      });
      record("variable_name_changed", who(c), { from: before, to: after });
      core.bus.publish();
      void refreshAccess(core).then(() => readVariable(core, { priority: "operator" })).catch(() => {});
    }
    return c.json(view());
  });

  api.get("/cloud/spend", (c) => {
    const current = periodOf(core.clock.now());
    const period = c.req.query("period") ?? current;
    if (!isPeriod(period) || !viewablePeriods(current).includes(period)) {
      throw new AppError(400, "invalid_request", "period must be YYYY-MM: the current period or one of the twelve before it.");
    }
    return c.json(buildSpendView(core, period));
  });
}
