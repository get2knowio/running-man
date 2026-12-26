/** What happens to runners when the repository stops being one to serve (FR-042). No dashboard is connected here. */
import { describe, expect, test } from "bun:test";
import { reconcileMac, SESSION, bringUp, claim, createHarness, enable, launch, pollMac, ready, record, report, setCapacity, type Harness, evidencePath, retryPath, LINUX_ARM64, soleHost, singleHostView } from "../../tests/support";
import { getCapacity, listCapacityEvents } from "../db/capacity";
import { listSecurityEvents } from "../db/events";
import { listHostRunners } from "../db/runners";
import { MISSING_ACTIONS, MISSING_ADMINISTRATION } from "../github/client";
import { setDesired, WITHDRAW_RETRY_MS } from "./capacity";
import { buildSnapshot } from "./snapshot";

/** Read without the route, which would itself ask GitHub. */
const pool = (h: Harness) => singleHostView(buildSnapshot(h.core, "alice")).capacity!;
const state = async (h: Harness, id: string) => (await record(h, id)).runner;
const eventTypes = (h: Harness, hostId: string) => listCapacityEvents(h.db, hostId).map((e) => e.type);
const count = (types: string[], type: string) => types.filter((t) => t === type).length;

async function idle(target = 2) {
  const context = await ready();
  await enable(context.h, context.token, target);
  const up = await bringUp(context.h, context.token, target);
  expect(pool(context.h).status).toBe("idle");
  return { ...context, up, ids: up.map((r) => r.id) };
}

/** Time passes in reconciler ticks while the host keeps polling. */
async function elapse(h: Harness, token: string, ms: number, maxRunners = 2, running: string[] = []) {
  for (let passed = 0; passed < ms; passed += 5000) {
    h.clock.advance(5000);
    await h.worker("/poll", {
      workerVersion: "0.4.0",
      sessionId: SESSION,
      maxRunners,
      inventoryOk: true,
      runners: running.map((runnerId) => ({ runnerId, container: "running" })),
    }, token);
    await h.reconciler.tick();
  }
}

async function gone(h: Harness, token: string, runnerId: string, exitCode = 137) {
  await report(h, token, runnerId, { type: "container_exited", exitCode });
  await report(h, token, runnerId, { type: "cleanup", containerRemoved: true });
  await h.reconciler.tick();
}

const goPublic = (h: Harness) => (h.github.repos[0]!.private = false);

