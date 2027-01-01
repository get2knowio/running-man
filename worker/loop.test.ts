import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { DEFAULT_RUNNER_IMAGE } from "../shared/runner-image";
import { createHarness, record, selectRepo, setCapacity, startOne, view, type Harness, hostPath, soleHost } from "../tests/support";
import { cli, pairingToken, withCode } from "./harness";
import { HOME_WRITABLE_MARK, RUNNER_LAUNCH_SCRIPT } from "./docker";
import { EXIT, main } from "./main";
import { launchGate } from "../src/core/reconcile";
import { loadLastContact, loadLastIsolation, loadState } from "./state";
import { resourcesPath } from "./resources";
import { FakeMac, heldTimer, until } from "./testing";

/** Until the worker has reconciled and passed the preflight, nothing may be started. */
const reconciled = (h: Harness) =>
  until(() => {
    const host = soleHost(h.db)!;
    return launchGate(h.core, host) === null;
  });

/** A paired worker running its loop against the in-process server. */
async function running(mac = new FakeMac()) {
  const h = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h, mac);
  await main(["pair"], withCode(c.io, await pairingToken(h)));
  const events: Array<{ path: string; body: string }> = [];
  const forward = c.io.fetch!;
  c.io.fetch = (url, init) => {
    events.push({ path: new URL(url).pathname, body: String(init.body) });
    return forward(url, init);
  };
  const done = main(["run"], c.io);
  await reconciled(h);
  const finish = async () => {
    c.stop.abort();
    return done;
  };
  return { h, c, mac, events, done, finish };
}

const start = async (h: Harness): Promise<string> => startOne(h).id;

const runner = async (h: Harness, id: string) => (await record(h, id)).runner;

