/**
 * `running-man-worker macos image [<name>]` and `check --macos-image <name>` (specs/005-macos-jobs, T040), and
 * the owner's commands beside a running worker (another PROCESS acting at the same moment): against the scripted
 * stand-in for `tart` on a fake Mac (worker/testing-tart.ts). Nothing here is a virtual machine; what a real Mac
 * does is specs/005-macos-jobs/evidence/acceptance-tart-mac.md, by hand.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { MACOS_OFFERING, macosHold } from "../shared/macos";
import type { Facts } from "../shared/verification";
import { createHarness } from "../tests/support";
import { cli } from "./harness";
import { createMacosKind } from "./macos-cli";
import { EXIT, main } from "./main";
import type { Placement, Reservations } from "./method";
import { allowedTart } from "./methods/tart-allow";
import { createLedger, guestName, ledgerPath, macosConfigPath, measureImageDigest, readMacosConfig } from "./methods/tart-config";
import { CHANGED_MEANWHILE, createTartMethod } from "./methods/tart-vm";
import { writePrivate } from "./state";
import { FakeTartMac, IMAGE, SOFTNET_DIR, TART, fakeConfig, tartContext } from "./testing-tart";

setDefaultTimeout(60_000);
const GIB = 1024 ** 3;
const NEXT = "macos-next";
const ENABLE = ["macos", "enable", "--tart", TART, "--softnet", `${SOFTNET_DIR}/softnet`, "--acknowledge-own-use"];
const RUNNER = { id: "rnr_macosimage0001", name: "rm-mini-macosimage0001" };
const ENGINE = { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null };
const HOST = { hwOptionalArm64: "1", unameM: "arm64", procTranslated: "0", processArch: "arm64", os: "darwin" } as Facts["host"];

/** A Mac whose owner turned macOS guests on and allows one, with a second local image beside the first. */
async function turnedOn(prepare: (mac: FakeTartMac) => void = () => {}) {
  const mac = new FakeTartMac();
  mac.physicalBytes = 64 * GIB;
  mac.placeVm(NEXT, false);
  prepare(mac);
  const c = cli(createHarness(), mac);
  c.io.kinds = [createMacosKind(mac.options())];
  expect(await main(ENABLE, c.io)).toBe(EXIT.ok);
  expect(await main(["limit", "--offering", MACOS_OFFERING, "1"], c.io)).toBe(EXIT.ok);
  const recorded = () => readFileSync(macosConfigPath(c.io.home), "utf8");
  const config = async () => {
    const read = await readMacosConfig(c.io.home);
    if (read.state !== "set") throw new Error("nothing is recorded");
    return read.config;
  };
  /** The `tart` calls made since, without the program. */
  const since = (from: number) => mac.tartCalls.slice(from).map((call) => call.argv.slice(1).join(" "));
  const clear = () => {
    c.out.length = 0;
    c.err.length = 0;
  };
  return { ...c, mac, recorded, config, since, clear };
}

