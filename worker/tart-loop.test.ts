/**
 * macOS guests in the real run loop (005): the worker's own commands and loop, an in-process server and the
 * fake GitHub, and a scripted stand-in for `tart` on a fake Mac (worker/testing-tart.ts). Nothing here is a
 * virtual machine; what a real Mac does is specs/005-macos-jobs/evidence/acceptance-tart-mac.md, by hand.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { MACOS_NOTES, MACOS_OFFERING } from "../shared/macos";
import { LINUX_ARM64 } from "../shared/offerings";
import type { Snapshot } from "../shared/snapshot";
import { launchGate } from "../src/core/reconcile";
import { EXIT_SETTLE_MS } from "../src/core/lifecycle";
import { listRunnerEvents } from "../src/db/events";
import { getHost, listActiveHosts } from "../src/db/hosts";
import { getRunner, listSlotRunners } from "../src/db/runners";
import { capacityPath, createHarness, pairHost, selectRepo, soleHost, standInOf, type Harness } from "../tests/support";
import { createWorkerClient } from "./client";
import { loadCredential } from "./credential";
import { cli, pairingToken, withCode } from "./harness";
import { journalPath } from "./journal";
import { limitPath, readLimit } from "./limits";
import { runLoop } from "./loop";
import { createMacosKind } from "./macos-cli";
import { EXIT, main, type Io } from "./main";
import { dockerContainer } from "./methods";
import { guestName, ledgerPath, macosConfigPath } from "./methods/tart-config";
import { JOB, LAUNCHER } from "./methods/tart-scripts";
import { createTartMethod } from "./methods/tart-vm";
import { PLATFORMS } from "./platform";
import { readResources } from "./resources";
import { heldPath, readJson, writePrivate } from "./state";
import { memoryJournal, until as untilWithin } from "./testing";
import { FakeTartMac, IMAGE, RUN_LINE, SOFTNET_DIR, TART } from "./testing-tart";

// Every wait here is on a condition that stays true once it is; the bound is only how long a busy machine is given.
const WAIT_MS = 20_000;
setDefaultTimeout(60_000);
const until = (condition: () => boolean | Promise<boolean>, timeoutMs = WAIT_MS): Promise<void> => {
  // Where it was waited for: a wait that runs out says which one it was.
  const from = new Error("waited for here");
  return untilWithin(condition, timeoutMs).catch((error: Error) => {
    error.message += `\n${(from.stack ?? "").split("\n").slice(2, 5).join("\n")}`;
    throw error;
  });
};

const GIB = 1024 ** 3;
const ENABLE = ["macos", "enable", "--tart", TART, "--softnet", `${SOFTNET_DIR}/softnet`];
const setCapacity = (h: Harness, offering: string, body: { enabled?: boolean; target?: number }, hostId = soleHost(h.db)!.id) => h.operator("PUT", capacityPath(h, hostId, offering), body);

/** A paired Mac whose owner turned macOS guests on, with the loop running; both kinds checked. */
async function running(options: { prepare?: (mac: FakeTartMac) => void; own?: number; acknowledge?: boolean; settle?: boolean; beforeClaim?: (h: Harness) => void; beforeSent?: (path: string, body: Record<string, any>) => Promise<void> | undefined } = {}) {
  const h: Harness = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const mac = new FakeTartMac();
  // Room for the engine's machine and two guests: 16 + 8 + 8 + 4.
  mac.physicalBytes = 64 * GIB;
  const c = cli(h, mac);
  c.io.kinds = [createMacosKind(mac.options())];
  expect(await main(["pair"], withCode(c.io, await pairingToken(h)))).toBe(EXIT.ok);
  // This Mac, whatever else is paired later.
  const ownId = soleHost(h.db)!.id;
  const self = () => getHost(h.db, ownId)!;
  expect(await main(["limit", "3"], c.io)).toBe(EXIT.ok);
  expect(await main(options.acknowledge === false ? ENABLE : [...ENABLE, "--acknowledge-own-use"], c.io)).toBe(EXIT.ok);
  if (options.own !== 0) expect(await main(["limit", "--offering", MACOS_OFFERING, String(options.own ?? 2)], c.io)).toBe(EXIT.ok);
  options.prepare?.(mac);
  const polls: Array<Record<string, any>> = [];
  const checks: Array<Record<string, any>> = [];
  const events: Array<{ runnerId: string; body: Record<string, any> }> = [];
  /** Every body this worker sent the server, as text: where a secret would show. */
  const sent: string[] = [];
  /** What was true of the guest at the moment its claim was sent. */
  const atClaim: Array<{ runnerId: string; answering: boolean; launched: number }> = [];
  const forward = c.io.fetch!;
  c.io.fetch = (url, init) => {
    const path = new URL(url).pathname;
    sent.push(String(init.body ?? ""));
    if (path.endsWith("/poll")) polls.push(JSON.parse(String(init.body)));
    if (path.endsWith("/checks")) checks.push(JSON.parse(String(init.body)));
    if (path.endsWith("/events")) events.push({ runnerId: path.split("/").at(-2)!, body: JSON.parse(String(init.body)) });
    // A fact that was kept while the worker was telling the server everything travels with that instead: it was
    // said all the same, and a wait on "said by itself" would never end.
    if (path.endsWith("/reconcile")) for (const entry of (JSON.parse(String(init.body)).journal ?? []) as Array<{ runnerId: string; event: Record<string, any> }>) events.push({ runnerId: entry.runnerId, body: entry.event });
    if (path.endsWith("/claim")) {
      const runnerId = path.split("/").at(-2)!;
      options.beforeClaim?.(h);
      const vm = mac.vms.get(guestName(runnerId));
      atClaim.push({ runnerId, answering: vm !== undefined && vm.running && vm.bootExecs === 0, launched: mac.launched.length });
    }
    // Where a test orders what happens at once: the request is on its way for as long as this takes.
    const held = options.beforeSent?.(path, init.body === undefined ? {} : JSON.parse(String(init.body)));
    return held ? held.then(() => forward(url, init)) : forward(url, init);
  };
  /**
   * The first report at or after `from` that is as asked: waited for, and returned. Never "the LAST report is as
   * asked": on a Mac with two kinds the last one is whichever was sent last, and a wait on it can miss its moment.
   */
  const poll = async (as: (poll: Record<string, any>) => boolean, from = 0): Promise<Record<string, any>> => {
    let found: Record<string, any> | undefined;
    await until(() => (found = polls.slice(from).find(as)) !== undefined);
    return found!;
  };
  const start = (io: Io = c.io) => main(["run"], io);
  let done = start();
  const hostId = () => ownId;
  const gate = (offering: string) => launchGate(h.core, self(), offering);
  if (options.settle !== false) await until(() => self().offeringsReportedAt !== null && gate(LINUX_ARM64) === null && gate(MACOS_OFFERING) === null).catch((error) => { if (process.env.DEBUG_TART) console.log(c.output(), gate(LINUX_ARM64), gate(MACOS_OFFERING), JSON.stringify(checks.at(-1)), JSON.stringify(polls.at(-1)?.offerings)); throw error; });
  const view = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts.find((host) => host.id === ownId)!;
  const macos = async () => (await view()).offerings.find((offering) => offering.offering === MACOS_OFFERING)!;
  const tick = () => h.reconciler.tick();
  const runners = (offering = MACOS_OFFERING) => listSlotRunners(h.db, hostId()).filter((runner) => runner.offering === offering);
  /** A macOS runner up: its guest answering, claimed, its runner started in it and seen online. */
  const guestUp = async (count = 1) => {
    await until(async () => (await tick(), mac.launched.length >= count && events.filter((event) => event.body.type === "container_started").length >= count));
    for (const runner of listSlotRunners(h.db, hostId())) if (runner.state === "starting") h.github.goOnline(runner.name);
    await tick();
  };
  const everywhere = () =>
    [mac.calls.map((call) => `${call.argv.join(" ")} ${JSON.stringify(call.env ?? {})}`).join("\n"), c.output(), sent.join("\n"), ...[journalPath, ledgerPath, heldPath, macosConfigPath].map((path) => (existsSync(path(c.io.home)) ? readFileSync(path(c.io.home), "utf8") : ""))].join("\n");
  return {
    h, c, mac, polls, poll, checks, events, sent, atClaim, hostId, gate, view, macos, tick, runners, guestUp, everywhere,
    finish: async () => (c.stop.abort(), done),
    /** The worker's process ends and another starts on the same Mac, with the same files. */
    restart: async () => {
      c.stop.abort();
      await done;
      const again = new AbortController();
      done = start({ ...c.io, signal: again.signal });
      return async () => (again.abort(), done);
    },
  };
}

