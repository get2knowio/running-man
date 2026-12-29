/**
 * The run loop with two launch methods (issue #59): the worker's own, which starts containers, and a
 * stand-in passed in by the test (worker/testing-method.ts). The real loop, against an in-process server
 * and the fake GitHub; the machine is a fake. Nothing here is a real virtual machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LINUX_ARM64, registerOfferingForTest } from "../shared/offerings";
import { nativeFacts } from "../shared/verification.fixtures";
import { getCapacity } from "../src/db/capacity";
import { listSlotRunners } from "../src/db/runners";
import type { Snapshot } from "../shared/snapshot";
import { capacityPath, createHarness, selectRepo, soleHost, type Harness } from "../tests/support";
import { VERSION } from "../shared/version";
import { launchGate } from "../src/core/reconcile";
import { cli, pairingToken, withCode } from "./harness";
import { EXIT, main } from "./main";
import { ENGINE_EVERY_MS } from "./loop";
import { METHODS } from "./methods";
import { FakeMac, until } from "./testing";
import { FakeMethod, TEST_METHOD } from "./testing-method";

const SECOND = `linux/arm64/${TEST_METHOD}`;

let unregister: () => void;
beforeAll(() => {
  unregister = registerOfferingForTest({ key: SECOND, os: "linux", arch: "arm64", method: TEST_METHOD, labels: ["linux", "ARM64", TEST_METHOD], platform: "linux/arm64" });
});
afterAll(() => unregister());

const setCapacity = (h: Harness, offering: string, body: { enabled?: boolean; target?: number }) => h.operator("PUT", capacityPath(h, soleHost(h.db)!.id, offering), body);

/** A Mac paired and running the loop with both methods, the machine's limit set, and both offerings checked. */
async function running(limit = 2, prepare: (fake: FakeMethod, mac: FakeMac) => void = () => {}, options: { settle?: boolean } = {}) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const mac = new FakeMac();
  const fake = new FakeMethod((imageRef) => nativeFacts(imageRef));
  prepare(fake, mac);
  const c = cli(h, mac);
  c.io.methods = [...METHODS, fake.factory];
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  expect(await main(["limit", String(limit)], c.io)).toBe(EXIT.ok);
  const polls: Array<Record<string, any>> = [];
  const checks: Array<Record<string, any>> = [];
  const events: Array<{ runnerId: string; body: Record<string, any> }> = [];
  const forward = c.io.fetch!;
  c.io.fetch = (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
    if (path.endsWith("/checks")) checks.push(JSON.parse(String(init.body)));
    if (path.endsWith("/events")) events.push({ runnerId: path.split("/").at(-2)!, body: JSON.parse(String(init.body)) });
    return forward(url, init);
  };
  const done = main(["run"], c.io);
  const hostId = () => soleHost(h.db)!.id;
  const gatesOpen = () => launchGate(h.core, soleHost(h.db)!, LINUX_ARM64) === null && (fake.offered !== true || launchGate(h.core, soleHost(h.db)!, SECOND) === null);
  if (options.settle !== false) await until(() => soleHost(h.db)!.offeringsReportedAt !== null && gatesOpen());
  const view = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts[0]!;
  const tick = () => h.reconciler.tick();
  /** Every runner the server has started is put online, as GitHub would show it. */
  const online = () => {
    for (const runner of listSlotRunners(h.db, hostId())) if (runner.state === "starting") h.github.goOnline(runner.name);
  };
  return { h, c, mac, fake, polls, checks, events, hostId, view, tick, online, finish: async () => (c.stop.abort(), done) };
}

