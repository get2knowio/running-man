/**
 * The two-slot behaviour over real loopback HTTP: the server with a fake GitHub
 * and a manual clock, and the worker CLI with a fake Mac. No GitHub, Docker or
 * Mac, so none of this is live evidence.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { main, EXIT, type Io } from "../../worker/main";
import { FakeMac, until } from "../../worker/testing";
import { createHarness, setCapacity, view, type Harness } from "../support";

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function deployment(limit = 2) {
  let h: Harness | null = null;
  /** The host cannot reach the server: asleep, off the network, or the worker hung. */
  const link = { down: false };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    fetch: (request) => (link.down ? new Response("unreachable", { status: 503 }) : h!.app.fetch(request)),
  });
  cleanups.push(() => server.stop(true));
  h = createHarness({ env: { WORKER_URL: `http://127.0.0.1:${server.port}` }, pollHoldMs: 30 });

  const mac = new FakeMac();
  const home = mkdtempSync(join(tmpdir(), "rm-capacity-"));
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
  });

  expect((await h.operator("PUT", "/api/github/repo", { repoId: 1 })).status).toBe(200);
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  // The dashboard's command holds no token (009): the worker reads it at its prompt, here from the offer.
  const argv = offer.command.split(" ").slice(1);
  expect(await main(argv, { ...io(new AbortController().signal), readCode: async () => offer.token })).toBe(EXIT.ok);
  expect(await main(["limit", String(limit)], io(new AbortController().signal))).toBe(EXIT.ok);

  let worker: { stop: () => Promise<void> } | null = null;
  const startWorker = () => {
    const controller = new AbortController();
    const done = main(["run"], io(controller.signal));
    worker = {
      stop: async () => {
        controller.abort();
        expect(await done).toBe(EXIT.ok);
        worker = null;
      },
    };
  };
  const stopWorker = async () => worker?.stop();
  startWorker();
  cleanups.push(stopWorker);

  let current = h;
  /** A new server process over the same database and the same GitHub. */
  const restartServer = () => {
    h = current = createHarness({
      db: current.db,
      clock: current.clock,
      github: current.github,
      connected: false,
      env: { WORKER_URL: `http://127.0.0.1:${server.port}` },
      pollHoldMs: 30,
    });
  };

  /** Time passes: the reconciler ticks and the host keeps polling. */
  const settle = (condition: () => boolean | Promise<boolean>) =>
    until(async () => {
      current.clock.advance(50);
      await current.reconciler.tick();
      return condition();
    });

  const running = () => [...mac.containers.values()].map((c) => c.name).sort();
  const github = () => [...current.github.runners.values()];
  let peak = 0;
  const run = mac.run.bind(mac);
  mac.run = (argv, options) => {
    const result = run(argv, options);
    peak = Math.max(peak, mac.containers.size, github().length);
    return result;
  };
  const pool = async () => (await view(current)).capacity!;
  const record = async (name: string) => {
    const snapshot = await view(current);
    return [...snapshot.runners, ...snapshot.recentRunners].find((r) => r.name === name)!;
  };
  /** Waits for `n` containers whose runners are registered and then online. */
  const idle = async (n: number) => {
    await settle(() => mac.containers.size === n && github().length === n);
    for (const runner of github()) if (!runner.busy) current.github.goOnline(runner.name);
    await settle(async () => (await pool()).actual.idle + (await pool()).actual.busy === n);
  };
  const take = async (name: string) => {
    current.github.takeJob(name);
    await settle(async () => (await record(name)).state === "busy");
  };
  const finishJob = async (name: string) => {
    current.github.completeJob(name);
    mac.exitRunner(0, name);
    await settle(async () => {
      const after = await record(name);
      return after.state === "finished" && after.containerRemoved === true;
    });
  };
  const start = async (target: number) => {
    // Until its worker has said what it offers and what it allows, there is nothing to enable.
    await until(async () => {
      const shown = await view(current);
      return shown.capacity?.localMax === limit && shown.host!.inContact;
    });
    return setCapacity(current, { enabled: true, target });
  };

  return {
    get h() {
      return current;
    },
    mac,
    out,
    link,
    settle,
    running,
    github,
    pool,
    record,
    idle,
    take,
    finishJob,
    start,
    stopWorker,
    startWorker,
    restartServer,
    peak: () => peak,
  };
}

