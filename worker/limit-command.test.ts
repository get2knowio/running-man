import { describe, expect, test } from "bun:test";
import { createHarness } from "../tests/support";
import { cli } from "./harness";
import { readLimit } from "./limits";
import { EXIT, main } from "./main";
import { ISOLATION_NOT_MEASURED, ISOLATION_SENTENCES } from "../shared/isolation";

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

  test("more than one is accepted with a warning where runners were measured to reach each other", async () => {
    const c = worker();
    c.mac.crossNetwork = "refused";
    await main(["check"], c.io);
    c.err.length = 0;
    expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
    expect((await readLimit(c.io.home)).maxRunners).toBe(2);
    expect(c.err).toEqual([`Warning: ${ISOLATION_SENTENCES.not_isolated}`]);
    // Shown again when the limit is read; never for one runner.
    c.err.length = 0;
    await main(["limit"], c.io);
    expect(c.err).toEqual([`Warning: ${ISOLATION_SENTENCES.not_isolated}`]);
    c.err.length = 0;
    expect(await main(["limit", "1"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([]);
  });

  test("no warning where runners were measured to be kept apart", async () => {
    const c = worker();
    await main(["check"], c.io);
    expect(await main(["limit", "4"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([]);
  });

  test("a milder note where it could not be measured, or never was", async () => {
    const c = worker();
    expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([`Note: ${ISOLATION_NOT_MEASURED} \`running-man-worker check\` measures it.`]);
    c.mac.failures.set("docker network create", "no free address range");
    await main(["check"], c.io);
    c.err.length = 0;
    expect(await main(["limit", "2"], c.io)).toBe(EXIT.ok);
    expect(c.err).toEqual([`Note: ${ISOLATION_SENTENCES.unknown}`]);
    expect((await readLimit(c.io.home)).maxRunners).toBe(2);
  });

  test("status shows what was measured about isolation, and when", async () => {
    const c = worker();
    await main(["status"], c.io);
    expect(c.output()).toContain("Runner isolation: not measured");
    c.mac.crossNetwork = "refused";
    await main(["check"], c.io);
    c.out.length = 0;
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Runner isolation: not isolated (same network: connection refused (the peer answered); other network: connection refused (the peer answered); measured ");
    expect(c.output()).toContain(ISOLATION_SENTENCES.not_isolated);
  });

  test("status shows the maximum and the runner containers present", async () => {
    const c = worker();
    await main(["limit", "2"], c.io);
    expect(await main(["status"], c.io)).toBe(EXIT.ok);
    expect(c.output()).toContain("Local maximum: 2");
    expect(c.output()).toContain("Runner containers: 0");
  });
});
