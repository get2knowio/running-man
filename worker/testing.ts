/** A fake Mac with a fake Docker engine, for worker tests. */
import type { CommandResult, CommandRunner, RunOptions } from "./exec";

const ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
const failed = (stderr: string, exitCode = 1): CommandResult => ({ exitCode, stdout: "", stderr });

export const FAKE_UUID = "11111111-2222-3333-4444-555555555555";

export interface FakeImage {
  /** Architecture of the local copy, or null when not present locally. */
  local: string | null;
  /** Architectures the registry offers. */
  remote: string[];
}

export class FakeMac implements CommandRunner {
  host = { hwOptionalArm64: "1" as string | null, unameM: "arm64", procTranslated: "0" as string | null, chip: "Apple M2" };
  endpoint = "unix:///Users/someone/.docker/run/docker.sock";
  engine = { OSType: "linux", Architecture: "aarch64", ServerVersion: "29.1.0" };
  images: Record<string, FakeImage> = { "ghcr.io/actions/actions-runner:latest": { local: "arm64", remote: ["amd64", "arm64"] } };
  binary = { uname: "aarch64", elf: " b7 00" };
  /** Command prefixes (joined argv) that should fail. */
  failures = new Map<string, string>();

  calls: Array<{ argv: string[]; env?: Record<string, string> }> = [];
  containers = new Map<string, { id: string; name: string; runnerId: string; exit: (code: number) => void }>();
  networks = new Set<string>();
  /** Runner ids whose container shows a job process in `docker top`. */
  jobRunning = new Set<string>();
  /** Replaces the output of `docker top`, as recorded from a real engine. */
  topOutput: string | null = null;
  /** `docker rm -f` leaves the container in place. */
  stuck = false;
  /** Make the next `docker run` of a runner fail like the daemon would. */
  runFailure: string | null = null;
  private counter = 0;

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
      container.exit(code);
    }
  }

  async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    this.calls.push({ argv, env: options?.env });
    const line = argv.join(" ");
    for (const [prefix, stderr] of this.failures) if (line.startsWith(prefix)) return failed(stderr);

    const [program, ...args] = argv;
    if (program === "uname") return ok(`${this.host.unameM}\n`);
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
    if (program !== "docker") return failed(`${program}: command not found`, 127);
    return this.docker(args, options);
  }

  private async docker(args: string[], _options?: RunOptions): Promise<CommandResult> {
    const [command] = args;
    if (command === "context") {
      return ok(JSON.stringify({ Name: "desktop-linux", Endpoints: { docker: { Host: this.endpoint } } }));
    }
    if (command === "info") return ok(JSON.stringify(this.engine));
    if (command === "image") {
      const ref = args[args.length - 1]!;
      const image = this.images[ref];
      if (!image?.local) return failed(`Error response from daemon: No such image: ${ref}`);
      return ok(
        JSON.stringify({ Id: "sha256:" + "a".repeat(64), RepoDigests: [`${ref}@sha256:${"b".repeat(64)}`], Os: "linux", Architecture: image.local })
      );
    }
    if (command === "pull") {
      const ref = args[args.length - 1]!;
      const image = this.images[ref];
      if (!image?.remote.includes("arm64")) {
        return failed("Error response from daemon: no matching manifest for linux/arm64 in the manifest list entries");
      }
      image.local = "arm64";
      return ok("Pulled\n");
    }
    if (command === "run" && args.includes("--entrypoint")) {
      return ok(`path=/home/runner/bin/Runner.Listener\nuname=${this.binary.uname}\nelf=${this.binary.elf}\n`);
    }
    if (command === "run") {
      if (this.runFailure) return failed(this.runFailure, 125);
      const name = args[args.indexOf("--name") + 1]!;
      const runnerId = args[args.indexOf("--label") + 1]!.split("=")[1]!;
      return new Promise((resolve) => {
        this.containers.set(name, {
          id: `c${++this.counter}`,
          name,
          runnerId,
          exit: (code) => resolve({ exitCode: code, stdout: "", stderr: "" }),
        });
      });
    }
    if (command === "ps") {
      const wanted = /label=running-man\.runner(?:=(.*))?$/.exec(args[args.indexOf("--filter") + 1]!)?.[1];
      return ok(
        [...this.containers.values()]
          .filter((c) => !wanted || c.runnerId === wanted)
          .map((c) => `${c.id} ${c.runnerId}\n`)
          .join("")
      );
    }
    if (command === "rm") {
      const target = args[args.length - 1]!;
      const found = [...this.containers.values()].find((c) => c.name === target || c.id === target);
      if (!found) return failed(`Error response from daemon: No such container: ${target}`);
      if (this.stuck) return failed("Error response from daemon: removal is stuck");
      this.containers.delete(found.name);
      found.exit(137);
      return ok(`${target}\n`);
    }
    if (command === "network") {
      const [, action] = args;
      const name = args[args.length - 1]!;
      if (action === "create") {
        this.networks.add(name);
        return ok(`${name}\n`);
      }
      if (action === "rm") return this.networks.delete(name) ? ok(`${name}\n`) : failed(`Error: No such network: ${name}`);
      if (action === "ls") return ok([...this.networks].map((n) => `${n}\n`).join(""));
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

/** Polls until `condition` holds. */
export async function until(condition: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("Condition not met in time");
    await Bun.sleep(5);
  }
}
