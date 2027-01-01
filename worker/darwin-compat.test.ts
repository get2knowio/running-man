/**
 * On macOS the worker does what the last release before the pool of hosts did (spec 008,
 * FR-044): the same lines, word for word, for the same commands in eight configurations of a
 * Mac, and no command run on the Mac that the release did not run. What may be added is listed
 * here and nowhere else.
 *
 * FR-044 was written against 0.5.0. Release 0.5.1 then changed what a Mac's operator reads
 * (hardening and per-runner limits), so the current worker is held to a recording of 0.5.1, and
 * that recording is held to the one of 0.5.0: every difference between 0.5.0 and now is on one
 * of the two lists below.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { DEFAULT_RUNNER_IMAGE } from "../shared/runner-image";
import { darwinTranscript } from "./darwin-transcript";

/** Lines 0.6.0 adds to what a Mac's operator reads. Each says something 0.5.1 had no word for. */
const ADDED_OUTPUT = [
  // `status` and `check`: what this machine reports to the server as offered.
  /^out\| Offers: (linux\/arm64\/docker-container|nothing|nothing \(this machine and its engine cannot run a runner natively\)|unknown \(the engine did not answer\))$/,
  // `pair`: the label the server gave this host's runners.
  /^out\| Its runners carry the label [A-Za-z0-9._-]+\.$/,
  // 0.8.0 (009), `status`: how the worker is installed and whether it can replace itself.
  /^out\| Installed: by hand \(not in the managed layout\)$/,
  /^out\| Runs: \d+\.\d+\.\d+ · known-good: none$/,
  /^out\| Can update itself: no — installed by hand; run the setup command once, it keeps the pairing$/,
  // 0.8.0 (009), the usage text: the three lifecycle commands.
  /^  running-man-worker (setup|remove|update) /,
  // 0.9.0 (012), the usage text: the command that prints what the machine measures of itself.
  /^  running-man-worker activity \[--json\]$/,
  // 013 (increment B), the usage text: the engine kind's commands and the maximum of one kind. Nothing else is
  // said or run on a Mac where engine runners were never turned on.
  /^  running-man-worker engine (sbx enable|sbx template|disable sbx|allow|blocked)\b/,
  /^  running-man-worker limit --offering <kind> /,
  // CPU hints: the usage text's one new line, and, only where a CPU limit is set, what `resources`, `status` and
  // `check` say of them. The "Per runner" line beside each is word for word what it was.
  /^  running-man-worker resources --cpu-hints on\|off$/,
  /^out\| (INFO  )?CPU hints: on \(\d+\)$/,
  /^out\| CPU hints: on \(\d+\)\. Each runner's environment is given PYTEST_XDIST_AUTO_NUM_WORKERS=\d+ PYTHON_CPU_COUNT=\d+; a job's own `env:` wins\. Turn them off with `running-man-worker resources --cpu-hints off`\.$/,
  // `check`, first line: which image it looked at and where the name came from (the server's, `--image`, or the built-in default).
  /^out\| Image: (the server's image: \S+|\S+ \(given with --image\)|this worker's built-in default: \S+ \((this host is not paired|the server did not answer|the server does not say which image it uses \(it is older than this worker\)); the server may start runners from another\))$/,
  // `check`, `status` and `resources`: runners with no CPU or no memory limit, as a note with one runner at a time and
  // a warning with more. The "Per runner" line beside it is word for word what it was.
  /^out\| (NOTE  Per-runner limits|Note): Runners have (no CPU limit and no memory limit|no CPU limit|no memory limit)\. With one runner at a time no other job is starved; set it with `running-man-worker resources( --cpus <n>)?( --memory <size>)?` before the maximum is raised\.$/,
  /^out\| (WARN  Per-runner limits|Warning): Runners have (no CPU limit and no memory limit|no CPU limit|no memory limit): with up to [2-8] at once, one job can take (the CPUs and the memory|the CPUs|the memory) the others and the machine need\.( CPU hints do nothing without a CPU limit\.)? Set it with `running-man-worker resources( --cpus <n>)?( --memory <size>)?`\.$/,
  // `resources` with nothing to set: one table of what every kind of runner reserves, against what the Mac has.
  /^out\| $/,
  /^out\| Kind +Maximum +CPUs each +Memory each +Memory together$/,
  /^out\| container runners +\d +(\d+|not set) +(\d+(\.\d)? (GiB|MiB)|not set) +(\d+(\.\d)? (GiB|MiB)|no bound)$/,
  /^out\| Total +(\d+ in all +)?(\d+(\.\d)? (GiB|MiB)|none bounded)$/,
  /^out\| Host: (\d+|\?) CPUs, (\d+(\.\d)? GiB|memory not measured)$/,
  /^out\| Not in the total: container runners, which no memory limit bounds\.$/,
];
/**
 * Lines 0.8.0 says differently on purpose (009 FR-023): the usage text no longer shows the pairing
 * token as an argument, because an argument is readable in the process list and kept in the shell's
 * history. From 0.8.0 the worker refuses a code given that way; the transcript's `pair <pairing>`
 * sections hand it the code to read instead, and must say and exit with what 0.5.1 did.
 */
