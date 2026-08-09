import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomBytes, timingSafeEqual } from "crypto";
import {
  getGitHubAppSlug,
  resolveGitHubAppInstallationOwner,
  saveGitHubApp,
  saveGitHubAppInstallation,
} from "../github/credentials";

export const githubAppRouter = new Hono();

const STATE_COOKIE = "rm_github_app_state";

function appUrl(): string {
  const url = process.env.APP_URL?.replace(/\/$/, "");
  if (!url) throw new Error("APP_URL is required to connect GitHub.");
  return url;
}

function secureCookie() {
  return process.env.APP_URL?.startsWith("https://") ?? false;
}

function validState(expected: string | undefined, received: string | undefined): boolean {
  if (!expected || !received || expected.length !== received.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(received));
}

function setState(c: Parameters<typeof setCookie>[0], state: string) {
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: secureCookie(),
    maxAge: 600,
    path: "/",
  });
}

function manifest(baseUrl: string) {
  const host = new URL(baseUrl).host;
  return {
    name: `Running Man (${host})`,
    url: baseUrl,
    redirect_url: `${baseUrl}/github-app/created`,
    setup_url: `${baseUrl}/github-app/installed`,
    setup_on_update: true,
    public: process.env.GITHUB_APP_PUBLIC === "true",
    default_permissions: {
      metadata: "read",
      actions: "write",
    },
    default_events: [],
    hook_attributes: {
      url: `${baseUrl}/github-app/webhook`,
      active: false,
    },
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

// GET /github-app/new — starts the browser-driven GitHub App manifest flow.
githubAppRouter.get("/new", (c) => {
  let baseUrl: string;
  try {
    baseUrl = appUrl();
    if (!process.env.APP_SECRET) {
      throw new Error("APP_SECRET is required before creating a GitHub App.");
    }
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }

  const state = randomBytes(32).toString("base64url");
  setState(c, state);
  const slug = getGitHubAppSlug();
  if (slug) {
    return c.redirect(`https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`);
  }
  return c.html(
    manifestForm(
      `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`,
      manifest(baseUrl)
    )
  );
});

// GET /github-app/created — GitHub redirects here after creating the App.
githubAppRouter.get("/created", async (c) => {
  const state = c.req.query("state");
  const expected = getCookie(c, STATE_COOKIE);
  if (!validState(expected, state)) {
    return c.json({ error: "GitHub App setup state did not match." }, 400);
  }

  const code = c.req.query("code");
  if (!code) return c.json({ error: "GitHub did not return an App manifest code." }, 400);

  const response = await fetch(
    `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
    { method: "POST", headers: { Accept: "application/vnd.github+json" } }
  );
  const app = await response.json() as { id?: number; slug?: string; pem?: string };
  if (!response.ok || !app.id || !app.slug || !app.pem) {
    return c.json({ error: "GitHub App creation could not be completed." }, 502);
  }

  saveGitHubApp(String(app.id), app.slug, app.pem);
  const installState = randomBytes(32).toString("base64url");
  setState(c, installState);
  return c.redirect(
    `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new?state=${encodeURIComponent(installState)}`
  );
});

// GET /github-app/installed — GitHub redirects here after the operator installs the App.
githubAppRouter.get("/installed", async (c) => {
  const state = c.req.query("state");
  const expected = getCookie(c, STATE_COOKIE);
  if (!validState(expected, state)) {
    return c.json({ error: "GitHub App installation state did not match." }, 400);
  }

  const installationId = Number(c.req.query("installation_id"));
  if (!Number.isSafeInteger(installationId) || installationId < 1) {
    return c.json({ error: "GitHub did not return a valid installation." }, 400);
  }

  try {
    const owner = await resolveGitHubAppInstallationOwner(installationId);
    saveGitHubAppInstallation(installationId, owner);
  } catch (error) {
    return c.json(
      { error: `GitHub App installation could not be verified: ${error instanceof Error ? error.message : String(error)}` },
      502
    );
  }

  deleteCookie(c, STATE_COOKIE, { path: "/" });
  return c.redirect("/settings?github_app_connected=1");
});
