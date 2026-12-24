import { describe, expect, test } from "bun:test";
import {
  claim,
  createHarness,
  launch,
  pairHost,
  poll,
  ready,
  record,
  report,
  selectRepo,
  startAndDeliver,
  type Harness,
} from "../../tests/support";

const start = (h: Harness) => h.operator("POST", "/api/runners", {});

async function refusedWith(response: Response | Promise<Response>, status: number, error: string) {
  const res = await response;
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error });
}

describe("start", () => {
  test("requires a repository, a paired host and contact", async () => {
    const h = createHarness();
    await refusedWith(start(h), 409, "repo_not_selected");
    await selectRepo(h);
    await refusedWith(start(h), 409, "host_not_paired");
    await pairHost(h);
    h.clock.advance(61_000);
    await refusedWith(start(h), 409, "host_not_in_contact");
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("points at the connection when access has been lost", async () => {
    const { h } = await ready();
    h.github.access = { ok: false, missing: ["x"] };
    await refusedWith(start(h), 422, "runner_access_missing");
    h.github.access = { ok: true, missing: [] };
    h.github.repos[0]!.private = false;
    await refusedWith(start(h), 422, "repo_not_private");
    h.github.repos = [];
    await refusedWith(start(h), 422, "runner_access_missing");
    h.github.failing.add("getRepo");
    await refusedWith(start(h), 502, "github_unavailable");
  });

  test("issues a 2-minute ticket without any GitHub registration", async () => {
    const { h } = await ready();
    const res = await start(h);
    expect(res.status).toBe(201);
    const { runner } = await h.json(res);
    expect(runner).toMatchObject({
      state: "requested",
      labels: ["self-hosted", "linux", "ARM64", "running-man-mac"],
      imageRef: "ghcr.io/actions/actions-runner:latest",
      hostName: "Build Mac",
    });
    expect(runner.name).toMatch(/^rm-build-mac-[a-z0-9]{6}$/);
    expect(runner.launchId).toBeUndefined();
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("declines a second runner", async () => {
    const { h } = await ready();
    await start(h);
    await refusedWith(start(h), 409, "runner_active");
    const [a, b] = await Promise.all([start(h), start(h)]);
    expect([a.status, b.status]).toEqual([409, 409]);
  });

  test("uses the Mac and settings as they are once GitHub has answered", async () => {
    const { h } = await ready();
    const check = h.github.checkRunnerAccess.bind(h.github);
    h.github.checkRunnerAccess = async (repo) => {
      await h.operator("PUT", "/api/settings", { deploymentLabel: "changed", runnerImage: "example/runner:2" });
      return check(repo);
    };
    const { runner } = await h.json(start(h));
    expect(runner).toMatchObject({ labels: ["self-hosted", "linux", "ARM64", "changed"], imageRef: "example/runner:2" });
    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});

    h.github.checkRunnerAccess = async (repo) => {
      await h.operator("DELETE", "/api/host");
      return check(repo);
    };
    await refusedWith(start(h), 409, "host_not_paired");
  });

  test("follows a renamed repository instead of whatever now has its old name", async () => {
    const { h, token } = await ready();
    h.github.repos[0]!.fullName = "octo/renamed";
    h.github.repos.push({ id: 3, fullName: "octo/private-repo", private: false });
    const runner = await launch(h, token);
    expect(h.github.jitCalls).toMatchObject([{ repoFullName: "octo/renamed", name: runner.name }]);
    expect((await h.json(h.operator("GET", "/api/state"))).repo).toEqual({ id: 1, fullName: "octo/renamed" });
  });

  test("two simultaneous clicks create one runner", async () => {
    const { h } = await ready();
    const results = await Promise.all([start(h), start(h)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe("stop", () => {
  test("ends a runner that was never launched, with no GitHub call", async () => {
    const { h } = await ready();
    const { runner } = await h.json(start(h));
    expect((await h.operator("POST", `/api/runners/${runner.id}/stop`, {})).status).toBe(202);
    const after = (await record(h, runner.id)).runner;
    expect(after).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect(after.stateReason).toStartWith("stopped_before_start");
    expect(h.github.deleteCalls).toHaveLength(0);
    await refusedWith(h.operator("POST", `/api/runners/${runner.id}/stop`, {}), 409, "already_ended");
  });

  test("stops a waiting runner without confirmation", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    expect((await h.operator("POST", `/api/runners/${runner.id}/stop`, {})).status).toBe(202);
    expect(await poll(h, token)).toEqual({ command: "stop", runnerId: runner.id });
    // Delivered once.
    expect(await poll(h, token, { runnerId: runner.id, container: "running" })).toEqual({ command: "none" });
    await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
    const after = (await record(h, runner.id)).runner;
    expect(after.state).toBe("finished");
    expect(after.stateReason).toStartWith("stopped_before_job");
    expect(after.registrationRetired).toBe(true);
    expect(h.github.runners.size).toBe(0);
  });

  test("sends the stop again when the Mac evidently never got it", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
    const active = { runnerId: runner.id, container: "running" } as const;
    const stop = { command: "stop", runnerId: runner.id };
    // This answer is lost on the way.
    expect(await poll(h, token, active)).toEqual(stop);
    h.clock.advance(10_000);
    expect(await poll(h, token, active)).toEqual(stop);
    expect(await poll(h, token, active)).toEqual({ command: "none" });
  });

  test("needs confirmation for a busy runner, even before the server has noticed the job", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    h.github.takeJob(runner.name);
    await refusedWith(h.operator("POST", `/api/runners/${runner.id}/stop`, {}), 409, "confirm_required");
    expect((await record(h, runner.id)).runner.state).toBe("busy");
    expect((await h.operator("POST", `/api/runners/${runner.id}/stop`, { confirmBusy: true })).status).toBe(202);
    await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
    const after = (await record(h, runner.id)).runner;
    expect(after.state).toBe("failed");
    expect(after.stateReason).toStartWith("stopped_while_busy");
  });

  test("needs confirmation when the job arrived before the runner was seen online", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.takeJob(runner.name);
    await refusedWith(h.operator("POST", `/api/runners/${runner.id}/stop`, {}), 409, "confirm_required");
    expect((await record(h, runner.id)).runner).toMatchObject({ state: "busy", stopRequestedAt: null });
  });

  test("a stop that arrives while GitHub is answering the claim cancels the launch", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    const original = h.github.generateJitConfig.bind(h.github);
    h.github.generateJitConfig = async (...args) => {
      const result = await original(...args);
      await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
      return result;
    };
    const res = await claim(h, token, runner);
    expect(res.status).toBe(410);
    expect(await res.text()).not.toContain("fake-jit-config");
    expect((await record(h, runner.id)).runner).toMatchObject({ state: "failed", registrationRetired: true, containerRemoved: true });
    expect(h.github.runners.size).toBe(0);
  });
});

describe("retry cleanup", () => {
  test("is only for ended runners, and redoes what failed", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    await refusedWith(h.operator("POST", `/api/runners/${runner.id}/cleanup`, {}), 409, "not_ended");
    h.github.failing.add("deleteRunner");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: false });
    expect((await record(h, runner.id)).runner).toMatchObject({ containerRemoved: false, registrationRetired: false });

    h.github.failing.clear();
    expect((await h.operator("POST", `/api/runners/${runner.id}/cleanup`, {})).status).toBe(202);
    expect(await poll(h, token)).toEqual({ command: "cleanup", runnerId: runner.id });
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
    expect((await record(h, runner.id)).runner).toMatchObject({ containerRemoved: true, registrationRetired: true });
    expect(h.github.runners.size).toBe(0);
  });

  test("says so when the pairing that ran the container is gone, and still retires the registration", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.failing.add("deleteRunner");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    h.github.failing.clear();
    await h.operator("DELETE", "/api/host", {});
    const again = await pairHost(h);
    const res = await h.operator("POST", `/api/runners/${runner.id}/cleanup`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "host_not_paired", message: expect.stringContaining(`docker rm -f ${runner.name}`) });
    expect(await poll(h, again.token)).toEqual({ command: "none" });
    expect((await record(h, runner.id)).runner.registrationRetired).toBe(true);
  });
});
