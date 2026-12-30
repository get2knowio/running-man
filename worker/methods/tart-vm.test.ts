/**
 * The `tart-vm` launch method against a scripted stand-in for `tart` (worker/testing-tart.ts). Every `tart`
 * call goes through the injected command runner; nothing here is a virtual machine, and no test waits.
 * What a real Mac does is the by-hand checklist's (specs/005-macos-jobs/evidence/acceptance-tart-mac.md).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { GUEST_CEILING, MACOS_HOLDS, MACOS_OFFERING, macosHold, memoryRule, engineShare, READY_BOUND_MS } from "../../shared/macos";
import { parseOffering } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import type { Measurement, Placement, Reservations } from "../method";
import { CONTROL_LINE, FakeTartMac, IMAGE, RUN_LINE, SOFTNET_DIR, TART, fakeConfig, tartContext, turn } from "../testing-tart";
import { guestLogPath, guestName, ledgerPath, createLedger } from "./tart-config";
import { LAUNCHER, MEASURE, PROBE } from "./tart-scripts";
import { CONTROL_FLAGS, createTartMethod, parseVms, probePath, RUN_FLAGS, startFailure } from "./tart-vm";

const GIB = 1024 ** 3;
const SECRET = "eyJqaXQiOiJvbmUtam9iLWNvbmZpZ3VyYXRpb24tbm90LWEtcmVhbC1vbmUifQ";
const RUNNER = { id: "rnr_macosguest0001", name: "rm-mini-macosguest0001" };
const OTHER = { id: "rnr_macosguest0002", name: "rm-mini-macosguest0002" };
const HOST: Facts["host"] = { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "0", processArch: "arm64", os: "darwin" } as Facts["host"];
const ENGINE = { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null };

function reservations(): Reservations & { all: Placement[] } {
  const all: Placement[] = [];
  return { all, held: () => all, hold: (placement) => void all.push(placement) };
}

async function setup(prepare: (mac: FakeTartMac) => void = () => {}, config: Parameters<typeof fakeConfig>[2] = {}) {
  const mac = new FakeTartMac();
  const t = tartContext(mac);
  await fakeConfig(mac, t.home, config);
  prepare(mac);
  const method = createTartMethod(t.context, t.options);
  const host = await t.context.platform.measureHost(mac, "arm64", []);
  const offered = async () => (await method.offerings({ host, engine: ENGINE }))!;
  const hold = async () => macosHold((await offered())[0]!.evidence);
  const check = () => method.measure({ offering: MACOS_OFFERING, imageRef: "ghcr.io/actions/actions-runner:latest", purpose: "check" });
  const launchMeasure = () => method.measure({ offering: MACOS_OFFERING, imageRef: "ghcr.io/actions/actions-runner:latest", purpose: "launch" });
  /** Everything the worker said or wrote anywhere a secret could be left. */
  const everywhere = () => [mac.calls.map((call) => call.argv.join(" ")).join("\n"), t.logs.join("\n"), existsSync(ledgerPath(t.home)) ? readFileSync(ledgerPath(t.home), "utf8") : "", existsSync(probePath(t.home)) ? readFileSync(probePath(t.home), "utf8") : ""].join("\n");
  return { mac, ...t, method, host, offered, hold, check, launchMeasure, everywhere, argvs: () => mac.argvs() };
}

/** A launch as the loop makes one: place, measure, ready; then (after the claim, which is the caller's) run. */
async function makeReady(s: Awaited<ReturnType<typeof setup>>, runner = RUNNER, held = reservations()) {
  const placed = await s.method.place(held);
  if ("refused" in placed) return { refused: placed.refused, held };
  const measurement = await s.launchMeasure();
  const why = await s.method.ready!({ runner, hostId: "host_test", measurement, placement: placed.placement, stopped: s.stop.signal, deadline: s.state.now + 10 * 60_000 });
  return { why, measurement, placement: placed.placement, held };
}

describe("what the Mac offers", () => {
  test("an Apple Silicon Mac whose owner turned macOS guests on offers macos/arm64/tart-vm, with what it measured; nothing is concluded from a name", async () => {
    const s = await setup();
    const [offering] = await s.offered();
    expect(offering).toMatchObject({ os: "macos", arch: "arm64", method: "tart-vm", max: 2 });
    expect(offering!.evidence).toMatchObject({ tart: "2.43.0", softnet: "found", image: IMAGE, image_memory_mb: "8192", guests_running: "0", disk_free_gb: "200" });
    expect(Object.keys(offering!.evidence).length).toBeLessThanOrEqual(20);
    expect(s.method.runs(parseOffering(MACOS_OFFERING)!)).toBe(true);
    expect(s.method.runs(parseOffering("linux/arm64/docker-container")!)).toBe(false);
  });

  test("a machine not measured to be Apple Silicon offers nothing, and so does a Mac where the kind was never turned on — without one tart call", async () => {
    const s = await setup();
    expect(await s.method.offerings({ host: { ...s.host, hwOptionalArm64: "0", unameM: "x86_64" }, engine: ENGINE })).toEqual([]);
    const mac = new FakeTartMac();
    const bare = tartContext(mac);
    const method = createTartMethod(bare.context, bare.options);
    expect(await method.offerings({ host: s.host, engine: ENGINE })).toEqual([]);
    expect(await method.list()).toEqual([]);
    expect(mac.tartCalls).toEqual([]);
  });

  test("Tart answering and not listing is not an answer: the last one stands (null), nothing is withdrawn", async () => {
    const s = await setup((mac) => (mac.listFailure = true));
    expect(await s.method.offerings({ host: s.host, engine: ENGINE })).toBeNull();
  });

  test("the own maximum is 0 until the owner sets one, and never more than two whatever is stored", async () => {
    const s = await setup();
    s.state.max = 8;
    expect((await s.offered())[0]!.max).toBe(GUEST_CEILING);
    s.state.max = 0;
    expect((await s.offered())[0]!.max).toBe(0);
    expect(await s.hold()).toMatchObject({ code: "limit_zero" });
  });
});

