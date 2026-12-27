/**
 * What differs between the operating systems a worker runs on (008 contracts/worker-cli.md
 * "The platform layer"): host facts, machine identity, the credential store, the service
 * manager. Wake detection is the same on both (worker/wake.ts). The platform is chosen from
 * the operating system that was measured, never from a flag or a name.
 */
import type { HostDescription, OfferingReport } from "../../shared/protocol";
import { normalizeArch, type OfferingArch } from "../../shared/offerings";
import type { Facts } from "../../shared/verification";
import type { CommandRunner } from "../exec";
import { darwin } from "./darwin";
import { linux } from "./linux";

export type PlatformName = "darwin" | "linux";
export type TokenStore = "keychain" | "file";

export interface Platform {
  name: PlatformName;
  /** What `uname -s` says on it. */
  kernel: string;
  /** How the machine is called in what the worker prints there: "this Mac", "this host". */
  noun: "Mac" | "host";
  /** Host facts: what this machine is, as measured. */
  measureHost(runner: CommandRunner, processArch: string, errors?: Facts["errors"]): Promise<Facts["host"]>;
  /** Machine identity and what the dashboard shows about it. The raw identity never leaves the machine. */
  describeHost(runner: CommandRunner): Promise<HostDescription>;
  /** The machine's own architecture as these facts measured it; null when it is neither, or runs translated. */
  nativeArch(host: Facts["host"]): OfferingArch | null;
  /** Credential store: where the host credential may be kept, the first being the default. */
  tokenStores: readonly TokenStore[];
  /** Service manager: whether `service install` and the rest manage one here. Where not, what to say instead. */
  service: { managed: true } | { managed: false; instead: string[] };
}

export const PLATFORMS: Record<PlatformName, Platform> = { darwin, linux };

export class UnsupportedPlatform extends Error {}

/**
 * The platform of the operating system this process was built for and runs on
 * (`process.platform`), confirmed by `uname -s`. Anything else is refused with a sentence.
 */
export async function resolvePlatform(runner: CommandRunner, processPlatform: string): Promise<Platform> {
  const platform = processPlatform === "darwin" || processPlatform === "linux" ? PLATFORMS[processPlatform] : null;
  if (!platform) {
    throw new UnsupportedPlatform(`running-man-worker runs on macOS and Linux. This is ${processPlatform}, where it does nothing.`);
  }
  const measured = await runner.run(["uname", "-s"]);
  const kernel = measured.stdout.trim();
  if (measured.exitCode !== 0 || kernel !== platform.kernel) {
    throw new UnsupportedPlatform(
      `This program was built for ${platform.kernel}, and \`uname -s\` says ${kernel ? `"${kernel.slice(0, 40)}"` : "nothing"}. It does nothing here.`
    );
  }
  return platform;
}

const ENGINE_ARCH: Record<OfferingArch, string> = { arm64: "linux/arm64", x64: "linux/amd64" };
/** What the engine is asked for when an image is pulled, probed or run for an architecture. */
export const enginePlatform = (arch: OfferingArch): string => ENGINE_ARCH[arch];

/**
 * What this machine offers (contracts/worker-cli.md "Offerings the worker reports"): Linux in a
 * container, of the machine's own architecture, when the engine answers, runs Linux, and has
 * that architecture. Nothing else; and nothing at all where one of the three does not hold.
 * Null when the engine did not answer: nothing was measured, which is not "offers nothing".
 */
export function measureOfferings(
  platform: Platform,
  host: Facts["host"],
  engine: Facts["engine"]
): Array<Omit<OfferingReport, "measuredAgoMs">> | null {
  if (engine.osType === null || engine.architecture === null) return null;
  const arch = platform.nativeArch(host);
  if (arch === null || engine.osType !== "linux" || normalizeArch(engine.architecture) !== arch) return [];
  return [
    {
      os: "linux",
      arch,
      method: "docker-container",
      evidence: {
        "uname -s": platform.kernel,
        "uname -m": host.unameM ?? "",
        "engine os": engine.osType,
        "engine architecture": engine.architecture,
        ...(engine.serverVersion ? { "engine version": engine.serverVersion } : {}),
      },
    },
  ];
}
