import { describe, expect, test } from "bun:test";
import { APP_URL, createHarness, launch, ready, report, TEST_PRIVATE_KEY, startOne } from "../../tests/support";
import { newAppPath } from "../../shared/organization";
import { APP_NAME_LIMIT, appManifest, appName } from "./github-app";

const asOperator = { "Remote-User": "alice" };

function manifestOf(html: string) {
  const value = /name="manifest" value="([^"]*)"/.exec(html)![1]!;
  return JSON.parse(value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&"));
}

const stateCookie = (res: Response) => /rm_github_app_state=([^;]+)/.exec(res.headers.get("set-cookie")!)![1]!;

describe("GitHub App manifest flow", () => {
  test("requests exactly the permissions runners and the cloud switch need, and not the one only the availability heartbeat needs", async () => {
    const h = createHarness({ connected: false });
    const res = await h.app.request("/github-app/new", { headers: asOperator });
    expect(res.status).toBe(200);
    const manifest = manifestOf(await res.text());
    // 0.5.0 added the one permission for the switch variable, and nothing else: no organization permission by default.
    // 0.6.0 adds none: "Actions: Read and write", which dispatching the heartbeat workflow needs, allows far more
    // than the heartbeat does, so no App asks for it unless its owner adds it for a heartbeat that is turned on.
    expect(manifest.default_permissions).toEqual({ administration: "write", actions: "read", metadata: "read", actions_variables: "write" });
    expect(manifest.default_permissions.actions).not.toBe("write");
    expect(JSON.stringify(manifest)).not.toContain("organization_administration");
    expect(manifest.redirect_url).toBe(`${APP_URL}/github-app/created`);
  });

  test("declares no webhook, so a localhost APP_URL is accepted by GitHub", () => {
    for (const url of ["http://localhost:3000", "https://runners.example.com"]) {
      const manifest = appManifest(url, false) as Record<string, unknown>;
      expect(manifest).not.toHaveProperty("hook_attributes");
      expect(manifest.default_events).toEqual([]);
      expect(JSON.stringify(manifest)).not.toContain("webhook");
    }
  });

  test.each([["/github-app/new"], ["/github-app/created?code=x&state=y"], ["/github-app/installed?installation_id=1&state=y"]])(
    "requires an authenticated operator: %s",
    async (path) => {
      const h = createHarness({ connected: false });
      const res = await h.app.request(path);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/login");
      expect(h.credentials.status().created).toBe(false);
    }
  );

  test("creates then installs the App", async () => {
    const h = createHarness({
      connected: false,
      fetch: async () => Response.json({ id: 9, slug: "my-app", pem: TEST_PRIVATE_KEY }, { status: 201 }),
    });
    const start = await h.app.request("/github-app/new", { headers: asOperator });
    const state = stateCookie(start);
    const headers = (value: string) => ({ ...asOperator, Cookie: `rm_github_app_state=${value}` });

    const bad = await h.app.request(`/github-app/created?code=c&state=wrong`, { headers: headers(state) });
    expect(bad.status).toBe(400);

    const created = await h.app.request(`/github-app/created?code=c&state=${state}`, { headers: headers(state) });
    expect(created.status).toBe(302);
    expect(created.headers.get("location")).toContain("https://github.com/apps/my-app/installations/new");
    const installState = stateCookie(created);

    const installed = await h.app.request(`/github-app/installed?installation_id=5&state=${installState}`, {
      headers: headers(installState),
    });
    expect(installed.headers.get("location")).toBe("/settings?github_app_connected=1");
    expect(h.credentials.status()).toEqual({ created: true, installed: true, owner: "octo" });
  });

  test("refuses a second App unless asked to add one; an App is never replaced (010)", async () => {
    const h = createHarness();
    const res = await h.app.request("/github-app/new", { headers: asOperator });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "already_configured" });
    const add = await h.app.request("/github-app/new?add=1", { headers: asOperator });
    expect(add.status).toBe(200);
    // What 0.6.x called re-creating replaced the App. Nothing does that any more.
    const recreate = await h.app.request("/github-app/new?recreate=1", { headers: asOperator });
    expect(recreate.status).toBe(410);
    expect(await recreate.text()).not.toContain("<form");
  });

  test("a further App is added while a runner is active: nothing of the App in use is touched", async () => {
    const { h, token } = await ready();
    await launch(h, token);
    const res = await h.app.request("/github-app/new?add=1", { headers: asOperator });
    expect(res.status).toBe(200);
  });

  test("a further App is added although a container is unconfirmed", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.failing.add("deleteRunner");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    expect((await h.app.request("/github-app/new?add=1", { headers: asOperator })).status).toBe(200);
  });

  test("a runner that starts while GitHub is answering keeps its App: the new one is stored beside it", async () => {
    let duringConversion = async () => {};
    const { h } = await ready({
      fetch: async () => {
        await duringConversion();
        return Response.json({ id: 9, slug: "other-app", pem: TEST_PRIVATE_KEY }, { status: 201 });
      },
    });
    const before = h.db.query("SELECT * FROM github_apps").all();
    const state = stateCookie(await h.app.request("/github-app/new?add=1", { headers: asOperator }));
    duringConversion = async () => void startOne(h);
    const res = await h.app.request(`/github-app/created?code=c&state=${state}`, {
      headers: { ...asOperator, Cookie: `rm_github_app_state=${state}` },
    });
    expect(res.status).toBe(302);
    expect(h.credentials.slug()).toBe("running-man-test");
    expect(h.credentials.status().installed).toBe(true);
    expect(h.credentials.installationId()).toBe(7);
    // The first App's row is as it was, to the byte; the second is beside it.
    expect(h.db.query("SELECT * FROM github_apps WHERE id = 'app_1'").all()).toEqual(before);
    expect(h.credentials.apps().map((app) => app.slug)).toEqual(["running-man-test", "other-app"]);
  });

  test("reports a conversion that GitHub never answers", async () => {
    let signal: AbortSignal | null | undefined;
    const h = createHarness({
      connected: false,
      fetch: async (_url, init) => {
        signal = init?.signal;
        throw new Error("timed out");
      },
    });
    const state = stateCookie(await h.app.request("/github-app/new", { headers: asOperator }));
    const res = await h.app.request(`/github-app/created?code=c&state=${state}`, {
      headers: { ...asOperator, Cookie: `rm_github_app_state=${state}` },
    });
    expect(res.status).toBe(502);
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe("installing the App on a further account (006)", () => {
  const headers = (value: string) => ({ ...asOperator, Cookie: `rm_github_app_state=${value}` });
  const appRow = (h: ReturnType<typeof createHarness>) => h.db.query("SELECT * FROM github_apps").all();

  test("starts from the existing App, with a fresh state, and touches nothing", async () => {
    const h = createHarness();
    const before = JSON.stringify(appRow(h));
    const res = await h.app.request("/github-app/install", { headers: asOperator });
    expect(res.status).toBe(302);
    const location = res.headers.get("location")!;
    expect(location).toStartWith("https://github.com/apps/running-man-test/installations/new?state=");
    expect(location).toContain(stateCookie(res));
    expect(JSON.stringify(appRow(h))).toBe(before);
    // Without an App there is nothing to install.
    const none = createHarness({ connected: false });
    expect((await none.app.request("/github-app/install", { headers: asOperator })).status).toBe(409);
    expect((await h.app.request("/github-app/install")).headers.get("location")).toBe("/login");
  });

  test("a second installation is accepted; the first stays in use, and the App and the connected repository are untouched", async () => {
    const h = createHarness({ credentialFetch: async () => Response.json({ account: { login: "alice" }, target_type: "User" }) });
    await h.operator("PUT", "/api/github/repo", { repoId: 1 });
    const before = { app: JSON.stringify(appRow(h)), settings: JSON.stringify(h.db.query("SELECT repo_id, repo_full_name FROM settings").all()) };
    const state = stateCookie(await h.app.request("/github-app/install", { headers: asOperator }));
    const res = await h.app.request(`/github-app/installed?installation_id=8&setup_action=install&state=${state}`, { headers: headers(state) });
    expect(res.headers.get("location")).toBe("/settings?github_app_installed=1");
    expect(h.credentials.installationId()).toBe(7);
    expect(h.credentials.status().owner).toBe("octo");
    expect(JSON.stringify(appRow(h))).toBe(before.app);
    expect(JSON.stringify(h.db.query("SELECT repo_id, repo_full_name FROM settings").all())).toBe(before.settings);
    expect(h.db.query("SELECT id, account_login, account_type, gone_at FROM github_installations ORDER BY id").all()).toEqual([
      { id: 7, account_login: "octo", account_type: null, gone_at: null },
      { id: 8, account_login: "alice", account_type: "User", gone_at: null },
    ]);
    expect(h.db.query("SELECT type, cause FROM cloud_events").all()).toEqual([{ type: "installation_accepted", cause: "system" }]);
    // Accepted by whoever was signed in when GitHub came back, not by a placeholder.
    expect(h.db.query("SELECT accepted_by FROM github_installations WHERE id = 8").get()).toEqual({ accepted_by: "alice" });
  });

  test("an installation that is not this App's is refused, and nothing is accepted", async () => {
    const h = createHarness({ credentialFetch: async () => Response.json({ message: "Not Found" }, { status: 404 }) });
    const state = stateCookie(await h.app.request("/github-app/install", { headers: asOperator }));
    const res = await h.app.request(`/github-app/installed?installation_id=12345&state=${state}`, { headers: headers(state) });
    expect(res.status).toBe(502);
    expect(h.credentials.installationId()).toBe(7);
    expect(h.db.query("SELECT id FROM github_installations").all()).toEqual([{ id: 7 }]);
  });

  test("a state that is not ours is refused; GitHub's return after approving permissions carries none and nothing it says is acted on", async () => {
    const h = createHarness();
    const forged = await h.app.request("/github-app/installed?installation_id=8&state=forged", { headers: headers("other") });
    expect(forged.status).toBe(400);
    const update = await h.app.request("/github-app/installed?installation_id=8&setup_action=update", { headers: asOperator });
    expect(update.headers.get("location")).toBe("/settings?github_app_updated=1");
    expect(h.db.query("SELECT id FROM github_installations").all()).toEqual([{ id: 7 }]);
    expect(h.credentials.installationId()).toBe(7);
  });

  test("adding an App under an organization, as the Settings page asks for it: the form goes to that organization, asks for the organization's runners, and the owner is kept with the App", async () => {
    const h = createHarness({ fetch: async () => Response.json({ id: 9, slug: "my-app", pem: TEST_PRIVATE_KEY }, { status: 201 }) });
    const start = await h.app.request(newAppPath({ add: true, owner: "my-org" }), { headers: asOperator });
    expect(start.status).toBe(200);
    const form = await start.text();
    expect(form).toContain('action="https://github.com/organizations/my-org/settings/apps/new');
    expect(form).toContain("organization_self_hosted_runners&quot;:&quot;write");
    const state = stateCookie(start);
    const created = /rm_github_app_created=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
    const res = await h.app.request(`/github-app/created?code=c&state=${state}`, { headers: { ...asOperator, Cookie: `rm_github_app_state=${state}; rm_github_app_created=${created}` } });
    expect(res.status).toBe(302);
    expect(h.credentials.apps().at(-1)).toMatchObject({ slug: "my-app", createdOwner: "my-org" });
    // The App in use is the one it was.
    expect(h.credentials.slug()).toBe("running-man-test");
  });

  test("a person's App does not ask for an organization's permission", async () => {
    const form = await (await createHarness().app.request(newAppPath({ add: true }), { headers: asOperator })).text();
    expect(form).not.toContain("organization_self_hosted_runners");
  });

  test("the ninth App is refused before any form is shown", async () => {
    const h = createHarness();
    for (let n = 2; n <= 8; n++) h.credentials.addApp(String(100 + n), `app-${n}`, TEST_PRIVATE_KEY);
    const res = await h.app.request(newAppPath({ add: true, owner: "my-org" }), { headers: asOperator });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "too_many_apps" });
  });

  test.each(["..%2Fevil", "two%20words", "-lead", "x".repeat(40)])("adding with owner=%s is refused before any form is shown", async (owner) => {
    const res = await createHarness().app.request(`/github-app/new?add=1&owner=${owner}`, { headers: asOperator });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_request" });
  });

  test("the App can be registered under an organization, and what was asked for is remembered", async () => {
    const h = createHarness({ connected: false, env: { GITHUB_APP_PUBLIC: "true" }, fetch: async () => Response.json({ id: 9, slug: "my-app", pem: TEST_PRIVATE_KEY }, { status: 201 }) });
    const start = await h.app.request("/github-app/new?owner=my-org", { headers: asOperator });
    const html = await start.text();
    expect(html).toContain('action="https://github.com/organizations/my-org/settings/apps/new');
    expect(manifestOf(html).public).toBe(true);
    const cookies = start.headers.get("set-cookie")!;
    const state = stateCookie(start);
    const created = /rm_github_app_created=([^;]+)/.exec(cookies)![1]!;
    const res = await h.app.request(`/github-app/created?code=c&state=${state}`, { headers: { ...asOperator, Cookie: `rm_github_app_state=${state}; rm_github_app_created=${created}` } });
    expect(res.status).toBe(302);
    expect(h.credentials.created()).toEqual({ public: true, owner: "my-org" });
    // An owner that is not a GitHub account name is refused before any form is shown.
    const bad = await createHarness({ connected: false }).app.request("/github-app/new?owner=..%2Fevil", { headers: asOperator });
    expect(bad.status).toBe(400);
  });
});

