/**
 * The whole flow over real loopback HTTP: the server with a fake GitHub and a
 * manual clock, and the worker CLI with a fake Mac. No GitHub, Docker or Mac.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { launchGate } from "../../src/core/reconcile";
import { main, EXIT, type Io } from "../../worker/main";
import { FakeMac, until } from "../../worker/testing";
import { createHarness, record, setCapacity, view, type Harness, soleHost } from "../support";

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function deployment(mac = new FakeMac()) {
  let h: Harness | null = null;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 60, fetch: (request) => h!.app.fetch(request) });
  cleanups.push(() => server.stop(true));
  h = createHarness({ env: { WORKER_URL: `http://127.0.0.1:${server.port}` }, pollHoldMs: 100 });

  const home = mkdtempSync(join(tmpdir(), "rm-e2e-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const out: string[] = [];
  const stop = new AbortController();
  const io: Io = {
    runner: mac,
    env: {},
    processArch: "arm64",
    home,
    out: (line) => out.push(line),
    err: (line) => out.push(line),
    signal: stop.signal,
    delayMs: 5,
  };

  // The operator connects the repository, pairs with the dashboard's command and starts the worker.
  expect((await h.operator("PUT", "/api/github/repo", { repoId: 1 })).status).toBe(200);
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  // The dashboard's command holds no token (009): the worker reads it at its prompt, here from the offer.
  const argv = offer.command.split(" ").slice(1);
  expect(await main(argv, { ...io, readCode: async () => offer.token })).toBe(EXIT.ok);
  const done = main(["run"], io);
  cleanups.push(async () => {
    stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  const harness = h;
  const seen = new Set<string>();
  /** The runner the pool has newly created. */
  const nextRunner = async (): Promise<string> => {
    let id = "";
    await until(async () => {
      await harness.reconciler.tick();
      const found = harness.db
        .query<{ id: string }, []>("SELECT id FROM runners ORDER BY created_at, rowid")
        .all()
        .find((row) => !seen.has(row.id));
      if (found) id = found.id;
      return Boolean(found);
    });
    seen.add(id);
    return id;
  };
  /** Until the host has reconciled and passed the preflight, nothing is launched. */
  const ready = () =>
    until(async () => {
      const host = soleHost(harness.db);
      return host !== null && launchGate(harness.core, host) === null;
    });
  /** The dashboard's Start; harmless to repeat. */
  const start = async () => {
    // The pool starts nothing for a Mac it has not heard from, and there is nothing to enable
    // until its worker has said what it offers.
    await until(async () => {
      const shown = await view(harness);
      return shown.host?.inContact === true && shown.capacity !== null;
    });
    return setCapacity(harness, { enabled: true });
  };
  const startPool = async (): Promise<string> => {
    expect((await start()).status).toBe(200);
    return nextRunner();
  };
  const runner = async (id: string) => (await record(harness, id)).runner;
  const reaches = (id: string, state: string) =>
    until(async () => {
      await harness.reconciler.tick();
      return (await runner(id)).state === state;
    });
  const cleaned = (id: string) => until(async () => (await runner(id)).containerRemoved === true);

  return { h: harness, mac, out, ready, start, startPool, nextRunner, runner, reaches, cleaned };
}

type Deployment = Awaited<ReturnType<typeof deployment>>;

/** A runner the pool created: claim → online → busy → exit → cleanup → finished. */
async function positive(d: Deployment, id: string) {
  await until(() => d.mac.containers.size === 1);
  const { name } = await d.runner(id);
  d.h.github.goOnline(name);
  await d.reaches(id, "waiting");
  d.h.github.takeJob(name);
  await d.reaches(id, "busy");
  d.h.github.completeJob(name);
  d.mac.exitRunner(0);
  await d.reaches(id, "finished");
  await d.cleaned(id);
  return { id, name };
}

const measurements = (mac: FakeMac) =>
  mac.calls
    .map((c) => c.argv.slice(0, 3).join(" "))
    .filter((c) => ["docker context inspect", "docker info --format", "docker image inspect", "docker run --rm"].includes(c));

