/** What fits where on the dashboard (#302): decided in the stylesheet, so it is the stylesheet that is read here. */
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

describe("a chart's caption", () => {
  test("is as wide as its chart, which gives way to the hosts' names at its right", () => {
    expect(rule(".act-cap")).toContain("margin-right: var(--act-ends)");
    expect(rule(".act-plot")).toContain("margin-right: var(--act-ends)");
    expect(rule(".act-cap")).toContain("flex-wrap: wrap");
  });

  test("its reading may break, between parts that are each kept whole, and is never pushed past the edge", () => {
    expect(rule(".act-read")).not.toContain("nowrap");
    expect(rule(".act-read")).toContain("min-width: 0");
    expect(rule(".act-part")).toContain("white-space: nowrap");
    expect(rule(".act-part")).toContain("max-width: 100%");
    expect(rule(".act-part")).toContain("text-overflow: ellipsis");
    // On a phone the count of hosts is said without its last word, which the chart's own name still says in full.
    expect(rule(".act-read-more", "  ")).toContain("display: none");
  });
});

describe("whom a runner serves, under its host", () => {
  test("goes onto a second line before it is cut", () => {
    expect(rule(".runner-serves")).not.toContain("nowrap");
    expect(rule(".runner-serves")).toContain("line-clamp: 2");
  });

  test("is not cut at all on a phone", () => {
    expect(rule(".runner-serves", "  ")).toContain("line-clamp: none");
  });
});
