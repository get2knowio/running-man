/** `running-man-worker`: the Mac side of Running Man (contracts/worker-cli.md). */
import { resolve } from "path";
import { parseArgs } from "util";
import { homedir } from "os";
import { DEFAULT_RUNNER_IMAGE, isValidImageRef } from "../shared/labels";
import { decodePairingToken, isLoopbackUrl } from "../shared/protocol";
import { VERSION } from "../shared/version";
import { CHECK_TITLES, evaluate } from "../shared/verification";
import { createWorkerClient, WorkerApiError, type FetchLike } from "./client";
import { bunCommandRunner, type CommandRunner } from "./exec";
import { createDocker, parseContainerList } from "./docker";
import { collectFacts, describeHost } from "./facts";
import { limitPath, readLimit, writeLimit } from "./limits";
import { runLoop } from "./loop";
import { acquireRunLock, deleteState, loadLastContact, loadState, saveLastContact, saveState, statePath } from "./state";

export interface Io {
  runner: CommandRunner;
  env: Record<string, string | undefined>;
  processArch: string;
  home: string;
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: FetchLike;
  /** Aborted to stop `run` (Ctrl-C). */
  signal: AbortSignal;
  delayMs?: number;
}

export const EXIT = { ok: 0, error: 1, refused: 2, checkFailed: 3 } as const;

const USAGE = `Usage:
  running-man-worker pair '<token>' [--ca-cert <file>] [--allow-insecure-loopback]
  running-man-worker check [--image <ref>] [--json]
  running-man-worker run
  running-man-worker status
  running-man-worker limit [<1-8>]
  running-man-worker unpair
  running-man-worker --version`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function pair(io: Io, token: string, caCert: string | undefined, allowInsecureLoopback: boolean): Promise<number> {
  if (await loadState(io.home)) {
    io.err("This Mac is already paired. Run `running-man-worker unpair` first.");
    return EXIT.refused;
  }

  let client;
  let payload;
  const caCertPath = caCert ? resolve(caCert) : undefined;
  try {
    payload = decodePairingToken(token);
    const ca = caCertPath ? await Bun.file(caCertPath).text() : undefined;
    client = createWorkerClient({ url: payload.url, ca, allowInsecureLoopback, fetch: io.fetch });
  } catch (error) {
    io.err(message(error));
    return EXIT.refused;
  }

  try {
    const host = await describeHost(io.runner);
    const paired = await client.pair({ code: payload.code, host });
    await saveState(io.home, { url: payload.url, hostId: paired.hostId, token: paired.token, caCertPath });
    io.out(`Paired "${host.displayName}" (${host.chip}) with ${payload.url}.`);
    io.out("Next: `running-man-worker check`, then `running-man-worker run`.");
    return EXIT.ok;
  } catch (error) {
    io.err(`Pairing failed: ${message(error)}`);
    return error instanceof WorkerApiError && error.status < 500 ? EXIT.refused : EXIT.error;
  }
}

async function check(io: Io, imageRef: string, asJson: boolean): Promise<number> {
  if (!isValidImageRef(imageRef)) {
    io.err("That is not a valid image reference.");
    return EXIT.refused;
  }
  const facts = await collectFacts(io.runner, { imageRef, env: io.env, processArch: io.processArch });
  const verdict = evaluate(facts);
  if (asJson) {
    io.out(JSON.stringify(facts, null, 2));
  } else {
    const marks = { pass: "PASS", fail: "FAIL", skipped: "SKIP" } as const;
    for (const result of verdict.checks) {
      io.out(`${marks[result.status]}  ${CHECK_TITLES[result.check]}: ${result.observed}${result.code ? ` [${result.code}]` : ""}`);
    }
    io.out(verdict.pass ? "Ready: this Mac can run a native linux/arm64 runner." : `Refused: ${verdict.reasons[0]!.message}`);
  }
  return verdict.pass ? EXIT.ok : EXIT.checkFailed;
}

