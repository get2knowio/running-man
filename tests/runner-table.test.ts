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

  test("on a phone the recent runners are blocks, not a table, and nothing of a block has a width that could push the page sideways", () => {
    const list = readFileSync(join(import.meta.dir, "../frontend/src/components/RunnerList.tsx"), "utf8");
    expect(list).toContain("narrow ? (");
    expect(list).toContain('<ul className="runner-blocks" aria-label={title}>');
    expect(rule(".runner-blocks summary")).toContain("grid-template-columns: 10px minmax(0, 1fr) auto");
    expect(rule(".runner-block-for")).toContain("overflow-wrap: anywhere");
    expect(rule(".runner-block-rest dd")).toContain("overflow-wrap: anywhere");
    // The columns a phone used to drop (host, since, job result) are no longer hidden by the style sheet.
    expect(css).not.toMatch(/data-label="(Host|Since|Job)"\][^{]*\{ display: none/);
  });

  test("on a phone the Spend table is one column: a destination, then its figure, budget and detail beneath one another", () => {
    const phone = css.slice(css.lastIndexOf("@media (max-width: 620px)"));
    const inPhone = (selector: string) => phone.split("\n").find((line) => line.trim().startsWith(`${selector} {`)) ?? "";
    expect(inPhone(".spend-table tr")).toContain("grid-template-columns: minmax(0, 1fr)");
    // The destination's name is a block of its own: left as a table cell it lay over the figure.
    expect(inPhone(".spend-table tbody th")).toMatch(/display: block;.*white-space: normal/);
    expect(inPhone(".spend-table td.nowrap")).toContain("white-space: normal");
    const table = readFileSync(join(import.meta.dir, "../frontend/src/components/SpendTable.tsx"), "utf8");
    expect(table).toContain('className="runner-table spend-table"');
    for (const label of ["Spend", "Budget", "Detail"]) expect(table).toContain(`data-label="${label}"`);
  });

  test("the list of runners under a host gives what says how an ended runner ended, and why it is still listed, the width of the line", () => {
    // The live table of #111 kept its Details cell at least 220px wide; the list that replaced it has no cell to squeeze.
    expect(rule(".runner-line-detail")).toContain("grid-column: 2 / -1");
    expect(css).not.toContain(".runner-details");
  });

});
