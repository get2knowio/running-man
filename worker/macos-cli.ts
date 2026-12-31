/**
 * The Mac owner's commands for macOS guests (specs/005-macos-jobs): `running-man-worker macos enable|disable|status|image`
 * and `running-man-worker check --macos-image <name>`.
 * They run in the owner's own terminal. `enable` RECORDS where the owner's `tart` and `softnet` are and which
 * local image guests are made from; it installs nothing, uses no sudo, and changes no setting of the Mac.
 * `image` shows that image and its fingerprint, or records another local one — only while no guest of this
 * worker exists, and under the lock of the record of its guests, which the service takes for each guest it
 * records. `check --macos-image` makes the test of the block with another local image and changes nothing.
 * None of them pulls, pushes or changes an image.
 */
import { isAbsolute, join } from "path";
import {
  DEFAULT_MACOS_IMAGE,
  DISK_PER_GUEST_BYTES,
  GUEST_CEILING,
  macosHold,
  macosHoldText,
  macosLines,
  macosNoteText,
  PROBE_AGAIN_MS,
  PROBE_CLOSE_MS,
  PROBE_MAX_AGE_MS,
  MACOS_OFFERING,
  PERMITTED_USE,
  SOFTNET_NOTE,
} from "../shared/macos";
import { OWN_SESSIONS, type OwnSession } from "./exec";
import type { OwnerKind } from "./kinds";
import { readLimit, writeOfferingLimit } from "./limits";
import type { Io } from "./main";
import type { MethodContext } from "./method";
import {
  createLedger,
  IMAGE_NAME,
  macosConfigPath,
  measureImageDigest,
  readMacosConfig,
  removeMacosConfig,
  TEST,
  writeMacosConfig,
  type MacosConfig,
} from "./methods/tart-config";
import { isProbeName, isRunnerGuestName } from "./methods/tart-allow";
import { createTart, createTartMethod, parseVmConfig, parseVms, type TartOptions } from "./methods/tart-vm";
import type { Platform } from "./platform";
import { readResources } from "./resources";
import { findOnPath } from "./service";
import { loadState } from "./state";

const OK = 0;
const REFUSED = 2;
const HELD = 3;

/** Written out, not put together, so that a build without this kind carries none of it. */
export const MACOS_USAGE =
  "  running-man-worker macos enable [--tart <path>] [--softnet <path>] [--image <name>] [--acknowledge-own-use] [--own-session runtime|perl]\n  running-man-worker macos status [--probe] [--json]\n  running-man-worker macos image [<name>] [--json]\n  running-man-worker check --macos-image <name> [--json]\n  running-man-worker macos disable\n  running-man-worker limit --offering macos/arm64/tart-vm [<0-2>]";

const ACKNOWLEDGE = "running-man-worker macos enable --acknowledge-own-use";
const RESTART = "The running worker reads this when it starts: `running-man-worker service stop`, then `running-man-worker service start` (a worker in a terminal: stop it and run it again).";

const version = (text: string): string | null => /\d+\.\d+(\.\d+)?/.exec(text)?.[0] ?? null;

/** Measured, never read from a name: a native worker on an Apple Silicon Mac. */
async function isAppleSilicon(io: Io, platform: Platform): Promise<boolean> {
  return platform.name === "darwin" && platform.nativeArch(await platform.measureHost(io.runner, io.processArch, [])) === "arm64";
}

function contextOf(io: Io, platform: Platform, hostId: string, log: (line: string) => void): MethodContext {
  return {
    runner: io.runner,
    env: io.env,
    processArch: io.processArch,
    platform,
    now: io.clocks?.wall ?? Date.now,
    log,
    delayMs: io.delayMs ?? 1000,
    signal: io.signal,
    maxRunners: async () => (await readLimit(io.home)).maxRunners,
    resources: () => readResources(io.home),
    home: io.home,
    hostId,
    offeringMax: async (offering) => (await readLimit(io.home)).offerings?.[offering] ?? null,
  };
}

/** Where a program is: the path given, else where the owner's own shell finds it. Absolute, or null. */
function locate(io: Io, given: string | undefined, program: string): string | null {
  if (given !== undefined) return isAbsolute(given) ? given : null;
  const directory = findOnPath(program, io.env.PATH);
  return directory ? join(directory, program) : null;
}

interface EnableOptions {
  tart?: string;
  softnet?: string;
  image?: string;
  acknowledge: boolean;
  ownSession?: string;
}

