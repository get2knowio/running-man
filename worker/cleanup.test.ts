import { describe, expect, test } from "bun:test";
import { createHarness } from "../tests/support";
import { cleanup } from "./cleanup";
import { cli } from "./harness";
import { EXIT, main } from "./main";
import { acquireRunLock } from "./state";
import { FakeMac } from "./testing";

function marked() {
  const mac = new FakeMac();
  mac.place({ name: "rm-build-mac-abc123", runnerId: "rnr_a" });
  mac.place({ name: "rm-build-mac-lookalike", runnerId: "" });
  mac.placeNetwork("rm-rnr_a", "rnr_a");
  mac.networks.add("rm-lookalike");
  return mac;
}

const run = (mac: FakeMac, confirm = true) => {
  const out: string[] = [];
  return cleanup({ runner: mac, out: (line) => out.push(line), confirm: async () => confirm }).then((result) => ({
    result,
    text: out.join("\n"),
  }));
};

describe("cleanup", () => {
  test("removes what carries the mark, by id, and leaves the look-alikes", async () => {
    const mac = marked();
    expect((await run(mac)).result).toBe("done");
    expect([...mac.containers.keys()]).toEqual(["rm-build-mac-lookalike"]);
    expect([...mac.networks]).toEqual(["rm-lookalike"]);
    expect(mac.dockerCalls.filter((c) => c[1] === "rm")).toEqual([["docker", "rm", "-f", "c1"]]);
  });

  test("removes what an isolation probe that was cut short left behind", async () => {
    const mac = new FakeMac();
    mac.probeNetworks.set("rm-probe-x-a", "1700000000000");
    mac.probeNetworks.set("rm-probe-x-b", "1700000000000");
    mac.probeContainers.set("p9", { stamp: "1700000000000", network: "rm-probe-x-a" });
    const { result, text } = await run(mac);
    expect(result).toBe("done");
    expect(text).toContain("container p9  isolation probe");
    expect(text).toContain("network   rm-probe-x-a  isolation probe");
    expect(text).toContain("Removed 1 container(s) and 2 network(s).");
    expect(mac.probeContainers.size + mac.probeNetworks.size).toBe(0);
  });

  test("removes nothing unless confirmed", async () => {
    const mac = marked();
    expect((await run(mac, false)).result).toBe("declined");
    expect(mac.containers.size).toBe(2);
  });

  test("says when something could not be removed", async () => {
    const mac = marked();
    mac.stuck = true;
    const { result, text } = await run(mac);
    expect(result).toBe("incomplete");
    expect(text).toContain("Still present");
  });

  test("claims nothing when the engine does not answer", async () => {
    const mac = marked();
    mac.failures.set("docker ps", "Cannot connect to the Docker daemon");
    expect((await run(mac)).result).toBe("engine_unavailable");
  });

  test("works unpaired, refuses while the worker runs, and exits 1 when incomplete", async () => {
    const mac = marked();
    const c = cli(createHarness(), mac);
    const lock = await acquireRunLock(c.io.home);
    expect(await main(["cleanup", "--yes"], c.io)).toBe(EXIT.refused);
    expect(mac.containers.size).toBe(2);
    lock!.release();
    mac.stuck = true;
    expect(await main(["cleanup", "--yes"], c.io)).toBe(EXIT.error);
    mac.stuck = false;
    expect(await main(["cleanup", "--yes"], c.io)).toBe(EXIT.ok);
    expect(mac.containers.size).toBe(1);
  });
});
