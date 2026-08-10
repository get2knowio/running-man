import type { PoolStatus } from "./status-helper";

/**
 * Framework-agnostic core for the multiplexed status stream (fixes #4).
 *
 * Kept independent of Hono/SSE so the subscribe/resync/emit logic can be unit
 * tested without spinning up a real HTTP response stream. The route in
 * `src/routes/status-stream.ts` is a thin adapter that feeds emitted frames
 * into `hono/streaming`'s `writeSSE`.
 */

export interface SSEFrame {
  event: string;
  data: string;
}

export type MultiplexEmitter = (frame: SSEFrame) => void;

export interface StatusMultiplexerDeps {
  /** Pools the requesting client is allowed to see. */
  listPools: () => Array<{ id: string }>;
  /** Shared per-pool poller subscription (see status-poller.ts). */
  subscribe: (poolId: string, onUpdate: (status: PoolStatus) => void) => () => void;
  /** How often to re-check `listPools()` for pools created/deleted after the stream opened. */
  resyncIntervalMs: number;
}

export interface StatusMultiplexer {
  /** Subscribes to every currently-visible pool and starts periodic resync. */
  start(emit: MultiplexEmitter): void;
  /** Unsubscribes from every pool and stops resync. Idempotent. */
  stop(): void;
}

export function createStatusMultiplexer(deps: StatusMultiplexerDeps): StatusMultiplexer {
  let closed = false;
  let resyncTimer: ReturnType<typeof setInterval> | null = null;
  const subscriptions = new Map<string, () => void>();

  function syncSubscriptions(emit: MultiplexEmitter) {
    const currentIds = new Set(deps.listPools().map((p) => p.id));

    for (const [id, unsubscribe] of subscriptions) {
      if (!currentIds.has(id)) {
        unsubscribe();
        subscriptions.delete(id);
      }
    }

    for (const id of currentIds) {
      if (subscriptions.has(id)) continue;
      const unsubscribe = deps.subscribe(id, (status) => {
        if (closed) return;
        emit({ event: "status", data: JSON.stringify(status) });
      });
      subscriptions.set(id, unsubscribe);
    }
  }

  return {
    start(emit: MultiplexEmitter) {
      syncSubscriptions(emit);
      resyncTimer = setInterval(() => {
        if (closed) return;
        syncSubscriptions(emit);
        // Also doubles as an SSE keep-alive when a dashboard has zero pools,
        // where syncSubscriptions() would otherwise never emit anything.
        emit({ event: "ping", data: String(Date.now()) });
      }, deps.resyncIntervalMs);
    },
    stop() {
      if (closed) return;
      closed = true;
      if (resyncTimer) clearInterval(resyncTimer);
      resyncTimer = null;
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    },
  };
}
