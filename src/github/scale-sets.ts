/**
 * What the server asks of GitHub for runner scale sets (011, contracts/github-port.md), over `fetch`.
 * Every request is built and every answer read by `shared/scale-set-wire.ts`; this file adds the
 * credential exchange, retries, time limits and the classes of failure.
 *
 * Used by the running server when `SCALE_SETS` is on (`src/server.ts`), and by the spike script
 * (scripts/scale-set-spike.ts). Every address GitHub answers with is checked before a token is sent to it
 * (`serviceAddressRefusal`), and no request follows a redirect.
 *
 * Held in memory only, and never logged, returned in a failure or passed to `observe`: the
 * installation token, the registration token, the admin token, a session's queue token and address,
 * and a one-job configuration (which goes to the caller of `generateScaleSetJitConfig` alone).
 */
import {
  acknowledgeRequest,
  acquireJobsRequest,
  ADMIN_TOKEN_MARGIN_MS,
  adminConnectionRequest,
  createScaleSetRequest,
  createSessionRequest,
  decodeAcquired,
  decodeAdminConnection,
  decodeError,
  decodeJitConfig,
  decodeMessage,
  decodeRegistrationToken,
  decodeRunner,
  decodeRunnerGroups,
  decodeRunnerList,
  decodeScaleSet,
  decodeScaleSetList,
  decodeSession,
  deleteScaleSetRequest,
  deleteSessionRequest,
  findRunnerGroupRequest,
  findRunnerRequest,
  findScaleSetRequest,
  generateJitConfigRequest,
  getMessageRequest,
  getRunnerRequest,
  getScaleSetRequest,
  GITHUB_API,
  HEADER_ACTIVITY_ID,
  HEADER_REQUEST_ID,
  isRateLimitedAnswer,
  isRetryableStatus,
  POLL_TIMEOUT_MS,
  refreshSessionRequest,
  registrationTokenRequest,
  removeRunnerRequest,
  RETRY_MAX,
  retryAfterMs,
  retryDelayMs,
  serviceAddressRefusal,
  shapeOfBody,
  userAgent,
  type AdminConnection,
  type QueueAccess,
  type RunnerReference,
  type ScaleSetInfo,
  type ScaleSetMessage,
  type ScaleSetStatistics,
  type WirePlace,
  type WireRequest,
  type WireStyle,
} from "../../shared/scale-set-wire";
import { scrubText } from "../../shared/scrub";
import { systemClock, type Clock } from "../clock";
import { placeKey, type GitHubFailure, type JitRegistration, type Place } from "./client";
import { GITHUB_TIMEOUT_MS, type CredentialStore } from "./credentials";

export type { JobMessage, RunnerReference, ScaleSetInfo, ScaleSetMessage, ScaleSetStatistics } from "../../shared/scale-set-wire";

/** Where a scale set lives: an organization (with its runner group) or a repository. The installation is always named. */
export type ScaleSetPlace = Place & { installationId: number };

/**
 * `conflict`: GitHub says the thing is taken (a second session, a runner's name). `unexpected`: an
 * answer this release cannot read, or a request GitHub calls malformed; nothing is assumed from it.
 * `address_refused`: an answer named an address for the Actions service or a message queue that is not
 * `https:` on a host of GitHub's (`serviceAddressRefusal`); no token was sent to it.
 */
export type ScaleSetFailure = GitHubFailure | "conflict" | "unexpected" | "address_refused";

export interface ScaleSetRefusal {
  ok: false;
  failure: ScaleSetFailure;
  /** The HTTP status; 0 when no answer came. */
  status: number;
  /** The identifiers a support request quotes. Never a token. */
  activityId?: string;
  requestId?: string;
  /** For `rate_limited`, when GitHub said how long. */
  retryAfterMs?: number;
  /** GitHub's type name for the refusal, when it gave one. */
  typeName?: string;
  /** GitHub's own sentence, scrubbed and cut short, for the operator. */
  detail?: string;
}
export type ScaleSetResult<T> = { ok: true; value: T } | ScaleSetRefusal;

