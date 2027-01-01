/** A 002 database is opened by this release while its one runner is part-way (FR-040). */
import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { DatabaseNewerError, migrate, openDatabase, SCHEMA_VERSION } from "../../src/db/schema";
import { hashSecret } from "../../src/secrets";
import { nativeFacts } from "../../shared/verification.fixtures";
import { parsePollRequest } from "../../shared/protocol";
import type { Snapshot } from "../../shared/snapshot";
import type { ActivityView } from "../../shared/activity";
import { add, move, OCTO, organization, primaryBesideGroup, registered, rowOf, rows, SECOND, shown as shownTargets, THIRD } from "../group-move-support";
import { database061, mismatched, OLD_REPO, ORG } from "../mismatch-support";
import { fleet } from "../targets-support";
import { createHarness, LINUX_ARM64, pairHosts, pollMac, reconcileMac, record, report, setCapacity, standInOf, view } from "../support";

/**
 * What 0.9.0 added (migration 10, specs/012-activity-graphs): three tables of its own and their indexes. The releases
 * from 0.7.0 to 0.8.2 had no migration, and the suites below said so by opening the database each left with this
 * release and finding it unchanged. With migration 10 that reads: unchanged in everything those releases have.
 */
// Migration 11 (009 increment B) came after: these suites open each earlier database as the releases from 0.9.0 to 0.11.0 do (`migrate(db, 10)`), and
// "migration 11" at the end of this file shows that the eleventh in turn changes nothing but what it adds, and "migration 12" after it the same of
// the twelfth (scale sets, 011).
const SINCE_0_9_0 = new Set(["activity_fleet", "activity_points", "activity_points_by_age", "host_activity"]);
const layoutBefore090 = (db: Database) =>
  db
    .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
    .all()
    .filter((row) => !SINCE_0_9_0.has(row.tbl_name));

const TOKEN = "token-issued-by-002";
const ID = "rnr_from002";
const NAME = "rm-mac-from002";
/** What the Mac's owner had set under 0.5.1, as its worker reported it. */
const GIVEN_BY_0_5_1 = { cpus: 4, memoryBytes: 8 * 1024 ** 3, pidsLimit: 4096, hardened: false };

/** The database as 002, or 003 after it, leaves it, then opened by this release. */
function upgraded(state: string, columns: Record<string, string | number | null> = {}, from: 2 | 3 | 5 | 6 = 2, release: "0.5.0" | "0.5.1" = "0.5.0", label = "mini") {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys=ON");
  migrate(db, 2);
  const now = 1_700_000_000_000;
  const insert = (table: string, row: Record<string, string | number | null>) =>
    db.run(`INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => "?").join()})`, Object.values(row));
  db.run("UPDATE settings SET repo_id = 1, repo_full_name = 'octo/private-repo'");
  insert("hosts", {
    id: "host_1", display_name: "Build Mac", hardware_id_hash: "c".repeat(64), model: "Mac14,12", chip: "Apple M2", os_version: "15.1",
    hw_arch: "arm64", worker_version: "0.2.0", token_hash: hashSecret(TOKEN), paired_at: 1, paired_by: "alice", last_seen_at: now,
  });
  insert("runners", {
    id: ID, name: NAME, host_id: "host_1", repo_id: 1, repo_full_name: "octo/private-repo", labels: '["self-hosted"]', runner_os: "linux",
    runner_arch: "arm64", execution_method: "docker-container", image_ref: "ghcr.io/actions/actions-runner:latest", state, launch_id: "ticket",
    launch_issued_at: now, launch_expires_at: now + 120_000, created_at: now, created_by: "alice", updated_at: now, ...columns,
  });
  if (from >= 3) {
    migrate(db, 3);
    db.run("UPDATE hosts SET worker_version = '0.3.0', max_runners = 2");
    db.run("UPDATE capacity SET enabled = 1, ever_enabled = 1, target = 2, launch_failures = 2, updated_at = ?, updated_by = 'alice'", [now]);
    db.run("UPDATE runners SET created_by = 'pool', start_cause = 'fill'");
  }
  // 0.4.0 left the database at migration 5.
  if (from >= 5) {
    migrate(db, 5);
    db.run("UPDATE hosts SET worker_version = '0.4.0'");
  }
  // 0.5.0 left it at migration 6, with the one label every runner carried.
  if (from === 6) {
    migrate(db, 6);
    db.run("UPDATE hosts SET worker_version = '0.5.0'");
    db.run("UPDATE settings SET deployment_label = ?", [label]);
    db.run("UPDATE runners SET labels = ?", [JSON.stringify(["self-hosted", "linux", "ARM64", label])]);
  }
  // 0.5.1 changed no table: the same migration 6, with what its worker said each runner is given kept in the engine report.
  if (from === 6 && release === "0.5.1") {
    db.run("UPDATE hosts SET worker_version = '0.5.1', engine = ?, engine_reported_at = ?", [
      JSON.stringify({ facts: nativeFacts().engine, errors: [], perRunner: GIVEN_BY_0_5_1 }),
      now,
    ]);
  }
  migrate(db);
  const h = createHarness({ db });
  const register = () =>
    h.github.runners.set(50, { id: 50, name: NAME, labels: [], repoFullName: "octo/private-repo", status: "online", busy: false });
  return { h, register };
}

type Upgraded = ReturnType<typeof upgraded>["h"];

async function finishAndExpectNoReplacement(h: Upgraded) {
  h.github.takeJob(NAME);
  await h.reconciler.tick();
  expect((await record(h, ID)).runner.state).toBe("busy");
  h.github.completeJob(NAME);
  await report(h, TOKEN, ID, { type: "container_exited", exitCode: 0 });
  await report(h, TOKEN, ID, { type: "cleanup", containerRemoved: true });
  await pollMac(h, TOKEN, 2);
  await h.reconciler.tick();
  expect((await record(h, ID)).runner).toMatchObject({ state: "finished", containerRemoved: true, registrationRetired: true });
  const after = await view(h);
  expect(after.runners).toEqual([]);
  expect(after.capacity).toMatchObject({ enabled: false, everEnabled: false, target: 1, status: "stopped" });
}

describe("upgrading from 002", () => {
  // 004 replaces 002 here (research R16): a launch nobody claimed is cancelled once the host has said what it has.
  test("a start not yet delivered is cancelled by the first reconciliation, and nothing replaces it", async () => {
    const { h } = upgraded("requested");
    await h.reconciler.tick();
    expect(await pollMac(h, TOKEN)).toEqual({ command: "none" });
    await h.reconciler.tick();
    expect((await record(h, ID)).runner).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect((await record(h, ID)).runner.stateReason).toStartWith("launch_abandoned");
    expect(h.github.jitCalls).toHaveLength(0);
    const after = await view(h);
    expect(after.runners).toEqual([]);
    expect(after.capacity).toMatchObject({ enabled: false, everEnabled: false, target: 1, status: "stopped" });
  });

  test("an idle runner is left alone, takes its job, and nothing replaces it", async () => {
    const { h, register } = upgraded("waiting", { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 });
    register();
    await pollMac(h, TOKEN, 1, [ID]);
    await h.reconciler.tick();
    expect((await record(h, ID)).runner).toMatchObject({ state: "waiting", retireRequestedAt: null });
    await finishAndExpectNoReplacement(h);
  });

  test("Start counts the runner that is already there", async () => {
    const { h, register } = upgraded("waiting", { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 });
    register();
    await pollMac(h, TOKEN, 1, [ID]);
    expect((await setCapacity(h, { enabled: true })).status).toBe(200);
    await h.reconciler.tick();
    expect((await view(h)).runners.map((r) => r.id)).toEqual([ID]);
  });

  test("a container whose removal 002 never confirmed is settled by what the host lists", async () => {
    const columns = { ended_at: 1_700_000_000_000, registration_retired: 1, launch_claimed_at: 1 };
    const gone = upgraded("failed", columns).h;
    await pollMac(gone, TOKEN);
    expect((await record(gone, ID)).runner.containerRemoved).toBe(true);

    const present = upgraded("failed", columns).h;
    const exchange = await reconcileMac(present, TOKEN, { running: [ID] });
    expect(exchange.decisions).toMatchObject([{ runnerId: ID, action: "remove" }]);
    expect((await record(present, ID)).runner.containerRemoved).toBe(true);
  });
});

