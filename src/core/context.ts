/** Everything the use-cases need, injected. */
import type { Database } from "bun:sqlite";
import type { Clock } from "../clock";
import type { Config } from "../config";
import type { CredentialStore } from "../github/credentials";
import type { GitHubPort, ListedRunner } from "../github/client";
import { createAccessMonitor, type AccessMonitor } from "./access";
import { errorMessage, type Logger } from "./log";
import { appendSecurityEvent, type SecurityEventKind } from "../db/events";

export interface CoreDeps {
  config: Config;
  db: Database;
  clock: Clock;
  github: GitHubPort;
  credentials: CredentialStore;
  log: Logger;
}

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
}

export function createCore(deps: CoreDeps): Core {
  const bus = createBus();
  return {
    ...deps,
    bus,
    access: createAccessMonitor(deps, bus),
    sent: new Map(),
    listing: null,
    kick: () => {},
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
