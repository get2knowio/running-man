/** Everything the use-cases need, injected. */
import type { HostSpace } from "../../shared/activity";
import type { Database } from "bun:sqlite";
import type { OfferState } from "../../shared/scale-plan";
import type { HeartbeatReason } from "../../shared/heartbeat";
import type { CountingMemory } from "../../shared/spend";
import type { Clock } from "../clock";
import type { Config } from "../config";
import type { CredentialStore } from "../github/credentials";
import type { GitHubPort, ListedRunner } from "../github/client";
import type { ScaleSetPort, ScaleSetSession } from "../github/scale-sets";
import { createAccessMonitor, type AccessMonitor } from "./access";
import { errorMessage, type Logger } from "./log";
import { appendSecurityEvent, type SecurityEventKind } from "../db/events";
import { getCloudSettings, githubTokenSealed, usageCredentialSealed } from "../db/cloud";
import { accountTypeOf } from "../db/installations";
import { getSettings } from "../db/settings";
import type { AppInfo, InstallationInfo } from "../github/client";
import { createGitHubBillingSource } from "../usage/github-billing";
import { createHttpJsonSource } from "../usage/http-json";
import type { UsageSources } from "../usage/port";
import { createRequestBudget, type RequestBudget } from "./request-budget";

import { createTargetsRuntime, type TargetsRuntime } from "./targets";
export interface CoreDeps {
  config: Config;
  db: Database;
  clock: Clock;
  github: GitHubPort;
  credentials: CredentialStore;
  log: Logger;
  /** Where reported usage comes from. Left out: GitHub's billing and the neutral https format, over `usageFetch`. */
  usageSources?: UsageSources;
  /** For requests to a usage address and, with a supplied token, to GitHub's billing. */
  usageFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** What is asked of GitHub for runner scale sets (011). Left out, or with `SCALE_SETS` off: nothing of the feature runs. */
  scaleSetPort?: ScaleSetPort | null;
  /**
   * Milliseconds that only ever go forward, for what is timed in memory (011): how old a finding is, how long a
   * poll took, how long since a number was sent. A step of the wall clock or a suspended machine does not move it
   * as it moves `clock`. Left out: the clock, which is what a test moves by hand.
   */
  monotonic?: () => number;
  /** The version floor for worker updates of this server's release. Left out: the release's own (`UPDATE_FLOOR`); a test states another. */
  updateFloor?: string | null;
}

/** One scale set's session, as this process holds it. The session itself (its queue's address and token) lives inside the port. */
export interface ScaleSetHeld {
  session: ScaleSetSession | null;
  lastMessageId: number;
  phase: "connecting" | "taking_over" | "listening";
  /** Taking over from another process that uses the same data, and not from an unknown holder. */
  superseded?: boolean;
  /** Since when it has been in that phase. */
  since: number;
  /** Failures in a row, and when the next attempt may be made. */
  failures: number;
  nextAttemptAt: number;
  /** The poll being held, with the capacity it carries; null between polls. */
  poll: AbortController | null;
  pollCapacity: number | null;
  /** Ended on purpose, to send a new capacity: not a failure. */
  renewing: boolean;
  renewedAt: number;
  /** A step is under way: a loop is never concurrent with itself. */
  stepping: boolean;
  /** The capacity the last poll replaced with a lower one, and when (`Core.monotonic`): it counts as still standing for a short while. */
  loweredFrom?: number | null;
  loweredAt?: number;
  /** When GitHub last answered a poll of this session, or opened it, by `Core.monotonic`. */
  heardAt?: number;
}

/** What one host offering could still start, as its capacity step last found it. */
export interface OfferingRoom {
  hostId: string;
  offering: string;
  /** Slots the pool may fill that the allocation of standing runners did not ask for. */
  free: number;
  busy: number;
  /** The slots held when `free` was counted: what has been taken since is taken off. */
  occupied: number;
  /** The host is in contact and this offering may be started on it now. */
  available: boolean;
  /**
   * Why not, when it may not: the host is out of contact; held for an update of its worker (009 increment B); the
   * kind is held there (a hold on the offering, or one its own measurements name); a macOS host makes room for a
   * test guest; the operator drained or stopped it; or it is not ready (not reconciled, its check not passed, its
   * engine away). Null when available.
   */
  why: "out_of_contact" | "updating" | "held" | "testing" | "drained" | "not_ready" | null;
  /** When it was found, by `Core.monotonic`. */
  at: number;
}

