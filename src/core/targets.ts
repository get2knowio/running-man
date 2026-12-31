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
import { DEFAULT_MIN } from "../../shared/allocation";
import { differenceText, groupDifferences, groupName, mergedLimits, type GroupMoveState, type TargetState } from "../../shared/targets";
import { getAccepted, listAccepted } from "../db/installations";
import { appendRunnerEvent } from "../db/events";
import { getRunner, isTerminal, listActiveRunners, updateRunner, type Runner } from "../db/runners";
import { appendScaleSetEvent, listScaleSets, updateScaleSet } from "../db/scale-sets";
import { ownsRegistration } from "../../shared/reconcile";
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
  repositoryTargetsOf,
  sameAccount,
  SERVED_CEILING,
  TARGET_CEILING,
  targetOfRepo,
  updateTarget,
  writeObserver,
  type ServedRepository,
  type Target,
  type Through,
} from "../db/targets";
import { ORG_RUNNERS_PERMISSION, placeKey, type GitHubRefusal, type ListedRunner, type Place, type RepoInfo, type Where } from "../github/client";
import { createAccessMonitor, type AccessMonitor } from "./access";
import { AppError, type Core, type CoreDeps, type Bus } from "./context";
import { LIST_LOG_EVERY_MS, listPlace, type ListingTrouble, type PlaceListing } from "./listing";
import { placeOf, retireRegistration } from "./lifecycle";
import { errorMessage } from "./log";
import { createRequestBudget, type RequestBudget } from "./request-budget";
import type { ObserverMemory } from "./job-observer";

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
  observers: Map<number, ObserverMemory>;
  /**
   * The name of each job that is queued or running, by job id, from the listing the observer already reads. In
   * memory only: after a restart a name is back when its run is listed again, and a job that has ended has none.
   */
  jobNames: Map<number, string>;
  /** Places whose runner listing GitHub refused or did not answer: when each is asked again (src/core/listing.ts). */
  listings: Map<string, ListingTrouble>;
  /** GitHub's last list of each place but the primary repository, for the counts of a host. */
  listed: Map<string, { at: number; runners: ListedRunner[] }>;
  /** When a target's check was last logged as failed, and with what: said on change and then slowly, not every minute. */
  checkWarned: Map<string, { at: number; error: string }>;
  /** Requests that change what is served, or a runner group, are applied one at a time. */
  queue: Promise<unknown>;
  /** When the registrations of a target that is being removed were last asked about (`settleTargets`). */
  settleAskedAt: Map<string, number>;
}

export const createTargetsRuntime = (): TargetsRuntime => ({
  monitors: new Map(),
  groupReadAt: new Map(),
  groupAskedAt: new Map(),
  moves: new Map(),
  budgets: new Map(),
  observers: new Map(),
  jobNames: new Map(),
  listings: new Map(),
  listed: new Map(),
  checkWarned: new Map(),
  queue: Promise.resolve(),
  settleAskedAt: new Map(),
});

/** One at a time: two requests never decide on the same targets, or create a runner group each for one organization. */
export function serialTargets<T>(core: Core, run: () => Promise<T>): Promise<T> {
  const next = core.targets.queue.then(run, run);
  core.targets.queue = next.catch(() => {});
  return next;
}

/** The request budget of an installation: the primary repository's is the one 0.6.x had. */
export function budgetOf(core: Core, installationId: number): RequestBudget {
  if (installationId === core.credentials.installationId()) return core.requests;
  let budget = core.targets.budgets.get(installationId);
  if (!budget) core.targets.budgets.set(installationId, (budget = createRequestBudget(core.clock)));
  return budget;
}

/**
 * Whether a target is the primary repository's own repository-level target: the one 0.6.x called "the
 * connected repository", whose runners are asked about by the repository's name alone and whose access is
 * `core.access`. A primary repository that is a member of its organization's runner group (0.8.2) has no
 * such target: its runners are the group's, and "primary" is then only which repository the cloud switch,
 * the budgets, reported spend, the heartbeat and the availability card act on (`settings.repo`).
 */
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
  // The primary repository is never left without a target: the cloud switch, the budgets and the heartbeat go on
  // acting on it, and with no target at all the pool would serve it as if nothing else had ever been set up. Out of
  // the group, it is a repository served on its own again, as before it joined: its row says what is wrong with it,
  // nothing is registered for it while that lasts, and it joins a group again only when the operator asks.
  if (target && getSettings(core.db).repo?.id === repoId) {
    const own = createRepositoryTarget(core.db, { appRef: target.appRef, installationId: target.installationId, account: target.account, accountType: target.accountType }, { id: repoId, fullName: served.fullName }, "system", now);
    appendTargetEvent(core.db, own.id, "left_group", now, null, { repoId, from: target.id, reason });
  }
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

