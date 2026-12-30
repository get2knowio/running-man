import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { describe, expect, test } from "bun:test";
import { claim, createHarness, launch, ready, startAndDeliver, capacityPath, hostPath, singleHostView } from "../../tests/support";
import { createBus } from "./context";
import { VERSION } from "../../shared/version";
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
      hosts: [
        {
          name: "Build Mac",
          displayName: "Build Mac",
          deploymentLabel: "running-man-mac",
          kind: "paired",
          inContact: true,
          offerings: [{ offering: "linux/arm64/docker-container", os: "linux", arch: "arm64", method: "docker-container", known: true, withdrawnAt: null }],
        },
      ],
      pool: { hosts: 1, hostCeiling: 16 },
      settings: { runnerImage: DEFAULT_RUNNER_IMAGE, defaultRunnerImage: DEFAULT_RUNNER_IMAGE, defaultDeploymentLabel: "running-man-mac" },
      runners: [{ state: "starting", runnerOs: "linux", runnerArch: "arm64", executionMethod: "docker-container", offering: "linux/arm64/docker-container" }],
      recentRunners: [],
    });
    const text = JSON.stringify(snapshot);
    for (const secret of [token, "fake-jit-config", "PRIVATE KEY", "test-secret", "c".repeat(64), "launchId", "tokenHash"]) {
      expect(text).not.toContain(secret);
    }
  });

  test("does not count a registration as ours for having the id of a runner of another repository", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    expect(singleHostView(buildSnapshot(h.core, "a")).counts!.github).toMatchObject({ owned: 1, unrecognised: 0 });
    // Launched for a repository used before this one. GitHub's ids are per repository.
    h.db.run("UPDATE runners SET repo_id = 77, repo_full_name = 'octo/earlier-repo'");
    h.core.listing!.runners.forEach((entry) => (entry.name = "rm-build-mac-zzzzzz"));
    const snapshot = singleHostView(buildSnapshot(h.core, "a"));
    expect(snapshot.counts!.github).toMatchObject({ owned: 0, unrecognised: 1 });
    expect(snapshot.unrecognised.registrations).toMatchObject([{ name: "rm-build-mac-zzzzzz" }]);
  });

  test("lists a look-alike registration as unrecognised and never deletes it, through cleanup and drain", async () => {
    const { h, token } = await ready();
    const foreign = h.github.addForeign("rm-build-mac-zzzzzz");
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    expect(singleHostView(buildSnapshot(h.core, "a")).unrecognised.registrations).toMatchObject([{ name: "rm-build-mac-zzzzzz" }]);
    await h.operator("PUT", capacityPath(h), { enabled: false });
    await h.reconciler.tick();
    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
    await h.reconciler.tick();
    expect(h.github.runners.has(foreign)).toBe(true);
    expect(h.github.deleteCalls).not.toContain(foreign);
    expect(h.github.retireCalls.map((c) => c.runnerId)).not.toContain(foreign);
  });

  test("says which versions are running and whether the worker can reconcile", async () => {
    const { h, token } = await ready();
    // 0.6.0 asks nothing new of the worker: a 0.4.0 worker is supported, though it is not the same release.
    // The server's version is the installation's; a worker's is its host's.
    const versions = () => {
      const snapshot = singleHostView(buildSnapshot(h.core, "a"));
      return { server: snapshot.versions.server, ...snapshot.host!.worker };
    };
    // Since 009 increment B the same block says how the worker stands to the server and whether it can be updated from here:
    // one that does not say how it is installed is too old for that, and nothing is in progress.
    expect(versions()).toEqual({
      server: VERSION,
      version: "0.4.0",
      match: false,
      supported: true,
      relation: "behind",
      selfUpdate: expect.objectContaining({ able: false, reason: "worker_too_old" }),
      install: null,
      update: null,
    });
    await h.worker("/poll", { workerVersion: VERSION }, token);
    expect(versions()).toMatchObject({ version: VERSION, match: true, supported: true });
    await h.worker("/poll", { workerVersion: "0.3.0" }, token);
    expect(versions()).toMatchObject({ version: "0.3.0", match: false, supported: false });
  });

  test("has no host, no capacity and no runners when nothing has paired", () => {
    const snapshot = buildSnapshot(createHarness().core, "a");
    expect(snapshot).toMatchObject({ hosts: [], pool: { hosts: 0, hostCeiling: 16, runners: { wanted: 0, idle: 0, busy: 0 } }, runners: [] });
    expect(singleHostView(snapshot)).toMatchObject({ host: null, capacity: null, counts: null });
  });

  test("shows a silent Mac as offline, with nothing reported removed", async () => {
    const { h, token } = await ready();
    await launch(h, token);
    h.clock.advance(61_000);
    await h.reconciler.tick();
    const snapshot = singleHostView(buildSnapshot(h.core, "a"));
    expect(snapshot.capacity!.status).toBe("offline");
    expect(snapshot.runners[0]).toMatchObject({ display: "offline", containerRemoved: null, outcome: null, job: { known: false } });
  });

  test("takes the architecture from a measurement, never from a label or name", async () => {
    const { h, token } = await ready();
    h.db.run("UPDATE hosts SET display_name = 'arm64 mac', hw_arch = 'x86_64'");
    expect(singleHostView(buildSnapshot(h.core, "a")).host!.architecture).toMatchObject({ value: "x86_64", source: "pairing" });
    const runner = await launch(h, token);
    expect(singleHostView(buildSnapshot(h.core, "a")).host!.architecture).toMatchObject({
      value: "arm64",
      source: "runner_verification",
      runnerId: runner.id,
    });
  });

  test("keeps at most 20 ended runners", async () => {
    const { h, token } = await ready();
    for (let i = 0; i < 22; i++) {
      const runner = await startAndDeliver(h, token);
      await claim(h, token, runner, { ...(await import("../../shared/verification.fixtures")).nativeFacts("other") });
      h.clock.advance(1000);
    }
    expect(singleHostView(buildSnapshot(h.core, "a")).recentRunners).toHaveLength(20);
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
    await h.operator("PUT", hostPath(h), { deploymentLabel: "streamed-label" });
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
