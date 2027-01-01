/** How a host's row is drawn (0.8.1): decided in the stylesheet, so it is the stylesheet that is read here. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const css = readFileSync(join(import.meta.dir, "..", "frontend", "src", "index.css"), "utf8");
const escaped = (selector: string) => selector.replace(/[.>]/g, "\\$&");
/** The declarations of the first rule written for exactly this selector at the start of a line. */
const rule = (selector: string, indent = ""): string => {
  const found = css.match(new RegExp(`^${indent}${escaped(selector)} \\{([^}]*)\\}`, "m"));
  if (!found) throw new Error(`no rule for ${selector}`);
  return found[1]!;
};

describe("the meter of a host's slots", () => {
  test("is one rounded track of joined segments, lower than a line of text", () => {
    expect(rule(".slots")).toContain("overflow: hidden");
    expect(rule(".slots")).toContain("border-radius: 4px");
    expect(rule(".slots")).toContain("gap: 1px");
    expect(rule(".slots")).toContain("height: 8px");
    expect(rule(".slot")).toContain("height: 8px");
  });

  test("a spare slot is a pale filled part of the track, and no segment has an outline: an outlined box beside \"0 busy\" read as a character the font could not draw", () => {
    expect(rule(".slot")).toContain("background: var(--slot-empty)");
    for (const selector of [".slot", ".slot-busy", ".slot-idle", ".slot-starting", ".slot-wanted"]) expect(rule(selector)).not.toMatch(/box-shadow|border|outline/);
  });

  test("a busy and an idle slot keep their colours", () => {
    expect(rule(".slot-busy")).toContain("background: var(--busy)");
    expect(rule(".slot-idle")).toContain("background: var(--idle)");
  });
});

describe("the meter beside its count", () => {
  test("they stay on one line: with many slots the segments narrow, each still there, and the count does not drop below the meter", () => {
    expect(rule(".host-capacity")).toContain("flex-wrap: nowrap");
    expect(rule(".host-capacity-text")).toContain("white-space: nowrap");
    expect(rule(".slots")).toContain("flex: 0 1 auto");
    expect(rule(".slots")).toContain("min-width: 0");
    expect(rule(".slot")).toContain("flex: 0 1 auto; width: 12px");
    expect(rule(".slot")).toContain("min-width: 2px");
  });
});

describe("what a host is, in its row on a phone", () => {
  test("has a line of its own across the row, so that three short words are not broken in two beside the meter", () => {
    expect(rule(".host-row > .host-kind", "  ")).toContain("grid-column: 2 / -1; grid-row: 2");
    expect(rule(".host-row > .host-capacity", "  ")).toContain("grid-column: 2 / -1; grid-row: 3");
    expect(rule(".host-row > .host-attention", "  ")).toContain("grid-column: 2 / -1; grid-row: 4");
  });

  test("wraps instead of being cut off with an ellipsis", () => {
    const narrow = rule(".host-row > .host-kind", "  ");
    expect(narrow).toContain("white-space: normal");
    expect(narrow).toContain("overflow: visible");
    expect(narrow).toContain("text-overflow: clip");
  });
});
