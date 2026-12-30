/**
 * The one way this worker runs `sbx` (specs/013-engine-runners/contracts/sbx-method.md): by the absolute path
 * the machine's owner recorded, with a child environment from which the owner's SSH agent, GitHub tokens and
 * every `DOCKER_*` / `SBX_*` variable have been removed, with a time limit, and only in the shapes listed here.
 *
 * The list is the point. The worker never changes a setting of the installation, the preset, a rule that is not
 * scoped to a sandbox, or a stored credential; never removes or resets more than one sandbox it names; never
 * signs in or out. A command that is not one of these shapes is refused before any process is started, so a
 * mistake elsewhere in the worker cannot become one of those acts.
 */
import type { CommandResult, CommandRunner } from "../exec";

/** Taken out of every `sbx` child's environment. */
export const SBX_UNSET: readonly string[] = ["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN", "DOCKER_*", "SBX_*"];

/** Every command but the job's own session ends by itself. */
export const SBX_TIMEOUT_MS = 60_000;

export class SbxRefused extends Error {}

export interface SbxOptions {
  /** Written to the child's standard input: how a one-job configuration reaches a sandbox. Never an argument. */
  stdin?: string;
  /** Null: no limit — only for the session a job runs in, which lasts as long as the job. */
  timeoutMs?: number | null;
  cwd?: string;
  signal?: AbortSignal;
}

export interface Sbx {
  readonly path: string;
  run(args: string[], options?: SbxOptions): Promise<CommandResult>;
}

/** A sandbox this worker may name in a command: `rm-<8 hex>-…`, of plain characters only. */
export const OUR_NAME = /^rm-[0-9a-f]{8}-[A-Za-z0-9_.-]{1,90}$/;
const PROBE_NAME = /^rm-[0-9a-f]{8}-probe-\d{1,16}-[ab]$/;
/** A name for the allow list: a host name, or one leading `*.` or one `*` inside the first label. Nothing else. */
export const ALLOW_NAME = /^(\*\.)?[a-z0-9]([a-z0-9*-]{0,61}[a-z0-9*])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** Whether a name may go on a sandbox's allow list: a host name with a real top-level label — never an address, `localhost`, or `*`. */
export const isAllowName = (name: string): boolean =>
  name.length <= 253 && ALLOW_NAME.test(name) && /^[a-z][a-z0-9-]*$/.test(name.split(".").at(-1)!) && !name.endsWith(".localhost") && !name.endsWith(".local") && !name.endsWith(".internal");
const LOOPBACK_PORT = /^localhost:\d{1,5}$/;

const FORBIDDEN_FLAGS = new Set(["-e", "--env", "--env-file", "--mount", "--volume", "-v", "--publish", "-p", "--kit", "--clone", "--cloud", "--all", "--privileged", "--global-set"]);

/** Why this command is not one the worker may run, or null. Pure: tested by itself. */
export function sbxRefusal(args: readonly string[]): string | null {
  const [verb, ...rest] = args;
  const is = (...shape: string[]) => shape.length === args.length && shape.every((part, i) => part === "*" || part === args[i]);
  if (args.some((arg) => FORBIDDEN_FLAGS.has(arg) || arg.startsWith("--env=") || arg.startsWith("--mount=") || arg.startsWith("--volume=") || arg.startsWith("--publish="))) {
    return "a flag that would lend the sandbox something of the host's";
  }
  switch (verb) {
    case "version":
      return is("version") ? null : "version takes nothing";
    case "daemon":
      return is("daemon", "status") || is("daemon", "start") ? null : "only `daemon status` and one `daemon start`";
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
      if (is("policy", "log", "*", "--type", "network", "--json")) return OUR_NAME.test(args[2]!) ? null : "the log of a sandbox that is not ours";
      if (is("policy", "allow", "network", "--sandbox", "*", "*")) {
        const [name, target] = [args[4]!, args[5]!];
        if (!OUR_NAME.test(name)) return "a rule for a sandbox that is not ours";
        // The host's loopback is allowed to a probe sandbox only, for one port: the control of the test by data.
        if (LOOPBACK_PORT.test(target)) return PROBE_NAME.test(name) ? null : "the host's loopback is allowed to a test sandbox only";
        return isAllowName(target) ? null : "not a name for the allow list";
      }
      return "only rules scoped to one sandbox of ours; never the preset, a reset, or a rule for all";
    }
    case "rm":
      return is("rm", "--force", "*") && OUR_NAME.test(args[2]!) ? null : "only `rm --force <one sandbox of ours>`";
    case "run": {
      const name = args[args.indexOf("--name") + 1];
      if (!args.includes("-d") || !args.includes("--no-input") || !args.includes("--name") || !name || !OUR_NAME.test(name)) return "a sandbox is made detached, without input, under a name of ours";
      return null;
    }
    case "exec": {
      const flags = rest.filter((arg, i) => arg.startsWith("-") && i < 2);
      const name = rest[flags.length];
      if (flags.some((flag) => flag !== "-i" && flag !== "--no-progress")) return "only `-i` and `--no-progress`";
      return name && OUR_NAME.test(name) ? null : "a command in a sandbox that is not ours";
    }
    default:
      return `\`${String(verb).slice(0, 20)}\` is not a command the worker runs`;
  }
}

export function createSbx(runner: CommandRunner, path: string, ending?: AbortSignal): Sbx {
  return {
    path,
    async run(args, options = {}) {
      const refusal = sbxRefusal(args);
      if (refusal) throw new SbxRefused(`The worker does not run \`sbx ${args.slice(0, 3).join(" ")}\`: ${refusal}.`);
      const limit = options.timeoutMs === null ? [] : [AbortSignal.timeout(options.timeoutMs ?? SBX_TIMEOUT_MS)];
      const signals = [...limit, ...(options.signal ? [options.signal] : []), ...(ending && options.timeoutMs !== null ? [ending] : [])];
      return runner.run([path, ...args], {
        unset: SBX_UNSET,
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(signals.length ? { signal: signals.length === 1 ? signals[0]! : AbortSignal.any(signals) } : {}),
      });
    },
  };
}

/** The end of what a command said, on one line, for a reason shown to the operator. Never the command's input. */
export const said = (result: CommandResult): string =>
  (result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode}`).replace(/\s+/g, " ").slice(-240);
