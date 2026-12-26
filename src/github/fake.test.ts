import { describe, expect, test } from "bun:test";
import { FakeGitHub } from "./fake";

describe("FakeGitHub", () => {
  test("lists only private repositories", async () => {
    const github = new FakeGitHub();
    expect((await github.listPrivateRepos()).map((r) => r.id)).toEqual([1]);
    expect((await github.getRepo(2))!.private).toBe(false);
    expect(await github.getRepo(3)).toBeNull();
  });

  test("registers, reports and deletes runners, counting every registration", async () => {
    const github = new FakeGitHub();
    const { runnerId } = await github.generateJitConfig("octo/private-repo", { name: "rm-a", labels: [] });
    expect(github.jitCalls).toHaveLength(1);
    expect(await github.getRunner("octo/private-repo", runnerId)).toMatchObject({ status: "offline", busy: false });
    github.takeJob("rm-a");
    expect(await github.getRunner("octo/private-repo", runnerId)).toMatchObject({ status: "online", busy: true });
    expect((await github.findJobForRunner("octo/private-repo", "rm-a"))!.jobId).toBe(22);
    await github.deleteRunner("octo/private-repo", runnerId);
    await github.deleteRunner("octo/private-repo", runnerId);
    expect(await github.getRunner("octo/private-repo", runnerId)).toBeNull();
  });

  test("can be made to fail and to lack access", async () => {
    const github = new FakeGitHub();
    github.failing.add("generateJitConfig");
    expect(github.generateJitConfig("octo/private-repo", { name: "rm-b", labels: [] })).rejects.toThrow("failed");
    expect((await github.checkRunnerAccess("octo/unknown")).ok).toBe(false);
  });
});

describe("fake pool methods", () => {
  test("a job arriving just before the delete makes the runner busy, and it stays", async () => {
    const github = new FakeGitHub();
    const { runnerId } = await github.generateJitConfig("o/r", { name: "rm-a", labels: [] });
    expect(await github.listRunners("o/r")).toEqual([{ id: runnerId, name: "rm-a", status: "offline", busy: false }]);
    github.beforeRetire = () => github.takeJob("rm-a");
    expect(await github.retireIdleRunner("o/r", runnerId)).toBe("busy");
    expect(await github.listRunners("o/r")).toHaveLength(1);
    expect([...(await github.findJobsForRunners("o/r", ["rm-a", "rm-b"])).keys()]).toEqual(["rm-a"]);
    github.completeJob("rm-a");
    github.beforeRetire = null;
    expect(await github.retireIdleRunner("o/r", runnerId)).toBe("retired");
    expect(await github.listRunners("o/r")).toEqual([]);
  });
});

describe("fake recovery controls", () => {
  test("holds a registration Running Man did not make, can be unreachable, and can act during a registration", async () => {
    const github = new FakeGitHub();
    const foreign = github.addForeign("rm-mac-zzzzzz");
    expect((await github.listRunners("octo/private-repo")).map((r) => r.id)).toEqual([foreign]);
    let during = 0;
    github.duringJit = () => {
      during = github.runners.size;
    };
    await github.generateJitConfig("octo/private-repo", { name: "rm-b", labels: [] });
    expect(during).toBe(2);
    github.unreachable = true;
    await expect(github.listRunners("octo/private-repo")).rejects.toThrow("failed");
  });
});
