/**
 * The one way this worker runs `sbx` (specs/013-engine-runners/contracts/sbx-method.md): by the absolute path
 * the machine's owner recorded, with a child environment from which the owner's SSH agent, GitHub tokens and
 * every `DOCKER_*` / `SBX_*` variable have been removed, with a time limit, and only in the shapes listed here.
 *
 * It is an ALLOW list. A command is run only if it is, argument for argument, one of the commands this file
 * builds: the reads of the installation; one sandbox made in exactly the shape of `makeArgs`; one of the fixed
 * scripts of `SCRIPTS` run in a sandbox; a rule scoped to one sandbox; one sandbox removed. Every sandbox named
 * must carry THIS host's mark exactly. Everything else is refused before any process is started — also a flag
 * nobody thought of — so a mistake elsewhere in the worker cannot become a mount, a variable, a second name, a
 * rule for all, or an act on somebody else's sandbox.
 *
 * Every question asked inside a sandbox is answered by a line the script itself prints (`alive=1`, `end=mounts`).
 * An exit status alone is never an answer: the tool's own failure looks the same as a program's. Whatever does
 * not carry its line is "cannot tell", which is never the safe reading.
 */
import { join } from "path";
import { RUNNER_ID_PATTERN } from "../../shared/labels";
import type { CommandResult, CommandRunner } from "../exec";

/** Taken out of every `sbx` child's environment. */
export const SBX_UNSET: readonly string[] = ["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN", "DOCKER_*", "SBX_*"];

/** Every command but the job's own session ends by itself. */
export const SBX_TIMEOUT_MS = 60_000;
/** The longest a request made inside a sandbox for the test by data may take; the listener's window is sized from it. */
export const CURL_MAX_SECONDS = 5;

export class SbxRefused extends Error {}

export interface SbxOptions {
  /** Written to the child's standard input: how a one-job configuration reaches a sandbox. Never an argument. */
  stdin?: string;
  /** Null: no limit — only for the session a job runs in, which lasts as long as the job. */
  timeoutMs?: number | null;
  cwd?: string;
  signal?: AbortSignal;
}

export const RUNNER_HOME = "/home/agent/actions-runner";
/** The port a test sandbox listens on inside itself. */
export const INNER_PORT = 47631;

// ── The scripts run inside a sandbox: these bytes, and no others ────────────────────────────

interface Script {
  shell: "/bin/sh" | "/bin/bash";
  script: string;
  /** Whether it reads one line from standard input (`-i`). What it reads is never an argument, so never in a process list. */
  stdin: boolean;
  /** What may follow the script, each by its own pattern. */
  args: readonly RegExp[];
}
const script = (shell: Script["shell"], text: string, stdin = false, args: readonly RegExp[] = []): Script => ({ shell, script: text, stdin, args });
const READ = "IFS= read -r U || { echo read=failed; exit 0; }; ";
const NO_PROXY = "env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy ";
const SOCKETS = "find / -xdev -type s 2>/dev/null | head -n 200";

