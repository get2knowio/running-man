/**
 * Every Docker command the worker is allowed to run (contracts/worker-cli.md).
 * The platform named is that of the offering being checked or launched, which is the
 * machine's own: `linux/arm64` or `linux/amd64`, and nothing else. No mounts, no --privileged.
 */
import type { ContainerItem, NetworkItem } from "../shared/protocol";
import { cpusetFor, type RunnerLimits } from "../shared/resources";
import { RUNNER_BINARY_PATH } from "../shared/verification";
import type { CommandResult, CommandRunner } from "./exec";

/** The only platforms a command may name. Anything else is a programming error, refused before the engine sees it. */
export const ENGINE_PLATFORMS = ["linux/arm64", "linux/amd64"] as const;
export type EnginePlatform = (typeof ENGINE_PLATFORMS)[number];

function named(platform: string): EnginePlatform {
  if (!(ENGINE_PLATFORMS as readonly string[]).includes(platform)) throw new Error(`Refusing to name the platform "${platform.slice(0, 40)}".`);
  return platform as EnginePlatform;
}
export const RUNNER_LABEL_KEY = "running-man.runner";
/** Which pairing made it, so that the Mac can tell its current containers from older ones. */
export const HOST_LABEL_KEY = "running-man.host";
/**
 * Which of this host's slots the runner holds, and so which CPUs. Read back from the
 * engine whenever a slot is chosen: what is running decides, not what was remembered.
 */
export const SLOT_LABEL_KEY = "running-man.slot";
/** The environment variable the Actions runner reads its just-in-time config from. */
export const JIT_CONFIG_ENV = "ACTIONS_RUNNER_INPUT_JITCONFIG";
export const RUNNER_ENTRY_SCRIPT = "/home/runner/run.sh";
/** The process the Actions runner starts for each job. */
export const JOB_PROCESS = "Runner.Worker";

/**
 * Marks the throwaway containers and networks of the isolation probe, with the time
 * they were made. Never the runner mark: a probe is not a runner and holds no slot.
 */
export const PROBE_LABEL_KEY = "running-man.probe";
/** A port nothing listens on: an answer of any kind shows that the peer was reached. */
export const PROBE_PORT = 9;
export const PROBE_CONNECT_SECONDS = 3;
/** The peer ends by itself, should the worker be stopped before it removes it. */
const PROBE_PEER_SECONDS = 60;

/**
 * One network per runner. Whether that keeps runners apart depends on the engine,
 * which is why it is measured (worker/isolation.ts) and not assumed.
 */
export const networkName = (runnerId: string) => `rm-${runnerId}`;

const PROBE_SCRIPT = [
  `p=${RUNNER_BINARY_PATH}`,
  `[ -f "$p" ] || p=$(command -v Runner.Listener)`,
  `echo "path=$p"`,
  `echo "uname=$(uname -m)"`,
  `echo "elf=$(od -An -tx1 -j18 -N2 "$p")"`,
].join("; ");

/** Address and port arrive as arguments, never spliced into the script. */
const CONNECT_SCRIPT = `timeout ${PROBE_CONNECT_SECONDS} bash -c '</dev/tcp/$0/$1' "$1" "$2" 2>&1; echo "exit=$?"`;