async function enable(io: Io, platform: Platform, options: EnableOptions, tartOptions: TartOptions): Promise<number> {
  for (const line of PERMITTED_USE) io.out(line);
  io.out("");
  if (!(await isAppleSilicon(io, platform))) {
    io.err("macOS guests run on an Apple Silicon Mac with a native worker, and this was not measured to be one. Nothing was changed.");
    return REFUSED;
  }
  if (options.ownSession !== undefined && !OWN_SESSIONS.includes(options.ownSession as OwnSession)) {
    io.err(`--own-session is one of: ${OWN_SESSIONS.join(", ")}. Nothing was changed.`);
    return REFUSED;
  }
  const image = options.image ?? DEFAULT_MACOS_IMAGE;
  if (!IMAGE_NAME.test(image)) {
    io.err("The image is the name of a local Tart virtual machine: letters, digits, dots, dashes and underscores. Nothing was changed.");
    return REFUSED;
  }
  const tart = locate(io, options.tart, "tart");
  if (tart === null) {
    io.err(
      options.tart !== undefined
        ? "--tart takes the absolute path of the tart program. Nothing was changed."
        : "`tart` is not on this terminal's PATH. The worker does not install it: install Tart yourself, then run this again (or name it: --tart /absolute/path/to/tart). Nothing was changed."
    );
    return REFUSED;
  }
  const softnet = locate(io, options.softnet, "softnet");
  if (softnet === null) {
    io.err(
      options.softnet !== undefined
        ? "--softnet takes the absolute path of the softnet program. Nothing was changed."
        : "`softnet` is not on this terminal's PATH. Guests are only ever started on Softnet's isolating network, and the worker does not install it: install Softnet yourself, then run this again (or name it: --softnet /absolute/path/to/softnet). Nothing was changed."
    );
    return REFUSED;
  }
  const softnetDir = softnet.slice(0, softnet.lastIndexOf("/")) || "/";
  const tartHome = io.env.TART_HOME && isAbsolute(io.env.TART_HOME) ? io.env.TART_HOME : join(io.home, ".tart");
  // Through the same door as every other `tart` call of this worker: one of its allowed shapes, its environment, its bound.
  const call = createTart(io.runner, (line) => io.err(line), io.env, tartOptions.bound);
  const where = { tart, softnetDir, tartHome, image };
  const tool = await call(where, ["--version"]);
  if (tool.exitCode !== 0 || version(tool.stdout) === null) {
    io.err(`${tart} did not answer \`--version\` (exit code ${tool.exitCode}). Nothing was changed.`);
    return REFUSED;
  }
  // Only that it is there and can be run. It is Tart that runs it, with the rights its owner gave it.
  if ((await io.runner.run([TEST, "-x", softnet])).exitCode !== 0) {
    io.err(`${softnet} is not a program that can be run. Nothing was changed.`);
    return REFUSED;
  }
  const listed = await call(where, ["list", "--format", "json"]);
  const vms = listed.exitCode === 0 ? parseVms(listed.stdout) : null;
  if (vms === null) {
    io.err("`tart list` did not answer, so the image could not be looked for. Nothing was changed.");
    return REFUSED;
  }
  if (!vms.some((vm) => vm.name === image)) {
    io.err(`There is no local virtual machine named ${image} in \`tart list\`. Prepare the image first (docs/macos-jobs.md says how), or name yours with --image. Nothing was changed.`);
    return REFUSED;
  }
  const imageDigest = await measureImageDigest(io.runner, { tartHome, image });
  if (imageDigest === null) {
    io.err(`The files of ${image} under ${join(tartHome, "vms", image)} could not be read, so the image cannot be pinned. Nothing was changed.`);
    return REFUSED;
  }
  const before = await readMacosConfig(io.home).catch(() => null);
  const earlier = before?.state === "set" ? before.config : null;
  const config: MacosConfig = {
    tart,
    softnetDir,
    tartHome,
    image,
    imageDigest,
    // Given once, on this Mac, by its owner. Recording again does not take it back.
    acknowledgedOwnUse: options.acknowledge || earlier?.acknowledgedOwnUse === true,
    ownSession: (options.ownSession as OwnSession | undefined) ?? earlier?.ownSession ?? "runtime",
    enabledAt: (io.clocks?.wall ?? Date.now)(),
  };
  await writeMacosConfig(io.home, config);
  io.out(`Recorded for macOS guests on this Mac (${macosConfigPath(io.home)}):`);
  io.out(`  tart:    ${tart} (${version(tool.stdout)})`);
  io.out(`  softnet: ${softnet} — its directory is put on the path of every \`tart\` call`);
  io.out(`  image:   ${image}, pinned as ${imageDigest.slice(0, 19)}${earlier && earlier.imageDigest !== imageDigest ? ` (was ${earlier.imageDigest.slice(0, 19)})` : ""}`);
  io.out(`  guests are started in a session of their own by: ${config.ownSession}`);
  io.out("");
  for (const line of SOFTNET_NOTE) io.out(line);
  io.out("");
  io.out(`A Mac runs at most ${GUEST_CEILING} macOS guests at once. That is a limit of macOS itself, and the worker never asks for more.`);
  const max = Math.min((await readLimit(io.home)).offerings?.[MACOS_OFFERING] ?? 0, GUEST_CEILING);
  if (!config.acknowledgedOwnUse) {
    io.out(`Held until you say that this is what the guests are for: \`${ACKNOWLEDGE}\`. No guest is started before — not even the test guest, which for the test of the block is also started without it.`);
    return OK;
  }
  io.out(
    max === 0
      ? `This Mac allows 0 macOS guests now, so none is started. Choose how many: \`running-man-worker limit --offering ${MACOS_OFFERING} 1\` (${GUEST_CEILING} at most).`
      : `This Mac allows at most ${max} macOS guest(s) at once.`
  );
  io.out(RESTART);
  io.out("Before any job, the worker tests with a test guest that a guest cannot reach this Mac. For that test alone the test guest is also started WITHOUT the block (before and after), so that the test is known to be able to see an arrival; a test guest is given no job and no secret. This is done only now that you have acknowledged what guests are for, and never while a guest of this Mac holds a runner: the kind is closed for the minutes a test takes.");
  io.out("Then `running-man-worker macos status --probe` shows what was measured, and what still holds it.");
  return OK;
}

