/**
 * Stopping while idle: no runner, and the worker waiting in a poll that the
 * server holds. Over real loopback HTTP with the real `fetch`, because what
 * matters is that the request under way is given up, not waited for.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { launchGate } from "../../src/core/reconcile";
import { main, EXIT, type Io } from "../../worker/main";
import { FakeMac, until } from "../../worker/testing";
import { createHarness, type Harness, soleHost } from "../support";

/** Far longer than the test may take: a stop that waited for the poll would be seen. */
const HOLD_MS = 60_000;
/** Generous for a loaded machine, and a small part of the hold. */
const PROMPT_MS = 5_000;

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A paired worker, idle, with its poll being held by the server. */
async function idleInHeldPoll() {
  let h: Harness | null = null;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 120, fetch: (request) => h!.app.fetch(request) });
  cleanups.push(() => server.stop(true));
  h = createHarness({ env: { WORKER_URL: `http://127.0.0.1:${server.port}` }, pollHoldMs: HOLD_MS });
  const harness = h;

  const home = mkdtempSync(join(tmpdir(), "rm-stop-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const out: string[] = [];
  const stop = new AbortController();
  cleanups.push(() => stop.abort());
  /** Polls sent and not yet answered. */
  let held = 0;
  const io: Io = {
    runner: new FakeMac(),
    env: {},
    processArch: "arm64",
    home,
    out: (line) => out.push(line),
    err: (line) => out.push(line),
    signal: stop.signal,
    delayMs: 5,
    // The real fetch, only counted.
    fetch: async (url, init) => {
      const poll = new URL(url).pathname.endsWith("/poll");
      if (poll) held++;
      try {
        return await fetch(url, init);
      } finally {
        if (poll) held--;
      }
    },
  };

  expect((await harness.operator("PUT", "/api/github/repo", { repoId: 1 })).status).toBe(200);
  const offer = await harness.json(harness.operator("POST", "/api/pairing", {}));
  // The dashboard's command holds no token (009): the worker reads it at its prompt, here from the offer.
  const argv = offer.command.split(" ").slice(1);
  expect(await main(argv, { ...io, readCode: async () => offer.token })).toBe(EXIT.ok);
  const done = main(["run"], io);

  // Reconciled and checked: nothing is left for the server to say, so the next poll is held.
  await until(() => {
    const host = soleHost(harness.db);
    return host !== null && launchGate(harness.core, host) === null && host.checkRequestedAt === null && held === 1;
  }, 10_000);
  return { stop, done, out };
}

describe("stopping while idle in a held poll", () => {
  test("Ctrl-C or SIGTERM ends `run` at once: the poll under way is given up, not waited for", async () => {
    const { stop, done, out } = await idleInHeldPoll();
    const started = performance.now();
    // What the handlers for SIGINT, SIGTERM and SIGHUP do.
    stop.abort();
    expect(await done).toBe(EXIT.ok);
    expect(performance.now() - started).toBeLessThan(PROMPT_MS);
    expect(out.at(-1)).toBe("Stopped.");
  }, 30_000);
});
