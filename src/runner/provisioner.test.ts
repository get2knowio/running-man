import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { PoolRow } from "../db/schema";

// ── Fake Dockerode-shaped client ────────────────────────────────────────────
//
// `getDockerClient` is swapped out below so provisioner.ts never touches a
// real Docker daemon. Tests assert on the *container spec* it is called with.

interface FakeContainerCreateCall {
  id: string;
  spec: Record<string, unknown>;
}

interface FakePutArchiveCall {
  id: string;
  archive: Buffer;
  opts: Record<string, unknown>;
}

interface FakeExistingContainer {
  Id: string;
  Names: string[];
  State: string;
  Labels: Record<string, string>;
}

interface FakeDockerConfig {
  existingContainers?: FakeExistingContainer[];
  imageInspectThrows?: boolean;
}

function createFakeDocker(config: FakeDockerConfig = {}) {
  const createContainerCalls: FakeContainerCreateCall[] = [];
  const putArchiveCalls: FakePutArchiveCall[] = [];
  const pullCalls: string[] = [];
  const callOrder: string[] = [];
  const startedIds: string[] = [];
  const stoppedIds: string[] = [];
  const removedIds: string[] = [];
  let nextId = 1;

  function containerHandle(id: string) {
    return {
      id,
      start: mock(async () => {
        callOrder.push(`start:${id}`);
        startedIds.push(id);
      }),
      stop: mock(async () => {
        callOrder.push(`stop:${id}`);
        stoppedIds.push(id);
      }),
      remove: mock(async () => {
        callOrder.push(`remove:${id}`);
        removedIds.push(id);
      }),
      inspect: mock(async () => ({ State: { StartedAt: "2026-01-01T00:00:00Z" } })),
      putArchive: mock(async (archive: Buffer, opts: Record<string, unknown>) => {
        callOrder.push(`putArchive:${id}`);
        putArchiveCalls.push({ id, archive, opts });
      }),
    };
  }

  const docker = {
    listContainers: mock(async () => config.existingContainers ?? []),
    createContainer: mock(async (spec: Record<string, unknown>) => {
      const id = `fake-container-${nextId++}`;
      createContainerCalls.push({ id, spec });
      const handle = containerHandle(id);
      return handle;
    }),
    getContainer: mock((id: string) => containerHandle(id)),
    getImage: mock((_image: string) => ({
      inspect: mock(async () => {
        if (config.imageInspectThrows) {
          const err = Object.assign(new Error("no such image"), { statusCode: 404 });
          throw err;
        }
        return { Id: "sha256:abc" };
      }),
    })),
    pull: mock(async (image: string) => {
      pullCalls.push(image);
      return { fakeStream: true };
    }),
    modem: {
      followProgress: (_stream: unknown, onFinished: (err: Error | null) => void) => {
        onFinished(null);
      },
    },
  };

  return {
    docker,
    createContainerCalls,
    putArchiveCalls,
    pullCalls,
    callOrder,
    startedIds,
    stoppedIds,
    removedIds,
  };
}

let currentDocker: ReturnType<typeof createFakeDocker>["docker"];

