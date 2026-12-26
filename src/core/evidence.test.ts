import { describe, expect, test } from "bun:test";
import { holdsSecret } from "../../shared/scrub";
import { launch, pairHost, ready, report, hostPath, revokePath } from "../../tests/support";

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

describe("qualification export", () => {
  test("holds no secret, identity or repository name, and passes the scan", async () => {
    const { h, token } = await completedRun();
    await h.operator("POST", revokePath(h), { confirm: true }, "bob");
    const res = await h.operator("GET", "/api/evidence/qualification?since=0");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const text = await res.text();
    for (const secret of [token, "fake-jit-config", "alice", "bob", "octo/private-repo", "c".repeat(64)]) {
      expect(text).not.toContain(secret);
    }
    const evidence = JSON.parse(text);
    expect(evidence).toMatchObject({ serverVersion: expect.any(String), hosts: [{ revoked: "revoked" }] });
    expect(evidence.hosts[0].runners[0].job.url).toBe("https://github.com/<owner>/<repo>/actions/runs/11");
    expect(evidence.hosts[0].reconciliations.length).toBeGreaterThan(0);
    for (const line of text.split("\n")) expect(holdsSecret(line)).toBe(false);
    expect((await h.operator("GET", "/api/evidence/qualification?since=nope")).status).toBe(400);
  });

  test("covers a pairing that was ended by unpairing as well", async () => {
    const { h } = await ready();
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
    await pairHost(h);
    const evidence = await h.json(h.operator("GET", "/api/evidence/qualification?since=0"));
    expect(evidence.hosts).toMatchObject([{ revoked: "unpaired" }, { revoked: null }]);
    expect(evidence.hosts[0].reconciliations.length).toBeGreaterThan(0);
  });
});
