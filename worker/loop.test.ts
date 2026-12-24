import { describe, expect, test } from "bun:test";
import { mkdirSync } from "fs";
import { join } from "path";
import { createHarness, record, selectRepo, type Harness } from "../tests/support";
import { cli, pairingToken } from "./harness";
import { EXIT, main } from "./main";
import { loadLastContact, loadState } from "./state";
import { FakeMac, until } from "./testing";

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
  const finish = async () => {
    c.stop.abort();
    return done;
  };
  return { h, c, mac, events, done, finish };
}

async function start(h: Harness): Promise<string> {
  const res = await h.operator("POST", "/api/runners", {});
  expect(res.status).toBe(201);
  return (await h.json(res)).runner.id;
}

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
    const token = (await loadState(c.io.home))!.token;
    expect(c.output()).not.toContain(token);
    for (const argv of mac.dockerCalls) {
      for (const flag of ["--privileged", "--volume", "--mount", "-v"]) expect(argv).not.toContain(flag);
      expect(argv.join(" ")).not.toContain("docker.sock");
      expect(argv.join(" ")).not.toContain(token);
    }
  });

  test("claims after a failed local check so the server records the refusal", async () => {
    const mac = new FakeMac();
    mac.engine.Architecture = "x86_64";
    const { h, c, finish } = await running(mac);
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
    await until(() => mac.dockerCalls.some((call) => call[1] === "rm"));
    // The runner process ends but the container stays behind.
    const container = [...mac.containers.values()][0]!;
    container.exit(137);
    await until(async () => (await runner(h, id)).containerRemoved === false);
    mac.stuck = false;
    await h.operator("POST", `/api/runners/${id}/cleanup`, {});
    await until(async () => (await runner(h, id)).containerRemoved === true);
    expect(mac.containers.size).toBe(0);
    await finish();
  });

  test("removes containers left over from an earlier run at startup", async () => {
    const mac = new FakeMac();
    void mac.run(["docker", "run", "--rm", "--name", "rm-old-abcdef", "--label", "running-man.runner=rnr_old", "img"]);
    const { c, finish } = await running(mac);
    await until(() => mac.containers.size === 0);
    await finish();
    expect(c.output()).toContain("leftover container of rnr_old");
  });

  test("stops with an explanation once the Mac is unpaired", async () => {
    const { h, c, done } = await running();
    await h.operator("DELETE", "/api/host");
    expect(await done).toBe(EXIT.error);
    expect(c.output()).toContain("unpair");
  });

  test("runs a start that arrives while the previous launch is still winding down", async () => {
    const mac = new FakeMac();
    mac.images["ghcr.io/actions/actions-runner:latest"]!.local = null;
    const run = mac.run.bind(mac);
    let finishPull = () => {};
    const pulled = new Promise<void>((resolve) => (finishPull = resolve));
    mac.run = async (argv, options) => {
      if (argv[1] === "pull") await pulled;
      return run(argv, options);
    };
    const { h, c, finish } = await running(mac);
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
    // Long enough for a poll that says the container is running to be held.
    await Bun.sleep(60);
    h.github.completeJob(name);
    mac.exitRunner(0);
    await until(async () => (await runner(h, id)).containerRemoved === true);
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
