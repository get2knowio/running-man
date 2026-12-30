/**
 * The redacted export of the cloud switch and spend (data-model.md "Redacted evidence").
 * Built from an explicit list of fields, then scrubbed again as a whole. Never a
 * credential, a usage address, an operator's identity or GitHub's own words.
 */
import { VALUE_SHOWN } from "../../shared/cloud";
import { periodOf } from "../../shared/spend";
import { VERSION } from "../../shared/version";
import { listCloudEventsSince } from "../db/cloud-events";
import { getCloudSettings, listDestinations } from "../db/cloud";
import { scrubText } from "../db/events";
import { listJobsSince } from "../db/jobs";
import type { Core } from "./context";
import { connectedRepo, currentState } from "./cloud-switch";
import { permissionsInUse } from "./installations";
import { countedRepositories } from "./counted";
import { buildSpendView } from "./spend";

/** What of a change-record entry's detail may leave the server. */
const DETAIL_KEYS = new Set([
  "target", "from", "to", "outcome", "reason", "failure", "switchBackAt", "switchBackCleared", "at", "was", "dueAt", "effectiveAt", "requestedAt",
  "threshold", "budget", "figureMicros", "budgetMicros", "basis", "period", "confirmed", "budgets", "first",
  "installationId", "accountType", "fields", "kind", "source", "via", "destinationId", "minutes", "valueMicros", "billedMicros", "leftVariable",
  "enabled", "intervalMinutes", "refIsDefault",
  // counting_widened: numbers only. The budgets it names are given by their placeholders (`heldBudgets` below).
  "beforeMicros", "afterMicros", "heldExcessMicros", "heldUntilMicros", "noticedAt", "afterFirstLook", "repositoriesServed", "repositoriesLookedAt", "repositoriesNotLookedAt",
]);
/** Given only where the value is a count: a list under one of these names would be names. */
const COUNT_KEYS = new Set(["repositories"]);
// What the variable held is labels: given only when names are asked for.
const NAME_KEYS = new Set(["labels", "held", "heldBefore", "name", "account", "repository", "value", "previousValue", "workflow", "ref", "label"]);

