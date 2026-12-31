/**
 * An update of a host's worker asked for in the dashboard (009 increment B): the instruction a worker is
 * given, what it says back, and the words for each state. The server says which version and which
 * checksum; the worker fetches the program from the project's release itself. Nothing here holds, or can
 * hold, an address.
 */
import { LIFECYCLE } from "./lifecycle";
import { isReleaseVersion, isSha256 } from "./release";

/** The version of the instruction a worker says it understands (`install.remoteUpdate`). A worker that says none is never sent one. */
export const REMOTE_UPDATE = 1;

export const UPDATE_ID = /^upd_[A-Za-z0-9_-]{6,40}$/;
/** An update typed on the machine reports under an identifier of its own. */
export const LOCAL_UPDATE_ID = /^local_[a-z0-9]{1,20}$/;

export type UpdateAction = "prepare" | "apply" | "cancel";

/** What a poll may be answered with. No address, no program, no script: a version and a checksum. */
export interface UpdateInstruction {
  command: "update";
  updateId: string;
  action: UpdateAction;
  /** MAJOR.MINOR.PATCH: the server's own version. */
  version: string;
  /** The SHA-256 the server was built with for the asset this host said it takes. Required besides the release's own. */
  sha256: string;
  /** Present and true only when the operator confirmed going to an older version. */
  downgrade?: boolean;
}

