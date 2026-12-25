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