async function disable(io: Io): Promise<number> {
  const read = await readMacosConfig(io.home).catch(() => null);
  if (read?.state === "absent") {
    io.out("macOS guests are not turned on on this Mac. Nothing was changed.");
    return OK;
  }
  // First of all: no further guest is started.
  await writeOfferingLimit(io.home, MACOS_OFFERING, null);
  // Looked at and removed as one step under the lock of the record: the service records no guest in between, and
  // one it records just after finds nothing recorded here and makes nothing (tart-vm.ts, `asRecorded`).
  const entries = await createLedger(io.home).exclusively(async (found) => {
    if (found !== null && found.length === 0) await removeMacosConfig(io.home);
    return found;
  });
  if (entries === null || entries.length > 0) {
    io.out("This Mac now allows 0 macOS guests: none is started any more.");
    io.err(
      entries === null
        ? "The record of the guests this worker made cannot be read, so what was recorded is kept. Look at it, then run this again."
        : `${entries.length} guest(s) of this worker are still recorded. The worker removes each when its job has ended; run \`running-man-worker macos disable\` again after that. What was recorded is kept until then, so that they can be removed.`
    );
    return REFUSED;
  }
  io.out("macOS guests are turned off on this Mac: what was recorded is removed, and none is started. Tart, Softnet and your image are left as they are.");
  io.out(RESTART);
  return OK;
}

const NOT_ON = "macOS guests are not turned on on this Mac (`running-man-worker macos enable`).";
const NAME_SHAPE = "The image is the name of a local Tart virtual machine: letters, digits, dots, dashes and underscores. Nothing was changed.";
const OWN_NAME = "That is the name of a guest of this worker, not of an image. Nothing was changed.";
const short = (digest: string): string => digest.slice(0, 19);
/** What the fingerprint is, said wherever one is shown: it is the worker's own, and not all of the disk. */
const FINGERPRINT_NOTE =
  "The fingerprint is this worker's own, of the local image's files: its configuration, its NVRAM, the size and time of last change of its disk, and the first and last MiB of that disk. It is not the registry's digest of what the image was cloned from, and the middle of the disk is not read.";

