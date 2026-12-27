/**
 * The availability heartbeat (0.6.0). While it is on, and only while a runner on at least one host can
 * really take a job, it dispatches the one named workflow of the connected repository about once an
 * interval, so that a router there has recent, positive evidence that the self-hosted runners are alive.
 *
 * Which hosts count: all of them, or, when the setting names the label the workflow's job asks for,
 * those whose runners are registered with that label. One host that is in contact, started, not held
 * and not being reconciled, with an idle runner, is enough; the others may be drained or away.
 *
 * It asks GitHub little: two listings and one dispatch an interval when all is well (and the default
 * branch before a dispatch, when the ref was left empty), and nothing at all
 * while no runner could take the workflow. It dispatches no other workflow, re-runs and cancels nothing.
 */
import {
  HEARTBEAT_INTERVAL_DEFAULT,
  HEARTBEAT_STOPS,
  branchOfRef,
  heartbeatReasonText,
  isValidHeartbeatLabel,
  isValidInterval,
  isValidRef,
  isValidWorkflowFile,
  type HeartbeatReason,
  type HeartbeatSetting,
  type HeartbeatView,
} from "../../shared/heartbeat";
import { containsLabels, type PermissionStatus } from "../../shared/cloud";
import type { OwnReason } from "../../shared/cloud-view";
import { latestHeartbeat, saveHeartbeat, saveHeartbeatBranch } from "../db/heartbeat";
import type { GitHubFailure } from "../github/client";
import { connectedRepo } from "./cloud-switch";
import { hostAvailability, nearest, type PoolFacts } from "./cloud-view";
import { AppError, freshHeartbeat, type Core } from "./context";
import { permissionsInUse, refreshInstallations } from "./installations";

const MINUTE_MS = 60_000;
/** How long after a dispatch its run is looked at. A heartbeat is one echo: a minute is enough for a runner to take it and finish. */
export const FOLLOW_UP_MS = MINUTE_MS;
/** The first wait after a failed request; each further failure doubles it, up to the longest. */
export const RETRY_MIN_MS = MINUTE_MS;
export const RETRY_MAX_MS = 60 * MINUTE_MS;
/** While the newest run has not finished it is looked at again this many times an interval, and no more often than once a minute. */
const RECHECKS_PER_INTERVAL = 5;
/** How many answers of "not found" in a row, with no request answered in between, it takes to believe that the workflow is not there. */
export const NOT_FOUND_TO_STOP = 2;
/** The one event a dispatch starts a run with. A run of any other event was not started by Running Man. */
const DISPATCH_EVENT = "workflow_dispatch";

/** The setting of the connected repository; null when none was saved for it. */
export function heartbeatSetting(core: Core): HeartbeatSetting | null {
  const repo = connectedRepo(core);
  const stored = latestHeartbeat(core.db);
  if (!repo || !stored || stored.repoId !== repo.id) return null;
  const { repoId: _repoId, ...setting } = stored;
  return setting;
}

/** "Actions: Read and write" for the installation in use, as GitHub last listed it; null until it has. */
function permission(core: Core): PermissionStatus | null {
  return permissionsInUse(core)?.find((entry) => entry.group === "heartbeat")?.status ?? null;
}

interface Standing {
  reason: HeartbeatReason | null;
  /** Every host that counts has this same reason; false when it is only the nearest host's. */
  everyHost: boolean;
}

const CLEAR: Standing = { reason: null, everyHost: true };

/**
 * Whether a runner on some host can take the heartbeat, from the hosts as they stand. With a label,
 * only the offerings registered with it count: a host that does not carry it cannot take the job,
 * however idle it is. One host that can is enough; when none can, the reason is that of the host
 * nearest to it, so that the line names one thing however many hosts there are.
 */
