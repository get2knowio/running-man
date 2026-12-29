# Data Model: Take Jobs Through Runner Scale Sets

**Increment A stores nothing** and has no migration. Everything below is increment B (release 0.9.0) unless marked C.

## Migration 10 — `PRAGMA user_version` 9 → 10

Append-only, in `src/db/schema.ts`. It adds tables and columns and rewrites no existing row: every target gets `mode = 'registration'`, every runner `scale_set_id = NULL`. Nothing is written to GitHub by the upgrade.

**Downgrade guard.** A 0.8.x server refuses a schema-10 database (`DatabaseNewerError`, since 0.7.0) and changes nothing in it. Going back means restoring the copy of `DATA_DIR` taken before the upgrade. Scale sets created after the upgrade then remain at GitHub with nobody listening: jobs naming them wait. The upgrade notes say this, and the dashboard's "Remove" for every scale set is the step to take *before* going back.

## Tables

### `targets` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `mode` | `TEXT NOT NULL DEFAULT 'registration'` — `registration`, `scale_set`, `to_scale_set`, `to_registration` | The way this place is served. The two `to_…` values are a move in progress (increment C). All targets of one account change together. |
| `mode_changed_at`, `mode_changed_by` | `INTEGER`, `TEXT` | |

### `github_installations` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `max_runners` | `INTEGER` null, 1–64 | The account's optional maximum of live runners over all hosts and kinds, both ways counted. |
| `paused_at`, `paused_by` | | Pause of the whole account. |

### `scale_sets` (new)

One row per place and kind.

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` (`ss_…`) | |
| `target_id` | `TEXT NOT NULL REFERENCES targets(id)` | The place: gives the App, installation, account and, for an organization, the runner group. |
| `repo_id` | `INTEGER` null | For a repository place: that repository. |
| `offering` | `TEXT NOT NULL` | The kind: an offering key such as `linux/arm64/docker-container`. |
| `name` | `TEXT NOT NULL` | Chosen by the operator; the `runs-on` value. |
| `github_id` | `INTEGER` | The scale set's id at GitHub; null until created. |
| `runner_group_id` | `INTEGER NOT NULL` | As written at creation (1 for a repository place). |
| `written` | `TEXT NOT NULL` | JSON of what was created: name, group id, labels. What "as Running Man left it" is compared with. |
| `session_id` | `TEXT` null | The remembered session, so that it can be closed after a crash. An identifier, not a credential. |
| `session_since` | `INTEGER` null | |
| `statistics`, `statistics_at` | `TEXT`, `INTEGER` | GitHub's last totals and when read. |
| `hold_code`, `hold_detail`, `hold_since` | | A failed guard ([contracts/scale-set-session.md](./contracts/scale-set-session.md) §3). |
| `last_error_code`, `failures`, `next_attempt_at` | | Backoff of the loop. |
| `created_at`, `created_by`, `remove_requested_at`, `removed_at` | | |

Unique: `(target_id, offering)` and `(target_id, name)` where `removed_at IS NULL`.

**Never stored**: the admin token, the queue URL and token, the registration token, any one-job configuration.

### `scale_set_jobs` (new)

One row per job request GitHub announced.

> **Revised 2026-12-29 (research.md R21).** A job may reach a scale set already assigned, without having been announced, and may then carry the request id 0. The key of this table, the `granting` state, the unique `runners.request_id` and `planGrants`' `waiting` input are restated in T017 after the spike's rerun; they are not to be built as written here.

| Column | Type | Meaning |
| --- | --- | --- |
| `scale_set_id` | `TEXT NOT NULL` | |
| `request_id` | `TEXT NOT NULL` | `runnerRequestId`, as decimal digits. Primary key with `scale_set_id`. |
| `state` | `TEXT NOT NULL` — `available`, `granting`, `acquired`, `running`, `completed`, `lost`, `gone`, `refused_repository` | |
| `repo_id`, `repo_full_name` | | Resolved from `ownerName/repositoryName` among the served repositories of the place only. |
| `run_id`, `job_id` | `TEXT` | As GitHub sent them. |
| `workflow_ref`, `display_name`, `event_name` | `TEXT` | |
| `queued_at`, `assigned_at`, `runner_assigned_at`, `finished_at` | `INTEGER` null | |
| `result` | `TEXT` null | |
| `requeues` | `INTEGER NOT NULL DEFAULT 0` | Times GitHub cancelled the assignment and announced the job again. |
| `runner_id` | `TEXT` null | The runner row started for this request. Unique where not null. |
| `ran_on_runner_id` | `TEXT` null | The runner row that actually ran it (GitHub chooses among idle runners of the set). |
| `github_runner_id`, `github_runner_name` | | From `started`. |
| `minutes`, `period` | `INTEGER`, `TEXT` | Rounded up per job, as the spend view counts today. |
| `first_seen_at`, `last_seen_at` | `INTEGER NOT NULL` | |

Indexes: by `(scale_set_id, state)`; by `(period, repo_id)`.

### `scale_set_events` (new)

`id`, `scale_set_id`, `at`, `type`, `by`, `detail` — created, session opened/lost/taken over, held and why, cleared, statistics mismatch, removed. No token in `detail`; the redaction guard covers the column.

### `runners` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `scale_set_id` | `TEXT` null | Set for a runner created by a grant. |
| `request_id` | `TEXT` null | The job request it was started for. Unique with `scale_set_id` where not null and the runner is not terminal. |

`job_repo_id` and `job_repo_full_name` (0.7.0) are filled from the `started` message.

### `job_observations` (unchanged)

Keeps serving registration targets. The spend view reads both tables.

## State machines

### Job request

```text
available ──grant──▶ granting ──acquired──▶ acquired ──started──▶ running ──completed──▶ completed
    │                   │ not returned         │ completed(canceled), announced again
    │                   ▼                      ▼
    │                 lost                  available (requeues + 1)
    ├─ not seen in totals after reconnect ─▶ gone
    └─ repository outside the place ───────▶ refused_repository
