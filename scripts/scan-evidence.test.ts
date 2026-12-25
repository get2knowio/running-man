import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { scan } from "./scan-evidence";

describe("evidence scan", () => {
  test("finds a credential anywhere under a folder, and says only where", () => {
    const dir = mkdtempSync(join(tmpdir(), "rm-scan-"));
    mkdirSync(join(dir, "logs"));
    writeFileSync(join(dir, "report.md"), `# Report\n\n${"-".repeat(120)}\nnothing here\n`);
    writeFileSync(join(dir, "logs", "worker.log"), `ok\ntoken rmh_${"a".repeat(43)}\n`);
    const result = scan([dir]);
    expect(result.files).toBe(2);
    expect(result.findings).toEqual([{ path: join(dir, "logs", "worker.log"), line: 2 }]);
  });
});