describe("a repository that may no longer be served", () => {
  test("turned public: a full pool of idle runners is withdrawn within about a minute, and not replaced", async () => {
    const { h, token, up, ids, hostId } = await idle();
    goPublic(h);
    await elapse(h, token, 65_000, 2, ids);
    expect(h.github.runners.size).toBe(0);
    for (const id of ids) {
      expect(await state(h, id)).toMatchObject({ registrationRetired: true, retireReason: "repository_untrusted" });
      await gone(h, token, id);
      expect(await state(h, id)).toMatchObject({ state: "finished", outcome: "retired", containerRemoved: true });
    }
    await elapse(h, token, 5 * 60_000);
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
    expect(h.github.jitCalls).toHaveLength(2);

    // What was asked for is kept, and the operator is told what to do.
    expect(getCapacity(h.db, hostId, LINUX_ARM64)).toMatchObject({ enabled: true, target: 2, launchFailures: 0 });
    expect(pool(h)).toMatchObject({ status: "needs_action", occupied: 0 });
    expect(pool(h).sentence).toContain("no longer private");
    expect(pool(h).hold!.reason).toContain("Make the repository private again");

    const lost = listCapacityEvents(h.db, hostId).filter((e) => e.type === "access_lost");
    expect(lost.map((e) => e.detail)).toEqual([{ reason: "repo_not_private", withdrawing: 2, busy: 0 }]);
    expect(listSecurityEvents(h.db)).toMatchObject([{ kind: "repository_untrusted", hostId, detail: { error: "repo_not_private" } }]);
    expect((await record(h, up[0]!.id)).events.find((e: any) => e.type === "retire_requested").detail).toEqual({
      reason: "repository_untrusted",
    });

    const evidence = await (await h.operator("GET", evidencePath(h))).text();
    expect(evidence).toContain("access_lost");
    for (const secret of ["alice", "octo/private-repo", token, "fake-jit-config"]) expect(evidence).not.toContain(secret);
  });

  test("asks about the repository at most once a minute while the pool is full, whether or not GitHub answers", async () => {
    const { h, token, ids } = await idle();
    for (const failing of [false, true]) {
      if (failing) h.github.failing.add("getRepo");
      const before = h.github.repoCalls;
      await elapse(h, token, 10 * 60_000, 2, ids);
      expect(h.github.repoCalls - before).toBeGreaterThanOrEqual(9);
      expect(h.github.repoCalls - before).toBeLessThanOrEqual(10);
    }
  });

  test("a busy runner finishes its job, whose result is recorded, and is not replaced", async () => {
    const { h, token, up, ids, hostId } = await idle();
    const [busy, spare] = up;
    h.github.takeJob(busy!.name);
    await h.reconciler.tick();
    goPublic(h);
    await elapse(h, token, 65_000, 2, ids);
    expect((await state(h, spare!.id)).registrationRetired).toBe(true);
    expect(await state(h, busy!.id)).toMatchObject({ state: "busy", retireRequestedAt: null, stopRequestedAt: null });
    expect(h.github.retireCalls).toHaveLength(1);
    expect(pool(h).status).toBe("needs_action");
    expect(pool(h).sentence).toContain("1 runner may finish the job already running");
    await gone(h, token, spare!.id);

    await elapse(h, token, 10 * 60_000, 2, [busy!.id]);
    expect((await state(h, busy!.id)).state).toBe("busy");
    h.github.completeJob(busy!.name);
    await gone(h, token, busy!.id, 0);
    expect(await state(h, busy!.id)).toMatchObject({
      state: "finished",
      outcome: "finished_after_job",
      job: { known: true, conclusion: "success" },
    });
    await elapse(h, token, 2 * 60_000);
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
  });

  test("a job that arrives before the withdrawal is honoured", async () => {
    const { h, token, up, ids } = await idle(1);
    h.github.beforeRetire = () => h.github.takeJob(up[0]!.name);
    goPublic(h);
    await elapse(h, token, 65_000, 1, ids);
    expect(await state(h, ids[0]!)).toMatchObject({ state: "busy", retireRequestedAt: null });
    expect(h.github.runners.size).toBe(1);
    // Nor is it asked about again while the job runs.
    await elapse(h, token, 5 * 60_000, 1, ids);
    expect(h.github.retireCalls).toHaveLength(1);
  });

  test.each(["getRepo", "checkRunnerAccess"] as const)("withdraws nothing while GitHub does not answer (%s)", async (method) => {
    const { h, token, ids, hostId } = await idle();
    h.github.failing.add(method);
    await elapse(h, token, 15 * 60_000, 2, ids);
    expect(buildSnapshot(h.core, "a").github.accessOk).toBeNull();
    expect(h.github.retireCalls).toHaveLength(0);
    expect(h.github.runners.size).toBe(2);
    for (const id of ids) expect(await state(h, id)).toMatchObject({ state: "waiting", retireRequestedAt: null });
    expect(pool(h).status).toBe("idle");
    expect(eventTypes(h, hostId)).not.toContain("access_lost");
  });

  test.each([
    ["the App can no longer reach it", (h: Harness) => (h.github.repos = []), "repo_unavailable", "access to the repository again"],
    [
      "the App may no longer manage runners",
      (h: Harness) => (h.github.access = { ok: false, missing: [MISSING_ADMINISTRATION] }),
      "runner_access_missing",
      "permissions",
    ],
    [
      "the App may no longer read jobs",
      (h: Harness) => (h.github.access = { ok: false, missing: [MISSING_ACTIONS] }),
      "runner_access_missing",
      "permissions",
    ],
  ])("withdraws idle runners when %s", async (_name, change, code, words) => {
    const { h, token, ids, hostId } = await idle();
    change(h);
    await elapse(h, token, 65_000, 2, ids);
    expect(h.github.runners.size).toBe(0);
    expect(pool(h).status).toBe("needs_action");
    expect(pool(h).sentence).toContain(words);
    expect(listCapacityEvents(h.db, hostId).at(-1)).toMatchObject({ type: "access_lost", detail: { reason: code } });
  });

  test("once a check passes again the pool refills by itself", async () => {
    const { h, token, ids, hostId } = await idle();
    goPublic(h);
    await elapse(h, token, 65_000, 2, ids);
    for (const id of ids) await gone(h, token, id);
    h.github.repos[0]!.private = true;
    h.clock.advance(50_000);
    await h.reconciler.tick();
    expect(listHostRunners(h.db, hostId)).toHaveLength(2);
    h.clock.advance(5000);
    await h.reconciler.tick();
    expect(listHostRunners(h.db, hostId)).toHaveLength(4);
    expect(pool(h).status).toBe("starting");
    await bringUp(h, token, 2);
    expect(pool(h).status).toBe("idle");
    expect(count(eventTypes(h, hostId), "access_lost")).toBe(1);
    expect(count(eventTypes(h, hostId), "access_restored")).toBe(1);
  });

  test("withdraws each runner once, however many passes follow", async () => {
    const { h, token, ids, hostId } = await idle();
    goPublic(h);
    // The host never reports the containers gone.
    await elapse(h, token, 10 * 60_000, 2, ids);
    expect(h.github.retireCalls).toHaveLength(2);
    expect(h.github.deleteCalls).toHaveLength(0);
    expect(count(eventTypes(h, hostId), "access_lost")).toBe(1);
    expect(listSecurityEvents(h.db)).toHaveLength(1);
  });

  test("a withdrawal GitHub refuses leaves the container alone, says so, and is retried at intervals", async () => {
    const { h, token, up, ids } = await idle(1);
    goPublic(h);
    h.github.failing.add("retireIdleRunner");
    await elapse(h, token, 65_000, 1, ids);
    const before = h.github.retireCalls.length;
    await elapse(h, token, 60_000, 1, ids);
    expect(h.github.retireCalls.length - before).toBe(60_000 / WITHDRAW_RETRY_MS);
    expect(await state(h, ids[0]!)).toMatchObject({ state: "waiting", registrationRetired: null });
    h.clock.advance(20_000);
    expect(await pollMac(h, token, 1, ids)).toEqual({ command: "none" });
    expect(pool(h).sentence).toContain(`able to take a job until GitHub confirms it: ${up[0]!.name}`);

    h.github.failing.clear();
    await h.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
    expect(pool(h).sentence).not.toContain("able to take a job");
    expect(await pollMac(h, token, 1, ids)).toEqual({ command: "retire", runnerId: ids[0]! });
  });

  test("a Mac out of contact does not delay the withdrawal in GitHub", async () => {
    const { h, ids } = await idle();
    goPublic(h);
    h.clock.advance(65_000);
    await h.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
    for (const id of ids) expect(await state(h, id)).toMatchObject({ registrationRetired: true, containerRemoved: null });
    // Offline takes precedence, but what to do is still shown.
    expect(pool(h).status).toBe("offline");
    expect(pool(h).hold!.reason).toContain("Make the repository private again");
  });

  test("carries on after a restart, recording the loss once", async () => {
    const { h, token, ids, hostId } = await idle();
    goPublic(h);
    h.github.failing.add("retireIdleRunner");
    await elapse(h, token, 65_000, 2, ids);
    h.github.failing.clear();
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await restarted.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
    // The host reconciles with the new server process, as a worker does when asked.
    await reconcileMac(restarted, token, { maxRunners: 2, running: ids });
    await elapse(restarted, token, 65_000, 2, ids);
    expect(pool(restarted).status).toBe("needs_action");
    expect(count(eventTypes(h, hostId), "access_lost")).toBe(1);
  });

  test("what the operator asks for meanwhile keeps no runner", async () => {
    const { h, token, ids } = await idle(3);
    h.github.beforeRetire = () => {
      h.github.beforeRetire = null;
      setDesired(h.core, "alice", soleHost(h.db)!.id, LINUX_ARM64, { target: 2 });
    };
    goPublic(h);
    h.clock.advance(60_000);
    await pollMac(h, token, 3, ids);
    await h.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
  });

  test("withdraws a runner of a pool that was never started, too", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.goOnline(runner.name);
    await h.reconciler.tick();
    goPublic(h);
    await elapse(h, token, 65_000, 1, [runner.id]);
    expect(h.github.runners.size).toBe(0);
    expect((await state(h, runner.id)).retireReason).toBe("repository_untrusted");
  });

  test("Retry now asks GitHub again, and no answer is not a yes", async () => {
    const { h, token, ids } = await idle();
    goPublic(h);
    await elapse(h, token, 65_000, 2, ids);
    expect(h.core.access.refusal()).toBe("repo_not_private");
    h.github.unreachable = true;
    expect((await h.operator("POST", retryPath(h), {})).status).toBe(200);
    expect(h.core.access.refusal()).toBe("repo_not_private");
    expect(pool(h).status).toBe("needs_action");
    // Still something to retry; and still public, it is refused again.
    h.github.unreachable = false;
    expect((await h.operator("POST", retryPath(h), {})).status).toBe(200);
    expect(h.core.access.refusal()).toBe("repo_not_private");
    h.github.repos.forEach((repo) => (repo.private = true));
    expect((await h.operator("POST", retryPath(h), {})).status).toBe(200);
    expect(h.core.access.refusal()).toBeNull();
  });

  test("no answer that was under way overrides what a claim has just learned", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    h.clock.advance(61_000);
    const check = h.github.checkRunnerAccess.bind(h.github);
    h.github.checkRunnerAccess = async (name) => {
      h.core.access.record(1, { ok: false, missing: [MISSING_ACTIONS] });
      return check(name);
    };
    await h.core.access.refreshIfStale();
    expect(h.core.access.refusal()).toBe("runner_access_missing");
  });
});

