/**
 * The `tart-vm` launch method against a scripted stand-in for `tart` (worker/testing-tart.ts). Every `tart`
 * call goes through the injected command runner; nothing here is a virtual machine, and no test waits.
 * What a real Mac does is the by-hand checklist's (specs/005-macos-jobs/evidence/acceptance-tart-mac.md).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "fs";
import { GUEST_CEILING, MACOS_HOLDS, MACOS_NOTES, MACOS_OFFERING, macosHold, memoryRule, engineShare, PROBE_AGAIN_MS, PROBE_CLOSE_MS, PROBE_MAX_AGE_MS, PROBE_OWN_ADDRESSES, READY_BOUND_MS } from "../../shared/macos";
import { parseOffering } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import type { Measurement, Placement, Reservations } from "../method";
import { directory } from "../state";
import { CONTROL_LINE, FakeTartMac, GATEWAY, GATEWAY6, IMAGE, LAN_ADDRESS, RUN_LINE, SOFTNET_DIR, TART, fakeConfig, tartContext, turn } from "../testing-tart";
import { DISK_ENDS, guestLogPath, guestName, ledgerPath, createLedger } from "./tart-config";
import { JOB, LAUNCHER, MEASURE, PROBE, PROBE_PAUSE_S } from "./tart-scripts";
import { AGENT_QUIET_MS, CLOCKS_APART_MS, CLOSED_FOR_TEST, CONTROL_FLAGS, createTart, createTartMethod, parseVms, PROBE_STALE_MS, RUN_FLAGS, startFailure, TART_BOUNDS_MS, TART_QUIET_MS, TIMED_OUT } from "./tart-vm";

const GIB = 1024 ** 3;
const SECRET = "eyJqaXQiOiJvbmUtam9iLWNvbmZpZ3VyYXRpb24tbm90LWEtcmVhbC1vbmUifQ";
const RUNNER = { id: "rnr_macosguest0001", name: "rm-mini-macosguest0001" };
const OTHER = { id: "rnr_macosguest0002", name: "rm-mini-macosguest0002" };
const HOST: Facts["host"] = { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "0", processArch: "arm64", os: "darwin" } as Facts["host"];
const ENGINE = { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null };

function reservations(): Reservations & { all: Placement[] } {
  const all: Placement[] = [];
  // A list made anew each time it is asked for, as the loop's is: what a method read before is not changed under it.
  return { all, held: () => [...all], hold: (placement) => void all.push(placement) };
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
  const everywhere = () => [mac.calls.map((call) => call.argv.join(" ")).join("\n"), t.logs.join("\n"), existsSync(ledgerPath(t.home)) ? readFileSync(ledgerPath(t.home), "utf8") : ""].join("\n");
  return { mac, ...t, method, host, offered, hold, check, launchMeasure, everywhere, argvs: () => mac.argvs() };
}

/**
 * Lets what is under way go on until `done`. No time passes and nothing is slept; but a build in which `done`
 * never comes true fails here, with what was waited for, rather than spinning until the runner gives up.
 */
async function settle(what: string, done: () => boolean | Promise<boolean>, turns = 20_000): Promise<void> {
  for (let i = 0; i < turns; i++) {
    if (await done()) return;
    await turn();
  }
  throw new Error(`never came true after ${turns} turns of the event loop: ${what}`);
}

/** Time passes, on both of the Mac's clocks. */
function later(s: { state: { now: number; mono: number } }, ms: number): void {
  s.state.now += ms;
  s.state.mono += ms;
}

/** A launch as the loop makes one: place, measure, ready; then (after the claim, which is the caller's) run. */
async function makeReady(s: Awaited<ReturnType<typeof setup>>, runner = RUNNER, held = reservations()) {
  const placed = await s.method.place(held);
  if ("refused" in placed) return { refused: placed.refused, why: placed.refused, held };
  const measurement = await s.launchMeasure();
  const why = await s.method.ready!({ runner, hostId: "host_test", measurement, placement: placed.placement, stopped: s.stop.signal, deadline: s.state.now + 10 * 60_000 });
  return { why, measurement, placement: placed.placement, held };
}

