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
import { createHash, randomBytes } from "crypto";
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
  PROBE_CLOSE_MS,
  PROBE_MAX_AGE_MS,
  PROBE_OWN_ADDRESSES,
  READY_BOUND_MS,
  type MacosMeasured,
  type MacosNote,
  type OfferingHold,
} from "../../shared/macos";
import { TART_METHOD, type Offering } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import { createDocker } from "../docker";
import type { CommandResult, CommandRunner, RunOptions } from "../exec";
import type { Instance, LaunchMethod, Measurement, MethodContext, MethodFactory, Offered, Placement, Reservations } from "../method";
import { measureCapacity } from "../resources";
import { listen as realListen, sendTo as realSendTo, type Listen, type ProbeListener } from "./probe-listener";
import { allowedTart, CONTROL_FLAGS, isRunnerGuestName, RUN_FLAGS } from "./tart-allow";
import {
  createLedger,
  DF,
  guestLogPath,
  guestName,
  measureImageDigest,
  measureSoftnet,
  PROBE_PREFIX,
  readMacosConfig,
  SYSCTL,
  TAIL,
  tartEnv,
  TEST,
  type ConfigRead,
  type Ledger,
  type LedgerEntry,
  type MacosConfig,
} from "./tart-config";
import { JOB, LAUNCHER, MEASURE, parseLines, PROBE } from "./tart-scripts";

export const TART_VM = TART_METHOD;

export { CONTROL_FLAGS, RUN_FLAGS };

/**
 * The longest each `tart` call may take, by its shape. NO call is waited for without a bound: a job with root in
 * its guest can freeze the guest's agent, and one command that never returns would otherwise stop everything the
 * worker does, for every kind of runner on the Mac. A call that runs out of its time is stopped and reads as
 * exit 124 — "no answer", which every caller takes for "cannot tell" or "failed", never for "ended" or "safe".
 */
export const TART_BOUNDS_MS = {
  version: 10_000,
  list: 20_000,
  get: 20_000,
  /** A copy-on-write clone of the image. */
  clone: 180_000,
  /** Only the START of `tart run`: it is not waited for. */
  run: 20_000,
  /** Tart's own `stop` waits 30 s for the guest and then ends it. */
  stop: 45_000,
  delete: 60_000,
  measure: 20_000,
  job: 15_000,
  /** The launcher waits up to 20 s in the guest for the runner's listener. */
  launcher: 60_000,
  /** The whole test script: its waits for the network, two sendings, one question over UDP. */
  probe: 150_000,
} as const;
export type TartShape = keyof typeof TART_BOUNDS_MS;
export const TIMED_OUT = 124;
/**
 * After a call that asks Tart itself (not a guest's agent) ran out of its time, the calls that ask Tart itself
 * are answered "no answer" at once for this long, without being made: the worker's one loop serves every kind
 * of runner on the Mac, and a Tart that hangs must cost it one bound now and then, not one bound for each call.
 */
export const TART_QUIET_MS = 60_000;

/**
 * What runs a call out of its time: `fire` is called once `ms` have passed, unless what this returns was called
 * first. The machine's own timer, but for a test, which lets a bound run out without any time passing.
 */
export type TartTimer = (ms: number, fire: () => void) => () => void;
const realTimer: TartTimer = (ms, fire) => {
  const set = setTimeout(fire, ms);
  return () => clearTimeout(set);
};

const shapeOf = (args: readonly string[]): TartShape => {
  const [command] = args;
  if (command === "exec") {
    const script = args[1] === "-i" ? args[5] : args[4];
    return script === LAUNCHER ? "launcher" : script === PROBE ? "probe" : script === JOB ? "job" : "measure";
  }
  return command === "--version" ? "version" : command === "list" || command === "get" || command === "clone" || command === "run" || command === "stop" || command === "delete" ? command : "version";
};

type TartCall = (config: Pick<MacosConfig, "tart" | "softnetDir" | "tartHome" | "image">, args: string[], more?: RunOptions) => Promise<CommandResult>;

/**
 * Every `tart` call this worker makes, from the method and from the owner's commands alike, and nothing else:
 * the arguments must be one of the shapes of tart-allow.ts, for this worker's own names, or nothing is run at
 * all; the environment is `tartEnv` and nothing more; and the call has its shape's bound.
 */
export function createTart(
  runner: CommandRunner,
  log: (line: string) => void,
  env: Record<string, string | undefined>,
  bound: (shape: TartShape, ms: number) => number = (_shape, ms) => ms,
  mono: () => number = () => performance.now(),
  timer: TartTimer = realTimer
): TartCall {
  /** Until when (by the clock that only goes forward) Tart itself is not asked. */
  let quietUntil = -Infinity;
  return (config, args, more = {}) => {
    if (!allowedTart(args, config.image)) {
      log(`Refused: not one of the tart commands this worker may run (${String(args[0]).slice(0, 20)}).`);
      return Promise.resolve({ exitCode: 126, stdout: "", stderr: "" });
    }
    const shape = shapeOf(args);
    const ofTart = args[0] !== "exec";
    if (ofTart && mono() < quietUntil) return Promise.resolve({ exitCode: TIMED_OUT, stdout: "", stderr: "" });
    const ms = bound(shape, TART_BOUNDS_MS[shape]);
    const timeout = new AbortController();
    return new Promise<CommandResult>((resolve) => {
      // Resolved here whatever the program does with the signal: a child that cannot be stopped is still not waited for.
      const cancel = timer(ms, () => {
        timeout.abort();
        if (ofTart) quietUntil = mono() + TART_QUIET_MS;
        log(`macOS guests: \`tart ${shape === "version" ? "--version" : shape}\` did not answer within ${Math.round(ms / 1000)} s; it was stopped, and counts as no answer.`);
        resolve({ exitCode: TIMED_OUT, stdout: "", stderr: "" });
      });
      const ended = (result: CommandResult) => {
        cancel();
        resolve(result);
      };
      runner.run([config.tart, ...args], { ...more, signal: more.signal ? AbortSignal.any([timeout.signal, more.signal]) : timeout.signal, env: tartEnv(config, env), envOnly: true }).then(ended, () => ended({ exitCode: 127, stdout: "", stderr: "" }));
    });
  };
}