/** Null for anything that is not a whole instruction: it is then not acted on, and reported. */
export function parseUpdateInstruction(input: unknown): UpdateInstruction | null {
  if (typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  if (value.command !== "update" || typeof value.updateId !== "string" || !UPDATE_ID.test(value.updateId)) return null;
  if (value.action !== "prepare" && value.action !== "apply" && value.action !== "cancel") return null;
  if (!isReleaseVersion(value.version) || !isSha256(value.sha256)) return null;
  return { command: "update", updateId: value.updateId, action: value.action, version: value.version, sha256: value.sha256, ...(value.downgrade === true ? { downgrade: true } : {}) };
}

/** What the worker is doing with an update, between the states the server keeps. */
export const UPDATE_PHASES = ["fetching", "verifying", "installing", "restarting"] as const;
export type UpdatePhase = (typeof UPDATE_PHASES)[number];

export const ROLLBACK_CAUSE_NAMES = ["did_not_start", "no_contact", "credential_unreadable", "refused_by_server", "by_hand"] as const;

/** What a worker says about an update (`POST /worker/v1/updates/:id/events`). */
export type UpdateEvent =
  | { type: "progress"; phase: UpdatePhase }
  | { type: "prepared" }
  | { type: "prepare_failed"; code: string; detail?: string }
  | { type: "apply_refused"; code: "busy" | "not_prepared"; runners?: number }
  | { type: "cancelled" }
  | { type: "confirmed"; version: string }
  /**
   * `switched: false` (optional, and only ever false): the new program was never started — the switch was cut
   * short or failed, and the host stayed on the version it had. Nothing was put back. A server from before this
   * does not read the field and takes the event as the roll-back it used to be, which is why the cause on the wire
   * stays one that server knows (`did_not_start`); a worker from before this never sends it.
   */
  | { type: "rolled_back"; cause: (typeof ROLLBACK_CAUSE_NAMES)[number]; from: string; to: string; switched?: false };

const CODE = /^[a-z][a-z0-9_]{0,59}$/;
export const UPDATE_DETAIL_MAX = 300;

export function parseUpdateEvent(body: Record<string, unknown>): UpdateEvent | null {
  switch (body.type) {
    case "progress":
      return (UPDATE_PHASES as readonly unknown[]).includes(body.phase) ? { type: "progress", phase: body.phase as UpdatePhase } : null;
    case "prepared":
    case "cancelled":
      return { type: body.type };
    case "prepare_failed":
      if (typeof body.code !== "string" || !CODE.test(body.code)) return null;
      return { type: "prepare_failed", code: body.code, ...(typeof body.detail === "string" ? { detail: body.detail.slice(0, UPDATE_DETAIL_MAX) } : {}) };
    case "apply_refused":
      if (body.code !== "busy" && body.code !== "not_prepared") return null;
      return { type: "apply_refused", code: body.code, ...(Number.isInteger(body.runners) && (body.runners as number) >= 0 ? { runners: Math.min(body.runners as number, 64) } : {}) };
    case "confirmed":
      return isReleaseVersion(body.version) ? { type: "confirmed", version: body.version } : null;
    case "rolled_back": {
      const cause = ROLLBACK_CAUSE_NAMES.find((known) => known === body.cause);
      return cause && isReleaseVersion(body.from) && isReleaseVersion(body.to) ? { type: "rolled_back", cause, from: body.from, to: body.to, ...(body.switched === false ? { switched: false as const } : {}) } : null;
    }
    default:
      return null;
  }
}

/** The states of an update as the server keeps them (data-model.md). */
export const UPDATE_STATES = ["queued", "requested", "preparing", "waiting", "applying", "not_returned", "done", "failed", "rolled_back", "cancelled", "skipped"] as const;
export type UpdateState = (typeof UPDATE_STATES)[number];
export const UPDATE_IN_FLIGHT: readonly UpdateState[] = ["requested", "preparing", "waiting", "applying", "not_returned"];
export const isUpdateInFlight = (state: UpdateState): boolean => UPDATE_IN_FLIGHT.includes(state);

/** A worker that has not said it prepared within this long is given up on; the host was never held. */
export const PREPARE_DEADLINE_MS = 15 * 60_000;
/** A worker told to switch that has not been heard of as the new version within this long is shown as not returned. */
export const RETURN_DEADLINE_MS = 15 * 60_000;

/**
 * A host that stays out of contact this long while its update is staged or draining has the update cancelled:
 * it is never left drained with nobody knowing why. Nothing was installed, and what it staged is dropped.
 */
export const CONTACT_LOST_DEADLINE_MS = 15 * 60_000;
/**
 * There is no limit on how long a drain waits for jobs: a job is never ended for an update, and a limit that
 * cancelled the update would only make a host with long jobs impossible to update. After this long it is said
 * on the home page, where Cancel is one click away.
 */
export const DRAIN_LONG_MS = 30 * 60_000;
/** A host that is back on the new version and has no runner after this long is said on the home page. */
export const RESTORE_LONG_MS = 10 * 60_000;

/** How often a host is told to fetch the version again because it answered that nothing was prepared. Once: never a loop. */
export const PREPARE_AGAIN_MAX = 1;
/** How many updates a host's own `update --drain` may start in an hour. An operator's requests are not counted. */
export const HOST_REQUESTS_PER_HOUR = 3;
/** How many updates typed on the machine a host may have recorded in the server's history in an hour. */
export const LOCAL_REPORTS_PER_HOUR = 6;

/** Who asked, for an update started by the host's own `update --drain`: not an operator's name. */
export const HOST_REQUESTED_BY = "the host's own command";

/** What the host's own command is told of the update it asked the server for (`GET /worker/v1/updates/:id`). */
export interface HostUpdateStatus {
  updateId: string;
  version: string;
  state: UpdateState;
  /** The server is draining this host for it now. */
  draining: boolean;
  /** Staged, and another host's update has to be over first. */
  waitsItsTurn: boolean;
  runners: number;
  busy: number;
  message: string | null;
}

/** Why a host cannot be updated from the dashboard, in the order asked. */
export type CannotUpdate =
  | "built_in"
  | "worker_too_old"
  | "not_from_dashboard"
  | "layout_not_managed"
  | "service_not_managed"
  | "program_not_writable"
  | "no_checksum"
  | "asset_unknown";

/**
 * What a host reports of where its worker is installed, and as which account, is the host's word, and the line
 * shown for it is one an administrator copies and runs with `sudo`. So neither is put into a command unless it is
 * what a managed install can be: the directory the setup command installs into (one fixed path on Linux; the user's
 * own Library on a Mac), and an account whose name is an ordinary account name. Anything else is said in a
 * sentence, with no command to copy.
 */
const ACCOUNT_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
/** A user's home on a Mac, and nothing that could be read as anything else in a shell or as a way out of it. */
const MAC_HOME = /^\/Users\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;
const MAC_ROOT_UNDER_HOME = LIFECYCLE.macos.programRoot.slice(1);
export const commandAccount = (account: string | undefined): string | undefined => (account !== undefined && ACCOUNT_NAME.test(account) ? account : undefined);
export function commandRoot(os: "linux" | "darwin" | null, root: string | undefined): string | undefined {
  if (root === undefined) return undefined;
  if (os === "linux") return root === LIFECYCLE.linux.programRoot ? root : undefined;
  return os === "darwin" && root.endsWith(MAC_ROOT_UNDER_HOME) && MAC_HOME.test(root.slice(0, -MAC_ROOT_UNDER_HOME.length)) ? root : undefined;
}

/**
 * The one line to type on the machine for each reason. A Linux host's worker runs as a user of its own,
 * which has no administrator rights: where the worker lacks a right, the line is one its administrator types.
 */
export function byHandCommand(
  reason: CannotUpdate,
  os: "linux" | "darwin" | null,
  version: string,
  setupLine: { linux: string; macos: string } | null,
  /**
   * What the host's own install report states. Nothing is assumed where it states nothing: an account or a directory
   * is never guessed. And what it states is used only where it is what a managed install can be (`commandAccount`,
   * `commandRoot`): a reported path or name of any other shape is never part of a line to copy.
   */
  reported: { account?: string; root?: string } = {}
): string | null {
  const linux = os === "linux";
  const stated = { account: commandAccount(reported.account), root: commandRoot(os, reported.root) };
  const quoted = (path: string) => (/^[A-Za-z0-9._\/-]+$/.test(path) ? path : `'${path}'`);
  switch (reason) {
    case "built_in":
      return null;
    case "worker_too_old":
    case "layout_not_managed":
    case "service_not_managed":
      // The setup command adopts a pairing made by hand: it installs the service and the managed layout and keeps the pairing.
      return setupLine ? (linux ? setupLine.linux : setupLine.macos) : null;
    case "program_not_writable":
      if (!stated.root) return null;
      if (!linux) return `sudo chown -R "$(id -un)" ${quoted(stated.root)}`;
      return stated.account ? `sudo chown -R ${stated.account}: ${quoted(stated.root)}` : null;
    case "not_from_dashboard":
    case "no_checksum":
    case "asset_unknown":
      // On Linux the worker has an account of its own. Named when the host says which; otherwise the line is the command alone, and the sentence says as whom.
      return linux && stated.account ? `sudo -u ${stated.account} running-man-worker update --to ${version}` : `running-man-worker update --to ${version}`;
  }
}

export const CANNOT_UPDATE: Record<CannotUpdate, (version: string) => string> = {
  built_in: () => "This host is part of the server's own deployment and moves with it.",
  worker_too_old: () => "This worker is too old to be updated from here: a worker before 0.8.0 has no update command. Run the setup command once on the machine; it keeps the pairing.",
  not_from_dashboard: () =>
    "This worker can update itself but does not take the instruction from the dashboard yet, so this server cannot drain it for the update and resume it either. Update it once on the machine, as before: with `--wait` it switches when the host holds no runner, so drain the host here first and resume it afterwards. After that it can be updated from here.",
  layout_not_managed: () => "This worker was installed by hand, so it cannot replace itself. Run the setup command once on the machine; it keeps the pairing.",
  service_not_managed: () => "This worker's service was installed by hand, so it cannot restart itself on a new version. Run the setup command once on the machine; it keeps the pairing.",
  program_not_writable: () => "The worker cannot replace its own program: the directory it is installed in belongs to another user. The worker has no administrator rights and is given none. On the machine, an administrator runs this once.",
  no_checksum: () => "This server was not built from a release, so it has no checksum to state for a worker, and without one it asks no host to update. The host can still be updated on the machine.",
  asset_unknown: () => "This server's release has no checksum for the worker this machine takes, so it cannot ask for the update. The host can still be updated on the machine.",
};

/**
 * What is added to the sentence where the line cannot name the account or the directory: the host's worker does
 * not state them (one that does not report `remoteUpdate` — 0.8.0 up to the release before this feature — never
 * does), or states something that is not put into a command.
 */
export function byHandNote(reason: CannotUpdate, os: "linux" | "darwin" | null, reported: { account?: string; root?: string } = {}): string | null {
  const stated = { account: commandAccount(reported.account), root: commandRoot(os, reported.root) };
  // Said apart: "it does not say" and "what it says is not something this server puts into a command to copy".
  const unsaid = (given: string | undefined, usable: string | undefined, what: string) => (given === undefined ? `does not say ${what}` : usable === undefined ? `reports ${what} in a form that is not put into a command here` : null);
  if (reason === "program_not_writable") {
    const where = unsaid(reported.root, stated.root, "where it is installed");
    const who = os === "linux" ? unsaid(reported.account, stated.account, "as which account it runs") : null;
    if (!where && !who) return null;
    const both = [where, who].filter(Boolean).join(", and ");
    return os === "linux" ? `This worker ${both}: give the directory it is installed in to the account the worker runs as.` : `This worker ${both}: give that directory to the account the worker runs as.`;
  }
  if (os !== "linux") return null;
  if (reason === "not_from_dashboard" || reason === "no_checksum" || reason === "asset_unknown") {
    const who = unsaid(reported.account, stated.account, "which account that is");
    return who ? `Run it as the account the worker runs as, not as yourself: this worker ${who} (\`sudo -u <that account>\` before the command).` : null;
  }
  return null;
}

/** What the dashboard says for each cause of a failure a worker or the server reports; anything else is shown as its code. */
export const UPDATE_FAILURES: Record<string, string> = {
  server_checksum_mismatch: "The worker it downloaded is not the one this server was built with. Nothing was installed.",
  checksum_mismatch: "The worker it downloaded does not match the release's own checksums. Nothing was installed.",
  checksum_missing: "The release's checksums do not list the worker this machine takes. Nothing was installed.",
  release_not_found: "There is no such release to download. Nothing was installed.",
  asset_missing: "The release has no worker for this machine. Nothing was installed.",
  download_failed: "The host could not download the worker from the project's release. Nothing was installed.",
  no_route_to_release: "The host cannot reach GitHub's release downloads. Nothing was installed.",
  no_space: "The host has no room for the new version. Nothing was installed.",
  not_runnable: "The verified worker does not run on this machine. Nothing was installed.",
  wrong_version: "The downloaded worker says it is another version. Nothing was installed.",
  credential_unreadable: "The new worker could not read the pairing.",
  refused_by_server: "The server did not accept the new worker.",
  server_unreachable: "The new worker could not reach the server when it was tried. Nothing was installed.",
  downgrade_refused: "The worker refused to go to an older version that was not asked for as one.",
  update_in_progress: "Another update is in progress on the host.",
  already_current: "The host already runs this version.",
  layout_not_managed: CANNOT_UPDATE.layout_not_managed(""),
  service_not_managed: CANNOT_UPDATE.service_not_managed(""),
  program_not_writable: CANNOT_UPDATE.program_not_writable(""),
  cpu_too_old: "This machine's processor cannot run the worker of that release.",
  invalid_instruction: "The worker did not accept the instruction as a version and a checksum.",
  not_prepared:
    "The host did not have the version ready to switch to when it was told to: what it had fetched and verified was gone, was changed, or could not be put in place, also after it was told to fetch it once more. Nothing was switched and nothing was installed; the version it ran runs as before. Ask again.",
  prepare_timeout: "The host did not say within 15 minutes that it had prepared the version. It was never held.",
  prepare_again_timeout:
    "The host had to fetch the version again while it was drained for the update, and did not say within 15 minutes that it had. The update was given up on and the host is no longer held for it. Nothing was installed.",
  back_on_previous:
    "The host was told to switch, did not come back in time, and is in contact again on the version it had. Its worker has not said why. Nothing is held for it any longer; `running-man-worker update status` on the machine says what happened there.",
  never_switched:
    "The host could not switch to the new version: the switch failed, or was cut short, before the new worker was ever started. Nothing was switched and nothing was put back; the host serves on the version it had. Ask again.",
  below_floor: "The worker refused: the version is below the lowest one its release lets a host be moved to, which a release that fixes a vulnerability sets. Nothing was installed.",
  did_not_start: "The new worker did not start, so the previous version was put back.",
  no_contact: "The new worker had no accepted contact with the server in time, so the previous version was put back.",
  by_hand: "The previous version was put back on the machine.",
  host_removed: "The host was unpaired or revoked.",
  run_stopped: "The update of all hosts stopped before this one.",
  run_cancelled: "The update of all hosts was cancelled before this one.",
  out_of_contact: "The host was not in contact when its turn came.",
  contact_lost: "The host stayed out of contact for 15 minutes while its update waited, so the update was cancelled and the host is no longer held for it. Nothing was installed.",
};

export const updateFailure = (code: string | null): string => (code && UPDATE_FAILURES[code]) || (code ? `It failed: ${code.replaceAll("_", " ")}.` : "It failed.");

/** What to look at on a host that did not come back. */
export const notReturnedAdvice = (os: "linux" | "darwin" | null, reported?: string): string =>
  os === "linux"
    ? `On the machine, as the account the worker runs as${commandAccount(reported) ? ` (\`sudo -u ${commandAccount(reported)}\` before it)` : ""}: \`running-man-worker update status\` says which version runs and why; \`systemctl status running-man-worker\` says whether the service is up. The previous version is kept on the machine and is put back by itself if the new one does not start.`
    : "On the machine: `running-man-worker update status` says which version runs and why; `running-man-worker service status` says whether the service is up. The previous version is kept on the machine and is put back by itself if the new one does not start.";
