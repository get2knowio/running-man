/**
 * What the Mac's owner recorded when they turned macOS guests on, and the worker's record of the guests it made
 * (specs/005-macos-jobs: research R9, data-model.md §3, contracts/ownership.md §2a). Two private files in the
 * worker's own state directory. Neither holds a secret, and neither is ever sent to the server.
 */
import { createHash } from "crypto";
import { mkdir, open, rm, stat } from "fs/promises";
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

/**
 * The system's own programs this kind runs on the Mac, each by its absolute path: none is looked for on a PATH,
 * so none can be another program of the same name that somebody put in front.
 */
export const SHASUM = "/usr/bin/shasum";
export const STAT = "/usr/bin/stat";
export const DF = "/bin/df";
export const TAIL = "/usr/bin/tail";
export const TEST = "/bin/test";
export const SYSCTL = "/usr/sbin/sysctl";
export const SH = "/bin/sh";

/** What of the worker's own environment `tart` is given: who it runs as and where that account keeps its files. Nothing else of it. */
const LENT = ["HOME", "USER", "LOGNAME", "TMPDIR"] as const;

/**
 * The WHOLE environment of every `tart` call (it is given with `envOnly`): Softnet's directory first on the PATH,
 * then the system's; where Tart keeps its machines, as it was recorded — so that the directory the image is
 * measured in is the one Tart clones from; and the four variables that say whose account this is. Nothing else
 * the worker was started with reaches `tart`.
 */