export const SCRIPTS = {
  /** What the machine is. */
  machine: script("/bin/sh", 'echo "uname=$(uname -m)"; echo "page=$(getconf PAGESIZE)"; echo "kernel=$(uname -r)"; echo "end=machine"'),
  /** The engine inside: where it is reached, and its own id — compared with the id of the host's engine. */
  engine: script(
    "/bin/sh",
    `echo "docker_host=$(printenv DOCKER_HOST)"; command -v docker >/dev/null 2>&1; echo "docker_cli=$?"; echo "engine_os=$(docker info --format '{{.OSType}}' 2>/dev/null)"; echo "engine_id=$(docker info --format '{{.ID}}' 2>/dev/null)"; echo "end=engine"`
  ),
  mounts: script("/bin/sh", 'cat /proc/mounts; echo "end=mounts rc=$?"'),
  /** The owner's SSH agent: the variable, every socket, and which sockets answer as an agent. */
  agent: script(
    "/bin/sh",
    `echo "auth_sock=$(printenv SSH_AUTH_SOCK)"; echo "--sockets"; ${SOCKETS}; echo "--answers"; if command -v ssh-add >/dev/null 2>&1; then echo "ssh_add=yes"; for s in $(${SOCKETS}); do SSH_AUTH_SOCK="$s" timeout 3 ssh-add -l >/dev/null 2>&1; c=$?; if [ "$c" = 0 ] || [ "$c" = 1 ]; then echo "answers=$s"; fi; done; else echo "ssh_add=no"; fi; echo "end=agent"`
  ),
  /** A value on standard input, given back as its SHA-256: that the channel a one-job configuration takes carries it whole. */
  stdinEcho: script("/bin/bash", `IFS= read -r V && echo "sha=$(printf %s "$V" | sha256sum | cut -d' ' -f1)"; echo "end=stdin"`, true),
  /** Bytes 18 and 19 of the runner program: the machine it was built for. */
  elf: script("/bin/sh", `echo "elf=$(od -An -tx1 -j18 -N2 ${RUNNER_HOME}/bin/Runner.Listener 2>/dev/null | tr -d ' \\n')"; echo "end=elf"`),
  /** Fetches the runner named by its two arguments, and unpacks it only if its SHA-256 is the one given. */
  download: script(
    "/bin/bash",
    `v="$1"; s="$2"; d=${RUNNER_HOME}; mkdir -p "$d" && cd "$d" && curl -fsSL --max-time 600 -o runner.tgz "https://github.com/actions/runner/releases/download/v$v/actions-runner-linux-arm64-$v.tar.gz" && echo "$s  runner.tgz" | sha256sum -c - >/dev/null 2>&1 && tar xzf runner.tgz && rm -f runner.tgz && echo "download=verified"; echo "end=download"`,
    false,
    [/^\d{1,3}\.\d{1,4}\.\d{1,4}$/, /^[0-9a-f]{64}$/]
  ),
  /** One request to the address on standard input, as the sandbox is set up to make it. */
  send: script("/bin/sh", `${READ}curl -s -o /dev/null --max-time ${CURL_MAX_SECONDS} "$U"; echo "curl=$?"`, true),
  /** The same with no proxy in its environment. */
  sendDirect: script("/bin/sh", `${READ}${NO_PROXY}curl -s -o /dev/null --max-time ${CURL_MAX_SECONDS} --noproxy '*' "$U"; echo "curl=$?"`, true),
  /** A listener inside the sandbox, and the sandbox's own address. */
  innerListen: script(
    "/bin/sh",
    `rm -f /tmp/rm-probe.out; (timeout 120 sh -c 'while :; do nc -l -p ${INNER_PORT} 2>/dev/null || nc -l ${INNER_PORT} 2>/dev/null || exit 0; done' >>/tmp/rm-probe.out 2>/dev/null &) ; sleep 1; echo "addr=$(hostname -i 2>/dev/null || hostname -I 2>/dev/null)"; echo "end=listen"`
  ),
  /** What that listener heard. */
  innerHeard: script("/bin/sh", 'cat /tmp/rm-probe.out 2>/dev/null; echo; echo "end=heard"'),
  /** The status of one request to the address on standard input: whether a name is let out. */
  status: script("/bin/sh", `${READ}echo "http=$(curl -s -o /dev/null --max-time 10 -w '%{http_code}' "$U")"`, true),
  /** Whether the runner's own program is running: by its exact name, which the asking shell's own line cannot match. */
  alive: script("/bin/sh", 'pgrep -x Runner.Listener >/dev/null 2>&1; echo "alive=$?"'),
  /** Whether a job's program is running. */
  job: script("/bin/sh", 'pgrep -x Runner.Worker >/dev/null 2>&1; echo "job=$?"'),
  /**
   * The same bytes for every job; it holds no secret. The configuration is read from standard input and exported
   * to the runner's own process inside the sandbox — it is in no argument, no file, and no variable on the host.
   */
  launcher: script(
    "/bin/bash",
    `unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK; export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1; IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec ${RUNNER_HOME}/run.sh`,
    true
  ),
} as const satisfies Record<string, Script>;
export type ScriptName = keyof typeof SCRIPTS;

/** The lines `key=value` a script printed; the last of a key counts. */
export function tokens(stdout: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && /^[a-z_]+$/.test(line.slice(0, at))) out.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  return out;
}

/**
 * The answer to a yes-or-no question asked inside: true for `<key>=0`, false for `<key>=1`, and null for
 * anything else — another number, other text, nothing, or the tool itself failing. Null is "cannot tell".
 */
export function answer(result: CommandResult, key: string): boolean | null {
  if (result.exitCode !== 0) return null;
  const text = result.stdout.trim();
  return text === `${key}=0` ? true : text === `${key}=1` ? false : null;
}

// ── The shapes ─────────────────────────────────────────────────────────────────────────────

export interface SandboxShape {
  cpus: number;
  memoryMb: number;
  template: string | null;
}

