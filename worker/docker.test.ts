import { describe, expect, test } from "bun:test";
import { createDocker, parseContainerList, parseNetworkList } from "./docker";
import { FakeMac } from "./testing";

describe("docker commands", () => {
  test("finds by label, and removes and waits by id only", async () => {
    const mac = new FakeMac();
    const docker = createDocker(mac);
    await docker.list();
    await docker.list("rnr_a");
    await docker.networks("rnr_a");
    await docker.remove("c1");
    await docker.wait("c1");
    await docker.networkRemove("n1");
    expect(mac.dockerCalls).toEqual([
      ["docker", "ps", "-a", "--filter", "label=running-man.runner", "--format", expect.stringContaining("{{.ID}}\t")],
      ["docker", "ps", "-a", "--filter", "label=running-man.runner=rnr_a", "--format", expect.any(String)],
      ["docker", "network", "ls", "--filter", "label=running-man.runner=rnr_a", "--format", '{{.ID}}\t{{.Label "running-man.runner"}}'],
      ["docker", "rm", "-f", "c1"],
      ["docker", "wait", "c1"],
      ["docker", "network", "rm", "n1"],
    ]);
  });

  test("reads ids, state, exit code and the host mark", () => {
    const listed = 'abc\trnr_a\trunning\thost_1\tUp 3 minutes\ndef\trnr_b\texited\t\tExited (137) 1 minute ago\n';
    expect(parseContainerList(listed)).toEqual([
      { containerId: "abc", runnerId: "rnr_a", state: "running", hostLabel: "host_1" },
      { containerId: "def", runnerId: "rnr_b", state: "exited", exitCode: 137, hostLabel: null },
    ]);
    expect(parseNetworkList("n1\trnr_a\n")).toEqual([{ networkId: "n1", runnerId: "rnr_a" }]);
  });
});
