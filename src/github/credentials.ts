import { createCipheriv, createDecipheriv, createHash, createSign, randomBytes } from "crypto";
import type { Database, Statement } from "bun:sqlite";
import { systemClock, type Clock } from "../clock";

interface GitHubAppRow {
  id: string;
  app_id: string;
  slug: string;
  private_key: string;
  created_public: number | null;
  created_owner: string | null;
  owner_login: string | null;
  owner_type: AccountType | null;
}

/** The most GitHub Apps this release is tested with. */
export const APP_CEILING = 8;

/** One stored GitHub App. Never its key. */
export interface StoredApp {
  /** The local reference: `app_…`. */
  id: string;
  /** GitHub's id of the App. */
  appId: string;
  slug: string;
  /** What was asked of GitHub when this server created it; null: not known here. */
  createdPublic: boolean | null;
  createdOwner: string | null;
  /** As GitHub last reported the App's owner. */
  owner: string | null;
  ownerType: AccountType | null;
}

export class AppCeilingError extends Error {}
export class AppExistsError extends Error {}

export interface GitHubAppStatus {
  created: boolean;
  installed: boolean;
  owner: string | null;
}

export type AccountType = "User" | "Organization";

/** One installation of the App, as GitHub lists it. */
export interface InstallationInfo {
  id: number;
  account: string;
  /** GitHub's `target_type`, as read; null when GitHub gave something else. */
  accountType: AccountType | null;
  repositorySelection: "all" | "selected";
  /** What this installation has granted, e.g. `{ administration: "write" }`. */
  permissions: Record<string, string>;
  suspended: boolean;
  /** The installation's settings page, from GitHub itself. */
  htmlUrl: string | null;
  /** The stored App it is an installation of. */
  appRef?: string;
}

/** The App's own registration. GitHub does not say whether it is public. */
export interface AppInfo {
  slug: string;
  owner: string | null;
  ownerType: AccountType | null;
  /** What the App requests. An installation may have approved less. */
  permissions: Record<string, string>;
}

export interface SecretBox {
  seal(value: string): string;
  open(sealed: string): string;
}

/**
 * How secrets are kept at rest: AES-256-GCM under a key derived from APP_SECRET.
 * The GitHub App's private key, a supplied billing token and a usage-source
 * credential are all sealed this way and in this format.
 */