describe("every reason the offering is held, each from a measurement", () => {
  test("the licence acknowledgement was not given: held before any program is run", async () => {
    const s = await setup(() => {}, { acknowledgedOwnUse: false });
    expect(await s.hold()).toEqual({ code: "licence_not_acknowledged", detail: null });
    expect(s.mac.tartCalls).toEqual([]);
    // And a check makes no test guest.
    const checked = await s.check();
    expect(checked.verdict.pass).toBe(false);
    expect(checked.verdict.reasons[0]).toMatchObject({ code: "offering_held", check: "offering" });
    expect(s.mac.tartCalls).toEqual([]);
    expect(s.logs.join("\n")).toContain("running-man-worker macos enable --acknowledge-own-use");
  });

  test("tart is not at the recorded path", async () => {
    const s = await setup((mac) => (mac.tartVersion = null));
    expect(await s.hold()).toMatchObject({ code: "tart_missing" });
    // Only the recorded absolute path was tried: nothing was searched for.
    expect(s.mac.tartCalls.map((call) => call.argv[0])).toEqual([TART]);
  });

  test("softnet is not in the recorded directory", async () => {
    const s = await setup((mac) => (mac.softnetPresent = false));
    expect(await s.hold()).toMatchObject({ code: "softnet_missing" });
  });

  test("the image is gone", async () => {
    const s = await setup((mac) => mac.vms.delete(IMAGE));
    expect(await s.hold()).toMatchObject({ code: "image_missing" });
  });

  test("the image is not the one that was pinned", async () => {
    const s = await setup((mac) => (mac.imageSeed = "image-after-someone-started-it"));
    const hold = await s.hold();
    expect(hold).toMatchObject({ code: "image_changed" });
    expect(hold!.detail).toMatch(/^pinned sha256:[0-9a-f]{12}, found sha256:[0-9a-f]{12}$/);
    // And nothing is started from it: the check makes no test guest.
    await s.check();
    expect(s.argvs().some((line) => line.includes(" clone "))).toBe(false);
  });

  test("the disk has not the room for a guest", async () => {
    const s = await setup((mac) => (mac.freeBytes = 12 * GIB));
    s.state.max = 1;
    expect(await s.hold()).toEqual({ code: "disk_low", detail: "12 GB free, 20 GB needed for 1 guest(s)" });
  });

  test("the Mac has not the memory for even one guest", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 24 * GIB));
    // 16 (engine) + 0 + 8 + 4 = 28 of 24.
    expect(await s.hold()).toEqual({ code: "memory_insufficient", detail: "16 + 0 + 8 + 4 = 28 of 24 GB" });
    // No test guest is made on a Mac that has no room for one.
    await s.check();
    expect(s.argvs().some((line) => line.includes(" clone "))).toBe(false);
  });

  test("before any probe the block is not measured, and that holds", async () => {
    const s = await setup();
    expect(await s.hold()).toMatchObject({ code: "host_block_not_measured" });
  });

  test("the control did not arrive: the finding reads not measured, never not reached, and the offering is held", async () => {
    const s = await setup((mac) => (mac.controlArrives = false));
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.how": "by_data", "sep.control": "not_reached", "sep.host": "not_measured" });
    expect(checked.verdict.pass).toBe(false);
    expect(await s.hold()).toMatchObject({ code: "host_block_not_measured" });
    expect((await s.hold())!.detail).toContain("proves nothing");
  });

  test("the word arrived although the Mac was blocked: said outright, and no control is run", async () => {
    const s = await setup((mac) => (mac.blockedWordArrives = true));
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.host": "reached" });
    expect(await s.hold()).toMatchObject({ code: "host_reachable_from_guest" });
    expect(s.argvs().some((line) => line.startsWith(`${TART} run `) && !line.includes("--net-softnet-block=@host"))).toBe(false);
  });

  test("github.com does not resolve from the guest (the image has no DNS server of its own)", async () => {
    const s = await setup((mac) => ((mac.dns = "failed"), (mac.github = "not_reached")));
    await s.check();
    expect(await s.hold()).toMatchObject({ code: "guest_dns_unavailable" });
  });

  test("github.com resolves and does not answer", async () => {
    const s = await setup((mac) => (mac.github = "not_reached"));
    await s.check();
    expect(await s.hold()).toMatchObject({ code: "github_unreachable" });
  });

  test("the test guest did not come up: nothing was sent, so nothing was proved", async () => {
    const s = await setup((mac) => (mac.neverAnswers = true));
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_measured" });
    expect(await s.hold()).toMatchObject({ code: "host_block_not_measured" });
    // The test guest is gone all the same.
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test.each([
    ["guest_not_macos", { product: "Ubuntu" }],
    ["guest_not_macos", { uname_s: "Linux" }],
    ["guest_not_arm64", { uname_m: "x86_64" }],
    ["guest_translated", { translated: "1" }],
    ["guest_not_vm", { vmm: "0" }],
    ["guest_host_share", { shares: "1" }],
    ["runner_binary_missing", { runner_magic: "" }],
    ["runner_binary_not_arm64", { runner_magic: "cffaedfe07000001" }],
  ])("a guest measured as %s is refused at the check, whatever it is called", async (code, change) => {
    const s = await setup((mac) => Object.assign(mac.guest, change));
    const checked = await s.check();
    expect(checked.verdict.pass).toBe(false);
    expect(checked.verdict.reasons[0]!.observed).toStartWith(`hold=${code}`);
  });

  test("a guest whose hardware identity is the Mac's own is not a guest", async () => {
    const s = await setup();
    s.mac.guest.hw = (await s.context.platform.describeHost(s.mac)).hardwareIdHash;
    expect((await s.check()).verdict.reasons[0]!.observed).toStartWith("hold=guest_is_host");
  });

  test("every hold has a sentence and a command, and none tells anyone to weaken the Mac", () => {
    for (const [code, text] of Object.entries(MACOS_HOLDS)) {
      expect(text.sentence.length, code).toBeGreaterThan(20);
      expect(text.fix.length, code).toBeGreaterThan(20);
      expect(`${text.sentence} ${text.fix}`, code).not.toMatch(/sudo|csrutil|spctl|disable (the )?firewall|turn(ing)? off (the )?firewall|pmset|caffeinate/i);
    }
  });
});

