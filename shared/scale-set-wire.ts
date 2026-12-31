/**
 * The wire of GitHub's runner scale set interface: every request as it is sent and every answer as
 * it is read (011). Pure: no I/O, no clock. `src/github/scale-sets.ts` sends what this builds.
 *
 * GitHub publishes no reference for these calls. What is here was read from GitHub's own Go client,
 * `github.com/actions/scaleset` at commit 8acc0ced65508aed4ca45198d90dcb72ba010bd8 (MIT; see
 * THIRD_PARTY_NOTICES). Each builder names the file and line it was read from. Nothing here was
 * copied as code; where a shape is odd, the comment says what the Go encoder does and why we match it.
 */
import { idArray, isBigId, parseBigIds } from "./bigids";

export const GITHUB_API = "https://api.github.com";
/** `client.go:398`: added to every Actions service URL that does not carry one. */
export const API_VERSION = "6.0-preview";
/** `client.go:40`. */
export const HEADER_MAX_CAPACITY = "X-ScaleSetMaxCapacity";
/** `common_client.go:17-18`: what a support request quotes. */
export const HEADER_ACTIVITY_ID = "ActivityId";
export const HEADER_REQUEST_ID = "X-GitHub-Request-Id";
/** `http_client.go:73`: one poll may take this long; the service holds an empty poll about 50 seconds. */
export const POLL_TIMEOUT_MS = 120_000;
/** `client.go:1202`: a new admin token is fetched when the held one has less than this left. */
export const ADMIN_TOKEN_MARGIN_MS = 60_000;
/** The members read as digit strings (`types.go:49`, `:55`). */
export const BIG_ID_FIELDS = ["runnerRequestId", "workflowRunId"] as const;
/** `types.go:9`: the name of the group every repository and organization has; its id is 1. */
export const WORK_FOLDER = "_work";

export class WireError extends Error {}

/**
 * Where a token of the Actions service may be sent. The address of the service is not fixed: the credential
 * exchange returns it, and a session returns the address of its message queue. Both are answers, and an answer is
 * not a reason to send a credential anywhere. An address is used only when it is `https:` and its host is one of:
 *
 *   - the host of the GitHub API this server is configured for. On GitHub Enterprise Server the Actions service
 *     is served from the instance's own host, so nothing else is needed there;
 *   - a name under one of the suffixes below.
 *
 * REVIEWED LIST. A suffix is added only with the reason and the source, never from a failed request:
 */
export const ACTIONS_SERVICE_HOST_SUFFIXES: ReadonlyArray<{ suffix: string; why: string }> = [
  {
    suffix: ".actions.githubusercontent.com",
    why:
      "The Actions service of github.com. GitHub's documentation of what a self-hosted runner must be able to reach names `*.actions.githubusercontent.com` " +
      "(with `pipelines.` and `broker.` under it) for job assignment, and the domain is GitHub's own. The runs reported on 2026-12-29 and 2026-12-30 " +
      "(specs/011-scale-sets/evidence) recorded no host names, so this rests on that documentation and not on a measurement of ours.",
  },
];

/**
 * Why an address the Actions service gave may not be used, or null when it may. Never the address itself in the
 * reason beyond its host: a queue address carries nothing secret in its host, and its path and query are left out.
 */
export function serviceAddressRefusal(address: string, apiBase: string = GITHUB_API): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "it is not an address";
  }
  if (url.protocol !== "https:") return `it is not https (${url.protocol.replace(/[^a-z]/g, "").slice(0, 12) || "none"})`;
  if (url.username || url.password) return "it carries a user name or password";
  const host = url.hostname.toLowerCase();
  let own = "";
  try {
    own = new URL(apiBase).hostname.toLowerCase();
  } catch {
    own = "";
  }
  if (host === own) return null;
  if (ACTIONS_SERVICE_HOST_SUFFIXES.some(({ suffix }) => host.endsWith(suffix) && host.length > suffix.length)) return null;
  return `its host (${host.replace(/[^a-z0-9.-]/g, "?").slice(0, 80)}) is not GitHub's`;
}

/** Where a scale set lives. The same shape as the server's `Place`; repeated here so that this module imports nothing of the server. */
export type WirePlace = { kind: "repository"; repoFullName: string } | { kind: "organization"; org: string };

