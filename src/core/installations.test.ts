import { describe, expect, test } from "bun:test";
import { cloud, cloudHarness, events, run } from "../../tests/cloud-support";
import { createHarness, selectRepo, view, type Harness } from "../../tests/support";
import type { InstallationInfo } from "../github/client";
import { getAccepted } from "../db/installations";
import type { InstallationsView } from "./installations";

const MIN = 60_000;
const SECOND = 8;

const second = (change: Partial<InstallationInfo> = {}): InstallationInfo => ({
  id: SECOND,
  account: "alice",
  accountType: "User",
  repositorySelection: "all",
  permissions: { administration: "write", actions: "read", metadata: "read", actions_variables: "write" },
  suspended: false,
  htmlUrl: "https://github.com/settings/installations/8",
  ...change,
});

const installations = async (h: Harness): Promise<InstallationsView> => h.json(h.operator("GET", "/api/github/installations"));

/** The installation in use, plus one on a second account that nobody has accepted. */
function twoAccounts(h: Harness, change: Partial<InstallationInfo> = {}) {
  h.github.installations.push(second(change));
  h.github.reposOf.set(SECOND, [{ id: 20, fullName: "alice/personal-private", private: true }]);
}

describe("the installations of the App", () => {
  test("every installation GitHub lists is shown with its account, kind, selection and permissions; exactly one is in use", async () => {
    const h = createHarness();
    twoAccounts(h, { suspended: true });
    const shown = await installations(h);
    expect(shown.fresh).toBe(true);
    expect(shown.installations.map(({ permissions: _permissions, ...rest }) => rest)).toEqual([
      { id: 7, account: "octo", accountType: "Organization", repositorySelection: "selected", suspended: false, inUse: true, serving: false, accepted: true, settingsUrl: "https://github.com/organizations/octo/settings/installations/7", appRef: "app_1" },
      { id: SECOND, account: "alice", accountType: "User", repositorySelection: "all", suspended: true, inUse: false, serving: false, accepted: false, settingsUrl: "https://github.com/settings/installations/8", appRef: "app_1" },
    ]);
    expect(shown.gone).toEqual([]);
  });

  test("permissions are compared three ways: granted, awaiting approval, and not requested by the App at all", async () => {
    const h = createHarness();
    twoAccounts(h);
    // An App of an earlier release: it does not request the switch's permission.
    let [inUse, other] = (await installations(h)).installations;
    const status = (entry: typeof inUse, key: string) => entry!.permissions.find((permission) => permission.key === key)!;
    expect(status(inUse, "administration")).toMatchObject({ group: "runners", status: "granted" });
    expect(status(inUse, "actions_variables")).toMatchObject({ group: "switch", status: "not_requested", label: "Repository permissions → Variables: Read and write" });
    expect(status(inUse, "organization_administration")).toMatchObject({ group: "spend", status: "not_requested" });
    // A personal account has no organization permissions to grant.
    expect(status(other, "organization_administration").status).toBe("not_applicable");
    expect(status(other, "actions_variables").status).toBe("granted");

    // The owner adds it to the App: each installation must now approve it.
    h.github.app.permissions.actions_variables = "write";
    h.clock.advance(2 * MIN);
    [inUse] = (await installations(h)).installations;
    expect(status(inUse, "actions_variables").status).toBe("approval_pending");
    expect((await view(h)).github.installations).toEqual({ count: 2, approvalPending: true });

    h.github.grantVariables("write");
    h.clock.advance(2 * MIN);
    [inUse] = (await installations(h)).installations;
    expect(status(inUse, "actions_variables").status).toBe("granted");
    expect((await view(h)).github.installations.approvalPending).toBe(false);
  });

  test("the App's owner is shown; its settings address is constructed and said not to be confirmed; whether it is public is not known for an App of an earlier release", async () => {
    const h = createHarness();
    const { app } = await installations(h);
    expect(app).toEqual({
      slug: "running-man-test",
      owner: "octo",
      ownerType: "Organization",
      createdPublic: null,
      links: {
        install: "/github-app/install",
        settings: { url: "https://github.com/organizations/octo/settings/apps/running-man-test", confirmed: false },
        permissions: { url: "https://github.com/organizations/octo/settings/apps/running-man-test/permissions", confirmed: false },
      },
    });
    h.github.app = { ...h.github.app, owner: "alice", ownerType: "User" };
    h.clock.advance(2 * MIN);
    expect((await installations(h)).app.links.settings).toEqual({ url: "https://github.com/settings/apps/running-man-test", confirmed: false });
  });

  test("GitHub is asked at most once a minute, however often the list is opened", async () => {
    const h = createHarness();
    for (let n = 0; n < 20; n++) await installations(h);
    expect(h.github.count("listInstallations")).toBe(1);
    h.clock.advance(MIN);
    await installations(h);
    expect(h.github.count("listInstallations")).toBe(2);
  });

  test("when GitHub cannot be asked the earlier answer is shown and said not to be fresh", async () => {
    const h = createHarness();
    await installations(h);
    h.github.failing.add("listInstallations");
    h.clock.advance(2 * MIN);
    const shown = await installations(h);
    expect(shown.fresh).toBe(false);
    expect(shown.installations).toHaveLength(1);
  });

  test("an installation nobody accepted is never asked for its repositories", async () => {
    const h = createHarness();
    twoAccounts(h);
    const repos = (await h.json(h.operator("GET", "/api/github/repos"))) as Array<{ fullName: string }>;
    expect(repos.map((repo) => repo.fullName)).toEqual(["octo/private-repo"]);
    await run(h, 30 * MIN);
    // Nothing at all was asked as that installation.
    expect(h.github.log.filter((entry) => entry.installationId === SECOND)).toEqual([]);
    const refused = await h.operator("PUT", "/api/github/repo", { repoId: 20, installationId: SECOND });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: "installation_not_accepted" });
    expect(h.github.log.filter((entry) => entry.installationId === SECOND)).toEqual([]);
  });

  test("accepting one lists its repositories with their account, and records who accepted it", async () => {
    const h = createHarness();
    twoAccounts(h);
    const res = await h.operator("POST", `/api/github/installations/${SECOND}/accept`, {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as InstallationsView).installations.map((entry) => [entry.id, entry.accepted, entry.inUse])).toEqual([
      [7, true, true],
      [SECOND, true, false],
    ]);
    expect(events(h).at(-1)).toMatchObject({ type: "installation_accepted", cause: "operator", by: "alice", detail: { installationId: SECOND, account: "alice", accountType: "User" } });
    // Accepting twice records once.
    await h.operator("POST", `/api/github/installations/${SECOND}/accept`, {});
    expect(events(h).filter((event) => event.type === "installation_accepted")).toHaveLength(1);
    const repos = await h.json(h.operator("GET", "/api/github/repos"));
    expect(repos).toEqual([
      { id: 1, fullName: "octo/private-repo", private: true, installationId: 7, account: "octo" },
      { id: 20, fullName: "alice/personal-private", private: true, installationId: SECOND, account: "alice" },
    ]);
  });

  test("an id GitHub does not list for this App cannot be accepted", async () => {
    const h = createHarness();
    for (const id of [999, 0, "abc"]) {
      const res = await h.operator("POST", `/api/github/installations/${id}/accept`, {});
      expect([400, 404]).toContain(res.status);
    }
    expect(getAccepted(h.db, 999)).toBeNull();
    h.github.failing.add("listInstallations");
    h.clock.advance(2 * MIN);
    expect((await h.operator("POST", `/api/github/installations/${SECOND}/accept`, {})).status).toBe(502);
  });

  test("choosing a repository of another accepted installation moves the installation in use", async () => {
    const h = createHarness();
    twoAccounts(h);
    await selectRepo(h);
    await h.operator("POST", `/api/github/installations/${SECOND}/accept`, {});
    const res = await h.operator("PUT", "/api/github/repo", { repoId: 20, installationId: SECOND });
    expect(res.status).toBe(200);
    expect(h.credentials.installationId()).toBe(SECOND);
    expect(h.credentials.status().owner).toBe("alice");
    const shown = await installations(h);
    expect(shown.installations.map((entry) => [entry.id, entry.inUse])).toEqual([[7, false], [SECOND, true]]);
    expect((await cloud(h)).repository).toBe("alice/personal-private");
    // The switch of the new repository is read with the new installation's permission.
    await run(h, 2 * MIN);
    // The first installation may not read variables; the second may.
    expect((await cloud(h))).toMatchObject({ access: "write", state: { kind: "own", stale: false } });
  });

  test("a suspended installation, even accepted, offers no repositories and cannot be chosen", async () => {
    const h = createHarness();
    twoAccounts(h);
    await h.operator("POST", `/api/github/installations/${SECOND}/accept`, {});
    h.github.installations[1]!.suspended = true;
    h.clock.advance(2 * MIN);
    expect(((await h.json(h.operator("GET", "/api/github/repos"))) as unknown[]).length).toBe(1);
    expect((await h.operator("PUT", "/api/github/repo", { repoId: 20, installationId: SECOND })).status).toBe(422);
  });

  test("an accepted installation that disappears is marked gone, shown as gone and never used", async () => {
    const h = createHarness();
    twoAccounts(h);
    await h.operator("POST", `/api/github/installations/${SECOND}/accept`, {});
    h.github.installations.pop();
    h.clock.advance(2 * MIN);
    const shown = await installations(h);
    expect(shown.installations.map((entry) => entry.id)).toEqual([7]);
    expect(shown.gone).toEqual([{ id: SECOND, account: "alice" }]);
    expect(getAccepted(h.db, SECOND)!.goneAt).not.toBeNull();
    expect((await h.operator("PUT", "/api/github/repo", { repoId: 20, installationId: SECOND })).status).toBe(422);
    // GitHub lists the same installation again (its ids are never given to another): it is the one the operator accepted.
    h.github.installations.push(second());
    h.clock.advance(2 * MIN);
    expect((await installations(h)).installations[1]).toMatchObject({ id: SECOND, accepted: true });
  });

  test("the installation in use is refreshed while the server runs, so a new grant shows without a restart", async () => {
    const h = await cloudHarness();
    expect((await view(h)).github.installations).toEqual({ count: 1, approvalPending: false });
    twoAccounts(h);
    await run(h, 11 * MIN);
    expect((await view(h)).github.installations.count).toBe(2);
  });
});
