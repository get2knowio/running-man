/** Running local commands. Never logs arguments' environment. */

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Added to the child's environment only: the way secrets reach a process. */
  env?: Record<string, string>;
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
}

/** The environment a child is given: this process's, with `env` added and then everything `unset` names removed. */
export function childEnv(base: Record<string, string | undefined>, options: Pick<RunOptions, "env" | "unset"> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...base, ...options.env })) if (value !== undefined) env[key] = value;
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
    try {
      const child = Bun.spawn(argv, {
        env: options.unset ? childEnv(process.env, options) : { ...process.env, ...options.env },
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
