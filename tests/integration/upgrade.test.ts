/** A 002 database is opened by this release while its one runner is part-way (FR-040). */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/db/schema";
import { hashSecret } from "../../src/secrets";
import { createHarness, pollMac, reconcileMac, record, report, setCapacity, view } from "../support";

const TOKEN = "token-issued-by-002";
const ID = "rnr_from002";
const NAME = "rm-mac-from002";

/** The database as 002, or 003 after it, leaves it, then opened by this release. */
function upgraded(state: string, columns: Record<string, string | number | null> = {}, from: 2 | 3 | 5 = 2) {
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
  if (from === 5) {
    migrate(db, 5);
    db.run("UPDATE hosts SET worker_version = '0.4.0'");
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
    expect(shown.versions).toEqual({ server: "0.6.0" });
    expect(shown.host!.worker).toMatchObject({ version: "0.4.0", supported: true });
  });
});
