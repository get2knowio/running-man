/**
 * Engine runners in the real run loop (013, increment B): the worker's own container method beside
 * `sbx-sandbox`, against an in-process server, the fake GitHub and a scripted `sbx` (worker/testing-sbx.ts).
 * Nothing here is a real sandbox; what a Mac does is specs/013-engine-runners/evidence/acceptance-sbx-mac.md.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LINUX_ARM64, LINUX_ARM64_SBX } from "../shared/offerings";
import { HELD_CHECK_RESEND_MS } from "../shared/recovery";
import type { Snapshot } from "../shared/snapshot";
import { launchGate } from "../src/core/reconcile";
import { listActiveHosts } from "../src/db/hosts";
import { listSlotRunners } from "../src/db/runners";
import { capacityPath, createHarness, pairHost, selectRepo, soleHost, standInOf, type Harness } from "../tests/support";
import { LICENCE_CONSTRAINT, engineRoot, noteBlocked } from "./engine-config";
import { closeWritableScript, HOME_WRITABLE_MARK, RUNNER_LAUNCH_SCRIPT } from "./docker";
import { cli, pairingToken, withCode } from "./harness";
import { journalPath } from "./journal";
import { DUE_EVERY_MS, ENGINE_EVERY_MS } from "./loop";
import { EXIT, main } from "./main";
import { LAUNCHER, markOf, RECHECK_AFTER_MS, sandboxName } from "./methods/sbx";
import { runnerRest } from "./methods/sbx-env";
import { until as untilWithin } from "./testing";
import { VERSION } from "../shared/version";
import { makeWorkspace } from "./methods/sbx-folder";
import { FAKE_LAN, FakeSbxMac } from "./testing-sbx";

/** These tests open real listeners and run whole checks; on a busy machine that takes longer than the default allows. */
const until = (condition: () => boolean | Promise<boolean>) => untilWithin(condition, 20_000);

const SHA = "b".repeat(64);
/** The second image the stand-in makes at the first save: a tag of sixteen hex characters, as reported. */
const KIT = "sandbox-kit-assembled:0000000000000001";
/** The second name the tool gives a template's own image, with the first sandbox made from it (reported, third run). */
const ALIAS = "sandbox-kit-assembled:0000000000000004";
const setCapacity = (h: Harness, offering: string, body: { enabled?: boolean; target?: number }) => h.operator("PUT", capacityPath(h, soleHost(h.db)!.id, offering), body);

const LOOKUPS: Record<string, string[] | null> = {
  "intranet.example.org": ["93.184.216.34", "10.0.0.7"],
  "rebind.example.org": ["127.0.0.1"],
  "six.example.org": ["fd12:3456::1"],
  "unknown.example.org": null,
};

async function paired(prepare: (mac: FakeSbxMac) => void = () => {}) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const mac = new FakeSbxMac();
  prepare(mac);
  const c = cli(h, mac);
  // Where a name leads is never asked of a real resolver here.
  c.io.sbx = { lanAddress: () => FAKE_LAN, lookup: async (name) => (name in LOOKUPS ? LOOKUPS[name]! : ["93.184.216.34"]) };
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
  return { h, mac, c };
}

/** A Mac whose owner turned engine runners on, running the loop. */
async function running(prepare: (mac: FakeSbxMac) => void = () => {}, max: number | null = 1) {
  const { h, mac, c } = await paired(prepare);
  expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
  if (max !== null) expect(await main(["limit", "--offering", LINUX_ARM64_SBX, String(max)], c.io)).toBe(EXIT.ok);
  const enabledOutput = c.output();
  mac.sbxCalls.length = 0;
  const polls: Array<Record<string, any>> = [];
  const checks: Array<Record<string, any>> = [];
  const events: Array<{ runnerId: string; body: Record<string, any> }> = [];
  const bodies: string[] = [];
  const forward = c.io.fetch!;
  /** What the server answers a claim with, where a test wants it refused: a status, or no answer at all. */
  const claims: { refuse: number | "unreachable" | null; asked: number } = { refuse: null, asked: 0 };
  c.io.fetch = (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/claim")) {
      claims.asked += 1;
      if (claims.refuse === "unreachable") return Promise.reject(new Error("connection refused"));
      if (claims.refuse !== null) return Promise.resolve(new Response(JSON.stringify({ error: "the launch is no longer wanted" }), { status: claims.refuse, headers: { "content-type": "application/json" } }));
    }
    bodies.push(String(init.body ?? ""));
    if (path.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
    if (path.endsWith("/checks")) checks.push(JSON.parse(String(init.body)));
    if (path.endsWith("/events")) events.push({ runnerId: path.split("/").at(-2)!, body: JSON.parse(String(init.body)) });
    return forward(url, init);
  };
  const start = () => main(["run"], c.io);
  const done = start();
  const host = () => soleHost(h.db)!;
  const view = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts[0]!;
  const engineOffering = async () => (await view()).offerings.find((o) => o.offering === LINUX_ARM64_SBX)!;
  const tick = () => h.reconciler.tick();
  /** The next report of what the machine offers, and the server's look at it. */
  const report = async () => {
    const before = polls.length;
    mac.elapse(ENGINE_EVERY_MS + 1);
    await until(() => polls.length > before + 1);
    await tick();
  };
  const online = () => {
    for (const runner of listSlotRunners(h.db, host().id)) if (runner.state === "starting") h.github.goOnline(runner.name);
  };
  await until(() => host().offeringsReportedAt !== null && launchGate(h.core, host(), LINUX_ARM64) === null);
  return {
    h, mac, c, polls, checks, events, bodies, claims, view, engineOffering, tick, report, online, host, enabledOutput,
    gate: () => launchGate(h.core, host(), LINUX_ARM64_SBX),
    finish: async () => (c.stop.abort(), done),
  };
}

