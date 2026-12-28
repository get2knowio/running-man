/**
 * Several GitHub Apps beside each other (010, 0.7.0): each with its own sealed key, none touched by another,
 * and nothing of a key in any answer, log line or stored text.
 */
import { describe, expect, test } from "bun:test";
import { addRepository, createOrganizationTarget, createRepositoryTarget, listEverServed, listRepositories, listServed, listTargets, removeRepository, SERVED_CEILING, servesOthers, TARGET_CEILING, targetOfRepo, updateTarget } from "../../src/db/targets";
import { createHarness, selectRepo, TEST_PRIVATE_KEY } from "../support";
import { ACME, ALICE, fleet, JOB_LABELS, serve, severalAccounts, state } from "../targets-support";

const MIN = 60_000;
/** A stretch of the key's body: long enough to be nothing else, short enough to be found inside any encoding of the text. */
const KEY_BODY = TEST_PRIVATE_KEY.split("\n")[3]!;

describe("several GitHub Apps", () => {
  test("each App is listed with what it serves; one in use cannot be removed; one that serves nothing is, and its key is erased while the others' rows are untouched", async () => {
    const { h, acmeApp, aliceApp } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }])).status).toBe(200);
    const listed = (await h.json(h.operator("GET", "/api/github/apps"))) as Array<{ ref: string; slug: string; primary: boolean; targets: number }>;
    expect(listed.map((app) => [app.slug, app.primary, app.targets])).toEqual([
      ["running-man-test", true, 1],
      ["running-man-acme", false, 1],
      ["running-man-alice", false, 0],
    ]);
    const rows = () => h.db.query<{ id: string; private_key: string | null; removed_at: number | null }, []>("SELECT id, private_key, removed_at FROM github_apps ORDER BY rowid").all();
    const before = rows();
    for (const ref of [listed[0]!.ref, acmeApp]) {
      const refused = await h.operator("DELETE", `/api/github/apps/${ref}`);
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: string }).error).toBe("app_in_use");
    }
    expect(rows()).toEqual(before);
    expect((await h.operator("DELETE", "/api/github/apps/app_none")).status).toBe(404);
    const removed = await h.operator("DELETE", `/api/github/apps/${aliceApp}`);
    expect(removed.status).toBe(200);
    const after = rows();
    expect(after.find((row) => row.id === aliceApp)).toMatchObject({ private_key: "" });
    expect(after.find((row) => row.id === aliceApp)!.removed_at).not.toBeNull();
    // The other Apps: not a byte changed.
    expect(after.filter((row) => row.id !== aliceApp)).toEqual(before.filter((row) => row.id !== aliceApp));
    expect(((await h.json(h.operator("GET", "/api/github/apps"))) as unknown[]).length).toBe(2);
    // Its installation is no longer one whose repositories can be served.
    const again = await serve(h, [{ installationId: ALICE, repoId: 31 }]);
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(listTargets(h.db).map((target) => target.account)).toEqual(["octo", "acme"]);
  });

  test("no key, token or one-job configuration is in any answer or log line, with three Apps at work", async () => {
    const { h } = await severalAccounts();
    await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ALICE, repoId: 31 }]);
    const hosts = fleet(h, 3);
    await hosts.pair(["mac"], 3);
    await hosts.pass(3 * MIN);
    h.github.queueJob(JOB_LABELS, { repoFullName: "acme/api" });
    await hosts.pass(MIN);
    await hosts.runJobs();
    const texts = [h.logs.join("\n")];
    for (const path of ["/api/state", "/api/github/apps", "/api/github/installations", "/api/github/repos", "/api/cloud", "/api/cloud/spend", "/api/evidence/qualification"]) {
      const res = await h.operator("GET", path);
      expect(res.status).toBe(200);
      texts.push(await res.text());
    }
    const hostId = (await state(h)).hosts[0]!.id;
    texts.push(await (await h.operator("GET", `/api/hosts/${hostId}/evidence`)).text());
    for (const text of texts) {
      expect(text).not.toContain("PRIVATE KEY");
      expect(text).not.toContain(KEY_BODY);
      expect(text).not.toContain("fake-jit-config");
      expect(text).not.toMatch(/gh[oprsu]_[A-Za-z0-9]{8}/);
    }
    // Sealed at rest, each App's own ciphertext.
    const keys = h.db.query<{ private_key: string }, []>("SELECT private_key FROM github_apps").all().map((row) => row.private_key);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) expect(key).not.toContain("PRIVATE KEY");
  });

  test("the redacted record of a host names no account and no repository: targets are placeholders", async () => {
    const { h } = await severalAccounts();
    await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 22 }, { installationId: ALICE, repoId: 31 }]);
    const hosts = fleet(h, 3);
    await hosts.pair(["mac"], 3);
    await hosts.pass(3 * MIN);
    h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web" });
    await hosts.pass(MIN);
    await hosts.runJobs();
    await hosts.pass(2 * MIN);
    const hostId = (await state(h)).hosts[0]!.id;
    const res = await h.operator("GET", `/api/hosts/${hostId}/evidence`);
    const text = await res.text();
    const record = JSON.parse(text) as { targets: Array<{ target: string; kind: string; repositories: number }>; runners: Array<{ target: string | null }> };
    expect(record.targets.map((target) => [target.target, target.kind, target.repositories])).toEqual([
      ["target-1", "repository", 1],
      ["target-2", "organization", 2],
      ["target-3", "repository", 1],
    ]);
    expect(new Set(record.runners.map((runner) => runner.target))).toEqual(new Set(["target-1", "target-2", "target-3"]));
    for (const name of ["acme/api", "acme/web", "alice/dotfiles", "octo/private-repo"]) expect(text.toLowerCase()).not.toContain(name);
  });
});