describe("what the Mac offers", () => {
  test("an Apple Silicon Mac whose owner turned macOS guests on offers macos/arm64/tart-vm, with what it measured; nothing is concluded from a name", async () => {
    const s = await setup();
    const [offering] = await s.offered();
    expect(offering).toMatchObject({ os: "macos", arch: "arm64", method: "tart-vm", max: 2 });
    expect(offering!.evidence).toMatchObject({ tart: "2.43.0", image: IMAGE, image_memory_mb: "8192", guests_running: "0", disk_free_gb: "200" });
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
    // A fixed sentence: no fingerprint, no path, nothing a tool said.
    expect(hold!.detail).toBe(MACOS_NOTES.image_fingerprint_differs);
    expect((await s.offered())[0]!.evidence.hold_detail).toBe("image_fingerprint_differs");
    // And nothing is started from it: the check makes no test guest.
    await s.check();
    expect(s.argvs().some((line) => line.includes(" clone "))).toBe(false);
  });

  test("the disk has not the room for a guest", async () => {
    const s = await setup((mac) => (mac.freeBytes = 12 * GIB));
    s.state.max = 1;
    expect(await s.hold()).toEqual({ code: "disk_low", detail: "12 GB free on the Mac, 20 GB needed for the guests allowed" });
    // The Mac's own free disk, where Tart keeps guests, is a figure of its own in what this kind measured.
    expect((await s.offered())[0]!.evidence).toMatchObject({ disk_free_gb: "12", disk_needed_gb: "20" });
    s.state.max = 2;
    expect((await s.offered())[0]!.evidence).toMatchObject({ disk_free_gb: "12", disk_needed_gb: "40" });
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

  test("the word arrived although the Mac was blocked: said outright, whatever became of the controls", async () => {
    for (const controlArrives of [true, false, "before_only", "after_only"] as const) {
      const s = await setup((mac) => Object.assign(mac, { blockedWordArrives: true, controlArrives }));
      const checked = await s.check();
      expect(checked.facts.measured, String(controlArrives)).toMatchObject({ "sep.host": "reached", "sep.observed": "arrived_blocked" });
      expect(await s.hold()).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES.arrived_blocked });
    }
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
  test("control without the block, then the word with it, then the control again: proved only when both controls arrived and the word did not", async () => {
    const s = await setup();
    const checked = await s.check();
    expect(checked.verdict.pass).toBe(true);
    expect(checked.facts.measured).toMatchObject({ "sep.how": "by_data", "sep.control": "reached", "sep.host": "not_reached", "sep.own": "not_reached", "sep.observed": "proved", dns: "resolved", github: "reached", "guest.product": "macOS", "guest.uname_m": "arm64", "guest.vmm": "1" });
    expect(checked.facts.image).toMatchObject({ ref: "ghcr.io/actions/actions-runner:latest", present: true });
    expect(checked.facts.image.id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await s.hold()).toBeNull();
    // The test guest: cloned; started WITHOUT the block, asked, stopped; WITH it; without it again; removed.
    const probe = s.argvs().find((line) => line.includes(" clone "))!.split(" ").at(-1)!;
    expect(probe).toMatch(/^running-man-probe-[a-z0-9]+$/);
    const lines = s.argvs().filter((line) => line.includes(probe) && !line.includes(" exec "));
    expect(lines).toEqual([`${TART} clone ${IMAGE} ${probe}`, CONTROL_LINE(probe), `${TART} stop ${probe}`, RUN_LINE(probe), `${TART} stop ${probe}`, CONTROL_LINE(probe), `${TART} stop ${probe}`, `${TART} delete ${probe}`]);
    expect(s.mac.probes.map((run) => [run.blocked, run.mode])).toEqual([[false, "send"], [true, "full"], [false, "send"]]);
    // What the guest IS was measured in the start that is like a job's.
    expect(s.mac.tartCalls.filter((call) => call.argv.includes(MEASURE)).every((call) => s.mac.probes.length >= 1)).toBe(true);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(s.mac.listeners).toBe(0);
    expect(JSON.parse(readFileSync(ledgerPath(s.home), "utf8"))).toEqual({ vms: [] });
  });

  // Each of these would read "not reached" to a test that only looked for a word that did not arrive.
  test.each([
    ["no control arrived", { controlArrives: false }, "control_before_missing"],
    ["the control arrived only before", { controlArrives: "before_only" }, "control_after_missing"],
    ["the control arrived only after", { controlArrives: "after_only" }, "control_before_missing"],
    ["the listener had to turn a connection away", { listenerAble: false, controlArrives: false }, "listener_not_able"],
    // The controls arrived all the same: silence under the block is then still not "did not arrive".
    ["the listener had to turn a connection away, though both controls arrived", { listenerAble: false }, "listener_not_able"],
    ["the worker's own word did not reach its listener", { listenerHears: false }, "listener_deaf"],
    ["the script in the guest did not run to its end", { probeDone: false }, "control_before_missing"],
    ["tart exec of the script failed", { probeExit: 1 }, "control_before_missing"],
    ["the guest found no gateway to try", { probeGatewayTried: false }, "control_before_missing"],
    ["the guest has nothing to send with", { probeSender: false, controlArrives: false }, "control_before_missing"],
  ] as const)("%s: the finding is 'not measured', never 'not reached', and the kind is held", async (_name, change, observed) => {
    const s = await setup((mac) => Object.assign(mac, change));
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.how": "by_data", "sep.host": "not_measured", "sep.observed": observed });
    expect(checked.verdict.pass).toBe(false);
    expect(await s.hold()).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES[observed] });
    // And nothing is started on it.
    expect(await makeReady(s)).toMatchObject({ why: expect.stringContaining(MACOS_HOLDS.host_block_not_measured.sentence) });
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test.each([
    ["only as far as a failure", (stdout: string) => stdout.replace("probe=done\n", ""), false],
    ["with nothing to send with", (stdout: string) => stdout.replace("sender=present", "sender=missing"), false],
    ["to its end without trying the gateway", (stdout: string) => stdout.replace("gw_tried=1", "gw_tried=0"), true],
    ["and said nothing", () => "", false],
  ] as const)("the script ran in the blocked start %s: nothing was sent, so nothing was proved", async (_name, change, whole) => {
    // The controls are complete; only the start that matters is not.
    const s = await setup();
    const run = s.mac.run.bind(s.mac);
    s.mac.run = async (argv, options) => {
      const result = await run(argv, options);
      const blocked = argv.includes(PROBE) && argv.includes("full");
      return blocked ? { ...result, stdout: change(result.stdout) } : result;
    };
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.control": "reached", "sep.host": "not_measured", "sep.observed": "not_sent" });
    // What it said of DNS and GitHub is not read either unless it ran to its end: half an answer is no answer.
    expect(checked.facts.measured!.dns).toBe(whole ? "resolved" : undefined);
  });

  test("the Mac's own addresses on its network: 'not measured' without a control of their own; reached holds the kind", async () => {
    const without = await setup((mac) => (mac.ownControlArrives = false));
    const checked = await without.check();
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached", "sep.own": "not_measured" });
    const reached = await setup((mac) => (mac.ownBlockedArrives = true));
    // Each way is said of itself: the gateway address was not reached, one of the Mac's own addresses was — and that holds.
    expect((await reached.check()).facts.measured).toMatchObject({ "sep.host": "not_reached", "sep.own": "reached", "sep.observed": "arrived_blocked_own" });
    expect(await reached.hold()).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES.arrived_blocked_own });
  });

  test("the words are the standard input of the command, one for each address and start; only a mode, a port and addresses of a checked shape are on its command line", async () => {
    const s = await setup();
    await s.check();
    const probes = s.mac.tartCalls.filter((call) => call.argv.includes(PROBE));
    expect(probes).toHaveLength(3);
    const words: string[] = [];
    for (const call of probes) {
      // One for the gateway address, one for the Mac's own address, one for IPv6.
      expect(call.stdin).toMatch(/^([0-9a-f]{32}\n){3}$/);
      for (const word of call.stdin!.trim().split("\n")) {
        expect(call.argv.join(" ")).not.toContain(word);
        words.push(word);
      }
      expect(call.argv.slice(0, 6)).toEqual([TART, "exec", "-i", call.argv[3]!, "/bin/bash", "-c"]);
      expect(call.argv.slice(7, 10)).toEqual(["probe", call === probes[1] ? "full" : "send", "49152"]);
      expect(call.argv.slice(10)).toEqual(["192.168.1.20"]);
    }
    // No word is used twice: an arrival says which start and which address it was.
    expect(new Set(words).size).toBe(9);
    expect(s.everywhere()).not.toMatch(new RegExp(words.join("|")));
  });

  test("only a probe guest is ever started without the block", async () => {
    const s = await setup();
    await s.check();
    expect((await makeReady(s)).why).toBeNull();
    const unblocked = s.mac.tartCalls.filter((call) => call.argv[1] === "run" && !call.argv.includes("--net-softnet-block=@host"));
    expect(unblocked).toHaveLength(2);
    for (const call of unblocked) {
      expect(call.argv[2]).toStartWith("running-man-probe-");
      expect(call.argv.slice(3)).toEqual([...CONTROL_FLAGS]);
    }
    // And never before the owner acknowledged what guests are for.
    const not = await setup(() => {}, { acknowledgedOwnUse: false });
    await not.check();
    expect(not.mac.tartCalls).toEqual([]);
  });

  test("a test guest under way is said to whoever asks what the method holds besides runners: an update of the worker does not switch beside it", async () => {
    const s = await setup();
    expect(await s.method.others!()).toBe(0);
    const checking = s.check();
    await settle("a test guest is under way", async () => (await s.method.others!()) === 1);
    // It is no runner, and is in no list of runners: this is the only place it is counted.
    expect(await s.method.list()).toEqual([]);
    await checking;
    expect(await s.method.others!()).toBe(0);
    // A guest made for a runner is that launch's, which the loop counts: not counted here as well.
    expect((await makeReady(s)).why).toBeNull();
    expect(await s.method.others!()).toBe(0);
  });

  test("a test is not kept past the process, and counts for the image it was made with only", async () => {
    const s = await setup();
    await s.check();
    expect(await s.hold()).toBeNull();
    // Nothing of it is on disk.
    expect(readdirSync(directory(s.home)).sort()).toEqual(["macos.json", "vms.json"]);
    // Another process, the same Mac: it has proved nothing yet.
    const again = createTartMethod(s.context, s.options);
    expect(macosHold((await again.offerings({ host: s.host, engine: ENGINE }))![0]!.evidence)).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES.no_probe_yet });
    // The owner re-pins a changed image: what was proved of the old one says nothing of it.
    s.mac.imageSeed = "another-image";
    await fakeConfig(s.mac, s.home);
    expect(await s.hold()).toMatchObject({ code: "host_block_not_measured" });
    expect(await s.method.imageId!("")).toMatch(/^sha256:/);
  });

  test("the age of a test is bounded at the launch, by a clock that only goes forward; a check makes it again at half that age", async () => {
    const s = await setup();
    await s.check();
    const tests = () => s.argvs().filter((line) => line.includes(" clone ") && line.includes("running-man-probe-")).length;
    expect(tests()).toBe(1);
    // A check soon after makes no second test guest.
    later(s, PROBE_AGAIN_MS - 5 * 60_000);
    await s.check();
    expect(tests()).toBe(1);
    // Just short of where the places close a guest is still started on it …
    later(s, PROBE_CLOSE_MS - PROBE_AGAIN_MS);
    const stillYoung = await makeReady(s);
    expect(stillYoung.why).toBeNull();
    // … and at the bound none is: the launch itself refuses, whatever was decided before it.
    later(s, PROBE_MAX_AGE_MS - PROBE_CLOSE_MS + 5 * 60_000);
    const starts = s.argvs().filter((line) => line.includes(" clone ")).length;
    const measurement = await s.launchMeasure();
    const refusal = await s.method.ready!({ runner: OTHER, hostId: "host_test", measurement, placement: { offering: MACOS_OFFERING, runnerId: OTHER.id } as Placement, stopped: s.stop.signal, deadline: s.state.now + 10 * 60_000 });
    expect(refusal).toBe(`${MACOS_HOLDS.host_block_not_measured.sentence} ${MACOS_NOTES.probe_too_old}`);
    expect(s.argvs().filter((line) => line.includes(" clone ")).length).toBe(starts);
    // The guest that holds a runner is in the way of a new test; once it is gone the next check makes one, and the kind is free.
    await s.check();
    expect(tests()).toBe(1);
    await s.method.remove(RUNNER.id);
    await s.check();
    expect(tests()).toBe(2);
    expect(await s.hold()).toBeNull();
  });

  test("a test's age is what both of the Mac's clocks say it is: where they disagree by more than a minute it is made again (N4)", async () => {
    for (const shift of [-5 * 365 * 86_400_000, 10 * 365 * 86_400_000, 2 * 3_600_000, CLOCKS_APART_MS + 1]) {
      const s = await setup();
      await s.check();
      expect(await s.hold()).toBeNull();
      // The wall clock alone moved: the Mac slept (the other clock stands still then), or its clock was set.
      s.state.now += shift;
      expect(await s.hold(), String(shift)).toMatchObject({ code: "host_block_not_measured" });
      expect(await s.method.place(reservations())).toMatchObject({ refused: expect.stringContaining(MACOS_NOTES.no_probe_yet) });
      await s.check();
      expect(s.argvs().filter((line) => line.includes(" clone ") && line.includes("running-man-probe-")).length).toBe(2);
      expect(await s.hold()).toBeNull();
    }
    // Within the minute it stands.
    const s = await setup();
    await s.check();
    s.state.now += CLOCKS_APART_MS - 1;
    expect(await s.hold()).toBeNull();
  });

  test("a Mac that woke has a test of unknown age: it is cleared at the wake, whatever its clocks say (N4)", async () => {
    const s = await setup();
    await s.check();
    await s.method.sweep!("start");
    expect(await s.hold()).toBeNull();
    await s.method.sweep!("wake");
    expect(await s.hold()).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES.no_probe_yet });
    expect(await s.method.place(reservations())).toMatchObject({ refused: expect.stringContaining(MACOS_NOTES.no_probe_yet) });
  });

  test("with two guests running no test guest can be made: what the last test found stands while it is young enough, and that is said", async () => {
    const s = await setup();
    await s.check();
    s.mac.placeVm("someone-elses-vm-1");
    s.mac.placeVm("someone-elses-vm-2");
    later(s, PROBE_AGAIN_MS + 1);
    const before = s.argvs().length;
    const checked = await s.check();
    expect(s.argvs().slice(before).some((line) => line.includes(" clone "))).toBe(false);
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached", guests_running: "2" });
    expect(s.logs.join("\n")).toContain("no test guest was made now");
    // Once it is too old it no longer stands, and the reason says why no new one could be made.
    later(s, PROBE_MAX_AGE_MS);
    expect((await s.check()).facts.measured).toMatchObject({ "sep.observed": "probe_too_old" });
    expect((await s.check()).facts.measured!["sep.host"]).toBeUndefined();
  });

  test("a launch measurement makes no test guest", async () => {
    const s = await setup();
    await s.launchMeasure();
    expect(s.argvs().some((line) => line.includes(" clone ") || line.includes(" run "))).toBe(false);
  });
});

describe("the image is the one that was pinned and tested, at the launch itself", () => {
  test("changed after the check passed: no place is given, nothing is cloned, and the kind is held", async () => {
    const s = await setup();
    await s.check();
    expect(await s.hold()).toBeNull();
    s.mac.imageSeed = "image-after-someone-started-it";
    const clones = () => s.argvs().filter((line) => line.includes(" clone ")).length;
    const before = clones();
    expect(await makeReady(s)).toMatchObject({ refused: `${MACOS_HOLDS.image_changed.sentence} ${MACOS_HOLDS.image_changed.fix}` });
    expect(clones()).toBe(before);
    expect(await s.hold()).toEqual({ code: "image_changed", detail: MACOS_NOTES.image_fingerprint_differs });
  });

  test("changed between the place and the clone: the launch is refused before anything is cloned or recorded", async () => {
    const s = await setup();
    await s.check();
    const held = reservations();
    const placed = (await s.method.place(held)) as { placement: Placement };
    const measurement = await s.launchMeasure();
    s.mac.imageSeed = "image-after-someone-started-it";
    const before = s.argvs().length;
    const why = await s.method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 });
    expect(why).toBe(`${MACOS_HOLDS.image_changed.sentence} ${MACOS_HOLDS.image_changed.fix}`);
    expect(s.argvs().slice(before).filter((line) => line.startsWith(TART))).toEqual([]);
    expect(await createLedger(s.home).read()).toEqual([]);
    // The owner pins the image as it is now: what was proved of the old one does not count for it, so still nothing is started.
    await fakeConfig(s.mac, s.home);
    expect(await s.method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 })).toContain(MACOS_NOTES.no_probe_yet);
    expect(s.argvs().some((line) => line.includes(` clone ${IMAGE} ${guestName(RUNNER.id)}`))).toBe(false);
  });

  test("an image whose files cannot be read at the launch is not the pinned image", async () => {
    const s = await setup();
    await s.check();
    s.mac.failures.set("shasum", "shasum: permission denied");
    expect(await makeReady(s)).toMatchObject({ refused: expect.stringContaining(MACOS_HOLDS.image_changed.sentence) });
  });
});