/** Held in memory by the session's owner. Only `sessionId` may be stored. */
export interface ScaleSetSession {
  sessionId: string;
  scaleSetId: number;
  statistics: ScaleSetStatistics | null;
  /** Opaque: the queue's address and token live inside the port. */
  handle: symbol;
}

export interface PollOptions {
  lastMessageId: number;
  maxCapacity: number;
  signal?: AbortSignal;
  /** Asks for a connection of its own, where the runtime allows it (the spike's second way of polling, L-05). */
  freshConnection?: boolean;
}

/** One answer, described without its content. What the spike's report is made of. */
export interface Observation {
  call: string;
  method: string;
  /** The path with every id replaced. */
  shape: string;
  host: "rest" | "actions";
  /** 0: no answer. */
  status: number;
  ms: number;
  /** Header names only, lower case, sorted. */
  headerNames: string[];
  /** The `x-ratelimit-*` headers, which are counters and not secrets. */
  rate: Record<string, string>;
  /** Member names and types of the body; no values. */
  bodyShape: unknown;
  attempt: number;
}

export interface ScaleSetPort {
  /** Makes (or, with `fresh`, repeats) the credential exchange for a place. Returns when the admin token ends, never the token. */
  connect(place: ScaleSetPlace, options?: { fresh?: boolean }): Promise<ScaleSetResult<{ expiresAt: number }>>;
  /** Organization only. More than one group of that name is `conflict`. */
  findRunnerGroupId(place: ScaleSetPlace, groupName: string): Promise<ScaleSetResult<number | null>>;
  /** Only to find whether a name is taken: a set found this way is never adopted. More than one is `conflict`. */
  findScaleSet(place: ScaleSetPlace, runnerGroupId: number, name: string): Promise<ScaleSetResult<ScaleSetInfo | null>>;
  getScaleSet(place: ScaleSetPlace, id: number): Promise<ScaleSetResult<ScaleSetInfo | null>>;
  /** The only label is the name, unless the spike names others (L-10). */
  createScaleSet(place: ScaleSetPlace, set: { name: string; runnerGroupId: number; labels?: string[] }): Promise<ScaleSetResult<ScaleSetInfo>>;
  /** Already gone counts as done. */
  deleteScaleSet(place: ScaleSetPlace, id: number): Promise<ScaleSetResult<null>>;
  /** A second session on one scale set is `conflict`. */
  openSession(place: ScaleSetPlace, scaleSetId: number, owner: string): Promise<ScaleSetResult<ScaleSetSession>>;
  /** Needs only the admin token, so a session remembered from before a crash can be closed. Gone counts as done. */
  closeSession(place: ScaleSetPlace, scaleSetId: number, sessionId: string): Promise<ScaleSetResult<null>>;
  /** Forgets a session here without telling GitHub, as a crash would. */
  abandonSession(session: ScaleSetSession): void;
  /** One long poll: a message, or null when none arrived. Not retried here; the caller's loop decides. */
  nextMessage(session: ScaleSetSession, options: PollOptions): Promise<ScaleSetResult<ScaleSetMessage | null>>;
  acknowledge(session: ScaleSetSession, messageId: number): Promise<ScaleSetResult<null>>;
  /** Returns the ids GitHub says were taken. */
  acquireJobs(session: ScaleSetSession, requestIds: string[]): Promise<ScaleSetResult<string[]>>;
  /** A runner of that name already registered is `conflict`. */
  generateScaleSetJitConfig(place: ScaleSetPlace, scaleSetId: number, runner: { name: string }): Promise<ScaleSetResult<JitRegistration>>;
  getScaleSetRunner(place: ScaleSetPlace, runnerId: number): Promise<ScaleSetResult<RunnerReference | null>>;
  /** The runner registered under exactly this name, or null. */
  findScaleSetRunner(place: ScaleSetPlace, name: string): Promise<ScaleSetResult<RunnerReference | null>>;
  /** `busy` when GitHub refuses because a job is running; gone counts as removed. */
  removeScaleSetRunner(place: ScaleSetPlace, runnerId: number): Promise<ScaleSetResult<"removed" | "busy">>;
}