describe("the owner turns macOS guests on", () => {
  test("enable records where tart and softnet are and which image, shows what the guests may be used for, and installs nothing", async () => {
    const h = createHarness();
    const mac = new FakeTartMac();
    const c = cli(h, mac);
    c.io.kinds = [createMacosKind(mac.options())];
    expect(await main(ENABLE, c.io)).toBe(EXIT.ok);
    const text = c.output();
    // FR-027: said before anything else.
    expect(c.out[0]).toBe("macOS guests on this Mac are for your OWN development and testing only.");
    expect(text).toContain(`tart:    ${TART} (2.43.0)`);
    expect(text).toContain(`softnet: ${SOFTNET_DIR}/softnet`);
    expect(text).toMatch(/image: {3}running-man-macos, pinned as sha256:[0-9a-f]{12}/);
    expect(text).toContain("A Mac runs at most 2 macOS guests at once.");
    expect(text).toContain("Held until you say that this is what the guests are for: `running-man-worker macos enable --acknowledge-own-use`.");
    expect(JSON.parse(readFileSync(macosConfigPath(c.io.home), "utf8"))).toMatchObject({ tart: TART, softnetDir: SOFTNET_DIR, image: IMAGE, acknowledgedOwnUse: false, ownSession: "runtime" });
    // Only looked: a version, whether a file can be run, a list, and the image's files.
    expect(mac.calls.map((call) => call.argv.slice(0, 2).join(" ")).filter((line) => !/^(uname|sysctl|hostname|sw_vers|ioreg)/.test(line))).toEqual([`${TART} --version`, "/bin/test -x", `${TART} list`, "/usr/bin/shasum -a", "/usr/bin/stat -f", "/bin/sh -c"]);
    // Both `tart` calls went through the one door every `tart` call of the worker goes through (N5): its environment, and nothing else.
    for (const call of mac.tartCalls) expect([call.envOnly, call.env?.TART_HOME, call.env?.TART_NO_AUTO_PRUNE]).toEqual([true, `${c.io.home}/.tart`, "1"]);
    expect(mac.tartCalls).toHaveLength(2);
    expect(mac.calls.map((call) => call.argv.join(" ")).join("\n")).not.toMatch(/sudo|brew|pmset|caffeinate|defaults/);
    // It says what Softnet's own set-up implies, and that the worker never runs it.
    expect(text).toContain("Running Man never installs Softnet or Tart, never runs that set-up, never uses sudo on");
    expect(text).toContain("Whichever of the two it is,\nit is yours to set up and to judge.");

    // Acknowledged: the default maximum is still 0, and that is said with the command.
    c.out.length = 0;
    expect(await main([...ENABLE, "--acknowledge-own-use"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("This Mac allows 0 macOS guests now, so none is started. Choose how many: `running-man-worker limit --offering macos/arm64/tart-vm 1` (2 at most).");
    // Recording again does not take the acknowledgement back.
    expect(await main(ENABLE, c.io)).toBe(EXIT.ok);
    expect(JSON.parse(readFileSync(macosConfigPath(c.io.home), "utf8")).acknowledgedOwnUse).toBe(true);
  });

  test("enable refuses, and records nothing, where tart or softnet or the image is not there — and never offers to install one", async () => {
    for (const [prepare, args, said] of [
      [(mac: FakeTartMac) => (mac.tartVersion = null), ENABLE, "did not answer `--version`"],
      [(mac: FakeTartMac) => (mac.softnetPresent = false), ENABLE, "is not a program that can be run"],
      [(mac: FakeTartMac) => mac.vms.delete(IMAGE), ENABLE, "There is no local virtual machine named running-man-macos"],
      [() => {}, ["macos", "enable", "--softnet", `${SOFTNET_DIR}/softnet`], "`tart` is not on this terminal's PATH. The worker does not install it"],
      [() => {}, ["macos", "enable", "--tart", TART], "`softnet` is not on this terminal's PATH"],
      [() => {}, ["macos", "enable", "--tart", "tart", "--softnet", `${SOFTNET_DIR}/softnet`], "--tart takes the absolute path"],
      [() => {}, [...ENABLE, "--image", "bad name;rm"], "The image is the name of a local Tart virtual machine"],
      [() => {}, [...ENABLE, "--own-session", "nohup"], "--own-session is one of: runtime, perl"],
    ] as const) {
      const mac = new FakeTartMac();
      const c = cli(createHarness(), mac);
      c.io.kinds = [createMacosKind(mac.options())];
      prepare(mac);
      expect(await main([...args], c.io)).toBe(EXIT.refused);
      expect(c.err.join("\n")).toContain(said);
      expect(c.err.join("\n")).toContain("Nothing was changed.");
      expect(existsSync(macosConfigPath(c.io.home))).toBe(false);
    }
  });

  test("the kind's own maximum is 0 to 2, stored beside the host's, and nothing else is a kind here", async () => {
    const mac = new FakeTartMac();
    const c = cli(createHarness(), mac);
    c.io.kinds = [createMacosKind(mac.options())];
    expect(await main(["limit", "--offering", MACOS_OFFERING], c.io)).toBe(EXIT.ok);
    expect(c.out.at(-1)).toBe("macos/arm64/tart-vm has no maximum of its own on this host, so none is started (0).");
    for (const bad of ["3", "8", "two"]) {
      expect(await main(["limit", "--offering", MACOS_OFFERING, bad], c.io)).toBe(EXIT.refused);
      expect(c.err.at(-1)).toBe("The maximum of macos/arm64/tart-vm is a whole number from 0 to 2. Nothing was changed.");
    }
    // One command for every kind (the one the engine kind has): each kind keeps its own ceiling in it.
    expect(await main(["limit", "--offering", "linux/arm64/sbx-sandbox", "3"], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "--offering", "linux/arm64/sbx-sandbox", "--clear"], c.io)).toBe(EXIT.ok);
    expect(await main(["limit", "--offering", "not a kind", "1"], c.io)).toBe(EXIT.refused);
    expect(await main(["limit", "--offering", MACOS_OFFERING, "2"], c.io)).toBe(EXIT.ok);
    expect(await readLimit(c.io.home)).toEqual({ maxRunners: 1, offerings: { [MACOS_OFFERING]: 2 } });
    // The host's own maximum is changed as it always was, and keeps the kind's.
    expect(await main(["limit", "4"], c.io)).toBe(EXIT.ok);
    expect(await readLimit(c.io.home)).toEqual({ maxRunners: 4, offerings: { [MACOS_OFFERING]: 2 } });
    expect(await main(["limit", "--offering", MACOS_OFFERING, "--clear"], c.io)).toBe(EXIT.ok);
    expect(await readLimit(c.io.home)).toEqual({ maxRunners: 4 });
    // A build that has no such kind (every Linux worker) knows neither the command nor the offering.
    c.io.kinds = [];
    expect(await main(["macos", "status"], c.io)).toBe(EXIT.refused);
    expect(c.err.at(-1)).toContain("running-man-worker");
  });

  test("status measures and says what holds it with the command; --probe makes the test guest; disable turns it off once no guest is left", async () => {
    const mac = new FakeTartMac();
    mac.physicalBytes = 64 * GIB;
    const c = cli(createHarness(), mac);
    c.io.kinds = [createMacosKind(mac.options())];
    expect(await main(["macos", "status"], c.io)).toBe(EXIT.ok);
    expect(c.out.at(-1)).toBe("macOS guests are not turned on on this Mac (`running-man-worker macos enable`).");
    expect(await main([...ENABLE, "--acknowledge-own-use"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    expect(await main(["macos", "status"], c.io)).toBe(EXIT.checkFailed);
    expect(c.output()).toContain("macOS guests (macos/arm64/tart-vm): HELD — no job is given one");
    expect(c.output()).toContain("running-man-worker limit --offering macos/arm64/tart-vm 1");
    expect(await main(["limit", "--offering", MACOS_OFFERING, "1"], c.io)).toBe(EXIT.ok);
    c.out.length = 0;
    // Allowed. This command makes no test of the block and says so: it neither calls it proved nor calls it held.
    expect(await main(["macos", "status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("nothing on the Mac's side holds it; the block was NOT tested by this command");
    expect(c.output()).toContain("TCP to the Mac at the guest's gateway address: not measured");
    expect(c.output()).toContain("The running worker tests the block itself, with a test guest: when it starts, every 30 minutes while no guest holds a runner");
    expect(c.output()).toContain("running-man-worker macos status --probe");
    expect(c.output()).not.toContain("every gate measured true");
    expect(mac.argvs().some((line) => line.includes(" clone "))).toBe(false);
    c.out.length = 0;
    expect(await main(["macos", "status", "--probe"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("macOS guests (macos/arm64/tart-vm): every gate measured true");
    expect(c.output()).toContain("TCP to the Mac at the guest's gateway address: not reached (one connection over IPv4 from a test guest, another clone of the image; the control arrived before and after)");
    expect(c.output()).toContain(`  ${MACOS_NOTES.proved}`);
    expect(c.output()).toContain("UDP port 53 at the guest's gateway address: not answered with the block, answered without");
    expect(c.output()).toContain("github.com from a guest: resolves, answers");
    expect(c.output()).toContain("Last guest measured: macOS 15.5 · runner 2.330.0");
    expect([...mac.vms.keys()]).toEqual([IMAGE]);
    // As JSON, the same.
    c.out.length = 0;
    expect(await main(["macos", "status", "--json", "--probe"], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(c.out.join("\n"))).toMatchObject({ offering: MACOS_OFFERING, max: 1, ceiling: 2, held: null, tested: true, measured: { "sep.host": "not_reached", tart: "2.43.0" } });
    // Without a test, it says that it made none.
    c.out.length = 0;
    expect(await main(["macos", "status", "--json"], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(c.out.join("\n"))).toMatchObject({ held: null, tested: false, measured: { tart: "2.43.0", "sep.observed": "no_probe_yet" } });
    // `status` of the worker says it in one line.
    c.out.length = 0;
    await main(["status"], c.io);
    expect(c.output()).toContain("macOS guests: at most 1 at once; image running-man-macos; guests recorded: 0");
    // And its kind is named where the machine says what it offers, after its containers.
    expect(c.out.find((line) => line.startsWith("Offers: "))).toMatch(/^Offers: (linux\/arm64\/docker-container, )?macos\/arm64\/tart-vm/);

    // A guest of this worker is still recorded: disable allows no further one and keeps what is needed to remove it.
    await writePrivate(c.io.home, ledgerPath(c.io.home), { vms: [{ vmName: guestName("rnr_stillrunning001"), runnerId: "rnr_stillrunning001", hostId: null, createdAt: 1, startedAt: 2 }] });
    // And while it holds a runner, a test typed by the owner is refused, with the reason: no test guest is started beside it (S1).
    const clones = mac.argvs().filter((line) => line.includes(" clone ")).length;
    c.out.length = 0;
    expect(await main(["macos", "status", "--probe"], c.io)).toBe(EXIT.refused);
    expect(c.err.slice(-2).join("\n")).toContain(`No test was made. ${MACOS_NOTES.guests_present}`);
    expect(c.err.slice(-2).join("\n")).toContain("started WITHOUT the block, so none is started beside a guest that a job may be in");
    expect(mac.argvs().filter((line) => line.includes(" clone ")).length).toBe(clones);
    // Without --probe, the same Mac is simply not tested by this command: a test that is due is not a fault.
    expect(await main(["macos", "status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("the block was NOT tested by this command");
    expect(await main(["macos", "disable"], c.io)).toBe(EXIT.refused);
    expect(c.err.at(-1)).toContain("1 guest(s) of this worker are still recorded");
    expect(await readLimit(c.io.home)).toEqual({ maxRunners: 1 });
    expect(existsSync(macosConfigPath(c.io.home))).toBe(true);
    await writePrivate(c.io.home, ledgerPath(c.io.home), { vms: [] });
    expect(await main(["macos", "disable"], c.io)).toBe(EXIT.ok);
    expect(existsSync(macosConfigPath(c.io.home))).toBe(false);
    expect(c.output()).toContain("Tart, Softnet and your image are left as they are.");
  });
});

describe("a macOS job in a guest of its own", () => {
  test("the Mac offers both kinds; the guest is cloned, started and answering before anything is claimed; the runner carries macOS, ARM64 and tart-vm", async () => {
    const w = await running();
    const { h, mac } = w;
    const proved = await w.poll((sent) => sent.offerings?.[1]?.evidence?.["sep.host"] === "not_reached");
    expect(proved.offerings.map((o: any) => `${o.os}/${o.arch}/${o.method}`)).toEqual([LINUX_ARM64, MACOS_OFFERING]);
    expect(proved.offerings[1]).toMatchObject({ max: 2, evidence: { tart: "2.43.0", "sep.host": "not_reached", "sep.control": "reached", "sep.own": "not_reached", disk_free_gb: "200", disk_needed_gb: "40" } });
    expect(new Set(w.checks.map((check) => check.offering))).toEqual(new Set([LINUX_ARM64, MACOS_OFFERING]));
    expect(w.c.output()).toContain(`This Mac offers: ${LINUX_ARM64}, ${MACOS_OFFERING}.`);
    expect((await w.macos()).labels).toEqual(["self-hosted", "macOS", "ARM64", "tart-vm", "running-man-mac"]);
    expect((await w.macos()).guest!.hold).toBeNull();

    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    // When the claim was sent the guest was running and had answered, and no launcher had been run in it.
    expect(w.atClaim).toEqual([{ runnerId: runner!.id, answering: true, launched: 0 }]);
    expect(h.github.jitCalls).toEqual([{ repoFullName: expect.any(String), name: runner!.name, labels: ["self-hosted", "macOS", "ARM64", "tart-vm", "running-man-mac"] }]);
    expect(mac.argvs()).toContain(RUN_LINE(name));
    expect(w.events.filter((event) => event.runnerId === runner!.id).map((event) => event.body.type)).toEqual(["container_started"]);
    expect(w.events.find((event) => event.body.type === "container_started")!.body.containerId).toBe(name);
    // No container was made for it, and the engine was asked to run nothing.
    expect(mac.containers.size).toBe(0);
    await until(async () => (await w.macos()).capacity!.actual.idle === 1);

    // The job is done: the guest shuts itself down, which is the end. No exit status is made up for it.
    mac.guestEnds(name);
    await until(() => w.events.some((event) => event.body.type === "cleanup"));
    expect(w.events.filter((event) => event.runnerId === runner!.id).map((event) => event.body)).toEqual([
      { type: "container_started", containerId: name },
      { type: "container_exited", exitCode: null },
      { type: "cleanup", containerRemoved: true },
    ]);
    expect(mac.argvs().filter((line) => line === `${TART} delete ${name}`)).toHaveLength(1);
    expect([...mac.vms.keys()].filter((vm) => vm !== IMAGE && !vm.startsWith("running-man-rnr_"))).toEqual([]);
    await w.finish();
  });
});

describe("nothing is claimed for a guest that did not come up", () => {
  test("a guest that does not start is declined before any claim: GitHub is asked for nothing, and the clone is removed", async () => {
    const w = await running();
    const { h, mac } = w;
    // macOS refuses to start it (as it refuses a third guest): `tart run` ends at once, and says why in its log.
    mac.systemLimit = 0;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    expect(w.events.find((event) => event.body.type === "declined")!.body).toEqual({ type: "declined", reason: "local_limit", detail: "could not be made ready: the Mac is running as many virtual machines as it can (2)" });
    expect(w.atClaim).toEqual([]);
    expect(h.github.jitCalls).toEqual([]);
    expect(mac.launched).toEqual([]);
    // It was cloned and its start was tried; then it was taken away, and nothing is recorded of it.
    expect(mac.argvs().some((line) => line.startsWith(`${TART} clone ${IMAGE} running-man-rnr_`))).toBe(true);
    await until(() => [...mac.vms.keys()].length === 1);
    expect(JSON.parse(readFileSync(ledgerPath(w.c.io.home), "utf8"))).toEqual({ vms: [] });
    await w.finish();
  });

  test("a third guest is declined by the Mac's ceiling, with the reason, while two run", async () => {
    const w = await running();
    const { h, mac } = w;
    // The Mac's owner runs a virtual machine of their own.
    mac.placeVm("the-owners-own-vm");
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 2 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "declined")));
    await w.guestUp(1);
    expect(mac.running().filter((name) => name.startsWith("running-man-rnr_"))).toHaveLength(1);
    expect(w.events.filter((event) => event.body.type === "declined").map((event) => event.body.detail)).toContain("the Mac is running as many virtual machines as it can (2)");
    // Declined where its place is decided, whenever the two starts arrive: never by a clone that was made, started
    // and found to be one too many ("could not be made ready: …").
    expect(w.events.filter((event) => event.body.type === "declined" && event.body.detail !== "the Mac is running as many virtual machines as it can (2)").map((event) => event.body.detail)).toEqual([]);
    expect(mac.argvs().filter((line) => line.startsWith(`${TART} clone ${IMAGE} running-man-rnr_`))).toHaveLength(1);
    expect(h.github.jitCalls).toHaveLength(1);
    // The owner's machine was never touched.
    expect(mac.argvs().some((line) => line.includes("the-owners-own-vm") && !line.includes(" get "))).toBe(false);
    await w.finish();
  });

  test("two guests at once, each for one runner; the server never asks this Mac for a third", async () => {
    const w = await running();
    const { h, mac } = w;
    // More than two cannot even be asked for: the offering's own maximum is what the Mac said.
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 3 })).status).toBe(409);
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 2 })).status).toBe(200);
    await w.guestUp(2);
    await until(async () => (await w.macos()).capacity!.actual.idle === 2);
    for (let i = 0; i < 5; i++) await w.tick();
    expect(mac.running().filter((name) => name.startsWith("running-man-rnr_"))).toHaveLength(2);
    expect(w.runners()).toHaveLength(2);
    expect(h.github.jitCalls).toHaveLength(2);
    expect(w.events.filter((event) => event.body.type === "declined")).toEqual([]);
    expect((await w.macos()).capacity).toMatchObject({ localMax: 2, effective: 2, occupied: 2 });
    // The Mac's own list agrees: two runners present, each in its guest.
    await until(async () => (await w.view()).counts.host?.containers === 2);
    expect(new Set(w.polls.at(-1)!.runners.map((entry: any) => entry.runnerId))).toEqual(new Set(w.runners().map((runner) => runner.id)));
    await w.finish();
  });
});

describe("the one-job configuration never leaves the worker's memory but for the guest's standard input", () => {
  test("not in a command line, an environment, a log line, the journal, the ledger, or anything sent to the server", async () => {
    const w = await running();
    expect((await setCapacity(w.h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const name = guestName(w.runners()[0]!.id);
    const secret = w.mac.launched[0]!.stdin.trim();
    expect(secret.length).toBeGreaterThan(10);
    expect(w.mac.tartCalls.filter((call) => call.stdin?.includes(secret)).map((call) => call.argv)).toEqual([[TART, "exec", "-i", name, "/bin/bash", "-c", LAUNCHER]]);
    expect(w.everywhere()).not.toContain(secret);
    w.mac.guestEnds(name);
    await until(() => w.events.some((event) => event.body.type === "cleanup"));
    await w.finish();
    expect(w.everywhere()).not.toContain(secret);
  });

  test.each([
    ["the launcher prints failed", (mac: FakeTartMac) => (mac.launcherSays = "failed")],
    ["tart itself fails", (mac: FakeTartMac) => mac.failures.set(`${TART} exec -i`, "placeholder")],
  ])("nor when %s: the start is reported failed with a reason that holds none of it, and the guest is removed", async (_title, prepare) => {
    const w = await running();
    prepare(w.mac);
    // Tart and the guest repeat what they were given on standard input in what they print.
    const seen: string[] = [];
    const run = w.mac.run.bind(w.mac);
    w.mac.run = async (argv, options) => {
      if (argv.includes(LAUNCHER) && options?.stdin) {
        seen.push(options.stdin.trim());
        w.mac.launcherStderr = `bash: ${options.stdin.trim()}: command not found`;
        if (w.mac.failures.has(`${TART} exec -i`)) w.mac.failures.set(`${TART} exec -i`, `Error: could not run: ${options.stdin.trim()}`);
      }
      return run(argv, options);
    };
    expect((await setCapacity(w.h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "start_failed")));
    await until(() => w.events.some((event) => event.body.type === "cleanup"));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.length).toBeGreaterThan(10);
    expect(w.events.find((event) => event.body.type === "start_failed")!.body.reason).toMatch(/^the runner could not be started in its guest: /);
    expect(w.everywhere()).not.toContain(seen[0]!);
    expect([...w.mac.vms.keys()]).toEqual([IMAGE]);
    await w.finish();
    expect(w.everywhere()).not.toContain(seen[0]!);
  });
});

describe("a guest outlives the worker (FR-031)", () => {
  test("the worker stops while a job runs in a guest: the guest is left, found again by its name, waited for, and cleaned up once — with no second registration", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    // A job runs in it, and GitHub says so: the server holds the runner as busy, which is never withdrawn.
    mac.jobs.add(name);
    const jobId = h.github.queueJob(["self-hosted", "macOS", "ARM64"]);
    expect(h.github.matchJobs()).toEqual([expect.objectContaining({ jobId, runnerName: runner!.name })]);
    await w.tick();
    expect(getRunner(h.db, runner!.id)!.state).toBe("busy");
    const stops = mac.argvs().length;

    const finish = await w.restart();
    // Stopping ended nothing and removed nothing of the guest.
    expect(w.c.output()).toContain(`${runner!.name}: Left running: the worker is stopping, and its next start finds this runner again.`);
    expect(w.c.output()).not.toContain("Stopping: removing the active runner containers first.");
    expect(mac.running()).toEqual([name]);
    expect(mac.argvs().slice(stops).some((line) => line.includes(" stop ") || line.includes(" delete "))).toBe(false);
    expect(w.events.some((event) => event.body.type === "container_exited" || event.body.type === "cleanup")).toBe(false);

    // The next process: the guest is its own by the ledger and by its name, and is kept.
    await until(() => w.events.some((event) => event.body.type === "adopted"));
    expect(w.events.find((event) => event.body.type === "adopted")).toEqual({ runnerId: runner!.id, body: { type: "adopted", containerId: name } });
    expect(w.c.output()).toContain(`${runner!.id}: Keeping the container that is already running.`);
    // The new process has made no test of the block yet and cannot make one beside this guest, and it says so
    // (`test_pending`). That is when the server takes back guests WITHOUT a job; this one has a job and is not asked.
    await until(async () => (await w.tick(), JSON.stringify(await w.macos()).includes("test_pending")));
    for (let i = 0; i < 3; i++) await w.tick();
    expect(getRunner(h.db, runner!.id)).toMatchObject({ state: "busy", retireRequestedAt: null, registrationRetired: null });
    expect(mac.running()).toEqual([name]);

    // The job ends, the guest shuts itself down: reported once, removed once.
    mac.guestEnds(name);
    await until(() => w.events.some((event) => event.body.type === "cleanup"));
    expect(w.events.filter((event) => event.runnerId === runner!.id).map((event) => event.body.type)).toEqual(["container_started", "adopted", "container_exited", "cleanup"]);
    expect(mac.argvs().filter((line) => line === `${TART} delete ${name}`)).toHaveLength(1);
    // One clone, one launcher, one registration, from first to last.
    expect(mac.argvs().filter((line) => line === `${TART} clone ${IMAGE} ${name}`)).toHaveLength(1);
    expect(mac.launched).toHaveLength(1);
    expect(h.github.jitCalls).toHaveLength(1);
    await finish();
  });

  test("a guest found again that the server holds as having no job is asked to retire, to make room for the test; one that ends as it is asked is reported ended once and removed once, and the answer that comes after its end changes nothing", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    expect(getRunner(h.db, runner!.id)!.state).toBe("waiting");
    const finish = await w.restart();
    await until(() => w.events.some((event) => event.body.type === "adopted"));
    // The order that matters, held in place: the guest shuts itself down while the worker is asking it whether a job
    // runs in it (the question of a retirement), and the answer comes only once the guest's end has been reported.
    const play = mac.run.bind(mac);
    let asked = 0;
    mac.run = async (argv, options) => {
      if (argv[0] !== TART || argv[1] !== "exec" || argv.at(-1) !== JOB) return play(argv, options);
      asked += 1;
      mac.guestEnds(name);
      await until(() => w.events.some((event) => event.runnerId === runner!.id && event.body.type === "container_exited"));
      return play(argv, options);
    };
    // The new process cannot test the block beside this guest and says so; the server withdraws the registration
    // of a guest without a job and asks the Mac to retire it (shared/macos.ts `guests_present`).
    await until(async () => (await w.tick(), w.events.some((event) => event.body.type === "cleanup")));
    expect(asked).toBe(1);
    // The question could not be answered by a guest that had gone: "cannot tell", said after its end. Nothing is
    // said twice, and the removal is the one of its end.
    expect(w.events.filter((event) => event.runnerId === runner!.id).map((event) => event.body)).toEqual([
      { type: "container_started", containerId: name },
      { type: "adopted", containerId: name },
      { type: "container_exited", exitCode: null },
      { type: "retire_declined", reason: "cannot_tell" },
      { type: "cleanup", containerRemoved: true },
    ]);
    expect(mac.argvs().filter((line) => line === `${TART} delete ${name}`)).toHaveLength(1);
    expect(mac.vms.has(name)).toBe(false);
    // The server ended the runner on the report of its end; the answer that came after it found it ended and changed
    // nothing: no job is honoured for it, its place is free, and nothing is left to ask about.
    for (let i = 0; i < 3; i++) await w.tick();
    expect(getRunner(h.db, runner!.id)).toMatchObject({ state: "finished", stateReason: expect.stringContaining("retired_before_job"), containerRemoved: true, registrationRetired: true, retireRequestedAt: expect.any(Number) });
    const said = listRunnerEvents(h.db, runner!.id).map((event) => event.type);
    expect(said.filter((type) => type === "retire_requested" || type === "retired" || type === "cleanup_container")).toEqual(["retire_requested", "retired", "cleanup_container"]);
    expect(said).not.toContain("retire_yielded_to_job");
    expect(said).not.toContain("busy");
    expect((await w.macos()).capacity!.occupied).toBe(0);
    expect(h.github.jitCalls).toHaveLength(1);
    await finish();
  });

  test("a container of the same worker is still removed when it stops, as it always was", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1));
    await w.guestUp();
    const name = guestName(w.runners()[0]!.id);
    await w.finish();
    expect(w.c.output()).toContain("Stopping: removing the active runner containers first.");
    expect(mac.containers.size).toBe(0);
    expect(mac.running()).toEqual([name]);
  });

  test("a guest that dies mid-job ends its runner: reported with no exit status, removed, and nothing is left behind", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    mac.jobs.add(name);
    // The guest is gone, with the job in it.
    mac.guestEnds(name);
    await until(() => w.events.some((event) => event.body.type === "cleanup"));
    expect(w.events.filter((event) => event.runnerId === runner!.id).map((event) => event.body)).toEqual([
      { type: "container_started", containerId: name },
      { type: "container_exited", exitCode: null },
      { type: "cleanup", containerRemoved: true },
    ]);
    expect([...mac.vms.keys()].filter((vm) => vm === name)).toEqual([]);
    expect(JSON.parse(readFileSync(ledgerPath(w.c.io.home), "utf8")).vms.filter((entry: any) => entry.vmName === name)).toEqual([]);
    expect(w.c.output()).toContain(`${runner!.name}: Runner ended.`);
    await w.finish();
  });

  test.each([
    ["succeeded", "success"],
    ["failed", "failure"],
    ["was cancelled", "cancelled"],
  ])("a job that %s is recorded as GitHub says: the guest's end carries no exit status, and none is made up or read (FR-030)", async (_name, conclusion) => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const jobId = h.github.queueJob(["self-hosted", "macOS", "ARM64"]);
    expect(h.github.matchJobs()).toEqual([expect.objectContaining({ jobId, runnerName: runner!.name })]);
    await w.tick();
    expect(getRunner(h.db, runner!.id)!.state).toBe("busy");
    // The job ends as it ends; the guest then shuts itself down, as it does after every job.
    h.github.finishJob(jobId, conclusion);
    mac.guestEnds(guestName(runner!.id));
    await until(() => w.events.some((event) => event.runnerId === runner!.id && event.body.type === "cleanup"));
    await until(async () => (await w.tick(), getRunner(h.db, runner!.id)!.state === "finished"));
    const ended = getRunner(h.db, runner!.id)!;
    expect(ended).toMatchObject({ state: "finished", jobConclusion: conclusion, jobInterruptedAt: null, processExitCode: null });
    expect(listRunnerEvents(h.db, runner!.id).map((event) => event.type)).not.toContain("job_interrupted");
    await w.finish();
  });

  test("a guest gone while GitHub still shows its job running: called lost only once GitHub has had its moment", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const jobId = h.github.queueJob(["self-hosted", "macOS", "ARM64"]);
    expect(h.github.matchJobs()).toHaveLength(1);
    await w.tick();
    mac.guestEnds(guestName(runner!.id));
    await until(() => w.events.some((event) => event.runnerId === runner!.id && event.body.type === "container_exited"));
    await w.tick();
    // Not yet: no number says it failed, and GitHub has not said how it ended.
    expect(getRunner(h.db, runner!.id)!.state).toBe("busy");
    h.clock.advance(EXIT_SETTLE_MS + 1000);
    await until(async () => (await w.tick(), getRunner(h.db, runner!.id)!.state === "failed"));
    expect(getRunner(h.db, runner!.id)).toMatchObject({ state: "failed", jobConclusion: null, jobInterruptedAt: expect.any(Number) });
    expect(listRunnerEvents(h.db, runner!.id).map((event) => event.type)).toContain("job_interrupted");
    void jobId;
    await w.finish();
  });

  test("what an update or a restart of the worker waits on counts a guest as a runner held", async () => {
    const w = await running();
    const { h, mac, c } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const name = guestName(w.runners()[0]!.id);
    await w.finish();
    expect(mac.running()).toEqual([name]);
    // The loop as `run` starts it, with the question the update's restart asks at every contact (worker/main.ts):
    // it starts again only when this answers 0, and never on "cannot tell".
    const state = (await loadCredential(c.io.home, mac))!;
    const stop = new AbortController();
    const held: Array<number | null> = [];
    const loop = runLoop({
      client: createWorkerClient({ url: state.url, token: state.token!, allowInsecureLoopback: true, fetch: c.io.fetch }),
      hostId: state.hostId,
      sessionId: randomBytes(16).toString("base64url"),
      journal: memoryJournal(),
      runner: mac,
      env: {},
      processArch: "arm64",
      platform: PLATFORMS.darwin,
      log: () => {},
      signal: stop.signal,
      delayMs: 5,
      clocks: mac.clocks,
      wakeEveryMs: 5,
      limit: () => readLimit(c.io.home),
      resources: () => readResources(c.io.home),
      methods: [dockerContainer, (context) => createTartMethod(context, mac.options())],
      home: c.io.home,
      held: { read: async () => (await readJson<Record<string, string[]>>(heldPath(c.io.home))) ?? undefined, write: (kept) => writePrivate(c.io.home, heldPath(c.io.home), kept) },
      onContact: async (_ok, _text, running) => void held.push(await running()),
    });
    await until(() => held.includes(1));
    // Tart not answering is "cannot tell" or what was last seen — never none.
    mac.listFailure = true;
    const from = held.length;
    await until(() => held.length > from + 2);
    expect(held.slice(from)).not.toContain(0);
    mac.listFailure = false;
    mac.guestEnds(name);
    const ended = held.length;
    await until(() => held.slice(ended).includes(0));
    stop.abort();
    await loop;
  });
});

