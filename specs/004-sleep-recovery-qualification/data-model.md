# Data Model: Recover after Mac Sleep and Qualify the Installation

Builds on [002's data model](../002-first-arm64-job/data-model.md) and [003's](../003-mac-capacity-control/data-model.md). Same database and conventions: SQLite (`bun:sqlite`), one file under `DATA_DIR`, integer millisecond timestamps (UTC), versioned migrations through `PRAGMA user_version`. Everything here is **migration 4** (3 → 4); it assumes migration 3 exists, which is 003's. Tables not mentioned are unchanged.

## Migration 4

Purely additive: new columns and two new tables, in one transaction like the others (`src/db/schema.ts:140-148`).

1. `ALTER TABLE hosts ADD COLUMN …` for the columns below.
2. `ALTER TABLE runners ADD COLUMN …` for the columns below.
3. `ALTER TABLE capacity ADD COLUMN …` for the hold columns below (table from 003).
4. `CREATE TABLE host_events`, `CREATE TABLE reconciliations`.
5. `UPDATE hosts SET reconcile_state = 'required' WHERE revoked_at IS NULL`.

Upgrade behaviour: the GitHub connection, pairing, settings, desired capacity and all runner rows are untouched. Because the paired host is left `required`, **nothing starts after the upgrade until an updated worker has reconciled**; runners that were active keep running and are recognised at that reconciliation. A worker older than 0.4.0 gets no launches (research R4).

In addition, independent of the migration, **every server start** runs step 5 again (research R4): a restarted server knows nothing until the Mac reports.

## Tables