describe("`macos image` shows what guests are made from", () => {
  test("the image, the fingerprint it was pinned as and the one it has now; Tart is asked nothing and nothing is changed", async () => {
    const mac = new FakeTartMac();
    const bare = cli(createHarness(), mac);
    bare.io.kinds = [createMacosKind(mac.options())];
    expect(await main(["macos", "image"], bare.io)).toBe(EXIT.ok);
    expect(bare.out).toEqual(["macOS guests are not turned on on this Mac (`running-man-worker macos enable`)."]);
    expect(mac.tartCalls).toEqual([]);

    const c = await turnedOn();
    const pinned = (await c.config()).imageDigest;
    const [before, calls] = [c.recorded(), c.mac.tartCalls.length];
    c.clear();
    expect(await main(["macos", "image"], c.io)).toBe(EXIT.ok);
    expect(c.out.slice(0, 3)).toEqual([`Image that macOS guests are made from: ${IMAGE}`, `  pinned as:    ${pinned}`, `  as it is now: ${pinned} (the same)`]);
    expect(c.output()).toContain("It is not the registry's digest of what the image was cloned from, and the middle of the disk is not read.");
    expect(c.output()).toContain("running-man-worker check --macos-image <name>");
    expect(pinned).toMatch(/^sha256:[0-9a-f]{64}$/);
    c.clear();
    expect(await main(["macos", "image", "--json"], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(c.out.join("\n"))).toEqual({ image: IMAGE, pinned, now: pinned, same: true });
    expect(c.mac.tartCalls.length).toBe(calls);
    expect(c.recorded()).toBe(before);
  });

  test("an image that is no longer the one pinned is said as held, with both fingerprints and what to do; still nothing is changed", async () => {
    const c = await turnedOn();
    const pinned = (await c.config()).imageDigest;
    const before = c.recorded();
    c.mac.imageSeed = "replaced-by-hand";
    const now = (await measureImageDigest(c.mac, await c.config()))!;
    expect(now).not.toBe(pinned);
    c.clear();
    expect(await main(["macos", "image"], c.io)).toBe(EXIT.checkFailed);
    expect(c.out.slice(1, 3)).toEqual([`  pinned as:    ${pinned}`, `  as it is now: ${now}`]);
    expect(c.output()).toContain("Held: The local image is not the one that was pinned");
    expect(c.output()).toContain(`\`running-man-worker macos image ${IMAGE}\``);
    c.clear();
    expect(await main(["macos", "image", "--json"], c.io)).toBe(EXIT.checkFailed);
    expect(JSON.parse(c.out.join("\n"))).toEqual({ image: IMAGE, pinned, now, same: false });
    // Files that cannot be read are not "the same".
    c.mac.vms.delete(IMAGE);
    c.clear();
    expect(await main(["macos", "image"], c.io)).toBe(EXIT.checkFailed);
    expect(c.out[2]).toBe("  as it is now: its files could not be read");
    expect(c.recorded()).toBe(before);
  });
});

describe("`macos image <name>` records another local image", () => {
  test("pinned as it is now, with everything else that was recorded kept; Tart is only asked to list and to describe it", async () => {
    const c = await turnedOn();
    const was = await c.config();
    const from = c.mac.tartCalls.length;
    c.clear();
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.ok);
    const now = await c.config();
    const digest = (await measureImageDigest(c.mac, { tartHome: was.tartHome, image: NEXT }))!;
    expect(now).toEqual({ ...was, image: NEXT, imageDigest: digest });
    expect(digest).not.toBe(was.imageDigest);
    expect(c.since(from)).toEqual(["list --format json", `get ${NEXT} --format json`]);
    expect(c.out[0]).toBe(`Recorded (${macosConfigPath(c.io.home)}): macOS guests on this Mac are made from ${NEXT}, pinned as ${digest.slice(0, 19)}.`);
    expect(c.out[1]).toBe(`  Before: ${IMAGE}, pinned as ${was.imageDigest.slice(0, 19)}.`);
    expect(c.output()).toContain("No guest is made from it until the worker has tested, with a test guest made from it, that a guest cannot reach this Mac");
    // Nothing was pulled, cloned, started or deleted, and both images are as they were.
    expect([...c.mac.vms.keys()]).toEqual([IMAGE, NEXT]);
    // The same again changes nothing, and says so.
    const before = c.recorded();
    c.clear();
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.ok);
    expect(c.out).toEqual([`Nothing was changed: guests are already made from ${NEXT}, pinned as it is now (${digest.slice(0, 19)}).`]);
    expect(c.recorded()).toBe(before);
    // The same name after its owner changed the image: pinned again, as it is now.
    c.mac.imageSeeds.set(NEXT, "updated-on-purpose");
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.ok);
    expect((await c.config()).imageDigest).toBe((await measureImageDigest(c.mac, { tartHome: was.tartHome, image: NEXT }))!);
    expect((await c.config()).imageDigest).not.toBe(digest);
  });

  test("a name that is not there, is not macOS, is not the shape of a name, or is a guest's: refused, with nothing changed and nothing but a listing and a description asked of Tart", async () => {
    const c = await turnedOn((mac) => {
      mac.placeVm("a-linux-machine", false);
      mac.notMacos.add("a-linux-machine");
      mac.placeVm("running-man-probe-left", false);
      mac.placeVm(guestName("rnr_someoneelses01"), false);
    });
    const [before, from] = [c.recorded(), c.mac.tartCalls.length];
    for (const [name, said] of [
      ["no-such-image", "There is no local virtual machine named no-such-image in `tart list`. The worker pulls no image"],
      ["a-linux-machine", "a-linux-machine is not a macOS image: `tart get` says its system is linux."],
      ["ghcr.io/owner/image:latest", "The image is the name of a local Tart virtual machine"],
      ["two words", "The image is the name of a local Tart virtual machine"],
      ["running-man-probe-left", "That is the name of a guest of this worker, not of an image."],
      [guestName("rnr_someoneelses01"), "That is the name of a guest of this worker, not of an image."],
    ] as const) {
      c.clear();
      expect([name, await main(["macos", "image", name], c.io)]).toEqual([name, EXIT.refused]);
      expect(c.err.at(-1)).toContain(said);
      expect(c.err.at(-1)).toEndWith("Nothing was changed.");
      expect(c.recorded()).toBe(before);
    }
    // Tart not answering its listing, or not describing the image, is not an answer either.
    c.mac.listFailure = true;
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.refused);
    expect(c.err.at(-1)).toBe("`tart list` did not answer, so the image could not be looked for. Nothing was changed.");
    c.mac.listFailure = false;
    c.mac.failures.set(`${TART} get`, "Error: could not read the configuration");
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.refused);
    expect(c.err.at(-1)).toBe(`\`tart get ${NEXT}\` did not say that it is a macOS image with a configured memory size. Nothing was changed.`);
    expect(c.recorded()).toBe(before);
    // Every call that was made is one of the two read-only shapes, and each is on the exact allow list.
    const made = c.mac.tartCalls.slice(from).map((call) => call.argv.slice(1));
    expect(new Set(made.map((args) => args[0]))).toEqual(new Set(["list", "get"]));
    for (const args of made) expect([args.join(" "), allowedTart(args, IMAGE)]).toEqual([args.join(" "), true]);
    // And where the kind was never turned on there is nothing to change.
    const untouched = new FakeTartMac();
    const bare = cli(createHarness(), untouched);
    bare.io.kinds = [createMacosKind(untouched.options())];
    expect(await main(["macos", "image", NEXT], bare.io)).toBe(EXIT.refused);
    expect(bare.err.at(-1)).toContain("macOS guests are not turned on on this Mac");
    expect(untouched.tartCalls).toEqual([]);
  });

  test("only while no guest of this worker exists: with a runner's guest or a test guest recorded, or a record that cannot be read, nothing is changed", async () => {
    const c = await turnedOn();
    const before = c.recorded();
    const runner = { vmName: guestName("rnr_stillrunning001"), runnerId: "rnr_stillrunning001", hostId: null, createdAt: 1, startedAt: 2 };
    const probe = { vmName: "running-man-probe-abc", runnerId: null, hostId: null, createdAt: 1, startedAt: null };
    for (const [vms, said] of [
      [[runner], "The image is changed only while no guest of this worker exists, and 1 guest(s) with a runner is recorded."],
      [[probe], "The image is changed only while no guest of this worker exists, and 1 test guest(s) is recorded."],
      [[runner, probe], "and 1 guest(s) with a runner and 1 test guest(s) are recorded."],
    ] as const) {
      await writePrivate(c.io.home, ledgerPath(c.io.home), { vms });
      expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.refused);
      expect(c.err.at(-1)).toContain(said);
      expect(c.err.at(-1)).toContain(`running-man-worker limit --offering ${MACOS_OFFERING} 0`);
      expect(c.recorded()).toBe(before);
    }
    await writePrivate(c.io.home, ledgerPath(c.io.home), { vms: "not a list" });
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.refused);
    expect(c.err.at(-1)).toBe("The record of the guests this worker made cannot be read, so it cannot be told that none exists. Nothing was changed.");
    expect(c.recorded()).toBe(before);
    // The lock is given back each time: the next command is not kept waiting.
    expect(existsSync(`${ledgerPath(c.io.home)}.lock`)).toBe(false);
    await writePrivate(c.io.home, ledgerPath(c.io.home), { vms: [] });
    expect(await main(["macos", "image", NEXT], c.io)).toBe(EXIT.ok);
    expect((await c.config()).image).toBe(NEXT);
  });
});

