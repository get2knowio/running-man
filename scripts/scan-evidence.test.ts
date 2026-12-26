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

  test.each([
    ["host token", `rmh_${"a".repeat(43)}`],
    ["pairing token", `rmpair1.${"a".repeat(30)}`],
    ["installation token", `ghs_${"a".repeat(36)}`],
    ["personal token", `github_pat_${"a".repeat(40)}`],
    ["bearer header", `Authorization: Bearer ${"a".repeat(43)}`],
    ["launch configuration", Buffer.from("x".repeat(300)).toString("base64")],
    ["private key", "-----BEGIN RSA PRIVATE KEY-----"],
  ])("the command fails on a %s, naming the place and not the value", (_, secret) => {
    const dir = mkdtempSync(join(tmpdir(), "rm-canary-"));
    const run = () => {
      const done = Bun.spawnSync(["bun", join(import.meta.dir, "scan-evidence.ts"), dir]);
      return { code: done.exitCode, text: done.stdout.toString() + done.stderr.toString() };
    };
    writeFileSync(join(dir, "export.json"), JSON.stringify({ runner: "rm-mac-abc123" }));
    expect(run().code).toBe(0);
    writeFileSync(join(dir, "export.json"), JSON.stringify({ detail: `said ${secret} here` }));
    const { code, text } = run();
    expect(code).toBe(1);
    expect(text).toContain("export.json:1: looks like a credential");
    expect(text).not.toContain(secret);
  });
});
