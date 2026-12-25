import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { "runs-on": string[]; steps: { uses?: string; run?: string }[] }>;
}

const directory = join(import.meta.dir, "../../docs/proof-workflow");
const load = (name: string) => Bun.YAML.parse(readFileSync(join(directory, name), "utf8")) as Workflow;

describe("example workflows", () => {
  const names = ["running-man-arm64.yml", "running-man-long.yml", "running-man-build.yml", "running-man-fail.yml"];

  test.each(names)("%s is started by hand and targets only this pool's labels", (name) => {
    const workflow = load(name);
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    for (const job of Object.values(workflow.jobs)) {
      expect(job["runs-on"]).toEqual(["self-hosted", "linux", "ARM64", "running-man-mac"]);
    }
  });

  test("only the build may read the repository, and nothing may write", () => {
    for (const name of names) {
      expect(load(name).permissions).toEqual(name === "running-man-build.yml" ? { contents: "read" } : {});
    }
  });

  test("the build asserts the architecture of the machine and of what it built", () => {
    const script = load("running-man-build.yml").jobs.build!.steps.map((step) => step.run ?? "").join("\n");
    expect(script).toContain('test "$(uname -m)" = "aarch64"');
    expect(script).toContain('test "$machine" = "b700"');
    // The optional command reaches the shell as data, not as part of the script.
    expect(script).not.toContain("inputs.command");
  });
});
