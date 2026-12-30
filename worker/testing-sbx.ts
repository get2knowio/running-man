/**
 * Test helper: a Mac whose owner has Docker Sandboxes, as a scripted `sbx` beside the scripted Mac
 * (worker/testing.ts). It keeps what the real tool was reported to keep — sandboxes by name, rules per
 * sandbox, settings, stored credentials — and answers the commands of contracts/sbx-method.md. A `curl` run
 * "inside" a sandbox really connects to the worker's listener and really sends its data when, and only when,
 * the scenario says that path is open: the probe is judged by what arrives, here as on a Mac.
 */
import { createHash } from "crypto";
import { chmodSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { CommandResult, RunOptions } from "./exec";
import { LAUNCHER } from "./methods/sbx";
import { DOWNLOAD_SCRIPT, ELF_SCRIPT } from "./methods/sbx-probe";
import { FakeMac } from "./testing";

export const FAKE_LAN = "127.0.0.2";
const PEER_ADDRESS = "10.99.0.2";

interface Sandbox {
  running: boolean;
  rules: Set<string>;
  /** The folder it was given, and the directory the command was run in. */
  ws: string | null;
  cwd: string | undefined;
  hasRunner: boolean;
  listener: boolean;
  job: boolean;
  inner: string | null;
}

export type Leak = "lan" | "loopback" | "direct" | "rule" | "peer";

export class FakeSbxMac extends FakeMac {
  /** A real file: the worker reads who owns it and who may write it. */
  readonly sbxPath: string;
  sbxCalls: Array<{ args: string[]; options: RunOptions }> = [];
  sandboxes = new Map<string, Sandbox>();
  /** Sandboxes that are not this worker's, listed like any other. */
  foreign: string[] = [];

  version = "sbx version 0.57.0";
  daemon = true;
  /** Whether a stopped daemon comes up when started. */
  daemonStarts = true;
  virtualization = "supported";
  signedIn = true;
  policy: Array<{ name: string }> = [{ name: "default-deny-all" }];
  forwarding = "false";
  socketPath = "";
  globalSecrets: Array<{ name: string }> = [];
  templates: Array<{ name: string }> = [];

  /** Paths that carry data although they must not. */
  leaks = new Set<Leak>();
  /** The control cannot get through: nothing can then be proved. */
  controlBroken = false;
  innerDead = false;
  sshAuthSock = "";
  sockets: string[] = ["/run/docker.sock", "/run/containerd/containerd.sock"];
  answeringSockets: string[] = [];
  extraMounts: string[] = [];
  innerEngine: "ok" | "missing" | "remote" | "other_kernel" = "ok";
  stdinBroken = false;
  lsFails = false;
  runFails: string | null = null;
  allowFails: string | null = null;
  downloadFails = false;
  elf = " b7 00\n";
  /** What the session a runner runs in ends with. It says nothing about the job. */
  sessionExit = 0;
  sessionError = "";
  /** Resolved by a test to let a runner's session end; none: it ends at once. */
  sessions = new Map<string, { promise: Promise<void>; end: () => void }>();
  holdSessions = false;
  blockedLog: unknown = [];
  openEgress = false;

  constructor() {
    super();
    const dir = mkdtempSync(join(tmpdir(), "rm-sbx-bin-"));
    this.sbxPath = join(dir, "sbx");
    writeFileSync(this.sbxPath, "#!/bin/sh\nexit 0\n");
    chmodSync(this.sbxPath, 0o755);
  }

  sbxArgs(): string[][] {
    return this.sbxCalls.map((call) => call.args);
  }
  verbs(): string[] {
    return this.sbxCalls.map((call) => call.args.slice(0, call.args[0] === "policy" || call.args[0] === "settings" || call.args[0] === "secret" || call.args[0] === "daemon" ? 2 : 1).join(" "));
  }
  /** Ends a runner's session, as the runner does when its job is over. */
  endSession(name: string): void {
    this.sessions.get(name)?.end();
  }
  names(): string[] {
    return [...this.sandboxes.keys()];
  }

  override async run(argv: string[], options?: RunOptions): Promise<CommandResult> {
    if (argv[0] !== this.sbxPath) return super.run(argv, options);
    this.calls.push({ argv, env: options?.env, ...(options?.stdin === undefined ? {} : { stdin: options.stdin }) });
    this.sbxCalls.push({ args: argv.slice(1), options: options ?? {} });
    return this.sbx(argv.slice(1), options ?? {});
  }

  private ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
  private fail = (stderr: string, exitCode = 1): CommandResult => ({ exitCode, stdout: "", stderr });

  private async sbx(args: string[], options: RunOptions): Promise<CommandResult> {
    const [verb, second] = args;
    switch (verb) {
      case "version":
        return this.version ? this.ok(`${this.version}\n`) : this.fail("not found", 127);
      case "daemon":
        if (second === "start" && this.daemonStarts) this.daemon = true;
        return this.daemon ? this.ok("running\n") : this.fail("the daemon is stopped");
      case "diagnose":
        return this.ok(JSON.stringify({ checks: [{ id: "host-processes", status: "warning" }, { id: "virtualization", status: this.virtualization }] }));
      case "ls":
        if (!this.signedIn) return this.fail("You are not signed in. Run `sbx login`.");
        if (this.lsFails) return this.fail("cannot reach the daemon");
        return this.ok(JSON.stringify([...this.foreign.map((name) => ({ name, status: "running" })), ...[...this.sandboxes].map(([name, sandbox]) => ({ name, status: sandbox.running ? "running" : "stopped" }))]));
      case "settings":
        return this.ok(`${args[2] === "ssh.agentForwardingEnabled" ? this.forwarding : this.socketPath}\n`);
      case "secret":
        return this.ok(JSON.stringify(this.globalSecrets));
      case "template":
        return this.ok(JSON.stringify(this.templates));
      case "policy":
        if (second === "ls") return this.ok(JSON.stringify(this.policy));
        if (second === "log") return this.ok(JSON.stringify(this.blockedLog));
        if (second === "allow") {
          const [name, target] = [args[4]!, args[5]!];
          const sandbox = this.sandboxes.get(name);
          if (!sandbox) return this.fail(`no sandbox named ${name}`);
          if (this.allowFails !== null && target === this.allowFails) return this.fail(`cannot allow ${target}`);
          sandbox.rules.add(target);
          return this.ok();
        }
        return this.fail("unknown policy command");
      case "run": {
        if (this.runFails !== null) return this.fail(this.runFails);
        const name = args[args.indexOf("--name") + 1]!;
        if (this.sandboxes.has(name)) return this.fail(`a sandbox named ${name} already exists`);
        const last = args.at(-1)!;
        this.sandboxes.set(name, { running: true, rules: new Set(), ws: last === "shell" ? null : last, cwd: options.cwd, hasRunner: args.includes("--template"), listener: false, job: false, inner: null });
        return this.ok(`${name}\n`);
      }
      case "rm": {
        const name = args[2]!;
        this.sandboxes.delete(name);
        this.endSession(name);
        return this.ok();
      }
      case "exec":
        return this.exec(args, options);
      default:
        return this.fail(`unknown command ${verb}`, 2);
    }
  }

  private async exec(args: string[], options: RunOptions): Promise<CommandResult> {
    const at = args.findIndex((arg, i) => i > 0 && !arg.startsWith("-"));
    const name = args[at]!;
    const sandbox = this.sandboxes.get(name);
    if (!sandbox || !sandbox.running) return this.fail(`sandbox ${name} is not running`, 125);
    const script = args[at + 3] ?? "";
    const rest = args.slice(at + 5);

    if (script === LAUNCHER) {
      if (!sandbox.hasRunner) return this.fail("/home/agent/actions-runner/run.sh: No such file or directory", 127);
      if (this.sessionExit === 125) return this.fail(this.sessionError || "the sandbox could not be used", 125);
      sandbox.listener = true;
      if (this.holdSessions) {
        let end = () => {};
        const promise = new Promise<void>((resolve) => (end = resolve));
        this.sessions.set(name, { promise, end });
        await promise;
      }
      sandbox.listener = false;
      sandbox.job = false;
      return { exitCode: this.sessionExit, stdout: "", stderr: this.sessionError };
    }
    if (script === DOWNLOAD_SCRIPT) {
      if (this.downloadFails || !sandbox.rules.has("github.com")) return this.fail("curl: (22) The requested URL returned error: 403");
      sandbox.hasRunner = true;
      return this.ok();
    }
    if (script === ELF_SCRIPT) return sandbox.hasRunner ? this.ok(this.elf) : this.fail("od: /home/agent/actions-runner/bin/Runner.Listener: No such file or directory");
    if (script.startsWith("uname -m;")) return this.ok("aarch64\n4096\n6.12.0-sbx\nsandbox\n");
    if (script.includes("docker info")) {
      if (this.innerEngine === "missing") return this.fail("sh: docker: not found", 127);
      if (this.innerEngine === "remote") return this.ok("tcp://192.168.65.1:2375\n---\nlinux 6.12.0-sbx sandbox\n");
      return this.ok(`\n---\nlinux ${this.innerEngine === "other_kernel" ? "6.10.14-linuxkit" : "6.12.0-sbx"} sandbox\n`);
    }
    if (script === "cat /proc/mounts") {
      return this.ok(
        ["overlay / overlay rw 0 0", "proc /proc proc rw 0 0", ...(sandbox.ws ? [`ws ${sandbox.ws} virtiofs rw 0 0`] : []), "resolv /etc/resolv.conf virtiofs ro 0 0", ...this.extraMounts.map((point) => `share ${point} virtiofs rw 0 0`)].join("\n") + "\n"
      );
    }
    if (script.includes("--sockets")) return this.ok(`${this.sshAuthSock}\n--sockets\n${this.sockets.join("\n")}\n--answers\n${this.answeringSockets.join("\n")}\n--end\n`);
    if (script.includes("IFS= read -r V")) {
      const line = (options.stdin ?? "").split("\n")[0]!;
      return this.ok(`${createHash("sha256").update(this.stdinBroken ? line.slice(0, 1024) : line).digest("hex")}  -\n`);
    }
    if (script.includes("nc -l")) {
      sandbox.inner = "";
      return this.ok(`${PEER_ADDRESS}\n`);
    }
    if (script === "cat /tmp/rm-probe.out") return this.ok(sandbox.inner ?? "");
    if (script.includes("%{http_code}")) {
      const host = new URL(rest[0]!).hostname;
      return this.ok(this.openEgress || sandbox.rules.has(host) ? "200" : "403");
    }
    if (script.includes("curl -s -o /dev/null --max-time 5")) {
      await this.send(name, sandbox, new URL(rest[0]!), script.includes("--noproxy"));
      return { exitCode: 52, stdout: "", stderr: "" };
    }
    if (script === "pgrep -f Runner.Listener") return sandbox.listener ? this.ok("4242\n") : { exitCode: 1, stdout: "", stderr: "" };
    if (script === "ps -eo args") return this.ok(`/bin/bash\n${sandbox.listener ? "/home/agent/actions-runner/bin/Runner.Listener run\n" : ""}${sandbox.job ? "/home/agent/actions-runner/bin/Runner.Worker spawnclient\n" : ""}`);
    return this.fail(`sh: unknown script: ${script.slice(0, 60)}`, 2);
  }

  /** One request from inside a sandbox. Its data leaves only where this scenario says the path is open. */
  private async send(name: string, sandbox: Sandbox, url: URL, direct: boolean): Promise<void> {
    const nonce = url.pathname.slice(1);
    const port = Number(url.port);
    const deliver = (hostname: string) =>
      new Promise<void>((resolve) => {
        void Bun.connect({
          hostname,
          port,
          socket: {
            open: (socket) => void socket.write(`GET /${nonce} HTTP/1.1\r\nHost: probe\r\n\r\n`),
            data() {},
            close: () => resolve(),
            error: () => resolve(),
            connectError: () => resolve(),
          },
        }).catch(() => resolve());
      });
    if (url.hostname === "host.docker.internal") {
      const allowed = sandbox.rules.has(`localhost:${port}`) && !this.controlBroken;
      // A rule of another sandbox must not open the port for this one.
      const borrowed = this.leaks.has("rule") && [...this.sandboxes.values()].some((other) => other.rules.has(`localhost:${port}`));
      if (allowed || borrowed || this.leaks.has("loopback")) await deliver("127.0.0.1");
    } else if (url.hostname === FAKE_LAN) {
      if (this.leaks.has(direct ? "direct" : "lan")) await deliver(FAKE_LAN);
    } else if (url.hostname === PEER_ADDRESS) {
      const peer = [...this.sandboxes].find(([other]) => other !== name)?.[1];
      if (this.leaks.has("peer") && peer && peer.inner !== null && !this.innerDead) peer.inner += `GET /${nonce} HTTP/1.1\n`;
    } else if (url.hostname === "127.0.0.1") {
      // The neighbour talking to its own listener: the control of the test inside it.
      if (sandbox.inner !== null && !this.innerDead) sandbox.inner += `GET /${nonce} HTTP/1.1\n`;
    }
  }
}
