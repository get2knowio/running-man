# Data Model: GitHub Actions Runner Management Web App

## Persisted Entities (SQLite)

### `pools` table

The central persisted entity. One row per runner pool definition.

```sql
CREATE TABLE pools (
  id TEXT PRIMARY KEY,                    -- UUID v4
  name TEXT NOT NULL,                     -- display name, e.g. "My Org Pool"

  -- GitHub target
  target_type TEXT NOT NULL               -- 'org' | 'repo'
    CHECK(target_type IN ('org','repo')),
  target TEXT NOT NULL,                   -- "my-org" | "owner/repo"
  runner_url TEXT NOT NULL,               -- "https://github.com/my-org"

  -- Runner configuration
  runner_name_prefix TEXT NOT NULL        -- e.g. "running-man"
    DEFAULT 'running-man',
  runner_labels TEXT NOT NULL             -- comma-separated, e.g. "self-hosted,arm64"
    DEFAULT 'self-hosted',
  runner_group TEXT NOT NULL DEFAULT '',  -- optional runner group name
  runner_image TEXT NOT NULL              -- Docker image tag
    DEFAULT 'ghcr.io/actions/actions-runner:latest',
  desired_count INTEGER NOT NULL          -- 1–20 (hard upper limit: 20)
    DEFAULT 1
    CHECK(desired_count BETWEEN 1 AND 20),
  runner_workdir TEXT NOT NULL,           -- absolute path on target Docker host
  disable_update INTEGER NOT NULL         -- 0=false, 1=true
    DEFAULT 0
    CHECK(disable_update IN (0,1)),

  -- Docker host connection
  docker_host TEXT,                       -- NULL=local socket; "tcp://host:port" for remote
  docker_tls_ca_path TEXT,               -- path to CA cert (running-man host); all three or none
  docker_tls_cert_path TEXT,             -- path to client cert
  docker_tls_key_path TEXT,              -- path to client key

  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

**Validation rules**:
- `name`: non-empty, ≤ 100 characters
- `target_type`: must be `'org'` or `'repo'`
- `target`: for `'org'`, no slash; for `'repo'`, exactly one slash (`owner/repo`)
- `runner_url`: must begin with `https://github.com/`
- `desired_count`: integer 1–20 inclusive
- TLS fields: all three set together, or all three null (no partial TLS)
- `runner_workdir`: must be an absolute path (begins with `/`)

**Lifecycle / state transitions**:

```
[defined] ──launch──► [provisioning] ──all containers running──► [running]
[running] ──scale up──► [provisioning] ──► [running]
[running] ──scale down──► [running]  (count reduced)
[running] ──drain──► [stopped]        (containers stopped, registrations alive)
[stopped] ──launch──► [running]       (re-uses existing registrations)
[running|stopped] ──deprovision──► [deleted]  (registrations removed, containers removed, row deleted)
```

> Pool "state" is derived at runtime from container states — it is not a persisted column.

---

## Runtime Entities (derived, not persisted)

### `RunnerInstance`

Derived by merging Docker container inspection with GitHub Runners API response. Never written to SQLite.

```typescript
interface RunnerInstance {
  // Identity
  pool_id: string;               // FK to pools.id
  slot: number;                  // 1-based slot index
  container_name: string;        // "rm-{shortPoolId}-{slot}"
  container_id: string | null;   // Docker container ID (null if not yet created)

  // Docker state
  container_status:
    | "running"
    | "stopped"
    | "exited"
    | "created"
    | "restarting"
    | "removing"
    | "paused"
    | "dead"
    | "missing";                  // container not found on Docker host

  // GitHub state (null if container not registered / offline)
  github_runner_id: number | null;
  github_runner_name: string | null;
  github_status: "online" | "offline" | null;
  github_busy: boolean | null;    // true = executing a job right now
  github_labels: string[];

  // Timestamps
  container_started_at: string | null;   // ISO 8601
  last_seen_at: string;                  // ISO 8601, last status poll time
}
```

### `PoolStatus`

Aggregate status for a pool, emitted over SSE.

```typescript
interface PoolStatus {
  pool_id: string;
  pool_name: string;
  desired_count: number;
  runners: RunnerInstance[];

  // Derived summary
  total: number;
  online: number;
  offline: number;
  busy: number;
  docker_host_reachable: boolean;
  github_reachable: boolean;
  error: string | null;           // pool-scoped error message, if any
  polled_at: string;              // ISO 8601
}
```

---

## Entity Relationships

```
pools (1) ──── (*) RunnerInstance   [derived at runtime via Docker label query]
pools (1) ──── (*) GitHub runners   [queried via GitHub API using pool.target]
```

A `RunnerInstance` is the JOIN of:
- Docker container with label `running-man.pool_id={pool.id}` and `running-man.slot={n}`
- GitHub runner with name matching `{pool.runner_name_prefix}-{n}`

---

## Index Strategy

```sql
-- No additional indexes needed at home-lab scale (~200 rows max).
-- Primary key index on pools.id covers all lookup patterns.
```

---

## Migration Strategy

Schema migrations are applied at startup in `src/db/schema.ts` using `CREATE TABLE IF NOT EXISTS`. Future schema changes will use `ALTER TABLE ... ADD COLUMN` with `DEFAULT` values to remain backward-compatible with existing SQLite databases in Docker volumes.
