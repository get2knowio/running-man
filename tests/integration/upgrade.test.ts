/** A 002 database is opened by this release while its one runner is part-way (FR-040). */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/db/schema";
import { hashSecret } from "../../src/secrets";
import { claim, createHarness, pollMac, record, report, setCapacity, view } from "../support";

const TOKEN = "token-issued-by-002";
const ID = "rnr_from002";
const NAME = "rm-mac-from002";

/** The database as 002 leaves it, then opened by this release. */
function upgraded(state: string, columns: Record<string, string | number | null> = {}) {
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
  test("a start not yet delivered still runs its one job, and nothing replaces it", async () => {
    const { h } = upgraded("requested");
    await h.reconciler.tick();
    const { runner } = await pollMac(h, TOKEN);
    expect(runner.id).toBe(ID);
    expect((await claim(h, TOKEN, runner)).status).toBe(200);
    await report(h, TOKEN, ID, { type: "container_started", containerId: "c1" });
    await finishAndExpectNoReplacement(h);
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

  test("a container whose removal 002 never confirmed is asked about", async () => {
    const { h } = upgraded("failed", { ended_at: 1_700_000_000_000, registration_retired: 1, launch_claimed_at: 1 });
    h.clock.advance(60_000);
    await pollMac(h, TOKEN);
    await h.reconciler.tick();
    expect(await pollMac(h, TOKEN)).toEqual({ command: "cleanup", runnerId: ID });
  });
});
