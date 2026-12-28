/**
 * `PUT /api/served-repositories` decides a whole request before it writes anything, and `PUT /api/targets/:id`
 * refuses a target that is being removed. SIMULATED against a fake GitHub: nothing here says what GitHub does.
 */
import { describe, expect, test } from "bun:test";
import { listServed, listTargets, TARGET_CEILING } from "../../src/db/targets";
import type { Harness } from "../support";
import { ACME, ALICE, fleet, ORG_PERMISSIONS, serve, severalAccounts, targetOf } from "../targets-support";

const MIN = 60_000;

/** `acme/api` and `acme/web` in the organization's group, `alice/dotfiles` as its own target, beside the primary repository. */
async function served() {
  const world = await severalAccounts();
  const added = await serve(world.h, [
    { installationId: ACME, repoId: 21 },
    { installationId: ACME, repoId: 22 },
    { installationId: ALICE, repoId: 31 },
  ]);
  if (added.status !== 200) throw new Error(`serve failed: ${added.status} ${await added.text()}`);
  return world;
}

/** Everything a refused request must leave as it was: what is served, the targets, their events, and GitHub. */
const everything = (h: Harness) => ({
  served: listServed(h.db).map((repo) => [repo.repoId, repo.targetId]),
  targets: listTargets(h.db).map((target) => [target.id, target.groupWritten, target.removeRequestedAt]),
  events: h.db.query("SELECT COUNT(*) AS n FROM target_events").get(),
  groups: [...h.github.groups.values()].map((group) => [group.id, group.name, [...group.repositoryIds]]),
  writes: h.github.writes().length,
});

describe("a refused change of what is served changes nothing", () => {
  test.each([
    ["a public repository", { installationId: ACME, repoId: 23 }, 422, "repo_not_private"],
    ["a repository the App cannot reach", { installationId: ACME, repoId: 999 }, 404, "unknown_repository"],
    ["an installation this server does not use", { installationId: 555, repoId: 24 }, 404, "unknown_installation"],
  ])("one valid removal with an addition that is refused (%s): the repository is still served and its group still holds it", async (_name, addition, status, code) => {
    const { h } = await served();
    const before = everything(h);
    for (const removal of [22, 31]) {
      const res = await serve(h, [addition], [removal]);
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ error: code });
      expect(everything(h)).toEqual(before);
    }
    expect(h.github.groups.get(targetOf(h, "acme").runnerGroupId!)!.repositoryIds).toEqual([21, 22]);
  });

  test("one valid addition with a removal that is refused: nothing is added", async () => {
    const { h } = await served();
    const before = everything(h);
    // Not served, and the primary repository.
    for (const [removal, status, code] of [[9999, 404, "not_served"], [1, 409, "primary_repository"]] as const) {
      const res = await serve(h, [{ installationId: ACME, repoId: 24 }], [removal]);
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ error: code });
      expect(everything(h)).toEqual(before);
    }
  });

  test("a repository named to be added and removed at once is refused", async () => {
    const { h } = await served();
    const before = everything(h);
    const res = await serve(h, [{ installationId: ACME, repoId: 22 }], [22]);
    expect(res.status).toBe(400);
    expect(everything(h)).toEqual(before);
  });

  test("a held group refuses the addition, and the removal asked for with it is not made either", async () => {
    const { h } = await served();
    const acme = targetOf(h, "acme");
    // Somebody opened the group to another repository at GitHub.
    h.github.groups.get(acme.runnerGroupId!)!.repositoryIds.push(24);
    const res = await serve(h, [{ installationId: ACME, repoId: 24 }], [31]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "target_held" });
    expect(listServed(h.db).map((repo) => repo.repoId)).toEqual([1, 21, 22, 31]);
    expect(targetOf(h, "alice").removeRequestedAt).toBeNull();
    // What was found at GitHub is said; nothing was written there.
    expect(targetOf(h, "acme").holdCode).toBe("group_changed");
    expect(h.github.groups.get(acme.runnerGroupId!)!.repositoryIds).toEqual([21, 22, 24]);
  });
});

