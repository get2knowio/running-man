/**
 * Test helper: a Linux host, or a Mac, on which the lifecycle commands run in-process.
 *
 * The machine is a `FakeLinux` (or `FakeMac`) that also answers `id`, `getent`, `useradd`,
 * `usermod`, `userdel`, `stat`, `chown`, `sudo -V`, `systemctl`, `journalctl`, `codesign` and
 * `runuser`; its directories are real ones under a temporary directory. Where the worker starts
 * itself — through `sudo`, as the service account, or the staged program's self-test — the same
 * `main` runs again with the identity and home that child would have.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { LIFECYCLE } from "../../shared/lifecycle";
import { DEFAULT_RELEASE_BASE, SUMS_FILE, WORKER_ASSETS } from "../../shared/release";
import { VERSION } from "../../shared/version";
import type { Harness } from "../../tests/support";
import type { FetchLike } from "../client";
import type { CommandResult, RunOptions } from "../exec";
import { main, type Io } from "../main";
import { saveLastContact } from "../state";
import { FakeLinux, FakeMac } from "../testing";
import { sha256 } from "./release";

const ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
const failed = (stderr: string, exitCode = 1): CommandResult => ({ exitCode, stdout: "", stderr });

/** What a worker program is in these tests: a file that says its version. `broken` does not run. */
export const programBytes = (version: string) => `running-man-worker ${version}\n`;

export interface Machine {
  /** Runs the worker as a child would be run. Set by `lifecycle()`. */
  spawn?: (argv: string[], as: { home?: string; stdin?: string }) => Promise<CommandResult>;
}

export class FakeLinuxHost extends FakeLinux implements Machine {
  /** Who runs the command now: "0" is the administrator. */
  override uid = "1000";
  accounts = new Map<string, { groups: Set<string>; home: string }>();
  groups = new Set<string>([LIFECYCLE.engineGroup]);
  socketGroup: string = LIFECYCLE.engineGroup;
  /** Whether the user is in the engine's group: an operator's own login often is not. */
  mayUseEngine = false;
  sudo: "present" | "missing" | "declines" = "present";
  unit = { enabled: false, active: false, reloads: 0, starts: 0, failed: false, show: "" };
  /** What starting the service does on this machine: by default the worker reports to the server at once. */
  onStart?: () => void | Promise<void>;
  /**
   * What the last start set going. The command that starts the service answers only once this has settled: left to
   * finish by itself, the service's first report was still being written when a later command (a removal) took its
   * directory away, and the write failed in whichever test happened to be running then.
   */
  private started: Promise<void> = Promise.resolve();
  spawn?: Machine["spawn"];

  constructor(
    arch: "x64" | "arm64" = "x64",
    public readonly root = mkdtempSync(join(tmpdir(), "rm-machine-"))
  ) {
    super(arch);
    mkdirSync(join(root, "run/systemd/system"), { recursive: true });
    // What the kernel says of the processor: the asset is chosen from this. The recorded text has its flags shortened.
    if (arch === "x64") this.files["/proc/cpuinfo"] = this.files["/proc/cpuinfo"]!.replace(/^flags\s*:.*$/m, (line) => `${line} ssse3 sse4_1 sse4_2 popcnt avx avx2`);
  }

