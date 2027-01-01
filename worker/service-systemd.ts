/**
 * The worker as a `systemd` system service on Linux (FR-036; research R6, R15): runs as the service
 * account, starts at boot without a login, is restarted after a crash and not after a deliberate
 * stop. Every `systemctl` goes through the injected command runner. Nothing here has been run under
 * a real `systemd`: the unit's text was checked with `systemd-analyze verify`, and its behaviour is
 * a row of the acceptance report (A-21, A-24, A-34). The bound on starts and what `systemctl show`
 * says past it are read as `systemd` documents them, and are for a live check as well.
 */
import { existsSync } from "fs";
import { mkdir, readFile, rm, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { LIFECYCLE } from "../shared/lifecycle";
import type { CommandRunner } from "./exec";

export const UNIT = LIFECYCLE.unitName;
/** What `RUNNING_MAN_SERVICE` is under this service: `run` then writes to standard output, which is the journal. */
export const SYSTEMD_SERVICE = "systemd";
/** Longer than the 60 seconds the worker has always been given to remove its runners on a deliberate stop. */
const STOP_TIMEOUT_S = 70;
/**
 * The bound on starts (issue 047): more than this many within the interval, and `systemd` starts the service no
 * more until someone asks. An update needs three at most (the guard puts the version before back at the third);
 * a program that cannot start at all, retried every five seconds, reaches the bound in about two minutes.
 */
export const START_LIMIT = { burst: 20, intervalS: 600 } as const;
/** What `systemd` gives a service that names none, written out: what the worker finds no longer depends on a default. */
export const UNIT_PATH = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"] as const;
/** A directory as it may stand in a unit's `PATH`: absolute, and nothing that means anything to `systemd` or a shell. */
const isPathDirectory = (value: unknown): value is string => typeof value === "string" && /^\/[A-Za-z0-9._/-]{0,200}$/.test(value) && !value.split("/").includes("..");

/** The `PATH` of the service: the fixed list, and the directory of the engine's client where it is in none of them. */
export const unitPath = (dockerDirectory?: string | null): string =>
  [...new Set([...UNIT_PATH, ...(isPathDirectory(dockerDirectory) ? [dockerDirectory.replace(/\/+$/, "") || "/"] : [])])].join(":");

export interface SystemPaths {
  programRoot: string;
  unitPath: string;
  binLink: string;
  /** Where `systemd` says it is running: its presence is the measurement. */
  systemdMarker: string;
}

/** The places on a Linux host. `root` is empty on a real machine; a test puts everything under a directory of its own. */
export const systemPaths = (root = ""): SystemPaths => ({
  programRoot: join(root, LIFECYCLE.linux.programRoot),
  unitPath: join(root, LIFECYCLE.linux.unitPath),
  binLink: join(root, LIFECYCLE.linux.binLink),
  systemdMarker: join(root, "/run/systemd/system"),
});

/** What a service account's name may be: what `useradd` takes, and nothing that means anything in a path or in a unit. */
export const isAccountName = (value: unknown): value is string => typeof value === "string" && /^[a-z_][a-z0-9_-]{0,30}$/.test(value);

export const accountHomeOf = (account: string, root = ""): string => join(root, account === LIFECYCLE.account ? LIFECYCLE.linux.accountHome : `/var/lib/${account}`);

/**
 * The unit (research R6).
 *
 * `KillMode=process`: when the worker dies, only it is signalled. The `docker run` clients it left
 * behind are not sent the SIGTERM they would pass on to their containers, so a job goes on and the
 * restarted worker adopts it — what `AbandonProcessGroup` does on a Mac. On a deliberate stop the
 * worker removes its runners itself, within `TimeoutStopSec`.
 * `Restart=on-failure`: a worker that stops because its credential was refused exits successfully
 * and stays stopped; one that exits with an error — a crash, or the restart an update asks for — is started again.
 * `ExecStartPre`: the known-good program looks at an unconfirmed update before every start.
 * `StartLimitIntervalSec`, `StartLimitBurst`: a program that cannot start — the known-good one included — is
 * not started every five seconds for ever. Past the bound the unit is failed with `start-limit-hit`, and
 * `status` says so (issue 047).
 * `Environment=PATH`: named, so that what the worker finds is not the service manager's default (issue 047).
 */
export function unitText(options: { account: string; home: string; dockerDirectory?: string | null }): string {
  const root = LIFECYCLE.linux.programRoot;
  return `[Unit]
Description=Running Man worker
Documentation=https://github.com/get2knowio/running-man/blob/main/docs/linux-worker.md
After=network-online.target docker.service
Wants=network-online.target docker.service
StartLimitIntervalSec=${START_LIMIT.intervalS}
StartLimitBurst=${START_LIMIT.burst}

[Service]
User=${options.account}
Group=${options.account}
SupplementaryGroups=${LIFECYCLE.engineGroup}
Environment=RUNNING_MAN_SERVICE=${SYSTEMD_SERVICE}
Environment=HOME=${options.home}
Environment=PATH=${unitPath(options.dockerDirectory)}
WorkingDirectory=${options.home}
ExecStartPre=${root}/known-good/${LIFECYCLE.program} update guard
ExecStart=${root}/current/${LIFECYCLE.program} run
Restart=on-failure
RestartSec=5
KillMode=process
TimeoutStopSec=${STOP_TIMEOUT_S}
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=${root} ${options.home}

[Install]
WantedBy=multi-user.target
`;
}

export type SystemdState = "running" | "stopped" | "not installed";

/** What `systemd` says of a service that is not simply running or stopped. */
export interface SystemdTrouble {
  /** `gave_up`: past the bound, started no more. `restarting`: it failed, and waits to be started again. `failed`: it ended with an error and is not started again. */
  kind: "gave_up" | "restarting" | "failed";
  /** `Result` as `systemd` names it: `start-limit-hit`, `exit-code`, `signal`, `timeout`… */
  result: string;
  /** How often it was started again since it last ran well; null where that was not said. */
  restarts: number | null;
  /** The exit status of the worker's last run; null where it never ran or that was not said. */
  exitStatus: number | null;
}

const SHOWN = ["ActiveState", "SubState", "Result", "NRestarts", "ExecMainStatus"] as const;

/** Reads `systemctl show`'s `Key=Value` lines. Null where the service is running, stopped on purpose, or nothing can be read. */
export function parseTrouble(stdout: string): SystemdTrouble | null {
  const said = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && (SHOWN as readonly string[]).includes(line.slice(0, at))) said.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  const active = said.get("ActiveState");
  const result = said.get("Result") ?? "";
  if (!/^[a-z-]{1,40}$/.test(result)) return null;
  const count = (key: string) => (/^\d{1,9}$/.test(said.get(key) ?? "") ? Number(said.get(key)) : null);
  const kind = active === "failed" ? (result === "start-limit-hit" ? "gave_up" : "failed") : active === "activating" && said.get("SubState") === "auto-restart" ? "restarting" : null;
  if (kind === null) return null;
  // A status of 0 beside a failure is a run that never was (the guard before it failed), not a run that ended well.
  const status = count("ExecMainStatus");
  return { kind, result, restarts: count("NRestarts"), exitStatus: status === 0 ? null : status };
}

