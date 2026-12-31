/**
 * Where a release is and which of its assets a machine takes (contracts/host-lifecycle.md §9):
 * chosen from what was measured, at setup and again at update. The location is fixed here and is
 * never named by the server (FR-102).
 */
import type { ReasonCode } from "./lifecycle";
import { compareVersions } from "./version";

export const DEFAULT_RELEASE_BASE = "https://github.com/get2knowio/running-man/releases/download";
export const SUMS_FILE = "SHA256SUMS";
export const SCRIPT_ASSET = "install.sh";
export const WORKER_ASSETS = [
  "running-man-worker",
  "running-man-worker-linux-x64",
  "running-man-worker-linux-x64-baseline",
  "running-man-worker-linux-arm64",
] as const;
export type WorkerAsset = (typeof WORKER_ASSETS)[number];
export const RELEASE_FILES: readonly string[] = [...WORKER_ASSETS, SCRIPT_ASSET];

export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
export const isReleaseVersion = (value: unknown): value is string => typeof value === "string" && VERSION_PATTERN.test(value);
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
export const isSha256 = (value: unknown): value is string => typeof value === "string" && SHA256_PATTERN.test(value);

/**
 * The version floor for worker updates (specs/009-host-setup/research.md R13 item 9): the lowest worker version
 * this release lets a host be moved to, or rolled back to by hand. Null: this release sets none.
 *
 * A constant of the release, set in the release that fixes a vulnerability in the worker to that release's own
 * version, and left there by every later release until one raises it (docs/releasing.md). It is never above the
 * release's own version. It is not read from the checksum file: a worker from before this would refuse a
 * checksum file with a line it does not know.
 */
export const UPDATE_FLOOR: string | null = null;

/** The highest of the floors given: each side refuses by every floor it knows. Anything that is not a version is no floor. */
export function highestFloor(...floors: Array<string | null | undefined>): string | null {
  let highest: string | null = null;
  for (const floor of floors) if (isReleaseVersion(floor) && (highest === null || compareVersions(floor, highest) === 1)) highest = floor;
  return highest;
}

/** Whether a version is below a floor. No floor, or something that is not a version: not below. */
export const belowFloor = (version: string, floor: string | null | undefined): floor is string => isReleaseVersion(floor) && compareVersions(version, floor) === -1;

/** What the baseline build needs of an x86-64 processor, and what the other build needs besides. */
export const BASELINE_FLAGS = ["sse4_2", "popcnt"] as const;
export const AVX2_FLAG = "avx2";

export interface MeasuredMachine {
  /** `uname -s`. */
  os: string;
  /** `uname -m`. */
  arch: string;
  /** The `flags` of `/proc/cpuinfo` on Linux x86-64; absent elsewhere. */
  cpuFlags?: readonly string[];
  /** On a Mac: `sysctl -n hw.optional.arm64` is 1. */
  appleSilicon?: boolean;
  /** On a Mac: `sysctl -n sysctl.proc_translated` is 1. */
  translated?: boolean;
}

export type AssetChoice = { asset: WorkerAsset; why: string } | { refused: ReasonCode; lacks?: string[] };

export function assetFor(machine: MeasuredMachine): AssetChoice {
  const arch = machine.arch === "x86_64" || machine.arch === "amd64" ? "x64" : machine.arch === "aarch64" || machine.arch === "arm64" ? "arm64" : null;
  if (machine.os === "Linux") {
    if (arch === "arm64") return { asset: "running-man-worker-linux-arm64", why: "Linux on ARM64" };
    if (arch !== "x64") return { refused: "unsupported_arch" };
    const flags = new Set(machine.cpuFlags ?? []);
    const lacks = BASELINE_FLAGS.filter((flag) => !flags.has(flag));
    if (lacks.length > 0) return { refused: "cpu_too_old", lacks };
    return flags.has(AVX2_FLAG)
      ? { asset: "running-man-worker-linux-x64", why: "Linux on x64, the processor has AVX2" }
      : { asset: "running-man-worker-linux-x64-baseline", why: "Linux on x64, the processor has no AVX2" };
  }
  if (machine.os === "Darwin") {
    if (machine.translated) return { refused: "translated" };
    if (arch !== "arm64" || machine.appleSilicon === false) return { refused: "not_apple_silicon" };
    return { asset: "running-man-worker", why: "macOS on Apple Silicon" };
  }
  return { refused: "unsupported_os" };
}

/** The `flags` (x86) line of `/proc/cpuinfo`, as a list. */
export function cpuFlagsOf(cpuinfo: string | null | undefined): string[] {
  const line = /^flags\s*:\s*(.*)$/m.exec(cpuinfo ?? "")?.[1] ?? "";
  return line.split(/\s+/).filter(Boolean);
}

/** A base other than the project's is set on the host by its administrator: HTTPS, or plain HTTP on loopback for a test. */
export function isAllowedReleaseBase(base: string): boolean {
  try {
    const url = new URL(base);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

export const releaseUrl = (version: string, file: string, base: string = DEFAULT_RELEASE_BASE): string =>
  `${base.replace(/\/+$/, "")}/v${version}/${file}`;

/** `sha256sum` format: `<64 hex>  <name>` per line. A line that is anything else makes the whole file unusable. */
export function parseSums(text: string): Map<string, string> | null {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const match = /^([0-9a-f]{64}) [ *]([A-Za-z0-9._-]+)$/.exec(line);
    if (!match || sums.has(match[2]!)) return null;
    sums.set(match[2]!, match[1]!);
  }
  return sums.size > 0 ? sums : null;
}
