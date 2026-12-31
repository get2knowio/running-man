/**
 * A pool of hosts (spec 008, increment A), against stand-in workers: each host has its own
 * machine, session, measurements and reported offering, and does what the server tells it.
 * Nothing here is a real machine, engine or GitHub.
 */
import { DEFAULT_RUNNER_IMAGE } from "../../shared/runner-image";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { linuxFacts, nativeFacts } from "../../shared/verification.fixtures";
import { LINUX_ARM64, LINUX_X64, registerOfferingForTest } from "../../shared/offerings";
import { OFFLINE_WITHDRAW_MS } from "../../shared/recovery";
import { getCapacity } from "../../src/db/capacity";
import { listSecurityEvents } from "../../src/db/events";
import { listActiveHosts } from "../../src/db/hosts";
import { launchGate } from "../../src/core/reconcile";
import { REVOKE_RETRY_MS } from "../../src/core/revoke";
import {
  bringUp,
  capacityPath,
  checkImage,
  claim,
  createHarness,
  enable,
  hostDescription,
  hostPath,
  pairHost,
  pairHosts,
  pollMac,
  reconcileMac,
  record,
  report,
  retryPath,
  revokePath,
  selectRepo,
  setCapacity,
  standInOf,
  type Harness,
  type PairedStandIn,
  type StandInKind,
} from "../support";
import type { HostView, Snapshot } from "../../shared/snapshot";

type Up = { id: string; name: string; launchId: string; imageRef: string };

const snapshot = async (h: Harness): Promise<Snapshot> => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
const hostView = async (h: Harness, hostId: string): Promise<HostView> => (await snapshot(h)).hosts.find((host) => host.id === hostId)!;
const offeringView = async (h: Harness, host: PairedStandIn, offering = host.offering) =>
  (await hostView(h, host.hostId)).offerings.find((candidate) => candidate.offering === offering)!;

/** What the server has heard from a host by its polling, which says nothing about what was done to it. */
const HEARD = ["last_seen_at", "inventory", "inventory_reported_at", "max_runners_reported_at", "offerings_reported_at", "engine_reported_at"];

/**
 * Everything the server keeps about one host: its row (less the times and contents of its own
 * polls), its offerings, its desired state and holds, its runners and every event of it.
 */
function rowsOf(h: Harness, hostId: string): string {
  const all = (sql: string) => h.db.query(sql).all(hostId) as Array<Record<string, unknown>>;
  const [host] = all("SELECT * FROM hosts WHERE id = ?");
  for (const column of HEARD) delete host![column];
  return JSON.stringify({
    host,
    offerings: all("SELECT host_id, offering, source, withdrawn_at, offering_max, first_reported_at FROM host_offerings WHERE host_id = ? ORDER BY offering"),
    capacity: all("SELECT * FROM capacity WHERE host_id = ? ORDER BY offering"),
    runners: all("SELECT * FROM runners WHERE host_id = ? ORDER BY created_at, id"),
    runnerEvents: all("SELECT e.* FROM runner_events e JOIN runners r ON r.id = e.runner_id WHERE r.host_id = ? ORDER BY e.id"),
    hostEvents: all("SELECT * FROM host_events WHERE host_id = ? ORDER BY id"),
    securityEvents: all("SELECT * FROM security_events WHERE host_id = ? ORDER BY id"),
  });
}

/** N hosts paired, enabled at `target` each, with their runners up and online. */
async function pool(kinds: StandInKind[], target = 1) {
  const h = createHarness();
  await selectRepo(h);
  const hosts = await pairHosts(h, kinds);
  const up = new Map<string, Up[]>();
  for (const host of hosts) {
    await enable(h, host.token, target, target, host.hostId);
    up.set(host.hostId, await bringUp(h, host.token, target));
  }
  return { h, hosts, up };
}

/** A job taken and finished on one runner; its container exits and is cleaned up. */
async function serve(h: Harness, host: PairedStandIn, runner: Up) {
  h.github.takeJob(runner.name);
  await h.reconciler.tick();
  h.github.completeJob(runner.name);
  await report(h, host.token, runner.id, { type: "container_exited", exitCode: 0 });
  await report(h, host.token, runner.id, { type: "cleanup", containerRemoved: true });
  await h.reconciler.tick();
}

/** Un-ended runners of a host, as the server counts them. */
const unended = (h: Harness, hostId: string) =>
  (h.db.query("SELECT COUNT(*) AS n FROM runners WHERE host_id = ? AND ended_at IS NULL").get(hostId) as { n: number }).n;

describe("pairing (US1)", () => {
  test("a second host is paired while one is, and the first is left exactly as it was", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [first] = await pairHosts(h, ["mac"]);
    await enable(h, first!.token, 1, 1, first!.hostId);
    await bringUp(h, first!.token);
    const before = rowsOf(h, first!.hostId);

    const second = await pairHost(h, { standIn: standInOf("linux-x64", 1), name: "rack", deploymentLabel: "rm-rack" });
    expect(rowsOf(h, first!.hostId)).toBe(before);
    const hosts = (await snapshot(h)).hosts;
    expect(hosts.map((host) => [host.name, host.deploymentLabel, host.os, host.kind])).toEqual([
      ["host-a", "rm-host-a", "darwin", "paired"],
      ["rack", "rm-rack", "linux", "paired"],
    ]);
    // The second starts as a first one does: not started, one runner asked for.
    expect((await hostView(h, second.hostId)).offerings[0]!.capacity).toMatchObject({ enabled: false, everEnabled: false, target: 1 });
    expect((await snapshot(h)).pool).toMatchObject({ hosts: 2, hostCeiling: 16 });
  });

  test("a machine that is already paired is refused by its own identity, naming the host it is", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [first] = await pairHosts(h, ["mac"]);
    const offer = await h.json(h.operator("POST", "/api/pairing", { name: "another" }));
    const { code } = JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString());
    const refused = await h.worker("/pair", { code, host: standInOf("mac", 0).description });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "machine_already_paired", message: "This machine is already paired as host-a." });
    expect(first!.name).toBe("host-a");
    expect(listActiveHosts(h.db)).toHaveLength(1);
    expect(listSecurityEvents(h.db).map((event) => event.kind)).toContain("pair_refused_duplicate_machine");
  });

  test("a name or a label another host has is refused when the pairing is asked for, and so is a reserved label", async () => {
    const h = createHarness();
    await selectRepo(h);
    await pairHosts(h, ["mac"]);
    const ask = async (body: unknown) => {
      const res = await h.operator("POST", "/api/pairing", body);
      return [res.status, ((await res.json()) as { error?: string }).error];
    };
    expect(await ask({ name: "host-a" })).toEqual([409, "name_taken"]);
    expect(await ask({ name: "HOST-A" })).toEqual([409, "name_taken"]);
    expect(await ask({ deploymentLabel: "rm-host-a" })).toEqual([409, "label_taken"]);
    for (const reserved of ["self-hosted", "linux", "ARM64", "x64", "docker-container", "macOS", "tart-vm", "Windows", "arm"]) {
      expect(await ask({ deploymentLabel: reserved })).toEqual([400, "label_invalid"]);
    }
    expect(listActiveHosts(h.db)).toHaveLength(1);
  });
});

