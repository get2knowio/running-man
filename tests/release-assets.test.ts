/**
 * The worker binaries a release carries (#72): every file the build script writes is checksummed and
 * uploaded by the publish workflow, and the x64 worker is also built for CPUs without AVX2.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const scripts: Record<string, string> = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
const publish = readFileSync(join(root, ".github/workflows/publish.yml"), "utf8");
const built = [...`${scripts["build:worker:darwin"]} ${scripts["build:worker:linux"]}`.matchAll(/--target=(\S+) worker\/main\.ts --outfile dist\/(\S+)/g)].map(
  (match) => ({ target: match[1]!, file: match[2]! })
);

describe("the worker binaries of a release", () => {
  test("the x64 worker is built twice: for AVX2, and as a baseline for any x86-64 CPU", () => {
    expect(built).toEqual([
      { target: "bun-darwin-arm64", file: "running-man-worker" },
      { target: "bun-linux-x64", file: "running-man-worker-linux-x64" },
      { target: "bun-linux-x64-baseline", file: "running-man-worker-linux-x64-baseline" },
      { target: "bun-linux-arm64", file: "running-man-worker-linux-arm64" },
    ]);
    expect(scripts["build:worker"]).toBe("bun run build:worker:darwin && bun run build:worker:linux");
  });

  test("every binary the build writes is in SHA256SUMS and among the uploaded assets, and nothing else is", () => {
    const names = built.map((entry) => entry.file);
    const summed = publish.match(/sha256sum (.+) > SHA256SUMS/)![1]!.split(/\s+/);
    expect(summed).toEqual(names);
    const upload = publish.slice(publish.indexOf('gh release upload "$TAG"'), publish.indexOf("--clobber"));
    const uploaded = [...upload.matchAll(/dist\/(\S+)/g)].map((match) => match[1]!);
    expect(uploaded).toEqual([...names, "SHA256SUMS"]);
  });

  test("the guides name the baseline build and how to tell which one a machine needs", () => {
    for (const guide of ["docs/linux-worker.md", "docs/hosts.md"]) {
      const text = readFileSync(join(root, guide), "utf8");
      expect(text).toContain("running-man-worker-linux-x64-baseline");
      expect(text).toContain("grep -c avx2 /proc/cpuinfo");
    }
    expect(readFileSync(join(root, "docs/releasing.md"), "utf8")).toContain("| `running-man-worker-linux-x64-baseline` |");
  });
});