describe("upgrading with a runner under way", () => {
  const claimed = { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 };

  for (const from of [2, 3] as const) {
    test.each(["requested", "verifying"])(`from 00${from}, %s: cancelled without asking GitHub for anything`, async (state) => {
      const { h } = upgraded(state, {}, from);
      expect((await reconcileMac(h, TOKEN)).cancelled).toEqual([ID]);
      const { runner } = await record(h, ID);
      expect(runner).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
      expect(runner.stateReason).toStartWith("launch_abandoned");
      expect(h.github.jitCalls).toHaveLength(0);
    });

    test(`from 00${from}, starting with no container: its registration is withdrawn`, async () => {
      const { h, register } = upgraded("starting", claimed, from);
      register();
      expect((await reconcileMac(h, TOKEN)).cancelled).toEqual([ID]);
      expect((await record(h, ID)).runner.stateReason).toStartWith("launch_interrupted");
      expect(h.github.runners.size).toBe(0);
    });

    test(`from 00${from}, busy: kept, and its job finishes`, async () => {
      const { h, register } = upgraded("busy", claimed, from);
      register();
      h.github.takeJob(NAME);
      expect((await reconcileMac(h, TOKEN, { running: [ID] })).decisions).toMatchObject([{ runnerId: ID, action: "keep" }]);
      await h.reconciler.tick();
      expect((await record(h, ID)).runner).toMatchObject({ state: "busy", interruption: null });
      h.github.completeJob(NAME);
      await report(h, TOKEN, ID, { type: "container_exited", exitCode: 0 });
      expect((await record(h, ID)).runner).toMatchObject({ state: "finished", interruption: null });
    });
  }

  test("an enabled 003 pool keeps what was asked for, and starts nothing until its worker is updated and has reconciled", async () => {
    const { h, register } = upgraded("waiting", claimed, 3);
    register();
    await h.reconciler.tick();
    const old = { workerVersion: "0.3.0", maxRunners: 2, inventoryOk: true, runners: [{ runnerId: ID, container: "running" }] };
    expect(await h.json(h.worker("/poll", old, TOKEN))).toEqual({ command: "none" });
    await h.reconciler.tick();
    expect((await view(h)).runners.map((r) => r.id)).toEqual([ID]);
    expect((await view(h)).capacity).toMatchObject({ enabled: true, target: 2, status: "needs_action" });

    // Updated: it reconciles, is checked, and only then gets the second runner.
    const commands: string[] = [];
    for (let i = 0; i < 2; i++) {
      commands.push((await pollMac(h, TOKEN, 2, [ID])).command);
      await h.reconciler.tick();
    }
    expect(commands).toContain("start");
    expect((await view(h)).runners).toHaveLength(2);
  });
});

describe("upgrading from 0.4.0 to the cloud switch (006)", () => {
  const VARIABLE_METHODS = ["getVariable", "setVariable", "deleteVariable"] as const;
  const claimed = { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 };

  test("opening the database creates no variable and writes nothing to GitHub, with or without the new permission", async () => {
    for (const granted of [false, true]) {
      const { h, register } = upgraded("waiting", claimed, 5);
      register();
      if (granted) h.github.grantVariables("write");
      for (let minute = 0; minute < 30; minute++) {
        h.clock.advance(60_000);
        await pollMac(h, TOKEN, 2, [ID]);
        await h.reconciler.tick();
      }
      expect(h.github.variables.size).toBe(0);
      expect(h.github.count("setVariable", "deleteVariable")).toBe(0);
      expect(h.github.variableWrites + h.github.variableDeletes).toBe(0);
      if (!granted) expect(h.github.count(...VARIABLE_METHODS)).toBe(0);
      else expect(h.github.count("getVariable")).toBeGreaterThan(20);
      const after = await view(h);
      expect(after.cloud.state.kind).toBe(granted ? "own" : "unknown");
      expect(after.cloud.pending).toBeNull();
      // What 0.4.0 knew is all still there.
      expect(after.github).toMatchObject({ connected: true, accessOk: true });
      expect(after.host).toMatchObject({ displayName: "Build Mac" });
      expect((await record(h, ID)).runner.name).toBe(NAME);
      expect(h.db.query("SELECT COUNT(*) AS n FROM cloud_destinations").get()).toEqual({ n: 0 });
      expect(h.db.query("SELECT variable_name, budget_action, github_usage_via FROM cloud_settings").all()).toEqual([
        { variable_name: "RUNNING_MAN_RUNS_ON", budget_action: "warn", github_usage_via: "none" },
      ]);
    }
  });

  test("the installation in use is carried over as accepted, and the token issued by 0.4.0 still works on the unchanged worker protocol", async () => {
    const { h, register } = upgraded("waiting", claimed, 5);
    register();
    expect(h.db.query("SELECT id, account_login, gone_at FROM github_installations").all()).toEqual([{ id: 7, account_login: "octo", gone_at: null }]);
    // A 0.4.0 worker's poll, exactly as it sends it, is answered as before.
    const old = { workerVersion: "0.4.0", maxRunners: 2, inventoryOk: true, runners: [{ runnerId: ID, container: "running" }] };
    const res = await h.worker("/poll", old, TOKEN);
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object)).toContain("command");
    expect((await reconcileMac(h, TOKEN, { running: [ID] })).decisions).toMatchObject([{ runnerId: ID, action: "keep" }]);
    const shown = await view(h);
    expect(shown.versions).toEqual({ server: "0.14.0" });
    expect(shown.host!.worker).toMatchObject({ version: "0.4.0", supported: true });
  });
});