describe.each([2, 4])("independence with %d hosts (US2)", (count) => {
  const kinds: StandInKind[] = (["mac", "linux-x64", "linux-arm64", "linux-x64"] as StandInKind[]).slice(0, count);

  /** What is true of every other host before and after `act` on the first: the same rows, and it still serves a job. */
  async function unaffected(act: (context: Awaited<ReturnType<typeof pool>>) => Promise<void>, options: { clockMoves?: boolean } = {}) {
    const context = await pool(kinds);
    const { h, hosts, up } = context;
    const others = hosts.slice(1);
    const before = others.map((host) => rowsOf(h, host.hostId));
    await act(context);
    if (!options.clockMoves) {
      expect(others.map((host) => rowsOf(h, host.hostId))).toEqual(before);
    } else {
      // Time passed and the others kept polling: their desired state, holds and runners are what they were.
      for (const host of others) {
        expect(getCapacity(h.db, host.hostId, host.offering)).toMatchObject({ enabled: true, target: 1, holdKind: null, launchFailures: 0 });
        expect((await offeringView(h, host)).capacity).toMatchObject({ status: "idle", actual: { idle: 1, busy: 0 } });
      }
    }
    // Each of the others takes a job on the runner it had, and replaces it.
    for (const host of others) {
      const [runner] = up.get(host.hostId)!;
      await serve(h, host, runner!);
      const [replacement] = await bringUp(h, host.token);
      expect(replacement).toBeDefined();
      expect(replacement!.id).not.toBe(runner!.id);
      expect((await record(h, runner!.id)).runner).toMatchObject({ state: "finished", hostId: host.hostId });
      expect((await offeringView(h, host)).capacity).toMatchObject({ status: "idle", actual: { idle: 1 } });
    }
    return context;
  }

  test("a drain of one host retires its idle runner and leaves the others exactly as they were", async () => {
    const { h, hosts, up } = await unaffected(async ({ h, hosts, up }) => {
      const [first] = hosts;
      expect((await h.operator("PUT", `${hostPath(h, first!.hostId)}/capacity`, { drain: true })).status).toBe(200);
      await h.reconciler.tick();
      const [runner] = up.get(first!.hostId)!;
      expect(await pollMac(h, first!.token, 1, [runner!.id])).toEqual({ command: "retire", runnerId: runner!.id });
    });
    expect((await offeringView(h, hosts[0]!)).capacity).toMatchObject({ enabled: false });
    expect(unended(h, hosts[0]!.hostId)).toBeLessThanOrEqual(1);
    expect(up.size).toBe(count);
  });

  test("a host that falls silent is marked out of contact and its idle runner withdrawn; the others go on", async () => {
    const { h, hosts } = await unaffected(
      async ({ h, hosts, up }) => {
        const [first, ...others] = hosts;
        for (let waited = 0; waited <= OFFLINE_WITHDRAW_MS; waited += 30_000) {
          h.clock.advance(30_000);
          for (const host of others) await pollMac(h, host.token, 1, up.get(host.hostId)!.map((runner) => runner.id));
          await h.reconciler.tick();
        }
        const silent = await hostView(h, first!.hostId);
        expect(silent.inContact).toBe(false);
        expect(silent.offerings[0]!.capacity!.status).not.toBe("idle");
        // Nothing was started anywhere because of it.
        for (const host of others) expect(unended(h, host.hostId)).toBe(1);
      },
      { clockMoves: true }
    );
    expect((await snapshot(h)).hosts.filter((host) => host.inContact).map((host) => host.name)).toEqual(hosts.slice(1).map((host) => host.name));
  });

  test("an image that one host refuses holds that host's offering and no other", async () => {
    const { h, hosts } = await unaffected(async ({ h, hosts }) => {
      const [first] = hosts;
      const facts = nativeFacts(DEFAULT_RUNNER_IMAGE);
      facts.image.architecture = "amd64";
      expect((await checkImage(h, first!.token, facts.image.ref!, facts)).status).toBe(204);
      await h.reconciler.tick();
      expect(launchGate(h.core, listActiveHosts(h.db).find((host) => host.id === first!.hostId)!)).not.toBeNull();
    });
    for (const host of hosts.slice(1)) expect(launchGate(h.core, listActiveHosts(h.db).find((candidate) => candidate.id === host.hostId)!)).toBeNull();
  });

  test("starts that fail on one host back that host off, and only it", async () => {
    const { h, hosts } = await unaffected(async ({ h, hosts, up }) => {
      const [first] = hosts;
      // Its runner ends; the replacement is refused at the claim, which counts as a failed start.
      await serve(h, first!, up.get(first!.hostId)![0]!);
      const command = await pollMac(h, first!.token, 1);
      expect(command.command).toBe("start");
      await claim(h, first!.token, command.runner, nativeFacts("another-image"));
      await h.reconciler.tick();
      expect(getCapacity(h.db, first!.hostId, first!.offering)).toMatchObject({ launchFailures: 1 });
      expect((await offeringView(h, first!)).capacity!.status).toBe("failing");
    });
    for (const host of hosts.slice(1)) expect(getCapacity(h.db, host.hostId, host.offering)).toMatchObject({ launchFailures: 0, nextLaunchAt: null });
  });

  test("a start one host declines for its per-runner limits fails that host's offering with the reason, asks GitHub for nothing, and touches no other", async () => {
    const why = "Each runner is given 12 CPUs, but the container engine has 8.";
    const { h, hosts } = await unaffected(async ({ h, hosts, up }) => {
      const [first] = hosts;
      await serve(h, first!, up.get(first!.hostId)![0]!);
      const registrations = h.github.jitCalls.length;
      const command = await pollMac(h, first!.token, 1);
      expect(command.command).toBe("start");
      // Declined before the claim, as a 0.5.1 worker does.
      await report(h, first!.token, command.runner.id, { type: "declined", reason: "local_limit", detail: why });
      await h.reconciler.tick();
      const { runner } = await record(h, command.runner.id);
      expect(runner).toMatchObject({ state: "failed", hostId: first!.hostId, offering: first!.offering, stateReason: `runner_limits: The host declined: ${why}` });
      expect(runner.whatToDo).toContain("running-man-worker resources");
      expect(h.github.jitCalls).toHaveLength(registrations);
      expect(getCapacity(h.db, first!.hostId, first!.offering)).toMatchObject({ launchFailures: 1 });
      expect((await offeringView(h, first!)).capacity!.status).toBe("failing");
    });
    for (const host of hosts.slice(1)) expect(getCapacity(h.db, host.hostId, host.offering)).toMatchObject({ launchFailures: 0, nextLaunchAt: null });
  });

  test("what each runner is given is each host's own: stored and shown for the host that said it, and for no other", async () => {
    const { h, hosts, up } = await pool(kinds);
    const GIB = 1024 ** 3;
    const engineOf = (host: PairedStandIn) => (host.kind === "mac" ? nativeFacts() : linuxFacts(host.kind === "linux-x64" ? "x64" : "arm64")).engine;
    const say = (host: PairedStandIn, perRunner?: object) =>
      pollMac(h, host.token, 1, up.get(host.hostId)!.map((runner) => runner.id), {
        engine: { measuredAgoMs: 0, facts: engineOf(host), errors: [], ...(perRunner ? { perRunner } : {}) },
      });
    const given = (index: number) => ({ cpus: index + 1, memoryBytes: (index + 1) * GIB, pidsLimit: 512 * (index + 1), hardened: index % 2 === 0 });
    const shown = async () => (await snapshot(h)).hosts.map((host) => host.perRunner);
    // Before any of them has said: nothing is made up for a host.
    expect(await shown()).toEqual(hosts.map(() => null));
    // All but the last say, each something different; the last reports its engine as a worker before 0.5.1 does.
    for (const [index, host] of hosts.slice(0, -1).entries()) await say(host, given(index));
    await say(hosts.at(-1)!);
    expect(await shown()).toEqual([...hosts.slice(0, -1).map((_, index) => given(index)), null]);
    // One host turns hardening off: its card changes, and no other.
    await say(hosts[0]!, { ...given(0), hardened: false });
    expect(await shown()).toEqual([{ ...given(0), hardened: false }, ...hosts.slice(1, -1).map((_, index) => given(index + 1)), null]);
    // It decides nothing: every offering is as it was, and no runner was started or stopped for it.
    for (const host of hosts) {
      expect((await offeringView(h, host)).capacity).toMatchObject({ status: "idle", actual: { idle: 1, busy: 0 } });
      expect(unended(h, host.hostId)).toBe(1);
    }
    // Revoking the host that said it takes its description with it.
    expect((await h.operator("POST", revokePath(h, hosts[0]!.hostId), { confirm: true })).status).toBe(200);
    expect(await shown()).toEqual([...hosts.slice(1, -1).map((_, index) => given(index + 1)), null]);
  });

  test("revoking one host ends its credential and its runners, and nothing of any other", async () => {
    const { h, hosts } = await unaffected(async ({ h, hosts }) => {
      const [first] = hosts;
      expect((await h.operator("POST", revokePath(h, first!.hostId), { confirm: true })).status).toBe(200);
      await h.reconciler.tick();
      expect((await h.worker("/poll", { workerVersion: "0.6.0", sessionId: "s".repeat(20) }, first!.token)).status).toBe(401);
    });
    const shown = await snapshot(h);
    expect(shown.hosts.map((host) => host.id)).toEqual(hosts.slice(1).map((host) => host.hostId));
    expect(shown.pool.hosts).toBe(count - 1);
    // The other credentials are what they were.
    for (const host of hosts.slice(1)) expect((await pollMac(h, host.token, 1, [])).command).toBeDefined();
  });
});

