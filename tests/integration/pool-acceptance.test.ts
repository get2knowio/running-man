/**
 * The steps of User Story 5 (spec 008), in order, against stand-in workers, a fake GitHub and a
 * manual clock. SIMULATED: it shows that the logic does what the design says, and nothing about
 * what GitHub, a real engine or a second real machine does. No row of the acceptance report is
 * made live by it (evidence/acceptance-report-a.md, SA-01).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { scan } from "../../scripts/scan-evidence";
import { OFFLINE_WITHDRAW_MS } from "../../shared/recovery";
import type { Snapshot } from "../../shared/snapshot";
import { getJob } from "../../src/db/jobs";
import { takeWithOwnRunner } from "../cloud-support";
import { bringUp, claim, createHarness, enable, evidencePath, pairHosts, pollMac, record, report, revokePath, selectRepo, type Harness, type PairedStandIn } from "../support";

type Up = { id: string; name: string; launchId: string; imageRef: string };
const MIN = 60_000;

describe("the pool, accepted against stand-ins (US5)", () => {
  test("two hosts at once; a job for each at the same time; drain one and lose one; capacity never exceeded; revoke one; a redacted export that passes the scan", async () => {
    const h: Harness = createHarness();
    await selectRepo(h);
    const snapshot = async () => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
    const running = new Map<string, Up[]>();
    const samples: Array<{ host: string; runners: number; capacity: number; maximum: number }> = [];
    const unended = (hostId: string) => (h.db.query("SELECT COUNT(*) AS n FROM runners WHERE host_id = ? AND ended_at IS NULL").get(hostId) as { n: number }).n;
    let hosts: PairedStandIn[] = [];
    const sample = async () => {
      const shown = await snapshot();
      for (const host of shown.hosts) {
        const capacity = host.offerings.reduce((sum, offering) => sum + (offering.capacity?.enabled ? offering.capacity.target : 0), 0);
        samples.push({ host: host.name, runners: unended(host.id), capacity, maximum: host.maximum.value });
      }
    };
    /** One host's worker does what it is told: starts, retires, and says what is running. */
    const work = async (host: PairedStandIn, maximum = 2) => {
      const mine = running.get(host.hostId)!;
      for (;;) {
        const command = await pollMac(h, host.token, maximum, mine.map((runner) => runner.id));
        if (command.command === "start") {
          expect((await claim(h, host.token, command.runner)).status).toBe(200);
          await report(h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
          h.github.goOnline(command.runner.name);
          mine.push(command.runner);
        } else if (command.command === "retire") {
          const [gone] = mine.splice(mine.findIndex((runner) => runner.id === command.runnerId), 1);
          await report(h, host.token, gone!.id, { type: "container_exited", exitCode: 0 });
          await report(h, host.token, gone!.id, { type: "cleanup", containerRemoved: true });
        } else break;
        await h.reconciler.tick();
      }
    };
    /** Time passes: every host not `silent` keeps working, and each tick is sampled. */
    const pass = async (ms: number, silent: string[] = []) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10_000) {
        h.clock.advance(10_000);
        for (const host of hosts) if (!silent.includes(host.hostId)) await work(host);
        await h.reconciler.tick();
        await sample();
      }
    };
    /** A queued job is taken by a runner of the host and runs for `minutes`. */
    const finish = async (host: PairedStandIn, jobId: number, runner: Up) => {
      h.github.complete(jobId);
      h.github.completeJob(runner.name);
      await report(h, host.token, runner.id, { type: "container_exited", exitCode: 0 });
      await report(h, host.token, runner.id, { type: "cleanup", containerRemoved: true });
      running.set(host.hostId, running.get(host.hostId)!.filter((candidate) => candidate.id !== runner.id));
      await h.reconciler.tick();
    };

    // ── 1. Two paired hosts: both in the pool at once, each with its own card ──
    hosts = await pairHosts(h, ["mac", "linux-x64"]);
    const [a, b] = hosts as [PairedStandIn, PairedStandIn];
    for (const host of hosts) {
      await enable(h, host.token, 2, 2, host.hostId);
      running.set(host.hostId, await bringUp(h, host.token, 2));
    }
    const first = await snapshot();
    expect(first.pool).toMatchObject({ hosts: 2, runners: { wanted: 4, idle: 4, busy: 0 } });
    expect(first.hosts.map((host) => [host.name, host.deploymentLabel, host.os, host.inContact, host.offerings.map((offering) => offering.offering)])).toEqual([
      ["host-a", "rm-host-a", "darwin", true, ["linux/arm64/docker-container"]],
      ["host-b", "rm-host-b", "linux", true, ["linux/x64/docker-container"]],
    ]);
    await sample();

    // ── 2. A job labelled for each host: each runs on the host it named, at the same time ──
    h.github.grantVariables("read");
    const forA = h.github.queueJob(["self-hosted", a.deploymentLabel]);
    const forB = h.github.queueJob(["self-hosted", b.deploymentLabel]);
    await pass(MIN);
    const [onA] = running.get(a.hostId)!;
    const [onB] = running.get(b.hostId)!;
    takeWithOwnRunner(h, forA, onA!.name);
    takeWithOwnRunner(h, forB, onB!.name);
    await pass(2 * MIN);
    // Both are running at this moment, one on each host.
    expect((await record(h, onA!.id)).runner).toMatchObject({ state: "busy", hostId: a.hostId });
    expect((await record(h, onB!.id)).runner).toMatchObject({ state: "busy", hostId: b.hostId });
    expect((await snapshot()).pool.runners).toMatchObject({ busy: 2 });
    await finish(a, forA, onA!);
    await finish(b, forB, onB!);
    await pass(MIN);
    expect([getJob(h.db, forA)!.ownHostId, getJob(h.db, forB)!.ownHostId]).toEqual([a.hostId, b.hostId]);
    // Each was replaced on its own host.
    expect([running.get(a.hostId)!.length, running.get(b.hostId)!.length]).toEqual([2, 2]);

    // ── 3a. One is drained: the other keeps serving ──
    expect((await h.operator("PUT", `/api/hosts/${a.hostId}/capacity`, { drain: true })).status).toBe(200);
    await pass(MIN);
    expect(running.get(a.hostId)).toEqual([]);
    expect((await snapshot()).hosts[0]!.offerings[0]!.capacity!.status).toBe("drained");
    const duringDrain = h.github.queueJob(["self-hosted", "linux", "X64"]);
    await pass(MIN);
    const [servesDrain] = running.get(b.hostId)!;
    takeWithOwnRunner(h, duringDrain, servesDrain!.name);
    await pass(MIN);
    await finish(b, duringDrain, servesDrain!);
    await pass(MIN);
    expect(getJob(h.db, duringDrain)).toMatchObject({ status: "completed", ownHostId: b.hostId });
    expect(running.get(b.hostId)!.length).toBe(2);
    expect((await h.operator("PUT", `/api/hosts/${a.hostId}/capacity`, { drain: false })).status).toBe(200);
    await pass(MIN);
    expect(running.get(a.hostId)!.length).toBe(2);

    // ── 3b. One loses contact: the other keeps serving ──
    const startsOnB = () => h.github.jitCalls.filter((call) => call.labels.includes(b.deploymentLabel)).length;
    const before = startsOnB();
    await pass(OFFLINE_WITHDRAW_MS + MIN, [b.hostId]);
    const lost = await snapshot();
    expect(lost.hosts.map((host) => host.inContact)).toEqual([true, false]);
    expect(startsOnB()).toBe(before);
    const duringLoss = h.github.queueJob(["self-hosted", a.deploymentLabel]);
    await pass(MIN, [b.hostId]);
    const [servesLoss] = running.get(a.hostId)!;
    takeWithOwnRunner(h, duringLoss, servesLoss!.name);
    await pass(MIN, [b.hostId]);
    await finish(a, duringLoss, servesLoss!);
    await pass(MIN, [b.hostId]);
    expect(getJob(h.db, duringLoss)).toMatchObject({ status: "completed", ownHostId: a.hostId });
    // It returns with nothing running: it reconciles before anything is started on it, and is then filled again.
    running.set(b.hostId, []);
    await pass(2 * MIN);
    expect((await snapshot()).hosts.map((host) => [host.inContact, host.reconcile.state])).toEqual([[true, "complete"], [true, "complete"]]);
    expect(running.get(b.hostId)!.length).toBe(2);

    // ── 4. Capacities per host: no host ever held more than its capacity or its maximum ──
    expect(samples.length).toBeGreaterThan(200);
    expect(samples.filter((entry) => entry.runners > entry.maximum)).toEqual([]);
    // Above what is asked only while a drain is emptying it, which starts nothing.
    expect(samples.filter((entry) => entry.capacity > 0 && entry.runners > entry.capacity)).toEqual([]);
    expect(Math.max(...samples.map((entry) => entry.runners))).toBe(2);

    // ── 5. One is revoked: the other stays paired and serves the next job ──
    expect((await h.operator("POST", revokePath(h, a.hostId), { confirm: true })).status).toBe(200);
    hosts = [b];
    await pass(MIN);
    const after = await snapshot();
    expect(after.hosts.map((host) => host.name)).toEqual(["host-b"]);
    expect(after.pool).toMatchObject({ hosts: 1 });
    expect([...h.github.runners.values()].filter((runner) => runner.labels.includes(a.deploymentLabel))).toEqual([]);
    const afterRevoke = h.github.queueJob(["self-hosted", b.deploymentLabel]);
    await pass(MIN);
    const [servesRevoke] = running.get(b.hostId)!;
    takeWithOwnRunner(h, afterRevoke, servesRevoke!.name);
    await pass(MIN);
    await finish(b, afterRevoke, servesRevoke!);
    await pass(MIN);
    expect(getJob(h.db, afterRevoke)).toMatchObject({ status: "completed", ownHostId: b.hostId });

    // ── 6. The evidence: redacted, clean under the scan, and saying that it was not observed live ──
    const directory = mkdtempSync(join(tmpdir(), "rm-pool-evidence-"));
    const qualification = await (await h.operator("GET", "/api/evidence/qualification")).text();
    const perHost = await (await h.operator("GET", evidencePath(h, b.hostId))).text();
    writeFileSync(join(directory, "qualification.json"), JSON.stringify(JSON.parse(qualification), null, 2));
    writeFileSync(join(directory, "host.json"), JSON.stringify(JSON.parse(perHost), null, 2));
    expect(scan([directory])).toEqual({ files: 2, findings: [] });
    const exported = JSON.parse(qualification) as { hosts: Array<{ name: string; counts: unknown; offerings: unknown[] }> };
    // Every host that served, the revoked one too, each under its replacement name.
    expect(exported.hosts.map((host) => host.name)).toEqual(["host-1", "host-2"]);
    for (const text of [qualification, perHost]) {
      for (const host of [a, b]) {
        expect(text).not.toContain(host.token);
        expect(text).not.toContain(`"${host.deploymentLabel}"`);
      }
      expect(text).not.toContain("fake-jit-config");
      expect(text).not.toContain("octo/private-repo");
    }
    // The scan is not a formality: the same export with a credential in it is refused.
    writeFileSync(join(directory, "leaked.json"), JSON.stringify({ token: a.token }));
    expect(scan([directory]).findings).toEqual([{ path: join(directory, "leaked.json"), line: 1 }]);
  });
});
