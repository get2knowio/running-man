import { describe, expect, test } from "bun:test";
import { bringUp, claim, enable, launch, pollMac, ready, report, setCapacity, startAndDeliver, view } from "../../tests/support";
import { listHostRunners } from "../db/runners";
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

  test("covers the pool: desired state, launches, limits, retirement, back-off and drain", async () => {
    const { h, token } = await ready();
    await enable(h, token, 2);
    const [first] = await bringUp(h, token, 2);
    await pollMac(h, token, 1);
    await h.reconciler.tick();
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    const up = listHostRunners(h.db, (await view(h)).host!.id);
    for (const runner of up) {
      await report(h, token, runner.id, { type: "container_exited", exitCode: 137 });
      await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
    }
    h.clock.advance(1000);
    await pollMac(h, token, 1);
    await h.reconciler.tick();
    await setCapacity(h, { enabled: true });
    await h.reconciler.tick();
    const { runner } = await pollMac(h, token, 1);
    await report(h, token, runner.id, { type: "declined", reason: "local_limit" });

    const messages = new Set(h.logs.map((line) => JSON.parse(line).message));
    for (const message of [
      "desired_state_changed",
      "runner_launch",
      "limit_reported",
      "limit_lowered_target",
      "retirement",
      "drain_confirmed",
      "launch_backoff",
    ]) {
      expect(messages).toContain(message);
    }
    const text = h.logs.join("\n");
    for (const secret of [token, "fake-jit-config", first!.launchId, runner.launchId]) expect(text).not.toContain(secret);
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