describe("013 increment B in the run loop: a Mac with containers and engine runners", () => {
  test("held until its gates are measured true, then one job in one new sandbox, the secret on standard input only", async () => {
    const w = await running();
    const { h, mac } = w;
    // Both kinds are said; the engine kind is there from the first report, held, with the reason.
    expect(w.polls.at(-1)!.offerings.map((o: any) => `${o.os}/${o.arch}/${o.method}`)).toEqual([LINUX_ARM64, LINUX_ARM64_SBX]);
    expect(w.polls[0]!.offerings[1]).toMatchObject({ max: 1, evidence: { kind: "engine", hold: "separation_not_measured" } });
    expect(w.c.output()).toContain(`This Mac offers: ${LINUX_ARM64}, ${LINUX_ARM64_SBX}.`);

    // Its check is asked for and made, by data — with ONE stand-in sandbox: at a maximum of one there is no
    // neighbour to test, and the finding says so (changed with #189; it was two, and "not_reached"). The host
    // says with it that every sandbox is tested before it is given a runner.
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    const check = w.checks.find((entry) => entry.offering === LINUX_ARM64_SBX)!;
    expect(check.verification.measured).toMatchObject({ kind: "engine", "sep.control": "reached", "sep.host": "not_reached", "sep.peer": "not_applicable", "sep.lan": "not_measured", validates: "each", validated_ok: "0", validated_failed: "0" });
    // (And before it the one named as a runner's sandbox is, made and removed.)
    expect(mac.sbxArgs().filter((args) => args[0] === "create")).toHaveLength(2);
    expect(check.isolation).toBeUndefined();
    await w.report();
    await until(() => w.gate() === null);
    const offering = await w.engineOffering();
    expect(offering.labels).toEqual(["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox", "running-man-mac-sandbox"]);
    expect(offering.engine).toMatchObject({ tool: "sbx 0.57.0", hold: null, separation: { host: "not_reached", peer: "not_applicable", lan: "not_measured" }, hostAgent: "not_reachable", innerEngine: "ok", egress: "limited", egressNames: 27, survivesWorker: null, validation: { passed: 0, failed: 0, lastFailure: null } });
    expect(offering.offeringMax).toBe(1);

    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    mac.holdSessions = true;
    const name = () => sandboxName(markOf(w.host().id), listSlotRunners(h.db, w.host().id, LINUX_ARM64_SBX)[0]!.id);
    await until(async () => (await w.tick(), mac.sessions.size === 1));
    w.online();
    await w.tick();
    const runner = listSlotRunners(h.db, w.host().id, LINUX_ARM64_SBX)[0]!;
    // Registered with the engine kind's labels: not `linux`, not the host's own label.
    expect(h.github.jitCalls.at(-1)!.labels).toEqual(["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox", "running-man-mac-sandbox"]);
    expect(runner.labels).not.toContain("linux");
    expect(runner.labels).not.toContain("running-man-mac");

    // The one-job configuration: on the session's standard input, and nowhere else at all.
    const session = mac.sbxCalls.find((call) => call.args.includes(LAUNCHER))!;
    const secret = session.options.stdin!.trimEnd();
    expect(secret.length).toBeGreaterThan(10);
    expect(session.args).toEqual(["exec", "-i", "--no-progress", name(), "/bin/bash", "-c", LAUNCHER]);
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain(secret);
    expect(mac.calls.map((call) => JSON.stringify(call.env ?? {})).join("\n")).not.toContain(secret);
    expect(w.c.output()).not.toContain(secret);
    expect(w.bodies.filter((body) => body.includes(secret))).toEqual([]);
    expect(existsSync(journalPath(w.c.io.home)) ? readFileSync(journalPath(w.c.io.home), "utf8") : "").not.toContain(secret);
    await until(async () => (await w.engineOffering()).capacity!.actual.idle === 1);
    expect(w.polls.at(-1)!.runners.map((entry: any) => entry.runnerId)).toContain(runner.id);
    // The job's own sandbox was tested before the claim: the control's rule for one port of this host was made
    // and SEEN gone before the session, and the dashboard counts it. No stand-in was made for the launch.
    const steps = mac.sbxArgs().filter((args) => args.includes(name()) || args[4] === name());
    const at = (find: (args: string[]) => boolean) => steps.findIndex(find);
    expect(at((args) => args[0] === "policy" && args[1] === "rm" && args[5] === "--resource" && /^localhost:\d+$/.test(args[6] ?? ""))).toBeGreaterThan(-1);
    expect(at((args) => args[0] === "policy" && args[1] === "rm")).toBeLessThan(at((args) => args.includes(LAUNCHER)));
    expect([...mac.sandboxes.get(name())!.rules].some((rule) => rule.startsWith("localhost"))).toBe(false);
    expect(mac.sbxArgs().filter((args) => args[0] === "create")).toHaveLength(3);
    await w.report();
    expect((await w.engineOffering()).engine!.validation).toEqual({ passed: 1, failed: 0, lastFailure: null, recheckAt: null });

    // The runner ends when its job is over. The session's 0 is reported as what it is; the sandbox and its folder go.
    mac.endSession(name());
    await until(() => w.events.some((event) => event.runnerId === runner.id && event.body.type === "cleanup"));
    expect(w.events.filter((event) => event.runnerId === runner.id).map((event) => event.body.type)).toEqual(["container_started", "container_exited", "cleanup"]);
    expect(mac.names().filter((sandbox) => sandbox.includes(runner.id))).toEqual([]);
    expect(readdirSync(engineRoot(w.c.io.home))).not.toContain(runner.id);
    // Never the host's engine: no docker command was run for this runner.
    expect(mac.calls.filter((call) => call.argv[0] === "docker" && call.argv.join(" ").includes(runner.id))).toEqual([]);
    await w.finish();
  });

  test("while SSH agent forwarding is on nothing is made or started, the dashboard says why and what to run; turned off, it opens by itself", async () => {
    const w = await running((mac) => (mac.forwarding = "true"));
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    expect(w.gate()).toBe("offering_held");
    const held = await w.engineOffering();
    expect(held.engine!.hold).toMatchObject({ code: "host_agent_forwarded", detail: "SSH agent forwarding is not turned off in the tool." });
    expect(held.engine!.hold!.fix).toContain("sbx settings set ssh.agentForwardingEnabled false");
    expect(held.engine!.hold!.fix).toContain("Running Man does not change this setting for you");
    // The operator may ask for it; nothing starts, and the reason is the sentence they read.
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    for (let round = 0; round < 3; round++) (h.clock.advance(1000), await w.tick());
    expect(listSlotRunners(h.db, w.host().id, LINUX_ARM64_SBX)).toEqual([]);
    const asked = await w.engineOffering();
    expect(asked.capacity).toMatchObject({ status: "needs_action" });
    expect(asked.capacity!.sentence).toContain("No engine runner is started while it would");
    expect(asked.capacity!.hold).toMatchObject({ code: "host_agent_forwarded" });
    expect(asked.capacity!.hold!.action).toContain("sbx settings set ssh.agentForwardingEnabled false");
    // No sandbox was ever made, and the worker changed nothing of the tool.
    expect(mac.verbs().filter((verb) => verb === "run" || verb === "exec")).toEqual([]);
    expect(mac.sbxArgs().filter((args) => args[0] === "settings" && args[1] !== "get")).toEqual([]);
    expect(mac.forwarding).toBe("true");
    // The host's containers are not held by it.
    expect(launchGate(h.core, w.host(), LINUX_ARM64)).toBeNull();
    expect((await w.view()).reconcile.reason).toBeNull();

    // The owner turns it off. The next report lifts the first hold; the check, asked again by itself, measures the rest.
    mac.forwarding = "false";
    mac.holdSessions = true;
    h.clock.advance(HELD_CHECK_RESEND_MS + 1000);
    const before = w.checks.length;
    await w.report();
    // A check of the engine kind made SINCE then — not "the last check posted is the engine's": the server asks
    // for one kind a poll, and the containers' check may be asked for and posted right behind the engine's. The
    // kind's own check is the one read, wherever in the order it stands.
    const since = () => w.checks.slice(before).filter((check) => check.offering === LINUX_ARM64_SBX);
    await until(async () => (await w.tick(), since().length > 0));
    // And it is a measurement, not the hold over again: the agent was looked for inside a test sandbox.
    expect(since()[0]!.verification.measured).toMatchObject({ kind: "engine", host_agent: "not_reachable", "sep.control": "reached" });
    expect(since()[0]!.verification.measured.hold).toBeUndefined();
    await w.report();
    await until(async () => (await w.tick(), mac.sessions.size === 1));
    expect(w.gate()).toBeNull();
    await w.finish();
  });

  test("a sandbox that fails its validation is claimed for nothing: nothing is asked of GitHub, it is removed, the kind is held with the finding, and the job is served once a full check passes", async () => {
    const w = await running();
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    const creates = () => mac.sbxArgs().filter((args) => args[0] === "create").length;
    // (A full check makes two: the one named as a runner's sandbox is, and the test's own.)
    expect(creates()).toBe(2);
    // After the full check passed, something of the host's is shared into sandboxes: no stand-in will see it.
    mac.extraMounts.push("/Users/owner");
    const jitBefore = h.github.jitCalls.length;
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.c.output().includes("did not pass validation")));
    // Validation is before the claim: the server was never asked for the configuration, so GitHub was asked for nothing.
    expect(w.claims.asked).toBe(0);
    expect(h.github.jitCalls.length).toBe(jitBefore);
    expect(mac.sbxCalls.some((call) => call.args.includes(LAUNCHER))).toBe(false);
    expect(mac.sessions.size).toBe(0);
    // Removed, and seen gone.
    await until(() => mac.names().length === 0);
    expect(creates()).toBe(3);
    expect(w.c.output()).toContain("its sandbox did not pass validation (host_path_mounted), so it is given no runner and is removed. Nothing was asked of GitHub for it.");
    expect(w.c.output()).not.toContain("could not be seen to be removed");
    // Held on the host with the finding's own code — told at the next report, which follows at once.
    await until(async () => (await w.tick(), w.gate() === "offering_held"));
    const held = await w.engineOffering();
    expect(held.engine!.hold).toMatchObject({ code: "host_path_mounted" });
    expect(held.engine!.validation).toMatchObject({ passed: 0, failed: 1, lastFailure: { code: "host_path_mounted" } });
    // The job is not lost: the operator's ask stands, and is said to wait on the hold.
    expect(held.capacity).toMatchObject({ enabled: true, target: 1 });
    expect(JSON.stringify(held.capacity)).toContain("host_path_mounted");
    // Said once on the host, and nothing is made while it is held — however long, and whatever the server asks.
    for (let round = 0; round < 4; round++) {
      h.clock.advance(HELD_CHECK_RESEND_MS + 1000);
      await w.report();
    }
    expect(creates()).toBe(3);
    expect(w.claims.asked).toBe(0);
    expect(w.c.output().split("Engine runners (sbx-sandbox) are held (host_path_mounted)").length - 1).toBe(1);

    // Put right, and a check run by hand on the host: that one is the command's own; the running worker then
    // makes its full check itself, unasked, sends it, and the hold lifts.
    mac.extraMounts.length = 0;
    const hand = cli(h, mac);
    hand.io.home = w.c.io.home;
    hand.io.sbx = w.c.io.sbx;
    await main(["check"], hand.io);
    expect(hand.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    expect(hand.output()).toContain("The running worker was told of this check");
    expect(creates()).toBe(5);
    // The loop asks its method whether a check is owed every few seconds of its own clock; asking makes nothing.
    mac.elapse(DUE_EVERY_MS + 1);
    await until(() => w.c.output().includes("a full check, with one sandbox named as a runner's is, then one stand-in sandbox (a check was run by hand on this host)"));
    await until(() => creates() === 7);
    mac.holdSessions = true;
    await until(async () => (await w.tick(), w.gate() === null));
    await until(async () => (h.clock.advance(5_000), await w.tick(), mac.sessions.size === 1));
    expect(w.claims.asked).toBeGreaterThan(0);
    await w.report();
    expect((await w.engineOffering()).engine!.validation).toMatchObject({ passed: 1, failed: 1, lastFailure: { code: "host_path_mounted" } });
    await w.finish();
  });

  test("the one automatic re-check of a hold: five minutes on the worker makes one full check by itself; it passes, the hold lifts, the waiting job is served, and the dashboard says when it was made", async () => {
    const w = await running();
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    const creates = () => mac.sbxArgs().filter((args) => args[0] === "create").length;
    mac.extraMounts.push("/Users/owner");
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.c.output().includes("did not pass validation")));
    await until(() => mac.names().length === 0);
    await until(async () => (await w.tick(), w.gate() === "offering_held"));
    expect(creates()).toBe(3);
    expect((await w.engineOffering()).engine!.validation).toMatchObject({ failed: 1, recheckAt: null });
    // The cause goes away, and nobody runs anything on the host. Short of five minutes nothing is made …
    mac.extraMounts.length = 0;
    const AUTO = "the one automatic full check of the hold";
    await w.report();
    expect(creates()).toBe(3);
    expect(w.c.output()).not.toContain(AUTO);
    // … and once five minutes of this machine's own running time have passed since the hold began, one is.
    mac.elapse(RECHECK_AFTER_MS + DUE_EVERY_MS + 1);
    await until(() => w.c.output().includes(AUTO));
    await until(() => creates() === 5);
    mac.holdSessions = true;
    await until(async () => (await w.tick(), w.gate() === null));
    await until(async () => (h.clock.advance(5_000), await w.tick(), mac.sessions.size === 1));
    expect(w.claims.asked).toBeGreaterThan(0);
    await w.report();
    const after = (await w.engineOffering()).engine!;
    expect(after.hold).toBeNull();
    expect(after.validation).toMatchObject({ passed: 1, failed: 1 });
    expect(after.validation!.recheckAt).toBeGreaterThan(0);
    // Said once, and made once: more time brings no other.
    mac.elapse(RECHECK_AFTER_MS * 2);
    await w.report();
    expect(w.c.output().split(AUTO).length - 1).toBe(1);
    expect(mac.sbxArgs().filter((args) => args[0] === "create" && /-probe-/.test(args[4] ?? "")).length).toBe(2);
    await w.finish();
  });

  test("a sandbox that failed its validation and cannot be removed keeps its place and is removed as soon as it can be", async () => {
    const w = await running();
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    mac.sshAuthSock = "/run/host-services/ssh-auth.sock";
    mac.rmFails = true;
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.c.output().includes("could not be seen to be removed")));
    const runner = listSlotRunners(h.db, w.host().id, LINUX_ARM64_SBX)[0] ?? null;
    const name = mac.names().find((sandbox) => !/-probe-/.test(sandbox))!;
    expect(w.c.output()).toContain("what was made for a runner it was then not given could not be seen to be removed");
    expect(w.claims.asked).toBe(0);
    const asked = () => mac.sbxArgs().filter((args) => args[0] === "rm" && args[2] === name).length;
    const first = asked();
    await until(() => asked() > first);
    expect(mac.names()).toContain(name);
    expect(mac.sbxCalls.some((call) => call.args.includes(LAUNCHER))).toBe(false);
    mac.rmFails = false;
    await until(() => !mac.names().includes(name));
    await until(() => w.c.output().includes("what was made for a runner it was then not given is removed now."));
    expect(runner === null || !mac.names().some((sandbox) => sandbox.includes(runner.id))).toBe(true);
    await w.finish();
  });

  for (const max of [0, 2]) {
    test(`no stand-in sandbox is made by the clock at a maximum of ${max}: across a simulated hour of reports and of the server's ticks, only the start's own check`, async () => {
      const w = await running(() => {}, max);
      const { h, mac } = w;
      await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
      await w.report();
      const made = () => mac.sbxArgs().filter((args) => args[0] === "create" || args[0] === "run").length;
      // (With the one named as a runner's: made and started like the others.)
      const first = max > 1 ? 6 : 4;
      expect(made()).toBe(first);
      const checksBefore = w.checks.filter((check) => check.offering === LINUX_ARM64_SBX).length;
      // An hour of the server's clock and the worker's, with the host in contact throughout: twenty seconds and
      // a report at a time. (An old server would have asked twelve times, and an old worker made twelve tests.)
      for (let step = 0; step < 180; step++) {
        h.clock.advance(20_000);
        mac.elapse(20_000);
        await w.report();
      }
      expect(made()).toBe(first);
      expect(mac.names()).toEqual([]);
      // The host was asked for checks throughout (in this harness every step counts as the host coming back, and a
      // host that comes back is asked for each kind again): it answered each, and made nothing for any of them.
      // That the server does not ask by the clock is tests/integration/engine-kind.test.ts.
      expect(w.checks.filter((check) => check.offering === LINUX_ARM64_SBX).length).toBeGreaterThan(checksBefore);
      expect(w.checks.filter((check) => check.offering === LINUX_ARM64_SBX).every((check) => check.verification.measured.validates === "each" && check.verification.measured.hold === undefined)).toBe(true);
      expect((await w.engineOffering()).engine).toMatchObject({ hold: null, validation: { passed: 0, failed: 0, lastFailure: null } });
      await w.finish();
    });
  }

  for (const [how, refuse] of [["refuses it (409)", 409], ["cannot be reached", "unreachable"]] as const) {
    test(`a sandbox made ready for a claim the server ${how} is removed at once: nothing is left to hold a place`, async () => {
      const w = await running();
      const { h, mac } = w;
      await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
      await w.report();
      await until(() => w.gate() === null);
      w.claims.refuse = refuse;
      mac.holdSessions = true;
      expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
      await until(async () => (await w.tick(), w.claims.asked > 0));
      await until(() => w.c.output().includes("Claim refused"));
      const runner = listSlotRunners(h.db, w.host().id, LINUX_ARM64_SBX)[0]!;
      const name = sandboxName(markOf(w.host().id), runner.id);
      // It was made before the claim, as this method does — and it is gone in the same pass, with no tick in between.
      expect(mac.sbxArgs().some((args) => args[0] === "create" && args.includes(name))).toBe(true);
      await until(() => !mac.names().includes(name));
      expect(mac.sbxArgs()).toContainEqual(["rm", "--force", name]);
      expect(mac.sessions.size).toBe(0);
      // It was never handed a runner configuration: no session, and nothing on anybody's standard input.
      expect(mac.sbxCalls.some((call) => call.args.includes(LAUNCHER))).toBe(false);
      // Its place is free: what the worker says it has holds no such runner. (A report may still carry it from a
      // listing made while the sandbox was there; the first one made from a listing after the removal does not.)
      const before = w.polls.length;
      await until(() => w.polls.length > before && !w.polls.at(-1)!.runners.map((entry: any) => entry.runnerId).includes(runner.id));
      expect(w.c.output()).not.toContain("could not be seen to be removed");
      await w.finish();
      expect(mac.names()).toEqual([]);
    });
  }

  test("what was made ready for a refused claim and cannot be removed is said, keeps its place, and is removed as soon as it can be", async () => {
    const w = await running();
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    w.claims.refuse = 409;
    mac.rmFails = true;
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.claims.asked > 0));
    await until(() => w.c.output().includes("could not be seen to be removed"));
    const runner = listSlotRunners(h.db, w.host().id, LINUX_ARM64_SBX)[0]!;
    const name = sandboxName(markOf(w.host().id), runner.id);
    expect(w.c.output()).toContain(`${runner.id}: what was made ready for the refused claim could not be seen to be removed`);
    expect(w.c.output()).toContain("It keeps its place, and its removal is tried again until it is gone.");
    // Still there, and still counted: never silently kept, never forgotten.
    expect(mac.names()).toContain(name);
    const asked = () => mac.sbxArgs().filter((args) => args[0] === "rm" && args[2] === name).length;
    const first = asked();
    await until(() => asked() > first);
    expect(mac.names()).toContain(name);
    // Said once, however often it is tried.
    expect(w.c.output().split("could not be seen to be removed").length - 1).toBe(1);
    // The tool removes again: gone at the next turn, by this same process, without a restart.
    mac.rmFails = false;
    await until(() => !mac.names().includes(name));
    await until(() => w.c.output().includes(`${runner.id}: what was made ready for the refused claim is removed now.`));
    await w.finish();
  });

  test("a sandbox's launcher closes the user's home and the runner's directory before the runner, by the same lines as a container's, and says when it could not", async () => {
    // The same fixed lines as the container's script, for the two fixed paths, before the configuration is read.
    expect(LAUNCHER).toContain(closeWritableScript("/home/agent") + closeWritableScript("/home/agent/actions-runner") + "IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG");
    expect(RUNNER_LAUNCH_SCRIPT).toBe(closeWritableScript("$0") + 'exec "$0/run.sh"');
    expect(LAUNCHER.endsWith("exec /home/agent/actions-runner/run.sh")).toBe(true);
    // Run for real, by this machine's /bin/sh, against directories of the test's own.
    const root = mkdtempSync(join(tmpdir(), "rm-close-"));
    const modes: string[] = [];
    for (const mode of [0o777, 0o775, 0o757, 0o755, 0o700]) {
      const dir = join(root, `d${mode.toString(8)}`);
      mkdirSync(dir);
      chmodSync(dir, mode);
      const ran = Bun.spawnSync(["/bin/sh", "-c", closeWritableScript(dir) + "echo done"], { stdout: "pipe", stderr: "pipe" });
      expect([ran.exitCode, ran.stdout.toString(), ran.stderr.toString()]).toEqual([0, "done\n", ""]);
      modes.push((statSync(dir).mode & 0o777).toString(8));
    }
    // Writing by group and others is taken away; reading and entering stay; what was closed is left as it was.
    expect(modes).toEqual(["755", "755", "755", "755", "700"]);
    // A directory that is not there: left alone, nothing said, and the runner's line still runs.
    const none = Bun.spawnSync(["/bin/sh", "-c", closeWritableScript(join(root, "missing")) + "echo done"], { stdout: "pipe", stderr: "pipe" });
    expect([none.stdout.toString(), none.stderr.toString()]).toEqual(["done\n", ""]);

    // Where it could not be changed the launcher says one fixed line; the worker notes it in fixed words and repeats nothing.
    const w = await running((m) => (m.sessionError = `${HOME_WRITABLE_MARK}: /home/agent is writable by group or others and could not be changed\nsomething else the session printed`));
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.c.output().includes("Note: in the sandbox of")));
    expect(w.c.output()).toContain("the runner's home or its directory was writable by group or others and could not be changed. The runner was started all the same");
    expect(w.c.output()).not.toContain("something else the session printed");
    await w.finish();
    void mac;
  });

  test("the default maximum is 0: turned on and measured, and still nothing can be asked of it", async () => {
    const w = await running(() => {}, null);
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    expect(w.polls.at(-1)!.offerings[1].max).toBe(0);
    expect((await w.engineOffering()).offeringMax).toBe(0);
    const refused = await setCapacity(w.h, LINUX_ARM64_SBX, { enabled: true, target: 1 });
    expect(refused.status).toBe(409);
    expect((await w.h.json(refused)).error).toBe("over_offering_maximum");
    // The container kind has no maximum of its own, as before.
    expect(w.polls.at(-1)!.offerings[0].max).toBeUndefined();
    await w.finish();
  });

  test("a tool that stops answering is said as that kind being unable; the host's containers go on being started", async () => {
    const w = await running();
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    mac.lsFails = true;
    await until(async () => (mac.elapse(1000), await w.tick(), w.polls.at(-1)!.unable !== undefined));
    expect(w.polls.at(-1)!.unable).toEqual(["sbx-sandbox"]);
    await until(async () => (mac.elapse(1000), await w.tick(), w.gate() === "method_unable"));
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1));
    expect(launchGate(h.core, w.host(), LINUX_ARM64)).toBeNull();
    await w.finish();
  });

  test("when the tool fails and prints the secret itself, it is in no log line, no report and no journal entry", async () => {
    const w = await running();
    const { h, mac } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    // The session is refused, and the tool's own message repeats what it was given.
    mac.sessionExit = 125;
    const original = mac.run.bind(mac);
    let secret = "";
    mac.run = async (argv, options) => {
      if (argv.includes(LAUNCHER)) {
        secret = options!.stdin!.trimEnd();
        mac.sessionError = `Error: could not start with input ${secret}`;
      }
      return original(argv, options);
    };
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "cleanup")));
    expect(secret.length).toBeGreaterThan(10);
    // The sandbox was there, so it is reported as started and ended: that it never came online is GitHub's to say.
    expect(w.events.find((event) => event.body.type === "container_exited")!.body.exitCode).toBe(125);
    expect(w.c.output()).toContain("could not be started in its sandbox");
    expect(JSON.stringify(w.events)).not.toContain(secret);
    expect(w.bodies.filter((body) => body.includes(secret))).toEqual([]);
    expect(w.c.output()).not.toContain(secret);
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain(secret);
    // What the worker keeps on disk is read once it has stopped. While it runs it replaces its files by writing
    // a new one beside the old and renaming it, so a file listed one moment is gone the next: read then, a
    // listing and a second look at it disagreed (the name was no longer there), and the test failed on that
    // and not on anything it is about.
    await w.finish();
    expect(existsSync(journalPath(w.c.io.home)) ? readFileSync(journalPath(w.c.io.home), "utf8") : "").not.toContain(secret);
    const kept = readdirSync(join(w.c.io.home, ".config", "running-man"), { withFileTypes: true }).filter((entry) => entry.isFile());
    expect(kept.length).toBeGreaterThan(0);
    for (const entry of kept) expect(readFileSync(join(w.c.io.home, ".config", "running-man", entry.name), "utf8")).not.toContain(secret);
  });

  test("a job across a restart of the worker: its sandbox is found by name, kept, and ended and removed when the job is over", async () => {
    // An earlier process pairs, says what the machine offers and is checked; then it is gone.
    const w = await running();
    const { h, mac, c } = w;
    await until(() => w.checks.some((check) => check.offering === LINUX_ARM64_SBX));
    await w.report();
    await until(() => w.gate() === null);
    const session = w.host().reconcileSession!;
    await w.finish();
    // What it had started before it went: an engine runner, claimed and up — by the same calls a worker makes.
    const token = [...mac.keychain.values()][0]!;
    expect((await setCapacity(h, LINUX_ARM64_SBX, { enabled: true, target: 1 })).status).toBe(200);
    await w.tick();
    const command = await h.json(h.worker("/poll", { workerVersion: VERSION, sessionId: session, maxRunners: 2, inventoryOk: true, runners: [], offerings: w.polls.at(-1)!.offerings }, token));
    expect(command).toMatchObject({ command: "start", runner: { offering: LINUX_ARM64_SBX } });
    const verification = w.checks.findLast((check) => check.offering === LINUX_ARM64_SBX)!.verification;
    expect((await h.worker(`/runners/${command.runner.id}/claim`, { sessionId: session, launchId: command.runner.launchId, verification }, token)).status).toBe(200);
    const name = sandboxName(markOf(w.host().id), command.runner.id);
    await makeWorkspace(engineRoot(c.io.home), runnerRest(command.runner.id));
    const sandbox = { running: true, rules: new Set<string>(), ws: null, cwd: undefined, hasRunner: true, listener: true, job: true, inner: null };
    mac.sandboxes.set(name, sandbox);
    expect((await h.worker(`/runners/${command.runner.id}/events`, { type: "container_started", containerId: name }, token)).status).toBe(204);
    h.github.takeJob(command.runner.name);

    // The next process finds it by its name, is told to keep it, and waits where the runner is.
    const again = new AbortController();
    const out: string[] = [];
    const events: Array<Record<string, any>> = [];
    const forward = c.io.fetch!;
    const io = {
      ...c.io,
      signal: again.signal,
      out: (line: string) => out.push(line),
      fetch: ((url, init) => {
        if (new URL(url).pathname.endsWith(`/runners/${command.runner.id}/events`)) events.push(JSON.parse(String(init.body)));
        return forward(url, init);
      }) as typeof forward,
    };
    mac.sbxCalls.length = 0;
    const done = main(["run"], io);
    await until(() => out.includes(`${command.runner.id}: Keeping the container that is already running.`));
    await until(() => events.some((event) => event.type === "adopted" && event.containerId === name));
    expect(mac.names()).toContain(name);
    expect(mac.sbxArgs().filter((args) => args[0] === "rm" && args[2] === name)).toEqual([]);
    expect(existsSync(join(engineRoot(c.io.home), runnerRest(command.runner.id), "ws"))).toBe(true);
    // The job ends: no runner program is left in the sandbox. Its sandbox and its folder go, and nothing else.
    sandbox.listener = false;
    sandbox.job = false;
    await until(() => events.some((event) => event.type === "cleanup" && event.containerRemoved === true));
    expect(events.map((event) => event.type)).toEqual(["adopted", "container_exited", "cleanup"]);
    expect(mac.names()).not.toContain(name);
    expect(readdirSync(engineRoot(c.io.home))).not.toContain(command.runner.id);
    again.abort();
    await done;
  });
});