export function hostsStanding(pool: PoolFacts, label: string | null): Standing {
  if (pool.hosts.length === 0) return { reason: "not_paired", everyHost: true };
  const each = pool.hosts.flatMap((host) => {
    if (label === null) return [hostAvailability(host)];
    const carrying = host.offerings.filter((o) => o.known && o.withdrawnAt === null && containsLabels(o.labels, [label])).map((o) => o.offering);
    return carrying.length ? [hostAvailability(host, new Set(carrying))] : [];
  });
  if (each.length === 0) return { reason: "label_unmatched", everyHost: true };
  if (each.some((host) => host.canTakeWork)) return CLEAR;
  const reasons = each.map((host) => host.reason);
  const reason: OwnReason = nearest(reasons) ?? "all_busy";
  return { reason, everyHost: reasons.every((one) => one === reason) };
}

/**
 * What stands in the way without asking GitHub anything: the permission as GitHub last listed it,
 * then whether a runner on some host can take a job, from the hosts as they stand.
 */
function localReason(core: Core, pool: PoolFacts, label: string | null): Standing {
  const granted = permission(core);
  // Known to be missing. This one clears by itself, when GitHub lists the permission as granted.
  if (granted !== null && granted !== "granted") return { reason: "permission_missing", everyHost: true };
  return hostsStanding(pool, label);
}

function say(core: Core, reason: HeartbeatReason | null): void {
  const runtime = core.heartbeat;
  if (runtime.reason === reason) return;
  runtime.reason = reason;
  // One line when the reason changes, not one a tick.
  if (reason === null) core.log.info("heartbeat_clear");
  else core.log[HEARTBEAT_STOPS.includes(reason) ? "warn" : "info"]("heartbeat_not_dispatching", { reason });
  core.bus.publish();
}

function wait(core: Core, reason: HeartbeatReason | null, until: number): void {
  core.heartbeat.nextCheckAt = until;
  core.heartbeat.waitReason = reason;
  say(core, reason);
}

function stop(core: Core, reason: HeartbeatReason): void {
  core.heartbeat.stopped = reason;
  say(core, reason);
}

/** A look that GitHub answered, or a dispatch it took: the next failure starts its wait from a minute, and counts as the first. */
function answered(core: Core): void {
  core.heartbeat.retryMs = 0;
  core.heartbeat.notFound = 0;
}

/**
 * A request that did not succeed. The rule: it stops, until an operator acts, only on what GitHub has
 * said in a way that leaves no doubt, and waits on everything else, each wait twice the last up to an hour.
 *
 * - 422 on the dispatch: the workflow has no `workflow_dispatch` trigger on the ref, or the ref does not
 *   exist. GitHub does not answer so by accident. It stops.
 * - 404 with a credential GitHub accepted: the workflow file is not there, or the App may not read the
 *   repository. GitHub also answers so for a moment now and then, so one such answer is only waited on;
 *   `NOT_FOUND_TO_STOP` in a row, with no look or dispatch going through in between, stop it.
 * - 401, or no token for the installation (suspended or removed): a matter of the credential, not of the
 *   workflow. It never stops for it: it says so, goes on asking, and resumes when the installation is restored.
 * - 403 that is no rate limit: the installations are listed afresh. Listed without "Actions: Read and
 *   write", the permission is known to be missing: that is the standing reason from then on, without a
 *   request, and it clears by itself when GitHub lists the permission. Listed with it, the refusal is
 *   taken as passing and waited on.
 * - A rate limit, a 5xx, or no answer: waited on.
 */