describe("what the worker leaves when it stops is only a guest that runs and that nobody asked to stop", () => {
  // #296. A guest exists from inside `ready`; the loop counts its runner as running only just before `run`. A stop
  // of the worker in between is noticed twice, at once: by the loop's end, which says "Stopping: …" if it still
  // holds the launch when it gets there, and by the launch itself, which is told within its own `ready` and takes
  // the guest down. Which is first is not decided by anything — so only what is true in both orders is asserted
  // here, and the order that this test once took for granted is made by hand in the next one. (That the worker
  // does not end before such a removal, and that the place stays held until it, is in two-offerings.test.ts.)
  const MADE_READY_STOPPED = "Declined: could not be made ready: stopped before the guest answered";

  test("a guest that is still being made ready when the worker stops is not left: it is removed, and nothing is asked of GitHub for it", async () => {
    // Its agent never answers: the guest stays "being made ready".
    const w = await running();
    const { h, mac } = w;
    mac.bootExecs = 1_000_000;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    // The loop's own state: it asked for this runner's start, and its guest is up and not answering — inside `ready`.
    await until(async () => (await w.tick(), w.c.output().includes("Start requested: ") && mac.running().some((name) => name.startsWith("running-man-rnr_"))));
    const [runner] = w.runners();
    await w.finish();
    // Said by the launch itself, in either order: it was stopped while it was being made ready, and is given nothing.
    expect(w.c.output()).toContain(`${runner!.name}: ${MADE_READY_STOPPED}`);
    expect([...mac.vms.keys()]).toEqual([IMAGE]);
    expect(JSON.parse(readFileSync(ledgerPath(w.c.io.home), "utf8")).vms).toEqual([]);
    expect(h.github.jitCalls).toEqual([]);
    expect(mac.launched).toEqual([]);
  });

  test("the same stop, when the launch has taken its guest down before the loop gets to its end: nothing is left either, and the loop has nothing to say it is removing (#296)", async () => {
    // The loop is kept inside one request to the server — as a slow answer keeps it — from just before the stop
    // until the launch has finished by itself. No time is waited for: only these steps, in this order.
    let hold: PromiseWithResolvers<void> | null = null;
    let waiting = 0;
    const w = await running({ beforeSent: (path) => (hold !== null && path.endsWith("/poll") ? (waiting++, hold.promise) : undefined) });
    const { h, mac } = w;
    mac.bootExecs = 1_000_000;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), w.c.output().includes("Start requested: ") && mac.running().some((name) => name.startsWith("running-man-rnr_"))));
    const [runner] = w.runners();
    hold = Promise.withResolvers<void>();
    await until(() => waiting > 0);
    // The stop, exactly here: a guest exists, its runner is not yet counted as running, and the loop is elsewhere.
    const done = w.finish();
    await until(() => w.c.output().includes(`${runner!.name}: ${MADE_READY_STOPPED}`) && !mac.running().some((name) => name.startsWith("running-man-rnr_")));
    expect([...mac.vms.keys()]).toEqual([IMAGE]);
    // Only now does the loop get to its end: the launch is over, so there is nothing active to remove or to say.
    expect(w.c.output()).not.toContain("Stopping: removing the active runner containers first.");
    hold.resolve();
    await done;
    expect(w.c.output()).not.toContain("Stopping: removing the active runner containers first.");
    expect([...mac.vms.keys()]).toEqual([IMAGE]);
    expect(JSON.parse(readFileSync(ledgerPath(w.c.io.home), "utf8")).vms).toEqual([]);
    expect(h.github.jitCalls).toEqual([]);
    expect(mac.launched).toEqual([]);
  });

  test("a guest the operator asked to stop, whose removal has not succeeded yet, is not left running when the worker stops: it is taken down then", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    // Tart cannot stop it for now.
    mac.failures.set(`${TART} stop`, "Error: the VM could not be stopped");
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: false })).status).toBe(200);
    expect((await h.operator("POST", `/api/runners/${runner!.id}/stop`, { confirmBusy: true })).status).toBe(202);
    await until(async () => (await w.tick(), mac.argvs().includes(`${TART} stop ${name}`)));
    expect(mac.running()).toContain(name);
    // Tart works again, and the worker stops: what was asked to stop is not left for the next start to find.
    mac.failures.delete(`${TART} stop`);
    await w.finish();
    expect(mac.vms.has(name)).toBe(false);
    expect(w.c.output()).not.toContain(`${runner!.name}: Left running`);
    // Reported as ended and cleaned up, as a container asked to stop is.
    await until(() => w.events.some((event) => event.runnerId === runner!.id && event.body.type === "cleanup" && event.body.containerRemoved === true));
    // And never as one that could not be removed: it is gone.
    expect(w.events.filter((event) => event.runnerId === runner!.id && event.body.type === "cleanup").map((event) => event.body)).toEqual([{ type: "cleanup", containerRemoved: true }]);
  });

  test("the worker stops while a removal the server asked for is already taking that guest down: one removal at a time, and the guest that is gone is reported removed — never \"could not be removed\"", async () => {
    // The server asks twice for a runner whose kind was turned off and that the operator stopped: a retirement and
    // a stop, in either order. What is under way when the worker is told to stop, in the order that went wrong: the
    // second of them has stopped the guest and is about to delete it; the runner's own end (the worker's stop makes
    // its wait give way) then removes it too. Two removals at once each saw the other's work between their two
    // listings — stopped, then gone — and the later one reported a guest that was gone as "tart list did not
    // answer the same twice, so nothing was deleted".
    let exitSent = null as (() => void) | null;
    const w = await running({ beforeSent: (path, body) => (path.endsWith("/events") && body.type === "container_exited" ? new Promise<void>((resolve) => (exitSent = resolve)) : undefined) });
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    const play = mac.run.bind(mac);
    let stops = 0;
    let deleting = null as (() => void) | null;
    let deletes = 0;
    /** Listings asked for while the first removal is held at its delete, once the runner's end has been said. */
    let looks = null as number | null;
    mac.run = async (argv, options) => {
      const line = argv.join(" ");
      if (line === `${TART} stop ${name}` && ++stops === 1) {
        // The first of the two: Tart cannot stop the guest for now, and can from then on.
        mac.failures.set(`${TART} stop`, "Error: the VM could not be stopped");
        return play(argv, options).finally(() => mac.failures.delete(`${TART} stop`));
      }
      // The second stops it — and the worker is told to stop at that moment.
      if (line === `${TART} stop ${name}` && stops === 2) w.c.stop.abort();
      if (line === `${TART} delete ${name}` && ++deletes === 1) await new Promise<void>((resolve) => (deleting = resolve));
      // The second removal has looked once and looks again: the first one deletes between this look and its next.
      if (argv[1] === "list" && looks !== null && ++looks === 2) deleting?.();
      return play(argv, options);
    };
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: false })).status).toBe(200);
    expect((await h.operator("POST", `/api/runners/${runner!.id}/stop`, { confirmBusy: true })).status).toBe(202);
    // That removal is at its delete, and the runner's end is on its way to the server: nothing else looks.
    await until(async () => (await w.tick(), deleting !== null && exitSent !== null));
    expect(mac.vms.get(name)).toMatchObject({ running: false });
    looks = 0;
    exitSent!();
    // The runner's own removal is asked for now. It has all the time it could need to begin beside the first
    // one, were it to: the end is with the server, and then the files it reads first are read many times over.
    await until(() => listRunnerEvents(h.db, runner!.id).some((event) => event.type === "container_exited"));
    for (let i = 0; i < 50; i++) await readJson(ledgerPath(w.c.io.home));
    const beside = looks;
    looks = null;
    deleting!();
    await w.finish();
    expect(mac.vms.has(name)).toBe(false);
    expect(JSON.parse(readFileSync(ledgerPath(w.c.io.home), "utf8")).vms).toEqual([]);
    expect(deletes).toBe(1);
    expect(w.c.output()).not.toContain("Cleanup incomplete");
    expect(w.events.filter((event) => event.runnerId === runner!.id && event.body.type === "cleanup").map((event) => event.body)).toEqual([{ type: "cleanup", containerRemoved: true }]);
    // And the server has it so: the runner's place is free, with nothing left for anyone to ask about.
    expect(getRunner(h.db, runner!.id)).toMatchObject({ state: "finished", containerRemoved: true });
    // Because the second removal did not begin beside the first: nothing was asked of Tart while that one was under way.
    expect(beside).toBe(0);
  });
});