/** What scale sets keep in memory only (011). Losing it on a restart costs a reconnect, and nothing that is recorded. */
export interface ScaleSetRuntime {
  held: Map<string, ScaleSetHeld>;
  /** By `hostId/offering`. */
  room: Map<string, OfferingRoom>;
  /** Per scale set: the capacity the plan last gave it, the slots it is offered, and why a job of it waits. */
  capacity: Map<string, number>;
  offered: Map<string, number>;
  waitingBecause: Map<string, string | null>;
  /** Per scale set: what it is to the free slots now, and how many other organizations share them with it. */
  offerState: Map<string, OfferState | null>;
  sharedWith: Map<string, number>;
  /** Scale sets whose assigned job is giving way to another's turn (`SCALE_SET_YIELD=in_turn`). */
  yielding: Set<string>;
  /**
   * Per scale set: the id of the session this process last opened. A remembered id that is another one was written
   * by another process using the same data after this one opened its own: it is not this process's to close.
   */
  opened: Map<string, string>;
  /** Per kind: carried from one plan to the next. */
  contendedSince: Map<string, number | null>;
  /** When each scale set's guards were last read, and what they said. */
  guards: Map<string, { at: number; ok: boolean }>;
  /** Launches of a scale set that GitHub's side kept failing: no start for it before `notBefore`. */
  startTrouble: Map<string, { failures: number; notBefore: number }>;
}

export const freshScaleSets = (): ScaleSetRuntime => ({
  held: new Map(),
  room: new Map(),
  capacity: new Map(),
  offered: new Map(),
  waitingBecause: new Map(),
  offerState: new Map(),
  sharedWith: new Map(),
  yielding: new Set(),
  opened: new Map(),
  contendedSince: new Map(),
  guards: new Map(),
  startTrouble: new Map(),
});

/** What 006 keeps in memory only. Losing it on a restart loses nothing that is shown. */
export interface CloudRuntime {
  /** Everything that reads and then writes the switch variable goes through here, one at a time. */
  queue: Promise<unknown>;
  /** The latest listing of the App's installations, as GitHub gave it. */
  installations: { at: number; list: InstallationInfo[]; app: AppInfo | null; apps?: Record<string, AppInfo> } | null;
  /** When the job observer last ran, and last swept completed runs. */
  observedAt: number | null;
  sweptAt: number | null;
  /** When each run's jobs were last listed. */
  runListedAt: Map<number, number>;
  /** Completed runs whose jobs are still to be taken. */
  sweepBacklog: Set<number>;
  /** When this process last looked at the first repository completely (see `ObserverMemory`). */
  lookedAt: number | null;
  /**
   * The record that every repository began to be counted and the holds since ended, as read from the change record:
   * undefined before it has been asked for. Both are only ever added to, by this process, so they are read once.
   */
  counting: CountingMemory | undefined;
  /** When this process first found several repositories counted with no such record: what it waits for is looked at from then. */
  countingNoticedAt: number | null;
  /** The budget whose action could not be taken for want of a connected first repository: said once, not on every tick. */
  budgetBlocked: string | null;
  /** The wait before the next attempt at an overdue switch-back. */
  switchBackRetryMs: number;
  /** When a budget action that could not be carried out may be tried again. */
  budgetRetryAt: number;
  /** When the installation's level for variables was last asked afresh. */
  accessAskedAt: number | null;
  maintainedAt: number | null;
}

/** What the availability heartbeat keeps in memory only. A restart costs one look at GitHub, and nothing else. */
export interface HeartbeatRuntime {
  /** Why nothing is being dispatched now; null when nothing is in the way. */
  reason: HeartbeatReason | null;
  /** Set when GitHub's answer stopped it: it will not ask again by itself. */
  stopped: HeartbeatReason | null;
  /** When GitHub is next asked, and the reason that stands until then. */
  nextCheckAt: number;
  waitReason: HeartbeatReason | null;
  /** The wait after the last failed request; doubled by the next failure. */
  retryMs: number;
  /** How many times in a row GitHub has answered "not found" (404), with no request answered in between. */
  notFound: number;
  checkedAt: number | null;
  lastDispatchedAt: number | null;
  lastSuccessAt: number | null;
}

export const freshHeartbeat = (): HeartbeatRuntime => ({
  reason: null,
  stopped: null,
  nextCheckAt: 0,
  waitReason: null,
  retryMs: 0,
  notFound: 0,
  checkedAt: null,
  lastDispatchedAt: null,
  lastSuccessAt: null,
});

/** What is kept in memory only: losing it on a restart costs at most one point. */
export interface ActivityRuntime {
  /** The finest point the server's own record was last written for. */
  tickBucket: number | null;
  prunedAt: number | null;
  /** Free space as each host last reported it. In memory: back with the next report after a restart. */
  space: Map<string, HostSpace>;
}

export const freshActivity = (): ActivityRuntime => ({ tickBucket: null, prunedAt: null, space: new Map() });

export interface Bus {
  publish(): void;
  subscribe(listener: () => void): () => void;
}

