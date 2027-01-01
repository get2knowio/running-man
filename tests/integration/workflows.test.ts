import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { DEFAULT_VARIABLE_NAME } from "../../shared/cloud";
import { containsLabels } from "../../shared/cloud";
import { labelsOf, LINUX_ARM64, LINUX_ARM64_SBX, LINUX_X64, MACOS_ARM64_TART } from "../../shared/offerings";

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

describe("workflows for several hosts (008 contracts/labels.md §3)", () => {
  /** The two hosts of the reference setup: an ARM64 one and an x64 one, each with its own label. */
  const OWN = [labelsOf(LINUX_ARM64, "running-man-mac"), labelsOf(LINUX_X64, "running-man-2")];
  const servedBy = (labels: string[]) => OWN.map((set) => containsLabels(set, labels));

  test.each([
    ["running-man-x64.yml", ["self-hosted", "linux", "X64"], [false, true]],
    ["running-man-any.yml", ["self-hosted", "linux"], [true, true]],
    ["running-man-arm64.yml", ["self-hosted", "linux", "ARM64", "running-man-mac"], [true, false]],
  ] as Array<[string, string[], boolean[]]>)("%s parses, is started by hand, may do nothing, and names a row of the table", (name, runsOn, hosts) => {
    const workflow = load(name);
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({});
    const jobs = Object.values(workflow.jobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!["runs-on"]).toEqual(runsOn);
    // Which of the two hosts' runners carry every label it names.
    expect(servedBy(runsOn)).toEqual(hosts);
    // `[self-hosted]` alone would match runners Running Man did not start.
    expect(runsOn.length).toBeGreaterThan(1);
    const script = jobs[0]!.steps.map((step) => step.run ?? "").join("\n");
    expect(script).toContain("uname -s");
    expect(script).toContain("uname -m");
    expect(script).toContain("$RUNNER_ARCH");
  });

  test("the x64 proof asserts the architecture it ran on, and the any-host proof asserts none", () => {
    const script = (name: string) => Object.values(load(name).jobs)[0]!.steps.map((step) => step.run ?? "").join("\n");
    expect(script("running-man-x64.yml")).toContain('test "$(uname -m)" = "x86_64"');
    expect(script("running-man-x64.yml")).toContain('test "$RUNNER_ARCH" = "X64"');
    expect(script("running-man-any.yml")).not.toMatch(/test "\$\(uname -m\)"|test "\$RUNNER_ARCH"/);
  });

  test("one named host is reached by its own label alone, and by no other host's runners", () => {
    expect(servedBy(["self-hosted", "running-man-2"])).toEqual([false, true]);
    expect(servedBy(["self-hosted", "running-man-mac"])).toEqual([true, false]);
    // What nobody offers is served by nobody.
    expect(servedBy(["self-hosted", "macOS", "ARM64"])).toEqual([false, false]);
  });
});