async function run(io: Io): Promise<number> {
  const state = await loadState(io.home);
  if (!state) {
    io.err("This Mac is not paired. Start pairing in the dashboard.");
    return EXIT.refused;
  }
  let lock;
  try {
    lock = await acquireRunLock(io.home);
    if (!lock) {
      io.err("`running-man-worker run` is already running on this Mac.");
      return EXIT.refused;
    }
    const ca = state.caCertPath ? await Bun.file(state.caCertPath).text() : undefined;
    // A loopback http:// URL can only have been stored with the pairing flag.
    const client = createWorkerClient({
      url: state.url,
      token: state.token,
      ca,
      allowInsecureLoopback: isLoopbackUrl(state.url),
      fetch: io.fetch,
    });
    await runLoop({
      client,
      runner: io.runner,
      env: io.env,
      processArch: io.processArch,
      log: io.out,
      signal: io.signal,
      delayMs: io.delayMs,
      limit: () => readLimit(io.home),
      // Only `status` reads this; failing to write it must not end the run.
      onContact: (ok, text) => saveLastContact(io.home, { at: Date.now(), ok, message: text }).catch(() => {}),
    });
    io.out("Stopped.");
    return EXIT.ok;
  } catch (error) {
    io.err(message(error));
    return EXIT.error;
  } finally {
    lock?.release();
  }
}

async function limit(io: Io, value: string | undefined): Promise<number> {
  if (value !== undefined) {
    if (!/^[1-8]$/.test(value)) {
      io.err("The limit is a whole number from 1 to 8. Nothing was changed.");
      return EXIT.refused;
    }
    await writeLimit(io.home, Number(value));
    io.out(`This Mac now allows at most ${value} runner(s) at once.`);
    return EXIT.ok;
  }
  const current = await readLimit(io.home);
  if (current.warning) io.err(current.warning);
  io.out(`This Mac allows at most ${current.maxRunners} runner(s) at once.`);
  io.out(`Stored in: ${limitPath(io.home)}`);
  return EXIT.ok;
}

async function localState(io: Io): Promise<void> {
  io.out(`Local maximum: ${(await readLimit(io.home)).maxRunners}`);
  const listed = await createDocker(io.runner).list();
  io.out(`Runner containers: ${listed.exitCode === 0 ? parseContainerList(listed.stdout).length : "unknown (the engine did not answer)"}`);
}

async function status(io: Io): Promise<number> {
  const state = await loadState(io.home);
  if (!state) {
    io.out("Not paired.");
    await localState(io);
    return EXIT.ok;
  }
  io.out(`Paired as ${state.hostId}`);
  io.out(`Server: ${state.url}`);
  io.out(`State file: ${statePath(io.home)}`);
  const contact = await loadLastContact(io.home);
  io.out(
    contact
      ? `Last contact: ${new Date(contact.at).toISOString()} (${contact.ok ? "ok" : "failed"}: ${contact.message})`
      : "Last contact: never (`run` has not connected yet)"
  );
  await localState(io);
  return EXIT.ok;
}

export async function main(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "ca-cert": { type: "string" },
        "allow-insecure-loopback": { type: "boolean" },
        image: { type: "string" },
        json: { type: "boolean" },
        version: { type: "boolean" },
        help: { type: "boolean" },
      },
    });
  } catch (error) {
    io.err(`${message(error)}\n${USAGE}`);
    return EXIT.refused;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.out(VERSION);
    return EXIT.ok;
  }
  const [command, argument] = positionals;
  if (values.help) {
    io.out(USAGE);
    return EXIT.ok;
  }
  switch (command) {
    case "pair":
      if (!argument) break;
      return pair(io, argument, values["ca-cert"], values["allow-insecure-loopback"] ?? false);
    case "check":
      return check(io, values.image ?? DEFAULT_RUNNER_IMAGE, values.json ?? false);
    case "run":
      return run(io);
    case "status":
      return status(io);
    case "limit":
      if (positionals.length > 2) break;
      return limit(io, argument);
    case "unpair":
      await deleteState(io.home);
      io.out("Local pairing removed. Also remove the Mac in the dashboard to revoke it on the server.");
      return EXIT.ok;
  }
  io.err(USAGE);
  return EXIT.refused;
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => stop.abort());
  const code = await main(Bun.argv.slice(2), {
    runner: bunCommandRunner,
    env: process.env,
    processArch: process.arch,
    home: homedir(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    signal: stop.signal,
  });
  process.exit(code);
}
