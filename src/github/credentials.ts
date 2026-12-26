import { createCipheriv, createDecipheriv, createHash, createSign, randomBytes } from "crypto";
import type { Database } from "bun:sqlite";
import { systemClock, type Clock } from "../clock";

interface GitHubAppRow {
  app_id: string;
  slug: string;
  private_key: string;
  installation_id: number | null;
  installation_owner: string | null;
}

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

  const getApp = (): GitHubAppRow | null =>
    db
      .query<GitHubAppRow, []>(
        `SELECT app_id, slug, private_key, installation_id, installation_owner
         FROM github_app WHERE id = 1`
      )
      .get() ?? null;

  function appJwt(app: GitHubAppRow): string {
    const now = Math.floor(clock.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ iat: now - 60, exp: now + 540, iss: app.app_id })).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    signer.end();
    return `${header}.${payload}.${signer.sign(decrypt(app.private_key), "base64url")}`;
  }

  async function appRequest(path: string, init: RequestInit = {}): Promise<Response> {
    const app = getApp();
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

  return {
    status(): GitHubAppStatus {
      const app = getApp();
      return {
        created: Boolean(app),
        installed: Boolean(app?.installation_id),
        owner: app?.installation_owner ?? null,
      };
    },

    slug: (): string | null => getApp()?.slug ?? null,

    /** The same protection as the App's key, for the other secrets kept at rest. */
    box,

    /** The installation in use: the one covering the connected repository. */
    installationId: (): number | null => getApp()?.installation_id ?? null,

    /** What was asked of GitHub when this release created the App; null for an App of an earlier release. */
    created(): { public: boolean | null; owner: string | null } {
      const row = db
        .query<{ created_public: number | null; created_owner: string | null }, []>("SELECT created_public, created_owner FROM github_app WHERE id = 1")
        .get();
      return { public: row?.created_public == null ? null : row.created_public === 1, owner: row?.created_owner ?? null };
    },

    /** `created` is what the manifest asked for: whether anyone may install it, and the organization it was registered under ('' for a person). */
    saveApp(appId: string, slug: string, privateKey: string, created: { public: boolean; owner: string } | null = null): void {
      const now = clock.now();
      db.run(
        `INSERT INTO github_app (id, app_id, slug, private_key, created_at, updated_at, created_public, created_owner)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           app_id = excluded.app_id,
           slug = excluded.slug,
           private_key = excluded.private_key,
           installation_id = NULL,
           installation_owner = NULL,
           created_public = excluded.created_public,
           created_owner = excluded.created_owner,
           updated_at = excluded.updated_at`,
        [appId, slug, encrypt(privateKey), now, now, created === null ? null : created.public ? 1 : 0, created?.owner ?? null]
      );
      // Installations of the App that was replaced are not installations of this one.
      db.run("DELETE FROM github_installations");
      cached.clear();
    },

    /** Makes an installation the one in use. Using it is accepting it as the operator's own. */
    saveInstallation(installationId: number, owner: string | null, accountType: AccountType | null = null, by = "operator"): void {
      const now = clock.now();
      db.run("UPDATE github_app SET installation_id = ?, installation_owner = ?, updated_at = ? WHERE id = 1", [installationId, owner, now]);
      db.run(
        `INSERT INTO github_installations (id, account_login, account_type, accepted_at, accepted_by) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET account_login = excluded.account_login,
           account_type = COALESCE(excluded.account_type, account_type), gone_at = NULL`,
        [installationId, owner ?? "", accountType, now, by]
      );
      cached.clear();
    },

    async resolveInstallationOwner(installationId: number): Promise<string | null> {
      return (await this.resolveInstallation(installationId)).owner;
    },

    /** Asked with the App's own credentials, so an installation of another App is not found. */
    async resolveInstallation(installationId: number): Promise<{ owner: string | null; accountType: AccountType | null }> {
      const response = await appRequest(`/app/installations/${installationId}`);
      if (!response.ok) throw new Error(`GitHub App installation lookup failed (${response.status}).`);
      const installation = (await response.json()) as { account?: { login?: string }; target_type?: string };
      return { owner: installation.account?.login ?? null, accountType: accountType(installation.target_type) };
    },

    /** Every installation of the App, as GitHub lists them now. */
    async listInstallations(): Promise<InstallationInfo[]> {
      const found: InstallationInfo[] = [];
      for (let page = 1; page <= 10; page++) {
        const response = await appRequest(`/app/installations?per_page=100&page=${page}`);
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
          });
        }
        if (list.length < 100) break;
      }
      return found;
    },

    /** The App's registration: who owns it and which permissions it requests. */
    async appInfo(): Promise<AppInfo> {
      const response = await appRequest("/app");
      if (!response.ok) throw Object.assign(new Error(`GitHub App request failed (${response.status}).`), { status: response.status });
      const app = (await response.json()) as Record<string, any>;
      return { slug: app.slug ?? "", owner: app.owner?.login ?? null, ownerType: accountType(app.owner?.type), permissions: app.permissions ?? {} };
    },

    /**
     * A cached, short-lived token for one installation: the one in use unless another is named.
     * Throws when GitHub refuses; see `tokenFor` for an answer instead.
     */
    async installationToken(installationId?: number): Promise<InstallationToken> {
      const app = getApp();
      const id = installationId ?? app?.installation_id ?? null;
      if (!app || id === null) throw new Error("Connect and install the GitHub App before managing runners.");
      const held = cached.get(id);
      if (held && held.expiresAt > clock.now() + 60_000) return held;

      const response = await appRequest(`/app/installations/${id}/access_tokens`, { method: "POST" });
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

    /** Drops every cached token so changed App permissions are picked up. */
    forgetToken(): void {
      cached.clear();
    },
  };
}