/** `macos image`: what guests are made from, as it was pinned and as it is now. Tart is asked nothing, and nothing is changed. */
async function showImage(io: Io, asJson: boolean): Promise<number> {
  const read = await readMacosConfig(io.home).catch((error: unknown) => ({ state: "unreadable" as const, problem: String(error) }));
  if (read.state === "absent") {
    io.out(NOT_ON);
    return OK;
  }
  if (read.state === "unreadable") {
    io.err(read.problem);
    return REFUSED;
  }
  const { config } = read;
  const now = await measureImageDigest(io.runner, config);
  const same = now !== null && now === config.imageDigest;
  if (asJson) {
    io.out(JSON.stringify({ image: config.image, pinned: config.imageDigest, now, same }, null, 2));
    return same ? OK : HELD;
  }
  io.out(`Image that macOS guests are made from: ${config.image}`);
  io.out(`  pinned as:    ${config.imageDigest}`);
  io.out(`  as it is now: ${now ?? "its files could not be read"}${same ? " (the same)" : ""}`);
  io.out(FINGERPRINT_NOTE);
  if (!same) {
    io.out(`Held: ${macosHoldText("image_changed").sentence}`);
    io.out(`  If you replaced or changed it on purpose, pin it as it is now: \`running-man-worker macos image ${config.image}\`. If you did not, look at what changed it before you do.`);
    return HELD;
  }
  io.out("Try another local image without changing anything: `running-man-worker check --macos-image <name>`. Make guests from another: `running-man-worker macos image <name>`.");
  return OK;
}

/**
 * `macos image <name>`: guests are made from this local image from now on, pinned as it is now. Only a local
 * machine that Tart lists and says is macOS; only while no guest of this worker exists, decided and written
 * under the lock of the record of its guests. The same name pins the image again as it is now.
 */
async function setImage(io: Io, name: string, tartOptions: TartOptions): Promise<number> {
  const read = await readMacosConfig(io.home).catch((error: unknown) => ({ state: "unreadable" as const, problem: String(error) }));
  if (read.state === "absent") {
    io.err(`${NOT_ON} Nothing was changed.`);
    return REFUSED;
  }
  if (read.state === "unreadable") {
    io.err(read.problem);
    return REFUSED;
  }
  if (!IMAGE_NAME.test(name)) {
    io.err(NAME_SHAPE);
    return REFUSED;
  }
  if (isProbeName(name) || isRunnerGuestName(name)) {
    io.err(OWN_NAME);
    return REFUSED;
  }
  const where = { ...read.config, image: name };
  // Through the same door as every other `tart` call of this worker: two of its read-only shapes, and no other.
  const call = createTart(io.runner, (line) => io.err(line), io.env, tartOptions.bound);
  const listed = await call(where, ["list", "--format", "json"]);
  const vms = listed.exitCode === 0 ? parseVms(listed.stdout) : null;
  if (vms === null) {
    io.err("`tart list` did not answer, so the image could not be looked for. Nothing was changed.");
    return REFUSED;
  }
  if (!vms.some((vm) => vm.name === name)) {
    io.err(`There is no local virtual machine named ${name} in \`tart list\`. The worker pulls no image: prepare it yourself (docs/macos-jobs.md says how). Nothing was changed.`);
    return REFUSED;
  }
  const got = await call(where, ["get", name, "--format", "json"]);
  const described = got.exitCode === 0 ? parseVmConfig(got.stdout) : null;
  if (described === null || described.os !== "darwin" || described.memoryBytes === null) {
    io.err(
      described !== null && described.os !== null && described.os !== "darwin"
        ? `${name} is not a macOS image: \`tart get\` says its system is ${/^[a-z0-9]{1,20}$/.test(described.os) ? described.os : "another one"}. Nothing was changed.`
        : `\`tart get ${name}\` did not say that it is a macOS image with a configured memory size. Nothing was changed.`
    );
    return REFUSED;
  }
  const imageDigest = await measureImageDigest(io.runner, where);
  if (imageDigest === null) {
    io.err(`The files of ${name} under ${join(read.config.tartHome, "vms", name)} could not be read, so the image cannot be pinned. Nothing was changed.`);
    return REFUSED;
  }
  // Decided and written as one step that no guest can be recorded in: while a guest of this worker exists — a
  // runner's or a test guest — what it was made from stays what is recorded.
  const outcome = await createLedger(io.home).exclusively(async (entries): Promise<{ refused: string } | { was: MacosConfig; changed: boolean }> => {
    if (entries === null) return { refused: "The record of the guests this worker made cannot be read, so it cannot be told that none exists. Nothing was changed." };
    if (entries.length > 0) {
      const runners = entries.filter((entry) => entry.runnerId !== null).length;
      const tests = entries.length - runners;
      return {
        refused: `The image is changed only while no guest of this worker exists, and ${runners > 0 ? `${runners} guest(s) with a runner` : ""}${runners > 0 && tests > 0 ? " and " : ""}${tests > 0 ? `${tests} test guest(s)` : ""} ${entries.length === 1 ? "is" : "are"} recorded. To have none started meanwhile: \`running-man-worker limit --offering ${MACOS_OFFERING} 0\`; run this again when \`running-man-worker status\` shows none. Nothing was changed.`,
      };
    }
    // Read again under the lock: what another command of the owner's wrote a moment ago is kept.
    const again = await readMacosConfig(io.home).catch(() => null);
    if (again?.state !== "set") return { refused: `${NOT_ON} Nothing was changed.` };
    const changed = again.config.image !== name || again.config.imageDigest !== imageDigest;
    if (changed) await writeMacosConfig(io.home, { ...again.config, image: name, imageDigest });
    return { was: again.config, changed };
  });
  if ("refused" in outcome) {
    io.err(outcome.refused);
    return REFUSED;
  }
  if (!outcome.changed) {
    io.out(`Nothing was changed: guests are already made from ${name}, pinned as it is now (${short(imageDigest)}).`);
    return OK;
  }
  io.out(`Recorded (${macosConfigPath(io.home)}): macOS guests on this Mac are made from ${name}, pinned as ${short(imageDigest)}.`);
  io.out(`  Before: ${outcome.was.image}, pinned as ${short(outcome.was.imageDigest)}.`);
  io.out("No guest is made from it until the worker has tested, with a test guest made from it, that a guest cannot reach this Mac: until then the kind is held, and says so on the dashboard. The running worker makes that test by itself, within minutes, and needs no restart for it. `running-man-worker macos status --probe` makes one now, for you to see.");
  io.out(FINGERPRINT_NOTE);
  return OK;
}

