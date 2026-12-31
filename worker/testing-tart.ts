/**
 * Test helper: a scripted stand-in for `tart` on a fake Apple Silicon Mac. It answers the command lines the
 * `tart-vm` method sends through the command runner, and records every one. Nothing here is a virtual machine,
 * and nothing in it was recorded from a real Mac: it plays what the operator REPORTED of a hand evaluation
 * (specs/005-macos-jobs/evidence/tart-evaluation.md). It proves what the worker does with such answers, never
 * that a Mac gives them.
 */
import { createHash } from "crypto";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { MACHO_ARM64_MAGIC } from "../shared/macos";
import type { CommandResult, RunOptions } from "./exec";
import type { MethodContext } from "./method";
import { PLATFORMS } from "./platform";
import type { Listen } from "./methods/probe-listener";
import { DF, DISK_ENDS, SH, SHASUM, STAT, SYSCTL, TAIL, TEST, writeMacosConfig, type MacosConfig } from "./methods/tart-config";
import { CONTROL_FLAGS, RUN_FLAGS, type TartOptions, type TartTimer } from "./methods/tart-vm";
import { JOB, LAUNCHER, MEASURE, PROBE } from "./methods/tart-scripts";
import { DEFAULT_RUNNER_LIMITS } from "../shared/resources";
import { FAKE_UUID, FakeMac } from "./testing";

export const TART = "/opt/tools/bin/tart";
export const SOFTNET_DIR = "/opt/tools/bin";
export const IMAGE = "running-man-macos";
/** This Mac's address on its own network, and the one it has on a guest's link while a guest runs. */
export const LAN_ADDRESS = "192.168.1.20";
export const GATEWAY = "192.168.64.1";
export const GATEWAY6 = "fe80::1c2d:3eff:fe4f:5a6b";
/** The system's programs the method may run, as it must name them: by absolute path. */
const HELPERS: Record<string, string> = { [SHASUM]: "shasum", [STAT]: "stat", [DF]: "df", [TAIL]: "tail", [TEST]: "test", [SH]: "sh" };
const GIB = 1024 ** 3;

const ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
const failed = (stderr: string, exitCode = 1): CommandResult => ({ exitCode, stdout: "", stderr });

export interface FakeVm {
  name: string;
  running: boolean;
  memoryMb: number;
  /** The flags of its last `tart run`. */
  flags: string[];
  /** How many times it was started. */
  starts: number;
  /** `tart exec` attempts left that fail before its agent answers. */
  bootExecs: number;
  /** The runner's listener is there. */
  listener: boolean;
}

export interface TartCall {
  argv: string[];
  stdin?: string;
  env?: Record<string, string>;
  /** The call was given `env` and nothing of the worker's own environment. */
  envOnly?: boolean;
  detached?: RunOptions["detached"];
}