describe("capacity per host (US2)", () => {
  test("over a long run with jobs on both hosts, neither is ever above what was asked of it or what it allows", async () => {
    const { h, hosts, up } = await pool(["mac", "linux-x64"], 2);
    const [a, b] = hosts;
    // Host a is asked for 2 and allows 2; host b is then lowered to 1 on the host itself.
    const limits = new Map([[a!.hostId, { capacity: 2, maximum: 2 }], [b!.hostId, { capacity: 2, maximum: 2 }]]);
    const running = new Map(hosts.map((host) => [host.hostId, [...up.get(host.hostId)!]]));
    let peak = 0;
    const sample = () => {
      for (const host of hosts) {
        const { capacity, maximum } = limits.get(host.hostId)!;
        const n = unended(h, host.hostId);
        expect(n).toBeLessThanOrEqual(capacity);
        expect(n).toBeLessThanOrEqual(maximum);
        peak = Math.max(peak, n);
      }
    };
    let served = 0;
    for (let round = 0; round < 40; round++) {
      h.clock.advance(15_000);
      for (const host of hosts) {
        const mine = running.get(host.hostId)!;
        // From round 20 host b allows one: it reports that, and is held to it once it has retired what is above it.
        const maximum = host === b && round >= 20 ? 1 : 2;
        // A job arrives for one runner of this host every other round.
        const runner = (round + (host === a ? 0 : 1)) % 2 === 0 ? mine.shift() : undefined;
        if (runner) {
          await serve(h, host, runner);
          served++;
          sample();
        }
        // A lowered maximum retires what is above it; the stand-in does as it is told.
        for (;;) {
          const command = await pollMac(h, host.token, maximum, mine.map((r) => r.id));
          if (command.command === "retire") {
            const index = mine.findIndex((r) => r.id === command.runnerId);
            const [gone] = mine.splice(index, 1);
            await report(h, host.token, gone!.id, { type: "container_exited", exitCode: 0 });
            await report(h, host.token, gone!.id, { type: "cleanup", containerRemoved: true });
            await h.reconciler.tick();
            limits.set(host.hostId, { capacity: 2, maximum });
            sample();
            continue;
          }
          if (command.command !== "start") break;
          expect((await claim(h, host.token, command.runner)).status).toBe(200);
          await report(h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
          h.github.goOnline(command.runner.name);
          mine.push(command.runner);
          sample();
        }
        await h.reconciler.tick();
        sample();
      }
    }
    expect(served).toBeGreaterThanOrEqual(30);
    expect(peak).toBe(2);
    expect(unended(h, b!.hostId)).toBeLessThanOrEqual(1);
    expect((await hostView(h, b!.hostId)).maximum).toMatchObject({ value: 1, setOn: "host" });
    // The saved target of the lowered host followed its maximum; the other host's did not move.
    expect(getCapacity(h.db, b!.hostId, b!.offering).target).toBe(1);
    expect(getCapacity(h.db, a!.hostId, a!.offering).target).toBe(2);
  });

  test("asking one host for more than it allows is refused with what it allows, and changes nothing anywhere", async () => {
    const { h, hosts } = await pool(["mac", "linux-x64"]);
    const before = hosts.map((host) => rowsOf(h, host.hostId));
    const res = await setCapacity(h, { target: 3 }, hosts[1]!.hostId);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "over_host_maximum", max: 1, requested: 3 });
    expect(hosts.map((host) => rowsOf(h, host.hostId))).toEqual(before);
  });

  test("a route that names another host's offering, or no host, is refused", async () => {
    const { h, hosts } = await pool(["mac", "linux-x64"]);
    const [a, b] = hosts;
    const wrong = await h.operator("PUT", capacityPath(h, a!.hostId, b!.offering), { enabled: true });
    expect([wrong.status, ((await wrong.json()) as any).error]).toEqual([404, "offering_not_found"]);
    const nobody = await h.operator("PUT", capacityPath(h, "host_nobody", LINUX_ARM64), { enabled: true });
    expect([nobody.status, ((await nobody.json()) as any).error]).toEqual([404, "host_not_found"]);
    const retry = await h.operator("POST", retryPath(h, "host_nobody", LINUX_ARM64));
    expect(retry.status).toBe(404);
  });
});