describe("what is stored about targets", () => {
  const fresh = async () => {
    const h = createHarness();
    await selectRepo(h);
    return h;
  };
  const organization = { appRef: "app_1", installationId: 20, account: "acme", accountType: "Organization" as const };

  test("the connected repository is the first target; further ones keep their order; a repository belongs to one target", async () => {
    const h = await fresh();
    expect(listTargets(h.db).map((target) => [target.kind, target.account, target.min, target.max, target.position])).toEqual([["repository", "octo", 1, null, 1]]);
    const acme = createOrganizationTarget(h.db, organization, "alice", 5);
    addRepository(h.db, acme.id, { id: 21, fullName: "acme/api" }, "alice", 5);
    addRepository(h.db, acme.id, { id: 22, fullName: "acme/web" }, "alice", 6);
    expect(listTargets(h.db).map((target) => target.position)).toEqual([1, 2]);
    expect(listRepositories(h.db, acme.id).map((repo) => repo.fullName)).toEqual(["acme/api", "acme/web"]);
    expect(targetOfRepo(h.db, 22)?.id).toBe(acme.id);
    expect(servesOthers(h.db, 1)).toBe(true);
    // The same repository cannot be served twice.
    expect(() => createRepositoryTarget(h.db, organization, { id: 22, fullName: "acme/web" }, "alice", 7)).toThrow();
    // And the target that would have held it is not left behind without a repository.
    expect(listTargets(h.db)).toHaveLength(2);
  });

  test("a repository that is no longer served leaves the served list and stays among those ever served, for its past figures", async () => {
    const h = await fresh();
    const acme = createOrganizationTarget(h.db, organization, "alice", 5);
    addRepository(h.db, acme.id, { id: 21, fullName: "acme/api" }, "alice", 5);
    removeRepository(h.db, 21, "alice", "operator", 9);
    expect(listServed(h.db).map((repo) => repo.fullName)).toEqual(["octo/private-repo"]);
    const ever = listEverServed(h.db).map((repo) => [repo.fullName, repo.removedAt]);
    expect(ever).toHaveLength(2);
    expect(ever).toContainEqual(["octo/private-repo", null]);
    expect(ever).toContainEqual(["acme/api", 9]);
    expect(targetOfRepo(h.db, 21)).toBeNull();
    expect(servesOthers(h.db, 1)).toBe(false);
  });

  test("a minimum and a maximum outside 0–8 and 1–8 cannot be stored, whatever asks", async () => {
    const h = await fresh();
    const [target] = listTargets(h.db);
    updateTarget(h.db, target!.id, { min: 0, max: 8 });
    expect(listTargets(h.db)[0]).toMatchObject({ min: 0, max: 8 });
    expect(() => updateTarget(h.db, target!.id, { min: 9 })).toThrow();
    expect(() => updateTarget(h.db, target!.id, { max: 0 })).toThrow();
    expect(TARGET_CEILING).toBe(16);
    expect(SERVED_CEILING).toBe(50);
  });
});