  override async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    const [path, ...args] = argv;
    if (path === "docker" && this.uid !== "0" && !this.asAccount && !this.mayUseEngine && args[0] !== "context") {
      this.calls.push({ argv });
      return failed("permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock");
    }
    if (path === "docker" && args[0] === "image" && args[1] === "rm") {
      this.calls.push({ argv });
      return ok();
    }
    if (path === "runuser") {
      this.calls.push({ argv, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }) });
      const account = args[1]!;
      if (this.uid !== "0") return failed("runuser: may not be used by non-root users");
      if (!this.accounts.has(account)) return failed(`runuser: user ${account} does not exist`);
      const rest = args.slice(args.indexOf("-i") + 1);
      const home = rest.find((arg) => arg.startsWith("HOME="))!.slice(5);
      const program = rest.filter((arg) => !/^(HOME|PATH)=/.test(arg));
      const before = this.uid;
      this.uid = "999";
      this.asAccount = true;
      try {
        return await this.spawn!(program, { home: join(this.root, home), stdin: options?.stdin });
      } finally {
        this.uid = before;
        this.asAccount = false;
      }
    }
    if (path!.endsWith(`/${LIFECYCLE.program}`)) {
      this.calls.push({ argv });
      const file = path!.startsWith(this.root) || existsSync(path!) ? path! : join(this.root, path!);
      const bytes = existsSync(file) ? readFileSync(file, "utf8") : null;
      const version = bytes === null ? null : /^running-man-worker (\S+)\n$/.exec(bytes)?.[1];
      if (version == null) return failed("cannot execute binary file: Exec format error", 126);
      // Another version's program is not this process: it answers the one thing asked of it.
      if (version !== VERSION && args[0] === "update" && args[1] === "selftest") return args[3] === version ? ok(`${version}\n`) : { exitCode: 2, stdout: `wrong_version ${version}\n`, stderr: "" };
      return this.spawn!([file, ...args], {});
    }
    const result = await super.run(argv, options);
    await this.started;
    return result;
  }

  /** The command runs as the service account, which is in the engine's group. */
  asAccount = false;

  protected override system(path: string, args: string[]): CommandResult {
    if (path === "id") {
      if (args[0] === "-u") return ok(`${this.uid}\n`);
      if (args[0] === "-un") return ok(`${this.uid === "0" ? "root" : this.asAccount ? [...this.accounts.keys()][0] : "operator"}\n`);
      const account = this.accounts.get(args[1]!);
      return account ? ok(`${[...account.groups].join(" ")}\n`) : failed(`id: '${args[1]}': no such user`);
    }
    if (path === "sudo") return this.sudo === "missing" ? failed("sudo: command not found", 127) : ok("Sudo version 1.9.15\n");
    if (path === "getent") {
      if (args[0] === "group") return this.groups.has(args[1]!) ? ok(`${args[1]}:x:999:\n`) : failed("", 2);
      return this.accounts.has(args[1]!) ? ok(`${args[1]}:x:998:998::${this.accounts.get(args[1]!)!.home}:/usr/sbin/nologin\n`) : failed("", 2);
    }
    if (path === "stat") return ok(`${this.socketGroup}\n`);
    if (path === "useradd") {
      const name = args.at(-1)!;
      const home = args[args.indexOf("--home-dir") + 1]!;
      this.accounts.set(name, { groups: new Set([name]), home });
      mkdirSync(join(this.root, home), { recursive: true });
      return ok();
    }
    if (path === "usermod") {
      this.accounts.get(args.at(-1)!)!.groups.add(args[1]!);
      return ok();
    }
    if (path === "userdel") {
      const account = this.accounts.get(args.at(-1)!);
      if (!account) return failed(`userdel: user '${args.at(-1)}' does not exist`, 6);
      rmSync(join(this.root, account.home), { recursive: true, force: true });
      this.accounts.delete(args.at(-1)!);
      return ok();
    }
    if (path === "chown") return ok();
    if (path === "journalctl") return ok("Started Running Man worker.\n");
    if (path === "systemctl") {
      const [verb] = args;
      if (this.uid !== "0" && !["is-active", "is-enabled", "is-failed", "show"].includes(verb!)) return failed("Failed to start: Interactive authentication required.");
      if (verb === "daemon-reload") this.unit.reloads++;
      if (verb === "is-active") return this.unit.active ? ok() : failed("", 3);
      if (verb === "is-enabled") return this.unit.enabled ? ok() : failed("", 1);
      if (verb === "is-failed") return this.unit.failed ? ok() : failed("", 1);
      if (verb === "show") return ok(this.unit.show);
      if (verb === "reset-failed") this.unit.failed = false;
      // Past its bound, a unit refuses a start until its failed state was cleared.
      if ((verb === "start" || verb === "restart") && this.unit.failed) return failed("Job for running-man-worker.service failed.\nStart request repeated too quickly.");
      if (verb === "enable") this.unit.enabled = true;
      if (verb === "disable") this.unit.enabled = false;
      if (verb === "start" || verb === "restart") {
        this.unit.active = true;
        this.unit.starts++;
        this.started = Promise.resolve(this.onStart?.());
      }
      if (verb === "stop" || (verb === "disable" && args.includes("--now"))) this.unit.active = false;
      return ok();
    }
    return super.system(path, args);
  }
}

/** A Mac that also answers `codesign` and can start the worker program. */
export class FakeMacHost extends FakeMac implements Machine {
  spawn?: Machine["spawn"];
  signed = new Set<string>();
  codesign: "works" | "fails" = "works";
  /** What loading the login service does on this machine. */
  onLoad?: () => void | Promise<void>;

