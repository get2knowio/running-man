/**
 * Rules of the repository that are held by reading its files: deferred work is an issue and never a
 * note in the code; the hard rule about engines and hypervisors reads as the owner approved it; the
 * guides keep the two sections workflow authors are sent to.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

/** Every file below a directory, as paths from the repository's root. Dependencies and build output are not ours. */
function filesUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : filesUnder(path);
    return /\.(ts|tsx|js|mjs|cjs|sh|css|html|json|ya?ml)$/.test(entry.name) ? [path] : [];
  });
}

describe("deferred work is an issue, never a note in the code", () => {
  test("no file of the server, the shared code, the worker, the dashboard or the scripts holds an inline deferral", () => {
    const files = ["src", "shared", "worker", "frontend/src", "scripts"].flatMap(filesUnder);
    expect(files.length).toBeGreaterThan(300);
    // Built from parts, so that this file does not hold one either.
    const marks = new RegExp(`\\b(${["TO" + "DO", "FIX" + "ME", "X" + "XX", "HA" + "CK"].join("|")})\\b`);
    expect(files.filter((file) => marks.test(read(file)))).toEqual([]);
  });
});

describe("the hard rule about engines and hypervisors (owner, 2026-12-31)", () => {
  test("CLAUDE.md carries the approved sentence, and the sentence it replaced is gone", () => {
    const rules = read("CLAUDE.md");
    expect(rules).toContain("- The server never talks to a container engine or a hypervisor. Only workers run containers or virtual machines.");
    expect(rules).not.toMatch(/Only the Mac worker runs/);
  });

  test("the documents that state the rule say hypervisor too", () => {
    for (const path of ["README.md", "SECURITY.md", "docs/hosts.md", "docs/linux-worker.md", "docs/deploy/standalone.md"]) {
      expect([path, /container engine or (a )?hypervisor/.test(flat(read(path)))]).toEqual([path, true]);
    }
  });
});

describe("the sections a workflow author is sent to", () => {
  const guide = read("docs/operator-guide.md");
  const section = (heading: string) => {
    const from = guide.indexOf(`\n### ${heading}\n`);
    expect([heading, from >= 0]).toEqual([heading, true]);
    const rest = guide.slice(from + 1);
    const end = rest.slice(4).search(/\n#{2,3} /);
    return flat(end === -1 ? rest : rest.slice(0, end + 4));
  };

  test("which kind a job that builds container images needs: none on a container runner, the engine kind on a Mac, issues for Linux", () => {
    const text = section("Jobs that need a container engine");
    expect(text).toMatch(/no engine socket and is never started privileged/);
    expect(text).toContain("runs-on: [self-hosted, linux-sandbox, ARM64]");
    expect(text).toMatch(/not validated live/);
    for (const issue of ["#150", "#243", "#149"]) expect([issue, text.includes(`issue ${issue}`)]).toEqual([issue, true]);
    // The guides that send a reader here name the anchor GitHub makes of the heading.
    for (const path of ["docs/mac-worker.md", "docs/linux-worker.md", "docs/engine-runners.md"]) {
      expect([path, read(path).includes("operator-guide.md#jobs-that-need-a-container-engine")]).toEqual([path, true]);
    }
  });

  test("memory: what a limit does and does not change, how it shows, and that Running Man sets no memory variable", () => {
    const text = section("Jobs that size themselves from memory");
    expect(text).toMatch(/the kernel kills processes in that container/);
    expect(text).toMatch(/still sees the memory of the whole container engine/);
    expect(text).toMatch(/exit code 137/);
    expect(text).toMatch(/Running Man sets no memory variable/);
    for (const path of ["docs/mac-worker.md", "docs/linux-worker.md"]) {
      expect([path, read(path).includes("operator-guide.md#jobs-that-size-themselves-from-memory")]).toEqual([path, true]);
    }
    // And the code agrees: nothing in the server, the shared code or the worker sets a shared memory variable.
    const sources = ["src", "shared", "worker"].flatMap(filesUnder).filter((file) => !/\.test\.tsx?$/.test(file));
    // As a quoted name, which is how a variable is set; a comment that says why it is not set is allowed.
    const shared = new RegExp(`["'](${["NODE_" + "OPTIONS", "JAVA_TOOL_" + "OPTIONS", "GOMEM" + "LIMIT"].join("|")})["'=]`);
    expect(sources.filter((file) => shared.test(read(file)))).toEqual([]);
  });

  test("sleep is said as unmeasured, with how to keep a serving Mac awake", () => {
    const mac = read("docs/mac-worker.md");
    expect(mac).toContain("\n### Keep a serving Mac awake\n");
    const text = flat(mac.slice(mac.indexOf("### Keep a serving Mac awake")));
    expect(text).toMatch(/What sleep does to a job is unmeasured/);
    expect(text).toMatch(/caffeinate -is/);
    expect(text).toMatch(/Running Man does not change the Mac's sleep or power settings/);
    expect(read("docs/engine-runners.md")).toContain("mac-worker.md#keep-a-serving-mac-awake");
    expect(guide).toContain("mac-worker.md#keep-a-serving-mac-awake");
  });
});