describe("upgrading from 0.5.0 to a pool of hosts (008)", () => {
  const claimed = { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 };
  /** A poll exactly as a 0.5.0 worker sends it: no offerings, no operating system. */
  const oldPoll = (running: string[]) => ({
    workerVersion: "0.5.0",
    sessionId: "session-of-the-0-5-0-worker",
    maxRunners: 2,
    inventoryOk: true,
    runners: running.map((runnerId) => ({ runnerId, container: "running" })),
  });

  test("the one paired Mac keeps its pairing, its capacity, its label and its runner; it is the pool's one host with one implied offering", async () => {
    const { h, register } = upgraded("waiting", claimed, 6);
    register();
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts).toHaveLength(1);
    const host = shown.hosts[0]!;
    expect(host).toMatchObject({ id: "host_1", name: "Build Mac", deploymentLabel: "mini", extraLabels: [], reservedLabels: [], sharedLabels: [], kind: "paired", os: null });
    expect(host.worker).toMatchObject({ version: "0.5.0", supported: true });
    expect(host.offerings.map((o) => [o.offering, o.source, o.known, o.withdrawnAt])).toEqual([[LINUX_ARM64, "implied", true, null]]);
    // The four labels of 0.5.0 are among the five of 0.6.0, so every 0.5.0 workflow still matches.
    expect(host.offerings[0]!.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "mini"]);
    expect(host.offerings[0]!.capacity).toMatchObject({ enabled: true, everEnabled: true, target: 2 });
    expect(shown.pool).toMatchObject({ hosts: 1 });
    expect(shown.settings.defaultDeploymentLabel).toBe("mini");
    // The runner is the same record, with the labels it was registered with.
    const { runner } = await record(h, ID);
    expect(runner).toMatchObject({ name: NAME, state: "waiting", hostId: "host_1", hostName: "Build Mac", offering: LINUX_ARM64 });
    expect(runner.labels).toEqual(["self-hosted", "linux", "ARM64", "mini"]);
    // The credential issued by 0.5.0 is still the host's.
    expect((await h.worker("/poll", oldPoll([ID]), TOKEN)).status).toBe(200);
  });

  test.each(["linux", "ARM64", "Self-Hosted", "docker-container"])(
    "a label chosen under 0.5.0 that 0.6.0 reserved (%s) is carried over as it was, never renamed, and the host says so until it is given another (#69)",
    async (label) => {
      const { h, register } = upgraded("waiting", claimed, 6, "0.5.0", label);
      register();
      const state = async () => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
      const host = (await state()).hosts[0]!;
      // Kept letter for letter: workflows name it, and the runner registered with it is still the host's.
      expect(host).toMatchObject({ id: "host_1", deploymentLabel: label, reservedLabels: [label] });
      expect((await record(h, ID)).runner.labels).toEqual(["self-hosted", "linux", "ARM64", label]);
      expect((await state()).settings.defaultDeploymentLabel).toBe(label);
      // Left as it is, the host can still be renamed: nothing forces the change.
      expect((await h.operator("PUT", "/api/hosts/host_1", { name: "Build Mac 2", deploymentLabel: label })).status).toBe(200);
      expect((await state()).hosts[0]).toMatchObject({ name: "Build Mac 2", deploymentLabel: label, reservedLabels: [label] });
      // Another reserved label cannot be chosen, as on any host.
      const other = label.toLowerCase() === "x64" ? "linux" : "X64";
      expect((await h.operator("PUT", "/api/hosts/host_1", { name: "Build Mac 2", deploymentLabel: other })).status).toBe(400);
      expect((await state()).hosts[0]).toMatchObject({ deploymentLabel: label, reservedLabels: [label] });
    }
  );

  test("the upgrade itself writes nothing to GitHub, and the first ticks start and stop nothing 0.5.0 would not have", async () => {
    const { h, register } = upgraded("waiting", claimed, 6);
    register();
    // Before the worker has been heard from: nothing is started, nothing is withdrawn.
    for (let i = 0; i < 5; i++) {
      await h.reconciler.tick();
      h.clock.advance(5_000);
    }
    expect(h.github.writes()).toEqual([]);
    expect(h.github.jitCalls).toHaveLength(0);
    expect(h.github.runners.size).toBe(1);
    expect((await record(h, ID)).runner.state).toBe("waiting");
    expect(h.db.query("SELECT COUNT(*) AS n FROM runners").get()).toEqual({ n: 1 });
  });

  test("an unchanged 0.5.0 worker goes on: it reconciles, is checked, gets the runner that was missing — and never hears the word offering", async () => {
    const { h, register } = upgraded("waiting", claimed, 6);
    register();
    const heard: unknown[] = [];
    const say = async (path: string, body: unknown) => {
      const response = await h.worker(path, body, TOKEN);
      const text = await response.text();
      heard.push(text);
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const first = await say("/poll", oldPoll([ID]));
    expect(first.body.command).toBe("resync");
    const facts = nativeFacts(DEFAULT_RUNNER_IMAGE);
    // The reconcile request of 0.5.0's `shared/protocol.ts`, field for field.
    const containers = [{ runnerId: ID, containerId: "c1", state: "running", hostLabel: null }];
    const reconciled = await say("/reconcile", {
      workerVersion: "0.5.0", sessionId: "session-of-the-0-5-0-worker", cause: "start", gapMs: 0, maxRunners: 2,
      host: facts.host, engine: { facts: facts.engine, errors: [] }, inventoryOk: true, containers, networks: [], launching: [], journal: [],
    });
    expect(reconciled.status).toBe(200);
    expect(reconciled.body.decisions).toMatchObject([{ runnerId: ID, action: "keep" }]);
    const result = { removed: [], inventoryOk: true, containers, networks: [] };
    expect((await say(`/reconcile/${reconciled.body.reconciliationId}/result`, result)).status).toBe(204);
    const check = await say("/poll", oldPoll([ID]));
    expect(check.body).toMatchObject({ command: "check", imageRef: DEFAULT_RUNNER_IMAGE });
    // The check as 0.5.0 sends it names no offering: it is taken for the one the host has.
    expect((await say("/checks", { imageRef: check.body.imageRef, verification: facts, trigger: "requested" })).status).toBe(204);
    await h.reconciler.tick();
    const start = await say("/poll", oldPoll([ID]));
    expect(start.body.command).toBe("start");
    // Exactly the fields 0.5.0 sent.
    expect(Object.keys(start.body.runner).sort()).toEqual(["id", "imageRef", "labels", "launchExpiresAt", "launchId", "name"]);
    // The new runner carries the five labels; the old one keeps its four.
    expect(start.body.runner.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "mini"]);
    // It claims the launch as 0.5.0 does, and the registration is made with those labels.
    const claim = await say(`/runners/${start.body.runner.id}/claim`, { sessionId: "session-of-the-0-5-0-worker", launchId: start.body.runner.launchId, verification: facts });
    expect([claim.status, claim.body.error]).toEqual([200, undefined]);
    expect(h.github.jitCalls.map((call) => call.labels)).toEqual([["self-hosted", "linux", "ARM64", "docker-container", "mini"]]);
    // The one thing it may not be shown again: the registration it was just handed.
    heard.pop();
    expect(heard.join("\n")).not.toMatch(/offering/i);
    expect((await view(h)).capacity).toMatchObject({ enabled: true, target: 2 });
  });

  test("a second host can be paired beside the upgraded one, which is not touched by it", async () => {
    const { h, register } = upgraded("waiting", claimed, 6);
    register();
    const before = h.db.query("SELECT * FROM hosts WHERE id = 'host_1'").get();
    const beforeCapacity = h.db.query("SELECT * FROM capacity WHERE host_id = 'host_1'").all();
    const [second] = await pairHosts(h, ["linux-x64"], { handshake: false });
    expect(second!.hostId).not.toBe("host_1");
    expect(second!.deploymentLabel).not.toBe("mini");
    expect(h.db.query("SELECT * FROM hosts WHERE id = 'host_1'").get()).toEqual(before);
    expect(h.db.query("SELECT * FROM capacity WHERE host_id = 'host_1'").all()).toEqual(beforeCapacity);
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts.map((host) => [host.name, host.deploymentLabel])).toEqual([
      ["Build Mac", "mini"],
      [shown.hosts[1]!.name, second!.deploymentLabel],
    ]);
  });

  test("a database with no host keeps its label as the default for the first host that is paired", async () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 6);
    db.run("UPDATE settings SET repo_id = 1, repo_full_name = 'octo/private-repo', deployment_label = 'mini'");
    migrate(db);
    const h = createHarness({ db });
    const empty = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(empty.hosts).toEqual([]);
    expect(empty.settings.defaultDeploymentLabel).toBe("mini");
    const offer = await h.json(h.operator("POST", "/api/pairing", {}));
    expect(offer.deploymentLabel).toBe("mini");
  });
});