describe("the same for a guest the worker found again after a restart", () => {
  test("found again, then asked to stop while Tart cannot stop it: not left running when the worker stops next", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    const [runner] = w.runners();
    const name = guestName(runner!.id);
    mac.jobs.add(name);
    const finish = await w.restart();
    await until(() => w.events.some((event) => event.body.type === "adopted"));
    expect(mac.running()).toEqual([name]);
    mac.failures.set(`${TART} stop`, "Error: the VM could not be stopped");
    const stops = () => mac.argvs().filter((line) => line === `${TART} stop ${name}`).length;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: false })).status).toBe(200);
    expect((await h.operator("POST", `/api/runners/${runner!.id}/stop`, { confirmBusy: true })).status).toBe(202);
    await until(async () => (await w.tick(), stops() >= 1));
    expect(mac.running()).toEqual([name]);
    mac.failures.delete(`${TART} stop`);
    await finish();
    expect(mac.vms.has(name)).toBe(false);
    expect(w.c.output()).not.toContain(`${runner!.id}: Left running`);
  });
});

describe("each kind is silent by itself", () => {
  test("Tart does not answer: its offering stands, it is named unable, and a container is still started", async () => {
    const w = await running();
    const { h, mac } = w;
    // Tart is gone from where it was recorded: what this worker may hold as guests can no longer be listed.
    mac.tartVersion = null;
    const silent = await w.poll((sent) => sent.unable?.includes("tart-vm") === true);
    expect(silent.unable).toEqual(["tart-vm"]);
    expect(silent.offerings.map((o: any) => o.method)).toEqual(["docker-container", "tart-vm"]);
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1));
    expect(w.gate(MACOS_OFFERING)).toBe("method_unable");
    expect(w.gate(LINUX_ARM64)).toBeNull();
    // It answers again: nothing was withdrawn meanwhile, and nothing needs to be turned on again.
    mac.tartVersion = "2.43.0";
    await w.poll((sent) => sent.unable === undefined, w.polls.length);
    await until(async () => (await w.tick(), w.gate(MACOS_OFFERING) === null));
    await w.finish();
  });

  test("the container engine does not answer: it is named unable, and a macOS guest is still started", async () => {
    const w = await running();
    const { h, mac } = w;
    for (const command of ["docker info", "docker ps", "docker context", "docker network", "docker image", "docker run"]) mac.failures.set(command, "Cannot connect to the Docker daemon");
    await w.poll((sent) => sent.unable?.includes("docker-container") === true);
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await w.guestUp();
    expect(mac.running()).toHaveLength(1);
    expect(h.github.jitCalls.map((call) => call.labels)).toEqual([["self-hosted", "macOS", "ARM64", "tart-vm", "running-man-mac"]]);
    await w.finish();
  });
});

