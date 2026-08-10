# API Contract: running-man REST + SSE

**Base URL**: `http://{host}:3000`

**Authentication**: `/health` is public. All other application routes require a
trusted forward-auth identity header. Direct unauthenticated requests receive
`HTTP 401`.

**Content-Type**: `application/json` for all REST endpoints unless noted.

---

## Health

### `GET /health`

No authentication required. Used by Docker `HEALTHCHECK`.

**Response 200**:
```json
{ "status": "ok", "version": "1.0.0" }
```

---

## GitHub App setup

The following browser routes are protected by forward auth and drive the GitHub
App Manifest flow:

- `GET /github-app/new` creates an App manifest or opens installation for the
  existing App.
- `GET /github-app/created` receives GitHub's manifest conversion callback.
- `GET /github-app/installed` verifies and saves the selected installation.

---

## Pools

### `GET /api/pools`

List all pool definitions.

**Response 200**:
```json
[
  {
    "id": "uuid",
    "name": "My Org Pool",
    "target_type": "org",
    "target": "my-org",
    "runner_url": "https://github.com/my-org",
    "runner_name_prefix": "running-man",
    "runner_labels": "self-hosted,arm64",
    "runner_group": "",
    "runner_image": "ghcr.io/actions/actions-runner:latest",
    "desired_count": 3,
    "runner_workdir": "/runner-work",
    "disable_update": false,
    "docker_host": null,
    "docker_tls_ca_path": null,
    "docker_tls_cert_path": null,
    "docker_tls_key_path": null,
    "created_at": "2026-08-09T17:00:00Z",
    "updated_at": "2026-08-09T17:00:00Z"
  }
]
```

---

### `POST /api/pools`

Create a new pool definition. Does **not** provision containers (use `/start`).
Returns `409 Conflict` with `code: "GITHUB_APP_NOT_INSTALLED"` until the GitHub
App has been installed from Settings.

**Request body**:
```json
{
  "name": "My Org Pool",
  "target_type": "org",
  "target": "my-org",
  "runner_url": "https://github.com/my-org",
  "runner_name_prefix": "running-man",
  "runner_labels": "self-hosted,arm64",
  "runner_group": "",
  "runner_image": "ghcr.io/actions/actions-runner:latest",
  "desired_count": 3,
  "runner_workdir": "/runner-work",
  "disable_update": false,
  "docker_host": null,
  "docker_tls_ca_path": null,
  "docker_tls_cert_path": null,
  "docker_tls_key_path": null
}
```

**Response 201**: Created pool object (same shape as GET item).

**Response 400**: `{"error": "desired_count must be between 1 and 20"}`

---

### `GET /api/pools/:id`

Get a single pool definition.

**Response 200**: Pool object.
**Response 404**: `{"error": "Pool not found"}`

---

### `PUT /api/pools/:id`

Update pool definition fields. All fields optional.

**Response 200**: Updated pool object.
**Response 404**: `{"error": "Pool not found"}`

---

### `DELETE /api/pools/:id`

Delete pool definition. Requires pool to have no running containers (use `/deprovision` first).

**Response 204**: No content.
**Response 409**: `{"error": "Pool has running containers. Deprovision first."}`

---

### `POST /api/pools/test-connection`

Test Docker host connectivity **before** a pool is saved (FR-013). Takes the
connection fields directly rather than a pool id.

**Request body** (all optional; omit `docker_host` to test the local socket):
```json
{
  "docker_host": "tcp://build-server.internal:2376",
  "docker_tls_ca_path": null,
  "docker_tls_cert_path": null,
  "docker_tls_key_path": null
}
```

Same response shape as the pool-scoped test below.

---

### `POST /api/pools/:id/test-connection`

Test Docker host connectivity for a saved pool's configured host.

**Response 200**:
```json
{ "reachable": true, "docker_version": "27.3.1" }
```
**Response 200** (unreachable):
```json
{ "reachable": false, "error": "connect ECONNREFUSED tcp://192.168.1.50:2376" }
```

---

## Runner Lifecycle

### `POST /api/pools/:id/start`

Provision runner containers up to `desired_count`. Mints a GitHub registration token, creates containers for any missing slots, starts stopped containers for already-registered slots.

**Response 202**:
```json
{ "started": 2, "already_running": 1, "message": "Provisioning 2 new runner(s)" }
```
**Response 400**: `{"error": "RUNNER_URL not reachable or token mint failed: ..."}`

---

### `POST /api/pools/:id/scale`

Update `desired_count` and reconcile containers.

**Request body**:
```json
{ "desired_count": 5 }
```

