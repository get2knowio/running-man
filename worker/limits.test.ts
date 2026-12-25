import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { limitPath, readLimit, writeLimit } from "./limits";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home() {
  const path = mkdtempSync(join(tmpdir(), "rm-limit-"));
  homes.push(path);
  return path;
}

describe("local maximum", () => {
  test("is 1 when none was set", async () => {
    expect(await readLimit(home())).toEqual({ maxRunners: 1 });
  });

  test("is kept in a private file", async () => {
    const h = home();
    await writeLimit(h, 4);
    expect(await readLimit(h)).toEqual({ maxRunners: 4 });
    expect(statSync(limitPath(h)).mode & 0o777).toBe(0o600);
  });

  test.each(["not json", "{}", "null", '{"maxRunners":0}', '{"maxRunners":9}', '{"maxRunners":"3"}'])(
    "reads %p as 1 and says why",
    async (content) => {
      const h = home();
      mkdirSync(join(h, ".config", "running-man"), { recursive: true });
      writeFileSync(limitPath(h), content);
      expect(await readLimit(h)).toMatchObject({ maxRunners: 1, warning: expect.stringContaining("limits.json") });
    }
  );

  test("refuses to write anything out of range", async () => {
    await expect(writeLimit(home(), 9)).rejects.toThrow();
  });
});
