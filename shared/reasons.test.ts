import { expect, test } from "bun:test";
import { join } from "path";
import { WHAT_TO_DO, whatToDo } from "./reasons";

test("every failure code the server writes has guidance", async () => {
  const written = new Set<string>();
  for await (const file of new Bun.Glob("{core,routes}/**/*.ts").scan({ cwd: join(import.meta.dir, "../src"), absolute: true })) {
    if (file.endsWith(".test.ts")) continue;
    // Stored reasons are "code: sentence".
    for (const match of (await Bun.file(file).text()).matchAll(/["`]([a-z]+(?:_[a-z]+)+): [A-Z$]/g)) written.add(match[1]!);
  }
  expect(written.size).toBeGreaterThan(8);
  for (const code of written) expect(Object.keys(WHAT_TO_DO)).toContain(code);
});

test("every verification refusal has guidance", async () => {
  const source = await Bun.file(join(import.meta.dir, "verification.ts")).text();
  const union = source.slice(source.indexOf("export type RefusalCode"), source.indexOf(";", source.indexOf("export type RefusalCode")));
  const codes = [...union.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]!);
  expect(codes.length).toBeGreaterThan(5);
  for (const code of codes) expect(whatToDo(`${code}: x`)).toBeTruthy();
  expect(whatToDo(null)).toBeNull();
  expect(whatToDo("toString: x")).toBeNull();
});