describe("what leaves the Mac is fixed sentences and measured figures", () => {
  const MARK = "/Users/pat/Library/secret-place SENTINEL-9f3";
  /** Every way a tool can fail, each saying the marker. */
  const BREAK: Array<[string, (mac: FakeTartMac) => void]> = [
    ["tart --version fails", (mac) => mac.failures.set(`${TART} --version`, MARK)],
    ["tart list fails", (mac) => mac.failures.set(`${TART} list`, MARK)],
    ["tart get fails", (mac) => mac.failures.set(`${TART} get`, MARK)],
    ["shasum fails", (mac) => mac.failures.set("shasum", MARK)],
    ["df fails", (mac) => mac.failures.set("df", MARK)],
    ["clone fails", (mac) => (mac.cloneFailure = MARK)],
    ["run fails", (mac) => mac.failures.set(`${TART} run`, MARK)],
    ["the guest never answers", (mac) => (mac.neverAnswers = true)],
    ["exec of the test fails", (mac) => ((mac.probeExit = 1), (mac.launcherStderr = MARK))],
    ["stop fails", (mac) => mac.failures.set(`${TART} stop`, MARK)],
    ["delete fails", (mac) => mac.failures.set(`${TART} delete`, MARK)],
    ["the guest says the marker of itself", (mac) => Object.assign(mac.guest, { product: MARK, version: MARK, runner_version: MARK, uname_m: MARK })],
  ];

  test.each(BREAK)("%s: what Tart or a guest said is in the worker's own log at most, never in a report, a check or a refusal", async (_name, broke) => {
    const s = await setup();
    await s.check();
    broke(s.mac);
    later(s, PROBE_AGAIN_MS + 1);
    const sent: unknown[] = [];
    sent.push(await s.offered().catch((error) => String(error)));
    const checked = await s.check();
    sent.push(checked.facts.measured, checked.facts.errors, checked.verdict);
    sent.push(await s.offered().catch((error) => String(error)));
    sent.push(await makeReady(s).then((made) => [made.why, made.refused]));
    sent.push(await s.method.remove(RUNNER.id));
    const text = JSON.stringify(sent);
    expect(text).not.toContain("SENTINEL");
    expect(text).not.toContain("/Users/");
    // The detail of a hold and what a test observed are KEYS of fixed sentences, each time.
    for (const measured of [checked.facts.measured!, ...(((await s.offered().catch(() => [])) ?? []).map((offering) => offering.evidence))]) {
      for (const key of ["hold_detail", "sep.observed"] as const) if (measured[key] !== undefined) expect(Object.hasOwn(MACOS_NOTES, measured[key]!), `${key}=${measured[key]}`).toBe(true);
    }
  });

  test("the home directory of the worker and the recorded paths are in nothing that is reported", async () => {
    const s = await setup();
    const checked = await s.check();
    const text = JSON.stringify([await s.offered(), checked.facts, checked.verdict]);
    for (const local of [s.home, TART, SOFTNET_DIR, ".tart"]) expect(text, local).not.toContain(local);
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

  test("two starts that arrive together are placed one after the other: the second is decided with the first one's place held — the Mac's two, the owner's own number and the memory rule all count it", async () => {
    // The Mac's two: the owner runs a machine of their own, so there is room for one guest. Never two clones.
    const ceiling = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await ceiling.check();
    ceiling.mac.placeVm("the-owners-own-vm");
    const held = reservations();
    expect(await Promise.all([ceiling.method.place(held), ceiling.method.place(held)])).toEqual([{ placement: { vmName: null } }, { refused: "the Mac is running as many virtual machines as it can (2)" }]);
    expect(held.all).toHaveLength(1);

    // The owner's own number, at 1.
    const own = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    own.state.max = 1;
    await own.check();
    const one = reservations();
    expect(await Promise.all([own.method.place(one), own.method.place(one)])).toEqual([{ placement: { vmName: null } }, { refused: expect.stringContaining("at most 1 macOS guest(s) at once") }]);
    expect(one.all).toHaveLength(1);

    // The memory rule, on the Mac it was reported from: 23.6 + 8 + 4 fits in 36, 23.6 + 8 + 8 + 4 does not.
    const memory = await setup((mac) => ((mac.physicalBytes = 36 * GIB), (mac.engine = { ...mac.engine, MemTotal: Math.round(23.6 * GIB) })));
    await memory.check();
    const fits = reservations();
    expect(await Promise.all([memory.method.place(fits), memory.method.place(fits)])).toEqual([
      { placement: { vmName: null } },
      { refused: "the Mac has not the memory for another guest: 43.6 GB needed of 36 (container engine 23.6, running guests 8, this guest 8, reserve 4)" },
    ]);
    expect(fits.all).toHaveLength(1);
  });

  test("too little free disk declines the guest", async () => {
    const s = await setup();
    await s.check();
    s.mac.freeBytes = 5 * GIB;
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
    // What Tart said is in the worker's own log on the Mac, and in nothing that is sent on.
    expect(made.why).toBe("tart clone failed; the worker's log on the Mac has what Tart said");
    expect(s.logs.join("\n")).toContain("Error: not enough disk space");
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
    await settle("the launcher ran and the guest is listed", async () => s.mac.launched.length > 0 && (await s.method.list())!.length > 0);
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
    expect(PROBE).toContain("IFS= read -r w ");
    expect(PROBE).not.toMatch(/echo[^\n]*\$word\b(?!")/);
  });
});

describe("a runner's guest, found by its name", () => {
  async function busy() {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const made = await makeReady(s);
    const running = s.method.run({ runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET });
    await settle("the guest is listed", async () => (await s.method.list())!.length > 0);
    return { s, running, name: guestName(RUNNER.id) };
  }

  test("whether a job is running is answered by the guest in a word; a failed tool, an empty answer or anything else is 'unknown', never 'none'", async () => {
    const { s, running, name } = await busy();
    expect(await s.method.job(name)).toBe("none");
    s.mac.jobs.add(name);
    expect(await s.method.job(name)).toBe("running");
    expect(s.mac.tartCalls.at(-1)!.argv).toEqual([TART, "exec", name, "/bin/bash", "-c", JOB]);
    // A job IS running. No way the question fails may read as "none": that would let the guest be taken down under it.
    for (const jobAnswer of ["tool_failed", "empty", "unknown"] as const) {
      s.mac.jobAnswer = jobAnswer;
      expect(await s.method.job(name), jobAnswer).toBe("unknown");
    }
    s.mac.jobAnswer = "plain";
    // An answer with other words around it, or of another shape, is not an answer.
    const run = s.mac.run.bind(s.mac);
    for (const said of ["none\n", "job=none please\n", "job=\n", "JOB=NONE\n", "0\n"]) {
      s.mac.run = async (argv, options) => (argv.includes(JOB) ? { exitCode: 0, stdout: said, stderr: "" } : run(argv, options));
      expect(await s.method.job(name), said).toBe("unknown");
    }
    s.mac.run = run;
    s.mac.guestEnds(name);
    expect(await s.method.job(name)).toBe("unknown");
    // A machine that is merely called like one of ours is not asked about at all.
    expect(await s.method.job("running-man-rnr_notinourledger")).toBe("unknown");
    // (The runner's own wait may look at the list meanwhile: what counts is that nothing names that machine.)
    expect(s.argvs().filter((line) => line.includes("notinourledger"))).toEqual([]);
    await running;
  });

  test("the text that asks is a constant, and says a word for each of the three answers", () => {
    expect(JOB).toContain("echo job=running");
    expect(JOB).toContain("echo job=none");
    expect(JOB).toContain("echo job=unknown");
    expect(JOB).not.toContain("$1");
  });

  test("one listing that does not show a guest running ends nothing: not the runner, not the guest, not its disk", async () => {
    const { s, running, name } = await busy();
    s.mac.jobs.add(name);
    let ended = false;
    void running.then(() => (ended = true));
    const stopped = JSON.stringify([{ Source: "local", Name: name, Running: false, State: "stopped" }]);
    // Each of these once, between true answers: an empty list, a list without the guest, the guest shown stopped, a failure, nonsense.
    for (const played of ["[]", JSON.stringify([{ Source: "local", Name: IMAGE, Running: false, State: "stopped" }]), stopped, "fail", "", "{}", "[{}]"] as const) {
      s.mac.listAnswers.push(played);
      // Until the runner's own wait has read it, and has looked three more times since.
      const lists = () => s.argvs().filter((line) => line === `${TART} list --format json`).length;
      await settle(`the played answer was read (${played})`, () => s.mac.listAnswers.length === 0);
      const read = lists();
      await settle(`three more looks after it (${played})`, () => lists() >= read + 3);
      expect(ended, played).toBe(false);
      expect(s.mac.running(), played).toEqual([name]);
    }
    // The same of what the server is told is there, and of a sweep meanwhile.
    s.mac.listAnswers.push("[]");
    expect((await s.method.list())!.map((instance) => [instance.containerId, instance.state])).toEqual([[name, "running"]]);
    s.mac.listAnswers.push("[]");
    await s.method.sweep!("server_requested");
    expect(s.mac.running()).toEqual([name]);
    expect((await createLedger(s.home).read())!.map((entry) => entry.vmName)).toEqual([name]);
    expect(s.argvs().some((line) => line === `${TART} stop ${name}` || line === `${TART} delete ${name}`)).toBe(false);
    // Seen not running twice, a pause apart: now it has ended.
    s.mac.guestEnds(name);
    expect(await running).toMatchObject({ exitCode: null });
  });

  test("a guest's disk is deleted only after it was seen not running twice; where that cannot be seen, nothing is deleted", async () => {
    const { s, running, name } = await busy();
    // (The worker is stopping: the runner's own wait gives way, so every look below is the removal's.)
    s.stop.abort();
    expect(await running).toMatchObject({ exitCode: null, left: true });
    // Asked to remove while it runs: stopped first, then looked at twice, then deleted.
    const lines = () => s.argvs().filter((line) => line.includes(name) || line.includes(" list "));
    const from = lines().length;
    // The listing fails right after the stop: nothing is deleted.
    const run = s.mac.run.bind(s.mac);
    s.mac.run = async (argv, options) => {
      const result = await run(argv, options);
      if (argv[1] === "stop") s.mac.listAnswers.push("fail");
      return result;
    };
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: false, detail: "tart list did not answer the same twice, so nothing was deleted" });
    expect(s.argvs().some((line) => line === `${TART} delete ${name}`)).toBe(false);
    expect(s.mac.vms.has(name)).toBe(true);
    s.mac.run = run;
    // Now it can be seen: two listings, then the delete, then two more that no longer name it.
    const before = lines().length;
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    const after = lines().slice(before).map((line) => line.replace(`${TART} `, ""));
    expect(after).toEqual(["list --format json", "list --format json", "list --format json", `delete ${name}`, "list --format json", "list --format json"]);
    expect(from).toBeGreaterThan(0);
  });

  test("two removals of one guest asked for at once are made one after the other: neither takes the other's work for a listing that cannot be trusted", async () => {
    const { s, running, name } = await busy();
    s.stop.abort();
    expect(await running).toMatchObject({ exitCode: null, left: true });
    const play = s.mac.run.bind(s.mac);
    let deleting = null as (() => void) | null;
    let deletes = 0;
    /** Listings asked for while the first removal is held at its delete: only a second removal's. */
    let looks = null as number | null;
    s.mac.run = async (argv, options) => {
      if (argv[1] === "delete" && ++deletes === 1) {
        looks = 0;
        await new Promise<void>((resolve) => (deleting = resolve));
      }
      // A second removal beside the first has looked once and looks again: the first deletes between its two looks.
      else if (argv[1] === "list" && looks !== null && ++looks === 2) deleting?.();
      return play(argv, options);
    };
    // The first has stopped the guest, seen it stopped twice, and is about to delete it.
    const first = s.method.remove(RUNNER.id);
    await settle("the first removal is at its delete", () => deleting !== null);
    expect(s.mac.vms.get(name)).toMatchObject({ running: false });
    const second = s.method.remove(RUNNER.id);
    // All the time the second could need to begin beside it, were it to: what it reads first, read many times over.
    for (let i = 0; i < 50; i++) await createLedger(s.home).read();
    const beside = looks;
    looks = null;
    deleting!();
    expect(await first).toEqual({ removed: true });
    expect(await second).toEqual({ removed: true });
    expect(beside).toBe(0);
    expect(deletes).toBe(1);
    expect(s.mac.vms.has(name)).toBe(false);
    expect(await createLedger(s.home).read()).toEqual([]);
    // And one that failed does not hold up the next: each looks for itself.
    s.mac.run = play;
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
  });

  test("a removal that could not be made is not the answer of the one asked for after it: that one looks for itself", async () => {
    const { s, running, name } = await busy();
    s.stop.abort();
    expect(await running).toMatchObject({ exitCode: null, left: true });
    // Tart cannot stop it for the first; by the time the second begins, it can.
    const play = s.mac.run.bind(s.mac);
    let stops = 0;
    s.mac.run = async (argv, options) => {
      if (argv[1] !== "stop" || ++stops > 1) return play(argv, options);
      s.mac.failures.set(`${TART} stop`, "Error: the VM could not be stopped");
      return play(argv, options).finally(() => s.mac.failures.delete(`${TART} stop`));
    };
    // Whichever of the two begins first (each reads the ledger before it begins) is the one Tart refuses.
    const answers = await Promise.all([s.method.remove(RUNNER.id), s.method.remove(RUNNER.id)]);
    expect(answers.filter((answer) => !answer.removed)).toEqual([{ removed: false, detail: `the virtual machine ${name} is still running` }]);
    expect(answers.filter((answer) => answer.removed)).toEqual([{ removed: true }]);
    expect(s.mac.vms.has(name)).toBe(false);
  });

  test("another actor deletes the guest between a removal's two listings: it is looked at again, seen gone twice, and the answer is removed", async () => {
    const { s, running, name } = await busy();
    s.stop.abort();
    expect(await running).toMatchObject({ exitCode: null, left: true });
    // The owner's own hand (`tart delete`), or another process of this worker: just before the removal's third listing.
    const from = s.mac.tartCalls.length;
    let lists = 0;
    s.mac.beforeTart = (args) => {
      if (args[0] === "list" && ++lists === 3) s.mac.vms.delete(name);
    };
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    s.mac.beforeTart = null;
    // Listed, stopped, seen stopped, then gone: two more listings that agree. This worker deleted nothing itself.
    expect(s.mac.tartCalls.slice(from).map((call) => call.argv.slice(1).join(" "))).toEqual(["list --format json", `stop ${name}`, "list --format json", "list --format json", "list --format json", "list --format json"]);
    expect(await createLedger(s.home).read()).toEqual([]);
    expect(existsSync(guestLogPath(s.home, name))).toBe(false);
  });

  test("listings that never come to agree are not looked at for ever, and one Tart did not answer is never looked past: nothing is deleted, and the guest stays recorded", async () => {
    const { s, running, name } = await busy();
    s.stop.abort();
    expect(await running).toMatchObject({ exitCode: null, left: true });
    expect(await s.method.remove(OTHER.id)).toEqual({ removed: true });
    // Something keeps taking the stopped guest away and putting it back, at every listing.
    const vm = { ...s.mac.vms.get(name)!, running: false, listener: false };
    let from = s.mac.tartCalls.length;
    let lists = 0;
    s.mac.beforeTart = (args) => {
      if (args[0] !== "list") return;
      if (++lists % 2 === 1) s.mac.vms.set(name, vm);
      else s.mac.vms.delete(name);
    };
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: false, detail: "tart list did not answer the same twice, so nothing was deleted" });
    const made = () => s.mac.tartCalls.slice(from).map((call) => call.argv[1]);
    // The first listing, then three pairs: the one every removal makes and two more.
    expect(made()).toEqual(["list", "list", "list", "list", "list", "list", "list"]);
    expect((await createLedger(s.home).read())!.map((entry) => entry.vmName)).toEqual([name]);
    // A listing that was not answered: no second pair is asked for.
    s.mac.beforeTart = null;
    s.mac.vms.set(name, vm);
    s.mac.listAnswers = [JSON.stringify([{ Name: name, Running: false, State: "stopped" }]), "fail"];
    from = s.mac.tartCalls.length;
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: false, detail: "tart list did not answer the same twice, so nothing was deleted" });
    expect(made()).toEqual(["list", "list"]);
    expect(s.mac.vms.has(name)).toBe(true);
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
  });

  test("two processes remove one guest at the same moment — the service and the owner's command: both answer removed, and no machine that is not this worker's is touched", async () => {
    for (let round = 0; round < 5; round++) {
      const { s, running, name } = await busy();
      s.stop.abort();
      expect(await running).toMatchObject({ exitCode: null, left: true });
      // The owner's own machine, and one that is merely CALLED like a guest and is in nobody's record.
      const unrecorded = guestName("rnr_notthisworkers1");
      s.mac.placeVm("the-owners-own-vm", false);
      s.mac.placeVm(unrecorded, false);
      // Another process: its own queues and its own memory, the same Mac and the same files.
      const other = createTartMethod(s.context, s.options);
      const from = s.mac.tartCalls.length;
      // The second begins while the first is at one of its steps: a different one each round.
      let calls = 0;
      let second: Promise<{ removed: boolean; detail?: string }> | null = null;
      s.mac.beforeTart = () => {
        if (++calls === round + 1) second = other.remove(RUNNER.id);
      };
      const first = await s.method.remove(RUNNER.id);
      s.mac.beforeTart = null;
      expect([round, first, await second]).toEqual([round, { removed: true }, { removed: true }]);
      expect(s.mac.vms.has(name)).toBe(false);
      expect(await createLedger(s.home).read()).toEqual([]);
      const touched = s.mac.tartCalls.slice(from).map((call) => call.argv.slice(1));
      expect(touched.filter((args) => args[0] !== "list").every((args) => (args[0] === "stop" || args[0] === "delete") && args[1] === name)).toBe(true);
      expect([...s.mac.vms.keys()].sort()).toEqual([IMAGE, unrecorded, "the-owners-own-vm"].sort());
      expect(await other.remove("rnr_notthisworkers1")).toEqual({ removed: true });
      expect(s.mac.vms.has(unrecorded)).toBe(true);
    }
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
    await ledger.add({ vmName: "running-man-probe-old1", runnerId: null, hostId: "host_test", createdAt: s.state.now - PROBE_STALE_MS, startedAt: s.state.now - PROBE_STALE_MS });
    // A record of a guest that is no longer there.
    await ledger.add({ vmName: guestName("rnr_goneforgood001"), runnerId: "rnr_goneforgood001", hostId: "host_test", createdAt: 1, startedAt: 2 });
    await s.method.sweep!("start");
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(await ledger.read()).toEqual([]);
    // A guest this process is making ready is left alone by a sweep that runs meanwhile.
    let swept = true;
    const original = s.options.sleep;
    const method = createTartMethod(s.context, { ...s.options, sleep: async (ms) => (swept || ((swept = true), await method.sweep!("start")), original(ms)) });
    await method.measure({ offering: MACOS_OFFERING, imageRef: "ghcr.io/actions/actions-runner:latest", purpose: "check" });
    s.mac.bootExecs = 3;
    const held = reservations();
    const placed = (await method.place(held)) as { placement: Placement };
    const measurement = await method.measure({ offering: MACOS_OFFERING, imageRef: "ghcr.io/actions/actions-runner:latest", purpose: "launch" });
    swept = false;
    expect(await method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 })).toBeNull();
    expect(swept).toBe(true);
    expect(s.mac.running()).toEqual([guestName(RUNNER.id)]);
  });
});