/** The longest the listeners of one start of a test are open: the script's own bound, and a margin. They are closed as soon as the script has ended. */
export const PROBE_WINDOW_MS = TART_BOUNDS_MS.probe + 30_000;
/** A guest whose agent did not answer in time is not asked again for this long: each asking would hold the worker for the bound again. */
export const AGENT_QUIET_MS = 5 * 60_000;
/** A test whose age the wall clock and the clock that only goes forward disagree on by more than this is of unknown age: the Mac slept, or its clock was set. */
export const CLOCKS_APART_MS = 60_000;
/** What `place` and `ready` say while the kind's places are closed for the test. Fixed words. */
export const CLOSED_FOR_TEST = "a test that a guest cannot reach this Mac is under way or due, and no guest is started beside a test guest; the kind opens again by itself once the test has been made";

/** What `ready` says when what `macos enable` recorded was changed between its reading it and its recording a guest. Fixed words. */
export const CHANGED_MEANWHILE = "what is recorded for macOS guests on this Mac (`running-man-worker macos …`) was changed while this guest was being prepared, so it was not made; the next one is made from what is recorded now";

/** A probe guest left by an interrupted check — of this process or of the owner's own command — is removed once it is older than a whole test can take. */
export const PROBE_STALE_MS = 3 * (READY_BOUND_MS + PROBE_WINDOW_MS + TART_BOUNDS_MS.stop + READY_BOUND_MS) + TART_BOUNDS_MS.clone;
const atCeiling = () => `the Mac is running as many virtual machines as it can (${GUEST_CEILING})`;

/** What a test, or the owner's own command, puts in the place of the machine. */
export interface TartOptions {
  config?: () => Promise<ConfigRead>;
  ledger?: Ledger;
  listen?: Listen;
  /** This Mac's own addresses on its networks, as they are when asked: IPv4 as written, IPv6 with `%<interface>` where it is of one link. */
  addresses?: () => string[];
  /** The bound of one `tart` call, where a test shortens it. */
  bound?: (shape: TartShape, ms: number) => number;
  /** What runs a `tart` call out of its bound, where a test lets the bound run out itself. */
  timer?: TartTimer;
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
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.internal) continue;
      if (entry.family === "IPv4") found.push(entry.address);
      else if (entry.family === "IPv6") found.push(entry.scopeid ? `${entry.address}%${name}` : entry.address);
    }
  }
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
  /**
   * What the test was made WITH, as one digest: the image as it was measured then, Tart's version, the softnet
   * program's own SHA-256, where each of them and Tart's machines are, and the flags a guest is started with.
   * A test stands only for exactly that: when any of it changes, the test is of something else.
   */
  basis: string;
  measured: MacosMeasured;
  /** When, by a clock that only goes forward, and by the wall clock: the two must agree on its age. */
  mono: number;
  wall: number;
}

/** What one start of the test guest found. */
interface Phase {
  /** The script ran to its end and its answer was whole. */
  done: boolean;
  gwTried: boolean;
  v6Tried: boolean;
  /** The words were sent after the guest's own network was shown to work (the blocked start only). */
  live: boolean;
  gw: boolean | null;
  /** By address: each of the Mac's own addresses that was tried in this start (the gateway address is not one of them). */
  own: Record<string, boolean | null>;
  v6: boolean | null;
  /** The worker's own words reached its listener on that address, before and after the script. */
  selfGw: boolean;
  selfOwn: boolean;
  selfV6: boolean;
  udp53: string | undefined;
  said: Record<string, string>;
  guest: Record<string, string>;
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
  /** Guests whose agent did not answer in time, and when (by the clock that only goes forward). */
  const quiet = new Map<string, number>();

  /** Guests this process is still making ready: not yet a runner's, and so not yet listed as one. */
  const pending = new Set<string>();
  /** The probe guest of a check under way. */
  let probing: string | null = null;
  let probed: Probed | null = null;
  let hostHardware: string | null = null;
  let heldSaid: string | null = null;

  const tart = createTart(runner, log, context.env, options.bound, mono, options.timer);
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
  async function lookedTwice(config: MacosConfig, name: string, first?: Vm[] | null, stopped?: AbortSignal): Promise<"running" | "stopped" | "gone" | "unanswered" | "changed"> {
    const look = (vms: Vm[] | null) => (vms === null ? null : (vms.find((vm) => vm.name === name) ?? "gone"));
    const one = look(first === undefined ? await listVms(config) : first);
    if (one === null) return "unanswered";
    if (one !== "gone" && one.running) return "running";
    await sleep(context.delayMs, stopped);
    const two = look(await listVms(config));
    if (two === null) return "unanswered";
    if (two !== "gone" && two.running) return "running";
    if ((one === "gone") !== (two === "gone")) return "changed";
    return two === "gone" ? "gone" : "stopped";
  }

