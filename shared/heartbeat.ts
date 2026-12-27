/**
 * The availability heartbeat (0.5.2): Running Man dispatches one named workflow of the connected
 * repository while a runner of its own can really take it, so that a router in that repository has
 * positive, recent evidence that the self-hosted runners are alive. Off unless an operator turns it on.
 */
import type { PermissionStatus } from "./cloud";
import type { OwnReason } from "./cloud-view";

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

export function isValidInterval(minutes: unknown): minutes is number {
  return Number.isSafeInteger(minutes) && (minutes as number) >= HEARTBEAT_INTERVAL_MIN && (minutes as number) <= HEARTBEAT_INTERVAL_MAX;
}

export interface HeartbeatSetting {
  enabled: boolean;
  /** The one workflow file that is ever dispatched. */
  workflow: string;
  ref: string;
  /** True when the ref was left empty and read from GitHub as the repository's default branch at that moment. */
  refIsDefault: boolean;
  intervalMinutes: number;
  changedBy: string | null;
  changedAt: number;
}

/**
 * Why nothing is being dispatched now. One current reason, replaced as things change.
 * The first seven are the pool's own (`OwnReason`): no runner can take the workflow.
 */
export type HeartbeatReason =
  | OwnReason
  /** The newest run of the workflow is still queued or in progress. */
  | "run_in_progress"
  /** The newest run did not succeed; the next dispatch is an interval after the last one. */
  | "last_run_failed"
  /** GitHub could not be asked; tried again later, each wait twice the last, up to an hour. */
  | "github_unreachable"
  | "rate_limited"
  /** The hour's share of requests to GitHub is spent. */
  | "request_budget"
  /** Stops until someone acts: */
  | "permission_missing"
  | "workflow_missing"
  | "not_dispatchable";

/** Reasons that stop the heartbeat until the cause is removed and an operator saves or retries. */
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

const OWN: Record<OwnReason, string> = {
  not_paired: "no Mac is paired",
  not_in_contact: "the Mac is out of contact",
  reconciling: "the pool is being reconciled with the Mac",
  pool_off: "the pool is not started",
  draining: "the pool is draining",
  held: "launches are held",
  all_busy: "no idle runner",
};

/** The reason in a few words, as the dashboard and the log say it. */
export function heartbeatReasonText(reason: HeartbeatReason): string {
  switch (reason) {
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
    case "permission_missing":
      return "the GitHub App may not dispatch workflows";
    case "workflow_missing":
      return "GitHub does not find the workflow, or the App may not read its runs";
    case "not_dispatchable":
      return "GitHub refused the dispatch (422)";
    default:
      return OWN[reason];
  }
}