describe("a test guest is never beside a guest that holds a runner (S1)", () => {
  const probeClones = (s: Awaited<ReturnType<typeof setup>>): number => s.argvs().filter((line) => line.includes(" clone ") && line.includes("running-man-probe-")).length;
  const unblockedStarts = (s: Awaited<ReturnType<typeof setup>>): number => s.mac.tartCalls.filter((call) => call.argv[1] === "run" && !call.argv.includes("--net-softnet-block=@host")).length;

  test("with a guest that holds a runner — idle or busy — no test guest is started, however old the test; the kind closes at 45 minutes, plainly, and opens again once the guest is gone", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    expect((await makeReady(s)).why).toBeNull();
    expect(probeClones(s)).toBe(1);
    const controls = unblockedStarts(s);
    // Half an hour on: a test would be made now, but a guest holds a runner. None is made; the last one stands.
    later(s, PROBE_AGAIN_MS + 1);
    const checked = await s.check();
    expect(probeClones(s)).toBe(1);
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached" });
    expect(s.logs.join("\n")).toContain("1 guest(s) of this Mac hold a runner, and a test guest is never started beside one");
    expect(await s.hold()).toBeNull();
    expect((await s.offered())[0]!.max).toBe(2);
    // 45 minutes: the places close. Not a fault: said as a test that is due and what is in its way, so that the
    // server takes back the guests without a job the way it always does. The owner's maximum is not touched.
    later(s, PROBE_CLOSE_MS - PROBE_AGAIN_MS);
    expect(await s.hold()).toEqual({ code: "test_pending", detail: MACOS_NOTES.guests_present });
    expect((await s.offered())[0]).toMatchObject({ max: 2, evidence: { hold: "test_pending", hold_detail: "guests_present" } });
    expect(MACOS_HOLDS.test_pending.sentence).toStartWith("Nothing is wrong");
    expect(await s.method.place(reservations())).toEqual({ refused: CLOSED_FOR_TEST });
    const clones = s.argvs().filter((line) => line.includes(" clone ")).length;
    expect((await makeReady(s, OTHER)).why).toBe(CLOSED_FOR_TEST);
    await s.check();
    // Past the bound of a test's age, still none: the guest that is here finishes first.
    later(s, PROBE_MAX_AGE_MS);
    await s.check();
    expect(await s.hold()).toEqual({ code: "test_pending", detail: MACOS_NOTES.guests_present });
    expect(s.argvs().filter((line) => line.includes(" clone ")).length).toBe(clones);
    expect(unblockedStarts(s)).toBe(controls);
    // The running guest was never touched for the sake of the test.
    expect(s.mac.running()).toEqual([guestName(RUNNER.id)]);
    // It is gone: the next check makes the test, and the kind is open again with its own maximum.
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    await s.check();
    expect(probeClones(s)).toBe(2);
    expect(await s.hold()).toBeNull();
    expect((await s.offered())[0]).toMatchObject({ max: 2 });
    expect(await s.method.place(reservations())).toMatchObject({ placement: {} });
  });

  test("a worker that starts while a guest of its Mac holds a runner makes no test: no guest without the block beside it", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    // A guest an earlier process of this worker left, with a runner in it.
    s.mac.placeVm(guestName(RUNNER.id));
    await createLedger(s.home).add({ vmName: guestName(RUNNER.id), runnerId: RUNNER.id, hostId: "host_test", createdAt: s.state.now - 1000, startedAt: s.state.now - 900 });
    const checked = await s.check();
    expect(probeClones(s)).toBe(0);
    expect(s.argvs().some((line) => line.includes(" run "))).toBe(false);
    expect(checked.facts.measured).toMatchObject({ hold: "test_pending", hold_detail: "guests_present", "sep.observed": "guests_present" });
    expect(checked.verdict.pass).toBe(false);
    expect((await s.offered())[0]).toMatchObject({ evidence: { hold: "test_pending", hold_detail: "guests_present" } });
    expect(await s.method.place(reservations())).toEqual({ refused: CLOSED_FOR_TEST });
  });

  test("every start without the block happens while the worker's record holds nothing but that test guest", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    const beside: string[][] = [];
    const run = s.mac.run.bind(s.mac);
    s.mac.run = async (argv, options) => {
      if (argv[1] === "run" && !argv.includes("--net-softnet-block=@host")) beside.push((await createLedger(s.home).read())!.filter((entry) => entry.runnerId !== null).map((entry) => entry.vmName));
      return run(argv, options);
    };
    await s.check();
    expect((await makeReady(s)).why).toBeNull();
    later(s, PROBE_MAX_AGE_MS + 1);
    await s.check();
    await s.method.remove(RUNNER.id);
    await s.check();
    expect(beside).toHaveLength(4);
    expect(beside.every((names) => names.length === 0)).toBe(true);
  });

  test("while a test is under way the kind's places are closed: no place, no guest made ready, no record written beside the test guest's", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    later(s, PROBE_AGAIN_MS + 1);
    const during: unknown[] = [];
    const run = s.mac.run.bind(s.mac);
    let asked = false;
    s.mac.run = async (argv, options) => {
      // In the middle of the second test: its guest is up without the block.
      if (!asked && argv.includes(PROBE) && argv.includes("send")) {
        asked = true;
        during.push(await s.method.place(reservations()));
        const measurement = await s.launchMeasure();
        during.push(await s.method.ready!({ runner: OTHER, hostId: "host_test", measurement, placement: { offering: MACOS_OFFERING, runnerId: OTHER.id } as Placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 }));
        during.push((await createLedger(s.home).read())!.map((entry) => entry.runnerId));
        during.push((await s.offered())[0]!.evidence.hold_detail);
      }
      return run(argv, options);
    };
    await s.check();
    expect(asked).toBe(true);
    expect(during).toEqual([{ refused: CLOSED_FOR_TEST }, CLOSED_FOR_TEST, [null], "test_under_way"]);
    expect(s.argvs().some((line) => line.includes(guestName(OTHER.id)))).toBe(false);
    // Over: open again.
    expect(await s.method.place(reservations())).toMatchObject({ placement: {} });
  });

  test("a guest is recorded between the look and the test's own record: the record itself refuses, and no test guest is made", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    const run = s.mac.run.bind(s.mac);
    let slipped = false;
    s.mac.run = async (argv, options) => {
      const answer = await run(argv, options);
      // The check has looked at the record and found it empty; before it writes its own, a guest is recorded
      // (by a launch of this worker, or by another process of it).
      if (!slipped && argv[1] === "list" && s.logs.length >= 0 && (await createLedger(s.home).read())!.length === 0 && s.mac.calls.filter((call) => call.argv[1] === "list").length >= 2) {
        slipped = true;
        s.mac.placeVm(guestName(OTHER.id));
        await createLedger(s.home).add({ vmName: guestName(OTHER.id), runnerId: OTHER.id, hostId: "host_test", createdAt: s.state.now, startedAt: s.state.now });
      }
      return answer;
    };
    const checked = await s.check();
    expect(slipped).toBe(true);
    expect(probeClones(s)).toBe(0);
    expect(unblockedStarts(s)).toBe(0);
    expect(checked.facts.measured).toMatchObject({ hold: "test_pending", "sep.observed": "guests_present" });
    expect((await createLedger(s.home).read())!.map((entry) => entry.runnerId)).toEqual([OTHER.id]);
    expect(s.mac.running()).toEqual([guestName(OTHER.id)]);
  });

  test("a test guest of another process of this Mac (the owner's own command) closes the places too, and is cleared once it cannot still be a test", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const other = createLedger(s.home);
    s.mac.placeVm("running-man-probe-theirs");
    await other.add({ vmName: "running-man-probe-theirs", runnerId: null, hostId: "host_test", createdAt: s.state.now, startedAt: s.state.now });
    expect(await s.method.place(reservations())).toEqual({ refused: CLOSED_FOR_TEST });
    expect((await makeReady(s)).why).toBe(CLOSED_FOR_TEST);
    // Made ready although the place was given before the test began: the record itself refuses, in one step.
    const measurement = await s.launchMeasure();
    expect(await s.method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: { offering: MACOS_OFFERING, runnerId: RUNNER.id } as Placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 })).toBe(CLOSED_FOR_TEST);
    expect(s.argvs().some((line) => line.includes(` clone ${IMAGE} ${guestName(RUNNER.id)}`))).toBe(false);
    // (As the loop does after a guest could not be made ready.)
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    expect(await s.hold()).toEqual({ code: "test_pending", detail: MACOS_NOTES.test_under_way });
    // And this worker makes no second test beside it, though it now needs one.
    await s.method.sweep!("wake");
    await s.check();
    expect(probeClones(s)).toBe(1);
    expect(s.logs.join("\n")).toContain("no test was made now: another one is under way on this Mac");
    // Old enough that no test can still be using it: removed at the next check, and a test is made.
    later(s, PROBE_STALE_MS);
    await s.check();
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(probeClones(s)).toBe(2);
    expect(await s.hold()).toBeNull();
  });
});

