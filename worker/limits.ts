/**
 * The most runners this Mac will host at once, set on the Mac by its owner and
 * by nothing else (FR-012). `~/.config/running-man/limits.json`.
 */
import { readFile } from "fs/promises";
import { join } from "path";
import { DEFAULT_SLOTS, isSlotCount, MAX_SLOTS } from "../shared/capacity";
import { parseOffering } from "../shared/offerings";
import { directory, writePrivate } from "./state";

export const limitPath = (home: string) => join(directory(home), "limits.json");

export interface Limit {
  maxRunners: number;
  /**
   * A maximum of one kind of runner's own, by offering key (013 FR-029): absent for a kind that has none, which
   * then has whatever the host maximum leaves it — as every kind had before there was this.
   */
  offerings?: Record<string, number>;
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
    const stored = JSON.parse(text) as { maxRunners?: unknown; offerings?: unknown } | null;
    const value = stored?.maxRunners;
    const offerings = offeringLimits(stored?.offerings);
    if (isSlotCount(value)) return { maxRunners: value, ...(offerings ? { offerings } : {}) };
  } catch {
    // Reported below.
  }
  return { maxRunners: DEFAULT_SLOTS, warning: `${path} does not hold a whole number from 1 to 8; allowing ${DEFAULT_SLOTS} runner.` };
}

/** Only whole numbers from 0 to 8 under keys shaped as offerings are: anything else in the file is not a limit. */
function offeringLimits(input: unknown): Record<string, number> | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(input)) {
    if (parseOffering(key) && Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_SLOTS) out[key] = value as number;
  }
  return Object.keys(out).length ? out : null;
}

/** The host maximum. A kind's own maximum, where one is stored, is kept as it is. */
export async function writeLimit(home: string, maxRunners: number): Promise<void> {
  if (!isSlotCount(maxRunners)) throw new Error("The limit is a whole number from 1 to 8.");
  const { offerings } = await readLimit(home);
  await writePrivate(home, limitPath(home), { maxRunners, ...(offerings ? { offerings } : {}) });
}

/** The maximum of one kind of runner alone; `null` takes it away again. The host maximum is kept as it is. */
export async function writeOfferingLimit(home: string, offering: string, max: number | null): Promise<void> {
  if (!parseOffering(offering)) throw new Error("That is not a kind of runner.");
  if (max !== null && !(Number.isInteger(max) && max >= 0 && max <= MAX_SLOTS)) throw new Error("The limit of a kind is a whole number from 0 to 8.");
  const current = await readLimit(home);
  const offerings = { ...(current.offerings ?? {}) };
  if (max === null) delete offerings[offering];
  else offerings[offering] = max;
  await writePrivate(home, limitPath(home), { maxRunners: current.maxRunners, ...(Object.keys(offerings).length ? { offerings } : {}) });
}
