/** A fake Mac, and a fake Linux machine, each with a fake Docker engine, for worker tests. */
import { DEFAULT_RUNNER_IMAGE } from "../shared/runner-image";
import type { JournalEntry } from "../shared/protocol";
import type { CommandResult, CommandRunner, RunOptions } from "./exec";
import type { Journal } from "./journal";
import { LINUX_MACHINES } from "./platform/fixtures";

const ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
const failed = (stderr: string, exitCode = 1): CommandResult => ({ exitCode, stdout: "", stderr });

export const FAKE_UUID = "11111111-2222-3333-4444-555555555555";

export interface FakeImage {
  /** Architecture of the local copy, or null when not present locally. */
  local: string | null;
  /** Architectures the registry offers. */
  remote: string[];
}

export interface FakeContainer {
  id: string;
  name: string;
  /** Empty for a container that carries no mark. */
  runnerId: string;
  hostId?: string;
  /** The slot mark, as labelled. */
  slot?: string;
  /** What it was started with as `--cpuset-cpus`; undefined when it was pinned to no CPUs. */
  cpuset?: string;
  /** Set once it has stopped but is still listed. */
  exited?: number;
  exit: (code: number) => void;
}

export class FakeMac implements CommandRunner {
  host = { hwOptionalArm64: "1" as string | null, unameM: "arm64", procTranslated: "0" as string | null, chip: "Apple M2" };
  endpoint = "unix:///Users/someone/.docker/run/docker.sock";
  engine: Record<string, unknown> = { OSType: "linux", Architecture: "aarch64", ServerVersion: "29.1.0", NCPU: 10, MemTotal: 16 * 1024 ** 3 };
  /** `Config.User` of every image; undefined for an image built with no USER. */
  imageUser: string | undefined = "runner";
  /** GitHub's runner image, and this build's default: Running Man's own, which has the same two builds. */
  images: Record<string, FakeImage> = {
    "ghcr.io/actions/actions-runner:latest": { local: "arm64", remote: ["amd64", "arm64"] },
    [DEFAULT_RUNNER_IMAGE]: { local: "arm64", remote: ["amd64", "arm64"] },
  };
  binary = { uname: "aarch64", elf: " b7 00" };
  /** What a runner's container wrote on standard error by the time it ended. */
  runnerStderr = "";
  /** The id of the local image, which a pull of a moved tag changes. */
  imageId = "sha256:" + "a".repeat(64);
  /** Command prefixes (joined argv) that should fail. */
  failures = new Map<string, string>();

  calls: Array<{ argv: string[]; env?: Record<string, string>; stdin?: string }> = [];
  containers = new Map<string, FakeContainer>();
  networks = new Set<string>();
  /** Labels of networks made by the worker or placed by a test; `rm-<id>` implies its own. */
  private networkOwners = new Map<string, string>();
  /** Runner ids whose container shows a job process in `docker top`. */
  jobRunning = new Set<string>();
  /** Replaces the output of `docker top`, as recorded from a real engine. */
  topOutput: string | null = null;
  /** `docker rm -f` leaves the container in place. */
  stuck = false;
  /** Make the next `docker run` of a runner fail like the daemon would. */
  runFailure: string | null = null;
  private counter = 0;
  /** What an attempt to reach a container on another network meets. Within one network the peer always answers. */
  crossNetwork: "timeout" | "refused" | "connected" | "no_route" = "timeout";
  /** Isolation-probe networks and containers, by id, with the stamp they were marked with. */
  probeNetworks = new Map<string, string>();
  probeContainers = new Map<string, { stamp: string; network: string }>();
  private waiting = new Map<string, Array<(code: number) => void>>();
  /** Login Keychain items by `service account`. */
  keychain = new Map<string, string>();
  keychainFailure: string | null = null;
  /** Commands given to `security -i` on standard input. */
  securityInput: string[] = [];
  launchd = { loaded: false, running: false };
  uid = "501";
  /** Wall and monotonic time, moved apart by `sleep`. */
  private wallTime = 1_700_000_000_000;
  private monotonicTime = 0;
  clocks = { wall: () => this.wallTime, monotonic: () => this.monotonicTime };

  /** Time passes while the Mac is asleep: the wall clock moves and the monotonic one does not. */
  sleep(ms: number) {
    this.wallTime += ms;
  }

