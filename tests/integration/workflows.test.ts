import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { DEFAULT_VARIABLE_NAME } from "../../shared/cloud";
import { containsLabels } from "../../shared/cloud";
import { labelsOf, LINUX_ARM64, LINUX_X64 } from "../../shared/offerings";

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

  test("the switch workflow reads the variable with the own-runner labels as its fallback, and asserts nothing about where it ran", () => {
    const text = readFileSync(join(directory, "running-man-switch.yml"), "utf8");
    const workflow = Bun.YAML.parse(text) as unknown as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, { "runs-on": string; steps: { uses?: string; run?: string }[] }> };
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({});
    const jobs = Object.values(workflow.jobs);
    expect(jobs).toHaveLength(1);
    const line = jobs[0]!["runs-on"];
    const match = /^\$\{\{ fromJSON\(vars\.([A-Z_][A-Z0-9_]*) \|\| '(.*)'\) \}\}$/.exec(line);
    expect(match).not.toBeNull();
    expect(match![1]).toBe(DEFAULT_VARIABLE_NAME);
    // The fallback is the workflow's own choice among own targets: every label of it is one a runner of the
    // default deployment label registers with, on an ARM64 host; and no x64 host's runner carries them all.
    const fallback = JSON.parse(match![2]!) as string[];
    expect(fallback).toEqual(["self-hosted", "linux", "ARM64", "running-man-mac"]);
    expect(containsLabels(labelsOf(LINUX_ARM64, "running-man-mac"), fallback)).toBe(true);
    expect(containsLabels(labelsOf(LINUX_X64, "running-man-mac"), fallback)).toBe(false);
    const script = jobs[0]!.steps.map((step) => step.run ?? "").join("\n");
    for (const name of ["RUNNER_NAME", "RUNNER_OS", "RUNNER_ARCH", "RUNNER_ENVIRONMENT", "uname -s) $(uname -m"]) expect(script).toContain(name);
    // A destination may be another architecture: the job prints, and tests nothing.
    expect(script).not.toMatch(/\btest\b|\[\[|exit 1/);
    expect(jobs[0]!.steps.every((step) => step.uses === undefined)).toBe(true);
  });
});
