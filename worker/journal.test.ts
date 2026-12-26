import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { MAX_JOURNAL } from "../shared/protocol";
import { createJournal, journalPath } from "./journal";

const home = () => mkdtempSync(join(tmpdir(), "rm-journal-"));

describe("journal", () => {
  test("survives a restart and forgets only what was delivered", async () => {
    const dir = home();
    const first = await createJournal(dir);
    const exit = await first.append("rnr_a", { type: "container_exited", exitCode: 0 }, 1);
    await first.append("rnr_a", { type: "cleanup", containerRemoved: true }, 2);
    expect(statSync(journalPath(dir)).mode & 0o777).toBe(0o600);
    const second = await createJournal(dir);
    expect(second.entries()).toHaveLength(2);
    await second.remove(second.entries()[0]!);
    await second.remove(exit);
    expect((await createJournal(dir)).entries().map((e) => e.event.type)).toEqual(["cleanup"]);
  });

  test("scrubs free text before it is written", async () => {
    const dir = home();
    const journal = await createJournal(dir);
    const token = `rmh_${"a".repeat(43)}`;
    await journal.append("rnr_a", { type: "start_failed", reason: `refused ${token} ghs_${"b".repeat(36)}` }, 1);
    const written = readFileSync(journalPath(dir), "utf8");
    expect(written).not.toContain(token);
    expect(written).not.toContain("b".repeat(36));
    expect(written).not.toMatch(/jitConfig|"token"/);
  });

  test("is bounded, dropping container_started first and saying so", async () => {
    const dir = home();
    const lines: string[] = [];
    // Full but for one, as an earlier process left it: written once, not entry by entry.
    const kept = [
      { runnerId: "rnr_keep", event: { type: "container_exited", exitCode: 1 }, at: 1 },
      { runnerId: "rnr_drop", event: { type: "container_started", containerId: "c1" }, at: 2 },
      ...Array.from({ length: MAX_JOURNAL - 2 }, (_, i) => ({ runnerId: `rnr_${i}`, event: { type: "cleanup", containerRemoved: true }, at: i + 3 })),
    ];
    mkdirSync(dirname(journalPath(dir)), { recursive: true });
    writeFileSync(journalPath(dir), JSON.stringify(kept));
    const journal = await createJournal(dir, (line) => lines.push(line));
    expect(journal.entries()).toHaveLength(MAX_JOURNAL);
    expect(lines).toEqual([]);
    await journal.append("rnr_last", { type: "cleanup", containerRemoved: true }, MAX_JOURNAL + 3);
    expect(journal.entries()).toHaveLength(MAX_JOURNAL);
    expect(journal.entries().map((e) => e.runnerId)).toContain("rnr_keep");
    expect(journal.entries().map((e) => e.runnerId)).not.toContain("rnr_drop");
    expect(lines.join("\n")).toContain("rnr_drop");
  });

  test("starts empty, and says so, when the file is unreadable", async () => {
    const dir = home();
    await (await createJournal(dir)).append("rnr_a", { type: "cleanup", containerRemoved: true }, 1);
    writeFileSync(journalPath(dir), "not json");
    const lines: string[] = [];
    expect((await createJournal(dir, (line) => lines.push(line))).entries()).toEqual([]);
    expect(lines.join("\n")).toContain("empty journal");
  });
});