  /** Time passes while awake. */
  elapse(ms: number) {
    this.wallTime += ms;
    this.monotonicTime += ms;
  }

  get dockerCalls() {
    return this.calls.filter((c) => c.argv[0] === "docker").map((c) => c.argv);
  }

  get runnerRun() {
    return this.runnerRuns[0];
  }

  get runnerRuns() {
    return this.calls.filter((c) => c.argv[1] === "run" && c.argv.includes("--name"));
  }

  /** The runner process ends by itself (`--rm` removes the container). One by name, or all. */
  exitRunner(code = 0, only?: string) {
    for (const [name, container] of this.containers) {
      if (only && name !== only) continue;
      this.containers.delete(name);
      this.ended(container, code);
    }
  }

  private ended(container: FakeContainer, code: number) {
    container.exit(code);
    for (const waiter of this.waiting.get(container.id) ?? []) waiter(code);
    this.waiting.delete(container.id);
  }

  /** A container that is on the Mac before the worker starts. */
  place(container: { name: string; runnerId: string; hostId?: string; exited?: number; slot?: string; cpuset?: string }) {
    const placed: FakeContainer = { id: `c${++this.counter}`, exit: () => {}, ...container };
    this.containers.set(container.name, placed);
    return placed;
  }

  placeNetwork(name: string, runnerId: string) {
    this.networks.add(name);
    this.networkOwners.set(name, runnerId);
  }

  private security(args: string[], options?: RunOptions): CommandResult {
    const value = (flag: string, from: string[]) => from[from.indexOf(flag) + 1]!;
    if (this.keychainFailure) return failed(this.keychainFailure, 36);
    if (args[0] === "-i") {
      const line = options?.stdin ?? "";
      this.securityInput.push(line);
      const words = line.trim().split(/\s+/).map((w) => w.replace(/^"|"$/g, ""));
      if (words[0] !== "add-generic-password") return failed("unknown command");
      this.keychain.set(`${value("-s", words)} ${value("-a", words)}`, value("-w", words));
      return ok();
    }
    const key = `${value("-s", args)} ${value("-a", args)}`;
    const found = this.keychain.get(key);
    if (found === undefined) return failed("security: SecKeychainSearchCopyNext: The specified item could not be found.", 44);
    if (args[0] === "find-generic-password") return ok(`${found}\n`);
    if (args[0] === "delete-generic-password") {
      this.keychain.delete(key);
      return ok();
    }
    return failed("unknown command");
  }

  private launchctl(args: string[]): CommandResult {
    const [command] = args;
    if (command === "bootstrap") this.launchd = { loaded: true, running: true };
    else if (command === "bootout") {
      if (!this.launchd.loaded) return failed("Boot-out failed: 3: No such process", 3);
      this.launchd = { loaded: false, running: false };
    } else if (!this.launchd.loaded) return failed("Could not find service in domain", 113);
    else if (command === "kickstart") this.launchd.running = true;
    else if (command === "kill") this.launchd.running = false;
    else if (command === "print") return ok(`service = {\n\tstate = ${this.launchd.running ? "running" : "not running"}\n}\n`);
    return ok();
  }

