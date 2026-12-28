/**
 * The worker as a per-user LaunchAgent (FR-042 to FR-044): no administrator
 * rights, starts at login, restarted after a crash. It holds no secret and
 * changes nothing about sleep or power. The `launchctl` behaviour assumed here
 * is unverified on a real Mac (research R11).
 */
import { existsSync } from "fs";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "fs/promises";
import { delimiter, join } from "path";
import { scrubText } from "../shared/scrub";
import type { CommandRunner } from "./exec";
import { directory, readJson, writePrivate } from "./state";

export const SERVICE_LABEL = "io.get2know.running-man.worker";
/** Set in the plist, so that `run` knows who started it. */
export const SERVICE_ENV = "RUNNING_MAN_SERVICE";
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

export const plistPath = (home: string) => join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
export const logDirectory = (home: string) => join(home, "Library", "Logs", "running-man");
export const logPath = (home: string) => join(logDirectory(home), "worker.log");
/** Only what the worker could not write itself: a crash. */
const crashPath = (home: string) => join(logDirectory(home), "crash.log");
const stoppedPath = (home: string) => join(directory(home), "service.json");

export interface Stopped {
  stoppedBecause: string;
  at: number;
}

export const loadStopped = (home: string) => readJson<Stopped>(stoppedPath(home));
export const saveStopped = (home: string, stopped: Stopped) => writePrivate(home, stoppedPath(home), stopped);
export const clearStopped = (home: string) => rm(stoppedPath(home), { force: true });

/** Where a program is on this PATH, so the service can be given the same one. */
export function findOnPath(program: string, path: string | undefined): string | null {
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir.startsWith("/") && existsSync(join(dir, program))) return dir;
  }
  return null;
}

/** How long launchd lets the worker remove its runners and report before it kills it. */
const EXIT_TIMEOUT_S = 60;
const STATE_EVERY_MS = 500;

const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * AbandonProcessGroup: when the worker dies, launchd would otherwise send SIGTERM to
 * the `docker run` it left behind, which passes it on to the runner and so cancels the
 * job. The restarted worker is to find that container still running, and adopt it.
 */
export function plist(options: { program: string; home: string; dockerDirectory: string; launcher?: boolean }): string {
  // In the managed layout the service starts a launcher: the guard by the known-good program, then the current worker (009).
  const argv = options.launcher ? ["/bin/sh", options.program] : [options.program, "run"];
  const path = [...new Set([options.dockerDirectory, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":");
  const string = (value: string) => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(SERVICE_LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${string(argv[0]!)}
    ${string(argv[1]!)}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>${EXIT_TIMEOUT_S}</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key>${string("Background")}
  <key>StandardOutPath</key>${string("/dev/null")}
  <key>StandardErrorPath</key>${string(crashPath(options.home))}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>${string(path)}
    <key>${SERVICE_ENV}</key>${string("1")}
  </dict>
</dict>
</plist>
`;
}

/** The service's log: scrubbed again, and never more than twice the limit on disk. */
export function createLogSink(home: string, maxBytes = MAX_LOG_BYTES) {
  let writing: Promise<void> = Promise.resolve();
  const write = async (line: string) => {
    const path = logPath(home);
    await mkdir(logDirectory(home), { recursive: true, mode: 0o700 });
    const size = await stat(path).then(
      (s) => s.size,
      () => 0
    );
    if (size >= maxBytes) await rename(path, `${path}.1`);
    await appendFile(path, `${new Date().toISOString()} ${scrubText(line)}\n`, { mode: 0o600 });
  };
  return {
    line(text: string) {
      writing = writing.then(() => write(text)).catch(() => {});
    },
    flush: () => writing,
  };
}

export interface ServiceDeps {
  runner: CommandRunner;
  home: string;
  /** How long to wait for the worker to end; tests make this short. */
  stopTimeoutMs?: number;
  sleep?: (ms: number) => Promise<unknown>;
}

type ServiceState = "running" | "loaded" | "not loaded";

export function createService({ runner, home, stopTimeoutMs = (EXIT_TIMEOUT_S + 10) * 1000, sleep = Bun.sleep }: ServiceDeps) {
  const launchctl = (...args: string[]) => runner.run(["/bin/launchctl", ...args]);
  async function domain(): Promise<string> {
    const result = await runner.run(["/usr/bin/id", "-u"]);
    const uid = result.stdout.trim();
    if (result.exitCode !== 0 || !/^\d+$/.test(uid)) throw new Error("Could not find out this user's id (id -u).");
    return `gui/${uid}`;
  }
  const target = async () => `${await domain()}/${SERVICE_LABEL}`;
  const installed = () => existsSync(plistPath(home));
  const check = (result: { exitCode: number; stderr: string }, what: string) => {
    if (result.exitCode !== 0) throw new Error(`${what} failed: ${result.stderr.trim() || `exit code ${result.exitCode}`}`);
  };

  async function state(): Promise<ServiceState> {
    const printed = await launchctl("print", await target());
    if (printed.exitCode !== 0) return "not loaded";
    return /state = running/.test(printed.stdout) ? "running" : "loaded";
  }

  /** `launchctl` answers before the worker has ended: it removes its runners and reports first. */
  async function ended(done: (state: ServiceState) => boolean): Promise<void> {
    for (let waited = 0; !done(await state()); waited += STATE_EVERY_MS) {
      if (waited >= stopTimeoutMs) throw new Error("The worker is still stopping. Try again in a minute.");
      await sleep(STATE_EVERY_MS);
    }
  }

  /** There may be none. */
  async function unload(): Promise<void> {
    await launchctl("bootout", await target());
    await ended((current) => current === "not loaded");
  }

  return {
    installed,

    async install(options: { program: string; dockerDirectory: string; launcher?: boolean }): Promise<void> {
      await mkdir(join(home, "Library", "LaunchAgents"), { recursive: true });
      await mkdir(logDirectory(home), { recursive: true, mode: 0o700 });
      await clearStopped(home);
      // An earlier installation goes first: launchd refuses a second one of the same name.
      await unload();
      await writeFile(plistPath(home), plist({ ...options, home }), { mode: 0o644 });
      check(await launchctl("bootstrap", await domain(), plistPath(home)), "launchctl bootstrap");
    },

    /** Unloading sends the worker SIGTERM, on which it removes its runners and reports. */
    async uninstall(): Promise<void> {
      await unload();
      await rm(plistPath(home), { force: true });
      await rm(logDirectory(home), { recursive: true, force: true });
      await clearStopped(home);
    },

    async start(): Promise<void> {
      await clearStopped(home);
      const kicked = await launchctl("kickstart", await target());
      if (kicked.exitCode !== 0) check(await launchctl("bootstrap", await domain(), plistPath(home)), "launchctl bootstrap");
    },

    async stop(): Promise<void> {
      check(await launchctl("kill", "SIGTERM", await target()), "launchctl kill");
      // Until it has ended, a `service start` would find it running and do nothing.
      await ended((current) => current !== "running");
    },

    state,

    async logs(lines: number): Promise<string[]> {
      const text = await readFile(logPath(home), "utf8").catch(() => "");
      return text.split("\n").filter(Boolean).slice(-lines);
    },
  };
}