describe("the probe by data", () => {
  test("with the Mac blocked the word does not arrive, the control without the block does: proved, and the offering is free", async () => {
    const s = await setup();
    const checked = await s.check();
    expect(checked.verdict.pass).toBe(true);
    expect(checked.facts.measured).toMatchObject({ "sep.how": "by_data", "sep.control": "reached", "sep.host": "not_reached", dns: "resolved", github: "reached", "guest.product": "macOS", "guest.uname_m": "arm64", "guest.vmm": "1" });
    expect(checked.facts.image).toMatchObject({ ref: "ghcr.io/actions/actions-runner:latest", present: true });
    expect(checked.facts.image.id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await s.hold()).toBeNull();
    // The test guest: cloned, started blocked, asked, stopped, started once more without the block, removed.
    const probe = s.argvs().find((line) => line.includes(" clone "))!.split(" ").at(-1)!;
    expect(probe).toMatch(/^running-man-probe-[a-z0-9]+$/);
    const lines = s.argvs().filter((line) => line.includes(probe) && !line.includes(" exec "));
    expect(lines).toEqual([`${TART} clone ${IMAGE} ${probe}`, RUN_LINE(probe), `${TART} stop ${probe}`, CONTROL_LINE(probe), `${TART} stop ${probe}`, `${TART} delete ${probe}`]);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(s.mac.listeners).toBe(0);
    expect(JSON.parse(readFileSync(ledgerPath(s.home), "utf8"))).toEqual({ vms: [] });
  });

  test("the word is the standard input of the command; only a port and addresses of a checked shape are on its command line", async () => {
    const s = await setup();
    await s.check();
    const probes = s.mac.tartCalls.filter((call) => call.argv.includes(PROBE));
    expect(probes).toHaveLength(2);
    for (const call of probes) {
      expect(call.stdin).toMatch(/^[0-9a-f]{32}\n$/);
      expect(call.argv.join(" ")).not.toContain(call.stdin!.trim());
      expect(call.argv.slice(0, 6)).toEqual([TART, "exec", "-i", call.argv[3]!, "/bin/bash", "-c"]);
      expect(call.argv[7]).toBe("probe");
      expect(call.argv[8]).toBe("49152");
      for (const value of call.argv.slice(9)) expect(value).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/);
    }
    // The blocked run is told the Mac's own addresses; the control only needs the gateway.
    expect(probes[0]!.argv.slice(9)).toEqual(["192.168.1.20"]);
    expect(probes[1]!.argv.slice(9)).toEqual([]);
  });

  test("only a probe guest is ever started without the block", async () => {
    const s = await setup();
    await s.check();
    expect((await makeReady(s)).why).toBeNull();
    const unblocked = s.mac.tartCalls.filter((call) => call.argv[1] === "run" && !call.argv.includes("--net-softnet-block=@host"));
    expect(unblocked).toHaveLength(1);
    expect(unblocked[0]!.argv[2]).toStartWith("running-man-probe-");
    expect(unblocked[0]!.argv.slice(3)).toEqual([...CONTROL_FLAGS]);
  });

  test("what the probe found survives a restart of the worker, and counts for the image it was made with only", async () => {
    const s = await setup();
    await s.check();
    // Another process, the same Mac.
    const again = createTartMethod(s.context, s.options);
    expect(macosHold((await again.offerings({ host: s.host, engine: ENGINE }))![0]!.evidence)).toBeNull();
    // The owner re-pins a changed image: what was proved of the old one says nothing of it.
    s.mac.imageSeed = "another-image";
    await fakeConfig(s.mac, s.home);
    expect(macosHold((await again.offerings({ host: s.host, engine: ENGINE }))![0]!.evidence)).toMatchObject({ code: "host_block_not_measured" });
    expect(await again.imageId!("")).toMatch(/^sha256:/);
  });

  test("with two guests running no test guest can be made: what the last probe found stands, and that is said", async () => {
    const s = await setup();
    await s.check();
    s.mac.placeVm("someone-elses-vm-1");
    s.mac.placeVm("someone-elses-vm-2");
    const before = s.argvs().length;
    const checked = await s.check();
    expect(s.argvs().slice(before).some((line) => line.includes(" clone "))).toBe(false);
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached", guests_running: "2" });
    expect(s.logs.join("\n")).toContain("what the last test found stands");
  });

  test("a launch measurement makes no test guest", async () => {
    const s = await setup();
    await s.launchMeasure();
    expect(s.argvs().some((line) => line.includes(" clone ") || line.includes(" run "))).toBe(false);
  });
});

