/** The GitHub App manifest flow: create the App, then install it. Operator only. */
import { ORGANIZATION } from "../../shared/organization";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomBytes } from "crypto";
import { githubUnavailable, type Core } from "../core/context";
import { appendCloudEvent } from "../db/cloud-events";
import { acceptInstallation } from "../db/installations";
import { errorMessage } from "../core/log";
import { APP_CEILING, AppCeilingError, AppExistsError, GITHUB_TIMEOUT_MS } from "../github/credentials";
import { constantTimeEqual } from "../secrets";
import { errorHandler } from "./errors";

const STATE_COOKIE = "rm_github_app_state";

/**
 * Repository runner registration needs administration; job correlation needs to read actions;
 * the cloud switch reads and writes one Actions variable. Nothing else is requested. In particular
 * not "Actions: Read and write", which only the availability heartbeat needs and which allows far
 * more than the heartbeat does: an operator who turns the heartbeat on adds it to the App in GitHub.
 * Nor the organization permission for billing figures, which is opt-in too.
 */
export const APP_PERMISSIONS = { administration: "write", actions: "read", metadata: "read", actions_variables: "write" } as const;

const CREATED_COOKIE = "rm_github_app_created";

/** GitHub's limit on a GitHub App's name. Names are unique across all of GitHub. */
export const APP_NAME_LIMIT = 34;

/**
 * The name suggested to GitHub: "Running Man (<owner> <where>)". The owner is part of it because one
 * server address re-created under another account would otherwise suggest a name GitHub has already
 * given out. The address is shortened label by label rather than cut, so the name never ends mid-word
 * with its bracket missing. The operator can still change it on GitHub's page.
 *
 * Owner and address are set apart by a space, not by "/". GitHub's rule, as its documentation states it
 * ("Registering a GitHub App", read in its source, github/docs, on 2026-12-27): at most 34 characters,
 * unique across GitHub, and shown "converted to lowercase, with spaces replaced by `-`, and with special
 * characters replaced". It names no character it refuses. The letters, digits, hyphens, dots, brackets
 * and spaces are what a name suggested by 0.6.0 already had; whether the form takes a "/" is not known.
 */
export function appName(baseUrl: string, owner = ""): string {
  const host = new URL(baseUrl).host;
  const labels = host.split(".");
  const withoutOwn = labels.length > 1 && labels[0] === "running-man" ? labels.slice(1) : labels;
  const room = APP_NAME_LIMIT - "Running Man ()".length;
  const prefix = owner ? `${owner} ` : "";
  const wheres = [host, withoutOwn.join("."), withoutOwn[0]!];
  const where = wheres.find((candidate) => prefix.length + candidate.length <= room);
  const qualifier = where !== undefined ? prefix + where : (prefix + withoutOwn[0]!).slice(0, room).trimEnd();
  return `Running Man (${qualifier})`;
}

/**
 * What an App registered under an organization requests besides: registering runners at organization
 * level, into the one runner group Running Man creates there (010). A person's account has no such thing.
 */
export const ORGANIZATION_APP_PERMISSIONS = { ...APP_PERMISSIONS, organization_self_hosted_runners: "write" } as const;

