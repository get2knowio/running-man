import { describe, expect, test } from "bun:test";
import { bringUp, claim, enable, launch, pairHost, ready, record, report, startAndDeliver, view, type Harness, revokePath, LINUX_ARM64 } from "../../tests/support";
import { getCapacity } from "../db/capacity";
import { listSecurityEvents } from "../db/events";
import { listHostRunners } from "../db/runners";
import { REVOKE_RETRY_MS } from "./revoke";

const revoke = (h: Harness, body: object = { confirm: true }, user?: string) => h.operator("POST", revokePath(h), body, user);
const state = async (h: Harness, id: string) => (await record(h, id)).runner;

async function idlePool() {
  const context = await ready();
  await enable(context.h, context.token, 2);
  const up = await bringUp(context.h, context.token, 2);
  return { ...context, up };
}

describe("revoke", () => {
  test("ends the credential, the pool and the idle registrations at once, and claims nothing about containers", async () => {
    const { h, token, hostId, up } = await idlePool();
    const other = h.github.addForeign("rm-build-mac-zzzzzz");
    const res = await revoke(h);
    expect(res.status).toBe(200);
    expect((await h.worker("/poll", {}, token)).status).toBe(401);
    expect(getCapacity(h.db, hostId, LINUX_ARM64).enabled).toBe(false);
    expect([...h.github.runners.keys()]).toEqual([other]);
    for (const runner of up) {
      expect(await state(h, runner.id)).toMatchObject({ state: "failed", registrationRetired: true, containerRemoved: null });
      expect((await state(h, runner.id)).stateReason).toStartWith("host_revoked");
    }
    expect(listSecurityEvents(h.db, -1).at(-1)!.kind).toBe("worker_revoked_token");
    const snapshot = await view(h);
    expect(snapshot.host).toBeNull();
    expect(snapshot.lastRevocation).toMatchObject({ withdrawn: 2, outstanding: [] });
    expect(snapshot.lastRevocation!.hostSteps.join(" ")).toContain("cleanup");
    // Revoked is gone: there is no such host to revoke again.
    const again = await h.operator("POST", revokePath(h, hostId), { confirm: true });
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error: "host_not_found" });
  });

  test("asks for confirmation, and for another one while a job runs", async () => {
    const { h, up } = await idlePool();
    h.github.takeJob(up[0]!.name);
    await h.reconciler.tick();
    expect((await h.json(revoke(h, {}))).error).toBe("confirm_required");
    const refused = await revoke(h);
    expect(refused.status).toBe(409);
    expect(await h.json(refused)).toMatchObject({ error: "confirm_busy_required" });
    expect((await view(h)).host).not.toBeNull();
    expect((await revoke(h, { confirm: true, confirmBusy: true })).status).toBe(200);
    expect(await state(h, up[0]!.id)).toMatchObject({ state: "failed", interruption: { cause: "revoked", interrupted: true } });
    // GitHub will not let a busy registration go: it stays listed, and is asked about again.
    expect((await view(h)).lastRevocation!.outstanding).toMatchObject([{ runnerName: up[0]!.name }]);
    h.github.completeJob(up[0]!.name);
    h.clock.advance(REVOKE_RETRY_MS);
    await h.reconciler.tick();
    expect((await view(h)).lastRevocation!.outstanding).toEqual([]);
  });

  test("does not call a job interrupted that GitHub says succeeded, and records an interruption once", async () => {
    const { h, up } = await idlePool();
    for (const runner of up) h.github.takeJob(runner.name);
    await h.reconciler.tick();
    h.github.completeJob(up[0]!.name);
    expect((await revoke(h, { confirm: true, confirmBusy: true })).status).toBe(200);
    expect((await state(h, up[0]!.id)).interruption).toBeNull();
    expect((await state(h, up[1]!.id)).interruption).toMatchObject({ interrupted: true, cause: "revoked", run: { known: true } });
    const interruptions = async (id: string) => (await record(h, id)).events.filter((e: any) => e.type === "job_interrupted").length;
    expect([await interruptions(up[0]!.id), await interruptions(up[1]!.id)]).toEqual([0, 1]);
  });

  test("is accepted while the host is offline and GitHub unreachable, and finishes later", async () => {
    const { h } = await idlePool();
    h.clock.advance(5 * 60_000);
    h.github.unreachable = true;
    expect((await revoke(h)).status).toBe(200);
    expect((await view(h)).lastRevocation!.outstanding).toHaveLength(2);
    h.github.unreachable = false;
    h.clock.advance(REVOKE_RETRY_MS);
    await h.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
  });

  test("cancels a launch nobody has claimed without asking GitHub for anything", async () => {
    const { h, token, hostId } = await ready();
    const runner = await startAndDeliver(h, token);
    expect((await revoke(h)).status).toBe(200);
    expect((await claim(h, token, runner)).status).toBe(401);
    expect(h.github.jitCalls).toHaveLength(0);
    expect(listHostRunners(h.db, hostId)[0]).toMatchObject({ containerRemoved: true, registrationRetired: true });
    expect(listSecurityEvents(h.db, -1).some((e) => e.kind === "claim_unpaired")).toBe(true);
  });

  test("during the registration request: nothing usable is returned and the registration is withdrawn", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    h.github.duringJit = async () => {
      h.github.duringJit = null;
      expect((await revoke(h)).status).toBe(200);
    };
    const res = await claim(h, token, runner);
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("fake-jit-config");
    expect(h.github.runners.size).toBe(0);
    expect(listSecurityEvents(h.db, -1).some((e) => e.kind === "claim_after_revoke")).toBe(true);
  });

  test("a new pairing starts not started with capacity one", async () => {
    const { h, token } = await ready();
    await launch(h, token);
    await revoke(h);
    const again = await pairHost(h);
    expect(getCapacity(h.db, again.hostId, LINUX_ARM64)).toMatchObject({ enabled: false, target: 1 });
    await report(h, again.token, "rnr_unknown", { type: "cleanup", containerRemoved: true });
  });
});
