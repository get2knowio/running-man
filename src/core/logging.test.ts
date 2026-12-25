import { describe, expect, test } from "bun:test";
import { claim, launch, ready, report, startAndDeliver } from "../../tests/support";
import { createLogger } from "./log";

describe("logging", () => {
  test("respects the level", () => {
    const lines: string[] = [];
    const log = createLogger("warn", (line) => lines.push(line));
    log.debug("a");
    log.info("b");
    log.warn("c", { runnerId: "r" });
    log.error("d");
    expect(lines.map((l) => JSON.parse(l).message)).toEqual(["c", "d"]);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: "warn", runnerId: "r" });
  });

  test("masks credential-looking fields", () => {
    const lines: string[] = [];
    createLogger("info", (line) => lines.push(line)).info("x", { error: `ghs_abc123 ${"Z".repeat(200)}` });
    expect(lines[0]).not.toContain("ghs_abc123");
    expect(lines[0]).not.toContain("Z".repeat(100));
  });

  test("covers start, claim, state changes, cleanup and security events without any credential", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    await claim(h, token, runner);
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
    await h.worker("/poll", {}, "bad-token-value");
    const second = await startAndDeliver(h, token);

    const lines = h.logs.map((line) => JSON.parse(line));
    const messages = new Set(lines.map((line) => line.message));
    for (const message of ["runner_state", "claim_accepted", "cleanup_registration", "cleanup_container", "security_event"]) {
      expect(messages).toContain(message);
    }
    const text = h.logs.join("\n");
    for (const secret of [token, "bad-token-value", "fake-jit-config", "PRIVATE KEY", runner.launchId, second.launchId]) {
      expect(text).not.toContain(secret);
    }
  });
});
