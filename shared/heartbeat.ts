/**
 * The availability heartbeat (0.6.0): Running Man dispatches one named workflow of the connected
 * repository while a runner on some host can really take it, so that a router in that repository has
 * positive, recent evidence that the self-hosted runners are alive. Off unless an operator turns it on.
 */
import type { PermissionStatus } from "./cloud";
import type { OwnReason } from "./cloud-view";
import { isValidLabelForm } from "./labels";

export const HEARTBEAT_INTERVAL_DEFAULT = 10;
export const HEARTBEAT_INTERVAL_MIN = 5;
export const HEARTBEAT_INTERVAL_MAX = 60;

/** What dispatching needs, as GitHub words it on the App's permissions page. */
export const HEARTBEAT_PERMISSION = "Repository permissions → Actions: Read and write";

/**
 * A plain workflow file name: letters, digits, `.`, `_` and `-`, starting with a letter, digit or `_`,
 * ending `.yml` or `.yaml`, at most 100 characters. No path separator and nothing a URL would read as one.
 */
export function isValidWorkflowFile(name: unknown): name is string {
  return typeof name === "string" && name.length <= 100 && /^[A-Za-z0-9_][A-Za-z0-9._-]*\.ya?ml$/.test(name) && !name.includes("..");
}

/** A branch or tag name as git allows it, within what a query string and a JSON body carry unchanged. */
export function isValidRef(ref: unknown): ref is string {
  return (
    typeof ref === "string" &&
    ref.length <= 200 &&
    /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(ref) &&
    !ref.includes("..") &&
    !ref.includes("//") &&
    !ref.endsWith("/") &&
    !ref.endsWith(".") &&
    !ref.endsWith(".lock")
  );
}

/**
 * The branch a typed ref names. `refs/heads/<branch>` is the branch written out in full: GitHub takes it
 * for a dispatch, but lists a workflow's runs by the branch's short name, so the short name is what is
 * kept. A tag or any other full ref (`refs/tags/…`, `refs/pull/…`) names no branch: null.
 */
export function branchOfRef(ref: string): string | null {
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  return ref === "refs" || ref.startsWith("refs/") ? null : ref;
}

export function isValidInterval(minutes: unknown): minutes is number {
  return Number.isSafeInteger(minutes) && (minutes as number) >= HEARTBEAT_INTERVAL_MIN && (minutes as number) <= HEARTBEAT_INTERVAL_MAX;
}

/**
 * The label the heartbeat workflow's job asks for, in the form every runner label has. It may be any
 * label a runner carries: a host's own, an extra label several hosts share, or one of the built-in four.
 */
export const isValidHeartbeatLabel = (label: unknown): label is string => isValidLabelForm(label);

export interface HeartbeatSetting {
  enabled: boolean;
  /** The one workflow file that is ever dispatched. */
  workflow: string;
  ref: string;
  /**
   * True when the ref was left empty: `ref` is the repository's default branch as GitHub last named it,
   * read when the setting was saved and again before each dispatch, so a renamed default branch is followed.
   */
  refIsDefault: boolean;
  intervalMinutes: number;
  /**
   * The label the workflow's job asks for. When set, only a host whose runners carry it counts as able
   * to take the heartbeat; null: any host counts.
   */
  label: string | null;
  changedBy: string | null;
  changedAt: number;
}

/**
 * Why nothing is being dispatched now. One current reason, replaced as things change.
 * The first are the hosts' own (`OwnReason`): no runner on any host that counts can take the workflow.
 * It is the reason of the host nearest to taking it; `everyHost` on the view says whether all share it.
 */
export type HeartbeatReason =
  | OwnReason
  /** A label is set, and no host's runners carry it. */
  | "label_unmatched"
  /** The newest run of the workflow is still queued or in progress. */
  | "run_in_progress"
  /** The newest run did not succeed; the next dispatch is an interval after the last one. */
  | "last_run_failed"
  /** GitHub could not be asked; tried again later, each wait twice the last, up to an hour. */
  | "github_unreachable"
  | "rate_limited"
  /** The hour's share of requests to GitHub is spent. */
  | "request_budget"
  /** GitHub did not accept the App's credential (401), or issues no token for the installation: suspended or removed. Tried again. */
  | "credential_refused"
  /** GitHub refused a request (403) although the installation is listed with the permission. Tried again. */
  | "access_refused"
  /** GitHub answered once that the workflow is not there (404). Asked again before it is believed. */
  | "workflow_unconfirmed"
  /** Stops until someone acts: */
  | "permission_missing"
  | "workflow_missing"
  | "not_dispatchable";

