import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "crypto";
import { openDatabase } from "../db/schema";
import { createCredentialStore } from "./credentials";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function store(appSecret = "right-secret", db = openDatabase(":memory:"), requests: Array<{ url: string; auth: string }> = []) {
  const credentials = createCredentialStore({
    db,
    appSecret,
    clock: { now: () => 1_000_000 },
    fetch: async (url, init) => {
      requests.push({ url, auth: (init?.headers as Record<string, string>).Authorization! });
      return Response.json({
        token: "installation-token",
        expires_at: new Date(1_000_000 + 3_600_000).toISOString(),
        permissions: { administration: "write" },
      });
    },
  });
  return { db, credentials, requests };
}

describe("GitHub App credentials", () => {
  test("encrypts the private key at rest and decrypts it to sign requests", async () => {
    const { db, credentials, requests } = store();
    credentials.saveApp("42", "my-app", privateKey);
    credentials.saveInstallation(7, "owner");

    const stored = JSON.stringify(db.query("SELECT * FROM github_app").all());
    expect(stored).not.toContain("PRIVATE KEY");

    const token = await credentials.installationToken();
    expect(token).toMatchObject({ token: "installation-token", permissions: { administration: "write" } });
    expect(requests[0]!.url).toBe("https://api.github.com/app/installations/7/access_tokens");
    expect(requests[0]!.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);

    // Cached until forgotten.
    await credentials.installationToken();
    expect(requests).toHaveLength(1);
    credentials.forgetToken();
    await credentials.installationToken();
    expect(requests).toHaveLength(2);
  });

  test("cannot be used with a different APP_SECRET", async () => {
    const { db, credentials } = store();
    credentials.saveApp("42", "my-app", privateKey);
    credentials.saveInstallation(7, "owner");
    const other = store("wrong-secret", db);
    expect(other.credentials.installationToken()).rejects.toThrow();
    expect(other.requests).toHaveLength(0);
  });

  test("says why GitHub refused a token", async () => {
    const credentials = createCredentialStore({
      db: openDatabase(":memory:"),
      appSecret: "s",
      fetch: async () => Response.json({ message: "Not Found" }, { status: 404 }),
    });
    credentials.saveApp("42", "my-app", privateKey);
    credentials.saveInstallation(7, "owner");
    expect(await credentials.installationToken().catch((error) => error)).toMatchObject({ status: 404 });
  });

  test("never returns the private key in status", () => {
    const { credentials } = store();
    expect(credentials.status()).toEqual({ created: false, installed: false, owner: null });
    credentials.saveApp("42", "my-app", privateKey);
    credentials.saveInstallation(7, "owner");
    expect(credentials.status()).toEqual({ created: true, installed: true, owner: "owner" });
    expect(JSON.stringify(credentials.status())).not.toContain("KEY");
    expect(credentials.slug()).toBe("my-app");
  });

  test("gives up on a token request that is never answered", async () => {
    const credentials = createCredentialStore({
      db: openDatabase(":memory:"),
      appSecret: "s",
      timeoutMs: 10,
      fetch: (_url, init) => new Promise((_resolve, reject) => init!.signal?.addEventListener("abort", () => reject(init!.signal!.reason))),
    });
    credentials.saveApp("42", "my-app", privateKey);
    credentials.saveInstallation(7, "owner");
    await expect(credentials.installationToken()).rejects.toThrow();
  });
});
