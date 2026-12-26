import { describe, expect, test } from "bun:test";
import { FakeMac } from "./testing";

describe("FakeMac", () => {
  test("lets the wall clock run alone during sleep", () => {
    const mac = new FakeMac();
    const [wall, monotonic] = [mac.clocks.wall(), mac.clocks.monotonic()];
    mac.sleep(1000);
    mac.elapse(10);
    expect([mac.clocks.wall() - wall, mac.clocks.monotonic() - monotonic]).toEqual([1010, 10]);
  });

  test("keeps an unmarked container out of a label listing, and waits for a marked one", async () => {
    const mac = new FakeMac();
    mac.place({ name: "someone-elses", runnerId: "" });
    const placed = mac.place({ name: "rm-x", runnerId: "rnr_a" });
    const listed = await mac.run(["docker", "ps", "-a", "--filter", "label=running-man.runner"]);
    expect(listed.stdout).toContain(placed.id);
    expect(listed.stdout.trim().split("\n")).toHaveLength(1);
    const waited = mac.run(["docker", "wait", placed.id]);
    mac.exitRunner(3, "rm-x");
    expect((await waited).stdout).toBe("3\n");
  });
});