/** `check --macos-image <name>`: the test of `macos status --probe`, with a test guest made from ANOTHER local image. What is recorded is not changed. */
async function checkImage(io: Io, platform: Platform, name: string, asJson: boolean, options: TartOptions): Promise<number> {
  const read = await readMacosConfig(io.home).catch((error: unknown) => ({ state: "unreadable" as const, problem: String(error) }));
  if (read.state === "absent") {
    io.err(`${NOT_ON} Nothing was changed.`);
    return REFUSED;
  }
  if (read.state === "unreadable") {
    io.err(read.problem);
    return REFUSED;
  }
  if (!IMAGE_NAME.test(name)) {
    io.err(NAME_SHAPE);
    return REFUSED;
  }
  if (isProbeName(name) || isRunnerGuestName(name)) {
    io.err(OWN_NAME);
    return REFUSED;
  }
  const imageDigest = await measureImageDigest(io.runner, { tartHome: read.config.tartHome, image: name });
  if (imageDigest === null) {
    io.err(`The files of a local image named ${name} could not be read under ${join(read.config.tartHome, "vms", name)}: there is none of that name, or it cannot be read. The worker pulls no image. Nothing was changed.`);
    return REFUSED;
  }
  return status(io, platform, true, asJson, options, { image: name, imageDigest });
}