describe("issue #59 on the worker: two launch methods in one run loop", () => {
  test("says both offerings, is checked for each, starts a runner of each by its own method, and hands the launch secret to the method as a value", async () => {
    const w = await running(2);
    const { h, mac, fake } = w;
    // Both are reported in every poll, the worker's own method first; each was checked under its own name.
    expect(w.polls.at(-1)!.offerings.map((o: any) => `${o.os}/${o.arch}/${o.method}`)).toEqual([LINUX_ARM64, SECOND]);
    expect(new Set(w.checks.map((check) => check.offering))).toEqual(new Set([LINUX_ARM64, SECOND]));
    expect(fake.measured.some((entry) => entry.offering === SECOND)).toBe(true);
    expect(w.c.output()).toContain(`This Mac offers: ${LINUX_ARM64}, ${SECOND}.`);

    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1 && fake.instances.size === 1));
    w.online();
    await w.tick();

    // One container, by the engine; one instance, by the stand-in: each for the runner of its own offering.
    const runners = listSlotRunners(h.db, w.hostId());
    const docker = runners.find((runner) => runner.offering === LINUX_ARM64)!;
    const second = runners.find((runner) => runner.offering === SECOND)!;
    expect(mac.runnerRuns).toHaveLength(1);
    expect(mac.runnerRuns[0]!.argv).toContain(docker.name);
    expect(fake.starts).toMatchObject([{ runnerId: second.id, name: second.name, offering: SECOND }]);
    expect(h.github.jitCalls.map((call) => call.labels).sort()).toEqual(
      [
        ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"],
        ["self-hosted", "linux", "ARM64", TEST_METHOD, "running-man-mac"],
      ].sort()
    );
    // The launch secret reached the method in memory, and no command line or log line.
    const secret = fake.starts[0]!.jitConfig;
    expect(secret.length).toBeGreaterThan(10);
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain(secret);
    expect(w.c.output()).not.toContain(secret);
    // Both are in what the worker says it has, and the server sees a host that agrees with its records.
    expect(new Set(w.polls.at(-1)!.runners.map((entry: any) => entry.runnerId))).toEqual(new Set([docker.id, second.id]));
    await until(async () => (await w.view()).counts.host?.containers === 2);
    expect((await w.view()).offerings.map((o) => [o.offering, o.capacity!.actual.idle])).toEqual([[LINUX_ARM64, 1], [SECOND, 1]]);

    // Draining one offering removes its runner by its own method and leaves the other's container running.
    expect((await setCapacity(h, SECOND, { enabled: false })).status).toBe(200);
    await until(async () => (await w.tick(), fake.instances.size === 0));
    expect(fake.removed).toEqual([second.id]);
    expect(mac.containers.size).toBe(1);
    // "Drained" is confirmed by a report the host made after the last runner ended: the server's clock moves on.
    await until(async () => (h.clock.advance(1000), await w.tick(), getCapacity(h.db, w.hostId(), SECOND).drainedConfirmedAt !== null));
    expect(getCapacity(h.db, w.hostId(), LINUX_ARM64)).toMatchObject({ enabled: true, drainRequestedAt: null });
    expect(mac.containers.size).toBe(1);
    await w.finish();
  });

  test("the machine's one limit counts runners of both methods: at the limit, a start of either is declined before any claim", async () => {
    // Something of the stand-in method is already here that the server has no record of: it holds a place all the same.
    const w = await running(2, (fake) => fake.place("rnr_someoneelses0001"));
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 2 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    // One container fits beside it; the second is declined, and GitHub was asked for one registration only.
    expect(mac.containers.size).toBe(1);
    expect(w.events.filter((event) => event.body.type === "declined").every((event) => event.body.reason === "local_limit")).toBe(true);
    expect(h.github.jitCalls).toHaveLength(1);
    expect(w.c.output()).toContain("Declined: this Mac allows at most 2 runner(s) at once.");
    expect(fake.instances.size).toBe(1);
    await w.finish();
  });

  test("a method that cannot start its runner reports why with the launch secret taken out, and the other method goes on", async () => {
    const w = await running(2, (fake) => (fake.failToStart = "the guest did not come up"));
    const { h, mac, fake } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1 && w.events.some((event) => event.body.type === "start_failed")));
    const failed = w.events.find((event) => event.body.type === "start_failed")!;
    const secret = fake.starts[0]!.jitConfig;
    expect(failed.body.reason).toBe("the guest did not come up ([redacted])");
    expect(w.c.output()).not.toContain(secret);
    expect(JSON.stringify(w.events)).not.toContain(secret);
    await until(async () => (await w.tick(), getCapacity(h.db, w.hostId(), SECOND).launchFailures >= 1));
    expect(getCapacity(h.db, w.hostId(), LINUX_ARM64)).toMatchObject({ launchFailures: 0, holdKind: null });
    expect(mac.containers.size).toBe(1);
    await w.finish();
  });

  test("a method with no place for another runner declines before the claim, and GitHub is not asked for that runner", async () => {
    const w = await running(2, (fake) => (fake.refusePlace = "no memory is free for another guest"));
    const { h, fake } = w;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    expect(w.events.find((event) => event.body.type === "declined")!.body).toMatchObject({ reason: "local_limit", detail: "no memory is free for another guest" });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(fake.starts).toHaveLength(0);
    await w.finish();
  });

  test("a method that needs time makes its runner ready before the claim: no launch secret exists while it boots, and one that never comes up costs no registration", async () => {
    const gate = Promise.withResolvers<string | null>();
    const w = await running(2, (fake) => (fake.readying = () => gate.promise));
    const { h, fake } = w;
    // Swept before anything was listed, when the worker started; a check and a launch are told apart.
    expect(fake.order[0]).toBe("sweep:start");
    expect(fake.measured.every((entry) => entry.purpose === "check")).toBe(true);
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), fake.order.some((entry) => entry.startsWith("ready:"))));
    // It is being made ready: something exists on the machine, and GitHub has been asked for nothing.
    const [runner] = listSlotRunners(h.db, w.hostId(), SECOND);
    expect(fake.instances.has(runner!.id)).toBe(true);
    expect(h.github.jitCalls).toHaveLength(0);
    expect(fake.starts).toHaveLength(0);
    expect(fake.measured.at(-1)).toMatchObject({ offering: SECOND, purpose: "launch" });
    // Ready: only now is the launch secret claimed, and handed over.
    gate.resolve(null);
    await until(() => fake.starts.length === 1);
    expect(h.github.jitCalls).toHaveLength(1);
    expect(fake.order.filter((entry) => !entry.startsWith("sweep:"))).toEqual([`ready:${runner!.id}`, `run:${runner!.id}`]);
    await w.finish();

    // One that cannot be made ready is declined before any claim, and what was made for it is taken away.
    const never = await running(2, (method) => (method.readying = async () => "the guest did not answer"));
    expect((await setCapacity(never.h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await never.tick(), never.events.some((event) => event.body.type === "declined")));
    expect(never.events.find((event) => event.body.type === "declined")!.body).toMatchObject({ reason: "local_limit", detail: "could not be made ready: the guest did not answer" });
    expect(never.h.github.jitCalls).toHaveLength(0);
    expect(never.fake.starts).toHaveLength(0);
    expect(never.fake.instances.size).toBe(0);
    expect(never.fake.removed).toHaveLength(1);
    await never.finish();
  });

  test("a method that cannot list what it has makes the whole inventory unconfirmed: nothing is said to be gone that was not looked for", async () => {
    const w = await running(2);
    const { fake } = w;
    await until(() => w.polls.at(-1)!.inventoryOk === true);
    fake.listable = false;
    const seen = w.polls.length;
    await until(() => w.polls.length > seen + 1);
    expect(w.polls.at(-1)!.inventoryOk).toBe(false);
    fake.listable = true;
    await w.finish();
  });

  test("an idle runner of the second method is retired by that method; one with a job in it is not", async () => {
    const w = await running(2);
    const { h, fake } = w;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), fake.instances.size === 1));
    w.online();
    await w.tick();
    const [runner] = listSlotRunners(h.db, w.hostId(), SECOND);
    // A job is executing in it, as the method itself says: a drain does not take it.
    fake.jobRunning.add(runner!.id);
    h.github.takeJob(runner!.name);
    expect((await setCapacity(h, SECOND, { enabled: false })).status).toBe(200);
    for (let round = 0; round < 3; round++) await w.tick();
    expect(fake.instances.size).toBe(1);
    expect(fake.removed).toEqual([]);
    // The job ends, the runner with it.
    h.github.completeJob(runner!.name);
    fake.jobRunning.delete(runner!.id);
    fake.exit(runner!.id, 0);
    await until(async () => (h.clock.advance(1000), await w.tick(), getCapacity(h.db, w.hostId(), SECOND).drainedConfirmedAt !== null));
    await w.finish();
  });

  test("a runner of the second method that an earlier worker process started is recognised, kept and waited for by that method", async () => {
    // An earlier process pairs, says what the machine offers and is checked; then it is gone.
    const first = await running(2);
    const { h, fake, mac, c } = first;
    const session = soleHost(h.db)!.reconcileSession!;
    await first.finish();
    // What it had started before it went: a runner of the second offering, claimed and up — by the same calls a worker makes.
    const token = [...mac.keychain.values()][0]!;
    expect((await setCapacity(h, SECOND, { enabled: true, target: 1 })).status).toBe(200);
    await first.tick();
    const command = await h.json(h.worker("/poll", { workerVersion: VERSION, sessionId: session, maxRunners: 2, inventoryOk: true, runners: [], offerings: first.polls.at(-1)!.offerings }, token));
    expect(command).toMatchObject({ command: "start", runner: { offering: SECOND } });
    const facts = nativeFacts(command.runner.imageRef);
    facts.image.id = fake.imageId;
    expect((await h.worker(`/runners/${command.runner.id}/claim`, { sessionId: session, launchId: command.runner.launchId, verification: facts }, token)).status).toBe(200);
    const instanceId = fake.place(command.runner.id, first.hostId());
    expect((await h.worker(`/runners/${command.runner.id}/events`, { type: "container_started", containerId: instanceId }, token)).status).toBe(204);
    h.github.goOnline(command.runner.name);

    // The next process finds it, is told to keep it, and waits for it with the method that lists it.
    const again = new AbortController();
    const out: string[] = [];
    const events: Array<Record<string, any>> = [];
    const forward = c.io.fetch!;
    const io = {
      ...c.io,
      signal: again.signal,
      out: (line: string) => out.push(line),
      fetch: ((url, init) => {
        if (new URL(url).pathname.endsWith(`/runners/${command.runner.id}/events`)) events.push(JSON.parse(String(init.body)));
        return forward(url, init);
      }) as typeof forward,
    };
    const done = main(["run"], io);
    await until(() => out.includes(`${command.runner.id}: Keeping the container that is already running.`));
    await until(() => events.some((event) => event.type === "adopted" && event.containerId === instanceId));
    expect(fake.removed).toEqual([]);
    expect(mac.dockerCalls.filter((argv) => argv[0] === "docker" && argv[1] === "wait")).toEqual([]);
    // It ends by itself: the method's own wait says so, and the worker reports it.
    fake.exit(command.runner.id, 0);
    await until(() => events.some((event) => event.type === "container_exited" && event.exitCode === 0));
    again.abort();
    await done;
  });

  test("nothing is said of what the machine offers until every method has measured once; a method that cannot measure now leaves its last answer standing", async () => {
    const w = await running(2);
    const { fake } = w;
    // It cannot be measured for a while: the set that was said stands, and nothing is withdrawn.
    fake.offered = null;
    const seen = w.polls.length;
    await until(() => w.polls.length > seen + 2);
    expect(w.polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container", TEST_METHOD]);
    expect((await w.view()).offerings.map((o) => o.withdrawnAt)).toEqual([null, null]);
    await w.finish();

    // A worker whose second method has never answered says nothing at all, rather than a set without it...
    const silent = await running(2, (method) => (method.offered = null), { settle: false });
    await until(() => silent.polls.length >= 3);
    expect(silent.polls.every((poll) => poll.offerings === undefined)).toBe(true);
    expect(soleHost(silent.h.db)!.offeringsReportedAt).toBeNull();
    // ...and says the whole set once it has.
    silent.fake.offered = true;
    // What a machine offers is measured with its engine, every thirty seconds of the machine's own time.
    silent.mac.elapse(ENGINE_EVERY_MS + 1);
    await until(() => silent.polls.at(-1)!.offerings !== undefined);
    expect(silent.polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container", TEST_METHOD]);
    await silent.finish();
  });

  test("a worker that has only its own method is unchanged: it reports one offering, ignores a check and declines a start for another, and never claims for it", async () => {
    const h: Harness = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const mac = new FakeMac();
    const c = cli(h, mac);
    expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
    const polls: Array<Record<string, any>> = [];
    const paths: string[] = [];
    const events: Array<Record<string, any>> = [];
    /** Commands a server would send for an offering this worker never reported, each given once in place of an answer. */
    const injected: Array<Record<string, unknown>> = [];
    const forward = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path.endsWith("/events")) events.push(JSON.parse(String(init.body)));
      if (!path.endsWith("/poll")) return forward(url, init);
      polls.push(JSON.parse(String(init.body)));
      const answer = await forward(url, init);
      const command = injected.shift();
      return command && answer.status === 200 ? new Response(JSON.stringify(command), { status: 200, headers: { "content-type": "application/json" } }) : answer;
    };
    const done = main(["run"], c.io);
    await until(() => soleHost(h.db)!.offeringsReportedAt !== null && launchGate(h.core, soleHost(h.db)!) === null);
    expect(polls.at(-1)!.offerings.map((o: any) => o.method)).toEqual(["docker-container"]);

    const runner = { id: "rnr_notforthisworker", name: "rm-mac-abc123", launchId: "ticket-0123456789abcdef", launchExpiresAt: Date.now() + 120_000, imageRef: "ghcr.io/actions/actions-runner:latest", labels: [], offering: SECOND };
    injected.push({ command: "check", imageRef: runner.imageRef, offering: SECOND }, { command: "start", runner });
    await until(() => c.output().includes(`rm-mac-abc123: Declined: this worker cannot run ${SECOND}.`));
    expect(c.output()).toContain(`Ignoring a check for ${SECOND}, which this worker cannot run.`);
    await until(() => events.some((event) => event.type === "start_failed"));
    expect(events.find((event) => event.type === "start_failed")).toEqual({ type: "start_failed", reason: "this worker does not run that offering" });
    expect(paths.some((path) => path.endsWith("/claim"))).toBe(false);
    expect(mac.runnerRuns).toHaveLength(0);
    c.stop.abort();
    await done;
  });
});