function reservations(): Reservations {
  const all: Placement[] = [];
  return { held: () => [...all], hold: (placement) => void all.push(placement) };
}

/** A worker's own process on the fake Mac (the service), and the owner's terminal on the same Mac and the same files. */
async function serviceAndTerminal(hook: { beforeAnswer: (() => Promise<void>) | null } = { beforeAnswer: null }) {
  const mac = new FakeTartMac();
  mac.physicalBytes = 64 * GIB;
  mac.placeVm(NEXT, false);
  const t = tartContext(mac);
  await fakeConfig(mac, t.home);
  t.state.max = 1;
  // The service reads what is recorded; where a test says so, the owner's command runs between its reading it and its going on.
  const service = createTartMethod(t.context, {
    ...t.options,
    config: async () => {
      const read = await readMacosConfig(t.home);
      const act = hook.beforeAnswer;
      hook.beforeAnswer = null;
      await act?.();
      return read;
    },
  });
  const terminal = cli(createHarness(), mac);
  terminal.io.home = t.home;
  terminal.io.kinds = [createMacosKind(t.options)];
  const check = () => service.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "check" });
  const hold = async () => macosHold((await service.offerings({ host: HOST, engine: ENGINE }))![0]!.evidence);
  const launch = async () => {
    const placed = await service.place(reservations());
    if ("refused" in placed) return placed.refused;
    const measurement = await service.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "launch" });
    return service.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: t.stop.signal, deadline: t.state.now + 10 * 60_000 });
  };
  const clones = () => mac.argvs().filter((line) => line.startsWith(`${TART} clone `)).map((line) => line.split(" ").slice(2).join(" "));
  return { mac, t, service, terminal, check, hold, launch, clones, hook };
}

