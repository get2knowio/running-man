import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { describe, expect, test } from "bun:test";
import { claim, launch, poll, ready, record, report, startAndDeliver, startOne, capacityPath, evidencePath } from "../../tests/support";

describe("operator runner routes", () => {
  test("require an operator", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    for (const [method, path] of [
      ["PUT", capacityPath(h)],
      ["GET", evidencePath(h)],
      ["GET", `/api/runners/${runner.id}`],
      ["POST", `/api/runners/${runner.id}/stop`],
      ["POST", `/api/runners/${runner.id}/cleanup`],
      ["GET", `/api/runners/${runner.id}/evidence`],
    ] as const) {
      const res = await h.app.request(path, { method, headers: { "Content-Type": "application/json" } });
      expect(res.status).toBe(401);
    }
  });

  test("404 for an unknown runner", async () => {
    const { h } = await ready();
    for (const res of [
      await h.operator("GET", "/api/runners/rnr_x"),
      await h.operator("POST", "/api/runners/rnr_x/stop", {}),
      await h.operator("POST", "/api/runners/rnr_x/cleanup", {}),
      await h.operator("GET", "/api/runners/rnr_x/evidence"),
    ]) {
      expect(res.status).toBe(404);
    }
  });
});

describe("worker poll and events", () => {
  test("delivers start once and marks the runner verifying", async () => {
    const { h, token } = await ready();
    startOne(h);
    const first = await poll(h, token);
    expect(first).toMatchObject({ command: "start", runner: { imageRef: DEFAULT_RUNNER_IMAGE } });
    expect(await poll(h, token)).toEqual({ command: "none" });
    expect((await record(h, first.runner.id)).runner.state).toBe("verifying");
  });

  test("a held poll is released when a runner is started", async () => {
    const { h, token } = await ready({ pollHoldMs: 5_000 });
    const held = poll(h, token);
    await Bun.sleep(20);
    startOne(h);
    expect(await held).toMatchObject({ command: "start" });
  });

  test("the newest poll gets the command, not one the host has given up on", async () => {
    const { h, token } = await ready({ pollHoldMs: 5_000 });
    const abandoned = poll(h, token);
    await Bun.sleep(20);
    const current = poll(h, token);
    await Bun.sleep(20);
    startOne(h);
    expect(await abandoned).toEqual({ command: "none" });
    expect(await current).toMatchObject({ command: "start" });
  });

  test("a held poll returns none when the hold time passes", async () => {
    const { h, token } = await ready({ pollHoldMs: 20 });
    expect(await poll(h, token)).toEqual({ command: "none" });
  });

  test("validates events and ownership", async () => {
    const { h, token } = await ready();
    const runner = await startAndDeliver(h, token);
    // Before the claim there can be no container.
    await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
    expect((await record(h, runner.id)).runner.state).toBe("verifying");
    await claim(h, token, runner);
    expect((await report(h, token, runner.id, { type: "nonsense" })).status).toBe(400);
    expect((await report(h, token, "rnr_missing", { type: "container_exited", exitCode: 0 })).status).toBe(404);
    expect((await report(h, token, runner.id, { type: "start_failed", reason: "x".repeat(20_000) })).status).toBe(413);
    h.db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, revoked_at)
       VALUES ('host_other', 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op', 2)`
    );
    h.db.run("UPDATE runners SET host_id = 'host_other'");
    expect((await report(h, token, runner.id, { type: "container_exited", exitCode: 0 })).status).toBe(403);
  });

  test("keeps a credential that leaks into an event out of the database", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    await report(h, token, runner.id, { type: "start_failed", reason: `bad config ${"Q".repeat(300)}` });
    expect(JSON.stringify(h.db.query("SELECT * FROM runners").all())).not.toContain("Q".repeat(100));
    expect(JSON.stringify(h.db.query("SELECT * FROM runner_events").all())).not.toContain("Q".repeat(100));
  });
});

describe("operator routes", () => {
  test("none of them re-runs, restarts or re-queues a job", async () => {
    const source = await Bun.file(new URL("./api.ts", import.meta.url)).text();
    const paths = [...source.matchAll(/api\.(?:get|post|put|delete)\("([^"]+)"/g)].map((match) => match[1]!);
    expect(paths).toContain("/hosts/:hostId/revoke");
    for (const path of paths) expect(path).not.toMatch(/rerun|re-run|restart|requeue|re-queue|dispatch/i);
  });
});