async function failed(core: Core, refusal: { failure: GitHubFailure | "not_dispatchable"; credential?: true }, now: number): Promise<void> {
  const runtime = core.heartbeat;
  const { failure } = refusal;
  if (failure === "not_dispatchable") return stop(core, "not_dispatchable");
  const notFound = failure === "gone" && !refusal.credential;
  runtime.notFound = notFound ? runtime.notFound + 1 : 0;
  if (runtime.notFound >= NOT_FOUND_TO_STOP) return stop(core, "workflow_missing");
  if (failure === "not_permitted") await refreshInstallations(core, true);
  runtime.retryMs = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, runtime.retryMs * 2));
  const reason: HeartbeatReason =
    failure === "rate_limited" ? "rate_limited" : notFound ? "workflow_unconfirmed" : failure === "gone" ? "credential_refused" : failure === "not_permitted" ? "access_refused" : "github_unreachable";
  wait(core, reason, now + runtime.retryMs);
}

/** One step, on every reconciler tick. Most ticks make no request. */
export async function heartbeatTick(core: Core, pool: () => PoolFacts): Promise<void> {
  const repo = connectedRepo(core);
  const setting = heartbeatSetting(core);
  const runtime = core.heartbeat;
  if (!repo || !setting?.enabled) {
    if (runtime.reason !== null || runtime.stopped !== null || runtime.nextCheckAt !== 0) {
      Object.assign(runtime, freshHeartbeat(), { lastDispatchedAt: runtime.lastDispatchedAt });
      core.bus.publish();
    }
    return;
  }
  const now = core.clock.now();

  // Stopped by what GitHub answered: it does not ask again until an operator saves the setting or says "Try again".
  if (runtime.stopped !== null) return;
  const local = localReason(core, pool(), setting.label).reason;
  if (local !== null) return say(core, local);

  if (now < runtime.nextCheckAt) return say(core, runtime.waitReason);

  /**
   * GitHub takes its time to answer, and the setting may be saved meanwhile: turned off, or pointed at
   * another file, ref, label or repository. What this tick read then belongs to a setting that no longer
   * stands. It drops it, touches nothing, and above all dispatches nothing; the next tick starts afresh.
   */
  const superseded = () => {
    const current = heartbeatSetting(core);
    return (
      connectedRepo(core)?.id !== repo.id ||
      current?.enabled !== true ||
      current.workflow !== setting.workflow ||
      current.ref !== setting.ref ||
      current.refIsDefault !== setting.refIsDefault ||
      current.intervalMinutes !== setting.intervalMinutes ||
      current.label !== setting.label
    );
  };

  if (!core.requests.charge("heartbeat")) return wait(core, "request_budget", now + MINUTE_MS);
  const intervalMs = setting.intervalMinutes * MINUTE_MS;
  const newest = await core.github.listWorkflowRuns(repo.fullName, setting.workflow, { branch: setting.ref });
  if (superseded()) return;
  if (!newest.ok) return failed(core, newest, now);
  runtime.checkedAt = now;
  const run = newest.value[0] ?? null;
  // Never two at once: a run that is waiting or running is the heartbeat still under way.
  if (run && run.status !== "completed") {
    answered(core);
    return wait(core, "run_in_progress", now + Math.max(MINUTE_MS, intervalMs / RECHECKS_PER_INTERVAL));
  }
  let success = run?.conclusion === "success" ? run : null;
  if (run && !success) {
    // The newest run did not succeed: what counts is the newest one that did.
    if (!core.requests.charge("heartbeat")) return wait(core, "request_budget", now + MINUTE_MS);
    const succeeded = await core.github.listWorkflowRuns(repo.fullName, setting.workflow, { branch: setting.ref, status: "success" });
    if (superseded()) return;
    if (!succeeded.ok) return failed(core, succeeded, now);
    success = succeeded.value[0] ?? null;
  }
  if (runtime.lastSuccessAt !== (success?.updatedAt ?? null)) {
    runtime.lastSuccessAt = success?.updatedAt ?? null;
    core.bus.publish();
  }
  // Recent enough: look again when it no longer is. And never two dispatches inside one interval, whatever
  // became of the first. This server's own last dispatch is kept in memory only, so after a restart the
  // newest run stands in for it: a run that a dispatch started, whatever its conclusion, may be this
  // server's own. A failed run is still no evidence of life: it only says when the last attempt was.
  const lastAttemptAt = Math.max(runtime.lastDispatchedAt ?? 0, run?.event === DISPATCH_EVENT ? run.createdAt : 0);
  const dueAt = Math.max(success ? success.createdAt + intervalMs : 0, lastAttemptAt === 0 ? 0 : lastAttemptAt + intervalMs);
  if (now < dueAt) {
    answered(core);
    return wait(core, run && run.conclusion !== "success" ? "last_run_failed" : null, dueAt);
  }

  if (setting.refIsDefault) {
    // The ref was left empty: the default branch, as GitHub names it now. One request before each dispatch.
    if (!core.requests.charge("heartbeat")) return wait(core, "request_budget", now + MINUTE_MS);
    const branch = await core.github.getDefaultBranch(repo.fullName);
    if (superseded()) return;
    if (!branch.ok) return failed(core, branch, now);
    if (branch.value !== setting.ref && isValidRef(branch.value)) {
      // Renamed, or another branch was made the default. The setting follows it, and nothing is dispatched
      // on the old name; the next tick reads the runs on the new one and dispatches there if it is due.
      saveHeartbeatBranch(core.db, { ...setting, repoId: repo.id }, branch.value, now);
      core.log.info("heartbeat_default_branch_followed");
      core.bus.publish();
      return wait(core, null, now);
    }
  }

  if (!core.requests.charge("heartbeat")) return wait(core, "request_budget", now + MINUTE_MS);
  const dispatched = await core.github.dispatchWorkflow(repo.fullName, setting.workflow, setting.ref);
  if (superseded()) {
    // Saved while the dispatch itself was on its way. It may have started a run: no other inside the interval.
    if (dispatched.ok) runtime.lastDispatchedAt = now;
    return;
  }
  if (!dispatched.ok) return failed(core, dispatched, now);
  answered(core);
  runtime.lastDispatchedAt = now;
  core.log.info("heartbeat_dispatched", { intervalMinutes: setting.intervalMinutes });
  // One look a minute later says whether it succeeded, and when exactly GitHub stamped it.
  wait(core, null, now + FOLLOW_UP_MS);
  core.bus.publish();
}