### `hosts` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `reconcile_state` | TEXT NOT NULL DEFAULT `required` | `required` (the Mac must reconcile before anything is launched) · `in_progress` (decisions sent, result awaited) · `waiting_for_github` (decisions incomplete because GitHub could not be listed) · `waiting_for_engine` (the Mac could not list its containers) · `complete` |
| `reconcile_session` | TEXT NULL | The worker `sessionId` the last completed reconciliation belongs to. A poll with any other session is answered `resync` |
| `reconciled_at` | INTEGER NULL | When the last reconciliation completed |
| `contact_lost_at` | INTEGER NULL | Set when the reconciler first sees the host out of contact (value = its `last_seen_at`); cleared when a reconciliation completes. The start of the current contact episode and the base of the 10-minute withdrawal (research R5). Survives a server restart |
| `last_check` | TEXT (JSON) NULL | The latest preflight: `{ imageRef, facts, at }`. Observations only; the verdict is computed on read with 002's `evaluate` |
| `last_check_at` | INTEGER NULL | |
| `check_requested_at` | INTEGER NULL | Set when a preflight is wanted (after a reconciliation, an image change, **Retry now**); cleared when one arrives. Derives the `check` command |
| `host_facts` | TEXT (JSON) NULL | Host facts from the latest reconciliation (`Facts["host"]`), with `host_facts_at` |
| `revoke_reason` | TEXT NULL | `unpaired` (003's graceful path) or `revoked` (this feature); NULL while paired |

Unchanged: `revoked_at`, `token_hash`, `last_seen_at`, `hardware_id_hash` and 003's `max_runners`, `engine`, `inventory` with their report times. "In contact" is still `last_seen_at` within 60 seconds.

Rules:

- **Launch gate** (added to 003's fill rule): `reconcile_state = 'complete'` **and** `reconcile_session` equals the session of the latest poll **and** `last_check` passes for the configured `runner_image` with `last_check_at >= reconciled_at` **and** the worker version is at least 0.4.0. Otherwise nothing is launched and no claim is accepted; the reason is one of `reconciling`, `waiting_for_github`, `waiting_for_engine`, `check_pending`, `worker_update_required`. This includes `check_pending`: facts carried by a claim may have been measured before the Mac came back.
- A host row with the same `hardware_id_hash` as the calling host and `revoked_at` set is "an earlier pairing of the same machine" for the ownership rule ([contracts/ownership.md](./contracts/ownership.md)).

### `runners` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `job_interrupted_at` | INTEGER NULL | Set once, when a runner that had taken a job ends without that job having concluded normally (FR-024) |
| `interruption_cause` | TEXT NULL | `mac_sleep` · `engine_restart` · `engine_stopped` · `worker_restart` · `container_lost` · `contact_lost` · `operator_stop` · `revoked`. The first three and `worker_restart` are as reported by the Mac |
| `job_may_be_interrupted` | INTEGER (bool) NOT NULL DEFAULT 0 | The runner was lost and no job could be matched (FR-026) |
| `adopted_at` | INTEGER NULL | The worker re-attached to this runner's container after a restart (research R7) |
| `last_confirmed_at` | INTEGER NULL | Arrival time of the latest inventory or reconciliation that listed this runner's container. What "last known … and when" is read from (FR-008) |

Unchanged and relied on: `state`, `state_reason`, `contact_lost`, the launch ticket columns, `github_runner_id`, the `job_*` columns, `container_removed`, `registration_retired`, and 003's `retire_*`, `cleanup_requested_at`, `process_exit_code`, `state_changed_at`.

New `state_reason` codes (all end in `failed`): `launch_abandoned` (in flight when contact was lost; never claimed), `launch_interrupted` (claimed; no container at reconciliation), `withdrawn_while_offline`, `container_lost_while_offline` (was idle; container gone at reconciliation), `host_revoked`. A runner ended with `job_interrupted_at` set keeps whichever of these (or 002's `container_lost`, `stopped_while_busy`) applies; "interrupted" is a fact about its job, not another runner state.

Rules:

- A runner ended as `withdrawn_while_offline`, `host_revoked` or `launch_interrupted` has `container_removed` left `NULL`; under 003 it keeps its slot until the Mac confirms (or, for a revoked host, has no slot to keep because the pool is disabled).
- `job_interrupted_at` is never set for a runner whose container exited with code 0 after its job: that job has its own conclusion, whatever it is.

### `capacity` (003 table, extended)

| Column | Type | Notes |
| --- | --- | --- |
| `hold_kind` | TEXT NULL | `image` · `architecture` · `permission` · `too_many_failures`. NULL = no hold |
| `hold_code` | TEXT NULL | The failure code that caused it (a 002 refusal code, an access-check code, or `too_many_failures`) |
| `hold_detail` | TEXT NULL | The observed value, as recorded with the failing runner or check |
| `hold_since` | INTEGER NULL | |
| `hold_image_id` | TEXT NULL | For `image` holds: the image id that failed, so a different id can clear it |
| `last_failure_code` | TEXT NULL | Code of the latest launch failure; with 003's `launch_failures` gives "same code three times" |
| `same_code_failures` | INTEGER NOT NULL DEFAULT 0 | Consecutive launch failures carrying `last_failure_code` |
| `retry_of` | TEXT NULL | The kind of the hold just cleared: exactly one launch may be attempted; a hold-class failure of that launch restores the hold at once |

Rules (research R9):

- Set on: 3 consecutive launch failures with the same `image` or `architecture` code; a failing reconnect or preflight check (immediately); a `registration_refused` answer (immediately, `permission`). Missing access found by the access monitor is **not stored as a hold**: it is shown as a `permission` hold derived from 003's access state, with 003's FR-042 behaviour (idle runners withdrawn, automatic recovery); 10 consecutive launch failures of any kind (`too_many_failures`). Launches ended by an interruption (`launch_abandoned`, `launch_interrupted`, `withdrawn_while_offline`, `container_lost_while_offline`, `host_revoked`) are not failures and count towards neither the back-off nor a hold.
- A preflight that could not read the image (`check_incomplete`) counts as a launch failure does, so waits grow and it ends in `too_many_failures`; an engine that is away is not counted.
- Cleared by: `POST /api/capacity/retry`; a change of `settings.runner_image` or of the repository; access becoming OK; a passing preflight for an image id other than `hold_image_id`; a passing host/engine evaluation (for `architecture`). Clearing sets `retry_of`, zeroes 003's `launch_failures` and `next_launch_at`, and requests a preflight.
- While `hold_kind` is set the control step launches nothing. Retirement, drain and everything about existing runners are unaffected.
- Writes a `capacity_events` row (003 table): new types `hold_set { kind, code, detail }` and `hold_cleared { by: "operator" | "setting_changed" | "condition_changed" }`.

### `host_events` (new, append-only)

The account of what happened to the Mac (FR-011). `id` INTEGER PK AUTOINCREMENT, `host_id` TEXT FK, `at` INTEGER, `type` TEXT, `detail` TEXT (JSON, through the redaction guard, `src/db/events.ts:56-68`).

| `type` | Written when | `detail` |
| --- | --- | --- |
| `contact_lost` | the reconciler first sees the host out of contact | `{ lastSeenAt }` |
| `contact_restored` | a reconciliation begins after a `contact_lost` | `{ offlineMs, cause, causeSource: "mac" \| "server" }` — `cause` is `wake`, `network`, `worker_restart`, `engine_restart`, `server_restart` or `unknown` |
| `server_started` | the server starts with a paired host | `{ version }` |
| `reconciled` | a reconciliation completes | `{ reconciliationId, kept, ended, interrupted, removed, withdrawn, cancelled, left }` (counts) |
| `engine_unavailable` / `engine_restored` | the server's evaluation of the reported engine facts changes (003 R9) | `{ reason, observed }` |
| `check_passed` / `check_failed` | a preflight or a reconnect evaluation is stored | `{ imageRef, imageId, code?, observed? }` |
| `image_changed` | a preflight's image id differs from the previous one for the same reference | `{ imageRef, from, to }` |
| `offline_withdrawal` | idle registrations are withdrawn after 10 minutes offline | `{ runnerIds }` |
| `worker_version_changed` | the reported worker version changes | `{ from, to }` |
| `revoked` | the operator revokes the host | `{ by, hadBusy, withdrawn, outstanding }` |

The dashboard builds its **contact episodes** from these: a `contact_lost`, the following `contact_restored`, and the `reconciled` after it are one episode; the latest twenty are shown.

### `reconciliations` (new)

One row per reconcile exchange (FR-021). `id` TEXT PK (`rec_` + random), `host_id` TEXT FK, `session_id` TEXT, `cause` TEXT, `started_at` INTEGER, `completed_at` INTEGER NULL, `state` TEXT (`in_progress` · `waiting_for_github` · `complete` · `superseded`), `github_listed` INTEGER (bool), `inventory_ok` INTEGER (bool), `decisions` TEXT (JSON array of `{ runnerId, item: "container" | "network" | "registration" | "launch", action: "keep" | "remove" | "withdraw" | "cancel" | "end" | "leave", reason, done: boolean | null }`), `unrecognised` TEXT (JSON: `{ containers: [{ runnerId, containerId }], registrations: [{ name }] }`).

Rules:

- At most one row per host in `in_progress` or `waiting_for_github`; a new exchange marks the previous one `superseded`.
- A decision with action `leave` is always accompanied by an entry in `unrecognised`; nothing in `unrecognised` is ever acted on.
- Contains no secret: runner ids, container ids, names, reasons.

### `security_events` (new kinds)

Added to 002's list (`src/db/events.ts:21-29`): `worker_revoked_token` (a request with the token of a revoked host — distinguishable because the hash of a revoked host's token is kept in a new nullable column `hosts.revoked_token_hash`, moved there from `token_hash` on revoke, and used for this classification only), `reconcile_replayed` (a `result` for a superseded or completed reconciliation), `claim_after_revoke` (the post-mint check found the caller no longer paired).

### `runner_events` (new types)

`adopted`, `job_interrupted` `{ cause }`, `withdrawn_offline`, `launch_cancelled` `{ reason }`.

### `settings`, `pairing_codes`, `github_app`, `sessions`, `capacity_events`

Unchanged in structure (`capacity_events` gains the two types above).

## Worker-side files (on the Mac)

All under `~/.config/running-man/` unless stated, written with the private-file writer (`worker/state.ts:32-37`).

| File | Content | Notes |
| --- | --- | --- |
| `worker.json` | `{ url, hostId, caCertPath?, tokenStore: "keychain" \| "file", token? }` | `token` is present only when `tokenStore` is `file` (explicit opt-in) or before migration |
| Keychain item | service `io.get2know.running-man.worker`, account = host id, secret = host token | login keychain; removed by `unpair` |
| `journal.json` | `{ entries: [{ runnerId, event, at }] }` — outcomes not yet acknowledged | ≤ 200 entries; no secrets (research R2) |
| `limits.json` | 003 | unchanged |
| `service.json` | `{ stoppedBecause: <sentence>, at }` | why a service-started worker exited on purpose |
| `~/Library/LaunchAgents/io.get2know.running-man.worker.plist` | the LaunchAgent | created by `service install`, removed by `service uninstall` |
| `~/Library/Logs/running-man/worker.log`, `.log.1` | the worker's own lines | rotated at 5 MB at start; no secrets |

## State machines

### Host reconciliation

```text
required ──reconcile request──▶ in_progress ──result: all done──▶ complete
   ▲              │                   │
   │              └─GitHub unreachable─▶ waiting_for_github ──listing obtained──▶ in_progress
   │
   └── server start · poll with unknown session · poll after loss of contact · revoke/re-pair
```

### Runner (additions only; stored states unchanged)

| Transition | Trigger | Effect |
| --- | --- | --- |
| `requested` / `verifying` → `failed` | reconciliation; the worker did not list the launch as in progress | `launch_abandoned`; no GitHub call |
| `starting` → `failed` | reconciliation; claimed, no container | registration withdrawn; `launch_interrupted` |
| `waiting` / `starting` → `failed` | host out of contact for 10 minutes | registration withdrawn first; `withdrawn_while_offline`; `container_removed` NULL. If GitHub says busy → `busy` instead |
| `waiting` → `failed` | reconciliation; container gone, no job matched | `container_lost_while_offline`; `job_may_be_interrupted` if a job cannot be ruled out |
| `busy` → `failed` | reconciliation; container gone — or, while offline, GitHub reports the registration gone or the job concluded other than success | `job_interrupted_at` + cause; registration withdrawn |
| `busy` → `finished` | while offline, the job concluded `success` and the registration is gone | as a normal finish; container unconfirmed until the Mac reports |
| any non-terminal → `failed` | revocation | `host_revoked`; busy → `job_interrupted` with cause `revoked` |
| *(no transition)* | reconciliation; container and registration both present | kept; `last_confirmed_at` set; `adopted` if the worker restarted |

002's transitions for an in-contact host are unchanged, including `runner_lost` after 2 minutes.

## Derived values

Pure functions in `shared/`, from rows.

### Pool status (003's table, two additions — first match wins)

| Status | Condition | Shown as |
| --- | --- | --- |
| `offline` | as 003 | as 003, plus "Idle runners will be withdrawn from GitHub at <time>" or "were withdrawn at <time>" |
| `reconciling` | in contact and the launch gate is closed for `reconciling`, `waiting_for_github`, `waiting_for_engine` or `check_pending` (`worker_update_required` is shown as `needs_action` while enabled) | "Back in contact — checking what is running before starting anything" (with the specific reason) |
| `draining`, `drained`, `stopped` | as 003 | |
| `needs_action` | `enabled` and `hold_kind` set | "Not starting runners — <failed check>: <observed>. <Recovery action>." with **Retry now** |
| `failing`, `busy`, `starting`, `idle` | as 003 | |

### Desired versus confirmed (FR-010)

```text
desired:   { enabled, target, changedAt, changedBy }                       (003)
confirmed: { containers: n, runners: [{ id, container }], engine, maxRunners, at }   (latest inventory)
agreement: "confirmed" | "pending" | "unconfirmed"
```

- `unconfirmed` — the host is out of contact, or `reconcile_state` is not `complete`.
- `pending` — in contact and reconciled, but the latest inventory predates the last desired-state change or the counts differ from the effective capacity.
- `confirmed` — otherwise.

### Counts (FR-051)

```text
counts: { records:  { active, at },                         // non-terminal runners of the host
          github:   { owned, unrecognised, at } | null,     // from the latest listing
          mac:      { containers, at, ok } | null,          // from the latest inventory
          agree: boolean | null }                           // null when either side is unknown or stale
```

### Runner display (003's table, additions)

- Any ended runner with `job_interrupted_at` shows the badge **job interrupted** beside its outcome, the cause in words, and the link (below).
- A non-terminal runner of an offline host shows its last known state with `last_confirmed_at`.

### Interrupted job view

`{ interrupted: true, cause, at, run: { known: true, runId, jobId, url, conclusion } | { known: false, runsUrl } }` — `runsUrl` is the repository's workflow-runs page. The view never contains an action that calls GitHub.

## Dashboard snapshot (additions to 003's shape)

```text
{ …003…,
  versions: { server, worker, match, workerSupported },
  host: { …003…, reconcile: { state, reason, since }, lastCheck: { pass, imageRef, imageId, at, reasons[] } | null,
          isolation: { result, observed, at } | null,           // 003 FR-036 (migration 5): measured on the Mac; a warning, never a limit
          revoked: null },
  capacity: { …003…, hold: { kind, code, detail, since, action, link? } | null,     // replaces 003's hold when a hold needs a person
              desired, confirmed, agreement },
  counts,
  contactEpisodes: [≤20] { lostAt, restoredAt?, offlineMs?, cause, causeSource, reconciliation?: { kept, ended, interrupted, removed, withdrawn, cancelled, left } },
  unrecognised: { containers: [{ runnerId, containerId, command }], registrations: [{ name, settingsUrl }] },
  lastRevocation: { at, hostName, withdrawn, outstanding: [{ runnerName, githubStatus }], macSteps: string[] } | null }
```

`RunnerView` gains `lastConfirmedAt`, `adopted`, and `job.interrupted` in the shape above. The snapshot still contains no secrets.

## Redacted qualification evidence (FR-056)

`GET /api/evidence/qualification?since=<ms>` returns, through the scrubber of `src/core/evidence.ts:22-34`: 003's pool evidence for the period; `host_events` and `reconciliations` since `since`; interrupted jobs with redacted links (`<owner>/<repo>/actions/runs/<id>` unless `includeRepo=1`); holds set and cleared; `security_events` counted by kind; the current `counts`; and `versions`. Host identifiers are masked as in 002.
