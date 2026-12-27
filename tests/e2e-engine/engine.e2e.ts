/**
 * The Rust engine, as a real process, against the real server over loopback
 * HTTP. GitHub is the fake one; `docker` and the host tools on its PATH are
 * stand-ins answered by the same fake Mac the old worker's tests use. No Mac,
 * no Docker, no network.
 *
 *   RM_ENGINE_BIN=app/target/debug/running-man-worker bun test ./tests/e2e-engine/engine.e2e.ts
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { launchGate } from "../../src/core/reconcile";
import { getPairedHost } from "../../src/db/hosts";
import { VERSION } from "../../shared/version";
import { FakeMac, until } from "../../worker/testing";
import { createHarness, record, setCapacity, view, type Harness } from "../support";

const ENGINE = process.env.RM_ENGINE_BIN ? resolve(process.env.RM_ENGINE_BIN) : "";
if (!ENGINE || !existsSync(ENGINE)) throw new Error("Set RM_ENGINE_BIN to the built running-man-worker.");

const TOOLS = ["docker", "sysctl", "uname", "hostname", "sw_vers", "ioreg"];
/** Set by the shell and the runtime of the stand-in itself, not by the engine. */
const NOT_THE_ENGINES = new Set(["PWD", "OLDPWD", "SHLVL", "_"]);

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Invocation {
  argv: string[];
  stdin: string;
  /** What the engine added to the child's environment. */
  added: Record<string, string>;
}

async function deployment(mac = new FakeMac()) {
  let h: Harness | null = null;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 60, fetch: (request) => h!.app.fetch(request) });
  cleanups.push(() => server.stop(true));
  h = createHarness({ env: { WORKER_URL: `http://127.0.0.1:${server.port}` }, pollHoldMs: 100 });
  const harness = h;

  const invocations: Invocation[] = [];
  const home = mkdtempSync(join(tmpdir(), "rm-e2e-engine-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const standIn = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const { argv, stdin, env } = (await request.json()) as { argv: string[]; stdin: string; env: Record<string, string> };
      const added = Object.fromEntries(Object.entries(env).filter(([name]) => !(name in engineEnv) && !NOT_THE_ENGINES.has(name)));
      invocations.push({ argv, stdin, added });
      return Response.json(await mac.run(argv, { env: added, ...(stdin ? { stdin } : {}) }));
    },
  });
  cleanups.push(() => standIn.stop(true));
  const engineEnv: Record<string, string> = { HOME: home, PATH: bin, RM_STAND_IN_URL: `http://127.0.0.1:${standIn.port}/` };
  for (const tool of TOOLS) {
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dir, "stand-in.ts")}' ${tool} "$@"\n`);
    chmodSync(join(bin, tool), 0o755);
  }

  const engine = async (args: string[], options: { stdin?: string } = {}) => {
    const child = Bun.spawn([ENGINE, ...args], {
      env: engineEnv,
      stdin: options.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { exitCode, stdout, stderr };
  };
  const output: string[] = [];
  const start = () => {
    const child = Bun.spawn([ENGINE, "run"], { env: engineEnv, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const read = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]).then((texts) => output.push(...texts));
    const ended = async () => {
      const exitCode = await child.exited;
      await read;
      return exitCode;
    };
    cleanups.push(async () => {
      child.kill("SIGKILL");
      await ended();
    });
    return { child, ended };
  };

  expect((await h.operator("PUT", "/api/github/repo", { repoId: 1 })).status).toBe(200);
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));

  const seen = new Set<string>();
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
  const ready = () =>
    until(async () => {
      const host = getPairedHost(harness.db);
      return host !== null && launchGate(harness.core, host) === null;
    });
  const startPool = async (): Promise<string> => {
    await until(async () => (await view(harness)).host?.inContact === true);
    expect((await setCapacity(harness, { enabled: true })).status).toBe(200);
    return nextRunner();
  };
  const runner = async (id: string) => (await record(harness, id)).runner;
  const reaches = (id: string, state: string) =>
    until(async () => {
      await harness.reconciler.tick();
      return (await runner(id)).state === state;
    });
  const files = () => {
    const directory = join(home, ".config", "running-man");
    return Object.fromEntries(
      readdirSync(directory)
        .filter((name) => !name.endsWith(".sock") && !name.startsWith("run.lock"))
        .map((name) => [name, readFileSync(join(directory, name), "utf8")])
    );
  };
  return { h: harness, mac, home, offer, engine, start, output, invocations, ready, startPool, runner, reaches, files };
}

/**
 * The engine says which architecture it was built for, truthfully, and the server refuses
 * anything but arm64. So the scenarios that launch a runner need an arm64 machine (the CI
 * job runs on one); everywhere else the same program must be refused.
 */