describe("upgrading from 0.5.1 to a pool of hosts (008)", () => {
  const claimed = { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 };
  const SESSION_0_5_1 = "session-of-the-0-5-1-worker";
  const facts = nativeFacts(DEFAULT_RUNNER_IMAGE);
  /** A poll exactly as a 0.5.1 worker sends it: no offerings, and, with its engine report, what each runner is given. */
  const poll = (running: string[], perRunner?: object | null) => ({
    workerVersion: "0.5.1",
    sessionId: SESSION_0_5_1,
    maxRunners: 2,
    inventoryOk: true,
    runners: running.map((runnerId) => ({ runnerId, container: "running" })),
    ...(perRunner === undefined ? {} : { engine: { measuredAgoMs: 0, facts: facts.engine, errors: [], ...(perRunner ? { perRunner } : {}) } }),
  });

  test("the one paired Mac keeps what it said each runner is given, with everything a 0.5.0 database keeps", async () => {
    const { h, register } = upgraded("waiting", claimed, 6, "0.5.1");
    register();
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts).toHaveLength(1);
    const host = shown.hosts[0]!;
    expect(host).toMatchObject({ id: "host_1", name: "Build Mac", deploymentLabel: "mini", kind: "paired", os: null, perRunner: GIVEN_BY_0_5_1 });
    expect(host.worker).toMatchObject({ version: "0.5.1", supported: true, match: false });
    expect(host.engine).toMatchObject({ available: true });
    expect(host.offerings.map((o) => [o.offering, o.source, o.known, o.withdrawnAt])).toEqual([[LINUX_ARM64, "implied", true, null]]);
    expect(host.offerings[0]!.capacity).toMatchObject({ enabled: true, everEnabled: true, target: 2 });
    // A 0.5.0 database beside it says nothing of this, and nothing is made up for it.
    const older = (await h.json(upgraded("waiting", claimed, 6).h.operator("GET", "/api/state"))) as Snapshot;
    expect(older.hosts[0]).toMatchObject({ perRunner: null, worker: { version: "0.5.0" } });
    // The upgrade itself writes nothing to GitHub and starts nothing.
    for (let i = 0; i < 5; i++) {
      await h.reconciler.tick();
      h.clock.advance(5_000);
    }
    expect(h.github.writes()).toEqual([]);
    expect(h.github.jitCalls).toHaveLength(0);
    expect((await record(h, ID)).runner.state).toBe("waiting");
  });

  test("an unchanged 0.5.1 worker goes on: its limits are shown and follow what it reports, a start it declines for them says why, and it never hears the word offering", async () => {
    const { h, register } = upgraded("waiting", claimed, 6, "0.5.1");
    register();
    const heard: string[] = [];
    const say = async (path: string, body: unknown) => {
      const response = await h.worker(path, body, TOKEN);
      const text = await response.text();
      heard.push(text);
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const perRunner = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts[0]!.perRunner;
    expect((await say("/poll", poll([ID]))).body.command).toBe("resync");
    // The reconcile request of 0.5.1's `shared/protocol.ts`: that of 0.5.0, with the one optional part in its engine report.
    const containers = [{ runnerId: ID, containerId: "c1", state: "running", hostLabel: null }];
    const hardenedAgain = { ...GIVEN_BY_0_5_1, hardened: true };
    const reconciled = await say("/reconcile", {
      workerVersion: "0.5.1", sessionId: SESSION_0_5_1, cause: "start", gapMs: 0, maxRunners: 2,
      host: facts.host, engine: { facts: facts.engine, errors: [], perRunner: hardenedAgain }, inventoryOk: true, containers, networks: [], launching: [], journal: [],
    });
    expect(reconciled.status).toBe(200);
    expect(reconciled.body.decisions).toMatchObject([{ runnerId: ID, action: "keep" }]);
    // What it says when reconciling replaces what the database held.
    expect(await perRunner()).toEqual(hardenedAgain);
    expect((await say(`/reconcile/${reconciled.body.reconciliationId}/result`, { removed: [], inventoryOk: true, containers, networks: [] })).status).toBe(204);
    // An engine report with new limits changes what is shown, with whatever else that poll is answered.
    const limited = { cpus: 2, memoryBytes: null, pidsLimit: 512, hardened: true };
    const check = await say("/poll", poll([ID], limited));
    expect(check.body).toMatchObject({ command: "check", imageRef: DEFAULT_RUNNER_IMAGE });
    expect(await perRunner()).toEqual(limited);
    expect((await say("/checks", { imageRef: check.body.imageRef, verification: facts, trigger: "requested" })).status).toBe(204);
    await h.reconciler.tick();
    // A poll between engine reports takes nothing away.
    const start = await say("/poll", poll([ID]));
    expect(await perRunner()).toEqual(limited);
    expect(start.body.command).toBe("start");
    expect(Object.keys(start.body.runner).sort()).toEqual(["id", "imageRef", "labels", "launchExpiresAt", "launchId", "name"]);
    // It declines before claiming, as 0.5.1 does when its limits do not allow another runner.
    const why = "2 runners at once with 2 CPUs each need 4 CPUs, but the container engine has 2.";
    expect((await say(`/runners/${start.body.runner.id}/events`, { type: "declined", reason: "local_limit", detail: why })).status).toBe(204);
    const { runner } = await record(h, start.body.runner.id);
    expect(runner).toMatchObject({ state: "failed", hostId: "host_1", offering: LINUX_ARM64, stateReason: `runner_limits: The host declined: ${why}` });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(heard.join("\n")).not.toMatch(/offering/i);
    // The runner 0.5.1 left is untouched by all of it.
    expect((await record(h, ID)).runner).toMatchObject({ name: NAME, state: "waiting" });
    // An engine report that says nothing of them shows as not reported.
    await say("/poll", poll([ID], null));
    expect(await perRunner()).toBeNull();
  });
});

