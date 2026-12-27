/**
 * Linux: host facts from `/proc/cpuinfo`, `/etc/os-release` and `uname`; the machine's
 * identity from `/etc/machine-id`, hashed; the credential in a private file; no service
 * manager of the worker's own (docs/linux-worker.md has the `systemd` unit).
 *
 * Files are read through the command runner (`cat`), like every other measurement, so that
 * a test supplies what a machine would say.
 */
import { createHash } from "crypto";
import type { HostDescription } from "../../shared/protocol";
import { normalizeArch } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import { VERSION } from "../../shared/version";
import type { CommandRunner } from "../exec";
import type { Platform } from "./index";

const MAX_MESSAGE = 300;
type Errors = Facts["errors"];

async function output(runner: CommandRunner, argv: string[]): Promise<string | null> {
  const result = await runner.run(argv);
  return result.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** The processor as `/proc/cpuinfo` names it: `model name` on x86, `Model` or the implementer and part on ARM. */
export function chipOf(cpuinfo: string | null): string | null {
  if (!cpuinfo) return null;
  const field = (name: string) => new RegExp(`^${name}\\s*:\\s*(.+)$`, "mi").exec(cpuinfo)?.[1]?.trim() || null;
  const named = field("model name") ?? field("Model") ?? field("Hardware");
  if (named) return named.slice(0, 200);
  const [implementer, part] = [field("CPU implementer"), field("CPU part")];
  return implementer && part ? `ARM implementer ${implementer} part ${part}`.slice(0, 200) : null;
}

/** `PRETTY_NAME` of `/etc/os-release`, else `NAME VERSION_ID`. */
export function osVersionOf(release: string | null): string | null {
  if (!release) return null;
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(release)?.[1]?.trim().replace(/^["']|["']$/g, "") || null;
  const pretty = field("PRETTY_NAME");
  if (pretty) return pretty.slice(0, 200);
  const [name, version] = [field("NAME"), field("VERSION_ID")];
  return name ? [name, version].filter(Boolean).join(" ").slice(0, 200) : null;
}

export async function measureHost(runner: CommandRunner, processArch: string, errors: Errors = []): Promise<Facts["host"]> {
  const uname = await runner.run(["uname", "-m"]);
  const unameM = uname.exitCode === 0 && uname.stdout.trim() ? uname.stdout.trim() : null;
  if (unameM === null) {
    const said = (uname.stderr.trim() || uname.stdout.trim() || `exit code ${uname.exitCode}`).split("\n").at(-1)!;
    errors.push({ check: "host", message: `uname -m: ${said.slice(0, MAX_MESSAGE)}` });
  }
  return {
    // Neither exists on Linux; nothing is put in their place.
    hwOptionalArm64: null,
    unameM,
    procTranslated: null,
    processArch,
    chip: chipOf(await output(runner, ["cat", "/proc/cpuinfo"])),
    os: "linux",
  };
}

/** What the dashboard shows about this machine. Its machine id never leaves it. */
export async function describeHost(runner: CommandRunner): Promise<HostDescription> {
  const machineId = (await output(runner, ["cat", "/etc/machine-id"]))?.split("\n")[0]?.trim();
  if (!machineId || !/^[0-9a-f]{32}$/i.test(machineId)) {
    throw new Error("Could not read this host's machine id (/etc/machine-id). `systemd-machine-id-setup` creates one.");
  }
  const unknown = (value: string | null) => value?.slice(0, 200) || "unknown";
  const unameM = await output(runner, ["uname", "-m"]);
  return {
    displayName: unknown(await output(runner, ["hostname"])),
    hardwareIdHash: createHash("sha256").update(machineId.toLowerCase()).digest("hex"),
    // Linux has no one place that names the machine's model; the kernel's name for its architecture is what was measured.
    model: unknown(unameM),
    chip: unknown(chipOf(await output(runner, ["cat", "/proc/cpuinfo"]))),
    osVersion: unknown(osVersionOf(await output(runner, ["cat", "/etc/os-release"]))),
    hwArch: unknown(unameM),
    workerVersion: VERSION,
    os: "linux",
  };
}

export const linux: Platform = {
  name: "linux",
  kernel: "Linux",
  noun: "host",
  measureHost,
  describeHost,
  // The worker is a native program of the machine's architecture, or it is not offered at all.
  nativeArch: (host) => {
    const arch = normalizeArch(host.unameM);
    return arch !== null && normalizeArch(host.processArch) === arch ? arch : null;
  },
  tokenStores: ["file"],
  service: {
    managed: false,
    instead: [
      "This worker does not manage a service on Linux.",
      "docs/linux-worker.md has a systemd unit that runs `running-man-worker run` and restarts it:",
      "copy it to /etc/systemd/system/running-man-worker.service, then `systemctl enable --now running-man-worker`.",
    ],
  },
};
