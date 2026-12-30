# Contract: Operator API (`/api/*`, `/auth/*`, `/github-app/*`)

All routes here require an authenticated operator ([env.md](./env.md): forward-auth identity, optional shared secret). Unauthenticated: `401 {"error":"Unauthorized","code":"signed_out"}` for `/api/*` (never a redirect), redirect to `/login` otherwise. State-changing routes are `POST`/`PUT`/`DELETE` with JSON bodies and require `Content-Type: application/json` (cross-site form posts are rejected). Errors: `{ "error": "<code>", "message": "<human text>" }`.

| Method & path | Purpose | Success | Notable errors |
| --- | --- | --- | --- |
| `GET /health` | Liveness (no auth) | `200 {status, version}` | |
| `GET /auth/me` | Who am I | `200 {authenticated, userId?}` | |
| `GET /api/state` | Dashboard snapshot ([data-model.md](../data-model.md)) | `200 Snapshot` | |
| `GET /api/events` | SSE: `snapshot` events (full snapshot on connect and on every change), `ping` every 25 s | `200 text/event-stream` | |
| `GET /github-app/new`, `/created`, `/installed` | GitHub App manifest flow (existing). Manifest requests `administration: write`, `actions: read`, `metadata: read` | redirects | `409 already_configured` |
| `GET /api/github/repos` | Private repositories the installation can access | `200 [{id, fullName, private}]` | `409 github_not_connected` |
| `PUT /api/github/repo` `{repoId}` | Select the single target; verifies private + runner access | `200 Snapshot` | `422 repo_not_private`, `422 runner_access_missing {missing[]}`, `409 runner_active` |
| `PUT /api/settings` `{deploymentLabel?, runnerImage?}` | Change label/image | `200 Snapshot` | `422 invalid_label`, `409 runner_active` |
| `POST /api/pairing` | Create a pairing code | `201 {command, token, expiresAt}` — returned once | `409 host_already_paired` |
| `DELETE /api/host` | Unpair the Mac | `200 Snapshot` | `409 runner_active` |
| `POST /api/runners` | **Start one runner** | `201 {runner}` (state `requested`) | `409 runner_active`, `409 host_not_paired`, `409 host_not_in_contact`, `409 repo_not_selected`, `502 github_unavailable` |
| `GET /api/runners/:id` | Full record incl. verification and events | `200` | `404` |
| `POST /api/runners/:id/stop` `{confirmBusy?: boolean}` | Stop a runner | `202` | `409 confirm_required` when busy without `confirmBusy: true`; `409 already_ended` |
| `POST /api/runners/:id/cleanup` | Retry cleanup of an ended runner | `202` | `409 not_ended`; `409 host_not_paired` when the container's Mac has been unpaired (the registration is still retried) |
| `GET /api/runners/:id/evidence` | Redacted evidence JSON | `200` | `404` |

Removed in this release (FR-039): every `/api/pools/*` route, per-pool status and log streaming.

Guarantees:
- No response ever contains a GitHub token, JIT config, host token, or the encrypted key.
- `POST /api/runners` makes no GitHub registration call; registration happens only at claim ([worker-api.md](./worker-api.md)).