  async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    this.calls.push({ argv, env: options?.env, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }) });
    const line = argv.join(" ");
    for (const [prefix, stderr] of this.failures) if (line.startsWith(prefix)) return failed(stderr);
    const [path, ...args] = argv;
    if (path === "docker") return this.docker(args, options);
    return this.system(path!, args, options);
  }

  /** Everything but the engine: what this operating system's own programs answer. */
  protected system(path: string, args: string[], options?: RunOptions): CommandResult {
    // As on macOS, where these three are.
    const program = ["/usr/bin/security", "/bin/launchctl", "/usr/bin/id"].includes(path) ? path.split("/").at(-1) : path;
    if (program === "security") return this.security(args, options);
    if (program === "launchctl") return this.launchctl(args);
    if (program === "id") return ok(`${this.uid}\n`);
    if (program === "uname") return ok(args[0] === "-s" ? "Darwin\n" : `${this.host.unameM}\n`);
    if (program === "hostname") return ok("Build-Mac.local\n");
    if (program === "sw_vers") return ok("15.1\n");
    if (program === "ioreg") return ok(`  |   "IOPlatformUUID" = "${FAKE_UUID}"\n`);
    if (program === "sysctl") {
      const values: Record<string, string | null> = {
        "hw.optional.arm64": this.host.hwOptionalArm64,
        "sysctl.proc_translated": this.host.procTranslated,
        "machdep.cpu.brand_string": this.host.chip,
        "hw.model": "Mac14,12",
      };
      const value = values[args[1]!];
      return value == null ? failed(`sysctl: unknown oid '${args[1]}'`) : ok(`${value}\n`);
    }
    return failed(`${program}: command not found`, 127);
  }

  private async docker(args: string[], _options?: RunOptions): Promise<CommandResult> {
    const [command] = args;
    if (command === "context") {
      return ok(JSON.stringify({ Name: "desktop-linux", Endpoints: { docker: { Host: this.endpoint } } }));
    }
    if (command === "info") return ok(JSON.stringify(this.engine));
    if (command === "image") {
      const ref = args[args.length - 1]!;
      // By reference, or by the id of the local copy.
      const image = ref === this.imageId ? Object.values(this.images).find((i) => i.local) : this.images[ref];
      if (!image?.local) return failed(`Error response from daemon: No such image: ${ref}`);
      return ok(
        JSON.stringify({
          Id: this.imageId,
          RepoDigests: [`${ref}@sha256:${"b".repeat(64)}`],
          Os: "linux",
          Architecture: image.local,
          Config: this.imageUser === undefined ? {} : { User: this.imageUser },
        })
      );
    }
    if (command === "pull") {
      const ref = args[args.length - 1]!;
      const image = this.images[ref];
      // What was asked for: `linux/arm64` or `linux/amd64`.
      const platform = args[args.indexOf("--platform") + 1]!;
      const wanted = platform.split("/")[1]!;
      if (!image?.remote.includes(wanted)) {
        return failed(`Error response from daemon: no matching manifest for ${platform} in the manifest list entries`);
      }
      image.local = wanted;
      return ok("Pulled\n");
    }
    const probeStamp = args.find((a) => a.startsWith("running-man.probe="))?.slice("running-man.probe=".length);
    const probeFilter = args.includes("label=running-man.probe");
    if (command === "run" && probeStamp !== undefined) {
      const network = args[args.indexOf("--network") + 1]!;
      if (!this.probeNetworks.has(network)) return failed(`docker: Error response from daemon: network ${network} not found`, 125);
      if (args.includes("-d")) {
        const id = `p${++this.counter}`;
        this.probeContainers.set(id, { stamp: probeStamp, network });
        return ok(`${id}\n`);
      }
      const address = args[args.length - 2]!;
      const peer = [...this.probeContainers.values()][0];
      const met = peer?.network === network ? "refused" : this.crossNetwork;
      const refused = `${address}: connect: Connection refused\n${address}: line 1: /dev/tcp/${address}/9: Connection refused\n`;
      const noRoute = `${address}: connect: No route to host\n${address}: line 1: /dev/tcp/${address}/9: No route to host\n`;
      return ok({ refused: `${refused}exit=1\n`, connected: "exit=0\n", timeout: "exit=124\n", no_route: `${noRoute}exit=1\n` }[met]);
    }
    if (command === "inspect" && args.includes("{{.Id}}\t{{.HostConfig.CpusetCpus}}")) {
      // As the engine does: a line for each container it has, and an error for one it has not.
      const asked = args.slice(args.indexOf("--format") + 2);
      const found = asked.flatMap((id) => [...this.containers.values()].filter((c) => c.id === id));
      const lines = found.map((c) => `${c.id}\t${c.cpuset ?? ""}\n`).join("");
      return found.length === asked.length ? ok(lines) : { exitCode: 1, stdout: lines, stderr: "Error response from daemon: No such object" };
    }
    if (command === "inspect") return this.probeContainers.has(args[args.length - 1]!) ? ok("172.30.0.2\n") : failed("Error: No such object");
    if (command === "ps" && probeFilter) return ok([...this.probeContainers].map(([id, c]) => `${id}\t${c.stamp}\n`).join(""));
    if (command === "rm" && this.probeContainers.delete(args[args.length - 1]!)) return ok();
    if (command === "network" && args[1] === "create" && probeStamp !== undefined) {
      this.probeNetworks.set(args[args.length - 1]!, probeStamp);
      return ok(`${args[args.length - 1]}\n`);
    }
    if (command === "network" && args[1] === "rm" && this.probeNetworks.has(args[args.length - 1]!)) {
      const inUse = [...this.probeContainers.values()].some((c) => c.network === args[args.length - 1]);
      if (inUse) return failed("Error response from daemon: network has active endpoints");
      this.probeNetworks.delete(args[args.length - 1]!);
      return ok();
    }
    if (command === "network" && args[1] === "ls" && probeFilter) {
      return ok([...this.probeNetworks].map(([id, stamp]) => `${id}\t${stamp}\n`).join(""));
    }
    // A probe: a shell as the entrypoint, and not marked as a runner (a runner starts with a shell too).
    if (command === "run" && args[args.indexOf("--entrypoint") + 1] === "/bin/sh" && !args.some((a) => a.startsWith("running-man.runner="))) {
      return ok(`path=/home/runner/bin/Runner.Listener\nuname=${this.binary.uname}\nelf=${this.binary.elf}\n`);
    }
    if (command === "run") {
      if (this.runFailure) return failed(this.runFailure, 125);
      const name = args[args.indexOf("--name") + 1]!;
      const label = (key: string) => args.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1);
      const runnerId = label("running-man.runner")!;
      return new Promise((resolve) => {
        this.containers.set(name, {
          id: `c${++this.counter}`,
          name,
          runnerId,
          hostId: label("running-man.host"),
          slot: label("running-man.slot"),
          ...(args.includes("--cpuset-cpus") ? { cpuset: args[args.indexOf("--cpuset-cpus") + 1]! } : {}),
          exit: (code) => resolve({ exitCode: code, stdout: "", stderr: this.runnerStderr }),
        });
      });
    }
    if (command === "ps") {
      const wanted = /label=running-man\.runner(?:=(.*))?$/.exec(args[args.indexOf("--filter") + 1]!)?.[1];
      return ok(
        [...this.containers.values()]
          .filter((c) => (wanted ? c.runnerId === wanted : c.runnerId !== ""))
          .map((c) => {
            const state = c.exited === undefined ? "running\t" : "exited\t";
            const status = c.exited === undefined ? "Up 5 minutes" : `Exited (${c.exited}) 1 minute ago`;
            return `${c.id}\t${c.runnerId}\t${state.trim()}\t${c.hostId ?? ""}\t${status}\t${c.slot ?? ""}\n`;
          })
          .join("")
      );
    }
    if (command === "wait") {
      const found = [...this.containers.values()].find((c) => c.id === args[1]);
      if (!found) return failed(`Error response from daemon: No such container: ${args[1]}`);
      if (found.exited !== undefined) return ok(`${found.exited}\n`);
      return new Promise((resolve) => {
        const waiters = this.waiting.get(found.id) ?? [];
        this.waiting.set(found.id, [...waiters, (code) => resolve(ok(`${code}\n`))]);
      });
    }
    if (command === "rm") {
      const target = args[args.length - 1]!;
      const found = [...this.containers.values()].find((c) => c.name === target || c.id === target);
      if (!found) return failed(`Error response from daemon: No such container: ${target}`);
      if (this.stuck) return failed("Error response from daemon: removal is stuck");
      this.containers.delete(found.name);
      this.ended(found, 137);
      return ok(`${target}\n`);
    }
    if (command === "network") {
      const [, action] = args;
      const name = args[args.length - 1]!;
      // A network's id is its name here; the mark is what was labelled.
      const owner = (n: string) => this.networkOwners.get(n) ?? (n.startsWith("rm-rnr_") ? n.slice(3) : "");
      if (action === "create") {
        this.networks.add(name);
        return ok(`${name}\n`);
      }
      if (action === "rm") return this.networks.delete(name) ? ok(`${name}\n`) : failed(`Error: No such network: ${name}`);
      if (action === "ls") {
        const wanted = /label=running-man\.runner(?:=(.*))?$/.exec(args[args.indexOf("--filter") + 1]!)?.[1];
        return ok(
          [...this.networks]
            .filter((n) => (wanted ? owner(n) === wanted : owner(n) !== ""))
            .map((n) => `${n}\t${owner(n)}\n`)
            .join("")
        );
      }
    }
    if (command === "top") {
      const target = args[1]!;
      const found = [...this.containers.values()].find((c) => c.name === target || c.id === target);
      if (!found) return failed(`Error response from daemon: No such container: ${target}`);
      if (this.topOutput !== null) return ok(this.topOutput);
      const rows = ["UID   PID   PPID  C  STIME  TTY  TIME      CMD", "1001  501   480   0  10:00  ?    00:00:01  /home/runner/bin/Runner.Listener run"];
      if (this.jobRunning.has(found.runnerId)) rows.push("1001  622   501   3  10:01  ?    00:00:05  /home/runner/bin/Runner.Worker spawnclient 88 91");
      return ok(rows.join("\n") + "\n");
    }
    return failed(`unexpected docker command ${command}`);
  }
}

