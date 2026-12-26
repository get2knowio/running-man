/** A real server app over an in-memory database, a fake GitHub and a manual clock. */
import { generateKeyPairSync } from "crypto";
import { loadConfig, type Env } from "../src/config";
import { launchRunner } from "../src/core/start";
import { getPairedHost } from "../src/db/hosts";
import { getSettings } from "../src/db/settings";
import { createLogger } from "../src/core/log";
import { openDatabase } from "../src/db/schema";
import { createCredentialStore } from "../src/github/credentials";
import { FAKE_INSTALLATION, FakeGitHub } from "../src/github/fake";
import { createApp, type AppDeps } from "../src/server";
import { nativeFacts } from "../shared/verification.fixtures";
import type { Snapshot } from "../shared/snapshot";

export const APP_URL = "https://rm.example.com";

export class FakeClock {
  time = 1_700_000_000_000;
  now = () => this.time;
  advance(ms: number) {
    this.time += ms;
  }
}

export interface HarnessOptions {
  env?: Env;
  db?: AppDeps["db"];
  github?: FakeGitHub;
  clock?: FakeClock;
  connected?: boolean;
  pollHoldMs?: number;
  pingMs?: number;
  fetch?: AppDeps["fetch"];
  usageSources?: AppDeps["usageSources"];
  usageFetch?: AppDeps["usageFetch"];
  /** What GitHub answers the App's own questions about an installation. */
  credentialFetch?: (url: string) => Promise<Response>;
}

export const { privateKey: TEST_PRIVATE_KEY } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