describe("after a server restart (US2)", () => {
  test("every host must reconcile before anything is started on it, and the one that reports first is served first", async () => {
    const { h, hosts, up } = await pool(["mac", "linux-x64"]);
    const [a, b] = hosts;
    // A job is running on host a when the server stops.
    const [busy] = up.get(a!.hostId)!;
    h.github.takeJob(busy!.name);
    await h.reconciler.tick();
    // Host b's runner ended just before, so it is owed a replacement.
    await serve(h, b!, up.get(b!.hostId)![0]!);

    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    expect((await snapshot(restarted)).hosts.map((host) => host.reconcile.state)).toEqual(["required", "required"]);
    const jitBefore = h.github.jitCalls.length;
    await restarted.reconciler.tick();
    await restarted.reconciler.tick();
    // Nothing is started on a host that has not reported.
    expect(h.github.jitCalls).toHaveLength(jitBefore);

    // Host b reports first: it is reconciled and served while host a stays away.
    const [replacement] = await bringUp(restarted, b!.token);
    expect(replacement).toBeDefined();
    expect((await hostView(restarted, b!.hostId)).reconcile.state).toBe("complete");
    expect((await hostView(restarted, a!.hostId)).reconcile.state).toBe("required");
    expect(h.github.jitCalls).toHaveLength(jitBefore + 1);
    expect(h.github.jitCalls.at(-1)!.labels).toContain(b!.deploymentLabel);

    // Host a returns with its busy runner: recognised and kept.
    expect((await pollMac(restarted, a!.token, 1, [busy!.id])).command).not.toBe("retire");
    await restarted.reconciler.tick();
    expect((await record(restarted, busy!.id)).runner).toMatchObject({ state: "busy", hostId: a!.hostId });
    expect((await hostView(restarted, a!.hostId)).reconcile.state).toBe("complete");
    expect(unended(restarted, a!.hostId)).toBe(1);
  });
});

describe("revoking one host of several (FR-030)", () => {
  test("what is left to do on the revoked machine is shown while the others serve, until a host is paired again", async () => {
    const { h, hosts, up } = await pool(["mac", "linux-x64"]);
    const [a, b] = hosts;
    expect((await h.operator("POST", revokePath(h, a!.hostId), { confirm: true })).status).toBe(200);
    await h.reconciler.tick();

    const after = await snapshot(h);
    expect(after.hosts.map((host) => host.id)).toEqual([b!.hostId]);
    expect(after.lastRevocation).toMatchObject({ hostName: "host-a", withdrawn: 1, outstanding: [] });
    expect(after.lastRevocation!.hostSteps.join(" ")).toContain("running-man-worker cleanup");
    // The other host is untouched: paired, enabled, its runner still registered.
    expect(unended(h, b!.hostId)).toBe(1);
    expect([...h.github.runners.values()].map((runner) => runner.name)).toEqual(up.get(b!.hostId)!.map((runner) => runner.name));

    // As with one host: the notice goes when a host is paired afterwards.
    h.clock.advance(1_000);
    await pairHost(h, { standIn: standInOf("linux-arm64", 2), name: "host-c", deploymentLabel: "host-c" });
    expect((await snapshot(h)).lastRevocation).toBeNull();
  });

  test("a registration GitHub will not let go stays shown when another host is revoked after it", async () => {
    const { h, hosts, up } = await pool(["mac", "linux-x64", "linux-arm64"]);
    const [a, b] = hosts;
    const [busy] = up.get(a!.hostId)!;
    h.github.takeJob(busy!.name);
    await h.reconciler.tick();
    expect((await h.operator("POST", revokePath(h, a!.hostId), { confirm: true, confirmBusy: true })).status).toBe(200);
    expect((await snapshot(h)).lastRevocation).toMatchObject({ hostName: "host-a", outstanding: [{ runnerName: busy!.name }] });

    // Host b had nothing busy: its revocation leaves nothing to withdraw, and must not hide what host a still has in GitHub.
    h.clock.advance(1_000);
    expect((await h.operator("POST", revokePath(h, b!.hostId), { confirm: true })).status).toBe(200);
    expect([...h.github.runners.values()].map((runner) => runner.name)).toContain(busy!.name);
    expect((await snapshot(h)).lastRevocation).toMatchObject({ hostName: "host-a", outstanding: [{ runnerName: busy!.name, githubStatus: "busy with a job" }] });

    // Once GitHub lets it go, the latest revocation is the one shown, as before.
    h.github.completeJob(busy!.name);
    h.clock.advance(REVOKE_RETRY_MS);
    await h.reconciler.tick();
    expect((await snapshot(h)).lastRevocation).toMatchObject({ hostName: "host-b", outstanding: [] });
  });
});