const REWORDED = new Map([
  [
    "  running-man-worker pair '<token>' [--ca-cert <file>] [--allow-insecure-loopback] [--token-store keychain|file]",
    "  running-man-worker pair [--code-stdin] [--ca-cert <file>] [--allow-insecure-loopback] [--token-store keychain|file]",
  ],
]);
/**
 * The one name that changed: the image `check` measures when none is named. Until 0.10.x it was GitHub's
 * runner image; now it is Running Man's own, of the worker's version. Wherever the worker says or runs
 * something with that name, it must be word for word what 0.5.1 said or ran with the other.
 */
const DEFAULT_IMAGE_WAS = "ghcr.io/actions/actions-runner:latest";
const withTheNameItHad = (line: string) => line.replaceAll(DEFAULT_RUNNER_IMAGE, DEFAULT_IMAGE_WAS);

/** Commands 0.6.0 may run on a Mac that 0.5.1 did not. */
const ADDED_COMMANDS = new Set(["uname -s"]);

/** Lines 0.5.1 added to what 0.5.0 printed for the same commands. */
const ADDED_BY_0_5_1 = [
  // `status`, and `check` with its mark: what each runner is given, and whether it is hardened.
  /^out\| (INFO  )?Per runner: no CPU limit, no memory limit, 4096 processes; hardened: yes$/,
  // `check`: the user the image is configured to run as, read from the image.
  /^out\| INFO  Image user: runner \(not root\)$/,
  // The usage text names the two new commands.
  /^  running-man-worker resources \[--cpus <n>\] \[--memory <size>\] \[--pids <n>\]$/,
  /^  running-man-worker resources --clear$/,
  /^  running-man-worker hardening \[on\|off\]$/,
];
/** Commands 0.5.1 ran on a Mac that 0.5.0 did not, for the commands both have: it reads the image's user by the image's id. */
const COMMANDS_ADDED_BY_0_5_1 = [/^docker image inspect --format \{\{json \.\}\} sha256:[0-9a-f]{64}$/];
/** The one command 0.5.1 changed: the container list also asks for the slot each container holds. */
const SLOT_COLUMN = '\t{{.Label "running-man.slot"}}';

/**
 * The one thing 0.6.1 changed: every probe container is started confined (#75). The isolation probe's as a
 * hardened runner is; the one that reads the runner program's header, which has no network, keeps its capabilities.
 */
const HEADER_CONFINEMENT = " --pids-limit 64 --security-opt no-new-privileges";
const PROBE_CONFINEMENT = `${HEADER_CONFINEMENT} --cap-drop ALL`;
const confinementOf = (command: string) => (command.includes(" --network none ") ? HEADER_CONFINEMENT : PROBE_CONFINEMENT);

/** The commands the script has always run for each Mac; the rest are the ones 0.5.1 added. */
const ORIGINAL_COMMANDS = 14;
const COMMANDS = 24;

const read = (name: string) => readFileSync(join(import.meta.dir, "testdata", name), "utf8").trimEnd().split("\n");
const recorded = read("darwin-cli-0.5.1.txt");
const before = read("darwin-cli-0.5.0.txt");

