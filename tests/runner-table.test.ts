/**
 * The runners table on a phone. Measured in Chromium against the built dashboard at 390 wide: the table is wider
 * than the screen and scrolls inside its own card, and the page itself does not move sideways. No test here lays
 * a page out, so what is held is the rules that the browser was measured with.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("the runners table", () => {
  const css = readFileSync(join(import.meta.dir, "../frontend/src/index.css"), "utf8");
  const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";

  test("scrolls sideways inside its card, never the page", () => {
    expect(rule(".runner-wrap")).toContain("overflow-x: auto");
    expect(rule(".runner-table")).toContain("width: 100%");
  });

  test("the list of runners under a host gives what says how an ended runner ended, and why it is still listed, the width of the line", () => {
    // The live table of #111 kept its Details cell at least 220px wide; the list that replaced it has no cell to squeeze.
    expect(rule(".runner-line-detail")).toContain("grid-column: 2 / -1");
    expect(css).not.toContain(".runner-details");
  });

});
