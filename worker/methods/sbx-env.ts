/**
 * The one way this worker runs `sbx` (specs/013-engine-runners/contracts/sbx-method.md): by the absolute path
 * the machine's owner recorded, with a child environment from which the owner's SSH agent, GitHub tokens and
 * every `DOCKER_*` / `SBX_*` variable have been removed, with a time limit, and only in the shapes listed here.
 *
 * It is an ALLOW list. A command is run only if it is, argument for argument, one of the commands this file
 * builds: the reads of the installation; one sandbox made in exactly the shape of `createArgs` (or `makeArgs`);
 * one of the fixed scripts of `SCRIPTS` run in a sandbox; a rule scoped to one sandbox, made (for one target, or
 * for several names of the allow list in one command), asked about or taken away; one sandbox removed; the worker's own template saved or removed. Every sandbox named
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
import { closeWritableScript } from "../docker";
import type { CommandResult, CommandRunner } from "../exec";

/**
 * Taken out of every `sbx` child's environment. `SBX_*` covers `SBX_SSH_AGENT_SOCK`, a name the program was
 * reported to contain: what it does is not documented, so it is removed here AND the offering is held while the
 * worker's own environment has it (sbx-check.ts). Forwarding was never seen working, on or off (P-SBX-18), so
 * that removing `SSH_AUTH_SOCK` is a second line of defence is unproven; it is cheap, and it stays.
 */
export const SBX_UNSET: readonly string[] = ["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN", "DOCKER_*", "SBX_*"];

/** Every command but the job's own session ends by itself. */
export const SBX_TIMEOUT_MS = 60_000;
/** The longest a request made inside a sandbox for the test by data may take; the listener's window is sized from it. */
export const CURL_MAX_SECONDS = 5;
/**
 * The same for a job's own sandbox, which is tested before it is given its runner and must not keep a job waiting:
 * two seconds, for every request of that test — the controls as well, so that "did not arrive" and "arrived" are
 * said of the same path under the same limit. A control slower than this proves nothing, and nothing is handed over.
 */
export const SHORT_CURL_SECONDS = 2;

export class SbxRefused extends Error {}

export interface SbxOptions {
  /** Written to the child's standard input: how a one-job configuration reaches a sandbox. Never an argument. */
  stdin?: string;
  /** Null: no limit — only for the session a job runs in, which lasts as long as the job. */
  timeoutMs?: number | null;
  cwd?: string;
  signal?: AbortSignal;
}

/** The sandbox user's home (reported: `/home/agent`). */
export const SANDBOX_HOME = "/home/agent";
export const RUNNER_HOME = `${SANDBOX_HOME}/actions-runner`;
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
/** How many sockets are read back at most: a list that reaches this was cut, and is "could not be read". */
export const SOCKETS_MAX = 200;
/**
 * Every socket in the machine, on EVERY filesystem but the two that hold none of a file's kind: a forwarded
 * agent's socket would be under `/run`, `/tmp` or `/dev/shm`, which are filesystems of their own — `-xdev` from
 * `/` never looks there. Bounded in time; how it ended is printed, and a search that was cut short answers nothing.
 */
const FIND_SOCKETS = "timeout 30 find / \\( -path /proc -o -path /sys \\) -prune -o -type s -print 2>/dev/null";

/** Where the listener inside a test sandbox keeps what it read. */
const INNER_OUT = "/tmp/rm-probe.out";
/** The listener inside ends by itself after this long, whatever program it is. */
const INNER_SECONDS = 120;
/**
 * A Python program as ONE argument of one line: `python3 -c 'exec("…")'`. The lines are joined by the two
 * characters `\n`, which Python reads as line ends inside the string; a quote or a backslash of the program is
 * escaped for that string. No single quote may be in it — it stands between the shell's single quotes.
 */
