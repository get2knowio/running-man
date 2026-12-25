/**
 * Fails when anything under the given folders or files looks like a credential
 * (FR-034). Prints where, never what.
 *
 *   bun scripts/scan-evidence.ts <path>...
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { holdsSecret } from "../shared/scrub";

export interface Finding {
  path: string;
  line: number;
}

export function scan(paths: string[]): { files: number; findings: Finding[] } {
  const findings: Finding[] = [];
  let files = 0;
  const visit = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path).sort()) visit(join(path, entry));
      return;
    }
    files++;
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((text, index) => {
        if (holdsSecret(text)) findings.push({ path, line: index + 1 });
      });
  };
  for (const path of paths) visit(path);
  return { files, findings };
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    console.error("Usage: bun scripts/scan-evidence.ts <path>...");
    process.exit(2);
  }
  const { files, findings } = scan(paths);
  for (const { path, line } of findings) console.error(`${path}:${line}: looks like a credential`);
  console.log(`Scanned ${files} file(s): ${findings.length ? `${findings.length} finding(s)` : "clean"}.`);
  process.exit(findings.length ? 1 : 0);
}