/** The two lists of commands run that end each Mac: for the first fourteen commands, and for the rest. */
const FIRST = ": commands";
const REST = ": commands of the rest";
const isList = (line: string) => line.startsWith("## ") && (line.endsWith(FIRST) || line.endsWith(REST));
const isSection = (line: string) => line.startsWith("## ") && !isList(line);
/** What an operator reads: each command with its exit code, and what it printed. */
const spoken = (lines: string[]) => lines.filter((line) => !line.startsWith("cmd| ") && !isList(line));
/** The commands run on each Mac: all of them, or only those run for the first fourteen commands. */
const commands = (lines: string[], only: "all" | "first" = "all") => {
  const by = new Map<string, string[]>();
  let variant = "";
  let counted = true;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      variant = line.slice(3, line.indexOf(":"));
      counted = only === "all" || !line.endsWith(REST);
    } else if (line.startsWith("cmd| ") && counted) by.set(variant, [...(by.get(variant) ?? []), line.slice(5)]);
  }
  return by;
};
/** What was said for the first `count` commands of each Mac. */
function firstSections(lines: string[], count: number): string[] {
  const kept: string[] = [];
  let [variant, seen] = ["", 0];
  for (const line of spoken(lines)) {
    if (isSection(line)) {
      const of = line.slice(3, line.indexOf(":"));
      seen = of === variant ? seen + 1 : 1;
      variant = of;
    }
    if (seen <= count) kept.push(line);
  }
  return kept;
}

