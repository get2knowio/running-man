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
import { writeMacosConfig, type MacosConfig } from "./methods/tart-config";
import { CONTROL_FLAGS, RUN_FLAGS, type TartOptions } from "./methods/tart-vm";
import { LAUNCHER, MEASURE, PROBE } from "./methods/tart-scripts";
import { DEFAULT_RUNNER_LIMITS } from "../shared/resources";
import { FAKE_UUID, FakeMac } from "./testing";

export const TART = "/opt/tools/bin/tart";
export const SOFTNET_DIR = "/opt/tools/bin";
export const IMAGE = "running-man-macos";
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
  /** Guests whose runner is running a job (`pgrep -f bin/Runner.Worker`). */
  jobs = new Set<string>();
  /** The probe: whether a word sent with the Mac BLOCKED arrives, and whether the control (no block) does. */
  blockedWordArrives = false;
  controlArrives = true;
  dns: "resolved" | "failed" = "resolved";
  github: "reached" | "not_reached" = "reached";
  /** Words that arrived at the worker's listener. */
  private arrivedWords = new Set<string>();
  listeners = 0;
  /** Every launcher that was run: the guest, and what it was given on standard input. */
  launched: Array<{ name: string; stdin: string }> = [];

  constructor() {
    super();
    this.vms.set(IMAGE, { name: IMAGE, running: false, memoryMb: 8192, flags: [], starts: 0, bootExecs: 0, listener: false });
    // Docker Desktop's machine with its usual share of this Mac.
    this.engine = { ...this.engine, MemTotal: 16 * GIB };
  }

  /** The stand-in for the worker's listener on the Mac: it has "received" what the fake guest was let through with. */
  listen: Listen = async (_address, expected) => {
    this.listeners += 1;
    const words = this.arrivedWords;
    return {
      port: 49152,
      arrived: (label) => words.has(expected.get(label) ?? ""),
      get connections() {
        return words.size;
      },
      close: () => {
        this.listeners -= 1;
      },
    };
  };

  /** What the method is given in the place of the machine. */
  options(): TartOptions {
    return { listen: this.listen, addresses: () => ["192.168.1.20"] };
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
    const [program, ...args] = argv;
    if (program === TART) {
      this.calls.push({ argv, env: options?.env, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }) });
      this.tartCalls.push({ argv, env: options?.env, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }), ...(options?.detached ? { detached: options.detached } : {}) });
      const line = argv.join(" ");
      for (const [prefix, stderr] of this.failures) if (line.startsWith(prefix)) return failed(stderr);
      if (this.tartVersion === null) return failed(`${TART}: No such file or directory`, 127);
      return this.tart(args, options);
    }
    if (program === "test" && args[0] === "-x") {
      this.calls.push({ argv });
      return this.softnetPresent && args[1] === `${SOFTNET_DIR}/softnet` ? ok() : failed("", 1);
    }
    if (program === "shasum") {
      this.calls.push({ argv });
      const files = args.slice(2);
      if (!this.vms.has(IMAGE)) return failed(`shasum: ${files[0]}: No such file or directory`);
      return ok(files.map((file) => `${createHash("sha256").update(`${this.imageSeed}:${file.split("/").at(-1)}`).digest("hex")}  ${file}\n`).join(""));
    }
    if (program === "stat") {
      this.calls.push({ argv });
      return this.vms.has(IMAGE) ? ok(`${50 * GIB}.${createHash("sha256").update(this.imageSeed).digest().readUInt32BE(0)}\n`) : failed("stat: No such file or directory");
    }
    if (program === "df") {
      this.calls.push({ argv });
      return ok(`Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s5 971350180 100 ${Math.floor(this.freeBytes / 1024)} 50% 1 2 0% /System/Volumes/Data\n`);
    }
    if (program === "sysctl" && args[1] === "hw.memsize") {
      this.calls.push({ argv });
      return ok(`${this.physicalBytes}\n`);
    }
    if (program === "tail") {
      this.calls.push({ argv });
      const name = args.at(-1)!.split("/").at(-1)!.replace(/\.log$/, "");
      return ok(this.runLogs.get(name) ?? "");
    }
    return super.run(argv, options);
  }

  private tart(args: string[], options?: RunOptions): CommandResult {
    const [command] = args;
    if (command === "--version") return ok(`${this.tartVersion}\n`);
    if (command === "list") {
      if (this.listFailure) return failed("tart: could not list");
      return ok(JSON.stringify([...this.vms.values()].map((vm) => ({ Source: "local", Name: vm.name, Disk: 50, Size: 25, Running: vm.running, State: vm.running ? "running" : "stopped" }))));
    }
    if (command === "get") {
      const vm = this.vms.get(args[1]!);
      return vm ? ok(JSON.stringify({ OS: "darwin", CPU: 4, Memory: vm.memoryMb, Disk: 50, Display: "1024x768", Running: vm.running, State: vm.running ? "running" : "stopped" })) : failed(`the specified VM "${args[1]}" does not exist`);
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
      vm.flags = args.slice(2);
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
      if (inner[0] === "/usr/bin/pgrep") return this.jobs.has(vm.name) ? ok("612\n") : failed("", 1);
      const script = inner[2];
      if (script === MEASURE) return ok(Object.entries(this.guest).map(([key, value]) => `${key}=${value}\n`).join(""));
      if (script === LAUNCHER) {
        this.launched.push({ name: vm.name, stdin: options?.stdin ?? "" });
        const said = this.launcherSays === null ? "" : `${this.launcherSays}\n`;
        const exit = this.launcherExit ?? (this.launcherSays === "started" ? 0 : 1);
        if (this.launcherSays === "started" && exit === 0) vm.listener = true;
        return { exitCode: exit, stdout: said, stderr: this.launcherStderr };
      }
      if (script === PROBE) {
        const blocked = vm.flags.includes("--net-softnet-block=@host");
        const word = (options?.stdin ?? "").trim();
        if (blocked ? this.blockedWordArrives : this.controlArrives) this.arrivedWords.add(word);
        return ok(`gateway=found\nsent=${inner.length - 4}\ndns=${this.dns}\ngithub=${this.github}\n`);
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
  return config;
}

/** One turn of the event loop: lets what is under way go on. Not a wait: no time passes. */
export const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A method context on the fake Mac: a clock that moves only when the method waits. */
export function tartContext(mac: FakeTartMac, home = mkdtempSync(join(tmpdir(), "rm-tart-"))) {
  const logs: string[] = [];
  const stop = new AbortController();
  const state = { now: 1_800_000_000_000, max: 2, hostMax: 2, memoryBytes: null as number | null, waits: 0 };
  const context: MethodContext = {
    runner: mac,
    env: {},
    processArch: "arm64",
    platform: PLATFORMS.darwin,
    now: () => state.now,
    log: (line) => logs.push(line),
    delayMs: 1000,
    signal: stop.signal,
    maxRunners: async () => state.hostMax,
    resources: async () => ({ limits: { ...DEFAULT_RUNNER_LIMITS, memoryBytes: state.memoryBytes } }),
    home,
    hostId: "host_test",
    offeringMax: async () => state.max,
  };
  /** Waiting moves the clock and nothing else: no test sleeps. */
  const sleep = async (ms: number) => {
    state.waits += 1;
    state.now += ms;
    // Gives way to whatever else is under way, as a real wait would; no time passes.
    await turn();
  };
  return { context, home, logs, stop, state, options: { ...mac.options(), sleep, word: (() => { let n = 0; return () => createHash("md5").update(`word-${n++}`).digest("hex"); })() } satisfies TartOptions };
}

export { FAKE_UUID };
