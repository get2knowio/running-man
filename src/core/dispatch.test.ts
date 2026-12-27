import { describe, expect, test } from "bun:test";
import { claim, launch, pollMac, ready, record, report, startOne, type Harness } from "../../tests/support";
import { updateRunner } from "../db/runners";

/** A server restarted over the same database: the command throttle is all that is lost. */
const restart = (h: Harness) => h.core.sent.clear();

describe("commands", () => {
  test("derives every pending command from saved state, removals before starts", async () => {
    const { h, token } = await ready();
    const stopping = await launch(h, token);
    const retiring = await launch(h, token);
    const ended = await launch(h, token);
    await report(h, token, ended.id, { type: "container_exited", exitCode: 1 });
    updateRunner(h.db, ended.id, { cleanupRequestedAt: 1 }, 1);
    updateRunner(h.db, stopping.id, { stopRequestedAt: 1 }, 1);
    updateRunner(h.db, retiring.id, { retireRequestedAt: 1, registrationRetired: true }, 1);
    const fresh = startOne(h);
    const running = [stopping.id, retiring.id];
    const next = () => pollMac(h, token, 3, running);

    const expected = [
      { command: "stop", runnerId: stopping.id },
      { command: "retire", runnerId: retiring.id },
      { command: "cleanup", runnerId: ended.id },
    ];
    for (const command of expected) expect(await next()).toEqual(command);
    expect(await next()).toMatchObject({ command: "start", runner: { id: fresh.id } });
    // `start` goes out once; the rest are throttled.
    expect(await next()).toEqual({ command: "none" });

    restart(h);
    for (const command of expected) expect(await next()).toEqual(command);
    expect(await next()).toEqual({ command: "none" });
    expect((await record(h, fresh.id)).runner.state).toBe("verifying");
  });

  test("never retires before GitHub has let the registration go", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    updateRunner(h.db, runner.id, { retireRequestedAt: 1 }, 1);
    expect(await pollMac(h, token, 1, [runner.id])).toEqual({ command: "none" });
  });

  test("tells a 002 worker to stop instead, which it understands", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    updateRunner(h.db, runner.id, { retireRequestedAt: 1, registrationRetired: true }, 1);
    expect(await h.json(h.worker("/poll", { workerVersion: "0.2.0" }, token))).toEqual({ command: "stop", runnerId: runner.id });
  });

  test("stops a container the host reports for a runner that has ended", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.db.run("UPDATE runners SET state = 'failed'");
    expect(await pollMac(h, token, 1, [runner.id])).toEqual({ command: "stop", runnerId: runner.id });
    expect(await pollMac(h, token, 1, ["rnr_unknown"])).toEqual({ command: "none" });
  });

  test("an expired ticket is not delivered", async () => {
    const { h, token } = await ready();
    const runner = startOne(h);
    h.clock.advance(120_000);
    expect(await pollMac(h, token)).toEqual({ command: "none" });
    expect((await claim(h, token, runner)).status).toBe(410);
  });
});
