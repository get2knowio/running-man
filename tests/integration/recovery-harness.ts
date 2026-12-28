/**
 * A server with a fake GitHub and a manual clock, and the worker CLI with a fake
 * Mac, over loopback HTTP. The link between them can be cut, the host put to
 * sleep and either process replaced. None of this is live evidence.
 */
import { afterEach, expect } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { launchGate } from "../../src/core/reconcile";
import { listAllRunners } from "../../src/db/runners";
import { main, EXIT, type Io } from "../../worker/main";
import { FakeMac, until } from "../../worker/testing";
import { createHarness, setCapacity, view, type Harness, soleHost } from "../support";

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export const FOREIGN_NAME = "rm-build-mac-zzzzzz";

export async function deployment(options: { target?: number; lookAlikes?: boolean } = {}) {
  const target = options.target ?? 2;
  let h: Harness;
  /** The network between the host and the server, or the server itself. */
  const link = { down: false };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    fetch: (request) => (link.down ? new Response("unreachable", { status: 503 }) : h.app.fetch(request)),
  });
  cleanups.push(() => server.stop(true));
  const env = { WORKER_URL: `http://127.0.0.1:${server.port}` };
  h = createHarness({ env, pollHoldMs: 20 });

  const mac = new FakeMac();
  const home = mkdtempSync(join(tmpdir(), "rm-recovery-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const out: string[] = [];
  const io = (signal: AbortSignal): Io => ({
    runner: mac,
    env: {},
    processArch: "arm64",
    home,
    out: (line) => out.push(line),
    err: (line) => out.push(line),
    signal,
    delayMs: 5,
    clocks: mac.clocks,
    wakeEveryMs: 5,
  });

  expect((await h.operator("PUT", "/api/github/repo", { repoId: 1 })).status).toBe(200);
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  // The dashboard's command holds no token (009): the worker reads it at its prompt, here from the offer.
  const argv = offer.command.split(" ").slice(1);
  expect(await main(argv, { ...io(new AbortController().signal), readCode: async () => offer.token })).toBe(EXIT.ok);
  expect(await main(["limit", String(target)], io(new AbortController().signal))).toBe(EXIT.ok);

  // What is not Running Man's, and has to be there, unharmed, at the end.
  const lookAlikes = options.lookAlikes !== false;
  if (lookAlikes) {
    h.github.addForeign(FOREIGN_NAME, "octo/private-repo", 9000);
    mac.place({ name: FOREIGN_NAME, runnerId: "" });
  }

  let worker: { stop: (exit?: number) => Promise<void> } | null = null;
  const startWorker = () => {
    const controller = new AbortController();
    const done = main(["run"], io(controller.signal));
    worker = {
      stop: async (exit = EXIT.ok) => {
        controller.abort();
        worker = null;
        expect(await done).toBe(exit);
      },
    };
  };
  const stopWorker = async (exit?: number) => worker?.stop(exit);

  /** A new server process over the same database and the same GitHub. */
  const restartServer = () => {
    h = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false, env, pollHoldMs: 20 });
  };

  const gate = () => {
    const host = soleHost(h.db);
    return host ? launchGate(h.core, host) : "reconciling";
  };
  /** Ticks without time passing, until `condition` holds. */
  const settle = (condition: () => boolean | Promise<boolean>, ms = 50) =>
    until(async () => {
      h.clock.advance(ms);
      await h.reconciler.tick();
      return condition();
    }, 4000);
  const ready = () => settle(() => gate() === null);

  const containers = () => [...mac.containers.values()].filter((c) => c.runnerId !== "");
  const runnerNames = () => containers().map((c) => c.name).sort();
  const registrations = () => [...h.github.runners.values()].filter((r) => r.name !== FOREIGN_NAME);
  const records = () => listAllRunners(h.db);
  const active = async () => (await view(h)).runners;

  /** Every started container comes online in GitHub, as the listener in it would. */
  const online = () => {
    for (const container of containers()) {
      const registration = registrations().find((r) => r.name === container.name);
      if (registration && registration.status !== "online") h.github.goOnline(container.name);
    }
  };

  /** A pool of `target` idle runners. */
  async function fill() {
    startWorker();
    await ready();
    expect((await setCapacity(h, { enabled: true, target })).status).toBe(200);
    await idle(target);
  }
  const idle = (count: number) =>
    settle(async () => {
      if (containers().length === count) online();
      const runners = await active();
      return containers().length === count && runners.length === count && runners.every((r) => r.state === "waiting");
    });

  /** The host cannot be reached while `ms` passes on the server, ticking as it goes. */
  async function away(ms: number, options: { asleep?: boolean } = {}) {
    link.down = true;
    // Whatever was on its way has arrived.
    await Bun.sleep(30);
    for (let passed = 0; passed < ms; passed += 30_000) {
      h.clock.advance(Math.min(30_000, ms - passed));
      await h.reconciler.tick();
    }
    if (options.asleep) mac.sleep(ms);
    else mac.elapse(ms);
  }
  const back = () => {
    link.down = false;
  };

  /** Records, GitHub and the host say the same, and the look-alikes are where they were. */
  async function agree(count: number) {
    await settle(async () => {
      const snapshot = await view(h);
      return (
        snapshot.runners.length === count &&
        containers().length === count &&
        registrations().length === count &&
        snapshot.counts?.agree === true
      );
    });
    if (!lookAlikes) return;
    expect(h.github.runners.has(9000)).toBe(true);
    expect(mac.containers.has(FOREIGN_NAME)).toBe(true);
    expect(h.github.deleteCalls).not.toContain(9000);
    expect(h.github.retireCalls.map((c) => c.runnerId)).not.toContain(9000);
  }

  cleanups.push(stopWorker);
  return {
    get h() {
      return h;
    },
    mac,
    out,
    link,
    target,
    startWorker,
    stopWorker,
    restartServer,
    gate,
    settle,
    ready,
    fill,
    idle,
    away,
    back,
    agree,
    online,
    containers,
    runnerNames,
    registrations,
    records,
    active,
  };
}

export type Deployment = Awaited<ReturnType<typeof deployment>>;