describe("an interrupted job (US2)", () => {
  test("is shown with its host and cause, is never re-run, and starts nothing on another host", async () => {
    const { h, hosts, up } = await pool(["mac", "linux-x64"]);
    const [a, b] = hosts;
    const [busy] = up.get(a!.hostId)!;
    h.github.takeJob(busy!.name);
    await h.reconciler.tick();
    const startsOnB = h.github.jitCalls.filter((call) => call.labels.includes(b!.deploymentLabel)).length;
    const writesBefore = h.github.writes().length;

    expect((await h.operator("POST", revokePath(h, a!.hostId), { confirm: true, confirmBusy: true })).status).toBe(200);
    for (let i = 0; i < 5; i++) {
      h.clock.advance(15_000);
      await pollMac(h, b!.token, 1, up.get(b!.hostId)!.map((runner) => runner.id));
      await h.reconciler.tick();
    }
    const shown = (await record(h, busy!.id)).runner;
    expect(shown).toMatchObject({ state: "failed", hostId: a!.hostId, hostName: "host-a", interruption: { interrupted: true, cause: "revoked" } });
    // Nothing was started on the other host because of it.
    expect(h.github.jitCalls.filter((call) => call.labels.includes(b!.deploymentLabel))).toHaveLength(startsOnB);
    expect(unended(h, b!.hostId)).toBe(1);
    // All that was asked of GitHub since is to withdraw that host's registration if it is idle: no job is created,
    // re-run or re-queued, no runner is registered, and the other host's registration is still there.
    const written = h.github.writes().slice(writesBefore).map((entry) => entry.method);
    expect(written.every((method) => method === "retireIdleRunner" || method === "deleteRunner")).toBe(true);
    expect([...h.github.runners.values()].map((runner) => runner.name)).toContain(up.get(b!.hostId)![0]!.name);
    expect(h.github.log.map((entry) => entry.method).filter((method) => /rerun|dispatch|requeue|createJob/i.test(method))).toEqual([]);
  });
});

describe("offerings and labels (US3)", () => {
  test("an ARM64 host's runner carries the five ARM64 labels and an x64 host's the five x64 labels, as sent to GitHub", async () => {
    const { h, hosts } = await pool(["mac", "linux-x64", "linux-arm64"]);
    const sent = new Map(hosts.map((host) => [host.name, h.github.jitCalls.find((call) => call.labels.includes(host.deploymentLabel))!.labels]));
    expect(Object.fromEntries(sent)).toEqual({
      "host-a": ["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a"],
      "host-b": ["self-hosted", "linux", "X64", "docker-container", "rm-host-b"],
      "host-c": ["self-hosted", "linux", "ARM64", "docker-container", "rm-host-c"],
    });
    const shown = await snapshot(h);
    expect(shown.runners.map((runner) => [runner.hostName, runner.offering, runner.runnerArch]).sort()).toEqual([
      ["host-a", LINUX_ARM64, "arm64"],
      ["host-b", LINUX_X64, "x64"],
      ["host-c", LINUX_ARM64, "arm64"],
    ]);
    // The architecture came from each host's measurement: the names say nothing of it.
    expect(shown.hosts.map((host) => [host.name, host.architecture.value])).toEqual([
      ["host-a", "arm64"],
      ["host-b", "x86_64"],
      ["host-c", "aarch64"],
    ]);
  });

  test("the four labels a 0.5.0 workflow names are contained in what an upgraded Mac's runner carries", async () => {
    const h = createHarness();
    await selectRepo(h);
    // Paired as 0.5.0 did: no name, no label, a worker that reports no offerings.
    const { hostId, token } = await pairHost(h);
    await enable(h, token);
    await bringUp(h, token);
    const [call] = h.github.jitCalls;
    for (const label of ["self-hosted", "linux", "ARM64", "running-man-mac"]) expect(call!.labels).toContain(label);
    expect(call!.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"]);
    expect((await hostView(h, hostId)).offerings.map((o) => [o.offering, o.source])).toEqual([[LINUX_ARM64, "implied"]]);
  });

  test("a name that suggests another architecture decides nothing", async () => {
    const h = createHarness();
    await selectRepo(h);
    const host = await pairHost(h, { standIn: standInOf("linux-x64", 0), name: "arm64-mac-mini", deploymentLabel: "apple-silicon" });
    await enable(h, host.token, 1, 1, host.hostId);
    await bringUp(h, host.token);
    expect(h.github.jitCalls[0]!.labels).toEqual(["self-hosted", "linux", "X64", "docker-container", "apple-silicon"]);
  });
});

describe("emulation refused (US3)", () => {
  test("an image with no build for the host's architecture holds that host's offering, registers nothing, and leaves the other host serving", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [arm, x64] = await pairHosts(h, ["mac", "linux-x64"]);
    // The x64 host measures an image that is ARM64 only.
    const facts = linuxFacts("x64", DEFAULT_RUNNER_IMAGE);
    facts.image.architecture = "arm64";
    facts.runnerBinary = null as never;
    await checkImage(h, x64!.token, facts.image.ref!, facts);
    await enable(h, arm!.token, 1, 1, arm!.hostId);
    expect((await setCapacity(h, { enabled: true }, x64!.hostId)).status).toBe(200);
    await h.reconciler.tick();
    await pollMac(h, x64!.token, 1);
    await h.reconciler.tick();

    const held = (await offeringView(h, x64!)).capacity!;
    expect(held.status).not.toBe("idle");
    expect(JSON.stringify(held)).toContain("arm64");
    expect(h.github.jitCalls.filter((call) => call.labels.includes(x64!.deploymentLabel))).toEqual([]);
    expect(unended(h, x64!.hostId)).toBe(0);
    // The ARM64 host is unaffected.
    expect(await bringUp(h, arm!.token)).toHaveLength(1);
    expect((await offeringView(h, arm!)).capacity).toMatchObject({ status: "idle" });
  });

  test("an engine of another architecture than the machine is refused at the engine, by what was measured", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [x64] = await pairHosts(h, ["linux-x64"]);
    const facts = linuxFacts("x64", DEFAULT_RUNNER_IMAGE);
    facts.engine!.architecture = "aarch64";
    await checkImage(h, x64!.token, facts.image.ref!, facts);
    expect((await setCapacity(h, { enabled: true }, x64!.hostId)).status).toBe(200);
    await h.reconciler.tick();
    const shown = await hostView(h, x64!.hostId);
    expect(shown.lastCheck).toMatchObject({ pass: false });
    expect(shown.lastCheck!.reasons.join(" ")).toContain("aarch64");
    expect(h.github.jitCalls).toEqual([]);
  });

  test("a worker that reports an offering of another architecture than its machine measured has it refused and recorded once", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [x64] = await pairHosts(h, ["linux-x64"]);
    const lie = { os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} };
    const honest = { os: "linux", arch: "x64", method: "docker-container", measuredAgoMs: 0, evidence: {} };
    for (let i = 0; i < 3; i++) await pollMac(h, x64!.token, 1, [], { offerings: [honest, lie] });
    expect((await hostView(h, x64!.hostId)).offerings.map((o) => o.offering)).toEqual([LINUX_X64]);
    expect(listSecurityEvents(h.db).filter((event) => event.kind === "offering_not_native")).toHaveLength(1);
  });
});