describe("the test tries after the guest's network works, and each way has its own control (S2, S5)", () => {
  test("the script shows the network to work first, then sends, waits, and sends again; only that counts as sent", () => {
    const live = PROBE.indexOf("github=reached; break");
    const first = PROBE.indexOf("\n  send_all\n", live);
    const pause = PROBE.indexOf(`sleep ${PROBE_PAUSE_S}`, first);
    const second = PROBE.indexOf("send_all", pause);
    const said = PROBE.indexOf("echo sent_live=1", second);
    expect([live, first, pause, second, said].every((at) => at > 0)).toBe(true);
    expect(live < first && first < pause && pause < second && second < said).toBe(true);
    // The network is given time to come up: tried six times, two seconds apart.
    expect(PROBE).toContain('while [ "$i" -lt 6 ]');
    // Each way is tried by a program named by its absolute path.
    expect(PROBE).toContain("/usr/bin/nc -6 -w 3 -G 3");
    expect(PROBE).toContain('/usr/bin/dig +time=3 +tries=1 +short "@$gw" github.com A');
    // The words are read from standard input and are in no argument.
    expect(PROBE).not.toMatch(/\$\{?word[^}"\s]*\}?[^\n]*(echo|>>)/);
  });

  test.each([
    ["github.com does not answer from the guest", (mac: FakeTartMac): void => void (mac.github = "not_reached"), "github_unreachable"],
    ["names do not resolve in the guest", (mac: FakeTartMac): void => void ((mac.dns = "failed"), (mac.github = "not_reached")), "guest_dns_unavailable"],
  ] as const)("%s under the block: a word that did not arrive proves nothing — 'not measured', and held for what there is to put right", async (_name, broke, code) => {
    const s = await setup(broke);
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.control": "reached", "sep.host": "not_measured", "sep.observed": "not_live" });
    expect((await s.hold())!.code).toBe(code);
    expect((await makeReady(s)).why).toContain(MACOS_HOLDS[code].sentence);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test.each([
    ["does not say that it sent after the network worked", (stdout: string) => stdout.replace("sent_live=1\n", ""), "not_sent"],
    ["says it sent only before the network worked", (stdout: string) => stdout.replace("sent_live=1", "sent_live=0"), "not_live"],
    ["says nothing of IPv6", (stdout: string) => stdout.replace(/v6_tried=\d\n/, ""), "not_sent"],
    ["says nothing of UDP", (stdout: string) => stdout.replace(/udp53=\w+\n/, ""), "not_sent"],
  ] as const)("the blocked start %s: 'not measured'", async (_name, change, observed) => {
    const s = await setup();
    const run = s.mac.run.bind(s.mac);
    s.mac.run = async (argv, options) => {
      const result = await run(argv, options);
      return argv.includes(PROBE) && argv.includes("full") ? { ...result, stdout: change(result.stdout) } : result;
    };
    expect((await s.check()).facts.measured).toMatchObject({ "sep.control": "reached", "sep.host": "not_measured", "sep.observed": observed });
    expect((await s.hold())!.code).toBe("host_block_not_measured");
  });

  test("a word that arrives under the block is a finding even where the guest's network never worked", async () => {
    const s = await setup((mac) => ((mac.github = "not_reached"), (mac.blockedWordArrives = true)));
    expect((await s.check()).facts.measured).toMatchObject({ "sep.host": "reached", "sep.observed": "arrived_blocked" });
    expect((await s.hold())!.code).toBe("host_reachable_from_guest");
  });

  test.each([
    ["no IPv6 gateway in the guest", {}, "not_measured", null],
    ["IPv6: control arrives, nothing with the block", { guestV6: GATEWAY6 }, "not_reached", null],
    ["IPv6: no control arrives", { guestV6: GATEWAY6, v6ControlArrives: false }, "not_measured", null],
    ["IPv6: a word arrives with the block", { guestV6: GATEWAY6, v6BlockedArrives: true }, "reached", "arrived_blocked_v6"],
    ["IPv6: a word arrives with the block, though no control did", { guestV6: GATEWAY6, v6BlockedArrives: true, v6ControlArrives: false }, "reached", "arrived_blocked_v6"],
    ["IPv6: the guest's gateway is on no link of this Mac", { guestV6: "fe80::dead:beef" }, "not_measured", null],
  ] as const)("%s: IPv6 reads %s", async (_name, change, v6, held) => {
    const s = await setup((mac) => Object.assign(mac, change));
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached", "sep.v6": v6 });
    expect(await s.hold()).toEqual(held === null ? null : { code: "host_reachable_from_guest", detail: MACOS_NOTES[held] });
    if (held !== null) expect((await makeReady(s)).why).toContain(MACOS_HOLDS.host_reachable_from_guest.sentence);
  });

  test.each([
    ["answered in the control, silent with the block", {}, "not_reached", null],
    ["silent in the control too", { udpControl: "silent" }, "not_measured", null],
    ["nothing to ask with", { udpControl: "unknown", udpBlocked: "unknown" }, "not_measured", null],
    ["answered with the block", { udpBlocked: "answered" }, "reached", "answered_blocked_udp53"],
    ["answered with the block, though not in the control", { udpBlocked: "answered", udpControl: "silent" }, "reached", "answered_blocked_udp53"],
  ] as const)("UDP port 53 at the gateway address, %s: %s", async (_name, change, udp, held) => {
    const s = await setup((mac) => Object.assign(mac, change));
    expect((await s.check()).facts.measured).toMatchObject({ "sep.host": "not_reached", "sep.udp53": udp });
    expect(await s.hold()).toEqual(held === null ? null : { code: "host_reachable_from_guest", detail: MACOS_NOTES[held] });
  });

  test("a Mac with more addresses than one test tries: how many were left out is said, and its own addresses read 'not measured'", async () => {
    const more = Array.from({ length: PROBE_OWN_ADDRESSES + 2 }, (_, index) => `10.9.0.${index + 1}`);
    const s = await setup((mac) => (mac.moreAddresses = more));
    const checked = await s.check();
    // The Mac's first address and nine more: eight tried, three not.
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached", "sep.own": "not_measured:3" });
    expect(s.logs.join("\n")).toContain(`this Mac has ${more.length + 1} IPv4 addresses; one test tries ${PROBE_OWN_ADDRESSES}, so 3 were not tried`);
    const probe = s.mac.tartCalls.find((call) => call.argv.includes(PROBE))!;
    expect(probe.argv.slice(10)).toHaveLength(PROBE_OWN_ADDRESSES);
    // Even with every control arrived, "not reached" is not said of addresses of which some were not tried.
    expect(checked.facts.measured!["sep.own"]).not.toBe("not_reached");
  });

  test("the address the guest has for its gateway is not one of this Mac's: nowhere to listen for the word, so 'not measured'", async () => {
    const s = await setup((mac) => (mac.guestGateway = "10.77.0.1"));
    expect((await s.check()).facts.measured).toMatchObject({ "sep.host": "not_measured", "sep.observed": "gateway_not_ours" });
    expect(await s.hold()).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES.gateway_not_ours });
    expect(s.mac.bound).toEqual([]);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test("the listeners are on the addresses under test and no other, and open only while the script runs (N10)", async () => {
    const s = await setup((mac) => (mac.guestV6 = GATEWAY6));
    const open: Array<[string, number]> = [];
    const run = s.mac.run.bind(s.mac);
    s.mac.run = async (argv, options) => {
      if (argv[0] === TART) open.push([argv.includes(PROBE) ? "probe" : argv[1]!, s.mac.listeners]);
      return run(argv, options);
    };
    await s.check();
    // Three starts; in each: the gateway address, the Mac's own address, and its IPv6 address on the guest's link.
    expect(s.mac.bound).toEqual([GATEWAY, LAN_ADDRESS, `${GATEWAY6}%bridge100`, GATEWAY, LAN_ADDRESS, `${GATEWAY6}%bridge100`, GATEWAY, LAN_ADDRESS, `${GATEWAY6}%bridge100`]);
    expect(s.mac.bound).not.toContain("0.0.0.0");
    expect(s.mac.bound).not.toContain("::");
    for (const [what, listening] of open) expect(listening, what).toBe(what === "probe" ? 3 : 0);
    expect(open.filter(([what]) => what === "probe")).toHaveLength(3);
    expect(s.mac.listeners).toBe(0);
  });

  test("an address that cannot be listened on: IPv4 is 'not measured' and nothing stays open; IPv6 alone only leaves IPv6 unmeasured", async () => {
    const four = await setup((mac) => mac.unlistenable.add(LAN_ADDRESS));
    expect((await four.check()).facts.measured).toMatchObject({ "sep.host": "not_measured", "sep.observed": "cannot_listen" });
    expect(four.mac.listeners).toBe(0);
    const six = await setup((mac) => ((mac.guestV6 = GATEWAY6), mac.unlistenable.add(`${GATEWAY6}%bridge100`)));
    expect((await six.check()).facts.measured).toMatchObject({ "sep.host": "not_reached", "sep.v6": "not_measured" });
    expect(six.mac.listeners).toBe(0);
  });
});

describe("no tart call is waited for without a bound (S3)", () => {
  test("every shape of call has a stated bound", () => {
    expect(TART_BOUNDS_MS).toEqual({ version: 10_000, list: 20_000, get: 20_000, clone: 180_000, run: 20_000, stop: 45_000, delete: 60_000, measure: 20_000, job: 15_000, launcher: 60_000, probe: 150_000 });
  });

  async function guest() {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const made = await makeReady(s);
    const running = s.method.run({ runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET });
    await settle("the guest is listed", async () => (await s.method.list())!.length > 0);
    // The runner's own wait gives way (the worker is stopping; the guest goes on). From here on every call to Tart
    // and every wait is the test's own: that wait looks at Tart and moves this Mac's clocks for as long as it runs,
    // by how busy the machine under the test is — which would decide when a quiet period is over.
    s.stop.abort();
    expect(await running).toMatchObject({ exitCode: null, left: true });
    return { s, name: guestName(RUNNER.id) };
  }

  test("a guest whose agent is frozen: whether a job runs is 'unknown' — never 'none' — within the bound, and it is not asked again for five minutes", async () => {
    const { s, name } = await guest();
    s.mac.jobs.add(name);
    s.mac.hangs.add(`exec ${name}`);
    const asked = () => s.mac.tartCalls.filter((call) => call.argv[1] === "exec" && call.argv.includes(JOB)).length;
    const before = asked();
    // The one question runs out of its own bound, and of no other: that is all the worker was held for.
    expect(await s.runOut(s.method.job(name))).toBe("unknown");
    expect(s.ranOut).toEqual([TART_BOUNDS_MS.job]);
    expect(s.logs.filter((line) => line.includes("did not answer within"))).toEqual(["macOS guests: `tart job` did not answer within 15 s; it was stopped, and counts as no answer."]);
    expect(asked()).toBe(before + 1);
    // Asked again at once: answered without asking the guest, so the worker is not held a second time.
    for (let i = 0; i < 3; i++) expect(await s.method.job(name)).toBe("unknown");
    expect(asked()).toBe(before + 1);
    expect(s.ranOut).toEqual([TART_BOUNDS_MS.job]);
    // What does not need the guest's agent still works: it is listed, and it can be taken down.
    expect(await s.method.list(RUNNER.id)).toEqual([{ runnerId: RUNNER.id, containerId: name, state: "running", hostLabel: "host_test" }]);
    // Five minutes on it is asked once more; it answers now.
    later(s, AGENT_QUIET_MS);
    s.mac.hangs.clear();
    expect(await s.method.job(name)).toBe("running");
    s.mac.hangs.add(`exec ${name}`);
    expect(await s.runOut(s.method.job(name))).toBe("unknown");
    expect(s.ranOut).toEqual([TART_BOUNDS_MS.job, TART_BOUNDS_MS.job]);
    // Taken down by Tart itself, confirmed on two listings: no word of the guest's is needed for it.
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test.each([
    ["list", "tart list did not answer"],
    ["stop", "tart list did not answer the same twice, so nothing was deleted"],
    ["delete", `the virtual machine ${guestName(RUNNER.id)} is still present`],
  ] as const)("tart %s never returns: it is given up at its own bound, nothing is called removed, nothing is deleted unseen, and Tart is not asked again while it is silent", async (hung, said) => {
    const { s, name } = await guest();
    s.mac.hangs.add(hung);
    const ofTart = () => s.argvs().map((line) => line.replace(`${TART} `, "").replace(` ${name}`, "").replace(" --format json", ""));
    const from = ofTart().length;
    // Held for the bound of the one call that did not return, and for nothing after it.
    expect(await s.runOut(s.method.remove(RUNNER.id))).toEqual({ removed: false, detail: said });
    expect(s.ranOut).toEqual([TART_BOUNDS_MS[hung]]);
    expect(s.logs.filter((line) => line.includes("did not answer within"))).toEqual([`macOS guests: \`tart ${hung}\` did not answer within ${TART_BOUNDS_MS[hung] / 1000} s; it was stopped, and counts as no answer.`]);
    // What was asked of Tart, to the call: everything up to the one that never returned, and nothing after it.
    expect(ofTart().slice(from)).toEqual({ list: ["list"], stop: ["list", "stop"], delete: ["list", "stop", "list", "list", "delete"] }[hung]);
    expect(s.mac.vms.has(name)).toBe(true);
    expect((await createLedger(s.home).read())!.map((entry) => entry.vmName)).toEqual([name]);
    // While Tart is silent it is not asked again and again: "no answer" at once, with no call made and no bound begun.
    const calls = ofTart().length;
    expect(await s.method.list()).toBeNull();
    expect((await s.method.remove(RUNNER.id)).removed).toBe(false);
    expect(ofTart().length).toBe(calls);
    expect(s.ranOut).toEqual([TART_BOUNDS_MS[hung]]);
    // Still silent just before the minute is over.
    later(s, TART_QUIET_MS - 5_000);
    expect((await s.method.remove(RUNNER.id)).removed).toBe(false);
    expect(ofTart().length).toBe(calls);
    // It answers again: a minute on it is asked, and the guest is removed.
    s.mac.hangs.clear();
    later(s, 5_000);
    expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
  });

  test("a clone or a start that never returns: no guest is called ready, and what was begun is removed", async () => {
    for (const hung of [`clone ${IMAGE} ${guestName(RUNNER.id)}`, `exec ${guestName(RUNNER.id)}`]) {
      const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
      await s.check();
      s.mac.hangs.add(hung);
      const made = await s.runOut(makeReady(s));
      expect(made.why, hung).not.toBeNull();
      // Given up at the bound of the call that did not return: the clone's once, or the question to the guest's each time it was asked.
      expect(s.ranOut.length, hung).toBeGreaterThan(0);
      expect([...new Set(s.ranOut)], hung).toEqual([hung.startsWith("clone") ? TART_BOUNDS_MS.clone : TART_BOUNDS_MS.measure]);
      expect(s.mac.launched).toEqual([]);
      s.mac.hangs.clear();
      later(s, TART_QUIET_MS);
      expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
      expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    }
  });

  test("the test script never returns in a test guest: the finding is 'not measured', the guest is removed, and no listener stays open", async () => {
    const s = await setup();
    s.mac.hangs.add("exec -i");
    const checked = await s.runOut(s.check());
    expect([...new Set(s.ranOut)]).toEqual([TART_BOUNDS_MS.probe]);
    expect(checked.facts.measured!["sep.host"]).toBe("not_measured");
    expect((await s.hold())!.code).toBe("host_block_not_measured");
    expect(s.mac.listeners).toBe(0);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE]);
    expect(await createLedger(s.home).read()).toEqual([]);
  });

  test("the launcher never returns: the runner is not called started", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const made = await makeReady(s);
    s.mac.hangs.add("exec -i");
    const ran = await s.runOut(s.method.run({ runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET }).catch((error: unknown) => String(error)));
    expect(s.ranOut).toEqual([TART_BOUNDS_MS.launcher]);
    expect(JSON.stringify(ran)).toContain("did not answer in time");
    expect(JSON.stringify(ran)).not.toContain(SECRET);
    expect(s.everywhere()).not.toContain(SECRET.slice(0, 20) + "\n");
  });

  test("a timeout reads as exit 124 from the one door every call goes through, and the program is told to stop", async () => {
    const s = await setup();
    const signals: AbortSignal[] = [];
    const run = s.mac.run.bind(s.mac);
    s.mac.run = async (argv, options) => {
      if (argv[0] === TART && options?.signal) signals.push(options.signal);
      return run(argv, options);
    };
    s.mac.hangs.add("list");
    const call = createTart(s.mac, () => {}, {}, undefined, () => s.state.mono, s.options.timer);
    const config = { tart: TART, softnetDir: SOFTNET_DIR, tartHome: `${s.home}/.tart`, image: IMAGE };
    expect(await s.runOut(call(config, ["list", "--format", "json"]))).toEqual({ exitCode: TIMED_OUT, stdout: "", stderr: "" });
    expect(s.ranOut).toEqual([TART_BOUNDS_MS.list]);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
    // Every call of the method carries such a signal.
    s.mac.hangs.clear();
    await s.check();
    expect(signals.length).toBeGreaterThan(10);
    expect(signals.length).toBe(s.mac.tartCalls.length);
    expect(signals.slice(1).every((signal) => !signal.aborted)).toBe(true);
  });
});

describe("Tart is asked about the directory the image was measured in (S4)", () => {
  test("two Tart homes: every call is given the one that was recorded, whatever the worker's own environment says", async () => {
    const s = await setup();
    // The worker's own environment names another home: a shell's, where the service was not started from.
    (s.context.env as Record<string, string>).TART_HOME = "/Users/owner/another-tart-home";
    await s.check();
    expect((await makeReady(s)).why).toBeNull();
    expect(s.mac.tartCalls.length).toBeGreaterThan(10);
    for (const call of s.mac.tartCalls) expect(call.env?.TART_HOME).toBe(`${s.home}/.tart`);
    // The image's files were read in that same directory.
    for (const call of s.mac.calls.filter((made) => ["/usr/bin/shasum", "/usr/bin/stat", "/bin/sh"].includes(made.argv[0]!) && !made.argv.at(-1)!.endsWith("/softnet"))) expect(call.argv.at(-1)).toStartWith(`${s.home}/.tart/vms/${IMAGE}/`);
  });

  test("an image that is in another Tart home than the recorded one is not this kind's image: held, and nothing is cloned from it", async () => {
    const s = await setup();
    // Tart really keeps its machines elsewhere; what was recorded points at a directory without the image.
    s.mac.tartHome = "/Users/owner/the-real-tart-home";
    await s.check();
    expect((await s.hold())!.code).toBe("image_missing");
    expect(s.argvs().some((line) => line.includes(" clone "))).toBe(false);
    expect((await makeReady(s)).why).not.toBeNull();
  });
});

describe("what a test was made with (N2, N3)", () => {
  test.each([
    ["Tart is another version", (mac: FakeTartMac): void => void (mac.tartVersion = "2.44.0")],
    ["the softnet program is another file", (mac: FakeTartMac): void => void (mac.softnetSeed = "softnet-after-an-update")],
  ] as const)("%s: the test made before no longer counts, at the launch itself, and is made again", async (_name, change) => {
    const s = await setup();
    await s.check();
    expect(await s.hold()).toBeNull();
    const placed = await s.method.place(reservations());
    change(s.mac);
    expect(await s.hold()).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES.no_probe_yet });
    expect(await s.method.place(reservations())).toMatchObject({ refused: expect.stringContaining(MACOS_NOTES.no_probe_yet) });
    // A place given before the change does not carry the old test over.
    const measurement = await s.launchMeasure();
    const why = await s.method.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: (placed as { placement: Placement }).placement, stopped: s.stop.signal, deadline: s.state.now + 600_000 });
    expect(why).toContain(MACOS_NOTES.no_probe_yet);
    expect(s.argvs().some((line) => line.includes(guestName(RUNNER.id)))).toBe(false);
    await s.check();
    expect(s.argvs().filter((line) => line.includes(" clone ") && line.includes("running-man-probe-")).length).toBe(2);
    expect(await s.hold()).toBeNull();
  });

  test("the flags a guest is started with are part of what a test stands for", async () => {
    const s = await setup();
    await s.check();
    const basisOf = (flags: readonly string[]) => createHash("sha256").update(JSON.stringify(flags)).digest("hex");
    // Both sets of flags are constants of the build; that they are in the digest is what keeps a test of one build from counting for another.
    expect(basisOf(RUN_FLAGS)).not.toBe(basisOf(CONTROL_FLAGS));
    expect(readFileSync(new URL("./tart-vm.ts", import.meta.url), "utf8")).toContain("JSON.stringify([imageDigest, tartVersion, softnetHash, config.tart, config.softnetDir, config.tartHome, RUN_FLAGS, CONTROL_FLAGS])");
  });

  test("the fingerprint is of exactly: config.json, nvram.bin, the disk's size and time of change, and the first and last MiB of the disk", async () => {
    const s = await setup();
    const before = await s.method.imageId!("");
    expect(before).toMatch(/^sha256:[0-9a-f]{64}$/);
    const read = s.mac.calls.filter((call) => call.argv.some((part) => part.includes(`/vms/${IMAGE}/`))).map((call) => call.argv.join(" ").replaceAll(`${s.home}/.tart/vms/${IMAGE}`, "IMG"));
    expect([...new Set(read)]).toEqual(["/usr/bin/shasum -a 256 IMG/config.json IMG/nvram.bin", "/usr/bin/stat -f %z.%m IMG/disk.img", `/bin/sh -c ${DISK_ENDS} sh IMG/disk.img`]);
    // The ends of the disk are read, a MiB each; nothing reads the whole of it.
    expect(DISK_ENDS).toBe('/usr/bin/head -c 1048576 "$1" | /usr/bin/shasum -a 256 && /usr/bin/tail -c 1048576 "$1" | /usr/bin/shasum -a 256');
    // A disk whose first or last MiB changed while its size and time of change are as they were is another image.
    await s.check();
    s.mac.diskEndsSeed = "partition-table-rewritten";
    expect(await s.method.imageId!("")).not.toBe(before);
    expect((await s.hold())!.code).toBe("image_changed");
    expect((await makeReady(s)).why).toContain(MACOS_HOLDS.image_changed.sentence);
    expect(s.argvs().some((line) => line.includes(guestName(RUNNER.id)))).toBe(false);
  });

  test("the ends of the disk cannot be read: no fingerprint at all, never one without them", async () => {
    const s = await setup((mac) => mac.failures.set("sh -c", "head: disk.img: Permission denied"));
    expect(await s.method.imageId!("")).toBeNull();
    expect(await s.hold()).toEqual({ code: "image_changed", detail: MACOS_NOTES.image_files_unreadable });
  });
});