export function appManifest(baseUrl: string, isPublic: boolean, owner = "") {
  return {
    name: appName(baseUrl, owner),
    url: baseUrl,
    redirect_url: `${baseUrl}/github-app/created`,
    setup_url: `${baseUrl}/github-app/installed`,
    setup_on_update: true,
    public: isPublic,
    default_permissions: owner ? ORGANIZATION_APP_PERMISSIONS : APP_PERMISSIONS,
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

  function createdAs(c: Context): { public: boolean; owner: string } | null {
    try {
      const value = JSON.parse(getCookie(c, CREATED_COOKIE) ?? "");
      if (typeof value.public === "boolean" && typeof value.owner === "string" && (value.owner === "" || ORGANIZATION.test(value.owner))) {
        return { public: value.public, owner: value.owner };
      }
    } catch {
      // Not known: stored as such.
    }
    return null;
  }

  const operatorOf = (c: Context): string => (c as unknown as { get(key: "session"): { userId?: string } | undefined }).get("session")?.userId ?? "operator";

  const installUrl = (slug: string, state: string) =>
    `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`;

  // Starts the flow. `?add=1` registers a further App beside those there are; no App is ever replaced.
  router.get("/new", (c) => {
    if (c.req.query("recreate") === "1") {
      return c.json({ error: "gone", message: "A GitHub App is no longer replaced. Add a further App in Settings, and remove one that is not used." }, 410);
    }
    const add = c.req.query("add") === "1";
    const slug = credentials.slug();
    if (slug && !add) {
      if (credentials.status().installed) {
        return c.json({ error: "already_configured", message: "A GitHub App is already installed." }, 409);
      }
      return c.redirect(installUrl(slug, setState(c)));
    }
    if (credentials.apps().length >= APP_CEILING) {
      return c.json({ error: "too_many_apps", message: `This release keeps at most ${APP_CEILING} GitHub Apps. Remove one that is not used first.` }, 409);
    }
    // Registered under an organization when one is named, else under the account of whoever is signed in to GitHub.
    const owner = c.req.query("owner") ?? "";
    if (owner !== "" && !ORGANIZATION.test(owner)) {
      return c.json({ error: "invalid_request", message: "owner must be the name of a GitHub organization." }, 400);
    }
    const state = setState(c);
    // What was asked for, to be kept with the App once GitHub has created it.
    setCookie(c, CREATED_COOKIE, JSON.stringify({ public: config.githubAppPublic, owner }), {
      httpOnly: true,
      sameSite: "Lax",
      secure: config.appUrl.startsWith("https://"),
      maxAge: 600,
      path: "/",
    });
    const base = owner ? `https://github.com/organizations/${encodeURIComponent(owner)}/settings/apps/new` : "https://github.com/settings/apps/new";
    return c.html(manifestForm(`${base}?state=${encodeURIComponent(state)}`, appManifest(config.appUrl, config.githubAppPublic, owner)));
  });

  // Installs an existing App on an account: the one named, else the primary repository's. The App itself is not touched.
  router.get("/install", (c) => {
    const ref = c.req.query("app");
    const slug = ref === undefined ? credentials.slug() : (credentials.app(ref)?.slug ?? null);
    if (!slug) return c.json({ error: "github_not_connected", message: "Create the GitHub App first." }, ref === undefined ? 409 : 404);
    return c.redirect(installUrl(slug, setState(c)));
  });

  // GitHub redirects here after creating the App.
  router.get("/created", async (c) => {
    if (!validState(c)) return c.json({ error: "invalid_state", message: "GitHub App setup state did not match." }, 400);
    const code = c.req.query("code");
    if (!code) return c.json({ error: "missing_code", message: "GitHub did not return an App manifest code." }, 400);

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

    // Added beside whatever is stored: no other App, installation or runner is touched.
    try {
      credentials.addApp(String(app.id), app.slug, app.pem, createdAs(c), operatorOf(c));
    } catch (error) {
      if (error instanceof AppCeilingError) return c.json({ error: "too_many_apps", message: error.message }, 409);
      if (!(error instanceof AppExistsError)) throw error;
      // The same callback twice: the App is stored already.
    }
    deleteCookie(c, CREATED_COOKIE, { path: "/" });
    core.cloud.installations = null;
    core.access.invalidate();
    core.bus.publish();
    return c.redirect(installUrl(app.slug, setState(c)));
  });

  // GitHub redirects here after the operator installs the App.
  router.get("/installed", async (c) => {
    if (!validState(c)) {
      // GitHub also comes here after permissions were approved, with no state of ours. Nothing it says is acted on.
      if (c.req.query("setup_action") === "update") return c.redirect("/settings?github_app_updated=1");
      return c.json({ error: "invalid_state", message: "GitHub App installation state did not match." }, 400);
    }
    const installationId = Number(c.req.query("installation_id"));
    if (!Number.isSafeInteger(installationId) || installationId < 1) {
      return c.json({ error: "invalid_installation", message: "GitHub did not return a valid installation." }, 400);
    }
    const inUse = credentials.installationId();
    try {
      // Asked with each stored App's own credentials: an installation of an App that is not stored here is not found.
      const { owner, accountType, appRef } = await credentials.resolveInstallation(installationId);
      const now = core.clock.now();
      // Whoever is signed in here started the installation and is the one accepting it.
      const by = operatorOf(c);
      if (inUse === null || inUse === installationId) {
        credentials.saveInstallation(installationId, owner, accountType, by, appRef);
      } else if (acceptInstallation(core.db, { id: installationId, account: owner ?? "", accountType }, by, now)) {
        credentials.recordInstallation(installationId, owner, accountType, by, appRef);
        // A further account. The installation in use and the connected repository stay as they are.
        appendCloudEvent(core.db, { at: now, type: "installation_accepted", cause: "system", detail: { installationId, account: owner, accountType, via: "installed" } });
      }
    } catch (error) {
      core.log.error("installation_verification_failed", { error: errorMessage(error) });
      return c.json({ error: "github_unavailable", message: "GitHub App installation could not be verified." }, 502);
    }

    core.cloud.installations = null;
    if (inUse === null || inUse === installationId) core.access.invalidate();
    core.bus.publish();
    deleteCookie(c, STATE_COOKIE, { path: "/" });
    return c.redirect(inUse === null || inUse === installationId ? "/settings?github_app_connected=1" : "/settings?github_app_installed=1");
  });

  return router;
}
