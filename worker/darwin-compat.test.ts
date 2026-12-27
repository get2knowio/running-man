/**
 * On macOS the worker does what release 0.5.0 did (spec 008, FR-044): the same lines, word for
 * word, for the same commands in eight configurations of a Mac, and no command run on the Mac
 * that 0.5.0 did not run. What may be added is listed here and nowhere else.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { darwinTranscript } from "./darwin-transcript";

/** Lines 0.6.0 adds to what a Mac's operator reads. Each says something 0.5.0 had no word for. */
const ADDED_OUTPUT = [
  // `status` and `check`: what this machine reports to the server as offered.
  /^out\| Offers: (linux\/arm64\/docker-container|nothing|nothing \(this machine and its engine cannot run a runner natively\)|unknown \(the engine did not answer\))$/,
  // `pair`: the label the server gave this host's runners.
  /^out\| Its runners carry the label [A-Za-z0-9._-]+\.$/,
];
/** Commands 0.6.0 may run on a Mac that 0.5.0 did not. */
const ADDED_COMMANDS = new Set(["uname -s"]);

const recorded = readFileSync(join(import.meta.dir, "testdata", "darwin-cli-0.5.0.txt"), "utf8").trimEnd().split("\n");
const spoken = (lines: string[]) => lines.filter((line) => !line.startsWith("cmd| "));
const commands = (lines: string[]) => {
  const by = new Map<string, string[]>();
  let variant = "";
  for (const line of lines) {
    if (line.startsWith("## ")) variant = line.slice(3, line.indexOf(":"));
    else if (line.startsWith("cmd| ")) by.set(variant, [...(by.get(variant) ?? []), line.slice(5)]);
  }
  return by;
};

describe("the worker on macOS, against what 0.5.0 printed and ran", async () => {
  // One printed line may hold several (the usage text): compared as the file holds them.
  const now = (await darwinTranscript(join(import.meta.dir, ".."))).join("\n").split("\n");

  test("the recording is the one that was made: eight Macs, fourteen commands each", () => {
    expect(recorded.filter((line) => line.startsWith("## ") && !line.endsWith(": commands"))).toHaveLength(8 * 14);
    expect(recorded.filter((line) => line.endsWith(": commands"))).toHaveLength(8);
    expect(recorded.length).toBeGreaterThan(800);
    // It predates offerings.
    expect(recorded.some((line) => ADDED_OUTPUT.some((added) => added.test(line)))).toBe(false);
  });

  test("every line an operator reads is word for word what it was; only the listed lines are new", () => {
    const added = spoken(now).filter((line) => ADDED_OUTPUT.some((pattern) => pattern.test(line)));
    const kept = spoken(now).filter((line) => !ADDED_OUTPUT.some((pattern) => pattern.test(line)));
    expect(kept).toEqual(spoken(recorded));
    // The additions are there, so the comparison above is not empty of meaning.
    expect(added.length).toBeGreaterThan(30);
  });

  test("every exit code is what it was", () => {
    const codes = (lines: string[]) => lines.filter((line) => line.startsWith("## ") && !line.endsWith(": commands"));
    expect(codes(now)).toEqual(codes(recorded));
  });

  test("no command is run on a Mac that 0.5.0 did not run, but asking which operating system it is; and none it ran is dropped", () => {
    const [before, after] = [commands(recorded), commands(now)];
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [variant, ran] of after) {
      const old = new Set(before.get(variant));
      expect([...new Set(ran)].filter((command) => !old.has(command) && !ADDED_COMMANDS.has(command))).toEqual([]);
      expect([...old].filter((command) => !ran.includes(command))).toEqual([]);
    }
  });

  test("nothing of Linux is asked of a Mac", () => {
    const all = [...commands(now).values()].flat();
    expect(all.filter((command) => /^cat |\/etc\/|\/proc\/|systemctl/.test(command))).toEqual([]);
    expect(all.filter((command) => command.includes("linux/amd64"))).toEqual([]);
  });
});
