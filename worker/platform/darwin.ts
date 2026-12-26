/**
 * macOS: what the worker has always done there, moved here unchanged. Host facts from `sysctl`
 * and `uname`; the machine's identity from its hardware UUID (`ioreg`), hashed; the credential
 * in the login Keychain or a private file; the service a per-user LaunchAgent.
 */
import { createHash } from "crypto";
import type { HostDescription } from "../../shared/protocol";
import type { CheckId, Facts } from "../../shared/verification";
import { VERSION } from "../../shared/version";
import type { CommandResult, CommandRunner } from "../exec";
import type { Platform } from "./index";

const MAX_MESSAGE = 300;

function lastLine(result: CommandResult): string {
  const lines = (result.stderr.trim() || result.stdout.trim()).split("\n");
  return (lines[lines.length - 1] || `exit code ${result.exitCode}`).slice(0, MAX_MESSAGE);
}

type Errors = Facts["errors"];

/** A command's trimmed output, or null with the failure recorded. */
async function read(runner: CommandRunner, argv: string[], check: CheckId, errors: Errors): Promise<string | null> {
  const result = await runner.run(argv);
  if (result.exitCode === 0 && result.stdout.trim()) return result.stdout.trim();
  // Intel Macs do not have these sysctls at all; that absence is itself a measurement.
  if (argv[0] === "sysctl" && /unknown oid/i.test(result.stderr)) return null;
  errors.push({ check, message: `${argv.join(" ")}: ${lastLine(result)}` });
  return null;
}

export async function measureHost(runner: CommandRunner, processArch: string, errors: Errors = []): Promise<Facts["host"]> {
  return {
    hwOptionalArm64: await read(runner, ["sysctl", "-n", "hw.optional.arm64"], "host", errors),
    unameM: await read(runner, ["uname", "-m"], "host", errors),
    procTranslated: await read(runner, ["sysctl", "-n", "sysctl.proc_translated"], "worker", errors),
    processArch,
    chip: await read(runner, ["sysctl", "-n", "machdep.cpu.brand_string"], "host", errors),
  };
}

/** What the dashboard shows about this Mac. The raw hardware UUID never leaves it. */
export async function describeHost(runner: CommandRunner): Promise<HostDescription> {
  const output = async (argv: string[]) => {
    const result = await runner.run(argv);
    return result.exitCode === 0 ? result.stdout.trim() : "";
  };
  const registry = await output(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"]);
  const uuid = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(registry)?.[1];
  if (!uuid) throw new Error("Could not read this Mac's hardware UUID (ioreg).");

  const appleSilicon = (await output(["sysctl", "-n", "hw.optional.arm64"])) === "1";
  const unknown = (value: string) => value.slice(0, 200) || "unknown";
  return {
    displayName: unknown(await output(["hostname"])),
    hardwareIdHash: createHash("sha256").update(uuid).digest("hex"),
    model: unknown(await output(["sysctl", "-n", "hw.model"])),
    chip: unknown(await output(["sysctl", "-n", "machdep.cpu.brand_string"])),
    osVersion: unknown(await output(["sw_vers", "-productVersion"])),
    hwArch: appleSilicon ? "arm64" : unknown(await output(["uname", "-m"])),
    workerVersion: VERSION,
    os: "darwin",
  };
}

export const darwin: Platform = {
  name: "darwin",
  kernel: "Darwin",
  noun: "Mac",
  measureHost,
  describeHost,
  // Apple Silicon, not translated: the only Mac this worker runs anything on.
  nativeArch: (host) => (host.hwOptionalArm64 === "1" && host.unameM === "arm64" && host.procTranslated !== "1" ? "arm64" : null),
  tokenStores: ["keychain", "file"],
  service: { managed: true },
};
