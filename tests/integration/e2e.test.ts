/**
 * The whole flow over real loopback HTTP: the server with a fake GitHub and a
 * manual clock, and the worker CLI with a fake Mac. No GitHub, Docker or Mac.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { main, EXIT, type Io } from "../../worker/main";
import { FakeMac, until } from "../../worker/testing";
import { createHarness, record, type Harness } from "../support";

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
  const argv = offer.command.split(" ").slice(1).map((part: string) => part.replaceAll("'", ""));
  expect(await main(argv, io)).toBe(EXIT.ok);
  const done = main(["run"], io);
  cleanups.push(async () => {
    stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  const harness = h;
  const start = () => harness.operator("POST", "/api/runners", {});
  const startOne = async (): Promise<string> => {
    const res = await start();
    expect(res.status).toBe(201);
    return (await harness.json(res)).runner.id;
  };
  const runner = async (id: string) => (await record(harness, id)).runner;
  const reaches = (id: string, state: string) =>
    until(async () => {
      await harness.reconciler.tick();
      return (await runner(id)).state === state;
    });
  const cleaned = (id: string) => until(async () => (await runner(id)).containerRemoved === true);

  return { h: harness, mac, out, start, startOne, runner, reaches, cleaned };
}

type Deployment = Awaited<ReturnType<typeof deployment>>;

/** Start → claim → online → busy → exit → cleanup → finished. */
async function positive(d: Deployment) {
  const id = await d.startOne();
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
  test("(a) one click runs one job, cleans up and starts no replacement", async () => {
    const d = await deployment();
    const { id } = await positive(d);
    expect(await d.runner(id)).toMatchObject({
      state: "finished",
      containerRemoved: true,
      registrationRetired: true,
      job: { runId: 11, conclusion: "success" },
    });
    await d.h.reconciler.tick();
    const state = await d.h.json(d.h.operator("GET", "/api/state"));
    expect(state.activeRunner).toBeNull();
    expect(state.recentRunners).toHaveLength(1);
    expect(d.mac.containers.size).toBe(0);
    expect(d.h.github.runners.size).toBe(0);
    expect(d.h.github.jitCalls).toHaveLength(1);
  });

  test("(b) an amd64-only image is refused with the image reason and zero registrations", async () => {
    const mac = new FakeMac();
    mac.images["amd64/ubuntu:24.04"] = { local: null, remote: ["amd64"] };
    const d = await deployment(mac);
    await d.h.operator("PUT", "/api/settings", { runnerImage: "amd64/ubuntu:24.04" });
    const id = await d.startOne();
    await d.reaches(id, "failed");
    const full = await record(d.h, id);
    expect(full.runner.stateReason).toStartWith("image_missing_arm64");
    expect(full.githubRunnerId).toBeNull();
    expect(d.h.github.jitCalls).toHaveLength(0);
    expect(mac.runnerRun).toBeUndefined();
  });

  test("(c) a second start while one is active is declined", async () => {
    const d = await deployment();
    await d.startOne();
    const second = await d.start();
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: "runner_active" });
  });

  test("(d) stopping a waiting runner cleans up", async () => {
    const d = await deployment();
    const id = await d.startOne();
    await until(() => d.mac.containers.size === 1);
    d.h.github.goOnline((await d.runner(id)).name);
    await d.reaches(id, "waiting");
    expect((await d.h.operator("POST", `/api/runners/${id}/stop`, {})).status).toBe(202);
    await d.reaches(id, "finished");
    await d.cleaned(id);
    expect(d.mac.containers.size).toBe(0);
    expect(d.h.github.runners.size).toBe(0);
  });

  test("(e) a partial cleanup failure is shown and a retry succeeds", async () => {
    const d = await deployment();
    d.h.github.failing.add("deleteRunner");
    const id = await d.startOne();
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
    await positive(d);
    const first = measurements(d.mac);
    d.mac.calls.length = 0;
    await positive(d);
    expect(measurements(d.mac)).toEqual(first);

    // The Mac changed since the last run.
    d.mac.engine.Architecture = "x86_64";
    const id = await d.startOne();
    await d.reaches(id, "failed");
    expect((await d.runner(id)).stateReason).toStartWith("engine_not_arm64");
    expect(d.h.github.jitCalls).toHaveLength(2);
  });

  test("(g) nothing depends on the server's own architecture", async () => {
    const original = Object.getOwnPropertyDescriptor(process, "arch")!;
    Object.defineProperty(process, "arch", { value: "x64", configurable: true });
    cleanups.push(() => Object.defineProperty(process, "arch", original));
    expect(process.arch).toBe("x64");
    await positive(await deployment());

    // And no server source consults it.
    for await (const file of new Bun.Glob("**/*.ts").scan({ cwd: join(import.meta.dir, "../../src"), absolute: true })) {
      expect(await Bun.file(file).text()).not.toMatch(/process\.arch|os\.arch\(/);
    }
  });
});
