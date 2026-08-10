import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Hono } from "hono";

process.env.DATABASE_PATH = ":memory:";

// These route tests exercise the REAL src/runner/provisioner.ts (and, through
// it, the real status-helper) so the route's success/error-mapping behavior
// is genuine — only the I/O boundary (Docker + GitHub) is faked. Mocking
// "../runner/provisioner" itself here would collide with
// src/runner/provisioner.test.ts, which needs the real module: Bun's
// mock.module patches the module registry process-wide, not per file, so a
// stubbed-out provisioner registered here would leak into that file too.

interface FakeExistingContainer {
  Id: string;
  Names: string[];
  State: string;
  Labels: Record<string, string>;
}

interface FakeDockerConfig {
  existingContainers?: FakeExistingContainer[];
  startShouldFail?: boolean;
}

function createFakeDocker(config: FakeDockerConfig = {}) {
  function containerHandle(id: string) {
    return {
      start: mock(async () => {
        if (config.startShouldFail) throw new Error("container is paused");
      }),
      stop: mock(async () => {}),
      remove: mock(async () => {}),
      inspect: mock(async () => ({ State: { StartedAt: "2026-01-01T00:00:00Z" } })),
      putArchive: mock(async () => {}),
    };
  }

  return {
    listContainers: mock(async () => config.existingContainers ?? []),
    createContainer: mock(async () => containerHandle("fake-new-container")),
    getContainer: mock((id: string) => containerHandle(id)),
    getImage: mock(() => ({ inspect: mock(async () => ({ Id: "sha256:abc" })) })),
    pull: mock(async () => ({ fakeStream: true })),
    modem: {
      followProgress: (_stream: unknown, onFinished: (err: Error | null) => void) => onFinished(null),
    },
  };
}

let currentDocker = createFakeDocker();
mock.module("../docker/client", () => ({
  getDockerClient: () => currentDocker,
  pingDockerHost: async () => "27.3.1",
}));

let mintRegistrationTokenImpl = async (): Promise<string> => "fake-registration-token";
let listRunnersImpl = async (): Promise<unknown[]> => [];
let deleteRunnerImpl = async (): Promise<void> => {};

mock.module("../github/client", () => ({
  mintRegistrationToken: (...args: unknown[]) =>
    (mintRegistrationTokenImpl as (...a: unknown[]) => Promise<string>)(...args),
  listRunners: (...args: unknown[]) => (listRunnersImpl as (...a: unknown[]) => Promise<unknown[]>)(...args),
  deleteRunner: (...args: unknown[]) => (deleteRunnerImpl as (...a: unknown[]) => Promise<void>)(...args),
}));

mock.module("../github/credentials", () => ({
  getGitHubToken: async () => "fake-installation-token",
}));

import { resetDb } from "../db/schema";
import { createPool } from "../db/pools";
import { runnersRouter } from "./runners";

const app = new Hono();
app.route("/pools", runnersRouter);

async function jsonOf(res: Response): Promise<any> {
  return res.json();
}

function basePoolInput(overrides: Record<string, unknown> = {}) {
  return {
    name: "Test Pool",
    target_type: "org" as const,
    target: "my-org",
    runner_url: "https://github.com/my-org",
    runner_name_prefix: "running-man",
    runner_labels: "self-hosted",
    runner_group: "",
    runner_image: "ghcr.io/actions/actions-runner:latest",
    desired_count: 1,
    runner_workdir: "/runner-work",
    docker_host: null,
    docker_tls_ca_path: null,
    docker_tls_cert_path: null,
    docker_tls_key_path: null,
    ...overrides,
  };
}

beforeEach(() => {
  resetDb();
  currentDocker = createFakeDocker();
  mintRegistrationTokenImpl = async () => "fake-registration-token";
  listRunnersImpl = async () => [];
  deleteRunnerImpl = async () => {};
});

