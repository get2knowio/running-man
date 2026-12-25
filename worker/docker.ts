/**
 * Every Docker command the worker is allowed to run (contracts/worker-cli.md).
 * The only platform ever named is linux/arm64; no mounts, no --privileged.
 */
import { RUNNER_BINARY_PATH } from "../shared/verification";
import type { CommandResult, CommandRunner } from "./exec";

export const PLATFORM = "linux/arm64";
export const RUNNER_LABEL_KEY = "running-man.runner";
/** The environment variable the Actions runner reads its just-in-time config from. */
export const JIT_CONFIG_ENV = "ACTIONS_RUNNER_INPUT_JITCONFIG";
export const RUNNER_ENTRY_SCRIPT = "/home/runner/run.sh";
/** The process the Actions runner starts for each job. */
export const JOB_PROCESS = "Runner.Worker";

/** One private network per runner, so job containers cannot reach each other. */
export const networkName = (runnerId: string) => `rm-${runnerId}`;

const PROBE_SCRIPT = [
  `p=${RUNNER_BINARY_PATH}`,
  `[ -f "$p" ] || p=$(command -v Runner.Listener)`,
  `echo "path=$p"`,
  `echo "uname=$(uname -m)"`,
  `echo "elf=$(od -An -tx1 -j18 -N2 "$p")"`,
].join("; ");

export function createDocker(runner: CommandRunner) {
  const docker = (args: string[], env?: Record<string, string>): Promise<CommandResult> =>
    runner.run(["docker", ...args], env ? { env } : undefined);

  return {
    contextInspect: () => docker(["context", "inspect", "--format", "{{json .}}"]),
    info: () => docker(["info", "--format", "{{json .}}"]),
    imageInspect: (ref: string) => docker(["image", "inspect", "--format", "{{json .}}", ref]),
    pull: (ref: string) => docker(["pull", "--platform", PLATFORM, ref]),

    /** A throwaway, network-less container that reads the runner program's header. */
    probe: (imageId: string) =>
      docker(["run", "--rm", "--platform", PLATFORM, "--network", "none", "--entrypoint", "/bin/sh", imageId, "-c", PROBE_SCRIPT]),

    /** The one disposable runner. The JIT config travels in the child environment only. */
    runRunner: (launch: { name: string; runnerId: string; imageId: string; jitConfig: string }) =>
      docker(
        [
          "run",
          "--rm",
          "--name",
          launch.name,
          "--platform",
          PLATFORM,
          "--label",
          `${RUNNER_LABEL_KEY}=${launch.runnerId}`,
          "--network",
          networkName(launch.runnerId),
          "-e",
          JIT_CONFIG_ENV,
          launch.imageId,
          RUNNER_ENTRY_SCRIPT,
        ],
        { [JIT_CONFIG_ENV]: launch.jitConfig }
      ),

    /** Containers (running or not) of one runner, or of any runner. */
    list: (runnerId?: string) =>
      docker([
        "ps",
        "-a",
        "--filter",
        `label=${runnerId ? `${RUNNER_LABEL_KEY}=${runnerId}` : RUNNER_LABEL_KEY}`,
        "--format",
        `{{.ID}} {{.Label "${RUNNER_LABEL_KEY}"}}`,
      ]),

    remove: (nameOrId: string) => docker(["rm", "-f", nameOrId]),

    networkCreate: (runnerId: string) =>
      docker(["network", "create", "--label", `${RUNNER_LABEL_KEY}=${runnerId}`, networkName(runnerId)]),
    networkRemove: (runnerId: string) => docker(["network", "rm", networkName(runnerId)]),
    networks: () => docker(["network", "ls", "--filter", `label=${RUNNER_LABEL_KEY}`, "--format", "{{.Name}}"]),

    top: (nameOrId: string) => docker(["top", nameOrId]),
  };
}

export type Docker = ReturnType<typeof createDocker>;

export function parseContainerList(stdout: string): Array<{ containerId: string; runnerId: string }> {
  return stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[0])
    .map(([containerId, runnerId]) => ({ containerId: containerId!, runnerId: runnerId ?? "" }));
}

/** Whether `docker top` shows a job executing; "unknown" when its output cannot be read. */
export function jobProcess(result: CommandResult): "running" | "none" | "unknown" {
  if (result.exitCode !== 0) return "unknown";
  const [header, ...rows] = result.stdout.split("\n").filter((line) => line.trim());
  if (!header || !/\bPID\b/.test(header) || !/\b(CMD|COMMAND)\b/.test(header) || rows.length === 0) return "unknown";
  return rows.some((row) => row.includes(JOB_PROCESS)) ? "running" : "none";
}