export function createDocker(runner: CommandRunner) {
  const docker = (args: string[], env?: Record<string, string>): Promise<CommandResult> =>
    runner.run(["docker", ...args], env ? { env } : undefined);

  return {
    contextInspect: () => docker(["context", "inspect", "--format", "{{json .}}"]),
    info: () => docker(["info", "--format", "{{json .}}"]),
    imageInspect: (ref: string) => docker(["image", "inspect", "--format", "{{json .}}", ref]),
    pull: (ref: string, platform: string) => docker(["pull", "--platform", named(platform), ref]),

    /** A throwaway, network-less container that reads the runner program's header. */
    probe: (imageId: string, platform: string) =>
      docker(["run", "--rm", "--platform", named(platform), "--network", "none", "--entrypoint", "/bin/sh", imageId, "-c", PROBE_SCRIPT]),

    /** The one disposable runner. The JIT config travels in the child environment only. */
    runRunner: (launch: {
      name: string;
      runnerId: string;
      hostId: string;
      imageId: string;
      jitConfig: string;
      platform: string;
      slot: number;
      limits: RunnerLimits;
    }) =>
      docker(
        [
          "run",
          "--rm",
          "--name",
          launch.name,
          "--platform",
          named(launch.platform),
          "--label",
          `${RUNNER_LABEL_KEY}=${launch.runnerId}`,
          "--label",
          `${HOST_LABEL_KEY}=${launch.hostId}`,
          "--label",
          `${SLOT_LABEL_KEY}=${launch.slot}`,
          "--network",
          networkName(launch.runnerId),
          "--pids-limit",
          String(launch.limits.pidsLimit),
          // The runner program needs neither: it runs as an ordinary user. `sudo` needs both.
          ...(launch.limits.hardened ? ["--security-opt", "no-new-privileges", "--cap-drop", "ALL"] : []),
          // Both: a share of CPU time, and CPUs that no other slot is given.
          ...(launch.limits.cpus === null ? [] : ["--cpus", String(launch.limits.cpus), "--cpuset-cpus", cpusetFor(launch.slot, launch.limits.cpus)]),
          // Equal, so that there is no swap on top of the memory.
          ...(launch.limits.memoryBytes === null
            ? []
            : ["--memory", String(launch.limits.memoryBytes), "--memory-swap", String(launch.limits.memoryBytes)]),
          // Named as the entrypoint, not as the command: an image with an
          // entrypoint of its own would otherwise receive this path as an argument.
          "--entrypoint",
          RUNNER_ENTRY_SCRIPT,
          "-e",
          JIT_CONFIG_ENV,
          launch.imageId,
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
        `{{.ID}}\t{{.Label "${RUNNER_LABEL_KEY}"}}\t{{.State}}\t{{.Label "${HOST_LABEL_KEY}"}}\t{{.Status}}\t{{.Label "${SLOT_LABEL_KEY}"}}`,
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

    // The isolation probe: two networks, one idle container, short-lived attempts to reach it.
    probeNetworkCreate: (name: string, stamp: number) => docker(["network", "create", "--label", `${PROBE_LABEL_KEY}=${stamp}`, name]),
    probePeer: (network: string, stamp: number, imageId: string, platform: string) =>
      docker([
        "run",
        "-d",
        "--rm",
        "--platform",
        named(platform),
        "--label",
        `${PROBE_LABEL_KEY}=${stamp}`,
        "--network",
        network,
        "--entrypoint",
        "/bin/sh",
        imageId,
        "-c",
        `sleep ${PROBE_PEER_SECONDS}`,
      ]),
    containerAddress: (containerId: string) =>
      docker(["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", containerId]),
    probeConnect: (network: string, stamp: number, imageId: string, address: string, platform: string) =>
      docker([
        "run",
        "--rm",
        "--platform",
        named(platform),
        "--label",
        `${PROBE_LABEL_KEY}=${stamp}`,
        "--network",
        network,
        "--entrypoint",
        "/bin/sh",
        imageId,
        "-c",
        CONNECT_SCRIPT,
        "probe",
        address,
        String(PROBE_PORT),
      ]),
    probeContainers: () =>
      docker(["ps", "-a", "--filter", `label=${PROBE_LABEL_KEY}`, "--format", `{{.ID}}\t{{.Label "${PROBE_LABEL_KEY}"}}`]),
    probeNetworks: () =>
      docker(["network", "ls", "--filter", `label=${PROBE_LABEL_KEY}`, "--format", `{{.ID}}\t{{.Label "${PROBE_LABEL_KEY}"}}`]),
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

/** The slots held by the containers listed, running or not. One without the mark holds none. */
export const parseSlots = (stdout: string): number[] =>
  rows(stdout).flatMap((parts) => (/^\d{1,4}$/.test(parts[5] ?? "") ? [Number(parts[5])] : []));

export const parseNetworkList = (stdout: string): NetworkItem[] =>
  rows(stdout).map(([networkId, runnerId]) => ({ networkId: networkId!, runnerId: runnerId ?? "" }));

/** Probe containers or networks as listed: the id, and when the probe that made it began. */
export const parseProbeList = (stdout: string): Array<{ id: string; stamp: number | null }> =>
  rows(stdout).map(([id, stamp]) => ({ id: id!, stamp: /^\d+$/.test(stamp ?? "") ? Number(stamp) : null }));

/** Whether `docker top` shows a job executing; "unknown" when its output cannot be read. */
export function jobProcess(result: CommandResult): "running" | "none" | "unknown" {
  if (result.exitCode !== 0) return "unknown";
  const [header, ...rows] = result.stdout.split("\n").filter((line) => line.trim());
  if (!header || !/\bPID\b/.test(header) || !/\b(CMD|COMMAND)\b/.test(header) || rows.length === 0) return "unknown";
  return rows.some((row) => row.includes(JOB_PROCESS)) ? "running" : "none";
}
