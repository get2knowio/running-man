import { getPool } from "../db/pools";
import { getGitHubToken } from "../github/credentials";
import { getPoolStatus, type PoolStatus } from "./status-helper";

/**
 * Shared per-pool status poller (fixes #3).
 *
 * Previously every SSE connection to `/api/pools/:id/status` ran its own
 * 5-second poll loop, so N open tabs on the same pool multiplied GitHub API
 * calls by N against a 5,000/hr installation-token budget shared with runner
 * provisioning. Here, exactly one poller runs per pool regardless of how many
 * subscribers (SSE connections) are watching it: the first `subscribe()`
 * starts the timer, the last unsubscribe stops it, and every subscriber reads
 * from the same in-memory cached snapshot.
 *
 * Docker container state is folded into the same shared poll cycle rather
 * than kept per-connection. The Docker API isn't rate-limited, so nothing is
 * gained by re-querying it once per connection — folding it in here means
 * every subscriber (including multiple browser tabs) also sees one
 * consistent snapshot instead of Docker/GitHub potentially disagreeing across
 * connections polled a few hundred milliseconds apart.
 */

/** SC-002 requires 15s freshness; 12s keeps margin while cutting request volume ~40x at 10 pools/2 tabs. */
export const DEFAULT_POLL_INTERVAL_MS = 12_000;

type StatusListener = (status: PoolStatus) => void;

export interface PollerRegistryOptions {
  intervalMs?: number;
  /** Returns null when the pool no longer exists, which stops the poller. */
  fetchStatus?: (poolId: string) => Promise<PoolStatus | null>;
}

async function defaultFetchStatus(poolId: string): Promise<PoolStatus | null> {
  const pool = getPool(poolId);
  if (!pool) return null;
  const token = await getGitHubToken().catch(() => null);
  return getPoolStatus(pool, token);
}

class PoolPoller {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly subscribers = new Map<number, StatusListener>();
  private nextSubscriberId = 1;
  private latest: PoolStatus | null = null;
  private inFlight = false;

  constructor(
    private readonly poolId: string,
    private readonly intervalMs: number,
    private readonly fetchStatus: (poolId: string) => Promise<PoolStatus | null>,
    private readonly onIdle: () => void
  ) {}

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  get isPolling(): boolean {
    return this.timer !== null;
  }

  subscribe(onUpdate: StatusListener): () => void {
    const id = this.nextSubscriberId++;
    this.subscribers.set(id, onUpdate);
    // New subscribers see the last snapshot immediately instead of waiting
    // out a full poll interval for their first update.
    if (this.latest) onUpdate(this.latest);
    if (this.subscribers.size === 1) this.start();

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      this.subscribers.delete(id);
      if (this.subscribers.size === 0) {
        this.stop();
        this.onIdle();
      }
    };
  }

  private start() {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.intervalMs);
  }

  private stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async poll() {
    // A slow poll (e.g. a hung Docker/GitHub call) must never overlap with
    // the next tick — that would silently fan the request rate back out.
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const status = await this.fetchStatus(this.poolId);
      if (!status) {
        // Pool was deleted mid-poll. Stop; a new subscribe() call (e.g. from
        // the multiplexed stream's next resync) starts a fresh poller if the
        // id ever reappears, but there is nothing left to report now.
        this.stop();
        this.onIdle();
        return;
      }
      this.latest = status;
      for (const listener of this.subscribers.values()) listener(status);
    } finally {
      this.inFlight = false;
    }
  }
}

/** Registry of shared pollers, one per pool id. Exposed as a class so tests can use isolated instances instead of the process-wide singleton. */
export class PoolStatusRegistry {
  private readonly pollers = new Map<string, PoolPoller>();
  private readonly intervalMs: number;
  private readonly fetchStatus: (poolId: string) => Promise<PoolStatus | null>;

  constructor(options: PollerRegistryOptions = {}) {
    this.intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.fetchStatus = options.fetchStatus ?? defaultFetchStatus;
  }

  /** Subscribes to a pool's shared poller, starting it if this is the first subscriber. Returns an unsubscribe function. */
  subscribe(poolId: string, onUpdate: StatusListener): () => void {
    let poller = this.pollers.get(poolId);
    if (!poller) {
      poller = new PoolPoller(poolId, this.intervalMs, this.fetchStatus, () => {
        // Only drop the registry entry if it's still this instance — a
        // near-simultaneous resubscribe may have already replaced it.
        if (this.pollers.get(poolId) === poller) this.pollers.delete(poolId);
      });
      this.pollers.set(poolId, poller);
    }
    return poller.subscribe(onUpdate);
  }

  /** Number of pools currently being actively polled (test/introspection helper). */
  get activePollerCount(): number {
    return this.pollers.size;
  }

  isPolling(poolId: string): boolean {
    return this.pollers.get(poolId)?.isPolling ?? false;
  }

  subscriberCount(poolId: string): number {
    return this.pollers.get(poolId)?.subscriberCount ?? 0;
  }
}

/** Process-wide registry used by routes. */
export const poolStatusRegistry = new PoolStatusRegistry();

export function subscribeToPoolStatus(poolId: string, onUpdate: StatusListener): () => void {
  return poolStatusRegistry.subscribe(poolId, onUpdate);
}