describe("POST /pools/:id/start", () => {
  test("404s for an unknown pool", async () => {
    const res = await app.request("/pools/does-not-exist/start", { method: "POST" });
    expect(res.status).toBe(404);
  });

  test("returns 202 with the provision result on success", async () => {
    const pool = createPool(basePoolInput());
    const res = await app.request(`/pools/${pool.id}/start`, { method: "POST" });
    const body = await jsonOf(res);
    expect(res.status).toBe(202);
    expect(body.started).toBe(1);
    expect(body.already_running).toBe(0);
  });

  test("returns 400 when the provisioner throws", async () => {
    // An existing managed container for slot 1 that fails to start forces
    // reconcileSlots to throw for real, exercising the route's catch/400
    // mapping without mocking the provisioner module itself.
    const pool = createPool(basePoolInput());
    currentDocker = createFakeDocker({
      startShouldFail: true,
      existingContainers: [
        {
          Id: "existing-1",
          Names: ["/rm-old-1"],
          State: "paused",
          Labels: { "running-man.pool_id": pool.id, "running-man.slot": "1" },
        },
      ],
    });

    const res = await app.request(`/pools/${pool.id}/start`, { method: "POST" });
    const body = await jsonOf(res);
    expect(res.status).toBe(400);
    expect(body.error).toContain("Provisioning failed");
  });
});

describe("POST /pools/:id/scale", () => {
  test("404s for an unknown pool", async () => {
    const res = await app.request("/pools/does-not-exist/scale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ desired_count: 2 }),
    });
    expect(res.status).toBe(404);
  });

  test("rejects desired_count below 1", async () => {
    const pool = createPool(basePoolInput());
    const res = await app.request(`/pools/${pool.id}/scale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ desired_count: 0 }),
    });
    expect(res.status).toBe(400);
  });

  test("rejects desired_count above 20", async () => {
    const pool = createPool(basePoolInput());
    const res = await app.request(`/pools/${pool.id}/scale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ desired_count: 21 }),
    });
    expect(res.status).toBe(400);
  });

  test("returns 202 and persists the new desired_count on success", async () => {
    const pool = createPool(basePoolInput({ desired_count: 1 }));
    const res = await app.request(`/pools/${pool.id}/scale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ desired_count: 2 }),
    });
    const body = await jsonOf(res);
    expect(res.status).toBe(202);
    expect(body.new_count).toBe(2);
  });

  test("returns 400 when scaling down while GitHub status is unreachable", async () => {
    listRunnersImpl = async () => {
      throw new Error("GitHub API unreachable");
    };
    const pool = createPool(basePoolInput({ desired_count: 2 }));

    const res = await app.request(`/pools/${pool.id}/scale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ desired_count: 1 }),
    });
    const body = await jsonOf(res);
    expect(res.status).toBe(400);
    expect(body.error).toContain("Scale failed");
  });
});

describe("POST /pools/:id/drain", () => {
  test("404s for an unknown pool", async () => {
    const res = await app.request("/pools/does-not-exist/drain", { method: "POST" });
    expect(res.status).toBe(404);
  });

  test("returns 202 with the drain result contract fields", async () => {
    const pool = createPool(basePoolInput());
    const res = await app.request(`/pools/${pool.id}/drain`, { method: "POST" });
    const body = await jsonOf(res);
    expect(res.status).toBe(202);
    expect(body).toMatchObject({
      stopped_immediately: expect.any(Number),
      waiting_for_busy: expect.any(Number),
      completed: expect.any(Boolean),
    });
  });
});

describe("POST /pools/:id/deprovision", () => {
  test("404s for an unknown pool", async () => {
    const res = await app.request("/pools/does-not-exist/deprovision", { method: "POST" });
    expect(res.status).toBe(404);
  });

  test("returns 202 with the deprovision result contract fields", async () => {
    const pool = createPool(basePoolInput());
    const res = await app.request(`/pools/${pool.id}/deprovision`, { method: "POST" });
    const body = await jsonOf(res);
    expect(res.status).toBe(202);
    expect(body).toMatchObject({
      deregistered: expect.any(Number),
      containers_removed: expect.any(Number),
    });
  });

  test("returns 400 when GitHub status is unreachable and force is false", async () => {
    listRunnersImpl = async () => {
      throw new Error("GitHub API unreachable");
    };
    const pool = createPool(basePoolInput());

    const res = await app.request(`/pools/${pool.id}/deprovision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
    });
    const body = await jsonOf(res);
    expect(res.status).toBe(400);
    expect(body.error).toContain("Deprovision failed");
  });
});