describe("the owner's commands", () => {
  test("`engine sbx enable` records the path, says the licence constraint, changes nothing of the tool and prints what holds it with the command to run", async () => {
    const { mac, c } = await paired((m) => ((m.forwarding = "true"), (m.globalSecrets = [{ name: "GH_TOKEN" }])));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath], c.io)).toBe(EXIT.ok);
    const said = c.output();
    expect(said).toContain(`${LICENCE_CONSTRAINT}.`);
    expect(said).toContain(`sbx at ${mac.sbxPath}`);
    expect(said).toContain("Held (host_agent_forwarded)");
    expect(said).toContain("sbx settings set ssh.agentForwardingEnabled false");
    expect(said).toContain("Maximum of this kind: 0");
    expect(said).toContain("runs-on: [self-hosted, linux-sandbox, ARM64]");
    expect(said).toContain("Running Man changes no setting of Docker Sandboxes.");
    expect(said).toContain("Besides GitHub, every job can reach Docker Hub, GitHub's container registry, the common package registries and the sandbox image's own package source (21 names, each written out): `running-man-worker engine allow --list` shows them.");
    expect(mac.sbxArgs().every((args) => ["version", "daemon", "diagnose", "ls", "policy", "settings", "secret", "template"].includes(args[0]!))).toBe(true);
    expect(mac.sbxArgs().filter((args) => args[1] === "set" || args[1] === "init" || args[1] === "allow")).toEqual([]);
    expect(JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"))).toMatchObject({ sbxPath: mac.sbxPath, cpus: 2, memoryMb: 4096, runner: null, template: null, folder: "none", wildcards: "actions", allow: [] });

    // `status` and `check` say it where it is on, and `check` names each hold with its command.
    c.out.length = 0;
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Engine runners (sbx-sandbox): turned on; maximum 0");
    // Named where the machine says what it offers, beside its containers (reported 2027-01-02: it was left out): held or not.
    expect(c.out).toContain(`Offers: linux/arm64/docker-container, ${LINUX_ARM64_SBX}`);
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.out).toContain(`Offers: linux/arm64/docker-container, ${LINUX_ARM64_SBX}`);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): HELD — no job is given one`);
    expect(c.output()).toContain("FAIL  SSH agent forwarding is set off: true");
    expect(c.output()).toContain("FAIL  no credential is stored in the tool: 2 stored");
    expect(c.output()).toContain("not measured (this method answers connections itself");
    expect(mac.verbs()).not.toContain("run");
  });

  test("`check` by hand makes the test — with one sandbox at a maximum of one or none, with two above that — and says every gate; refusals of `enable` change nothing", async () => {
    const { mac, c } = await paired();
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0"], c.io)).toBe(EXIT.refused);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", "/nonexistent/sbx"], c.io)).toBe(EXIT.refused);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--memory-mb", "12"], c.io)).toBe(EXIT.refused);
    expect(existsSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"))).toBe(false);
    expect(mac.sbxCalls).toEqual([]);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA, "--cpus", "4", "--memory-mb", "8192"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    await main(["check", "--json"], c.io);
    const json = JSON.parse(c.out.join("\n"));
    // Changed with #189: at the default maximum (0) one sandbox can run at a time at most, so ONE is made, and
    // the neighbour's finding is "not applicable" — which holds nothing.
    expect(json.engineRunners).toMatchObject({ offering: LINUX_ARM64_SBX, held: false, hold: null, max: 0, licence: LICENCE_CONSTRAINT, measured: { "sep.control": "reached", "sep.peer": "not_applicable", validates: "each", cpus: "4", memory_mb: "8192" } });
    // (Two starts: the one named as a runner's sandbox is, then the test's own.)
    expect(mac.verbs().filter((verb) => verb === "run")).toHaveLength(2);
    expect(mac.names()).toEqual([]);
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    expect(c.output()).toContain("PASS  one test sandbox (one sandbox at a time: there is no neighbour to test): made");
    expect(c.output()).toContain("PASS  data from inside does not reach this host: The control arrived before and after; nothing else did (1 test). Another sandbox: not applicable, one sandbox at a time.");
    expect(c.output()).not.toContain("neighbouring sandbox");
    expect(c.output()).toContain("This was the full check, with one sandbox named as a runner's is and then one stand-in sandbox (one sandbox at a time: there is no neighbour to test), made and removed. Every sandbox made for a job is tested again by itself before it is given its runner");
    expect(c.output()).toContain("The running worker was told of this check");
    // The command leaves the time of the check for the running worker, and nothing it found.
    expect(Object.keys(JSON.parse(readFileSync(join(engineRoot(c.io.home), "..", "engine-sbx-asked.json"), "utf8")))).toEqual(["at"]);

    // Two at once: the neighbour is tested, between two stand-ins.
    expect(await main(["limit", "--offering", LINUX_ARM64_SBX, "2"], c.io)).toBe(EXIT.ok);
    mac.sbxCalls.length = 0;
    c.out.length = 0;
    await main(["check"], c.io);
    expect(mac.verbs().filter((verb) => verb === "run")).toHaveLength(3);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    expect(c.output()).toContain("PASS  data from inside does not reach this host or the neighbouring sandbox");
    // Which program listened inside the neighbouring sandbox, and where its address was read, is said.
    expect(c.output()).toContain("PASS  a listener inside the neighbouring sandbox, and that sandbox's own address: listening with python3; the address read from python3");
    expect(c.output()).toContain("PASS  the controls' rules are gone again: the tool says the ports are not allowed, and nothing arrived after");

    // An image with none of the programs a listener is looked for with (what the first live run met, when only
    // `nc` was looked for): held, the neighbour "not measured", and the lines say what is missing.
    mac.programs = new Set(["hostname"]);
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): HELD — no job is given one`);
    expect(c.output()).toContain("FAIL  a listener inside the neighbouring sandbox, and that sandbox's own address: no program to listen with was found inside the neighbouring sandbox (looked for, in this order: python3, socat, nc)");
    expect(c.output()).toContain("FAIL  data from inside does not reach this host or the neighbouring sandbox: The control arrived, and not every test could be run or read: a listener inside another sandbox.");
    expect(c.output()).toContain("Held (separation_not_measured)");
    expect(c.output()).toContain("Observed: The control arrived, and not every test could be run or read: a listener inside another sandbox. No program to listen with was found inside a test sandbox, so whether one sandbox can send data to another was not measured. connections seen: 2, 2, 0, 2; no program to listen with was found inside the neighbouring sandbox (looked for, in this order: python3, socat, nc)");
  });

  test("`engine sbx template` saves the verified runner as a template from a stopped sandbox of this host's own, and sandboxes are then made from it with nothing downloaded", async () => {
    const { mac, c } = await paired();
    // Not before the kind is on, and not without a runner's digest: the release pins none.
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.refused);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.refused);
    expect(mac.verbs()).not.toContain("create");
    // The digest alone: the version is the one reported to work.
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    const stored = () => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
    expect(stored().runner).toEqual({ version: "2.339.1", sha256: SHA });

    mac.sbxCalls.length = 0;
    mac.ruleOrder.length = 0;
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.ok);
    expect(stored().template).toBe("running-man-runner:2.339.1");
    expect(mac.templates).toEqual([{ name: "running-man-runner:2.339.1", id: "sha256:t2" }]);
    // As reported (third run): the tool's image of the stock kit came with the sandbox, and the save added none.
    expect(mac.kits).toEqual([{ name: KIT, id: "sha256:k1" }]);
    // What the tool listed for it then is recorded with it: the template is that image, and no other under its name.
    expect(stored().templateImage).toEqual({ id: "sha256:t2", digest: "sha256:t2" });
    // Recorded with it: the runner it holds. The image the tool made meanwhile is the tool's own: not recorded.
    expect(stored().templateRunner).toEqual({ version: "2.339.1", sha256: SHA });
    expect(stored().templateKit).toBeUndefined();
    // One sandbox of this host's own, from the stock image, with no folder; gone afterwards.
    const made = mac.sbxArgs().find((args) => args[0] === "create")!;
    expect(made[4]).toMatch(/^rm-[0-9a-f]{8}-template-\d+$/);
    expect(made).not.toContain("--template");
    expect(mac.names()).toEqual([]);
    // In order: the download's two rules, the runner, both rules gone (with --force, and asked about), stopped, saved, removed.
    const name = made[4]!;
    expect(mac.ruleOrder).toEqual([`${name} github.com`, `${name} release-assets.githubusercontent.com`, `${name} -github.com`, `${name} -release-assets.githubusercontent.com`]);
    const order = mac.sbxArgs().map((args) => (args[0] === "exec" ? (args.at(-3) === "bash" ? "download" : "exec") : args.slice(0, args[0] === "policy" || args[0] === "template" ? 2 : 1).join(" ")));
    const at = (step: string) => order.lastIndexOf(step);
    expect(order.indexOf("download")).toBeLessThan(order.indexOf("policy rm"));
    expect(at("policy check")).toBeLessThan(at("stop"));
    expect(at("stop")).toBeLessThan(at("template save"));
    expect(at("template save")).toBeLessThan(at("rm"));
    expect(mac.sbxArgs()).toContainEqual(["template", "save", name, "running-man-runner:2.339.1"]);
    // Each removal in the one form the tool is reported to take (2027-01-01): the target after `--resource`.
    expect(mac.sbxArgs().filter((args) => args[0] === "policy" && args[1] === "rm")).toEqual(["github.com", "release-assets.githubusercontent.com"].map((rule) => ["policy", "rm", "network", "--sandbox", name, "--resource", rule, "--force"]));

    // A check now tests sandboxes made from the template, without a pull; nothing is downloaded and no download host is allowed.
    mac.sbxCalls.length = 0;
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    // (One, at this host's maximum of none: changed with #189 — it was two.)
    const creates = mac.sbxArgs().filter((args) => args[0] === "create");
    expect(creates).toHaveLength(2);
    for (const args of creates) expect(args.slice(-5)).toEqual(["--pull", "never", "--template", "running-man-runner:2.339.1", "shell"]);
    // As reported (third run): with the first sandbox made FROM the template the tool lists one more image of its
    // own, whose id is the template's — a second name for the same image. The template is still found exactly once
    // (by repository and tag, never by id), it is still "the image that was saved", and that entry is counted only.
    expect(mac.kits).toEqual([{ name: KIT, id: "sha256:k1" }, { name: ALIAS, id: "sha256:t2" }]);
    expect(c.output()).toContain("the template is the image that was saved: the same id and digest");
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    expect(c.output()).toContain("the runner's template is there: docker.io/library/running-man-runner:2.339.1");
    expect(c.output()).toContain("the template is the image that was saved: the same id and digest");
    expect(c.output()).toContain("second images of saved templates the tool keeps (counted, not judged): 2");
    expect(mac.kits).toHaveLength(2);
    expect(mac.sbxArgs().some((args) => args.at(-3) === "bash")).toBe(false);
    expect(mac.sbxArgs().flat()).not.toContain("release-assets.githubusercontent.com");

    // Saved over nothing: a template of that name that is already there is refused before any sandbox is made.
    mac.sbxCalls.length = 0;
    c.err.length = 0;
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.refused);
    expect(c.err.join("\n")).toContain("The tool already holds the template running-man-runner:2.339.1, and this host records it as the one sandboxes are made from. `running-man-worker engine sbx template --replace` removes it and saves it again; `--remove` only removes it. Nothing was changed.");
    expect(mac.verbs()).not.toContain("create");

    // Going back removes the template the worker saved, and nothing else: the other image is the tool's own.
    mac.sbxCalls.length = 0;
    c.out.length = 0;
    c.err.length = 0;
    expect(await main(["engine", "sbx", "template", "--remove"], c.io)).toBe(EXIT.ok);
    expect(mac.sbxArgs().filter((args) => args[0] === "template" && args[1] === "rm")).toEqual([["template", "rm", "running-man-runner:2.339.1", "--force"]]);
    expect([mac.templates, mac.kits, stored().template, stored().templateRunner, stored().templateKit, stored().templateImage]).toEqual([[], [{ name: KIT, id: "sha256:k1" }, { name: ALIAS, id: "sha256:t2" }], null, null, undefined, null]);
    expect(c.output()).toContain("Removed from the tool: running-man-runner:2.339.1.");
    expect(c.output()).toContain(`The tool lists 2 \`sandbox-kit-assembled\` image(s): docker.io/library/${KIT}, docker.io/library/${ALIAS}. Such an image is the tool's own, not something this worker saved, so this command removes none.`);
    expect(c.err.join("\n")).not.toContain("sbx template rm");
    expect(await main(["engine", "sbx", "template", "--remove"], c.io)).toBe(EXIT.refused);
  });

  test("`engine sbx template --remove` removes only the template the worker saved: never a `sandbox-kit-assembled` image, whenever it appeared or whatever was recorded", async () => {
    const stored = (c: { io: { home: string } }) => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
    const LEFTOVER = { name: "sandbox-kit-assembled:0123456789abcdef", id: "sha256:theirs" };
    // One there before, one made at the save, one made when the sandbox was made (reported 2027-01-01): all the tool's.
    for (const prepare of [(m: FakeSbxMac) => void m.kits.push({ ...LEFTOVER }), (m: FakeSbxMac) => void (m.kitAt = "create"), (m: FakeSbxMac) => void (m.noKit = true)]) {
      const { mac, c } = await paired(prepare);
      expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
      expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.ok);
      expect(stored(c).templateKit).toBeUndefined();
      // A record of such an image left by an earlier release is not acted on either.
      const kits = mac.kits.map((kit) => ({ ...kit }));
      if (kits.length > 0) writeFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), JSON.stringify({ ...stored(c), templateKit: { name: kits.at(-1)!.name, id: kits.at(-1)!.id } }));
      mac.sbxCalls.length = 0;
      c.out.length = 0;
      expect(await main(["engine", "sbx", "template", "--remove"], c.io)).toBe(EXIT.ok);
      expect(mac.sbxArgs().filter((args) => args[1] === "rm")).toEqual([["template", "rm", "running-man-runner:2.339.1", "--force"]]);
      expect([mac.templates, mac.kits]).toEqual([[], kits]);
      expect(c.output().includes("so this command removes none")).toBe(kits.length > 0);
    }

    // A removal that is not seen to work says the command as it was run, its status and what the tool said.
    const kept = await paired();
    expect(await main(["engine", "sbx", "enable", "--sbx-path", kept.mac.sbxPath, "--runner-sha256", SHA], kept.c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template"], kept.c.io)).toBe(EXIT.ok);
    const play = kept.mac.run.bind(kept.mac);
    kept.mac.run = async (argv, options) => (argv[1] === "template" && argv[2] === "rm" ? { exitCode: 1, stdout: "", stderr: "error: refusing to remove without a terminal" } : play(argv, options));
    kept.c.out.length = 0;
    kept.c.err.length = 0;
    expect(await main(["engine", "sbx", "template", "--remove"], kept.c.io)).toBe(EXIT.ok);
    expect(kept.c.output()).toContain("The tool still lists running-man-runner:2.339.1: `sbx template rm running-man-runner:2.339.1 --force`.");
    expect(kept.c.err.join("\n")).toContain("Please report it with exactly this: `sbx template rm running-man-runner:2.339.1 --force` exited 1; it printed: (nothing); and on standard error: error: refusing to remove without a terminal.");
    expect(stored(kept.c).template).toBeNull();
  });

  test("the tool's list of templates as reported (a bare list of id, repository, tag, digest, flavor, created_at, size): ours is found by repository and tag, and only there", async () => {
    const { mac, c } = await paired((m) => m.kits.push({ name: "sandbox-kit-assembled:0123456789abcdef", id: "sha256:theirs" }));
    const stored = () => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.ok);
    const listed = JSON.parse((await mac.run([mac.sbxPath, "template", "ls", "--format", "json"])).stdout);
    expect(Array.isArray(listed)).toBe(true);
    expect(listed.map((entry: any) => Object.keys(entry))).toEqual(listed.map(() => ["id", "repository", "tag", "digest", "flavor", "created_at", "size"]));
    expect(listed.map((entry: any) => [entry.repository, entry.tag])).toEqual([["docker.io/library/running-man-runner", "2.339.1"], ["docker.io/library/sandbox-kit-assembled", "0123456789abcdef"], ["docker.io/library/sandbox-kit-assembled", "0000000000000001"]]);
    // A check finds it, and counts the second images without judging them.
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    expect(c.output()).toContain("the runner's template is there: docker.io/library/running-man-runner:2.339.1");
    expect(c.output()).toContain("the template is the image that was saved: the same id and digest");
    expect(c.output()).toContain("second images of saved templates the tool keeps (counted, not judged): 2");

    const held = async (prepare: () => void) => {
      const before = mac.templateList;
      prepare();
      c.out.length = 0;
      await main(["check", "--json"], c.io);
      mac.templateList = before;
      const hold = JSON.parse(c.out.join("\n")).engineRunners.hold;
      return [hold?.code, hold?.note];
    };
    const real = () => JSON.parse(JSON.stringify(listed)) as Array<Record<string, unknown>>;
    // Another registry or namespace, another tag, a name that only ends like ours: not ours.
    for (const change of [{ repository: "ghcr.io/somebody/running-man-runner" }, { repository: "docker.io/somebody/running-man-runner" }, { repository: "docker.io/library/not-running-man-runner" }, { tag: "2.339.10" }, { tag: "latest" }]) {
      expect([change, await held(() => (mac.templateList = real().map((entry, index) => (index === 0 ? { ...entry, ...change } : entry))))]).toEqual([change, ["template_missing", "template_not_listed"]]);
    }
    // The bare repository, with no prefix, is ours too.
    expect(await held(() => (mac.templateList = real().map((entry, index) => (index === 0 ? { ...entry, repository: "running-man-runner" } : entry))))).toEqual([undefined, undefined]);
    // The shape of the earlier guess (name / reference), an object around the list, an entry with no repository: not read.
    for (const other of [[{ name: "running-man-runner:2.339.1", id: "sha256:t2" }], { templates: real() }, [...real(), { id: "x", tag: "y" }]]) {
      expect([other, await held(() => (mac.templateList = other))]).toEqual([other, ["template_missing", "cannot_read_templates"]]);
    }
    // Listed twice (bare and qualified): which one a sandbox would be made from is not known.
    expect(await held(() => (mac.templateList = [...real(), { ...real()[0]!, repository: "running-man-runner", id: "sha256:other" }]))).toEqual(["template_missing", "template_not_listed"]);
    // The same name over another image than the one saved: held, by id and by digest.
    for (const change of [{ id: "sha256:other" }, { digest: "sha256:other" }, { id: undefined }]) {
      expect([change, await held(() => (mac.templateList = real().map((entry, index) => (index === 0 ? { ...entry, ...change } : entry))))]).toEqual([change, ["template_missing", "template_other_image"]]);
    }
    expect(stored().templateImage).toEqual({ id: "sha256:t2", digest: "sha256:t2" });
  });

  test("a save that exits 0 and is not in the tool's list where this release looks: said in full, nothing recorded, and what is new in the list named to remove", async () => {
    const stored = (c: { io: { home: string } }) => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
    // The tool lists the saved template under a repository nobody reported.
    const { mac, c } = await paired((m) => (m.savesUnder = "sbx.example/templates/running-man-runner:2.339.1"));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    c.err.length = 0;
    c.out.length = 0;
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.refused);
    const said = c.err.join("\n");
    expect(said).toContain("`sbx template save` exited 0, but the tool's list does not show the template. Looked for: running-man-runner:2.339.1 or docker.io/library/running-man-runner:2.339.1.");
    expect(said).toContain("Listed now and not before the save: sbx.example/templates/running-man-runner:2.339.1, docker.io/library/sandbox-kit-assembled:0000000000000001.");
    expect(said).toContain("No template was recorded: sandboxes go on downloading and verifying the runner, as before.");
    expect(said).toContain("remove them: `sbx template rm sbx.example/templates/running-man-runner:2.339.1` (a `sandbox-kit-assembled` image is the tool's own: leave it).");
    expect(said).not.toContain("sbx template rm docker.io/library/sandbox-kit-assembled");
    expect(c.output()).not.toContain("Saved ");
    expect([stored(c).template, stored(c).templateRunner, stored(c).templateKit, stored(c).templateImage]).toEqual([null, null, undefined, null]);
    // The worker removed nothing it could not name as its own, and its own sandbox is gone.
    expect(mac.sbxArgs().filter((args) => args[0] === "template" && args[1] === "rm")).toEqual([]);
    expect(mac.names()).toEqual([]);

    // Nothing new in the list at all, the list unreadable afterwards, or a name the tool printed that is not a plain one.
    const silent = await paired((m) => ((m.savesUnder = "x:y"), (m.noKit = true)));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", silent.mac.sbxPath, "--runner-sha256", SHA], silent.c.io)).toBe(EXIT.ok);
    silent.mac.templateList = [];
    expect(await main(["engine", "sbx", "template"], silent.c.io)).toBe(EXIT.refused);
    expect(silent.c.err.join("\n")).toContain("Nothing is listed now that was not listed before the save.");
    expect(silent.c.err.join("\n")).toContain("Look with `sbx template ls`; if the save left a template behind, remove it with `sbx template rm <name>`. A `sandbox-kit-assembled` image is the tool's own: leave it.");
    expect(stored(silent.c).template).toBeNull();
    const odd = await paired((m) => (m.savesUnder = "x:y"));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", odd.mac.sbxPath, "--runner-sha256", SHA], odd.c.io)).toBe(EXIT.ok);
    const run = odd.mac.run.bind(odd.mac);
    odd.mac.templateList = [];
    odd.mac.run = (argv, options) => {
      if (argv[1] === "template" && argv[2] === "save") odd.mac.templateList = [{ id: "i", repository: "Some Name; rm -rf /", tag: "t", digest: "d" }];
      return run(argv, options);
    };
    odd.c.err.length = 0;
    expect(await main(["engine", "sbx", "template"], odd.c.io)).toBe(EXIT.refused);
    expect(odd.c.err.join("\n")).toContain("Listed now and not before the save: (an entry whose name is not shown).");
    expect(odd.c.err.join("\n")).not.toContain("rm -rf");
  });

  test("`engine disable sbx` leaves the template in the tool and keeps the worker's record of it: turned on again, it is used again while it is the image that was saved", async () => {
    const { mac, c } = await paired();
    const file = (name: string) => join(c.io.home, ".config", "running-man", name);
    const stored = () => JSON.parse(readFileSync(file("engine-sbx.json"), "utf8"));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.ok);
    const image = stored().templateImage;
    mac.sbxCalls.length = 0;
    c.out.length = 0;
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.ok);
    // Nothing of the tool's is changed: the stand-in, like the real tool, still holds the template.
    expect(mac.sbxArgs()).toEqual([["ls", "--json"]]);
    expect(mac.templates.map((template) => template.name)).toEqual(["running-man-runner:2.339.1"]);
    expect(existsSync(file("engine-sbx.json"))).toBe(false);
    expect(JSON.parse(readFileSync(file("engine-sbx-template.json"), "utf8"))).toEqual({ template: "running-man-runner:2.339.1", templateRunner: { version: "2.339.1", sha256: SHA }, templateImage: image });
    expect(statSync(file("engine-sbx-template.json")).mode & 0o777).toBe(0o600);
    expect(c.output()).toContain("The tool still holds the template running-man-runner:2.339.1, and this host keeps its record of it: `running-man-worker engine sbx enable` uses it again");
    // While it is off nothing is offered and no command of the template's runs.
    expect(await main(["engine", "sbx", "template", "--remove"], c.io)).toBe(EXIT.refused);

    // On again, with nothing said about the runner: the template and the runner it holds are taken back.
    c.out.length = 0;
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath], c.io)).toBe(EXIT.ok);
    expect([stored().template, stored().templateRunner, stored().runner, stored().templateImage]).toEqual(["running-man-runner:2.339.1", { version: "2.339.1", sha256: SHA }, { version: "2.339.1", sha256: SHA }, image]);
    expect(existsSync(file("engine-sbx-template.json"))).toBe(false);
    expect(c.output()).toContain("The template running-man-runner:2.339.1 was recorded when this kind was last turned off, and the tool kept it: it is used again");
    expect(c.output()).toContain("PASS  the template is the image that was saved: the same id and digest");
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    // And both of its own commands work on it again, with no `sbx` command by hand.
    expect(await main(["engine", "sbx", "template", "--remove"], c.io)).toBe(EXIT.ok);
    expect(mac.templates).toEqual([]);

    // Another image under that name while it was off: taken back by its record, and held by it — never used.
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.ok);
    mac.templates = [{ name: "running-man-runner:2.339.1", id: "sha256:somebody-elses" }];
    c.out.length = 0;
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("FAIL  the template is the image that was saved: another id or digest than at the save");
    expect(c.output()).toContain("Held (template_missing)");
    // `--replace` puts it right: that template is removed, seen to be gone, and a fresh one saved and recorded.
    mac.sbxCalls.length = 0;
    c.out.length = 0;
    expect(await main(["engine", "sbx", "template", "--replace"], c.io)).toBe(EXIT.ok);
    expect(mac.sbxArgs().filter((args) => args[0] === "template" && args[1] === "rm")).toEqual([["template", "rm", "running-man-runner:2.339.1", "--force"]]);
    expect(c.output()).toContain("Removed from the tool: running-man-runner:2.339.1. Saving it again…");
    expect(stored().templateImage.id).toBe(mac.templates[0]!.id!);
    expect(stored().templateImage.id).not.toBe("sha256:somebody-elses");

    // Turned off with another runner named afterwards: the record is not taken back, and that is said.
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", "c".repeat(64)], c.io)).toBe(EXIT.ok);
    expect([stored().template, stored().templateImage, existsSync(file("engine-sbx-template.json"))]).toEqual([null, null, false]);
    expect(c.output()).toContain("The template running-man-runner:2.339.1 was saved with another Actions runner than the one recorded now");
    expect(c.output()).toContain("`running-man-worker engine sbx template --replace` removes it and saves again.");
    // A record that is not what `disable` writes is no record.
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.ok);
    writeFileSync(file("engine-sbx-template.json"), JSON.stringify({ template: "somebody/else:1", templateRunner: { version: "2.339.1", sha256: SHA }, templateImage: null }));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath], c.io)).toBe(EXIT.ok);
    expect([stored().template, stored().runner]).toEqual([null, null]);
  });

  test("a template of the worker's name that this host has no record of (left by `engine disable sbx` through 0.15.0): not taken over; `--replace` removes it and saves a fresh one, `--remove` removes it — and a `sandbox-kit-assembled` image is never touched", async () => {
    // The host as it was left: the tool holds the template, a kit of its own, and a second name for the template's image.
    const left = (m: FakeSbxMac) => {
      m.templates = [{ name: "running-man-runner:2.339.1", id: "sha256:unknown" }];
      m.kits = [{ name: "sandbox-kit-assembled:0123456789abcdef", id: "sha256:stock" }, { name: "sandbox-kit-assembled:fedcba9876543210", id: "sha256:unknown" }];
    };
    const KITS = [{ name: "sandbox-kit-assembled:0123456789abcdef", id: "sha256:stock" }, { name: "sandbox-kit-assembled:fedcba9876543210", id: "sha256:unknown" }];
    const rms = (m: FakeSbxMac) => m.sbxArgs().filter((args) => args[0] === "template" && args[1] === "rm");
    const start = async (prepare: (m: FakeSbxMac) => void = left) => {
      const { mac, c } = await paired(prepare);
      expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
      mac.sbxCalls.length = 0;
      c.out.length = 0;
      c.err.length = 0;
      const stored = () => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
      return { mac, c, stored };
    };

    // Plainly asked for: refused, nothing made, nothing removed, and both ways out named.
    const a = await start();
    expect(await main(["engine", "sbx", "template"], a.c.io)).toBe(EXIT.refused);
    expect(a.c.err.join("\n")).toContain("The tool already holds a template named running-man-runner:2.339.1, and this host has no record of saving it");
    expect(a.c.err.join("\n")).toContain("The worker cannot know what is in it, so it is not used as it is. `running-man-worker engine sbx template --replace` removes it and saves a fresh one; `--remove` only removes it. Nothing was changed.");
    expect([a.mac.verbs().includes("create"), rms(a.mac), a.stored().template]).toEqual([false, [], null]);

    // --replace: that one name removed with --force, seen gone, then the whole save; the tool's own images stay.
    expect(await main(["engine", "sbx", "template", "--replace"], a.c.io)).toBe(EXIT.ok);
    expect(rms(a.mac)).toEqual([["template", "rm", "running-man-runner:2.339.1", "--force"]]);
    expect(a.c.output()).toContain("Removed from the tool: running-man-runner:2.339.1 (it was not recorded on this host). Saving it again…");
    const order = a.mac.verbs();
    expect(order.indexOf("template rm")).toBeLessThan(order.indexOf("create"));
    expect(a.mac.templates).toHaveLength(1);
    expect(a.mac.templates[0]!.id).not.toBe("sha256:unknown");
    expect(a.stored().templateImage).toEqual({ id: a.mac.templates[0]!.id, digest: a.mac.templates[0]!.id });
    expect(a.mac.kits.slice(0, 2)).toEqual(KITS);
    a.c.out.length = 0;
    await main(["check"], a.c.io);
    expect(a.c.output()).toContain(`Engine runners (${LINUX_ARM64_SBX}): every gate measured true`);
    // With nothing there of that name, --replace is the plain command.
    expect(await main(["engine", "sbx", "template", "--remove"], a.c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template", "--replace"], a.c.io)).toBe(EXIT.ok);
    expect(a.stored().template).toBe("running-man-runner:2.339.1");

    // --remove with none recorded: the same-named one goes, said as not recorded; the kits are counted and left.
    const b = await start();
    expect(await main(["engine", "sbx", "template", "--remove"], b.c.io)).toBe(EXIT.ok);
    expect(rms(b.mac)).toEqual([["template", "rm", "running-man-runner:2.339.1", "--force"]]);
    expect([b.mac.templates, b.mac.kits]).toEqual([[], KITS]);
    expect(b.c.output()).toContain("running-man-runner:2.339.1 was not recorded on this host — sandboxes were not made from it — and the tool listed it under the worker's own name.");
    expect(b.c.output()).toContain("Removed from the tool: running-man-runner:2.339.1.");
    expect(b.c.output()).toContain("The tool lists 2 `sandbox-kit-assembled` image(s)");
    // Again, with nothing of that name left: refused as before, and nothing is run but the listing.
    b.mac.sbxCalls.length = 0;
    expect(await main(["engine", "sbx", "template", "--remove"], b.c.io)).toBe(EXIT.refused);
    expect(b.c.err.join("\n")).toContain("No template saved by this command is recorded on this host, and the tool lists none named running-man-runner:2.339.1. Nothing was changed.");
    expect(b.mac.sbxArgs()).toEqual([["template", "ls", "--format", "json"]]);
    // Another tag, another repository: not the name this host saves under, so not touched.
    const other = await start((m) => (m.templates = [{ name: "running-man-runner:2.300.0", id: "sha256:old" }, { name: "somebody/running-man-runner:2.339.1", id: "sha256:theirs" }]));
    expect(await main(["engine", "sbx", "template", "--remove"], other.c.io)).toBe(EXIT.refused);
    expect([rms(other.mac), other.mac.templates.length]).toEqual([[], 2]);

    // A removal that is not seen to work: nothing is made in its place, and the command is printed to report.
    const c2 = await start();
    const play = c2.mac.run.bind(c2.mac);
    c2.mac.run = async (argv, options) => (argv[1] === "template" && argv[2] === "rm" ? { exitCode: 1, stdout: "", stderr: "error: in use" } : play(argv, options));
    expect(await main(["engine", "sbx", "template", "--replace"], c2.c.io)).toBe(EXIT.refused);
    expect(c2.c.err.join("\n")).toContain("The tool still lists running-man-runner:2.339.1 after its removal, so none was saved in its place.");
    expect(c2.c.err.join("\n")).toContain("Please report it with exactly this: `sbx template rm running-man-runner:2.339.1 --force` exited 1; it printed: (nothing); and on standard error: error: in use.");
    expect([c2.mac.names(), c2.mac.templates.map((template) => template.id), c2.stored().template]).toEqual([[], ["sha256:unknown"], null]);
    // A list that cannot be read is not an empty one.
    const d = await start();
    d.mac.blank.add("template ls");
    for (const flag of ["--remove", "--replace"]) expect([flag, await main(["engine", "sbx", "template", flag], d.c.io), rms(d.mac)]).toEqual([flag, EXIT.refused, []]);
    // A save that fails after the old one was removed says that the old one is gone.
    const e = await start((m) => (left(m), (m.saveFails = true)));
    expect(await main(["engine", "sbx", "template", "--replace"], e.c.io)).toBe(EXIT.refused);
    expect(e.c.err.join("\n")).toContain("The template running-man-runner:2.339.1 that was there before was removed (--replace): sandboxes download and verify the runner until one is saved.");
    expect(await main(["engine", "sbx", "template", "--remove", "--replace"], e.c.io)).toBe(EXIT.refused);
  });

  test("another runner recorded with `enable` takes the template out of use, and says so; the same runner keeps it", async () => {
    const { mac, c } = await paired();
    const stored = () => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.ok);
    // Enabled again with nothing about the runner, and with the same runner: the template stays.
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--cpus", "4"], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect([stored().template, stored().templateRunner]).toEqual(["running-man-runner:2.339.1", { version: "2.339.1", sha256: SHA }]);
    // Another digest for the same version: what is in the template is not what is recorded.
    c.out.length = 0;
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", "c".repeat(64)], c.io)).toBe(EXIT.ok);
    expect([stored().template, stored().templateRunner, stored().runner]).toEqual([null, null, { version: "2.339.1", sha256: "c".repeat(64) }]);
    expect(c.output()).toContain("The template running-man-runner:2.339.1 was saved with another Actions runner than the one recorded now, so sandboxes are no longer made from it.");
    // No image of the tool's own is recorded.
    expect(stored().templateKit).toBeUndefined();
    expect(stored().templateImage).toBeNull();
    // A check now tests sandboxes that download the runner: none is made from the old template.
    mac.sbxCalls.length = 0;
    await main(["check"], c.io);
    expect(mac.sbxArgs().filter((args) => args[0] === "create").length).toBe(2);
    expect(mac.sbxArgs().flat()).not.toContain("--template");
  });

  test("no engine command names a sandbox on a host whose own id cannot be read", async () => {
    const h: Harness = createHarness({ pollHoldMs: 30 });
    const mac = new FakeSbxMac();
    const c = cli(h, mac);
    for (const command of [["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], ["engine", "sbx", "template"], ["engine", "sbx", "template", "--remove"]]) {
      c.err.length = 0;
      expect([command, await main(command, c.io)]).toEqual([command, EXIT.refused]);
    }
    expect(mac.sbxCalls).toEqual([]);
    expect(existsSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"))).toBe(false);
    // Turned on while paired, then the pairing's record is lost: nothing is run for a mark made from nothing.
    const { mac: other, c: paired2 } = await paired();
    expect(await main(["engine", "sbx", "enable", "--sbx-path", other.sbxPath, "--runner-sha256", SHA], paired2.io)).toBe(EXIT.ok);
    rmSync(join(paired2.io.home, ".config", "running-man", "worker.json"), { force: true });
    other.sbxCalls.length = 0;
    paired2.err.length = 0;
    for (const command of [["engine", "sbx", "template"], ["engine", "disable", "sbx"], ["engine", "sbx", "enable", "--sbx-path", other.sbxPath]]) {
      expect([command, await main(command, paired2.io)]).toEqual([command, EXIT.refused]);
    }
    expect(paired2.err.join("\n")).toContain("This host's own id could not be read");
    expect(other.sbxCalls).toEqual([]);
  });

  test("`engine sbx template` saves nothing when a step is not seen to succeed, makes no sandbox while the kind is held, and always removes its sandbox", async () => {
    for (const [prepare, said] of [
      [(m: FakeSbxMac) => (m.downloadFails = true), "could not be downloaded, or its SHA-256 is not the one recorded"],
      [(m: FakeSbxMac) => (m.elf = " 3e 00\n"), "is not ARM64"],
      [(m: FakeSbxMac) => (m.ruleStays = true), "could not be seen to be taken away again"],
      [(m: FakeSbxMac) => (m.stopFails = true), "could not be seen to be stopped"],
      [(m: FakeSbxMac) => (m.saveFails = true), "could not be saved"],
      [(m: FakeSbxMac) => m.extraMounts.push("/Users/owner"), "is shared into that sandbox"],
    ] as const) {
      const { mac, c } = await paired();
      expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
      prepare(mac);
      c.err.length = 0;
      expect([said, await main(["engine", "sbx", "template"], c.io)]).toEqual([said, EXIT.refused]);
      expect(c.err.join("\n")).toContain(said);
      expect(mac.templates).toEqual([]);
      expect(mac.names()).toEqual([]);
      expect(JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8")).template).toBeNull();
    }
    const { mac, c } = await paired((m) => (m.forwarding = "true"));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.refused);
    expect(c.err.join("\n")).toContain("Held (host_agent_forwarded)");
    expect(mac.verbs()).not.toContain("create");
  });

  test("`engine sbx template` after a failure at each step: its sandbox is removed, an image the tool made meanwhile is left as the tool's own, and what is left is said as it is", async () => {
    const NAME = "rm-[0-9a-f]{8}-template-\\d+";
    const go = async (prepare: (m: FakeSbxMac) => void, during: (m: FakeSbxMac) => void = () => {}) => {
      const { mac, c } = await paired();
      expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
      prepare(mac);
      during(mac);
      mac.sbxCalls.length = 0;
      c.err.length = 0;
      c.out.length = 0;
      const code = await main(["engine", "sbx", "template"], c.io);
      const stored = JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8"));
      return { mac, code, said: c.err.join("\n"), out: c.output(), removals: mac.sbxArgs().filter((args) => args[0] === "template" && args[1] === "rm"), stored };
    };
    const RM = `\`sbx policy rm network --sandbox ${NAME} --resource github\\.com --force\``;
    const REMOVED = `the removal: ${RM} exited 0; it printed: Removed rule from policy local: resources=github\\.com; and on standard error: \\(nothing\\)\\. Asked afterwards`;
    const CLEAN = "The sandbox it was made in is removed, and the tool lists the same images as before: nothing is left of this run.";
    // Every step at which it can fail once a sandbox is there, with the words of that failure.
    const steps: Array<[string, (m: FakeSbxMac) => unknown, RegExp]> = [
      ["start", (m) => (m.runFails = "cannot start"), new RegExp(`^That sandbox could not be started \\(\`sbx run -d --name ${NAME}\` exited 1; it printed: \\(nothing\\); and on standard error: cannot start\\)\\. No template was saved\\.$`, "m")],
      ["mounts", (m) => m.extraMounts.push("/Users/owner"), /^Something of this Mac's is shared into that sandbox, or what is shared could not be read \(shared in: \/Users\/owner\)\. No template was saved\.$/m],
      ["allow", (m) => (m.allowFails = "release-assets.githubusercontent.com"), new RegExp(`^release-assets\\.githubusercontent\\.com could not be allowed for that sandbox \\(\`sbx policy allow network --sandbox ${NAME} release-assets\\.githubusercontent\\.com\` exited 1; .*\\)\\. No template was saved\\.$`, "m")],
      ["download", (m) => (m.downloadFails = true), /^The runner could not be downloaded, or its SHA-256 is not the one recorded \(the download ended with exit 0 and said: end=download; the tool blocked no connection of that sandbox meanwhile\)\. No template was saved\.$/m],
      ["elf", (m) => (m.elf = " 3e 00\n"), /^The runner program in that sandbox is not ARM64 \(bytes 18 and 19 of its program: 3e 00; needed: b7 00\)\. No template was saved\.$/m],
      ["rule kept", (m) => (m.ruleStays = true), new RegExp(`^The rule for github\\.com could not be seen to be taken away again \\(${REMOVED}, the tool says it is still allowed: \`sbx policy check network --sandbox ${NAME} github\\.com --json\` exited 0; it printed: \\{"allowed":true,"context":"sandbox:${NAME}",.*"type":"network"\\}; and on standard error: \\(nothing\\)\\)\\. No template was saved\\.$`, "m")],
      ["rule: a status that is neither 0 nor 1", (m) => (m.checkExitDenied = 2), new RegExp(`^The rule for github\\.com could not be seen to be taken away again \\(${REMOVED}: \`sbx policy check network --sandbox ${NAME} github\\.com --json\` exited 2; it printed: \\{"allowed":false,.*\\)\\. No template was saved\\.$`, "m")],
      ["rule: a status that contradicts the answer", (m) => (m.checkContradicts = true), new RegExp(`^The rule for github\\.com could not be seen to be taken away again \\(${REMOVED}: \`sbx policy check network --sandbox ${NAME} github\\.com --json\` exited 1; it printed: \\{"allowed":true,.*\\)\\. No template was saved\\.$`, "m")],
      // The tool refuses the removal itself: its own command, status and words first, then what it answered afterwards.
      ["rule: the removal refused", (m) => (m.rmRefused = "error: unknown flag"), new RegExp(`^The rule for github\\.com could not be seen to be taken away again \\(the removal: ${RM} exited 1; it printed: \\(nothing\\); and on standard error: error: unknown flag\\. Asked afterwards, the tool says it is still allowed: \`sbx policy check network --sandbox ${NAME} github\\.com --json\` exited 0; it printed: \\{"allowed":true,"context":"sandbox:${NAME}",.*"type":"network"\\}; and on standard error: \\(nothing\\)\\)\\. No template was saved\\.$`, "m")],
      ["rule: nothing printed", (m) => m.blank.add("policy check"), /could not be seen to be taken away again \(the removal: `sbx policy rm network .* --force` exited 0; .* Asked afterwards: `sbx policy check network .* --json` exited 0; it printed: \(nothing\); and on standard error: \(nothing\)\)\. No template was saved\.$/m],
      ["stop", (m) => (m.stopFails = true), new RegExp(`^That sandbox could not be seen to be stopped \\(\`sbx stop ${NAME}\` exited 0; it printed: Stopped sandbox ${NAME}; and on standard error: \\(nothing\\)\\. Then \`sbx ls --json\` exited 0; its entry: \\{"name":"${NAME}","id":"00000000-0000-4000-8000-000000000000","agent":"shell","status":"running",.*\\}\\. A stopped sandbox is known by one of the words stopped, exited, created, paused, dead, terminated, removing\\)\\. No template was saved\\.$`, "m")],
      ["save", (m) => (m.saveFails = true), new RegExp(`^The template could not be saved \\(\`sbx template save ${NAME} running-man-runner:2\\.339\\.1\` exited 1; it printed: \\(nothing\\); and on standard error: cannot save the template\\)\\. No template was saved\\.$`, "m")],
    ];
    const LEFT = "Listed by the tool now and not before this command: docker.io/library/sandbox-kit-assembled:0000000000000001. Such an image is the tool's own, made when a sandbox is made, and not something this worker saved: this command removes only a template it saved itself, and it saved none, so it is left in place.";
    const ASK = "If that is an answer of the tool's that this release does not know, please report it with exactly the command and the output printed above.";
    for (const [step, prepare, words] of steps) {
      // As reported (2027-01-01): the tool keeps an image of the sandbox, which is there before any save.
      const kept = await go((m) => ((m.kitAt = "create"), prepare(m)));
      expect([step, kept.code]).toEqual([step, EXIT.refused]);
      expect([step, words.test(kept.said)]).toEqual([step, true]);
      expect(kept.said).not.toContain("nothing was changed");
      // The sandbox is gone. The image that appeared during this command is the tool's own: named, and left in place.
      expect(kept.mac.names()).toEqual([]);
      expect([step, kept.removals]).toEqual([step, []]);
      expect(kept.mac.kits).toEqual([{ name: "sandbox-kit-assembled:0000000000000001", id: "sha256:k1" }]);
      expect(kept.said).toContain(LEFT);
      expect(kept.said).not.toContain("sbx template rm");
      expect(kept.said).not.toContain("nothing is left of this run");
      // Nothing is recorded, and no template is there.
      expect([kept.stored.template, kept.stored.templateKit, kept.stored.templateImage, kept.mac.templates]).toEqual([null, undefined, null, []]);
      // The owner is asked to report only where the failure was an answer of the tool's own.
      expect([step, kept.said.includes(ASK)]).toEqual([step, !["mounts", "download", "elf", "rule kept"].includes(step)]);

      // A tool that keeps no such image before a save: nothing to remove, and that is what is said.
      const none = await go((m) => ((m.kitAt = "save"), prepare(m)));
      expect([step, none.code, none.removals, none.mac.names()]).toEqual([step, EXIT.refused, [], []]);
      expect([step, none.said.includes(CLEAN)]).toEqual([step, true]);
    }

    // The sandbox could not be made at all: nothing was made, nothing is removed.
    const unmade = await go((m) => ((m.kitAt = "create"), (m.createFails = "no space left")));
    expect(unmade.said).toMatch(new RegExp(`^The sandbox to make the template in could not be made \\(\`sbx create --no-input --no-progress --name ${NAME} --cpus 2 --memory 4g --skills=off --page-size 4k shell\` exited 1; it printed: \\(nothing\\); and on standard error: no space left\\)\\. No template was saved\\.$`, "m"));
    expect([unmade.removals, unmade.said.includes(CLEAN), unmade.said.includes(ASK)]).toEqual([[], true, true]);

    // One that was there before, and one that appeared: neither is touched, and only the new one is named.
    const LEFTOVER = { name: "sandbox-kit-assembled:0123456789abcdef", id: "sha256:theirs" };
    const beside = await go((m) => (m.kits.push({ ...LEFTOVER }), (m.kitAt = "create"), (m.ruleStays = true)));
    expect([beside.removals, beside.mac.kits, beside.said.includes(LEFT)]).toEqual([[], [LEFTOVER, { name: "sandbox-kit-assembled:0000000000000001", id: "sha256:k1" }], true]);
    const alone = await go((m) => (m.kits.push({ ...LEFTOVER }), (m.kitAt = "save"), (m.ruleStays = true)));
    expect([alone.removals, alone.mac.kits, alone.said.includes(CLEAN)]).toEqual([[], [LEFTOVER], true]);

    // Two images appeared: both are named, and both are left.
    const two = await go((m) => ((m.kitAt = "create"), (m.ruleStays = true)), (m) => {
      const run = m.run.bind(m);
      m.run = (argv, options) => {
        if (argv[1] === "stop" || (argv[1] === "policy" && argv[2] === "rm" && !m.kits.some((kit) => kit.id === "sha256:other"))) m.kits.push({ name: "sandbox-kit-assembled:00000000000000ff", id: "sha256:other" });
        return run(argv, options);
      };
    });
    expect(two.removals).toEqual([]);
    expect(two.mac.kits).toHaveLength(2);
    expect(two.said).toContain("Listed by the tool now and not before this command: docker.io/library/sandbox-kit-assembled:0000000000000001, docker.io/library/sandbox-kit-assembled:00000000000000ff. Such an image is the tool's own");
    expect(two.said).not.toContain("sbx template rm");

    // The tool's list cannot be read afterwards, or the sandbox cannot be removed: neither is passed over in silence.
    const unread = await go((m) => ((m.kitAt = "create"), (m.ruleStays = true)), (m) => {
      const run = m.run.bind(m);
      m.run = (argv, options) => {
        if (argv[1] === "policy" && argv[2] === "rm") m.blank.add("template ls");
        return run(argv, options);
      };
    });
    expect(unread.removals).toEqual([]);
    expect(unread.said).toContain("What the tool lists as templates now could not be read: look with `sbx template ls`. This command saved no template, and removes no image it did not save: a `sandbox-kit-assembled` image is the tool's own.");
    expect(unread.said).not.toContain("nothing is left of this run");
    const stuck = await go((m) => ((m.ruleStays = true), (m.rmFails = true)));
    expect(stuck.said).toMatch(new RegExp(`^The sandbox ${NAME} is still there: \`sbx rm --force ${NAME}\`\\. \\(The worker's service also removes it once it is thirty minutes old\\.\\)$`, "m"));
    expect(stuck.said).not.toContain("nothing is left of this run");
    const blind = await go((m) => (m.ruleStays = true), (m) => {
      const run = m.run.bind(m);
      m.run = (argv, options) => {
        if (argv[1] === "rm") m.lsFails = true;
        return run(argv, options);
      };
    });
    expect(blind.said).toMatch(new RegExp(`^Whether the sandbox ${NAME} is gone could not be read\\. Look with \`sbx ls\`; if it is still there: \`sbx rm --force ${NAME}\`\\.$`, "m"));
    expect(blind.said).not.toContain("nothing is left of this run");

    // What the first live run met, with the tool answering as it was reported to: exit 1 beside "allowed": false
    // is the removal seen, the command goes on, and the template is saved.
    const live = await go((m) => (m.kitAt = "create"));
    expect([live.code, live.said, live.stored.template]).toEqual([EXIT.ok, "", "running-man-runner:2.339.1"]);
    expect(live.mac.sbxArgs().filter((args) => args[0] === "policy" && args[1] === "check")).toHaveLength(2);
    // The image the tool made when the sandbox was made is the tool's own: not recorded, and still there.
    expect(live.stored.templateKit).toBeUndefined();
    expect(live.mac.kits).toHaveLength(1);
    expect(live.removals).toEqual([]);
  });

  test("a download that is blocked says which names the tool blocked meanwhile, read before the sandbox goes", async () => {
    const { mac, c } = await paired((m) => ((m.downloadFails = true), (m.blockedLog = [{ host: "objects.githubusercontent.com:443", rule: "default-deny-all", reason: "no rule", count: 2 }])));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    c.err.length = 0;
    expect(await main(["engine", "sbx", "template"], c.io)).toBe(EXIT.refused);
    expect(c.err.join("\n")).toContain("meanwhile the tool blocked connections of that sandbox to: objects.githubusercontent.com — if the archive is served from one of them, that is why; report the name");
    // Asked of that sandbox alone, and before it was removed.
    const order = mac.sbxArgs().map((args) => args.slice(0, 2).join(" "));
    expect(order.indexOf("policy log")).toBeGreaterThan(-1);
    expect(order.indexOf("policy log")).toBeLessThan(order.findIndex((verb) => verb.startsWith("rm ")));
    // A log that cannot be read is said so, never read as "nothing was blocked".
    const odd = await paired((m) => ((m.downloadFails = true), (m.blockedLog = "nonsense")));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", odd.mac.sbxPath, "--runner-sha256", SHA], odd.c.io)).toBe(EXIT.ok);
    odd.c.err.length = 0;
    expect(await main(["engine", "sbx", "template"], odd.c.io)).toBe(EXIT.refused);
    expect(odd.c.err.join("\n")).toContain("what the tool blocked meanwhile could not be read");
  });

  test("`limit --offering` sets the maximum of the one kind, beside the host maximum and without touching it", async () => {
    const { c } = await paired();
    const limits = () => JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "limits.json"), "utf8"));
    expect(limits()).toEqual({ maxRunners: 2 });
    expect(await main(["limit", "--offering", LINUX_ARM64_SBX], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("has no maximum of its own on this host, so none is started (0)");
    expect(await main(["limit", "--offering", LINUX_ARM64_SBX, "3"], c.io)).toBe(EXIT.ok);
    expect(limits()).toEqual({ maxRunners: 2, offerings: { [LINUX_ARM64_SBX]: 3 } });
    expect(c.output()).toContain("The host maximum is 2, for every kind together");
    for (const bad of ["9", "-1", "x", "1.5"]) expect(await main(["limit", "--offering", LINUX_ARM64_SBX, bad], c.io)).toBe(EXIT.refused);
    expect(await main(["limit", "--offering", "nonsense", "1"], c.io)).toBe(EXIT.refused);
    // The host maximum is changed as before, and the kind's own is kept.
    expect(await main(["limit", "1"], c.io)).toBe(EXIT.ok);
    expect(limits()).toEqual({ maxRunners: 1, offerings: { [LINUX_ARM64_SBX]: 3 } });
    expect(await main(["limit", "--offering", LINUX_ARM64_SBX, "0"], c.io)).toBe(EXIT.ok);
    expect(limits().offerings[LINUX_ARM64_SBX]).toBe(0);
    expect(await main(["limit", "--offering", LINUX_ARM64_SBX, "--clear"], c.io)).toBe(EXIT.ok);
    expect(limits()).toEqual({ maxRunners: 1 });
  });

  test("`engine sbx enable` says which way GitHub's storage is on the list: one pattern by default, 140 exact names that can go stale with `--wildcards none`", async () => {
    const { mac, c } = await paired();
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("The allow list uses two patterns: *.actions.githubusercontent.com, for GitHub's Actions service, and *.blob.core.windows.net, for GitHub's storage of logs, artifacts and caches. The second covers every storage account of that cloud, not GitHub's alone: a job can send data to any of them");
    // The owner adds names, never patterns: the storage pattern is the release's, and cannot be typed.
    expect(await main(["engine", "allow", "*.blob.core.windows.net"], c.io)).toBe(EXIT.refused);
    c.out.length = 0;
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA, "--wildcards", "none"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("The allow list is written out by name (--wildcards none): a name GitHub adds is not on it. That holds for its storage too, listed as 140 exact names (productionresultssa0 to 19, 30 to 49 and 100 to 199): a job GitHub sends to another passes and loses its log, and `running-man-worker engine blocked` shows the name.");
    c.out.length = 0;
    expect(await main(["engine", "allow", "--list"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("is given rules for these 171 names and patterns, and for nothing else");
    const lines = c.out.join("\n").split("\n");
    const storage = lines.filter((line) => line.includes("productionresultssa"));
    expect(storage).toHaveLength(140);
    for (const number of [0, 19, 30, 49, 100, 199]) expect(storage).toContain(`  productionresultssa${number}.blob.core.windows.net`);
    for (const number of [20, 29, 50, 99, 200]) expect(storage).not.toContain(`  productionresultssa${number}.blob.core.windows.net`);
    expect(lines.some((line) => line.startsWith("  ") && line.includes("*"))).toBe(false);
  });

  test("`engine allow` adds a name for this host's sandboxes and refuses an address, localhost and `*`; `engine blocked` says what jobs could not reach", async () => {
    const { mac, c } = await paired();
    expect(await main(["engine", "allow", "example.org"], c.io)).toBe(EXIT.refused);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    for (const bad of ["*", "localhost", "127.0.0.1", "10.1.2.3", "192.168.0.1:80", "host.docker.internal", "UPPER case", "*.com", "nas.lan", "printer.home", "router.home.arpa", "build.corp", "nas", "productionresultssa*.blob.core.windows.net"]) {
      expect([bad, await main(["engine", "allow", bad], c.io)]).toEqual([bad, EXIT.refused]);
    }
    // A public-looking name that leads, now, to this machine or to a private network.
    for (const bad of ["intranet.example.org", "rebind.example.org", "six.example.org"]) {
      c.err.length = 0;
      expect([bad, await main(["engine", "allow", bad], c.io)]).toEqual([bad, EXIT.refused]);
      expect(c.err.join("\n")).toContain("leads, as looked up just now, to an address of this machine or of a private network");
    }
    c.out.length = 0;
    expect(await main(["engine", "allow", "Registry.Example.org"], c.io)).toBe(EXIT.ok);
    // Said once, with what it is worth: looked up now, and not again.
    expect(c.output()).toContain("Where it leads was looked up once, now");
    expect(c.output()).toContain("That is not looked at again");
    c.out.length = 0;
    expect(await main(["engine", "allow", "unknown.example.org"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("could not be looked up from here just now, so it was not checked");
    c.out.length = 0;
    expect(await main(["engine", "allow", "--list"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("is given rules for these 29 names and patterns, and for nothing else");
    expect(c.output()).toContain("rests on the tool's own policy denying by default");
    // GitHub's storage by the one pattern of the owner's decision (2027-01-02), and by no account's own name.
    expect(c.out.join("\n").split("\n")).toContain("  *.blob.core.windows.net");
    expect(c.output()).not.toContain("productionresultssa");
    for (const line of ["  The sandbox image's own package source (apt in the sandbox itself):", "    dhi.io", "    cdn.alpinelinux.org"]) expect(c.out.join("\n").split("\n")).toContain(line);
    expect(c.output()).not.toContain("productionresultssa*");
    expect(c.output()).toContain("  *.actions.githubusercontent.com");
    expect(c.output()).toContain("  registry.example.org");
    // What a build fetches is shown by group, every name written out, with what it means and that it cannot be narrowed.
    const listed = c.output();
    expect(listed).toContain("With this release, for what a build fetches and what the sandbox's own image installs from (every job of this kind can reach these, and so can send data to them):");
    for (const line of ["  Docker Hub: pulling images:", "    registry-1.docker.io", "    auth.docker.io", "    production.cloudfront.docker.com", "  GitHub's container registry: pulling images:", "    ghcr.io", "    pkg-containers.githubusercontent.com", "  npm packages:", "    registry.npmjs.org", "  Python packages (PyPI):", "    pypi.org", "    files.pythonhosted.org", "  Debian and Ubuntu packages (apt):", "    deb.debian.org", "    security.debian.org", "    archive.ubuntu.com", "    security.ubuntu.com", "    ports.ubuntu.com", "  Alpine packages (apk):", "    dl-cdn.alpinelinux.org", "  Go modules:", "    proxy.golang.org", "    sum.golang.org", "  Rust crates:", "    crates.io", "    static.crates.io", "    index.crates.io"]) {
      expect([line, listed.split("\n").includes(line)]).toEqual([line, true]);
    }
    expect(listed).toContain("A name of this release cannot be taken off on one host: the list can only be added to.");
    // A name that is on the list already is said to be, and is not written a second time.
    c.out.length = 0;
    expect(await main(["engine", "allow", "registry-1.docker.io"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("registry-1.docker.io is already allowed.");
    expect(await main(["engine", "blocked"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("No connection of the last 0 job(s) here was blocked.");
    // A storage name is shown as a blocked host: not called GitHub's, and with no line that proposes to allow it —
    // anybody can register an account under such a name. A name under GitHub's own domain is called GitHub's.
    await noteBlocked(c.io.home, { runnerId: "rnr_x", at: 1, names: { "productionresultssa7.blob.core.windows.net": 2, "productionresultssa99.blob.core.windows.net": 1, "broker.actions.githubusercontent.com": 1, "registry-1.docker.io": 3 } });
    c.out.length = 0;
    expect(await main(["engine", "blocked"], c.io)).toBe(EXIT.ok);
    const lines = c.out.join("\n").split("\n");
    expect(lines).toContain("  productionresultssa7.blob.core.windows.net: 2");
    expect(lines).toContain("  productionresultssa99.blob.core.windows.net: 1");
    expect(lines).toContain("  registry-1.docker.io: 3");
    expect(lines).toContain("  broker.actions.githubusercontent.com: 1  — GitHub's Actions service; to allow it: running-man-worker engine allow broker.actions.githubusercontent.com");
    expect(c.output()).not.toMatch(/— GitHub's log storage| to GitHub's log storage|engine allow productionresultssa/);
    expect(c.output()).toContain("what looks like GitHub's log storage");
    expect(c.output()).toContain("anybody can register a storage account under a name like it");
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.ok);
    expect(existsSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"))).toBe(false);
  });

  test("`engine sbx enable` records the path the shell resolved, not where its link leads today; an upgrade that moves the target does not break it", async () => {
    const { mac, c } = await paired();
    const bin = mkdtempSync(join(tmpdir(), "rm-brew-bin-"));
    const stable = join(bin, "sbx");
    symlinkSync(mac.sbxPath, stable);
    // The fake answers for the stable path as the tool would.
    const original = mac.run.bind(mac);
    mac.run = (argv, options) => original(argv[0] === stable ? [mac.sbxPath, ...argv.slice(1)] : argv, options);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", stable, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8")).sbxPath).toBe(stable);
    expect(c.output()).toContain(`PASS  the \`sbx\` program: ${stable}`);
    // Never a path that is not absolute, and never one that leads nowhere.
    expect(await main(["engine", "sbx", "enable", "--sbx-path", "sbx"], c.io)).toBe(EXIT.refused);
    expect(await main(["engine", "sbx", "enable", "--sbx-path", join(bin, "missing")], c.io)).toBe(EXIT.refused);
    expect(JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "engine-sbx.json"), "utf8")).sbxPath).toBe(stable);
  });

  test("a stopped daemon is said with the command to start it, and is never started by the worker", async () => {
    const { mac, c } = await paired((m) => (m.daemon = false));
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    await main(["check"], c.io);
    expect(c.output()).toContain("Held (engine_daemon_down): The Docker Sandboxes daemon is not running for the account the worker runs as.");
    expect(c.output()).toContain("`sbx daemon start`");
    expect(c.output()).toContain("Running Man does not start it for you");
    expect(mac.verbs().filter((verb) => verb.startsWith("daemon"))).toEqual(expect.arrayContaining(["daemon status"]));
    expect(mac.verbs()).not.toContain("daemon start");
    expect(mac.daemon).toBe(false);
  });

  test("`engine disable sbx` turns nothing off while it cannot see that no sandbox of this host is left", async () => {
    const { mac, c } = await paired();
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    const file = join(c.io.home, ".config", "running-man", "engine-sbx.json");
    // The list fails; or it succeeds and prints nothing; or it prints what cannot be read.
    for (const broken of [() => (mac.lsFails = true), () => mac.blank.add("ls")]) {
      mac.lsFails = false;
      mac.blank.clear();
      broken();
      c.out.length = 0;
      expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.refused);
      expect(c.output()).toContain("could not be listed");
      expect(existsSync(file)).toBe(true);
    }
    mac.lsFails = false;
    mac.blank.clear();
    // A sandbox of this host is still there: drained first.
    const state = JSON.parse(readFileSync(join(c.io.home, ".config", "running-man", "worker.json"), "utf8")) as { hostId: string };
    const name = sandboxName(markOf(state.hostId), "rnr_left");
    mac.sandboxes.set(name, { running: true, rules: new Set(), ws: null, cwd: undefined, hasRunner: true, listener: true, job: true, inner: null });
    // Another host's, and the owner's own, do not count.
    mac.foreign = ["my-own-sandbox", "rm-deadbeef-rnr_x"];
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.refused);
    expect(existsSync(file)).toBe(true);
    mac.sandboxes.delete(name);
    expect(await main(["engine", "disable", "sbx"], c.io)).toBe(EXIT.ok);
    expect(existsSync(file)).toBe(false);
    expect(mac.verbs()).not.toContain("rm");
  });

  test("on a Linux host the commands refuse, and its worker has no such method", async () => {
    const { FakeLinux } = await import("./testing");
    const h = createHarness({ pollHoldMs: 30 });
    const c = cli(h, new FakeLinux());
    expect(await main(["engine", "sbx", "enable", "--sbx-path", "/usr/bin/true"], c.io)).toBe(EXIT.refused);
    expect(c.output()).toContain("for an Apple Silicon Mac");
  });
});

describe("a claim the server refuses", () => {
  // One rule for every kind that makes its runner ready before the claim (worker/loop.ts; a macOS guest in
  // tart-loop.test.ts): what was made ready for a refused claim is taken down at once, whether or not it would
  // outlive the worker. Here the server's own refusal, a label that comes to collide between the start and the
  // claim, and that the removal is issued once: the next start finds nothing of it to remove again.
  test("the engine kind's sandbox is removed at the refusal, once: the next start has nothing of it to remove", async () => {
    const { h, mac, c } = await paired();
    const own = soleHost(h.db)!.id;
    expect(await main(["engine", "sbx", "enable", "--sbx-path", mac.sbxPath, "--runner-version", "2.330.0", "--runner-sha256", SHA], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "--offering", LINUX_ARM64_SBX, "1"], c.io)).toBe(EXIT.ok);
    mac.sbxCalls.length = 0;
    const polls: unknown[] = [];
    let refused: { status: number; sandboxes: string[] } | null = null;
    const forward = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/poll")) polls.push(null);
      if (!path.endsWith("/claim") || refused !== null) return forward(url, init);
      // Between the start and the claim something changes on the server's side that makes it refuse.
      const other = listActiveHosts(h.db).find((host) => host.name === "older")!;
      h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify(["sbx-sandbox"]), other.id]);
      const answer = await forward(url, init);
      refused = { status: answer.status, sandboxes: mac.names() };
      return answer;
    };
    const done = main(["run"], c.io);
    const host = () => listActiveHosts(h.db).find((entry) => entry.id === own)!;
    await until(() => host().offeringsReportedAt !== null && launchGate(h.core, host(), LINUX_ARM64) === null);
    await until(async () => {
      const before = polls.length;
      mac.elapse(ENGINE_EVERY_MS + 1);
      await until(() => polls.length > before + 1);
      await h.reconciler.tick();
      return launchGate(h.core, host(), LINUX_ARM64_SBX) === null;
    });
    await pairHost(h, { standIn: standInOf("linux-arm64", 1), name: "older", deploymentLabel: "older-host" });
    expect((await h.operator("PUT", capacityPath(h, own, LINUX_ARM64_SBX), { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await h.reconciler.tick(), refused !== null));
    expect(refused!.status).toBe(409);
    // A sandbox had been made ready for it.
    expect(refused!.sandboxes).toHaveLength(1);
    const [name] = refused!.sandboxes;
    await until(() => c.output().includes("Claim refused:"));
    const removals = () => mac.sbxArgs().filter((args) => args[0] === "rm" && args.includes(name!));
    await until(() => !mac.names().includes(name!));
    expect(removals()).toEqual([["rm", "--force", name!]]);
    expect(c.output()).not.toContain("could not be seen to be removed");
    for (let i = 0; i < 10; i++) await h.reconciler.tick();
    expect(removals()).toHaveLength(1);
    c.stop.abort();
    await done;
    // The next start finds no sandbox of that runner, and issues no second removal.
    const again = new AbortController();
    const before = polls.length;
    const next = main(["run"], { ...c.io, signal: again.signal });
    await until(() => polls.length > before + 1);
    expect(removals()).toHaveLength(1);
    again.abort();
    await next;
  });
});
