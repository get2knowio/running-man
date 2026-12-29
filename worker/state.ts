/** `~/.config/running-man/worker.json` (on Linux under `$XDG_CONFIG_HOME` when that is set), readable only by its owner. */
import { Database } from "bun:sqlite";
import { chmod, mkdir, readFile, rm, writeFile, rename } from "fs/promises";
import { join } from "path";
import { parseIsolation, type Isolation } from "../shared/isolation";

export interface WorkerState {
  url: string;
  hostId: string;
  /** Present only with `tokenStore: "file"`, or left by a version before 0.4.0. */
  token?: string;
  caCertPath?: string;
  tokenStore?: "keychain" | "file";
}

export interface LastContact {
  at: number;
  ok: boolean;
  message: string;
}

/** Where a home's configuration is, when it is not `~/.config`: `$XDG_CONFIG_HOME` on Linux. */
const configHomes = new Map<string, string>();

/** An absolute `$XDG_CONFIG_HOME` holds the state; anything else leaves it under `~/.config`, as the specification says. */
export function useConfigHome(home: string, configHome: string | undefined): void {
  if (configHome && configHome.startsWith("/")) configHomes.set(home, configHome);
  else configHomes.delete(home);
}

export const directory = (home: string) => join(configHomes.get(home) ?? join(home, ".config"), "running-man");
export const statePath = (home: string) => join(directory(home), "worker.json");
/** What each launch method was last seen to hold: runner ids by method name. No secret, nothing of a job. */
export const heldPath = (home: string) => join(directory(home), "held.json");
const contactPath = (home: string) => join(directory(home), "last-contact.json");

export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function writePrivate(home: string, path: string, value: unknown): Promise<void> {
  await mkdir(directory(home), { recursive: true, mode: 0o700 });
  // Renamed into place: `run` reads these files while other commands write them,
  // and a half-written limit would read as 1 and lower the capacity for good.
  const partial = `${path}.${process.pid}.tmp`;
  await writeFile(partial, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  // `mode` only applies when the file is created.
  await chmod(partial, 0o600);
  await rename(partial, path);
}

export const loadState = (home: string) => readJson<WorkerState>(statePath(home));
export const saveState = (home: string, state: WorkerState) => writePrivate(home, statePath(home), state);
export const loadLastContact = (home: string) => readJson<LastContact>(contactPath(home));
export const saveLastContact = (home: string, contact: LastContact) => writePrivate(home, contactPath(home), contact);

/**
 * Held for as long as `run` lasts, because a second one would remove the first
 * one's container as a leftover. SQLite's file lock ends with the process, so
 * a crash leaves nothing stale. Null when it is already held.
 */
export async function acquireRunLock(home: string): Promise<{ release(): void } | null> {
  await mkdir(directory(home), { recursive: true, mode: 0o700 });
  const db = new Database(join(directory(home), "run.lock"));
  try {
    db.run("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if ((error as { code?: string }).code === "SQLITE_BUSY") return null;
    throw error;
  }
  return { release: () => db.close() };
}

const reconciliationPath = (home: string) => join(directory(home), "last-reconciliation.json");
export const loadLastReconciliation = (home: string) => readJson<{ at: number; cause: string }>(reconciliationPath(home));
export const saveLastReconciliation = (home: string, value: { at: number; cause: string }) =>
  writePrivate(home, reconciliationPath(home), value);

/** The latest isolation measurement, for `limit` and `status`. About this Mac, not about a pairing. */
export interface LastIsolation extends Isolation {
  at: number;
}
const isolationPath = (home: string) => join(directory(home), "isolation.json");
export async function loadLastIsolation(home: string): Promise<LastIsolation | null> {
  const stored = await readJson<LastIsolation>(isolationPath(home)).catch(() => null);
  const parsed = parseIsolation(stored);
  return parsed && typeof stored?.at === "number" ? { ...parsed, at: stored.at } : null;
}
export const saveLastIsolation = (home: string, value: LastIsolation) => writePrivate(home, isolationPath(home), value);

export async function deleteState(home: string): Promise<void> {
  for (const path of [statePath(home), contactPath(home), reconciliationPath(home), join(directory(home), "journal.json")]) {
    await rm(path, { force: true });
  }
}
