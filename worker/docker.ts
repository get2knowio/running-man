/**
 * Every Docker command the worker is allowed to run (contracts/worker-cli.md).
 * The only platform ever named is linux/arm64; no mounts, no --privileged.
 */
import type { ContainerItem, NetworkItem } from "../shared/protocol";
import { RUNNER_BINARY_PATH } from "../shared/verification";
import type { CommandResult, CommandRunner } from "./exec";

export const PLATFORM = "linux/arm64";
export const RUNNER_LABEL_KEY = "running-man.runner";
/** Which pairing made it, so that the Mac can tell its current containers from older ones. */
export const HOST_LABEL_KEY = "running-man.host";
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
    runRunner: (launch: { name: string; runnerId: string; hostId: string; imageId: string; jitConfig: string }) =>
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
          "--label",
          `${HOST_LABEL_KEY}=${launch.hostId}`,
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
        `{{.ID}}\t{{.Label "${RUNNER_LABEL_KEY}"}}\t{{.State}}\t{{.Label "${HOST_LABEL_KEY}"}}\t{{.Status}}`,
      ]),

    /** By id, found through the label: never by name. */
    remove: (containerId: string) => docker(["rm", "-f", containerId]),
    /** Blocks until a kept container ends, and prints its exit code. */
    wait: (containerId: string) => docker(["wait", containerId]),

    networkCreate: (runnerId: string) =>
      docker(["network", "create", "--label", `${RUNNER_LABEL_KEY}=${runnerId}`, networkName(runnerId)]),
    networkRemove: (networkId: string) => docker(["network", "rm", networkId]),
    networks: (runnerId?: string) =>
      docker([
        "network",
        "ls",
        "--filter",
        `label=${runnerId ? `${RUNNER_LABEL_KEY}=${runnerId}` : RUNNER_LABEL_KEY}`,
        "--format",
        `{{.ID}}\t{{.Label "${RUNNER_LABEL_KEY}"}}`,
      ]),

    top: (nameOrId: string) => docker(["top", nameOrId]),
  };
}

export type Docker = ReturnType<typeof createDocker>;

const rows = (stdout: string) =>
  stdout
    .split("\n")
    .map((line) => line.trim().split("\t"))
    .filter((parts) => parts[0]);

export function parseContainerList(stdout: string): ContainerItem[] {
  return rows(stdout).map(([containerId, runnerId, state, hostLabel, status]) => {
    const exited = state === "exited" || state === "dead";
    const code = exited ? /^Exited \((\d+)\)/.exec(status ?? "")?.[1] : undefined;
    return {
      containerId: containerId!,
      runnerId: runnerId ?? "",
      // Anything not finished is treated as running: it may still be doing something.
      state: exited ? "exited" : "running",
      ...(code === undefined ? {} : { exitCode: Number(code) }),
      hostLabel: hostLabel || null,
    };
  });
}

export const parseNetworkList = (stdout: string): NetworkItem[] =>
  rows(stdout).map(([networkId, runnerId]) => ({ networkId: networkId!, runnerId: runnerId ?? "" }));

/** Whether `docker top` shows a job executing; "unknown" when its output cannot be read. */
export function jobProcess(result: CommandResult): "running" | "none" | "unknown" {
  if (result.exitCode !== 0) return "unknown";
  const [header, ...rows] = result.stdout.split("\n").filter((line) => line.trim());
  if (!header || !/\bPID\b/.test(header) || !/\b(CMD|COMMAND)\b/.test(header) || rows.length === 0) return "unknown";
  return rows.some((row) => row.includes(JOB_PROCESS)) ? "running" : "none";
}
