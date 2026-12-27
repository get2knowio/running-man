import { describe, expect, test } from "bun:test";
import { createCipheriv, createHash, generateKeyPairSync, randomBytes } from "crypto";
import { openDatabase } from "../db/schema";
import { AppCeilingError, AppExistsError, createCredentialStore, createSecretBox } from "./credentials";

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

describe("the secret box", () => {
  // The format the App's key has been kept in since 0.4.0: AES-256-GCM, key = SHA-256(APP_SECRET), base64url(iv | tag | text).
  function sealedBy040(appSecret: string, value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(appSecret).digest(), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  test("opens what 0.4.0 sealed, and the App's key is still sealed that way", async () => {
    expect(createSecretBox("right-secret").open(sealedBy040("right-secret", "a private key"))).toBe("a private key");
    const { db, credentials, requests } = store();
    credentials.saveApp("42", "my-app", privateKey);
    const stored = db.query<{ private_key: string }, []>("SELECT private_key FROM github_apps").get()!.private_key;
    expect(createSecretBox("right-secret").open(stored)).toBe(privateKey);
    // A key written by 0.4.0's code signs requests in this release.
    db.run("UPDATE github_apps SET private_key = ?", [sealedBy040("right-secret", privateKey)]);
    credentials.saveInstallation(7, "owner");
    await credentials.installationToken();
    expect(requests).toHaveLength(1);
  });

  test("the same text seals differently each time, and never appears in what is stored", () => {
    const box = createSecretBox("s");
    const first = box.seal("usage-credential");
    expect(box.seal("usage-credential")).not.toBe(first);
    expect(first).not.toContain("usage-credential");
    expect(box.open(first)).toBe("usage-credential");
  });

  test("a tampered value, or another APP_SECRET, does not open", () => {
    const box = createSecretBox("s");
    const sealed = box.seal("usage-credential");
    const bytes = Buffer.from(sealed, "base64url");
    bytes[bytes.length - 1]! ^= 1;
    expect(() => box.open(bytes.toString("base64url"))).toThrow();
    expect(() => createSecretBox("other").open(sealed)).toThrow();
  });

  test("the store offers the same box for the other secrets kept at rest", () => {
    const { credentials } = store();
    expect(createSecretBox("right-secret").open(credentials.box.seal("x"))).toBe("x");
  });
});

describe("installations of the App", () => {
  function multi(respond: (path: string, method: string, init?: RequestInit) => Response | null = () => null) {
    const db = openDatabase(":memory:");
    const requests: Array<{ path: string; method: string }> = [];
    let minted = 0;
    const credentials = createCredentialStore({
      db,
      appSecret: "s",
      clock: { now: () => 1_000_000 },
      fetch: async (url, init) => {
        const path = new URL(url).pathname + new URL(url).search;
        const method = init?.method ?? "GET";
        requests.push({ path, method });
        const custom = respond(path, method, init);
        if (custom) return custom;
        return Response.json({ token: `token-${++minted}-for-${path.split("/")[3]}`, expires_at: new Date(1_000_000 + 3_600_000).toISOString(), permissions: {} });
      },
    });
    credentials.saveApp("42", "my-app", privateKey);
    credentials.saveInstallation(7, "owner");
    return { db, credentials, requests };
  }

  test("each installation has its own cached token; the one in use is the default", async () => {
    const { credentials, requests } = multi();
    const inUse = await credentials.installationToken();
    const other = await credentials.installationToken(9);
    expect(inUse.token).toContain("for-7");
    expect(other.token).toContain("for-9");
    expect((await credentials.installationToken(7)).token).toBe(inUse.token);
    expect((await credentials.installationToken(9)).token).toBe(other.token);
    expect(requests.map((request) => request.path)).toEqual(["/app/installations/7/access_tokens", "/app/installations/9/access_tokens"]);
  });

  test("forgetting drops every cached token", async () => {
    const { credentials, requests } = multi();
    await credentials.installationToken();
    await credentials.installationToken(9);
    credentials.forgetToken();
    await credentials.installationToken();
    await credentials.installationToken(9);
    expect(requests).toHaveLength(4);
  });

  test("a suspended or deleted installation is an answer, not a throw", async () => {
    for (const status of [401, 403, 404]) {
      const { credentials } = multi(() => Response.json({ message: "Not Found" }, { status }));
      expect(await credentials.tokenFor(9)).toEqual({ ok: false, failure: "gone" });
    }
    const down = multi(() => Response.json({ message: "x" }, { status: 502 }));
    expect(await down.credentials.tokenFor(9)).toEqual({ ok: false, failure: "unreachable" });
    const fine = multi();
    expect(await fine.credentials.tokenFor(9)).toMatchObject({ ok: true, token: { token: expect.stringContaining("for-9") } });
  });

  test("lists every installation with its account, kind, selection, permissions and whether it is suspended", async () => {
    const { credentials, requests } = multi((path) =>
      path.startsWith("/app/installations?")
        ? Response.json([
            { id: 7, account: { login: "octo" }, target_type: "Organization", repository_selection: "selected", permissions: { administration: "write" }, suspended_at: null, html_url: "https://github.com/organizations/octo/settings/installations/7" },
            { id: 9, account: { login: "alice" }, target_type: "User", repository_selection: "all", permissions: {}, suspended_at: "2026-12-01T00:00:00Z", html_url: "https://github.com/settings/installations/9" },
          ])
        : null
    );
    expect(await credentials.listInstallations()).toEqual([
      { id: 7, account: "octo", accountType: "Organization", repositorySelection: "selected", permissions: { administration: "write" }, suspended: false, htmlUrl: "https://github.com/organizations/octo/settings/installations/7", appRef: "app_1" },
      { id: 9, account: "alice", accountType: "User", repositorySelection: "all", permissions: {}, suspended: true, htmlUrl: "https://github.com/settings/installations/9", appRef: "app_1" },
    ]);
    expect(requests).toEqual([{ path: "/app/installations?per_page=100&page=1", method: "GET" }]);
  });

  test("reads the App's owner and the permissions it requests", async () => {
    const { credentials } = multi((path) =>
      path === "/app" ? Response.json({ slug: "my-app", owner: { login: "octo", type: "Organization" }, permissions: { administration: "write", actions_variables: "write" } }) : null
    );
    expect(await credentials.appInfo()).toEqual({ slug: "my-app", owner: "octo", ownerType: "Organization", permissions: { administration: "write", actions_variables: "write" } });
  });

  test("using an installation accepts it; a further App is stored beside the first and forgets nothing (010)", () => {
    const { db, credentials } = multi();
    expect(credentials.installationId()).toBe(7);
    expect(db.query("SELECT id, account_login, accepted_by FROM github_installations").all()).toEqual([{ id: 7, account_login: "owner", accepted_by: "operator" }]);
    expect(credentials.created()).toEqual({ public: null, owner: null });
    const first = db.query("SELECT * FROM github_apps").all();
    const ref = credentials.addApp("43", "other-app", privateKey, { public: false, owner: "octo" });
    // The installation in use, its App and its record are what they were.
    expect(credentials.installationId()).toBe(7);
    expect(credentials.slug()).toBe("my-app");
    expect(db.query("SELECT * FROM github_apps WHERE id <> ?").all(ref)).toEqual(first);
    expect(db.query("SELECT id, app_ref FROM github_installations").all()).toEqual([{ id: 7, app_ref: "app_1" }]);
    expect(credentials.apps().map(({ id, appId, slug, createdOwner }) => ({ id, appId, slug, createdOwner }))).toEqual([
      { id: "app_1", appId: "42", slug: "my-app", createdOwner: null },
      { id: ref, appId: "43", slug: "other-app", createdOwner: "octo" },
    ]);
    // The same App twice, and a ninth App, are refused.
    expect(() => credentials.addApp("43", "other-app", privateKey)).toThrow(AppExistsError);
    for (let n = 3; n <= 8; n++) credentials.addApp(String(40 + n + 10), `app-${n}`, privateKey);
    expect(() => credentials.addApp("99", "ninth", privateKey)).toThrow(AppCeilingError);
  });

  test("each installation's token is asked for with its own App's credentials, and removing an App erases its key", async () => {
    const asked: Array<{ path: string; issuer: string }> = [];
    const { db, credentials } = multi((path, _method, init) => {
      const token = String((init?.headers as Record<string, string>).Authorization).split(" ")[1]!;
      asked.push({ path, issuer: JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).iss });
      return null;
    });
    const ref = credentials.addApp("43", "other-app", privateKey);
    credentials.recordInstallation(9, "other", "Organization", "op", ref);
    await credentials.installationToken();
    await credentials.installationToken(9);
    expect(asked).toEqual([
      { path: "/app/installations/7/access_tokens", issuer: "42" },
      { path: "/app/installations/9/access_tokens", issuer: "43" },
    ]);
    credentials.removeApp(ref, "op");
    expect(credentials.apps().map((app) => app.id)).toEqual(["app_1"]);
    expect(db.query("SELECT private_key, removed_by FROM github_apps WHERE id = ?").get(ref)).toEqual({ private_key: "", removed_by: "op" });
    await expect(credentials.installationToken(9)).rejects.toThrow();
    // The other App still answers.
    expect(credentials.installationId()).toBe(7);
  });
});
