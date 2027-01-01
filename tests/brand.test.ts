/**
 * The mark and the theme, where no page is laid out: what the header draws is the path of docs/brand, the page sets the
 * kept theme before the app is drawn with the key the app writes, and every text colour of both themes is readable on
 * its background (WCAG AA: 4.5 to 1 for text, 3 to 1 for the edge of a control and a filled mark).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8");
const css = read("frontend/src/index.css");

describe("the mark", () => {
  test("in the header is the one path of docs/brand, in pixels, and not read aloud", () => {
    const component = read("frontend/src/components/BrandMark.tsx");
    const path = /const RUNNER = '([^']+)'/.exec(component)![1]!;
    expect(read("docs/brand/running-man-mark.svg")).toContain(` d="${path}"`);
    expect(component).toContain('shapeRendering="crispEdges"');
    expect(component).toContain('aria-hidden="true"');
  });

  test("no font is fetched for the name", () => {
    expect(css).not.toMatch(/@font-face|@import\s+(url\()?["']?https?:|url\(\s*["']?https?:/);
    expect(read("frontend/index.html")).not.toMatch(/<link[^>]+href="https?:/);
  });
});

describe("the theme", () => {
  const page = read("frontend/index.html");
  const key = /THEME_KEY = '([^']+)'/.exec(read("frontend/src/theme.ts"))![1]!;

  test("is set by the page before the app is drawn, with the key the app writes", () => {
    expect(page).toContain(`localStorage.getItem('${key}') === 'light'`);
    expect(page.indexOf("localStorage.getItem")).toBeLessThan(page.indexOf('<div id="root">'));
  });

  test("is dark unless chosen, and says so to the browser's own controls", () => {
    expect(css).toMatch(/:root \{[^}]*color-scheme: dark;/);
    expect(css).toMatch(/:root\[data-theme="light"\] \{\s*color-scheme: light;/);
    expect(css).not.toContain("prefers-color-scheme");
    expect(page).toContain('<meta name="theme-color" content="#101A30" />');
    expect(page).toContain("<title>Running Man</title>");
  });
});

describe("contrast", () => {
  const block = (selector: string) => {
    const from = css.indexOf(`${selector} {`);
    return Object.fromEntries([...css.slice(from, css.indexOf("\n}", from)).matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6});/g)].map((found) => [found[1]!, found[2]!]));
  };
  const dark: Record<string, string> = block(":root");
  const light: Record<string, string> = { ...dark, ...block(':root[data-theme="light"]') };
  // What a token that names another stands for.
  dark["warn-ink"] = dark.warning!;
  dark["warn-fill"] = dark["warning-bg"]!;
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratio = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high! + 0.05) / (low! + 0.05);
  };
  const TEXT: Array<[string, string]> = [
    ["ink", "bg"], ["ink", "surface"], ["ink", "surface-2"], ["ink", "surface-3"], ["ink-2", "surface"], ["ink-2", "surface-2"], ["ink-2", "surface-3"],
    ["muted", "bg"], ["muted", "surface"], ["muted", "surface-2"], ["muted", "surface-3"],
    ["accent", "bg"], ["accent", "surface"], ["accent", "surface-2"], ["accent-ink", "accent-fill"], ["accent-ink", "accent-fill-hover"],
    ["info", "surface"], ["info", "surface-2"], ["info", "info-bg"], ["info-ink", "info-bg"], ["success", "surface"], ["success", "surface-2"], ["success", "success-bg"],
    ["wait", "surface"], ["wait", "surface-2"], ["wait", "wait-bg"], ["off", "off-bg"],
    ["warning", "surface"], ["warning", "surface-2"], ["warning", "warning-bg"], ["warn-ink", "warn-fill"], ["danger", "surface"], ["danger", "surface-2"], ["danger", "danger-bg"],
    ["amber-ink", "amber"], ["amber-ink", "amber-hover"], ["on-fill", "cyan"], ["code-ink", "code-bg"],
    ["bar-ink", "bar"], ["bar-muted", "bar"], ["cyan", "bar"],
  ];
  const MARKS: Array<[string, string]> = [
    ["pink", "bar"], ["line-3", "surface"], ["line-3", "bg"], ["busy", "surface"], ["idle", "surface"], ["starting", "surface"], ["steel", "surface"],
    ["act-l1", "surface"], ["act-l2", "surface"], ["act-l3", "surface"],
  ];

  for (const [name, theme] of [["dark", dark], ["light", light]] as const) {
    test(`${name}: every text colour reaches 4.5 to 1 on its background`, () => {
      const short = TEXT.filter(([ink, ground]) => ratio(theme[ink]!, theme[ground]!) < 4.5).map(([ink, ground]) => `${ink} on ${ground}: ${ratio(theme[ink]!, theme[ground]!).toFixed(2)}`);
      expect(short).toEqual([]);
    });
    test(`${name}: every outline and filled mark reaches 3 to 1`, () => {
      const short = MARKS.filter(([ink, ground]) => ratio(theme[ink]!, theme[ground]!) < 3).map(([ink, ground]) => `${ink} on ${ground}: ${ratio(theme[ink]!, theme[ground]!).toFixed(2)}`);
      expect(short).toEqual([]);
    });
  }

  test("the brand's cyan is never the colour of text on a light surface", () => {
    for (const name of ["accent", "info", "success", "wait", "brand"]) expect(ratio(light[name]!, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  test("pink is drawn in one place, the header, and is no state's colour", () => {
    const uses = css.split("\n").filter((line) => line.includes("var(--pink)"));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toStartWith('.nav-link[aria-current="page"]');
  });
});
