import { VERSION } from "../../shared/version";
import { describe, expect, test } from "bun:test";
import { bringUp, createHarness, enable, hostDescription, launch, pairHost, ready, record, report, setCapacity, type Harness, hostPath } from "../../tests/support";
import { decodePairingToken } from "../../shared/protocol";
import { listSecurityEvents } from "../db/events";

async function offer(h: Harness) {
  const res = await h.operator("POST", "/api/pairing", {});
  expect(res.status).toBe(201);
  const body = await h.json(res);
  return { ...body, code: decodePairingToken(body.token).code as string };
}

const redeem = (h: Harness, code: string) => h.worker("/pair", { code, host: hostDescription });
const redeemAs = (h: Harness, code: string, change: Record<string, unknown>) => h.worker("/pair", { code, host: { ...hostDescription, ...change } });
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
    // The token is no part of any command's arguments (009 FR-023): the worker asks for it.
    expect(made.command).toBe("running-man-worker pair");
    expect(made.command).not.toContain(made.token);
    // This server was not built from a release: it states no checksum, so it offers no setup line.
    expect(made.setup).toEqual({ available: false, unavailableReason: expect.stringContaining("not built from a release"), version: VERSION });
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
    expect(state.hosts).toHaveLength(1);
    expect(state.hosts[0]).toMatchObject({ id: hostId, name: "Build Mac", displayName: "Build Mac", deploymentLabel: "running-man-mac", kind: "paired", hwArch: "arm64", inContact: true });
    // Nothing of another host: the pool is that one.
    expect(state.pool).toMatchObject({ hosts: 1, hostCeiling: 16 });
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

  test("a second machine pairs beside the first, with its own name and the next free label, and the first is untouched", async () => {
    const h = createHarness();
    const first = await h.json(await redeem(h, (await offer(h)).code));
    const before = JSON.stringify(h.db.query("SELECT * FROM hosts WHERE id = ?").get(first.hostId));
    const made = await offer(h);
    expect(made).toMatchObject({ name: null, deploymentLabel: "running-man-2" });
    const res = await redeemAs(h, made.code, { displayName: "Rack Server", hardwareIdHash: "d".repeat(64), hwArch: "x86_64", os: "linux" });
    expect(res.status).toBe(201);
    const second = await h.json(res);
    expect(second).toMatchObject({ name: "Rack Server", deploymentLabel: "running-man-2" });
    expect(second.token).not.toBe(first.token);
    const state = await h.json(h.operator("GET", "/api/state"));
    expect(state.hosts.map((host: any) => [host.id, host.name, host.deploymentLabel, host.os])).toEqual([
      [first.hostId, "Build Mac", "running-man-mac", null],
      [second.hostId, "Rack Server", "running-man-2", "linux"],
    ]);
    // The second pairing wrote nothing to the first host's row but the time of its own last call.
    expect(JSON.stringify(h.db.query("SELECT * FROM hosts WHERE id = ?").get(first.hostId))).toBe(before);
    // Each credential is its own host's.
    expect((await h.worker("/poll", { workerVersion: "0.6.0", sessionId: "a-session-of-its-own-1" }, second.token)).status).toBe(200);
    expect(h.db.query("SELECT host_id FROM pairing_codes ORDER BY created_at, rowid").all()).toEqual([{ host_id: first.hostId }, { host_id: second.hostId }]);
  });

  test("the operator may name the host and its label when starting the pairing", async () => {
    const h = createHarness();
    const res = await h.operator("POST", "/api/pairing", { name: "  studio  ", deploymentLabel: "studio-arm" });
    expect(res.status).toBe(201);
    const made = await h.json(res);
    expect(made).toMatchObject({ name: "studio", deploymentLabel: "studio-arm" });
    const paired = await h.json(await redeem(h, decodePairingToken(made.token).code));
    expect(paired).toMatchObject({ name: "studio", deploymentLabel: "studio-arm" });
    const [host] = (await h.json(h.operator("GET", "/api/state"))).hosts;
    // The name is the operator's; what the machine calls itself is kept beside it.
    expect(host).toMatchObject({ name: "studio", displayName: "Build Mac", deploymentLabel: "studio-arm" });
  });

  test.each([
    [{ name: "build mac" }, 409, "name_taken"],
    [{ deploymentLabel: "RUNNING-MAN-MAC" }, 409, "label_taken"],
    [{ deploymentLabel: "linux" }, 400, "label_invalid"],
    [{ deploymentLabel: "self-hosted" }, 400, "label_invalid"],
    [{ deploymentLabel: "docker-container" }, 400, "label_invalid"],
    [{ deploymentLabel: "two words" }, 400, "label_invalid"],
    [{ name: 7 }, 400, "invalid_request"],
  ] as const)("starting a pairing with %j is refused (%i %s), and no code is issued", async (body, status, error) => {
    const h = createHarness();
    await redeem(h, (await offer(h)).code);
    const codes = () => h.db.query("SELECT COUNT(*) AS n FROM pairing_codes").get();
    const before = codes();
    const res = await h.operator("POST", "/api/pairing", body);
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error });
    expect(codes()).toEqual(before);
  });

  test("a machine that is already paired is refused: the code is not consumed, the host it has is untouched, and it is recorded", async () => {
    const h = createHarness();
    const first = await h.json(await redeem(h, (await offer(h)).code));
    const before = JSON.stringify(h.db.query("SELECT * FROM hosts").all());
    const { code } = await offer(h);
    const res = await redeem(h, code);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ error: "machine_already_paired" });
    expect(JSON.stringify(body)).not.toContain(first.token);
    expect(JSON.stringify(h.db.query("SELECT * FROM hosts").all())).toBe(before);
    expect(kinds(h)).toEqual(["pair_refused_duplicate_machine"]);
    // The same code still pairs another machine.
    const other = await redeemAs(h, code, { hardwareIdHash: "e".repeat(64), displayName: "Other Mac" });
    expect(other.status).toBe(201);
    // And the first worker's credential still works.
    expect((await h.worker("/poll", { workerVersion: "0.4.0", sessionId: "the-first-worker-session" }, first.token)).status).toBe(200);
  });

  test("a label another host took since the code was issued is refused at pairing, and the code is kept", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    h.db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, name, deployment_label)
       VALUES ('host_other', 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op', 'other', 'Running-Man-Mac')`
    );
    const res = await redeem(h, code);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "label_taken" });
    expect(h.db.query("SELECT used_at, host_id FROM pairing_codes").get()).toEqual({ used_at: null, host_id: null });
    expect(h.db.query("SELECT COUNT(*) AS n FROM hosts").get()).toEqual({ n: 1 });
  });

  test("the sixteenth host pairs and the seventeenth is refused, when the pairing is started and when it is redeemed", async () => {
    const h = createHarness();
    const { code } = await offer(h);
    for (let n = 0; n < 16; n++) {
      h.db.run(
        `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, name, deployment_label)
         VALUES (?, 'm', ?, 'm', 'c', 'o', 'arm64', '1', 1, 'op', ?, ?)`,
        [`host_${n}`, `hw-${n}`, `name-${n}`, `label-${n}`]
      );
    }
    const started = await h.operator("POST", "/api/pairing", {});
    expect(started.status).toBe(409);
    expect(await started.json()).toMatchObject({ error: "host_ceiling" });
    const redeemed = await redeem(h, code);
    expect(redeemed.status).toBe(409);
    expect(await redeemed.json()).toMatchObject({ error: "host_ceiling" });
    expect(kinds(h)).toEqual(["pair_refused_ceiling"]);
    expect(h.db.query("SELECT used_at FROM pairing_codes").get()).toEqual({ used_at: null });
    // One fewer, and the same code pairs.
    h.db.run("UPDATE hosts SET revoked_at = 5 WHERE id = 'host_0'");
    expect((await redeem(h, code)).status).toBe(201);
  });

  test("a worker older than 0.6.0 pairs as before: it names no operating system, and is given the one offering it could always verify", async () => {
    const h = createHarness();
    const { hostId } = await h.json(await redeem(h, (await offer(h)).code));
    const [host] = (await h.json(h.operator("GET", "/api/state"))).hosts;
    expect(host.os).toBeNull();
    expect(host.offerings.map((offering: any) => [offering.offering, offering.source, offering.known])).toEqual([["linux/arm64/docker-container", "implied", true]]);
    expect(h.db.query("SELECT offering, enabled, target FROM capacity WHERE host_id = ?").all(hostId)).toEqual([
      { offering: "linux/arm64/docker-container", enabled: 0, target: 1 },
    ]);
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
    const res = await h.operator("DELETE", hostPath(h));
    expect(res.status).toBe(200);
    expect((await h.json(res)).hosts).toEqual([]);
    expect((await h.worker("/poll", { workerVersion: "1" }, token)).status).toBe(401);
    // The same machine can be paired again.
    expect((await redeem(h, (await offer(h)).code)).status).toBe(201);
  });

  test("cannot unpair while a runner is active", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(409);
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    expect((await record(h, runner.id)).runner.state).toBe("failed");
    // Ended, but its container is not confirmed gone.
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(409);
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
  });

  test("a Mac lost during a drain can be unpaired once its runners are stopped, and the refusal says so", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    h.clock.advance(3600_000);
    await h.reconciler.tick();
    const refused = await h.operator("DELETE", hostPath(h));
    expect(refused.status).toBe(409);
    expect((await h.json(refused)).message).toContain("Stop each of them");

    expect((await h.operator("POST", `/api/runners/${runner!.id}/stop`, {})).status).toBe(202);
    h.clock.advance(121_000);
    await h.reconciler.tick();
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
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