mock.module("../docker/client", () => ({
  getDockerClient: () => currentDocker,
  pingDockerHost: async () => "0.0.0",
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

// Deliberately NOT mocking "./status-helper": it's an internal module (not
// an I/O boundary), and src/routes/runners.test.ts needs the REAL
// status-helper running against its own Docker/GitHub mocks. Bun's
// mock.module patches the module registry for the whole `bun test` process,
// not per file, so a stub registered here would leak into that file
// whenever this one happens to load first. Drain/deprovision scenarios
// below instead shape the fake Docker container list and the mocked
// `listRunnersImpl` response so the real status-helper produces the desired
// PoolStatus.

// Regression guard for the old bug where the token was written to a local
// file and unlinked right after `container.start()`. Nothing in the current
// provisioner touches `fs`, so these spies should simply never fire.
const fsUnlinkCalls: string[] = [];
mock.module("fs", () => ({
  unlink: mock((path: string, cb: (err: Error | null) => void) => {
    fsUnlinkCalls.push(String(path));
    cb(null);
  }),
  unlinkSync: mock((path: string) => {
    fsUnlinkCalls.push(String(path));
  }),
  promises: {
    unlink: mock(async (path: string) => {
      fsUnlinkCalls.push(String(path));
    }),
  },
}));
mock.module("node:fs/promises", () => ({
  unlink: mock(async (path: string) => {
    fsUnlinkCalls.push(String(path));
  }),
}));

import { provisionPool, drainPool, deprovisionPool, containerName } from "./provisioner";

function makePool(overrides: Partial<PoolRow> = {}): PoolRow {
  return {
    id: "11111111-2222-3333-4444-555555555555",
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
    disable_update: 0,
    docker_host: null,
    docker_tls_ca_path: null,
    docker_tls_cert_path: null,
    docker_tls_key_path: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** A Docker container already registered as slot `slot` of `pool`, as the real status-helper expects to find it via label filtering. */
function makeManagedContainer(pool: PoolRow, slot: number, state: "running" | "exited" = "running"): FakeExistingContainer {
  return {
    Id: `container-slot-${slot}`,
    Names: [`/rm-managed-${slot}`],
    State: state,
    Labels: { "running-man.pool_id": pool.id, "running-man.slot": String(slot) },
  };
}

/** A GitHub Actions runner registration matching slot `slot` of `pool` by name, as status-helper joins on. */
function makeGithubRunner(pool: PoolRow, slot: number, busy: boolean) {
  return {
    id: slot,
    name: `${pool.runner_name_prefix}-${slot}`,
    status: "online",
    busy,
    labels: [] as Array<{ id: number; name: string; type: string }>,
  };
}

beforeEach(() => {
  currentDocker = createFakeDocker().docker;
  mintRegistrationTokenImpl = async () => "fake-registration-token";
  listRunnersImpl = async () => [];
  deleteRunnerImpl = async () => {};
  fsUnlinkCalls.length = 0;
});

describe("createAndStartRunner / provisionPool container spec", () => {
  test("delivers the registration token via putArchive targeting secrets/github_runner_token, not a bind mount", async () => {
    const fake = createFakeDocker();
    currentDocker = fake.docker;
    const pool = makePool({ desired_count: 1 });

    await provisionPool(pool, "gh-token");

    expect(fake.createContainerCalls.length).toBe(1);
    const spec = fake.createContainerCalls[0]!.spec;
    const hostConfig = spec.HostConfig as { Binds?: string[] } | undefined;

    // No bind mount anywhere references a token/secrets path — the daemon
    // would resolve any such path on its own filesystem, not ours.
    const binds = hostConfig?.Binds ?? [];
    for (const bind of binds) {
      expect(bind.toLowerCase()).not.toContain("token");
      expect(bind.toLowerCase()).not.toContain("secrets");
    }

    expect(fake.putArchiveCalls.length).toBe(1);
    const putArchiveCall = fake.putArchiveCalls[0]!;
    expect(putArchiveCall.opts.path).toBe("/run");

    // The archive itself must contain the expected in-container path.
    expect(putArchiveCall.archive.toString("latin1")).toContain("secrets/github_runner_token");
  });

  test("no Tmpfs/mount config shadows the putArchive target path", async () => {
    const fake = createFakeDocker();
    currentDocker = fake.docker;
    const pool = makePool({ desired_count: 1 });

    await provisionPool(pool, "gh-token");

    const spec = fake.createContainerCalls[0]!.spec;
    const hostConfig = spec.HostConfig as { Tmpfs?: Record<string, string> } | undefined;
    const tmpfsPaths = Object.keys(hostConfig?.Tmpfs ?? {});

    for (const path of tmpfsPaths) {
      // A tmpfs at /run or any prefix of it would mask the putArchive'd file.
      expect("/run".startsWith(path) || path.startsWith("/run")).toBe(false);
    }
  });

  test("does not unlink any local token path after container.start()", async () => {
    const fake = createFakeDocker();
    currentDocker = fake.docker;
    const pool = makePool({ desired_count: 1 });

    await provisionPool(pool, "gh-token");

    expect(fake.callOrder).toEqual(["putArchive:fake-container-1", "start:fake-container-1"]);
    expect(fsUnlinkCalls).toEqual([]);
  });
});

describe("ensureImage", () => {
  test("pulls the image when inspect 404s", async () => {
    const fake = createFakeDocker({ imageInspectThrows: true });
    currentDocker = fake.docker;
    const pool = makePool({ desired_count: 1, runner_image: "ghcr.io/actions/actions-runner:latest" });

    await provisionPool(pool, "gh-token");

    expect(fake.pullCalls).toEqual(["ghcr.io/actions/actions-runner:latest"]);
  });

  test("skips pull when the image already exists on the daemon", async () => {
    const fake = createFakeDocker({ imageInspectThrows: false });
    currentDocker = fake.docker;
    const pool = makePool({ desired_count: 1 });

    await provisionPool(pool, "gh-token");

    expect(fake.pullCalls).toEqual([]);
  });
});

describe("drainPool", () => {
  test("resolves promptly with stopped_immediately/waiting_for_busy while a busy runner is still pending", async () => {
    const pool = makePool({ desired_count: 1 });
    const fake = createFakeDocker({ existingContainers: [makeManagedContainer(pool, 1, "running")] });
    currentDocker = fake.docker;
    listRunnersImpl = async () => [makeGithubRunner(pool, 1, true)];

    const start = Date.now();
    const result = await drainPool(pool, { timeoutMinutes: 30, force: false, githubToken: "gh-token" });
    const elapsedMs = Date.now() - start;

    // Must not have blocked for anywhere close to the full timeout — the
    // background wait loop's own 10s poll interval is a generous upper bound.
    expect(elapsedMs).toBeLessThan(5_000);

    expect(result.stopped_immediately).toBe(0);
    expect(result.waiting_for_busy).toBe(1);
    expect(result.completed).toBe(true);
  });

  test("stops idle runners immediately without waiting", async () => {
    const pool = makePool({ desired_count: 1 });
    const fake = createFakeDocker({ existingContainers: [makeManagedContainer(pool, 1, "running")] });
    currentDocker = fake.docker;
    listRunnersImpl = async () => [makeGithubRunner(pool, 1, false)];

    const result = await drainPool(pool, { timeoutMinutes: 30, force: false, githubToken: "gh-token" });

    expect(result.stopped_immediately).toBe(1);
    expect(result.waiting_for_busy).toBe(0);
    expect(fake.stoppedIds).toEqual(["container-slot-1"]);
  });
});

describe("deprovisionPool", () => {
  test("defaults timeoutMinutes to 30 when a busy runner requires waiting", async () => {
    const pool = makePool({ desired_count: 1 });
    const fake = createFakeDocker({ existingContainers: [makeManagedContainer(pool, 1, "running")] });
    currentDocker = fake.docker;
    listRunnersImpl = async () => [makeGithubRunner(pool, 1, true)];

    const result = await deprovisionPool(pool, { force: false });

    expect(result.message).toContain("timeout: 30 min");
  });

  test("honors an explicit timeoutMinutes param instead of the default", async () => {
    const pool = makePool({ desired_count: 1 });
    const fake = createFakeDocker({ existingContainers: [makeManagedContainer(pool, 1, "running")] });
    currentDocker = fake.docker;
    listRunnersImpl = async () => [makeGithubRunner(pool, 1, true)];

    const result = await deprovisionPool(pool, { force: false, timeoutMinutes: 7 });

    expect(result.message).toContain("timeout: 7 min");
    expect(result.message).not.toContain("timeout: 30 min");
    expect(result.message).not.toContain("timeout: 5 min");
  });
});

describe("containerName", () => {
  test("derives a short, stable name from the pool id and slot", () => {
    expect(containerName("11111111-2222-3333-4444-555555555555", 3)).toBe("rm-11111111-3");
  });
});