export class FakeTartMac extends FakeMac {
  vms = new Map<string, FakeVm>();
  tartCalls: TartCall[] = [];
  /** What a guest's `tart run` wrote, by guest name: read back by the worker with `tail`. */
  runLogs = new Map<string, string>();
  tartVersion: string | null = "2.43.0";
  softnetPresent = true;
  /** The Mac's own memory (`hw.memsize`). */
  physicalBytes = 36 * GIB;
  /** Free space where Tart keeps its machines, in bytes. */
  freeBytes = 200 * GIB;
  /** What the image's files hash to; changing it is the image having been changed. */
  imageSeed = "image-as-prepared";
  /** The same for a local image of another name, where a test changes one; each other image hashes to its own name. */
  imageSeeds = new Map<string, string>();
  /** Local machines that `tart get` says are not macOS. */
  notMacos = new Set<string>();
  /** Called before each `tart` call is answered, with its arguments: where a test lets ANOTHER actor act on this Mac at that moment. */
  beforeTart: ((args: string[]) => void) | null = null;
  /** The same for the first and last MiB of its disk alone, where a test changes only that. */
  diskEndsSeed = "";
  /** What the softnet program's file hashes to. */
  softnetSeed = "softnet-as-installed";
  /** Where Tart keeps its machines on this Mac: a `tart` call that is given another directory finds none of them. Null: not looked at. */
  tartHome: string | null = null;
  /** `tart` calls, by the start of their line after the program, that never return — and do not end when told to. */
  hangs = new Set<string>();
  /** Where a test shortens the time every `tart` call is given, in real milliseconds. */
  boundMs: number | null = null;
  /** macOS runs this many guests and no more. */
  systemLimit = 2;
  /** Failures to play. */
  cloneFailure: string | null = null;
  listFailure = false;
  /** `tart delete` leaves the machine in place. */
  stuckDelete = false;
  /** A started guest never answers `tart exec`. */
  neverAnswers = false;
  /** `tart exec` attempts that fail before a started guest answers. */
  bootExecs = 1;
  /** What a guest says of itself; a test changes one to see it refused. */
  guest: Record<string, string> = {
    product: "macOS",
    version: "15.5",
    build: "24F74",
    uname_s: "Darwin",
    uname_m: "arm64",
    arm64: "1",
    translated: "0",
    vmm: "1",
    hw: createHash("sha256").update("AAAAAAAA-0000-0000-0000-GUESTGUEST00").digest("hex"),
    shares: "0",
    runner_magic: MACHO_ARM64_MAGIC,
    runner_version: "2.330.0",
  };
  /** What the launcher in the guest prints. `null`: nothing at all. */
  launcherSays: "started" | "failed" | null = "started";
  /** The exit code of the launcher's `tart exec`, where it is not what its word implies. */
  launcherExit: number | null = null;
  /** What Tart prints to standard error when the launcher's `tart exec` fails. */
  launcherStderr = "";
  /** Guests whose runner is running a job. */
  jobs = new Set<string>();
  /** What the question "is a job running" comes back as, where it is not the plain answer: a failed tool, an empty answer, or the guest's own "unknown". */
  jobAnswer: "plain" | "tool_failed" | "empty" | "unknown" = "plain";
  /** The test: whether a word sent to the gateway address with the Mac BLOCKED arrives, and whether the controls (no block) do. */
  blockedWordArrives = false;
  controlArrives: boolean | "before_only" | "after_only" = true;
  /** The same for the Mac's own addresses on its network. */
  ownBlockedArrives = false;
  ownControlArrives = true;
  /** IPv6: the gateway the guest has for it ("" : none), and whether its word arrives with and without the block. */
  guestV6 = "";
  v6BlockedArrives = false;
  v6ControlArrives = true;
  /** What a question over UDP to port 53 of the gateway comes back as, without and with the block. */
  udpControl: "answered" | "silent" | "unknown" = "answered";
  udpBlocked: "answered" | "silent" | "unknown" = "silent";
  /** The address the guest has for its gateway. */
  guestGateway = GATEWAY;
  /** More addresses of this Mac's own, for a Mac that has many. */
  moreAddresses: string[] = [];
  /** Every address a listener was opened on, and how many are open now on each. */
  bound: string[] = [];
  /** Addresses that cannot be listened on. */
  unlistenable = new Set<string>();
  /** The script in the guest: whether it runs to its end, tries the gateway, and what its `tart exec` exits with. */
  probeDone = true;
  probeGatewayTried = true;
  /** The program the guest sends with is there. */
  probeSender = true;
  probeExit = 0;
  /** The worker's listener: whether it could have received (false: it had to turn something away), and whether the worker's own word reaches it. */
  listenerAble = true;
  listenerHears = true;
  /** `tart list` answers that are played before the true ones: "fail", or a text. */
  listAnswers: Array<"fail" | string> = [];
  dns: "resolved" | "failed" = "resolved";
  github: "reached" | "not_reached" = "reached";
  /** Words that arrived at the worker's listener. */
  private arrivedWords = new Set<string>();
  listeners = 0;
  /** Every run of the test script in a guest. */
  probes: Array<{ name: string; blocked: boolean; mode: string; argv: string[]; stdin: string }> = [];
  /** Every launcher that was run: the guest, and what it was given on standard input. */
  launched: Array<{ name: string; stdin: string }> = [];

  constructor() {
    super();
    this.vms.set(IMAGE, { name: IMAGE, running: false, memoryMb: 8192, flags: [], starts: 0, bootExecs: 0, listener: false });
    // Docker Desktop's machine with its usual share of this Mac.
    this.engine = { ...this.engine, MemTotal: 16 * GIB };
  }

