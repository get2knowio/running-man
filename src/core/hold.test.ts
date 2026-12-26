import { describe, expect, test } from "bun:test";
import { createHarness, enable, pollMac, ready, view, type Harness, capacityPath, retryPath, LINUX_ARM64 } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { getCapacity, setHold } from "../db/capacity";
import { listHostRunners } from "../db/runners";

/** A pool whose launches are all claimed and then fail on the host. */
async function failing() {
  const context = await ready();
  await enable(context.h, context.token);
  return context;
}

/** One launch, ended by `how`, then enough time for the next. */
async function attempt(h: Harness, token: string, how: "refused" | "no_start" | "success" = "no_start") {
  const command = await pollMac(h, token);
  if (command.command !== "start") return command.command as string;
  const { id, launchId, imageRef, name } = command.runner;
  const facts = nativeFacts(imageRef);
  if (how === "refused") facts.image.architecture = "amd64";
  await h.worker(`/runners/${id}/claim`, { sessionId: "test-worker-session-0001", launchId, verification: facts }, token);
  if (how === "no_start") await h.worker(`/runners/${id}/events`, { type: "start_failed", reason: "no space left" }, token);
  if (how === "success") {
    await h.worker(`/runners/${id}/events`, { type: "container_started", containerId: "c" }, token);
    h.github.goOnline(name);
    await h.reconciler.tick();
    h.github.takeJob(name);
    h.github.completeJob(name);
  }
  if (how !== "refused") await h.worker(`/runners/${id}/events`, { type: "container_exited", exitCode: how === "success" ? 0 : 1 }, token);
  await h.worker(`/runners/${id}/events`, { type: "cleanup", containerRemoved: true }, token);
  // The host goes on polling while the pool waits.
  for (let waited = 0; waited < 300_000; waited += 30_000) {
    h.clock.advance(30_000);
    await pollMac(h, token);
  }
  await h.reconciler.tick();
  return "started";
}

const hold = async (h: Harness) => (await view(h)).capacity!.hold;

describe("holds", () => {
  test("three image failures in a row hold the pool, which then launches nothing", async () => {
    const { h, token, hostId } = await failing();
    for (let i = 0; i < 3; i++) expect(await attempt(h, token, "refused")).toBe("started");
    expect(await hold(h)).toMatchObject({ kind: "image", code: "image_not_arm64" });
    expect((await view(h)).capacity!.status).toBe("needs_action");
    const launched = listHostRunners(h.db, hostId).length;
    for (let i = 0; i < 5; i++) expect(await attempt(h, token)).not.toBe("started");
    expect(listHostRunners(h.db, hostId)).toHaveLength(launched);
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("two and then a success do not", async () => {
    const { h, token, hostId } = await failing();
    await attempt(h, token, "refused");
    await attempt(h, token, "refused");
    await attempt(h, token, "success");
    await attempt(h, token, "refused");
    expect(getCapacity(h.db, hostId, LINUX_ARM64).holdKind).toBeNull();
  });

  test("ten failures of any kind hold as too many, and one retry that fails holds again", async () => {
    const { h, token, hostId } = await failing();
    for (let i = 0; i < 10; i++) {
      expect(getCapacity(h.db, hostId, LINUX_ARM64).holdKind).toBeNull();
      expect(await attempt(h, token)).toBe("started");
    }
    expect(await hold(h)).toMatchObject({ kind: "too_many_failures" });

    // It survives a restart of the server.
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    expect(getCapacity(restarted.db, hostId, LINUX_ARM64).holdKind).toBe("too_many_failures");
    // Asking for the pool again is not asking for a retry.
    await h.operator("PUT", capacityPath(h), { enabled: false });
    await h.operator("PUT", capacityPath(h), { enabled: true });
    expect(getCapacity(h.db, hostId, LINUX_ARM64).holdKind).toBe("too_many_failures");

    expect((await h.operator("POST", retryPath(h), {})).status).toBe(200);
    expect(await attempt(h, token)).toBe("started");
    expect(getCapacity(h.db, hostId, LINUX_ARM64).holdKind).toBe("too_many_failures");
  });

  test("a registration GitHub refuses holds at once", async () => {
    const { h, token } = await failing();
    h.github.generateJitConfig = async () => {
      throw Object.assign(new Error("forbidden"), { status: 403 });
    };
    await attempt(h, token);
    expect(await hold(h)).toMatchObject({ kind: "permission", code: "registration_refused", link: expect.stringContaining("http") });
  });

  test("a registration refused for asking too often does not", async () => {
    const { h, token } = await failing();
    h.github.generateJitConfig = async () => {
      throw Object.assign(new Error("forbidden"), { status: 403, response: { headers: { "retry-after": "60" } } });
    };
    await attempt(h, token);
    expect(await hold(h)).toBeNull();
    expect((await view(h)).recentRunners[0]!.stateReason).toStartWith("github_unavailable");
  });

  test("a hold withholds a runner that was already asked for, and keeps its cause", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token, 1);
    expect(listHostRunners(h.db, hostId).at(-1)!.state).toBe("requested");
    setHold(h.db, hostId, LINUX_ARM64, { kind: "permission", code: "registration_refused", detail: null }, h.clock.now());
    expect((await pollMac(h, token)).command).toBe("none");
    for (let waited = 0; waited < 150_000; waited += 30_000) {
      h.clock.advance(30_000);
      expect((await pollMac(h, token)).command).toBe("none");
    }
    await h.reconciler.tick();
    expect(listHostRunners(h.db, hostId).at(-1)!.stateReason).toStartWith("launch_expired");
    expect(await hold(h)).toMatchObject({ kind: "permission", code: "registration_refused" });
  });

  test("there is nothing to retry when nothing is held", async () => {
    const { h } = await failing();
    const res = await h.operator("POST", retryPath(h), {});
    expect(res.status).toBe(409);
    expect(await h.json(res)).toMatchObject({ error: "no_hold" });
  });

  test("a new image reference clears an image hold and asks for a check", async () => {
    const { h, token, hostId } = await failing();
    for (let i = 0; i < 3; i++) await attempt(h, token, "refused");
    // The image can only be changed on a drained pool (003).
    await h.operator("PUT", capacityPath(h), { enabled: false });
    await h.reconciler.tick();
    await pollMac(h, token);
    await h.reconciler.tick();
    expect((await h.operator("PUT", "/api/settings", { runnerImage: "ghcr.io/actions/actions-runner:2" })).status).toBe(200);
    expect(getCapacity(h.db, hostId, LINUX_ARM64).holdKind).toBeNull();
  });
});