  override async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    const [path, ...args] = argv;
    if (path === "docker" && args[0] === "image" && args[1] === "rm") {
      this.calls.push({ argv });
      return ok();
    }
    if (path === "codesign") {
      this.calls.push({ argv });
      const file = args.at(-1)!;
      if (args[0] === "--verify") return this.signed.has(file) ? ok() : failed("code object is not signed at all");
      if (this.codesign === "fails") return failed("codesign: the codesign_allocate helper tool cannot be found or used");
      this.signed.add(file);
      return ok();
    }
    if (path!.endsWith(`/${LIFECYCLE.program}`)) {
      this.calls.push({ argv });
      const version = existsSync(path!) ? /^running-man-worker (\S+)\n$/.exec(readFileSync(path!, "utf8"))?.[1] : null;
      if (version == null) return failed("cannot execute binary file", 126);
      if (version !== VERSION && args[0] === "update" && args[1] === "selftest") return args[3] === version ? ok(`${version}\n`) : { exitCode: 2, stdout: `wrong_version ${version}\n`, stderr: "" };
      return this.spawn!(argv, {});
    }
    // As on Linux: the command answers once the service's first report is written, not while it is being written.
    if (path === "/bin/launchctl" && (args[0] === "bootstrap" || args[0] === "kickstart")) await this.onLoad?.();
    return super.run(argv, options);
  }
}

/**
 * The lifecycle commands on a machine, against an in-process server. `run(argv, { code })` is the
 * operator typing a command; `code` is what standard input (or the prompt) would give.
 */