describe("unknown and withdrawn offerings (US3)", () => {
  // Something a later worker might report that this release cannot judge.
  const TART = { os: "macos", arch: "arm64", method: "some-later-vm", measuredAgoMs: 0, evidence: { tart: "2.0.0" } };
  const DOCKER = { os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} };

  test("a host that offers nothing may still say what it measured: it is shown, and decides and starts nothing", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [mac] = await pairHosts(h, ["mac"], { handshake: false });
    // An engine of another architecture: nothing is offered.
    await h.worker("/poll", { workerVersion: "0.6.0", sessionId: "nothing-offered-0001", maxRunners: 1, inventoryOk: true, runners: [], offerings: [] }, mac!.token);
    const facts = standInOf("mac", 1).facts(DEFAULT_RUNNER_IMAGE);
    facts.engine = { ...facts.engine, architecture: "x86_64" };
    const sent = await checkImage(h, mac!.token, DEFAULT_RUNNER_IMAGE, facts, undefined, LINUX_ARM64);
    expect(sent.status).toBe(204);
    const shown = await hostView(h, mac!.hostId);
    expect(shown.offerings).toEqual([]);
    expect(shown.lastCheck).toMatchObject({ pass: false });
    expect(shown.lastCheck!.reasons.join(" ")).toMatch(/engine/i);
    // No desired state came of it, and nothing can be asked of it.
    expect(h.db.query("SELECT COUNT(*) AS n FROM capacity").get()).toEqual({ n: 0 });
    const refused = await h.operator("PUT", capacityPath(h, mac!.hostId, LINUX_ARM64), { enabled: true });
    expect(refused.status).toBe(404);
    expect(h.github.jitCalls).toHaveLength(0);
    // What this release cannot judge is still refused.
    const unknown = await checkImage(h, mac!.token, DEFAULT_RUNNER_IMAGE, facts, undefined, "macos/arm64/some-later-vm");
    expect([unknown.status, ((await unknown.json()) as any).error]).toEqual([409, "offering_not_supported"]);
  });

  test("an offering this release does not know is shown as not supported, cannot be enabled, and is never started", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [mac] = await pairHosts(h, ["mac"]);
    await pollMac(h, mac!.token, 2, [], { offerings: [DOCKER, TART] });
    const shown = await hostView(h, mac!.hostId);
    expect(shown.offerings.map((o) => [o.offering, o.known, o.capacity === null, o.labels.length])).toEqual([
      [LINUX_ARM64, true, false, 5],
      ["macos/arm64/some-later-vm", false, true, 0],
    ]);
    const refused = await h.operator("PUT", capacityPath(h, mac!.hostId, "macos/arm64/some-later-vm"), { enabled: true });
    expect([refused.status, ((await refused.json()) as any).error]).toEqual([409, "offering_not_supported"]);
    await enable(h, mac!.token, 1, 2, mac!.hostId);
    const up = await bringUp(h, mac!.token, 2);
    expect(up).toHaveLength(1);
    expect(h.github.jitCalls.every((call) => call.labels.includes("linux"))).toBe(true);
    expect(h.db.query("SELECT COUNT(*) AS n FROM runners WHERE offering != ?").get(LINUX_ARM64)).toEqual({ n: 0 });
  });

  test("an offering the host stops reporting is marked no longer offered: idle runners retired, a busy one left alone, and its desired state back when it returns", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [mac] = await pairHosts(h, ["mac"]);
    await enable(h, mac!.token, 2, 2, mac!.hostId);
    const up = await bringUp(h, mac!.token, 2);
    expect(up).toHaveLength(2);
    const [busy, idle] = up;
    h.github.takeJob(busy!.name);
    await h.reconciler.tick();

    // Its engine is measured again and is no longer one it can run natively: it reports nothing.
    const ids = up.map((runner) => runner.id);
    const first = await pollMac(h, mac!.token, 2, ids, { offerings: [] });
    await h.reconciler.tick();
    const command = first.command === "retire" ? first : await pollMac(h, mac!.token, 2, ids, { offerings: [] });
    expect(command).toEqual({ command: "retire", runnerId: idle!.id });
    const withdrawn = await offeringView(h, mac!);
    expect(withdrawn.withdrawnAt).toBe(h.clock.time);
    expect((await record(h, busy!.id)).runner.state).toBe("busy");
    expect((await record(h, idle!.id)).runner.retireReason).toBe("offering_withdrawn");
    // What was asked of it is kept, and cannot be changed while it is not offered.
    expect(getCapacity(h.db, mac!.hostId, LINUX_ARM64)).toMatchObject({ enabled: true, target: 2 });
    const refused = await setCapacity(h, { enabled: true }, mac!.hostId);
    expect([refused.status, ((await refused.json()) as any).error]).toEqual([409, "offering_withdrawn"]);
    const jit = h.github.jitCalls.length;
    await report(h, mac!.token, idle!.id, { type: "container_exited", exitCode: 0 });
    await report(h, mac!.token, idle!.id, { type: "cleanup", containerRemoved: true });
    for (let i = 0; i < 3; i++) {
      await pollMac(h, mac!.token, 2, [busy!.id], { offerings: [] });
      await h.reconciler.tick();
    }
    expect(h.github.jitCalls).toHaveLength(jit);

    // It returns: the same desired state, a fresh check, and the slot is filled again.
    h.clock.advance(60_000);
    // It is checked afresh (the stand-in answers the check within its poll), and then the emptied slot is filled.
    const back: Up[] = [];
    for (let round = 0; round < 4 && !back.length; round++) {
      const next = await pollMac(h, mac!.token, 2, [busy!.id], { offerings: [DOCKER] });
      expect((await offeringView(h, mac!)).withdrawnAt).toBeNull();
      await h.reconciler.tick();
      if (next.command !== "start") continue;
      expect((await claim(h, mac!.token, next.runner)).status).toBe(200);
      await report(h, mac!.token, next.runner.id, { type: "container_started", containerId: "c-back" });
      back.push(next.runner);
    }
    expect(back).toHaveLength(1);
    expect((await record(h, busy!.id)).runner.state).toBe("busy");
    expect(getCapacity(h.db, mac!.hostId, LINUX_ARM64)).toMatchObject({ enabled: true, target: 2 });
    expect(h.github.jitCalls.length).toBe(jit + 1);
    const events = h.db.query("SELECT type FROM host_events WHERE host_id = ? ORDER BY id").all(mac!.hostId).map((row: any) => row.type);
    expect(events).toEqual(expect.arrayContaining(["offering_withdrawn", "offering_restored"]));
  });

  test("more than eight offerings, or one that is not an offering, is refused whole and changes nothing", async () => {
    const h = createHarness();
    await selectRepo(h);
    const [mac] = await pairHosts(h, ["mac"]);
    const before = rowsOf(h, mac!.hostId);
    const body = (offerings: unknown) => ({ workerVersion: "0.6.0", sessionId: "standin-session-mac-0-0001", maxRunners: 1, inventoryOk: true, runners: [], offerings });
    const many = Array.from({ length: 9 }, (_, i) => ({ os: "linux", arch: "arm64", method: `method-${i}`, measuredAgoMs: 0, evidence: {} }));
    for (const offerings of [many, [{ os: "linux" }], "linux/arm64/docker-container", [{ os: "linux", arch: "arm64", method: "docker container" }]]) {
      const res = await h.worker("/poll", body(offerings), mac!.token);
      expect(res.status).toBe(400);
    }
    expect(rowsOf(h, mac!.hostId)).toBe(before);
  });
});

