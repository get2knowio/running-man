import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { describe, expect, test } from "bun:test";
import { revokeHost } from "../db/hosts";
import {
  claim,
  launch,
  pairHost, pollMac,
  poll,
  ready,
  record,
  report,
  startAndDeliver,
  startOne,
} from "../../tests/support";

async function refusedWith(response: Response | Promise<Response>, status: number, error: string) {
  const res = await response;
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error });
}

describe("launch", () => {
  test("issues a 2-minute ticket without any GitHub registration", async () => {
    const { h } = await ready();
    const runner = startOne(h);
    expect(runner).toMatchObject({
      state: "requested",
      labels: ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"],
      imageRef: DEFAULT_RUNNER_IMAGE,
      createdBy: "capacity",
      startCause: "operator",
    });
    expect(runner.launchExpiresAt).toBe(h.clock.time + 120_000);
    expect(runner.name).toMatch(/^rm-build-mac-[a-z0-9]{6}$/);
    expect(h.github.jitCalls).toHaveLength(0);
    const view = (await record(h, runner.id)).runner;
    expect(view.hostName).toBe("Build Mac");
    expect(view.launchId).toBeUndefined();
  });

  test("no route creates a runner", async () => {
    const { h } = await ready();
    expect((await h.operator("POST", "/api/runners", {})).status).toBe(404);
  });

  test("follows a renamed repository instead of whatever now has its old name", async () => {
    const { h, token } = await ready();
    h.github.repos[0]!.fullName = "octo/renamed";
    h.github.repos.push({ id: 3, fullName: "octo/private-repo", private: false });
    // The pool looks at the repository again once its last answer is a minute old.
    h.clock.advance(61_000);
    await pollMac(h, token);
    const runner = await launch(h, token);
    expect(h.github.jitCalls).toMatchObject([{ repoFullName: "octo/renamed", name: runner.name }]);
    expect((await h.json(h.operator("GET", "/api/state"))).repo).toEqual({ id: 1, fullName: "octo/renamed" });
  });
});

describe("stop", () => {
  test("ends a runner that was never launched, with no GitHub call", async () => {
    const { h } = await ready();
    const runner = startOne(h);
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

  test("sends the stop again when the host evidently never got it", async () => {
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
    const { h, token, hostId } = await ready();
    const runner = await launch(h, token);
    h.github.failing.add("deleteRunner");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    h.github.failing.clear();
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: false });
    // Not possible through the dashboard any more, but 002 left databases like this.
    revokeHost(h.db, hostId, h.clock.now());
    const again = await pairHost(h, { handshake: false });
    const res = await h.operator("POST", `/api/runners/${runner.id}/cleanup`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "host_not_paired", message: expect.stringContaining(`docker rm -f ${runner.name}`) });
    expect(await poll(h, again.token)).toEqual({ command: "none" });
    // It is the same Mac, so what it now lists, or rather does not, settles the container.
    expect((await record(h, runner.id)).runner).toMatchObject({ registrationRetired: true, containerRemoved: true });
  });
});
