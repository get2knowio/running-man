/**
 * What the Mac's owner recorded when they turned macOS guests on, and the worker's record of the guests it made
 * (specs/005-macos-jobs: research R9, data-model.md §3, contracts/ownership.md §2a). Two private files in the
 * worker's own state directory. Neither holds a secret, and neither is ever sent to the server.
 */
import { createHash } from "crypto";
import { rm } from "fs/promises";
import { join } from "path";
import { DEFAULT_MACOS_IMAGE } from "../../shared/macos";
import { RUNNER_ID_PATTERN } from "../../shared/labels";
import type { CommandRunner, OwnSession } from "../exec";
import { OWN_SESSIONS } from "../exec";
import { directory, readJson, writePrivate } from "../state";

export interface MacosConfig {
  /** The absolute path of `tart`, as resolved in the owner's own shell. Never searched for at run time. */
  tart: string;
  /** The directory that holds `softnet`: put first on the PATH of every `tart` call. */
  softnetDir: string;
  /** Where Tart keeps its machines (`TART_HOME`, else `~/.tart`). */
  tartHome: string;
  /** The local image guests are cloned from. Its name is a handle: nothing is concluded from it. */
  image: string;
  /** The image as it was when the owner turned this on: what it is compared with at every measurement. */
  imageDigest: string;
  /** The owner said, on the Mac, that guests are for their own development and testing only (FR-027). */
  acknowledgedOwnUse: boolean;
  /** How `tart run` is given a session of its own: the one switch between the ways (research R9). */
  ownSession: OwnSession;
  enabledAt: number;
}

export type ConfigRead = { state: "absent" } | { state: "unreadable"; problem: string } | { state: "set"; config: MacosConfig };

export const macosConfigPath = (home: string) => join(directory(home), "macos.json");
/** The log each guest's `tart run` writes to. Tart's own words only: no command of ours puts a secret near it. */
export const guestLogPath = (home: string, vmName: string) => join(directory(home), `${vmName}.log`);

export const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ABSOLUTE = /^\/[^\0\n]{0,400}$/;

function parseConfig(value: unknown): MacosConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const path = (entry: unknown) => (typeof entry === "string" && ABSOLUTE.test(entry) ? entry : null);
  const [tart, softnetDir, tartHome] = [path(v.tart), path(v.softnetDir), path(v.tartHome)];
  if (!tart || !softnetDir || !tartHome) return null;
  if (typeof v.image !== "string" || !IMAGE_NAME.test(v.image)) return null;
  if (typeof v.imageDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(v.imageDigest)) return null;
  return {
    tart,
    softnetDir,
    tartHome,
    image: v.image,
    imageDigest: v.imageDigest,
    acknowledgedOwnUse: v.acknowledgedOwnUse === true,
    ownSession: OWN_SESSIONS.includes(v.ownSession as OwnSession) ? (v.ownSession as OwnSession) : "runtime",
    enabledAt: typeof v.enabledAt === "number" ? v.enabledAt : 0,
  };
}

export async function readMacosConfig(home: string): Promise<ConfigRead> {
  let stored: unknown;
  try {
    stored = await readJson<unknown>(macosConfigPath(home));
  } catch (error) {
    return { state: "unreadable", problem: error instanceof Error ? error.message : String(error) };
  }
  if (stored === null) return { state: "absent" };
  const config = parseConfig(stored);
  return config ? { state: "set", config } : { state: "unreadable", problem: `${macosConfigPath(home)} does not hold what \`running-man-worker macos enable\` writes.` };
}

export const writeMacosConfig = (home: string, config: MacosConfig) => writePrivate(home, macosConfigPath(home), config);
export const removeMacosConfig = (home: string) => rm(macosConfigPath(home), { force: true });

