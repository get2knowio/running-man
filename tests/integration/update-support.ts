/**
 * What the suites of a worker's update from the dashboard share: hosts paired with a server built from a release,
 * each with a stand-in worker that says what a worker says and does what it is told.
 */
import { expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { SCRIPT_ASSET, WORKER_ASSETS } from "../../shared/release";
import type { HostView, Snapshot } from "../../shared/snapshot";
import { REMOTE_UPDATE } from "../../shared/update";
import { VERSION } from "../../shared/version";
import { listHostEvents } from "../../src/db/host-events";
import { createHarness, pairHost, pollMac, selectRepo, standInOf, type Harness, type StandInKind } from "../support";

/** A worker before this server's version that says it takes the instruction. */
export const BEHIND = "0.8.9";
export const sumOf = (asset: string) => Buffer.from(`${asset}@${VERSION}`).toString("hex").padEnd(64, "0").slice(0, 64);
export const ASSET: Record<StandInKind, string> = { mac: "running-man-worker", "linux-arm64": "running-man-worker-linux-arm64", "linux-x64": "running-man-worker-linux-x64" };

/** What a worker of this release says of where it is installed and as whom. Not the setup command's defaults: nothing shown may assume those. */
export const STATED = { linux: { account: "svc-ci", root: "/srv/runner host" }, mac: { root: "/Users/ci/Library/Application Support/running-man" } };

export function manifest(): string {
  const file = join(mkdtempSync(join(tmpdir(), "rm-manifest-")), "SHA256SUMS");
  writeFileSync(file, [...WORKER_ASSETS, SCRIPT_ASSET].map((name) => `${sumOf(name)}  ${name}`).join("\n") + "\n");
  return file;
}

export interface Stand {
  hostId: string;
  token: string;
  name: string;
  kind: StandInKind;
  /** What this worker says of how it is installed; undefined for one older than 0.8.0, which says nothing. */
  install?: Record<string, unknown>;
  version: string;
}

export type Spec = StandInKind | { kind: StandInKind; version?: string; install?: Record<string, unknown> | null };

/** Hosts paired with a server built from a release, each with its own stand-in worker. */
export async function fleet(specs: Spec[], options: { manifest?: boolean } = {}) {
  const h = createHarness(options.manifest === false ? {} : { env: { RELEASE_MANIFEST: manifest() } });
  await selectRepo(h);
  const hosts: Stand[] = [];
  for (const [index, given] of specs.entries()) {
    const spec = typeof given === "string" ? { kind: given } : given;
    const version = spec.version ?? BEHIND;
    const stand = standInOf(spec.kind, index);
    const name = `host-${String.fromCharCode(97 + index)}`;
    const { hostId, token } = await pairHost(h, { standIn: { ...stand, workerVersion: version, description: { ...stand.description, workerVersion: version } }, name, deploymentLabel: `rm-${name}` });
    const install = spec.install === null ? undefined : (spec.install ?? { layout: "managed", service: "managed", asset: ASSET[spec.kind], selfUpdate: true, remoteUpdate: REMOTE_UPDATE, ...STATED[spec.kind === "mac" ? "mac" : "linux"] });
    hosts.push({ hostId, token, name, kind: spec.kind, install, version });
    await contact(h, hosts.at(-1)!);
  }
  return { h, hosts };
}

/** One contact of a stand-in: what it runs, and how it is installed. Returns what it was answered. */
export const contact = (h: Harness, host: Stand, running: string[] = [], extra: Record<string, unknown> = {}) =>
  pollMac(h, host.token, 2, running, { workerVersion: host.version, ...(host.install ? { install: host.install } : {}), ...extra });
export const say = async (h: Harness, host: Stand, updateId: string, event: unknown) => (await h.worker(`/updates/${updateId}/events`, event, host.token)).status;
export const snapshot = async (h: Harness): Promise<Snapshot> => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
export const shown = async (h: Harness, host: Stand): Promise<HostView> => (await snapshot(h)).hosts.find((candidate) => candidate.id === host.hostId)!;
export const ask = (h: Harness, host: Stand, body: unknown = { confirm: true }, user?: string) => h.operator("POST", `/api/hosts/${host.hostId}/update`, body, user);
export const refusal = async (response: Response | Promise<Response>) => {
  const answered = await response;
  return [answered.status, ((await answered.json()) as { error: string }).error];
};
export const capacityRows = (h: Harness, host: Stand) => JSON.stringify(h.db.query("SELECT * FROM capacity WHERE host_id = ? ORDER BY offering").all(host.hostId));
export const updateEvents = (h: Harness, host: Stand) => listHostEvents(h.db, host.hostId).filter((event) => event.type.startsWith("update_")).map((event) => event.type);
export const rows = (h: Harness) => (h.db.query("SELECT COUNT(*) AS n FROM host_updates").get() as { n: number }).n;

/** The stand-in does what a worker does with `prepare`, and says so. */
export async function prepared(h: Harness, host: Stand, running: string[] = []) {
  const sent = await contact(h, host, running);
  expect(sent).toMatchObject({ command: "update", action: "prepare" });
  expect(await say(h, host, sent.updateId, { type: "progress", phase: "fetching" })).toBe(200);
  expect(await say(h, host, sent.updateId, { type: "prepared" })).toBe(200);
  return sent as { updateId: string; version: string; sha256: string };
}

/** The new worker's first contact. */
export const comesBack = (h: Harness, host: Stand) => contact(h, Object.assign(host, { version: VERSION }));