export interface ScaleSetLogEntry {
  call: string;
  method: string;
  shape: string;
  status: number;
  activityId?: string;
  requestId?: string;
}

export interface ScaleSetDeps {
  credentials: Pick<CredentialStore, "installationToken">;
  /** The release, for the User-Agent. */
  version: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  clock?: Clock;
  /** Waits between attempts. Rejects when the signal fires. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  /** A signal that fires after `ms`. A test hands out its own. */
  timeout?: (ms: number) => AbortSignal;
  timeoutMs?: number;
  pollTimeoutMs?: number;
  apiBase?: string;
  style?: WireStyle;
  subsystem?: string;
  /**
   * Replaces the check of an address GitHub answered with (`serviceAddressRefusal`): the reason it may not be used,
   * or null. For a test against a stand-in on a local socket, and for nothing else: there is no setting, variable
   * or flag that reaches this, so a running server always uses the reviewed list.
   */
  serviceAddressRefusal?: (address: string) => string | null;
  /** Method, path shape, status and request ids. Never a header's value or a body. */
  log?: (entry: ScaleSetLogEntry) => void;
  observe?: (observation: Observation) => void;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });

const wirePlace = (place: ScaleSetPlace): WirePlace => (place.kind === "organization" ? { kind: "organization", org: place.org } : { kind: "repository", repoFullName: place.repoFullName });

interface Answer {
  status: number;
  headers: Headers;
  text: string;
}
const NO_ANSWER: Answer = { status: 0, headers: new Headers(), text: "" };
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

interface Held {
  place: ScaleSetPlace;
  scaleSetId: number;
  sessionId: string;
  queue: QueueAccess;
}