export function createHarness(options: HarnessOptions = {}) {
  const config = loadConfig({ APP_URL, APP_SECRET: "test-secret", FORWARD_AUTH_ENABLED: "true", ...options.env });
  const db = options.db ?? openDatabase(":memory:");
  const clock = options.clock ?? new FakeClock();
  const github = options.github ?? new FakeGitHub();
  github.now = clock.now;
  const logs: string[] = [];
  const credentials = createCredentialStore({
    db,
    appSecret: config.appSecret,
    clock,
    fetch: async (url) => (options.credentialFetch ? options.credentialFetch(String(url)) : Response.json({ account: { login: "octo" } })),
  });
  if (options.connected !== false) {
    credentials.saveApp("42", "running-man-test", TEST_PRIVATE_KEY);
    credentials.saveInstallation(7, "octo");
  }
  github.inUse = () => credentials.installationId() ?? FAKE_INSTALLATION;
  const server = createApp({
    config,
    db,
    clock,
    github,
    credentials,
    log: createLogger("debug", (line) => logs.push(line)),
    pollHoldMs: options.pollHoldMs ?? 0,
    pingMs: options.pingMs,
    frontendDist: "/nonexistent",
    fetch: options.fetch,
    usageSources: options.usageSources,
    // Nothing in a test reaches the network: a usage address answers only when the test supplies one.
    usageFetch: options.usageFetch ?? (async () => Promise.reject(new Error("no network in tests"))),
  });
  const { app } = server;

  async function operator(method: string, path: string, body?: unknown, user = "alice"): Promise<Response> {
    return app.request(path, {
      method,
      headers: { "Remote-User": user, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  function worker(path: string, body: unknown, token?: string, headers: Record<string, string> = {}): Promise<Response> {
    return Promise.resolve(
      app.request(`/worker/v1${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    );
  }

  const json = async (response: Response | Promise<Response>): Promise<any> => (await response).json();

  return { ...server, config, db, clock, github, credentials, logs, operator, worker, json };
}

export type Harness = ReturnType<typeof createHarness>;

export const hostDescription = {
  displayName: "Build Mac",
  hardwareIdHash: "c".repeat(64),
  model: "Mac14,12",
  chip: "Apple M2",
  osVersion: "15.1",
  hwArch: "arm64",
  workerVersion: "0.4.0",
};

/** The one worker process these helpers speak for. */
export const SESSION = "test-worker-session-0001";

export async function selectRepo(h: Harness, repoId = 1) {
  const res = await h.operator("PUT", "/api/github/repo", { repoId });
  if (res.status !== 200) throw new Error(`select repo failed: ${res.status}`);
}

export async function pairHost(
  h: Harness,
  options: { handshake?: boolean } = {}
): Promise<{ hostId: string; token: string }> {
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  const { code } = JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString());
  const paired = await h.json(h.worker("/pair", { code, host: hostDescription }));
  // As a current worker does on starting: reconcile, then pass the preflight.
  if (options.handshake !== false) await handshake(h, paired.token);
  return paired;
}

export interface MacState {
  maxRunners?: number;
  /** Runner ids with a running container. */
  running?: string[];
  /** Runner ids being launched. */
  launching?: string[];
}

/** A current worker's reconcile exchange, with a Mac that does everything it is told. */
export async function reconcileMac(h: Harness, token: string, mac: MacState = {}) {
  const containers = (mac.running ?? []).map((runnerId) => ({ runnerId, containerId: `c-${runnerId}`, state: "running", hostLabel: null }));
  const { host, engine } = nativeFacts();
  const response = await h.json(
    h.worker(
      "/reconcile",
      {
        workerVersion: "0.4.0",
        sessionId: SESSION,
        cause: "server_requested",
        gapMs: 0,
        maxRunners: mac.maxRunners ?? 1,
        host,
        engine: { facts: engine, errors: [] },
        inventoryOk: true,
        containers,
        networks: [],
        launching: mac.launching ?? [],
        journal: [],
      },
      token
    )
  );
  if (!response.reconciliationId) throw new Error(`reconcile failed: ${JSON.stringify(response)}`);
  const removed = response.decisions.filter((d: any) => d.action === "remove").map((d: any) => d.runnerId);
  const result = await h.worker(
    `/reconcile/${response.reconciliationId}/result`,
    {
      removed: removed.map((runnerId: string) => ({ runnerId, removed: true })),
      inventoryOk: true,
      containers: containers.filter((c) => !removed.includes(c.runnerId)),
      networks: [],
    },
    token
  );
  if (result.status !== 204) throw new Error(`reconcile result failed: ${result.status}`);
  return response;
}

/** Without `isolation`, as a worker that does not measure it. */
export const checkImage = (h: Harness, token: string, imageRef: string, facts = nativeFacts(imageRef), isolation?: unknown) =>
  h.worker("/checks", { imageRef, verification: facts, trigger: "requested", ...(isolation === undefined ? {} : { isolation }) }, token);

/** Answers `resync` and `check` until the server has something else to say. */
async function settle(h: Harness, token: string, body: Record<string, unknown>, mac: MacState): Promise<any> {
  for (let round = 0; ; round++) {
    const command = await h.json(h.worker("/poll", body, token));
    if (round > 3) return command;
    if (command.command === "resync") await reconcileMac(h, token, mac);
    else if (command.command === "check") await checkImage(h, token, command.imageRef);
    else return command;
  }
}

export async function handshake(h: Harness, token: string) {
  await reconcileMac(h, token);
  const { runnerImage } = getSettings(h.db);
  await checkImage(h, token, runnerImage);
}

export async function ready(options: HarnessOptions = {}) {
  const h = createHarness(options);
  await selectRepo(h);
  const host = await pairHost(h);
  return { h, ...host };
}

export const poll = (h: Harness, token: string, active?: { runnerId: string; container: "running" | "absent" }) =>
  settle(h, token, { workerVersion: "0.4.0", sessionId: SESSION, active }, {
    running: active?.container === "running" ? [active.runnerId] : [],
    launching: active?.container === "absent" ? [active.runnerId] : [],
  });

/**
 * One runner of a pool that was never started, so nothing replaces or retires
 * it: the single-runner lifecycle on its own.
 */
export function startOne(h: Harness) {
  const host = getPairedHost(h.db);
  if (!host) throw new Error("no paired host");
  return launchRunner(h.core, host, "operator");
}

/** Start a runner and deliver it to the worker. */
export async function startAndDeliver(h: Harness, token: string) {
  // What the access refresh would have found before the pool launched anything.
  await h.core.access.refreshIfStale();
  startOne(h);
  const command = await poll(h, token);
  if (command.command !== "start") throw new Error(`expected start, got ${command.command}`);
  return command.runner as { id: string; name: string; launchId: string; imageRef: string; labels: string[] };
}

export const claim = (h: Harness, token: string, runner: { id: string; launchId: string; imageRef: string }, facts = nativeFacts(runner.imageRef)) =>
  h.worker(`/runners/${runner.id}/claim`, { sessionId: SESSION, launchId: runner.launchId, verification: facts }, token);

export const report = (h: Harness, token: string, runnerId: string, event: unknown) =>
  h.worker(`/runners/${runnerId}/events`, event, token);

/** Start, claim and report the container as started. */
export async function launch(h: Harness, token: string) {
  const runner = await startAndDeliver(h, token);
  const res = await claim(h, token, runner);
  if (res.status !== 200) throw new Error(`claim failed: ${res.status}`);
  await report(h, token, runner.id, { type: "container_started", containerId: "abc123" });
  return runner;
}

export const record = (h: Harness, runnerId: string) => h.json(h.operator("GET", `/api/runners/${runnerId}`));

export const setCapacity = (h: Harness, body: { enabled?: boolean; target?: number }) => h.operator("PUT", "/api/capacity", body);

/** A poll as a current worker sends it: its limit and what `docker ps` shows. */
export const pollMac = (h: Harness, token: string, maxRunners = 1, running: string[] = [], extra: Record<string, unknown> = {}) =>
  settle(
    h,
    token,
    {
      workerVersion: "0.4.0",
      sessionId: SESSION,
      maxRunners,
      inventoryOk: true,
      runners: running.map((runnerId) => ({ runnerId, container: "running" })),
      ...extra,
    },
    { maxRunners, running }
  );

/** Enables the pool and lets the control step act. */
export async function enable(h: Harness, token: string, target = 1, maxRunners = Math.max(target, 1)) {
  await pollMac(h, token, maxRunners);
  const res = await setCapacity(h, { enabled: true, target });
  if (res.status !== 200) throw new Error(`enable failed: ${res.status} ${await res.text()}`);
  await h.reconciler.tick();
}

/** Takes every waiting start command to a running, online runner. */
export async function bringUp(h: Harness, token: string, maxRunners = 1, options: { online?: boolean } = {}) {
  const up: Array<{ id: string; name: string; launchId: string; imageRef: string }> = [];
  for (;;) {
    const command = await pollMac(h, token, maxRunners, up.map((r) => r.id));
    if (command.command !== "start") break;
    const runner = command.runner;
    const res = await claim(h, token, runner);
    if (res.status !== 200) throw new Error(`claim failed: ${res.status}`);
    await report(h, token, runner.id, { type: "container_started", containerId: `c-${runner.id}` });
    if (options.online !== false) h.github.goOnline(runner.name);
    up.push(runner);
  }
  await h.reconciler.tick();
  return up;
}

export const view = async (h: Harness) => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