export function createSecretBox(appSecret: string): SecretBox {
  const key = () => createHash("sha256").update(appSecret).digest();
  return {
    seal(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key(), iv);
      const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
    },
    open(sealed) {
      const payload = Buffer.from(sealed, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key(), payload.subarray(0, 12));
      decipher.setAuthTag(payload.subarray(12, 28));
      return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}

const accountType = (value: unknown): AccountType | null => (value === "User" || value === "Organization" ? value : null);

export interface InstallationToken {
  token: string;
  expiresAt: number;
  /** Permissions GitHub granted to this token, e.g. `{ administration: "write" }`. */
  permissions: Record<string, string>;
}

/** A stalled connection must not hold up the reconciler, which waits for each answer. */
export const GITHUB_TIMEOUT_MS = 20_000;

export interface CredentialDeps {
  db: Database;
  appSecret: string;
  clock?: Clock;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

export type CredentialStore = ReturnType<typeof createCredentialStore>;

/** The GitHub App private key, encrypted at rest; installation tokens stay in memory. */
export function createCredentialStore({
  db,
  appSecret,
  clock = systemClock,
  fetch: fetchImpl = fetch,
  timeoutMs = GITHUB_TIMEOUT_MS,
}: CredentialDeps) {
  /** One short-lived token per installation, in memory only. */
  const cached = new Map<number, InstallationToken>();
  const box = createSecretBox(appSecret);
  const encrypt = box.seal;
  const decrypt = box.open;

  const COLUMNS = "id, app_id, slug, private_key, created_public, created_owner, owner_login, owner_type";
  const liveApps = (): GitHubAppRow[] =>
    db.query<GitHubAppRow, []>(`SELECT ${COLUMNS} FROM github_apps WHERE removed_at IS NULL ORDER BY created_at, rowid`).all();
  const appRow = (ref: string): GitHubAppRow | null =>
    db.query<GitHubAppRow, [string]>(`SELECT ${COLUMNS} FROM github_apps WHERE id = ? AND removed_at IS NULL`).get(ref) ?? null;
  const toApp = (row: GitHubAppRow): StoredApp => ({
    id: row.id,
    appId: row.app_id,
    slug: row.slug,
    createdPublic: row.created_public === null ? null : row.created_public === 1,
    createdOwner: row.created_owner,
    owner: row.owner_login,
    ownerType: row.owner_type,
  });

  /** The installation through which the primary repository is reached: the one "in use" of 0.6.x. */
  const primaryInstallation = (): number | null =>
    db.query<{ primary_installation_id: number | null }, []>("SELECT primary_installation_id FROM settings WHERE id = 1").get()?.primary_installation_id ?? null;
  const installationRow = (id: number) =>
    db.query<{ app_ref: string | null; account_login: string }, [number]>("SELECT app_ref, account_login FROM github_installations WHERE id = ?").get(id) ?? null;
  /** The App an installation belongs to. One recorded without its App is the only App's. */
  function appOfInstallation(installationId: number): GitHubAppRow | null {
    const ref = installationRow(installationId)?.app_ref ?? null;
    if (ref) return appRow(ref);
    const apps = liveApps();
    return apps.length === 1 ? apps[0]! : null;
  }
  /**
   * Asked many times on every pass: how many Apps are stored, and the installation in use with its account.
   * One read, and one statement kept for the life of the store: `db.query` keeps only the first twenty
   * statements a database is asked for and compiles every other one again on each call.
   */
  let inUseStatement: Statement<{ apps: number; id: number | null; owner: string | null }, []> | null = null;
  const inUse = () =>
    (inUseStatement ??= db.prepare<{ apps: number; id: number | null; owner: string | null }, []>(
      `SELECT (SELECT COUNT(*) FROM github_apps WHERE removed_at IS NULL) AS apps, s.primary_installation_id AS id, i.account_login AS owner
       FROM settings s LEFT JOIN github_installations i ON i.id = s.primary_installation_id WHERE s.id = 1`
    )).get() ?? { apps: 0, id: null, owner: null };
  /** The App of the primary repository; the first stored when there is none yet. */
  const primaryApp = (): GitHubAppRow | null => {
    const id = primaryInstallation();
    return (id !== null ? appOfInstallation(id) : null) ?? liveApps()[0] ?? null;
  };

  function appJwt(app: GitHubAppRow): string {
    const now = Math.floor(clock.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ iat: now - 60, exp: now + 540, iss: app.app_id })).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    signer.end();
    return `${header}.${payload}.${signer.sign(decrypt(app.private_key), "base64url")}`;
  }

  async function requestAs(app: GitHubAppRow | null, path: string, init: RequestInit = {}): Promise<Response> {
    if (!app) throw new Error("GitHub App setup has not been completed.");
    return fetchImpl(`https://api.github.com${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${appJwt(app)}`,
        ...init.headers,
      },
    });
  }
  const appFor = (ref?: string) => (ref === undefined ? primaryApp() : appRow(ref));

  function addApp(appId: string, slug: string, privateKey: string, created: { public: boolean; owner: string } | null = null, by = "operator"): string {
    if (liveApps().some((app) => app.app_id === appId)) throw new AppExistsError("That GitHub App is already stored.");
    if (liveApps().length >= APP_CEILING) throw new AppCeilingError(`This release keeps at most ${APP_CEILING} GitHub Apps.`);
    const now = clock.now();
    // The App a 0.6.x installation was upgraded with is `app_1`; a first App stored by this release takes the same name.
    const taken = db.query("SELECT 1 FROM github_apps WHERE id = 'app_1'").get();
    const id = taken ? `app_${randomBytes(9).toString("base64url")}` : "app_1";
    db.run(
      `INSERT INTO github_apps (id, app_id, slug, private_key, created_public, created_owner, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, appId, slug, encrypt(privateKey), created === null ? null : created.public ? 1 : 0, created?.owner ?? null, now, now, by]
    );
    return id;
  }

  return {
    /** The primary repository's connection, as 0.6.x knew "the App": created, installed, and on whose account. */
    status(): GitHubAppStatus {
      const { apps, id, owner } = inUse();
      return { created: apps > 0, installed: id !== null && apps > 0, owner: id !== null ? owner || null : null };
    },

    slug: (): string | null => primaryApp()?.slug ?? null,

    /** The same protection as the App's key, for the other secrets kept at rest. */
    box,

    /** The installation in use for the primary repository. */
    installationId: (): number | null => {
      const { apps, id } = inUse();
      return apps > 0 ? id : null;
    },

    /** What was asked of GitHub when this release created the App; null for an App of an earlier release. */
    created(): { public: boolean | null; owner: string | null } {
      const app = primaryApp();
      return { public: app?.created_public == null ? null : app.created_public === 1, owner: app?.created_owner ?? null };
    },

    // ── Several Apps (010) ────────────────────────────────────────────────────

    /** Every stored App. Never a key. */
    apps: (): StoredApp[] => liveApps().map(toApp),
    app: (ref: string): StoredApp | null => {
      const row = appRow(ref);
      return row ? toApp(row) : null;
    },
    /** The App an installation was recorded with. */
    appOf: (installationId: number): StoredApp | null => {
      const row = appOfInstallation(installationId);
      return row ? toApp(row) : null;
    },

    /**
     * Stores a further App. Never changes or removes another App or any installation.
     * `created` is what the manifest asked for: whether anyone may install it, and the organization it was registered under ('' for a person).
     */
    addApp,
    /** As 0.6.x named it. Since 0.7.0 it adds: nothing is replaced. */
    saveApp: (appId: string, slug: string, privateKey: string, created: { public: boolean; owner: string } | null = null): string =>
      liveApps().find((app) => app.app_id === appId)?.id ?? addApp(appId, slug, privateKey, created),

    /** What GitHub says of the App's owner. */
    noteOwner(ref: string, owner: string | null, ownerType: AccountType | null): void {
      db.run("UPDATE github_apps SET owner_login = ?, owner_type = ? WHERE id = ?", [owner, ownerType, ref]);
    },

    /** Erases the App's key here and marks its installations gone. The App itself still exists at GitHub. */
    removeApp(ref: string, by: string): void {
      const now = clock.now();
      db.transaction(() => {
        const installations = db.query<{ id: number }, [string]>("SELECT id FROM github_installations WHERE app_ref = ?").all(ref);
        db.run("UPDATE github_apps SET private_key = '', removed_at = ?, removed_by = ?, updated_at = ? WHERE id = ? AND removed_at IS NULL", [now, by, now, ref]);
        db.run("UPDATE github_installations SET gone_at = COALESCE(gone_at, ?) WHERE app_ref = ?", [now, ref]);
        for (const { id } of installations) cached.delete(id);
        db.run("UPDATE settings SET primary_installation_id = NULL WHERE id = 1 AND primary_installation_id IN (SELECT id FROM github_installations WHERE app_ref = ?)", [ref]);
      })();
    },

    /** Records an installation with its App, accepted. Does not make it the primary one. */
    recordInstallation(installationId: number, owner: string | null, accountType: AccountType | null, by: string, appRef?: string): void {
      const now = clock.now();
      const ref = appRef ?? installationRow(installationId)?.app_ref ?? primaryApp()?.id ?? null;
      db.run(
        `INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by, app_ref) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET account_login = excluded.account_login,
           account_type = COALESCE(excluded.account_type, account_type), gone_at = NULL, app_ref = COALESCE(excluded.app_ref, app_ref)`,
        [installationId, owner ?? "", accountType, now, by, ref]
      );
      cached.delete(installationId);
    },

    /** Makes an installation the one in use for the primary repository. Using it is accepting it as the operator's own. */
    saveInstallation(installationId: number, owner: string | null, accountType: AccountType | null = null, by = "operator", appRef?: string): void {
      // Without a name, it is an installation of the App stored last: the one whose setup is under way.
      this.recordInstallation(installationId, owner, accountType, by, appRef ?? installationRow(installationId)?.app_ref ?? liveApps().at(-1)?.id);
      db.run("UPDATE settings SET primary_installation_id = ? WHERE id = 1", [installationId]);
      cached.clear();
    },

    /** The installation the primary repository is reached through; `null` when it stops being served. */
    setPrimaryInstallation(installationId: number | null): void {
      db.run("UPDATE settings SET primary_installation_id = ? WHERE id = 1", [installationId]);
    },

    async resolveInstallationOwner(installationId: number): Promise<string | null> {
      return (await this.resolveInstallation(installationId)).owner;
    },

    /**
     * Asked with each App's own credentials in turn (or with one App's, when it is named), so an
     * installation is found only through the App it belongs to.
     */
    async resolveInstallation(installationId: number, appRef?: string): Promise<{ owner: string | null; accountType: AccountType | null; appRef: string }> {
      const candidates = appRef !== undefined ? [appRow(appRef)].filter((app) => app !== null) : liveApps();
      if (!candidates.length) throw new Error("GitHub App setup has not been completed.");
      let status = 404;
      for (const app of candidates) {
        const response = await requestAs(app, `/app/installations/${installationId}`);
        if (!response.ok) {
          status = response.status;
          continue;
        }
        const installation = (await response.json()) as { account?: { login?: string }; target_type?: string };
        return { owner: installation.account?.login ?? null, accountType: accountType(installation.target_type), appRef: app!.id };
      }
      throw new Error(`GitHub App installation lookup failed (${status}).`);
    },

    /** Every installation of one App (the primary repository's unless named), as GitHub lists them now. */
    async listInstallations(appRef?: string): Promise<InstallationInfo[]> {
      const app = appFor(appRef);
      const found: InstallationInfo[] = [];
      for (let page = 1; page <= 10; page++) {
        const response = await requestAs(app, `/app/installations?per_page=100&page=${page}`);
        if (!response.ok) throw Object.assign(new Error(`GitHub App installations request failed (${response.status}).`), { status: response.status });
        const list = (await response.json()) as Array<Record<string, any>>;
        for (const entry of list) {
          found.push({
            id: Number(entry.id),
            account: entry.account?.login ?? "",
            accountType: accountType(entry.target_type),
            repositorySelection: entry.repository_selection === "all" ? "all" : "selected",
            permissions: entry.permissions ?? {},
            suspended: entry.suspended_at != null,
            htmlUrl: typeof entry.html_url === "string" ? entry.html_url : null,
            appRef: app!.id,
          });
        }
        if (list.length < 100) break;
      }
      return found;
    },

    /** One App's registration: who owns it and which permissions it requests. */
    async appInfo(appRef?: string): Promise<AppInfo> {
      const response = await requestAs(appFor(appRef), "/app");
      if (!response.ok) throw Object.assign(new Error(`GitHub App request failed (${response.status}).`), { status: response.status });
      const app = (await response.json()) as Record<string, any>;
      return { slug: app.slug ?? "", owner: app.owner?.login ?? null, ownerType: accountType(app.owner?.type), permissions: app.permissions ?? {} };
    },

    /**
     * A cached, short-lived token for one installation: the primary repository's unless another is named.
     * It is asked for with the credentials of the App the installation belongs to, and of no other.
     * Throws when GitHub refuses; see `tokenFor` for an answer instead.
     */
    async installationToken(installationId?: number): Promise<InstallationToken> {
      const id = installationId ?? primaryInstallation();
      const app = id === null ? null : appOfInstallation(id);
      if (!app || id === null) throw new Error("Connect and install the GitHub App before managing runners.");
      const held = cached.get(id);
      if (held && held.expiresAt > clock.now() + 60_000) return held;

      const response = await requestAs(app, `/app/installations/${id}/access_tokens`, { method: "POST" });
      if (!response.ok) {
        throw Object.assign(new Error(`GitHub App token request failed (${response.status}).`), {
          status: response.status,
          // Tells a rate limit from a refusal.
          response: { headers: Object.fromEntries(response.headers) },
        });
      }
      const data = (await response.json()) as { token?: string; expires_at?: string; permissions?: Record<string, string> };
      if (!data.token || !data.expires_at) throw new Error("GitHub App token response did not include a token.");
      const token = { token: data.token, expiresAt: Date.parse(data.expires_at), permissions: data.permissions ?? {} };
      cached.set(id, token);
      return token;
    },

    /** The same, as an answer: an installation that is suspended or no longer exists is `gone`, not an error. */
    async tokenFor(
      installationId?: number
    ): Promise<{ ok: true; token: InstallationToken } | { ok: false; failure: "gone" | "rate_limited" | "unreachable" }> {
      try {
        return { ok: true, token: await this.installationToken(installationId) };
      } catch (error) {
        const status = (error as { status?: number }).status;
        const headers = (error as { response?: { headers?: Record<string, unknown> } }).response?.headers ?? {};
        if (status === 403 && (headers["retry-after"] !== undefined || String(headers["x-ratelimit-remaining"]) === "0")) {
          return { ok: false, failure: "rate_limited" };
        }
        return { ok: false, failure: status === 401 || status === 403 || status === 404 ? "gone" : "unreachable" };
      }
    },

    /** Drops every cached token (or one installation's) so changed App permissions are picked up. */
    forgetToken(installationId?: number): void {
      if (installationId === undefined) cached.clear();
      else cached.delete(installationId);
    },
  };
}