/**
 * `go`: byte for byte what GitHub's client sends. `plain`: without the parts that look like
 * accidents of Go's encoder. Only the spike sends `plain`, to learn whether the service minds (L-03).
 */
export type WireStyle = "go" | "plain";

export interface WireRequest {
  /** Which call this is: a fixed word, safe to log. */
  call: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  /** The path with every id replaced by a placeholder: safe to log and to print in a report. */
  shape: string;
  headers: Record<string, string>;
  body: string | null;
}

// ── Identity ──────────────────────────────────────────────────────────────────

/**
 * `client.go:181-193`, `:326-331`, `common_client.go:466-474`: the User-Agent is a JSON object, its
 * members in this order. Whether the service needs that is not known (L-03).
 */
export function userAgent(info: { version: string; scaleSetId?: number; subsystem?: string }, style: WireStyle = "go"): string {
  if (style === "plain") return `running-man/${info.version}`;
  return JSON.stringify({
    system: "running-man",
    version: info.version,
    commit_sha: "",
    scale_set_id: info.scaleSetId ?? 0,
    subsystem: info.subsystem ?? "server",
    build_version: "",
    build_commit_sha: "",
    kind: "scaleset",
  });
}

function splitRepo(fullName: string): [string, string] {
  const parts = fullName.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new WireError("A repository is named owner/name.");
  return [parts[0], parts[1]];
}

/** `config.go:47-70`: one path segment is an organization, two a repository. */
export function configUrl(place: WirePlace): string {
  if (place.kind === "organization") return `https://github.com/${place.org}`;
  const [owner, repo] = splitRepo(place.repoFullName);
  return `https://github.com/${owner}/${repo}`;
}

// ── The credential exchange (REST API) ────────────────────────────────────────

/** `client.go:936-985`, paths `:1107-1124`. An empty body, and this exact Content-Type. */
export function registrationTokenRequest(place: WirePlace, installationToken: string, agent: string, apiBase = GITHUB_API): WireRequest {
  const organization = place.kind === "organization";
  const [owner, repo] = organization ? ["", ""] : splitRepo(place.repoFullName);
  const path = organization
    ? `/orgs/${encodeURIComponent(place.org)}/actions/runners/registration-token`
    : `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runners/registration-token`;
  return {
    call: "registration-token",
    method: "POST",
    url: `${apiBase}${path}`,
    shape: organization ? "/orgs/{org}/actions/runners/registration-token" : "/repos/{owner}/{repo}/actions/runners/registration-token",
    headers: { "Content-Type": "application/vnd.github.v3+json", Authorization: `Bearer ${installationToken}`, "User-Agent": agent },
    body: null,
  };
}

/**
 * `client.go:1037-1072`: the registration token goes in the `RemoteAuth` scheme. Go's encoder ends
 * the body with a newline and does not escape `&`, `<` or `>`; neither can appear in the URL sent.
 */
export function adminConnectionRequest(place: WirePlace, registrationToken: string, agent: string, apiBase = GITHUB_API, style: WireStyle = "go"): WireRequest {
  const body = JSON.stringify({ url: configUrl(place), runner_event: "register" });
  return {
    call: "runner-registration",
    method: "POST",
    url: `${apiBase}/actions/runner-registration`,
    shape: "/actions/runner-registration",
    headers: { "Content-Type": "application/json", Authorization: `RemoteAuth ${registrationToken}`, "User-Agent": agent },
    body: style === "go" ? `${body}\n` : body,
  };
}

// ── Actions service requests ──────────────────────────────────────────────────

/** What the exchange returns: where the Actions service is for this place, and the token it takes. */
export interface AdminConnection {
  url: string;
  token: string;
  /** From the token's `exp` claim; milliseconds. */
  expiresAt: number;
}

const SCALE_SETS = "_apis/runtime/runnerscalesets";
const RUNNER_GROUPS = "_apis/runtime/runnergroups/";
const RUNNERS = "_apis/distributedtask/pools/0/agents";

/**
 * `client.go:379-423`: the base URL and the path are joined with exactly one slash, the query's
 * members are written in the order of their names (Go's `url.Values.Encode`), and `api-version` is
 * added when it is absent.
 */
