/** A real server app over an in-memory database, a fake GitHub and a manual clock. */
import { generateKeyPairSync } from "crypto";
import { loadConfig, type Env } from "../src/config";
import { launchRunner } from "../src/core/start";
import { listActiveHosts, type Host } from "../src/db/hosts";
import { primaryOffering } from "../src/core/offerings";
import { knownOffering, LINUX_ARM64, LINUX_X64 } from "../shared/offerings";
import { getSettings } from "../src/db/settings";
import { createLogger } from "../src/core/log";
import { openDatabase } from "../src/db/schema";
import { createCredentialStore } from "../src/github/credentials";
import { FAKE_INSTALLATION, FakeGitHub } from "../src/github/fake";
import { createApp, type AppDeps } from "../src/server";
import { linuxFacts, nativeFacts } from "../shared/verification.fixtures";
import type { CapacityView, ContactEpisode, CountsView, HostView, Snapshot, Unrecognised } from "../shared/snapshot";
import type { Facts } from "../shared/verification";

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
  /** The version floor for worker updates this server's release sets; left out, the release's own. */
  updateFloor?: string | null;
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
  // Installations the fake lists without naming an App are the first App's.
  github.primaryAppRef = () => credentials.apps()[0]?.id;
  const server = createApp({
    config,
    db,
    clock,
    github,
    credentials,
    // The stand-in answers for scale sets too. Without `SCALE_SETS` in `env` the server never looks at it.
    scaleSetPort: github,
    log: createLogger("debug", (line) => logs.push(line)),
    pollHoldMs: options.pollHoldMs ?? 0,
    pingMs: options.pingMs,
    frontendDist: "/nonexistent",
    fetch: options.fetch,
    usageSources: options.usageSources,
    ...(options.updateFloor !== undefined ? { updateFloor: options.updateFloor } : {}),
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

/** The one worker process these helpers speak for, unless a host was paired with `pairHosts`. */
export const SESSION = "test-worker-session-0001";

/**
 * What a stand-in worker is: the machine it describes at pairing, what it measures, and what it
 * reports that it offers. `offerings: null` is a worker older than 0.6.0, which reports none.
 */
export interface StandIn {
  description: Record<string, unknown>;
  session: string;
  workerVersion: string;
  /** What it measures for an image. */
  facts: (imageRef?: string) => Facts;
  /** The set it reports in every poll; null for a worker that reports none. */
  offerings: Array<Record<string, unknown>> | null;
}

/** The stand-in the single-host suites have always used: a Mac whose worker predates 0.6.0. */
const OLDER_MAC: StandIn = {
  description: hostDescription,
  session: SESSION,
  workerVersion: "0.4.0",
  facts: (imageRef) => nativeFacts(imageRef),
  offerings: null,
};

const standIns = new Map<string, StandIn>();
/** The stand-in behind a host token; the older Mac for a host paired without one. */
const standIn = (token: string): StandIn => standIns.get(token) ?? OLDER_MAC;

export type StandInKind = "mac" | "linux-arm64" | "linux-x64";

/** A 0.6.0 worker on the given kind of machine, reporting the one offering that machine can run natively. */
export function standInOf(kind: StandInKind, index: number): StandIn {
  const arch = kind === "linux-x64" ? "x64" : "arm64";
  const offering = { os: "linux", arch, method: "docker-container", measuredAgoMs: 0, evidence: { "uname -m": arch === "x64" ? "x86_64" : "arm64" } };
  const digit = (index % 16).toString(16);
  const hardwareIdHash = `${digit}${kind === "mac" ? "a" : kind === "linux-arm64" ? "b" : "d"}`.repeat(32);
  if (kind === "mac") {
    return {
      description: { ...hostDescription, displayName: `Mac ${index + 1}`, hardwareIdHash, workerVersion: "0.6.0", os: "darwin" },
      session: `standin-session-mac-${index}-0001`,
      workerVersion: "0.6.0",
      facts: (imageRef) => nativeFacts(imageRef),
      offerings: [offering],
    };
  }
  return {
    description: {
      displayName: `Linux ${arch} ${index + 1}`,
      hardwareIdHash,
      model: "server",
      chip: arch === "x64" ? "x86_64" : "aarch64",
      osVersion: "Debian 12",
      hwArch: arch === "x64" ? "x86_64" : "aarch64",
      workerVersion: "0.6.0",
      os: "linux",
    },
    session: `standin-session-${kind}-${index}-0001`,
    workerVersion: "0.6.0",
    facts: (imageRef) => linuxFacts(arch, imageRef),
    offerings: [offering],
  };
}

/** The offering a stand-in reports; Linux ARM64 in a container for one that reports none. */
export const offeringOfStandIn = (token: string): string => {
  const first = standIn(token).offerings?.[0];
  return first ? `${first.os}/${first.arch}/${first.method}` : LINUX_ARM64;
};

/** The one host that is paired. For suites that are about a single host. */
export function soleHost(db: AppDeps["db"]): Host | null {
  const hosts = listActiveHosts(db);
  if (hosts.length > 1) throw new Error("more than one host is paired: name the one you mean");
  return hosts[0] ?? null;
}

const NO_HOST = "host_none";
const offeringSegment = (h: Harness, hostId: string | undefined) =>
  (hostId ? primaryOffering(h.db, hostId) : LINUX_ARM64).split("/").map(encodeURIComponent).join("/");

/** The routes of the one paired host (or of the host named). With no host they name one that does not exist. */
export const hostPath = (h: Harness, hostId = soleHost(h.db)?.id) => `/api/hosts/${hostId ?? NO_HOST}`;
export const revokePath = (h: Harness, hostId = soleHost(h.db)?.id) => `${hostPath(h, hostId)}/revoke`;
export const evidencePath = (h: Harness, hostId = soleHost(h.db)?.id) => `${hostPath(h, hostId)}/evidence`;
export const capacityPath = (h: Harness, hostId = soleHost(h.db)?.id, offering?: string) =>
  `${hostPath(h, hostId)}/offerings/${offering ? offering.split("/").map(encodeURIComponent).join("/") : offeringSegment(h, hostId)}/capacity`;
export const retryPath = (h: Harness, hostId = soleHost(h.db)?.id, offering?: string) =>
  `${hostPath(h, hostId)}/offerings/${offering ? offering.split("/").map(encodeURIComponent).join("/") : offeringSegment(h, hostId)}/retry`;

export async function selectRepo(h: Harness, repoId = 1) {
  const res = await h.operator("PUT", "/api/github/repo", { repoId });
  if (res.status !== 200) throw new Error(`select repo failed: ${res.status}`);
}

export async function pairHost(
  h: Harness,
  options: { handshake?: boolean; standIn?: StandIn; name?: string; deploymentLabel?: string; extraLabels?: string[] } = {}
): Promise<{ hostId: string; token: string }> {
  const { name, deploymentLabel, extraLabels } = options;
  const offer = await h.json(h.operator("POST", "/api/pairing", { ...(name ? { name } : {}), ...(deploymentLabel ? { deploymentLabel } : {}), ...(extraLabels ? { extraLabels } : {}) }));
  if (!offer.token) throw new Error(`pairing was not offered: ${JSON.stringify(offer)}`);
  const { code } = JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString());
  const paired = await h.json(h.worker("/pair", { code, host: (options.standIn ?? OLDER_MAC).description }));
  if (!paired.token) throw new Error(`pairing failed: ${JSON.stringify(paired)}`);
  if (options.standIn) standIns.set(paired.token, options.standIn);
  // As a current worker does on starting: reconcile, then pass the preflight.
  if (options.handshake !== false) await handshake(h, paired.token);
  return paired;
}

export interface PairedStandIn {
  hostId: string;
  token: string;
  name: string;
  deploymentLabel: string;
  kind: StandInKind;
  offering: string;
}

/**
 * Pairs N hosts, each with its own stand-in worker: its own machine, session, measurements and
 * reported offering. Each reconciles and passes its check, as a 0.6.0 worker does on starting.
 */
export async function pairHosts(h: Harness, kinds: StandInKind[], options: { handshake?: boolean } = {}): Promise<PairedStandIn[]> {
  const paired: PairedStandIn[] = [];
  for (const [index, kind] of kinds.entries()) {
    const name = `host-${String.fromCharCode(97 + index)}`;
    const deploymentLabel = `rm-${name}`;
    const stand = standInOf(kind, index);
    const { hostId, token } = await pairHost(h, { standIn: stand, name, deploymentLabel, handshake: options.handshake });
    paired.push({ hostId, token, name, deploymentLabel, kind, offering: offeringOfStandIn(token) });
  }
  return paired;
}

export interface MacState {
  maxRunners?: number;
  /** Runner ids with a running container. */
  running?: string[];
  /** Runner ids being launched. */
  launching?: string[];
}

/** A current worker's reconcile exchange, with a host that does everything it is told. */
export async function reconcileMac(h: Harness, token: string, mac: MacState = {}) {
  const stand = standIn(token);
  const containers = (mac.running ?? []).map((runnerId) => ({ runnerId, containerId: `c-${runnerId}`, state: "running", hostLabel: null }));
  const { host, engine } = stand.facts();
  const response = await h.json(
    h.worker(
      "/reconcile",
      {
        workerVersion: stand.workerVersion,
        sessionId: stand.session,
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
export const checkImage = (
  h: Harness,
  token: string,
  imageRef: string,
  facts = standIn(token).facts(imageRef),
  isolation?: unknown,
  offering?: string
) =>
  h.worker(
    "/checks",
    {
      imageRef,
      verification: facts,
      trigger: "requested",
      ...(isolation === undefined ? {} : { isolation }),
      // A 0.6.0 worker says which offering it measured; an older one has only the one.
      ...(offering ?? (standIn(token).offerings ? offeringOfStandIn(token) : undefined) ? { offering: offering ?? offeringOfStandIn(token) } : {}),
    },
    token
  );

/** What a stand-in adds to every poll: the set it offers, when its worker reports one. */
const reported = (token: string) => (standIn(token).offerings ? { offerings: standIn(token).offerings } : {});

/** Answers `resync` and `check` until the server has something else to say. */
async function settle(h: Harness, token: string, body: Record<string, unknown>, mac: MacState): Promise<any> {
  for (let round = 0; ; round++) {
    const command = await h.json(h.worker("/poll", { ...reported(token), ...body }, token));
    if (round > 3) return command;
    if (command.command === "resync") await reconcileMac(h, token, mac);
    else if (command.command === "check") await checkImage(h, token, command.imageRef, undefined, undefined, command.offering);
    else return command;
  }
}

export async function handshake(h: Harness, token: string) {
  const stand = standIn(token);
  // A 0.6.0 worker says what it offers before anything else is asked of it.
  if (stand.offerings) {
    await h.worker("/poll", { workerVersion: stand.workerVersion, sessionId: stand.session, maxRunners: 1, inventoryOk: true, runners: [], ...reported(token) }, token);
  }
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
  settle(h, token, { workerVersion: standIn(token).workerVersion, sessionId: standIn(token).session, active }, {
    running: active?.container === "running" ? [active.runnerId] : [],
    launching: active?.container === "absent" ? [active.runnerId] : [],
  });

/**
 * One runner of a pool that was never started, so nothing replaces or retires
 * it: the single-runner lifecycle on its own.
 */
export function startOne(h: Harness, hostId = soleHost(h.db)?.id) {
  const host = listActiveHosts(h.db).find((candidate) => candidate.id === hostId);
  if (!host) throw new Error("no paired host");
  return launchRunner(h.core, host, knownOffering(primaryOffering(h.db, host.id))!, "operator");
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

export const claim = (
  h: Harness,
  token: string,
  runner: { id: string; launchId: string; imageRef: string },
  facts = standIn(token).facts(runner.imageRef)
) => h.worker(`/runners/${runner.id}/claim`, { sessionId: standIn(token).session, launchId: runner.launchId, verification: facts }, token);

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

/** States what should be true of one offering: of the one paired host's, unless a host (and an offering) is named. */
export const setCapacity = (h: Harness, body: { enabled?: boolean; target?: number }, hostId?: string, offering?: string) =>
  h.operator("PUT", capacityPath(h, hostId ?? soleHost(h.db)?.id, offering), body);

/** A poll as a current worker sends it: its limit and what `docker ps` shows. */
export const pollMac = (h: Harness, token: string, maxRunners = 1, running: string[] = [], extra: Record<string, unknown> = {}) =>
  settle(
    h,
    token,
    {
      workerVersion: standIn(token).workerVersion,
      sessionId: standIn(token).session,
      maxRunners,
      inventoryOk: true,
      runners: running.map((runnerId) => ({ runnerId, container: "running" })),
      ...extra,
    },
    { maxRunners, running }
  );

/** Enables the pool and lets the control step act. */
export async function enable(h: Harness, token: string, target = 1, maxRunners = Math.max(target, 1), hostId?: string) {
  await pollMac(h, token, maxRunners);
  const res = await setCapacity(h, { enabled: true, target }, hostId);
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

/**
 * The snapshot, and for suites about a single host the first host's parts under the names the
 * snapshot had while there was only ever one: `host`, its first offering's `capacity`, `counts`,
 * its `contactEpisodes` and what is `unrecognised` on it. The snapshot itself has no such fields.
 */
export type SingleHostView = Snapshot & {
  host: HostView | null;
  capacity: CapacityView | null;
  counts: CountsView | null;
  contactEpisodes: ContactEpisode[];
  unrecognised: Unrecognised;
};

export const singleHostView = (snapshot: Snapshot): SingleHostView => {
  const host = snapshot.hosts[0] ?? null;
  return {
    ...snapshot,
    host,
    capacity: host?.offerings[0]?.capacity ?? null,
    counts: host?.counts ?? null,
    contactEpisodes: host?.recovery.contactEpisodes ?? [],
    unrecognised: host?.recovery.unrecognised ?? { containers: [], registrations: [] },
  };
};

export const view = async (h: Harness): Promise<SingleHostView> => singleHostView((await h.json(h.operator("GET", "/api/state"))) as Snapshot);

export { LINUX_ARM64, LINUX_X64 };
