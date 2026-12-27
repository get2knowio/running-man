/**
 * #73. Seen in Chromium against the built dashboard: with `position: fixed` the focused link stayed at the top
 * of the window while the page was scrolled, so it lay over the middle of the page (and showed mid-page in a
 * full-page screenshot). Placed on the page instead, it is at the page's top when focused and scrolls away with it.
 * No test here lays a page out, so what is held is the rule that the browser was measured with.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("the skip link", () => {
  const css = readFileSync(join(import.meta.dir, "../frontend/src/index.css"), "utf8");
  const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";

  test("is placed on the page, above its top edge, and never fixed to the window", () => {
    expect(rule(".skip-link")).toContain("position: absolute");
    expect(rule(".skip-link")).toContain("top: -5rem");
    expect(css).not.toMatch(/\.skip-link[^{]*\{[^}]*position:\s*fixed/);
  });

  test("comes to the top of the page only while it has focus", () => {
    expect(rule(".skip-link:focus")).toBe(".skip-link:focus { top: 1rem; }");
  });
});
