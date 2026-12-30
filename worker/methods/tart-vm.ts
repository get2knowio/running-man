/**
 * The launch method `tart-vm`: a macOS job runs in a virtual machine cloned for that one runner from the image
 * the Mac's owner prepared, and deleted when the runner ends (specs/005-macos-jobs). Every `tart` call this
 * worker ever makes is in this file, through the injected command runner, with the absolute path the owner
 * recorded (`running-man-worker macos enable`): nothing is searched for at run time, nothing is installed, and
 * nothing here uses sudo on the Mac or changes a setting of it.
 *
 * What it keeps, beyond the rules of worker/method.ts:
 *   - a guest is cloned, started and ANSWERS, and is measured inside, before anything is claimed (`ready`);
 *   - the one-job configuration is the standard input of one `tart exec -i`, once, and is in no command text;
 *   - `tart run` is started in a session of its own, so a guest and its job outlive this process, and a guest is
 *     found again by its name, `running-man-<runner id>`, which the worker's ledger must also hold;
 *   - the end of a runner is its guest no longer running. No exit status of anything is ever taken for an outcome.
 *
 * NOT YET SHOWN ON A MAC: everything here was built against the operator's report of a hand evaluation
 * (specs/005-macos-jobs/evidence/tart-evaluation.md) and a scripted stand-in for `tart`. In particular the
 * own-session start by this runtime under launchd is acceptance row C-16.
 */
import { randomBytes } from "crypto";
import { rm } from "fs/promises";
import { networkInterfaces } from "os";
import type { Isolation } from "../../shared/isolation";
import {
  DISK_PER_GUEST_BYTES,
  engineShare,
  evaluateMacos,
  GUEST_CEILING,
  holdOfVerdict,
  judgeProbe,
  MACOS_NOTES,
  macosHold,
  macosHoldText,
  memoryRule,
  MACOS_OFFERING,
  MACOS_REPORT_KEYS,
  orderedMacos,
  PROBE_AGAIN_MS,
  PROBE_MAX_AGE_MS,
  READY_BOUND_MS,
  type MacosMeasured,
  type MacosNote,
  type OfferingHold,
} from "../../shared/macos";
import { TART_METHOD, type Offering } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import { createDocker } from "../docker";
import type { CommandResult, RunOptions } from "../exec";
import type { Instance, LaunchMethod, Measurement, MethodContext, MethodFactory, Offered } from "../method";
import { measureCapacity } from "../resources";
import { listen as realListen, sendTo as realSendTo, type Listen } from "./probe-listener";
import { allowedTart, CONTROL_FLAGS, isRunnerGuestName, RUN_FLAGS } from "./tart-allow";
import {
  createLedger,
  guestLogPath,
  guestName,
  measureImageDigest,
  PROBE_PREFIX,
  readMacosConfig,
  tartEnv,
  type ConfigRead,
  type Ledger,
  type LedgerEntry,
  type MacosConfig,
} from "./tart-config";
import { JOB, LAUNCHER, MEASURE, parseLines, PROBE } from "./tart-scripts";

export const TART_VM = TART_METHOD;

export { CONTROL_FLAGS, RUN_FLAGS };

/** The longest one whole test may take: three starts of its guest, each at its bound, and a margin. The listener closes after it whatever happens. */
export const PROBE_WINDOW_MS = 3 * READY_BOUND_MS + 3 * 60_000;

/** A probe guest left by an interrupted check is removed once it is this old. */
const PROBE_STALE_MS = 5 * 60_000;
const atCeiling = () => `the Mac is running as many virtual machines as it can (${GUEST_CEILING})`;

/** What a test, or the owner's own command, puts in the place of the machine. */
export interface TartOptions {
  config?: () => Promise<ConfigRead>;
  ledger?: Ledger;
  listen?: Listen;
  /** This Mac's own addresses on its networks, for the probe to try. */
  addresses?: () => string[];
  /** One random word of a check: 32 hexadecimal digits, as the listener reads them. */
  word?: () => string;
  /** One word sent to the worker's own listener from this process: that it is open and reading. */
  sendSelf?: (address: string, port: number, word: string) => Promise<void>;
  /** One wait between two looks. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface Vm {
  name: string;
  running: boolean;
}

/**
 * The machines `tart list --format json` names that are on this Mac (not images in the registry cache). Null
 * when it cannot be read — and it cannot be read when ANY entry is not in the shape this release knows: a list
 * that is partly understood is not a list of what is there.
 */
export function parseVms(stdout: string): Vm[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const vms: Vm[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.Name !== "string" || e.Name === "") return null;
    if (e.Source !== undefined && typeof e.Source !== "string") return null;
    if (typeof e.Source === "string" && e.Source.toLowerCase() !== "local") continue;
    // Whether it runs must be SAID, one way or the other: a field that is missing is not "stopped".
    const state = typeof e.State === "string" ? e.State.toLowerCase() : null;
    if (typeof e.Running !== "boolean" && state === null) return null;
    // The three states Tart has. Another word is a state this release cannot say runs or not.
    if (state !== null && state !== "running" && state !== "stopped" && state !== "suspended") return null;
    if (typeof e.Running === "boolean" && state !== null && e.Running !== (state === "running")) return null;
    vms.push({ name: e.Name, running: typeof e.Running === "boolean" ? e.Running : state === "running" });
  }
  return vms;
}

/** What `tart get <name> --format json` says of a machine's configuration; null when it cannot be read. */
export function parseVmConfig(stdout: string): { memoryBytes: number | null; os: string | null } | null {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      // Megabytes, as Tart says it. The CONFIGURED size: never what a process is seen to hold.
      memoryBytes: Number.isSafeInteger(parsed.Memory) && (parsed.Memory as number) > 0 ? (parsed.Memory as number) * 1024 ** 2 : null,
      os: typeof parsed.OS === "string" ? parsed.OS.toLowerCase() : null,
    };
  } catch {
    return null;
  }
}