export function createScaleSetPort(deps: ScaleSetDeps): ScaleSetPort {
  const {
    credentials,
    fetch: fetchImpl = fetch,
    clock = systemClock,
    sleep = defaultSleep,
    random = Math.random,
    timeout = (ms: number) => AbortSignal.timeout(ms),
    timeoutMs = GITHUB_TIMEOUT_MS,
    pollTimeoutMs = POLL_TIMEOUT_MS,
    apiBase = GITHUB_API,
    style = "go",
  } = deps;
  const addressRefusal = deps.serviceAddressRefusal ?? ((address: string) => serviceAddressRefusal(address, apiBase));
  /** The refusal for an address that may not be used. It carries the reason and nothing of the answer. */
  const badAddress = (what: string, why: string): ScaleSetRefusal => ({ ok: false, failure: "address_refused", status: 0, detail: `${what}: ${why}. Nothing was sent to it.` });
  const agent = (scaleSetId = 0) => userAgent({ version: deps.version, scaleSetId, subsystem: deps.subsystem }, style);

  /** One admin connection per place, and at most one exchange under way for it. */
  const connections = new Map<string, AdminConnection>();
  const exchanging = new Map<string, Promise<ScaleSetResult<AdminConnection>>>();
  const sessions = new Map<symbol, Held>();

  /** One request, once. A failure to get any answer is status 0. */
  async function send(request: WireRequest, host: Observation["host"], attempt: number, limitMs: number, options: { signal?: AbortSignal; fresh?: boolean } = {}): Promise<Answer> {
    const started = clock.now();
    let answer = NO_ANSWER;
    try {
      const limit = timeout(limitMs);
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body === null ? {} : { body: request.body }),
        signal: options.signal ? AbortSignal.any([options.signal, limit]) : limit,
        // Every request here carries a token. A redirect is never followed: it would carry the token to wherever
        // the answer points. It ends the request, which is then "no answer".
        redirect: "error",
        ...(options.fresh ? { keepalive: false } : {}),
      });
      answer = { status: response.status, headers: response.headers, text: await response.text() };
    } catch {
      // No answer, or one that ended before its body did. The error's text goes nowhere: it can name the URL.
      answer = NO_ANSWER;
    }
    const activityId = answer.headers.get(HEADER_ACTIVITY_ID) ?? undefined;
    const requestId = answer.headers.get(HEADER_REQUEST_ID) ?? undefined;
    deps.log?.({ call: request.call, method: request.method, shape: request.shape, status: answer.status, ...(activityId ? { activityId } : {}), ...(requestId ? { requestId } : {}) });
    if (deps.observe) {
      const names = [...answer.headers.keys()].map((name) => name.toLowerCase()).sort();
      deps.observe({
        call: request.call,
        method: request.method,
        shape: request.shape,
        host,
        status: answer.status,
        ms: clock.now() - started,
        headerNames: names,
        rate: Object.fromEntries(names.filter((name) => name.startsWith("x-ratelimit-")).map((name) => [name, answer.headers.get(name) ?? ""])),
        bodyShape: shapeOfBody(answer.text),
        attempt,
      });
    }
    return answer;
  }

  /** The same, tried again as GitHub's client tries again; `also` adds statuses for one call. */
  async function sendWithRetry(build: () => WireRequest, host: Observation["host"], also: number[] = [], signal?: AbortSignal): Promise<Answer> {
    for (let attempt = 0; ; attempt++) {
      const answer = await send(build(), host, attempt, timeoutMs, { signal });
      const again = isRetryableStatus(answer.status) || also.includes(answer.status);
      if (!again || attempt >= RETRY_MAX || signal?.aborted) return answer;
      // `http_client.go:361-366`: a 429 or 503 that says how long is waited for in full.
      const told = answer.status === 429 || answer.status === 503 ? retryAfterMs(answer.headers) : null;
      try {
        await sleep(told ?? retryDelayMs(attempt, random()), signal);
      } catch {
        return answer;
      }
    }
  }

  function refusal(answer: Answer, overrides: Partial<ScaleSetRefusal> = {}): ScaleSetRefusal {
    const error = answer.status === 0 ? { typeName: "", message: "", known: null } : decodeError(answer.text, answer.headers.get("Content-Type"));
    const status = answer.status;
    let failure: ScaleSetFailure;
    if (status === 0 || (status >= 500 && status !== 501)) failure = "unreachable";
    else if (isRateLimitedAnswer(status, answer.headers, error.message)) failure = "rate_limited";
    else if (status === 409 || error.known === "runner_exists") failure = "conflict";
    else if (status === 404 || status === 410 || error.known === "runner_not_found") failure = "gone";
    else if (status === 401 || status === 403) failure = "not_permitted";
    else failure = "unexpected";
    const activityId = answer.headers.get(HEADER_ACTIVITY_ID);
    const requestId = answer.headers.get(HEADER_REQUEST_ID);
    const wait = failure === "rate_limited" ? retryAfterMs(answer.headers) : null;
    return {
      ok: false,
      failure,
      status,
      ...(activityId ? { activityId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(wait === null ? {} : { retryAfterMs: wait }),
      ...(error.typeName ? { typeName: scrubText(error.typeName).slice(0, 120) } : {}),
      ...(error.message ? { detail: scrubText(error.message).slice(0, 300) } : {}),
      ...overrides,
    };
  }
  /** An answer that came with the right status and could not be read. Its content goes nowhere. */
  const unreadable = (answer: Answer): ScaleSetRefusal => refusal({ ...answer, text: "" }, { failure: "unexpected" });

  function decoded<T>(answer: Answer, expected: number, decode: (text: string) => T): ScaleSetResult<T> {
    if (answer.status !== expected) return refusal(answer);
    try {
      return ok(decode(answer.text));
    } catch {
      return unreadable(answer);
    }
  }

  /** `client.go:1151-1191`: installation token, registration token, then the exchange. */
  async function exchange(place: ScaleSetPlace): Promise<ScaleSetResult<AdminConnection>> {
    let installationToken: string;
    try {
      installationToken = (await credentials.installationToken(place.installationId)).token;
    } catch (error) {
      const status = (error as { status?: number }).status ?? 0;
      const headers = new Headers(Object.entries((error as { response?: { headers?: Record<string, string> } }).response?.headers ?? {}).map(([name, value]) => [name, String(value)] as [string, string]));
      // An installation that issues no token is `gone`, as everywhere else in the server.
      return refusal({ status, headers, text: "" }, status === 401 || status === 404 || (status === 403 && !isRateLimitedAnswer(status, headers, "")) ? { failure: "gone" } : {});
    }
    const registration = decoded(await sendWithRetry(() => registrationTokenRequest(wirePlace(place), installationToken, agent(), apiBase), "rest"), 201, decodeRegistrationToken);
    if (!registration.ok) return registration;
    // `client.go:1075-1078`: a new registration token is not always usable at once, so this request alone is tried again on 401 and 403.
    const answer = await sendWithRetry(() => adminConnectionRequest(wirePlace(place), registration.value.token, agent(), apiBase, style), "rest", [401, 403]);
    if (answer.status < 200 || answer.status > 299) return refusal(answer);
    let conn: AdminConnection;
    try {
      conn = decodeAdminConnection(answer.text);
    } catch {
      return unreadable(answer);
    }
    // The address of the Actions service is an answer. The admin token is sent to it from here on, so it is looked at first.
    const why = addressRefusal(conn.url);
    return why === null ? ok(conn) : badAddress("The address GitHub gave for its Actions service was not used", why);
  }

  async function connection(place: ScaleSetPlace, fresh = false): Promise<ScaleSetResult<AdminConnection>> {
    const key = placeKey(place);
    const held = connections.get(key);
    if (!fresh && held && held.expiresAt - clock.now() > ADMIN_TOKEN_MARGIN_MS) return ok(held);
    // `client.go:1156-1161`: callers that arrive together share one exchange.
    let running = exchanging.get(key);
    if (!running) {
      connections.delete(key);
      running = exchange(place).then((result) => {
        if (result.ok) connections.set(key, result.value);
        exchanging.delete(key);
        return result;
      });
      exchanging.set(key, running);
    }
    return running;
  }

  /**
   * A request made with the admin token. On 401 the exchange is made anew and the request sent once
   * more: GitHub's client does not do this (it trusts the token's stated expiry); it is added here
   * for a token that ends early.
   */
  async function admin(place: ScaleSetPlace, build: (conn: AdminConnection) => WireRequest): Promise<Answer | ScaleSetRefusal> {
    let conn = await connection(place);
    if (!conn.ok) return conn;
    let answer = await sendWithRetry(() => build((conn as { value: AdminConnection }).value), "actions");
    if (answer.status !== 401) return answer;
    conn = await connection(place, true);
    if (!conn.ok) return conn;
    answer = await sendWithRetry(() => build((conn as { value: AdminConnection }).value), "actions");
    return answer;
  }
  const isRefusal = (value: Answer | ScaleSetRefusal): value is ScaleSetRefusal => "ok" in value;

  function held(session: ScaleSetSession): Held | ScaleSetRefusal {
    return sessions.get(session.handle) ?? { ok: false, failure: "gone", status: 0, detail: "This session is not open here." };
  }

  /** `session_client.go:81-102`: a new queue token for the same session. */
  async function refresh(entry: Held): Promise<ScaleSetRefusal | null> {
    const answer = await admin(entry.place, (conn) => refreshSessionRequest(conn, agent(entry.scaleSetId), entry.scaleSetId, entry.sessionId));
    if (isRefusal(answer)) return answer;
    const session = decoded(answer, 200, decodeSession);
    if (!session.ok) return session;
    const why = addressRefusal(session.value.queue.url);
    if (why !== null) return badAddress("The address GitHub gave for the session's messages was not used", why);
    entry.queue = session.value.queue;
    return null;
  }

  /** A request made with the queue token: on 401 the session is refreshed and the request sent once more. */
  async function withQueue(session: ScaleSetSession, run: (entry: Held) => Promise<Answer | ScaleSetRefusal>): Promise<Answer | ScaleSetRefusal> {
    const entry = held(session);
    if ("ok" in entry) return entry;
    const first = await run(entry);
    if (isRefusal(first) || first.status !== 401) return first;
    const refused = await refresh(entry);
    if (refused) return refused.failure === "gone" || refused.failure === "not_permitted" ? { ...refused, failure: "not_permitted" as const } : refused;
    return run(entry);
  }

  return {
    async connect(place, options = {}) {
      const conn = await connection(place, options.fresh === true);
      return conn.ok ? ok({ expiresAt: conn.value.expiresAt }) : conn;
    },

    async findRunnerGroupId(place, groupName) {
      const answer = await admin(place, (conn) => findRunnerGroupRequest(conn, agent(), groupName));
      if (isRefusal(answer)) return answer;
      const groups = decoded(answer, 200, decodeRunnerGroups);
      if (!groups.ok) return groups;
      // The service is asked by name; only an exact match is taken as that group.
      const named = groups.value.filter((group) => group.name === groupName);
      if (named.length > 1) return refusal({ ...answer, text: "" }, { failure: "conflict" });
      return ok(named[0]?.id ?? null);
    },

    async findScaleSet(place, runnerGroupId, name) {
      const answer = await admin(place, (conn) => findScaleSetRequest(conn, agent(), runnerGroupId, name));
      if (isRefusal(answer)) return answer;
      const sets = decoded(answer, 200, decodeScaleSetList);
      if (!sets.ok) return sets;
      if (sets.value.length > 1) return refusal({ ...answer, text: "" }, { failure: "conflict" });
      return ok(sets.value[0] ?? null);
    },

    async getScaleSet(place, id) {
      const answer = await admin(place, (conn) => getScaleSetRequest(conn, agent(id), id));
      if (isRefusal(answer)) return answer;
      return answer.status === 404 ? ok(null) : decoded(answer, 200, decodeScaleSet);
    },

    async createScaleSet(place, set) {
      const answer = await admin(place, (conn) => createScaleSetRequest(conn, agent(), set, style));
      if (isRefusal(answer)) return answer;
      const created = decoded(answer, 200, decodeScaleSet);
      if (!created.ok) return created;
      return created.value ? ok(created.value) : unreadable(answer);
    },

    async deleteScaleSet(place, id) {
      const answer = await admin(place, (conn) => deleteScaleSetRequest(conn, agent(id), id));
      if (isRefusal(answer)) return answer;
      return answer.status === 204 || answer.status === 404 ? ok(null) : refusal(answer);
    },

    async openSession(place, scaleSetId, owner) {
      const answer = await admin(place, (conn) => createSessionRequest(conn, agent(scaleSetId), scaleSetId, owner, style));
      if (isRefusal(answer)) return answer;
      const session = decoded(answer, 200, decodeSession);
      if (!session.ok) return session;
      const why = addressRefusal(session.value.queue.url);
      if (why !== null) {
        // The session exists at GitHub and would shut out the next one: it is closed, with the admin token, at the
        // service's own address, which was checked. The queue token goes nowhere.
        await admin(place, (conn) => deleteSessionRequest(conn, agent(scaleSetId), scaleSetId, session.value.sessionId));
        return badAddress("The address GitHub gave for the session's messages was not used", why);
      }
      const handle = Symbol("scale-set-session");
      sessions.set(handle, { place, scaleSetId, sessionId: session.value.sessionId, queue: session.value.queue });
      return ok({ sessionId: session.value.sessionId, scaleSetId, statistics: session.value.statistics, handle });
    },

    async closeSession(place, scaleSetId, sessionId) {
      for (const [handle, entry] of sessions) if (entry.sessionId === sessionId) sessions.delete(handle);
      const answer = await admin(place, (conn) => deleteSessionRequest(conn, agent(scaleSetId), scaleSetId, sessionId));
      if (isRefusal(answer)) return answer;
      return answer.status === 204 || answer.status === 404 ? ok(null) : refusal(answer);
    },

    abandonSession(session) {
      sessions.delete(session.handle);
    },

    async nextMessage(session, options) {
      const answer = await withQueue(session, async (entry) =>
        send(getMessageRequest(entry.queue, agent(entry.scaleSetId), options.lastMessageId, options.maxCapacity), "actions", 0, pollTimeoutMs, { signal: options.signal, fresh: options.freshConnection })
      );
      if (isRefusal(answer)) return answer;
      if (answer.status === 202) return ok(null);
      return decoded(answer, 200, decodeMessage);
    },

    async acknowledge(session, messageId) {
      // No signal: an acknowledgement is not given up because the caller is stopping (`listener/listener.go:176-178`).
      const answer = await withQueue(session, (entry) => sendWithRetry(() => acknowledgeRequest(entry.queue, agent(entry.scaleSetId), messageId), "actions"));
      if (isRefusal(answer)) return answer;
      return answer.status === 204 ? ok(null) : refusal(answer);
    },

    async acquireJobs(session, requestIds) {
      const answer = await withQueue(session, async (entry) => {
        const conn = await connection(entry.place);
        if (!conn.ok) return conn;
        return sendWithRetry(() => acquireJobsRequest(conn.value, entry.queue, agent(entry.scaleSetId), entry.scaleSetId, requestIds), "actions");
      });
      if (isRefusal(answer)) return answer;
      return decoded(answer, 200, decodeAcquired);
    },

    async generateScaleSetJitConfig(place, scaleSetId, runner) {
      const answer = await admin(place, (conn) => generateJitConfigRequest(conn, agent(scaleSetId), scaleSetId, runner));
      if (isRefusal(answer)) return answer;
      const config = decoded(answer, 200, decodeJitConfig);
      return config.ok ? ok({ jitConfig: config.value.encodedJitConfig, runnerId: config.value.runner.id }) : config;
    },

    async getScaleSetRunner(place, runnerId) {
      const answer = await admin(place, (conn) => getRunnerRequest(conn, agent(), runnerId));
      if (isRefusal(answer)) return answer;
      if (answer.status === 404) return ok(null);
      const found = decoded(answer, 200, decodeRunner);
      return !found.ok && found.failure === "gone" ? ok(null) : found;
    },

    async findScaleSetRunner(place, name) {
      const answer = await admin(place, (conn) => findRunnerRequest(conn, agent(), name));
      if (isRefusal(answer)) return answer;
      const found = decoded(answer, 200, decodeRunnerList);
      return found.ok ? ok(found.value.find((runner) => runner.name === name) ?? null) : found;
    },

    async removeScaleSetRunner(place, runnerId) {
      const answer = await admin(place, (conn) => removeRunnerRequest(conn, agent(), runnerId));
      if (isRefusal(answer)) return answer;
      if (answer.status === 204 || answer.status === 404) return ok("removed" as const);
      const known = decodeError(answer.text, answer.headers.get("Content-Type")).known;
      if (known === "job_still_running") return ok("busy" as const);
      if (known === "runner_not_found") return ok("removed" as const);
      return refusal(answer);
    },
  };
}