describe("the record of this Mac's guests is written by more than one process (N1)", () => {
  const entry = (n: number): { vmName: string; runnerId: string; hostId: string; createdAt: number; startedAt: null } => {
    const runnerId = `rnr_ledgerwriter${String(n).padStart(3, "0")}`;
    return { vmName: guestName(runnerId), runnerId, hostId: "host_test", createdAt: n, startedAt: null };
  };

  test("two writers at once lose nothing: each change is read, made and written as one step under a lock file", async () => {
    const s = await setup();
    // As two processes are: each with its own queue, sharing only the file.
    const [one, two] = [createLedger(s.home), createLedger(s.home)];
    await Promise.all(Array.from({ length: 40 }, (_, n) => (n % 2 === 0 ? one : two).add(entry(n))));
    expect((await one.read())!.map((made) => made.createdAt).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, n) => n));
    await Promise.all(Array.from({ length: 40 }, (_, n) => (n % 2 === 0 ? two : one).remove(entry(n).vmName)));
    expect(await two.read()).toEqual([]);
    expect(existsSync(`${ledgerPath(s.home)}.lock`)).toBe(false);
  });

  test("a guest for a runner and a test guest, recorded at the same moment by two processes: exactly one of them is", async () => {
    for (let round = 0; round < 10; round++) {
      const s = await setup();
      const [service, command] = [createLedger(s.home), createLedger(s.home)];
      const results = await Promise.all([
        service.add(entry(1), (entries) => entries.some((made) => made.runnerId === null)),
        command.add({ vmName: "running-man-probe-x", runnerId: null, hostId: "host_test", createdAt: 1, startedAt: null }, (entries) => entries.length > 0),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await service.read()).toHaveLength(1);
    }
  });

  test("a lock a dead process left is taken over once it is stale; a held one is waited for, and never ignored", async () => {
    const s = await setup();
    const ledger = createLedger(s.home);
    await ledger.add(entry(1));
    const lock = `${ledgerPath(s.home)}.lock`;
    writeFileSync(lock, "");
    utimesSync(lock, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    expect(await ledger.add(entry(2))).toBe(true);
    expect(await ledger.read()).toHaveLength(2);
    // Held now by another process: the change waits for it, and is made the moment it is given back.
    writeFileSync(lock, "");
    let done = false;
    const waiting = ledger.add(entry(3)).then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(done).toBe(false);
    rmSync(lock);
    await waiting;
    expect(await ledger.read()).toHaveLength(3);
  });

  test("a record whose name is not the one its runner's guest has is not read as the worker's at all (never a name to stop or delete)", async () => {
    const s = await setup();
    s.mac.placeVm("someone-elses-vm");
    for (const vms of [
      [{ vmName: "someone-elses-vm", runnerId: RUNNER.id, hostId: null, createdAt: 1, startedAt: 2 }],
      [{ vmName: guestName(OTHER.id), runnerId: RUNNER.id, hostId: null, createdAt: 1, startedAt: 2 }],
      [{ vmName: IMAGE, runnerId: null, hostId: null, createdAt: 1, startedAt: 2 }],
    ]) {
      writeFileSync(ledgerPath(s.home), JSON.stringify({ vms }));
      expect(await createLedger(s.home).read(), vms[0]!.vmName).toBeNull();
      expect(await s.method.list()).toBeNull();
      expect((await s.method.remove(RUNNER.id)).removed).toBe(false);
      await s.method.sweep!("start");
    }
    expect(s.argvs().some((line) => line.includes(" stop ") || line.includes(" delete "))).toBe(false);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE, "someone-elses-vm"]);
  });
});