describe("the availability heartbeat after upgrading to a pool of hosts (008)", () => {
  const claimed = { github_runner_id: 50, launch_claimed_at: 1_700_000_000_000 };
  const FILE = "runner-heartbeat.yml";
  const heartbeatAsked = (h: Upgraded) => h.github.count("listWorkflowRuns", "dispatchWorkflow", "getDefaultBranch");

  test.each(["0.5.0", "0.5.1"] as const)("a %s database holds no heartbeat record: it is off, asks GitHub nothing, and can be turned on", async (release) => {
    const { h, register } = upgraded("waiting", claimed, 6, release);
    register();
    expect(h.db.query("SELECT COUNT(*) AS n FROM cloud_events WHERE type = 'heartbeat_changed'").get()).toEqual({ n: 0 });
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.heartbeat).toMatchObject({ setting: null, status: "off", reason: null });
    for (let i = 0; i < 5; i++) {
      await h.reconciler.tick();
      h.clock.advance(5_000);
    }
    expect(heartbeatAsked(h)).toBe(0);
    // Turned on, it is stored in the change record migration 7 kept, and names no label.
    const res = await h.operator("PUT", "/api/heartbeat", { enabled: true, workflow: FILE, ref: "main" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Snapshot).heartbeat.setting).toMatchObject({ enabled: true, workflow: FILE, ref: "main", intervalMinutes: 10, label: null });
    expect(h.db.query("SELECT COUNT(*) AS n FROM cloud_events WHERE type = 'heartbeat_changed'").get()).toEqual({ n: 1 });
  });

  test("a setting stored in the change record before migration 7, without a label, is still the setting after it: on, for any host", async () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 6);
    db.run("UPDATE settings SET repo_id = 1, repo_full_name = 'octo/private-repo', deployment_label = 'mini'");
    const before = db.query("SELECT COUNT(*) AS n FROM cloud_events").get();
    // Exactly what a single-host server wrote: no label.
    db.run("INSERT INTO cloud_events (at, type, cause, by, detail) VALUES (?, 'heartbeat_changed', 'operator', 'alice', ?)", [
      1_700_000_000_000,
      JSON.stringify({ repoId: 1, enabled: true, workflow: FILE, ref: "trunk", refIsDefault: true, intervalMinutes: 15 }),
    ]);
    migrate(db);
    expect(db.query("SELECT COUNT(*) AS n FROM cloud_events").get()).toEqual({ n: (before as { n: number }).n + 1 });
    const h = createHarness({ db });
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.heartbeat.setting).toEqual({
      enabled: true, workflow: FILE, ref: "trunk", refIsDefault: true, intervalMinutes: 15, label: null, changedBy: "alice", changedAt: 1_700_000_000_000,
    });
    // No host is paired, so nothing is dispatched; and it is said in the pool's words.
    expect(shown.heartbeat).toMatchObject({ status: "not_dispatching", reason: "not_paired" });
    await h.reconciler.tick();
    expect(heartbeatAsked(h)).toBe(0);
    // The record of it is listed with the other changes.
    const listed = (await h.json(h.operator("GET", "/api/cloud/events"))).events;
    expect(listed.find((event: { type: string }) => event.type === "heartbeat_changed")).toMatchObject({ by: "alice" });
  });

  test("the upgraded Mac, once it is reconciled and its runner is idle, has its heartbeat dispatched as before", async () => {
    const { h, register } = upgraded("waiting", claimed, 6, "0.5.1");
    register();
    h.github.grantActions("write");
    h.github.addWorkflow(FILE, { labels: ["self-hosted", "mini"] });
    expect((await h.operator("PUT", "/api/heartbeat", { enabled: true, workflow: FILE, ref: "main", label: "mini" })).status).toBe(200);
    // Before the worker has been heard from since the upgrade, nothing is dispatched.
    await h.reconciler.tick();
    expect(heartbeatAsked(h)).toBe(0);
    expect((await reconcileMac(h, TOKEN, { running: [ID] })).decisions).toMatchObject([{ runnerId: ID, action: "keep" }]);
    await pollMac(h, TOKEN, 2, [ID]);
    await h.reconciler.tick();
    h.clock.advance(5_000);
    await pollMac(h, TOKEN, 2, [ID]);
    await h.reconciler.tick();
    expect(h.github.dispatches).toMatchObject([{ workflowFile: FILE, ref: "main" }]);
    expect(((await h.json(h.operator("GET", "/api/state"))) as Snapshot).heartbeat).toMatchObject({ status: "ok", reason: null });
  });
});

describe("upgrading from 0.7.0 to one-command host setup (009, 0.8.0)", () => {
  /** What a 0.7.0 worker sends: no word about how it is installed. */
  const poll070 = { workerVersion: "0.7.0", sessionId: "session-of-the-0-7-0-worker", maxRunners: 1, inventoryOk: true, runners: [] };
  const ask = (h: ReturnType<typeof createHarness>, method: string, path: string, token: string, body?: unknown) =>
    h.app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  test("there is no migration: the database 0.7.0 left is opened as it is, and 0.7.0 opens it again", () => {
    // 0.7.0 left the database at migration 9, which stayed the last one until 0.9.0 added the tenth.
    expect(SCHEMA_VERSION).toBe(12);
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 9);
    db.run(
      "INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by) VALUES ('host_1', 'rack', ?, 'NUC', 'x86', '24.04', 'x64', '0.7.0', ?, 1, 'alice')",
      ["c".repeat(64), hashSecret(TOKEN)]
    );
    const everything = () => JSON.stringify([layoutBefore090(db), db.query("SELECT * FROM hosts").all()]);
    const before = everything();
    migrate(db, 10);
    expect(everything()).toBe(before);
    // Going back from 0.8.x needed no copy of the data. From 0.9.0 it does: the database is then at migration 10, which
    // a server before 0.9.0 refuses to open ("upgrading from 0.8.2 to 0.9.0" below).
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 10 });
  });

  test("a host paired under 0.7.0 stays paired and is served as before by its unchanged worker; what is new is there for it without pairing again", async () => {
    const h = createHarness();
    const [host] = await pairHosts(h, ["linux-x64"]);
    // The poll of a 0.7.0 worker is answered, and nothing is made up about how it is installed.
    const res = await h.worker("/poll", poll070, host!.token);
    expect(res.status).toBe(200);
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.versions).toEqual({ server: "0.14.0" });
    expect(shown.hosts[0]!.worker).toMatchObject({ version: "0.7.0", supported: true, match: false });
    // The two requests 0.8.0 adds take the credential that was issued before it.
    const hello = await ask(h, "GET", "/worker/v1/hello", host!.token);
    expect(hello.status).toBe(200);
    expect(await hello.json()).toMatchObject({ serverVersion: "0.14.0", hostId: host!.hostId, name: "host-a" });
    expect(await (await ask(h, "POST", "/worker/v1/leave", host!.token, { action: "drain" })).json()).toEqual({ runners: 0, busy: [] });
    // Draining for a removal is the drain the dashboard has: it is undone there, and the host is still paired.
    expect(((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts).toHaveLength(1);
  });

  test("a worker older than 0.8.0 still pairs with the code the dialog shows: the code is the same, only the line around it changed", async () => {
    const h = createHarness();
    const offer = await h.json(h.operator("POST", "/api/pairing", { name: "rack-02" }));
    // The dialog's line by hand no longer carries the code as an argument, which a 0.8.0 worker refuses.
    expect(offer.command).not.toContain(offer.token);
    expect(offer.token).toStartWith("rmpair1.");
    // What an older worker does with the code is unchanged: the same request, answered the same way.
    const { code } = JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString());
    const paired = await h.json(h.worker("/pair", { code, host: { ...standInOf("linux-x64", 0).description, workerVersion: "0.7.0" } }));
    expect(paired.token).toStartWith("rmh_");
    expect((await h.worker("/poll", poll070, paired.token)).status).toBe(200);
    expect(((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts.map((host) => host.name)).toEqual(["rack-02"]);
  });

  test("a poll that says how the worker is installed is taken, whatever it says there; an older server or a malformed report changes nothing else", async () => {
    const h = createHarness();
    const [host] = await pairHosts(h, ["linux-x64"]);
    const managed = { layout: "managed", service: "managed", asset: "running-man-worker-linux-x64", selfUpdate: true };
    for (const install of [managed, { layout: "manual", service: "none", selfUpdate: false, reason: "layout_not_managed" }, { layout: "elsewhere" }, "managed", null]) {
      const res = await pollMac(h, host!.token, 1, [], { install });
      expect(res).toMatchObject({ command: expect.anything() });
    }
    expect(parsePollRequest({ ...poll070, install: managed })!.install).toEqual(managed as never);
    expect(parsePollRequest({ ...poll070, install: { layout: "elsewhere" } })!.install).toBeNull();
    expect(parsePollRequest(poll070)!.install).toBeNull();
  });
});

