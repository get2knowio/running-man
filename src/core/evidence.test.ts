import { describe, expect, test } from "bun:test";
import { launch, ready, report } from "../../tests/support";

async function completedRun() {
  const { h, token } = await ready();
  const runner = await launch(h, token);
  h.github.takeJob(runner.name);
  await h.reconciler.tick();
  await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
  await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
  return { h, token, runner };
}

describe("evidence export", () => {
  test("answers who, what, how, from which image and for which run", async () => {
    const { h, runner } = await completedRun();
    const res = await h.operator("GET", `/api/runners/${runner.id}/evidence`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const evidence = await h.json(res);
    // The four separate facts.
    expect(evidence.host).toMatchObject({ chip: "Apple M2", hardwareArchitecture: "arm64", hardwareIdHashPrefix: "cccccccc" });
    expect(evidence.operatingSystem).toBe("linux");
    expect(evidence.architecture).toBe("arm64");
    expect(evidence.executionMethod).toBe("docker-container");
    expect(evidence.image.id).toStartWith("sha256:");
    expect(evidence.job).toMatchObject({ runId: 11 });
    expect(evidence.verification.verdict.pass).toBe(true);
    expect(evidence.events.length).toBeGreaterThan(3);
  });

  test("redacts identities, the repository and anything token-like", async () => {
    const { h, token, runner } = await completedRun();
    const text = await (await h.operator("GET", `/api/runners/${runner.id}/evidence`)).text();
    for (const secret of [
      token,
      "fake-jit-config",
      "alice",
      "octo/private-repo",
      "c".repeat(64),
      "/Users/someone",
      "PRIVATE KEY",
      "installation",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/gh[oprsu]_|rmpair1\./);
    expect(text).toContain("<owner>/<repo>");
  });

  test("masks the repository name whatever its case", async () => {
    const { h, runner } = await completedRun();
    // An image reference is always lowercase; the repository's own name need not be.
    h.db.run("UPDATE runners SET repo_full_name = 'Octo/Private-Repo', image_ref = 'ghcr.io/octo/private-repo:latest'");
    const text = await (await h.operator("GET", `/api/runners/${runner.id}/evidence`)).text();
    expect(text.toLowerCase()).not.toContain("octo/private-repo");
    expect(text).toContain("ghcr.io/<owner>/<repo>:latest");
  });

  test("names the repository only when asked", async () => {
    const { h, runner } = await completedRun();
    const text = await (await h.operator("GET", `/api/runners/${runner.id}/evidence?includeRepo=1`)).text();
    expect(text).toContain("octo/private-repo");
  });
});