describe("the suggested App name", () => {
  test("names the owner and a short form of the address, whole, within GitHub's limit", () => {
    expect(appName("https://running-man.lab.example.org", "my-org")).toBe("Running Man (my-org lab)");
    expect(appName("https://running-man.lab.example.org")).toBe("Running Man (lab.example.org)");
    expect(appName("http://localhost:3000")).toBe("Running Man (localhost:3000)");
    expect(appName("https://ci.example.org", "octo")).toBe("Running Man (octo ci.example.org)");
  });

  test("never exceeds the limit and never loses its closing bracket", () => {
    const cases: [string, string][] = [
      ["https://running-man.a-very-long-subdomain-name.example.org", "an-organization-with-a-long-name"],
      ["https://a-very-long-subdomain-name-indeed.example.org", ""],
      ["https://running-man.lab.example.org", "my-org"],
    ];
    for (const [url, owner] of cases) {
      const name = appName(url, owner);
      expect(name.length).toBeLessThanOrEqual(APP_NAME_LIMIT);
      expect(name.endsWith(")")).toBe(true);
    }
  });

  test("has only what a name suggested before had: letters, digits, hyphens, dots, a port's colon, spaces and the brackets; no slash", () => {
    const owners = ["", "my-org", "octo", "x".repeat(39), "an-organization-with-a-long-name", "exactly-nineteen-ch", "twenty-characters-ab"];
    const urls = ["https://running-man.lab.example.org", "https://ci.example.org", "http://localhost:3000", "https://running-man.a-very-long-subdomain-name.example.org", "https://x.org"];
    for (const owner of owners) {
      for (const url of urls) {
        const name = appName(url, owner);
        expect(name).toMatch(/^Running Man \([A-Za-z0-9.:-]+( [A-Za-z0-9.:-]+)?\)$/);
        expect(name.length).toBeLessThanOrEqual(APP_NAME_LIMIT);
        // The owner comes first and whole, as far as there is room.
        if (owner) expect(name.startsWith(`Running Man (${owner.slice(0, 20)}`)).toBe(true);
      }
    }
  });

  test("two owners of one address are suggested different names", () => {
    const url = "https://running-man.lab.example.org";
    expect(appName(url, "my-org")).not.toBe(appName(url));
    expect(appManifest(url, false, "my-org").name).toBe("Running Man (my-org lab)");
  });
});
