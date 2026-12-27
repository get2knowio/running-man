/**
 * Recorded exchanges between a worker and the server, shared by the server's
 * tests (TypeScript) and the engine's (Rust):
 * specs/007-worker-menu-bar-app/contracts/protocol-fixtures.md §1.
 *
 * Every request is sent by the worker's own client to the real server app
 * (in-process, fake GitHub, manual clock); what went over the wire is written
 * down with the values that differ from run to run replaced by placeholders.
 * Nothing is typed by hand but the requests' inputs.
 *
 *   bun scripts/protocol-fixtures.ts          writes protocol/worker-v1/*.json
 *   bun scripts/protocol-fixtures.ts --check  fails when a committed file differs from what the server does now
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { decodePairingToken, type ReconcileRequest } from "../shared/protocol";
import { nativeFacts } from "../shared/verification.fixtures";
import { VERSION } from "../shared/version";
import { getSettings } from "../src/db/settings";
import { createHarness, selectRepo, startOne } from "../tests/support";
import { createWorkerClient, type FetchLike } from "../worker/client";

export const FIXTURES = join(import.meta.dir, "..", "protocol", "worker-v1");

export interface Fixture {
  name: string;
  description: string;
  request: { method: string; path: string; headers: Record<string, string>; body: unknown };
  response: { status: number; body: unknown };
}

const SESSION = "fixture-session-0001";

export async function record(): Promise<Fixture[]> {
  const h = createHarness();
  await selectRepo(h);
  const fixtures: Fixture[] = [];
  /** Values that differ from run to run, and what stands for each. */
  const volatile = new Map<string, string>([[VERSION, "<VERSION>"]]);
  let last: Omit<Fixture, "name" | "description"> | null = null;
  const fetch: FetchLike = async (url, init) => {
    const path = new URL(url).pathname;
    const response = await h.app.request(path, init);
    const text = await response.clone().text();
    const headers = Object.fromEntries(
      Object.entries(init.headers as Record<string, string>)
        .map(([name, value]) => [name.toLowerCase(), value] as const)
        .sort(([a], [b]) => a.localeCompare(b))
    );
    last = {
      request: { method: init.method ?? "GET", path, headers, body: JSON.parse(init.body as string) },
      response: { status: response.status, body: text ? JSON.parse(text) : null },
    };
    return response;
  };
  /** One exchange: the call may be refused, which is then what is recorded. */
  const exchange = async <T>(name: string, description: string, call: () => Promise<T>): Promise<T | undefined> => {
    last = null;
    const answer = await call().catch(() => undefined);
    if (!last) throw new Error(`${name}: nothing was sent`);
    fixtures.push({ name, description, ...(last as Omit<Fixture, "name" | "description">) });
    return answer;
  };

  const url = "https://rm.example.com";
  const anonymous = createWorkerClient({ url, fetch });
  const host = {
    displayName: "Build-Mac.local",
    hardwareIdHash: "c".repeat(64),
    model: "Mac14,12",
    chip: "Apple M2",
    osVersion: "15.1",
    hwArch: "arm64",
    workerVersion: VERSION,
  };
  await exchange("pair.refused", "A pairing code the server does not know.", () => anonymous.pair({ code: "not-a-pairing-code", host }));
  const offer = await h.json(h.operator("POST", "/api/pairing", {}));
  const { code } = decodePairingToken(offer.token);
  volatile.set(code, "<PAIRING_CODE>");
  const paired = (await exchange("pair.ok", "A fresh code: the Mac gets its id and its credential.", () => anonymous.pair({ code, host })))!;
  volatile.set(paired.token, "<HOST_TOKEN>").set(paired.hostId, "<HOST_ID>");
  await exchange("pair.used", "The same code a second time.", () => anonymous.pair({ code, host }));

  const client = createWorkerClient({ url, token: paired.token, fetch });
  const revoked = createWorkerClient({ url, token: `rmh_${"0".repeat(43)}`, fetch });
  volatile.set(`rmh_${"0".repeat(43)}`, "<UNKNOWN_HOST_TOKEN>");
  const { host: hostFacts, engine } = nativeFacts();
  const reconcile = (extra: Partial<ReconcileRequest> = {}): ReconcileRequest => ({
    workerVersion: VERSION,
    sessionId: SESSION,
    cause: "start",
    gapMs: 0,
    maxRunners: 2,
    host: hostFacts,
    engine: { facts: engine, errors: [] },
    inventoryOk: true,
    containers: [],
    networks: [],
    launching: [],
    journal: [],
    ...extra,
  });
  const poll = (extra: Record<string, unknown> = {}) => ({
    workerVersion: VERSION,
    sessionId: SESSION,
    maxRunners: 2,
    inventoryOk: true,
    runners: [],
    engine: { measuredAgoMs: 0, facts: engine, errors: [] },
    ...extra,
  });

  await exchange("poll.unauthorized", "A credential the server does not know: 401.", () => revoked.poll(poll()));
  await exchange("poll.resync", "A worker process the server has not reconciled with is told to.", () => client.poll(poll()));
  const first = (await exchange("reconcile.start", "The first reconciliation of a worker process: nothing on the Mac.", () => client.reconcile(reconcile())))!;
  volatile.set(first.reconciliationId, "<RECONCILIATION_1>");
  await exchange("reconcile-result.ok", "What the Mac did about the decisions.", () =>
    client.reconcileResult(first.reconciliationId, { removed: [], inventoryOk: true, containers: [], networks: [] })
  );
  await exchange("reconcile-result.superseded", "A result for a reconciliation that is not the open one.", () =>
    client.reconcileResult("rec_0000000000000000", { removed: [], inventoryOk: true, containers: [], networks: [] })
  );
  const asked = (await exchange("poll.check", "The server asks for the checks of the configured image.", () => client.poll(poll())))!;
  const { runnerImage } = getSettings(h.db);
  if (asked.command !== "check") throw new Error(`expected check, got ${asked.command}`);
  const failing = nativeFacts(runnerImage);
  failing.engine.architecture = "x86_64";
  await exchange("checks.failing", "Facts of an engine that is not arm64, sent because the image changed.", () =>
    client.checks({ imageRef: runnerImage, verification: failing, trigger: "image_changed" })
  );
  await exchange("checks.passing", "Passing facts with the isolation measurement.", () =>
    client.checks({
      imageRef: runnerImage,
      verification: nativeFacts(runnerImage),
      trigger: "requested",
      isolation: { result: "isolated", observed: "same network: reached; other network: blocked (timed out)" },
    })
  );
  await exchange("poll.none", "Nothing to do.", () => client.poll(poll()));

  await h.core.access.refreshIfStale();
  startOne(h);
  const started = (await exchange("poll.start", "The server asks for one runner.", () => client.poll(poll())))!;
  if (started.command !== "start") throw new Error(`expected start, got ${started.command}`);
  const runner = started.runner;
  volatile.set(runner.id, "<RUNNER_1>").set(runner.name, "<RUNNER_NAME_1>").set(runner.launchId, "<LAUNCH_1>");
  await exchange("claim.wrong-launch", "A claim that names another launch than the one offered.", () =>
    client.claim(runner.id, { sessionId: SESSION, launchId: "lch_0000000000000000", verification: nativeFacts(runner.imageRef) })
  );
  const claimed = (await exchange("claim.ok", "Facts that pass: the launch configuration is handed over, once.", () =>
    client.claim(runner.id, { sessionId: SESSION, launchId: runner.launchId, verification: nativeFacts(runner.imageRef) })
  ))!;
  volatile.set(claimed.jitConfig, "<JIT_CONFIG>");
  await exchange("claim.replayed", "The same claim again: the configuration is not handed over twice.", () =>
    client.claim(runner.id, { sessionId: SESSION, launchId: runner.launchId, verification: nativeFacts(runner.imageRef) })
  );
  await exchange("events.container_started", "The container is running.", () => client.report(runner.id, { type: "container_started", containerId: "0123456789abcdef" }));
  await exchange("events.unknown-runner", "An event about a runner the server never made.", () =>
    client.report("rnr_0000000000000000", { type: "container_exited", exitCode: 0 })
  );
  await exchange("poll.running", "A poll with one running container.", () =>
    client.poll(poll({ runners: [{ runnerId: runner.id, container: "running" }] }))
  );
  await exchange("events.retire_declined", "The Mac will not retire a runner whose job is running.", () =>
    client.report(runner.id, { type: "retire_declined", reason: "job_running" })
  );
  const again = (await exchange("reconcile.wake", "After a sleep, with the running container and an outcome kept meanwhile.", () =>
    client.reconcile(
      reconcile({
        cause: "wake",
        gapMs: 600_000,
        containers: [{ runnerId: runner.id, containerId: "0123456789abcdef", state: "running", hostLabel: paired.hostId }],
        networks: [{ runnerId: runner.id, networkId: "fedcba9876543210" }],
        journal: [{ runnerId: "rnr_0000000000000000", event: { type: "container_exited", exitCode: null }, at: 1_700_000_000_000 }],
      })
    )
  ))!;
  volatile.set(again.reconciliationId, "<RECONCILIATION_2>");
  await exchange("events.container_exited", "The runner ended by itself.", () => client.report(runner.id, { type: "container_exited", exitCode: 0 }));
  await exchange("events.cleanup", "Its container and network are gone.", () => client.report(runner.id, { type: "cleanup", containerRemoved: true }));
  await exchange("events.cleanup-incomplete", "A removal that failed, with what the engine said.", () =>
    client.report(runner.id, { type: "cleanup", containerRemoved: false, detail: "Error response from daemon: removal in progress" })
  );

  startOne(h);
  await exchange("reconcile-result.after-wake", "Closing the reconciliation after the wake.", () =>
    client.reconcileResult(again.reconciliationId, { removed: [], inventoryOk: true, containers: [], networks: [] })
  );
  // Not recorded again: the checks the server asks for after a reconciliation.
  await client.poll(poll());
  await client.checks({ imageRef: runnerImage, verification: nativeFacts(runnerImage), trigger: "requested" });
  const next = (await exchange("poll.start-second", "The next runner is offered.", () => client.poll(poll())))!;
  if (next.command !== "start") throw new Error(`expected start, got ${next.command}`);
  volatile.set(next.runner.id, "<RUNNER_2>").set(next.runner.name, "<RUNNER_NAME_2>").set(next.runner.launchId, "<LAUNCH_2>");
  await exchange("events.declined", "Sent instead of a claim: the Mac is at its own maximum.", () =>
    client.report(next.runner.id, { type: "declined", reason: "local_limit" })
  );
  await exchange("events.start_failed", "A launch that failed on the Mac, with the reason.", () =>
    client.report(next.runner.id, { type: "start_failed", reason: "docker run failed: no space left on device" })
  );

  // Longest first, so that no placeholder is cut by a shorter value inside it.
  const replacements = [...volatile].sort(([a], [b]) => b.length - a.length);
  const replaced = (value: unknown): unknown => {
    if (typeof value === "string") return replacements.reduce((text, [from, to]) => text.replaceAll(from, to), value);
    if (Array.isArray(value)) return value.map(replaced);
    if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, replaced(inner)]));
    return value;
  };
  return fixtures.map((fixture) => replaced(fixture) as Fixture);
}