export function serviceUrl(base: string, path: string, query: Record<string, string> = {}): string {
  const all: Record<string, string> = { ...query };
  if (!all["api-version"]) all["api-version"] = API_VERSION;
  const search = new URLSearchParams(Object.keys(all).sort().map((name): [string, string] => [name, all[name]!]));
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}?${search}`;
}

/** `client.go:349-370`: what every request made with the admin token carries. */
function service(conn: Pick<AdminConnection, "url" | "token">, agent: string, call: string, method: WireRequest["method"], path: string, shape: string, options: { query?: Record<string, string>; body?: string } = {}): WireRequest {
  return {
    call,
    method,
    url: serviceUrl(conn.url, path, options.query),
    shape,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${conn.token}`, "User-Agent": agent },
    body: options.body ?? null,
  };
}

type Conn = Pick<AdminConnection, "url" | "token">;

/** `client.go:527-559`. The path ends with a slash in the source, and so here. */
export const findRunnerGroupRequest = (conn: Conn, agent: string, groupName: string): WireRequest =>
  service(conn, agent, "runner-group-by-name", "GET", RUNNER_GROUPS, "_apis/runtime/runnergroups/?groupName", { query: { groupName } });

/** `client.go:565-588`. */
export const listRunnerGroupsRequest = (conn: Conn, agent: string): WireRequest => service(conn, agent, "runner-groups", "GET", RUNNER_GROUPS, "_apis/runtime/runnergroups/");

/** `client.go:432-468`. */
export const findScaleSetRequest = (conn: Conn, agent: string, runnerGroupId: number, name: string): WireRequest =>
  service(conn, agent, "scale-set-by-name", "GET", SCALE_SETS, "_apis/runtime/runnerscalesets?runnerGroupId&name", { query: { runnerGroupId: String(runnerGroupId), name } });

/** `client.go:502-524`. */
export const getScaleSetRequest = (conn: Conn, agent: string, id: number): WireRequest =>
  service(conn, agent, "scale-set", "GET", `${SCALE_SETS}/${id}`, "_apis/runtime/runnerscalesets/{id}");

/** Go's zero time, which its encoder writes for a `createdOn` nobody set (`types.go:88`). */
export const GO_ZERO_TIME = "0001-01-01T00:00:00Z";

/**
 * `client.go:614-648`, `types.go:81-91`. The members in the order Go writes them: `name`,
 * `runnerGroupId`, `labels` (each of type "System", `client.go:592-598`), `RunnerSetting` with a
 * capital R, and `createdOn` as the zero time, because that member has no `omitempty`.
 * `labels` defaults to the name alone (`client.go:600-611`); Running Man sends nothing else.
 */
export function createScaleSetRequest(conn: Conn, agent: string, set: { name: string; runnerGroupId: number; labels?: string[] }, style: WireStyle = "go"): WireRequest {
  const body: Record<string, unknown> = {
    name: set.name,
    runnerGroupId: set.runnerGroupId,
    labels: (set.labels ?? [set.name]).map((name) => ({ type: "System", name })),
    RunnerSetting: { disableUpdate: true },
  };
  if (style === "go") body.createdOn = GO_ZERO_TIME;
  return service(conn, agent, "create-scale-set", "POST", SCALE_SETS, "_apis/runtime/runnerscalesets", { body: JSON.stringify(body) });
}

/** `client.go:686-704`. */
export const deleteScaleSetRequest = (conn: Conn, agent: string, id: number): WireRequest =>
  service(conn, agent, "delete-scale-set", "DELETE", `${SCALE_SETS}/${id}`, "_apis/runtime/runnerscalesets/{id}");

/** The value Go writes for a session id nobody set: a `uuid.UUID` is an array, which `omitempty` never leaves out (`types.go:125`). */
export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

/** `session_client.go:44-71`. Go sends the nil session id beside the owner's name; see `NIL_UUID`. */
export function createSessionRequest(conn: Conn, agent: string, scaleSetId: number, ownerName: string, style: WireStyle = "go"): WireRequest {
  const body = style === "go" ? { sessionId: NIL_UUID, ownerName } : { ownerName };
  return service(conn, agent, "create-session", "POST", `${SCALE_SETS}/${scaleSetId}/sessions`, "_apis/runtime/runnerscalesets/{id}/sessions", { body: JSON.stringify(body) });
}