describe("end to end", () => {
  test("(a) Start keeps one runner ready: a job runs, it is cleaned up, and a fresh one becomes idle", async () => {
    const d = await deployment();
    const first = await positive(d, await d.startPool());
    expect(await d.runner(first.id)).toMatchObject({
      state: "finished",
      containerRemoved: true,
      registrationRetired: true,
      job: { runId: 11, conclusion: "success" },
    });

    const second = await d.nextRunner();
    await until(() => d.mac.containers.size === 1);
    const { name } = await d.runner(second);
    expect(name).not.toBe(first.name);
    d.h.github.goOnline(name);
    await d.reaches(second, "waiting");
    const records = await Promise.all([first.id, second].map((id) => record(d.h, id)));
    for (const full of records) expect(full.verification.verdict.pass).toBe(true);
    expect((await view(d.h)).capacity).toMatchObject({ status: "idle", actual: { idle: 1 } });
    expect(d.h.github.runners.size).toBe(1);
    expect(d.h.github.jitCalls).toHaveLength(2);
  });

  test("(b) an amd64-only image holds the pool with the image reason and zero registrations", async () => {
    const mac = new FakeMac();
    mac.images["amd64/ubuntu:24.04"] = { local: null, remote: ["amd64"] };
    const d = await deployment(mac);
    await d.h.operator("PUT", "/api/settings", { runnerImage: "amd64/ubuntu:24.04" });
    expect((await d.start()).status).toBe(200);
    // The preflight refuses it before anything is launched (004 FR-038).
    await until(async () => {
      await d.h.reconciler.tick();
      return (await view(d.h)).capacity!.hold?.code === "image_missing_arm64";
    });
    expect((await view(d.h)).capacity).toMatchObject({ status: "needs_action", occupied: 0, hold: { kind: "image" } });
    expect(d.h.db.query("SELECT * FROM runners").all()).toEqual([]);
    expect(d.h.github.jitCalls).toHaveLength(0);
    expect(mac.runnerRun).toBeUndefined();
  });

  test("(c) repeating Start does not create a second runner", async () => {
    const d = await deployment();
    await d.startPool();
    for (let i = 0; i < 3; i++) expect((await d.start()).status).toBe(200);
    await d.h.reconciler.tick();
    expect((await view(d.h)).runners).toHaveLength(1);
  });

  test("(d) stopping a waiting runner cleans up", async () => {
    const d = await deployment();
    const id = await d.startPool();
    await until(() => d.mac.containers.size === 1);
    const { name } = await d.runner(id);
    d.h.github.goOnline(name);
    await d.reaches(id, "waiting");
    expect((await d.h.operator("POST", `/api/runners/${id}/stop`, {})).status).toBe(202);
    await d.reaches(id, "finished");
    await d.cleaned(id);
    expect([...d.mac.containers.keys()]).not.toContain(name);
    expect([...d.h.github.runners.values()].map((r) => r.name)).not.toContain(name);
  });

  test("(e) a partial cleanup failure is shown and a retry succeeds", async () => {
    const d = await deployment();
    d.h.github.failing.add("deleteRunner");
    const id = await d.startPool();
    await until(() => d.mac.containers.size === 1);
    d.mac.exitRunner(1);
    await d.reaches(id, "failed");
    await d.cleaned(id);
    expect(await d.runner(id)).toMatchObject({ containerRemoved: true, registrationRetired: false });

    d.h.github.failing.clear();
    expect((await d.h.operator("POST", `/api/runners/${id}/cleanup`, {})).status).toBe(202);
    await until(async () => (await d.runner(id)).registrationRetired === true);
    expect(d.h.github.runners.size).toBe(0);
  });

  test("(f) every start re-runs every check", async () => {
    const d = await deployment();
    // The engine report between starts is not a launch check; compare what a launch measures.
    const launchChecks = () => measurements(d.mac).filter((c) => c === "docker image inspect" || c === "docker run --rm");
    // The preflight made when the worker started is not part of a launch.
    await d.ready();
    d.mac.calls.length = 0;
    const first = await d.startPool();
    await until(() => d.mac.containers.size === 1);
    const firstChecks = launchChecks();
    expect(firstChecks.length).toBeGreaterThanOrEqual(3);

    d.mac.calls.length = 0;
    await positive(d, first);
    const second = await d.nextRunner();
    await until(() => d.mac.containers.size === 1);
    expect(launchChecks()).toEqual(firstChecks);

    // The host changed since the last run.
    d.mac.engine.Architecture = "x86_64";
    await positive(d, second);
    const third = await d.nextRunner();
    await d.reaches(third, "failed");
    expect((await d.runner(third)).stateReason).toStartWith("engine_not_arm64");
    expect(d.h.github.jitCalls).toHaveLength(2);
  });

  test("(g) nothing depends on the server's own architecture", async () => {
    const original = Object.getOwnPropertyDescriptor(process, "arch")!;
    Object.defineProperty(process, "arch", { value: "x64", configurable: true });
    cleanups.push(() => Object.defineProperty(process, "arch", original));
    expect(process.arch).toBe("x64");
    const d = await deployment();
    await positive(d, await d.startPool());

    // And no server source consults it.
    for await (const file of new Bun.Glob("**/*.ts").scan({ cwd: join(import.meta.dir, "../../src"), absolute: true })) {
      expect(await Bun.file(file).text()).not.toMatch(/process\.arch|os\.arch\(/);
    }
  });
});