describe("a runner under way when the repository is lost", () => {
  test("not yet claimed: it ends without a registration", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token, 2);
    // One waiting for its ticket to be delivered, one being verified on the host.
    const { runner } = await pollMac(h, token, 2);
    goPublic(h);
    h.clock.advance(60_000);
    await h.reconciler.tick();
    for (const ended of listHostRunners(h.db, hostId)) {
      expect(ended).toMatchObject({ state: "finished", retireReason: "repository_untrusted", registrationRetired: true, containerRemoved: true });
    }
    expect((await claim(h, token, runner)).status).toBe(410);
    expect(await pollMac(h, token, 2)).toEqual({ command: "none" });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(h.github.retireCalls).toHaveLength(0);
  });

  test("claimed before the next pass: refused on what is already known", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const { runner } = await pollMac(h, token);
    h.core.access.record(1, { ok: false, missing: [MISSING_ACTIONS] });
    const res = await claim(h, token, runner);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "runner_access_missing" });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(await state(h, runner.id)).toMatchObject({ state: "failed", registrationRetired: true, containerRemoved: true });
  });

  test("claimed, with GitHub still answering: it registers nothing", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const { runner } = await pollMac(h, token);
    const getRepo = h.github.getRepo.bind(h.github);
    h.github.getRepo = async (id) => {
      const answer = { ...(await getRepo(id))! };
      h.github.getRepo = getRepo;
      // Turned public just after GitHub answered the claim, and noticed by a pass before the claim goes on.
      goPublic(h);
      h.clock.advance(60_000);
      await h.reconciler.tick();
      return answer;
    };
    expect((await claim(h, token, runner)).ok).toBe(false);
    expect(h.github.jitCalls).toHaveLength(0);
    expect((await state(h, runner.id)).registrationRetired).toBe(true);
  });

  test("registration under way: it is removed again and never handed to the host", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const { runner } = await pollMac(h, token);
    const generate = h.github.generateJitConfig.bind(h.github);
    h.github.generateJitConfig = async (...args) => {
      const registration = await generate(...args);
      goPublic(h);
      h.clock.advance(60_000);
      await h.reconciler.tick();
      return registration;
    };
    const res = await claim(h, token, runner);
    expect(res.status).toBe(410);
    expect(await res.text()).not.toContain("fake-jit-config");
    expect(h.github.runners.size).toBe(0);
    expect(await state(h, runner.id)).toMatchObject({ state: "finished", registrationRetired: true, containerRemoved: true });
  });

  test("container started but not online yet: it is withdrawn", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token, 1, { online: false });
    goPublic(h);
    await elapse(h, token, 65_000, 1, [runner!.id]);
    expect(h.github.runners.size).toBe(0);
    await gone(h, token, runner!.id);
    expect((await state(h, runner!.id)).stateReason).toStartWith("retired_before_start");
  });
});