**Response 202**:
```json
{ "previous_count": 3, "new_count": 5, "message": "Scaling up: starting 2 new runner(s)" }
```
**Response 400**: `{"error": "desired_count must be between 1 and 20"}`

---

### `POST /api/pools/:id/drain`

Gracefully stop all idle containers. Busy containers are skipped until they finish (up to `timeout_minutes`).

**Request body** (all optional):
```json
{ "timeout_minutes": 30, "force": false }
```

- `timeout_minutes`: default 30. After this, busy runners are force-stopped.
- `force`: if `true`, stop all containers immediately regardless of busy state.

**Response 202**:
```json
{
  "stopped_immediately": 2,
  "waiting_for_busy": 1,
  "message": "Draining: 2 stopped, 1 waiting (timeout: 30 min)"
}
```

---

### `POST /api/pools/:id/deprovision`

Full teardown: delete GitHub runner registrations and remove containers.

**Request body** (all optional):
```json
{ "force": false, "timeout_minutes": 30 }
```

- `timeout_minutes`: default 30. Busy runners are waited on for this long before
  being force-stopped.
- `force`: if `true`, tear down immediately regardless of busy state.

**Response 202**:
```json
{
  "deregistered": 3,
  "containers_removed": 3,
  "message": "Pool deprovisioned. Pool definition retained."
}
```

When runners are still busy the request returns immediately and the remaining
teardown continues in the background:

```json
{
  "deregistered": 0,
  "containers_removed": 0,
  "message": "Deprovision started: waiting for 1 busy runner(s) to finish (timeout: 30 min). Pool definition retained."
}
```

> The pool definition row is retained in SQLite after deprovision. Use `DELETE /api/pools/:id` to also remove the definition.

---

## Runner Status

### `GET /api/pools/:id/runners`

Snapshot of all runner instances for a pool (one-time, not streaming).

**Response 200**:
```json
{
  "pool_id": "uuid",
  "desired_count": 3,
  "runners": [
    {
      "slot": 1,
      "container_name": "rm-abc12345-1",
      "container_id": "sha256...",
      "container_status": "running",
      "github_runner_id": 12345,
      "github_runner_name": "running-man-1",
      "github_status": "online",
      "github_busy": false,
      "github_labels": ["self-hosted", "Linux", "X64"],
      "container_started_at": "2026-08-09T15:00:00Z",
      "last_seen_at": "2026-08-09T17:14:00Z"
    }
  ],
  "summary": { "total": 3, "online": 3, "offline": 0, "busy": 1 },
  "docker_host_reachable": true,
  "github_reachable": true,
  "error": null,
  "polled_at": "2026-08-09T17:14:00Z"
}
```

---

## Server-Sent Events

### `GET /api/pools/:id/status` (SSE)

Streams `PoolStatus` updates for a single pool. Pushes an event every ~5 seconds.

**Headers required**: `Authorization: Bearer {token}`, `Accept: text/event-stream`

**Event stream format**:
```
event: status
data: {"pool_id":"uuid","pool_name":"My Org Pool","desired_count":3,"runners":[...],"total":3,"online":3,"offline":0,"busy":1,"docker_host_reachable":true,"github_reachable":true,"error":null,"polled_at":"2026-08-09T17:14:00Z"}

event: status
data: { ... next update ... }
```

**Error event** (pool-scoped, does not close stream):
```
event: error
data: {"pool_id":"uuid","error":"Docker host unreachable: connect ECONNREFUSED tcp://192.168.1.50:2376"}
```

---

### `GET /api/pools/:id/runners/:slot/logs` (SSE)

Streams container logs for a specific runner slot.

**Headers required**: `Authorization: Bearer {token}`, `Accept: text/event-stream`

**Event stream format**:
```
event: log
data: {"slot":1,"stream":"stdout","line":"Running: /home/runner/run.sh"}

event: log
data: {"slot":1,"stream":"stderr","line":"..."}
```

**Error event** (container not found or Docker unreachable):
```
event: error
data: {"slot":1,"error":"Container rm-abc12345-1 not found"}
```

---

## Settings

### `GET /api/settings`

Returns application metadata and GitHub App installation information for display on the Settings page.

**Response 200**:
```json
{
  "version": "1.0.0",
  "github_app_created": true,
  "github_app_installed": true,
  "github_app_owner": "example-org",
  "auth_mode": "forward",
  "user": { "userId": "proxy-user", "displayName": "proxy-user" }
}
```

- `version`: running-man application version from package metadata
- `github_app_created`: the GitHub App manifest has been created for this deployment
- `github_app_installed`: the App has been installed and can mint runner-operation tokens
- `github_app_owner`: account or organization selected during installation, or `null`
