import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";

process.env.DATABASE_PATH = ":memory:";

// The route module reaches into GitHub App status (to gate pool creation)
// and the Docker client (to check for leftover containers on delete). Both
// are mocked so this file exercises only src/routes/pools.ts.
let githubAppInstalled = true;
mock.module("../github/credentials", () => ({
  getGitHubAppStatus: () => ({ created: githubAppInstalled, installed: githubAppInstalled, owner: null }),
}));

let dockerContainers: Array<{ Id: string; State: string }> = [];
mock.module("../docker/client", () => ({
  getDockerClient: () => ({
    listContainers: async () => dockerContainers,
  }),
  pingDockerHost: async () => "27.3.1",
}));

import { resetDb } from "../db/schema";
import { poolsRouter } from "./pools";

const app = new Hono();
app.route("/pools", poolsRouter);

function validPoolBody(overrides: Record<string, unknown> = {}) {
  return {
    name: "Test Pool",
    target_type: "org",
    target: "my-org",
    runner_url: "https://github.com/my-org",
    desired_count: 2,
    ...overrides,
  };
}

async function createPoolViaApi(overrides: Record<string, unknown> = {}) {
  const res = await app.request("/pools", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(validPoolBody(overrides)),
  });
  const body: any = await res.json();
  return { res, body };
}

async function jsonOf(res: Response): Promise<any> {
  return res.json();
}

beforeEach(() => {
  resetDb();
  githubAppInstalled = true;
  dockerContainers = [];
});

describe("POST /pools validation", () => {
  test("rejects desired_count below 1", async () => {
    const { res, body } = await createPoolViaApi({ desired_count: 0 });
    expect(res.status).toBe(400);
    expect(body.error).toContain("desired_count");
  });

  test("rejects desired_count above 20", async () => {
    const { res, body } = await createPoolViaApi({ desired_count: 21 });
    expect(res.status).toBe(400);
    expect(body.error).toContain("desired_count");
  });

  test("rejects a non-integer desired_count", async () => {
    const { res, body } = await createPoolViaApi({ desired_count: 2.5 });
    expect(res.status).toBe(400);
    expect(body.error).toContain("desired_count");
  });

  test("rejects an invalid target_type", async () => {
    const { res, body } = await createPoolViaApi({ target_type: "user" });
    expect(res.status).toBe(400);
    expect(body.error).toContain("target_type");
  });

  test("rejects a missing required field", async () => {
    const { res, body } = await createPoolViaApi({ name: undefined });
    expect(res.status).toBe(400);
    expect(body.error).toBeDefined();
  });

  test("accepts a valid pool body", async () => {
    const { res, body } = await createPoolViaApi();
    expect(res.status).toBe(201);
    expect(body.name).toBe("Test Pool");
    expect(body.desired_count).toBe(2);
  });

  test("refuses creation before the GitHub App is installed", async () => {
    githubAppInstalled = false;
    const { res, body } = await createPoolViaApi();
    expect(res.status).toBe(409);
    expect(body.code).toBe("GITHUB_APP_NOT_INSTALLED");
  });
});

describe("PUT /pools/:id validation", () => {
  test("rejects desired_count out of bounds", async () => {
    const { body: pool } = await createPoolViaApi();
    const res = await app.request(`/pools/${pool.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ desired_count: 100 }),
    });
    expect(res.status).toBe(400);
  });

  test("rejects an invalid target_type", async () => {
    const { body: pool } = await createPoolViaApi();
    const res = await app.request(`/pools/${pool.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_type: "nonsense" }),
    });
    expect(res.status).toBe(400);
  });

  test("404s for an unknown pool id", async () => {
    const res = await app.request(`/pools/does-not-exist`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "New Name" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("DELETE /pools/:id", () => {
  test("refuses deletion when a stopped (not just running) container still exists", async () => {
    const { body: pool } = await createPoolViaApi();
    dockerContainers = [{ Id: "abc123", State: "exited" }];

    const res = await app.request(`/pools/${pool.id}`, { method: "DELETE" });
    const body = await jsonOf(res);

    expect(res.status).toBe(409);
    expect(body.error).toContain("Deprovision first");
  });

  test("refuses deletion when a running container still exists", async () => {
    const { body: pool } = await createPoolViaApi();
    dockerContainers = [{ Id: "abc123", State: "running" }];

    const res = await app.request(`/pools/${pool.id}`, { method: "DELETE" });
    expect(res.status).toBe(409);
  });

  test("allows deletion when no containers remain", async () => {
    const { body: pool } = await createPoolViaApi();
    dockerContainers = [];

    const res = await app.request(`/pools/${pool.id}`, { method: "DELETE" });
    expect(res.status).toBe(204);

    const getRes = await app.request(`/pools/${pool.id}`);
    expect(getRes.status).toBe(404);
  });

  test("404s for an unknown pool id", async () => {
    const res = await app.request(`/pools/does-not-exist`, { method: "DELETE" });
    expect(res.status).toBe(404);
  });
});