const sessionPath = (scaleSetId: number, sessionId: string) => {
  if (!/^[0-9a-fA-F-]{8,64}$/.test(sessionId)) throw new WireError("A session id is letters, digits and dashes.");
  return `${SCALE_SETS}/${scaleSetId}/sessions/${sessionId}`;
};

/** `session_client.go:81-102`: no body; the answer carries a new queue token. */
export const refreshSessionRequest = (conn: Conn, agent: string, scaleSetId: number, sessionId: string): WireRequest =>
  service(conn, agent, "refresh-session", "PATCH", sessionPath(scaleSetId, sessionId), "_apis/runtime/runnerscalesets/{id}/sessions/{sessionId}");

/** `session_client.go:74-77`. */
export const deleteSessionRequest = (conn: Conn, agent: string, scaleSetId: number, sessionId: string): WireRequest =>
  service(conn, agent, "delete-session", "DELETE", sessionPath(scaleSetId, sessionId), "_apis/runtime/runnerscalesets/{id}/sessions/{sessionId}");

/** What a session gives for its queue. Held in memory only. */
export interface QueueAccess {
  url: string;
  token: string;
}

/**
 * `session_client.go:147-166`: the queue URL exactly as the session gave it; `lastMessageId` is
 * added only above 0, and then Go writes the whole query again in the order of its names. The
 * version rides in `Accept`, not in the query. No Content-Type.
 */
export function getMessageRequest(queue: QueueAccess, agent: string, lastMessageId: number, maxCapacity: number): WireRequest {
  if (!Number.isInteger(lastMessageId) || lastMessageId < 0) throw new WireError("The last message id is a whole number, 0 or above.");
  if (!Number.isInteger(maxCapacity) || maxCapacity < 0) throw new WireError("The capacity is a whole number, 0 or above.");
  let url = queue.url;
  if (lastMessageId > 0) {
    const parsed = new URL(queue.url);
    parsed.searchParams.set("lastMessageId", String(lastMessageId));
    parsed.searchParams.sort();
    url = parsed.toString();
  }
  return {
    call: "get-message",
    method: "GET",
    url,
    shape: "{messageQueueUrl}",
    headers: { Accept: `application/json; api-version=${API_VERSION}`, Authorization: `Bearer ${queue.token}`, "User-Agent": agent, [HEADER_MAX_CAPACITY]: String(maxCapacity) },
    body: null,
  };
}

