import { describe, expect, test } from "bun:test";
import { PoolStatusRegistry } from "./status-poller";
import type { PoolStatus } from "./status-helper";

const INTERVAL_MS = 20;

function fakeStatus(poolId: string, polledAt = new Date().toISOString()): PoolStatus {
  return {
    pool_id: poolId,
    pool_name: "test pool",
    desired_count: 1,
    runners: [],
    summary: { total: 0, online: 0, offline: 0, busy: 0 },
    docker_host_reachable: true,
    github_reachable: true,
    error: null,
    polled_at: polledAt,
  };
}

/** Polls until `predicate()` is true or `timeoutMs` elapses. */
async function waitFor(predicate: () => boolean, timeoutMs = 1000, stepMs = 5) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

describe("PoolStatusRegistry (shared per-pool poller)", () => {
  test("starts polling on first subscriber and stops the timer on last unsubscribe", async () => {
    let calls = 0;
    const registry = new PoolStatusRegistry({
      intervalMs: INTERVAL_MS,
      fetchStatus: async (poolId) => {
        calls++;
        return fakeStatus(poolId);
      },
    });

    expect(registry.isPolling("pool-1")).toBe(false);

    const received: PoolStatus[] = [];
    const unsubscribe = registry.subscribe("pool-1", (status) => received.push(status));

    await waitFor(() => calls >= 1);
    expect(registry.isPolling("pool-1")).toBe(true);
    expect(registry.activePollerCount).toBe(1);

    unsubscribe();

    expect(registry.isPolling("pool-1")).toBe(false);
    expect(registry.activePollerCount).toBe(0);

    const callsAtUnsubscribe = calls;
    await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS * 3));
    // No further polling once the last subscriber left.
    expect(calls).toBe(callsAtUnsubscribe);
  });

  test("shares one poller across multiple subscribers instead of multiplying calls", async () => {
    let calls = 0;
    const registry = new PoolStatusRegistry({
      intervalMs: INTERVAL_MS,
      fetchStatus: async (poolId) => {
        calls++;
        return fakeStatus(poolId);
      },
    });

    const receivedA: PoolStatus[] = [];
    const receivedB: PoolStatus[] = [];
    const unsubscribeA = registry.subscribe("pool-1", (status) => receivedA.push(status));

    await waitFor(() => calls >= 1);

    // A second subscriber joins an already-running poller and must get the
    // cached snapshot immediately, without triggering an extra fetch.
    const callsBeforeSecondSubscriber = calls;
    const unsubscribeB = registry.subscribe("pool-1", (status) => receivedB.push(status));
    expect(receivedB.length).toBe(1);
    expect(calls).toBe(callsBeforeSecondSubscriber);

    await waitFor(() => calls >= callsBeforeSecondSubscriber + 2);

    // Both subscribers receive every update from the one shared poller.
    expect(receivedA.length).toBeGreaterThanOrEqual(2);
    expect(receivedB.length).toBeGreaterThanOrEqual(2);
    expect(registry.activePollerCount).toBe(1);
    expect(registry.subscriberCount("pool-1")).toBe(2);

    unsubscribeA();
    expect(registry.isPolling("pool-1")).toBe(true); // one subscriber remains

    unsubscribeB();
    expect(registry.isPolling("pool-1")).toBe(false);
  });

  test("polls independent pools independently", async () => {
    const callsByPool = new Map<string, number>();
    const registry = new PoolStatusRegistry({
      intervalMs: INTERVAL_MS,
      fetchStatus: async (poolId) => {
        callsByPool.set(poolId, (callsByPool.get(poolId) ?? 0) + 1);
        return fakeStatus(poolId);
      },
    });

    const unsubA = registry.subscribe("pool-a", () => {});
    const unsubB = registry.subscribe("pool-b", () => {});

    await waitFor(() => (callsByPool.get("pool-a") ?? 0) >= 1 && (callsByPool.get("pool-b") ?? 0) >= 1);

    expect(registry.activePollerCount).toBe(2);

    unsubA();
    expect(registry.isPolling("pool-a")).toBe(false);
    expect(registry.isPolling("pool-b")).toBe(true);

    unsubB();
  });

  test("stops polling and drops the registry entry when the pool no longer exists", async () => {
    let exists = true;
    let calls = 0;
    const registry = new PoolStatusRegistry({
      intervalMs: INTERVAL_MS,
      fetchStatus: async (poolId) => {
        calls++;
        return exists ? fakeStatus(poolId) : null;
      },
    });

    const received: PoolStatus[] = [];
    registry.subscribe("pool-1", (status) => received.push(status));
    await waitFor(() => received.length >= 1);

    exists = false;
    await waitFor(() => !registry.isPolling("pool-1"));
    expect(registry.activePollerCount).toBe(0);
  });

  test("a resubscribe after the poller stopped starts a fresh poll cycle", async () => {
    let calls = 0;
    const registry = new PoolStatusRegistry({
      intervalMs: INTERVAL_MS,
      fetchStatus: async (poolId) => {
        calls++;
        return fakeStatus(poolId);
      },
    });

    const unsubscribe1 = registry.subscribe("pool-1", () => {});
    await waitFor(() => calls >= 1);
    unsubscribe1();
    expect(registry.isPolling("pool-1")).toBe(false);

    // The stopped poller's registry entry was dropped along with its cache,
    // so this subscribe() starts an entirely fresh poll cycle rather than
    // replaying a stale snapshot.
    const received: PoolStatus[] = [];
    registry.subscribe("pool-1", (status) => received.push(status));
    await waitFor(() => registry.isPolling("pool-1") && received.length >= 1);
  });
});