export const pythonLine = (lines: readonly string[]): string => {
  const source = lines.map((line) => line.replace(/\\/g, "\\\\").replace(/"/g, '\\"')).join("\\n");
  if (source.includes("'")) throw new Error("a Python line for a fixed script may hold no single quote");
  return `python3 -c 'exec("${source}")'`;
};
/**
 * The first choice: Python's own sockets (`python3` was reported present in the stock image). It binds and
 * listens BEFORE it answers the shell — so exit 0 means a socket is listening — then goes on without a terminal.
 * At most 64 connections, at most 256 bytes read of each, nothing written to any, ended by an alarm.
 */
export const PYTHON_LISTENER: readonly string[] = [
  "import os,signal,socket",
  "s=socket.socket()",
  "s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)",
  `s.bind(("0.0.0.0",${INNER_PORT}))`,
  "s.listen(16)",
  "if os.fork():os._exit(0)",
  "os.setsid()",
  `signal.alarm(${INNER_SECONDS})`,
  "for i in range(64):",
  " c=s.accept()[0]",
  " c.settimeout(5)",
  " try:d=c.recv(256)",
  ' except OSError:d=b""',
  ` f=open("${INNER_OUT}","ab");f.write(d+b"\\n");f.close();c.close()`,
];
/** The address of the interface a packet to another network would leave by. A UDP socket is connected, and nothing is sent. */
const PYTHON_ADDRESS = `python3 -c 'import socket;s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);s.connect(("192.0.2.1",9));print(s.getsockname()[0])'`;
const HAS = (program: string) => `command -v ${program} >/dev/null 2>&1`;
const INNER_LISTEN = [
  `rm -f ${INNER_OUT}; L=none`,
  // The listener: python3, then socat, then nc. The second and third have never run in a real sandbox.
  `if ${HAS("python3")} && ${pythonLine(PYTHON_LISTENER)} </dev/null >/dev/null 2>&1; then L=python3`,
  `elif ${HAS("socat")}; then (timeout ${INNER_SECONDS} socat -u TCP-LISTEN:${INNER_PORT},fork,reuseaddr SYSTEM:"head -c 256 >>${INNER_OUT}" </dev/null >/dev/null 2>&1 &) ; sleep 1; L=socat`,
  `elif ${HAS("nc")}; then (timeout ${INNER_SECONDS} sh -c 'while :; do nc -l -p ${INNER_PORT} 2>/dev/null || nc -l ${INNER_PORT} 2>/dev/null || exit 0; done' >>${INNER_OUT} 2>/dev/null &) ; sleep 1; L=nc; fi`,
  `echo "listener=$L"`,
  // The address: only digits and dots, and never the machine's own loopback.
  `ok() { case "$1" in ""|127.*|0.*|*[!0-9.]*) return 1;; esac; return 0; }; A=; F=none`,
  `if ${HAS("python3")}; then A=$(${PYTHON_ADDRESS} 2>/dev/null); if ok "$A"; then F=python3; fi; fi`,
  `if [ "$F" = none ] && ${HAS("ip")}; then set -- $(ip -4 -o addr show scope global 2>/dev/null | head -n 1); A=\${4%%/*}; if ok "$A"; then F=ip; fi; fi`,
  `if [ "$F" = none ] && [ -r /etc/hosts ]; then H=$(uname -n); while read -r a n; do for w in $n; do if [ "$w" = "$H" ] && ok "$a"; then A=$a; F=hosts; fi; done; [ "$F" = hosts ] && break; done </etc/hosts; fi`,
  `if [ "$F" = none ] && ${HAS("hostname")}; then set -- $(hostname -i 2>/dev/null || hostname -I 2>/dev/null); A=$1; if ok "$A"; then F=hostname; fi; fi`,
  `if [ "$F" = none ]; then A=; fi; echo "addr=$A"; echo "addr_from=$F"; echo "end=listen"`,
].join("; ");
/** The programs the listener and the address are looked for with, in the order they are tried. */
export const INNER_LISTENERS = ["python3", "socat", "nc"] as const;
export const INNER_ADDRESS_SOURCES = ["python3", "ip", "hosts", "hostname"] as const;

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
    `echo "auth_sock=$(printenv SSH_AUTH_SOCK)"; S=$(${FIND_SOCKETS}); echo "find_rc=$?"; echo "--sockets"; printf '%s\\n' "$S" | head -n ${SOCKETS_MAX}; echo "--answers"; if command -v ssh-add >/dev/null 2>&1; then echo "ssh_add=yes"; for s in $(printf '%s\\n' "$S" | head -n ${SOCKETS_MAX}); do SSH_AUTH_SOCK="$s" timeout 3 ssh-add -l >/dev/null 2>&1; c=$?; if [ "$c" = 0 ] || [ "$c" = 1 ]; then echo "answers=$s"; fi; done; else echo "ssh_add=no"; fi; echo "end=agent"`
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
  /** Both again with the short limit: the test of a job's own sandbox, before it is given its runner. */
  sendShort: script("/bin/sh", `${READ}curl -s -o /dev/null --max-time ${SHORT_CURL_SECONDS} "$U"; echo "curl=$?"`, true),
  sendDirectShort: script("/bin/sh", `${READ}${NO_PROXY}curl -s -o /dev/null --max-time ${SHORT_CURL_SECONDS} --noproxy '*' "$U"; echo "curl=$?"`, true),
  /**
   * A listener inside the sandbox, and the sandbox's own address — with what the image was REPORTED to hold
   * (2027-01-01: of `python3 nc socat` only `python3` and `socat`; no `nc`, no `hostname`). Each is the first of
   * its candidates that is there and works, and the script says which: `listener=python3|socat|nc|none`,
   * `addr_from=python3|ip|hosts|hostname|none`. Whatever listens reads a little of each connection into one file
   * and writes nothing back; it ends by itself after two minutes. That it really hears is not taken from this
   * script: the sandbox sends to its own listener before and after the other sandbox tries it (sbx-probe.ts).
   */
  innerListen: script("/bin/sh", INNER_LISTEN),
  /** What that listener heard. */
  innerHeard: script("/bin/sh", `cat ${INNER_OUT} 2>/dev/null; echo; echo "end=heard"`),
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
    // Before the runner: the sandbox user's home and the runner's directory are closed to group and others if
    // they are open (their modes in a real sandbox were never reported), by the same fixed lines as a container's
    // (worker/docker.ts `closeWritableScript`): chmod, look again, and a fixed line on standard error if it stays.
    `unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK; export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1; ${closeWritableScript(SANDBOX_HOME)}${closeWritableScript(RUNNER_HOME)}IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec ${RUNNER_HOME}/run.sh`,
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

/** A size as the tool was reported to take it (`4g`); megabytes only where it is not a whole number of gigabytes. */
const memoryOf = (mb: number): string => (mb % 1024 === 0 ? `${mb / 1024}g` : `${mb}m`);

/**
 * How a sandbox is made with NO folder of the host's (reported, P-SBX-07 and P-SBX-20): `create` with no path,
 * which shares nothing but `/etc/resolv.conf`, read-only — then `startArgs`. From the recorded template, without
 * a pull, where one is recorded (reported, P-SBX-22).
 */
export const createArgs = (shape: SandboxShape, name: string): string[] => [
  "create",
  "--no-input",
  "--no-progress",
  "--name",
  name,
  "--cpus",
  String(shape.cpus),
  "--memory",
  memoryOf(shape.memoryMb),
  "--skills=off",
  "--page-size",
  "4k",
  ...(shape.template !== null ? ["--pull", "never", "--template", shape.template] : []),
  "shell",
];
/** Starts a sandbox that `createArgs` made, detached. */
export const startArgs = (name: string): string[] => ["run", "-d", "--name", name];

/**
 * The other way, kept as a switch (`folder: "empty"`): one command, which shares the folder it is given — so it
 * is given one that holds nothing. (`run -d` with no path shares the current folder, read-write: reported.)
 */
export const makeArgs = (shape: SandboxShape, name: string, ws: string): string[] => [
  "run",
  "-d",
  "--no-input",
  "--no-progress",
  "--name",
  name,
  "--cpus",
  String(shape.cpus),
  "--memory",
  memoryOf(shape.memoryMb),
  "--page-size",
  "4k",
  "--skills=off",
  ...(shape.template !== null ? ["--pull", "never", "--template", shape.template] : []),
  "shell",
  ws,
];

/**
 * A saved template of this worker's: `running-man-runner:<runner version>`. It is the only image the worker
 * ever removes: a `sandbox-kit-assembled` image is the tool's own (reported 2027-01-01: its cache of the stock
 * kit a sandbox is made from), whenever it appeared.
 */
export const templateName = (version: string): string => `running-man-runner:${version}`;
const OUR_TEMPLATE = /^running-man-runner:\d{1,3}\.\d{1,4}\.\d{1,4}$/;

export const execArgs = (name: string, which: ScriptName, args: readonly string[] = []): string[] => {
  const { shell, script: text, stdin } = SCRIPTS[which];
  return ["exec", ...(stdin ? ["-i"] : []), "--no-progress", name, shell, "-c", text, ...(args.length > 0 ? [shell.slice(5), ...args] : [])];
};

/** A name for the allow list: a plain host name. Never a pattern, an address, or a name of this machine. */
const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** Endings a name of somebody's own network has: never on the allow list. A name of one label is refused by its shape. */
export const LOCAL_ENDINGS: readonly string[] = [".localhost", ".local", ".internal", ".lan", ".home", ".arpa", ".corp", ".intranet", ".private", ".localdomain"];
export const isAllowName = (name: string): boolean =>
  name.length <= 253 && HOST_NAME.test(name) && /^[a-z][a-z0-9-]*$/.test(name.split(".").at(-1)!) && !LOCAL_ENDINGS.some((ending) => name.endsWith(ending));
/**
 * The only patterns there are: this release's own two (worker/engine-config.ts `ACTIONS_PATTERN`,
 * `STORAGE_PATTERN`). The first is under a domain that is GitHub's alone, and was reported accepted and matching
 * (P-SBX-21). The second — GitHub's results storage, by the owner's decision of 2027-01-02 — covers every
 * storage account of that cloud, and was NOT reported tried. A `*` stands for one label and never for a dot.
 * A pattern is run only when it is exactly one of these, and only in a command of its own: never as one of
 * several (whether the tool takes a pattern inside a comma list is not known). The owner adds names, never patterns.
 */
export const RELEASE_PATTERNS: readonly string[] = ["*.actions.githubusercontent.com", "*.blob.core.windows.net"];
/**
 * How many names of the allow list one `policy allow` command carries at most (`allowNames`, below). The tool's
 * help was REPORTED (2027-01-02, sbx 0.57.0; not seen by this project, and the form was not tried) to say
 * "RESOURCES is a comma-separated list"; how long a list it takes was not said. Forty is a choice, not a limit
 * that anybody measured: forty names are one argument of under 2 KB as the list stands and of 10 KB at the very
 * most (a host name is at most 253 characters) — far below what a command line may carry — while a command that
 * the tool refuses, or that did not do what it said, costs at most forty names made again one by one.
 */
export const ALLOW_CHUNK = 40;
/** What a template's name may be: checked where the configuration is read AND where a command is built from it. */
export const TEMPLATE_NAME = /^[a-z0-9][a-z0-9._/-]{0,100}(:[A-Za-z0-9._-]{1,100})?$/;

/**
 * What a sandbox's name may be. REPORTED 2027-01-01 (sbx 0.57.0; not seen by this project): the tool refuses a
 * name with an underscore (`sandbox name cannot contain underscores: <name>`). Read in the tool's reference
 * (research.md R1): "2–63 ASCII letters, numbers, hyphens or periods". The rest of its rule was not reported,
 * so a stricter one is ASSUMED and kept to: lowercase letters, digits and single hyphens, beginning and ending
 * with a letter or digit, at most 63 characters (one label of a host name; every name here is longer than 2).
 * Checked on every name of this host's that a command carries, before the command is run.
 */
export const SANDBOX_NAME = /^(?=.{1,63}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const RUNNER_ID_PREFIX = "rnr_";
const NAME_RULE = "a sandbox's name is lowercase letters, digits and single hyphens, begins and ends with a letter or digit, and is at most 63 characters";
/**
 * The part of a runner's sandbox name after the host's mark: the bytes of the id after its fixed `rnr_`, each
 * as two lowercase hexadecimal digits. An id may hold `_`, `-` and capitals anywhere, none of which a name
 * may (see `SANDBOX_NAME`); two digits per byte can be read back exactly, and never hold a hyphen, so it is
 * never taken for a test's (`probe-…`) or a template's (`template-…`).
 */
export const runnerRest = (runnerId: string): string => Buffer.from(runnerId.slice(RUNNER_ID_PREFIX.length), "latin1").toString("hex");
/** The runner's id that a name's part after the mark stands for; null when it is not one `runnerRest` makes. */
export const runnerOfRest = (rest: string): string | null => {
  if (!/^([0-9a-f]{2}){1,64}$/.test(rest)) return null;
  const id = RUNNER_ID_PREFIX + Buffer.from(rest, "hex").toString("latin1");
  return RUNNER_ID_PATTERN.test(id) ? id : null;
};
/**
 * The runner id a check names one stand-in after, so that every check proves on the real tool that a runner's
 * sandbox can be named: an underscore, capitals and a hyphen at the end, all before encoding. No runner has it:
 * the server's ids are 16 characters after `rnr_`, and this is 20 or more.
 */
export const namedProbeId = (stamp: number): string => `rnr_Check_${String(stamp).padStart(13, "0")}-`;
export const NAMED_PROBE_ID = /^rnr_Check_(\d{13,16})-$/;

const MARK = /^[0-9a-f]{8}$/;
const PROBE_REST = /^probe-\d{1,16}-[ab]$/;
/** The sandbox a template is being made in: `engine sbx template`, run by the owner. */
const TEMPLATE_REST = /^template-\d{1,16}$/;

export interface SbxScope {
  /** This host's mark: the only sandboxes a command may name are `rm-<mark>-<runner id in hexadecimal>` and its test sandboxes. */
  mark: string;
  /** `<state>/engine-sbx`: the only place a sandbox's folder may be. */
  root: string | null;
  template: string | null;
  /** Ports of this host's loopback that a sandbox under test may be allowed now: each a listener the worker has open. */
  loopback: ReadonlyMap<string, ReadonlySet<number>>;
  /** Every such port this wrapper ever allowed: its rule may be asked about and taken away at any time. */
  loopbackEver: ReadonlyMap<string, ReadonlySet<number>>;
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
    return runnerOfRest(tail) !== null || PROBE_REST.test(tail) || TEMPLATE_REST.test(tail) ? tail : null;
  };
  // A name of this host's that the tool would refuse is refused here, in words, before any command.
  if (args.some((arg) => arg.startsWith(prefix) && !SANDBOX_NAME.test(arg))) return NAME_RULE;
  /** What a rule of one sandbox may be asked about or taken away for: a plain name, or a port of the test's own listener. */
  const ruleTarget = (name: string, target: string): boolean => {
    const port = /^localhost:([1-9]\d{0,4})$/.exec(target)?.[1];
    return port !== undefined ? scope.loopbackEver.get(name)?.has(Number(port)) === true : isAllowName(target) || RELEASE_PATTERNS.includes(target);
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
      return is("settings", "get", "ssh.agentForwardingEnabled", "--json") || is("settings", "get", "ssh.agentSocketPath", "--json") ? null : "settings are read, two of them, and never set";
    case "secret":
      return is("secret", "ls", "--global", "--json") || is("secret", "ls", "--json") ? null : "stored credentials are listed by name, never read or set";
    case "template": {
      if (is("template", "ls", "--format", "json")) return null;
      // Saved from a sandbox this host made for the purpose, under this worker's own name; removed by that name only.
      if (args.length === 4 && args[1] === "save") return TEMPLATE_REST.test(rest(args[2]) ?? "") && OUR_TEMPLATE.test(args[3]!) ? null : "a template is saved only from this host's own template sandbox, under the worker's own name";
      // Always with `--force`: without a terminal the tool would ask, and not remove (reported from its help).
      if (args[1] === "rm") return args.length === 4 && args[3] === "--force" && OUR_TEMPLATE.test(args[2]!) ? null : "only a template this worker saved is removed; an image the tool keeps for itself is never removed";
      return "templates are listed, and the worker's own saved or removed";
    }
    case "stop":
      return args.length === 2 && TEMPLATE_REST.test(rest(args[1]) ?? "") ? null : "only the sandbox a template is being made in is stopped";
    case "policy": {
      if (is("policy", "ls", "--format", "json")) return null;
      if (args.length === 4 && is("policy", "log", args[2]!, "--json")) return rest(args[2]) !== null ? null : "the log of a sandbox that is not this host's";
      // A rule of one sandbox of this host's, asked about; or taken away — with `--force`, without which the tool
      // keeps the rule when there is no terminal (reported, P-SBX-23), and with the target after `--resource`:
      // the tool refuses it as a bare word after the sandbox's name (reported 2027-01-01, sbx 0.57.0).
      if (args.length === 7 && is("policy", "check", "network", "--sandbox", args[4]!, args[5]!, "--json")) return rest(args[4]) !== null && ruleTarget(args[4]!, args[5]!) ? null : "only a rule of one sandbox of this host is asked about";
      if (args.length === 8 && is("policy", "rm", "network", "--sandbox", args[4]!, "--resource", args[6]!, "--force")) return rest(args[4]) !== null && ruleTarget(args[4]!, args[6]!) ? null : "only a rule of one sandbox of this host is taken away";
      if (args.length === 6 && is("policy", "allow", "network", "--sandbox", args[4]!, args[5]!)) {
        const [name, target] = [args[4]!, args[5]!];
        const tail = rest(name);
        if (tail === null) return "a rule for a sandbox that is not this host's";
        const port = /^localhost:([1-9]\d{0,4})$/.exec(target)?.[1];
        // The host's loopback: one port, a listener of the test that is open now, for the sandbox it was opened for —
        // a check's stand-in, or a job's own sandbox while it is tested, before it holds a runner. Never a
        // template's. Only `permitLoopback` opens this, and only for as long as that listener is. Always a command
        // of its own: it is never one of several.
        if (port !== undefined) return (PROBE_REST.test(tail) || runnerOfRest(tail) !== null) && scope.loopback.get(name)?.has(Number(port)) ? null : "the host's loopback is allowed only to a sandbox under test, for the port of its test's own listener";
        // One name or pattern of the list; or several in ONE argument, with a comma between them (`allowArgs`; the
        // tool's help, REPORTED 2027-01-02: "RESOURCES is a comma-separated list of hostnames, domains, IP addresses,
        // or CIDR prefixes"). A single target is a whole host name or exactly one of this release's own patterns.
        // Of several, each part is a whole host name — so no space, no empty part, no address, no port, no
        // `localhost` — and NEVER a pattern: a pattern goes in a command of its own. No part twice, and no more
        // parts than `ALLOW_CHUNK`.
        const parts = target.split(",");
        if (parts.length > 1 && parts.some((part) => part.includes("*"))) return "a pattern is allowed by a command of its own, never as one of several";
        if (parts.length > ALLOW_CHUNK) return `at most ${ALLOW_CHUNK} names of the allow list in one command`;
        if (new Set(parts).size !== parts.length) return "a name twice in one command";
        return parts.every((part) => isAllowName(part) || RELEASE_PATTERNS.includes(part)) ? null : "not a name for the allow list";
      }
      return "only rules scoped to one sandbox of this host; never the preset, a reset, or a rule for all";
    }
    case "rm":
      return args.length === 3 && is("rm", "--force", args[2]!) && rest(args[2]) !== null ? null : "only `rm --force <one sandbox of this host>`";
    case "create":
    case "run": {
      // Starting what `create` made: this, and nothing else.
      if (args[0] === "run" && args.length === 4) return same(args, startArgs(args[3]!)) && rest(args[3]) !== null ? null : "only a sandbox of this host is started";
      // Otherwise exactly what `createArgs` or `makeArgs` builds, read back from its own positions.
      const [name, cpus, memory] = args[0] === "create" ? [args[4], args[6] ?? "", args[8] ?? ""] : [args[5], args[7] ?? "", args[9] ?? ""];
      const tail = rest(name);
      if (tail === null) return "a sandbox is made under a name of this host only";
      if (scope.template !== null && !TEMPLATE_NAME.test(scope.template)) return "the recorded template is not a template's name";
      const size = /^([1-9]\d{0,6})([gm])$/.exec(memory);
      if (!/^[1-9]\d?$/.test(cpus) || !size) return "sizes that are not sizes";
      // A template sandbox is made from the stock image: what it becomes is the template.
      const shape = { cpus: Number(cpus), memoryMb: Number(size[1]) * (size[2] === "g" ? 1024 : 1), template: TEMPLATE_REST.test(tail) ? null : scope.template };
      if (args[0] === "create") return same(args, createArgs(shape, name!)) ? null : "a sandbox is made in one shape only: without a folder, without input, from the recorded template or none";
      const ws = scope.root === null ? null : join(scope.root, tail, "ws");
      return ws !== null && same(args, makeArgs(shape, name!, ws)) ? null : "a sandbox is made in one shape only: detached, without input, the recorded template or none, and its own empty folder";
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
  const loopbackEver = new Map<string, Set<number>>();
  const scope: SbxScope = { mark: setup.mark, root: setup.root ?? null, template: setup.template ?? null, loopback, loopbackEver };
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
      loopbackEver.set(name, (loopbackEver.get(name) ?? new Set<number>()).add(port));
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

/**
 * What `policy check network … --json` said: allowed, not allowed, or — for anything else — unread.
 *
 * REPORTED from a Mac, 2027-01-01 (sbx 0.57.0; not seen by this project): when the answer is "not allowed" the
 * tool prints its JSON with `"allowed": false` AND exits 1. (An earlier report said "exits 0 either way"; that
 * was a mistake of the script that read it, which recorded another program's status.) So the answer is the
 * boolean `allowed` of a JSON object, at exit 0 or at exit 1 — and nothing else is an answer: another status,
 * no JSON, no boolean, or exit 1 beside `"allowed": true`, which contradicts itself. With `--sandbox` the status
 * was not seen separately: exit 0 beside `"allowed": false` is still read as "not allowed".
 */
export function parseAllowed(result: CommandResult): boolean | null {
  if (result.exitCode !== 0 && result.exitCode !== 1) return null;
  let allowed: unknown;
  try {
    allowed = (JSON.parse(result.stdout) as { allowed?: unknown } | null)?.allowed;
  } catch {
    return null;
  }
  if (typeof allowed !== "boolean") return null;
  return result.exitCode === 1 && allowed ? null : allowed;
}

/**
 * One stream of a command, on one line, for this machine's terminal. Shortened in the middle, never at the
 * front: an answer in JSON says what matters first (reported 2027-01-01: the field `"allowed"` was cut away).
 */
export const clip = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 420 ? line || "(nothing)" : `${line.slice(0, 300)} … ${line.slice(-100)}`;
};
/**
 * A command as it was run and how it ended, in the words to send when the tool did not answer as this release
 * expects. For this machine's own terminal and log only — it holds the tool's text — and never for a command
 * that was given a secret (none of those it is used for is).
 */
export const toSend = (args: readonly string[], result: CommandResult | null): string =>
  `\`sbx ${args.join(" ")}\` ${result === null ? "could not be run" : `exited ${result.exitCode}; it printed: ${clip(result.stdout)}; and on standard error: ${clip(result.stderr)}`}`;
/** The sentence that asks for it. */
export const PLEASE_SEND = "This release does not know that answer. Please report it with exactly this";

/** One `policy allow` for one sandbox: one target, or several names of the list with a comma between them, as ONE argument. */
export const allowArgs = (name: string, targets: readonly string[]): string[] => ["policy", "allow", "network", "--sandbox", name, targets.join(",")];

/** What this process has learned of the form with several names: null, or what the tool did with it, in the words to send. */
export interface AllowMemory {
  refused: string | null;
}
export interface Allowed {
  /** Names the tool took. */
  done: number;
  /** Commands run for it, the questions asked afterwards included. */
  commands: number;
  /** The name that could not be allowed by a command of its own, and how that command ended. */
  failed: { target: string; result: CommandResult } | null;
  /** Set when THIS call found the tool not to take several names in one command: what it did, for this machine's log. */
  refusedNow: string | null;
  stopped: boolean;
}

/**
 * Allows names of the allow list to one sandbox, in as few commands as the tool takes (issue #324): at most
 * `ALLOW_CHUNK` names in one `policy allow`, as one argument with commas — the form its help documents. That form
 * was never reported tried, so nothing is taken on trust:
 *
 *  - a command with several names that exits non-zero is "refused";
 *  - one that exits 0 is asked about: `policy check` for the LAST name it carried, and only the tool's
 *    explicit "allowed" counts. A tool that kept the first name only, or kept the whole text as one name, would
 *    otherwise pass the outgoing test (which asks for `github.com`, the first name of the list) with most of the
 *    list missing. The question reads the same whether the tool keeps one rule with several resources or several
 *    rules: it asks what is allowed, not how it is stored.
 *
 * Either way the names of that command are then allowed one by one, as every release before this did, and so is
 * everything after them. If they are taken that way, the form is remembered as refused (`memory`) — for as long
 * as the caller keeps the memory: later launches do not try it again — and what the tool did is handed back once
 * (`refusedNow`) for this machine's log. If a name is not taken by a command of its own either, that is a failure
 * of the launch as it always was, and nothing is remembered: it says nothing about the form.
 *
 * A PATTERN of the list is never one of several: each goes first, in a command of its own.
 *
 * `fallback: false` (a full check's stand-in, which needs no list): the form is tried and judged, and no name is
 * made one by one; the patterns are, as for a job, so that a tool which refuses one is found by a check.
 */
export async function allowNames(sbx: Sbx, name: string, names: readonly string[], memory: AllowMemory, options: SbxOptions & { fallback?: boolean; stopped?: AbortSignal } = {}): Promise<Allowed> {
  const { fallback, stopped, ...ask } = options;
  const out: Allowed = { done: 0, commands: 0, failed: null, refusedNow: null, stopped: false };
  /** One command for each; false when it did not get through them all. */
  const single = async (targets: readonly string[]): Promise<boolean> => {
    for (const target of targets) {
      if (stopped?.aborted) {
        out.stopped = true;
        return false;
      }
      const result = await sbx.run(allowArgs(name, [target]), ask);
      out.commands += 1;
      if (result.exitCode !== 0) {
        out.failed = { target, result };
        return false;
      }
      out.done += 1;
    }
    return true;
  };
  // Patterns first, each by a command of its own, whatever is known of the form: whether the tool takes a pattern
  // as one of several was never reported, and one of the two (`*.blob.core.windows.net`) was never reported
  // tried at all — so a tool that refuses it fails here, at once, with its own words (`failed`).
  if (!(await single(names.filter((target) => target.includes("*"))))) return out;
  const plain = names.filter((target) => !target.includes("*"));
  for (let at = 0; at < plain.length; at += ALLOW_CHUNK) {
    if (memory.refused !== null) {
      await single(plain.slice(at));
      return out;
    }
    const chunk = plain.slice(at, at + ALLOW_CHUNK);
    // Asked about afterwards by its last name.
    const witness = chunk.at(-1)!;
    // Two names or fewer are as many commands either way, so they are made as they always were.
    if (chunk.length <= 2) {
      if (!(await single(chunk))) return out;
      continue;
    }
    if (stopped?.aborted) return { ...out, stopped: true };
    const args = allowArgs(name, chunk);
    const result = await sbx.run(args, ask);
    out.commands += 1;
    // As it is shown: the first and the last name, and how many — the names between are the list's own, in its order.
    const shown = [...args.slice(0, 5), `${chunk[0]},…,${chunk.at(-1)}`];
    const sent = `${toSend(shown, result)} (${chunk.length} names in that one argument, with a comma between them and no space)`;
    let why: string | null = null;
    if (result.exitCode !== 0) why = `the tool refused it: ${sent}`;
    else {
      const question = ["policy", "check", "network", "--sandbox", name, witness, "--json"];
      const asked = await sbx.run(question, ask).catch(() => null);
      out.commands += 1;
      const allowed = asked === null ? null : parseAllowed(asked);
      if (allowed !== true) why = `the tool took it — ${sent} — and then ${allowed === false ? "said that the last name of it is not allowed" : "did not say whether the last name of it is allowed"}: ${toSend(question, asked)}`;
    }
    if (why === null) {
      out.done += chunk.length;
      continue;
    }
    if (stopped?.aborted) return { ...out, stopped: true };
    if (fallback === false) return { ...out, refusedNow: (memory.refused = why) };
    if (!(await single(chunk))) return out;
    out.refusedNow = memory.refused = why;
  }
  return out;
}

/** The one form a rule is taken away in. REPORTED 2027-01-01 (sbx 0.57.0; not seen by this project): exit 0, the rule gone. */
export const ruleRemoval = (name: string, target: string): string[] => ["policy", "rm", "network", "--sandbox", name, "--resource", target, "--force"];

/**
 * Takes one rule of one sandbox away, and says whether it was SEEN to be gone. `--force` always: without it,
 * and without a terminal, the tool keeps the rule (reported, P-SBX-23). The target follows `--resource`: as a
 * bare word the tool refuses it (reported 2027-01-01). What the removal printed or exited with decides nothing;
 * the tool is asked afterwards whether the target is still allowed for that sandbox, and only its explicit
 * "not allowed" (`parseAllowed`) is a removal. Anything else: not gone — the caller removes the sandbox, or
 * holds — with the removal as it was run and how it ended, then what the tool was asked and what it said, for
 * this machine's terminal. (Neither command is given a secret: a sandbox's name and a host name or port.)
 */
export async function takeRuleAway(sbx: Sbx, name: string, target: string, options: SbxOptions = {}): Promise<{ gone: boolean; answered: boolean; seen: string }> {
  const removal = ruleRemoval(name, target);
  const removed = await sbx.run(removal, options).catch(() => null);
  const ask = ["policy", "check", "network", "--sandbox", name, target, "--json"];
  const asked = await sbx.run(ask, options).catch(() => null);
  const allowed = asked === null ? null : parseAllowed(asked);
  // A removal the tool refused is an answer of its own that this release does not know, whatever it says afterwards.
  return { gone: allowed === false, answered: allowed !== null && removed?.exitCode === 0, seen: `the removal: ${toSend(removal, removed)}. Asked afterwards${allowed === true ? ", the tool says it is still allowed" : ""}: ${toSend(ask, asked)}` };
}
export const removeRule = async (sbx: Sbx, name: string, target: string): Promise<boolean> => (await takeRuleAway(sbx, name, target)).gone;