describe("upgrading from 0.8.0 to 0.8.1: a patch", () => {
  const poll080 = { workerVersion: "0.8.0", sessionId: "session-of-the-0-8-0-worker", maxRunners: 1, inventoryOk: true, runners: [] };

  test("there is no migration: the database 0.8.0 left is opened as it is, and 0.8.0 opens it again, also where the first target was written with another account than its repository's", () => {
    expect(SCHEMA_VERSION).toBe(12);
    // What 0.7.0 made of a 0.6.x database whose App had been replaced, and 0.8.0 left: the account written is the installation's.
    const db = database061();
    migrate(db, 9);
    expect(db.query("SELECT t.account_login, r.repo_full_name AS full_name FROM targets t JOIN target_repositories r ON r.target_id = t.id").all()).toEqual([{ account_login: ORG, full_name: OLD_REPO.fullName }]);
    const everything = () => JSON.stringify([layoutBefore090(db), db.query("SELECT * FROM targets").all(), db.query("SELECT * FROM target_repositories").all(), db.query("SELECT * FROM settings").all()]);
    const before = everything();
    migrate(db, 10);
    expect(everything()).toBe(before);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 10 });
  });

  test("reading that database changes nothing in it: the owner is worked out when it is shown, so going back to 0.8.0 finds every row as it left it", async () => {
    const h = mismatched();
    const rows = () => JSON.stringify([h.db.query("SELECT * FROM targets").all(), h.db.query("SELECT * FROM target_repositories").all()]);
    const before = rows();
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.versions).toEqual({ server: "0.14.0" });
    expect(shown.targets.map((target) => [target.account, target.through?.account])).toEqual([[OLD_REPO.fullName.split("/")[0]!, ORG]]);
    expect(rows()).toBe(before);
  });

  test("server and workers go in either order: a 0.8.0 worker is served by this server as before, with the credential it has", async () => {
    const h = createHarness();
    const [host] = await pairHosts(h, ["linux-x64"]);
    expect((await h.worker("/poll", poll080, host!.token)).status).toBe(200);
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts[0]!.worker).toMatchObject({ version: "0.8.0", supported: true, match: false });
    // Nothing on the wire changed: what a worker of this release sends is what a 0.8.0 worker sends.
    expect(parsePollRequest(poll080)).toEqual(parsePollRequest({ ...poll080, workerVersion: "0.8.1" }) && { ...parsePollRequest({ ...poll080, workerVersion: "0.8.1" })!, workerVersion: "0.8.0" });
  });
});

// 0.8.2 lets the primary repository be a member of its organization's runner group, and moves an organization that is
// served repository by repository into one. Each state 0.8.1 leaves is opened as it is. SIMULATED against the fake GitHub.
describe("upgrading from 0.8.1 to 0.8.2: a patch", () => {
  const MIN = 60_000;
  const schema = (h: { db: Database }) => JSON.stringify([h.db.query("PRAGMA user_version").get(), h.db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()]);
  /** What is served and how, as written down. Left out: when GitHub last answered and how far jobs were looked at, which move with every pass under 0.8.1 too. */
  const stored = (h: { db: Database }) =>
    JSON.stringify([
      h.db.query("SELECT * FROM targets").all().map((row) => ({ ...(row as object), answered_at: null })),
      h.db.query("SELECT target_id, repo_id, repo_full_name, added_at, added_by, removed_at, removed_by, removed_reason FROM target_repositories").all(),
      h.db.query("SELECT * FROM target_events").all(),
      h.db.query("SELECT * FROM settings").all(),
    ]);

  /** The four states an installation on one organization can be in under 0.8.1. */
  const STATES = {
    "the primary repository served alone": async () => organization(),
    "a second repository beside it, each on its own because the permission was missing": async () => {
      const h = await organization();
      expect((await add(h, SECOND.id)).status).toBe(200);
      return h;
    },
    "a second repository beside it, each on its own because the plan refused a group": async () => {
      const h = await organization({ granted: true });
      h.github.groupsRefused.add("octo");
      expect((await add(h, SECOND.id)).status).toBe(200);
      // 0.8.1 wrote the reason on the row it added, and none on the primary repository's.
      h.db.run("UPDATE targets SET fallback_reason = NULL WHERE id = ?", [rowOf(h, 1)]);
      h.github.groupsRefused.clear();
      return h;
    },
    "the primary repository on its own beside the organization's group": async () => primaryBesideGroup(await organization({ granted: true })),
  } as const;

  test("there is no migration: the schema is the one 0.8.1 has, and nothing this release adds is a table, a column or an index", () => {
    expect(SCHEMA_VERSION).toBe(12);
    const db = database061();
    migrate(db, 9);
    const before = JSON.stringify([layoutBefore090(db)]);
    migrate(db, 10);
    expect(JSON.stringify([layoutBefore090(db)])).toBe(before);
  });

  for (const [name, make] of Object.entries(STATES)) {
    test(`${name}: opened and shown as it is, nothing rewritten, nothing asked of GitHub that writes, and every runner where it was`, async () => {
      const h = await make();
      const hosts = fleet(h, 2);
      await hosts.pair(["linux-arm64"], 2);
      await hosts.pass(2 * MIN);
      const was = registered(h);
      const layout = schema(h);
      const writes = h.github.writes().length;
      const before = stored(h);

      // The server of this release starts on that database.
      const next = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
      expect(((await next.json(next.operator("GET", "/api/state"))) as Snapshot).versions).toEqual({ server: "0.14.0" });
      for (let tick = 0; tick < 12; tick++) {
        next.clock.advance(15_000);
        await next.reconciler.tick();
      }
      expect(schema(next)).toBe(layout);
      expect(stored(next)).toBe(before);
      expect(next.github.writes().length).toBe(writes);
      expect(registered(next)).toEqual(was);
      // The primary repository is still the primary repository, wherever it is served.
      expect((await shownTargets(next)).filter((target) => target.primary).map((target) => target.repositories.map((repo) => repo.id))).toEqual([[1]]);
    });
  }

  test("the primary repository served alone is offered nothing new: single mode is what it was", async () => {
    const h = await STATES["the primary repository served alone"]();
    const [row] = await shownTargets(h);
    expect(row).toMatchObject({ kind: "repository", primary: true });
    expect(row!.groupMove ?? null).toBeNull();
    expect((await move(h, row!.id)).status).toBe(409);
    expect(h.github.writes()).toEqual([]);
  });

  test("each on its own because the permission was missing: the rows say so, and once it is granted one click makes one group of both", async () => {
    const h = await STATES["a second repository beside it, each on its own because the permission was missing"]();
    await h.reconciler.tick();
    expect((await shownTargets(h)).map((target) => target.groupMove?.state)).toEqual(["permission_missing", "permission_missing"]);
    expect((await move(h, rowOf(h, 1))).status).toBe(409);
    h.github.grantOrgRunners(OCTO);
    h.clock.advance(61_000);
    await h.operator("GET", "/api/github/installations");
    expect((await shownTargets(h)).map((target) => target.groupMove?.state)).toEqual(["ready", "ready"]);
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    expect(rows(h).filter((row) => !row.leaving)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
    expect([...h.github.groups.values()].map((group) => [...group.repositoryIds].sort())).toEqual([[1, SECOND.id]]);
  });

  test("each on its own because the plan refused: trying again is offered at once, on both rows, though 0.8.1 wrote the reason on one", async () => {
    const h = await STATES["a second repository beside it, each on its own because the plan refused a group"]();
    await h.reconciler.tick();
    expect((await shownTargets(h)).map((target) => target.groupMove?.state)).toEqual(["group_refused", "group_refused"]);
    expect((await move(h, rowOf(h, SECOND.id))).status).toBe(200);
    expect(rows(h).filter((row) => !row.leaving)).toEqual([{ kind: "organization", repositories: [1, SECOND.id], fallback: null, leaving: false }]);
  });

  test("on its own beside the organization's group: the primary repository's row offers joining it, and the group GitHub has gains exactly that repository", async () => {
    const h = await STATES["the primary repository on its own beside the organization's group"]();
    await h.reconciler.tick();
    const primary = (await shownTargets(h)).find((target) => target.primary)!;
    expect(primary).toMatchObject({ kind: "repository", groupMove: { state: "ready" } });
    const [group] = [...h.github.groups.values()];
    expect((await move(h, primary.id)).status).toBe(200);
    expect(rows(h).filter((row) => !row.leaving)).toEqual([{ kind: "organization", repositories: [1, SECOND.id, THIRD.id], fallback: null, leaving: false }]);
    expect([...h.github.groups.values()].map((entry) => [entry.id, [...entry.repositoryIds].sort()])).toEqual([[group!.id, [1, SECOND.id, THIRD.id]]]);
  });

  test("going back: what 0.8.2 writes uses only the columns and tables 0.8.1 has, and no value 0.8.1 gives a meaning it does not have here", async () => {
    const h = await STATES["a second repository beside it, each on its own because the permission was missing"]();
    const layout = schema(h);
    h.github.grantOrgRunners(OCTO);
    h.clock.advance(61_000);
    await h.operator("GET", "/api/github/installations");
    expect((await move(h, rowOf(h, 1))).status).toBe(200);
    expect(schema(h)).toBe(layout);
    // The group holding the primary repository is an organization target like any other: the kinds, states and reasons
    // 0.8.1 reads by value are the ones it knows. The new words are free text it shows or ignores.
    expect(h.db.query("SELECT DISTINCT kind FROM targets ORDER BY kind").all()).toEqual([{ kind: "organization" }, { kind: "repository" }]);
    expect(h.db.query("SELECT DISTINCT fallback_reason AS reason FROM targets WHERE remove_requested_at IS NULL").all()).toEqual([{ reason: null }]);
    expect(h.db.query("SELECT DISTINCT removed_reason AS reason FROM target_repositories WHERE removed_at IS NOT NULL").all()).toEqual([{ reason: "moved_to_group" }]);
    expect(h.db.query("SELECT repo_id FROM settings").get()).toEqual({ repo_id: 1 });
  });

  test("server and workers go in either order: nothing on the wire changed", async () => {
    const poll081 = { workerVersion: "0.8.1", sessionId: "session-of-the-0-8-1-worker", maxRunners: 1, inventoryOk: true, runners: [] };
    const h = createHarness();
    const [host] = await pairHosts(h, ["linux-x64"]);
    expect((await h.worker("/poll", poll081, host!.token)).status).toBe(200);
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts[0]!.worker).toMatchObject({ version: "0.8.1", supported: true, match: false });
    expect(parsePollRequest({ ...poll081, workerVersion: "0.8.2" })).toEqual({ ...parsePollRequest(poll081)!, workerVersion: "0.8.2" });
  });
});

