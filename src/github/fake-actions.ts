/**
 * A stand-in for GitHub's Actions service as the scale set calls see it (011), for tests and for
 * trying the spike. It speaks the wire: requests come in as HTTP requests and are checked against
 * what GitHub's Go client sends, so the real port (`scale-sets.ts`) is what talks to it, in memory
 * through `fetch` below or over a socket through `Bun.serve({ fetch: fake.handle })`.
 *
 * **It is written from the same reading of the source as the port.** Where the source does not say
 * what the service does, the behaviour here is an assumption, marked `ASSUMED`, with a switch where
 * the spike has to cope with either answer. It proves the logic, never GitHub.
 *
 * It plays both ways a job can reach a scale set (research.md R21): assigned directly, with no
 * `JobAvailable` and nothing to take (`flow = "assigned-directly"`, the default: what the first live
 * run was reported to show), and announced first, to be taken with an acquire call
 * (`flow = "available-first"`: what the Go client's acquire code is for).
 */
import { randomBytes, randomUUID } from "crypto";
import { parseIdArray } from "../../shared/bigids";
import { API_VERSION, HEADER_MAX_CAPACITY, NIL_UUID } from "../../shared/scale-set-wire";

/** What the stand-in needs of the REST fake it sits beside. */
export interface ActionsHost {
  now: () => number;
  /** Repositories with their ids, to resolve a runner group's members. */
  allRepos(): Array<{ id: number; fullName: string; private: boolean }>;
  /** Runner groups of organizations, by REST id. */
  groups: Map<number, { id: number; name: string; org: string; repositoryIds: number[] }>;
  /** Installations: whose account, what they may do, whether GitHub still issues tokens for them. */
  installations: Array<{ id: number; account: string; permissions: Record<string, string>; suspended: boolean }>;
  /** The REST calls the spike makes, answered by the REST fake; only a stand-in served over a socket needs them. */
  listRepos?(installationId?: number): Promise<Array<{ id: number; fullName: string; private: boolean }>>;
  createRunnerGroup?(installationId: number, org: string, group: { name: string; repositoryIds: number[] }): Promise<{ ok: true; value: { id: number; name: string } } | { ok: false; failure: string }>;
  deleteRunnerGroup?(installationId: number, org: string, groupId: number): Promise<unknown>;
  /**
   * What REST shows of a scale set's job, kept by the REST fake: a job is queued in a repository, a runner takes it,
   * it ends. REPORTED 2026-12-30: the runner is in the REST runner list, and a job's REST id is not the id in a message.
   */
  scaleSetJobQueued?(job: FakeScaleSetJob): void;
  scaleSetJobStarted?(job: FakeScaleSetJob, runner: { id: number; name: string }): void;
  scaleSetJobEnded?(job: FakeScaleSetJob, runnerName: string | null, result: string): void;
}

export interface FakeScaleSet {
  id: number;
  tenant: string;
  name: string;
  runnerGroupId: number;
  labels: string[];
  disableUpdate: boolean;
  createdOn: string;
  /** The capacity last reported by a poll; null before any. */
  capacity: number | null;
  /** The capacity that stood before the last raise, and when the raised one begins to count (`capacityRaiseDelayMs`). */
  capacityBefore?: number;
  capacityActsAt?: number;
  nextMessageId: number;
  /** Messages not yet acknowledged, oldest first. */
  queue: Array<{ id: number; jobs: Array<Record<string, unknown>> }>;
}

export interface FakeSession {
  id: string;
  scaleSetId: number;
  owner: string;
  queueToken: string;
  /** When a poll or refresh last used it. */
  seenAt: number;
  /** The last message acknowledged in this session (`redeliverAcknowledged`). */
  acknowledged?: { id: number; jobs: Array<Record<string, unknown>> };
}

/** `waiting`: routed to a scale set that has not been told of it (the direct flow, before it is assigned). */
export type FakeJobState = "waiting" | "available" | "assigned" | "running" | "completed" | "unrouted";

export type FakeFlow = "assigned-directly" | "available-first";

export interface FakeScaleSetJob {
  /** `runnerRequestId`, as digits. */
  requestId: string;
  scaleSetId: number | null;
  repoFullName: string;
  jobId: string;
  runId: string;
  /** `jobDisplayName`. */
  displayName: string;
  labels: string[];
  state: FakeJobState;
  /** Queued while the stand-in assigned directly: it is never announced as available, and there is nothing to take. */
  direct: boolean;
  /** The direct flow: not assigned again before this time (the delay after an assignment was taken back). */
  notBefore: number;
  queuedAt: number;
  assignedAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  runnerId: number | null;
  /** How often GitHub took the assignment back for want of a runner. */
  requeues: number;
  result: string | null;
  /** Queued while nobody listened, with `assignAfterGap` off: not assigned until something else is queued for the scale set. */
  stalled?: boolean;
}

export interface FakeScaleSetRunner {
  id: number;
  name: string;
  scaleSetId: number;
  online: boolean;
  /** The request id of the job it runs. */
  job: string | null;
  jitConfig: string;
}

export interface FakeWireRequest {
  method: string;
  /** The path as sent, ids and all: the stand-in is the only one that sees it. */
  path: string;
  host: "rest" | "actions";
  /** `Bearer`, `RemoteAuth` or none. */
  scheme: string;
  status: number;
}

interface Tenant {
  id: string;
  /** `org:<name>` or `repo:<owner>/<name>`. */
  place: string;
  installationId: number;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/** 2^53 + 1000: every request id the stand-in gives is one a JavaScript number cannot hold. */
const FIRST_REQUEST_ID = 9007199254741992n;

export class FakeActionsService {
  constructor(private host: ActionsHost) {}

