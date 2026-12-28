/**
 * The worker as a `systemd` system service on Linux (FR-036; research R6, R15): runs as the service
 * account, starts at boot without a login, is restarted after a crash and not after a deliberate
 * stop. Every `systemctl` goes through the injected command runner. Nothing here has been run under
 * a real `systemd`: the unit's text was checked with `systemd-analyze verify`, and its behaviour is
 * a row of the acceptance report (A-21, A-24, A-34).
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
 */
export function unitText(options: { account: string; home: string }): string {
  const root = LIFECYCLE.linux.programRoot;
  return `[Unit]
Description=Running Man worker
Documentation=https://github.com/get2knowio/running-man/blob/main/docs/linux-worker.md
After=network-online.target docker.service
Wants=network-online.target docker.service

[Service]
User=${options.account}
Group=${options.account}
SupplementaryGroups=${LIFECYCLE.engineGroup}
Environment=RUNNING_MAN_SERVICE=${SYSTEMD_SERVICE}
Environment=HOME=${options.home}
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

  return {
    /** Whether a `systemd` runs this machine: measured, not read from a distribution's name. */
    present: () => existsSync(paths.systemdMarker),
    installed,
    active,
    enabled,
    current: () => readFile(paths.unitPath, "utf8").catch(() => null),

    /** Writes the unit where it differs, and has it enabled and running. Says what it changed. */
    async install(options: { account: string; home: string }): Promise<string[]> {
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

    async start(): Promise<void> {
      check(await systemctl("start", UNIT), "systemctl start");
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