describe("a test guest is never started beside a guest that holds a runner (S1)", () => {
  test("the test falls due while two guests hold runners: nothing new is started, the one without a job is taken back the server's way, the one with a job finishes, then the test is made and the kind opens again", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 2 })).status).toBe(200);
    await w.guestUp(2);
    await until(async () => (await w.macos()).capacity!.actual.idle === 2);
    // One of them is given a job.
    const jobId = h.github.queueJob(["self-hosted", "macOS", "ARM64"]);
    const [matched] = h.github.matchJobs();
    const busy = w.runners().find((runner) => runner.name === matched!.runnerName)!;
    const idle = w.runners().find((runner) => runner.id !== busy.id)!;
    mac.jobs.add(guestName(busy.id));
    await w.tick();
    expect(getRunner(h.db, busy.id)!.state).toBe("busy");
    const probes = () => mac.argvs().filter((line) => line.includes(" clone ") && line.includes("running-man-probe-")).length;
    const unblocked = () => mac.tartCalls.filter((call) => call.argv[1] === "run" && !call.argv.includes("--net-softnet-block=@host")).length;
    const [tested, controls, launched] = [probes(), unblocked(), mac.launched.length];
    expect(tested).toBe(1);

    // 46 minutes on. A test is due; two guests are in its way.
    const from = w.polls.length;
    mac.elapse(46 * 60_000);
    h.clock.advance(46 * 60_000);
    const closed = await w.poll((sent) => sent.offerings?.some((o: any) => o.method === "tart-vm" && o.evidence.hold === "test_pending"), from);
    // What the Mac's owner allows is not changed by it.
    expect(closed.offerings.find((o: any) => o.method === "tart-vm")).toMatchObject({ max: 2, evidence: { hold: "test_pending", hold_detail: "guests_present" } });
    // Said plainly on the dashboard: waiting for a test, not a fault.
    await until(async () => (await w.tick(), (await w.macos()).guest?.hold?.code === "test_pending"));
    expect((await w.macos()).guest!.hold).toMatchObject({ sentence: expect.stringContaining("Nothing is wrong"), fix: expect.stringContaining("Nothing to do"), detail: MACOS_NOTES.guests_present });
    // The guest without a job is taken back the way the server always does it; the one with a job is left to it.
    await until(async () => (await w.tick(), !mac.vms.has(guestName(idle.id))));
    for (let i = 0; i < 5; i++) await w.tick();
    expect(mac.running()).toEqual([guestName(busy.id)]);
    expect(getRunner(h.db, busy.id)!.state).toBe("busy");
    // Nothing new was started meanwhile, and no test guest: none is ever up beside the guest with the job.
    expect([probes(), unblocked(), mac.launched.length]).toEqual([tested, controls, launched]);
    expect(w.events.filter((event) => event.body.type === "declined")).toEqual([]);

    // The job ends, its guest shuts itself down and is cleaned up.
    h.github.finishJob(jobId, "success");
    mac.guestEnds(guestName(busy.id));
    await until(() => w.events.some((event) => event.runnerId === busy.id && event.body.type === "cleanup"));
    // Now the test can be made: at the worker's next check, with nobody typing anything. Then the kind is open again.
    h.clock.advance(6 * 60_000);
    mac.elapse(6 * 60_000);
    await until(async () => (await w.tick(), probes() === tested + 1));
    await until(async () => (await w.tick(), w.gate(MACOS_OFFERING) === null && (await w.macos()).guest?.hold === null));
    // What the operator asked for was never lowered for it: guests are started again, up to two.
    expect((await w.macos()).capacity).toMatchObject({ enabled: true, target: 2, localMax: 2 });
    expect((await w.macos()).capacity!.recentChanges.map((change: any) => change.type)).not.toContain("limit_lowered_target");
    await w.guestUp(launched + 2);
    expect(mac.running().filter((name) => name.startsWith("running-man-rnr_"))).toHaveLength(2);
    await w.finish();
  });
});