  // ── Switches ────────────────────────────────────────────────────────────────
  /** Where the stand-in says the Actions service is. A test serving it over a socket sets its own. */
  origin = "https://actions.fake.test";
  /** How long an admin token lasts. */
  adminLifetimeMs = 60 * 60_000;
  /** How long an empty poll is held (`README.md:93-97`: about 50 seconds). */
  holdMs = 50_000;
  /**
   * How a poll waits: by default it moves this stand-in's own time forward and answers at once, so
   * a test never sleeps. Served over a socket it is replaced by a real timer.
   */
  wait: (ms: number, signal: AbortSignal | null) => Promise<void> = async (ms) => {
    this.skew += ms;
  };
  /** Time the stand-in has let pass by itself, on top of the host's clock. */
  skew = 0;
  /** Every JSON answer begins with a byte order mark (`client.go:1128-1130`). */
  byteOrderMark = false;
  /** The first uses of a new registration token are refused, as the source says can happen (`client.go:1075-1078`). */
  registrationDelay: { uses: number; status: 401 | 403 } = { uses: 0, status: 401 };
  /** ASSUMED offset between the group id the Actions service gives and the REST id (L-12). 0: they agree. */
  groupIdOffset = 0;
  /** ASSUMED: a session nobody polled for this long no longer blocks a new one (L-14). null: it blocks until closed. */
  sessionIdleMs: number | null = null;
  /**
   * How a job reaches a scale set, decided for each job as it is queued (research.md R21).
   * `assigned-directly`: GitHub assigns it to the scale set by itself, as far as the capacity last
   * reported allows; the first thing a listener hears is `JobAssigned`, and no acquire call is part
   * of it. That is the flow GitHub's README describes (`README.md:15-21`) and the client was first
   * released for (no acquire call before commit `22bae12`). `available-first`: the job is announced
   * with `JobAvailable` and stays unassigned until it is taken (`listener/listener.go:111-112`).
   * ASSUMED: which of the two the service uses when; no source says.
   */
  flow: FakeFlow = "assigned-directly";
  /**
   * ASSUMED: what `runnerRequestId` holds in the messages of a job that was assigned directly.
   * `zero`: always 0 (the first live run was reported to show a single digit, and a third party
   * reported 0); `own`: the job's id. Code that keys on the request id must survive `zero`.
   */
  directRequestIds: "zero" | "own" = "zero";
  /**
   * An assigned job that got no runner for this long is taken back: `JobCompleted` with `canceled` and no runner
   * named, then the job comes again (`README.md:114-118`; L-08). 300 seconds, the default, is REPORTED by the
   * operator for the full run of 2026-12-30 (canceled at 300 s and at 600 s); not verified by us. null: never.
   */
  unassignAfterMs: number | null = 300_000;
  /**
   * The direct flow assigns a job again this long after its n-th assignment was taken back, times n. 0, the default,
   * is REPORTED 2026-12-30 (assigned again 0 to 2 seconds after each take-back, while the capacity allowed). The
   * source's "incremental delays" (`README.md:116`) were not seen in that run; another value plays them.
   */
  reassignDelayMs = 0;
  // ── Settings for what nobody has measured (011 T055). Each default is named as REPORTED or ASSUMED. ──
  /**
   * What follows the third assignment of a job that still has no runner (L-08). `stays`, the default: it stays
   * assigned and is not taken back again — REPORTED 2026-12-30: assigned at 0 s, 302 s and 600 s, then nothing for
   * the 15 minutes that were watched, the run showing "queued" at GitHub throughout. `assigned-again`: it goes on
   * being taken back and assigned for as long as no runner comes. `fails`: it ends, failed, when the third wait runs
   * out (a third party reports jobs failing with "not acquired … even after multiple attempts").
   */
  afterThirdAssignment: "stays" | "assigned-again" | "fails" = "stays";
  /**
   * Whether a runner that comes online after the third assignment is given the job that stayed assigned. NOT
   * MEASURED: the run of 2026-12-30 ended that job by cancelling its run. True is ASSUMED, the default. False: the
   * job stays assigned whatever comes online, until its run is cancelled.
   */
  lateRunnerGetsStuckJob = true;
  /**
   * What the totals of a session say when it is opened while a job is assigned and has no runner. True, the default,
   * is REPORTED 2026-12-30: "assigned 1 AND busy 1, with no runner" — `totalBusyRunners` counts the assigned job
   * although no runner exists. False: only runners that run a job are counted. Nothing may be started or withheld
   * on `totalBusyRunners` or `totalRunningJobs`.
   */
  openingTotalsCountAssignedAsBusy = true;
  /**
   * Whether the capacity last reported holds jobs back (L-06). True, the default, is REPORTED 2026-12-30: with a
   * capacity of 0 for five minutes no message came and every total was 0. False: every waiting job is assigned at
   * once, whatever was reported.
   */
  capacityHoldsJobs = true;
  /**
   * Whether a job whose assignment was taken back is held by the capacity like a new one. NOT MEASURED: the capacity
   * was 1 throughout the take-backs of the run of 2026-12-30. True is ASSUMED, the default: it waits until the
   * capacity has room. False: it is assigned again at once whatever was reported, and so spends its three
   * assignments with no runner if no slot frees in time.
   */
  capacityHoldsTakenBackJobs = true;
  /**
   * What happens to a job that is assigned and has no runner when a poll reports a capacity below the jobs assigned.
   * NOT MEASURED. `stays`, ASSUMED, the default: nothing; it stays assigned and its take-back time runs on.
   * `taken_back`: it is taken back at once, which counts as one of its assignments.
   */
  capacityLoweredUnderAssigned: "stays" | "taken_back" = "stays";
  /** Whether the totals count a job that the capacity holds back, as `totalAvailableJobs` (L-06). Not, the default, is REPORTED 2026-12-30 ("totals all 0"). */
  totalsCountHeldJobs = false;
  /** How long after a poll raised the capacity the higher number begins to count (L-06). 0, the default, is REPORTED 2026-12-30 ("assigned at once with capacity 1"). */
  capacityRaiseDelayMs = 0;
  /**
   * Whether jobs queued while nobody listened are assigned when a session opens again (L-16). True, the default, is
   * REPORTED 2026-12-30 for one job and three minutes without a listener. False: they stay unassigned until
   * another job is queued for the scale set, as one third party reports for longer gaps (not measured).
   */
  assignAfterGap = true;
  /**
   * Whether a job keeps the id its messages carry when its assignment is taken back (L-08). False, the default, is
   * REPORTED 2026-12-30: each new assignment came under a NEW job id. True plays the other way.
   */
  stableJobIdAcrossTakeBack = false;
  /**
   * How far a runner's id in the REST list is from the id the one-job configuration call gave (not reported).
   * 0 (ASSUMED, the default): they agree.
   */
  restRunnerIdOffset = 0;

  /** A job that started ends by itself, succeeded, after this long. null: only when a test says so. */
  jobRunsMs: number | null = null;
  /** ASSUMED: an available job nobody took is announced again after this long (L-07). null: never. */
  reannounceAfterMs: number | null = null;
  /** When true, a job is announced to a scale set whatever its runner group allows: the boundary failing (L-13). */
  boundaryLeaks = false;
  /** When true, a User-Agent that is not the JSON object of the Go client is refused (L-03). */
  requireGoShapes = false;
  /** Headers added to every Actions service answer. */
  serviceHeaders: Record<string, string> = { ActivityId: "fake-activity", "X-GitHub-Request-Id": "FAKE:REQ" };
  /**
   * Whether closing a session leaves the capacity last reported standing (STRICTER than before, ASSUMED, the
   * default): nothing is assigned while nobody listens, and the number counts again from the moment a session is
   * opened until a poll of it says another. False: closing clears it, and a new session has none until its first poll.
   * NOT MEASURED either way.
   */
  capacityOutlivesSession = true;
  /**
   * When a number lower than the one standing begins to count (STRICTER than before, ASSUMED, the default
   * `answered`): only when the poll that carried it is answered — so not while that poll is held, and never if it
   * was ended first or did not arrive. A higher number counts on arrival (REPORTED: "assigned at once with capacity
   * 1"). `arrival`: a lower number counts on arrival too. NOT MEASURED.
   */
  lowerCapacityCounts: "answered" | "arrival" = "answered";
  /**
   * Whether a message that was acknowledged is sent again to a listener whose poll does not name it as the last one
   * read (STRICTER than before, the default): `README.md:105-112` gives the first message after `lastMessageId`, and
   * says nothing of an acknowledgement making that unnecessary. A new session is not sent what an earlier one acknowledged.
   */
  redeliverAcknowledged = true;
  /** How often a message was delivered after it had been acknowledged in the same session. A correct listener: 0. */
  redelivered = 0;
  /**
   * Answers given instead of the real one, first match first. Each is used once, or `times` times (Infinity: until
   * taken out). `hang`: never answer.
   */
  inject: Array<{ when: (request: Request, url: URL) => boolean; respond: Response | "hang" | (() => Response); times?: number }> = [];

  /** GitHub limits requests that match, `times` times (for ever unless said), each answered 429 with `Retry-After`. Returns how to end it. */
  rateLimit(when: (request: Request, url: URL) => boolean, retryAfterSeconds: number | null, times = Infinity): () => void {
    const entry = { when, respond: () => new Response("{}", { status: 429, headers: retryAfterSeconds === null ? {} : { "Retry-After": String(retryAfterSeconds) } }), times };
    this.inject.push(entry);
    return () => void (this.inject = this.inject.filter((other) => other !== entry));
  }