describe("a change of what is served that is accepted", () => {
  test("a removal and an addition in one organization are one write of the group's members, recorded together", async () => {
    const { h } = await served();
    const acme = targetOf(h, "acme");
    const writes = h.github.writes().length;
    const res = await serve(h, [{ installationId: ACME, repoId: 24 }], [22, 31]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { added: Array<{ repoId: number; targetId: string }>; removed: number[] };
    expect(body.added.map((entry) => [entry.repoId, entry.targetId])).toEqual([[24, acme.id]]);
    expect(body.removed.toSorted()).toEqual([22, 31]);
    expect(h.github.writes().slice(writes).map((call) => call.method)).toEqual(["setRunnerGroupRepositories"]);
    expect(h.github.groups.get(acme.runnerGroupId!)!.repositoryIds).toEqual([21, 24]);
    expect(targetOf(h, "acme").groupWritten).toEqual([21, 24]);
    expect(listServed(h.db).map((repo) => repo.repoId)).toEqual([1, 21, 24]);
    expect(targetOf(h, "alice").removeRequestedAt).not.toBeNull();
    // The group is as written: the target is served on.
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await hosts.pass(3 * MIN);
    expect(targetOf(h, "acme").holdCode).toBeNull();
  });

  test("GitHub failing the group's write: the request fails, and neither the group's change nor anything else of the request is recorded", async () => {
    const { h } = await served();
    const before = everything(h);
    h.github.failing.add("setRunnerGroupRepositories");
    const res = await serve(h, [{ installationId: ACME, repoId: 24 }], [31]);
    expect(res.status).toBe(502);
    const after = everything(h);
    expect({ ...after, writes: 0 }).toEqual({ ...before, writes: 0 });
  });

  test("an organization that turns out to refuse runner groups when there is no room for its repositories one by one: refused, and a group created for another organization in the same request is taken away again", async () => {
    const { h, acmeApp } = await severalAccounts();
    // A second organization of the same App, whose plan refuses runner groups, and enough single repositories to leave room for two more targets.
    h.github.addInstallation({ id: 40, account: "beta", appRef: acmeApp, permissions: { ...ORG_PERMISSIONS } }, [
      { id: 41, fullName: "beta/one", private: true },
      { id: 42, fullName: "beta/two", private: true },
    ]);
    expect((await h.operator("POST", "/api/github/installations/40/accept", {})).status).toBe(200);
    h.github.groupsRefused.add("beta");
    const many = Array.from({ length: TARGET_CEILING - 3 }, (_, index) => ({ id: 300 + index, fullName: `alice/r${index}`, private: true }));
    h.github.reposOf.set(ALICE, many);
    expect((await serve(h, many.map((repo) => ({ installationId: ALICE, repoId: repo.id })))).status).toBe(200);
    expect(listTargets(h.db)).toHaveLength(TARGET_CEILING - 2);
    const before = everything(h);

    // One group each would fit; beta's two repositories one by one do not.
    const res = await serve(h, [
      { installationId: ACME, repoId: 21 },
      { installationId: 40, repoId: 41 },
      { installationId: 40, repoId: 42 },
    ]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "too_many_targets" });
    const after = everything(h);
    expect({ ...after, writes: 0 }).toEqual({ ...before, writes: 0 });
    expect(h.github.groups.size).toBe(0);
    expect(h.github.writes().slice(before.writes).map((call) => call.method)).toEqual(["createRunnerGroup", "createRunnerGroup", "deleteRunnerGroup"]);
  });
});

describe("a target that is being removed", () => {
  test("takes no minimum, maximum or pause: 409 target_removing, and nothing about it is changed", async () => {
    const { h } = await served();
    const hosts = fleet(h, 3);
    await hosts.pair(["linux-arm64"], 3);
    await hosts.pass(3 * MIN);
    const alice = targetOf(h, "alice");
    expect((await h.operator("PUT", `/api/targets/${alice.id}`, { min: 2 })).status).toBe(200);
    // Its repository is no longer served; its runner has not gone yet, so the target is still there, on its way out.
    expect((await serve(h, [], [31])).status).toBe(200);
    const removing = targetOf(h, "alice");
    expect(removing.removeRequestedAt).not.toBeNull();
    expect(removing.removedAt).toBeNull();
    const events = h.db.query("SELECT COUNT(*) AS n FROM target_events WHERE target_id = ?").get(alice.id);
    for (const body of [{ min: 0 }, { max: 3 }, { paused: true }, { min: 1, max: 2, paused: false }]) {
      const res = await h.operator("PUT", `/api/targets/${alice.id}`, body);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "target_removing" });
    }
    expect(targetOf(h, "alice")).toMatchObject({ min: 2, max: null, pausedAt: null });
    expect(h.db.query("SELECT COUNT(*) AS n FROM target_events WHERE target_id = ?").get(alice.id)).toEqual(events);
    // Gone altogether, it is unknown.
    await hosts.pass(4 * MIN);
    expect((await h.operator("PUT", `/api/targets/${alice.id}`, { min: 0 })).status).toBe(404);
  });
});