describe("after the image was changed, the running worker holds the kind until its test has passed on the new image", () => {
  test("it reads what is recorded at every look, so it needs no restart: held as not measured, nothing placed, then tested with a guest of the NEW image, then a runner's guest cloned from it", async () => {
    const s = await serviceAndTerminal();
    expect((await s.check()).verdict.pass).toBe(true);
    expect(await s.hold()).toBeNull();
    expect(s.clones().every((line) => line.startsWith(`${IMAGE} running-man-probe-`))).toBe(true);
    const tested = s.clones().length;

    expect(await main(["macos", "image", NEXT], s.terminal.io)).toBe(EXIT.ok);
    // The same process, not started again: its earlier test was of another image, and stands for nothing now.
    expect(await s.hold()).toMatchObject({ code: "host_block_not_measured" });
    expect((await s.service.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "launch" })).verdict.pass).toBe(false);
    expect(await s.launch()).toContain("It has not been measured that a guest cannot reach this Mac");
    expect(s.clones().length).toBe(tested);
    expect(await createLedger(s.t.home).read()).toEqual([]);

    expect((await s.check()).verdict.pass).toBe(true);
    expect(s.clones().slice(tested).every((line) => line.startsWith(`${NEXT} running-man-probe-`))).toBe(true);
    expect(s.clones().length).toBeGreaterThan(tested);
    expect(await s.hold()).toBeNull();
    expect(await s.launch()).toBeNull();
    expect(s.clones().at(-1)).toBe(`${NEXT} ${guestName(RUNNER.id)}`);
    // And where the test does not pass on the new image, the kind stays held: nothing is made from it.
    const other = await serviceAndTerminal();
    expect((await other.check()).verdict.pass).toBe(true);
    other.mac.blockedWordArrives = true;
    expect(await main(["macos", "image", NEXT], other.terminal.io)).toBe(EXIT.ok);
    expect((await other.check()).verdict.pass).toBe(false);
    expect(await other.hold()).toMatchObject({ code: "host_reachable_from_guest" });
    expect(await other.launch()).not.toBeNull();
    expect(other.clones().some((line) => line.endsWith(guestName(RUNNER.id)))).toBe(false);
  });
});

