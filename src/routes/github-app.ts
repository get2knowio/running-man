/** The GitHub App manifest flow: create the App, then install it. Operator only. */
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomBytes } from "crypto";
import { githubUnavailable, type Core } from "../core/context";
import { errorMessage } from "../core/log";
import { assertNoRunners } from "../db/settings";
import { GITHUB_TIMEOUT_MS } from "../github/credentials";
import { constantTimeEqual } from "../secrets";
import { errorHandler } from "./errors";

const STATE_COOKIE = "rm_github_app_state";

/** Repository runner registration needs administration; job correlation needs actions. */
export const APP_PERMISSIONS = { administration: "write", actions: "read", metadata: "read" } as const;

export function appManifest(baseUrl: string, isPublic: boolean) {
  const host = new URL(baseUrl).host;
  return {
    name: `Running Man (${host})`.slice(0, 34),
    url: baseUrl,
    redirect_url: `${baseUrl}/github-app/created`,
    setup_url: `${baseUrl}/github-app/installed`,
    setup_on_update: true,
    public: isPublic,
    default_permissions: APP_PERMISSIONS,
    default_events: [],
    // No hook_attributes: Running Man receives no webhooks, and GitHub rejects a
    // manifest whose webhook URL is a localhost address even when it is inactive.
  };
}

function htmlAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function manifestForm(action: string, value: unknown) {
  return `<!doctype html><html><head><title>Connecting GitHub App</title></head>
    <body onload="document.forms[0].submit()">
      <form method="post" action="${htmlAttribute(action)}">
        <input type="hidden" name="manifest" value="${htmlAttribute(JSON.stringify(value))}">
        <noscript><button type="submit">Continue to GitHub</button></noscript>
      </form>
    </body></html>`;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export function createGitHubAppRouter(core: Core, fetchImpl: Fetch = fetch): Hono {
  const router = new Hono();
  router.onError(errorHandler(core));
  const { config, credentials } = core;

  function setState(c: Context): string {
    const state = randomBytes(32).toString("base64url");
    setCookie(c, STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "Lax",
      secure: config.appUrl.startsWith("https://"),
      maxAge: 600,
      path: "/",
    });
    return state;
  }

  function validState(c: Context): boolean {
    const expected = getCookie(c, STATE_COOKIE);
    const received = c.req.query("state");
    return Boolean(expected && received && constantTimeEqual(expected, received));
  }

  const installUrl = (slug: string, state: string) =>
    `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`;

  // Starts the flow. `?recreate=1` replaces an App that lacks permissions.
  router.get("/new", (c) => {
    const recreate = c.req.query("recreate") === "1";
    const slug = credentials.slug();
    if (slug && !recreate) {
      if (credentials.status().installed) {
        return c.json({ error: "already_configured", message: "A GitHub App is already installed." }, 409);
      }
      return c.redirect(installUrl(slug, setState(c)));
    }
    // An unconfirmed container is no obstacle: a new App may be what it takes to remove its registration.
    if (recreate) assertNoRunners(core.db);
    const state = setState(c);
    return c.html(
      manifestForm(
        `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`,
        appManifest(config.appUrl, config.githubAppPublic)
      )
    );
  });

  // GitHub redirects here after creating the App.
  router.get("/created", async (c) => {
    if (!validState(c)) return c.json({ error: "invalid_state", message: "GitHub App setup state did not match." }, 400);
    const code = c.req.query("code");
    if (!code) return c.json({ error: "missing_code", message: "GitHub did not return an App manifest code." }, 400);
    assertNoRunners(core.db);

    let response: Response;
    let app: { id?: number; slug?: string; pem?: string };
    try {
      response = await fetchImpl(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
        method: "POST",
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });
      app = (await response.json()) as typeof app;
    } catch (error) {
      throw githubUnavailable(core, error);
    }
    if (!response.ok || !app.id || !app.slug || !app.pem) {
      return c.json({ error: "github_unavailable", message: "GitHub App creation could not be completed." }, 502);
    }

    // A runner may have started meanwhile; only the current App can retire it.
    assertNoRunners(core.db);
    credentials.saveApp(String(app.id), app.slug, app.pem);
    core.access.invalidate();
    core.bus.publish();
    return c.redirect(installUrl(app.slug, setState(c)));
  });

  // GitHub redirects here after the operator installs the App.
  router.get("/installed", async (c) => {
    if (!validState(c)) {
      return c.json({ error: "invalid_state", message: "GitHub App installation state did not match." }, 400);
    }
    const installationId = Number(c.req.query("installation_id"));
    if (!Number.isSafeInteger(installationId) || installationId < 1) {
      return c.json({ error: "invalid_installation", message: "GitHub did not return a valid installation." }, 400);
    }
    try {
      const owner = await credentials.resolveInstallationOwner(installationId);
      credentials.saveInstallation(installationId, owner);
    } catch (error) {
      core.log.error("installation_verification_failed", { error: errorMessage(error) });
      return c.json({ error: "github_unavailable", message: "GitHub App installation could not be verified." }, 502);
    }

    core.access.invalidate();
    core.bus.publish();
    deleteCookie(c, STATE_COOKIE, { path: "/" });
    return c.redirect("/settings?github_app_connected=1");
  });

  return router;
}
