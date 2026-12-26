/**
 * The most runners this Mac will host at once, set on the Mac by its owner and
 * by nothing else (FR-012). `~/.config/running-man/limits.json`.
 */
import { readFile } from "fs/promises";
import { join } from "path";
import { DEFAULT_SLOTS, isSlotCount } from "../shared/capacity";
import { directory, writePrivate } from "./state";

export const limitPath = (home: string) => join(directory(home), "limits.json");

export interface Limit {
  maxRunners: number;
  /** Why the file was not used. */
  warning?: string;
}

/** Absent, unreadable or out of range all read as 1: never more than was clearly asked for. */
export async function readLimit(home: string): Promise<Limit> {
  const path = limitPath(home);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { maxRunners: DEFAULT_SLOTS };
    return { maxRunners: DEFAULT_SLOTS, warning: `Could not read ${path}; allowing ${DEFAULT_SLOTS} runner.` };
  }
  try {
    const value = (JSON.parse(text) as { maxRunners?: unknown } | null)?.maxRunners;
    if (isSlotCount(value)) return { maxRunners: value };
  } catch {
    // Reported below.
  }
  return { maxRunners: DEFAULT_SLOTS, warning: `${path} does not hold a whole number from 1 to 8; allowing ${DEFAULT_SLOTS} runner.` };
}

export async function writeLimit(home: string, maxRunners: number): Promise<void> {
  if (!isSlotCount(maxRunners)) throw new Error("The limit is a whole number from 1 to 8.");
  await writePrivate(home, limitPath(home), { maxRunners });
}
