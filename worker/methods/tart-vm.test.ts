/**
 * The `tart-vm` launch method against a scripted stand-in for `tart` (worker/testing-tart.ts). Every `tart`
 * call goes through the injected command runner; nothing here is a virtual machine, and no test waits.
 * What a real Mac does is the by-hand checklist's (specs/005-macos-jobs/evidence/acceptance-tart-mac.md).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { GUEST_CEILING, MACOS_HOLDS, MACOS_NOTES, MACOS_OFFERING, macosHold, memoryRule, engineShare, PROBE_AGAIN_MS, PROBE_MAX_AGE_MS, READY_BOUND_MS } from "../../shared/macos";
import { parseOffering } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import type { Measurement, Placement, Reservations } from "../method";
import { directory } from "../state";
import { CONTROL_LINE, FakeTartMac, IMAGE, RUN_LINE, SOFTNET_DIR, TART, fakeConfig, tartContext, turn } from "../testing-tart";
import { guestLogPath, guestName, ledgerPath, createLedger } from "./tart-config";
import { JOB, LAUNCHER, MEASURE, PROBE } from "./tart-scripts";
import { CONTROL_FLAGS, createTartMethod, parseVms, RUN_FLAGS, startFailure } from "./tart-vm";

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
  const everywhere = () => [mac.calls.map((call) => call.argv.join(" ")).join("\n"), t.logs.join("\n"), existsSync(ledgerPath(t.home)) ? readFileSync(ledgerPath(t.home), "utf8") : ""].join("\n");
  return { mac, ...t, method, host, offered, hold, check, launchMeasure, everywhere, argvs: () => mac.argvs() };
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
    expect((await reached.check()).facts.measured).toMatchObject({ "sep.host": "reached", "sep.own": "reached", "sep.observed": "arrived_blocked_own" });
    expect(await reached.hold()).toEqual({ code: "host_reachable_from_guest", detail: MACOS_NOTES.arrived_blocked_own });
  });

  test("the words are the standard input of the command, one for each address and start; only a mode, a port and addresses of a checked shape are on its command line", async () => {
    const s = await setup();
    await s.check();
    const probes = s.mac.tartCalls.filter((call) => call.argv.includes(PROBE));
    expect(probes).toHaveLength(3);
    const words: string[] = [];
    for (const call of probes) {
      expect(call.stdin).toMatch(/^([0-9a-f]{32}\n){2}$/);
      for (const word of call.stdin!.trim().split("\n")) {
        expect(call.argv.join(" ")).not.toContain(word);
        words.push(word);
      }
      expect(call.argv.slice(0, 6)).toEqual([TART, "exec", "-i", call.argv[3]!, "/bin/bash", "-c"]);
      expect(call.argv.slice(7, 10)).toEqual(["probe", call === probes[1] ? "full" : "send", "49152"]);
      expect(call.argv.slice(10)).toEqual(["192.168.1.20"]);
    }
    // No word is used twice: an arrival says which start and which address it was.
    expect(new Set(words).size).toBe(6);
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
    s.state.mono += PROBE_AGAIN_MS - 5 * 60_000;
    await s.check();
    expect(tests()).toBe(1);
    // The wall clock set back years does not make it younger, and set forward does not make it older.
    s.state.now -= 5 * 365 * 86_400_000;
    expect(await s.hold()).toBeNull();
    s.state.now += 10 * 365 * 86_400_000;
    expect(await s.hold()).toBeNull();
    // Just short of the bound a guest is still started on it …
    s.state.mono += PROBE_MAX_AGE_MS - PROBE_AGAIN_MS;
    const stillYoung = await makeReady(s);
    expect(stillYoung.why).toBeNull();
    // … and at the bound none is: the kind is held, and the launch itself refuses.
    s.state.mono += 10 * 60_000;
    expect(await s.hold()).toEqual({ code: "host_block_not_measured", detail: MACOS_NOTES.probe_too_old });
    const starts = s.argvs().filter((line) => line.includes(" clone ")).length;
    expect(await makeReady(s, OTHER)).toMatchObject({ why: `${MACOS_HOLDS.host_block_not_measured.sentence} ${MACOS_NOTES.probe_too_old}` });
    expect(s.argvs().filter((line) => line.includes(" clone ")).length).toBe(starts);
    // The next check makes the test again, and the kind is free.
    await s.check();
    expect(tests()).toBe(2);
    expect(await s.hold()).toBeNull();
  });

  test("with two guests running no test guest can be made: what the last test found stands while it is young enough, and that is said", async () => {
    const s = await setup();
    await s.check();
    s.mac.placeVm("someone-elses-vm-1");
    s.mac.placeVm("someone-elses-vm-2");
    s.state.mono += PROBE_AGAIN_MS + 1;
    const before = s.argvs().length;
    const checked = await s.check();
    expect(s.argvs().slice(before).some((line) => line.includes(" clone "))).toBe(false);
    expect(checked.facts.measured).toMatchObject({ "sep.host": "not_reached", guests_running: "2" });
    expect(s.logs.join("\n")).toContain("no test guest was made now");
    // Once it is too old it no longer stands, and the reason says why no new one could be made.
    s.state.mono += PROBE_MAX_AGE_MS;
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
    s.state.mono += PROBE_AGAIN_MS + 1;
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
      while (s.mac.listAnswers.length > 0) await turn();
      const read = lists();
      while (lists() < read + 3) await turn();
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