  /** The stand-in for one of the worker's listeners on the Mac: it has "received" what the fake guest was let through with. */
  listen: Listen = async (address, expected, options) => {
    if (this.unlistenable.has(address)) throw new Error("EADDRNOTAVAIL");
    this.listeners += 1;
    this.bound.push(address);
    const words = this.arrivedWords;
    let closed = false;
    const mac = this;
    return {
      port: options.port ?? 49152,
      read: (label) => (words.has(expected.get(label) ?? "") ? true : closed || !mac.listenerAble ? null : false),
      get able() {
        return !closed && mac.listenerAble;
      },
      get connections() {
        return words.size;
      },
      close: () => {
        if (!closed) this.listeners -= 1;
        closed = true;
      },
    };
  };

  /** This Mac's addresses now: its own, and — only while a guest runs — the ones it has on the guest's link. */
  addresses(): string[] {
    return [LAN_ADDRESS, ...this.moreAddresses, ...(this.running().length > 0 ? [GATEWAY, `${GATEWAY6}%bridge100`] : [])];
  }

  /** What the method is given in the place of the machine. */
  options(): TartOptions {
    return {
      listen: this.listen,
      addresses: () => this.addresses(),
      bound: (_shape, ms) => this.boundMs ?? ms,
      sendSelf: async (_address, _port, word) => {
        if (this.listenerHears) this.arrivedWords.add(word);
      },
    };
  }

  running(): string[] {
    return [...this.vms.values()].filter((vm) => vm.running).map((vm) => vm.name);
  }

  /** The guest's runner ended: the guest shut itself down, and its `tart run` ended. */
  guestEnds(name: string) {
    const vm = this.vms.get(name);
    if (vm) Object.assign(vm, { running: false, listener: false });
    this.jobs.delete(name);
  }

  /** A guest another program made: a virtual machine of any owner counts against the Mac's two. */
  placeVm(name: string, running = true, memoryMb = 8192) {
    this.vms.set(name, { name, running, memoryMb, flags: [], starts: running ? 1 : 0, bootExecs: 0, listener: false });
  }

  argvs(): string[] {
    return this.tartCalls.map((call) => call.argv.join(" "));
  }