describe("the worker on macOS, against what 0.5.1 printed and ran", async () => {
  // One printed line may hold several (the usage text): compared as the file holds them.
  const now = (await darwinTranscript(join(import.meta.dir, ".."))).join("\n").split("\n").map(withTheNameItHad);

  test("the default image is named in what was compared, and by its new name only", async () => {
    const raw = await darwinTranscript(join(import.meta.dir, ".."));
    expect(DEFAULT_RUNNER_IMAGE).not.toBe(DEFAULT_IMAGE_WAS);
    expect(raw.some((line) => line.includes(DEFAULT_RUNNER_IMAGE))).toBe(true);
    expect(raw.some((line) => line.includes(DEFAULT_IMAGE_WAS))).toBe(false);
  });

  test("the recording is the one that was made: eight Macs, twenty-four commands each", () => {
    expect(recorded.filter(isSection)).toHaveLength(8 * COMMANDS);
    expect(recorded.filter((line) => line.endsWith(FIRST))).toHaveLength(8);
    expect(recorded.filter((line) => line.endsWith(REST))).toHaveLength(8);
    expect(recorded.length).toBeGreaterThan(1300);
    // It predates offerings.
    expect(recorded.some((line) => ADDED_OUTPUT.some((added) => added.test(line)))).toBe(false);
    // It is of 0.5.1: it knows the commands that release added, and says what each runner is given.
    expect(recorded.filter((line) => /^## \w[\w-]*: (resources|hardening)\b.* -> 0$/.test(line)).length).toBeGreaterThan(8 * 5);
    expect(recorded).toContain("out| Hardening is on: runners cannot gain privileges and have no capabilities. `sudo` does not work in them.");
  });

  test("every line an operator reads is word for word what it was; only the listed lines are new", () => {
    const added = spoken(now).filter((line) => ADDED_OUTPUT.some((pattern) => pattern.test(line)));
    const kept = spoken(now).filter((line) => !ADDED_OUTPUT.some((pattern) => pattern.test(line)));
    expect(kept).toEqual(spoken(recorded).map((line) => REWORDED.get(line) ?? line));
    // The reworded line was there to reword, in every usage text.
    expect(spoken(recorded).filter((line) => REWORDED.has(line)).length).toBeGreaterThan(0);
    // The additions are there, so the comparison above is not empty of meaning.
    expect(added.length).toBeGreaterThan(30);
  });

  test("every exit code is what it was", () => {
    expect(now.filter(isSection)).toEqual(recorded.filter(isSection));
  });

  test("no command is run on a Mac that 0.5.1 did not run, but asking which operating system it is; and none it ran is dropped; the probes gained their confinement", () => {
    const [was, is] = [commands(recorded), commands(now)];
    expect([...is.keys()]).toEqual([...was.keys()]);
    for (const [variant, asRun] of is) {
      // Every container the transcript starts is a probe, and each is started confined, just before its entrypoint.
      const started = asRun.filter((command) => command.startsWith("docker run "));
      expect(started.filter((command) => !command.includes(`${confinementOf(command)} --entrypoint /bin/sh `))).toEqual([]);
      expect(started.filter((command) => command.includes(" --network none ") && command.includes("--cap-drop"))).toEqual([]);
      expect(asRun.filter((command) => command.includes(HEADER_CONFINEMENT) && !command.startsWith("docker run "))).toEqual([]);
      const ran = asRun.map((command) => command.replace(confinementOf(command), ""));
      const old = new Set(was.get(variant));
      expect([...new Set(ran)].filter((command) => !old.has(command) && !ADDED_COMMANDS.has(command))).toEqual([]);
      expect([...old].filter((command) => !ran.includes(command))).toEqual([]);
    }
  });

  test("nothing run to look at a Mac or its engine loosens a container: no privilege, no added capability, no security option but the one that confines", () => {
    // The transcript starts no runner: what a runner itself is started with is held word for word
    // in worker/loop.test.ts and worker/docker.test.ts.
    const all = [...commands(now).values()].flat();
    expect(all.filter((command) => /--privileged|--cap-add|--security-opt(?! no-new-privileges)/.test(command))).toEqual([]);
  });

  test("nothing of Linux is asked of a Mac", () => {
    const all = [...commands(now).values()].flat();
    expect(all.filter((command) => /^cat |\/etc\/|\/proc\/|systemctl/.test(command))).toEqual([]);
    expect(all.filter((command) => command.includes("linux/amd64"))).toEqual([]);
  });
});

describe("what 0.5.1 changed on macOS, against what 0.5.0 printed and ran", () => {
  const shared = firstSections(recorded, ORIGINAL_COMMANDS);

  test("the 0.5.0 recording is the one that was made: eight Macs, fourteen commands each", () => {
    expect(before.filter(isSection)).toHaveLength(8 * ORIGINAL_COMMANDS);
    expect(before.filter((line) => line.endsWith(FIRST))).toHaveLength(8);
    expect(before.some((line) => line.endsWith(REST))).toBe(false);
    expect(before.length).toBeGreaterThan(800);
    // It predates offerings, and what each runner is given.
    expect(before.some((line) => [...ADDED_OUTPUT, ...ADDED_BY_0_5_1].some((added) => added.test(line)))).toBe(false);
  });

  test("for the commands 0.5.0 had, every line is word for word what it was; only the listed lines are new", () => {
    const added = shared.filter((line) => ADDED_BY_0_5_1.some((pattern) => pattern.test(line)));
    const kept = shared.filter((line) => !ADDED_BY_0_5_1.some((pattern) => pattern.test(line)));
    expect(kept).toEqual(spoken(before));
    expect(added.length).toBeGreaterThan(30);
  });

  test("for those commands, every exit code is what it was", () => {
    expect(shared.filter(isSection)).toEqual(before.filter(isSection));
  });

  test("0.5.1 dropped no command 0.5.0 ran, and added only reading the image's user; the container list gained the slot", () => {
    const [was, is] = [commands(before), commands(recorded, "first")];
    expect([...is.keys()]).toEqual([...was.keys()]);
    for (const [variant, ran] of is) {
      const asBefore = new Set(ran.map((command) => command.replace(SLOT_COLUMN, "")));
      const old = new Set(was.get(variant));
      expect([...old].filter((command) => !asBefore.has(command))).toEqual([]);
      expect([...asBefore].filter((command) => !old.has(command) && !COMMANDS_ADDED_BY_0_5_1.some((pattern) => pattern.test(command)))).toEqual([]);
      // The slot is asked for wherever containers are listed, and nowhere else.
      expect(ran.filter((command) => command.includes(SLOT_COLUMN)).every((command) => command.startsWith("docker ps -a "))).toBe(true);
      expect(ran.filter((command) => command.startsWith("docker ps -a --filter label=running-man.runner ")).every((command) => command.includes(SLOT_COLUMN))).toBe(true);
    }
  });
});
