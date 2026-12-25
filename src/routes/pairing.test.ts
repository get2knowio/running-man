import { describe, expect, test } from "bun:test";
import {
  bringUp,
  createHarness,
  enable,
  hostDescription,
  launch,
  pairHost,
  ready,
  record,
  report,
  setCapacity,
  type Harness,
} from "../../tests/support";
import { decodePairingToken } from "../../shared/protocol";
import { listSecurityEvents } from "../db/events";

async function offer(h: Harness) {
  const res = await h.operator("POST", "/api/pairing", {});
  expect(res.status).toBe(201);
  const body = await h.json(res);
  return { ...body, code: decodePairingToken(body.token).code as string };
}

const redeem = (h: Harness, code: string) => h.worker("/pair", { code, host: hostDescription });
const kinds = (h: Harness) => listSecurityEvents(h.db).map((e) => e.kind);

describe("pairing", () => {
  test("only an authenticated operator can start one", async () => {
    const h = createHarness();
    const res = await h.app.request("/api/pairing", { method: "POST", headers: { "Content-Type": "application/json" } });
    expect(res.status).toBe(401);
    expect(h.db.query("SELECT COUNT(*) AS n FROM pairing_codes").get()).toEqual({ n: 0 });
  });

  test("issues a one-line command that expires in 10 minutes", async () => {
    const h = createHarness();
    const made = await offer(h);
    expect(made.command).toBe(`running-man-worker pair '${made.token}'`);
    expect(made.expiresAt).toBe(h.clock.now() + 10 * 60 * 1000);
    expect(decodePairingToken(made.token).url).toBe("https://rm.example.com");
  });

  test("returns the token once and stores only its hash", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    const res = await redeem(h, code);
    expect(res.status).toBe(201);
    const { hostId, token, deploymentLabel } = await h.json(res);
    expect(hostId).toStartWith("host_");
    expect(deploymentLabel).toBe("running-man-mac");
    const stored = JSON.stringify(h.db.query("SELECT * FROM hosts").all());
    expect(stored).not.toContain(token);
    expect(h.logs.join("\n")).not.toContain(token);
    expect(h.logs.join("\n")).not.toContain(code);
    const state = await h.json(h.operator("GET", "/api/state"));
    expect(state.host).toMatchObject({ id: hostId, displayName: "Build Mac", hwArch: "arm64", inContact: true });
  });

  test("is single use", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    await redeem(h, code);
    const again = await redeem(h, code);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "pairing_used" });
    expect(kinds(h)).toEqual(["pair_reused"]);
  });

  test("expires", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    h.clock.advance(10 * 60 * 1000);
    const res = await redeem(h, code);
    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ error: "pairing_expired" });
    expect(kinds(h)).toEqual(["pair_expired"]);
  });

  test("expires even when the request was opened in time and its body sent late", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        h.clock.advance(10 * 60 * 1000);
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ code, host: hostDescription })));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const res = await h.app.request("/worker/v1/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ error: "pairing_expired" });
  });

  test("refuses an unknown code", async () => {
    const h = createHarness();
    const res = await redeem(h, "made-up");
    expect(res.status).toBe(404);
    expect(kinds(h)).toEqual(["pair_invalid"]);
  });

  test("supports one host and explains it", async () => {
    const h = createHarness();
    // Two codes are never valid at once, so take the second before redeeming the first.
    const { code } = await offer(h);
    await redeem(h, code);
    const res = await h.operator("POST", "/api/pairing", {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "host_already_paired" });
  });

  test("a code created before another Mac paired cannot add a second host", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    h.db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by)
       VALUES ('host_other', 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op')`
    );
    const res = await redeem(h, code);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "host_already_paired" });
  });

  test("rate limits the unauthenticated endpoint", async () => {
    const h = createHarness();
    for (let i = 0; i < 10; i++) expect((await redeem(h, "guess")).status).toBe(404);
    expect((await redeem(h, "guess")).status).toBe(429);
    h.clock.advance(60_000);
    expect((await redeem(h, "guess")).status).toBe(404);
  });

  test("rejects incomplete or oversized requests", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    expect((await h.worker("/pair", { code, host: { displayName: "x" } })).status).toBe(400);
    expect((await h.worker("/pair", "not json")).status).toBe(400);
    expect((await h.worker("/pair", { code, host: hostDescription, pad: "x".repeat(20_000) })).status).toBe(413);
  });

  test("unpairing revokes the credential", async () => {
    const h = createHarness();
    const { token } = await pairHost(h);
    const res = await h.operator("DELETE", "/api/host");
    expect(res.status).toBe(200);
    expect((await h.json(res)).host).toBeNull();
    expect((await h.worker("/poll", { workerVersion: "1" }, token)).status).toBe(401);
    // A new Mac can now be paired.
    expect((await h.operator("POST", "/api/pairing", {})).status).toBe(201);
  });

  test("cannot unpair while a runner is active", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    expect((await h.operator("DELETE", "/api/host")).status).toBe(409);
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    expect((await record(h, runner.id)).runner.state).toBe("failed");
    // Ended, but its container is not confirmed gone.
    expect((await h.operator("DELETE", "/api/host")).status).toBe(409);
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
    expect((await h.operator("DELETE", "/api/host")).status).toBe(200);
  });

  test("a Mac lost during a drain can be unpaired once its runners are stopped, and the refusal says so", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    h.clock.advance(3600_000);
    await h.reconciler.tick();
    const refused = await h.operator("DELETE", "/api/host");
    expect(refused.status).toBe(409);
    expect((await h.json(refused)).message).toContain("Stop each of them");

    expect((await h.operator("POST", `/api/runners/${runner!.id}/stop`, {})).status).toBe(202);
    h.clock.advance(121_000);
    await h.reconciler.tick();
    expect((await h.operator("DELETE", "/api/host")).status).toBe(200);
  });

  test("stops reading a body of undeclared length at the limit", async () => {
    const h = createHarness();
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 1000) return controller.close();
        sent++;
        controller.enqueue(new Uint8Array(4096).fill(32));
      },
    });
    const res = await h.app.request("/worker/v1/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(20);
  });
});