  override async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    const [given, ...args] = argv;
    if (given === TART) {
      this.calls.push({ argv, env: options?.env, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }) });
      this.tartCalls.push({ argv, env: options?.env, envOnly: options?.envOnly === true, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }), ...(options?.detached ? { detached: options.detached } : {}) });
      const line = argv.join(" ");
      // A guest's agent that was frozen: the command neither answers nor ends, whatever it is told.
      for (const prefix of this.hangs) if (args.join(" ").startsWith(prefix)) return new Promise<CommandResult>(() => {});
      for (const [prefix, stderr] of this.failures) if (line.startsWith(prefix)) return failed(stderr);
      if (this.tartVersion === null) return failed(`${TART}: No such file or directory`, 127);
      // Tart keeps its machines where it is told to: told another place, it finds none of this Mac's.
      if (this.tartHome !== null && options?.env?.TART_HOME !== this.tartHome && args[0] !== "--version") return args[0] === "list" ? ok("[]\n") : failed("the specified VM does not exist (another TART_HOME)");
      this.beforeTart?.(args);
      return this.tart(args, options);
    }
    // The system's own programs are named by their absolute paths, or they are not the system's.
    if (given !== undefined && ["test", "shasum", "stat", "df", "tail"].includes(given)) {
      this.calls.push({ argv });
      return failed(`${given}: not named by its absolute path`, 127);
    }
    const program = given === undefined ? undefined : (HELPERS[given] ?? (given === SYSCTL && args[1] === "hw.memsize" ? "memsize" : undefined));
    if (program === undefined) return super.run(argv, options);
    this.calls.push({ argv });
    // Each can be made to fail, with what it would print.
    const line = [program, ...args].join(" ");
    for (const [prefix, stderr] of this.failures) if (line.startsWith(prefix)) return failed(stderr);
    if (program === "test") return args[0] === "-x" && this.softnetPresent && args[1] === `${SOFTNET_DIR}/softnet` ? ok() : failed("", 1);
    const within = this.tartHome === null || args.at(-1)!.startsWith(`${this.tartHome}/`);
    // Which local machine's files are asked about: `…/vms/<name>/<file>`. The image this stand-in begins with, where the path names none.
    const imageOf = (): string => /\/vms\/([^/]+)\/[^/]+$/.exec(args.at(-1)!)?.[1] ?? IMAGE;
    const seed = (): string => (imageOf() === IMAGE ? this.imageSeed : (this.imageSeeds.get(imageOf()) ?? `image-of-another-name:${imageOf()}`));
    if (program === "shasum") {
      const files = args.slice(2);
      if (files.length === 1 && files[0] === `${SOFTNET_DIR}/softnet`) return this.softnetPresent ? ok(`${createHash("sha256").update(this.softnetSeed).digest("hex")}  ${files[0]}\n`) : failed("shasum: No such file or directory");
      if (!this.vms.has(imageOf()) || !within) return failed(`shasum: ${files[0]}: No such file or directory`);
      return ok(files.map((file) => `${createHash("sha256").update(`${seed()}:${file.split("/").at(-1)}`).digest("hex")}  ${file}\n`).join(""));
    }
    if (program === "stat") return this.vms.has(imageOf()) && within ? ok(`${50 * GIB}.${createHash("sha256").update(seed()).digest().readUInt32BE(0)}\n`) : failed("stat: No such file or directory");
    if (program === "sh") {
      if (args[0] !== "-c" || args[1] !== DISK_ENDS || args.length !== 4) return failed("sh: not the text this stand-in knows", 2);
      if (!this.vms.has(imageOf()) || !within) return failed("head: No such file or directory");
      return ok(["first", "last"].map((end) => `${createHash("sha256").update(`${seed()}:${this.diskEndsSeed}:${end}`).digest("hex")}  -\n`).join(""));
    }
    if (program === "df") return ok(`Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s5 971350180 100 ${Math.floor(this.freeBytes / 1024)} 50% 1 2 0% /System/Volumes/Data\n`);
    if (program === "memsize") return ok(`${this.physicalBytes}\n`);
    // tail
    const name = args.at(-1)!.split("/").at(-1)!.replace(/\.log$/, "");
    return ok(this.runLogs.get(name) ?? "");
  }

  private tart(args: string[], options?: RunOptions): CommandResult {
    const [command] = args;
    if (command === "--version") return ok(`${this.tartVersion}\n`);
    if (command === "list") {
      if (this.listFailure) return failed("tart: could not list");
      const played = this.listAnswers.shift();
      if (played === "fail") return failed("tart: could not list");
      if (played !== undefined) return ok(played);
      return ok(JSON.stringify([...this.vms.values()].map((vm) => ({ Source: "local", Name: vm.name, Disk: 50, Size: 25, Running: vm.running, State: vm.running ? "running" : "stopped" }))));
    }
    if (command === "get") {
      const vm = this.vms.get(args[1]!);
      return vm ? ok(JSON.stringify({ OS: this.notMacos.has(vm.name) ? "linux" : "darwin", CPU: 4, Memory: vm.memoryMb, Disk: 50, Display: "1024x768", Running: vm.running, State: vm.running ? "running" : "stopped" })) : failed(`the specified VM "${args[1]}" does not exist`);
    }
    if (command === "clone") {
      const [, from, to] = args;
      if (this.cloneFailure) return failed(this.cloneFailure);
      const source = this.vms.get(from!);
      if (!source) return failed(`the specified VM "${from}" does not exist`);
      if (this.vms.has(to!)) return failed(`the specified VM "${to}" already exists`);
      this.vms.set(to!, { name: to!, running: false, memoryMb: source.memoryMb, flags: [], starts: 0, bootExecs: 0, listener: false });
      return ok();
    }
    if (command === "run") {
      const vm = this.vms.get(args[1]!);
      if (!options?.detached) return failed("this stand-in only starts a guest that is not waited for");
      if (!vm) {
        this.runLogs.set(args[1]!, `the specified VM "${args[1]}" does not exist\n`);
        return ok("4242\n");
      }
      // Tart refuses an option it does not know, and this stand-in knows only the two ways this worker starts a guest.
      const flags = args.slice(2);
      if (flags.join(" ") !== RUN_FLAGS.join(" ") && flags.join(" ") !== CONTROL_FLAGS.join(" ")) {
        this.runLogs.set(vm.name, "Error: Unknown option\n");
        return ok("4242\n");
      }
      vm.flags = flags;
      vm.starts += 1;
      if (this.running().length >= this.systemLimit) this.runLogs.set(vm.name, "Error: The number of VMs exceeds the system limit\n");
      else Object.assign(vm, { running: true, bootExecs: this.bootExecs, listener: false });
      return ok("4242\n");
    }
    if (command === "exec") {
      const interactive = args[1] === "-i";
      const [name, ...inner] = args.slice(interactive ? 2 : 1);
      const vm = this.vms.get(name!);
      // As reported: 2 when the guest is stopped or gone.
      if (!vm || !vm.running) return failed(`the VM "${name}" is not running`, 2);
      if (this.neverAnswers) return failed("Error: connection to the guest agent could not be established", 1);
      if (vm.bootExecs > 0) {
        vm.bootExecs -= 1;
        return failed("Error: connection to the guest agent could not be established", 1);
      }
      const script = inner[2];
      if (script === JOB) {
        if (this.jobAnswer === "tool_failed") return failed("Error: the guest agent did not answer", 1);
        if (this.jobAnswer === "empty") return ok("");
        return ok(this.jobAnswer === "unknown" ? "job=unknown\n" : this.jobs.has(vm.name) ? "job=running\n" : "job=none\n");
      }
      if (script === MEASURE) return ok(Object.entries({ ...this.guest, gw: this.guestGateway, gw6: this.guestV6 }).map(([key, value]) => `${key}=${value}\n`).join(""));
      if (script === LAUNCHER) {
        this.launched.push({ name: vm.name, stdin: options?.stdin ?? "" });
        const said = this.launcherSays === null ? "" : `${this.launcherSays}\n`;
        const exit = this.launcherExit ?? (this.launcherSays === "started" ? 0 : 1);
        if (this.launcherSays === "started" && exit === 0) vm.listener = true;
        return { exitCode: exit, stdout: said, stderr: this.launcherStderr };
      }
      if (script === PROBE) {
        const blocked = vm.flags.includes("--net-softnet-block=@host");
        // inner: /bin/bash -c PROBE probe <mode> <port> <addresses…>
        const [, , , , mode, , ...own] = inner;
        const words = (options?.stdin ?? "").split("\n").filter(Boolean);
        this.probes.push({ name: vm.name, blocked, mode: mode ?? "", argv: inner.slice(3), stdin: options?.stdin ?? "" });
        const controls = this.probes.filter((probe) => probe.name === vm.name && !probe.blocked).length;
        const control = this.controlArrives === true || (this.controlArrives === "before_only" && controls === 1) || (this.controlArrives === "after_only" && controls === 2);
        // In order: the gateway address, each address given, and last the one for IPv6.
        const [gwWord, ...rest] = words;
        const ownWords = rest.slice(0, own.length);
        const v6Word = rest[own.length];
        const live = mode !== "full" || this.github === "reached";
        if (this.probeSender) {
          if (this.probeGatewayTried && (blocked ? this.blockedWordArrives : control)) this.arrivedWords.add(gwWord ?? "");
          if (blocked ? this.ownBlockedArrives : this.ownControlArrives) for (const word of ownWords) this.arrivedWords.add(word);
          if (this.guestV6 && v6Word && (blocked ? this.v6BlockedArrives : this.v6ControlArrives)) this.arrivedWords.add(v6Word);
        }
        const lines: string[] = [];
        if (mode === "full") lines.push(`sent_live=${live ? 1 : 0}`, `dns=${this.dns}`, `github=${this.github}`);
        lines.push(`udp53=${blocked ? this.udpBlocked : this.udpControl}`, `sender=${this.probeSender ? "present" : "missing"}`, `gw_tried=${this.probeGatewayTried ? 1 : 0}`, `v6_tried=${this.guestV6 ? 1 : 0}`, `tried=${own.length + (this.probeGatewayTried ? 1 : 0)}`, "connected=0");
        if (this.probeDone) lines.push("probe=done");
        return { exitCode: this.probeExit, stdout: `${lines.join("\n")}\n`, stderr: "" };
      }
      return failed(`unexpected command in the guest: ${inner.join(" ").slice(0, 60)}`);
    }
    if (command === "stop") {
      const vm = this.vms.get(args[1]!);
      if (!vm) return failed(`the specified VM "${args[1]}" does not exist`);
      this.guestEnds(vm.name);
      return ok();
    }
    if (command === "delete") {
      const vm = this.vms.get(args[1]!);
      if (!vm) return failed(`the specified VM "${args[1]}" does not exist`);
      if (vm.running) return failed(`the VM "${args[1]}" is running`);
      if (!this.stuckDelete) this.vms.delete(vm.name);
      return ok();
    }
    return failed(`unexpected tart command ${command}`);
  }
}