export const tartEnv = (config: Pick<MacosConfig, "softnetDir" | "tartHome">, own: Record<string, string | undefined> = {}): Record<string, string> => {
  const env: Record<string, string> = {
    PATH: [...new Set([config.softnetDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":"),
    TART_HOME: config.tartHome,
    TART_NO_AUTO_PRUNE: "1",
  };
  for (const name of LENT) if (own[name]) env[name] = own[name]!;
  return env;
};

/** The first and the last MiB of a file, each as a SHA-256. A constant text; the file is its one argument. */
export const DISK_ENDS = '/usr/bin/head -c 1048576 "$1" | /usr/bin/shasum -a 256 && /usr/bin/tail -c 1048576 "$1" | /usr/bin/shasum -a 256';

const hashesOf = (stdout: string): string[] =>
  stdout
    .split("\n")
    .map((line) => /^([0-9a-f]{64})(\s|$)/.exec(line)?.[1])
    .filter((hash): hash is string => hash !== undefined);

/**
 * The local image as it is now, as one fingerprint. EXACTLY what goes into it: the SHA-256 of its `config.json`
 * and of its `nvram.bin`; its disk's size and time of last change (`stat`); and the SHA-256 of the first and of
 * the last MiB of the disk (its partition tables). The rest of the disk is NOT read: that would be tens of GB at
 * every look, and this is looked at before every guest. So it notices an image that was replaced, re-cloned,
 * started or resized, and does not notice one whose disk was changed in the middle and given back its old time
 * of change. It is the worker's own fingerprint of the LOCAL image, not the registry's digest of what it was
 * cloned from. Null when any part cannot be read. Cost: four small programs and 2 MiB read.
 */
export async function measureImageDigest(runner: CommandRunner, config: Pick<MacosConfig, "tartHome" | "image">): Promise<string | null> {
  const at = join(config.tartHome, "vms", config.image);
  const hashed = await runner.run([SHASUM, "-a", "256", join(at, "config.json"), join(at, "nvram.bin")]);
  if (hashed.exitCode !== 0) return null;
  const hashes = hashesOf(hashed.stdout);
  if (hashes.length !== 2) return null;
  const disk = await runner.run([STAT, "-f", "%z.%m", join(at, "disk.img")]);
  const shape = disk.stdout.trim();
  if (disk.exitCode !== 0 || !/^\d+\.\d+$/.test(shape)) return null;
  const ends = await runner.run([SH, "-c", DISK_ENDS, "sh", join(at, "disk.img")]);
  const endHashes = ends.exitCode === 0 ? hashesOf(ends.stdout) : [];
  if (endHashes.length !== 2) return null;
  return `sha256:${createHash("sha256").update(`${hashes[0]}\n${hashes[1]}\n${shape}\n${endHashes[0]}\n${endHashes[1]}\n`).digest("hex")}`;
}

/** The softnet program as it is now, as the SHA-256 of its file: read, never run. Null when it cannot be read. */
export async function measureSoftnet(runner: CommandRunner, config: Pick<MacosConfig, "softnetDir">): Promise<string | null> {
  const hashed = await runner.run([SHASUM, "-a", "256", join(config.softnetDir, "softnet")]);
  const hashes = hashed.exitCode === 0 ? hashesOf(hashed.stdout) : [];
  return hashes.length === 1 ? hashes[0]! : null;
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
 *
 * It is written by more than one process — the worker's service, and `macos status --probe` typed by the owner —
 * so every change is made under a lock file beside it, taken exclusively: read, changed and written as one step
 * that no other process's step can fall into.
 *
 * The owner's commands that change what guests are made FROM, or whether any is (`macos image <name>`,
 * `macos disable`), decide and write under that same lock (`exclusively`): while one of them looks at the record
 * and writes, no process records a guest; and a process that records one just after looks again at what
 * `macos enable` recorded before it makes anything (tart-vm.ts), so no guest is made from what was just replaced.
 */
export interface Ledger {
  read(): Promise<LedgerEntry[] | null>;
  /**
   * Records a guest that is about to be made. With `unless`, only where that is false of what is recorded at
   * that very moment (decided and written under the same lock); false when it was not recorded for that reason.
   */
  add(entry: LedgerEntry, unless?: (entries: LedgerEntry[]) => boolean): Promise<boolean>;
  started(vmName: string, at: number): Promise<void>;
  remove(vmName: string): Promise<void>;
  /**
   * Runs `step` while this process holds the lock, with what is recorded at that moment (null: unreadable). No
   * process records or forgets a guest until it has ended. For a short step that changes the worker's OWN files
   * only: it must not call this ledger again (it would wait for itself), nor anything slow — a lock that is held
   * longer than its bound is taken for one a dead process left.
   */
  exclusively<T>(step: (entries: LedgerEntry[] | null) => Promise<T>): Promise<T>;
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

/** A lock nobody has touched for this long was left by a process that died while it held it. */
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

/** Holds the lock file while `step` runs. Taken by creating it exclusively; given back by removing it. */
async function locked<T>(lock: string, step: () => Promise<T>): Promise<T> {
  const begun = Date.now();
  for (;;) {
    try {
      await (await open(lock, "wx", 0o600)).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const age = await stat(lock).then((found) => Date.now() - found.mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await rm(lock, { force: true });
      else if (Date.now() - begun > LOCK_WAIT_MS) throw new Error(`${lock} is held by another process, so the record of this Mac's guests could not be changed.`);
      else await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  try {
    return await step();
  } finally {
    await rm(lock, { force: true });
  }
}

export function createLedger(home: string): Ledger {
  const path = ledgerPath(home);
  /** One change at a time within this process; the lock file is for the others. */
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
  const change = (apply: (entries: LedgerEntry[]) => LedgerEntry[] | null): Promise<boolean> => {
    const next = last.then(async () => {
      await mkdir(directory(home), { recursive: true, mode: 0o700 });
      return locked(`${path}.lock`, async () => {
        const entries = await read();
        if (entries === null) throw new Error(`${path} cannot be read, so no guest can be recorded in it. Look at it, or move it away, on this Mac.`);
        const changed = apply(entries);
        if (changed === null) return false;
        await writePrivate(home, path, { vms: changed });
        return true;
      });
    });
    last = next.catch(() => {});
    return next;
  };
  return {
    read: () => last.then(read),
    add: (entry, unless) => change((entries) => (unless?.(entries) ? null : [...entries.filter((other) => other.vmName !== entry.vmName), entry])),
    started: (vmName, at) => change((entries) => entries.map((entry) => (entry.vmName === vmName ? { ...entry, startedAt: at } : entry))).then(() => {}),
    remove: (vmName) => change((entries) => entries.filter((entry) => entry.vmName !== vmName)).then(() => {}),
    exclusively<T>(step: (entries: LedgerEntry[] | null) => Promise<T>): Promise<T> {
      const next = last.then(async () => {
        await mkdir(directory(home), { recursive: true, mode: 0o700 });
        return locked(`${path}.lock`, async () => step(await read()));
      });
      last = next.catch(() => {});
      return next;
    },
  };
}
