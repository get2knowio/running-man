import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { streamSSE } from "hono/streaming";
import { listPools } from "../db/pools";
import { sseAuthMiddleware } from "../middleware/auth";
import { subscribeToPoolStatus, DEFAULT_POLL_INTERVAL_MS } from "../runner/status-poller";
import { createStatusMultiplexer, type StatusMultiplexerDeps } from "../runner/status-multiplexer";

/** How often the stream re-checks the pool list for pools created/deleted while it's open. Matched to the poller cadence — no reason to check faster than the data can change. */
const DEFAULT_RESYNC_INTERVAL_MS = DEFAULT_POLL_INTERVAL_MS;

export interface StatusStreamRouterOptions {
  deps?: Partial<StatusMultiplexerDeps>;
  /** Overridable for tests, which don't want to exercise real session/cookie auth. */
  authMiddleware?: MiddlewareHandler;
}

/**
 * GET /api/status — SSE stream (fixes #4).
 *
 * Single multiplexed stream emitting `status` events for every pool the
 * caller can see, so the dashboard needs exactly one `EventSource`
 * regardless of pool count instead of one per pool card. This composes with
 * the shared per-pool poller in status-poller.ts: every browser tab's
 * connection subscribes to the same underlying pollers, so GitHub call
 * volume depends only on the number of *pools*, not the number of open tabs
 * or pool cards.
 */
export function createStatusStreamRouter(options: StatusStreamRouterOptions = {}): Hono {
  const deps: StatusMultiplexerDeps = {
    listPools: options.deps?.listPools ?? listPools,
    subscribe: options.deps?.subscribe ?? subscribeToPoolStatus,
    resyncIntervalMs: options.deps?.resyncIntervalMs ?? DEFAULT_RESYNC_INTERVAL_MS,
  };
  const authMiddleware = options.authMiddleware ?? sseAuthMiddleware;

  const router = new Hono();

  router.get("/", authMiddleware, async (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false;
      let resolveClosed: (() => void) | null = null;
      const closedPromise = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });

      // writeSSE calls are queued and flushed serially: multiple pools can
      // emit in the same tick, and hono's stream writer isn't safe to call
      // concurrently from overlapping async calls.
      const queue: Array<{ event: string; data: string }> = [];
      let flushing = false;
      async function flush() {
        if (flushing) return;
        flushing = true;
        try {
          while (queue.length && !closed) {
            const frame = queue.shift()!;
            try {
              await stream.writeSSE(frame);
            } catch {
              // Client went away mid-write.
              closed = true;
            }
          }
        } finally {
          flushing = false;
        }
      }

      const multiplexer = createStatusMultiplexer(deps);

      stream.onAbort(() => {
        closed = true;
        multiplexer.stop();
        resolveClosed?.();
      });

      multiplexer.start((frame) => {
        queue.push(frame);
        void flush();
      });

      await closedPromise;
    });
  });

  return router;
}

export const statusStreamRouter = createStatusStreamRouter();