/** The sentences `status` and `service status` say of it, with what to run. */
export function troubleLines(trouble: SystemdTrouble): string[] {
  const exit = trouble.exitStatus === null ? "" : ` The worker's last run ended with status ${trouble.exitStatus}.`;
  const why = "Why: `sudo running-man-worker service logs` shows what each start said.";
  const bound = `${START_LIMIT.burst} times within ${START_LIMIT.intervalS / 60} minutes`;
  if (trouble.kind === "gave_up") {
    return [`The service gave up: it was started ${bound} without staying up, and systemd starts it no more (start-limit-hit).${exit}`, `${why} When that is put right: \`sudo running-man-worker service start\`.`];
  }
  if (trouble.kind === "restarting") {
    const times = trouble.restarts === null ? "" : ` (started again ${trouble.restarts} time${trouble.restarts === 1 ? "" : "s"} so far)`;
    return [`The service keeps failing (${trouble.result})${times}: systemd starts it again every 5 seconds, and gives up once it was started ${bound}.${exit}`, why];
  }
  return [`The service ended with an error (${trouble.result}) and is not started again.${exit}`, `${why} To start it: \`sudo running-man-worker service start\`.`];
}

export interface SystemdDeps {
  runner: CommandRunner;
  paths: SystemPaths;
}

