import { describe, expect, test } from "bun:test";
import { claim, launch, ready, startAndDeliver } from "../../tests/support";
import { createBus } from "./context";
import { buildSnapshot } from "./snapshot";

describe("snapshot", () => {
  test("contains the dashboard fields and nothing secret", async () => {
    const { h, token } = await ready();
    await launch(h, token);
    const snapshot = buildSnapshot(h.core, "alice");
    expect(snapshot).toMatchObject({
      operator: "alice",
      github: { connected: true, accessOk: true, missing: [] },
      repo: { id: 1, fullName: "octo/private-repo" },
      host: { displayName: "Build Mac", inContact: true },
      activeRunner: { state: "starting", runnerOs: "linux", runnerArch: "arm64", executionMethod: "docker-container" },
      recentRunners: [],
    });
    const text = JSON.stringify(snapshot);
    for (const secret of [token, "fake-jit-config", "PRIVATE KEY", "test-secret", "c".repeat(64), "launchId", "tokenHash"]) {
      expect(text).not.toContain(secret);
    }
  });

  test("keeps at most 20 ended runners", async () => {
    const { h, token } = await ready();
    for (let i = 0; i < 22; i++) {
      const runner = await startAndDeliver(h, token);
      await claim(h, token, runner, { ...(await import("../../shared/verification.fixtures")).nativeFacts("other") });
      h.clock.advance(1000);
    }
    expect(buildSnapshot(h.core, "a").recentRunners).toHaveLength(20);
  });

  test("publishes to every subscriber until unsubscribed", () => {
    const bus = createBus();
    let calls = 0;
    const off = bus.subscribe(() => calls++);
    bus.subscribe(() => calls++);
    bus.publish();
    off();
    bus.publish();
    expect(calls).toBe(3);
  });

  test("streams a snapshot on connect and again on change", async () => {
    const { h } = await ready();
    const res = await h.operator("GET", "/api/events");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await next()).toContain("event: snapshot");
    await h.operator("PUT", "/api/settings", { deploymentLabel: "streamed-label" });
    expect(await next()).toContain("streamed-label");
    await reader.cancel();
  });

  test("an open stream notices that access was lost", async () => {
    const { h } = await ready({ pingMs: 10 });
    const res = await h.operator("GET", "/api/events");
    const reader = res.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await next()).toContain('"accessOk":true');
    h.github.repos = [];
    h.clock.advance(61_000);
    let frame = "event: ping";
    for (let i = 0; i < 20 && frame.startsWith("event: ping"); i++) frame = await next();
    expect(frame).toContain('"accessOk":false');
    await reader.cancel();
  });
});
