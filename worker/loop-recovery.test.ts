import { describe, expect, test } from "bun:test";
import { createHarness, selectRepo } from "../tests/support";
import { cli, pairingToken } from "./harness";
import { EXIT, main } from "./main";
import { until } from "./testing";

async function paired() {
  const h = createHarness({ pollHoldMs: 30 });
  await selectRepo(h);
  const c = cli(h);
  expect(await main(["pair", await pairingToken(h)], c.io)).toBe(EXIT.ok);
  return { h, c };
}

describe("run and reconciliation", () => {
  test("removes nothing until the server has answered, and a leftover only when told to", async () => {
    const { h, c } = await paired();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const fetch = c.io.fetch!;
    let asked = false;
    c.io.fetch = async (url, init) => {
      if (url.endsWith("/reconcile")) {
        asked = true;
        await held;
      }
      return fetch(url, init);
    };
    c.mac.place({ name: "rm-build-mac-leftov", runnerId: "rnr_left" });
    const done = main(["run"], c.io);
    await until(() => asked);
    await Bun.sleep(30);
    expect(c.mac.dockerCalls.filter((call) => call[1] === "rm")).toEqual([]);
    answer();
    await until(() => c.output().includes("Reconciled"));
    // The server has no record of it, so it stays.
    expect(c.mac.containers.size).toBe(1);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("keeps running while Docker is unavailable, and reports no absence as a removal", async () => {
    const { h, c } = await paired();
    c.mac.failures.set("docker", "Cannot connect to the Docker daemon");
    const bodies: any[] = [];
    const fetch = c.io.fetch!;
    c.io.fetch = async (url, init) => {
      if (url.includes("/reconcile")) bodies.push(JSON.parse(init.body as string));
      return fetch(url, init);
    };
    const done = main(["run"], c.io);
    await until(() => bodies.length >= 2);
    expect(bodies[0]).toMatchObject({ inventoryOk: false, containers: [] });
    expect(bodies[1]).toMatchObject({ inventoryOk: false });
    c.mac.failures.clear();
    await until(() => h.db.query("SELECT reconcile_state AS s FROM hosts").get() !== null && c.output().includes("Reconciled"));
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
  });

  test("retries an unreachable server with a growing wait, never in a tight loop", async () => {
    const { c } = await paired();
    let attempts = 0;
    c.io.delayMs = 1000;
    c.io.fetch = async () => {
      if (++attempts > 20) c.stop.abort();
      throw new Error("connection refused");
    };
    const done = main(["run"], c.io);
    await Bun.sleep(100);
    c.stop.abort();
    expect(await done).toBe(EXIT.ok);
    // The first retry is a whole second away.
    expect(attempts).toBe(1);
  });
});