describe("where one more guest may go", () => {
  test("a third guest is declined by the ceiling before Tart is asked anything", async () => {
    const s = await setup();
    const held = reservations();
    held.hold({});
    held.hold({});
    const before = s.mac.calls.length;
    expect(await s.method.place(held)).toEqual({ refused: "the Mac is running as many virtual machines as it can (2)" });
    expect(s.mac.calls.length).toBe(before);
  });

  test("a virtual machine of any owner counts against the Mac's two", async () => {
    const s = await setup();
    s.mac.placeVm("someone-elses-vm-1");
    s.mac.placeVm("someone-elses-vm-2", true, 4096);
    expect(await s.method.place(reservations())).toEqual({ refused: "the Mac is running as many virtual machines as it can (2)" });
  });

  test("the owner's own maximum is kept: at 1, a second guest is declined while the first is there", async () => {
    const s = await setup();
    s.state.max = 1;
    s.mac.physicalBytes = 64 * GIB;
    await s.check();
    const first = await makeReady(s);
    expect(first.why).toBeNull();
    expect(await s.method.place(first.held)).toMatchObject({ refused: expect.stringContaining("at most 1 macOS guest(s) at once") });
    s.state.max = 0;
    expect(await s.method.place(reservations())).toMatchObject({ refused: expect.stringContaining("limit --offering macos/arm64/tart-vm 1") });
  });

  test("the memory rule, with the numbers of the Mac it was reported from: 36 GB, the engine at 23.6 GiB, 8 GB guests", async () => {
    const s = await setup((mac) => ((mac.physicalBytes = 36 * GIB), (mac.engine = { ...mac.engine, MemTotal: Math.round(23.6 * GIB) })));
    await s.check();
    // 23.6 + 0 + 8 + 4 = 35.6 of 36: the first guest is allowed.
    const first = await makeReady(s);
    expect(first.why).toBeNull();
    // 23.6 + 8 + 8 + 4 = 43.6 of 36: the second is declined, with the sum.
    const second = await s.method.place(first.held);
    expect(second).toEqual({ refused: "the Mac has not the memory for another guest: 43.6 GB needed of 36 (container engine 23.6, running guests 8, this guest 8, reserve 4)" });
    // No clone was made for it.
    expect(s.argvs().filter((line) => line.includes(` clone ${IMAGE} running-man-rnr_`))).toHaveLength(1);
    // With the engine's machine at 16 GiB the same second guest fits: 16 + 8 + 8 + 4 = 36 of 36.
    s.mac.engine = { ...s.mac.engine, MemTotal: 16 * GIB };
    expect(await s.method.place(first.held)).toHaveProperty("placement");
  });

  test("the rule itself: configured sizes only, the reserve always, and bounded Linux runners make room", () => {
    expect(memoryRule({ physicalBytes: 36 * GIB, engineBytes: 16 * GIB, guestsBytes: [8 * GIB], thisBytes: 8 * GIB })).toMatchObject({ ok: true, sum: "16 + 8 + 8 + 4 = 36 of 36 GB" });
    expect(memoryRule({ physicalBytes: 36 * GIB, engineBytes: 16 * GIB + 1, guestsBytes: [8 * GIB], thisBytes: 8 * GIB }).ok).toBe(false);
    expect(engineShare(24 * GIB, null, 2)).toBe(24 * GIB);
    expect(engineShare(24 * GIB, 4 * GIB, 2)).toBe(8 * GIB);
    expect(engineShare(8 * GIB, 6 * GIB, 2)).toBe(8 * GIB);
    expect(engineShare(null, null, 2)).toBe(0);
  });

  test("a place held by a launch whose guest already runs is that guest, counted once", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const first = await makeReady(s);
    expect(first.why).toBeNull();
    // One guest runs and one place is held for it: there is room for exactly one more.
    expect(await s.method.place(first.held)).toHaveProperty("placement");
    expect(await s.method.place(first.held)).toEqual({ refused: "the Mac is running as many virtual machines as it can (2)" });
  });

  test("too little free disk declines the guest", async () => {
    const s = await setup((mac) => (mac.freeBytes = 5 * GIB));
    expect(await s.method.place(reservations())).toMatchObject({ refused: expect.stringContaining("5 GB free, 20 GB needed") });
  });
});