export const RUN_LINE = (name: string) => [TART, "run", name, ...RUN_FLAGS].join(" ");
export const CONTROL_LINE = (name: string) => [TART, "run", name, ...CONTROL_FLAGS].join(" ");

/** What `macos enable` would have recorded on this fake Mac, with the licence acknowledged. */
export async function fakeConfig(mac: FakeTartMac, home: string, over: Partial<MacosConfig> = {}): Promise<MacosConfig> {
  const { measureImageDigest } = await import("./methods/tart-config");
  const tartHome = join(home, ".tart");
  const config: MacosConfig = {
    tart: TART,
    softnetDir: SOFTNET_DIR,
    tartHome,
    image: IMAGE,
    imageDigest: (await measureImageDigest(mac, { tartHome, image: IMAGE }))!,
    acknowledgedOwnUse: true,
    ownSession: "runtime",
    enabledAt: 1,
    ...over,
  };
  await writeMacosConfig(home, config);
  mac.tartHome = config.tartHome;
  return config;
}

/** One turn of the event loop: lets what is under way go on. Not a wait: no time passes. */
export const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A method context on the fake Mac: a clock that moves only when the method waits. */
export function tartContext(mac: FakeTartMac, home = mkdtempSync(join(tmpdir(), "rm-tart-"))) {
  const logs: string[] = [];
  const stop = new AbortController();
  const state = { now: 1_800_000_000_000, mono: 5_000, max: 2, hostMax: 2, memoryBytes: null as number | null, waits: 0 };
  const context: MethodContext = {
    runner: mac,
    // What the worker itself was started with: of this, `tart` is given whose account it is and nothing else.
    env: { HOME: "/Users/owner", USER: "owner", WORKER_ONLY: "not-for-tart" },
    processArch: "arm64",
    platform: PLATFORMS.darwin,
    now: () => state.now,
    // A clock of its own that only goes forward: a test moves the wall clock without it.
    monotonic: () => state.mono,
    log: (line) => logs.push(line),
    delayMs: 1000,
    signal: stop.signal,
    maxRunners: async () => state.hostMax,
    resources: async () => ({ limits: { ...DEFAULT_RUNNER_LIMITS, memoryBytes: state.memoryBytes } }),
    home,
    hostId: "host_test",
    offeringMax: async () => state.max,
  };
  /**
   * The bounds of the `tart` calls under way: none runs out by the machine's clock. A call the stand-in answers
   * takes its bound back at once; one that never returns keeps it until the test lets it run out (`runOut`).
   */
  const bounds: Array<{ ms: number; over: boolean; fire: () => void }> = [];
  const ranOut: number[] = [];
  const timer: TartTimer = (ms, fire) => {
    const bound = { ms, over: false, fire };
    bounds.push(bound);
    return () => void (bound.over = true);
  };
  /**
   * Goes on with `doing` until it has ended, and lets every call that never returns run out of its bound: a bound
   * that is still held after a whole turn of the event loop is one of a call the stand-in will not answer. No
   * time passes. What it answers, and `ranOut` has each bound that ran out, in order, in milliseconds.
   */
  const runOut = async <T>(doing: Promise<T>): Promise<T> => {
    let ended = false;
    const settled = doing.then(
      (value) => ((ended = true), { value }),
      (error: unknown) => ((ended = true), { error })
    );
    while (!ended) {
      const held = bounds.filter((bound) => !bound.over);
      await turn();
      for (const bound of held) {
        if (bound.over || ended) continue;
        bound.over = true;
        ranOut.push(bound.ms);
        bound.fire();
      }
    }
    const outcome = await settled;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  };
  /** Waiting moves the clock and nothing else: no test sleeps. */
  const sleep = async (ms: number) => {
    state.waits += 1;
    state.now += ms;
    state.mono += ms;
    // Gives way to whatever else is under way, as a real wait would; no time passes.
    await turn();
  };
  return { context, home, logs, stop, state, ranOut, runOut, options: { ...mac.options(), sleep, timer, word: (() => { let n = 0; return () => createHash("md5").update(`word-${n++}`).digest("hex"); })() } satisfies TartOptions };
}

export { FAKE_UUID };
