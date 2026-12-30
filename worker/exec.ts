/** Running local commands. Never logs arguments' environment. */
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";

/** The two things a started child says that are waited for here. */
interface Starting {
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "spawn", listener: () => void): unknown;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Added to the child's environment only: the way secrets reach a process. */
  env?: Record<string, string>;
  /**
   * The child's environment is `env` and NOTHING of this process's: for a program that is to be given the few
   * variables it needs and none of what the worker itself was started with.
   */
  envOnly?: boolean;
  /** Written to the child's standard input: how a secret reaches a program that would otherwise need it on its command line. */
  stdin?: string;
  /** Aborting it kills the child: for a caller that will not wait for ever. */
  signal?: AbortSignal;
  /**
   * Taken OUT of the child's environment: for a program that must not be lent what this process was given (an
   * SSH agent's socket, a token). A name, or a prefix ending in `*`. Applied after `env`, so nothing here can
   * be put back by it.
   */
  unset?: readonly string[];
  /** The child's working directory. This process's own where nothing is said. */
  cwd?: string;
  /**
   * Started in a SESSION OF ITS OWN and not waited for: for a program that must outlive this process and whatever
   * started it (a virtual machine's host process, which a restart of the worker's service would otherwise take
   * with it — 005 research R9). `run` resolves as soon as it has been started: exit code 0 and the child's
   * process id as its output, or 127 with why it could not be. Its own output goes to `log`, a file that is
   * appended to; it is given no standard input, so `stdin` is not allowed with it. `how` is the one switch
   * between the ways a new session is made: `runtime`, this runtime's own detached start; `perl`, the system's
   * perl calling `setsid` and then becoming the program.
   */
  detached?: { log: string; how?: OwnSession };
}

export type OwnSession = "runtime" | "perl";
export const OWN_SESSIONS: readonly OwnSession[] = ["runtime", "perl"];

/** In front of a program's argument list, makes it the leader of a new session and then the program itself. Nothing of the caller's is in it. */
export const SETSID_BY_PERL: readonly string[] = ["/usr/bin/perl", "-MPOSIX", "-e", "setsid(); exec { $ARGV[0] } @ARGV or exit 127"];

/** What is really executed for a detached start, by the way chosen. */
export const detachedArgv = (argv: readonly string[], how: OwnSession = "runtime"): string[] => (how === "perl" ? [...SETSID_BY_PERL, ...argv] : [...argv]);

/** The runtime's detached start: a new session (`setsid`) for the child, which is then left to itself. */
function startDetached(argv: string[], options: RunOptions): Promise<CommandResult> {
  const { log, how = "runtime" } = options.detached!;
  return new Promise((resolve) => {
    const refused = (error: unknown) => resolve({ exitCode: 127, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
    let fd: number;
    try {
      fd = openSync(log, "a", 0o600);
    } catch (error) {
      return refused(error);
    }
    const [program, ...args] = detachedArgv(argv, how);
    try {
      // With `perl` the child makes its own session; with `runtime` the runtime does, before the program starts.
      const child = spawn(program!, args, { detached: how === "runtime", stdio: ["ignore", fd, fd], env: childEnv(process.env, options), ...(options.cwd ? { cwd: options.cwd } : {}) });
      const starting = child as unknown as Starting;
      starting.on("error", (error) => {
        closeSync(fd);
        refused(error);
      });
      starting.on("spawn", () => {
        closeSync(fd);
        // Not waited for, and not kept alive for: this process may end while it runs.
        child.unref();
        resolve({ exitCode: 0, stdout: `${child.pid ?? ""}\n`, stderr: "" });
      });
    } catch (error) {
      closeSync(fd);
      refused(error);
    }
  });
}

/** The environment a child is given: this process's, with `env` added and then everything `unset` names removed. */
export function childEnv(base: Record<string, string | undefined>, options: Pick<RunOptions, "env" | "unset" | "envOnly"> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.envOnly ? { ...options.env } : { ...base, ...options.env })) if (value !== undefined) env[key] = value;
  for (const pattern of options.unset ?? []) {
    if (!pattern.endsWith("*")) delete env[pattern];
    else for (const key of Object.keys(env)) if (key.startsWith(pattern.slice(0, -1))) delete env[key];
  }
  return env;
}

export interface CommandRunner {
  run(argv: string[], options?: RunOptions): Promise<CommandResult>;
}

/** The job's output is unbounded; only the end is ever needed. */
const MAX_OUTPUT = 64 * 1024;

async function tail(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > MAX_OUTPUT) text = text.slice(-MAX_OUTPUT);
  }
  return text;
}

export const bunCommandRunner: CommandRunner = {
  async run(argv, options = {}) {
    if (options.detached) return startDetached(argv, options);
    try {
      const child = Bun.spawn(argv, {
        env: options.unset || options.envOnly ? childEnv(process.env, options) : { ...process.env, ...options.env },
        ...(options.cwd ? { cwd: options.cwd } : {}),
        stdin: options.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
        stdout: "pipe",
        stderr: "pipe",
        ...(options.signal ? { signal: options.signal } : {}),
      });
      const [stdout, stderr, exitCode] = await Promise.all([tail(child.stdout), tail(child.stderr), child.exited]);
      return { exitCode, stdout, stderr };
    } catch (error) {
      // Typically: the program is not on PATH.
      return { exitCode: 127, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
    }
  },
};
