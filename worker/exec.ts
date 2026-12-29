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
        env: { ...process.env, ...options.env },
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