export const fileOf = (fixture: Fixture) => `${fixture.name}.json`;
export const contentOf = (fixture: Fixture) => `${JSON.stringify(fixture, null, 2)}\n`;

/** Names of the files that are missing, differ, or are no longer recorded. */
export async function stale(): Promise<string[]> {
  const fixtures = await record();
  const differing = fixtures.filter((fixture) => {
    const path = join(FIXTURES, fileOf(fixture));
    return !existsSync(path) || readFileSync(path, "utf8") !== contentOf(fixture);
  });
  const recorded = new Set(fixtures.map(fileOf));
  const left = existsSync(FIXTURES) ? readdirSync(FIXTURES).filter((name) => name.endsWith(".json") && !recorded.has(name)) : [];
  return [...differing.map(fileOf), ...left];
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const differing = await stale();
    for (const name of differing) console.error(`protocol/worker-v1/${name} is stale: run \`bun scripts/protocol-fixtures.ts\`.`);
    console.log(differing.length ? `${differing.length} file(s) stale.` : "Exchange fixtures are up to date.");
    process.exit(differing.length ? 1 : 0);
  }
  mkdirSync(FIXTURES, { recursive: true });
  const fixtures = await record();
  for (const fixture of fixtures) writeFileSync(join(FIXTURES, fileOf(fixture)), contentOf(fixture));
  console.log(`Wrote ${fixtures.length} file(s) under protocol/worker-v1/.`);
}
