import { describe, expect, test } from "bun:test";
import { mkdirSync } from "fs";
import { join } from "path";
import { createHarness, record, selectRepo, setCapacity, startOne, view, type Harness } from "../tests/support";
import { cli, pairingToken } from "./harness";
import { EXIT, main } from "./main";
import { getPairedHost } from "../src/db/hosts";
import { launchGate } from "../src/core/reconcile";
import { loadLastContact, loadLastIsolation, loadState } from "./state";
import { FakeMac, until } from "./testing";

/** Until the worker has reconciled and passed the preflight, nothing may be started. */
const reconciled = (h: Harness) =>
  until(() => {
    const host = getPairedHost(h.db)!;
    return launchGate(h.core, host) === null;
  });

/** A paired worker running its loop against the in-process server. */
async function running(mac = new FakeMac()) {
  const h = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h, mac);
  await main(["pair", await pairingToken(h)], c.io);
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
      `running-man.host=${getPairedHost(h.db)!.id}`,
      "--network",
      `rm-${id}`,
      "-e",
      "ACTIONS_RUNNER_INPUT_JITCONFIG",
      "sha256:" + "a".repeat(64),
      "/home/runner/run.sh",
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
    await h.operator("DELETE", "/api/host");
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
    mac.images["ghcr.io/actions/actions-runner:latest"]!.local = null;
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
    await main(["pair", await pairingToken(h)], c.io);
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
    await main(["pair", await pairingToken(h)], c.io);
    let polls = 0;
    c.io.delayMs = 1000;
    c.io.fetch = async () => {
      // A hot loop would never let the timer below fire.
      if (++polls > 50) c.stop.abort();
      return new Response("<html>Sign in</html>");
    };
    const done = main(["run"], c.io);
    // From the first answer on: how long the worker takes to get that far is not what is measured.
    await until(() => polls === 1);
    await Bun.sleep(50);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(polls).toBe(1);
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
        "--label", `running-man.host=${getPairedHost(h.db)!.id}`,
        "--network", `rm-${id}`, "-e", "ACTIONS_RUNNER_INPUT_JITCONFIG", "sha256:" + "a".repeat(64), "/home/runner/run.sh",
      ]);
      expect(launch.env).toEqual({ ACTIONS_RUNNER_INPUT_JITCONFIG: `fake-jit-config-for-${name}` });
      expect(mac.dockerCalls).toContainEqual(["docker", "network", "create", "--label", `running-man.runner=${id}`, `rm-${id}`]);
    }
    expect(new Set(launches.map((l) => l.argv[12])).size).toBe(2);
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
      if (argv[1] === "run" && argv.includes("--entrypoint")) {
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