// 0.9.0 keeps what each host and the fleet were doing over time (012): a minor release, with migration 10 and an
// optional block in the poll.
describe("upgrading from 0.8.2 to 0.9.0: migration 10, and a poll that may say more", () => {
  const poll082 = { workerVersion: "0.8.2", sessionId: "session-of-the-0-8-2-worker", maxRunners: 1, inventoryOk: true, runners: [] };

  test("the migration adds three tables of its own and one index, and changes nothing that 0.8.2 wrote", () => {
    const db = database061();
    migrate(db, 9);
    const rowsOf = () => JSON.stringify(["hosts", "runners", "targets", "target_repositories", "settings", "capacity", "github_apps"].map((table) => db.query(`SELECT * FROM ${table}`).all()));
    const [layout, rows] = [JSON.stringify(layoutBefore090(db)), rowsOf()];
    const names = () => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
    const before = names();
    migrate(db, 10);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 10 });
    expect(names().filter((name) => !before.includes(name))).toEqual(["activity_fleet", "activity_points", "activity_points_by_age", "host_activity"]);
    expect(JSON.stringify(layoutBefore090(db))).toBe(layout);
    expect(rowsOf()).toBe(rows);
    // Nothing is made up for the time before: the record starts empty.
    for (const table of ["activity_points", "activity_fleet", "host_activity"]) expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    // Going back needs the copy of the data taken before upgrading: 0.8.2 knows migration 9 and refuses to open
    // a database at 10 (src/db/schema.test.ts, "a database newer than the server").
    expect(SCHEMA_VERSION).toBe(12);
  });

  test("server first, workers whenever: a 0.8.2 worker is served as before, and its host shows as not reporting rather than as idle", async () => {
    const h = createHarness();
    const [host] = await pairHosts(h, ["linux-x64"]);
    expect((await h.worker("/poll", poll082, host!.token)).status).toBe(200);
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts[0]!.worker).toMatchObject({ version: "0.8.2", supported: true, match: false });
    await h.reconciler.tick();
    const activity = (await h.json(h.operator("GET", "/api/activity"))) as ActivityView;
    expect(activity.hosts[0]).toMatchObject({ reporting: "not_reported", facts: null, workerVersion: "0.8.2", inContact: true });
    expect(activity.hosts[0]!.series.cpu.every((value) => value === null)).toBe(true);
    // What the server itself knows of that host is recorded all the same.
    // It has not been enabled, so it is asked to keep no runners: recorded as none, and as in contact — not left empty.
    expect([activity.hosts[0]!.series.slots.at(-1), activity.hosts[0]!.series.busy.at(-1), activity.hosts[0]!.series.contact.at(-1)]).toEqual([0, 0, 1]);
    expect(activity.minWorker).toBe("0.9.0");
  });

  test("workers first is as safe: everything a 0.8.2 worker sends is read as it was, and what a 0.9.0 worker adds is one optional block", () => {
    const block = { v: 1, intervalMs: 15_000, samples: [{ agoMs: 1_000, cpu: 0.5 }] };
    const { activity, ...rest } = parsePollRequest({ ...poll082, workerVersion: "0.9.0", activity: block });
    expect(rest).toEqual({ ...(({ activity: _none, ...older }) => older)(parsePollRequest(poll082)), workerVersion: "0.9.0" });
    expect(parsePollRequest(poll082).activity).toBeNull();
    expect(activity!.samples).toEqual([{ agoMs: 1_000, cpu: 0.5, mem: null, disk: null }]);
    // A server before 0.9.0 reads a poll by the names it knows and ignores the rest: the block is not a reason to refuse one.
    expect(JSON.stringify({ ...poll082, activity: block }).length).toBeLessThan(16 * 1024);
  });
});

