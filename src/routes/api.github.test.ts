import { describe, expect, test } from "bun:test";
import { createHarness, hostPath, launch, pairHost, ready, selectRepo } from "../../tests/support";
import { MISSING_ADMINISTRATION } from "../github/client";

describe("connecting one private repository", () => {
  test("refuses an unauthenticated operator and changes nothing", async () => {
    const h = createHarness();
    for (const [method, path] of [
      ["GET", "/api/state"],
      ["GET", "/api/events"],
      ["GET", "/api/github/repos"],
      ["PUT", "/api/github/repo"],
      ["PUT", "/api/settings"],
    ] as const) {
      const res = await h.app.request(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "PUT" ? JSON.stringify({ repoId: 1, deploymentLabel: "x" }) : undefined,
      });
      expect(res.status).toBe(401);
    }
    expect((await h.json(h.operator("GET", "/api/state"))).repo).toBeNull();
  });

  test("lists only private repositories", async () => {
    const h = createHarness();
    expect(await h.json(h.operator("GET", "/api/github/repos"))).toEqual([
      // 0.5.0: each repository says which installation, and so which account, it comes from.
      { id: 1, fullName: "octo/private-repo", private: true, installationId: 7, account: "octo" },
    ]);
  });

  test("says so when GitHub is not connected", async () => {
    const h = createHarness({ connected: false });
    for (const res of [await h.operator("GET", "/api/github/repos"), await h.operator("PUT", "/api/github/repo", { repoId: 1 })]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "github_not_connected" });
    }
  });

  test("declines a public repository", async () => {
    const h = createHarness();
    const res = await h.operator("PUT", "/api/github/repo", { repoId: 2 });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "repo_not_private" });
    expect((await h.json(h.operator("GET", "/api/state"))).repo).toBeNull();
  });

  test("states which access is missing", async () => {
    const h = createHarness();
    h.github.access = { ok: false, missing: [MISSING_ADMINISTRATION] };
    const res = await h.operator("PUT", "/api/github/repo", { repoId: 1 });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "runner_access_missing", missing: [MISSING_ADMINISTRATION] });
    expect((await h.json(h.operator("GET", "/api/state"))).repo).toBeNull();
  });

  test("reports GitHub being unavailable", async () => {
    const h = createHarness();
    h.github.failing.add("getRepo");
    const res = await h.operator("PUT", "/api/github/repo", { repoId: 1 });
    expect(res.status).toBe(502);
  });

  test("keeps the selection across a restart of the server", async () => {
    const h = createHarness();
    await selectRepo(h);
    const restarted = createHarness({ db: h.db, connected: false });
    const state = await restarted.json(restarted.operator("GET", "/api/state"));
    expect(state.repo).toEqual({ id: 1, fullName: "octo/private-repo" });
    expect(state.github).toMatchObject({ connected: true, accessOk: true });
    expect(state.operator).toBe("alice");
  });

  test("changes repository, label and image only while no runner is active", async () => {
    const { h, token } = await ready();
    const reserved = await h.operator("PUT", hostPath(h), { deploymentLabel: "self-hosted" });
    expect(reserved.status).toBe(400);
    expect(await reserved.json()).toMatchObject({ error: "label_invalid" });
    expect((await h.operator("PUT", "/api/settings", { runnerImage: "--privileged" })).status).toBe(422);
    await launch(h, token);
    for (const res of [
      await h.operator("PUT", "/api/github/repo", { repoId: 1 }),
      await h.operator("PUT", "/api/settings", { runnerImage: "ghcr.io/actions/actions-runner:2" }),
    ]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "hosts_not_drained", hosts: [{ name: "Build Mac" }] });
    }
    const label = await h.operator("PUT", hostPath(h), { deploymentLabel: "mini" });
    expect(label.status).toBe(409);
    expect(await label.json()).toMatchObject({ error: "host_not_drained" });
  });

  test("never returns a secret", async () => {
    const h = createHarness();
    await selectRepo(h);
    const { token } = await pairHost(h);
    const text = await (await h.operator("GET", "/api/state")).text();
    expect(text).not.toContain(token);
    expect(text).not.toContain("PRIVATE KEY");
  });
});
