import { beforeEach, describe, expect, test } from "bun:test";

process.env.DATABASE_PATH = ":memory:";

import { resetDb } from "./schema";
import { createPool, updatePool, getPool, type CreatePoolInput, type UpdatePoolInput } from "./pools";

function basePoolInput(overrides: Partial<CreatePoolInput> = {}): CreatePoolInput {
  return {
    name: "Test Pool",
    target_type: "org",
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
  // Fresh :memory: database per test so pools created in one test never leak
  // into another's assertions.
  resetDb();
});

describe("updatePool column whitelist", () => {
  test("ignores a key crafted to inject SQL into the SET clause", () => {
    const pool = createPool(basePoolInput());

    const malicious = {
      "name = 'x', runner_image = 'evil/img'--": "payload",
    } as unknown as UpdatePoolInput;

    const result = updatePool(pool.id, malicious);

    // The malicious "column" was never in the whitelist, so nothing in the
    // row should have changed other than updated_at.
    expect(result?.name).toBe(pool.name);
    expect(result?.runner_image).toBe(pool.runner_image);

    const reloaded = getPool(pool.id);
    expect(reloaded?.name).toBe(pool.name);
    expect(reloaded?.runner_image).toBe(pool.runner_image);
  });

  test("ignores unknown keys even when mixed with legitimate ones", () => {
    const pool = createPool(basePoolInput());

    const mixed = {
      name: "Renamed Pool",
      "target = 'x'; DROP TABLE pools;--": "payload",
    } as unknown as UpdatePoolInput;

    const result = updatePool(pool.id, mixed);

    expect(result?.name).toBe("Renamed Pool");
    expect(result?.target).toBe(pool.target);

    // The table must still exist and be queryable.
    expect(getPool(pool.id)).not.toBeNull();
  });

  test("applies a legitimate whitelisted column update", () => {
    const pool = createPool(basePoolInput());

    const result = updatePool(pool.id, { desired_count: 5 });

    expect(result?.desired_count).toBe(5);
  });

  test("returns the unchanged pool when no updatable fields are provided", () => {
    const pool = createPool(basePoolInput());

    const result = updatePool(pool.id, {} as UpdatePoolInput);

    expect(result?.name).toBe(pool.name);
  });
});
