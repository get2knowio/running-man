/**
 * Every Docker command the worker is allowed to run (contracts/worker-cli.md).
 * The platform named is that of the offering being checked or launched, which is the
 * machine's own: `linux/arm64` or `linux/amd64`, and nothing else. No mounts, no --privileged.
 */
import type { ContainerItem, NetworkItem } from "../shared/protocol";
import { cpuHintEnvironment, cpusetFor, MIN_PIDS_LIMIT, parseCpuset, type RunnerLimits } from "../shared/resources";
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
/** Where the image holds the Actions runner, and the home of the user it runs as. */
export const RUNNER_HOME_DIR = "/home/runner";
/** What the home-check below prints on the container's standard error when it could not help. Fixed text: it holds nothing of a job. */
export const HOME_WRITABLE_MARK = "running-man: home-writable";
/**
 * What a runner container runs: `/bin/sh -c <this> /home/runner`. A constant — nothing of the server, the
 * job or the host is put into it; the home is its one argument (`$0`), also a constant, so that a test can
 * run these same bytes against a directory of its own.
 *
 * Why: GitHub's runner image does `chmod 777 /home/runner` in its Dockerfile. It gives no reason; the likely
 * one is an orchestrator that runs the container as a user id of its own choosing, which must still write
 * there. Running Man runs the image as the image's own user, who owns that directory, so it is not needed —
 * and tools that refuse to keep a cache below a directory others may write to (jsii, for one) fail on it.
 *
 * So, before the runner: if the home is writable by group or others, take that away (`chmod go-w`: 0777
 * becomes 0755 — reading and entering stay as they were, for a step that runs as another user), and look
 * again. Measured, not assumed, with `ls -ld` — in every `ls` (GNU, BusyBox, BSD), where `stat -c` and
 * `find -perm /022` are not. The owner changing the mode of their own directory needs no capability and no
 * new privilege. Where it cannot be changed (an image whose user does not own its home) the runner starts
 * all the same, as it did before, after one line on standard error. A home that is already closed, or that
 * cannot be read at all, is left alone. A job step can still `chmod` it back.
 *
 * `exec`, so the runner's script is the container's first process exactly as when it was the entrypoint:
 * signals, `docker stop` and the exit status are its own.
 */
/** The lines that close ONE directory, as described above; `dir` is fixed text of the worker's own (`$0`, or a fixed path in a sandbox: worker/methods/sbx-env.ts). */
export const closeWritableScript = (dir: string): string =>
  `case $(ls -ld "${dir}/." 2>/dev/null) in ?????w*|????????w*) chmod go-w "${dir}" 2>/dev/null; ` +
  `case $(ls -ld "${dir}/." 2>/dev/null) in ?????w*|????????w*) echo "${HOME_WRITABLE_MARK}: ${dir} is writable by group or others and could not be changed" >&2;; esac;; esac; `;
export const RUNNER_LAUNCH_SCRIPT = closeWritableScript("$0") + `exec "$0/run.sh"`;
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

/**
 * How the isolation probe's containers are started: as a runner is when it is hardened, whatever
 * `hardening` is set to, with the smallest process limit there is. Each is one shell that sleeps or opens
 * one TCP connection: none of that needs a capability, a new privilege, or more than a few processes.
 */
export const PROBE_CONFINEMENT: readonly string[] = ["--pids-limit", String(MIN_PIDS_LIMIT), "--security-opt", "no-new-privileges", "--cap-drop", "ALL"];

/**
 * The probe that reads the runner program's header keeps its capabilities: it decides whether a host may
 * launch at all, and it reads a file as the image's user. Where that user is root and the program lies in
 * a directory only its owner may enter, root reads it by a capability (DAC_OVERRIDE) and by nothing else.
 * Measured on a real engine (Docker 29, Linux x64): with `--cap-drop ALL` that probe finds no program in
 * such an image, and a host that 0.6.0 verified, with hardening off, would refuse every launch. It has no
 * network and no mount, and runs `od`: the process limit and no-new-privileges are what it is given.
 */
export const HEADER_PROBE_CONFINEMENT: readonly string[] = PROBE_CONFINEMENT.slice(0, 4);