export function buildCloudEvidence(core: Core, since: number, includeNames: boolean) {
  const now = core.clock.now();
  const settings = getCloudSettings(core.db);
  const repo = connectedRepo(core);
  const destinations = listDestinations(core.db, { includeRemoved: true });
  const alias = new Map(destinations.map((destination, index) => [destination.id, includeNames ? destination.name : `destination-${index + 1}`]));
  const events = listCloudEventsSince(core.db, since);
  const spend = buildSpendView(core);
  const state = currentState(core);
  const identities = new Set<string>();
  for (const event of events) if (event.by) identities.add(event.by);
  for (const destination of destinations) for (const who of [destination.createdBy, destination.updatedBy, destination.credentialSavedBy]) if (who) identities.add(who);
  for (const who of [settings.updatedBy, settings.switchBackSetBy, settings.githubTokenSavedBy]) if (who) identities.add(who);
  // Every repository whose jobs are counted, by a placeholder in the order it was first served: none of their names leaves.
  const counted = countedRepositories(core);
  const place = new Map(counted.map((entry, index) => [entry.repoId, includeNames ? entry.fullName : `repository-${index + 1}`]));
  const withheld = includeNames
    ? []
    : [repo?.fullName, repo?.fullName.split("/")[0], ...counted.flatMap((entry) => [entry.fullName, entry.account]), ...destinations.map((destination) => destination.name)]
        .filter((name): name is string => Boolean(name))
        // The longer first: a repository's full name before the account that is its first part.
        .sort((a, b) => b.length - a.length);
  const budgetAlias = (budget: unknown) => (budget === "total" ? "total" : (alias.get(String(budget)) ?? "destination"));
  const hidden = withheld.map((name) => new RegExp(name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "gi"));

  const scrub = (value: unknown): unknown => {
    if (typeof value === "string") {
      let text = scrubText(value);
      for (const pattern of hidden) text = text.replace(pattern, "<withheld>");
      return identities.has(text) ? "operator" : text;
    }
    if (Array.isArray(value)) return value.map(scrub);
    if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrub(entry)]));
    return value;
  };

  const detail = (source: Record<string, unknown>) =>
    Object.fromEntries([
      ...Object.entries(source)
        .filter(([key, value]) => DETAIL_KEYS.has(key) || (COUNT_KEYS.has(key) && typeof value === "number") || (includeNames && NAME_KEYS.has(key)))
        .map(([key, value]) => [key, typeof value === "string" ? value.slice(0, VALUE_SHOWN) : value]),
      // The budgets a record names, each as the total or as its destination's placeholder.
      ...(Array.isArray(source.heldBudgets) ? [["heldBudgets", source.heldBudgets.map(budgetAlias)]] : []),
      // Without names, a value is told by its length only.
      ...(includeNames ? [] : (["value", "previousValue"] as const).filter((key) => typeof source[key] === "string").map((key) => [`${key}Length`, (source[key] as string).length])),
    ]);
  const link = (url: string | null, runId: number) => (includeNames ? url : `<owner>/<repo>/actions/runs/${runId}`);

  return scrub({
    generatedAt: now,
    version: VERSION,
    period: periodOf(now),
    since,
    namesIncluded: includeNames,
    variable: {
      name: settings.variableName,
      state: {
        kind: state.kind,
        ...(state.kind === "unknown" ? { reason: state.reason, lastKnown: state.lastKnown?.kind ?? null } : {}),
        ...(state.kind === "destination" ? { destination: alias.get(state.destinationId) } : {}),
        stale: state.stale,
        readingAt: settings.goodAt,
        since: settings.stateSince,
        changedOutside: settings.changedOutside,
      },
      // Each change of what the variable held, with the reading it was seen in.
      states: events
        .filter((event) => ["switch_confirmed", "external_change", "auto_switch_back", "budget_switch_back"].includes(event.type) && event.detail.outcome !== "overdue")
        .map((event) => ({ readingAt: event.at, from: event.detail.from ?? null, to: event.detail.to ?? null, cause: event.cause })),
      switchBackAt: settings.switchBackAt,
      switchBackOverdueSince: settings.switchBackOverdueSince,
    },
    access: { level: settings.readingAccess, permissions: (permissionsInUse(core) ?? []).map(({ group, key, level, status }) => ({ group, key, level, status })) },
    changes: events.map((event) => ({ id: event.id, at: event.at, type: event.type, cause: event.cause, by: event.cause === "operator" ? "operator" : null, detail: detail(event.detail) })),
    destinations: destinations.map((destination) => ({
      id: destination.id,
      name: alias.get(destination.id),
      kind: destination.kind,
      labelCount: destination.labels.length,
      ...(includeNames ? { labels: destination.labels } : {}),
      declaredArch: destination.declaredArch,
      rateSet: destination.rateMicrosPerMinute !== null,
      budgetSet: destination.budgetMicros !== null,
      allowanceSet: destination.included.kind !== "none",
      usageSource: destination.usageSource,
      credentialSet: destination.credentialConfigured,
      removed: destination.removedAt !== null,
    })),
    spend: {
      period: spend.period,
      destinations: spend.destinations.map((entry) => ({
        name: alias.get(entry.id),
        basis: entry.figure.basis,
        source: entry.figure.source,
        readAt: entry.figure.readAt,
        old: entry.figure.old,
        minutes: entry.figure.minutes,
        valueMicros: entry.figure.valueMicros,
        billedMicros: entry.figure.billedMicros,
        rateMicrosPerMinute: entry.figure.rateMicrosPerMinute,
        budgetMicros: entry.budgetMicros,
        failure: entry.failure ? { failure: entry.failure.failure, at: entry.failure.at } : null,
        estimate: { jobs: entry.estimate.jobs, minutes: entry.estimate.minutes, valueMicros: entry.estimate.valueMicros },
      })),
      total: {
        valueMicros: spend.total.valueMicros,
        basis: spend.total.basis,
        includesEstimate: spend.total.includesEstimate,
        incomplete: spend.total.incomplete,
      },
      // How many repositories' jobs the figures count, and what kind of thing is known to be missing from the total.
      repositoriesCounted: spend.counted.length,
      missing: spend.missing.map((gap) => gap.kind),
      budgets: spend.budgets.map((budget) => ({ budget: budget.budget === "total" ? "total" : alias.get(budget.budget), budgetMicros: budget.budgetMicros, figureMicros: budget.figureMicros, basis: budget.basis, percent: budget.percent })),
      marks: spend.crossed.map((mark) => ({ budget: mark.budget === "total" ? "total" : alias.get(mark.budget), mark: mark.mark, at: mark.at, figureMicros: mark.figureMicros, basis: mark.basis })),
      action: spend.action,
    },
    ownRunners: {
      jobs: spend.ownRunners.jobs,
      minutes: spend.ownRunners.minutes,
      comparisonRateMicrosPerMinute: spend.ownRunners.comparison?.rateMicrosPerMinute ?? null,
      savingMicros: spend.ownRunners.savingMicros,
      basis: "estimate",
      completeSince: spend.ownRunners.completeSince,
      behindSince: spend.ownRunners.behindSince,
    },
    // Of every repository counted, as the spend figures above are: the two add up.
    jobs: counted
      .flatMap((entry) => listJobsSince(core.db, entry.repoId, since))
      .sort((a, b) => a.createdAt - b.createdAt || a.jobId - b.jobId)
      .map((job) => ({
          repository: place.get(job.repoId) ?? null,
          status: job.status,
          conclusion: job.conclusion,
          askedFor: job.askedFor.startsWith("dst:") ? (alias.get(job.askedFor.slice(4)) ?? "destination") : job.askedFor,
          ...(includeNames ? { labels: job.labels } : { labelCount: job.labels.length }),
          routed: job.routed,
          createdAt: job.createdAt,
          startedAt: job.startedAt,
          completedAt: job.completedAt,
          minutes: job.minutes,
          ownRunner: job.ownRunner !== null,
          link: link(job.htmlUrl, job.runId),
        })),
  });
}