describe("controls that nothing else would notice missing", () => {
  test("a command that is not one of the worker's tart commands is never run: an image name no tart command of this worker may carry stops every call", async () => {
    // The recorded image is a name outside the shape the allow list knows: nothing may be run with it.
    const s = await setup();
    const recorded = await fakeConfig(s.mac, s.home);
    const method = createTartMethod(s.context, { ...s.options, config: async () => ({ state: "set" as const, config: { ...recorded, image: "--help; rm -rf" } }) });
    const before = s.mac.tartCalls.length;
    await method.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "check" });
    await method.offerings({ host: s.host, engine: ENGINE });
    await method.list();
    // Not one call reaches Tart: the first the method would make is already refused.
    expect(s.mac.tartCalls.slice(before)).toEqual([]);
    expect(s.logs.join("\n")).toContain("Refused: not one of the tart commands this worker may run (--version).");
    // And the door itself, asked directly for what is not on the list: exit 126, and the program is not started.
    const call = createTart(s.mac, (line) => s.logs.push(line), {});
    const config = { tart: TART, softnetDir: SOFTNET_DIR, tartHome: `${s.home}/.tart`, image: IMAGE };
    const count = s.mac.tartCalls.length;
    for (const args of [["delete", IMAGE], ["delete", "someone-elses-vm"], ["stop", IMAGE], ["run", IMAGE], ["push", IMAGE, "ghcr.io/x/y"], ["set", IMAGE, "--memory", "1"], ["exec", guestName(RUNNER.id), "/bin/bash", "-c", "echo hi"], ["run", guestName(RUNNER.id), "--net-bridged=en0"], ["clone", IMAGE, "any-name"], ["prune"], ["login", "ghcr.io"]]) {
      expect(await call(config, args), args.join(" ")).toEqual({ exitCode: 126, stdout: "", stderr: "" });
    }
    expect(s.mac.tartCalls.length).toBe(count);
  });

  test("with no test made at all, no place is given and no guest is made — whatever else is in order", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    // Everything measured, and nothing tested: `place` alone must refuse.
    const placed = await s.method.place(reservations());
    expect(placed).toEqual({ refused: `${MACOS_HOLDS.host_block_not_measured.sentence} ${MACOS_NOTES.no_probe_yet}` });
    expect(s.argvs().some((line) => line.includes(" clone ") || line.includes(" run "))).toBe(false);
  });

  test("a runner's guest that runs is never swept, whatever the record says of it", async () => {
    const s = await setup();
    const name = guestName(RUNNER.id);
    // Running, though the record never came to say it was started (the worker ended between the two).
    s.mac.placeVm(name, true);
    await createLedger(s.home).add({ vmName: name, runnerId: RUNNER.id, hostId: "host_test", createdAt: s.state.now - 86_400_000, startedAt: null });
    for (const cause of ["start", "wake", "reconnect"] as const) await s.method.sweep!(cause as never);
    expect(s.mac.running()).toEqual([name]);
    expect(s.argvs().some((line) => line.includes(" stop ") || line.includes(" delete "))).toBe(false);
    expect(await createLedger(s.home).read()).toHaveLength(1);
  });

  test("a machine that already has the name a guest would be given is not the worker's: no guest is made, nothing is recorded, and it is never stopped or deleted (N11)", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const name = guestName(RUNNER.id);
    for (const running of [true, false]) {
      s.mac.placeVm(name, running);
      const made = await makeReady(s);
      expect(made.why).toBe(MACOS_NOTES.name_taken);
      expect(await createLedger(s.home).read()).toEqual([]);
      // Whatever is asked of the worker about that runner afterwards, the machine is not its own.
      expect(await s.method.remove(RUNNER.id)).toEqual({ removed: true });
      await s.method.removeInstance(name);
      await s.method.sweep!("start");
      expect(s.mac.vms.get(name)?.running).toBe(running);
      s.mac.vms.delete(name);
    }
    expect(s.argvs().some((line) => line.includes(` stop ${name}`) || line.includes(` delete ${name}`) || line.includes(` clone ${IMAGE} ${name}`))).toBe(false);
    // The same for a test guest's name.
    later(s, PROBE_MAX_AGE_MS + 1);
    const probeName = `running-man-probe-${s.state.now.toString(36)}`;
    s.mac.placeVm(probeName);
    const checked = await s.check();
    expect(checked.facts.measured).toMatchObject({ "sep.observed": "name_taken" });
    expect(s.mac.running()).toEqual([probeName]);
    expect(s.argvs().some((line) => line.includes(` stop ${probeName}`) || line.includes(` delete ${probeName}`))).toBe(false);
    expect(await createLedger(s.home).read()).toEqual([]);
  });

  test("the stand-in is as strict as Tart where it is cheap: an option it does not know, a clone onto a name that exists, a delete of a running machine", async () => {
    const s = await setup();
    const tart = (...args: string[]) => s.mac.run([TART, ...args], { env: { TART_HOME: `${s.home}/.tart` } });
    s.mac.placeVm("running-man-rnr_standinstrict01");
    expect((await tart("clone", IMAGE, "running-man-rnr_standinstrict01")).exitCode).not.toBe(0);
    expect((await tart("delete", "running-man-rnr_standinstrict01")).exitCode).not.toBe(0);
    expect(s.mac.vms.has("running-man-rnr_standinstrict01")).toBe(true);
    s.mac.placeVm("running-man-rnr_standinstrict02", false);
    await s.mac.run([TART, "run", "running-man-rnr_standinstrict02", "--no-graphics", "--net-bridged=en0"], { env: { TART_HOME: `${s.home}/.tart` }, detached: { log: "/dev/null" } });
    expect(s.mac.vms.get("running-man-rnr_standinstrict02")!.running).toBe(false);
    // The system's programs only by their absolute paths.
    expect((await s.mac.run(["shasum", "-a", "256", "x"])).exitCode).toBe(127);
    expect((await s.mac.run(["df", "-k", "/"])).exitCode).toBe(127);
  });
});