const holdsOrgRunners = (permissions: Record<string, string> | undefined): boolean =>
  permissions?.[ORG_RUNNERS_PERMISSION] === "write" || permissions?.[ORG_RUNNERS_PERMISSION] === "admin";

/**
 * Whether an installation holds the permission a runner group needs, as GitHub last listed its installations:
 * the listing Settings shows, asked for again every ten minutes (`cloudTick`) and whenever Settings is opened.
 * So the row and Settings say the same. Null: not listed yet.
 */
export function orgRunnersGranted(core: Pick<Core, "cloud">, installationId: number): boolean | null {
  const listed = core.cloud.installations?.list.find((installation) => installation.id === installationId);
  return listed ? holdsOrgRunners(listed.permissions) : null;
}

/**
 * What the row of a repository served on its own offers (0.8.2): moving it, with the organization's other such
 * repositories, into the organization's runner group. Null where that does not apply: a personal account, a
 * repository reached through another account's installation, a paused or leaving row, or an organization of
 * which only this one repository is served (a lone repository stays as 0.6.x served it). Asks nothing.
 */
export function groupMoveOf(core: Pick<Core, "db" | "cloud">, target: Target): { state: GroupMoveState; repositories: string[]; group: string | null } | null {
  if (target.kind !== "repository" || target.accountType !== "Organization") return null;
  const installation = getAccepted(core.db, target.installationId);
  if (!installation) return null;
  const candidates = repositoryTargetsOf(core.db, installation);
  if (!candidates.some((candidate) => candidate.id === target.id)) return null;
  const existing = organizationTarget(core.db, installation.account);
  const group = existing && existing.removeRequestedAt === null && existing.installationId === installation.id ? existing : null;
  // A group on its way out, or one written through another installation, is not one to join, and none can be created beside it.
  if (existing && !group) return null;
  if (!group && candidates.length < 2) return null;
  const repositories = candidates.flatMap((candidate) => listRepositories(core.db, candidate.id).map((repo) => repo.fullName));
  const reasons = new Set(candidates.map((candidate) => candidate.fallbackReason));
  const state: GroupMoveState = group
    ? "ready"
    : reasons.has("permission_missing")
      ? orgRunnersGranted(core, installation.id) === true
        ? "ready"
        : "permission_missing"
      : reasons.has("group_refused")
        ? "group_refused"
        : "ready";
  return { state, repositories, group: group?.runnerGroupName ?? null };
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
  /** Repositories that were served on their own and are members of their organization's runner group now (0.8.2). */
  moved: Array<{ repoId: number; fullName: string; targetId: string; from: string }>;
  /** Organizations whose runner group could not be had: their repositories are served on their own, as before. */
  refused: Array<{ account: string; reason: NonNullable<Target["fallbackReason"]> }>;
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
  /** Installations on organizations whose repositories served on their own are to join the organization's runner group (0.8.2). */
  regroup?: number[];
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
 *
 * One way per organization (0.8.2): whenever a request creates or extends an organization's runner group,
 * the organization's repositories that are served on their own through the same installation join it, the
 * primary repository like any other. Each such repository becomes a member in the same transaction that
 * records the group; its own target is left with no repository and goes as a removed one does: its idle
 * runners are withdrawn, a job in progress finishes on the runner that has it, and the pool registers the
 * group's runners. When the group cannot be had, every repository stays as it was, with the reason.
 */
export async function changeServed(core: Core, change: ServedChange, by: string): Promise<ServeResult> {
  const result: ServeResult = { added: [], removed: [], moved: [], refused: [] };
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
      throw new AppError(409, "primary_repository", "The cloud switch is kept in this repository, and the budgets and the heartbeat still act on it alone. Stop serving it last, or keep the cloud switch in another repository first (Settings).");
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

  /** A repository served on its own that is to become a member of its organization's group. */
  interface Joining {
    from: Target;
    served: ServedRepository;
    repo: RepoInfo;
  }
  /** What is to be done for the repositories added through one installation. */
  interface Plan {
    base: Through;
    repos: RepoInfo[];
    /** `extend` an organization's group that exists; create a `group`; or one target for each of the `repositories`. */
    how: "extend" | "group" | "repositories";
    existing: Target | null;
    fallback: Target["fallbackReason"];
    /** The organization's repositories served on their own, which join the group this plan creates or extends. */
    joining: Joining[];
  }
  const plans: Plan[] = [];
  const through = Map.groupBy(chosen, (item) => item.installationId);
  for (const installationId of new Set(change.regroup ?? [])) {
    if (!usable.some((candidate) => candidate.id === installationId) || !core.credentials.appOf(installationId)) {
      throw new AppError(404, "unknown_installation", "That installation is not one this server uses.");
    }
    if (!through.has(installationId)) through.set(installationId, []);
  }
  for (const [installationId, items] of through) {
    const installation = getAccepted(core.db, installationId)!;
    const base = { appRef: core.credentials.appOf(installationId)!.id, installationId, account: installation.account, accountType: installation.accountType };
    const repos = items.map((item) => item.repo);
    if (installation.accountType !== "Organization") {
      if (repos.length) plans.push({ base, repos, how: "repositories", existing: null, fallback: null, joining: [] });
      continue;
    }
    // Told by the repository's owner: a repository of another account that is reached through this installation is not one of them.
    // Only what GitHub lists now as a private repository of this installation joins: anything else has its own trouble, and keeps its row.
    const own = repositoryTargetsOf(core.db, installation);
    if (own.length && !listings.has(installationId)) listings.set(installationId, await listOf(core, installationId));
    const joining = own.flatMap((from): Joining[] => {
      const served = listRepositories(core.db, from.id)[0];
      const repo = served && listings.get(installationId)!.find((candidate) => candidate.id === served.repoId);
      return served && repo?.private && !remove.includes(served.repoId) ? [{ from, served, repo }] : [];
    });
    const existing = organizationTarget(core.db, installation.account);
    if (existing && existing.removeRequestedAt === null) {
      // The group is written with the token of the installation that created it, never with another App's.
      if (existing.installationId !== installationId) {
        throw new AppError(409, "already_served", `${installation.account} is already served through another GitHub App installation. Add its repositories through that one.`);
      }
      if (existing.holdCode !== null) throw new AppError(409, "target_held", "Put the organization's runner group back before adding a repository to it.");
      if (repos.length + joining.length) plans.push({ base, repos, how: "extend", existing, fallback: null, joining });
      continue;
    }
    // A group is for two repositories or more, or for a repository that is not served yet: one served alone stays as it is.
    if (!repos.length && joining.length < 2) continue;
    // The organization's earlier group is still on its way out, and an organization has one target at a time: a second
    // one could not be recorded, and the group created for it at GitHub would be left there with no record of it.
    if (existing) {
      throw new AppError(409, "target_removing", `The runner group ${installation.account} had is still on its way out. Try again once its row has gone from the dashboard.`);
    }
    plans.push({ base, repos, how: "group", existing: null, fallback: null, joining });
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
  /**
   * A repository served on its own becomes a member of the group. What was observed of it goes with it; its own
   * target keeps its events and its runners' records, serves nothing more, and is removed once its last runner has gone.
   */
  const join = (group: Target, { from, served, repo }: Joining, now: number) => {
    removeRepository(core.db, served.repoId, by, "moved_to_group", now);
    addRepository(core.db, group.id, { id: repo.id, fullName: repo.fullName }, by, now);
    writeObserver(core.db, repo.id, { observerCompleteSince: served.observerCompleteSince, observerBehindSince: served.observerBehindSince, observerSweptTo: served.observerSweptTo });
    updateTarget(core.db, from.id, { removeRequestedAt: now });
    appendTargetEvent(core.db, from.id, "moved_to_group", now, by, { repoId: repo.id, to: group.id, min: from.min, max: from.max, fallback: from.fallbackReason });
    appendTargetEvent(core.db, group.id, "repository_moved_in", now, by, { repoId: repo.id, from: from.id });
    core.targets.monitors.delete(from.id);
    result.moved.push({ repoId: repo.id, fullName: repo.fullName, targetId: group.id, from: from.id });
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
      const members = [...plan.joining.map((item) => item.repo.id), ...plan.repos.map((repo) => repo.id)];
      const group = await createGroup(core, plan.base.installationId, plan.base.account, members);
      if (typeof group === "string") {
        // The plan does not offer runner groups, or the organization refuses: its repositories are served one by one instead.
        plan.how = "repositories";
        plan.fallback = group;
        result.refused.push({ account: plan.base.account, reason: group });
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
          updateTarget(core.db, target.id, { runnerGroupId: group.id, runnerGroupName: group.name, groupWritten: members });
          if (plan.joining.length) {
            // The stricter of what the rows it replaces were given, and their place in the order (shared/targets.ts).
            const limits = mergedLimits([...plan.joining.map((item) => item.from), ...(plan.repos.length ? [{ min: DEFAULT_MIN, max: null }] : [])]);
            updateTarget(core.db, target.id, { ...limits, position: Math.min(...plan.joining.map((item) => item.from.position)) });
            appendTargetEvent(core.db, target.id, "limits_merged", now, by, { ...limits, from: plan.joining.map((item) => ({ target: item.from.id, min: item.from.min, max: item.from.max })) });
          }
          for (const item of plan.joining) join(getTarget(core.db, target.id)!, item, now);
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
      const joining = index < 0 ? [] : plans[index]!.joining;
      // Removals are recorded before additions, in the order they were asked for.
      const order = index < 0 ? -1 : index;
      if (target.kind !== "organization") {
        local.push([order, (now) => (gone.forEach((repoId) => drop(repoId, now)), updateTarget(core.db, target.id, { removeRequestedAt: now }))]);
        continue;
      }
      const members = [
        ...listRepositories(core.db, target.id).map((repo) => repo.repoId).filter((repoId) => !gone.includes(repoId)),
        ...joining.map((item) => item.repo.id),
        ...added.map((repo) => repo.id),
      ];
      const grows = added.length + joining.length > 0;
      const step: Step = (now) => {
        for (const repoId of gone) drop(repoId, now);
        // A group that exists keeps its own minimum and maximum: what the rows that join it had is in their events.
        for (const item of joining) join(target, item, now);
        for (const repo of added) add(target, repo, now);
        // An organization whose last repository went is drained, and its group deleted with it.
        updateTarget(core.db, target.id, members.length ? { groupWritten: members } : { removeRequestedAt: now });
        if (grows) core.targets.groupReadAt.delete(target.id);
      };
      // A held group is not written to: what it should hold is written down for when it is put back.
      if (!members.length || (!grows && (target.holdCode !== null || target.runnerGroupId === null))) {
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
        // Why the organization's repositories are served on their own is what GitHub said this time.
        for (const { from } of plan.joining) {
          if (from.fallbackReason === null || from.fallbackReason === plan.fallback || plan.fallback === null) continue;
          updateTarget(core.db, from.id, { fallbackReason: plan.fallback });
          appendTargetEvent(core.db, from.id, "group_not_possible", now, by, { reason: plan.fallback, was: from.fallbackReason });
        }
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

/**
 * Whether every registration of a target that is being removed, and has no runner left that has not ended, is
 * recorded as removed. One that is not (GitHub did not answer when its runner ended, or the record is older than
 * such records) is asked about here, since nothing else would ask again and the row would stay for good: against
 * the listing of its own place, at most once a minute for each target. Listed: removed there. Not listed: it is gone.
 * A place GitHub refuses or does not answer for says nothing, and the row waits for it.
 */
async function registrationsSettled(core: Core, target: Target): Promise<boolean> {
  const open = () => core.db.query<{ id: string }, [string]>("SELECT id FROM runners WHERE target_id = ? AND registration_retired IS NOT 1").all(target.id);
  if (!open().length) return true;
  const now = core.clock.now();
  const asked = core.targets.settleAskedAt.get(target.id);
  if (asked !== undefined && now - asked < GROUP_WATCH_MS) return false;
  core.targets.settleAskedAt.set(target.id, now);
  const listings = new Map<string, PlaceListing>();
  for (const { id } of open()) {
    const runner = getRunner(core.db, id);
    if (!runner || !isTerminal(runner.state)) return false;
    const place = placeOf(core, runner);
    const key = placeKey(place);
    if (!listings.has(key)) listings.set(key, await listPlace(core, place));
    const listing = listings.get(key)!;
    // What changed since the listing was asked for, the next one tells.
    if (!listing.ok || runner.updatedAt > listing.at) continue;
    const record = { name: runner.name, githubRunnerId: runner.githubRunnerId, claimed: runner.launchClaimedAt !== null, scaleSet: runner.scaleSetId !== null };
    if (listing.runners.some((entry) => ownsRegistration(entry, [record]) !== null)) {
      await retireRegistration(core, id);
      continue;
    }
    updateRunner(core.db, id, { registrationRetired: true }, core.clock.now());
    appendRunnerEvent(core.db, id, "cleanup_registration", core.clock.now(), { retired: true, reason: "not_listed" });
  }
  return !open().length;
}

/** Targets being removed go once nothing of theirs is left; an organization's group is deleted with them. */
export async function settleTargets(core: Core): Promise<void> {
  const active = listActiveRunners(core.db);
  for (const target of listTargets(core.db)) {
    if (target.removeRequestedAt === null) continue;
    if (active.some((runner) => runner.targetId === target.id)) continue;
    if (!(await registrationsSettled(core, target))) continue;
    // Its scale sets go first (review finding S5). A scale set lives in the organization's runner group: deleting the
    // group under it would leave it at GitHub with nobody listening, in whatever group GitHub then puts it. So each
    // is asked to be removed, and the group is deleted only when none is left. What is asked is written down, so a
    // restart goes on from it; how long it has taken is said on the scale set's row and at the top of the home page.
    const sets = listScaleSets(core.db).filter((set) => set.targetId === target.id);
    if (sets.length > 0 && core.scaleSetPort) {
      for (const set of sets) {
        if (set.removeRequestedAt !== null) continue;
        updateScaleSet(core.db, set.id, { removeRequestedAt: core.clock.now() });
        appendScaleSetEvent(core.db, set.id, "remove_requested", core.clock.now(), null, { because: "organization_removed", force: true });
        core.log.info("scale_set_remove_requested", { scaleSetId: set.id, because: "organization_removed" });
        core.bus.publish();
      }
      continue;
    }
    // Scale sets switched off with some recorded: they cannot be removed from here, and the group they are in is not
    // deleted under them. The organization goes; the group and the scale sets stay at GitHub, and that is said.
    const keepGroup = sets.length > 0;
    if (keepGroup) appendTargetEvent(core.db, target.id, "group_left_behind", core.clock.now(), null, { group: target.runnerGroupName, because: "scale_sets_left" });
    if (!keepGroup && target.kind === "organization" && target.runnerGroupId !== null) {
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
    core.targets.settleAskedAt.delete(target.id);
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
 * `POST /api/targets/:id/group/move` (0.8.2): the repository of this row, and with it every repository of the
 * same organization that is served on its own, becomes a member of the organization's ONE runner group: the
 * group that exists, or a new one, restricted to exactly those repositories and closed to public ones. Only
 * ever on the operator's request. Safe to ask again: what has moved is not a row of its own any more, and
 * what GitHub refused left everything as it was.
 */
export async function moveToGroup(core: Core, targetId: string, by: string): Promise<ServeResult> {
  const target = getTarget(core.db, targetId);
  if (!target || target.removedAt !== null) throw new AppError(404, "unknown_target", "No such target.");
  if (target.kind !== "repository") throw new AppError(409, "already_in_group", "These repositories are served from the organization's runner group already.");
  if (target.removeRequestedAt !== null) throw new AppError(409, "target_removing", "This row is on its way out: its repository is served elsewhere or no longer served.");
  if (target.pausedAt !== null) throw new AppError(409, "target_paused", "This repository is paused. Resume it first: a member of a runner group is served with the group.");
  const installation = getAccepted(core.db, target.installationId);
  if (!installation || installation.accountType !== "Organization" || !sameAccount(installation.account, target.account)) {
    throw new AppError(409, "not_an_organization", "Only a repository of an organization, reached through a GitHub App installed on that organization, can be served from a runner group.");
  }
  const existing = organizationTarget(core.db, installation.account);
  if (!(existing && existing.removeRequestedAt === null) && repositoryTargetsOf(core.db, installation).length < 2) {
    throw new AppError(409, "nothing_to_move", "Only this one repository of the organization is served, and one repository is served on its own. A runner group is used once a second one is served.");
  }
  const result = await changeServed(core, { add: [], remove: [], regroup: [installation.id] }, by);
  const refused = result.refused[0];
  if (refused) {
    throw new AppError(
      409,
      refused.reason,
      refused.reason === "permission_missing"
        ? `${installation.account} has not granted the GitHub App the organization permission “Self-hosted runners: Read and write”, as GitHub says now. Nothing was changed.`
        : `GitHub refused to create a runner group in ${installation.account}. Nothing was changed: its repositories are served on their own as before.`
    );
  }
  if (!result.moved.length) throw new AppError(409, "nothing_to_move", "GitHub does not list these repositories as private repositories the App can reach, so nothing was moved.");
  core.log.info("moved_to_group", { targetId: result.moved[0]!.targetId, repositories: result.moved.length });
  return result;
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
  const alone = listServed(core.db).length <= 1;
  for (const target of listTargets(core.db)) {
    if (target.kind === "organization") {
      // The one repository that was served was the last member of its organization's group (0.8.2): the group goes
      // as any emptied group does, deleted at GitHub once nothing of its runners is left.
      if (!alone || target.removeRequestedAt !== null) continue;
      for (const served of listRepositories(core.db, target.id)) removeRepository(core.db, served.repoId, by, "replaced", now);
      updateTarget(core.db, target.id, { removeRequestedAt: now });
      continue;
    }
    if (target.installationId !== installationId) continue;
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
