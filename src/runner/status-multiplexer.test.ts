import { describe, expect, test } from "bun:test";
import { createStatusMultiplexer, type SSEFrame } from "./status-multiplexer";
import type { PoolStatus } from "./status-helper";

function fakeStatus(poolId: string): PoolStatus {
  return {
    pool_id: poolId,
    pool_name: "test pool",
    desired_count: 1,
    runners: [],
    summary: { total: 0, online: 0, offline: 0, busy: 0 },
    docker_host_reachable: true,
    github_reachable: true,
    error: null,
    polled_at: "2026-08-10T00:00:00.000Z",
  };
}

/** A fake shared-poller `subscribe` that lets tests trigger updates manually. */
function makeFakeSubscribe() {
  const listenersByPool = new Map<string, Set<(status: PoolStatus) => void>>();
  const subscribeCalls: string[] = [];
  const unsubscribeCalls: string[] = [];

  function subscribe(poolId: string, onUpdate: (status: PoolStatus) => void) {
    subscribeCalls.push(poolId);
    let listeners = listenersByPool.get(poolId);
    if (!listeners) {
      listeners = new Set();
      listenersByPool.set(poolId, listeners);
    }
    listeners.add(onUpdate);
    return () => {
      unsubscribeCalls.push(poolId);
      listeners!.delete(onUpdate);
    };
  }

  function emitFor(poolId: string, status: PoolStatus) {
    for (const listener of listenersByPool.get(poolId) ?? []) listener(status);
  }

  return { subscribe, subscribeCalls, unsubscribeCalls, emitFor };
}

describe("createStatusMultiplexer (multiplexed /api/status stream core)", () => {
  test("subscribes to every currently-visible pool on start and forwards their updates as status frames", () => {
    const { subscribe, subscribeCalls, emitFor } = makeFakeSubscribe();
    const frames: SSEFrame[] = [];
    const multiplexer = createStatusMultiplexer({
      listPools: () => [{ id: "pool-a" }, { id: "pool-b" }],
      subscribe,
      resyncIntervalMs: 10_000,
    });

    multiplexer.start((frame) => frames.push(frame));

    expect(subscribeCalls.sort()).toEqual(["pool-a", "pool-b"]);

    const statusA = fakeStatus("pool-a");
    emitFor("pool-a", statusA);

    expect(frames).toEqual([{ event: "status", data: JSON.stringify(statusA) }]);

    multiplexer.stop();
  });

  test("one connection multiplexes updates for many pools without a per-pool EventSource", () => {
    const { subscribe, emitFor } = makeFakeSubscribe();
    const frames: SSEFrame[] = [];
    const poolIds = Array.from({ length: 10 }, (_, i) => `pool-${i}`);
    const multiplexer = createStatusMultiplexer({
      listPools: () => poolIds.map((id) => ({ id })),
      subscribe,
      resyncIntervalMs: 10_000,
    });

    multiplexer.start((frame) => frames.push(frame));
    for (const id of poolIds) emitFor(id, fakeStatus(id));

    // All 10 pools' updates arrived over the one stream this test opened.
    expect(frames.map((f) => JSON.parse(f.data).pool_id).sort()).toEqual([...poolIds].sort());

    multiplexer.stop();
  });

  test("resync picks up pools created after the stream opened and drops deleted ones", async () => {
    let poolIds = ["pool-a"];
    const { subscribe, subscribeCalls, unsubscribeCalls } = makeFakeSubscribe();
    const multiplexer = createStatusMultiplexer({
      listPools: () => poolIds.map((id) => ({ id })),
      subscribe,
      resyncIntervalMs: 15,
    });

    multiplexer.start(() => {});
    expect(subscribeCalls).toEqual(["pool-a"]);

    poolIds = ["pool-b"]; // pool-a deleted, pool-b created while the stream is open

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(subscribeCalls).toContain("pool-b");
    expect(unsubscribeCalls).toContain("pool-a");

    multiplexer.stop();
  });

  test("stop() unsubscribes from every pool and halts further resync activity", async () => {
    const { subscribe, subscribeCalls, unsubscribeCalls } = makeFakeSubscribe();
    const multiplexer = createStatusMultiplexer({
      listPools: () => [{ id: "pool-a" }, { id: "pool-b" }],
      subscribe,
      resyncIntervalMs: 15,
    });

    multiplexer.start(() => {});
    multiplexer.stop();

    expect(unsubscribeCalls.sort()).toEqual(["pool-a", "pool-b"]);

    const subscribeCallsAtStop = subscribeCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscribeCalls.length).toBe(subscribeCallsAtStop);
  });

  test("emits periodic ping frames even with zero pools, keeping an idle stream alive", async () => {
    const frames: SSEFrame[] = [];
    const multiplexer = createStatusMultiplexer({
      listPools: () => [],
      subscribe: () => () => {},
      resyncIntervalMs: 15,
    });

    multiplexer.start((frame) => frames.push(frame));
    await new Promise((resolve) => setTimeout(resolve, 50));
    multiplexer.stop();

    expect(frames.some((f) => f.event === "ping")).toBe(true);
    expect(frames.some((f) => f.event === "status")).toBe(false);
  });
});