describe("every command line this method ever sends", () => {
  test("is one of a short list; nothing is installed, no sudo is used on the Mac, no setting is changed", async () => {
    const s = await setup((mac) => (mac.physicalBytes = 64 * GIB));
    await s.check();
    const made = await makeReady(s);
    const running = s.method.run({ runner: RUNNER, hostId: "host_test", measurement: made.measurement as Measurement, placement: made.placement!, jitConfig: SECRET });
    await settle("the guest is listed", async () => (await s.method.list())!.length > 0);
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
      /^exec -i running-man-probe-[a-z0-9]+ \/bin\/bash -c PROBE probe (full|send) \d+( \d{1,3}(\.\d{1,3}){3})*$/,
      /^exec running-man-rnr_[A-Za-z0-9_-]+ \/bin\/bash -c JOB$/,
      new RegExp(`^stop ${guest}$`),
      new RegExp(`^delete ${guest}$`),
    ];
    for (const call of s.mac.tartCalls) {
      expect(call.argv[0]).toBe(TART);
      const line = call.argv.slice(1).map((part) => (part === MEASURE ? "MEASURE" : part === LAUNCHER ? "LAUNCHER" : part === PROBE ? "PROBE" : part === JOB ? "JOB" : part)).join(" ");
      expect(allowed.some((pattern) => pattern.test(line)), line).toBe(true);
      // Softnet's directory first on the path, and nothing of the owner's images pruned behind their back.
      // Softnet's directory first on the path, Tart's own directory as it was recorded, nothing of the owner's images
      // pruned behind their back, whose account it is — and that is ALL of its environment.
      expect(call.env).toEqual({ PATH: `${SOFTNET_DIR}:/usr/bin:/bin:/usr/sbin:/sbin`, TART_HOME: `${s.home}/.tart`, TART_NO_AUTO_PRUNE: "1", HOME: "/Users/owner", USER: "owner" });
      expect(call.envOnly).toBe(true);
    }
    const programs = new Set(s.mac.calls.map((call) => call.argv[0]));
    for (const program of programs) expect(["docker", "uname", "sysctl", "ioreg", "sw_vers", "hostname", "/bin/test", "/usr/bin/shasum", "/usr/bin/stat", "/bin/df", "/usr/bin/tail", "/usr/sbin/sysctl", "/bin/sh", TART], program).toContain(program!);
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

  test("a listing in a shape this release does not know is not read at all: never as 'nothing is there', never as 'stopped'", () => {
    // Empty output is not an empty list.
    expect(parseVms("")).toBeNull();
    expect(parseVms("null")).toBeNull();
    expect(parseVms("[]")).toEqual([]);
    const good = { Source: "local", Name: "a", Running: true, State: "running" };
    for (const entry of [
      {},
      "a",
      null,
      [good],
      { ...good, Name: undefined },
      { ...good, Name: "" },
      { ...good, Name: 7 },
      { ...good, Source: 7 },
      // Whether it runs is not said, or said two ways.
      { Source: "local", Name: "a" },
      { Source: "local", Name: "a", Running: "true" },
      { Source: "local", Name: "a", Running: true, State: "stopped" },
      { Source: "local", Name: "a", Running: false, State: "running" },
    ]) {
      expect(parseVms(JSON.stringify([good, entry])), JSON.stringify(entry)).toBeNull();
    }
    expect(parseVms(JSON.stringify([good, { Source: "local", Name: "b", State: "hibernating" }]))).toBeNull();
    // A further field says nothing about whether it runs; Tart's third state is not running.
    expect(parseVms(JSON.stringify([{ ...good, Arch: "arm64" }, { Source: "local", Name: "b", State: "suspended" }]))).toEqual([{ name: "a", running: true }, { name: "b", running: false }]);
  });
});
