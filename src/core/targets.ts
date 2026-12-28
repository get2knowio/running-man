/**
 * Served repositories and the targets derived from them (specs/010-several-repositories).
 *
 * An organization's repositories are served from ONE runner group that Running Man creates there,
 * restricted to exactly the served repositories and closed to public ones. That group is the
 * boundary: it is read again before each registration and on a timer, and any difference from
 * what was written stops registration for that target until the operator puts it back.
 * A person's repository, and an organization's where groups cannot be had, is its own target.
 *
 * One target's trouble is its own: nothing here stops another target.
 */
import type { Database, Statement } from "bun:sqlite";
import type { Move } from "../../shared/allocation";
import { differenceText, groupDifferences, groupName, type TargetState } from "../../shared/targets";
import { getAccepted, listAccepted } from "../db/installations";
import { listActiveRunners, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import {
  addRepository,
  appendTargetEvent,
  createOrganizationTarget,
  createRepositoryTarget,
  getTarget,
  instanceId,
  listRepositories,
  listServed,
  listTargets,
  organizationTarget,
  removeRepository,
  renameServed,
  sameAccount,
  SERVED_CEILING,
  TARGET_CEILING,
  targetOfRepo,
  updateTarget,
  type Target,
  type Through,
} from "../db/targets";
import { ORG_RUNNERS_PERMISSION, type GitHubRefusal, type ListedRunner, type Place, type RepoInfo, type Where } from "../github/client";
import { createAccessMonitor, type AccessMonitor } from "./access";
import { AppError, type Core, type CoreDeps, type Bus } from "./context";
import { LIST_LOG_EVERY_MS, type ListingTrouble } from "./listing";
import { errorMessage } from "./log";
import { createRequestBudget, type RequestBudget } from "./request-budget";

/** A group is read at most this long before a registration into it. */
export const GROUP_FRESH_MS = 10_000;
/** And at least this often while the target has runners or may get some. */
export const GROUP_WATCH_MS = 60_000;
/** A target GitHub has not answered for this long stops being served until it answers. */
export const UNREACHABLE_AFTER_MS = 10 * 60_000;

/** What is kept in memory about targets. Lost at a restart, and found again within a minute. */
export interface TargetsRuntime {
  /** A monitor for each repository target other than the primary repository's, which has `core.access`. */
  monitors: Map<string, AccessMonitor>;
  /** When each organization's group was last read and found as written. */
  groupReadAt: Map<string, number>;
  groupAskedAt: Map<string, number>;
  /** Slots moved between targets, per host offering: what the hysteresis looks back at. */
  moves: Map<string, Move[]>;
  /** One request budget for each installation other than the primary repository's. */
  budgets: Map<number, RequestBudget>;
  /** The job observer's memory for each served repository other than the primary one. */
  observers: Map<number, { observedAt: number | null; sweptAt: number | null; runListedAt: Map<number, number>; sweepBacklog: Set<number> }>;
  /** Places whose runner listing GitHub refused or did not answer: when each is asked again (src/core/listing.ts). */
  listings: Map<string, ListingTrouble>;
  /** GitHub's last list of each place but the primary repository, for the counts of a host. */
  listed: Map<string, { at: number; runners: ListedRunner[] }>;
  /** When a target's check was last logged as failed, and with what: said on change and then slowly, not every minute. */
  checkWarned: Map<string, { at: number; error: string }>;
}

export const createTargetsRuntime = (): TargetsRuntime => ({
  monitors: new Map(),
  groupReadAt: new Map(),
  groupAskedAt: new Map(),
  moves: new Map(),
  budgets: new Map(),
  observers: new Map(),
  listings: new Map(),
  listed: new Map(),
  checkWarned: new Map(),
});

/** The request budget of an installation: the primary repository's is the one 0.6.x had. */
export function budgetOf(core: Core, installationId: number): RequestBudget {
  if (installationId === core.credentials.installationId()) return core.requests;
  let budget = core.targets.budgets.get(installationId);
  if (!budget) core.targets.budgets.set(installationId, (budget = createRequestBudget(core.clock)));
  return budget;
}

/** Whether a target is the primary repository's: the one 0.6.x called "the connected repository". */
export function isPrimaryTarget(core: Pick<CoreDeps, "db" | "credentials">, target: Target): boolean {
  if (target.kind !== "repository") return false;
  const { repo } = getSettings(core.db);
  if (!repo || target.installationId !== core.credentials.installationId()) return false;
  return listRepositories(core.db, target.id).some((served) => served.repoId === repo.id);
}

/**
 * Whether this installation serves only what 0.6.x could: nothing, or the one connected repository.
 * Then every decision is 0.6.1's, to the letter.
 */
export function isSingle(core: Pick<CoreDeps, "db">): boolean {
  // Asked on every pass of every host, so it is one read, through one statement kept for the database:
  // `db.query` keeps only the first twenty statements it is asked for and compiles the rest on every call.
  let statement = singleStatements.get(core.db);
  if (!statement) {
    statement = core.db.prepare<{ n: number; plain: number | null }, []>(
      `SELECT COUNT(*) AS n, SUM(t.kind = 'repository' AND t.paused_at IS NULL AND t.max_runners IS NULL AND t.installation_id IS s.primary_installation_id
         AND EXISTS (SELECT 1 FROM target_repositories r WHERE r.target_id = t.id AND r.removed_at IS NULL AND r.repo_id = s.repo_id)) AS plain
       FROM targets t JOIN settings s ON s.id = 1 WHERE t.removed_at IS NULL`
    );
    singleStatements.set(core.db, statement);
  }
  const { n, plain } = statement.get()!;
  return n === 0 || (n === 1 && plain === 1);
}
const singleStatements = new WeakMap<Database, Statement<{ n: number; plain: number | null }, []>>();

function monitorOf(core: Core, target: Target): AccessMonitor {
  if (isPrimaryTarget(core, target)) return core.access;
  let monitor = core.targets.monitors.get(target.id);
  if (!monitor) {
    monitor = createAccessMonitor(core, core.bus, {
      installationId: target.installationId,
      selected: () => {
        const served = listRepositories(core.db, target.id)[0];
        return served ? { id: served.repoId, fullName: served.fullName } : null;
      },
      renamed: (found) => renameServed(core.db, found.id, found.fullName),
      answered: (ok) => noteAnswer(core, target.id, ok ? null : "no_answer"),
    });
    core.targets.monitors.set(target.id, monitor);
  }
  return monitor;
}

/** A check of a target that threw: logged when it starts or changes, and then every ten minutes while it lasts. */
function warnCheckFailed(core: Core, targetId: string, error: unknown): void {
  const text = errorMessage(error);
  const now = core.clock.now();
  const last = core.targets.checkWarned.get(targetId);
  if (last && last.error === text && now - last.at < LIST_LOG_EVERY_MS) return;
  core.targets.checkWarned.set(targetId, { at: now, error: text });
  core.log.warn("target_check_failed", { targetId, error: text });
}

/** GitHub answered for this target (null), or did not, or refused in a way only GitHub's side can end. */
function noteAnswer(core: Core, targetId: string, trouble: "no_answer" | "suspended" | "permission_missing" | null): void {
  const target = getTarget(core.db, targetId);
  if (!target) return;
  const now = core.clock.now();
  if (trouble === null) {
    core.targets.checkWarned.delete(targetId);
    if (target.unreachableSince !== null) {
      updateTarget(core.db, targetId, { unreachableSince: null, unreachableReason: null, answeredAt: now });
      appendTargetEvent(core.db, targetId, "answering_again", now, null, { was: target.unreachableReason });
      core.log.info("target_answering", { targetId });
      core.bus.publish();
    } else if (target.answeredAt === null || now - target.answeredAt >= GROUP_WATCH_MS) updateTarget(core.db, targetId, { answeredAt: now });
    return;
  }
  if (target.unreachableSince !== null && target.unreachableReason === trouble) return;
  // A refusal is an answer and counts from now; silence counts from when it began.
  updateTarget(core.db, targetId, { unreachableSince: trouble === "no_answer" ? (target.unreachableSince ?? now) : now, unreachableReason: trouble });
  if (trouble !== "no_answer" || target.unreachableSince === null) {
    appendTargetEvent(core.db, targetId, trouble, now);
    core.log.warn("target_trouble", { targetId, trouble });
    core.bus.publish();
  }
}

export interface TargetStatus {
  state: TargetState;
  /** Runners may be registered for it now. */
  serving: boolean;
  /** Not known either way: what it has stays, nothing is added. */
  unknown: boolean;
  detail: string | null;
}

const status = (state: TargetState, detail: string | null = null): TargetStatus => ({
  state,
  serving: state === "serving",
  unknown: state === "checking",
  detail,
});

/** What a target is, from what is written down and what GitHub last said. Asks nothing. */
export function targetStatus(core: Core, target: Target): TargetStatus {
  const now = core.clock.now();
  if (target.removeRequestedAt !== null) return status("removing");
  if (target.pausedAt !== null) return status("paused");
  if (target.holdCode === "group_changed" || target.holdCode === "group_missing") return status(target.holdCode, target.holdDetail);
  if (target.unreachableReason === "suspended") return status("suspended");
  if (target.unreachableReason === "permission_missing") return status("permission_missing");
  if (target.unreachableSince !== null) return now - target.unreachableSince >= UNREACHABLE_AFTER_MS ? status("unreachable") : status("checking");
  if (target.kind === "organization") {
    const readAt = core.targets.groupReadAt.get(target.id);
    // An old reading says nothing about now.
    return readAt !== undefined && now - readAt <= 2 * GROUP_WATCH_MS + GROUP_FRESH_MS ? status("serving") : status("checking");
  }
  const monitor = monitorOf(core, target);
  const refusal = monitor.refusal();
  if (refusal) return status(refusal);
  return monitor.current().accessOk === true ? status("serving") : status("checking");
}

/** Where a target's runners are registered. */
export function placeOfTarget(core: Pick<CoreDeps, "db">, target: Target, repoFullName?: string): Place {
  if (target.kind === "organization") return { kind: "organization", installationId: target.installationId, org: target.account, groupId: target.runnerGroupId ?? 0 };
  return { kind: "repository", installationId: target.installationId, repoFullName: repoFullName ?? listRepositories(core.db, target.id)[0]?.fullName ?? "" };
}

const refusedBy = (result: GitHubRefusal): "no_answer" | "suspended" | "permission_missing" =>
  result.failure === "gone" ? "suspended" : result.failure === "not_permitted" ? "permission_missing" : "no_answer";

function hold(core: Core, target: Target, code: "group_changed" | "group_missing", detail: string): void {
  if (target.holdCode === code && target.holdDetail === detail) return;
  const now = core.clock.now();
  updateTarget(core.db, target.id, { holdCode: code, holdDetail: detail, holdSince: target.holdSince ?? now });
  core.targets.groupReadAt.delete(target.id);
  appendTargetEvent(core.db, target.id, code, now, null, { detail });
  core.log.warn("runner_group_held", { targetId: target.id, code, detail });
  core.bus.publish();
  core.kick();
}

/**
 * Reads an organization's group and compares it with what was written. Returns whether it is as written.
 * A difference holds the target; not being answered leaves the last word standing for a while.
 */
export async function readGroup(core: Core, targetId: string, maxAgeMs = GROUP_WATCH_MS): Promise<boolean> {
  const target = getTarget(core.db, targetId);
  if (!target || target.kind !== "organization" || target.removedAt !== null) return false;
  if (target.holdCode !== null) return false;
  const now = core.clock.now();
  const readAt = core.targets.groupReadAt.get(target.id);
  if (readAt !== undefined && now - readAt < maxAgeMs && target.unreachableSince === null) return true;
  core.targets.groupAskedAt.set(target.id, now);
  const { github } = core;
  const { installationId, account: org } = target;

  const permissions = await github.installationPermissions(installationId);
  if (!permissions.ok) return fail(permissions);
  if (permissions.value[ORG_RUNNERS_PERMISSION] !== "write" && permissions.value[ORG_RUNNERS_PERMISSION] !== "admin") {
    core.targets.groupReadAt.delete(target.id);
    noteAnswer(core, target.id, "permission_missing");
    return false;
  }
  if (target.runnerGroupId === null) {
    hold(core, target, "group_missing", "The runner group was never created.");
    return false;
  }
  const group = await github.getRunnerGroup(installationId, org, target.runnerGroupId);
  if (!group.ok) return fail(group);
  if (group.value === null) {
    hold(core, target, "group_missing", "The runner group no longer exists in the organization.");
    return false;
  }
  const members = await github.listRunnerGroupRepositories(installationId, org, target.runnerGroupId);
  if (!members.ok) {
    if (members.failure !== "gone") return fail(members);
    hold(core, target, "group_missing", "The runner group no longer exists in the organization.");
    return false;
  }
  // The served repositories themselves: one listing answers for all of them.
  let repos: RepoInfo[];
  try {
    repos = await github.listRepos(installationId);
  } catch (error) {
    warnCheckFailed(core, targetId, error);
    noteAnswer(core, target.id, "no_answer");
    return false;
  }
  // Everything below is decided on what is written down now.
  const current = getTarget(core.db, targetId);
  if (!current || current.removedAt !== null || current.holdCode !== null || current.runnerGroupId !== target.runnerGroupId) return false;
  noteAnswer(core, target.id, null);
  const served = listRepositories(core.db, target.id);
  const expected = current.groupWritten ?? served.map((repo) => repo.repoId);
  const differences = groupDifferences(expected, {
    visibility: group.value.visibility,
    allowsPublicRepositories: group.value.allowsPublicRepositories,
    restrictedToWorkflows: group.value.restrictedToWorkflows,
    repositoryIds: members.truncated ? [...members.value, -1] : members.value,
  });
  if (differences.length) {
    hold(core, current, "group_changed", differenceText(differences));
    return false;
  }
  // A served repository that turned public, or left the App's reach, is no longer served. The group never allowed public ones.
  let rewritten = false;
  for (const repo of served) {
    const found = repos.find((candidate) => candidate.id === repo.repoId);
    if (found?.private) {
      if (found.fullName !== repo.fullName) renameServed(core.db, repo.repoId, found.fullName);
      continue;
    }
    stopServing(core, repo.repoId, found ? "became_public" : "out_of_reach");
    rewritten = true;
  }
  if (rewritten) {
    const left = listRepositories(core.db, target.id).map((repo) => repo.repoId);
    const written = await github.setRunnerGroupRepositories(installationId, org, target.runnerGroupId, left);
    if (!written.ok) return fail(written);
    updateTarget(core.db, target.id, { groupWritten: left });
  }
  core.targets.groupReadAt.set(target.id, core.clock.now());
  return true;

  function fail(result: GitHubRefusal): false {
    noteAnswer(core, targetId, refusedBy(result));
    if (result.failure === "gone" || result.failure === "not_permitted") core.targets.groupReadAt.delete(targetId);
    return false;
  }
}

/** A repository stops being served because of what it became, not because the operator said so. */
function stopServing(core: Core, repoId: number, reason: "became_public" | "out_of_reach"): void {
  const now = core.clock.now();
  const served = removeRepository(core.db, repoId, "system", reason, now);
  if (!served) return;
  core.log.warn("repository_not_served", { repoId, reason });
  const target = getTarget(core.db, served.targetId);
  if (target && !listRepositories(core.db, target.id).length) updateTarget(core.db, target.id, { removeRequestedAt: now });
  core.bus.publish();
}

/** Asks GitHub about each target that is due: at most once a minute each, and never one target for another's sake. */
export async function refreshTargets(core: Core, targets = listTargets(core.db)): Promise<void> {
  for (const target of targets) {
    if (target.removeRequestedAt !== null || target.holdCode !== null) continue;
    try {
      if (target.kind === "organization") {
        const asked = core.targets.groupAskedAt.get(target.id) ?? -Infinity;
        if (core.clock.now() - asked >= GROUP_WATCH_MS) await readGroup(core, target.id, GROUP_WATCH_MS);
      } else if (!isPrimaryTarget(core, target)) {
        // Whether the App is still installed and not suspended there is read from its token, which costs no request of the hour's allowance.
        const permissions = await core.github.installationPermissions(target.installationId);
        if (!permissions.ok) {
          noteAnswer(core, target.id, refusedBy(permissions) === "permission_missing" ? "no_answer" : refusedBy(permissions));
          continue;
        }
        if (target.unreachableReason === "suspended") noteAnswer(core, target.id, null);
        await monitorOf(core, target).watch();
      }
    } catch (error) {
      warnCheckFailed(core, target.id, error);
      noteAnswer(core, target.id, "no_answer");
    }
  }
}

/**
 * Asked for every registration: may a runner be registered for this target right now?
 * Returns why not, or null. Throws when GitHub cannot be asked.
 */
export async function registrationRefusal(core: Core, target: Target, runner: Runner): Promise<{ code: string; reason: string } | null> {
  const now = getTarget(core.db, target.id);
  if (!now || now.removedAt !== null) return { code: "target_removed", reason: "target_removed: The repository is no longer served." };
  if (now.kind === "organization") {
    const asWritten = await readGroup(core, now.id, GROUP_FRESH_MS);
    const state = targetStatus(core, getTarget(core.db, now.id)!);
    if (asWritten && state.serving) return null;
    if (state.state === "checking") throw new Error("The runner group could not be read.");
    if (state.state === "paused" || state.state === "removing") return { code: "target_removed", reason: "target_removed: The organization was paused or is being removed, so no runner was registered." };
    return { code: state.state, reason: `${state.state}: The organization's runner group may not be registered into${state.detail ? ` (${state.detail})` : ""}.` };
  }
  const repo = await core.github.getRepo(runner.repoId, now.installationId);
  const monitor = monitorOf(core, now);
  if (!repo) {
    monitor.record(runner.repoId, { ok: false, missing: ["Access to the repository for the GitHub App installation"] });
    return { code: "runner_access_missing", reason: "repo_unavailable: The GitHub connection can no longer access the repository." };
  }
  if (!repo.private) {
    monitor.record(runner.repoId, { ok: false, missing: ["A private repository (the connected one is no longer private)"] });
    return { code: "repo_not_private", reason: "repo_not_private: The repository is no longer private, so no runner was registered." };
  }
  if (repo.fullName !== runner.repoFullName) {
    renameServed(core.db, repo.id, repo.fullName);
    return { code: "repo_renamed", reason: "repo_renamed: The repository was renamed. The next runner uses its new name." };
  }
  const state = targetStatus(core, now);
  if (state.state === "paused" || state.state === "removing") return { code: "target_removed", reason: "target_removed: The repository was paused or is being removed, so no runner was registered." };
  if (!state.serving && !state.unknown) return { code: state.state, reason: `${state.state}: The repository may not be served right now.` };
  return null;
}

// ── Choosing what is served ──────────────────────────────────────────────────

export interface ServeResult {
  added: Array<{ repoId: number; fullName: string; targetId: string; kind: Target["kind"]; fallback: Target["fallbackReason"] }>;
  removed: number[];
}

/** Every accepted installation that still has its App here. */
export const usableInstallations = (core: Pick<CoreDeps, "db" | "credentials">) =>
  listAccepted(core.db).filter((installation) => installation.goneAt === null && core.credentials.appOf(installation.id) !== null);

async function listOf(core: Core, installationId: number): Promise<RepoInfo[]> {
  try {
    return await core.github.listRepos(installationId);
  } catch (error) {
    core.log.error("github_unavailable", { error: errorMessage(error) });
    throw new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");
  }
}

/** Creates the organization's group, never adopting one that is there. Null: groups cannot be had here. */
async function createGroup(core: Core, installationId: number, org: string, repositoryIds: number[]): Promise<{ id: number; name: string } | "permission_missing" | "group_refused"> {
  const permissions = await core.github.installationPermissions(installationId, { refresh: true });
  if (!permissions.ok) throw new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");
  if (permissions.value[ORG_RUNNERS_PERMISSION] !== "write" && permissions.value[ORG_RUNNERS_PERMISSION] !== "admin") return "permission_missing";
  const existing = await core.github.listRunnerGroups(installationId, org);
  if (!existing.ok) {
    if (existing.failure === "not_permitted") return "group_refused";
    throw new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");
  }
  const id = instanceId(core.db);
  let name = groupName(id);
  for (let attempt = 2; existing.value.some((group) => group.name === name); attempt++) name = groupName(id, attempt);
  const created = await core.github.createRunnerGroup(installationId, org, { name, repositoryIds });
  if (!created.ok) {
    // The plan does not offer runner groups, or the organization refuses: serve its repositories one by one instead.
    if (created.failure === "not_permitted") return "group_refused";
    throw new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");
  }
  return { id: created.value.id, name: created.value.name };
}

export interface ServedChange {
  add: Array<{ installationId: number; repoId: number }>;
  remove: number[];
}

type Step = (now: number) => void;

/**
 * Changes which repositories are served: `PUT /api/served-repositories`.
 *
 * Everything that can refuse the request is decided first, for the removals and the additions alike, before
 * anything is written here or at GitHub: a refused request changes nothing. Then GitHub is written to (a new
 * runner group, or an existing group's members, one write for each group), and last everything is recorded
 * here in ONE transaction. Should GitHub fail part of the way, what it had already accepted is recorded, in
 * one transaction as well, so that what is written down never differs from what was written there; the rest
 * of the request is not applied, and the request answers `github_unavailable`.
 *
 * Only private repositories of accepted installations are taken. Removing a repository withdraws its idle
 * runners and lets a job in progress finish; a repository's own target goes when its last runner has; an
 * organization's group loses the member now.
 */
export async function changeServed(core: Core, change: ServedChange, by: string): Promise<ServeResult> {
  const result: ServeResult = { added: [], removed: [] };
  const unavailable = () => new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");

  // ── What can refuse the request ────────────────────────────────────────────
  const remove = [...new Set(change.remove)];
  if (change.add.some((item) => remove.includes(item.repoId))) {
    throw new AppError(400, "invalid_request", "A repository cannot be added and removed in the same request.");
  }
  const primary = getSettings(core.db).repo?.id;
  const leaving = new Map<string, number[]>();
  for (const repoId of remove) {
    const target = targetOfRepo(core.db, repoId);
    if (!target) throw new AppError(404, "not_served", "That repository is not served.");
    if (primary === repoId) {
      throw new AppError(409, "primary_repository", "This is the primary repository: the cloud switch, the budgets and the heartbeat act on it. Choose another primary repository first.");
    }
    leaving.set(target.id, [...(leaving.get(target.id) ?? []), repoId]);
  }
  // A repository is served through one installation: the one it was first served through.
  for (const item of change.add) {
    const through = targetOfRepo(core.db, item.repoId);
    if (through && through.installationId !== item.installationId) {
      throw new AppError(409, "already_served", "That repository is already served through another GitHub App installation. Stop serving it there first.");
    }
  }
  const fresh = change.add.filter((item, index) => !targetOfRepo(core.db, item.repoId) && change.add.findIndex((other) => other.repoId === item.repoId) === index);
  if (listServed(core.db).length - remove.length + fresh.length > SERVED_CEILING) {
    throw new AppError(409, "too_many_repositories", `This release serves at most ${SERVED_CEILING} repositories.`);
  }
  const usable = usableInstallations(core);
  const chosen: Array<{ installationId: number; repo: RepoInfo }> = [];
  const listings = new Map<number, RepoInfo[]>();
  for (const item of fresh) {
    const installation = usable.find((candidate) => candidate.id === item.installationId);
    if (!installation) throw new AppError(404, "unknown_installation", "That installation is not one this server uses.");
    if (!listings.has(item.installationId)) listings.set(item.installationId, await listOf(core, item.installationId));
    const repo = listings.get(item.installationId)!.find((candidate) => candidate.id === item.repoId);
    if (!repo) throw new AppError(404, "unknown_repository", "That repository is not one the GitHub App can reach.");
    if (!repo.private) throw new AppError(422, "repo_not_private", "Only private repositories are served.");
    chosen.push({ installationId: item.installationId, repo });
  }

  /** What is to be done for the repositories added through one installation. */
  interface Plan {
    base: Through;
    repos: RepoInfo[];
    /** `extend` an organization's group that exists; create a `group`; or one target for each of the `repositories`. */
    how: "extend" | "group" | "repositories";
    existing: Target | null;
    fallback: Target["fallbackReason"];
  }
  const plans: Plan[] = [];
  for (const [installationId, items] of Map.groupBy(chosen, (item) => item.installationId)) {
    const installation = getAccepted(core.db, installationId)!;
    const base = { appRef: core.credentials.appOf(installationId)!.id, installationId, account: installation.account, accountType: installation.accountType };
    const repos = items.map((item) => item.repo);
    if (installation.accountType !== "Organization") {
      plans.push({ base, repos, how: "repositories", existing: null, fallback: null });
      continue;
    }
    const existing = organizationTarget(core.db, installation.account);
    if (existing && existing.removeRequestedAt === null) {
      // The group is written with the token of the installation that created it, never with another App's.
      if (existing.installationId !== installationId) {
        throw new AppError(409, "already_served", `${installation.account} is already served through another GitHub App installation. Add its repositories through that one.`);
      }
      if (existing.holdCode !== null) throw new AppError(409, "target_held", "Put the organization's runner group back before adding a repository to it.");
      plans.push({ base, repos, how: "extend", existing, fallback: null });
      continue;
    }
    // Repositories of this organization already served one by one stay as they are: one way per organization at a time.
    // Told by the repository's owner: a repository of another account that is reached through this installation is not one of them.
    const alreadyFallback = listTargets(core.db).find((target) => target.kind === "repository" && sameAccount(target.account, installation.account) && target.fallbackReason !== null);
    plans.push({ base, repos, how: alreadyFallback ? "repositories" : "group", existing: null, fallback: alreadyFallback?.fallbackReason ?? null });
  }
  const targetsNeeded = () => plans.reduce((sum, plan) => sum + (plan.how === "extend" ? 0 : plan.how === "group" ? 1 : plan.repos.length), 0);
  const overCeiling = () => listTargets(core.db).length + targetsNeeded() > TARGET_CEILING;
  const tooManyTargets = () => new AppError(409, "too_many_targets", `This release serves at most ${TARGET_CEILING} targets.`);
  if (overCeiling()) throw tooManyTargets();
  // Read first: a group that was changed is not written over.
  for (const plan of plans) {
    if (plan.how === "extend" && !(await readGroup(core, plan.existing!.id, 0))) {
      throw new AppError(409, "target_held", "The organization's runner group could not be confirmed as Running Man left it. Nothing was added.");
    }
  }

  // ── Applying it ────────────────────────────────────────────────────────────
  /** What to record, in the order of the request: `accepted` once GitHub took the step's write, `local` when the step asks nothing of GitHub. */
  const accepted: Array<[number, Step]> = [];
  const local: Array<[number, Step]> = [];
  const record = (steps: Array<[number, Step]>) => {
    if (!steps.length) return;
    const now = core.clock.now();
    core.db.transaction(() => {
      for (const [, step] of steps.toSorted((a, b) => a[0] - b[0])) step(now);
    })();
    core.bus.publish();
    core.kick();
  };
  const add = (target: Target, repo: RepoInfo, now: number) => {
    addRepository(core.db, target.id, { id: repo.id, fullName: repo.fullName }, by, now);
    result.added.push({ repoId: repo.id, fullName: repo.fullName, targetId: target.id, kind: target.kind, fallback: target.fallbackReason });
  };
  const drop = (repoId: number, now: number) => {
    removeRepository(core.db, repoId, by, "operator", now);
    result.removed.push(repoId);
  };

  try {
    // New groups first: whether an organization lets one be created is only learnt by asking for it.
    const created: Array<{ plan: Plan; groupId: number }> = [];
    for (const [index, plan] of plans.entries()) {
      if (plan.how !== "group") continue;
      const group = await createGroup(core, plan.base.installationId, plan.base.account, plan.repos.map((repo) => repo.id));
      if (typeof group === "string") {
        // The plan does not offer runner groups, or the organization refuses: its repositories are served one by one instead.
        plan.how = "repositories";
        plan.fallback = group;
        if (!overCeiling()) continue;
        // That needs more targets than there is room for. Nothing has been recorded: the groups just created are taken away again.
        for (const { plan: other, groupId } of created) {
          const deleted = await core.github.deleteRunnerGroup(other.base.installationId, other.base.account, groupId);
          if (!deleted.ok) core.log.warn("runner_group_left_behind", { installationId: other.base.installationId, groupId });
        }
        accepted.length = 0;
        throw tooManyTargets();
      }
      created.push({ plan, groupId: group.id });
      accepted.push([
        index,
        (now) => {
          const target = createOrganizationTarget(core.db, plan.base, by, now);
          updateTarget(core.db, target.id, { runnerGroupId: group.id, runnerGroupName: group.name, groupWritten: plan.repos.map((repo) => repo.id) });
          for (const repo of plan.repos) add(getTarget(core.db, target.id)!, repo, now);
        },
      ]);
    }

    // Each existing group that loses or gains members is written once, with what it is to hold afterwards.
    const groups = new Set([...leaving.keys(), ...plans.filter((plan) => plan.how === "extend").map((plan) => plan.existing!.id)]);
    for (const targetId of groups) {
      const target = getTarget(core.db, targetId)!;
      const gone = leaving.get(targetId) ?? [];
      const index = plans.findIndex((plan) => plan.how === "extend" && plan.existing!.id === targetId);
      const added = index < 0 ? [] : plans[index]!.repos;
      // Removals are recorded before additions, in the order they were asked for.
      const order = index < 0 ? -1 : index;
      if (target.kind !== "organization") {
        local.push([order, (now) => (gone.forEach((repoId) => drop(repoId, now)), updateTarget(core.db, target.id, { removeRequestedAt: now }))]);
        continue;
      }
      const members = [...listRepositories(core.db, target.id).map((repo) => repo.repoId).filter((repoId) => !gone.includes(repoId)), ...added.map((repo) => repo.id)];
      const step: Step = (now) => {
        for (const repoId of gone) drop(repoId, now);
        for (const repo of added) add(target, repo, now);
        // An organization whose last repository went is drained, and its group deleted with it.
        updateTarget(core.db, target.id, members.length ? { groupWritten: members } : { removeRequestedAt: now });
        if (added.length) core.targets.groupReadAt.delete(target.id);
      };
      // A held group is not written to: what it should hold is written down for when it is put back.
      if (!members.length || (!added.length && (target.holdCode !== null || target.runnerGroupId === null))) {
        local.push([order, step]);
        continue;
      }
      const written = await core.github.setRunnerGroupRepositories(target.installationId, target.account, target.runnerGroupId!, members);
      if (!written.ok) throw unavailable();
      accepted.push([order, step]);
    }
  } catch (error) {
    // What GitHub took is recorded: what is written down never differs from what was written there.
    record(accepted);
    throw error;
  }

  for (const [index, plan] of plans.entries()) {
    if (plan.how !== "repositories") continue;
    local.push([
      index,
      (now) => {
        for (const repo of plan.repos) {
          const target = createRepositoryTarget(core.db, plan.base, { id: repo.id, fullName: repo.fullName }, by, now, plan.fallback);
          result.added.push({ repoId: repo.id, fullName: repo.fullName, targetId: target.id, kind: target.kind, fallback: target.fallbackReason });
        }
      },
    ]);
  }
  record([...accepted, ...local]);
  return result;
}

/** Targets being removed go once nothing of theirs is left; an organization's group is deleted with them. */
export async function settleTargets(core: Core): Promise<void> {
  const active = listActiveRunners(core.db);
  for (const target of listTargets(core.db)) {
    if (target.removeRequestedAt === null) continue;
    if (active.some((runner) => runner.targetId === target.id)) continue;
    const unretired = core.db.query("SELECT 1 FROM runners WHERE target_id = ? AND registration_retired IS NOT 1 LIMIT 1").get(target.id);
    if (unretired) continue;
    if (target.kind === "organization" && target.runnerGroupId !== null) {
      const deleted = await core.github.deleteRunnerGroup(target.installationId, target.account, target.runnerGroupId);
      // Not being able to delete it leaves an empty group nobody can use: said, and not waited for beyond ten minutes.
      if (!deleted.ok && core.clock.now() - target.removeRequestedAt < UNREACHABLE_AFTER_MS) continue;
      if (!deleted.ok) appendTargetEvent(core.db, target.id, "group_left_behind", core.clock.now(), null, { group: target.runnerGroupName });
    }
    updateTarget(core.db, target.id, { removedAt: core.clock.now() });
    appendTargetEvent(core.db, target.id, "removed", core.clock.now());
    core.targets.monitors.delete(target.id);
    core.targets.groupReadAt.delete(target.id);
    core.targets.checkWarned.delete(target.id);
    core.bus.publish();
  }
}

/** Puts an organization's group back as Running Man wrote it. Only ever on the operator's request. */
export async function restoreGroup(core: Core, targetId: string, by: string): Promise<void> {
  const target = getTarget(core.db, targetId);
  if (!target || target.removedAt !== null) throw new AppError(404, "unknown_target", "No such target.");
  if (target.kind !== "organization") throw new AppError(409, "not_a_group", "Only an organization's target has a runner group.");
  if (target.holdCode === null) throw new AppError(409, "not_held", "The runner group is as Running Man left it.");
  const members = listRepositories(core.db, target.id).map((repo) => repo.repoId);
  const { installationId, account: org } = target;
  const unavailable = () => new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");
  let groupId = target.runnerGroupId;
  const found = groupId === null ? null : await core.github.getRunnerGroup(installationId, org, groupId);
  if (found && !found.ok) throw unavailable();
  if (!found || found.value === null) {
    const created = await createGroup(core, installationId, org, members);
    if (typeof created === "string") throw new AppError(409, created, "GitHub does not let the App create a runner group in this organization.");
    groupId = created.id;
    updateTarget(core.db, target.id, { runnerGroupId: created.id, runnerGroupName: created.name });
  } else {
    const settings = await core.github.restoreRunnerGroup(installationId, org, groupId!);
    const written = settings.ok ? await core.github.setRunnerGroupRepositories(installationId, org, groupId!, members) : settings;
    if (!written.ok) throw unavailable();
  }
  const now = core.clock.now();
  updateTarget(core.db, target.id, { holdCode: null, holdDetail: null, holdSince: null, groupWritten: members });
  appendTargetEvent(core.db, target.id, "group_restored", now, by);
  core.targets.groupReadAt.delete(target.id);
  core.targets.groupAskedAt.delete(target.id);
  // Believed only once it has been read back.
  await readGroup(core, target.id, 0);
  core.bus.publish();
  core.kick();
}

/**
 * The primary repository's own target, kept in step with what `PUT /api/github/repo` chose while
 * nothing else is served: the repository 0.6.x connected is one served repository.
 */
export function syncPrimaryTarget(core: Pick<CoreDeps, "db" | "credentials" | "clock">, by: string): void {
  const { repo } = getSettings(core.db);
  const installationId = core.credentials.installationId();
  if (!repo || installationId === null) return;
  const now = core.clock.now();
  const current = targetOfRepo(core.db, repo.id);
  if (current) return;
  // The pool was drained before another repository could be chosen: the earlier target has nothing left.
  for (const target of listTargets(core.db)) {
    if (target.kind !== "repository" || target.installationId !== installationId) continue;
    for (const served of listRepositories(core.db, target.id)) removeRepository(core.db, served.repoId, by, "replaced", now);
    updateTarget(core.db, target.id, { removeRequestedAt: now, removedAt: now });
  }
  const installation = getAccepted(core.db, installationId);
  const app = core.credentials.appOf(installationId);
  if (!app) return;
  // The target's account is the repository's owner. The installation's account is only how it is reached.
  createRepositoryTarget(core.db, { appRef: app.id, installationId, account: installation?.account ?? "", accountType: installation?.accountType ?? null }, repo, by, now);
}

/** The place a runner was registered at, for every later question about it. */
export function placeOfRunner(core: Pick<CoreDeps, "db" | "credentials">, runner: Pick<Runner, "targetId" | "repoId" | "repoFullName">): Where | null {
  if (runner.targetId === null) return null;
  const target = getTarget(core.db, runner.targetId);
  if (!target) return null;
  if (target.kind === "organization") return placeOfTarget(core, target);
  // The primary repository's runners are asked about as 0.6.x asked: by the repository's name alone.
  if (isPrimaryTarget(core, target)) return null;
  const served = core.db.query<{ repo_full_name: string }, [number]>("SELECT repo_full_name FROM target_repositories WHERE repo_id = ? ORDER BY added_at DESC LIMIT 1").get(runner.repoId);
  return { kind: "repository", installationId: target.installationId, repoFullName: served?.repo_full_name ?? runner.repoFullName };
}

export type { Bus };
