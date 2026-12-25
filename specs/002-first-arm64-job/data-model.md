# Data Model: First Native Linux ARM64 Job on a Paired Mac

SQLite (`bun:sqlite`), one file under `DATA_DIR`. Timestamps are integer milliseconds since epoch (UTC). Migrations are versioned (`PRAGMA user_version`); migration 2 creates everything below and drops `pools`.

## Tables

### `github_app` (existing, unchanged)

Singleton row holding the GitHub App id, the AES-256-GCM-encrypted private key, installation id and owner. Never leaves the server (FR-010).

### `settings` (new, singleton row `id = 1`)

| Column | Type | Notes |
| --- | --- | --- |
| `repo_id` | INTEGER NULL | GitHub repository id of the single target |
| `repo_full_name` | TEXT NULL | `owner/name` |
| `repo_selected_at` / `repo_selected_by` | INTEGER / TEXT NULL | audit |
| `deployment_label` | TEXT NOT NULL DEFAULT `running-man-mac` | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; not one of `self-hosted`, `linux`, `ARM64` |
| `runner_image` | TEXT NOT NULL DEFAULT `ghcr.io/actions/actions-runner:latest` | image reference the worker verifies |

Rules: repository must be private at selection time (FR-011) and the connection must pass the runner-access check (FR-009). Repository, label and image may change only while no runner is non-terminal.

### `hosts` (new)

A physical machine, kept separate from what it runs (FR-033).

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `host_` + random |
| `display_name` | TEXT | from the Mac's hostname; operator-visible |
| `hardware_id_hash` | TEXT | SHA-256 of the hardware UUID |
| `model`, `chip`, `os_version` | TEXT | measured |
| `hw_arch` | TEXT | measured, e.g. `arm64` |
| `worker_version` | TEXT | |
| `token_hash` | TEXT NULL | SHA-256 of the host token; NULL after unpair |
| `paired_at`, `paired_by` | INTEGER, TEXT | |
| `revoked_at` | INTEGER NULL | set on unpair |
| `last_seen_at` | INTEGER NULL | updated on every authenticated worker call |

Rules: at most one row with `revoked_at IS NULL` (partial unique index) — FR-017. "In contact" = `last_seen_at` within 60 seconds.

### `pairing_codes` (new)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | |
| `code_hash` | TEXT UNIQUE | SHA-256 of the code |
| `created_at`, `created_by` | INTEGER, TEXT | |
| `expires_at` | INTEGER | `created_at` + 10 minutes |
| `used_at` | INTEGER NULL | set atomically on redeem |
| `host_id` | TEXT NULL | host created by the redeem |

Rules: redeem succeeds only if `used_at IS NULL` and now < `expires_at`, in one `UPDATE … WHERE` (FR-012).

### `runners` (new)

One disposable, one-job runner.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `rnr_` + random |
| `name` | TEXT UNIQUE | `rm-<host-slug>-<6 random>`; shown in dashboard, GitHub and job log (FR-026) |
| `host_id` | TEXT FK | |
| `repo_id`, `repo_full_name` | INTEGER, TEXT | snapshot at start |
| `labels` | TEXT (JSON array) | `["self-hosted","linux","ARM64",<deployment_label>]` |
| `runner_os` | TEXT | `linux` |
| `runner_arch` | TEXT | `arm64` |
| `execution_method` | TEXT | `docker-container` |
| `image_ref` | TEXT | as configured |
| `image_id`, `image_digest` | TEXT NULL | measured, verified local image |
| `state` | TEXT | see below |
| `state_reason` | TEXT NULL | refusal/failure code + human text |
| `contact_lost` | INTEGER (bool) | display flag |
| `launch_id` | TEXT | random ticket id |
| `launch_issued_at`, `launch_expires_at` | INTEGER | expires = issued + 2 minutes |
| `launch_claimed_at` | INTEGER NULL | set atomically on claim |
| `verification` | TEXT (JSON) NULL | measured facts + per-check result |
| `github_runner_id` | INTEGER NULL | from the JIT response |
| `job_run_id`, `job_id`, `job_url`, `job_conclusion` | NULL-able | best-effort correlation |
| `stop_requested_at`, `stop_requested_by` | NULL-able | |
| `container_removed` | INTEGER (bool) NULL | reported by worker |
| `registration_retired` | INTEGER (bool) NULL | set by server |
| `created_at`, `created_by`, `updated_at`, `ended_at` | | |

Rules: at most one row in a non-terminal state (partial unique index) — FR-029. The JIT config is never stored.

### `runner_events` (new)

Append-only timeline: `id`, `runner_id` FK, `at`, `type`, `detail` (JSON, redacted). Types: `requested`, `verification_passed`, `verification_refused`, `claimed`, `container_started`, `online`, `busy`, `job_matched`, `container_exited`, `cleanup_container`, `cleanup_registration`, `stop_requested`, `failed`, `contact_lost`, `contact_restored`.

### `security_events` (new)

Refusals that are not tied to a successful flow (FR-015): `id`, `at`, `kind` (`claim_unpaired`, `claim_replayed`, `claim_expired`, `claim_wrong_host`, `pair_invalid`, `pair_expired`, `pair_reused`, `worker_bad_token`), `host_id` NULL, `runner_id` NULL, `detail`.

### `sessions` (existing, unchanged)

## Runner state machine

```text
requested ──worker picked up──▶ verifying ──claim ok──▶ starting ──GitHub online──▶ waiting ──GitHub busy──▶ busy ──container exited──▶ finished
    │                              │                       │                          │                        │
    └──────────── any non-terminal state ──▶ failed (state_reason) ◀──────────────────┴────────────────────────┘
```

| Transition | Trigger | Guard / effect |
| --- | --- | --- |
| → `requested` | operator `POST /api/runners` | host in contact, repo selected and accessible, no non-terminal runner; issues launch ticket |
| `requested` → `verifying` | worker poll delivers the start command | |
| `verifying` → `starting` | worker `claim` with passing facts | ticket unclaimed and unexpired, caller is the runner's host; server mints JIT |
| `verifying` → `failed` | claim with failing facts | reason = first failed check; **no GitHub call** |
| `requested`/`verifying` → `failed` | ticket expires unclaimed | `launch_expired` |
| `starting` → `waiting` | reconciler sees GitHub status `online` | |
| `waiting` → `busy` | reconciler sees `busy: true` | start job correlation |
| `waiting` → `finished` | container exits after operator stop, no job taken | reason `stopped_before_job` |
| `busy` → `finished` | worker reports container exit | then cleanup |
| any → `failed` | start error, container lost, host lost, stop of a busy runner, GitHub error | cleanup still attempted |

Terminal states: `finished`, `failed`. After either, cleanup sets `container_removed` and `registration_retired`; if either is false the dashboard offers **Retry cleanup** (FR-028). A runner that reached `busy` and whose container exited is `finished` regardless of the job's own conclusion, which is recorded separately in `job_conclusion`; if the container was killed (non-zero exit) before the job had a conclusion, it is `failed` with `container_lost`.

## Derived view: dashboard snapshot

`{ operator, github: { connected, accessOk, missing[] }, repo, settings, host: { …, inContact }, activeRunner, recentRunners[≤20] }` — pushed whole over SSE on every change. Contains no secrets.

## Redacted evidence export (FR-037, SC-011)

`GET /api/runners/:id/evidence` returns the runner row, its verification facts and its events with these removed or masked: tokens of any kind, `hardware_id_hash` (first 8 characters kept), installation id, operator identity (replaced by `operator`), and the repository name (replaced by `<owner>/<repo>` unless `?includeRepo=1`).