describe("`check --macos-image <name>` tests another local image and changes nothing", () => {
  test("the test of `macos status --probe`, with test guests cloned from that image; what is recorded is the same bytes afterwards", async () => {
    const c = await turnedOn();
    const [before, from] = [c.recorded(), c.mac.tartCalls.length];
    const digest = (await measureImageDigest(c.mac, { tartHome: (await c.config()).tartHome, image: NEXT }))!;
    c.clear();
    expect(await main(["check", "--macos-image", NEXT], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain(`Checked with another local image: ${NEXT} (${digest.slice(0, 19)}). Nothing is changed: guests are still made from ${IMAGE}.`);
    expect(c.output()).toContain("macOS guests (macos/arm64/tart-vm): every gate measured true");
    expect(c.out.at(-1)).toContain(`To make guests from it: \`running-man-worker macos image ${NEXT}\``);
    const made = c.mac.tartCalls.slice(from).map((call) => call.argv.slice(1));
    const cloned = made.filter((args) => args[0] === "clone");
    expect(cloned.length).toBeGreaterThan(0);
    for (const args of cloned) expect(args.slice(0, 2).join(" ")).toMatch(new RegExp(`^clone ${NEXT}$`));
    // Every call is on the exact allow list for THAT image, and the recorded image was cloned by none.
    for (const args of made) expect([args.slice(0, 3).join(" "), allowedTart(args, NEXT)]).toEqual([args.slice(0, 3).join(" "), true]);
    expect(c.recorded()).toBe(before);
    expect([...c.mac.vms.keys()]).toEqual([IMAGE, NEXT]);
    expect(await createLedger(c.io.home).read()).toEqual([]);
    // As JSON: which image was checked, which is recorded, and that nothing was changed.
    c.clear();
    expect(await main(["check", "--macos-image", NEXT, "--json"], c.io)).toBe(EXIT.ok);
    expect(JSON.parse(c.out.join("\n"))).toMatchObject({ held: null, tested: true, checkedImage: NEXT, checkedImageFingerprint: digest, recordedImage: IMAGE, changed: false, measured: { image: NEXT, "sep.host": "not_reached" } });
    expect(c.recorded()).toBe(before);
  });

  test("an image on which the block does not hold, or that is not macOS, is said as held; one that is not there, or a check beside a guest that holds a runner, is refused before any guest is made", async () => {
    const c = await turnedOn((mac) => {
      mac.placeVm("a-linux-machine", false);
      mac.notMacos.add("a-linux-machine");
    });
    const before = c.recorded();
    const clones = () => c.mac.argvs().filter((line) => line.includes(" clone ")).length;
    c.mac.blockedWordArrives = true;
    c.clear();
    expect(await main(["check", "--macos-image", NEXT], c.io)).toBe(EXIT.checkFailed);
    expect(c.output()).toContain("HELD — no job is given one");
    expect(c.output()).not.toContain("To make guests from it");
    c.mac.blockedWordArrives = false;
    let made = clones();
    c.clear();
    expect(await main(["check", "--macos-image", "a-linux-machine"], c.io)).toBe(EXIT.checkFailed);
    expect(c.output()).toContain("Held: The local image that guests are cloned from is not on this Mac.");
    expect(clones()).toBe(made);
    for (const [name, said] of [
      ["no-such-image", "The files of a local image named no-such-image could not be read"],
      ["ghcr.io/owner/image:latest", "The image is the name of a local Tart virtual machine"],
      ["running-man-probe-abc", "That is the name of a guest of this worker, not of an image."],
    ] as const) {
      const calls = c.mac.tartCalls.length;
      expect(await main(["check", "--macos-image", name], c.io)).toBe(EXIT.refused);
      expect(c.err.at(-1)).toContain(said);
      expect(c.mac.tartCalls.length).toBe(calls);
    }
    await writePrivate(c.io.home, ledgerPath(c.io.home), { vms: [{ vmName: guestName("rnr_stillrunning001"), runnerId: "rnr_stillrunning001", hostId: null, createdAt: 1, startedAt: 2 }] });
    made = clones();
    expect(await main(["check", "--macos-image", NEXT], c.io)).toBe(EXIT.refused);
    expect(c.err.slice(-2).join("\n")).toContain("No test was made.");
    expect(clones()).toBe(made);
    expect(c.recorded()).toBe(before);
    // A build without the kind (every Linux worker) has no such option of `check`; and it takes no other argument.
    expect(await main(["check", "--macos-image", NEXT, "more"], c.io)).toBe(EXIT.refused);
    c.io.kinds = [];
    expect(await main(["check", "--macos-image", NEXT], c.io)).toBe(EXIT.refused);
    expect(c.err.at(-1)).toContain("`check --macos-image` is for macOS guests, which this build of the worker does not have.");
    expect(clones()).toBe(made);
  });
});

describe("the owner's command and the running worker at the same moment (two processes)", () => {
  test("`macos image` between the worker's reading what is recorded and its recording a guest: the guest is not made from the image that was just replaced", async () => {
    const s = await serviceAndTerminal();
    expect((await s.check()).verdict.pass).toBe(true);
    const placed = await s.service.place(reservations());
    if ("refused" in placed) throw new Error(placed.refused);
    const measurement = await s.service.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "launch" });
    const before = s.clones().length;
    // The launch has read what is recorded; the owner's command runs to its end before the launch goes on.
    let code = null as number | null;
    s.hook.beforeAnswer = async () => void (code = await main(["macos", "image", NEXT], s.terminal.io));
    const why = await s.service.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: s.t.stop.signal, deadline: s.t.state.now + 10 * 60_000 });
    // The command saw no guest recorded and changed the image; the launch, which recorded its guest after, made nothing.
    expect(code).toBe(EXIT.ok);
    expect(why).toBe(CHANGED_MEANWHILE);
    expect(s.clones().length).toBe(before);
    expect(await createLedger(s.t.home).read()).toEqual([]);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE, NEXT]);
    expect(await s.service.remove(RUNNER.id)).toEqual({ removed: true });
  });

  test("`macos disable` in that same moment: the kind is off and no guest is made on a Mac where it was just turned off", async () => {
    const s = await serviceAndTerminal();
    expect((await s.check()).verdict.pass).toBe(true);
    const placed = await s.service.place(reservations());
    if ("refused" in placed) throw new Error(placed.refused);
    const measurement = await s.service.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "launch" });
    const before = s.mac.tartCalls.length;
    let code = null as number | null;
    s.hook.beforeAnswer = async () => void (code = await main(["macos", "disable"], s.terminal.io));
    const why = await s.service.ready!({ runner: RUNNER, hostId: "host_test", measurement, placement: placed.placement, stopped: s.t.stop.signal, deadline: s.t.state.now + 10 * 60_000 });
    expect(code).toBe(EXIT.ok);
    expect(existsSync(macosConfigPath(s.t.home))).toBe(false);
    expect(why).toBe(CHANGED_MEANWHILE);
    const after = s.mac.tartCalls.slice(before).map((call) => call.argv[1]);
    expect(after.filter((command) => command === "clone" || command === "run")).toEqual([]);
    // Nothing is left recorded that could no longer be removed: the record was taken back where it was written.
    expect(await createLedger(s.t.home).read()).toEqual([]);
    expect([...s.mac.vms.keys()]).toEqual([IMAGE, NEXT]);
  });

  test("the other way round: a guest recorded first is seen by the command, which changes nothing", async () => {
    const s = await serviceAndTerminal();
    expect((await s.check()).verdict.pass).toBe(true);
    expect(await s.launch()).toBeNull();
    const before = readFileSync(macosConfigPath(s.t.home), "utf8");
    expect(await main(["macos", "image", NEXT], s.terminal.io)).toBe(EXIT.refused);
    expect(await main(["macos", "disable"], s.terminal.io)).toBe(EXIT.refused);
    expect(readFileSync(macosConfigPath(s.t.home), "utf8")).toBe(before);
    expect(s.mac.vms.get(guestName(RUNNER.id))).toMatchObject({ running: true });
  });
});
