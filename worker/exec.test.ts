import { expect, test } from "bun:test";
import { bunCommandRunner } from "./exec";

test("aborting the signal kills the child, and the command answers at once with a failure", async () => {
  const abort = new AbortController();
  const result = bunCommandRunner.run(["sleep", "600"], { signal: abort.signal });
  abort.abort();
  const { exitCode } = await result;
  expect(exitCode).not.toBe(0);
});
