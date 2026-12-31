/**
 * What the run loop answers when an update of the worker asks how much this machine holds (issue #119). The
 * updater switches only on "none", so the answer must count everything a switch would lose: a runner that is
 * up, a runner that is being started and is in no list yet, and what a launch method holds that is no runner
 * at all (a test guest). The real loop, against the in-process server; the machine and the second launch
 * method are stand-ins; an `update` answer is put in the server's place by the test, as a server that is
 * mistaken about what the host holds would send it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { LINUX_ARM64, registerOfferingForTest } from "../shared/offerings";
import { nativeFacts } from "../shared/verification.fixtures";
import { launchGate } from "../src/core/reconcile";
import { listSlotRunners } from "../src/db/runners";
import { capacityPath, createHarness, selectRepo, soleHost, type Harness } from "../tests/support";
import { createWorkerClient } from "./client";
import { loadCredential } from "./credential";
import { cli, pairingToken, withCode } from "./harness";
import { readLimit } from "./limits";
import { runLoop } from "./loop";
import { EXIT, main } from "./main";
import type { MethodFactory } from "./method";
import { METHODS } from "./methods";
import { FakeMac, memoryJournal, until } from "./testing";
import { FakeMethod, TEST_METHOD } from "./testing-method";

const SECOND = `linux/arm64/${TEST_METHOD}`;
const APPLY = { command: "update", updateId: "upd_test0001", action: "apply", version: "9.9.9", sha256: "a".repeat(64) };

let unregister: () => void;
beforeAll(() => {
  unregister = registerOfferingForTest({ key: SECOND, os: "linux", arch: "arm64", method: TEST_METHOD, labels: ["linux", "ARM64", TEST_METHOD], platform: "linux/arm64" });
});
afterAll(() => unregister());

/** The loop as `run` starts it, with the update's question collected each time an `update` answer arrives. */
async function looping(wrap: (factory: MethodFactory, fake: FakeMethod) => MethodFactory = (factory) => factory) {
  const h: Harness = createHarness({ pollHoldMs: 20 });
  await selectRepo(h);
  const mac = new FakeMac();
  const fake = new FakeMethod((imageRef) => nativeFacts(imageRef));
  const c = cli(h, mac);
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
  const state = (await loadCredential(c.io.home, mac))!;
  /** Set: the next poll the server answers with nothing to do is answered with this instead. */
  const instead = { next: null as unknown };
  const fetch: typeof c.io.fetch = async (url, init) => {
    const response = await c.io.fetch!(url, init);
    if (!new URL(url).pathname.endsWith("/poll") || instead.next === null) return response;
    const answer = (await response.clone().json().catch(() => null)) as { command?: string } | null;
    if (answer?.command !== "none") return response;
    const sent = instead.next;
    instead.next = null;
    return Response.json(sent);
  };
  /** What the loop said it holds, each time it was asked, and the instruction it was asked for. */
  const asked: Array<{ command: unknown; held: number | null }> = [];
  const stop = new AbortController();
  const loop = runLoop({
    client: createWorkerClient({ url: state.url, token: state.token!, allowInsecureLoopback: true, fetch }),
    hostId: state.hostId,
    sessionId: randomBytes(16).toString("base64url"),
    journal: memoryJournal(),
    runner: mac,
    env: {},
    processArch: "arm64",
    log: () => {},
    signal: stop.signal,
    delayMs: 5,
    clocks: mac.clocks,
    wakeEveryMs: 5,
    limit: () => readLimit(c.io.home),
    methods: [...METHODS, wrap(fake.factory, fake)],
    onUpdate: async (command, held) => void asked.push({ command, held: await held() }),
  });
  await until(() => soleHost(h.db)!.offeringsReportedAt !== null && launchGate(h.core, soleHost(h.db)!, LINUX_ARM64) === null && launchGate(h.core, soleHost(h.db)!, SECOND) === null);
  /** The update's question, asked once more by an `update` answer, and what the loop said. */
  const heldNow = async () => {
    const before = asked.length;
    instead.next = APPLY;
    h.core.bus.publish();
    await until(() => asked.length > before);
    return asked.at(-1)!.held;
  };
  const start = async (offering: string) => {
    expect((await h.operator("PUT", capacityPath(h, soleHost(h.db)!.id, offering), { enabled: true, target: 1 })).status).toBe(200);
    await h.reconciler.tick();
  };
  return { h, mac, fake, asked, heldNow, start, finish: async () => (stop.abort(), loop) };
}

describe("what an update of the worker is told this machine holds", () => {
  test("the instruction is handed on as it came, and a machine with nothing says none", async () => {
    const w = await looping();
    expect(await w.heldNow()).toBe(0);
    expect(w.asked.at(-1)!.command).toEqual(APPLY);
    await w.finish();
  });

  test("a runner that is up is counted, and is none again when it has ended", async () => {
    const w = await looping();
    await w.start(SECOND);
    await until(() => w.fake.starts.length === 1);
    expect(await w.heldNow()).toBe(1);
    w.fake.exit(w.fake.starts[0]!.runnerId);
    await until(async () => (await w.heldNow()) === 0);
    await w.finish();
  });

  test("a runner that is being started and is in no list yet is counted: the switch would lose it", async () => {
    // The launch stops at its own measurement: nothing of it exists on the machine, and nothing is listed.
    const gate = Promise.withResolvers<void>();
    const w = await looping((factory) => (context) => {
      const method = factory(context);
      return {
        ...method,
        measure: async (input) => {
          if (input.purpose === "launch") await gate.promise;
          return method.measure(input);
        },
      };
    });
    await w.start(SECOND);
    await until(() => listSlotRunners(w.h.db, soleHost(w.h.db)!.id, SECOND).some((runner) => runner.state === "verifying" || runner.state === "requested"));
    await until(async () => (await w.heldNow()) === 1);
    expect(w.fake.instances.size).toBe(0);
    expect(w.fake.starts).toEqual([]);
    gate.resolve();
    await until(() => w.fake.starts.length === 1);
    expect(await w.heldNow()).toBe(1);
    await w.finish();
  });

  test("what a launch method holds that is no runner (a test guest) is counted like one; and when it cannot tell, the answer is not none", async () => {
    const others = { now: 1 as number | null };
    const w = await looping((factory) => (context) => ({ ...factory(context), others: async () => others.now }));
    expect(await w.heldNow()).toBe(1);
    others.now = null;
    expect(await w.heldNow()).toBeNull();
    others.now = 0;
    expect(await w.heldNow()).toBe(0);
    // Beside a runner, both count.
    await w.start(SECOND);
    await until(() => w.fake.starts.length === 1);
    others.now = 1;
    expect(await w.heldNow()).toBe(2);
    await w.finish();
  });
});