export function createBus(): Bus {
  const listeners = new Set<() => void>();
  return {
    publish() {
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export interface Core extends CoreDeps {
  /**
   * When this server process began, by its own clock. A deadline that measures how long a host has been silent
   * is never counted from before it: what this process was not there to hear is not the host's silence.
   */
  startedAt: number;
  /** Fired whenever something the dashboard or a waiting worker cares about changes. */
  bus: Bus;
  access: AccessMonitor;
  /**
   * Only a resend throttle for commands to the worker (`command:runnerId` -> when).
   * What the worker should do is derived from saved columns on every poll.
   */
  sent: Map<string, number>;
  /** The latest listing of the repository's runners, for the counts and what is not ours. */
  listing: { at: number; repoFullName: string; runners: ListedRunner[] } | null;
  /** Runs the reconciler now rather than at its next tick. Set by the reconciler. */
  kick: () => void;
  usageSources: UsageSources;
  /** What 006 may ask of GitHub in an hour. The reconciler's own requests are outside it. */
  requests: RequestBudget;
  cloud: CloudRuntime;
  heartbeat: HeartbeatRuntime;
  /** What is remembered about targets other than the primary repository's (0.7.0). */
  targets: TargetsRuntime;
  /** Bookkeeping of the activity record (012). */
  activity: ActivityRuntime;
  /** The port for scale sets, and only with `SCALE_SETS` on; null otherwise, and then nothing of 011 asks GitHub anything. */
  scaleSetPort: ScaleSetPort | null;
  /**
   * Only with `SCALE_SETS` off: the same port, for nothing but taking away what scale sets left behind when they
   * were switched off — a remembered session, a runner of a scale set that still holds a registration
   * (`scale-set-off.ts`). Never used to create, listen, offer or start. Null with the switch on.
   */
  scaleSetWindDown: ScaleSetPort | null;
  scaleSets: ScaleSetRuntime;
  monotonic: () => number;
}

export function createCore(deps: CoreDeps): Core {
  const bus = createBus();
  const box = deps.credentials.box;
  const opened = (sealed: string | null) => (sealed === null ? null : box.open(sealed));
  const usageSources: UsageSources = deps.usageSources ?? {
    github_billing: createGitHubBillingSource({
      github: deps.github,
      fetch: deps.usageFetch,
      account() {
        const repo = deps.credentials.status().installed ? getSettings(deps.db).repo : null;
        const installationId = deps.credentials.installationId();
        if (!repo || installationId === null) return null;
        const login = repo.fullName.split("/")[0]!;
        return { login, type: accountTypeOf(deps.db, installationId, login) };
      },
      settings() {
        const settings = getCloudSettings(deps.db);
        return { via: settings.githubUsageVia, token: opened(githubTokenSealed(deps.db)), excludedSkus: settings.githubExcludedSkus };
      },
    }),
    http_json: createHttpJsonSource({ fetch: deps.usageFetch, credential: (id) => opened(usageCredentialSealed(deps.db, id)) }),
  };
  return {
    ...deps,
    bus,
    access: createAccessMonitor(deps, bus),
    startedAt: deps.clock.now(),
    sent: new Map(),
    listing: null,
    kick: () => {},
    usageSources,
    requests: createRequestBudget(deps.clock),
    cloud: {
      queue: Promise.resolve(),
      installations: null,
      observedAt: null,
      sweptAt: null,
      runListedAt: new Map(),
      sweepBacklog: new Set(),
      lookedAt: null,
      counting: undefined,
      countingNoticedAt: null,
      budgetBlocked: null,
      switchBackRetryMs: 0,
      budgetRetryAt: 0,
      accessAskedAt: null,
      maintainedAt: null,
    },
    heartbeat: freshHeartbeat(),
    targets: createTargetsRuntime(),
    activity: freshActivity(),
    scaleSetPort: deps.config.scaleSets.enabled ? (deps.scaleSetPort ?? null) : null,
    scaleSetWindDown: deps.config.scaleSets.enabled ? null : (deps.scaleSetPort ?? null),
    scaleSets: freshScaleSets(),
    monotonic: deps.monotonic ?? (() => deps.clock.now()),
  };
}

export function securityEvent(
  core: Core,
  kind: SecurityEventKind,
  fields: { hostId?: string | null; runnerId?: string | null; detail?: Record<string, unknown> } = {}
): void {
  appendSecurityEvent(core.db, { at: core.clock.now(), kind, ...fields });
  core.log.warn("security_event", { kind, hostId: fields.hostId, runnerId: fields.runnerId });
}

export class AppError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 502,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }

  toJSON() {
    return { error: this.code, message: this.message, ...this.extra };
  }
}

export function githubUnavailable(core: Core, error: unknown): AppError {
  core.log.error("github_unavailable", { error: errorMessage(error) });
  return new AppError(502, "github_unavailable", "GitHub could not be reached or rejected the request.");
}
