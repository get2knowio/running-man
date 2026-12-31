import { describe, expect, test } from "bun:test";
import { createHarness, record, selectRepo, startOne } from "../tests/support";
import { cli, pairingToken, withCode } from "./harness";
import { MAX_RECONCILE_BODY_BYTES } from "../shared/protocol";
import { RUNNER_LABEL_KEY } from "./docker";
import { randomBytes } from "crypto";
import { createWorkerClient } from "./client";
import { loadCredential } from "./credential";
import type { Journal } from "./journal";
import { runLoop } from "./loop";
import { EXIT, main } from "./main";
import { heldTimer, memoryJournal, until } from "./testing";

async function paired() {
  const h = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h);
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  return { h, c };
}

type Paired = Awaited<ReturnType<typeof paired>>["c"];

/**
 * `run` as `main` begins it, with a journal of the test's own: kept in memory, so that
 * nothing here is as slow as a disk, and so that a test can say when an entry is kept.
 */
async function runWith(c: Paired, journal: Journal, onReconciled?: () => void): Promise<number> {
  const state = (await loadCredential(c.io.home, c.io.runner))!;
  await runLoop({
    client: createWorkerClient({ url: state.url, token: state.token, fetch: (url, init) => c.io.fetch!(url, init) }),
    hostId: state.hostId,
    sessionId: randomBytes(16).toString("base64url"),
    journal,
    runner: c.io.runner,
    env: c.io.env,
    processArch: c.io.processArch,
    log: c.io.out,
    signal: c.io.signal,
    delayMs: c.io.delayMs,
    clocks: c.io.clocks,
    wakeEveryMs: c.io.wakeEveryMs,
    onReconciled,
  });
  return EXIT.ok;
}