export function createDocker(runner: CommandRunner) {
  const docker = (args: string[], env?: Record<string, string>): Promise<CommandResult> =>
    runner.run(["docker", ...args], env ? { env } : undefined);

  return {
    contextInspect: () => docker(["context", "inspect", "--format", "{{json .}}"]),
    info: () => docker(["info", "--format", "{{json .}}"]),
    imageInspect: (ref: string) => docker(["image", "inspect", "--format", "{{json .}}", ref]),
    pull: (ref: string, platform: string) => docker(["pull", "--platform", named(platform), ref]),
    /** Removal of a host (009): a runner image the worker used, by id, and only where nothing else uses it — the engine refuses otherwise. */
    imageRemove: (imageId: string) => docker(["image", "rm", imageId]),

    /** A throwaway, network-less container that reads the runner program's header. */
    probe: (imageId: string, platform: string) =>
      docker(["run", "--rm", "--platform", named(platform), "--network", "none", ...HEADER_PROBE_CONFINEMENT, "--entrypoint", "/bin/sh", imageId, "-c", PROBE_SCRIPT]),

    /** The one disposable runner. The JIT config travels in the child environment only; so does the number each CPU hint carries. */
    runRunner: (launch: {
      name: string;
      runnerId: string;
      hostId: string;
      imageId: string;
      jitConfig: string;
      platform: string;
      slot: number;
      limits: RunnerLimits;
    }) => {
      const hints = cpuHintEnvironment(launch.limits);
      return docker(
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
          // The shell is named as the entrypoint, not as the command: an image with an entrypoint of
          // its own would otherwise receive what follows the image as its arguments. The image has
          // `/bin/sh`: the probe that verified it ran there. Everything after the image is constant.
          "--entrypoint",
          "/bin/sh",
          "-e",
          JIT_CONFIG_ENV,
          // With a CPU limit: how many CPUs that is, for tools that would count the engine's (shared/resources.ts
          // `CPU_HINT_VARIABLES`). Named here and valued in the child's environment, as every variable is:
          // no command line of the worker's carries a value for one. A job's own `env:` wins over these.
          ...hints.flatMap(([name]) => ["-e", name]),
          launch.imageId,
          "-c",
          RUNNER_LAUNCH_SCRIPT,
          RUNNER_HOME_DIR,
        ],
        { ...Object.fromEntries(hints), [JIT_CONFIG_ENV]: launch.jitConfig }
      );
    },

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

    /** The CPUs each of these containers is pinned to, as the engine holds them: one line each, the id and `HostConfig.CpusetCpus`. */
    cpusets: (containerIds: string[]) => docker(["inspect", "--format", "{{.Id}}\t{{.HostConfig.CpusetCpus}}", ...containerIds]),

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
        ...PROBE_CONFINEMENT,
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
        ...PROBE_CONFINEMENT,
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

/** Every container listed, with the slot it is marked with: null for one without the mark. */
export const parseHeldSlots = (stdout: string): Array<{ containerId: string; slot: number | null }> =>
  rows(stdout).map((parts) => ({ containerId: parts[0]!, slot: /^\d{1,4}$/.test(parts[5] ?? "") ? Number(parts[5]) : null }));

/**
 * What `cpusets` printed, by container id as the engine wrote it (in full). A container the engine did
 * not answer for, or whose line cannot be read, is not in it.
 */
export function parseCpusets(stdout: string): Map<string, number[]> {
  const read = new Map<string, number[]>();
  for (const line of stdout.split("\n")) {
    const [id, cpuset = ""] = line.trim().split("\t");
    const cpus = id && /^[0-9a-z]{1,64}$/.test(id) ? parseCpuset(cpuset) : null;
    if (id && cpus) read.set(id, cpus);
  }
  return read;
}

/** What the engine said of the container listed under this id: the list gives the start of the id, the engine all of it. */
export function cpusOf(read: Map<string, number[]>, containerId: string): number[] | null {
  const exact = read.get(containerId);
  if (exact) return exact;
  const matches = [...read].filter(([id]) => id.startsWith(containerId));
  return matches.length === 1 ? matches[0]![1] : null;
}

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