describe("a guest is made ready before anything is claimed", () => {
  test("clone, start in a session of its own on the blocked network, wait until it answers, measure it inside — in that order", async () => {
    const s = await setup();
    await s.check();
    const before = s.mac.tartCalls.length;
    const made = await makeReady(s);
    expect(made.why).toBeNull();
    const name = guestName(RUNNER.id);
    const calls = s.mac.tartCalls.slice(before);
    const lines = calls.map((call) => call.argv.join(" ")).filter((line) => line.includes(name));
    expect(lines[0]).toBe(`${TART} clone ${IMAGE} ${name}`);
    expect(lines[1]).toBe(RUN_LINE(name));
    expect(lines[1]).toBe(`${TART} run ${name} --no-graphics --no-audio --no-clipboard --net-softnet --net-softnet-block=@host`);
    // The guest was asked until it answered, and nothing else was done with it meanwhile.
    expect(lines.slice(2).every((line) => line.startsWith(`${TART} exec ${name} /bin/bash -c `))).toBe(true);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    // Started detached, in a session of its own, its output to a file of the worker's; softnet's directory on its path.
    const run = calls.find((call) => call.argv[1] === "run")!;
    expect(run.detached).toEqual({ log: guestLogPath(s.home, name), how: "runtime" });
    expect(run.env!.PATH!.split(":")[0]).toBe(SOFTNET_DIR);
    expect(run.stdin).toBeUndefined();
    // What the claim is judged by is what THIS guest was measured to be.
    expect(made.measurement!.facts.measured).toMatchObject({ "guest.name": name, "guest.product": "macOS", "guest.uname_s": "Darwin", "guest.uname_m": "arm64", "guest.translated": "0", "guest.vmm": "1", "guest.shares": "0" });
    expect(made.measurement!.verdict.pass).toBe(true);
    // Recorded before it was made.
    expect(JSON.parse(readFileSync(ledgerPath(s.home), "utf8")).vms).toMatchObject([{ vmName: name, runnerId: RUNNER.id, hostId: "host_test" }]);
    // Not yet a runner's: it is not listed until its runner was started in it.
    expect(await s.method.list()).toEqual([]);
  });

  test("the perl way of making the session is one switch in what the owner recorded", async () => {
    const s = await setup(() => {}, { ownSession: "perl" });
    await s.check();
    expect((await makeReady(s)).why).toBeNull();
    expect(s.mac.tartCalls.filter((call) => call.argv[1] === "run").every((call) => call.detached?.how === "perl")).toBe(true);
  });

  test("a guest that never answers is given up within the bound, the launch is declined with the reason, and the clone is removed", async () => {
    const s = await setup();
    await s.check();
    s.mac.neverAnswers = true;
    const start = s.state.now;
    const made = await makeReady(s);
    expect(made.why).toMatch(/^the guest did not answer within \d+ s$/);
    expect(s.state.now - start).toBeGreaterThanOrEqual(READY_BOUND_MS);
    expect(s.state.now - start).toBeLessThan(READY_BOUND_MS + 5000);
    // Nothing was handed to it.
    expect(s.mac.launched).toEqual([]);
    // What the loop does next: take away what was made.
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(JSON.parse(readFileSync(ledgerPath(s.home), "utf8"))).toEqual({ vms: [] });
  });

  test("macOS refusing a third virtual machine is said as the ceiling, in the owner's words, not as an error of Tart's", async () => {
    const s = await setup();
    await s.check();
    // Two of someone else's start between `place` and `tart run`.
    const held = reservations();
    const placed = await s.method.place(held);
    s.mac.placeVm("someone-elses-vm-1");
    s.mac.placeVm("someone-elses-vm-2");
    const measurement = await s.launchMeasure();
    const why = await s.method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: (placed as { placement: Placement }).placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 });
    expect(why).toBe("the Mac is running as many virtual machines as it can (2)");
    expect(startFailure("Error: The number of VMs exceeds the system limit\n")).toBe(why!);
    expect(startFailure("softnet not found in PATH")).toContain("running-man-worker macos enable");
  });

  test("a clone that fails declines the launch, and nothing is started", async () => {
    const s = await setup();
    await s.check();
    s.mac.cloneFailure = "Error: not enough disk space";
    const made = await makeReady(s);
    expect(made.why).toBe("tart clone failed: Error: not enough disk space");
    expect(s.argvs().some((line) => line === RUN_LINE(guestName(RUNNER.id)))).toBe(false);
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
  });

  test("a guest that is not what it must be is refused before any claim: measured inside, never believed from its name", async () => {
    const s = await setup();
    await s.check();
    s.mac.guest.uname_m = "x86_64";
    const made = await makeReady(s);
    expect(made.why).toContain("uname -m=x86_64");
    expect(made.measurement!.verdict.pass).toBe(false);
    expect(s.mac.launched).toEqual([]);
  });

  test("stopping the worker while a guest boots gives up at once", async () => {
    const s = await setup();
    await s.check();
    s.mac.neverAnswers = true;
    s.stop.abort();
    expect((await makeReady(s)).why).toMatch(/stopped before the guest/);
  });
});