  /** Two listings a pause apart that agree on one guest; null where Tart did not answer or the two differ. */
  async function seenTwice(config: MacosConfig, name: string, first?: Vm[] | null, stopped?: AbortSignal): Promise<"running" | "stopped" | "gone" | null> {
    const seen = await lookedTwice(config, name, first, stopped);
    return seen === "unanswered" || seen === "changed" ? null : seen;
  }

  /** How many more pairs of listings a removal makes when a pair differed: another actor's work, which has an end. */
  const LOOKS_AGAIN = 2;
  /**
   * The same for a removal, which is not alone on a Mac: the owner's own command, another process of this worker
   * or `tart` typed by hand may stop or delete the very guest between two listings. Two that DIFFER are then not
   * "cannot tell" but a change seen under way: looked at again, a fixed number of times, until two agree. Two
   * that agree are still required before anything is deleted or called gone; a listing Tart did not answer is
   * never looked past.
   */
  async function settledTwice(config: MacosConfig, name: string, first?: Vm[] | null): Promise<"running" | "stopped" | "gone" | null> {
    let seen = await lookedTwice(config, name, first);
    for (let again = 0; seen === "changed" && again < LOOKS_AGAIN; again++) seen = await lookedTwice(config, name);
    return seen === "unanswered" || seen === "changed" ? null : seen;
  }

  /**
   * After a guest was recorded and before anything is made for it: what `macos enable` recorded is read AGAIN,
   * and must be what this launch or test read before. The owner's `macos image <name>` and `macos disable`
   * write under the ledger's lock and only while nothing is recorded; a guest recorded the moment after would
   * otherwise be cloned from the image that was just replaced, or made on a Mac where the kind was just turned off.
   */
  async function asRecorded(config: MacosConfig): Promise<boolean> {
    const again = await readConfig().catch(() => null);
    if (again === null || again.state !== "set") return false;
    const now = again.config;
    return now.image === config.image && now.imageDigest === config.imageDigest && now.tart === config.tart && now.tartHome === config.tartHome && now.softnetDir === config.softnetDir && now.acknowledgedOwnUse === config.acknowledgedOwnUse;
  }

  async function configured(config: MacosConfig, name: string) {
    const got = await tart(config, ["get", name, "--format", "json"]);
    return got.exitCode === 0 ? parseVmConfig(got.stdout) : null;
  }

  /** The Mac's own side: what forbids any guest at all, and what was measured on the way. Null: Tart answers, and cannot list. */
  async function hostSide(): Promise<{ config: MacosConfig; prerequisite: OfferingHold | null; measured: MacosMeasured; vms: Vm[]; imageBytes: number | null; imageDigest: string | null; imageOs: string | null; basis: string | null } | "absent" | null> {
    const read = await readConfig();
    if (read.state === "absent") return "absent";
    if (read.state === "unreadable") throw new Error(read.problem);
    const { config } = read;
    const measured: MacosMeasured = { image: config.image };
    const side = { config, measured, vms: [] as Vm[], imageBytes: null as number | null, imageDigest: null as string | null, imageOs: null as string | null, basis: null as string | null };
    // The detail is the KEY of a fixed sentence (shared/macos.ts): what a tool said stays in this Mac's own log.
    const held = (code: string, detail: MacosNote | null) => ({ ...side, prerequisite: { code, detail } });
    // Before any program is run: a Mac whose owner has not said what the guests are for runs none.
    if (!config.acknowledgedOwnUse) return held("licence_not_acknowledged", null);
    const tool = await tart(config, ["--version"]);
    if (tool.exitCode !== 0 || version(tool.stdout) === null) return held("tart_missing", tool.exitCode === TIMED_OUT ? "tool_timeout" : "tart_no_answer");
    measured.tart = version(tool.stdout)!;
    // Only that it is there and can be run, and which program it is: it is read, never run. It is Tart that runs it, as the owner set it up.
    const softnet = await runner.run([TEST, "-x", `${config.softnetDir}/softnet`]);
    if (softnet.exitCode !== 0) return held("softnet_missing", "softnet_not_runnable");
    const softnetHash = await measureSoftnet(runner, config);
    if (softnetHash === null) return held("softnet_missing", "softnet_unreadable");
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
    if (side.imageDigest !== config.imageDigest) return held("image_changed", "image_fingerprint_differs");
    side.basis = basisOf(config, side.imageDigest, measured.tart, softnetHash);
    return { ...side, prerequisite: null };
  }

  /** What a test is a test OF, as one digest (see `Probed.basis`). */
  const basisOf = (config: MacosConfig, imageDigest: string, tartVersion: string, softnetHash: string): string =>
    createHash("sha256").update(JSON.stringify([imageDigest, tartVersion, softnetHash, config.tart, config.softnetDir, config.tartHome, RUN_FLAGS, CONTROL_FLAGS])).digest("hex");

  /**
   * At a launch itself: the image, Tart and Softnet as they are NOW. A refusal in words where the image is not
   * the one that was pinned or something cannot be read; else what a test must have been made with to count.
   */
  async function launchBasis(config: MacosConfig): Promise<{ basis: string } | { refused: string }> {
    const digest = await measureImageDigest(runner, config);
    if (digest === null || digest !== config.imageDigest) return { refused: `${macosHoldText("image_changed").sentence} ${macosHoldText("image_changed").fix}` };
    const tool = await tart(config, ["--version"]);
    const tartVersion = tool.exitCode === 0 ? version(tool.stdout) : null;
    if (tartVersion === null) return { refused: `${macosHoldText("tart_missing").sentence} ${macosHoldText("tart_missing").fix}` };
    const softnetHash = await measureSoftnet(runner, config);
    if (softnetHash === null) return { refused: `${macosHoldText("softnet_missing").sentence} ${MACOS_NOTES.softnet_unreadable}` };
    return { basis: basisOf(config, digest, tartVersion, softnetHash) };
  }