/** What a Linux machine's own files and programs say: an x64 server and an ARM64 one (worker/platform/fixtures.ts). */
export class FakeLinux extends FakeMac {
  /** What `cat` prints for each path; a path that is missing fails as `cat` does. */
  files: Record<string, string>;
  unameS = "Linux";
  hostname = "rack-01";

  constructor(public readonly arch: "x64" | "arm64" = "x64") {
    super();
    const machine = LINUX_MACHINES[arch];
    this.files = { "/proc/cpuinfo": machine.cpuinfo, "/etc/os-release": machine.osRelease, "/etc/machine-id": machine.machineId };
    this.host = { hwOptionalArm64: null, unameM: machine.unameM, procTranslated: null, chip: machine.chip };
    this.endpoint = "unix:///var/run/docker.sock";
    this.engine = { OSType: "linux", Architecture: machine.unameM, ServerVersion: "29.1.0", NCPU: 10, MemTotal: 16 * 1024 ** 3 };
    const image = arch === "x64" ? "amd64" : "arm64";
    this.images = {
      "ghcr.io/actions/actions-runner:latest": { local: image, remote: ["amd64", "arm64"] },
      [DEFAULT_RUNNER_IMAGE]: { local: image, remote: ["amd64", "arm64"] },
    };
    this.binary = arch === "x64" ? { uname: "x86_64", elf: " 3e 00" } : { uname: "aarch64", elf: " b7 00" };
    this.imageId = "sha256:" + (arch === "x64" ? "c" : "a").repeat(64);
  }