export function createSystemdService({ runner, paths }: SystemdDeps) {
  const systemctl = (...args: string[]) => runner.run(["systemctl", ...args]);
  const check = (result: { exitCode: number; stderr: string; stdout: string }, what: string) => {
    if (result.exitCode !== 0) throw new Error(`${what} failed: ${(result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`).split("\n").at(-1)}`);
  };
  const installed = () => existsSync(paths.unitPath);
  const active = async () => (await systemctl("is-active", "--quiet", UNIT)).exitCode === 0;
  const enabled = async () => (await systemctl("is-enabled", "--quiet", UNIT)).exitCode === 0;
  /**
   * A unit past its bound refuses a start by hand as well ("Start request repeated too quickly") until its
   * failed state is cleared. Only where it is failed: nothing is run on a unit that is merely stopped.
   */
  const forget = async () => {
    if ((await systemctl("is-failed", "--quiet", UNIT)).exitCode === 0) await systemctl("reset-failed", UNIT);
  };

  return {
    /** Whether a `systemd` runs this machine: measured, not read from a distribution's name. */
    present: () => existsSync(paths.systemdMarker),
    installed,
    active,
    enabled,
    current: () => readFile(paths.unitPath, "utf8").catch(() => null),

    /** Writes the unit where it differs, and has it enabled and running. Says what it changed. */
    async install(options: { account: string; home: string; dockerDirectory?: string | null }): Promise<string[]> {
      const changed: string[] = [];
      const text = unitText(options);
      if ((await readFile(paths.unitPath, "utf8").catch(() => null)) !== text) {
        await mkdir(dirname(paths.unitPath), { recursive: true });
        await writeFile(paths.unitPath, text, { mode: 0o644 });
        check(await systemctl("daemon-reload"), "systemctl daemon-reload");
        changed.push(`file:${paths.unitPath}`);
        // A worker already running under the earlier unit goes on under it until it is restarted.
        if (await active()) check(await systemctl("restart", UNIT), "systemctl restart");
      }
      if (!(await enabled())) {
        check(await systemctl("enable", UNIT), "systemctl enable");
        changed.push(`service:${UNIT} enabled`);
      }
      if (!(await active())) {
        await forget();
        check(await systemctl("start", UNIT), "systemctl start");
        changed.push(`service:${UNIT} started`);
      }
      return changed;
    },

    /** Stopping sends the worker SIGTERM, on which it removes its runners and reports. */
    async uninstall(): Promise<boolean> {
      if (!installed()) return false;
      await systemctl("disable", "--now", UNIT);
      await rm(paths.unitPath, { force: true });
      check(await systemctl("daemon-reload"), "systemctl daemon-reload");
      return true;
    },

    /** Asked for by a person: a service that gave up is started again, its count of starts begun anew. */
    async start(): Promise<void> {
      await forget();
      check(await systemctl("start", UNIT), "systemctl start");
    },

    /** What is wrong with it, where `systemd` says so: it gave up, it keeps failing, it ended with an error. */
    async trouble(): Promise<SystemdTrouble | null> {
      if (!installed()) return null;
      const shown = await systemctl("show", UNIT, `--property=${SHOWN.join(",")}`);
      return shown.exitCode === 0 ? parseTrouble(shown.stdout) : null;
    },

    /** `systemctl stop` returns when the worker has ended, or `TimeoutStopSec` has passed. */
    async stop(): Promise<void> {
      check(await systemctl("stop", UNIT), "systemctl stop");
    },

    async state(): Promise<SystemdState> {
      if (!installed()) return "not installed";
      return (await active()) ? "running" : "stopped";
    },

    async logs(lines: number): Promise<string[]> {
      const result = await runner.run(["journalctl", "-u", UNIT, "-n", String(lines), "--no-pager", "-o", "short-iso"]);
      check(result, "journalctl");
      return result.stdout.split("\n").filter(Boolean);
    },
  };
}

export type SystemdService = ReturnType<typeof createSystemdService>;
