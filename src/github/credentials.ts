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
  let cached: InstallationToken | null = null;

  const key = () => createHash("sha256").update(appSecret).digest();

  function encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  function decrypt(value: string): string {
    const payload = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(), payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8");
  }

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

    saveApp(appId: string, slug: string, privateKey: string): void {
      const now = clock.now();
      db.run(
        `INSERT INTO github_app (id, app_id, slug, private_key, created_at, updated_at)
         VALUES (1, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           app_id = excluded.app_id,
           slug = excluded.slug,
           private_key = excluded.private_key,
           installation_id = NULL,
           installation_owner = NULL,
           updated_at = excluded.updated_at`,
        [appId, slug, encrypt(privateKey), now, now]
      );
      cached = null;
    },

    saveInstallation(installationId: number, owner: string | null): void {
      db.run("UPDATE github_app SET installation_id = ?, installation_owner = ?, updated_at = ? WHERE id = 1", [
        installationId,
        owner,
        clock.now(),
      ]);
      cached = null;
    },

    async resolveInstallationOwner(installationId: number): Promise<string | null> {
      const response = await appRequest(`/app/installations/${installationId}`);
      if (!response.ok) throw new Error(`GitHub App installation lookup failed (${response.status}).`);
      const installation = (await response.json()) as { account?: { login?: string } };
      return installation.account?.login ?? null;
    },

    /** A cached, short-lived installation token for GitHub runner operations. */
    async installationToken(): Promise<InstallationToken> {
      if (cached && cached.expiresAt > clock.now() + 60_000) return cached;

      const app = getApp();
      if (!app?.installation_id) throw new Error("Connect and install the GitHub App before managing runners.");
      const response = await appRequest(`/app/installations/${app.installation_id}/access_tokens`, { method: "POST" });
      if (!response.ok) {
        throw Object.assign(new Error(`GitHub App token request failed (${response.status}).`), {
          status: response.status,
          // Tells a rate limit from a refusal.
          response: { headers: Object.fromEntries(response.headers) },
        });
      }
      const data = (await response.json()) as { token?: string; expires_at?: string; permissions?: Record<string, string> };
      if (!data.token || !data.expires_at) throw new Error("GitHub App token response did not include a token.");
      cached = { token: data.token, expiresAt: Date.parse(data.expires_at), permissions: data.permissions ?? {} };
      return cached;
    },

    /** Drops the cached token so changed App permissions are picked up. */
    forgetToken(): void {
      cached = null;
    },
  };
}