const version = (text: string): string | null => /\d+\.\d+(\.\d+)?/.exec(text)?.[0] ?? null;
const lastLine = (result: CommandResult): string => ((result.stderr.trim() || result.stdout.trim()).split("\n").at(-1) ?? "").slice(0, 200) || `exit code ${result.exitCode}`;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function ownAddresses(): string[] {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) for (const entry of list ?? []) if (entry.family === "IPv4" && !entry.internal) found.push(entry.address);
  return found;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

/**
 * What Tart said when a guest did not come up, as a reason in this file's own words. Tart's own line is for the
 * worker's log on the Mac alone: nothing a tool printed is sent on as a reason.
 */
export function startFailure(log: string): string {
  if (/exceeds the system limit|limit exceeded/i.test(log)) return atCeiling();
  if (/softnet not found/i.test(log)) return "Tart could not find Softnet in the directory recorded for it; run `running-man-worker macos enable` on the Mac";
  return "the guest did not start; the worker's log on the Mac has what Tart said";
}

/** The place one more guest takes. It learns its guest's name when the guest is made, so that a running guest is not counted twice. */
interface TartPlacement {
  vmName: string | null;
}

/** What the last test by data found, with what was measured inside its guest. In memory only: a new process must test again. */
interface Probed {
  /** The image the test guest was cloned from, as it was measured then. */
  image: string;
  measured: MacosMeasured;
  /** When, by a clock that only goes forward. */
  mono: number;
}

const DIGITS = /^\d{1,3}$/;

