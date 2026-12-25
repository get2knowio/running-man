import { describe, expect, test } from "bun:test";
import { createHarness } from "../tests/support";
import { cli } from "./harness";
import { readLimit } from "./limits";
import { EXIT, main } from "./main";

/** None of these needs a paired Mac. */
const worker = () => cli(createHarness());

describe("limit", () => {
  test("prints 1 by default, and sets 1 to 8", async () => {
    const c = worker();
    expect(await main(["limit"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("at most 1 runner");
    for (const value of ["8", "3"]) {
      expect(await main(["limit", value], c.io)).toBe(EXIT.ok);
      expect((await readLimit(c.io.home)).maxRunners).toBe(Number(value));
    }
  });

  test.each(["0", "9", "2.5", "abc", "-1", ""])("refuses %p and changes nothing", async (value) => {
    const c = worker();
    await main(["limit", "3"], c.io);
    expect(await main(["limit", value], c.io)).not.toBe(EXIT.ok);
    expect((await readLimit(c.io.home)).maxRunners).toBe(3);
  });

  test("status shows the maximum and the runner containers present", async () => {
    const c = worker();
    await main(["limit", "2"], c.io);
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Local maximum: 2");
    expect(c.output()).toContain("Runner containers: 0");
  });
});
