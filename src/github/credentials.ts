import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createSign,
  randomBytes,
} from "crypto";
import { getDb } from "../db/schema";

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

let cachedInstallationToken: { token: string; expiresAt: number } | null = null;

function encryptionKey(): Buffer {
  const secret = process.env.APP_SECRET;
  if (!secret) throw new Error("APP_SECRET is required to encrypt GitHub App credentials.");
  return createHash("sha256").update(secret).digest();
}

function encrypt(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function decrypt(value: string): string {
  const payload = Buffer.from(value, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), payload.subarray(0, 12));
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([
    decipher.update(payload.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

function getGitHubApp(): GitHubAppRow | null {
  return getDb()
    .query<GitHubAppRow, []>(
      `SELECT app_id, slug, private_key, installation_id, installation_owner
       FROM github_app WHERE id = 1`
    )
    .get() ?? null;
}

export function getGitHubAppStatus(): GitHubAppStatus {
  const app = getGitHubApp();
  return {
    created: Boolean(app),
    installed: Boolean(app?.installation_id),
    owner: app?.installation_owner ?? null,
  };
}

export function getGitHubAppSlug(): string | null {
  return getGitHubApp()?.slug ?? null;
}

export function saveGitHubApp(appId: string, slug: string, privateKey: string) {
  const now = Date.now();
  getDb().run(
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
  cachedInstallationToken = null;
}

export function saveGitHubAppInstallation(installationId: number, owner: string | null) {
  getDb().run(
    `UPDATE github_app
     SET installation_id = ?, installation_owner = ?, updated_at = ?
     WHERE id = 1`,
    [installationId, owner, Date.now()]
  );
  cachedInstallationToken = null;
}

function appJwt(app: GitHubAppRow): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: app.app_id })
  ).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${signer.sign(decrypt(app.private_key), "base64url")}`;
}

async function appRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const app = getGitHubApp();
  if (!app) throw new Error("GitHub App setup has not been completed.");
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${appJwt(app)}`,
      ...init.headers,
    },
  });
}

export async function resolveGitHubAppInstallationOwner(installationId: number): Promise<string | null> {
  const response = await appRequest(`/app/installations/${installationId}`);
  if (!response.ok) {
    throw new Error(`GitHub App installation lookup failed (${response.status}).`);
  }
  const installation = await response.json() as { account?: { login?: string } };
  return installation.account?.login ?? null;
}

/** Returns a cached, short-lived installation token for GitHub runner operations. */
export async function getGitHubToken(): Promise<string> {
  if (cachedInstallationToken && cachedInstallationToken.expiresAt > Date.now() + 60_000) {
    return cachedInstallationToken.token;
  }

  const app = getGitHubApp();
  if (!app?.installation_id) {
    throw new Error("Connect and install the GitHub App before managing runners.");
  }
  const response = await appRequest(
    `/app/installations/${app.installation_id}/access_tokens`,
    { method: "POST" }
  );
  if (!response.ok) {
    throw new Error(`GitHub App token request failed (${response.status}).`);
  }
  const data = await response.json() as { token?: string; expires_at?: string };
  if (!data.token || !data.expires_at) {
    throw new Error("GitHub App token response did not include a token.");
  }
  cachedInstallationToken = {
    token: data.token,
    expiresAt: Date.parse(data.expires_at),
  };
  return data.token;
}