describe("migration 11: updating a worker from the dashboard (009 increment B)", () => {
  const TABLES = new Set(["host_updates", "update_runs"]);
  const COLUMNS = ["install", "install_at"];

  test("adds two tables and two columns, changes no row that was there, and is one transaction", () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 10);
    db.run(
      "INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by) VALUES ('host_1', 'rack', ?, 'NUC', 'x86', '24.04', 'x64', '0.9.0', ?, 1, 'alice')",
      ["c".repeat(64), hashSecret(TOKEN)]
    );
    const layout = () =>
      db
        .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
        .all()
        .filter((row) => !TABLES.has(row.tbl_name) && row.name !== "hosts");
    const host = () => {
      const { install, install_at, ...rest } = db.query("SELECT * FROM hosts").get() as Record<string, unknown>;
      return { rest: JSON.stringify(rest), install, install_at };
    };
    const columns = () => db.query<{ name: string }, []>("PRAGMA table_info(hosts)").all().map((column) => column.name);
    const before = { layout: JSON.stringify(layout()), columns: columns(), host: (db.query("SELECT * FROM hosts").get() as Record<string, unknown>) };
    // Migration 11 alone: the twelfth (scale sets, 011) answers for what it adds in "migration 12" below.
    migrate(db, 11);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    expect(JSON.stringify(layout())).toBe(before.layout);
    expect(columns()).toEqual([...before.columns, ...COLUMNS]);
    // The host is as it was; nothing is made up about how its worker is installed.
    expect(host()).toEqual({ rest: JSON.stringify(before.host), install: null, install_at: null });
    expect(db.query("SELECT COUNT(*) AS n FROM host_updates").get()).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM update_runs").get()).toEqual({ n: 0 });
    // Run again, it does nothing.
    migrate(db, 11);
    expect(columns()).toEqual([...before.columns, ...COLUMNS]);
  });

  test("the database refuses a second update of a host while one is in flight, and a second 'update all' while one runs", () => {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys=ON");
    migrate(db);
    db.run(
      "INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by) VALUES ('host_1', 'rack', ?, 'NUC', 'x86', '24.04', 'x64', '0.9.0', ?, 1, 'alice')",
      ["c".repeat(64), hashSecret(TOKEN)]
    );
    const add = (id: string, state: string) =>
      db.run("INSERT INTO host_updates (id, host_id, from_version, target_version, sha256, asset, state, requested_by, requested_at, state_at) VALUES (?, 'host_1', '0.8.0', '0.9.0', ?, 'running-man-worker-linux-x64', ?, 'alice', 1, 1)", [id, "a".repeat(64), state]);
    add("upd_1", "done");
    add("upd_2", "waiting");
    expect(() => add("upd_3", "requested")).toThrow();
    add("upd_4", "failed");
    const run = (id: string, state: string) => db.run("INSERT INTO update_runs (id, target_version, state, requested_by, requested_at) VALUES (?, '0.9.0', ?, 'alice', 1)", [id, state]);
    run("run_1", "running");
    expect(() => run("run_2", "running")).toThrow();
    run("run_3", "done");
  });

  test("server first, workers whenever: a worker from before this release, which says nothing of taking an update, is served as before and never sent one", async () => {
    const h = createHarness();
    const [host] = await pairHosts(h, ["linux-x64"]);
    const install = { layout: "managed", service: "managed", asset: "running-man-worker-linux-x64", selfUpdate: true };
    const answers = new Set<string>();
    for (let round = 0; round < 4; round++) {
      answers.add((await pollMac(h, host!.token, 1, [], { workerVersion: "0.8.2", install })).command);
    }
    expect(answers.has("update")).toBe(false);
    const shown = (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    expect(shown.hosts[0]!.worker).toMatchObject({ version: "0.8.2", supported: true, relation: "behind", selfUpdate: { able: false, reason: "not_from_dashboard" } });
  });
});

describe("migration 12: runner scale sets (011), from the database 0.12.0 left", () => {
  const TABLES = new Set(["scale_sets", "scale_set_jobs", "scale_set_job_ids", "scale_set_events"]);
  /** What the twelfth appended to tables that were there: columns at the end, each null or with a default. */
  const COLUMNS: Record<string, string[]> = {
    targets: ["mode", "mode_changed_at", "mode_changed_by"],
    github_installations: ["max_runners", "paused_at", "paused_by"],
    runners: ["scale_set_id", "job_workflow", "job_name"],
  };

  /** A database as 0.12.0 leaves it (migration 11): a host that was updated from the dashboard, and an update in flight. */
  function left0120(db: Database) {
    db.run("PRAGMA foreign_keys=ON");
    migrate(db, 11);
    db.run(
      "INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by, install, install_at) VALUES ('host_1', 'rack', ?, 'NUC', 'x86', '24.04', 'x64', '0.12.0', ?, 1, 'alice', '{}', 2)",
      ["c".repeat(64), hashSecret(TOKEN)]
    );
    db.run("INSERT INTO update_runs (id, target_version, state, requested_by, requested_at) VALUES ('run_1', '0.12.0', 'running', 'alice', 1)");
    db.run(
      "INSERT INTO host_updates (id, host_id, run_id, from_version, target_version, sha256, asset, state, requested_by, requested_at, state_at, hold, drain_at) VALUES ('upd_1', 'host_1', 'run_1', '0.11.1', '0.12.0', ?, 'running-man-worker-linux-x64', 'waiting', 'alice', 1, 1, 1, 1)",
      ["a".repeat(64)]
    );
    return db;
  }
  const columnsOf = (db: Database, table: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().map((column) => column.name);
  const OLD = ["hosts", "host_updates", "update_runs", "targets", "github_installations", "runners", "settings", "capacity"];

  test("a database at 11 is taken to 12: four tables and nine columns are added, no row that was there changes, and it is one step with no number left free", () => {
    expect(SCHEMA_VERSION).toBe(12);
    const db = left0120(new Database(":memory:"));
    const layout = () =>
      db
        .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
        .all()
        .filter((row) => !TABLES.has(row.tbl_name) && !(row.name in COLUMNS) && row.name !== "runners_by_scale_set_active");
    const had = Object.fromEntries(OLD.map((table) => [table, columnsOf(db, table)]));
    const rowsOf = () => JSON.stringify(OLD.map((table) => db.query(`SELECT ${had[table]!.join(", ")} FROM ${table} ORDER BY rowid`).all()));
    const before = { layout: JSON.stringify(layout()), rows: rowsOf() };
    migrate(db);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
    expect(JSON.stringify(layout())).toBe(before.layout);
    expect(rowsOf()).toBe(before.rows);
    for (const table of OLD) expect(columnsOf(db, table)).toEqual([...had[table]!, ...(COLUMNS[table] ?? [])]);
    // The update that was in flight is still in flight, and its drain still stands.
    expect(db.query("SELECT state, hold, drain_at, restored_at FROM host_updates").all()).toEqual([{ state: "waiting", hold: 1, drain_at: 1, restored_at: null }]);
    for (const table of TABLES) expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    // Run again, it does nothing.
    migrate(db);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 12 });
  });

  test("going back is refused cleanly: the file this release leaves is at 12, which a server that knows 11 does not open, and it names both numbers on one line", () => {
    const dir = mkdtempSync(join(tmpdir(), "rm-upgrade-12-"));
    try {
      const path = join(dir, "running-man.db");
      left0120(new Database(path, { create: true })).close();
      openDatabase(path).close();
      const reopened = new Database(path, { readonly: true });
      const found = reopened.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
      reopened.close();
      expect(found).toBe(12);
      // 0.12.0's own check, with its own number: `found > SCHEMA_VERSION` before anything is set or written
      // (src/db/schema.ts, unchanged since 0.9.0; "a database of a newer release" in src/db/schema.test.ts holds this
      // release to leaving such a file byte for byte as it was).
      const RELEASED_0_12_0 = 11;
      expect(found > RELEASED_0_12_0).toBe(true);
      const refusal = new DatabaseNewerError(found, RELEASED_0_12_0);
      expect(refusal.message).not.toContain("\n");
      expect(refusal.message).toContain("schema version 12");
      expect(refusal.message).toContain("schema version 11");
      expect(refusal.message).toContain("restore the copy of DATA_DIR taken before the upgrade");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