describe("run and reconciliation", () => {
  test("removes nothing until the server has answered, and a leftover only when told to", async () => {
    const { h, c } = await paired();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const fetch = c.io.fetch!;
    let asked = false;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/reconcile")) {
        asked = true;
        await held;
      }
      return fetch(url, init);
    };
    c.mac.place({ name: "rm-build-mac-leftov", runnerId: "rnr_left" });
    const done = main(["run"], c.io);
    await until(() => asked);
    await Bun.sleep(30);
    expect(c.mac.dockerCalls.filter((call) => call[1] === "rm")).toEqual([]);
    answer();
    await until(() => c.output().includes("Reconciled"));
    // The server has no record of it, so it stays.
    expect(c.mac.containers.size).toBe(1);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("keeps running while Docker is unavailable, and reports no absence as a removal", async () => {
    const { h, c } = await paired();
    c.mac.failures.set("docker", "Cannot connect to the Docker daemon");
    const bodies: any[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.includes("/reconcile")) bodies.push(JSON.parse(init.body as string));
      return fetch(url, init);
    };
    const done = main(["run"], c.io);
    await until(() => bodies.length >= 2);
    expect(bodies[0]).toMatchObject({ inventoryOk: false, containers: [] });
    expect(bodies[1]).toMatchObject({ inventoryOk: false });
    c.mac.failures.clear();
    await until(() => h.db.query("SELECT reconcile_state AS s FROM hosts").get() !== null && c.output().includes("Reconciled"));
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("retries an unreachable server with a growing wait, never in a tight loop", async () => {
    const { c } = await paired();
    let attempts = 0;
    // Every wait is recorded with the attempts made when it was asked for, and ends when the test ends it:
    // no real time is waited for, and none can run out (issue #131).
    const held = heldTimer(() => attempts);
    c.io.delayMs = 1000;
    c.io.timer = held.timer;
    // The middle of the spread: each wait is exactly the one of its place in the row.
    c.io.random = () => 0.5;
    c.io.fetch = async () => {
      attempts += 1;
      throw new Error("connection refused");
    };
    const done = main(["run"], c.io);
    const ROUNDS = 8;
    for (let round = 1; round <= ROUNDS; round++) {
      // The wait is asked for, and while nobody ends it nothing more is asked of the server.
      await until(() => held.waits.length === round);
      expect(attempts).toBe(round);
      if (round < ROUNDS) held.fire();
    }
    // A whole second first, doubling to thirty and staying there; and exactly one attempt before each wait.
    expect(held.waits.map((wait) => wait.ms)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    expect(held.waits.map((wait) => wait.note)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    // Stopped in its wait: the wait was given up, and no attempt followed it.
    expect(held.waits.at(-1)!.state).toBe("cancelled");
    expect(attempts).toBe(ROUNDS);
  });

  test("the waits for an unreachable server are spread, and never outside one second and thirty", async () => {
    // The two ends of the spread: a fifth less and a fifth more, held to the bounds.
    for (const random of [0, 1]) {
      const { c } = await paired();
      let attempts = 0;
      const held = heldTimer();
      c.io.delayMs = 1000;
      c.io.timer = held.timer;
      c.io.random = () => random;
      c.io.fetch = async () => {
        attempts += 1;
        throw new Error("connection refused");
      };
      const done = main(["run"], c.io);
      for (let round = 1; round <= 7; round++) {
        await until(() => held.waits.length === round);
        if (round < 7) held.fire();
      }
      const asked = held.waits.map((wait) => wait.ms);
      expect(asked).toEqual(random === 0 ? [1000, 1600, 3200, 6400, 12_800, 24_000, 24_000] : [1200, 2400, 4800, 9600, 19_200, 30_000, 30_000]);
      c.stop.abort();
      expect(await done).toBe(EXIT.ok);
    }
  });

  /** The worker with one busy runner, and a server that can be made to ask for a reconciliation. */
  async function running(delayMs: number, wakeEveryMs?: number, journal?: Journal) {
    const { h, c } = await paired();
    c.io.delayMs = delayMs;
    c.io.wakeEveryMs = wakeEveryMs;
    /** What was asked, in order, and what `poll` answered. */
    const order: string[] = [];
    const commands: string[] = [];
    /** Runs between the server's answer and the worker's hearing it. */
    const after = { reconcile: () => {}, events: (_body: any): Promise<void> | undefined => undefined, asked: [] as any[] };
    const bodies: any[] = [];
    const fetch = c.io.fetch!;
    const link = { events: true };
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/reconcile")) bodies.push(JSON.parse(init.body as string));
      if (url.endsWith("/events") && !link.events) return new Response("unreachable", { status: 503 });
      order.push(url.split("/").at(-1)!);
      const response = await fetch(url, init);
      if (url.endsWith("/reconcile")) after.reconcile();
      if (url.endsWith("/events")) {
        after.asked.push(JSON.parse(init.body as string));
        await after.events(after.asked.at(-1));
      }
      if (url.endsWith("/poll")) commands.push(((await response.clone().json()) as any).command);
      return response;
    };
    const done = journal ? runWith(c, journal) : main(["run"], c.io);
    await until(() => c.output().includes("Reconciled"));
    const { id, name } = startOne(h);
    await until(() => c.mac.containers.has(name));
    h.github.takeJob(name);
    await until(async () => {
      await h.reconciler.tick();
      const { runner, events } = await record(h, id);
      return runner.state === "busy" && events.some((e: any) => e.type === "container_started");
    });
    const ask = () => h.db.run("UPDATE hosts SET reconcile_state = 'required'");
    return { h, c, id, name, bodies, order, commands, after, link, done, ask };
  }

  test("tells a reconciliation about an outcome it is still trying to deliver", async () => {
    // Slow enough that the outcome is between two attempts when the server asks.
    const { h, c, id, name, bodies, link, done, ask } = await running(200);
    link.events = false;
    c.mac.exitRunner(0, name);
    await until(() => c.output().includes("Runner exited"));
    ask();
    await until(() => bodies.length >= 2);
    expect(c.output()).not.toContain("Cannot report container_exited yet");
    expect(bodies[1].journal[0]).toMatchObject({ runnerId: id, event: { type: "container_exited", exitCode: 0 } });
    link.events = true;
    await until(async () => (await record(h, id)).runner.endedAt !== null);
    expect((await record(h, id)).runner).toMatchObject({ state: "finished", interruption: null });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("a launch whose container appears while the Mac is being listed is not lost sight of", async () => {
    const { h, c } = await paired();
    const run = c.mac.run.bind(c.mac);
    let holding = false;
    let release = () => {};
    let started = () => {};
    const bodies: any[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/reconcile")) bodies.push(JSON.parse(init.body as string));
      return fetch(url, init);
    };
    const appeared = new Promise<void>((resolve) => (started = resolve));
    c.mac.run = async (argv, options) => {
      // The container appears just after the containers were listed without it.
      if (holding && argv[1] === "run" && argv.some((a) => a.startsWith(`${RUNNER_LABEL_KEY}=`))) {
        await new Promise<void>((resolve) => (release = resolve));
        const running = run(argv, options);
        started();
        return running;
      }
      const result = await run(argv, options);
      // Only the listing of every runner's networks, which ends what a reconciliation measures.
      // The isolation probe lists networks too, by its own mark, and is nothing to wait for.
      if (holding && argv[1] === "network" && argv[2] === "ls" && argv.includes(`label=${RUNNER_LABEL_KEY}`)) {
        holding = false;
        release();
        await appeared;
        await Bun.sleep(60);
      }
      return result;
    };
    const done = main(["run"], c.io);
    await until(() => c.output().includes("Reconciled"));
    holding = true;
    const { id, name } = startOne(h);
    await until(() => c.output().includes("Starting the container"));
    h.db.run("UPDATE hosts SET reconcile_state = 'required'");
    await until(() => bodies.length >= 2);
    expect(bodies[1]).toMatchObject({ containers: [], launching: [id] });
    await until(() => h.db.query<{ s: string }, []>("SELECT reconcile_state AS s FROM hosts").get()!.s === "complete");
    expect((await record(h, id)).runner.state).toBe("starting");
    expect(c.mac.containers.has(name)).toBe(true);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("goes on watching a kept container after a wait the engine cut short", async () => {
    const { h, c } = await paired();
    // Launched by an earlier worker process, which has gone.
    const { id, name } = startOne(h);
    h.db.run("UPDATE runners SET state = 'waiting', launch_claimed_at = created_at, github_runner_id = 500 WHERE id = ?", [id]);
    h.github.addForeign(name, "octo/private-repo", 500);
    c.mac.place({ name, runnerId: id });
    const real = c.mac.run.bind(c.mac);
    let waits = 0;
    c.mac.run = async (argv, options) =>
      argv[1] === "wait" && ++waits === 1 ? { exitCode: 1, stdout: "", stderr: "error during connect: EOF" } : real(argv, options);
    const done = main(["run"], c.io);
    await until(() => waits === 2);
    h.github.takeJob(name);
    h.github.completeJob(name);
    c.mac.exitRunner(0, name);
    await until(async () => (await record(h, id)).runner.endedAt !== null);
    expect((await record(h, id)).runner).toMatchObject({ state: "finished", processExitCode: 0, adopted: true });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("Ctrl-C, which also ends the wait, still removes a kept runner and reports it", async () => {
    const { h, c } = await paired();
    const { id, name } = startOne(h);
    h.db.run("UPDATE runners SET state = 'waiting', launch_claimed_at = created_at, github_runner_id = 500 WHERE id = ?", [id]);
    h.github.addForeign(name, "octo/private-repo", 500);
    c.mac.place({ name, runnerId: id });
    const real = c.mac.run.bind(c.mac);
    let waiting = false;
    c.mac.run = async (argv, options) => {
      if (argv[1] !== "wait") return real(argv, options);
      waiting = true;
      await new Promise((resolve) => c.stop.signal.addEventListener("abort", resolve));
      return { exitCode: 130, stdout: "", stderr: "" };
    };
    const done = main(["run"], c.io);
    await until(() => waiting);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(c.mac.containers.has(name)).toBe(false);
    expect((await record(h, id)).runner).toMatchObject({ processExitCode: 137, containerRemoved: true });
  });

  /**
   * A busy runner whose container ends while the Mac is asleep. Which is first afterwards, the
   * account of the sleep or the removal that follows the exit, is for the test to say: each
   * waits here for the other, and neither for a clock.
   */
  async function endedInSleep() {
    // Too seldom to notice by itself: the outcome has to be what makes the worker look.
    const busy = await running(5, 60 * 60_000);
    const { c, id, name, order } = busy;
    const run = c.mac.run.bind(c.mac);
    const gate = () => {
      let open = () => {};
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    };
    /** Held: what the account of the sleep measures first, and the removal of what is left of the runner. */
    const account = gate();
    const removal = gate();
    let asleep = false;
    c.mac.run = async (argv, options) => {
      if (asleep && argv[0] === "uname") await account.opened;
      if (asleep && argv[1] === "ps" && argv.includes(`label=${RUNNER_LABEL_KEY}=${id}`)) await removal.opened;
      return run(argv, options);
    };
    order.length = 0;
    asleep = true;
    c.mac.sleep(3 * 60_000);
    c.mac.exitRunner(137, name);
    return { ...busy, account, removal };
  }

  test("an outcome learnt after a sleep travels with the account of the sleep, never ahead of it", async () => {
    const { h, c, id, bodies, order, after, account, removal, done } = await endedInSleep();
    // The account is given before anything is removed: the exit is all there is to tell.
    after.reconcile = removal.open;
    account.open();
    await until(async () => (await record(h, id)).runner.interruption !== null);
    expect((await record(h, id)).runner.interruption).toMatchObject({ interrupted: true, cause: "mac_sleep" });
    expect(order.filter((path) => path !== "poll")[0]).toBe("reconcile");
    expect(bodies.at(-1)).toMatchObject({ cause: "wake", journal: [{ runnerId: id, event: { type: "container_exited", exitCode: 137 } }] });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("a removal that was over before the account of the sleep was given travels with it too, after the outcome", async () => {
    const { h, c, id, bodies, order, account, removal, done } = await endedInSleep();
    // The Mac is slow to say what is on it: the launch has given up telling by itself and cleaned up.
    removal.open();
    await until(() => c.output().includes("Cannot report cleanup yet"));
    expect(order).not.toContain("events");
    expect(order).not.toContain("reconcile");
    account.open();
    await until(async () => (await record(h, id)).runner.containerRemoved !== null);
    expect((await record(h, id)).runner).toMatchObject({ containerRemoved: true, interruption: { interrupted: true, cause: "mac_sleep" } });
    expect(order.filter((path) => path !== "poll")[0]).toBe("reconcile");
    expect(order).not.toContain("events");
    expect(bodies.at(-1)).toMatchObject({
      cause: "wake",
      journal: [
        { runnerId: id, event: { type: "container_exited", exitCode: 137 } },
        { runnerId: id, event: { type: "cleanup", containerRemoved: true } },
      ],
    });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("a runner that ends while the server is answering has ended, and was not lost", async () => {
    const { h, c, id, name, after, done, ask } = await running(5);
    after.reconcile = () => {
      after.reconcile = () => {};
      h.github.completeJob(name, "failure");
      c.mac.exitRunner(0, name);
    };
    ask();
    await until(async () => (await record(h, id)).runner.endedAt !== null);
    expect((await record(h, id)).runner).toMatchObject({ state: "finished", interruption: null, job: { conclusion: "failure" } });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("a sleep cuts short a reconciliation nobody will answer, and begins another", async () => {
    const { c } = await paired();
    const causes: string[] = [];
    const fetch = c.io.fetch!;
    c.io.wakeEveryMs = 5;
    c.io.fetch = async (url, init) => {
      if (!url.endsWith("/reconcile")) return fetch(url, init);
      causes.push(JSON.parse(init.body as string).cause);
      if (causes.length > 1) return fetch(url, init);
      // The connection died in the sleep, and nothing says so.
      return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    };
    const done = main(["run"], c.io);
    await until(() => causes.length === 1);
    c.mac.sleep(60_000);
    await until(() => c.output().includes("Reconciled"));
    expect(causes).toEqual(["start", "wake"]);
    expect(c.output()).not.toContain("Cannot reach the server");
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("waits between reconciliations that settle nothing", async () => {
    const { c } = await paired();
    c.io.delayMs = 1000;
    // Containers can be listed and networks cannot, so each round ends where it began.
    c.mac.failures.set("docker network ls", "permission denied");
    let rounds = 0;
    // Each wait is recorded with the rounds begun when it was asked for, and ends when the test ends it (issue #131).
    const held = heldTimer(() => rounds);
    c.io.timer = held.timer;
    c.io.random = () => 0.5;
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/reconcile")) rounds += 1;
      return fetch(url, init);
    };
    const done = main(["run"], c.io);
    // The second reconciliation in a row is not waited for; from then on each is, longer every time.
    const ROUNDS = 5;
    for (let wait = 1; wait <= ROUNDS; wait++) {
      await until(() => held.waits.length === wait);
      // Exactly one more round was begun before this wait, and none while the one before it was open.
      expect(rounds).toBe(wait + 1);
      if (wait < ROUNDS) held.fire();
    }
    expect(held.waits.map((wait) => wait.ms)).toEqual([1000, 2000, 4000, 8000, 16_000]);
    expect(held.waits.map((wait) => wait.note)).toEqual([2, 3, 4, 5, 6]);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(rounds).toBe(ROUNDS + 1);
  });

  test("a check begun before a reconciliation is made again, not passed off as one made since", async () => {
    const { h, c } = await paired();
    const real = c.mac.run.bind(c.mac);
    let release = () => {};
    let holding = false;
    const checks: any[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/checks")) checks.push(JSON.parse(init.body as string));
      return fetch(url, init);
    };
    c.mac.run = async (argv, options) => {
      const result = await real(argv, options);
      if (argv[1] === "image" && !holding) {
        holding = true;
        await new Promise<void>((resolve) => (release = resolve));
      }
      return result;
    };
    const done = main(["run"], c.io);
    await until(() => holding);
    const next = "sha256:" + "d".repeat(64);
    c.mac.imageId = next;
    h.db.run("UPDATE hosts SET reconcile_state = 'required'");
    await until(() => c.output().split("Reconciled").length > 2);
    release();
    await until(() => checks.length > 0);
    expect(checks[0].verification.image.id).toBe(next);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("knows how a kept container ended even if that was before the server heard that it was kept", async () => {
    const { h, c } = await paired();
    const { id, name } = startOne(h);
    h.db.run("UPDATE runners SET state = 'waiting', launch_claimed_at = created_at, github_runner_id = 500 WHERE id = ?", [id]);
    h.github.addForeign(name, "octo/private-repo", 500);
    c.mac.place({ name, runnerId: id });
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/events") && String(init.body).includes("adopted")) c.mac.exitRunner(3, name);
      return fetch(url, init);
    };
    const done = main(["run"], c.io);
    await until(async () => (await record(h, id)).runner.endedAt !== null);
    expect((await record(h, id)).runner.processExitCode).toBe(3);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("a journal too large for one request does not keep the Mac from reconciling", async () => {
    const { c } = await paired();
    // Held in memory: how long this takes is then not a matter of how fast a disk rewrites a file.
    const journal = memoryJournal();
    for (let i = 0; i < 180; i++) {
      await journal.append(`rnr_gone${i}`, { type: "start_failed", reason: "no space left on device ".repeat(20).slice(0, 400) }, i);
    }
    expect(Buffer.byteLength(JSON.stringify(journal.entries()))).toBeGreaterThan(MAX_RECONCILE_BODY_BYTES);
    const sizes: number[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/reconcile")) sizes.push(String(init.body).length);
      return fetch(url, init);
    };
    const reconciled = Promise.withResolvers<void>();
    const done = runWith(c, journal, reconciled.resolve);
    await reconciled.promise;
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThan(MAX_RECONCILE_BODY_BYTES);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(journal.entries()).toHaveLength(0);
  });

  test("a cleanup asked for while the launch is still saying how it ended is not forgotten", async () => {
    const { h, c, id, name, after, order, commands, done } = await running(5);
    c.mac.stuck = true;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // The server has the report; its answer is on the way.
    after.events = (body) => (body.type === "cleanup" && !body.containerRemoved ? held : undefined);
    await h.operator("POST", `/api/runners/${id}/stop`, { confirmBusy: true });
    // The runner's own container: the isolation probe has removed one of its own before this.
    const container = c.mac.containers.get(name)!;
    await until(() => c.mac.dockerCalls.some((call) => call[1] === "rm" && call.at(-1) === container.id));
    container.exit(137);
    await until(async () => (await record(h, id)).runner.containerRemoved === false);
    // A report that hangs does not keep the worker from polling.
    const polls = () => order.filter((path) => path === "poll").length;
    const before = polls();
    await until(() => polls() > before + 3);
    c.mac.stuck = false;
    await h.operator("POST", `/api/runners/${id}/cleanup`, {});
    await until(() => commands.includes("cleanup"));
    release();
    await until(async () => (await record(h, id)).runner.containerRemoved === true);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("an outcome that is still being kept when the worker next looks is left to whoever learnt it, and the polling goes on", async () => {
    // Its entry is in the journal from the moment it is given, and is held here before it is kept.
    const journal = memoryJournal();
    const append = journal.append;
    let keep = () => {};
    const kept = new Promise<void>((resolve) => (keep = resolve));
    let keeping = false;
    journal.append = async (runnerId, event, at) => {
      const entry = await append(runnerId, event, at);
      if (event.type === "container_exited") {
        keeping = true;
        await kept;
      }
      return entry;
    };
    const { h, c, id, name, after, order, done } = await running(5, undefined, journal);
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    // The server has the report; its answer is on the way.
    after.events = (body) => (body.type === "container_exited" ? answered : undefined);
    const polls = () => order.filter((path) => path === "poll").length;
    const more = async () => {
      const before = polls();
      await until(() => polls() > before + 3);
    };
    h.github.completeJob(name);
    c.mac.exitRunner(0, name);
    await until(() => keeping);
    // Taken up by the loop meanwhile, its answer would be waited for there, and nothing asked of the server.
    await more();
    keep();
    await until(() => after.asked.some((body) => body.type === "container_exited"));
    await more();
    expect(after.asked.filter((body) => body.type === "container_exited")).toHaveLength(1);
    answer();
    await until(async () => (await record(h, id)).runner.containerRemoved === true);
    expect((await record(h, id)).runner).toMatchObject({ state: "finished", processExitCode: 0 });
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(journal.entries()).toHaveLength(0);
  });

  test("a check asked for while the last one is being delivered is made, not dropped", async () => {
    const { h, c } = await paired();
    const checks: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let commands = 0;
    /** Of the commands, how many the worker had dealt with when it last polled. */
    let handled = 0;
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/poll")) handled = commands;
      const response = await fetch(url, init);
      if (url.endsWith("/poll") && ((await response.clone().json()) as any).command === "check") commands++;
      if (url.endsWith("/checks")) {
        checks.push(JSON.parse(init.body as string).verification.image.id);
        // The server has it; its answer is on the way.
        if (checks.length === 1) await held;
      }
      return response;
    };
    const done = main(["run"], c.io);
    await until(() => checks.length === 1);
    const next = "sha256:" + "d".repeat(64);
    c.mac.imageId = next;
    h.db.run("UPDATE hosts SET check_requested_at = ?", [h.clock.now()]);
    await until(() => handled === 2);
    release();
    // The server's clock stands still, so it does not ask a third time.
    await until(() => checks.length === 2);
    expect(checks[1]).toBe(next);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });
});
