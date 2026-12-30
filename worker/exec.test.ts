import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunCommandRunner, detachedArgv, OWN_SESSIONS, SETSID_BY_PERL } from "./exec";
import { until } from "./testing";

test("aborting the signal kills the child, and the command answers at once with a failure", async () => {
  const abort = new AbortController();
  const result = bunCommandRunner.run(["sleep", "600"], { signal: abort.signal });
  abort.abort();
  const { exitCode } = await result;
  expect(exitCode).not.toBe(0);
});

/** The session a process is in, as the system says it. */
const sessionOf = async (pid: number | string) => (await bunCommandRunner.run(["ps", "-o", "sid=", "-p", String(pid)])).stdout.trim();

// What 005 needs of the runtime (research R9): `tart run` started so that a restart of the worker's service
// does not take it along. Shown here for this machine only; under launchd on a Mac it is row C-16 of the acceptance.
test.each([...OWN_SESSIONS])("a detached start (%s) gives the child a session of its own, returns at once, and leaves it running", async (how) => {
  const log = join(mkdtempSync(join(tmpdir(), "rm-detached-")), "out.log");
  const started = await bunCommandRunner.run(["/bin/sh", "-c", "echo said; exec sleep 600"], { detached: { log, how } });
  expect(started.exitCode).toBe(0);
  const pid = Number(started.stdout.trim());
  expect(pid).toBeGreaterThan(1);
  try {
    const mine = await sessionOf(process.pid);
    let theirs = await sessionOf(pid);
    // With `perl` the child makes its session itself, a moment after it was started.
    for (let i = 0; i < 200 && (theirs === mine || theirs === ""); i++) theirs = await sessionOf(pid);
    expect(theirs).not.toBe("");
    expect(theirs).not.toBe(mine);
    // The leader of its own session: nothing that ends this process's session or group reaches it.
    expect(theirs).toBe(String(pid));
    for (let i = 0; i < 200 && !readFileSync(log, "utf8").includes("said"); i++) await sessionOf(pid);
    expect(readFileSync(log, "utf8")).toBe("said\n");
  } finally {
    process.kill(pid, "SIGKILL");
  }
});

test("a detached start of a program that is not there says so and starts nothing", async () => {
  const log = join(mkdtempSync(join(tmpdir(), "rm-detached-")), "out.log");
  const started = await bunCommandRunner.run(["/nonexistent/running-man-no-such-program"], { detached: { log } });
  expect(started.exitCode).toBe(127);
  expect(started.stdout).toBe("");
});

test("the perl way puts only the fixed program in front of the argument list", () => {
  expect(detachedArgv(["/opt/x/tart", "run", "vm"], "perl")).toEqual([...SETSID_BY_PERL, "/opt/x/tart", "run", "vm"]);
  expect(detachedArgv(["/opt/x/tart", "run", "vm"])).toEqual(["/opt/x/tart", "run", "vm"]);
  expect(SETSID_BY_PERL.join(" ")).not.toContain("sudo");
});

test("`envOnly` gives the child the variables named and nothing of this process's own, attached or detached", async () => {
  process.env.RM_EXEC_TEST_OF_THE_WORKER = "not-for-the-child";
  try {
    const usual = await bunCommandRunner.run(["/usr/bin/env"], { env: { ONLY: "1" } });
    expect(usual.stdout).toContain("RM_EXEC_TEST_OF_THE_WORKER=not-for-the-child");
    const only = await bunCommandRunner.run(["/usr/bin/env"], { env: { ONLY: "1", PATH: "/usr/bin:/bin" }, envOnly: true });
    expect(only.stdout.trim().split("\n").sort()).toEqual(["ONLY=1", "PATH=/usr/bin:/bin"]);
    for (const how of OWN_SESSIONS) {
      const log = join(mkdtempSync(join(tmpdir(), "rm-envonly-")), "out.log");
      await bunCommandRunner.run(["/usr/bin/env"], { env: { ONLY: "1", PATH: "/usr/bin:/bin" }, envOnly: true, detached: { log, how } });
      await until(() => existsSync(log) && readFileSync(log, "utf8").includes("ONLY=1"));
      expect(readFileSync(log, "utf8").trim().split("\n").sort(), how).toEqual(["ONLY=1", "PATH=/usr/bin:/bin"]);
    }
  } finally {
    delete process.env.RM_EXEC_TEST_OF_THE_WORKER;
  }
});
