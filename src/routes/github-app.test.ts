import { describe, expect, test } from "bun:test";
import { APP_URL, createHarness, launch, ready, report, TEST_PRIVATE_KEY, startOne } from "../../tests/support";
import { appManifest } from "./github-app";

const asOperator = { "Remote-User": "alice" };

function manifestOf(html: string) {
  const value = /name="manifest" value="([^"]*)"/.exec(html)![1]!;
  return JSON.parse(value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&"));
}

const stateCookie = (res: Response) => /rm_github_app_state=([^;]+)/.exec(res.headers.get("set-cookie")!)![1]!;

describe("GitHub App manifest flow", () => {
  test("requests exactly the permissions runners and the cloud switch need", async () => {
    const h = createHarness({ connected: false });
    const res = await h.app.request("/github-app/new", { headers: asOperator });
    expect(res.status).toBe(200);
    const manifest = manifestOf(await res.text());
    // 0.5.0 adds the one permission for the switch variable, and nothing else: no organization permission by default.
    expect(manifest.default_permissions).toEqual({ administration: "write", actions: "read", metadata: "read", actions_variables: "write" });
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

  test("refuses a second App unless asked to re-create it", async () => {
    const h = createHarness();
    const res = await h.app.request("/github-app/new", { headers: asOperator });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "already_configured" });
    const recreate = await h.app.request("/github-app/new?recreate=1", { headers: asOperator });
    expect(recreate.status).toBe(200);
  });

  test("does not replace the App while a runner is active", async () => {
    const { h, token } = await ready();
    await launch(h, token);
    const res = await h.app.request("/github-app/new?recreate=1", { headers: asOperator });
    expect(res.status).toBe(409);
  });

  test("replaces the App although a container is unconfirmed: a lost Mac must not lock it", async () => {
    const { h, token } = await ready();
    const runner = await launch(h, token);
    h.github.failing.add("deleteRunner");
    await report(h, token, runner.id, { type: "container_exited", exitCode: 1 });
    expect((await h.app.request("/github-app/new?recreate=1", { headers: asOperator })).status).toBe(200);
  });

  test("does not replace the App when a runner starts while GitHub is answering", async () => {
    let duringConversion = async () => {};
    const { h } = await ready({
      fetch: async () => {
        await duringConversion();
        return Response.json({ id: 9, slug: "other-app", pem: TEST_PRIVATE_KEY }, { status: 201 });
      },
    });
    const state = stateCookie(await h.app.request("/github-app/new?recreate=1", { headers: asOperator }));
    duringConversion = async () => void startOne(h);
    const res = await h.app.request(`/github-app/created?code=c&state=${state}`, {
      headers: { ...asOperator, Cookie: `rm_github_app_state=${state}` },
    });
    expect(res.status).toBe(409);
    expect(h.credentials.slug()).toBe("running-man-test");
    expect(h.credentials.status().installed).toBe(true);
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
