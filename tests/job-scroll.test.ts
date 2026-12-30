/**
 * The list of waiting jobs never grows past a fixed height, and fits a narrow screen: read from the style sheet,
 * as the component's own tests (frontend/src/components/UnservedJobs.test.tsx) cannot lay anything out.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "../frontend/src/index.css"), "utf8");
const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";

test("the opened list has a fixed greatest height and scrolls by itself, with the browser's own scrolling", () => {
  expect(rule(".job-scroll")).toMatch(/max-height: 24rem;/);
  expect(rule(".job-scroll")).toMatch(/overflow-y: auto;/);
  expect(rule(".job-scroll")).not.toMatch(/overscroll|scroll-snap|scroll-behavior/);
});

test("at 390 wide it has no width of its own, and a long label breaks instead of widening the card", () => {
  expect(rule(".job-scroll")).not.toMatch(/(^|[ ;{])(min-)?width:/);
  expect(rule(".plain-list > li")).toMatch(/overflow-wrap: anywhere;/);
});

test("the focused region shows the focus ring every focusable thing shows", () => {
  expect(css).toMatch(/^:focus-visible \{ outline: 2px solid var\(--accent\);/m);
  expect(rule(".job-scroll")).not.toMatch(/outline: (none|0)/);
});