describe("two slots", () => {
  test("never more than two at once, and every job on a fresh runner", async () => {
    const d = await deployment();
    expect((await d.start(3)).status).toBe(409);
    expect((await d.start(2)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await d.start(2)).status).toBe(200);
    await d.idle(2);
    const first = d.running();
    expect(await d.pool()).toMatchObject({ status: "idle", occupied: 2 });

    // Three jobs are queued: two are taken at once, the third by a replacement.
    await d.take(first[0]!);
    await d.take(first[1]!);
    await d.finishJob(first[0]!);
    await d.idle(2);
    const third = d.running().find((name) => !first.includes(name))!;
    await d.take(third);
    await d.finishJob(first[1]!);
    await d.finishJob(third);
    await d.idle(2);
    expect(d.peak()).toBe(2);
    expect(new Set([...first, third]).size).toBe(3);
  });

  test("a reduction spares the busy runner, and with both busy removes neither", async () => {
    const d = await deployment();
    await d.start(2);
    await d.idle(2);
    const [busy, spare] = d.running();
    await d.take(busy!);
    await setCapacity(d.h, { target: 1 });
    await d.settle(() => d.mac.containers.size === 1);
    expect(d.running()).toEqual([busy!]);
    await d.settle(async () => (await d.record(spare!)).state === "finished");
    expect((await d.record(spare!)).outcome).toBe("retired");

    await setCapacity(d.h, { target: 2 });
    await d.idle(2);
    const other = d.running().find((name) => name !== busy)!;
    await d.take(other);
    await setCapacity(d.h, { target: 1 });
    await d.settle(async () => (await d.pool()).target === 1);
    expect(d.running()).toEqual([busy!, other].sort());
    await d.finishJob(busy!);
    await d.finishJob(other);
    await d.idle(1);
    expect(d.peak()).toBe(2);
  });

  test("a job assigned during retirement completes", async () => {
    const d = await deployment();
    await d.start(2);
    await d.idle(2);
    let taken = "";
    d.h.github.beforeRetire = (runner) => {
      taken = runner.name;
      d.h.github.takeJob(runner.name);
      d.h.github.beforeRetire = null;
    };
    await setCapacity(d.h, { target: 1 });
    await d.settle(async () => taken !== "" && (await d.record(taken)).state === "busy");
    expect(d.running()).toContain(taken);
    await d.finishJob(taken);
    expect((await d.record(taken)).job).toMatchObject({ known: true, conclusion: "success" });
  });
});

describe("drain and resume", () => {
  test("lets the job finish, replaces nothing, then is drained; resume restores two", async () => {
    const d = await deployment();
    await d.start(2);
    await d.idle(2);
    const [long, spare] = d.running();
    await d.take(long!);
    await setCapacity(d.h, { enabled: false });
    await setCapacity(d.h, { enabled: false });
    await d.settle(() => d.mac.containers.size === 1);
    expect(d.running()).toEqual([long!]);
    expect((await d.pool()).status).toBe("draining");
    expect(d.github().map((r) => r.name)).toEqual([long!]);
    // The container goes first; what the host says about it arrives after.
    await d.settle(async () => (await d.record(spare!)).state === "finished");
    expect((await d.record(spare!)).outcome).toBe("retired");

    await d.finishJob(long!);
    await d.settle(async () => (await d.pool()).status === "drained");
    expect(d.mac.containers.size).toBe(0);
    // A job queued now would find no listener.
    expect(d.github()).toEqual([]);
    expect(d.mac.networks.size).toBe(0);

    await setCapacity(d.h, { enabled: true });
    await d.idle(2);
    expect((await d.pool()).target).toBe(2);
    await setCapacity(d.h, { enabled: false });
    await setCapacity(d.h, { enabled: true });
    await setCapacity(d.h, { enabled: false });
    await d.settle(async () => (await d.pool()).status === "drained");
    expect(d.github()).toEqual([]);
  });

  test("a job assigned during the drain is honoured", async () => {
    const d = await deployment();
    await d.start(1);
    await d.idle(1);
    const [name] = d.running();
    d.h.github.beforeRetire = () => d.h.github.takeJob(name!);
    await setCapacity(d.h, { enabled: false });
    await d.settle(async () => (await d.record(name!)).state === "busy");
    expect(d.running()).toEqual([name!]);
    await d.finishJob(name!);
    await d.settle(async () => (await d.pool()).status === "drained");
  });

  test("a stopped worker never yields drained", async () => {
    const d = await deployment();
    await d.start(2);
    await d.idle(2);
    const names = d.running();
    // The host goes silent before it can be told anything, leaving its containers.
    d.link.down = true;
    await setCapacity(d.h, { enabled: false });
    await d.settle(async () => d.github().length === 0);
    d.h.clock.advance(61_000);
    await d.h.reconciler.tick();
    const offline = await view(d.h);
    expect(offline.capacity).toMatchObject({ status: "offline", drainedConfirmedAt: null });
    expect(offline.runners.map((r) => r.containerRemoved)).toEqual([null, null]);
    expect(offline.runners.map((r) => r.display)).toEqual(["offline", "offline"]);
    expect(offline.runners.map((r) => r.name).sort()).toEqual(names);
    expect(d.mac.containers.size).toBe(2);

    // It comes back.
    d.link.down = false;
    await d.settle(async () => (await d.pool()).status === "drained");
    expect(d.mac.containers.size).toBe(0);
  });

  test("replacing the server mid-drain loses neither the drain nor what is pending", async () => {
    const d = await deployment();
    await d.start(2);
    await d.idle(2);
    const [long] = d.running();
    await d.take(long!);
    await setCapacity(d.h, { enabled: false });
    d.restartServer();
    await d.settle(async () => d.mac.containers.size === 1 && (await d.pool()).status !== "reconciling");
    expect((await d.pool()).status).toBe("draining");
    d.restartServer();
    await d.finishJob(long!);
    await d.settle(async () => (await d.pool()).status === "drained");
    expect((await view(d.h)).recentRunners).toHaveLength(2);
  });
});