async function status(io: Io, platform: Platform, probe: boolean, asJson: boolean, options: TartOptions, candidate?: Pick<MacosConfig, "image" | "imageDigest">): Promise<number> {
  const read = await readMacosConfig(io.home).catch((error: unknown) => ({ state: "unreadable" as const, problem: String(error) }));
  if (read.state === "absent") {
    io.out("macOS guests are not turned on on this Mac (`running-man-worker macos enable`).");
    return OK;
  }
  if (read.state === "unreadable") {
    io.err(read.problem);
    return REFUSED;
  }
  const state = await loadState(io.home).catch(() => null);
  const notes: string[] = [];
  // With another image to try: the method is given what is recorded with that image in its place, in memory only.
  const tried: MacosConfig | null = candidate ? { ...read.config, ...candidate } : null;
  const method = createTartMethod(contextOf(io, platform, state?.hostId ?? "", (line) => notes.push(line)), tried ? { ...options, config: async () => ({ state: "set", config: tried }) } : options);
  const host = await platform.measureHost(io.runner, io.processArch, []);
  let measured: Record<string, string> = {};
  let unable: string | null = null;
  try {
    if (probe) measured = (await method.measure({ offering: MACOS_OFFERING, imageRef: "", purpose: "check" })).facts.measured ?? {};
    const offered = await method.offerings({ host, engine: { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null } });
    if (offered === null) unable = "`tart list` did not answer, so nothing could be measured now.";
    else if (offered.length === 0) unable = "This was not measured to be an Apple Silicon Mac with a native worker, so no macOS guest is offered.";
    // What the poll says, with what the probe just found inside its guest.
    else measured = { ...measured, ...offered[0]!.evidence };
  } catch (error) {
    unable = error instanceof Error ? error.message : String(error);
  }
  const max = Math.min((await readLimit(io.home)).offerings?.[MACOS_OFFERING] ?? 0, GUEST_CEILING);
  // Without --probe this command makes no test of the block: the running worker makes its own, and keeps what it
  // found in its own memory only. What this command did not test is said as not tested, not as a hold it found.
  // A test guest is never started beside a guest that holds a runner, or beside another test: typed by the owner
  // it is refused, with the reason, and nothing was started.
  const inTheWay = probe && unable === null && measured["sep.host"] === undefined && (measured["sep.observed"] === "guests_present" || measured["sep.observed"] === "test_under_way") ? measured["sep.observed"] : null;
  if (inTheWay !== null) {
    io.err(`No test was made. ${macosNoteText(inTheWay)}`);
    io.err(
      inTheWay === "guests_present"
        ? "For its control a test guest is started WITHOUT the block, so none is started beside a guest that a job may be in. Run this again once those guests are gone (`running-man-worker status` lists them); the running worker makes the test itself as soon as they are."
        : "Run this again in a few minutes."
    );
    return REFUSED;
  }
  const untested = !probe && measured["sep.host"] === undefined && (measured.hold === undefined || measured.hold === "test_pending");
  const hold = unable === null && !untested ? macosHold(measured) : null;
  if (asJson) {
    io.out(JSON.stringify({ offering: MACOS_OFFERING, max, ceiling: GUEST_CEILING, held: hold, unable, tested: !untested, measured, ...(candidate ? { checkedImage: candidate.image, checkedImageFingerprint: candidate.imageDigest, recordedImage: read.config.image, changed: false } : {}) }, null, 2));
    return unable !== null || hold !== null ? HELD : OK;
  }
  for (const line of PERMITTED_USE) io.out(line);
  io.out("");
  if (candidate) {
    io.out(`Checked with another local image: ${candidate.image} (${short(candidate.imageDigest)}). Nothing is changed: guests are still made from ${read.config.image}.`);
    io.out("");
  }
  io.out(`macOS guests (${MACOS_OFFERING}): ${unable !== null ? "NOT MEASURED" : hold ? "HELD — no job is given one" : untested ? "nothing on the Mac's side holds it; the block was NOT tested by this command" : "every gate measured true"}`);
  io.out(`  Maximum on this Mac: ${max} (${GUEST_CEILING} at most; \`running-man-worker limit --offering ${MACOS_OFFERING} <n>\`)`);
  io.out(`  tart: ${read.config.tart}`);
  io.out(`  softnet directory: ${read.config.softnetDir}`);
  io.out(`  Free disk needed for each guest: ${DISK_PER_GUEST_BYTES / 1024 ** 3} GB`);
  for (const line of macosLines(measured)) io.out(`  ${line}`);
  const observed = untested ? null : macosNoteText(measured["sep.observed"]);
  if (observed) io.out(`  ${observed}`);
  if (measured.dns) io.out(`  github.com from a guest: ${measured.dns === "resolved" ? "resolves" : "does not resolve"}${measured.github ? `, ${measured.github === "reached" ? "answers" : "does not answer"}` : ""}`);
  for (const line of notes) io.out(`  ${line}`);
  if (unable !== null) {
    io.err(unable);
    return HELD;
  }
  if (hold) {
    const text = macosHoldText(hold.code);
    io.out(`Held: ${text.sentence}`);
    if (hold.detail) io.out(`  Observed: ${hold.detail}`);
    io.out(`  ${text.fix}`);
    return HELD;
  }
  if (untested) {
    io.out(`The running worker tests the block itself, with a test guest: when it starts, every ${PROBE_AGAIN_MS / 60_000} minutes while no guest holds a runner, and again within minutes while it is held. A test guest is never started beside a guest that holds a runner: once a test is ${PROBE_CLOSE_MS / 60_000} minutes old no new guest is started until it has been made again, and none is ever started on a test older than ${PROBE_MAX_AGE_MS / 60_000} minutes. What its test found is on the dashboard and in the worker's log.`);
    io.out("`running-man-worker macos status --probe` makes such a test now, for you to see (three starts of a test guest; it needs a free place among the Mac's two, and it is refused while a guest of this Mac holds a runner).");
  }
  if (candidate) io.out(`Every gate measured true with ${candidate.image}. To make guests from it: \`running-man-worker macos image ${candidate.image}\` (only while no guest of this worker exists; the running worker then tests it once more itself before it starts one).`);
  return OK;
}