/** How a sandbox is made: detached, without input, one name, sizes, the built-in `shell` agent, and at most one folder. */
export const makeArgs = (shape: SandboxShape, name: string, ws: string | null): string[] => [
  "run",
  "-d",
  "--no-input",
  "--no-progress",
  "--name",
  name,
  "--cpus",
  String(shape.cpus),
  "--memory",
  `${shape.memoryMb}m`,
  "--page-size",
  "4k",
  "--skills=off",
  ...(shape.template !== null ? ["--pull", "never", "--template", shape.template] : []),
  "shell",
  ...(ws === null ? [] : [ws]),
];

export const execArgs = (name: string, which: ScriptName, args: readonly string[] = []): string[] => {
  const { shell, script: text, stdin } = SCRIPTS[which];
  return ["exec", ...(stdin ? ["-i"] : []), "--no-progress", name, shell, "-c", text, ...(args.length > 0 ? [shell.slice(5), ...args] : [])];
};

/** A name for the allow list: a plain host name. Never a pattern, an address, or a name of this machine. */
const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const isAllowName = (name: string): boolean =>
  name.length <= 253 && HOST_NAME.test(name) && /^[a-z][a-z0-9-]*$/.test(name.split(".").at(-1)!) && !name.endsWith(".localhost") && !name.endsWith(".local") && !name.endsWith(".internal");
/** The only two patterns there are: this release's own, for the switch that awaits P-SBX-21. The owner adds names, never patterns. */
export const RELEASE_PATTERNS: readonly string[] = ["*.actions.githubusercontent.com", "productionresultssa*.blob.core.windows.net"];

const MARK = /^[0-9a-f]{8}$/;
const PROBE_REST = /^probe-\d{1,16}-[ab]$/;