  /**
   * Empty polls are held open, as GitHub holds them, until `release()` (the hold running out), a message, or the
   * listener ending them: a test decides when, and no time passes by itself. `held()`: how many are open now.
   */
  holdPolls(): { release: () => void; held: () => number; restore: () => void } {
    const before = this.wait;
    const gates = new Set<() => void>();
    this.wait = (_ms, signal) =>
      new Promise<void>((resolve) => {
        const open = () => (gates.delete(open), resolve());
        gates.add(open);
        signal?.addEventListener("abort", open, { once: true });
      });
    return { release: () => void [...gates].forEach((open) => open()), held: () => this.waiters.size, restore: () => void (this.wait = before) };
  }

  // ── State ───────────────────────────────────────────────────────────────────
  scaleSets = new Map<number, FakeScaleSet>();
  sessions = new Map<string, FakeSession>();
  jobs = new Map<string, FakeScaleSetJob>();
  runners = new Map<number, FakeScaleSetRunner>();
  /** Every request, in order. */
  requests: FakeWireRequest[] = [];
  /** Requests that were not what GitHub's client sends. A test expects none. */
  violations: string[] = [];
  /** Every one-job configuration and token ever given out, for "appears nowhere" checks. */
  secrets: string[] = [];
  private tenants = new Map<string, Tenant>();
  private installationTokens = new Map<string, number>();
  private registrationTokens = new Map<string, { place: string; installationId: number; uses: number }>();
  private adminTokens = new Map<string, { tenant: string; exp: number }>();
  private waiters = new Set<() => void>();
  private nextScaleSetId = 500;
  private nextRunnerId = 9000;
  private nextRequestId = FIRST_REQUEST_ID;
  private nextRunId = 21_000_000_000n;

  now = (): number => this.host.now() + this.skew;

  // ── For tests: what GitHub and its users do ─────────────────────────────────

  /** An installation token the stand-in will accept, as `POST /app/installations/{id}/access_tokens` gives it. */
  issueInstallationToken(installationId: number): string {
    const token = `fake-installation-${randomBytes(9).toString("hex")}`;
    this.installationTokens.set(token, installationId);
    return token;
  }

  /** Ends every admin token now, as when one ends before its stated time. */
  expireAdminTokens(): void {
    this.adminTokens.clear();
  }

  /** Ends every queue token now. The sessions stay. */
  expireQueueTokens(): void {
    for (const session of this.sessions.values()) session.queueToken = "";
  }

  /**
   * A workflow job that names `runsOn` is queued in a repository. It goes to the scale set of that
   * name whose runner group lets the repository in, and to none otherwise: announced as available,
   * or assigned directly as far as the reported capacity allows, as `flow` says.
   */
  queueJob(repoFullName: string, runsOn: string | string[], of: { runId?: string; displayName?: string } = {}): FakeScaleSetJob {
    return this.queueJobs(repoFullName, runsOn, 1, of)[0]!;
  }

  /** Several such jobs at once, as a matrix queues them: announced together. `of.runId`: jobs of one run. */
  queueJobs(repoFullName: string, runsOn: string | string[], count: number, of: { runId?: string; displayName?: string } = {}): FakeScaleSetJob[] {
    const labels = Array.isArray(runsOn) ? runsOn : [runsOn];
    const set = [...this.scaleSets.values()].find((candidate) => this.matches(candidate, labels) && (this.boundaryLeaks || this.reaches(candidate, repoFullName)));
    const direct = this.flow === "assigned-directly";
    const jobs = Array.from({ length: count }, (): FakeScaleSetJob => ({
      requestId: String(this.nextRequestId++),
      scaleSetId: set?.id ?? null,
      repoFullName,
      jobId: randomUUID(),
      runId: of.runId ?? String(this.nextRunId++),
      displayName: of.displayName ?? "spike",
      labels,
      state: set ? (direct ? "waiting" : "available") : "unrouted",
      direct,
      notBefore: 0,
      queuedAt: this.now(),
      assignedAt: null,
      startedAt: null,
      finishedAt: null,
      runnerId: null,
      requeues: 0,
      result: null,
    }));
    for (const job of jobs) this.jobs.set(job.requestId, job);
    for (const job of jobs) this.host.scaleSetJobQueued?.(job);
    if (set && direct) {
      const listening = [...this.sessions.values()].some((session) => session.scaleSetId === set.id);
      // Something new was queued while somebody listens: whatever had stalled is looked at again.
      if (listening) {
        for (const other of this.jobs.values()) if (other.scaleSetId === set.id) other.stalled = false;
      } else if (!this.assignAfterGap) {
        for (const job of jobs) job.stalled = true;
      }
      this.assignDirectly(set);
      // A poll that is being held looks again.
      for (const wake of [...this.waiters]) wake();
    } else if (set) this.emit(set, jobs.map((job) => this.message("JobAvailable", job)));
    return jobs;
  }

  /**
   * The direct flow: waiting jobs are assigned, oldest first, while the scale set has a listener and
   * the capacity it last reported is not used up. ASSUMED from the header's stated intent
   * (`README.md:49`) and from third-party reports that a capacity of 0 shows nothing at all.
   */
  private assignDirectly(set: FakeScaleSet) {
    if (![...this.sessions.values()].some((session) => session.scaleSetId === set.id)) return;
    const now = this.now();
    const mine = [...this.jobs.values()].filter((job) => job.scaleSetId === set.id);
    let held = mine.filter((job) => job.state === "assigned" || job.state === "running").length;
    const assigned: Array<Record<string, unknown>> = [];
    const limit = this.capacityHoldsJobs ? this.effectiveCapacity(set) : Infinity;
    for (const job of mine) {
      const free = !this.capacityHoldsTakenBackJobs && job.requeues > 0;
      if (held >= limit && !free) continue;
      if (job.state !== "waiting" || job.stalled || now < job.notBefore) continue;
      job.state = "assigned";
      job.assignedAt = now;
      held++;
      assigned.push(this.message("JobAssigned", job));
    }
    if (!assigned.length) return;
    this.emit(set, assigned);
    this.assignWaiting(set.id);
  }

  /** The capacity that counts now: the one last reported, or the one before it while a raise has not begun to count. */
  private effectiveCapacity(set: FakeScaleSet): number {
    const reported = set.capacity ?? 0;
    if (set.capacityActsAt !== undefined && this.now() < set.capacityActsAt) return Math.min(reported, set.capacityBefore ?? 0);
    return reported;
  }

  /** ASSUMED matching: every label asked for is one the scale set carries (L-10 is what settles it). */
  private matches(set: FakeScaleSet, labels: string[]): boolean {
    return labels.length > 0 && labels.every((label) => set.labels.includes(label));
  }

  /** Whether a scale set's runner group lets a repository's jobs in. */
  reaches(set: FakeScaleSet, repoFullName: string): boolean {
    const tenant = this.tenants.get(set.tenant);
    if (!tenant) return false;
    if (tenant.place.startsWith("repo:")) return tenant.place === `repo:${repoFullName}`;
    if (!repoFullName.startsWith(`${tenant.place.slice(4)}/`)) return false;
    const group = this.host.groups.get(set.runnerGroupId - this.groupIdOffset);
    // The default group of an organization lets every repository in.
    if (!group) return set.runnerGroupId === 1;
    const repo = this.host.allRepos().find((candidate) => candidate.fullName === repoFullName);
    return repo !== undefined && group.repositoryIds.includes(repo.id);
  }

  /** A runner started with a one-job configuration comes online, and takes a job assigned to its scale set if one waits. */
  runnerOnline(jitConfig: string): FakeScaleSetRunner {
    const runner = [...this.runners.values()].find((candidate) => candidate.jitConfig === jitConfig);
    if (!runner) throw new Error("No runner was registered with that configuration.");
    // What time did meanwhile comes first: an assignment may have been taken back before the runner was up.
    const set = this.scaleSets.get(runner.scaleSetId);
    if (set) this.tick(set);
    runner.online = true;
    this.assignWaiting(runner.scaleSetId);
    return runner;
  }