describe("run", () => {
  test("runs exactly the allowed container by image id, then cleans up", async () => {
    const { h, c, mac, events, finish } = await running();
    const id = await start(h);
    await until(async () => (await record(h, id)).events.some((e: any) => e.type === "container_started"));
    const { name } = await runner(h, id);

    const launch = mac.runnerRun!;
    expect(launch.argv).toEqual([
      "docker",
      "run",
      "--rm",
      "--name",
      name,
      "--platform",
      "linux/arm64",
      "--label",
      `running-man.runner=${id}`,
      "--label",
      `running-man.host=${soleHost(h.db)!.id}`,
      "--label",
      "running-man.slot=0",
      "--network",
      `rm-${id}`,
      // Hardened unless the Mac's owner turned it off; no CPU or memory limit unless one was set.
      "--pids-limit",
      "4096",
      "--security-opt",
      "no-new-privileges",
      "--cap-drop",
      "ALL",
      "--entrypoint",
      "/bin/sh",
      "-e",
      "ACTIONS_RUNNER_INPUT_JITCONFIG",
      "sha256:" + "a".repeat(64),
      "-c",
      RUNNER_LAUNCH_SCRIPT,
      "/home/runner",
    ]);
    expect(launch.env).toEqual({ ACTIONS_RUNNER_INPUT_JITCONFIG: `fake-jit-config-for-${name}` });

    h.github.takeJob(name);
    await h.reconciler.tick();
    h.github.completeJob(name);
    mac.exitRunner(0);
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect(await runner(h, id)).toMatchObject({ state: "finished", registrationRetired: true });
    expect(await finish()).toBe(EXIT.ok);

    // The launch secret is in no argv, output line or request body, and only the run gets it.
    const jit = "fake-jit-config";
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain(jit);
    expect(mac.calls.filter((call) => call.env)).toHaveLength(1);
    expect(c.output()).not.toContain(jit);
    expect(events.map((e) => e.body).join("\n")).not.toContain(jit);
    expect((await loadState(c.io.home))!.token).toBeUndefined();
    const token = [...mac.keychain.values()][0]!;
    expect(c.output()).not.toContain(token);
    for (const argv of mac.dockerCalls) {
      for (const flag of ["--privileged", "--volume", "--mount", "-v"]) expect(argv).not.toContain(flag);
      expect(argv.join(" ")).not.toContain("docker.sock");
      expect(argv.join(" ")).not.toContain(token);
    }
  });

  test("claims after a failed local check so the server records the refusal", async () => {
    const { h, c, mac, finish } = await running();
    // Changed after the preflight passed, and before the next engine report.
    mac.engine.Architecture = "x86_64";
    const id = await start(h);
    await until(async () => (await runner(h, id)).state === "failed");
    expect((await runner(h, id)).stateReason).toStartWith("engine_not_arm64");
    expect(mac.runnerRun).toBeUndefined();
    expect(h.github.jitCalls).toHaveLength(0);
    await finish();
    expect(c.output()).toContain("refused (engine_not_arm64)");
  });

  test("reports a container that could not be started", async () => {
    const mac = new FakeMac();
    mac.runFailure = "docker: Error response from daemon: no space left on device";
    const { h, finish } = await running(mac);
    const id = await start(h);
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect((await runner(h, id)).stateReason).toContain("start_failed: docker: Error response from daemon: no space left");
    expect(h.github.runners.size).toBe(0);
    await finish();
  });

  test("confirms that nothing is left when the claim does not match what it verified", async () => {
    const { h, mac, finish } = await running();
    h.app.request = ((original) => async (...args: Parameters<typeof original>) => {
      const res = await original(...args);
      if (!String(args[0]).endsWith("/claim") || res.status !== 200) return res;
      return Response.json({ ...((await res.json()) as object), imageId: "sha256:" + "f".repeat(64) });
    })(h.app.request.bind(h.app));
    const id = await start(h);
    // Unconfirmed, it would hold its slot.
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect((await runner(h, id)).stateReason).toContain("the claim did not match");
    expect(mac.runnerRun).toBeUndefined();
    await finish();
  });

  test("handles stop", async () => {
    const { h, mac, finish } = await running();
    const id = await start(h);
    await until(() => mac.containers.size === 1);
    h.github.goOnline((await runner(h, id)).name);
    await h.reconciler.tick();
    await h.operator("POST", `/api/runners/${id}/stop`, {});
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect(await runner(h, id)).toMatchObject({ state: "finished" });
    expect(mac.containers.size).toBe(0);
    await finish();
  });

  test("Ctrl-C removes the active container and reports it first", async () => {
    const { h, mac, finish } = await running();
    const id = await start(h);
    await until(() => mac.containers.size === 1);
    expect(await finish()).toBe(EXIT.ok);
    expect(mac.containers.size).toBe(0);
    expect(await runner(h, id)).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
  });

  test("reports a cleanup that did not succeed, then handles the retry", async () => {
    const { h, mac, finish } = await running();
    const id = await start(h);
    await until(() => mac.containers.size === 1);
    mac.stuck = true;
    await h.operator("POST", `/api/runners/${id}/stop`, {});
    // The runner's own container: the isolation probe has removed one of its own before this.
    const container = [...mac.containers.values()][0]!;
    await until(() => mac.dockerCalls.some((call) => call[1] === "rm" && call.at(-1) === container.id));
    // The runner process ends but the container stays behind.
    container.exit(137);
    await until(async () => (await runner(h, id)).containerRemoved === false);
    mac.stuck = false;
    await h.operator("POST", `/api/runners/${id}/cleanup`, {});
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect(mac.containers.size).toBe(0);
    await finish();
  });

  test("leaves a marked container it has no record of, and says so", async () => {
    const mac = new FakeMac();
    const placed = mac.place({ name: "rm-old-abcdef", runnerId: "rnr_old" });
    const { c, finish } = await running(mac);
    await finish();
    expect(mac.containers.size).toBe(1);
    // The isolation probe removes its own container, by id; nothing else is removed.
    const removed = mac.dockerCalls.filter((call) => call[1] === "rm").map((call) => call.at(-1));
    expect(removed).not.toContain(placed.id);
    expect(removed).not.toContain(placed.name);
    expect(removed.every((id) => /^p\d+$/.test(id!))).toBe(true);
    expect(c.output()).toContain("Left alone");
  });

  test("stops with an explanation once the Mac is unpaired", async () => {
    const { h, c, done } = await running();
    await h.operator("DELETE", hostPath(h));
    expect(await done).toBe(EXIT.error);
    expect(c.output()).toContain("unpair");
  });

  test("runs a start that arrives while the previous launch is still winding down", async () => {
    const mac = new FakeMac();
    const run = mac.run.bind(mac);
    let finishPull = () => {};
    const pulled = new Promise<void>((resolve) => (finishPull = resolve));
    mac.run = async (argv, options) => {
      if (argv[1] === "pull") await pulled;
      return run(argv, options);
    };
    const { h, c, finish } = await running(mac);
    // Gone since the preflight, so the launch has to pull it again.
    mac.images[DEFAULT_RUNNER_IMAGE]!.local = null;
    const first = await start(h);
    await until(() => c.output().includes("Start requested"));
    await h.operator("POST", `/api/runners/${first}/stop`, {});
    const second = await start(h);
    await until(async () => (await runner(h, second)).state === "verifying");
    finishPull();
    await until(() => mac.containers.size === 1);
    expect([...mac.containers.values()][0]!.runnerId).toBe(second);
    await finish();
  });

  test("keeps reporting how a run ended while the server is unreachable", async () => {
    const { h, mac, finish } = await running();
    const id = await start(h);
    await until(async () => (await record(h, id)).events.some((e: any) => e.type === "container_started"));
    const { name } = await runner(h, id);
    h.github.takeJob(name);
    await h.reconciler.tick();
    h.github.completeJob(name);

    let refused = 0;
    h.app.request = ((original) => (...args: Parameters<typeof original>) => {
      if (String(args[0]).endsWith("/events") && refused < 6) {
        refused++;
        throw new Error("connection refused");
      }
      return original(...args);
    })(h.app.request.bind(h.app));
    mac.exitRunner(0);
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect(refused).toBe(6);
    expect(await runner(h, id)).toMatchObject({ state: "finished" });
    await finish();
  });

  test("does not hear a stop after a run that ended by itself", async () => {
    const { h, c, mac, finish } = await running();
    const id = await start(h);
    await until(() => mac.containers.size === 1);
    const { name } = await runner(h, id);
    h.github.takeJob(name);
    await h.reconciler.tick();
    // The run ends just as a poll that says the container is running reaches the server, which holds it.
    let ended = false;
    h.app.request = ((original) => (...args: Parameters<typeof original>) => {
      const poll = String(args[0]).endsWith("/poll") ? JSON.parse(String(args[1]?.body)) : null;
      if (!ended && poll?.runners.some((r: any) => r.runnerId === id && r.container === "running")) {
        ended = true;
        h.github.completeJob(name);
        mac.exitRunner(0);
      }
      return original(...args);
    })(h.app.request.bind(h.app));
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect(ended).toBe(true);
    await finish();
    expect(c.output()).not.toContain("Stop requested");
  });

  test("a second run on the same Mac is refused and leaves the first one's container alone", async () => {
    const { h, c, mac, finish } = await running();
    await start(h);
    await until(() => mac.containers.size === 1);
    expect(await main(["run"], c.io)).toBe(EXIT.refused);
    expect(c.output()).toContain("already running");
    expect(mac.containers.size).toBe(1);
    await finish();
  });

  test("goes on when the last contact cannot be recorded", async () => {
    const h = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const c = cli(h);
    await main(["pair"], withCode(c.io, await pairingToken(h)));
    mkdirSync(join(c.io.home, ".config", "running-man", "last-contact.json"));
    const done = main(["run"], c.io);
    await reconciled(h);
    await start(h);
    await until(() => c.mac.containers.size === 1);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("backs off when the answers do not come from the server", async () => {
    const h = createHarness();
    const c = cli(h);
    await main(["pair"], withCode(c.io, await pairingToken(h)));
    let polls = 0;
    // Each wait is recorded with the requests made when it was asked for, and ends when the test ends it
    // (issue #131): no real time is waited for.
    const held = heldTimer(() => polls);
    c.io.delayMs = 1000;
    c.io.timer = held.timer;
    c.io.random = () => 0.5;
    c.io.fetch = async () => {
      polls += 1;
      return new Response("<html>Sign in</html>");
    };
    const done = main(["run"], c.io);
    for (let round = 1; round <= 6; round++) {
      await until(() => held.waits.length === round);
      // One request, then a wait; and while the wait is open, no other.
      expect(polls).toBe(round);
      if (round < 6) held.fire();
    }
    expect(held.waits.map((wait) => wait.ms)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000]);
    expect(held.waits.map((wait) => wait.note)).toEqual([1, 2, 3, 4, 5, 6]);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(polls).toBe(6);
    expect(c.output()).toContain("Cannot reach the server");
  });

  test("status shows the latest contact, not the first", async () => {
    const { c, finish } = await running();
    const contact = async () => (await loadLastContact(c.io.home))?.at ?? 0;
    await until(async () => (await contact()) > 0);
    const first = await contact();
    await until(async () => (await contact()) > first);
    await finish();
  });
});

/** A running worker whose pool is driven from the dashboard's routes. */
async function pool(limit: number, mac = new FakeMac()) {
  const context = await running(mac);
  const { h, c } = context;
  expect(await main(["limit", String(limit)], c.io)).toBe(EXIT.ok);
  await until(async () => (await view(h)).capacity!.localMax === limit);
  return context;
}

const present = (mac: FakeMac) => [...mac.containers.values()].map((container) => container.runnerId).sort();

async function pooled(limit: number, mac = new FakeMac()) {
  const context = await pool(limit, mac);
  const { h } = context;
  expect((await setCapacity(h, { enabled: true, target: limit })).status).toBe(200);
  await until(async () => {
    await h.reconciler.tick();
    return mac.containers.size === limit;
  });
  const runners = (await view(h)).runners;
  return { ...context, runners };
}

describe("run with several runners", () => {
  test("keeps each on its own network, with its own registration and nothing shared", async () => {
    const { h, mac, c, events, finish } = await pooled(2);
    const launches = mac.runnerRuns;
    expect(launches).toHaveLength(2);
    for (const launch of launches) {
      const name = launch.argv[4]!;
      const id = launch.argv[8]!.split("=")[1]!;
      expect(launch.argv).toEqual([
        "docker", "run", "--rm", "--name", name, "--platform", "linux/arm64", "--label", `running-man.runner=${id}`,
        "--label", `running-man.host=${soleHost(h.db)!.id}`, "--label", expect.stringMatching(/^running-man\.slot=[01]$/),
        "--network", `rm-${id}`, "--pids-limit", "4096", "--security-opt", "no-new-privileges", "--cap-drop", "ALL",
        "--entrypoint", "/bin/sh", "-e", "ACTIONS_RUNNER_INPUT_JITCONFIG", "sha256:" + "a".repeat(64), "-c", RUNNER_LAUNCH_SCRIPT, "/home/runner",
      ]);
      expect(launch.env).toEqual({ ACTIONS_RUNNER_INPUT_JITCONFIG: `fake-jit-config-for-${name}` });
      expect(mac.dockerCalls).toContainEqual(["docker", "network", "create", "--label", `running-man.runner=${id}`, `rm-${id}`]);
    }
    expect(new Set(launches.map((l) => l.argv[14])).size).toBe(2);
    expect(launches.map((l) => l.argv[12]).sort()).toEqual(["running-man.slot=0", "running-man.slot=1"]);
    for (const argv of mac.dockerCalls) {
      for (const flag of ["--privileged", "--volume", "--mount", "-v"]) expect(argv).not.toContain(flag);
      expect(argv.join(" ")).not.toContain("docker.sock");
      expect(argv.join(" ")).not.toContain("fake-jit-config");
    }
    expect(c.output()).not.toContain("fake-jit-config");
    expect(events.map((e) => e.body).join("\n")).not.toContain("fake-jit-config");
    expect(await finish()).toBe(EXIT.ok);
    // Shutdown removes and reports both.
    expect(mac.containers.size).toBe(0);
    expect(mac.networks.size).toBe(0);
    expect((await view(h)).recentRunners.map((r) => r.containerRemoved)).toEqual([true, true]);
  });

  /**
   * The server sends no start beyond the reported limit, so these drive runners of
   * a pool that was never started: the worker's own refusal is the second guard.
   */
  async function twoUp() {
    const context = await pool(2);
    startOne(context.h);
    startOne(context.h);
    await until(() => context.mac.containers.size === 2);
    return context;
  }

  async function declined(context: Awaited<ReturnType<typeof twoUp>>) {
    const { h, events } = context;
    const next = startOne(h).id;
    await until(async () => (await runner(h, next)).state === "failed");
    expect((await runner(h, next)).stateReason).toStartWith("local_limit");
    expect(events.filter((e) => e.path.endsWith(`/runners/${next}/claim`))).toHaveLength(0);
    expect(h.github.jitCalls).toHaveLength(2);
    expect(context.mac.runnerRuns).toHaveLength(2);
    expect(context.mac.containers.size).toBe(2);
  }

  test("reports that runners can reach each other, warns, and still runs as many as were asked for", async () => {
    const mac = new FakeMac();
    mac.crossNetwork = "refused";
    const { h, c, finish } = await pooled(2, mac);
    expect((await view(h)).host!.isolation).toMatchObject({ result: "not_isolated" });
    expect((await view(h)).capacity).toMatchObject({ target: 2, effective: 2 });
    expect(mac.runnerRuns).toHaveLength(2);
    expect(c.output()).toContain("can reach each other over the network");
    expect((await loadLastIsolation(c.io.home))?.result).toBe("not_isolated");
    // A probe is not a runner: nothing of it was counted, reported or left.
    expect(present(mac)).toHaveLength(2);
    expect(mac.probeContainers.size + mac.probeNetworks.size).toBe(0);
    await finish();
  });

  test("measures isolation with the checks, not with each launch", async () => {
    const { mac, finish } = await pooled(2);
    const probes = mac.dockerCalls.filter((call) => call[1] === "run" && call.includes("-d"));
    // One check since the worker started, two launches.
    expect(probes).toHaveLength(1);
    expect(mac.runnerRuns).toHaveLength(2);
    await finish();
  });

  test("declines a start beyond the limit without claiming it", async () => {
    const context = await twoUp();
    await declined(context);
    await context.finish();
  });

  test("a lowered limit removes nothing by itself and stops further starts", async () => {
    const context = await twoUp();
    await main(["limit", "1"], context.c.io);
    await until(async () => (await view(context.h)).capacity!.localMax === 1);
    await declined(context);
    await context.finish();
  });

  test("a limit lowered while a start is being checked still holds", async () => {
    const context = await pool(2);
    const { h, mac, events } = context;
    startOne(h);
    await until(() => mac.containers.size === 1);
    // The checks of the second one take as long as an image pull.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let checking = false;
    const run = mac.run.bind(mac);
    mac.run = async (argv, options) => {
      // A probe, not the runner itself, which is started with a shell too.
      if (argv[1] === "run" && argv[argv.indexOf("--entrypoint") + 1] === "/bin/sh" && !argv.includes("--name")) {
        checking = true;
        await held;
      }
      return run(argv, options);
    };
    const next = startOne(h).id;
    await until(() => checking);
    expect(await main(["limit", "1"], context.c.io)).toBe(EXIT.ok);
    release();
    await until(async () => (await runner(h, next)).state === "failed");
    expect((await runner(h, next)).stateReason).toStartWith("local_limit");
    expect(events.filter((e) => e.path.endsWith(`/runners/${next}/claim`))).toHaveLength(0);
    expect(h.github.jitCalls).toHaveLength(1);
    expect(mac.containers.size).toBe(1);
    await context.finish();
  });

  test("starts nothing while the containers already there cannot be counted", async () => {
    const context = await pool(1);
    const { h, mac, c } = context;
    // Another runner's container that this process knows nothing about.
    mac.containers.set("left", { id: "c99", name: "left", runnerId: "rnr_left", exit: () => {} });
    mac.failures.set("docker ps", "Error response from daemon: timed out");
    const next = startOne(h).id;
    await until(async () => (await runner(h, next)).state === "failed");
    mac.failures.clear();
    expect(c.output()).toContain("cannot be counted");
    expect(h.github.jitCalls).toHaveLength(0);
    expect(mac.runnerRuns).toHaveLength(0);
    await context.finish();
  });

  test("retires an idle runner, but never one with a job process", async () => {
    const { h, mac, c, finish, runners } = await pooled(2);
    for (const r of runners) h.github.goOnline(r.name);
    await h.reconciler.tick();
    const busy = runners[0]!;
    // A job reached this one, and GitHub let the registration go anyway.
    mac.jobRunning.add(busy.id);
    await setCapacity(h, { enabled: false });
    await until(async () => {
      await h.reconciler.tick();
      return mac.containers.size === 1 && (await runner(h, busy.id)).state === "busy";
    });
    expect(present(mac)).toEqual([busy.id]);
    expect(c.output()).toContain("a job is running");
    // Containers are removed by id.
    const kept = mac.containers.get(busy.name)!.id;
    expect(mac.dockerCalls.filter((call) => call[1] === "rm" && call.includes(kept))).toHaveLength(0);
    mac.jobRunning.clear();
    mac.exitRunner(0, busy.name);
    await until(async () => {
      h.clock.advance(100);
      await h.reconciler.tick();
      return (await view(h)).capacity!.status === "drained";
    });
    expect(mac.networks.size).toBe(0);
    await finish();
  });

  test.each([
    ["the engine cannot say", null],
    ["the output is unreadable", "something unexpected\n"],
  ])("keeps the container when %s", async (_name, output) => {
    const mac = new FakeMac();
    if (output === null) mac.failures.set("docker top", "Error response from daemon: busy");
    else mac.topOutput = output;
    const { h, c, finish, runners } = await pooled(1, mac);
    h.github.goOnline(runners[0]!.name);
    await h.reconciler.tick();
    await setCapacity(h, { enabled: false });
    await until(async () => {
      await h.reconciler.tick();
      return (await runner(h, runners[0]!.id)).state === "busy";
    });
    expect(mac.containers.size).toBe(1);
    expect(c.output()).toContain("cannot tell whether a job is running");
    await finish();
  });

  test("sends what the engine lists, not what it remembers, and says when it cannot list", async () => {
    const { events, mac, finish } = await pooled(1);
    const last = () => JSON.parse(events.filter((e) => e.path.endsWith("/poll")).at(-1)!.body);
    const id = present(mac)[0]!;
    await until(() => last().runners.some((r: any) => r.runnerId === id && r.container === "running"));
    expect(last()).toMatchObject({ maxRunners: 1, inventoryOk: true });
    mac.failures.set("docker ps", "Cannot connect to the Docker daemon");
    await until(() => last().inventoryOk === false);
    mac.failures.clear();
    await finish();
  });

  test("measures the engine at most once every 30 seconds", async () => {
    const { events, mac, finish } = await running();
    const polls = () => events.filter((e) => e.path.endsWith("/poll")).map((e) => JSON.parse(e.body));
    const infos = () => mac.dockerCalls.filter((call) => call[1] === "info").length;
    await until(() => polls().length >= 2);
    const [before, seen] = [infos(), polls().length];
    await until(() => polls().length >= seen + 5);
    expect(polls().filter((p) => p.engine)).toHaveLength(1);
    expect(polls()[0].engine).toMatchObject({ facts: { osType: "linux" }, errors: [] });
    // Reconciling and the preflight measured too; the polls after them do not.
    expect(infos()).toBe(before);
    await finish();
  });

  test("leaves networks it has no record of", async () => {
    const mac = new FakeMac();
    mac.placeNetwork("rm-rnr_old", "rnr_old");
    mac.networks.add("someone-elses");
    const { finish } = await running(mac);
    await finish();
    expect(mac.networks).toEqual(new Set(["rm-rnr_old", "someone-elses"]));
  });
});

describe("run with per-runner limits", () => {
  const GIB = 1024 ** 3;
  /** The value that follows a flag in a launch, or undefined when the flag is not there. */
  const flag = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const cpusets = (mac: FakeMac) => mac.runnerRuns.map((launch) => flag(launch.argv, "--cpuset-cpus"));
  const slots = (mac: FakeMac) => mac.runnerRuns.map((launch) => launch.argv.find((a) => a.startsWith("running-man.slot="))!.split("=")[1]);

  /** A pool with the limit and the limits set on the Mac, as its owner would, before anything is started. */
  async function limited(limit: number, args: string[], mac = new FakeMac()) {
    const context = await pool(limit, mac);
    expect(await main(["resources", ...args], context.c.io)).toBe(EXIT.ok);
    expect((await setCapacity(context.h, { enabled: true, target: limit })).status).toBe(200);
    await until(async () => {
      await context.h.reconciler.tick();
      return mac.containers.size === limit;
    });
    return context;
  }

  test("two runners are each given 4 CPUs of their own and 8 GiB with no swap, and the launch secret stays out of the command line", async () => {
    const { h, c, mac, events, finish } = await limited(2, ["--cpus", "4", "--memory", "8g"]);
    const launches = mac.runnerRuns;
    expect(launches).toHaveLength(2);
    const host = soleHost(h.db)!.id;
    // In the order they were started: the first has slot 0.
    launches.forEach((launch, slot) => {
      const name = launch.argv[4]!;
      const id = launch.argv[8]!.split("=")[1]!;
      expect(launch.argv).toEqual([
        "docker", "run", "--rm", "--name", name, "--platform", "linux/arm64",
        "--label", `running-man.runner=${id}`, "--label", `running-man.host=${host}`, "--label", `running-man.slot=${slot}`,
        "--network", `rm-${id}`,
        "--pids-limit", "4096", "--security-opt", "no-new-privileges", "--cap-drop", "ALL",
        "--cpus", "4", "--cpuset-cpus", ["0-3", "4-7"][slot]!,
        "--memory", "8589934592", "--memory-swap", "8589934592",
        "--entrypoint", "/bin/sh", "-e", "ACTIONS_RUNNER_INPUT_JITCONFIG", "-e", "PYTEST_XDIST_AUTO_NUM_WORKERS", "-e", "PYTHON_CPU_COUNT", "sha256:" + "a".repeat(64), "-c", RUNNER_LAUNCH_SCRIPT, "/home/runner",
      ]);
      // With a CPU limit of 4: the hint, in the child's environment beside the launch secret.
      expect(launch.env).toEqual({ ACTIONS_RUNNER_INPUT_JITCONFIG: `fake-jit-config-for-${name}`, PYTEST_XDIST_AUTO_NUM_WORKERS: "4", PYTHON_CPU_COUNT: "4" });
    });
    // The launch secret is in the two child environments and nowhere else.
    expect(mac.calls.filter((call) => call.env)).toHaveLength(2);
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain("fake-jit-config");
    expect(c.output()).not.toContain("fake-jit-config");
    expect(events.map((e) => e.body).join("\n")).not.toContain("fake-jit-config");
    await finish();
  });

  test("with hints turned off on the host a runner is started without them, limits as set, and the server is told they are off", async () => {
    const { h, mac, finish } = await limited(1, ["--cpus", "4", "--cpu-hints", "off"]);
    const [launch] = mac.runnerRuns;
    const name = launch!.argv[4]!;
    const id = launch!.argv[8]!.split("=")[1]!;
    expect(launch!.argv).toEqual([
      "docker", "run", "--rm", "--name", name, "--platform", "linux/arm64",
      "--label", `running-man.runner=${id}`, "--label", `running-man.host=${soleHost(h.db)!.id}`, "--label", "running-man.slot=0",
      "--network", `rm-${id}`,
      "--pids-limit", "4096", "--security-opt", "no-new-privileges", "--cap-drop", "ALL",
      "--cpus", "4", "--cpuset-cpus", "0-3",
      "--entrypoint", "/bin/sh", "-e", "ACTIONS_RUNNER_INPUT_JITCONFIG", "sha256:" + "a".repeat(64), "-c", RUNNER_LAUNCH_SCRIPT, "/home/runner",
    ]);
    expect(launch!.env).toEqual({ ACTIONS_RUNNER_INPUT_JITCONFIG: `fake-jit-config-for-${name}` });
    mac.elapse(30_000);
    await until(async () => (await view(h)).host!.perRunner?.cpus === 4);
    expect((await view(h)).host!.perRunner).toEqual({ cpus: 4, memoryBytes: null, pidsLimit: 4096, hardened: true, cpuHints: false });
    await finish();
  });

  test("a home the container could not close is said in the worker's log once the runner ends, and changes nothing else", async () => {
    const mac = new FakeMac();
    const { h, c, finish } = await pool(1, mac);
    const first = startOne(h);
    await until(() => mac.containers.size === 1);
    expect(c.output()).not.toContain("writable by group or others");
    mac.exitRunner(0);
    await until(async () => (await runner(h, first.id)).containerRemoved === true);
    // The usual case: the home was closed, nothing is said.
    expect(c.output()).not.toContain("writable by group or others");
    mac.runnerStderr = `${HOME_WRITABLE_MARK}: /home/runner is writable by group or others and could not be changed\n`;
    const second = startOne(h);
    await until(() => mac.containers.size === 1);
    mac.exitRunner(0);
    await until(() => c.output().includes("writable by group or others"));
    expect(c.output()).toContain(`Note: in the container of ${second.name}, /home/runner was writable by group or others and could not be changed`);
    expect(c.output()).not.toContain(`in the container of ${first.name}`);
    await finish();
  });

  test("three runners share no CPU", async () => {
    const { mac, finish } = await limited(3, ["--cpus", "3"]);
    expect(cpusets(mac).sort()).toEqual(["0-2", "3-5", "6-8"]);
    expect(slots(mac).sort()).toEqual(["0", "1", "2"]);
    await finish();
  });

  test("hardening off drops the two confinement flags for runners started afterwards, and nothing else", async () => {
    const context = await pool(1);
    const { h, c, mac, finish } = context;
    expect(await main(["hardening", "off"], c.io)).toBe(EXIT.ok);
    const { id, name } = startOne(h);
    await until(() => mac.containers.size === 1);
    expect(mac.runnerRun!.argv).toEqual([
      "docker", "run", "--rm", "--name", name, "--platform", "linux/arm64",
      "--label", `running-man.runner=${id}`, "--label", `running-man.host=${soleHost(h.db)!.id}`, "--label", "running-man.slot=0",
      "--network", `rm-${id}`, "--pids-limit", "4096",
      "--entrypoint", "/bin/sh", "-e", "ACTIONS_RUNNER_INPUT_JITCONFIG", "sha256:" + "a".repeat(64), "-c", RUNNER_LAUNCH_SCRIPT, "/home/runner",
    ]);
    await finish();
  });

  test("the slot of a runner that ended is given to the next one, and the other keeps its own", async () => {
    const { h, mac, finish } = await limited(2, ["--cpus", "4"]);
    const [first, second] = mac.runnerRuns;
    expect(cpusets(mac)).toEqual(["0-3", "4-7"]);
    /** A runner takes a job, finishes it and ends, as an ephemeral runner does. */
    const finishJob = async (name: string) => {
      h.github.goOnline(name);
      h.github.takeJob(name);
      await h.reconciler.tick();
      h.github.completeJob(name);
      mac.exitRunner(0, name);
    };
    // The first one's job is done; the pool starts another in its place.
    await finishJob(first!.argv[4]!);
    await until(async () => {
      await h.reconciler.tick();
      return mac.runnerRuns.length === 3;
    });
    expect(cpusets(mac)).toEqual(["0-3", "4-7", "0-3"]);
    // And the same for the other slot, while the replacement holds the first.
    await finishJob(second!.argv[4]!);
    await until(async () => {
      await h.reconciler.tick();
      return mac.runnerRuns.length === 4;
    });
    expect(cpusets(mac)).toEqual(["0-3", "4-7", "0-3", "4-7"]);
    expect(slots(mac)).toEqual(["0", "1", "0", "1"]);
    await finish();
  });

  test("--cpus changed from 2 to 4 while a runner is up: the next runner's CPUs do not overlap the ones that runner holds (#77)", async () => {
    const mac = new FakeMac();
    mac.engine.NCPU = 16;
    const { h, c, finish } = await limited(2, ["--cpus", "2"], mac);
    expect(cpusets(mac)).toEqual(["0-1", "2-3"]);
    const [first] = mac.runnerRuns;
    expect(await main(["resources", "--cpus", "4"], c.io)).toBe(EXIT.ok);
    // The runner in slot 0 takes a job and ends; the one in slot 1 stays, on CPUs 2-3, as it was started.
    h.github.goOnline(first!.argv[4]!);
    h.github.takeJob(first!.argv[4]!);
    await h.reconciler.tick();
    h.github.completeJob(first!.argv[4]!);
    mac.exitRunner(0, first!.argv[4]!);
    await until(async () => {
      await h.reconciler.tick();
      return mac.runnerRuns.length === 3;
    });
    // Slot 0 at the new size would be CPUs 0-3, which the runner still up shares. The engine is asked what it holds, and the next is given others.
    expect(cpusets(mac)).toEqual(["0-1", "2-3", "8-11"]);
    expect(slots(mac)).toEqual(["0", "1", "2"]);
    expect(mac.dockerCalls.filter((argv) => argv[1] === "inspect" && argv.includes("{{.Id}}\t{{.HostConfig.CpusetCpus}}")).length).toBeGreaterThan(0);
    await finish();
  });

  test("when the only CPUs nobody holds are past what the engine has, the runner is declined until the older one has ended (#77)", async () => {
    const mac = new FakeMac();
    mac.engine.NCPU = 8;
    const { h, c, finish } = await limited(2, ["--cpus", "2"], mac);
    const [first, second] = mac.runnerRuns;
    expect(await main(["resources", "--cpus", "4"], c.io)).toBe(EXIT.ok);
    const end = async (name: string) => {
      h.github.goOnline(name);
      h.github.takeJob(name);
      await h.reconciler.tick();
      h.github.completeJob(name);
      mac.exitRunner(0, name);
    };
    await end(first!.argv[4]!);
    // Slot 0 would overlap the runner on 2-3, and slot 2 would be CPUs 8-11 of an engine that has 8.
    await until(async () => {
      await h.reconciler.tick();
      return c.output().includes("No CPUs are free for another runner: the next that nobody holds would be CPUs 8-11, and the container engine has 8.");
    });
    expect(mac.runnerRuns).toHaveLength(2);
    // The older runner ends: nothing is held, and the next start is given slot 0 at the new size.
    await end(second!.argv[4]!);
    await until(async () => {
      // The server waits a little longer after each declined start before it asks again.
      h.clock.advance(5_000);
      await h.reconciler.tick();
      return mac.runnerRuns.length >= 3;
    });
    expect(cpusets(mac)[2]).toBe("0-3");
    await finish();
  });

  test("a worker that has just started reads the slots in use from the containers it finds", async () => {
    const h = createHarness({ pollHoldMs: 30 });
    await selectRepo(h);
    const mac = new FakeMac();
    const c = cli(h, mac);
    await main(["pair"], withCode(c.io, await pairingToken(h)));
    await main(["limit", "3"], c.io);
    await main(["resources", "--cpus", "3"], c.io);
    // Started by an earlier worker process, which has gone: it holds slot 0, and this process never chose that.
    const kept = startOne(h);
    h.db.run("UPDATE runners SET state = 'waiting', launch_claimed_at = created_at, github_runner_id = 500 WHERE id = ?", [kept.id]);
    h.github.addForeign(kept.name, "octo/private-repo", 500);
    mac.place({ name: kept.name, runnerId: kept.id, hostId: soleHost(h.db)!.id, slot: "0" });
    // And one that holds slot 2, with slot 1 free between them.
    const other = startOne(h);
    h.db.run("UPDATE runners SET state = 'waiting', launch_claimed_at = created_at, github_runner_id = 501 WHERE id = ?", [other.id]);
    h.github.addForeign(other.name, "octo/private-repo", 501);
    mac.place({ name: other.name, runnerId: other.id, hostId: soleHost(h.db)!.id, slot: "2" });

    const done = main(["run"], c.io);
    await reconciled(h);
    await until(() => c.output().split("Keeping the container that is already running").length === 3);
    const next = startOne(h);
    await until(() => mac.containers.has(next.name));
    expect(mac.runnerRuns).toHaveLength(1);
    expect(flag(mac.runnerRun!.argv, "--cpuset-cpus")).toBe("3-5");
    expect(mac.runnerRun!.argv).toContain("running-man.slot=1");

    // The kept one in slot 0 ends; what is started next takes its place, not a fourth range.
    mac.exitRunner(0, kept.name);
    await until(async () => (await record(h, kept.id)).runner.containerRemoved === true);
    const after = startOne(h);
    await until(() => mac.containers.has(after.name));
    expect(cpusets(mac)).toEqual(["3-5", "0-2"]);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("a start the engine can no longer carry is refused with the reason, and nothing is run", async () => {
    const context = await pool(2);
    const { h, c, mac, finish } = context;
    expect(await main(["resources", "--cpus", "4"], c.io)).toBe(EXIT.ok);
    // The engine was given fewer CPUs after the limits were set.
    mac.engine.NCPU = 6;
    const { id } = startOne(h);
    await until(async () => (await runner(h, id)).state === "failed");
    expect((await runner(h, id)).stateReason).toBe(
      "runner_limits: The host declined: 2 runners at once with 4 CPUs each need 8 CPUs, but the container engine has 6. Lower `running-man-worker limit` or `resources --cpus`, or give the engine more."
    );
    expect(mac.runnerRuns).toHaveLength(0);
    expect(mac.networks.size).toBe(0);
    expect(c.output()).toContain("Declined: 2 runners at once with 4 CPUs each need 8 CPUs");
    // Known before the claim: GitHub was never asked for a registration.
    expect(h.github.jitCalls).toHaveLength(0);
    expect(await runner(h, id)).toMatchObject({ containerRemoved: true });
    await finish();
  });

  test("limits that cannot be read start nothing, rather than being taken for no limits", async () => {
    const context = await pool(1);
    const { h, c, mac, finish } = context;
    writeFileSync(resourcesPath(c.io.home), '{"cpus":"all of them"}');
    const { id } = startOne(h);
    await until(async () => (await runner(h, id)).state === "failed");
    expect((await runner(h, id)).stateReason).toStartWith("runner_limits: The host declined: ");
    expect((await runner(h, id)).stateReason).toContain("does not hold valid runner limits");
    expect(mac.runnerRuns).toHaveLength(0);
    expect(h.github.jitCalls).toHaveLength(0);
    await finish();
  });

  test("a pool whose Mac cannot read its limits never asks GitHub for a registration, however often it tries", async () => {
    const context = await pool(1);
    const { h, c, mac, finish } = context;
    writeFileSync(resourcesPath(c.io.home), "not json");
    expect((await setCapacity(h, { enabled: true, target: 1 })).status).toBe(200);
    const failed = () => h.db.query("SELECT count(*) AS n FROM runners WHERE state = 'failed'").get() as { n: number };
    for (let attempt = 1; attempt <= 3; attempt++) {
      await until(async () => {
        await h.reconciler.tick();
        return failed().n >= attempt;
      });
      // Past the wait the server puts between attempts that fail.
      h.clock.advance(10 * 60 * 1000);
    }
    expect(h.github.jitCalls).toHaveLength(0);
    expect(mac.runnerRuns).toHaveLength(0);
    await finish();
  });

  test("tells the server what each runner is given, with the engine report and when reconciling, and tells it again after a change", async () => {
    const { h, c, mac, events, finish } = await running();
    const bodies = (path: string) => events.filter((e) => e.path.endsWith(path)).map((e) => JSON.parse(e.body));
    const defaults = { cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: true };
    expect(bodies("/reconcile")[0].engine.perRunner).toEqual(defaults);
    await until(() => bodies("/poll").some((p) => p.engine));
    expect(bodies("/poll").find((p) => p.engine).engine.perRunner).toEqual(defaults);
    expect((await view(h)).host!.perRunner).toEqual(defaults);

    await main(["resources", "--cpus", "4", "--memory", "8g"], c.io);
    await main(["hardening", "off"], c.io);
    // The next engine report is due 30 seconds after the last.
    mac.elapse(30_000);
    // With a CPU limit the worker also says whether its runners are given the CPU hints; without one (above) it adds nothing.
    const set = { cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: false, cpuHints: true };
    await until(async () => (await view(h)).host!.perRunner?.cpus === 4);
    expect((await view(h)).host!.perRunner).toEqual(set);
    // Beside it, what every kind of runner on the host reserves together: here one kind, one runner at a time. The
    // harness reads nothing of the machine itself, so the host's own size is said as not measured.
    const reserved = { kinds: [{ method: "docker-container", max: 1, cpus: 4, memoryBytes: 8 * GIB, totalMemoryBytes: 8 * GIB }], hostCpus: null, hostMemoryBytes: null };
    await until(async () => (await view(h)).host!.reserved?.kinds[0]?.cpus === 4);
    expect((await view(h)).host!.reserved).toEqual(reserved);
    expect(bodies("/reconcile")[0].engine.reserved).toEqual({ kinds: [{ method: "docker-container", max: 1, cpus: null, memoryBytes: null, totalMemoryBytes: null }], hostCpus: null, hostMemoryBytes: null });
    // Apart from that one optional part, and the offerings 0.6.0 reports, a poll is what it was before 0.5.1.
    const poll = bodies("/poll").findLast((p) => p.engine);
    expect(Object.keys(poll).sort()).toEqual(["engine", "install", "inventoryOk", "maxRunners", "offerings", "runners", "sessionId", "workerVersion"]);
    // 0.8.0 adds how the worker is installed (009): here by hand, so it cannot replace itself.
    expect(poll.install).toMatchObject({ layout: "manual", selfUpdate: false, reason: "layout_not_managed" });
    // And one more optional part beside it: what every kind of runner here reserves together.
    expect(Object.keys(poll.engine).sort()).toEqual(["errors", "facts", "measuredAgoMs", "perRunner", "reserved"]);
    await finish();
  });

  test("says in the log which user the image runs as, and warns when that is root", async () => {
    const first = await running();
    expect(first.c.output()).toContain(`${DEFAULT_RUNNER_IMAGE} runs as the user "runner", not as root.`);
    await first.finish();
    const mac = new FakeMac();
    mac.imageUser = "";
    const second = await running(mac);
    expect(second.c.output()).toContain(`Warning: ${DEFAULT_RUNNER_IMAGE} is configured to run as root. Hardening takes root's capabilities away in the container.`);
    await second.finish();
  });
});