export interface SbxScope {
  /** This host's mark: the only sandboxes a command may name are `rm-<mark>-<runner id>` and its test sandboxes. */
  mark: string;
  /** `<state>/engine-sbx`: the only place a sandbox's folder may be. */
  root: string | null;
  template: string | null;
  /** Ports of this host's loopback that a test sandbox may be allowed now: each a listener the worker has open. */
  loopback: ReadonlyMap<string, ReadonlySet<number>>;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((part, i) => part === b[i]);

/** Why this command is not one the worker may run, or null. Pure: tested by itself. */
export function sbxRefusal(args: readonly string[], scope: SbxScope): string | null {
  const is = (...shape: string[]) => same(args, shape);
  if (!MARK.test(scope.mark)) return "this host has no mark";
  const prefix = `rm-${scope.mark}-`;
  /** The part of a name after this host's mark, when the name is one of this host's. */
  const rest = (name: string | undefined): string | null => {
    if (name === undefined || !name.startsWith(prefix)) return null;
    const tail = name.slice(prefix.length);
    return RUNNER_ID_PATTERN.test(tail) || PROBE_REST.test(tail) ? tail : null;
  };
  switch (args[0]) {
    case "version":
      return is("version") ? null : "version takes nothing";
    case "daemon":
      return is("daemon", "status") ? null : "the daemon is asked whether it runs; it is never started, stopped or restarted";
    case "diagnose":
      return is("diagnose", "--format", "json") ? null : "only `diagnose --format json`";
    case "ls":
      return is("ls", "--json") ? null : "only `ls --json`";
    case "settings":
      return is("settings", "get", "ssh.agentForwardingEnabled") || is("settings", "get", "ssh.agentSocketPath") ? null : "settings are read, two of them, and never set";
    case "secret":
      return is("secret", "ls", "--global", "--json") ? null : "stored credentials are listed by name, never read or set";
    case "template":
      return is("template", "ls", "--format", "json") ? null : "only `template ls --format json`";
    case "policy": {
      if (is("policy", "ls", "--format", "json")) return null;
      if (args.length === 6 && is("policy", "log", args[2]!, "--type", "network", "--json")) return rest(args[2]) !== null ? null : "the log of a sandbox that is not this host's";
      if (args.length === 6 && is("policy", "allow", "network", "--sandbox", args[4]!, args[5]!)) {
        const [name, target] = [args[4]!, args[5]!];
        const tail = rest(name);
        if (tail === null) return "a rule for a sandbox that is not this host's";
        const port = /^localhost:([1-9]\d{0,4})$/.exec(target)?.[1];
        // The host's loopback: one port, a listener of the test that is open now, for the test sandbox it was opened for.
        if (port !== undefined) return PROBE_REST.test(tail) && scope.loopback.get(name)?.has(Number(port)) ? null : "the host's loopback is allowed only to a test sandbox, for the port of its test's own listener";
        return isAllowName(target) || RELEASE_PATTERNS.includes(target) ? null : "not a name for the allow list";
      }
      return "only rules scoped to one sandbox of this host; never the preset, a reset, or a rule for all";
    }
    case "rm":
      return args.length === 3 && is("rm", "--force", args[2]!) && rest(args[2]) !== null ? null : "only `rm --force <one sandbox of this host>`";
    case "run": {
      // Exactly what `makeArgs` builds, read back from its own positions: nothing more, nothing in another order.
      const name = args[5];
      const tail = rest(name);
      if (tail === null) return "a sandbox is made under a name of this host only";
      const [cpus, memory] = [args[7] ?? "", args[9] ?? ""];
      if (!/^[1-9]\d?$/.test(cpus) || !/^[1-9]\d{3,6}m$/.test(memory)) return "sizes that are not sizes";
      const ws = scope.root === null ? null : join(scope.root, tail, "ws");
      const shape = { cpus: Number(cpus), memoryMb: Number(memory.slice(0, -1)), template: scope.template };
      if (same(args, makeArgs(shape, name!, null)) || (ws !== null && same(args, makeArgs(shape, name!, ws)))) return null;
      return "a sandbox is made in one shape only: detached, without input, the recorded template or none, and its own empty folder or none";
    }
    case "exec": {
      const name = args[1] === "-i" ? args[3] : args[2];
      if (rest(name) === null) return "a command in a sandbox that is not this host's";
      for (const which of Object.keys(SCRIPTS) as ScriptName[]) {
        const base = execArgs(name!, which);
        if (!same(args.slice(0, base.length), base)) continue;
        const patterns: readonly RegExp[] = SCRIPTS[which].args;
        const extra = args.slice(base.length);
        if (patterns.length === 0) return extra.length === 0 ? null : "that script takes no argument";
        const fits = extra.length === patterns.length + 1 && extra[0] === SCRIPTS[which].shell.slice(5) && extra.slice(1).every((arg, i) => patterns[i]!.test(arg));
        return fits ? null : "arguments that script does not take";
      }
      return "only the worker's own fixed scripts are run in a sandbox";
    }
    default:
      return "not a command the worker runs";
  }
}

export interface Sbx {
  readonly path: string;
  readonly mark: string;
  run(args: string[], options?: SbxOptions): Promise<CommandResult>;
  /** One of the fixed scripts, in one sandbox of this host. */
  exec(name: string, which: ScriptName, options?: SbxOptions & { args?: readonly string[] }): Promise<CommandResult>;
  /** While a listener of the test is open: its port may be allowed to that test sandbox. Returns how to end that. */
  permitLoopback(name: string, port: number): () => void;
}

export interface SbxSetup {
  path: string;
  mark: string;
  root?: string | null;
  template?: string | null;
  ending?: AbortSignal;
  /** Told of every refusal: the command's first word and why, never its values. */
  log?: (line: string) => void;
}

export function createSbx(runner: CommandRunner, setup: SbxSetup): Sbx {
  const loopback = new Map<string, Set<number>>();
  const scope: SbxScope = { mark: setup.mark, root: setup.root ?? null, template: setup.template ?? null, loopback };
  const sbx: Sbx = {
    path: setup.path,
    mark: setup.mark,
    async run(args, options = {}) {
      const refusal = sbxRefusal(args, scope);
      if (refusal) {
        const verb = /^[a-z]{1,12}$/.test(args[0] ?? "") ? args[0] : "(unnamed)";
        setup.log?.(`Refused to run \`sbx ${verb} …\`: ${refusal}.`);
        throw new SbxRefused(`The worker does not run that \`sbx ${verb}\` command: ${refusal}.`);
      }
      const limit = options.timeoutMs === null ? [] : [AbortSignal.timeout(options.timeoutMs ?? SBX_TIMEOUT_MS)];
      const signals = [...limit, ...(options.signal ? [options.signal] : []), ...(setup.ending && options.timeoutMs !== null ? [setup.ending] : [])];
      return runner.run([setup.path, ...args], {
        unset: SBX_UNSET,
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(signals.length ? { signal: signals.length === 1 ? signals[0]! : AbortSignal.any(signals) } : {}),
      });
    },
    exec: (name, which, { args, ...options } = {}) => sbx.run(execArgs(name, which, args), options),
    permitLoopback(name, port) {
      const ports = loopback.get(name) ?? new Set<number>();
      loopback.set(name, ports.add(port));
      return () => void ports.delete(port);
    },
  };
  return sbx;
}

/**
 * The end of what a command said, on one line. For this machine's own terminal and log only: it is the tool's
 * text, so it is never sent to the server, and never used where a secret was the command's input.
 */
export const said = (result: CommandResult): string =>
  (result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`).replace(/\s+/g, " ").slice(-240);