describe("a third offering (T070)", () => {
  test("a host that offers two things has a desired state, a drain and a view for each, within the host's one maximum, with no schema change", async () => {
    const unregister = registerOfferingForTest({
      key: "linux/arm64/test-sandbox",
      os: "linux",
      arch: "arm64",
      method: "test-sandbox",
      labels: ["linux", "ARM64", "test-sandbox"],
      platform: "linux/arm64",
    });
    try {
      const h = createHarness();
      await selectRepo(h);
      const [host] = await pairHosts(h, ["linux-arm64"]);
      const SANDBOX = "linux/arm64/test-sandbox";
      const both = [
        { os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} },
        { os: "linux", arch: "arm64", method: "test-sandbox", measuredAgoMs: 0, evidence: {}, max: 1 },
      ];
      const tables = () => h.db.query("SELECT name, sql FROM sqlite_master ORDER BY name").all();
      const schema = JSON.stringify(tables());
      await pollMac(h, host!.token, 3, [], { offerings: both });
      const shown = await hostView(h, host!.hostId);
      expect(shown.offerings.map((o) => [o.offering, o.known, o.offeringMax, o.labels])).toEqual([
        [LINUX_ARM64, true, null, ["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a"]],
        [SANDBOX, true, 1, ["self-hosted", "linux", "ARM64", "test-sandbox", "rm-host-a"]],
      ]);
      expect(shown.maximum).toMatchObject({ value: 3, setOn: "host" });
      // A new offering starts as a new host does: not started, one asked for.
      expect(shown.offerings[1]!.capacity).toMatchObject({ enabled: false, everEnabled: false, target: 1 });

      // Each has its own desired state.
      expect((await setCapacity(h, { enabled: true, target: 2 }, host!.hostId, LINUX_ARM64)).status).toBe(200);
      expect((await setCapacity(h, { enabled: true, target: 1 }, host!.hostId, SANDBOX)).status).toBe(200);
      expect(getCapacity(h.db, host!.hostId, LINUX_ARM64)).toMatchObject({ enabled: true, target: 2 });
      expect(getCapacity(h.db, host!.hostId, SANDBOX)).toMatchObject({ enabled: true, target: 1 });

      // The offering's own maximum, and the host's one maximum across both.
      const overOffering = await setCapacity(h, { target: 2 }, host!.hostId, SANDBOX);
      expect([overOffering.status, ((await overOffering.json()) as any).error]).toEqual([409, "over_offering_maximum"]);
      const overHost = await setCapacity(h, { target: 3 }, host!.hostId, LINUX_ARM64);
      expect(overHost.status).toBe(409);
      expect(await overHost.json()).toMatchObject({ error: "over_host_maximum", max: 3, requested: 3, others: 1 });

      // Draining one offering leaves the other's desired state alone; draining the host covers both.
      expect((await setCapacity(h, { enabled: false }, host!.hostId, SANDBOX)).status).toBe(200);
      expect(getCapacity(h.db, host!.hostId, LINUX_ARM64).enabled).toBe(true);
      expect((await h.operator("PUT", `${hostPath(h, host!.hostId)}/capacity`, { drain: true })).status).toBe(200);
      expect([getCapacity(h.db, host!.hostId, LINUX_ARM64).enabled, getCapacity(h.db, host!.hostId, SANDBOX).enabled]).toEqual([false, false]);
      expect((await h.operator("PUT", `${hostPath(h, host!.hostId)}/capacity`, { drain: false })).status).toBe(200);
      expect([getCapacity(h.db, host!.hostId, LINUX_ARM64).enabled, getCapacity(h.db, host!.hostId, SANDBOX).enabled]).toEqual([true, true]);
      expect(JSON.stringify(tables())).toBe(schema);
    } finally {
      unregister();
    }
  });
});