/** What the dashboard and Settings show. Read from memory and the change record: asks nobody. */
export function heartbeatView(core: Core, pool: PoolFacts): HeartbeatView {
  const setting = heartbeatSetting(core);
  const runtime = core.heartbeat;
  const on = setting?.enabled === true;
  // As things stand now, not as the last tick left them: a stop first, then what is in the way here, then what GitHub last answered.
  const local = on && runtime.stopped === null ? localReason(core, pool, setting.label) : CLEAR;
  const reason = !on ? null : (runtime.stopped ?? local.reason ?? runtime.waitReason);
  return {
    setting,
    status: !on ? "off" : reason === null ? "ok" : HEARTBEAT_STOPS.includes(reason) ? "stopped" : "not_dispatching",
    reason,
    everyHost: local.everyHost,
    lastDispatchedAt: on ? runtime.lastDispatchedAt : null,
    lastSuccessAt: on ? runtime.lastSuccessAt : null,
    checkedAt: on ? runtime.checkedAt : null,
    nextAttemptAt: on && runtime.retryMs > 0 && runtime.stopped === null && reason === runtime.waitReason ? runtime.nextCheckAt : null,
    permission: permission(core),
  };
}

const refuse = (field: string, reason: string, message: string) => new AppError(422, "invalid_heartbeat", message, { field, reason });

