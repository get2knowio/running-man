import { describe, expect, test } from "bun:test";
import { bringUp, createHarness, enable, pollMac, ready, report, SESSION, setCapacity, view, soleHost, type Harness } from "../../tests/support";
import { listCapacityEvents } from "../db/capacity";
import { getRunner, listHostRunners, updateRunner } from "../db/runners";
import { runCapacityStep } from "./capacity";

/** A pool of one idle runner, drained as far as the retire command. */
async function draining() {
  const context = await ready();
  const { h, token } = context;
  await enable(h, token);
  const [runner] = await bringUp(h, token);
  await setCapacity(h, { enabled: false });
  await h.reconciler.tick();
  return { ...context, runner: runner! };
}

async function removed(h: Harness, token: string, runnerId: string) {
  await report(h, token, runnerId, { type: "container_exited", exitCode: 137 });
  await report(h, token, runnerId, { type: "cleanup", containerRemoved: true });
}

/** The host's next poll, some time after the report. */
async function emptyPoll(h: Harness, token: string) {
  h.clock.advance(1000);
  await pollMac(h, token, 1);
  await h.reconciler.tick();
}

const capacity = async (h: Harness) => (await view(h)).capacity!;

describe("drain", () => {
  test("is confirmed only once GitHub and the host both say nothing is left", async () => {
    const { h, token, runner, hostId } = await draining();
    expect(await capacity(h)).toMatchObject({ status: "draining", drainedConfirmedAt: null });
    expect((await capacity(h)).waitingFor.join()).toContain(runner.name);

    await removed(h, token, runner.id);
    await h.reconciler.tick();
    // The host has not listed its containers since the runner ended.
    expect((await capacity(h)).status).toBe("draining");

    await emptyPoll(h, token);
    expect(await capacity(h)).toMatchObject({ status: "drained", waitingFor: [] });
    expect((await capacity(h)).drainedConfirmedAt).toBe(h.clock.time);
    expect((await view(h)).runners).toEqual([]);
    await h.reconciler.tick();
    expect(listCapacityEvents(h.db, hostId).filter((e) => e.type === "drained")).toHaveLength(1);
    expect(listHostRunners(h.db, hostId)).toHaveLength(1);
  });

  test("waits for a job to finish", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    h.github.takeJob(runner!.name);
    await h.reconciler.tick();
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    expect((await capacity(h)).waitingFor).toEqual([`the job running on ${runner!.name}`]);
    expect((await view(h)).runners[0]).toMatchObject({ state: "busy", display: "draining" });

    h.github.completeJob(runner!.name);
    await removed(h, token, runner!.id);
    await emptyPoll(h, token);
    expect((await capacity(h)).status).toBe("drained");
  });

  test("is never confirmed without GitHub", async () => {
    const { h, token, runner } = await draining();
    await removed(h, token, runner.id);
    h.github.failing.add("listRunners");
    await emptyPoll(h, token);
    expect((await capacity(h)).status).toBe("draining");
    h.github.failing.clear();
    await h.reconciler.tick();
    expect((await capacity(h)).status).toBe("drained");
  });

  test("is never confirmed while the host cannot list its containers", async () => {
    const { h, token, runner } = await draining();
    await removed(h, token, runner.id);
    h.clock.advance(1000);
    await h.json(h.worker("/poll", { workerVersion: "0.4.0", sessionId: SESSION, maxRunners: 1, inventoryOk: false, runners: [] }, token));
    await h.reconciler.tick();
    expect((await capacity(h)).status).toBe("draining");
    expect((await capacity(h)).waitingFor).toContain("the host to be able to list its containers");
  });

  test("shows offline, not drained, while the host is silent", async () => {
    const { h, runner, token } = await draining();
    h.clock.advance(61_000);
    await h.reconciler.tick();
    expect(await capacity(h)).toMatchObject({ status: "offline", drainedConfirmedAt: null });
    await removed(h, token, runner.id);
  });

  test("loses its confirmation when a container turns up again", async () => {
    const { h, token, runner } = await draining();
    await removed(h, token, runner.id);
    await emptyPoll(h, token);
    await pollMac(h, token, 1, [runner.id]);
    await h.reconciler.tick();
    expect(await capacity(h)).toMatchObject({ status: "draining", drainedConfirmedAt: null });
  });

  test("retries a registration it could not remove before confirming", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    h.github.failing.add("deleteRunner");
    await report(h, token, runner!.id, { type: "container_exited", exitCode: 1 });
    await report(h, token, runner!.id, { type: "cleanup", containerRemoved: true });
    await setCapacity(h, { enabled: false });
    await emptyPoll(h, token);
    expect((await capacity(h)).waitingFor).toContain("GitHub to remove a runner registration");
    h.github.failing.clear();
    await h.reconciler.tick();
    await emptyPoll(h, token);
    expect((await capacity(h)).status).toBe("drained");
    expect(h.github.runners.size).toBe(0);
  });

  test("asks again about a registration GitHub still lists although it was recorded as removed", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    // What a 404 looks like while the App has no access to the repository.
    const real = h.github.retireIdleRunner.bind(h.github);
    h.github.retireIdleRunner = async () => "retired";
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    h.github.retireIdleRunner = real;
    await removed(h, token, runner!.id);
    await emptyPoll(h, token);
    expect(h.github.runners.size).toBe(0);
    await emptyPoll(h, token);
    expect((await capacity(h)).status).toBe("drained");
  });

  test("takes nothing from a listing older than what it is asked about", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    await setCapacity(h, { enabled: false });
    const at = h.clock.now();
    h.clock.advance(1000);
    h.github.failing.add("deleteRunner");
    await removed(h, token, runner!.id);
    updateRunner(h.db, runner!.id, { registrationRetired: false }, h.clock.now());
    await runCapacityStep(h.core, soleHost(h.db)!.id, { at, runners: [] });
    expect(getRunner(h.db, runner!.id)!.registrationRetired).toBe(false);
    await runCapacityStep(h.core, soleHost(h.db)!.id, { at: h.clock.now(), runners: [] });
    expect(getRunner(h.db, runner!.id)!.registrationRetired).toBe(true);
  });

  test("survives a restart, and resume brings the capacity back", async () => {
    const { h, token, runner } = await draining();
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    expect(await pollMac(restarted, token, 1, [runner.id])).toEqual({ command: "retire", runnerId: runner.id });
    await removed(restarted, token, runner.id);
    await emptyPoll(restarted, token);
    expect((await capacity(restarted)).status).toBe("drained");

    expect((await setCapacity(restarted, { enabled: true })).status).toBe(200);
    await restarted.reconciler.tick();
    expect((await view(restarted)).runners).toHaveLength(1);
    expect((await capacity(restarted)).recentChanges.at(-1)!.type).toBe("resumed");
  });

  test("resume while a job is finishing fills only the free slots, and repeats write one event", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token, 2);
    const [first, second] = await bringUp(h, token, 2);
    h.github.takeJob(first!.name);
    await h.reconciler.tick();
    await setCapacity(h, { enabled: false });
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    expect(listCapacityEvents(h.db, hostId).filter((e) => e.type === "drain_requested")).toHaveLength(1);
    await removed(h, token, second!.id);
    await setCapacity(h, { enabled: true });
    await h.reconciler.tick();
    const runners = listHostRunners(h.db, hostId);
    expect(runners).toHaveLength(3);
    expect(runners.filter((r) => r.endedAt === null).map((r) => r.state).sort()).toEqual(["busy", "requested"]);
  });

  test("a 002 worker can never confirm one, and the dashboard says why", async () => {
    const { h, token } = await ready();
    const poll = () => h.json(h.worker("/poll", { workerVersion: "0.2.0" }, token));
    await poll();
    await setCapacity(h, { enabled: true });
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    h.clock.advance(1000);
    await poll();
    await h.reconciler.tick();
    expect((await capacity(h)).status).toBe("draining");
    expect((await capacity(h)).waitingFor.join()).toContain("worker to be updated");
  });

  test("is not held up by another repository's runner that has the id of one of ours", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    await report(h, token, runner!.id, { type: "container_exited", exitCode: 0 });
    await report(h, token, runner!.id, { type: "cleanup", containerRemoved: true });
    // It ran for a repository used before this one. GitHub's ids are per repository.
    h.db.run("UPDATE runners SET repo_id = 77, repo_full_name = 'octo/earlier-repo', registration_retired = 1");
    const { githubRunnerId } = listHostRunners(h.db, hostId)[0]!;
    h.github.addForeign("someone-elses", "octo/private-repo", githubRunnerId!);
    h.github.deleteCalls.length = 0;
    for (let i = 0; i < 3; i++) {
      h.clock.advance(1000);
      await pollMac(h, token);
      await h.reconciler.tick();
    }
    expect((await capacity(h)).status).toBe("drained");
    expect(h.github.deleteCalls).toEqual([]);
    expect(h.github.runners.has(githubRunnerId!)).toBe(true);
  });
});