describe("a 0.5.0 worker against this server (FR-017)", () => {
  test("pairs, reconciles, is checked and started without ever saying or hearing the word offering", async () => {
    const h = createHarness();
    await selectRepo(h);
    const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
    const received: Array<Record<string, unknown>> = [];
    const worker = h.worker;
    h.worker = (async (path: string, body: unknown, token?: string) => {
      sent.push({ path, body: (body ?? {}) as Record<string, unknown> });
      const res = await worker(path, body, token);
      if (res.headers.get("content-type")?.includes("json")) received.push((await res.clone().json()) as Record<string, unknown>);
      return res;
    }) as typeof h.worker;

    // Exactly what 0.5.0 sends: no `os` at pairing, no offerings in a poll; and no name or label was asked for.
    const worker050 = {
      description: { ...hostDescription, workerVersion: "0.5.0" },
      session: "worker-050-session-0001",
      workerVersion: "0.5.0",
      facts: (imageRef?: string) => nativeFacts(imageRef),
      offerings: null,
    };
    const paired = await pairHost(h, { standIn: worker050 });
    expect(paired.token).toStartWith("rmh_");
    const token = paired.token;
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    expect(runner).toBeDefined();
    await serve(h, { hostId: paired.hostId, token } as PairedStandIn, runner!);
    expect((await record(h, runner!.id)).runner).toMatchObject({ state: "finished", offering: LINUX_ARM64 });

    // It said nothing of offerings, and was told nothing of them.
    expect(sent.some((request) => "offerings" in request.body || "offering" in request.body)).toBe(false);
    const commands = received.filter((answer) => "command" in answer);
    expect(commands.map((answer) => answer.command)).toEqual(expect.arrayContaining(["start"]));
    for (const answer of commands) expect("offering" in answer).toBe(false);
    for (const answer of commands) if (answer.runner) expect("offering" in (answer.runner as object)).toBe(false);
    // What it is to the server: one host, one implied offering, the labels 0.5.0 workflows name and one more.
    const host = await hostView(h, paired.hostId);
    expect({ os: host.os, name: host.name, deploymentLabel: host.deploymentLabel, worker: host.worker }).toEqual({
      os: null,
      name: hostDescription.displayName,
      deploymentLabel: "running-man-mac",
      // Since 009 increment B: an old worker is behind, says nothing of how it is installed, and cannot be updated from here.
      worker: { version: "0.5.0", supported: true, match: false, relation: "behind", selfUpdate: expect.objectContaining({ able: false, reason: "worker_too_old" }), install: null, update: null },
    });
    expect(host.offerings.map((o) => [o.offering, o.source, o.known])).toEqual([[LINUX_ARM64, "implied", true]]);
    expect(h.github.jitCalls[0]!.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"]);
  });

  test("a 0.5.0 worker and a 0.6.0 worker serve side by side", async () => {
    const h = createHarness();
    await selectRepo(h);
    const old = await pairHost(h);
    const current = await pairHost(h, { standIn: standInOf("linux-x64", 1), name: "rack", deploymentLabel: "rm-rack" });
    await enable(h, old.token, 1, 1, old.hostId);
    await enable(h, current.token, 1, 1, current.hostId);
    expect(await bringUp(h, old.token)).toHaveLength(1);
    expect(await bringUp(h, current.token)).toHaveLength(1);
    const shown = await snapshot(h);
    expect(shown.hosts.map((host) => [host.offerings[0]!.source, host.offerings[0]!.offering])).toEqual([
      ["implied", LINUX_ARM64],
      ["reported", LINUX_X64],
    ]);
    expect(shown.pool.runners).toMatchObject({ idle: 2, busy: 0 });
  });
});

describe("what the source says (T069)", () => {
  const ROOTS = ["src", "shared", "worker", "frontend/src"];
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? (entry.name === "node_modules" ? [] : files(join(dir, entry.name))) : /\.(ts|tsx|css)$/.test(entry.name) ? [join(dir, entry.name)] : []
    );
  const root = join(import.meta.dir, "..", "..");
  const sources = ROOTS.flatMap((dir) => files(join(root, dir)));

  test("no deferred work is written into the code", () => {
    expect(sources.length).toBeGreaterThan(200);
    const marker = ["TO", "DO"].join("");
    expect(sources.filter((file) => new RegExp(`\\b${marker}\\b`).test(readFileSync(file, "utf8")))).toEqual([]);
  });

  test("nothing assumes a single host any more: the single-host lookups are gone", () => {
    const gone = [["get", "PairedHost"].join(""), ["build", "Labels"].join(""), ["FIXED", "LABELS"].join("_")];
    // The suites that assert their absence name them; nothing else may.
    const code = sources.filter((file) => !/\.test\.tsx?$/.test(file));
    for (const name of gone) expect(code.filter((file) => readFileSync(file, "utf8").includes(name))).toEqual([]);
  });
});