export function createTartMethod(context: MethodContext, options: TartOptions = {}): LaunchMethod {
  const { runner, platform, log } = context;
  const readConfig = options.config ?? (() => (context.home === undefined ? Promise.resolve<ConfigRead>({ state: "absent" }) : readMacosConfig(context.home)));
  const ledger = options.ledger ?? createLedger(context.home ?? "/nonexistent");
  const listen = options.listen ?? realListen;
  const addresses = options.addresses ?? ownAddresses;
  const word = options.word ?? (() => randomBytes(16).toString("hex"));
  const sendSelf = options.sendSelf ?? ((address: string, port: number, value: string) => realSendTo(address, port, value));
  const mono = context.monotonic ?? (() => performance.now());
  const sleep = options.sleep ?? defaultSleep;
  const docker = createDocker(runner);

  /** Guests this process is still making ready: not yet a runner's, and so not yet listed as one. */
  const pending = new Set<string>();
  /** The probe guest of a check under way. */
  let probing: string | null = null;
  let probed: Probed | null = null;
  let hostHardware: string | null = null;
  let heldSaid: string | null = null;

  /**
   * Every `tart` call of this method, and nothing else: the arguments must be one of the shapes of
   * tart-allow.ts, for this worker's own names, or nothing is run at all.
   */
  const tart = (config: MacosConfig, args: string[], more: RunOptions = {}): Promise<CommandResult> => {
    if (!allowedTart(args, config.image)) {
      log(`Refused: not one of the tart commands this worker may run (${String(args[0]).slice(0, 20)}).`);
      return Promise.resolve({ exitCode: 126, stdout: "", stderr: "" });
    }
    return runner.run([config.tart, ...args], { ...more, env: tartEnv(config) });
  };
  /** What a tool said, for the worker's own log on the Mac and for nothing else. */
  const note = (what: string, result: CommandResult) => log(`macOS guests: ${what}: ${lastLine(result)}`);

  async function listVms(config: MacosConfig): Promise<Vm[] | null> {
    const listed = await tart(config, ["list", "--format", "json"]);
    return listed.exitCode === 0 ? parseVms(listed.stdout) : null;
  }

  /**
   * Whether a guest is NOT running, as seen on TWO listings a pause apart: `gone` when neither names it, `stopped`
   * when it is there and runs on neither. `running` as soon as one listing shows it running. Null when either
   * listing could not be read, or the two disagree: one empty or failed answer of a tool is never the end of a
   * guest, and never a reason to delete its disk.
   */
  async function seenTwice(config: MacosConfig, name: string, first?: Vm[] | null, stopped?: AbortSignal): Promise<"running" | "stopped" | "gone" | null> {
    const look = (vms: Vm[] | null) => (vms === null ? null : (vms.find((vm) => vm.name === name) ?? "gone"));
    const one = look(first === undefined ? await listVms(config) : first);
    if (one === null) return null;
    if (one !== "gone" && one.running) return "running";
    await sleep(context.delayMs, stopped);
    const two = look(await listVms(config));
    if (two === null) return null;
    if (two !== "gone" && two.running) return "running";
    if ((one === "gone") !== (two === "gone")) return null;
    return two === "gone" ? "gone" : "stopped";
  }

  async function configured(config: MacosConfig, name: string) {
    const got = await tart(config, ["get", name, "--format", "json"]);
    return got.exitCode === 0 ? parseVmConfig(got.stdout) : null;
  }

  /** The Mac's own side: what forbids any guest at all, and what was measured on the way. Null: Tart answers, and cannot list. */
  async function hostSide(): Promise<{ config: MacosConfig; prerequisite: OfferingHold | null; measured: MacosMeasured; vms: Vm[]; imageBytes: number | null; imageDigest: string | null; imageOs: string | null } | "absent" | null> {
    const read = await readConfig();
    if (read.state === "absent") return "absent";
    if (read.state === "unreadable") throw new Error(read.problem);
    const { config } = read;
    const measured: MacosMeasured = { image: config.image };
    const side = { config, measured, vms: [] as Vm[], imageBytes: null as number | null, imageDigest: null as string | null, imageOs: null as string | null };
    // The detail is the KEY of a fixed sentence (shared/macos.ts): what a tool said stays in this Mac's own log.
    const held = (code: string, detail: MacosNote | null) => ({ ...side, prerequisite: { code, detail } });
    // Before any program is run: a Mac whose owner has not said what the guests are for runs none.
    if (!config.acknowledgedOwnUse) return held("licence_not_acknowledged", null);
    const tool = await tart(config, ["--version"]);
    if (tool.exitCode !== 0 || version(tool.stdout) === null) return held("tart_missing", "tart_no_answer");
    measured.tart = version(tool.stdout)!;
    // Only that it is there and can be run: it is Tart that runs it, as the owner set it up.
    const softnet = await runner.run(["test", "-x", `${config.softnetDir}/softnet`]);
    if (softnet.exitCode !== 0) return held("softnet_missing", "softnet_not_runnable");
    measured.softnet = "found";
    const vms = await listVms(config);
    if (vms === null) return null;
    side.vms = vms;
    measured.guests_running = String(vms.filter((vm) => vm.running).length);
    if (!vms.some((vm) => vm.name === config.image)) return held("image_missing", "image_not_listed");
    const image = await configured(config, config.image);
    if (image === null || image.memoryBytes === null) return held("image_missing", "image_unreadable");
    // What it is must be SAID: an answer without it is not "macOS".
    if (image.os !== "darwin") return held("image_missing", image.os === null ? "image_unreadable" : "image_not_macos");
    side.imageBytes = image.memoryBytes;
    side.imageOs = image.os;
    measured.image_memory_mb = String(image.memoryBytes / 1024 ** 2);
    side.imageDigest = await measureImageDigest(runner, config);
    if (side.imageDigest === null) return held("image_changed", "image_files_unreadable");
    measured.image_id = side.imageDigest.slice(0, 19);
    if (side.imageDigest !== config.imageDigest) return held("image_changed", "image_fingerprint_differs");
    return { ...side, prerequisite: null };
  }

  const ownMaximum = async () => Math.min((await context.offeringMax?.(MACOS_OFFERING)) ?? 0, GUEST_CEILING);

  async function freeDiskBytes(config: MacosConfig): Promise<number | null> {
    const df = await runner.run(["df", "-k", config.tartHome]);
    const available = df.stdout.trim().split("\n").at(-1)?.trim().split(/\s+/)[3];
    return df.exitCode === 0 && available !== undefined && /^\d+$/.test(available) ? Number(available) * 1024 : null;
  }

  /** The terms of the memory rule, with `guests` the configured sizes of what runs now and what is about to. */
  async function memoryTerms(imageBytes: number, guestsBytes: number[]) {
    const physical = await runner.run(["sysctl", "-n", "hw.memsize"]);
    const physicalBytes = Number(physical.stdout.trim());
    if (physical.exitCode !== 0 || !Number.isSafeInteger(physicalBytes) || physicalBytes <= 0) return null;
    const engine = await measureCapacity(docker);
    const { limits, problem } = await context.resources();
    const engineBytes = engineShare(engine.memoryBytes, problem ? null : limits.memoryBytes, await context.maxRunners());
    return { physicalBytes, engineBytes, guestsBytes, thisBytes: imageBytes };
  }

  /** The configured memory of every guest that runs now, of any owner. One that cannot be read counts as the image does: never as nothing. */
  async function runningGuestsBytes(config: MacosConfig, vms: Vm[], imageBytes: number): Promise<number[]> {
    const sizes: number[] = [];
    for (const vm of vms.filter((entry) => entry.running)) sizes.push((await configured(config, vm.name))?.memoryBytes ?? imageBytes);
    return sizes;
  }

  /** What limits how many guests there may be, which is no question of safety: the owner's number, the disk, the memory. */
  async function capacityHold(side: { config: MacosConfig; vms: Vm[]; imageBytes: number | null; measured: MacosMeasured }): Promise<OfferingHold | null> {
    let hold: OfferingHold | null = null;
    const own = await ownMaximum();
    if (own === 0) hold = { code: "limit_zero", detail: null };
    const free = await freeDiskBytes(side.config);
    // The Mac's own free disk, where Tart keeps the image and every guest, and what the guests allowed need of it.
    const neededGb = (DISK_PER_GUEST_BYTES / 1024 ** 3) * Math.max(1, own);
    if (free !== null) side.measured.disk_free_gb = String(Math.floor(free / 1024 ** 3));
    side.measured.disk_needed_gb = String(neededGb);
    if (free === null || free < DISK_PER_GUEST_BYTES * Math.max(1, own)) hold ??= { code: "disk_low", detail: free === null ? ("disk_unmeasured" satisfies MacosNote) : null };
    if (side.imageBytes !== null) {
      const running = await runningGuestsBytes(side.config, side.vms, side.imageBytes);
      const now = await memoryTerms(side.imageBytes, running);
      if (now === null) hold ??= { code: "memory_insufficient", detail: "memory_unmeasured" satisfies MacosNote };
      else {
        side.measured.memory = memoryRule(now).sum;
        // Held only where not even a first guest fits; one more beside running guests is `place`'s to decline.
        const first = memoryRule({ ...now, guestsBytes: [] });
        if (!first.ok) {
          if (hold === null) side.measured.memory = first.sum;
          hold ??= { code: "memory_insufficient", detail: null };
        }
      }
    }
    return hold;
  }

  /**
   * The last test of this image, if it is young enough to start a job on — by a clock that only goes forward, so
   * that no change of the Mac's wall clock makes an old test young. Kept in memory only: a new process tests again.
   */
  function usableProbe(imageDigest: string | null): Probed | "too_old" | null {
    if (probed === null || probed.image !== imageDigest) return null;
    const age = mono() - probed.mono;
    return age >= 0 && age < PROBE_MAX_AGE_MS ? probed : "too_old";
  }
  /** Why no guest may be started on what the last test of this image found, in words; null when it proved what it must and is young enough. */
  function notProved(imageDigest: string | null): string | null {
    const tested = usableProbe(imageDigest);
    if (tested === null || tested === "too_old") return `${macosHoldText("host_block_not_measured").sentence} ${MACOS_NOTES[tested === null ? "no_probe_yet" : "probe_too_old"]}`;
    const hold = macosHold(orderedMacos(tested.measured));
    return hold === null ? null : `${macosHoldText(hold.code).sentence}${hold.detail ? ` ${hold.detail}` : ""}`;
  }
  const dueAgain = (imageDigest: string | null): boolean => {
    const last = usableProbe(imageDigest);
    // A test that proved nothing is made again at the next check: what was put right on the Mac is found without anyone typing.
    return last === null || last === "too_old" || mono() - last.mono >= PROBE_AGAIN_MS || notProved(imageDigest) !== null;
  };

  /** In `evidence` and in `facts.measured`: what was measured now, with what the last usable test of this image found. */
  function withProbe(measured: MacosMeasured, hold: OfferingHold | null, imageDigest: string | null, why?: MacosNote): MacosMeasured {
    const last = usableProbe(imageDigest);
    const all: MacosMeasured = { ...(last !== null && last !== "too_old" ? last.measured : { "sep.observed": why ?? (last === "too_old" ? "probe_too_old" : "no_probe_yet") }), ...measured };
    if (hold) {
      all.hold = hold.code;
      if (hold.detail) all.hold_detail = hold.detail;
    }
    return all;
  }

  async function hostHardwareHash(): Promise<string | null> {
    hostHardware ??= (await platform.describeHost(runner).catch(() => null))?.hardwareIdHash ?? null;
    return hostHardware;
  }

  // ── A guest ────────────────────────────────────────────────────────────────────────────────

  /**
   * `tart run` in a session of its own (research R9): started through the command runner's detached start and
   * not waited for, its output to a file of the worker's. Not proved live for this runtime under launchd: C-16.
   */
  async function guestStart(config: MacosConfig, name: string, flags: readonly string[]): Promise<string | null> {
    const started = await tart(config, ["run", name, ...flags], { detached: { log: guestLogPath(context.home ?? "/nonexistent", name), how: config.ownSession } });
    if (started.exitCode === 0) return null;
    note("tart run could not be started", started);
    return "tart run could not be started; the worker's log on the Mac has why";
  }

  /** Waits until the guest ANSWERS — its agent runs the measurement — or gives up. What it measured, or why not. */
  async function answering(config: MacosConfig, name: string, until: number, stopped?: AbortSignal): Promise<{ guest: Record<string, string> } | { failed: string; code: "guest_unreachable" | "guest_start_failed" }> {
    const begun = context.now();
    let gone = 0;
    for (;;) {
      if (stopped?.aborted || context.signal.aborted) return { failed: "stopped before the guest answered", code: "guest_start_failed" };
      const measured = await tart(config, ["exec", name, "/bin/bash", "-c", MEASURE]);
      const guest = measured.exitCode === 0 ? parseLines(measured.stdout) : {};
      if (guest.uname_s !== undefined) return { guest };
      // A guest whose `tart run` has ended will never answer: said once it was seen not running on two looks.
      const vms = await listVms(config);
      gone = vms !== null && !vms.some((vm) => vm.name === name && vm.running) ? gone + 1 : 0;
      if (gone >= 2) {
        const said = await runner.run(["tail", "-c", "2000", guestLogPath(context.home ?? "/nonexistent", name)]);
        const text = said.exitCode === 0 ? said.stdout : "";
        if (text.trim()) log(`macOS guests: ${name} did not start. Tart said: ${text.trim().split("\n").at(-1)!.slice(0, 200)}`);
        return { failed: startFailure(text), code: "guest_start_failed" };
      }
      if (context.now() >= until) return { failed: `the guest did not answer within ${Math.round((context.now() - begun) / 1000)} s`, code: "guest_unreachable" };
      await sleep(context.delayMs, stopped);
    }
  }

  /** What was measured inside a guest, as the keys the verdict reads. */
  async function guestKeys(name: string, guest: Record<string, string>): Promise<MacosMeasured> {
    // What a guest says of itself is a guest's word: each value travels only as the plain short word or number it
    // should be. Anything else is sent as "other", which no check takes for the value it wants.
    const said = (value: string | undefined): string => (value === undefined || value === "" ? "" : /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : "other");
    const keys: MacosMeasured = {
      "guest.name": name,
      "guest.product": said(guest.product),
      "guest.version": said(guest.version),
      "guest.uname_s": said(guest.uname_s),
      "guest.uname_m": said(guest.uname_m),
      "guest.arm64": said(guest.arm64),
      "guest.translated": said(guest.translated),
      "guest.vmm": said(guest.vmm),
      "guest.hw": said(guest.hw),
      "guest.shares": said(guest.shares),
      "guest.runner_magic": said(guest.runner_magic),
      "guest.runner_version": version(guest.runner_version ?? "") ?? "",
    };
    const host = await hostHardwareHash();
    if (host) keys["host.hw"] = host;
    return keys;
  }

  /**
   * Stops and deletes one guest of this worker's, by the exact name in its ledger, and confirms it is gone. Its
   * disk is deleted only after it was seen NOT running on two listings a pause apart; where that cannot be seen,
   * nothing is deleted and the caller is told.
   */
  async function removeGuest(name: string): Promise<{ removed: boolean; detail?: string }> {
    const read = await readConfig();
    if (read.state !== "set") return { removed: false, detail: "what `running-man-worker macos enable` recorded cannot be read, so Tart cannot be asked" };
    const { config } = read;
    const first = await listVms(config);
    if (first === null) return { removed: false, detail: "tart list did not answer" };
    if (first.find((vm) => vm.name === name)?.running) await tart(config, ["stop", name]);
    const seen = await seenTwice(config, name);
    if (seen === null) return { removed: false, detail: "tart list did not answer the same twice, so nothing was deleted" };
    if (seen === "running") return { removed: false, detail: `the virtual machine ${name} is still running` };
    if (seen === "stopped") {
      await tart(config, ["delete", name]);
      if ((await seenTwice(config, name)) !== "gone") return { removed: false, detail: `the virtual machine ${name} is still present` };
    }
    await ledger.remove(name);
    if (context.home !== undefined) await rm(guestLogPath(context.home, name), { force: true }).catch(() => {});
    return { removed: true };
  }

  const ownEntry = async (name: string): Promise<LedgerEntry | null | undefined> => {
    const entries = await ledger.read();
    return entries === null ? null : entries.find((entry) => entry.vmName === name);
  };

  async function remove(runnerId: string): Promise<{ removed: boolean; detail?: string }> {
    const name = guestName(runnerId);
    const entry = await ownEntry(name);
    if (entry === null) return { removed: false, detail: "this Mac's record of the virtual machines it made cannot be read, so none is removed" };
    pending.delete(runnerId);
    // Nothing of this worker's carries that runner's id. A machine that is merely called so is not touched.
    if (entry === undefined || entry.runnerId !== runnerId) return { removed: true };
    return removeGuest(name);
  }

  /** This worker's own guests of runners, as they are now. Null when the ledger or Tart cannot be read. */
  async function instances(runnerId?: string): Promise<Instance[] | null> {
    const read = await readConfig();
    if (read.state === "absent") return [];
    if (read.state === "unreadable") return null;
    const entries = await ledger.read();
    if (entries === null) return null;
    const mine = entries.filter((entry) => entry.runnerId !== null && (runnerId === undefined || entry.runnerId === runnerId) && !pending.has(entry.runnerId));
    // Nothing of this worker's to ask about: Tart is not asked, and a Mac without it is not silent for that.
    if (mine.length === 0 && entries.length === 0) {
      // And where the owner has not said what guests are for, no program of theirs is run at all.
      if (!read.config.acknowledgedOwnUse) return [];
      const tool = await tart(read.config, ["--version"]);
      return tool.exitCode === 0 ? [] : null;
    }
    const vms = await listVms(read.config);
    if (vms === null) return null;
    const out: Instance[] = [];
    for (const entry of mine) {
      // "Not running" and "not there" are said of a guest only when two listings a pause apart agree on it.
      const seen = vms.find((candidate) => candidate.name === entry.vmName)?.running ? "running" : await seenTwice(read.config, entry.vmName, vms);
      if (seen === null) return null;
      if (seen !== "gone") out.push({ runnerId: entry.runnerId!, containerId: entry.vmName, state: seen === "running" ? "running" : "exited", hostLabel: entry.hostId });
    }
    return out;
  }

  /**
   * Resolves true when the guest is no longer running, which is the end of its runner — never with an exit
   * status. False when the worker is stopping first: the guest goes on, and the next process finds it.
   */
  async function untilEnded(name: string): Promise<boolean> {
    for (;;) {
      if (context.signal.aborted) return false;
      const read = await readConfig();
      // Not being able to ask is not the guest having gone, and neither is one listing that does not show it running.
      const seen = read.state === "set" ? await seenTwice(read.config, name, undefined, context.signal) : null;
      if (context.signal.aborted) return false;
      if (seen === "stopped" || seen === "gone") return true;
      await sleep(context.delayMs * 2, context.signal);
    }
  }

  // ── The probe by data ──────────────────────────────────────────────────────────────────────

  /**
   * One test by data, with one test guest started three times: WITHOUT the block (the control, before), WITH it,
   * and without it again (the control, after). In each start the guest sends a random word of its own to the
   * worker's listener on this Mac — to the guest's gateway address and to each of the Mac's own addresses. The
   * finding "not reached" is said only when the word of the blocked start did NOT arrive while the listener could
   * have received it, the script in the guest ran to its end and tried the address, and BOTH controls arrived.
   * Anything else is "not measured", which holds. The guest is removed in every outcome.
   */
  async function probe(config: MacosConfig): Promise<{ measured: MacosMeasured; failure: OfferingHold | null }> {
    const name = `${PROBE_PREFIX}${context.now().toString(36)}`;
    const measured: MacosMeasured = { "sep.how": "by_data", "sep.control": "not_reached", "sep.host": "not_measured", "sep.own": "not_measured", probed_at: String(context.now()) };
    const failed = (code: string, why: MacosNote) => ({ measured: { ...measured, "sep.observed": why }, failure: { code, detail: why } });
    const own = addresses().filter((address) => IPV4.test(address)).slice(0, 4);
    const targets = ["gw", ...own.map((_, index) => `a${index}`)];
    const PHASES = ["before", "blocked", "after"] as const;
    const words = new Map<string, string>();
    for (const phase of PHASES) for (const target of targets) words.set(`${phase}.${target}`, word());
    for (const self of ["self.before", "self.after"]) words.set(self, word());
    let listener: Awaited<ReturnType<Listen>> | null = null;
    probing = name;
    try {
      try {
        listener = await listen("0.0.0.0", words, { windowMs: PROBE_WINDOW_MS });
      } catch {
        return failed("host_block_not_measured", "cannot_listen");
      }
      const heard = listener;
      const port = String(heard.port);
      // The worker's own word to its own listener: that it is open and reading, before anything is concluded from silence.
      await sendSelf("127.0.0.1", heard.port, words.get("self.before")!);
      const selfBefore = heard.read("self.before") === true;
      await ledger.add({ vmName: name, runnerId: null, hostId: context.hostId ?? null, createdAt: context.now(), startedAt: null });
      const cloned = await tart(config, ["clone", config.image, name]);
      if (cloned.exitCode !== 0) {
        note("tart clone of a test guest failed", cloned);
        return failed("guest_start_failed", "clone_failed");
      }

      /** One start of the test guest: up, the script run with this start's words on standard input, down again. */
      const start = async (phase: (typeof PHASES)[number]): Promise<{ done: boolean; gwTried: boolean; said: Record<string, string> } | { failure: ReturnType<typeof failed> }> => {
        const blocked = phase === "blocked";
        const begun = await guestStart(config, name, blocked ? RUN_FLAGS : CONTROL_FLAGS);
        if (begun !== null) return { failure: failed("guest_start_failed", "start_failed") };
        await ledger.started(name, context.now());
        const up = await answering(config, name, context.now() + READY_BOUND_MS);
        if ("failed" in up) return { failure: failed(up.code, context.signal.aborted ? "stopped" : up.code === "guest_unreachable" ? "no_answer" : "start_failed") };
        // What the guest is, is measured in the start that is like a job's: with the block.
        if (blocked) Object.assign(measured, await guestKeys(name, up.guest));
        // The words on standard input; a mode, a port and addresses, each a checked shape, the only values on the command line.
        const sent = await tart(config, ["exec", "-i", name, "/bin/bash", "-c", PROBE, "probe", blocked ? "full" : "send", port, ...own], { stdin: `${targets.map((target) => words.get(`${phase}.${target}`)).join("\n")}\n` });
        const said = sent.exitCode === 0 ? parseLines(sent.stdout) : {};
        // Read only when it ran to its end and every count is a number: half an answer is no answer.
        const done = said.probe === "done" && said.sender === "present" && DIGITS.test(said.tried ?? "") && DIGITS.test(said.connected ?? "") && (said.gw_tried === "0" || said.gw_tried === "1");
        await tart(config, ["stop", name]);
        // Down before it is started again: seen stopped on two looks, within the bound of a start.
        const until = context.now() + READY_BOUND_MS;
        for (;;) {
          const seen = await seenTwice(config, name);
          if (seen === "stopped") break;
          if (seen === "gone" || context.signal.aborted || context.now() >= until) return { failure: failed("guest_start_failed", context.signal.aborted ? "stopped" : "start_failed") };
          await sleep(context.delayMs);
        }
        return { done, gwTried: done && said.gw_tried === "1", said };
      };

      const before = await start("before");
      if ("failure" in before) return before.failure;
      const during = await start("blocked");
      if ("failure" in during) return during.failure;
      const after = await start("after");
      if ("failure" in after) return after.failure;
      await sendSelf("127.0.0.1", heard.port, words.get("self.after")!);
      const selfAfter = heard.read("self.after") === true;

      if (during.done) {
        // Said by the guest in a word each way; anything else is "not measured", which holds.
        if (during.said.dns === "resolved" || during.said.dns === "failed") measured.dns = during.said.dns;
        if (during.said.github === "reached" || during.said.github === "not_reached") measured.github = during.said.github;
      }
      // A control counts only where the script ran to its end and tried the address; otherwise it did not arrive.
      const control = (phase: "before" | "after", ran: { done: boolean; gwTried: boolean }, target: string) => (ran.done && (target !== "gw" || ran.gwTried) ? heard.read(`${phase}.${target}`) : false);
      const ownBlocked = own.length === 0 ? null : targets.slice(1).map((target) => heard.read(`blocked.${target}`)).reduce<boolean | null>((all, one) => (all === true || one === true ? true : all === null || one === null ? null : false), false);
      const judged = judgeProbe({
        before: control("before", before, "gw"),
        blocked: heard.read("blocked.gw"),
        after: control("after", after, "gw"),
        sent: during.done && during.gwTried,
        listener: selfBefore && selfAfter,
        ownBlocked,
        ownControl: own.length > 0 && targets.slice(1).every((target) => control("before", before, target) === true && control("after", after, target) === true),
      });
      measured["sep.host"] = judged.host;
      measured["sep.own"] = judged.own;
      measured["sep.control"] = judged.control;
      measured["sep.observed"] = judged.observed;
      return { measured, failure: null };
    } finally {
      listener?.close();
      probing = null;
      const removed = await removeGuest(name).catch((error) => ({ removed: false, detail: String(error) }));
      if (!removed.removed) log(`Note: the test guest ${name} could not be removed (${removed.detail}); it is removed at the next reconciliation.`);
    }
  }

  const offeringOf = (measured: MacosMeasured, max: number): Offered => ({ os: "macos", arch: "arm64", method: TART_VM, max, evidence: orderedMacos(measured, MACOS_REPORT_KEYS) });

  return {
    method: TART_VM,
    // `tart run` has a session of its own: a guest and its job go on when the worker stops (FR-031).
    outlives: true,
    // A hold cleared on the Mac shows at the next report, not half a minute later.
    reportsAfterCheck: true,
    runs: (offering: Offering) => offering.os === "macos" && offering.arch === "arm64" && offering.method === TART_VM,

    async offerings({ host }) {
      // From measurement, never from a name: a native worker on Apple Silicon running macOS, or nothing.
      if (platform.name !== "darwin" || platform.nativeArch(host) !== "arm64") return [];
      const side = await hostSide();
      if (side === "absent") return [];
      if (side === null) return null;
      const hold = side.prerequisite ?? (await capacityHold(side));
      const measured = withProbe(side.measured, hold, side.imageDigest);
      const why = macosHold(orderedMacos(measured));
      const said = why ? `${why.code}${why.detail ? ` (${why.detail})` : ""}` : "";
      if (said !== heldSaid) {
        if (why) log(`macOS guests are held: ${macosHoldText(why.code).sentence} ${macosHoldText(why.code).fix}${why.detail ? ` Observed: ${why.detail}` : ""}`);
        else if (heldSaid !== null) log("macOS guests are no longer held.");
      }
      heldSaid = said;
      return [offeringOf(measured, await ownMaximum())];
    },

    async measure({ offering, imageRef, purpose }): Promise<Measurement> {
      const errors: Facts["errors"] = [];
      const facts: Facts = {
        host: await platform.measureHost(runner, context.processArch, errors),
        engine: { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null },
        // The server's runner image is a container's and means nothing here: it is said back so that the
        // check is known to be the one asked for. What a guest is made from is `id`, measured on this Mac.
        image: { ref: imageRef, present: null, id: null, repoDigests: [], os: null, architecture: null, pullError: null },
        runnerBinary: { path: null, containerUnameM: null, elfMachine: null },
        errors,
        measured: {},
      };
      const key = offering ?? MACOS_OFFERING;
      let side: Awaited<ReturnType<typeof hostSide>>;
      try {
        side = await hostSide();
      } catch (error) {
        side = "absent";
        log(`macOS guests: what \`macos enable\` recorded could not be read (${error instanceof Error ? error.message.slice(0, 200) : "unreadable"}).`);
        errors.push({ check: "offering", message: "config_unreadable" satisfies MacosNote });
      }
      // The message of such an error is the KEY of a fixed sentence: nothing a tool said, and no path.
      if (side === null) errors.push({ check: "offering", message: "listing_unreadable" satisfies MacosNote });
      if (side === "absent" && errors.length === 0) errors.push({ check: "offering", message: "no_measurements" satisfies MacosNote });
      if (side === null || side === "absent") return { offering: key, facts, verdict: evaluateMacos(facts, { guest: purpose === "check" }) };
      facts.image = { ...facts.image, present: side.imageBytes !== null, id: side.imageDigest, os: side.imageOs, architecture: null };
      // A test guest is a guest: none is made where the owner allows none (and so has not acknowledged what guests
      // are for — the start without the block is a test guest's alone, and is made only behind that acknowledgement),
      // or where the Mac has no room for one. The test is made again once the last one is half its allowed age.
      let why: MacosNote | undefined;
      if (purpose === "check" && side.prerequisite === null && side.imageDigest !== null && !context.signal.aborted && (await capacityHold(side)) === null && dueAgain(side.imageDigest)) {
        // A test needs a place among the Mac's guests. Where there is none now, what the last test found stands while it is young enough.
        if (side.vms.filter((vm) => vm.running).length < GUEST_CEILING) {
          const found = await probe(side.config);
          probed = { image: side.imageDigest, measured: found.measured, mono: mono() };
          if (found.failure) log(`macOS guests: the test guest could not be used (${found.failure.code}: ${MACOS_NOTES[found.failure.detail as MacosNote] ?? ""}).`);
        } else {
          why = "no_room_for_probe";
          log("macOS guests: no test guest was made now, because the Mac is running as many virtual machines as it can.");
        }
      }
      // What forbids any guest is part of the verdict. How many there may be is not: that is said with the offering, and decided at `place`.
      facts.measured = orderedMacos(withProbe(side.measured, side.prerequisite, side.imageDigest, usableProbe(side.imageDigest) === null ? why : undefined));
      return { offering: key, facts, verdict: evaluateMacos(facts, { guest: purpose === "check" }) };
    },

    /**
     * Not measured by this method, on purpose: what `isolation` records is whether two runners of a host reach
     * each other, as the container method measures it, and the server keeps one such record for a host. Whether a
     * guest reaches the Mac is this method's own gate (the probe by data), and holds the offering by itself.
     */
    isolation: async (): Promise<Isolation | undefined> => undefined,

    async imageId() {
      const read = await readConfig();
      return read.state === "set" && read.config.acknowledgedOwnUse ? measureImageDigest(runner, read.config) : null;
    },

    /** What an earlier process or an interrupted start left half-made, where it is certainly over. */
    async sweep() {
      const read = await readConfig().catch(() => null);
      if (read?.state !== "set") return;
      const entries = await ledger.read();
      if (entries === null || entries.length === 0) return;
      const vms = await listVms(read.config);
      if (vms === null) return;
      for (const entry of entries) {
        if (entry.vmName === probing || (entry.runnerId !== null && pending.has(entry.runnerId))) continue;
        // Nothing is dropped or deleted on one look: what a guest is now is what two listings a pause apart agree on.
        const seen = await seenTwice(read.config, entry.vmName, vms);
        if (seen === null) continue;
        // A test guest that an interrupted check left: no runner's (it is given no job, ever), and old enough that
        // no check is still using it. It is the only guest a sweep ever stops.
        if (entry.runnerId === null) {
          if (seen === "gone") await ledger.remove(entry.vmName).catch(() => {});
          else if (context.now() - entry.createdAt >= PROBE_STALE_MS) await removeGuest(entry.vmName);
          continue;
        }
        // A runner's guest that runs may be running a job: never touched here.
        if (seen === "running") continue;
        // Recorded and no longer there: the record alone is left to drop.
        if (seen === "gone") await ledger.remove(entry.vmName).catch(() => {});
        // A clone that was never started, and that nobody here is starting: nothing ever ran in it.
        else if (entry.startedAt === null) await removeGuest(entry.vmName);
      }
    },

    async place(reservations) {
      const held = reservations.held() as TartPlacement[];
      // Before anything is asked of Tart: this process alone already holds as many as a Mac may run.
      if (held.length >= GUEST_CEILING) return { refused: atCeiling() };
      const own = await ownMaximum();
      if (own === 0) return { refused: `${macosHoldText("limit_zero").sentence} ${macosHoldText("limit_zero").fix}` };
      const read = await readConfig();
      if (read.state !== "set") return { refused: "macOS guests are not turned on on this Mac (`running-man-worker macos enable`)" };
      const { config } = read;
      const [vms, entries] = [await listVms(config), await ledger.read()];
      if (vms === null || entries === null) return { refused: "the virtual machines already here cannot be listed, so it cannot be told whether there is room for another" };
      const running = vms.filter((vm) => vm.running);
      // A place held by a launch whose guest already runs is that guest: counted once.
      const unlisted = held.filter((placement) => placement.vmName === null || !running.some((vm) => vm.name === placement.vmName));
      if (running.length + unlisted.length >= GUEST_CEILING) return { refused: atCeiling() };
      const mine = running.filter((vm) => entries.some((entry) => entry.vmName === vm.name && entry.runnerId !== null)).length + unlisted.length;
      if (mine >= own) return { refused: `this Mac allows at most ${own} macOS guest(s) at once (\`running-man-worker limit --offering ${MACOS_OFFERING} <n>\`, 2 at most)` };
      // At the launch itself, not only when the kind was turned on: the image must still be the one that was pinned,
      // and the test of the block must be of THIS image and young enough, by a clock that only goes forward.
      const digest = await measureImageDigest(runner, config);
      if (digest === null || digest !== config.imageDigest) return { refused: `${macosHoldText("image_changed").sentence} ${macosHoldText("image_changed").fix}` };
      const unproved = notProved(digest);
      if (unproved !== null) return { refused: unproved };
      const image = await configured(config, config.image);
      if (image === null || image.memoryBytes === null) return { refused: "the image's configured memory could not be read, so it cannot be told whether the Mac has room for a guest" };
      const terms = await memoryTerms(image.memoryBytes, [...(await runningGuestsBytes(config, vms, image.memoryBytes)), ...unlisted.map(() => image.memoryBytes!)]);
      if (terms === null) return { refused: "the Mac's memory could not be measured, so no guest is started" };
      const rule = memoryRule(terms);
      if (!rule.ok) return { refused: rule.refusal! };
      const free = await freeDiskBytes(config);
      if (free === null || free < DISK_PER_GUEST_BYTES) return { refused: `the Mac has too little free disk for a guest: ${free === null ? "it could not be measured" : `${Math.floor(free / 1024 ** 3)} GB free, ${DISK_PER_GUEST_BYTES / 1024 ** 3} GB needed`}` };
      const placement: TartPlacement = { vmName: null };
      reservations.hold(placement);
      return { placement };
    },

    /** Clone, start in a session of its own, wait until the guest ANSWERS, measure inside: all before anything is claimed. */
    async ready({ runner: asked, hostId, measurement, placement, stopped, deadline }) {
      const read = await readConfig();
      if (read.state !== "set") return "macOS guests are not turned on on this Mac";
      const { config } = read;
      const name = guestName(asked.id);
      // A guest is named by a runner id as the server makes them, or it is not made: a name is an argument of every command about it.
      if (!isRunnerGuestName(name)) return "the server named a runner in a shape this worker does not know, so no guest was made for it";
      // At the clone itself: what is cloned is the image that was pinned and tested, or nothing is.
      const digest = await measureImageDigest(runner, config);
      if (digest === null || digest !== config.imageDigest) return `${macosHoldText("image_changed").sentence} ${macosHoldText("image_changed").fix}`;
      const unproved = notProved(digest);
      if (unproved !== null) return unproved;
      (placement as TartPlacement).vmName = name;
      pending.add(asked.id);
      // Written before the clone, so that an interruption at any later point leaves something the next start finds.
      await ledger.add({ vmName: name, runnerId: asked.id, hostId, createdAt: context.now(), startedAt: null });
      const cloned = await tart(config, ["clone", config.image, name]);
      if (cloned.exitCode !== 0) {
        note(`tart clone of ${name} failed`, cloned);
        return "tart clone failed; the worker's log on the Mac has what Tart said";
      }
      if (stopped.aborted) return "stopped before the guest was started";
      const started = await guestStart(config, name, RUN_FLAGS);
      if (started !== null) return started;
      await ledger.started(name, context.now());
      const up = await answering(config, name, Math.min(context.now() + READY_BOUND_MS, deadline), stopped);
      if ("failed" in up) return up.failed;
      // What the claim is judged by: what THIS guest was measured to be, from inside it.
      measurement.facts.measured = orderedMacos({ ...(measurement.facts.measured as MacosMeasured), ...(await guestKeys(name, up.guest)) });
      measurement.verdict = evaluateMacos(measurement.facts);
      if (!measurement.verdict.pass) {
        const reason = measurement.verdict.reasons[0]!;
        const hold = holdOfVerdict(measurement.verdict);
        return hold ? `${macosHoldText(hold).sentence} (${reason.observed})` : reason.message;
      }
      return null;
    },

    prepare: async () => null,

    async run({ runner: asked, jitConfig }) {
      const read = await readConfig();
      if (read.state !== "set") return { exitCode: null, neverStarted: "macOS guests are not turned on on this Mac" };
      const name = guestName(asked.id);
      // The one place the one-job configuration goes: the standard input of this one process. The command's own
      // text is a constant, and nothing the launcher prints but its one word is ever repeated.
      const session = await tart(read.config, ["exec", "-i", name, "/bin/bash", "-c", LAUNCHER], { stdin: `${jitConfig}\n` });
      const said = session.stdout.trim().split("\n").at(-1)?.trim();
      if (session.exitCode !== 0 || said !== "started") {
        const what = said === "failed" ? "the launcher in the guest said `failed`" : said === "started" ? "the launcher said `started` and its command failed" : "the launcher in the guest said nothing";
        // Nothing that Tart or the guest printed is repeated: either may have echoed what it was given.
        return { exitCode: null, neverStarted: `the runner could not be started in its guest: ${what} (tart exec ended with ${session.exitCode})` };
      }
      // From now on it is a runner's: listed, counted, and found again by its name by whoever runs next.
      pending.delete(asked.id);
      // Stays with it. The guest shuts itself down when its runner ends; that, and nothing else, is the end.
      return (await untilEnded(name)) ? { exitCode: null, neverStarted: null } : { exitCode: null, neverStarted: null, left: true };
    },

    list: instances,

    async leftovers() {
      // A guest has no network of its own to leave behind: Softnet ends with `tart run`. Guests are `list`'s.
      const read = await readConfig();
      return read.state === "unreadable" || (await ledger.read()) === null ? null : [];
    },

    remove,

    async removeInstance(instanceId) {
      const entry = await ownEntry(instanceId);
      if (entry) await removeGuest(instanceId);
    },

    /** The end of a guest this process did not start. Always null: there is no exit status to give, and the caller then looks. */
    async wait(instanceId) {
      if (await ownEntry(instanceId)) await untilEnded(instanceId);
      return null;
    },

    async job(instanceId) {
      const read = await readConfig();
      if (read.state !== "set" || !(await ownEntry(instanceId))) return "unknown";
      const asked = await tart(read.config, ["exec", instanceId, "/bin/bash", "-c", JOB]);
      // Answered in a word by the guest itself. A status alone — of Tart, of the agent, of anything — is no answer,
      // and neither is an empty one: only `job=none` is "none".
      const said = asked.exitCode === 0 ? parseLines(asked.stdout).job : undefined;
      return said === "running" ? "running" : said === "none" ? "none" : "unknown";
    },
  };
}

export const tartVm: MethodFactory = (context) => createTartMethod(context);