describe("a guest whose agent is frozen does not stop the worker (S3)", () => {
  test("`tart exec` never returns for one guest: the worker keeps polling, a container runner of the same Mac is still started and retired, the guest is never called idle, and it is still taken down when asked", async () => {
    const w = await running();
    const { h, mac } = w;
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1));
    await w.guestUp();
    for (const runner of listSlotRunners(h.db, w.hostId())) if (runner.state === "starting") h.github.goOnline(runner.name);
    await w.tick();
    const [guest] = w.runners();
    const name = guestName(guest!.id);
    // A job with root in the guest froze its agent: every `tart exec` into it hangs from now on, and ignores being told to stop.
    mac.jobs.add(name);
    mac.boundMs = 150;
    mac.hangs.add(`exec ${name}`);

    // The server takes the guest's registration back and asks the Mac to retire it.
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: false })).status).toBe(200);
    await until(async () => (await w.tick(), w.events.some((event) => event.runnerId === guest!.id && event.body.type === "retire_declined")));
    // Not known is not idle: the guest was not taken down under a job that may be running in it.
    expect(w.events.find((event) => event.runnerId === guest!.id && event.body.type === "retire_declined")!.body).toEqual({ type: "retire_declined", reason: "cannot_tell" });
    expect(mac.running()).toContain(name);
    expect(w.c.output()).toContain("`tart job` did not answer within");

    // The loop goes on: it polls …
    const polled = w.polls.length;
    await until(() => w.polls.length >= polled + 3);
    // … the container runner of the same Mac is retired when asked …
    const [container] = w.runners(LINUX_ARM64);
    expect((await setCapacity(h, LINUX_ARM64, { enabled: false })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 0));
    await until(async () => (await w.tick(), w.events.some((event) => event.runnerId === container!.id && event.body.type === "cleanup")));
    // … and another one is started and served.
    expect((await setCapacity(h, LINUX_ARM64, { enabled: true, target: 1 })).status).toBe(200);
    await until(async () => (await w.tick(), mac.containers.size === 1));
    await until(async () => (await w.tick(), w.runners(LINUX_ARM64).some((runner) => runner.id !== container!.id && w.events.some((event) => event.runnerId === runner.id && event.body.type === "container_started"))));
    // The frozen guest was asked once, not once for every look at it.
    expect(mac.tartCalls.filter((call) => call.argv[1] === "exec" && call.argv[2] === name && call.argv.includes(JOB)).length).toBe(1);
    expect(mac.running()).toContain(name);

    // Taking it down needs no word from its agent: Tart stops it, two listings confirm it, and it is deleted.
    // (The server took "cannot tell" for "a job may be running", so the operator confirms.)
    expect((await h.operator("POST", `/api/runners/${guest!.id}/stop`, { confirmBusy: true })).status).toBe(202);
    await until(async () => (await w.tick(), !mac.vms.has(name)));
    expect(mac.argvs().filter((line) => line === `${TART} stop ${name}` || line === `${TART} delete ${name}`)).toEqual([`${TART} stop ${name}`, `${TART} delete ${name}`]);
    expect(mac.containers.size).toBe(1);
    await w.finish();
  });
});