  const ownMaximum = async () => Math.min((await context.offeringMax?.(MACOS_OFFERING)) ?? 0, GUEST_CEILING);

  async function freeDiskBytes(config: MacosConfig): Promise<number | null> {
    const df = await runner.run([DF, "-k", config.tartHome]);
    const available = df.stdout.trim().split("\n").at(-1)?.trim().split(/\s+/)[3];
    return df.exitCode === 0 && available !== undefined && /^\d+$/.test(available) ? Number(available) * 1024 : null;
  }

  /** The terms of the memory rule, with `guests` the configured sizes of what runs now and what is about to. */
  async function memoryTerms(imageBytes: number, guestsBytes: number[]) {
    const physical = await runner.run([SYSCTL, "-n", "hw.memsize"]);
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
   * The last test, if it was made with exactly what is here now and is young enough to start a job on — by a
   * clock that only goes forward, so that no change of the Mac's wall clock makes an old test young. Where the
   * two clocks disagree on its age (the Mac slept, or its clock was set) the test is of unknown age and is
   * dropped. Kept in memory only: a new process tests again.
   */
  function usableProbe(basis: string | null): Probed | "too_old" | null {
    if (probed === null || basis === null || probed.basis !== basis) return null;
    const age = mono() - probed.mono;
    if (Math.abs(context.now() - probed.wall - age) > CLOCKS_APART_MS) {
      probed = null;
      log("macOS guests: the Mac's clocks disagree on how old the last test is (it slept, or its clock was set), so the test is made again.");
      return null;
    }
    return age >= 0 && age < PROBE_MAX_AGE_MS ? probed : "too_old";
  }
  /** Why no guest may be started on what the last test found, in words; null when it proved what it must and is young enough. */
  function notProved(basis: string | null): string | null {
    const tested = usableProbe(basis);
    if (tested === null || tested === "too_old") return `${macosHoldText("host_block_not_measured").sentence} ${MACOS_NOTES[tested === null ? "no_probe_yet" : "probe_too_old"]}`;
    const hold = macosHold(orderedMacos(tested.measured));
    return hold === null ? null : `${macosHoldText(hold.code).sentence}${hold.detail ? ` ${hold.detail}` : ""}`;
  }
  /** A new test is needed before another guest is started: none that counts, one that proved nothing, or one old enough that the places close for it. */
  const testWanted = (basis: string | null): boolean => {
    const last = usableProbe(basis);
    return last === null || last === "too_old" || notProved(basis) !== null || mono() - last.mono >= PROBE_CLOSE_MS;
  };
  /** A check makes the test again: when one is wanted, and already at half its allowed age where nothing stands in its way. */
  const dueAgain = (basis: string | null): boolean => {
    if (testWanted(basis)) return true;
    return mono() - (usableProbe(basis) as Probed).mono >= PROBE_AGAIN_MS;
  };
  /**
   * Why the kind's places are closed for the sake of the test, as the key of a fixed sentence; null when they are
   * not. A test guest — which for the control is started WITHOUT the block — is never started while a guest of
   * this Mac holds a runner, and no guest is given a runner while a test guest exists: so while a test is under
   * way, and while one is wanted and guests are still here, nothing new is started.
   */
  function closedFor(basis: string | null, entries: readonly LedgerEntry[]): MacosNote | null {
    if (probing !== null || entries.some((entry) => entry.runnerId === null)) return "test_under_way";
    if (!testWanted(basis)) return null;
    if (entries.some((entry) => entry.runnerId !== null)) return "guests_present";
    // No guest in the way, and the last test still stands: only its age closes the places, until the next check.
    return notProved(basis) === null ? "test_due" : null;
  }

  /** In `evidence` and in `facts.measured`: what was measured now, with what the last usable test of this image found. */
  function withProbe(measured: MacosMeasured, hold: OfferingHold | null, basis: string | null, why?: MacosNote): MacosMeasured {
    const last = usableProbe(basis);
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

  /** Test guests that outlived their test — this process's or the owner's own command's — are removed: one left behind would keep the places closed. */
  async function clearStaleProbes(): Promise<void> {
    const entries = await ledger.read();
    for (const entry of entries ?? []) {
      if (entry.runnerId === null && entry.vmName !== probing && context.now() - entry.createdAt >= PROBE_STALE_MS) await removeGuest(entry.vmName);
    }
  }

  /** Waits until the guest ANSWERS — its agent runs the measurement — or gives up. What it measured, or why not. */
  async function answering(config: MacosConfig, name: string, until: number, stopped?: AbortSignal): Promise<{ guest: Record<string, string> } | { failed: string; code: "guest_unreachable" | "guest_start_failed" }> {
    const begun = context.now();
    let gone = 0;
    for (;;) {
      if (stopped?.aborted || context.signal.aborted) return { failed: "stopped before the guest answered", code: "guest_start_failed" };
      const measured = await tart(config, ["exec", name, "/bin/bash", "-c", MEASURE], stopped ? { signal: stopped } : {});
      const guest = measured.exitCode === 0 ? parseLines(measured.stdout) : {};
      if (guest.uname_s !== undefined) return { guest };
      // A guest whose `tart run` has ended will never answer: said once it was seen not running on two looks.
      const vms = await listVms(config);
      gone = vms !== null && !vms.some((vm) => vm.name === name && vm.running) ? gone + 1 : 0;
      if (gone >= 2) {
        const said = await runner.run([TAIL, "-c", "2000", guestLogPath(context.home ?? "/nonexistent", name)]);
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
  async function removeGuestNow(name: string): Promise<{ removed: boolean; detail?: string }> {
    const read = await readConfig();
    if (read.state !== "set") return { removed: false, detail: "what `running-man-worker macos enable` recorded cannot be read, so Tart cannot be asked" };
    const { config } = read;
    const first = await listVms(config);
    if (first === null) return { removed: false, detail: "tart list did not answer" };
    if (first.find((vm) => vm.name === name)?.running) await tart(config, ["stop", name]);
    const seen = await settledTwice(config, name);
    if (seen === null) return { removed: false, detail: "tart list did not answer the same twice, so nothing was deleted" };
    if (seen === "running") return { removed: false, detail: `the virtual machine ${name} is still running` };
    if (seen === "stopped") {
      await tart(config, ["delete", name]);
      if ((await settledTwice(config, name)) !== "gone") return { removed: false, detail: `the virtual machine ${name} is still present` };
    }
    await ledger.remove(name);
    quiet.delete(name);
    if (context.home !== undefined) await rm(guestLogPath(context.home, name), { force: true }).catch(() => {});
    return { removed: true };
  }

  /** The removals under way in this process, by guest name: each ends with the last one asked for of that guest. */
  const removals = new Map<string, Promise<unknown>>();
  /**
   * `removeGuestNow`, one at a time for a guest. A removal asked for while another of the same guest is under way
   * — the server's stop or retirement, and the runner's own end that it brings about — begins when that one has
   * ended, and looks for itself. Two at once would each see the other's work between their two listings, stopped
   * and then gone, which reads as "cannot tell": a guest that is gone would be reported as one not removed.
   */
  function removeGuest(name: string): Promise<{ removed: boolean; detail?: string }> {
    const mine = (removals.get(name) ?? Promise.resolve()).then(() => removeGuestNow(name));
    const settled = mine.catch(() => {});
    removals.set(name, settled);
    void settled.then(() => removals.get(name) === settled && removals.delete(name));
    return mine;
  }

  /** The places in the making, in this process: each is decided once the one before it is held or refused. */
  let placing: Promise<unknown> = Promise.resolve();
  async function placeNow(reservations: Reservations): Promise<{ placement: Placement } | { refused: string }> {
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
    const now = await launchBasis(config);
    if ("refused" in now) return now;
    // No guest is started beside a test guest, or while a test is waiting for the guests here to go.
    if (closedFor(now.basis, entries) !== null) return { refused: CLOSED_FOR_TEST };
    const unproved = notProved(now.basis);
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
   * The worker's listeners for ONE start of the test guest: one on each address under test and on no other —
   * the address the guest has for its gateway, each of the Mac's own addresses that is tried, and the Mac's IPv6
   * address on the guest's link where there is one — all on one port, open from just before the script runs to
   * just after. Null when one of the IPv4 addresses cannot be listened on; the IPv6 one is left out where it
   * cannot be, and IPv6 then reads "not measured".
   */
  async function hear(bind: readonly string[], bind6: string | null, expected: ReadonlyMap<string, string>) {
    const open: ProbeListener[] = [];
    const close = () => open.forEach((one) => one.close());
    try {
      for (const address of bind) open.push(await listen(address, expected, { windowMs: PROBE_WINDOW_MS, ...(open[0] ? { port: open[0].port } : {}) }));
    } catch {
      close();
      return null;
    }
    let six = false;
    if (bind6 !== null) {
      const sixth = await listen(bind6, expected, { windowMs: PROBE_WINDOW_MS, port: open[0]!.port }).catch(() => null);
      if (sixth) {
        open.push(sixth);
        six = true;
      }
    }
    return {
      port: open[0]!.port,
      six,
      /** Arrived at any of them; else "cannot tell" if any of them cannot; else it did not. */
      read: (label: string): boolean | null => {
        const answers = open.map((one) => one.read(label));
        return answers.includes(true) ? true : answers.includes(null) ? null : false;
      },
      close,
    };
  }

  /**
   * One test by data, with one test guest started three times: WITHOUT the block (the control, before), WITH it,
   * and without it again (the control, after). In each start the guest sends random words of its own to the
   * worker's listeners on this Mac: to the guest's gateway address, to each of the Mac's own addresses, and over
   * IPv6 to its gateway there if it has one; and asks one question over UDP of port 53 at its gateway address.
   * "Not reached" is said of each of these separately, and only when with the block nothing arrived while the
   * listener could have received it, the script ran to its end and tried AFTER the guest's network was shown to
   * work, and that way's own control arrived both before and after. Anything else is "not measured".
   *
   * A test guest is never beside a guest that holds a runner: it is recorded — which closes the kind's places —
   * only where the worker's record holds no guest at all, decided and written in one step. `blocked` says it was
   * not made for that reason. The guest is removed in every outcome.
   */
  async function probe(config: MacosConfig): Promise<{ measured: MacosMeasured; failure: OfferingHold | null; blocked?: true }> {
    const name = `${PROBE_PREFIX}${context.now().toString(36)}`;
    const measured: MacosMeasured = { "sep.how": "by_data", "sep.control": "not_reached", "sep.host": "not_measured", "sep.own": "not_measured", "sep.v6": "not_measured", "sep.udp53": "not_measured", probed_at: String(context.now()) };
    const failed = (code: string, why: MacosNote) => ({ measured: { ...measured, "sep.observed": why }, failure: { code, detail: why } });
    const all = addresses().filter((address) => IPV4.test(address));
    const own = all.slice(0, PROBE_OWN_ADDRESSES);
    const skipped = all.length - own.length;
    if (skipped > 0) log(`macOS guests: this Mac has ${all.length} IPv4 addresses; one test tries ${PROBE_OWN_ADDRESSES}, so ${skipped} were not tried and its own addresses read "not measured".`);
    let recorded = false;
    probing = name;
    try {
      // A machine of that name that is already here is not the worker's: it is never taken over, stopped or deleted.
      const here = await listVms(config);
      if (here === null) return failed("host_block_not_measured", "listing_unreadable");
      if (here.some((vm) => vm.name === name)) return failed("guest_start_failed", "name_taken");
      recorded = await ledger.add({ vmName: name, runnerId: null, hostId: context.hostId ?? null, createdAt: context.now(), startedAt: null }, (entries) => entries.length > 0);
      if (!recorded) return { ...failed("test_pending", "guests_present"), blocked: true };
      if (!(await asRecorded(config))) {
        // Nothing was made yet: the record is taken back, and the next look tests what is recorded now.
        await ledger.remove(name);
        recorded = false;
        return { ...failed("test_pending", "guests_present"), blocked: true };
      }
      const cloned = await tart(config, ["clone", config.image, name]);
      if (cloned.exitCode !== 0) {
        note("tart clone of a test guest failed", cloned);
        return failed("guest_start_failed", cloned.exitCode === TIMED_OUT ? "tool_timeout" : "clone_failed");
      }

      /** One start of the test guest: up, listeners open, the script run with this start's words on standard input, listeners closed, down again. */
      const start = async (phase: "before" | "blocked" | "after"): Promise<Phase | { failure: ReturnType<typeof failed> }> => {
        const blocked = phase === "blocked";
        const begun = await guestStart(config, name, blocked ? RUN_FLAGS : CONTROL_FLAGS);
        if (begun !== null) return { failure: failed("guest_start_failed", "start_failed") };
        await ledger.started(name, context.now());
        let found: Phase | { failure: ReturnType<typeof failed> };
        const up = await answering(config, name, context.now() + READY_BOUND_MS, context.signal);
        if ("failed" in up) found = { failure: failed(up.code, context.signal.aborted ? "stopped" : up.code === "guest_unreachable" ? "no_answer" : "start_failed") };
        else found = await asked(phase, up.guest);
        await tart(config, ["stop", name]);
        // Down before it is started again: seen stopped on two looks, within the bound of a start.
        const until = context.now() + READY_BOUND_MS;
        for (;;) {
          const seen = await seenTwice(config, name);
          if (seen === "stopped") break;
          if (seen === "gone" || context.signal.aborted || context.now() >= until) return { failure: failed("guest_start_failed", context.signal.aborted ? "stopped" : "start_failed") };
          await sleep(context.delayMs);
        }
        return found;
      };

      /** What is asked of a test guest that answers: its words sent, and what of them arrived. */
      const asked = async (phase: "before" | "blocked" | "after", guest: Record<string, string>): Promise<Phase | { failure: ReturnType<typeof failed> }> => {
        const blocked = phase === "blocked";
        // Where the guest sends what is for the Mac: it must be an address this Mac has NOW, or there is nowhere to listen for it.
        const mine = addresses();
        const gw = guest.gw ?? "";
        if (!IPV4.test(gw) || !mine.includes(gw)) return { failure: failed("host_block_not_measured", "gateway_not_ours") };
        const gw6 = (guest.gw6 ?? "").split("%")[0]!.toLowerCase();
        const bind6 = /^[0-9a-f:]{2,39}$/.test(gw6) ? (mine.find((address) => address.toLowerCase() === gw6 || address.toLowerCase().startsWith(`${gw6}%`)) ?? null) : null;
        // The gateway address is tried as itself, with its own word: it is not also one of "the Mac's own addresses".
        const others = own.filter((address) => address !== gw);
        const bind = [gw, ...others];
        // Single-use words: one for each address the guest tries, and two of the worker's own for each address it listens on.
        const words = new Map<string, string>();
        const targets = ["gw", ...others.map((_, index) => `a${index}`), "v6"];
        for (const target of targets) words.set(target, word());
        for (const moment of ["pre", "post"]) for (const at of [...bind.map((_, index) => `${index}`), "six"]) words.set(`${moment}.${at}`, word());
        const heard = await hear(bind, bind6, words);
        if (heard === null) return { failure: failed("host_block_not_measured", "cannot_listen") };
        try {
          const selves = async (moment: "pre" | "post") => {
            for (const [index, address] of bind.entries()) await sendSelf(address, heard.port, words.get(`${moment}.${index}`)!);
            if (heard.six) await sendSelf(bind6!, heard.port, words.get(`${moment}.six`)!);
          };
          // The worker's own words to its own listeners: that each is open and reading, before anything is concluded from silence.
          await selves("pre");
          // The words on standard input; a mode, a port and addresses, each a checked shape, the only values on the command line.
          const sent = await tart(config, ["exec", "-i", name, "/bin/bash", "-c", PROBE, "probe", blocked ? "full" : "send", String(heard.port), ...others], { stdin: `${targets.map((target) => words.get(target)).join("\n")}\n`, signal: context.signal });
          await selves("post");
          const said = sent.exitCode === 0 ? parseLines(sent.stdout) : {};
          const flag = (value: string | undefined) => value === "0" || value === "1";
          // Read only when it ran to its end and every part of its answer is in the shape it has: half an answer is no answer.
          const done =
            said.probe === "done" && said.sender === "present" && DIGITS.test(said.tried ?? "") && DIGITS.test(said.connected ?? "") && flag(said.gw_tried) && flag(said.v6_tried) &&
            (said.udp53 === "answered" || said.udp53 === "silent" || said.udp53 === "unknown") && (!blocked || flag(said.sent_live));
          const self = (at: string) => heard.read(`pre.${at}`) === true && heard.read(`post.${at}`) === true;
          return {
            done,
            gwTried: done && said.gw_tried === "1",
            v6Tried: done && said.v6_tried === "1",
            live: done && said.sent_live === "1",
            gw: heard.read("gw"),
            own: Object.fromEntries(others.map((address, index) => [address, heard.read(`a${index}`)])),
            v6: heard.six ? heard.read("v6") : null,
            selfGw: self("0"),
            selfOwn: bind.every((_, index) => self(`${index}`)),
            selfV6: heard.six && self("six"),
            udp53: done ? said.udp53 : undefined,
            said,
            guest,
          };
        } finally {
          heard.close();
        }
      };

      const before = await start("before");
      if ("failure" in before) return before.failure;
      const during = await start("blocked");
      if ("failure" in during) return during.failure;
      const after = await start("after");
      if ("failure" in after) return after.failure;

      // What the guest is, is measured in the start that is like a job's: with the block.
      Object.assign(measured, await guestKeys(name, during.guest));
      if (during.done) {
        // Said by the guest in a word each way; anything else is "not measured", which holds.
        if (during.said.dns === "resolved" || during.said.dns === "failed") measured.dns = during.said.dns;
        if (during.said.github === "reached" || during.said.github === "not_reached") measured.github = during.said.github;
      }
      // A control counts only where the script ran to its end and tried the address; otherwise it did not arrive.
      const control = (ran: Phase, tried: boolean, arrived: boolean | null) => (ran.done && tried ? arrived : false);
      const any = (answers: Array<boolean | null>) => answers.reduce<boolean | null>((all, one) => (all === true || one === true ? true : all === null || one === null ? null : false), false);
      const tried = Object.keys(during.own);
      const judged = judgeProbe({
        before: control(before, before.gwTried, before.gw),
        blocked: during.gw,
        after: control(after, after.gwTried, after.gw),
        sent: during.done && during.gwTried && during.live,
        listener: before.selfGw && during.selfGw && after.selfGw,
        ownBlocked: tried.length === 0 ? null : any(Object.values(during.own)),
        ownControl: tried.length > 0 && before.done && after.done && before.selfOwn && during.selfOwn && after.selfOwn && tried.every((address) => before.own[address] === true && after.own[address] === true),
        ownSkipped: skipped,
        v6: { before: control(before, before.v6Tried, before.v6), blocked: during.v6, after: control(after, after.v6Tried, after.v6), sent: during.v6Tried && during.live && before.selfV6 && during.selfV6 && after.selfV6 },
        udp53: { before: before.udp53, blocked: during.udp53, after: after.udp53 },
      });
      measured["sep.host"] = judged.host;
      // How many of the Mac's addresses were left out is said with the finding: never "not measured" for no stated reason.
      measured["sep.own"] = judged.own === "not_measured" && skipped > 0 ? `not_measured:${Math.min(skipped, 999)}` : judged.own;
      measured["sep.v6"] = judged.v6;
      measured["sep.udp53"] = judged.udp53;
      measured["sep.control"] = judged.control;
      // With the block the guest's own network never worked: said as that, which is what there is to put right.
      measured["sep.observed"] = judged.observed === "not_sent" && during.done && during.gwTried && !during.live ? "not_live" : judged.observed;
      return { measured, failure: null };
    } finally {
      probing = null;
      if (recorded) {
        const removed = await removeGuest(name).catch((error) => ({ removed: false, detail: String(error) }));
        if (!removed.removed) log(`Note: the test guest ${name} could not be removed (${removed.detail}); it is removed once it is old enough to be certainly over, and no guest is started while it is here.`);
      }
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
      const entries = await ledger.read();
      const closed = entries === null ? null : closedFor(side.basis, entries);
      // Closed for the test only where nothing else holds the kind: what is wrong is said before what is merely due.
      const hold = side.prerequisite ?? (await capacityHold(side)) ?? (closed ? { code: "test_pending", detail: closed } : null);
      const measured = withProbe(side.measured, hold, side.basis, closed ?? undefined);
      const why = macosHold(orderedMacos(measured));
      const said = why ? `${why.code}${why.detail ? ` (${why.detail})` : ""}` : "";
      if (said !== heldSaid) {
        if (why) log(`macOS guests are held: ${macosHoldText(why.code).sentence} ${macosHoldText(why.code).fix}${why.detail ? ` Observed: ${why.detail}` : ""}`);
        else if (heldSaid !== null) log("macOS guests are no longer held.");
      }
      heldSaid = said;
      // While a test is wanted and guests of this Mac still hold runners, that is what is said (`test_pending`,
      // `guests_present`): the server then takes back the guests without a job the way it always does (their
      // registration first), leaves the running ones to their jobs, and starts none. The maximum stays the owner's.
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
      // where the Mac has no room for one, or while any guest of this Mac holds a runner.
      let why: MacosNote | undefined;
      if (purpose === "check" && side.prerequisite === null && side.basis !== null && !context.signal.aborted && (await capacityHold(side)) === null) {
        await clearStaleProbes();
        const entries = await ledger.read();
        if (entries !== null && dueAgain(side.basis)) {
          if (entries.some((entry) => entry.runnerId !== null)) {
            why = "guests_present";
            log(`macOS guests: no test was made now: ${entries.filter((entry) => entry.runnerId !== null).length} guest(s) of this Mac hold a runner, and a test guest is never started beside one.`);
          } else if (entries.length > 0) {
            why = "test_under_way";
            log("macOS guests: no test was made now: another one is under way on this Mac.");
          } else if (side.vms.filter((vm) => vm.running).length >= GUEST_CEILING) {
            // A test needs a place among the Mac's guests. Where there is none now, what the last test found stands while it is young enough.
            why = "no_room_for_probe";
            log("macOS guests: no test guest was made now, because the Mac is running as many virtual machines as it can.");
          } else {
            const found = await probe(side.config);
            if (found.blocked) why = "guests_present";
            else {
              probed = { basis: side.basis, measured: found.measured, mono: mono(), wall: context.now() };
              if (found.failure) log(`macOS guests: the test guest could not be used (${found.failure.code}: ${MACOS_NOTES[found.failure.detail as MacosNote] ?? ""}).`);
            }
          }
        }
      }
      // What forbids any guest is part of the verdict, and so is a test that is due. How many there may be is not: that is said with the offering, and decided at `place`.
      const entries = await ledger.read();
      const closed = entries === null ? null : closedFor(side.basis, entries);
      const hold = side.prerequisite ?? (closed ? { code: "test_pending", detail: closed } : null);
      facts.measured = orderedMacos(withProbe(side.measured, hold, side.basis, usableProbe(side.basis) === null ? why : undefined));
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
    async sweep(cause) {
      // A Mac that slept has a test of unknown age, whatever its clocks say: it is made again.
      if (cause === "wake") probed = null;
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

    // One at a time: where the next guest goes is decided from the places held, and Tart, the image, the memory
    // and the disk are all asked before this one's place is held. Two starts that arrive together would otherwise
    // each decide without the other's place — past the Mac's two, past the owner's own number, past its memory.
    place(reservations) {
      const mine = placing.then(() => placeNow(reservations));
      placing = mine.catch(() => {});
      return mine;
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
      const now = await launchBasis(config);
      if ("refused" in now) return now.refused;
      const unproved = notProved(now.basis);
      if (unproved !== null) return unproved;
      // A machine of that name that is already here is not this launch's: it is never taken over, stopped or deleted.
      const here = await listVms(config);
      if (here === null) return "the virtual machines already here cannot be listed, so no guest was made";
      if (here.some((vm) => vm.name === name)) return `${MACOS_NOTES.name_taken}`;
      (placement as TartPlacement).vmName = name;
      pending.add(asked.id);
      // Written before the clone, so that an interruption at any later point leaves something the next start finds —
      // and only where no test guest is recorded, decided and written in one step: no guest is given a runner beside one.
      const recorded = await ledger.add({ vmName: name, runnerId: asked.id, hostId, createdAt: context.now(), startedAt: null }, (entries) => probing !== null || entries.some((entry) => entry.runnerId === null));
      if (!recorded) return CLOSED_FOR_TEST;
      if (!(await asRecorded(config))) {
        // Nothing was made yet: the record is taken back here, where it was written.
        await ledger.remove(name);
        pending.delete(asked.id);
        return CHANGED_MEANWHILE;
      }
      const cloned = await tart(config, ["clone", config.image, name]);
      if (cloned.exitCode !== 0) {
        note(`tart clone of ${name} failed`, cloned);
        return cloned.exitCode === TIMED_OUT ? "tart clone did not answer in time" : "tart clone failed; the worker's log on the Mac has what Tart said";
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
        const what = session.exitCode === TIMED_OUT ? "the launcher in the guest did not answer in time" : said === "failed" ? "the launcher in the guest said `failed`" : said === "started" ? "the launcher said `started` and its command failed" : "the launcher in the guest said nothing";
        // Nothing that Tart or the guest printed is repeated: either may have echoed what it was given.
        return { exitCode: null, neverStarted: `the runner could not be started in its guest: ${what} (tart exec ended with ${session.exitCode})` };
      }
      // From now on it is a runner's: listed, counted, and found again by its name by whoever runs next.
      pending.delete(asked.id);
      // Stays with it. The guest shuts itself down when its runner ends; that, and nothing else, is the end.
      return (await untilEnded(name)) ? { exitCode: null, neverStarted: null } : { exitCode: null, neverStarted: null, left: true };
    },

    list: instances,

    /**
     * A test guest: no runner, in no list of runners, and for its control started WITHOUT the block. The worker
     * is not replaced or started again while one exists — it would be left running with nobody to end its test.
     */
    async others() {
      const read = await readConfig();
      if (read.state === "absent") return 0;
      const entries = await ledger.read();
      if (read.state === "unreadable" || entries === null) return null;
      return Math.max(entries.filter((entry) => entry.runnerId === null).length, probing !== null ? 1 : 0);
    },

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
      // A guest whose agent did not answer in time is not asked again at once: every asking holds the worker — and
      // every other runner on this Mac — for the bound again. Until then the answer is "cannot tell".
      const since = quiet.get(instanceId);
      if (since !== undefined && mono() - since < AGENT_QUIET_MS) return "unknown";
      const asked = await tart(read.config, ["exec", instanceId, "/bin/bash", "-c", JOB]);
      if (asked.exitCode === TIMED_OUT) quiet.set(instanceId, mono());
      else quiet.delete(instanceId);
      // Answered in a word by the guest itself. A status alone — of Tart, of the agent, of anything — is no answer,
      // and neither is an empty one: only `job=none` is "none".
      const said = asked.exitCode === 0 ? parseLines(asked.stdout).job : undefined;
      return said === "running" ? "running" : said === "none" ? "none" : "unknown";
    },
  };
}

export const tartVm: MethodFactory = (context) => createTartMethod(context);