/** The environment of every `tart` call: Softnet's directory first on the PATH, then the system's; nothing of the owner's pruned. */
export const tartEnv = (config: Pick<MacosConfig, "softnetDir">): Record<string, string> => ({
  PATH: [...new Set([config.softnetDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":"),
  TART_NO_AUTO_PRUNE: "1",
});

/**
 * The local image as it is now, as one digest: of its configuration and its NVRAM (their SHA-256), and of its
 * disk's size and time of last change. Measured from the files Tart keeps for it; the image is never run, so an
 * image that was replaced, re-cloned, started or resized reads differently. Null when it cannot be read.
 * It is the worker's own digest of the LOCAL image, not the registry's digest of what it was cloned from.
 */
export async function measureImageDigest(runner: CommandRunner, config: Pick<MacosConfig, "tartHome" | "image">): Promise<string | null> {
  const at = join(config.tartHome, "vms", config.image);
  const hashed = await runner.run(["shasum", "-a", "256", join(at, "config.json"), join(at, "nvram.bin")]);
  if (hashed.exitCode !== 0) return null;
  const hashes = hashed.stdout.split("\n").map((line) => /^([0-9a-f]{64})\s/.exec(line)?.[1]).filter((hash): hash is string => hash !== undefined);
  if (hashes.length !== 2) return null;
  const disk = await runner.run(["stat", "-f", "%z.%m", join(at, "disk.img")]);
  const shape = disk.stdout.trim();
  if (disk.exitCode !== 0 || !/^\d+\.\d+$/.test(shape)) return null;
  return `sha256:${createHash("sha256").update(`${hashes[0]}\n${hashes[1]}\n${shape}\n`).digest("hex")}`;
}

// ── The guests' ledger ───────────────────────────────────────────────────────────────────────

export const GUEST_PREFIX = "running-man-";
export const PROBE_PREFIX = "running-man-probe-";
export const guestName = (runnerId: string) => `${GUEST_PREFIX}${runnerId}`;
/** The runner a guest's name carries; null for a name that is not one a runner's guest has. */
export const runnerOfGuest = (vmName: string): string | null => {
  const id = vmName.startsWith(GUEST_PREFIX) ? vmName.slice(GUEST_PREFIX.length) : "";
  return RUNNER_ID_PATTERN.test(id) ? id : null;
};

export interface LedgerEntry {
  vmName: string;
  /** Null for a probe guest, which is no runner's. */
  runnerId: string | null;
  hostId: string | null;
  createdAt: number;
  /** When `tart run` was started for it; null for a clone that never was. */
  startedAt: number | null;
}

export const ledgerPath = (home: string) => join(directory(home), "vms.json");

/**
 * The worker's record of the guests it made: an entry is written BEFORE `tart clone` and by nothing else, and
 * taken away after `tart delete` succeeded. A guest without an entry is not the worker's, whatever it is called.
 * An unreadable ledger is never an empty one: `read` then answers null, and nothing is listed, removed or confirmed.
 */
export interface Ledger {
  read(): Promise<LedgerEntry[] | null>;
  add(entry: LedgerEntry): Promise<void>;
  started(vmName: string, at: number): Promise<void>;
  remove(vmName: string): Promise<void>;
}

function parseLedger(value: unknown): LedgerEntry[] | null {
  const entries = (value as { vms?: unknown } | null)?.vms;
  if (!Array.isArray(entries)) return null;
  const out: LedgerEntry[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.vmName !== "string" || !e.vmName.startsWith(GUEST_PREFIX)) return null;
    const runnerId = typeof e.runnerId === "string" ? e.runnerId : null;
    // The name must be the one the entry's runner has, exactly: a name alone is never ownership.
    if (runnerId !== null ? e.vmName !== guestName(runnerId) || !RUNNER_ID_PATTERN.test(runnerId) : !/^running-man-probe-[a-z0-9]{1,20}$/.test(e.vmName)) return null;
    out.push({
      vmName: e.vmName,
      runnerId,
      hostId: typeof e.hostId === "string" ? e.hostId : null,
      createdAt: typeof e.createdAt === "number" ? e.createdAt : 0,
      startedAt: typeof e.startedAt === "number" ? e.startedAt : null,
    });
  }
  return out;
}

export function createLedger(home: string): Ledger {
  const path = ledgerPath(home);
  /** One change at a time: two launches write the same file. */
  let last: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<LedgerEntry[] | null> => {
    let stored: unknown;
    try {
      stored = await readJson<unknown>(path);
    } catch {
      return null;
    }
    return stored === null ? [] : parseLedger(stored);
  };
  const change = (apply: (entries: LedgerEntry[]) => LedgerEntry[]): Promise<void> => {
    const next = last.then(async () => {
      const entries = await read();
      if (entries === null) throw new Error(`${path} cannot be read, so no guest can be recorded in it. Look at it, or move it away, on this Mac.`);
      await writePrivate(home, path, { vms: apply(entries) });
    });
    last = next.catch(() => {});
    return next;
  };
  return {
    read: () => last.then(read),
    add: (entry) => change((entries) => [...entries.filter((other) => other.vmName !== entry.vmName), entry]),
    started: (vmName, at) => change((entries) => entries.map((entry) => (entry.vmName === vmName ? { ...entry, startedAt: at } : entry))),
    remove: (vmName) => change((entries) => entries.filter((entry) => entry.vmName !== vmName)),
  };
}