const NATIVE = process.arch === "arm64";

describe("the Rust engine against the real server", () => {
  // inventory: B-005 B-235
  test("each of SIGINT, SIGTERM and SIGHUP ends a held poll at once, with exit 0", async () => {
    const d = await deployment();
    expect((await d.engine(["pair", d.offer.token, "--allow-insecure-loopback", "--token-store", "file"])).exitCode).toBe(0);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const run = d.start();
      // Polling: it has reconciled, and its socket answers.
      await until(async () => JSON.parse((await d.engine(["status", "--json"])).stdout).engine !== null);
      const asked = Date.now();
      run.child.kill(signal);
      expect(await run.ended()).toBe(0);
      expect(Date.now() - asked).toBeLessThan(5000);
      expect(d.output.at(-2)).toEndWith("Stopped.\n");
    }
  }, 60_000);

  test.if(NATIVE)("pairs, passes the checks, runs a job to completion and stops on SIGTERM; the secrets stay where they belong", async () => {
    const d = await deployment();

    const version = await d.engine(["--version"]);
    expect(version.stdout.split("\n")[0]).toBe(VERSION);

    // The pairing token reaches it on standard input, never on a command line.
    const paired = await d.engine(["pair", "--token-stdin", "--allow-insecure-loopback", "--token-store", "file"], { stdin: `${d.offer.token}\n` });
    expect(paired).toMatchObject({ exitCode: 0, stderr: "" });
    expect(paired.stdout).toContain('Paired "Build-Mac.local" (Apple M2) with http://127.0.0.1:');
    const state = JSON.parse(d.files()["worker.json"]!);
    const hostToken: string = state.token;
    expect(hostToken).toStartWith("rmh_");
    expect(getPairedHost(d.h.db)?.id).toBe(state.hostId);

    const check = await d.engine(["check"]);
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("Ready: this Mac can run a native linux/arm64 runner.");

    // Not running yet: `status --json` says so from the files alone.
    const before = JSON.parse((await d.engine(["status", "--json"])).stdout);
    expect(before).toMatchObject({ engine: null, indicator: { state: "not_running" }, pairing: { paired: true, tokenStore: "file" } });

    const run = d.start();
    await d.ready();
    const id = await d.startPool();
    await until(() => d.mac.containers.size === 1);
    const { name } = await d.runner(id);
    expect([...d.mac.containers.keys()]).toEqual([name]);

    // While it runs, a second engine is refused and touches nothing; the first one answers on its socket.
    const second = await d.engine(["run"]);
    expect(second).toMatchObject({ exitCode: 2, stderr: "`running-man-worker run` is already running on this Mac.\n" });
    // A poll has to have been answered before the engine calls itself connected.
    let during: any;
    await until(async () => {
      during = JSON.parse((await d.engine(["status", "--json"])).stdout);
      return during.contact.state === "ok";
    });
    expect(during.engine).toMatchObject({ version: VERSION, underService: false });
    expect(during.runners.map((r: { name: string }) => r.name)).toEqual([name]);
    expect(during.contact.state).toBe("ok");

    d.h.github.goOnline(name);
    await d.reaches(id, "waiting");
    d.h.github.takeJob(name);
    await d.reaches(id, "busy");
    d.h.github.completeJob(name);
    d.mac.exitRunner(0);
    await d.reaches(id, "finished");
    await until(async () => (await d.runner(id)).containerRemoved === true);
    const full = await record(d.h, id);
    expect(full.verification.verdict.pass).toBe(true);
    expect(full.runner).toMatchObject({ state: "finished", containerRemoved: true, registrationRetired: true });

    // The pool keeps one ready: a fresh runner follows, on its own network.
    await until(() => d.mac.containers.size === 1 && ![...d.mac.containers.keys()].includes(name));

    // A real SIGTERM during a held poll: runners removed, exit 0, promptly.
    const asked = Date.now();
    run.child.kill("SIGTERM");
    expect(await run.ended()).toBe(0);
    expect(Date.now() - asked).toBeLessThan(5000);
    expect(d.mac.containers.size).toBe(0);
    expect(d.mac.networks.size).toBe(0);
    expect(d.output.join("")).toContain("Stopped.\n");
    expect(existsSync(join(d.home, ".config", "running-man", "engine.sock"))).toBe(false);

    // The launch configuration reached `docker run` in its environment, and nothing else anywhere.
    const jit = d.h.github.jitCalls.map((call) => `fake-jit-config-for-${call.name}`);
    const launches = d.invocations.filter((call) => call.argv[0] === "docker" && call.argv[1] === "run" && Object.keys(call.added).length > 0);
    expect(launches.length).toBe(2);
    const configs = launches.flatMap((call) => Object.values(call.added));
    expect(jit).toHaveLength(2);
    expect([...configs].sort()).toEqual([...jit].sort());
    const everywhereElse = [
      ...d.invocations.flatMap((call) => [...call.argv, call.stdin]),
      ...d.output,
      paired.stdout,
      check.stdout,
      JSON.stringify(during),
      // Where 0.4.0 keeps the host token with `--token-store file`: that one file, and no other.
      ...Object.entries(d.files()).filter(([file]) => file !== "worker.json").map(([, text]) => text),
    ].join("\n");
    for (const secret of [...configs, hostToken]) expect(everywhereElse).not.toContain(secret);
    expect(d.files()["worker.json"]).not.toContain(configs[0]!);
    for (const call of d.invocations) {
      const names = Object.keys(call.added);
      expect(names.length).toBeLessThanOrEqual(1);
    }
  }, 60_000);

  test.if(!NATIVE)("built for another architecture, it says so and the server launches nothing; pairing, the lock, the socket and SIGTERM work", async () => {
    const d = await deployment();
    expect((await d.engine(["--version"])).stdout.split("\n")[0]).toBe(VERSION);
    const paired = await d.engine(["pair", "--token-stdin", "--allow-insecure-loopback", "--token-store", "file"], { stdin: `${d.offer.token}\n` });
    expect(paired).toMatchObject({ exitCode: 0, stderr: "" });
    const hostToken: string = JSON.parse(d.files()["worker.json"]!).token;
    expect(hostToken).toStartWith("rmh_");

    const check = await d.engine(["check"]);
    expect(check.exitCode).toBe(3);
    expect(check.stdout).toContain("[worker_translated]");
    expect(check.stdout).toContain("PASS  ");

    const run = d.start();
    await until(async () => (await view(d.h)).host?.inContact === true);
    expect((await setCapacity(d.h, { enabled: true })).status).toBe(200);
    await until(async () => {
      await d.h.reconciler.tick();
      return (await view(d.h)).capacity!.hold?.code === "worker_translated";
    });
    expect(d.h.db.query("SELECT * FROM runners").all()).toEqual([]);
    expect(d.h.github.jitCalls).toHaveLength(0);
    expect(d.mac.runnerRun).toBeUndefined();

    const second = await d.engine(["run"]);
    expect(second).toMatchObject({ exitCode: 2, stderr: "`running-man-worker run` is already running on this Mac.\n" });
    // A poll has to have been answered before the engine calls itself connected.
    let during: any;
    await until(async () => {
      during = JSON.parse((await d.engine(["status", "--json"])).stdout);
      return during.contact.state === "ok";
    });
    expect(during.engine).toMatchObject({ version: VERSION, underService: false });
    expect(during.contact.state).toBe("ok");
    expect(during.runners).toEqual([]);

    const asked = Date.now();
    run.child.kill("SIGTERM");
    expect(await run.ended()).toBe(0);
    expect(Date.now() - asked).toBeLessThan(5000);
    expect(d.output.join("")).toContain("Stopped.\n");
    expect(existsSync(join(d.home, ".config", "running-man", "engine.sock"))).toBe(false);

    const everywhereElse = [
      ...d.invocations.flatMap((call) => [...call.argv, call.stdin, JSON.stringify(call.added)]),
      ...d.output,
      paired.stdout,
      JSON.stringify(during),
      ...Object.entries(d.files()).filter(([file]) => file !== "worker.json").map(([, text]) => text),
    ].join("\n");
    expect(everywhereElse).not.toContain(hostToken);
    expect(everywhereElse).not.toContain(d.offer.token);
  }, 60_000);

  test.if(NATIVE)("an engine that is not arm64 is refused by the server from the engine's own measurement", async () => {
    const mac = new FakeMac();
    mac.engine.Architecture = "x86_64";
    const d = await deployment(mac);
    expect((await d.engine(["pair", d.offer.token, "--allow-insecure-loopback", "--token-store", "file"])).exitCode).toBe(0);
    expect((await d.engine(["check"])).exitCode).toBe(3);
    d.start();
    await until(async () => (await view(d.h)).host?.inContact === true);
    expect((await setCapacity(d.h, { enabled: true })).status).toBe(200);
    await until(async () => {
      await d.h.reconciler.tick();
      return (await view(d.h)).capacity!.hold?.code === "engine_not_arm64";
    });
    expect(d.h.db.query("SELECT * FROM runners").all()).toEqual([]);
    expect(d.h.github.jitCalls).toHaveLength(0);
    expect(d.mac.runnerRun).toBeUndefined();
  }, 60_000);
});
