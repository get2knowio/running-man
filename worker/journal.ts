/**
 * Outcomes the server must learn, kept until it has (FR-007):
 * `~/.config/running-man/journal.json`. Ids, event types, exit codes and short
 * scrubbed details; never a launch configuration or the host token.
 */
import { join } from "path";
import { MAX_JOURNAL, type JournalEntry, type RunnerEventReport } from "../shared/protocol";
import { scrubText } from "../shared/scrub";
import { directory, readJson, writePrivate } from "./state";

export const journalPath = (home: string) => join(directory(home), "journal.json");

export interface Journal {
  /** Kept before the first attempt at delivery. */
  append(runnerId: string, event: RunnerEventReport, at: number): Promise<JournalEntry>;
  /** The server has it, or will never take it. */
  remove(entry: JournalEntry): Promise<void>;
  entries(): JournalEntry[];
}

function scrubbed(event: RunnerEventReport): RunnerEventReport {
  if (event.type === "start_failed") return { ...event, reason: scrubText(event.reason) };
  if (event.type === "cleanup" && event.detail) return { ...event, detail: scrubText(event.detail) };
  return event;
}

export async function createJournal(home: string, log: (line: string) => void = () => {}): Promise<Journal> {
  const path = journalPath(home);
  let held: JournalEntry[] = [];
  try {
    const stored = await readJson<JournalEntry[]>(path);
    if (Array.isArray(stored)) held = stored.slice(-MAX_JOURNAL);
  } catch (error) {
    log(`Warning: ${error instanceof Error ? error.message : String(error)}. Starting an empty journal.`);
  }

  // One write at a time, each of what is held when its turn comes.
  let writing: Promise<void> = Promise.resolve();
  const save = () =>
    (writing = writing.then(() =>
      writePrivate(home, path, held).catch((error) => log(`Warning: could not save the journal: ${String(error)}`))
    ));

  return {
    async append(runnerId, event, at) {
      const entry = { runnerId, event: scrubbed(event), at };
      held.push(entry);
      while (held.length > MAX_JOURNAL) {
        const oldest = held.findIndex((e) => e.event.type === "container_started");
        const [dropped] = held.splice(Math.max(oldest, 0), 1);
        log(`Warning: too many undelivered outcomes; dropping ${dropped!.event.type} of ${dropped!.runnerId}.`);
      }
      await save();
      return entry;
    },
    async remove(entry) {
      const index = held.indexOf(entry);
      if (index === -1) return;
      held.splice(index, 1);
      await save();
    },
    entries: () => [...held],
  };
}