describe("the kind's ceiling is not the file's to raise", () => {
  test("a limits file that says more than a Mac may ever run is read as the ceiling: by the worker, and again by the server", async () => {
    const w = await running({ settle: false });
    await w.finish();
    // Written by hand, past what `limit --offering` accepts.
    const path = limitPath(w.c.io.home);
    await writePrivate(w.c.io.home, path, { ...(await readJson<Record<string, unknown>>(path)), offerings: { [MACOS_OFFERING]: 7 } });
    const from = w.polls.length;
    const again = new AbortController();
    const done = main(["run"], { ...w.c.io, signal: again.signal });
    const said = await w.poll((sent) => sent.offerings?.some((o: any) => o.method === "tart-vm"), from);
    expect(said.offerings.find((o: any) => o.method === "tart-vm").max).toBe(2);
    // The server keeps the same number for itself: a report that says more is read as the ceiling.
    await until(async () => (await w.macos())?.offeringMax === 2);
    expect((await setCapacity(w.h, MACOS_OFFERING, { enabled: true, target: 3 })).status).toBe(409);
    again.abort();
    await done;
  });
});

describe("held, and said why, on the Mac and on the dashboard", () => {
  test("not acknowledged: the offering is reported held, nothing is started for it, and the dashboard says the command", async () => {
    const w = await running({ acknowledge: false, settle: false });
    await w.poll((sent) => sent.offerings?.length === 2);
    await until(async () => (await w.tick(), (await w.macos())?.guest?.hold?.code === "licence_not_acknowledged"));
    const shown = await w.macos();
    expect(shown.guest!.hold).toEqual({ code: "licence_not_acknowledged", sentence: expect.stringContaining("own development and testing"), fix: expect.stringContaining("`running-man-worker macos enable --acknowledge-own-use`"), detail: null });
    expect(w.gate(MACOS_OFFERING)).toBe("offering_held");
    // The Linux kind of the same Mac is not held by it.
    await until(() => w.gate(LINUX_ARM64) === null);
    expect((await setCapacity(w.h, MACOS_OFFERING, { enabled: true, target: 1 })).status).toBe(200);
    for (let i = 0; i < 5; i++) await w.tick();
    expect(w.runners()).toEqual([]);
    // The running worker ran no program of the owner's at all: the only two calls are those `macos enable` made itself.
    expect(w.mac.argvs()).toEqual([`${TART} --version`, `${TART} list --format json`]);
    expect((await w.macos()).capacity!.hold).toMatchObject({ code: "licence_not_acknowledged", action: expect.stringContaining("--acknowledge-own-use") });
    await w.finish();
  });

  test("allowed 0: reported with a maximum of 0, held, and no test guest is ever made", async () => {
    const w = await running({ own: 0, settle: false });
    await until(async () => (await w.tick(), (await w.macos())?.guest?.hold?.code === "limit_zero"));
    expect((await w.poll((sent) => sent.offerings?.[1]?.evidence?.hold === "limit_zero")).offerings[1]).toMatchObject({ max: 0, evidence: { hold: "limit_zero" } });
    expect((await w.macos()).guest!.hold!.fix).toContain("running-man-worker limit --offering macos/arm64/tart-vm 1");
    await until(() => w.checks.some((check) => check.offering === MACOS_OFFERING));
    expect(w.mac.argvs().some((line) => line.includes(" clone "))).toBe(false);
    // The host's own "last check" stays that of its containers: a held kind is said with the kind, not as "the host's check failed".
    await until(() => w.gate(LINUX_ARM64) === null);
    await until(async () => (await w.tick(), w.gate(MACOS_OFFERING) === "offering_held"));
    const host = await w.view();
    expect(host.lastCheck).toMatchObject({ pass: true, reasons: [] });
    await w.finish();
  });

  test("a host anywhere that carries a label kept for a kind of runner holds macOS guests on every Mac, in words that suit a Mac; taking it out frees them", async () => {
    const w = await running();
    const { h } = w;
    const mine = w.hostId();
    for (const [index, label] of ["macOS", "TART-VM", "arm64"].entries()) {
      // A host paired before these labels were reserved could carry one: written as an older release would have stored it.
      const other = await pairHost(h, { standIn: standInOf("linux-arm64", index + 1), name: `older-${label.toLowerCase()}`, deploymentLabel: `older-${label.toLowerCase()}` });
      h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify(["gpu", label]), other.hostId]);
      expect([label, launchGate(h.core, getHost(h.db, mine)!, MACOS_OFFERING)]).toEqual([label, "offering_held"]);
      const hold = (await w.macos()).guest!.hold!;
      expect(hold).toMatchObject({ code: "label_collision", detail: `older-${label.toLowerCase()} carries ${label}` });
      expect(hold.sentence).toContain("a job asking for a macOS guest by it could be given a Linux container");
      expect(`${hold.sentence} ${hold.fix}`).not.toMatch(/engine|sandbox/i);
      // The Linux kind of the same Mac is not held by it.
      expect(launchGate(h.core, getHost(h.db, mine)!, LINUX_ARM64)).toBeNull();
      expect((await h.operator("PUT", `/api/hosts/${other.hostId}`, { extraLabels: ["gpu"] })).status).toBe(200);
      expect(launchGate(h.core, getHost(h.db, mine)!, MACOS_OFFERING)).toBeNull();
    }
    // A label that only ends as an engine runner's host label does says nothing of a macOS guest, which carries no such label.
    const other = await pairHost(h, { standIn: standInOf("linux-arm64", 5), name: "older-suffix", deploymentLabel: "older-suffix" });
    h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify(["build-sandbox"]), other.hostId]);
    expect(launchGate(h.core, getHost(h.db, mine)!, MACOS_OFFERING)).toBeNull();
    await w.finish();
  });

  test("a label that comes to collide between the start and the claim: the claim is refused, nothing is registered, and the guest is removed", async () => {
    let collided = false;
    const w = await running({
      beforeClaim: (h) => {
        if (collided) return;
        collided = true;
        const other = listActiveHosts(h.db).find((host) => host.name === "older")!;
        h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify(["tart-vm"]), other.id]);
      },
    });
    const { h, mac } = w;
    await pairHost(h, { standIn: standInOf("linux-arm64", 1), name: "older", deploymentLabel: "older-host" });
    expect((await setCapacity(h, MACOS_OFFERING, { enabled: true, target: 1 }, w.hostId())).status).toBe(200);
    await until(async () => (await w.tick(), collided));
    await until(async () => (await w.tick(), (await w.macos()).guest?.hold?.code === "label_collision"));
    // The guest that was ready for it is taken down again; no registration was ever asked of GitHub, and no launcher ran.
    await until(async () => (await w.tick(), mac.running().length === 0 && [...mac.vms.keys()].length === 1));
    expect(h.github.jitCalls).toEqual([]);
    expect(mac.launched).toEqual([]);
    await w.finish();
  });

  test("the block is not proved (the control does not arrive): held as not measured, and the server asks again by itself", async () => {
    const w = await running({ prepare: (mac) => (mac.controlArrives = false), settle: false });
    await until(() => w.checks.some((check) => check.offering === MACOS_OFFERING));
    await until(async () => (await w.tick(), (await w.macos())?.guest?.hold?.code === "host_block_not_measured"));
    expect((await w.macos()).guest!.hold).toMatchObject({ sentence: expect.stringContaining("Not measured is not the same as safe"), fix: expect.stringContaining("running-man-worker macos status --probe") });
    expect(soleHost(w.h.db)!.checkRequestedAt).not.toBeNull();
    // What changed on the Mac is found by the next check, with nobody typing anything.
    w.mac.controlArrives = true;
    w.h.clock.advance(6 * 60_000);
    await until(async () => (await w.tick(), w.gate(MACOS_OFFERING) === null));
    expect((await w.macos()).guest!.hold).toBeNull();
    await w.finish();
  });
});