/**
 * Reasons that stop the heartbeat until the cause is removed. `permission_missing` is what GitHub's
 * listing of the installation says, and clears by itself when the listing does; the other two are
 * GitHub's answers to a request, and wait for an operator to save or to say "Try again".
 */
export const HEARTBEAT_STOPS: readonly HeartbeatReason[] = ["permission_missing", "workflow_missing", "not_dispatchable"];

export interface HeartbeatView {
  /** null: never set for the connected repository. */
  setting: HeartbeatSetting | null;
  /**
   * `off`; `ok`: on, and the latest look found nothing in the way; `not_dispatching`: on, with `reason`;
   * `stopped`: on, and it will not try again by itself.
   */
  status: "off" | "ok" | "not_dispatching" | "stopped";
  reason: HeartbeatReason | null;
  /**
   * For a reason of the hosts' own: true when every host that counts has that same reason, false when
   * it is only the reason of the host nearest to taking the heartbeat. True for every other reason.
   */
  everyHost: boolean;
  /** By this server since it started; null when it has not dispatched since. */
  lastDispatchedAt: number | null;
  /** The newest successful run of the workflow on the ref, as GitHub last listed it: when it finished. */
  lastSuccessAt: number | null;
  /** When GitHub was last asked about the workflow's runs. */
  checkedAt: number | null;
  /** When it will next ask GitHub, while it is waiting after an error. */
  nextAttemptAt: number | null;
  /** "Actions: Read and write" for the installation in use; null until GitHub has listed it. */
  permission: PermissionStatus | null;
}

/** Every host that counts is in this state. */
const EVERY: Record<OwnReason, string> = {
  not_paired: "no host is paired",
  not_in_contact: "every host is out of contact",
  reconciling: "every host is being reconciled",
  pool_off: "every host is drained",
  draining: "every host is draining",
  held: "launches are held on every host",
  updating: "every host is draining for an update of its worker",
  all_busy: "no host has an idle runner",
  nothing_offered: "no host offers anything this release can run",
};

/** The hosts differ: this is the one nearest to taking the heartbeat, and the others are further from it. */
const NEAREST: Record<OwnReason, string> = {
  not_paired: EVERY.not_paired,
  not_in_contact: "no host is ready: the nearest is out of contact",
  reconciling: "no host is ready: the nearest is being reconciled",
  pool_off: "no host is ready: the nearest is drained",
  draining: "no host is ready: the nearest is draining",
  held: "no host is ready: the nearest has its launches held",
  updating: "no host is ready: the nearest is draining for an update of its worker",
  all_busy: "no started host has an idle runner",
  nothing_offered: EVERY.nothing_offered,
};

/**
 * The reason in a few words, as the dashboard and the log say it: what is missing across the hosts,
 * in one phrase however many hosts there are. `label` is the heartbeat's label, when one is set.
 */
export function heartbeatReasonText(reason: HeartbeatReason, everyHost = true, label: string | null = null): string {
  const among = label === null ? "" : ` among those that carry the label ${label}`;
  switch (reason) {
    case "label_unmatched":
      return `no host's runners carry the label ${label ?? "that is set"}`;
    case "run_in_progress":
      return "the last heartbeat run has not finished";
    case "last_run_failed":
      return "the last heartbeat run did not succeed, and the next is not due yet";
    case "github_unreachable":
      return "GitHub could not be reached";
    case "rate_limited":
      return "GitHub is limiting requests";
    case "request_budget":
      return "this hour's requests to GitHub are used up";
    case "credential_refused":
      return "GitHub does not accept the App's credential: the installation may be suspended or removed";
    case "access_refused":
      return "GitHub refused the request (403) although the permission is listed as granted";
    case "workflow_unconfirmed":
      return "GitHub did not find the workflow just now; asking again";
    case "permission_missing":
      return "the GitHub App may not dispatch workflows";
    case "workflow_missing":
      return "GitHub does not find the workflow, or the App may not read its runs";
    case "not_dispatchable":
      return "GitHub refused the dispatch (422)";
    case "not_paired":
      return EVERY.not_paired;
    default:
      return (everyHost ? EVERY : NEAREST)[reason] + among;
  }
}