  protected override system(path: string, args: string[]): CommandResult {
    if (path === "uname") return ok(args[0] === "-s" ? `${this.unameS}\n` : `${this.host.unameM}\n`);
    if (path === "hostname") return ok(`${this.hostname}\n`);
    if (path === "cat") {
      const content = this.files[args[0]!];
      return content === undefined ? failed(`cat: ${args[0]}: No such file or directory`) : ok(content);
    }
    // No `sysctl`, `ioreg`, `sw_vers`, `security` or `launchctl` here.
    return failed(`${path}: command not found`, 127);
  }
}

/** A journal that is kept nowhere, for a test of what the loop does with one. */
export function memoryJournal(): Journal {
  const held: JournalEntry[] = [];
  return {
    async append(runnerId, event, at) {
      const entry = { runnerId, event, at };
      held.push(entry);
      return entry;
    },
    async remove(entry) {
      const index = held.indexOf(entry);
      if (index !== -1) held.splice(index, 1);
    },
    entries: () => [...held],
  };
}

/** Polls until `condition` holds. */
export async function until(condition: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("Condition not met in time");
    await Bun.sleep(5);
  }
}

/**
 * A timer that never fires by itself (issue #131): each wait the loop asks for is recorded, with whatever the
 * test wants noted beside it at that moment, and ends only when the test ends it. No real time is waited for.
 */
export function heldTimer<Note = undefined>(note: () => Note = () => undefined as Note) {
  type Wait = { ms: number; note: Note; state: "waiting" | "fired" | "cancelled"; fire: () => void };
  const waits: Wait[] = [];
  const timer = (ms: number, fire: () => void): (() => void) => {
    const wait: Wait = { ms, note: note(), state: "waiting", fire };
    waits.push(wait);
    return () => {
      if (wait.state === "waiting") wait.state = "cancelled";
    };
  };
  return {
    timer,
    /** Every wait asked for, in order: how long, and what was noted when it was asked. */
    waits,
    /** The waits nobody has ended yet. */
    waiting: () => waits.filter((wait) => wait.state === "waiting"),
    /** Ends the one wait that is open, as its time passing would. More than one, or none, is the test's mistake. */
    fire() {
      const open = waits.filter((wait) => wait.state === "waiting");
      if (open.length !== 1) throw new Error(`Expected one open wait, found ${open.length}`);
      open[0]!.state = "fired";
      open[0]!.fire();
    },
  };
}