```

`assigned` from GitHub is recorded as `acquired` (both mean: ours, waiting for a runner).

### Scale set and session

In [contracts/scale-set-session.md](./contracts/scale-set-session.md) §1 and §2.

### Account mode (increment C)

```text
registration ──move──▶ to_scale_set ──no standing runner left, none busy the earlier way──▶ scale_set
scale_set ──move──▶ to_registration ──no scale-set runner live, sessions closed──▶ registration
```

During `to_scale_set`: no new standing runner; idle ones withdrawn; busy ones finish; scale sets may already be created and listen. During `to_registration`: reported capacity 0; nothing is taken; running jobs finish; then sessions close and standing runners are registered.

## Derived values

### `planGrants` — `shared/grants.ts` (pure)

```ts
interface GrantHost { hostId: string; order: number; free: number; busy: number }
interface GrantSet {
  id: string;
  accountId: number;
  order: number;                 // stable tie-break
  serving: boolean;              // listening, not held, account not paused, mode scale_set
  waiting: { requestId: string; queuedAt: number }[];   // oldest first; state available (or acquired without runner)
  live: number;                  // runner rows not terminal
}
interface GrantAccount { id: number; max: number | null; live: number; lastGrantedAt: number | null }
interface GrantInput { hosts: GrantHost[]; sets: GrantSet[]; accounts: GrantAccount[]; now: number }
interface Grant { setId: string; requestId: string; hostId: string }
interface GrantPlan {
  grants: Grant[];                              // in order
  capacity: Record<string, number>;             // per set: what to report on its next poll
  waitingBecause: Record<string, "no_free_slot" | "account_max" | "no_host" | "paused" | "held" | null>;
}
function planGrants(input: GrantInput): GrantPlan;
```

Rule (FR-023 to FR-027): rounds; in a round each account with a waiting job in a serving set and room under its maximum gets at most one grant; accounts are ordered by their oldest waiting job, then least recently granted, then `order`; within an account the oldest waiting job over its sets is taken; the host is the one with the most free slots, then fewest busy, then `order`. Stops when no slot is free or no account can take one.

`capacity[set] = serving ? min(live + Σ free, accountMax − (accountLive − live)) : 0`, never below 0.

### Slots of a host offering shared by both ways

`free` given to `planGrants` = the offering's allowance (`planCapacity`, unchanged) − busy runners − runners starting − standing runners counted toward registration targets' minimum. `allocate` (unchanged) receives the capacity less scale-set runners live or granted. A grant that finds no free slot may withdraw one standing idle runner above a registration target's minimum, through the existing withdrawal.

### An account's own runners can take a job now (FR-057)

At least one of its scale sets is `listening` and `capacity > live` for it.

## Dashboard snapshot (additions)

```ts
scaleSets: Array<{
  id: string; account: string; accountType: "User" | "Organization"; kind: string; name: string;
  runsOn: string;                       // the line to write
  places: number;                       // 1 for an organization; served repositories for a personal account
  state: "listening" | "no_host" | "paused" | "connecting" | "taking_over" | "unreachable" | "held" | "removing";
  sentence: string; action: string | null;
  waiting: number; oldestWaitingAt: number | null; waitingBecause: string | null;
  running: number; accountMax: number | null;
  statistics: { assigned: number; running: number; available: number; at: number } | null;
  sessionSince: number | null;
}>
```

Per account: `mode`, a move in progress, both `runs-on` lines. Per host offering: runners by way.

## Spend view (changes)

Per repository, account and total: jobs and minutes from `job_observations` (registration) plus `scale_set_jobs` (scale sets) for the period. A repository line is marked incomplete when a scale-set job of the period has `runner_assigned_at` and no `finished_at` older than GitHub's longest job time, or when the observer's own marks say so.

## Redacted evidence

The export adds scale sets as `scale-set-1 … n` with kind and state, job requests with ids replaced by their order, and no account, repository or name.