  private assignWaiting(scaleSetId: number) {
    const set = this.scaleSets.get(scaleSetId);
    if (!set) return;
    for (const runner of this.runners.values()) {
      if (runner.scaleSetId !== scaleSetId || !runner.online || runner.job) continue;
      const job = [...this.jobs.values()].find((candidate) => candidate.scaleSetId === scaleSetId && candidate.state === "assigned" && (this.lateRunnerGetsStuckJob || !this.stuck(candidate)));
      if (!job) return;
      job.state = "running";
      job.startedAt = this.now();
      job.runnerId = runner.id;
      runner.job = job.requestId;
      this.host.scaleSetJobStarted?.(job, { id: runner.id + this.restRunnerIdOffset, name: runner.name });
      this.emit(set, [this.message("JobStarted", job)]);
    }
  }

  /** `README.md:114-118`: JobCompleted with `canceled`, and the job is queued again. */
  private takeBack(set: FakeScaleSet, job: FakeScaleSetJob) {
    const now = this.now();
    job.requeues++;
    job.result = "canceled";
    job.finishedAt = now;
    const completed = this.message("JobCompleted", job);
    if (!this.stableJobIdAcrossTakeBack) job.jobId = randomUUID();
    job.state = job.direct ? "waiting" : "available";
    job.result = null;
    job.finishedAt = null;
    job.assignedAt = null;
    job.queuedAt = now;
    job.notBefore = now + this.reassignDelayMs * job.requeues;
    // Announced again where jobs are announced; where they are assigned directly, assigned again by the caller.
    this.emit(set, job.direct ? [completed] : [completed, this.message("JobAvailable", job)]);
  }

  /** On its third assignment, which is not taken back, and past the time a take-back would have come. */
  private stuck(job: FakeScaleSetJob): boolean {
    return this.afterThirdAssignment === "stays" && this.unassignAfterMs !== null && job.requeues >= 2 && this.now() - (job.assignedAt ?? this.now()) >= this.unassignAfterMs;
  }

  /** A running job ends. Its runner was for one job and is gone with it. */
  finishJob(requestId: string, result = "succeeded"): void {
    const job = this.jobs.get(requestId);
    if (!job || job.state !== "running") throw new Error("That job is not running.");
    job.state = "completed";
    job.finishedAt = this.now();
    job.result = result;
    const set = this.scaleSets.get(job.scaleSetId!);
    if (set) this.emit(set, [this.message("JobCompleted", job)]);
    this.host.scaleSetJobEnded?.(job, job.runnerId === null ? null : (this.runners.get(job.runnerId)?.name ?? null), result);
    if (job.runnerId !== null) this.runners.delete(job.runnerId);
  }

  /** Somebody cancels the run. ASSUMED: a job a scale set was told of is reported completed with `canceled`; one it never heard of ends in silence. */
  cancelJob(requestId: string): void {
    const job = this.jobs.get(requestId);
    if (!job || job.state === "completed") return;
    const set = job.scaleSetId === null || job.state === "waiting" ? undefined : this.scaleSets.get(job.scaleSetId);
    const runner = job.runnerId === null ? undefined : this.runners.get(job.runnerId);
    job.state = "completed";
    job.finishedAt = this.now();
    job.result = "canceled";
    if (set) this.emit(set, [this.message("JobCompleted", job)]);
    this.host.scaleSetJobEnded?.(job, runner?.name ?? null, "canceled");
    if (runner) this.runners.delete(runner.id);
  }

  /** Jobs GitHub holds that no scale set was told of. */
  unrouted(): FakeScaleSetJob[] {
    return [...this.jobs.values()].filter((job) => job.state === "unrouted");
  }

  statistics(scaleSetId: number) {
    const jobs = [...this.jobs.values()].filter((job) => job.scaleSetId === scaleSetId);
    const runners = [...this.runners.values()].filter((runner) => runner.scaleSetId === scaleSetId);
    const of = (...states: FakeJobState[]) => jobs.filter((job) => states.includes(job.state)).length;
    return {
      totalAvailableJobs: of("available") + (this.totalsCountHeldJobs ? of("waiting") : 0),
      // ASSUMED: a job that was assigned directly was never "acquired".
      totalAcquiredJobs: jobs.filter((job) => job.state === "assigned" && !job.direct).length,
      // `README.md:42-47`: waiting for a runner and running, both.
      totalAssignedJobs: of("assigned", "running"),
      totalRunningJobs: of("running"),
      totalRegisteredRunners: runners.length,
      totalBusyRunners: runners.filter((runner) => runner.job).length,
      totalIdleRunners: runners.filter((runner) => runner.online && !runner.job).length,
    };
  }

  /** The totals in the answer that opens or refreshes a session: see `openingTotalsCountAssignedAsBusy`. */
  private openingStatistics(scaleSetId: number) {
    const totals = this.statistics(scaleSetId);
    if (!this.openingTotalsCountAssignedAsBusy) return totals;
    return { ...totals, totalBusyRunners: totals.totalBusyRunners + (totals.totalAssignedJobs - totals.totalRunningJobs) };
  }

  /** What the spike must leave behind: nothing. */
  leftovers(): { scaleSets: number; sessions: number; runners: number } {
    return { scaleSets: this.scaleSets.size, sessions: this.sessions.size, runners: this.runners.size };
  }

  // ── Messages ────────────────────────────────────────────────────────────────

  private message(type: "JobAvailable" | "JobAssigned" | "JobStarted" | "JobCompleted", job: FakeScaleSetJob): Record<string, unknown> {
    const time = (at: number | null) => (at === null ? "0001-01-01T00:00:00Z" : new Date(at).toISOString());
    const [ownerName, repositoryName] = job.repoFullName.split("/");
    const runner = job.runnerId === null ? undefined : this.runners.get(job.runnerId);
    return {
      messageType: type,
      ...(type === "JobAvailable" ? { acquireJobUrl: `${this.origin}/acquire` } : {}),
      ...(type === "JobCompleted" ? { result: job.result ?? "" } : {}),
      ...(type === "JobStarted" || type === "JobCompleted" ? { runnerId: job.runnerId ?? 0, runnerName: runner?.name ?? "" } : {}),
      // Written into the text as a bare number by `text()` below: an id above 2^53 must not pass through a JavaScript number.
      runnerRequestId: `#${job.direct && this.directRequestIds === "zero" ? "0" : job.requestId}#`,
      repositoryName,
      ownerName,
      jobId: job.jobId,
      jobWorkflowRef: `${job.repoFullName}/.github/workflows/spike.yml@refs/heads/main`,
      jobDisplayName: job.displayName,
      workflowRunId: `#${job.runId}#`,
      eventName: "workflow_dispatch",
      requestLabels: job.labels,
      queueTime: time(job.queuedAt),
      scaleSetAssignTime: time(job.assignedAt),
      runnerAssignTime: time(job.startedAt),
      finishTime: time(job.finishedAt),
    };
  }

  /** At most 50 job messages in one message (`README.md:42-47`). */
  private emit(set: FakeScaleSet, jobs: Array<Record<string, unknown>>) {
    for (let i = 0; i < jobs.length; i += 50) set.queue.push({ id: set.nextMessageId++, jobs: jobs.slice(i, i + 50) });
    for (const wake of [...this.waiters]) wake();
  }