export function lifecycle<M extends FakeLinuxHost | FakeMacHost = FakeLinuxHost>(h: Harness, given?: M) {
  const machine = (given ?? new FakeLinuxHost()) as M;
  const linux = machine instanceof FakeLinuxHost;
  const root = linux ? machine.root : "";
  const userHome = mkdtempSync(join(tmpdir(), "rm-home-"));
  const out: string[] = [];
  const err: string[] = [];
  /** Everything every process printed, in order: where a secret would show. */
  const everything: string[] = [];
  const escalations: Array<{ argv: string[]; stdin?: string }> = [];
  /** What a test puts in front of the server: an answer of its own for a request, or null to let the server answer. */
  const between: { answer: ((path: string, init: RequestInit) => Response | null) | null } = { answer: null };
  /** Releases published at the project's release address, by version: the directory each is served from (`publish`). */
  const published = new Map<string, string>();
  /** Every address of the project's release that was asked for, in order. */
  const fetched: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    const address = String(url);
    if (address.startsWith(`${DEFAULT_RELEASE_BASE}/`)) {
      fetched.push(address);
      const [tag, file] = address.slice(DEFAULT_RELEASE_BASE.length + 1).split("/");
      const directory = published.get((tag ?? "").replace(/^v/, ""));
      if (directory && file && existsSync(join(directory, file))) return new Response(readFileSync(join(directory, file)));
      if (published.size > 0) return new Response("Not Found", { status: 404 });
    }
    return between.answer?.(new URL(url).pathname, init) ?? h.app.request(new URL(url).pathname, init);
  };
  const stop = new AbortController();
  // The program the operator starts: downloaded beside its checksums, as the script leaves it.
  const download = mkdtempSync(join(tmpdir(), "rm-download-"));
  const asset = linux ? (machine.arch === "x64" ? WORKER_ASSETS[2] : WORKER_ASSETS[1]) : WORKER_ASSETS[0];
  const sums = (version: string) => WORKER_ASSETS.map((name) => `${sha256(Buffer.from(programBytes(version)))}  ${name}`).join("\n") + "\n";
  writeFileSync(join(download, LIFECYCLE.program), programBytes(VERSION), { mode: 0o755 });
  writeFileSync(join(download, SUMS_FILE), sums(VERSION));

  /** What a test states of the release this worker is: left empty, the release's own. */
  const settings: { updateFloor?: string | null } = {};
  /** Every request any command of this machine sent, to the server or to a release, in order. */
  const requests: string[] = [];
  const counted: FetchLike = (url, init) => (requests.push(String(url)), fetch(url, init));
  const ioFor = (program: string, home: string, stdin: string | undefined, sink: { out: string[]; err: string[] }): Io => ({
    ...(settings.updateFloor !== undefined ? { updateFloor: settings.updateFloor } : {}),
    runner: machine,
    env: linux ? {} : { PATH: join(userHome, "bin") },
    processArch: linux ? machine.arch : "arm64",
    osPlatform: linux ? "linux" : "darwin",
    home,
    root,
    program,
    out: (line) => (sink.out.push(line), everything.push(line)),
    err: (line) => (sink.err.push(line), everything.push(line)),
    fetch: counted,
    signal: stop.signal,
    delayMs: 5,
    clocks: machine.clocks,
    wakeEveryMs: 5,
    sleep: async () => {},
    readCode: async () => stdin ?? null,
    ask: async () => answers.shift() ?? "",
    escalate: async (argv, input) => {
      escalations.push({ argv, ...(input === undefined ? {} : { stdin: input }) });
      if (!linux || machine.sudo === "declines") return 1;
      // `sudo -- <program> …` as the administrator, on the same terminal.
      const before = machine.uid;
      machine.uid = "0";
      try {
        return await main(argv.slice(3), ioFor(argv[2]!, join(root, "root"), input?.trim(), sink));
      } finally {
        machine.uid = before;
      }
    },
  });
  const answers: string[] = [];
  machine.spawn = async (argv, as) => {
    const sink = { out: [] as string[], err: [] as string[] };
    const exitCode = await main(argv.slice(1), ioFor(argv[0]!, as.home ?? (linux && machine.uid === "0" ? join(root, "root") : userHome), as.stdin?.trim(), sink));
    return { exitCode, stdout: sink.out.join("\n"), stderr: sink.err.join("\n") };
  };
  if (!linux) {
    mkdirSync(join(userHome, "bin"), { recursive: true });
    writeFileSync(join(userHome, "bin", "docker"), "", { mode: 0o755 });
  }
  /** Where the service keeps its state. */
  const serviceHome = linux ? join(root, LIFECYCLE.linux.accountHome) : userHome;
  // A service that starts reports to the server: said here, as `run` would say it.
  if (linux) machine.onStart = () => saveLastContact(serviceHome, { at: Date.now(), ok: true, message: "ok" });
  else machine.onLoad = () => saveLastContact(serviceHome, { at: Date.now(), ok: true, message: "ok" });

  return {
    machine,
    root,
    userHome,
    serviceHome,
    download,
    asset,
    sums,
    out,
    err,
    everything,
    escalations,
    answers,
    between,
    stop,
    program: join(download, LIFECYCLE.program),
    io: (program = join(download, LIFECYCLE.program), stdin?: string) => ioFor(program, linux && machine.uid === "0" ? join(root, "root") : userHome, stdin, { out, err }),
    /** The operator runs the downloaded program (or the one given); `as: "service"` is `sudo -u <account>` with the installed one. */
    async run(argv: string[], options: { code?: string; program?: string; as?: "service" } = {}): Promise<number> {
      out.length = 0;
      err.length = 0;
      if (options.as === "service" && linux) {
        const before = machine.uid;
        machine.uid = "999";
        machine.asAccount = true;
        try {
          return await main(argv, ioFor(options.program ?? this.installed(), serviceHome, options.code, { out, err }));
        } finally {
          machine.uid = before;
          machine.asAccount = false;
        }
      }
      return main(argv, ioFor(options.program ?? (options.as === "service" ? this.installed() : join(download, LIFECYCLE.program)), linux && machine.uid === "0" ? join(root, "root") : userHome, options.code, { out, err }));
    },
    /** A directory that stands for a published release of `version`. */
    release(version: string, change: { asset?: string; sums?: string } = {}): string {
      const directory = mkdtempSync(join(tmpdir(), "rm-release-"));
      for (const name of WORKER_ASSETS) writeFileSync(join(directory, name), change.asset ?? programBytes(version));
      writeFileSync(join(directory, SUMS_FILE), change.sums ?? sums(version));
      return directory;
    },
    /** The same release, published at the project's release address: what a host that can reach it fetches without `--from`. */
    publish(version: string, change: { asset?: string; sums?: string } = {}): void {
      published.set(version, this.release(version, change));
    },
    fetched,
    settings,
    requests,
    /** The installed program, as the operator would call it by name. */
    installed: () => (linux ? join(root, LIFECYCLE.linux.programRoot, "current", LIFECYCLE.program) : join(userHome, "Library", "Application Support", "running-man", "current", LIFECYCLE.program)),
    output: () => [...out, ...err].join("\n"),
  };
}