/** `session_client.go:219-234`: the message id is added to the queue URL's path; its query stays. */
export function acknowledgeRequest(queue: QueueAccess, agent: string, messageId: number): WireRequest {
  if (!Number.isInteger(messageId) || messageId < 0) throw new WireError("A message id is a whole number.");
  const parsed = new URL(queue.url);
  parsed.pathname = `${parsed.pathname}/${messageId}`;
  return {
    call: "acknowledge",
    method: "DELETE",
    url: parsed.toString(),
    shape: "{messageQueueUrl}/{messageId}",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${queue.token}`, "User-Agent": agent },
    body: null,
  };
}

/**
 * `session_client.go:282-296`: built as any admin request, then the queue token replaces the admin
 * token. The body is a JSON array of the request ids as numbers, written here digit for digit.
 */
export function acquireJobsRequest(conn: Pick<AdminConnection, "url">, queue: Pick<QueueAccess, "token">, agent: string, scaleSetId: number, requestIds: readonly string[]): WireRequest {
  return service({ url: conn.url, token: queue.token }, agent, "acquire-jobs", "POST", `${SCALE_SETS}/${scaleSetId}/acquirejobs`, "_apis/runtime/runnerscalesets/{id}/acquirejobs", { body: idArray(requestIds) });
}

/** `client.go:809-841`, `types.go:93-96`. */
export const generateJitConfigRequest = (conn: Conn, agent: string, scaleSetId: number, runner: { name: string }): WireRequest =>
  service(conn, agent, "generate-jit-config", "POST", `${SCALE_SETS}/${scaleSetId}/generatejitconfig`, "_apis/runtime/runnerscalesets/{id}/generatejitconfig", {
    body: JSON.stringify({ name: runner.name, workFolder: WORK_FOLDER }),
  });

/** `client.go:844-868`. */
export const getRunnerRequest = (conn: Conn, agent: string, runnerId: number): WireRequest =>
  service(conn, agent, "runner", "GET", `${RUNNERS}/${runnerId}`, "_apis/distributedtask/pools/0/agents/{id}");

/** `client.go:871-907`. */
export const findRunnerRequest = (conn: Conn, agent: string, name: string): WireRequest =>
  service(conn, agent, "runner-by-name", "GET", RUNNERS, "_apis/distributedtask/pools/0/agents?agentName", { query: { agentName: name } });

/** `client.go:910-929`. */
export const removeRunnerRequest = (conn: Conn, agent: string, runnerId: number): WireRequest =>
  service(conn, agent, "remove-runner", "DELETE", `${RUNNERS}/${runnerId}`, "_apis/distributedtask/pools/0/agents/{id}");

// ── Answers ───────────────────────────────────────────────────────────────────

export interface ScaleSetInfo {
  id: number;
  name: string;
  runnerGroupId: number;
  runnerGroupName: string | null;
  /** Names only. */
  labels: string[];
  disableUpdate: boolean;
  createdOn: string | null;
}

export interface ScaleSetStatistics {
  available: number;
  acquired: number;
  assigned: number;
  running: number;
  registered: number;
  busy: number;
  idle: number;
}

export interface JobMessageBase {
  /** `runnerRequestId`, decimal digits. */
  requestId: string;
  ownerName: string;
  repositoryName: string;
  jobId: string;
  workflowRef: string;
  displayName: string;
  /** `workflowRunId`, decimal digits. */
  runId: string;
  eventName: string;
  requestLabels: string[];
  queuedAt: number | null;
  assignedAt: number | null;
  runnerAssignedAt: number | null;
  finishedAt: number | null;
}
export type JobMessage =
  | (JobMessageBase & { type: "available" })
  | (JobMessageBase & { type: "assigned" })
  | (JobMessageBase & { type: "started"; runnerId: number; runnerName: string })
  | (JobMessageBase & { type: "completed"; runnerId: number; runnerName: string; result: string });

export interface ScaleSetMessage {
  messageId: number;
  /** `types.go:102`: a pointer in the source, so it may be absent. */
  statistics: ScaleSetStatistics | null;
  jobs: JobMessage[];
  /** How many entries of the body had a type this release does not know (`client.go:767-768`: skipped). */
  skipped: number;
}

export interface SessionInfo {
  sessionId: string;
  ownerName: string | null;
  queue: QueueAccess;
  statistics: ScaleSetStatistics | null;
}

export interface RunnerReference {
  id: number;
  name: string;
  scaleSetId: number;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** Parses an answer's body. The error never repeats the body: it may hold a token. */
function parse(text: string, what: string, fields: readonly string[] = BIG_ID_FIELDS): unknown {
  try {
    return parseBigIds(text, fields);
  } catch {
    throw new WireError(`${what}: the answer could not be read.`);
  }
}
function object(value: unknown, what: string): Json {
  if (!isObject(value)) throw new WireError(`${what}: the answer is not an object.`);
  return value;
}
const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !value) throw new WireError(`${what} is missing.`);
  return value;
};
const whole = (value: unknown, what: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new WireError(`${what} is not a whole number.`);
  return value;
};
const optionalText = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** RFC 3339 to milliseconds; a year before 1970 (Go's zero time) and anything unreadable is `null`. */
export function decodeTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** `client.go:931-934`. */
export function decodeRegistrationToken(body: string): { token: string } {
  return { token: text(object(parse(body, "The registration token"), "The registration token").token, "The registration token") };
}

/** `client.go:1132-1149`: the expiry is the `exp` claim of the token, read without checking its signature. */
export function tokenExpiry(jwt: string): number {
  const parts = jwt.split(".");
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
  } catch {
    claims = null;
  }
  if (parts.length !== 3 || !isObject(claims)) throw new WireError("The admin token is not of the expected form.");
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) throw new WireError("The admin token does not say when it ends.");
  return Math.floor(claims.exp * 1000);
}

/** `client.go:1031-1035`, `:1074-1105`. */
export function decodeAdminConnection(body: string): AdminConnection {
  const value = object(parse(body, "The exchange"), "The exchange");
  const token = text(value.token, "The admin token");
  return { url: text(value.url, "The Actions service address"), token, expiresAt: tokenExpiry(token) };
}

/** `types.go:133-141`. */
export function decodeStatistics(value: unknown): ScaleSetStatistics | null {
  if (!isObject(value)) return null;
  return {
    available: count(value.totalAvailableJobs),
    acquired: count(value.totalAcquiredJobs),
    assigned: count(value.totalAssignedJobs),
    running: count(value.totalRunningJobs),
    registered: count(value.totalRegisteredRunners),
    busy: count(value.totalBusyRunners),
    idle: count(value.totalIdleRunners),
  };
}

function scaleSet(value: unknown): ScaleSetInfo {
  const set = object(value, "The scale set");
  const setting = isObject(set.RunnerSetting) ? set.RunnerSetting : isObject(set.runnerSetting) ? set.runnerSetting : {};
  return {
    id: whole(set.id, "The scale set's id"),
    name: text(set.name, "The scale set's name"),
    runnerGroupId: whole(set.runnerGroupId, "The scale set's runner group"),
    runnerGroupName: typeof set.runnerGroupName === "string" && set.runnerGroupName ? set.runnerGroupName : null,
    labels: Array.isArray(set.labels) ? set.labels.filter(isObject).map((label) => optionalText(label.name)) : [],
    disableUpdate: setting.disableUpdate === true,
    createdOn: decodeTime(set.createdOn) === null ? null : (set.createdOn as string),
  };
}

/** `types.go:81-91`. JSON `null` is "no such scale set" (`client.go:519-523`). */
export function decodeScaleSet(body: string): ScaleSetInfo | null {
  const value = parse(body, "The scale set");
  return value === null ? null : scaleSet(value);
}

function list(body: string, what: string): unknown[] {
  const value = object(parse(body, what), what);
  if (!Array.isArray(value.value)) throw new WireError(`${what}: the list is missing.`);
  return value.value;
}

/** `types.go:114-117`. */
export const decodeScaleSetList = (body: string): ScaleSetInfo[] => list(body, "The scale sets").map(scaleSet);

/** `types.go:69-79`. */
export function decodeRunnerGroups(body: string): Array<{ id: number; name: string; isDefault: boolean }> {
  return list(body, "The runner groups").map((entry) => {
    const group = object(entry, "A runner group");
    return { id: whole(group.id, "A runner group's id"), name: text(group.name, "A runner group's name"), isDefault: group.isDefaultGroup === true };
  });
}

/** `types.go:124-131`. */
export function decodeSession(body: string): SessionInfo {
  const session = object(parse(body, "The session"), "The session");
  return {
    sessionId: text(session.sessionId, "The session's id"),
    ownerName: typeof session.ownerName === "string" ? session.ownerName : null,
    queue: { url: text(session.messageQueueUrl, "The session's queue address"), token: text(session.messageQueueAccessToken, "The session's queue token") },
    statistics: decodeStatistics(session.statistics),
  };
}

const MESSAGE_TYPES: Record<string, JobMessage["type"]> = { JobAvailable: "available", JobAssigned: "assigned", JobStarted: "started", JobCompleted: "completed" };

/**
 * The field names are those the operator REPORTED from the full live run of 2026-12-30 (not verified by us), and
 * they are the Go client's (`types.go`): `messageType`, `repositoryName`, `ownerName`, `jobWorkflowRef`,
 * `requestLabels`, `scaleSetAssignTime`, `jobId`, `runnerAssignTime`, `finishTime`, `jobDisplayName`,
 * `workflowRunId`, `eventName`, `queueTime`, `runnerRequestId` in every job message, and `runnerId` with
 * `runnerName` in `JobStarted` and `JobCompleted`. **Every one may be absent**: text is then empty, a time null, an
 * id 0. Two things are refused: a request id that is present and cannot be kept exactly, since it would name
 * another job, and a `JobAvailable` with none at all, since the request id is the only thing such a job is taken by.
 */
function jobMessage(entry: Json, type: JobMessage["type"]): JobMessage {
  const absent = entry.runnerRequestId === undefined || entry.runnerRequestId === null;
  if (absent ? type === "available" : !isBigId(entry.runnerRequestId)) throw new WireError("A job message has no request id that can be kept exactly.");
  const base: JobMessageBase = {
    // REPORTED: 0 in all three messages of a directly assigned job. Absent is read as that.
    requestId: absent ? "0" : (entry.runnerRequestId as string),
    ownerName: optionalText(entry.ownerName),
    repositoryName: optionalText(entry.repositoryName),
    jobId: optionalText(entry.jobId),
    workflowRef: optionalText(entry.jobWorkflowRef),
    displayName: optionalText(entry.jobDisplayName),
    runId: isBigId(entry.workflowRunId) ? entry.workflowRunId : "0",
    eventName: optionalText(entry.eventName),
    requestLabels: Array.isArray(entry.requestLabels) ? entry.requestLabels.filter((label): label is string => typeof label === "string") : [],
    queuedAt: decodeTime(entry.queueTime),
    assignedAt: decodeTime(entry.scaleSetAssignTime),
    runnerAssignedAt: decodeTime(entry.runnerAssignTime),
    finishedAt: decodeTime(entry.finishTime),
  };
  if (type === "available" || type === "assigned") return { ...base, type };
  const runner = { runnerId: count(entry.runnerId), runnerName: optionalText(entry.runnerName) };
  return type === "started" ? { ...base, ...runner, type } : { ...base, ...runner, type, result: optionalText(entry.result) };
}

/**
 * `types.go:98-103`, `client.go:706-772`. The envelope's `body` is a string holding a JSON array:
 * two decodes. Any envelope type but `RunnerScaleSetJobMessages` is refused; an entry of a type
 * this release does not know is skipped and counted.
 */
export function decodeMessage(body: string): ScaleSetMessage {
  const envelope = object(parse(body, "The message"), "The message");
  if (envelope.messageType !== "RunnerScaleSetJobMessages") throw new WireError("The message is of a type this release does not know.");
  const messageId = whole(envelope.messageId, "The message's id");
  const inner = typeof envelope.body === "string" && envelope.body.length > 0 ? parse(envelope.body, "The message's body") : [];
  if (!Array.isArray(inner)) throw new WireError("The message's body is not a list.");
  const jobs: JobMessage[] = [];
  let skipped = 0;
  for (const entry of inner) {
    const type = isObject(entry) && typeof entry.messageType === "string" ? MESSAGE_TYPES[entry.messageType] : undefined;
    if (!type) skipped++;
    else jobs.push(jobMessage(entry as Json, type));
  }
  return { messageId, statistics: decodeStatistics(envelope.statistics), jobs, skipped };
}

/** `types.go:119-122`: the request ids GitHub says were taken, as digit strings. */
export function decodeAcquired(body: string): string[] {
  // `value` is a list of 64-bit ids here and nowhere else (`types.go:121`).
  const value = object(parse(body, "The taken jobs", ["value"]), "The taken jobs").value;
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isBigId)) throw new WireError("The taken jobs: the list of ids could not be read.");
  return value;
}

function runner(value: unknown): RunnerReference {
  const ref = object(value, "The runner");
  return { id: whole(ref.id, "The runner's id"), name: optionalText(ref.name), scaleSetId: count(ref.runnerScaleSetId) };
}

/** `types.go:152-161`. The configuration is returned to the caller and appears in no error. */
export function decodeJitConfig(body: string): { runner: RunnerReference; encodedJitConfig: string } {
  const value = object(parse(body, "The one-job configuration"), "The one-job configuration");
  return { runner: runner(value.runner), encodedJitConfig: text(value.encodedJITConfig, "The one-job configuration") };
}

/** `client.go:862-867`: JSON `null` is "no such runner". */
export function decodeRunner(body: string): RunnerReference | null {
  const value = parse(body, "The runner");
  return value === null ? null : runner(value);
}

/** `types.go:143-146`. */
export const decodeRunnerList = (body: string): RunnerReference[] => list(body, "The runners").map(runner);

// ── Refusals ──────────────────────────────────────────────────────────────────

export type KnownException = "runner_exists" | "runner_not_found" | "job_still_running";

export interface ServiceError {
  typeName: string;
  message: string;
  known: KnownException | null;
}

/**
 * `errors.go:205-208`, `:281-313`: `{ typeName, message }`, or plain text. The three type names
 * are found by substring, as the source finds them.
 */
export function decodeError(body: string, contentType: string | null): ServiceError {
  let typeName = "";
  let message = "";
  try {
    const value = JSON.parse(body.charCodeAt(0) === 0xfeff ? body.slice(1) : body) as unknown;
    if (isObject(value)) {
      typeName = optionalText(value.typeName);
      message = optionalText(value.message);
    }
  } catch {
    if ((contentType ?? "").includes("text/plain")) message = body;
  }
  const known: KnownException | null = typeName.includes("AgentExistsException")
    ? "runner_exists"
    : typeName.includes("AgentNotFoundException")
      ? "runner_not_found"
      : typeName.includes("JobStillRunningException")
        ? "job_still_running"
        : null;
  return { typeName, message, known };
}

type HeaderReader = { get(name: string): string | null };

/**
 * `errors.go:152-165`: any 429; a 403 with `Retry-After`, with `X-RateLimit-Remaining: 0`, or
 * whose message speaks of a "secondary rate" limit.
 */
export function isRateLimitedAnswer(status: number, headers: HeaderReader, message: string): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  return headers.get("Retry-After") !== null || headers.get("X-RateLimit-Remaining") === "0" || /\bsecondary rate\b/i.test(message);
}

/** `Retry-After` in seconds, as milliseconds; null when absent or not a number of seconds. */
export function retryAfterMs(headers: HeaderReader): number | null {
  const value = headers.get("Retry-After");
  if (value === null || !/^[0-9]+$/.test(value.trim())) return null;
  return Number(value.trim()) * 1000;
}

/** `http_client.go:304-330`: transport errors (status 0 here), 429, and 5xx except 501. */
export const isRetryableStatus = (status: number): boolean => status === 0 || status === 429 || (status >= 500 && status !== 501);

/**
 * `http_client.go:254-256`, `:351-374`: wait 1 s doubled per attempt, plus up to half of that again
 * at random, never above 30 s. `random` is in [0, 1).
 */
export function retryDelayMs(attempt: number, random: number): number {
  const base = 1000 * 2 ** attempt;
  if (base >= 30_000) return 30_000;
  return Math.min(30_000, base + Math.floor(random * (base / 2 + 1)));
}
/** `http_client.go:254`: retries after the first attempt. */
export const RETRY_MAX = 4;

// ── Shapes, for a report that must hold no values ─────────────────────────────

/**
 * What an answer looks like without what it says: member names, types, the length of a string, the
 * number of digits of a number. A string that holds JSON is opened once more (a message's `body`).
 */
export function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length === 0 ? "[] (empty)" : [`${value.length} × `, shapeOf(value[0], depth + 1)];
  if (typeof value === "object") {
    if (depth > 6) return "{…}";
    return Object.fromEntries(Object.entries(value as Json).map(([name, member]) => [name, shapeOf(member, depth + 1)]));
  }
  if (typeof value === "string") {
    if (depth < 6 && /^\s*[[{]/.test(value)) {
      try {
        return { "string holding JSON": shapeOf(parseBigIds(value, BIG_ID_FIELDS), depth + 1) };
      } catch {
        // Not JSON after all: described as any other string.
      }
    }
    return isBigId(value) && value.length > 0 ? `digits (${value.length})` : `string (${value.length})`;
  }
  if (typeof value === "number") return Number.isInteger(value) ? `integer (${String(Math.abs(value)).length} digits)` : "number";
  return typeof value;
}

/** The shape of a body as text; "not JSON" with its length when it cannot be read. */
export function shapeOfBody(body: string): unknown {
  if (!body) return "empty";
  try {
    return shapeOf(parseBigIds(body, BIG_ID_FIELDS));
  } catch {
    return `not JSON (${body.length} characters)`;
  }
}