  /** What time alone does to waiting jobs. Looked at whenever a scale set is polled. */
  private tick(set: FakeScaleSet) {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.scaleSetId !== set.id) continue;
      if (job.state === "running" && this.jobRunsMs !== null && now - (job.startedAt ?? now) >= this.jobRunsMs) {
        this.finishJob(job.requestId);
      } else if (job.state === "assigned" && this.unassignAfterMs !== null && job.requeues >= 2 && this.afterThirdAssignment === "fails" && now - (job.assignedAt ?? now) >= this.unassignAfterMs) {
        // The third assignment ends the job for want of a runner. What GitHub says then is ASSUMED.
        job.state = "completed";
        job.result = "failed";
        job.finishedAt = now;
        this.emit(set, [this.message("JobCompleted", job)]);
        this.host.scaleSetJobEnded?.(job, null, "failed");
      } else if (job.state === "assigned" && this.unassignAfterMs !== null && (job.requeues < 2 || this.afterThirdAssignment === "assigned-again") && now - (job.assignedAt ?? now) >= this.unassignAfterMs) {
        this.takeBack(set, job);
      } else if (job.state === "available" && this.reannounceAfterMs !== null && now - job.queuedAt >= this.reannounceAfterMs) {
        job.queuedAt = now;
        this.emit(set, [this.message("JobAvailable", job)]);
      }
    }
    this.assignDirectly(set);
  }

  // ── The wire ────────────────────────────────────────────────────────────────

  /**
   * Serves the stand-in on a local socket, so that a real `fetch` and a poll really held open can
   * be tried against it. Holds then take real time: set `holdMs` to something short.
   */
  listen(): { origin: string; stop: () => Promise<void> } {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: this.handle });
    this.origin = `http://127.0.0.1:${server.port}`;
    this.wait = (ms, signal) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
      });
    return { origin: this.origin, stop: async () => void (await server.stop(true)) };
  }

  /** As `fetch`: for the port in memory. */
  fetch = (url: string, init?: RequestInit): Promise<Response> => this.handle(new Request(url, init));

  /** As a server's handler: for `Bun.serve`. */
  handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const actions = url.pathname.startsWith("/t/") || url.pathname.startsWith("/q/");
    const response = await this.answer(request, url, actions);
    const scheme = (request.headers.get("Authorization") ?? "").split(" ")[0] ?? "";
    this.requests.push({ method: request.method, path: url.pathname, host: actions ? "actions" : "rest", scheme, status: response.status });
    return response;
  };

  private async answer(request: Request, url: URL, actions: boolean): Promise<Response> {
    const injected = this.inject.findIndex((entry) => entry.when(request, url));
    if (injected >= 0) {
      const entry = this.inject[injected]!;
      entry.times = (entry.times ?? 1) - 1;
      if (entry.times <= 0) this.inject.splice(injected, 1);
      const { respond } = entry;
      if (respond === "hang") return new Promise<Response>((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true }));
      return typeof respond === "function" ? respond() : respond;
    }
    let response: Response;
    try {
      response = actions ? await this.service(request, url) : await this.rest(request, url);
    } catch (error) {
      // A refusal is thrown from wherever it is found.
      if (!(error instanceof Response)) throw error;
      response = error;
    }
    if (actions) for (const [name, value] of Object.entries(this.serviceHeaders)) response.headers.set(name, value);
    return response;
  }

  /** A JSON answer as the service writes it: 64-bit ids as bare numbers, and a byte order mark when switched on. */
  private text(status: number, body: unknown): Response {
    const written = JSON.stringify(body).replace(/\\?"#(\d+)#\\?"/g, "$1");
    return new Response(`${this.byteOrderMark ? "\uFEFF" : ""}${written}`, { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
  }
  private refuse(status: number, typeName: string, message: string): Response {
    return this.text(status, { typeName, message });
  }
  private violation(what: string): never {
    this.violations.push(what);
    throw this.refuse(400, "BadRequest", what);
  }

  private bearer(request: Request, scheme = "Bearer"): string {
    const [given, token] = (request.headers.get("Authorization") ?? "").split(" ");
    if (given !== scheme || !token) this.violation(`Authorization must be "${scheme} <token>"`);
    return token!;
  }

  private rest(request: Request, url: URL): Response | Promise<Response> {
    const path = url.pathname;
    const access = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (access && request.method === "POST") {
      // The App's own JWT is not checked: the stand-in holds no App.
      const installation = this.host.installations.find((entry) => entry.id === Number(access[1]));
      if (!installation || installation.suspended) return json(404, { message: "Not Found" });
      return json(201, { token: this.issueInstallationToken(installation.id), expires_at: new Date(this.now() + 3_600_000).toISOString(), permissions: installation.permissions });
    }
    const registration = /^\/(?:orgs\/([^/]+)|repos\/([^/]+\/[^/]+))\/actions\/runners\/registration-token$/.exec(path);
    if (registration && request.method === "POST") {
      if (request.headers.get("Content-Type") !== "application/vnd.github.v3+json") this.violation("the registration token is asked for with Content-Type application/vnd.github.v3+json");
      const installationId = this.installationTokens.get(this.bearer(request));
      const installation = this.host.installations.find((entry) => entry.id === installationId);
      if (!installation || installation.suspended) return json(401, { message: "Bad credentials" });
      const organization = registration[1] !== undefined;
      const account = organization ? registration[1]! : registration[2]!.split("/")[0]!;
      const allowed = organization ? installation.permissions.organization_self_hosted_runners === "write" : installation.permissions.administration === "write";
      if (installation.account !== account) return json(404, { message: "Not Found" });
      if (!allowed) return json(403, { message: "Resource not accessible by integration" });
      const token = `fake-registration-${randomBytes(9).toString("hex")}`;
      this.registrationTokens.set(token, { place: organization ? `org:${account}` : `repo:${registration[2]}`, installationId: installation.id, uses: 0 });
      this.secrets.push(token);
      return json(201, { token, expires_at: new Date(this.now() + 3_600_000).toISOString() });
    }
    if (path === "/actions/runner-registration" && request.method === "POST") return this.exchange(request);
    return this.spikeRest(request, url);
  }

  /** ASSUMED: a scale set's runners are in the REST list of its runner group (L-20). */
  runnersInRestList = true;
  /** What REST lists for a runner group beyond registered runners: the runners of its scale sets, when the switch says so. */
  restRunners(groupId: number): Array<{ id: number; name: string; status: "online" | "offline"; busy: boolean }> {
    if (!this.runnersInRestList) return [];
    return [...this.runners.values()]
      .filter((runner) => this.scaleSets.get(runner.scaleSetId)?.runnerGroupId === groupId + this.groupIdOffset)
      .map((runner) => ({ id: runner.id + this.restRunnerIdOffset, name: runner.name, status: runner.online ? ("online" as const) : ("offline" as const), busy: runner.job !== null }));
  }
  /** What REST lists as the jobs of a run. ASSUMED: a job's REST id is a number of its own, not the id in a message (L-19). */
  restJobs(runId: string): Array<{ id: number; runId: number }> {
    return [...this.jobs.values()].filter((job) => job.runId === runId).map((job) => ({ id: Number(BigInt(job.requestId) % 1_000_000_000n) + 40_000_000_000, runId: Number(job.runId) }));
  }

  /** The handful of REST calls the spike makes besides the exchange, so that the whole script can run against a socket. */
  private async spikeRest(request: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    const rate = { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": String(5000 - this.requests.filter((entry) => entry.host === "rest").length), "x-ratelimit-reset": String(Math.floor(this.now() / 1000) + 3600) };
    const [scheme, token] = (request.headers.get("Authorization") ?? "").split(" ");
    const installationId = /^(token|bearer)$/i.test(scheme ?? "") ? this.installationTokens.get(token ?? "") : undefined;
    if (installationId === undefined) return json(401, { message: "Bad credentials" }, rate);
    if (path === "/installation/repositories" && request.method === "GET" && this.host.listRepos) {
      const repos = await this.host.listRepos(installationId);
      return json(200, { total_count: repos.length, repositories: repos.map((repo) => ({ id: repo.id, full_name: repo.fullName, private: repo.private })) }, rate);
    }
    const groups = /^\/orgs\/([^/]+)\/actions\/runner-groups(?:\/(\d+)(\/runners)?)?$/.exec(path);
    if (groups && !groups[2] && request.method === "POST" && this.host.createRunnerGroup) {
      const body = (await request.json()) as { name: string; visibility: string; selected_repository_ids: number[]; allows_public_repositories: boolean };
      if (body.visibility !== "selected" || body.allows_public_repositories !== false) return json(422, { message: "the spike never asks for an open group" }, rate);
      const created = await this.host.createRunnerGroup(installationId, groups[1]!, { name: body.name, repositoryIds: body.selected_repository_ids });
      if (!created.ok) return json(403, { message: "Resource not accessible by integration" }, rate);
      return json(201, { id: created.value.id, name: created.value.name, visibility: "selected", allows_public_repositories: false, restricted_to_workflows: false, default: false, inherited: false }, rate);
    }
    if (groups && groups[2] && !groups[3] && request.method === "DELETE" && this.host.deleteRunnerGroup) {
      if (!this.host.groups.has(Number(groups[2]))) return json(404, { message: "Not Found" }, rate);
      await this.host.deleteRunnerGroup(installationId, groups[1]!, Number(groups[2]));
      return new Response(null, { status: 204, headers: rate });
    }
    if (groups && groups[2] && !groups[3] && request.method === "GET") {
      const group = this.host.groups.get(Number(groups[2]));
      if (!group) return json(404, { message: "Not Found" }, rate);
      return json(200, { id: group.id, name: group.name, visibility: "selected", allows_public_repositories: false, restricted_to_workflows: false, default: false, inherited: false }, rate);
    }
    if (groups && !groups[2] && request.method === "GET") {
      const list = [...this.host.groups.values()].filter((group) => group.org === groups[1]);
      return json(200, { total_count: list.length, runner_groups: list.map((group) => ({ id: group.id, name: group.name })) }, rate);
    }
    if (groups && groups[3] && request.method === "GET") {
      const runners = this.restRunners(Number(groups[2]));
      return json(200, { total_count: runners.length, runners }, rate);
    }
    const jobs = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/jobs$/.exec(path);
    if (jobs && request.method === "GET") {
      const list = this.restJobs(jobs[1]!);
      return json(200, { total_count: list.length, jobs: list.map((job) => ({ id: job.id, run_id: job.runId, run_attempt: 1, labels: [], status: "queued", conclusion: null, created_at: new Date(this.now()).toISOString() })) }, rate);
    }
    return json(404, { message: "Not Found" }, rate);
  }

  private async exchange(request: Request): Promise<Response> {
    if (request.headers.get("Content-Type") !== "application/json") this.violation("the exchange is sent with Content-Type application/json");
    const held = this.registrationTokens.get(this.bearer(request, "RemoteAuth"));
    if (!held) return json(401, { message: "Bad credentials" });
    if (held.uses++ < this.registrationDelay.uses) return json(this.registrationDelay.status, { message: "Bad credentials" });
    let body: { url?: unknown; runner_event?: unknown };
    try {
      body = JSON.parse(await request.text());
    } catch {
      this.violation("the exchange's body is not JSON");
    }
    const expected = held.place.startsWith("org:") ? `https://github.com/${held.place.slice(4)}` : `https://github.com/${held.place.slice(5)}`;
    if (body!.url !== expected || body!.runner_event !== "register") this.violation('the exchange names the place by its github.com URL and the event "register"');
    let tenant = [...this.tenants.values()].find((entry) => entry.place === held.place);
    if (!tenant) {
      tenant = { id: randomBytes(6).toString("hex"), place: held.place, installationId: held.installationId };
      this.tenants.set(tenant.id, tenant);
    }
    const exp = Math.floor((this.now() + this.adminLifetimeMs) / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${part({ alg: "none", typ: "JWT" })}.${part({ exp, jti: randomUUID(), tenant: tenant.id })}.${randomBytes(48).toString("base64url")}`;
    this.adminTokens.set(token, { tenant: tenant.id, exp });
    this.secrets.push(token);
    return json(200, { url: `${this.origin}/t/${tenant.id}/`, token });
  }

  private agent(request: Request) {
    const agent = request.headers.get("User-Agent") ?? "";
    if (!agent) this.violation("every request names its User-Agent");
    if (!this.requireGoShapes) return;
    try {
      if ((JSON.parse(agent) as { kind?: unknown }).kind === "scaleset") return;
    } catch {
      // Not JSON: refused below.
    }
    throw this.refuse(400, "BadRequest", "unknown client");
  }

  /** Requests that carry the admin token: checked as `client.go:349-404` builds them. */
  private admin(request: Request, url: URL, tenantId: string): Tenant {
    this.agent(request);
    if (url.searchParams.get("api-version") !== API_VERSION) this.violation(`every Actions service request carries api-version=${API_VERSION}`);
    if (request.headers.get("Content-Type") !== "application/json") this.violation("every Actions service request carries Content-Type application/json");
    const token = this.bearer(request);
    const held = this.adminTokens.get(token);
    const tenant = this.tenants.get(tenantId);
    if (!tenant) throw this.refuse(404, "NotFound", "no such tenant");
    if (!held || held.tenant !== tenantId || held.exp * 1000 <= this.now()) throw this.refuse(401, "Unauthorized", "the token is not valid");
    return tenant;
  }

  private setBody(set: FakeScaleSet) {
    return {
      id: set.id,
      name: set.name,
      runnerGroupId: set.runnerGroupId,
      runnerGroupName: this.groupsOf(this.tenants.get(set.tenant)!).find((group) => group.id === set.runnerGroupId)?.name ?? "",
      labels: set.labels.map((name) => ({ type: "System", name })),
      RunnerSetting: { disableUpdate: set.disableUpdate },
      createdOn: set.createdOn,
      runnerJitConfigUrl: `${this.origin}/t/${set.tenant}/_apis/runtime/runnerscalesets/${set.id}/generatejitconfig`,
      statistics: this.statistics(set.id),
    };
  }

  private groupsOf(tenant: Tenant): Array<{ id: number; name: string; size: number; isDefaultGroup: boolean }> {
    const groups = [{ id: 1, name: "Default", size: 0, isDefaultGroup: true }];
    if (!tenant.place.startsWith("org:")) return groups;
    for (const group of this.host.groups.values()) {
      if (group.org === tenant.place.slice(4)) groups.push({ id: group.id + this.groupIdOffset, name: group.name, size: 0, isDefaultGroup: false });
    }
    return groups;
  }

  private sessionBody(session: FakeSession, set: FakeScaleSet) {
    return {
      sessionId: session.id,
      ownerName: session.owner,
      runnerScaleSet: this.setBody(set),
      messageQueueUrl: `${this.origin}/q/${session.id}?scope=${set.tenant}`,
      messageQueueAccessToken: session.queueToken,
      statistics: this.openingStatistics(set.id),
    };
  }

  private newQueueToken(): string {
    const token = `fake-queue-${randomBytes(24).toString("base64url")}`;
    this.secrets.push(token);
    return token;
  }

  private async service(request: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    const queue = /^\/q\/([^/]+)(?:\/(\d+))?$/.exec(path);
    if (queue) return this.queue(request, url, queue[1]!, queue[2]);

    const [, tenantId = "", rest = ""] = /^\/t\/([^/]+)\/(.*)$/.exec(path) ?? [];
    const acquire = /^_apis\/runtime\/runnerscalesets\/(\d+)\/acquirejobs$/.exec(rest);
    if (acquire && request.method === "POST") return this.acquire(request, url, tenantId, Number(acquire[1]));

    const tenant = this.admin(request, url, tenantId);
    const mine = (id: number): FakeScaleSet => {
      const set = this.scaleSets.get(id);
      if (!set || set.tenant !== tenant.id) throw this.refuse(404, "RunnerScaleSetNotFoundException", "no such runner scale set");
      return set;
    };

    if (rest === "_apis/runtime/runnergroups/" && request.method === "GET") {
      const name = url.searchParams.get("groupName");
      const groups = this.groupsOf(tenant).filter((group) => name === null || group.name === name);
      return this.text(200, { count: groups.length, value: groups });
    }

    if (rest === "_apis/runtime/runnerscalesets" && request.method === "GET") {
      const group = Number(url.searchParams.get("runnerGroupId"));
      const name = url.searchParams.get("name");
      const sets = [...this.scaleSets.values()].filter((set) => set.tenant === tenant.id && set.runnerGroupId === group && (name === null || set.name === name));
      return this.text(200, { count: sets.length, value: sets.map((set) => this.setBody(set)) });
    }

    if (rest === "_apis/runtime/runnerscalesets" && request.method === "POST") {
      let body: Record<string, any>;
      try {
        body = JSON.parse(await request.text());
      } catch {
        this.violation("the scale set is sent as JSON");
      }
      const labels: unknown[] = Array.isArray(body!.labels) ? body!.labels : [];
      if (typeof body!.name !== "string" || !Number.isInteger(body!.runnerGroupId)) this.violation("a scale set is created with a name and a runner group id");
      if (!labels.length || !labels.every((label: any) => label?.type === "System" && typeof label?.name === "string")) this.violation('a scale set is created with labels of type "System"');
      if (typeof body!.RunnerSetting !== "object" || body!.RunnerSetting === null) this.violation('a scale set is created with "RunnerSetting"');
      if (this.requireGoShapes && body!.createdOn !== "0001-01-01T00:00:00Z") throw this.refuse(400, "BadRequest", "createdOn is required");
      if (!this.groupsOf(tenant).some((group) => group.id === body!.runnerGroupId)) throw this.refuse(404, "RunnerGroupNotFoundException", "no such runner group");
      // ASSUMED status and type name for a name that is taken in its group; the source only says names are unique there (`client.go:613`).
      if ([...this.scaleSets.values()].some((set) => set.tenant === tenant.id && set.runnerGroupId === body!.runnerGroupId && set.name === body!.name)) {
        throw this.refuse(409, "RunnerScaleSetExistsException", "a runner scale set of that name exists in the group");
      }
      const set: FakeScaleSet = {
        id: this.nextScaleSetId++,
        tenant: tenant.id,
        name: body!.name,
        runnerGroupId: body!.runnerGroupId,
        labels: labels.map((label: any) => label.name as string),
        disableUpdate: body!.RunnerSetting.disableUpdate === true,
        createdOn: new Date(this.now()).toISOString(),
        capacity: null,
        nextMessageId: 1,
        queue: [],
      };
      this.scaleSets.set(set.id, set);
      return this.text(200, this.setBody(set));
    }

    const one = /^_apis\/runtime\/runnerscalesets\/(\d+)$/.exec(rest);
    if (one && request.method === "GET") {
      const set = this.scaleSets.get(Number(one[1]));
      // `client.go:519-523`: no such scale set is JSON null.
      return this.text(200, set && set.tenant === tenant.id ? this.setBody(set) : null);
    }
    if (one && request.method === "DELETE") {
      const set = mine(Number(one[1]));
      this.scaleSets.delete(set.id);
      for (const session of [...this.sessions.values()]) if (session.scaleSetId === set.id) this.sessions.delete(session.id);
      for (const runner of [...this.runners.values()]) if (runner.scaleSetId === set.id && !runner.job) this.runners.delete(runner.id);
      // Jobs it had not started are GitHub's again, waiting for a runner that matches.
      for (const job of this.jobs.values()) if (job.scaleSetId === set.id && (job.state === "waiting" || job.state === "available" || job.state === "assigned")) Object.assign(job, { state: "unrouted", scaleSetId: null });
      return new Response(null, { status: 204 });
    }

    const sessions = /^_apis\/runtime\/runnerscalesets\/(\d+)\/sessions(?:\/([^/]+))?$/.exec(rest);
    if (sessions) {
      const set = mine(Number(sessions[1]));
      const id = sessions[2];
      if (!id && request.method === "POST") {
        let body: { ownerName?: unknown; sessionId?: unknown };
        try {
          body = JSON.parse(await request.text());
        } catch {
          this.violation("a session is asked for with JSON");
        }
        if (typeof body!.ownerName !== "string" || !body!.ownerName) this.violation("a session is asked for with an owner's name");
        if (this.requireGoShapes && body!.sessionId !== NIL_UUID) throw this.refuse(400, "BadRequest", "sessionId is required");
        const existing = [...this.sessions.values()].find((session) => session.scaleSetId === set.id);
        if (existing) {
          const idle = this.sessionIdleMs !== null && this.now() - existing.seenAt >= this.sessionIdleMs;
          // `409` is what Actions Runner Controller 0.9.3 expects here; the type name is ASSUMED.
          if (!idle) throw this.refuse(409, "TaskAgentSessionConflictException", "the runner scale set already has an active session");
          this.sessions.delete(existing.id);
        }
        const session: FakeSession = { id: randomUUID(), scaleSetId: set.id, owner: body!.ownerName as string, queueToken: this.newQueueToken(), seenAt: this.now() };
        this.sessions.set(session.id, session);
        return this.text(200, this.sessionBody(session, set));
      }
      const session = id ? this.sessions.get(id) : undefined;
      if (!session || session.scaleSetId !== set.id) throw this.refuse(404, "TaskAgentSessionExpiredException", "no such session");
      if (request.method === "PATCH") {
        if ((await request.text()) !== "") this.violation("a session is refreshed without a body");
        session.queueToken = this.newQueueToken();
        session.seenAt = this.now();
        return this.text(200, this.sessionBody(session, set));
      }
      if (request.method === "DELETE") {
        this.sessions.delete(session.id);
        // Nobody listens, so nothing is assigned. Whether the number last reported is forgotten is `capacityOutlivesSession`.
        if (!this.capacityOutlivesSession) set.capacity = null;
        return new Response(null, { status: 204 });
      }
    }

    const jit = /^_apis\/runtime\/runnerscalesets\/(\d+)\/generatejitconfig$/.exec(rest);
    if (jit && request.method === "POST") {
      const set = mine(Number(jit[1]));
      let body: { name?: unknown; workFolder?: unknown };
      try {
        body = JSON.parse(await request.text());
      } catch {
        this.violation("a configuration is asked for with JSON");
      }
      if (typeof body!.name !== "string" || !body!.name || typeof body!.workFolder !== "string") this.violation("a configuration is asked for with a name and a work folder");
      if ([...this.runners.values()].some((runner) => runner.name === body!.name)) throw this.refuse(409, "GitHub.DistributedTask.WebApi.AgentExistsException", "a runner of that name exists");
      const runner: FakeScaleSetRunner = { id: this.nextRunnerId++, name: body!.name as string, scaleSetId: set.id, online: false, job: null, jitConfig: randomBytes(240).toString("base64") };
      this.runners.set(runner.id, runner);
      this.secrets.push(runner.jitConfig);
      return this.text(200, { runner: { id: runner.id, name: runner.name, runnerScaleSetId: set.id }, encodedJITConfig: runner.jitConfig });
    }

    if (rest === "_apis/distributedtask/pools/0/agents" && request.method === "GET") {
      const name = url.searchParams.get("agentName");
      const found = [...this.runners.values()].filter((runner) => this.scaleSets.get(runner.scaleSetId)?.tenant === tenant.id && (name === null || runner.name === name));
      return this.text(200, { count: found.length, value: found.map((runner) => ({ id: runner.id, name: runner.name, runnerScaleSetId: runner.scaleSetId })) });
    }
    const agent = /^_apis\/distributedtask\/pools\/0\/agents\/(\d+)$/.exec(rest);
    if (agent) {
      const runner = this.runners.get(Number(agent[1]));
      // ASSUMED: a runner that does not exist is 404 with this type name; the source also allows 200 with JSON null.
      if (!runner || this.scaleSets.get(runner.scaleSetId)?.tenant !== tenant.id) throw this.refuse(404, "GitHub.DistributedTask.WebApi.AgentNotFoundException", "no such runner");
      if (request.method === "GET") return this.text(200, { id: runner.id, name: runner.name, runnerScaleSetId: runner.scaleSetId });
      if (request.method === "DELETE") {
        // The type name is the source's (`errors.go:309`); the status is ASSUMED.
        if (runner.job) throw this.refuse(400, "GitHub.DistributedTask.WebApi.JobStillRunningException", "the runner is running a job");
        this.runners.delete(runner.id);
        return new Response(null, { status: 204 });
      }
    }
    return this.refuse(404, "NotFound", "no such resource");
  }

  private queueSession(request: Request, sessionId: string): { session: FakeSession; set: FakeScaleSet } {
    this.agent(request);
    const token = this.bearer(request);
    const session = this.sessions.get(sessionId);
    const set = session ? this.scaleSets.get(session.scaleSetId) : undefined;
    if (!session || !set) throw this.refuse(404, "TaskAgentSessionExpiredException", "no such session");
    if (!session.queueToken || token !== session.queueToken) throw this.refuse(401, "Unauthorized", "the queue token is not valid");
    session.seenAt = this.now();
    return { session, set };
  }

  /** The long poll and the acknowledgement (`session_client.go:147-251`). */
  private async queue(request: Request, url: URL, sessionId: string, messageId: string | undefined): Promise<Response> {
    const { session, set } = this.queueSession(request, sessionId);
    if (url.searchParams.get("scope") !== set.tenant) this.violation("the queue address is used with the query it was given with");
    if (messageId !== undefined) {
      if (request.method !== "DELETE") this.violation("a message is acknowledged with DELETE");
      if (request.headers.get("Content-Type") !== "application/json") this.violation("an acknowledgement carries Content-Type application/json");
      // The last message this session acknowledged is remembered: a poll that does not name it as read is sent it again.
      const acknowledged = set.queue.find((message) => message.id === Number(messageId));
      if (acknowledged) session.acknowledged = acknowledged;
      set.queue = set.queue.filter((message) => message.id !== Number(messageId));
      return new Response(null, { status: 204 });
    }
    if (request.method !== "GET") this.violation("a message is asked for with GET");
    if (request.headers.get("Accept") !== `application/json; api-version=${API_VERSION}`) this.violation("a poll names the version in Accept");
    const capacity = request.headers.get(HEADER_MAX_CAPACITY);
    if (capacity === null || !/^\d+$/.test(capacity)) this.violation(`a poll carries ${HEADER_MAX_CAPACITY}`);
    const last = url.searchParams.get("lastMessageId");
    if (last !== null && !/^[1-9]\d*$/.test(last)) this.violation("lastMessageId is sent only above 0");
    const reported = Number(capacity);
    // A lower number counts only once this poll is answered (`lowerCapacityCounts`); until then the higher one stands.
    const later = this.lowerCapacityCounts === "answered" && reported < (set.capacity ?? 0);
    const apply = () => {
      if (this.capacityRaiseDelayMs > 0 && reported > (set.capacity ?? 0)) {
        set.capacityBefore = this.effectiveCapacity(set);
        set.capacityActsAt = this.now() + this.capacityRaiseDelayMs;
      }
      set.capacity = reported;
      if (this.capacityLoweredUnderAssigned === "taken_back") {
        // The other play of what nobody has measured: a number below the jobs assigned takes the newest of them back at once.
        const mine = [...this.jobs.values()].filter((job) => job.scaleSetId === set.id);
        let over = mine.filter((job) => job.state === "assigned" || job.state === "running").length - reported;
        for (const job of mine.filter((candidate) => candidate.state === "assigned" && candidate.direct).reverse()) {
          if (over <= 0) break;
          this.takeBack(set, job);
          over--;
        }
      }
    };
    if (!later) apply();

    const next = () => {
      this.tick(set);
      // `README.md:105-112`: without a last id the first message not yet acknowledged; with one, the first after it.
      // Stricter (`redeliverAcknowledged`): an acknowledgement alone does not move a listener on.
      const again = this.redeliverAcknowledged && session.acknowledged && (last === null || Number(last) < session.acknowledged.id) ? session.acknowledged : undefined;
      return again ?? set.queue.find((message) => last === null || message.id > Number(last));
    };
    let message = next();
    if (!message) {
      await this.hold(request.signal);
      session.seenAt = this.now();
      message = next();
    }
    // Answered: from here the lower number is the one that counts.
    if (later) apply();
    if (!message) return new Response(null, { status: 202 });
    if (message === session.acknowledged) this.redelivered++;
    return this.text(200, { messageId: message.id, messageType: "RunnerScaleSetJobMessages", body: JSON.stringify(message.jobs), statistics: this.statistics(set.id) });
  }

  /** How many polls are being held open at this moment. */
  polling(): number {
    return this.waiters.size;
  }

  /** Waits for a message or for the hold to run out, whichever is first. */
  private hold(signal: AbortSignal | null): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        this.waiters.delete(done);
        resolve();
      };
      this.waiters.add(done);
      signal?.addEventListener("abort", () => (this.waiters.delete(done), reject(signal.reason)), { once: true });
      this.wait(this.holdMs, signal).then(done, done);
    });
  }

  /** Taking jobs: the queue token in the admin token's place (`session_client.go:282-317`). */
  private async acquire(request: Request, url: URL, tenantId: string, scaleSetId: number): Promise<Response> {
    this.agent(request);
    if (url.searchParams.get("api-version") !== API_VERSION) this.violation(`every Actions service request carries api-version=${API_VERSION}`);
    const token = this.bearer(request);
    const set = this.scaleSets.get(scaleSetId);
    if (!set || set.tenant !== tenantId) throw this.refuse(404, "RunnerScaleSetNotFoundException", "no such runner scale set");
    const session = [...this.sessions.values()].find((candidate) => candidate.scaleSetId === scaleSetId);
    if (this.adminTokens.has(token)) this.violation("jobs are taken with the queue token, not the admin token");
    if (!session || !session.queueToken || session.queueToken !== token) throw this.refuse(401, "Unauthorized", "the queue token is not valid");
    let ids: string[];
    try {
      ids = parseIdArray(await request.text());
    } catch {
      this.violation("jobs are taken with a JSON array of request ids");
    }
    const taken: string[] = [];
    const assigned: Array<Record<string, unknown>> = [];
    for (const id of ids!) {
      const job = this.jobs.get(id);
      if (!job || job.scaleSetId !== scaleSetId) continue;
      // `examples/dockerscaleset/scaler.go:33-35`: taking a job twice is a no-op. ASSUMED to hold as well
      // for a job that was assigned directly and is named by its own id; no source says, and GitHub's
      // own listeners never make that call.
      if (job.state === "assigned") taken.push(id);
      if (job.state !== "available") continue;
      // ASSUMED: the capacity last reported bounds what may be taken (`README.md:49` gives only the intent).
      const held = [...this.jobs.values()].filter((other) => other.scaleSetId === scaleSetId && (other.state === "assigned" || other.state === "running")).length;
      if (set.capacity !== null && held >= set.capacity) continue;
      job.state = "assigned";
      job.assignedAt = this.now();
      taken.push(id);
      assigned.push(this.message("JobAssigned", job));
    }
    if (assigned.length) this.emit(set, assigned);
    this.assignWaiting(scaleSetId);
    return this.text(200, { count: taken.length, value: taken.map((id) => `#${id}#`) });
  }
}
