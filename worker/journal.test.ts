import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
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
    const journal = await createJournal(dir, (line) => lines.push(line));
    await journal.append("rnr_keep", { type: "container_exited", exitCode: 1 }, 1);
    await journal.append("rnr_drop", { type: "container_started", containerId: "c1" }, 2);
    for (let i = 0; i < MAX_JOURNAL - 1; i++) await journal.append(`rnr_${i}`, { type: "cleanup", containerRemoved: true }, i + 3);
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
