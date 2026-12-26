# Data Model: Control Mac Runner Capacity from the Dashboard

Builds on [002's data model](../002-first-arm64-job/data-model.md). Same database (SQLite, `bun:sqlite`, one file under `DATA_DIR`), same conventions: integer millisecond timestamps (UTC), versioned migrations through `PRAGMA user_version`. Everything here is **migration 3**; tables not mentioned are unchanged.

## Migration 3

Additive except for one index. Runs in one transaction like the others (`src/db/schema.ts:140-148`).

1. `DROP INDEX runners_one_active` — the single-runner rule (supersedes 002 data-model "at most one row in a non-terminal state").
2. `CREATE INDEX runners_by_host_active ON runners (host_id) WHERE state NOT IN ('finished','failed')` — non-unique.
3. `ALTER TABLE runners ADD COLUMN …` for the columns below.
4. `ALTER TABLE hosts ADD COLUMN …` for the columns below.
5. `CREATE TABLE capacity`, `CREATE TABLE capacity_events`.
6. `INSERT INTO capacity (host_id, …)` for the host with `revoked_at IS NULL`, if there is one: **not enabled**, target 1.

Upgrade behaviour (FR-040): the GitHub connection, pairing, settings and all runner rows are untouched. A runner that is non-terminal at upgrade keeps its state and finishes normally; because the pool is not enabled it is not replaced, and the pool reads as `draining` until it has gone, then `stopped`. Nothing starts until the operator clicks **Start**.

## Tables

### `capacity` (new)

Desired state of the runner pool of one host. One row per host; in this release at most one host is paired, so at most one row matters.

| Column | Type | Notes |
| --- | --- | --- |
| `host_id` | TEXT PK, FK → `hosts.id` | Created with the host at pairing; by migration 3 for an existing host |
| `enabled` | INTEGER (bool) NOT NULL DEFAULT 0 | 1 = started; 0 = not started / draining / drained |
| `target` | INTEGER NOT NULL DEFAULT 1, `CHECK (target BETWEEN 1 AND 8)` | Runners to keep ready while enabled; also what **Resume** restores (FR-007, FR-026) |
| `ever_enabled` | INTEGER (bool) NOT NULL DEFAULT 0 | Distinguishes "not started" from "drained" for display and for the `started` vs `resumed` event |
| `drain_requested_at` | INTEGER NULL | Set when `enabled` goes 1 → 0; cleared on enable |
| `drained_confirmed_at` | INTEGER NULL | Set only when all four conditions of research R6 hold; cleared on enable and whenever a condition stops holding |
| `launch_failures` | INTEGER NOT NULL DEFAULT 0 | Consecutive runners that failed before reaching `waiting` (FR-020) |
| `next_launch_at` | INTEGER NULL | Earliest time of the next launch attempt; NULL = no back-off |
| `last_failure_reason` | TEXT NULL | `state_reason` of the latest launch failure, for the dashboard |
| `updated_at`, `updated_by` | INTEGER, TEXT | `updated_by` is the operator identity, or `mac-limit` when FR-015 lowered the target |

Rules:

- `target` can never be stored above the host's `max_runners` (treated as 1 when NULL): a `PUT` above it is refused (FR-008); a later report below it lowers `target` in the same transaction that stores the report (FR-015).
- Effective capacity = `enabled ? min(target, max_runners ?? 1) : 0`.
- Writing the values a row already has changes nothing and writes no event (FR-010).
- The row is deleted with nothing: unpairing revokes the host and leaves the row; a newly paired host gets its own row.

### `capacity_events` (new, append-only)

FR-038. `id` INTEGER PK AUTOINCREMENT, `host_id` TEXT FK, `at` INTEGER, `type` TEXT, `by` TEXT NULL, `detail` TEXT (JSON, passed through the same redaction guard as runner events, `src/db/events.ts:56-68`).

| `type` | Written when | `detail` |
| --- | --- | --- |
| `started` | `enabled` 0 → 1 and `ever_enabled` was 0 | `{ target }` |
| `resumed` | `enabled` 0 → 1 otherwise | `{ target }` |
| `drain_requested` | `enabled` 1 → 0 | `{ target, occupied }` |
| `drained` | `drained_confirmed_at` is set | `{ }` |
| `target_changed` | operator changes `target` | `{ from, to }` |
| `limit_reported` | reported `max_runners` differs from the stored value | `{ from, to }` |
| `limit_lowered_target` | FR-015 lowers `target` | `{ from, to, limit }` |
| `launch_backoff` | a launch failure sets or extends the back-off | `{ failures, nextAt, reason }` |
| `launch_recovered` | back-off cleared by a runner reaching `waiting` | `{ }` |
| `access_lost` | GitHub has said the repository may no longer be served (FR-042); once per loss, and again if the reason changes | `{ reason: "repo_not_private" \| "repo_unavailable" \| "runner_access_missing", withdrawing, busy }` |
| `access_restored` | a check passes after `access_lost` | `{ }` |

### `hosts` (extended)

What the Mac reports about itself between starts. All new columns are NULL until first reported.

| Column | Type | Notes |
| --- | --- | --- |
| `max_runners` | INTEGER NULL | Local maximum as reported in the latest poll (1–8). NULL (older worker) is treated as 1 (FR-013) |
| `max_runners_reported_at` | INTEGER NULL | |
| `isolation` | TEXT (JSON) NULL | **Migration 5.** `{ result: "isolated" \| "not_isolated" \| "unknown", observed }`: whether two runners on this Mac could reach each other over the network, as the worker's probe last measured it (FR-036). NULL until a worker reports one; a worker that does not measure it leaves it NULL. Replaced only by a later measurement. Information for the operator: no capacity rule reads it |
| `isolation_at` | INTEGER NULL | **Migration 5.** When that measurement arrived |
| `engine` | TEXT (JSON) NULL | The measured `engine` facts from the latest poll that carried them, plus measurement errors. Observations only; the verdict is computed by the server on read (research R9) |
| `engine_reported_at` | INTEGER NULL | |
| `inventory` | TEXT (JSON) NULL | `{ ok: boolean, runners: [{ runnerId, container }] }` from the latest poll — which runner containers the Mac measured |
| `inventory_reported_at` | INTEGER NULL | Server arrival time; compared with drain and runner-end times in research R6 |

"In contact" is unchanged: `last_seen_at` within 60 seconds.

### `runners` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `start_cause` | TEXT NOT NULL DEFAULT `operator` | `operator` (rows created by 002's Start one runner), `fill` (first runner for a slot after start, resume or a capacity increase), `replacement` (slot freed by a runner that ended while enabled) |
| `state_changed_at` | INTEGER NULL | Time of the last change of `state`; set by every transition. Backfilled from `updated_at`. `updated_at` keeps changing on non-state updates such as job correlation, so it cannot serve as "last transition" (FR-030) |
| `retire_requested_at` | INTEGER NULL | The pool has asked this runner to go (research R5). Cleared if a job took precedence |
| `retire_reason` | TEXT NULL | `capacity_reduced`, `drain`, `local_limit`, `repository_untrusted`, `repository_renamed` (FR-042) |
| `cleanup_requested_at` | INTEGER NULL | Replaces the in-memory cleanup set: the worker should re-run container cleanup and report (research R7) |
| `process_exit_code` | INTEGER NULL | Exit code of the runner container as reported by the worker. The runner's own outcome, kept apart from `job_conclusion` (FR-031) |

Unchanged and still relied on: `state` and its `CHECK` list, `state_reason`, `contact_lost`, the launch ticket columns, `verification`, `github_runner_id`, the `job_*` columns, `stop_requested_*`, `container_removed`, `registration_retired`. `created_by` is the literal `capacity` for runners the pool creates.

Rules:

- Any number of non-terminal rows may exist per host; the bound is the control step's (`min(target, max_runners)`), not an index.
- A runner **occupies a slot** while it is non-terminal, and after it ends until `container_removed = 1` (FR-017).
- The JIT config is still never stored.

### `runner_events` (new types)

Added to 002's list: `retire_requested` `{ reason }`, `retire_yielded_to_job` `{ source: "github" | "mac" }`, `retired` `{ reason }`, `declined` `{ reason }`, `cleanup_requested`.

### `security_events`

Table unchanged. New kind `repository_untrusted` `{ error: <reason code> }`, written together with `access_lost`.

### `settings`, `pairing_codes`, `github_app`, `sessions`

Unchanged.

## Runner state machine (additions only)

The stored states and 002's transitions are unchanged. New triggers:

| Transition | Trigger | Guard / effect |
| --- | --- | --- |
| → `requested` | control step, when effective capacity > occupied slots | Host in contact, engine evaluation passes, repository access OK, back-off allows. `start_cause` set. Issues the launch ticket exactly as 002 does. **No GitHub registration call.** |
| `requested` / `verifying` → `finished` | retirement of a runner that has no registration yet | No GitHub call; reason `retired_before_start`; `container_removed = registration_retired = 1` |
| `requested` / `verifying` → `failed` | worker reports `declined` | Reason `local_limit: …`; no GitHub call; counts as a launch failure |
| `starting` / `waiting` → `busy` | GitHub refuses to delete the registration because a job is running, or the worker reports `retire_declined` | `retire_requested_at` cleared; event `retire_yielded_to_job`. The job is honoured (FR-022) |
| `starting` / `waiting` → `finished` | container exits after `retire_requested_at`, no job taken | Reason `retired_before_job` (was `waiting`) or `retired_before_start` (was `starting`); not a launch failure |
| `busy` → `finished` / `failed` | as in 002 | Unchanged. Whether it is replaced is the control step's decision, not the runner's |

Retirement sequence for a registered runner (research R5): set `retire_requested_at` → GitHub delete → on success `registration_retired = 1` and the worker is sent `retire` → worker checks for a running job, removes the container, reports exit and cleanup → `finished`.

Operator **Stop** (002 FR-030) keeps 002's semantics and reasons (`stopped_before_start`, `stopped_before_job`, `stopped_while_busy`).

## Derived values

All computed by pure functions in `shared/`, from rows; nothing here is stored.

### Slots

`occupied` = runners of the host with `state NOT IN ('finished','failed')` + ended runners of the host with `container_removed IS NOT 1`.
`actual` = `{ starting: requested+verifying+starting, idle: waiting, busy: busy }`.

### Pool status (FR-029) — first match wins

| Status | Condition | Shown as |
| --- | --- | --- |
| `offline` | host paired and not in contact | "Offline — last contact <time>. Last known: <actual>. Not confirmed." |
| `draining` | not `enabled`, and `drained_confirmed_at` is NULL, and (`drain_requested_at` is set or any slot is occupied) | "Draining — waiting for <what is still unconfirmed>" |
| `drained` | not `enabled`, `drained_confirmed_at` set | "Drained — nothing is running. Resume restores <target>." |
| `stopped` | not `enabled`, never enabled, no slot occupied | "Not started" |
| `needs_action` | `enabled` and GitHub has said the repository may not be served | "Needs action — <what happened, what to do, what is still running or being withdrawn>" |
| `failing` | `enabled` and `next_launch_at` is in the future | "Runners are failing to start — <reason>. Next attempt <time>." |
| `busy` | `enabled` and at least one runner `busy` | "Busy — <n> of <target> running a job" |
| `starting` | `enabled` and `actual.idle + actual.busy` < effective capacity | "Starting — <n> of <target> ready" (with the hold reason, if filling is held) |
| `idle` | `enabled` otherwise | "Idle — <target> ready" |

The `draining` sentence names what is outstanding: a job still running (with its runner), a container the Mac has not confirmed removed, GitHub not yet confirming, or the Mac not having reported since.

### Runner display state (FR-030) — first match wins

| Display | Condition |
| --- | --- |
| `failed` | ended in `failed`, or ended with `container_removed = 0` or `registration_retired = 0` (cleanup left, as in 002) |
| `finished` | ended in `finished` |
| `offline` | non-terminal and `contact_lost` — shown with the last known state |
| `draining` | non-terminal and (`retire_requested_at` set, or the pool is not enabled) |
| `starting` | `requested`, `verifying`, `starting` |
| `idle` | `waiting` |
| `busy` | `busy` |

An ended runner with `container_removed IS NULL` keeps 002's note "the Mac has not confirmed that the container is gone" and is never labelled removed (FR-025).

### Runner outcome versus job result (FR-031)

- **Runner outcome**: derived from `state`, `state_reason`, `retire_reason`, `stop_requested_at`, `process_exit_code` — one of *finished after a job*, *retired*, *stopped by operator*, *failed* (with reason and what to do).
- **Job result**: `{ known: true, runId, jobId, url, conclusion }` when `job_run_id` is set (conclusion may still be pending → "in progress"), otherwise `{ known: false }` → "unknown". Never derived from the runner outcome or exit code.

## Dashboard snapshot (replaces 002's shape)

```text
{ operator,
  github: { appCreated, connected, owner, accessOk, missing[] },
  repo, settings,
  host: { …002 fields…, inContact,
          maxRunners, maxRunnersKnown,
          architecture: { value, source: "runner_verification" | "pairing", verifiedAt, runnerId? },
          engine: { available: boolean | null, observed, reason, reportedAt } },
  capacity: { status, sentence, enabled, target, effective, localMax,
              occupied, actual: { starting, idle, busy },
              waitingFor: string[],            // while draining
              hold: { reason, nextAttemptAt? } | null,
              drainRequestedAt, drainedConfirmedAt,
              recentChanges: CapacityEvent[≤10] } | null,   // null when no Mac is paired
  runners: RunnerView[],          // every runner occupying a slot
  recentRunners: RunnerView[≤20] }
```

`RunnerView` gains: `display`, `stateChangedAt`, `startCause`, `retireRequestedAt`, `retireReason`, `processExitCode`, `outcome`, `whatToDo`, and `job` in the shape above. `activeRunner` is removed. The snapshot still contains no secrets.

## Redacted pool evidence (FR-039)

`GET /api/capacity/evidence?since=<ms>` returns, with the same redaction as 002's per-runner export: the capacity events since `since`; for each runner created since then its name, start cause, state, reasons, per-state timestamps from its events, process exit code and job result; the host's reported local maximum; and `peakConcurrent`, computed from the runners' container-started and container-exited events.
