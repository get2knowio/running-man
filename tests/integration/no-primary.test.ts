/**
 * No repository is called "primary" to the operator any more (specs/014-whole-landscape, FR-016, T022): not on the
 * pages, not in what the API answers, not in the guides outside their upgrade notes. Where one repository still
 * has something to itself, the text says what ("the cloud switch is kept in …").
 *
 * What may still carry the word, and why, is listed here and nowhere else.
 */
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const files = (pattern: string, cwd: string) => [...new Glob(pattern).scanSync({ cwd: join(ROOT, cwd) })].map((path) => join(cwd, path)).sort();

/** Source with its comments taken out: what is left is code, and the text an operator can be shown. */
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");

/**
 * Not text for an operator: the style of the main button, the JSON fields that are still sent for a page loaded
 * before the upgrade (`primary: true`, `.primary`, `primary?: boolean`), the stored column and the code's own names.
 */
const NOT_TEXT = /button-primary|\bprimary\??:|\.primary\b|!?stored\.primary|\bprimary_installation_id\b|\bprimary(Ref|Offering|AppRef)\b|\b(is|sync)PrimaryTarget\b|\bconst primary\b|\b(\?|:) primary\b|\bprimary[,;)]|=== primary\b|!target \? primary|#primary-repository/g;

describe("the word primary is not said to the operator", () => {
  test("the pages: no text of the web app says it", () => {
    const found: string[] = [];
    for (const path of files("**/*.{ts,tsx}", "frontend/src")) {
      if (/\.test\.tsx?$/.test(path) || path.includes("/test/")) continue;
      withoutComments(read(path)).split("\n").forEach((line, index) => {
        if (/primary/i.test(line.replace(NOT_TEXT, ""))) found.push(`${path}:${index + 1}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });

  test("the server: no message, label or line it sends says it", () => {
    const found: string[] = [];
    for (const path of [...files("**/*.ts", "src"), ...files("**/*.ts", "shared")]) {
      if (/\.test\.ts$/.test(path) || path === "src/db/schema.ts" || path === "src/github/fake.ts") continue;
      // Text is what stands between quotes; the one error code that keeps its name is a code, not a sentence.
      const strings = withoutComments(read(path)).match(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
      for (const text of strings) {
        if (text === '"primary_repository"' || text === '"no_primary_repository"') continue;
        if (/primary/i.test(text.replace(/primary_installation_id/g, ""))) found.push(`${path}: ${text.slice(0, 160)}`);
      }
    }
    expect(found).toEqual([]);
  });

  test("the guides: only upgrade notes, which tell what earlier releases called it, say it", () => {
    const found: string[] = [];
    for (const path of ["README.md", "SECURITY.md", ...files("**/*.md", "docs")]) {
      let text = read(path);
      // The operator guide's chapter 10 is the upgrade notes; a deployment guide's are its "Upgrading to" sections.
      if (path === "docs/operator-guide.md") text = text.slice(0, text.indexOf("## 10. Upgrade")) + text.slice(text.indexOf("## 11. "));
      text = text.replace(/^#{2,3} Upgrading (to|from)[\s\S]*?(?=^#{2,3} |\s*$(?![\s\S]))/gm, "");
      text.split("\n").forEach((line, index) => {
        if (/primary/i.test(line)) found.push(`${path}:${index + 1}: ${line.trim()}`);
      });
    }
    expect(found).toEqual([]);
  });

  test("the upgrade notes say what became of it", () => {
    const guide = read("docs/operator-guide.md").replace(/\s+/g, " ");
    expect(guide).toContain("**Settings → Primary repository** is now **Settings → Where the cloud switch is kept**");
    expect(guide).toContain("Nothing changes in what is served or where runners register; only the page does.");
  });
});