/** Saves the setting for the connected repository, as the signed-in operator. Turning it on asks GitHub for nothing but, when no ref is given, the default branch. */
export async function setHeartbeat(core: Core, body: Record<string, unknown>, by: string): Promise<void> {
  const repo = connectedRepo(core);
  if (!repo) throw new AppError(409, "github_not_connected", "Connect a repository first: the heartbeat is a setting of the connected repository.");
  const before = heartbeatSetting(core);
  if (typeof body.enabled !== "boolean") throw refuse("enabled", "form", "enabled must be true or false.");
  const workflow = body.workflow === undefined ? before?.workflow : body.workflow;
  if (!isValidWorkflowFile(workflow)) {
    throw refuse("workflow", "form", "The workflow must be a plain file name ending .yml or .yaml, such as runner-heartbeat.yml: letters, digits, '.', '_' and '-', with no folder.");
  }
  const intervalMinutes = body.intervalMinutes === undefined ? (before?.intervalMinutes ?? HEARTBEAT_INTERVAL_DEFAULT) : body.intervalMinutes;
  if (!isValidInterval(intervalMinutes)) throw refuse("intervalMinutes", "range", "The interval must be a whole number of minutes from 5 to 60.");

  let ref: unknown = body.ref === undefined ? (before?.refIsDefault ? "" : (before?.ref ?? "")) : body.ref;
  let refIsDefault = false;
  if (ref === "" || ref === null) {
    // Left empty: the repository's default branch, as GitHub names it now.
    if (!body.enabled && before) {
      ref = before.ref;
      refIsDefault = before.refIsDefault;
    } else {
      const answer = core.requests.charge("operator") ? await core.github.getDefaultBranch(repo.fullName) : null;
      if (!answer?.ok) throw new AppError(502, "github_unavailable", "GitHub could not be asked for the repository's default branch. Try again, or type the branch.");
      ref = answer.value;
      refIsDefault = true;
    }
  }
  if (typeof ref === "string") {
    // Written out in full: the branch's own name is what is kept and shown, because runs are listed by it.
    const branch = branchOfRef(ref);
    if (branch === null) {
      throw refuse("ref", "not_a_branch", "The ref must be a branch, by its name, such as main. A tag or another full ref (refs/tags/…, refs/pull/…) cannot be used: the workflow's runs are looked up by branch.");
    }
    ref = branch;
  }
  if (!isValidRef(ref)) throw refuse("ref", "form", "The ref must be a branch name, such as main.");
  // Empty or null: no label, and any host counts. Left out: as it was.
  const given = body.label === undefined ? (before?.label ?? null) : body.label === "" ? null : body.label;
  if (given !== null && !isValidHeartbeatLabel(given)) {
    throw refuse("label", "form", "The label must be one a runner can carry: 1 to 64 letters, digits, '.', '_' and '-', starting with a letter or digit. Leave it empty to count every host.");
  }
  const label: string | null = given;

  const now = core.clock.now();
  saveHeartbeat(core.db, { repoId: repo.id, enabled: body.enabled, workflow, ref, refIsDefault, intervalMinutes, label }, by, now);
  // A changed setting is looked at afresh; what the last one was stopped for no longer stands. When this
  // server last dispatched is kept: saving never brings a dispatch forward. The next tick reads the
  // workflow's runs from GitHub and dispatches only when the last success, and the last dispatch, are an
  // interval old.
  Object.assign(core.heartbeat, freshHeartbeat(), { lastDispatchedAt: core.heartbeat.lastDispatchedAt });
  core.log.info("heartbeat_changed", { enabled: body.enabled, intervalMinutes });
  core.bus.publish();
}

/** The operator's "Try again": forgets a stop and a wait, and reads the installation's permissions afresh. */
export async function retryHeartbeat(core: Core): Promise<void> {
  if (!heartbeatSetting(core)?.enabled) throw new AppError(409, "heartbeat_off", "The heartbeat is off.");
  await refreshInstallations(core, true);
  Object.assign(core.heartbeat, freshHeartbeat(), { lastDispatchedAt: core.heartbeat.lastDispatchedAt, lastSuccessAt: core.heartbeat.lastSuccessAt });
  core.bus.publish();
}

export { heartbeatReasonText };
