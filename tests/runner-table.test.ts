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

  test("keeps Details, which says how an ended runner ended and why it is still listed, wide enough to read", () => {
    expect(rule(".runner-details")).toContain("min-width: 220px");
  });
});