describe("a renamed repository", () => {
  test("is still the trusted one: idle runners are replaced under the new name, and a job goes on", async () => {
    const { h, token, up, hostId } = await idle();
    const [busy, spare] = up;
    h.github.takeJob(busy!.name);
    await h.reconciler.tick();
    h.github.renameRepo(1, "octo/renamed");
    // The old name now belongs to a repository that knows nothing of these runners.
    h.github.repos.push({ id: 3, fullName: "octo/private-repo", private: true });
    await elapse(h, token, 65_000, 2, [busy!.id, spare!.id]);
    expect(await state(h, spare!.id)).toMatchObject({ registrationRetired: true, retireReason: "repository_renamed" });
    expect(h.github.retireCalls).toEqual([{ repoFullName: "octo/renamed", runnerId: expect.any(Number) }]);
    expect(pool(h).status).toBe("busy");
    expect(eventTypes(h, hostId)).not.toContain("access_lost");
    await gone(h, token, spare!.id);

    await elapse(h, token, 5 * 60_000, 2, [busy!.id]);
    expect((await state(h, busy!.id)).state).toBe("busy");
    h.github.completeJob(busy!.name);
    await gone(h, token, busy!.id, 0);
    expect((await state(h, busy!.id)).job.conclusion).toBe("success");

    await bringUp(h, token, 2);
    expect(new Set(h.github.jitCalls.slice(2).map((c) => c.repoFullName))).toEqual(new Set(["octo/renamed"]));
    const evidence = await (await h.operator("GET", `/api/runners/${busy!.id}/evidence`)).text();
    expect(evidence).not.toContain("octo/");
  });
});