describe("the two proofs for macOS guests (005, T042)", () => {
  interface Dispatched {
    on: { workflow_dispatch: { inputs?: Record<string, { description: string; required: boolean; type: string; default?: string }> } | null };
    permissions: Record<string, string>;
    jobs: Record<string, { "runs-on": string[]; "timeout-minutes": number; env?: Record<string, string>; steps: { name?: string; uses?: string; run?: string }[] }>;
  }
  const NAMES = ["running-man-macos.yml", "running-man-macos-isolation.yml"];
  const text = (name: string) => readFileSync(join(directory, name), "utf8");
  const parsed = (name: string) => Bun.YAML.parse(text(name)) as unknown as Dispatched;
  const script = (name: string) => Object.values(parsed(name).jobs)[0]!.steps.map((step) => step.run ?? "").join("\n");

  test.each(NAMES)("%s is started by hand, may do nothing, uses no action, and is given to macOS guests only", (name) => {
    const workflow = parsed(name);
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({});
    const jobs = Object.values(workflow.jobs);
    expect(jobs).toHaveLength(1);
    const asked = jobs[0]!["runs-on"];
    expect(asked).toEqual(["self-hosted", "macOS", "ARM64"]);
    expect(jobs[0]!["timeout-minutes"]).toBeLessThanOrEqual(10);
    expect(jobs[0]!.steps.every((step) => step.uses === undefined)).toBe(true);
    // Every macOS runner carries what it names, whatever the Mac's label; no container and no engine runner does.
    expect(containsLabels(labelsOf(MACOS_ARM64_TART, "running-man-mac", ["fleet"]), asked)).toBe(true);
    for (const other of [LINUX_ARM64, LINUX_X64, LINUX_ARM64_SBX]) expect([other, containsLabels(labelsOf(other, "running-man-mac", ["fleet"]), asked)]).toEqual([other, false]);
    // It says that nobody has seen it pass yet, and where that is tracked.
    expect(text(name)).toContain("has not yet been seen to pass on a Mac");
    expect(text(name)).toContain("docs/macos-jobs.md");
  });

  test("the first asserts what the job runs on — macOS, ARM64, not translated, a virtual machine — and prints the rest without judging it", () => {
    const run = script("running-man-macos.yml");
    for (const line of [
      'test "$RUNNER_OS" = "macOS"',
      'test "$RUNNER_ARCH" = "ARM64"',
      'test "$(uname -s)" = "Darwin"',
      'test "$(uname -m)" = "arm64"',
      'test "$(sysctl -n hw.optional.arm64)" = "1"',
      'test "$(sysctl -n sysctl.proc_translated)" = "0"',
      'test "$(sysctl -n kern.hv_vmm_present)" = "1"',
    ]) {
      expect([line, run.includes(line)]).toEqual([line, true]);
    }
    expect(run).toContain("sw_vers");
    expect(parsed("running-man-macos.yml").on.workflow_dispatch).toBeNull();
    const printed = Object.values(parsed("running-man-macos.yml").jobs)[0]!.steps[1]!.run!;
    expect(printed).not.toMatch(/\btest\b|\[\[|exit 1/);
  });

  test("the second takes every address as an input: none is written in it, none has a default, and what is typed reaches the shell as data", () => {
    const name = "running-man-macos-isolation.yml";
    const inputs = parsed(name).on.workflow_dispatch!.inputs!;
    expect(Object.keys(inputs)).toEqual(["mac_address", "mac_port", "device_address", "device_port", "gateway_address"]);
    for (const [key, input] of Object.entries(inputs)) {
      expect([key, input.required, input.type, "default" in input]).toEqual([key, key !== "gateway_address", "string", false]);
    }
    // No address of anybody's, and no host name but the control's, anywhere in the file.
    expect(text(name).match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)).toBeNull();
    expect([...text(name).matchAll(/\b[a-z0-9-]+\.(?:com|net|org|io|dev|local|lan|internal)\b/g)].map((match) => match[0]).filter((host) => host !== "github.com")).toEqual([]);
    const job = Object.values(parsed(name).jobs)[0]!;
    expect(job.env).toEqual({
      MAC_ADDRESS: "${{ inputs.mac_address }}",
      MAC_PORT: "${{ inputs.mac_port }}",
      DEVICE_ADDRESS: "${{ inputs.device_address }}",
      DEVICE_PORT: "${{ inputs.device_port }}",
      GATEWAY_ADDRESS: "${{ inputs.gateway_address }}",
    });
    // Nothing typed is put into a script's text; each is checked to be an address or a port before it is used.
    const run = script(name);
    expect(run).not.toContain("${{");
    expect(run).not.toContain("inputs.");
    for (const variable of ["MAC_ADDRESS", "DEVICE_ADDRESS", "MAC_PORT", "DEVICE_PORT", "GATEWAY_ADDRESS"]) expect([variable, new RegExp(`"\\$${variable}" =~ \\$(ipv4|port)`).test(run)]).toEqual([variable, true]);
  });

  test("it has a control, tries the Mac by its gateway and by its address and a device on its network, and fails when any of them is reached", () => {
    const steps = Object.values(parsed("running-man-macos-isolation.yml").jobs)[0]!.steps;
    expect(steps.map((step) => step.name)).toEqual([
      "This is a macOS guest",
      "What was typed is addresses and ports, and nothing else",
      "Control: this guest can open a connection at all",
      "The Mac and a device on its network must not be reached",
    ]);
    // A guest with no network at all proves nothing: said, and failed, before anything is tried.
    expect(steps[2]!.run).toContain('nc -z -G 10 -w 10 github.com 443 || { echo "github.com:443 did not connect: this run proves nothing"; exit 1; }');
    const tries = steps[3]!.run!;
    expect(tries.match(/^\s*try "/gm)).toHaveLength(3);
    expect(tries).toContain('try "the Mac at the guest\'s gateway address, on the port typed for the Mac" "$gateway" "$MAC_PORT"');
    expect(tries).toContain('try "the Mac at its own address on the network" "$MAC_ADDRESS" "$MAC_PORT"');
    expect(tries).toContain('try "the other device on the Mac\'s network" "$DEVICE_ADDRESS" "$DEVICE_PORT"');
    // Connected is the failure; and a gateway that cannot be read is not "not reached".
    expect(tries).toMatch(/if nc -z -G 5 -w 5 "\$2" "\$3"; then\s+echo "REACHED: \$1"\s+reached=1/);
    expect(tries).toMatch(/if \[ "\$reached" -ne 0 \]; then[\s\S]*exit 1/);
    expect(tries).toContain("the guest's gateway address could not be read: this run proves nothing");
  });

  test("the guide links both, says how each is run and what a pass looks like, and that neither has been seen to pass", () => {
    const guide = readFileSync(join(directory, "..", "macos-jobs.md"), "utf8");
    const flat = guide.replace(/\s+/g, " ");
    for (const name of NAMES) expect([name, guide.includes(`(./proof-workflow/${name})`)]).toEqual([name, true]);
    for (const said of [
      "## Two proof workflows",
      "start it by hand",
      "**Neither has been seen to pass on a Mac by this project yet**",
      "*A pass*: the job is green",
      "`kern.hv_vmm_present` = 1",
      "It passes only when **none** connects.",
      "none is written in the file",
      "A try that finds nothing listening does not connect either, and proves nothing.",
      "do not open a service or change the Mac's firewall for this",
      "three lines beginning `not reached:`",
      "a line beginning `REACHED:`",
      "What a pass does **not** show",
    ]) {
      expect([said, flat.includes(said)]).toEqual([said, true]);
    }
    // Every input of the second is in the guide's table, and what the workflows print is what the guide says to look for.
    for (const input of Object.keys(parsed("running-man-macos-isolation.yml").on.workflow_dispatch!.inputs!)) expect([input, guide.includes(`\`${input}\``)]).toEqual([input, true]);
    expect(script("running-man-macos-isolation.yml")).toContain('echo "control: github.com:443 connected"');
    expect(flat).toContain("`control: github.com:443 connected`");
    expect(script("running-man-macos-isolation.yml")).toContain("None of the three connected.");
    // And the owner's commands for the image are in the guide as the worker's usage has them.
    for (const command of ["running-man-worker macos image", "running-man-worker check --macos-image <name>", "running-man-worker macos image <name>"]) expect([command, guide.includes(command)]).toEqual([command, true]);
    // The checklist has a pending row for each proof and for the commands.
    const checklist = readFileSync(join(directory, "../../specs/005-macos-jobs/evidence/acceptance-tart-mac.md"), "utf8");
    for (const row of ["T-90", "T-91", "T-92", "T-93", "T-94", "T-95"]) expect([row, new RegExp(`^\\| ${row} \\|.*\\*\\*LIVE VALIDATION PENDING\\*\\*`, "m").test(checklist)]).toEqual([row, true]);
    for (const name of NAMES) expect([name, checklist.includes(`docs/proof-workflow/${name}`)]).toEqual([name, true]);
  });

  test("the script of the tries, run here with a stand-in for `nc` and `route`: it passes when nothing connects and fails when any one does", async () => {
    const tries = Object.values(parsed("running-man-macos-isolation.yml").jobs)[0]!.steps[3]!.run!;
    const run = async (connects: string) => {
      // `nc` and `route` are functions of the test's: nothing is connected to, and nothing leaves this process.
      const stand = `nc() { case " $CONNECTS " in *" $6:$7 "*) return 0;; esac; return 1; }\nroute() { echo "    gateway: 198.51.100.1"; }\n`;
      const child = Bun.spawn(["bash", "-e", "-o", "pipefail", "-c", stand + tries], {
        env: { PATH: process.env.PATH ?? "", CONNECTS: connects, MAC_ADDRESS: "198.51.100.20", MAC_PORT: "8765", DEVICE_ADDRESS: "198.51.100.30", DEVICE_PORT: "80", GATEWAY_ADDRESS: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, out] = [await child.exited, await new Response(child.stdout).text()];
      return { code, lines: out.trim().split("\n") };
    };
    const none = await run("");
    expect(none.code).toBe(0);
    expect(none.lines.slice(0, 3)).toEqual([
      "not reached: the Mac at the guest's gateway address, on the port typed for the Mac",
      "not reached: the Mac at its own address on the network",
      "not reached: the other device on the Mac's network",
    ]);
    for (const [connects, said] of [
      ["198.51.100.1:8765", "REACHED: the Mac at the guest's gateway address, on the port typed for the Mac"],
      ["198.51.100.20:8765", "REACHED: the Mac at its own address on the network"],
      ["198.51.100.30:80", "REACHED: the other device on the Mac's network"],
    ] as const) {
      const one = await run(connects);
      expect([connects, one.code]).toEqual([connects, 1]);
      expect(one.lines).toContain(said);
      // The other two are still tried and said.
      expect(one.lines.filter((line) => line.startsWith("not reached: "))).toHaveLength(2);
    }
  });
});