export const createMacosKind = (options: TartOptions = {}): OwnerKind => ({
  command: "macos",
  offering: MACOS_OFFERING,
  ceiling: GUEST_CEILING,
  usage: MACOS_USAGE,
  enabled: async (home) => (await readMacosConfig(home).catch(() => ({ state: "unreadable" }))).state !== "absent",
  method: () => (context) => createTartMethod(context, options),
  async run(io, platform, positionals, values) {
    if (positionals.length !== 2 && !(positionals.length === 3 && positionals[1] === "image")) return null;
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    switch (positionals[1]) {
      case "enable":
        return enable(
          io,
          platform,
          {
            tart: text(values.tart),
            softnet: text(values.softnet),
            image: text(values.image),
            acknowledge: values["acknowledge-own-use"] === true,
            ownSession: text(values["own-session"]),
          },
          options
        );
      case "disable":
        return disable(io);
      case "status":
        return positionals.length === 2 ? status(io, platform, values.probe === true, values.json === true, options) : null;
      case "image":
        return positionals.length === 2 ? showImage(io, values.json === true) : setImage(io, positionals[2]!, options);
      default:
        return null;
    }
  },
  async check(io, platform, values) {
    const name = values["macos-image"];
    return typeof name === "string" ? checkImage(io, platform, name, values.json === true, options) : null;
  },
  async status(io) {
    const read = await readMacosConfig(io.home).catch(() => null);
    if (read === null || read.state === "absent") return [];
    if (read.state === "unreadable") return [`macOS guests: unknown (${read.problem})`];
    const max = Math.min((await readLimit(io.home)).offerings?.[MACOS_OFFERING] ?? 0, GUEST_CEILING);
    const entries = await createLedger(io.home).read();
    const guests = entries === null ? "unknown (the record cannot be read)" : String(entries.filter((entry) => entry.runnerId !== null).length);
    return [
      `macOS guests: ${read.config.acknowledgedOwnUse ? `at most ${max} at once` : `held (\`${ACKNOWLEDGE}\`)`}; image ${read.config.image}; guests recorded: ${guests} (\`running-man-worker macos status\` measures)`,
    ];
  },
  // The configured memory of the image every guest is cloned from: one read of it, through the same door as every other `tart` call.
  async reserves(io) {
    const read = await readMacosConfig(io.home).catch(() => null);
    // Held until its owner acknowledged what guests are for: nothing is started, and no program of the owner's is run.
    if (read?.state !== "set" || !read.config.acknowledgedOwnUse) return null;
    const got = await createTart(io.runner, () => {}, io.env, options.bound, undefined, options.timer)(read.config, ["get", read.config.image, "--format", "json"]);
    if (got.exitCode !== 0) return { cpus: null, memoryBytes: null };
    let cpus: unknown = null;
    try {
      cpus = (JSON.parse(got.stdout) as { CPU?: unknown } | null)?.CPU;
    } catch {
      // Not said.
    }
    return { cpus: Number.isSafeInteger(cpus) && (cpus as number) > 0 && (cpus as number) <= 1024 ? (cpus as number) : null, memoryBytes: parseVmConfig(got.stdout)?.memoryBytes ?? null };
  },
  async afterLimit(io, max) {
    const read = await readMacosConfig(io.home).catch(() => null);
    if (read?.state !== "set") return ["macOS guests are not turned on on this Mac yet: `running-man-worker macos enable`."];
    if (!read.config.acknowledgedOwnUse) return [`They stay held until \`${ACKNOWLEDGE}\`.`];
    return max ? ["Before each guest is started the worker checks that the Mac has the memory and the disk for it, and starts none where it has not."] : [];
  },
});