describe("the one-job configuration", () => {
  async function launched(prepare: (mac: FakeTartMac) => void = () => {}) {
    const s = await setup();
    await s.check();
    const made = await makeReady(s);
    expect(made.why).toBeNull();
    prepare(s.mac);
    const input = { runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET };
    return { s, input, name: guestName(RUNNER.id) };
  }

  test("goes in on the standard input of one tart exec, once, and is in no command line, log, ledger or file", async () => {
    const { s, input, name } = await launched();
    const running = s.method.run(input);
    // The runner is there: now it is listed, and found by its guest's name.
    while (s.mac.launched.length === 0 || (await s.method.list())!.length === 0) await turn();
    expect(await s.method.list(RUNNER.id)).toEqual([{ runnerId: RUNNER.id, containerId: name, state: "running", hostLabel: "host_test" }]);
    const withSecret = s.mac.tartCalls.filter((call) => call.stdin?.includes(SECRET));
    expect(withSecret).toHaveLength(1);
    expect(withSecret[0]!.argv).toEqual([TART, "exec", "-i", name, "/bin/bash", "-c", LAUNCHER]);
    expect(withSecret[0]!.stdin).toBe(`${SECRET}\n`);
    expect(s.mac.launched).toEqual([{ name, stdin: `${SECRET}\n` }]);
    expect(s.everywhere()).not.toContain(SECRET);
    for (const call of s.mac.tartCalls) {
      expect(call.argv.join(" ")).not.toContain(SECRET);
      expect(JSON.stringify(call.env ?? {})).not.toContain(SECRET);
    }
    // The guest shuts itself down when its runner ends; that is the end, and it has no exit status.
    s.mac.guestEnds(name);
    expect(await running).toEqual({ exitCode: null, neverStarted: null });
    expect(s.everywhere()).not.toContain(SECRET);
  });

  test.each([
    ["the launcher prints failed", (mac: FakeTartMac) => (mac.launcherSays = "failed"), "the launcher in the guest said `failed`"],
    ["the launcher prints nothing", (mac: FakeTartMac) => (mac.launcherSays = null), "the launcher in the guest said nothing"],
    ["tart exec fails after started", (mac: FakeTartMac) => (mac.launcherExit = 1), "the launcher said `started` and its command failed"],
  ])("when %s the runner never started, and the configuration is in nothing that is said of it", async (_title, prepare, said) => {
    const { s, input } = await launched((mac) => {
      prepare(mac);
      // Tart, or the guest, repeats what it was given: none of it may be passed on.
      mac.launcherStderr = `Error: bash: ${SECRET}: command not found`;
    });
    const outcome = await s.method.run(input);
    expect(outcome.exitCode).toBeNull();
    expect(outcome.neverStarted).toContain(said);
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(s.everywhere()).not.toContain(SECRET);
    // Still not a runner's guest, and removed as whatever was made for the launch is.
    expect(await s.method.list()).toEqual([]);
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test("the launcher is a constant: it reads the configuration from standard input, detaches the runner, and has the guest shut itself down", () => {
    expect(LAUNCHER).toContain("IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG");
    expect(LAUNCHER).toContain("setsid();");
    expect(LAUNCHER).toContain("./run.sh; sudo -n /sbin/shutdown -h now");
    expect(LAUNCHER).toContain("unset ACTIONS_RUNNER_INPUT_JITCONFIG");
    expect(LAUNCHER).toContain("/usr/bin/pgrep -f bin/Runner.Listener");
    // Nothing is taken from its arguments, and it never prints what it read.
    expect(LAUNCHER).not.toMatch(/\$[1-9@*]/);
    expect(MEASURE).not.toContain("read ");
    expect(LAUNCHER).not.toMatch(/echo[^\n]*JITCONFIG|printf[^\n]*JITCONFIG/);
    expect(PROBE).toContain("IFS= read -r word");
    expect(PROBE).not.toMatch(/echo[^\n]*\$word\b(?!")/);
  });
});

describe("a runner's guest, found by its name", () => {
  async function busy() {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const made = await makeReady(s);
    const running = s.method.run({ runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET });
    while ((await s.method.list())!.length === 0) await turn();
    return { s, running, name: guestName(RUNNER.id) };
  }

  test("whether a job is running is asked in the guest: 0 running, 1 none, anything else unknown", async () => {
    const { s, running, name } = await busy();
    expect(await s.method.job(name)).toBe("none");
    s.mac.jobs.add(name);
    expect(await s.method.job(name)).toBe("running");
    expect(s.argvs().at(-1)).toBe(`${TART} exec ${name} /usr/bin/pgrep -f bin/Runner.Worker`);
    s.mac.guestEnds(name);
    expect(await s.method.job(name)).toBe("unknown");
    // A machine that is merely called like one of ours is not asked about at all.
    expect(await s.method.job("running-man-rnr_notinourledger")).toBe("unknown");
    // (The runner's own wait may look at the list meanwhile: what counts is that nothing names that machine.)
    expect(s.argvs().filter((line) => line.includes("notinourledger"))).toEqual([]);
    await running;
  });

  test("a new process finds a guest mid-job by its name, waits for it without an exit status, and removes it once", async () => {
    const { s, name } = await busy();
    s.mac.jobs.add(name);
    // The worker was restarted: another method, the same Mac, the same files. The guest runs on.
    const next = createTartMethod(s.context, s.options);
    expect(await next.list()).toEqual([{ runnerId: RUNNER.id, containerId: name, state: "running", hostLabel: "host_test" }]);
    expect(await next.job(name)).toBe("running");
    // Reconciliation at start removes nothing that runs.
    await next.sweep!("start");
    expect(s.mac.running()).toEqual([name]);
    let ended = false;
    const waited = next.wait(name).then((code) => ((ended = true), code));
    await turn();
    expect(ended).toBe(false);
    s.mac.guestEnds(name);
    expect(await waited).toBeNull();
    expect(await next.list()).toEqual([{ runnerId: RUNNER.id, containerId: name, state: "exited", hostLabel: "host_test" }]);
    expect(await next.remove(RUNNER.id)).toEqual({ removed: true });
    expect(await next.remove(RUNNER.id)).toEqual({ removed: true });
    expect(s.argvs().filter((line) => line === `${TART} delete ${name}`)).toHaveLength(1);
    // No second guest and no second launcher was ever made for it.
    expect(s.mac.launched).toHaveLength(1);
    expect(s.argvs().filter((line) => line.includes(` clone ${IMAGE} ${name}`))).toHaveLength(1);
  });

  test("a guest that dies mid-job ends its runner: the run resolves with no exit status, and the guest is deleted", async () => {
    const { s, running, name } = await busy();
    s.mac.jobs.add(name);
    s.mac.guestEnds(name);
    expect(await running).toEqual({ exitCode: null, neverStarted: null });
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test("Tart not answering is not the guest having ended", async () => {
    const { s, running, name } = await busy();
    let ended = false;
    void running.then(() => (ended = true));
    s.mac.listFailure = true;
    for (let i = 0; i < 20; i++) await turn();
    expect(ended).toBe(false);
    expect(await s.method.list()).toBeNull();
    s.mac.listFailure = false;
    s.mac.guestEnds(name);
    await running;
  });

  test("a guest that cannot be deleted is said so, and stays recorded for the next attempt", async () => {
    const { s, running, name } = await busy();
    s.mac.guestEnds(name);
    await running;
    s.mac.stuckDelete = true;
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: false, detail: `the virtual machine ${name} is still present` });
    s.mac.stuckDelete = false;
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
  });

  test("a machine that only carries the name is not the worker's: never listed, stopped or deleted", async () => {
    const s = await setup();
    s.mac.placeVm("running-man-rnr_someoneelses01");
    expect(await s.method.list()).toEqual([]);
    expect(await s.method.remove("rnr_someoneelses01")).toEqual({ removed: true });
    await s.method.removeInstance("running-man-rnr_someoneelses01");
    await s.method.sweep!("start");
    expect(s.mac.running()).toEqual(["running-man-rnr_someoneelses01"]);
    expect(s.argvs().some((line) => line.includes(" stop ") || line.includes(" delete "))).toBe(false);
  });

  test("an unreadable ledger is never an empty one: nothing is listed, removed or confirmed", async () => {
    const { s, name } = await busy();
    writeFileSync(ledgerPath(s.home), "{ not json");
    expect(await s.method.list()).toBeNull();
    expect(await s.method.leftovers!()).toBeNull();
    expect((await s.method.remove(RUNNER.id)).removed).toBe(false);
    await s.method.sweep!("start");
    expect(s.mac.running()).toEqual([name]);
  });

  test("what an interrupted start left is swept: a clone never started, a stale test guest, a record of nothing — and never a guest being made ready now", async () => {
    const s = await setup();
    const ledger = createLedger(s.home);
    // A clone an earlier process made and never started.
    s.mac.placeVm(guestName(OTHER.id), false);
    await ledger.add({ vmName: guestName(OTHER.id), runnerId: OTHER.id, hostId: "host_test", createdAt: s.state.now - 1000, startedAt: null });
    // A test guest an interrupted check left, old and still running.
    s.mac.placeVm("running-man-probe-old1");
    await ledger.add({ vmName: "running-man-probe-old1", runnerId: null, hostId: "host_test", createdAt: s.state.now - 10 * 60_000, startedAt: s.state.now - 10 * 60_000 });
    // A record of a guest that is no longer there.
    await ledger.add({ vmName: guestName("rnr_goneforgood001"), runnerId: "rnr_goneforgood001", hostId: "host_test", createdAt: 1, startedAt: 2 });
    await s.method.sweep!("start");
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(await ledger.read()).toEqual([]);
    // A guest this process is making ready is left alone by a sweep that runs meanwhile.
    await s.check();
    s.mac.bootExecs = 3;
    const held = reservations();
    const placed = (await s.method.place(held)) as { placement: Placement };
    const measurement = await s.launchMeasure();
    let swept = false;
    const original = s.options.sleep;
    const method = createTartMethod(s.context, { ...s.options, sleep: async (ms) => (swept || ((swept = true), await method.sweep!("start")), original(ms)) });
    expect(await method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 })).toBeNull();
    expect(swept).toBe(true);
    expect(s.mac.running()).toEqual([guestName(RUNNER.id)]);
  });
});

describe("every command line this method ever sends", () => {
  test("is one of a short list; nothing is installed, no sudo is used on the Mac, no setting is changed", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const made = await makeReady(s);
    const running = s.method.run({ runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET });
    while ((await s.method.list())!.length === 0) await turn();
    await s.method.job(guestName(RUNNER.id));
    s.mac.guestEnds(guestName(RUNNER.id));
    await running;
    await s.method.remove(RUNNER.id);
    await s.method.sweep!("start");
    const guest = "(running-man-rnr_[A-Za-z0-9_-]+|running-man-probe-[a-z0-9]+)";
    const allowed = [
      /^--version$/,
      /^list --format json$/,
      new RegExp(`^get (${IMAGE}|${guest}) --format json$`),
      new RegExp(`^clone ${IMAGE} ${guest}$`),
      new RegExp(`^run ${guest} ${RUN_FLAGS.join(" ")}$`),
      new RegExp(`^run running-man-probe-[a-z0-9]+ ${CONTROL_FLAGS.join(" ")}$`),
      new RegExp(`^exec ${guest} /bin/bash -c MEASURE$`),
      /^exec -i running-man-rnr_[A-Za-z0-9_-]+ \/bin\/bash -c LAUNCHER$/,
      /^exec -i running-man-probe-[a-z0-9]+ \/bin\/bash -c PROBE probe \d+( \d{1,3}(\.\d{1,3}){3})*$/,
      new RegExp(`^exec ${guest} /usr/bin/pgrep -f bin/Runner\\.Worker$`),
      new RegExp(`^stop ${guest}$`),
      new RegExp(`^delete ${guest}$`),
    ];
    for (const call of s.mac.tartCalls) {
      expect(call.argv[0]).toBe(TART);
      const line = call.argv.slice(1).map((part) => (part === MEASURE ? "MEASURE" : part === LAUNCHER ? "LAUNCHER" : part === PROBE ? "PROBE" : part)).join(" ");
      expect(allowed.some((pattern) => pattern.test(line)), line).toBe(true);
      // Softnet's directory first on the path, and nothing of the owner's images pruned behind their back.
      expect(call.env).toEqual({ PATH: `${SOFTNET_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, TART_NO_AUTO_PRUNE: "1" });
    }
    const programs = new Set(s.mac.calls.map((call) => call.argv[0]));
    for (const program of programs) expect(["docker", "uname", "sysctl", "ioreg", "sw_vers", "hostname", "test", "shasum", "stat", "df", "tail", TART]).toContain(program!);
    const everything = s.mac.calls.map((call) => call.argv.join(" ")).join("\n");
    expect(everything).not.toMatch(/\bsudo\b(?! -n \/sbin\/shutdown)|brew|pmset|caffeinate|defaults write|csrutil|spctl|socketfilterfw/);
    // The only sudo anywhere is the guest's own, in the launcher's text, shutting the GUEST down.
    expect(everything.match(/sudo/g)?.length ?? 0).toBe(s.mac.tartCalls.filter((call) => call.argv.includes(LAUNCHER)).length);
  });

  test("tart list is read for local machines only, and a state it does not say is not running", () => {
    expect(parseVms(JSON.stringify([{ Source: "local", Name: "a", State: "running" }, { Source: "OCI", Name: "ghcr.io/x/y:latest", State: "stopped" }, { Source: "local", Name: "b", Running: false }]))).toEqual([{ name: "a", running: true }, { name: "b", running: false }]);
    expect(parseVms("not json")).toBeNull();
    expect(parseVms("{}")).toBeNull();
  });
});
