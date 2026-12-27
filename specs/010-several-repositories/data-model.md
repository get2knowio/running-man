# Data Model: Several Repositories Across Several Accounts

**Date**: 2026-12-27 · **Spec**: [spec.md](./spec.md) · **Research**: [research.md](./research.md)

Base: the schema of 0.6.1 (`src/db/schema.ts`, `PRAGMA user_version` 8). Migrations are append-only: migration N takes a database from N-1 to N.

| Increment | Release (pencilled) | Migration (pencilled) |
| --- | --- | --- |
| A | 0.7.0 | 9 |
| B | next | next (per-repository switch state) |
| C | next | next (one column: a target's reserve; one setting) |
| D | next | next (host restriction, per-target labels) |

**Numbers are assigned by merge order** (research R6). If `main` has gained a migration or a release before an increment starts, the increment takes the next and its first task renumbers these documents.

## Migration 9 (increment A) — `PRAGMA user_version` 8 → 9

Contacts nothing, starts nothing, stops nothing. Touches no row of `hosts`, `host_offerings`, `capacity`, `pairing_codes`.

1. `CREATE TABLE github_apps` (below).
2. Move the App: `INSERT INTO github_apps (id, app_id, slug, private_key, created_public, created_owner, created_at, created_by, updated_at) SELECT 'app_1', app_id, slug, private_key, created_public, created_owner, created_at, 'upgrade', updated_at FROM github_app WHERE id = 1`. The sealed key is copied **as stored**; it is not opened.
3. `ALTER TABLE github_installations ADD COLUMN app_ref TEXT`; `UPDATE github_installations SET app_ref = 'app_1'`.
4. `CREATE TABLE targets`, `target_repositories`, `target_events` (below).
5. `ALTER TABLE settings ADD COLUMN instance_id TEXT`; set to 8 random lowercase hexadecimal characters (`lower(hex(randomblob(4)))`). `ALTER TABLE settings ADD COLUMN primary_installation_id INTEGER`, set from the old App row's installation: the installation through which the primary repository is reached.
6. One target for the connected repository, when there is one and an installation is in use:
   `INSERT INTO targets (id, kind, app_ref, installation_id, account_login, account_type, min_idle, position, created_at, created_by) SELECT 'tgt_1', 'repository', 'app_1', a.installation_id, COALESCE(a.installation_owner, ''), i.account_type, 1 /* min_idle */, 1 /* position */, <now>, 'upgrade' FROM github_app a JOIN settings s ON s.id = 1 LEFT JOIN github_installations i ON i.id = a.installation_id WHERE a.id = 1 AND a.installation_id IS NOT NULL AND s.repo_id IS NOT NULL`,
   and its one row in `target_repositories` with `repo_id`, `repo_full_name` from `settings` and the three observer cursors from `cloud_settings`.
7. `ALTER TABLE runners ADD COLUMN target_id TEXT`; `ALTER TABLE runners ADD COLUMN job_repo_id INTEGER`; `ALTER TABLE runners ADD COLUMN job_repo_full_name TEXT`. `UPDATE runners SET target_id = 'tgt_1' WHERE repo_id = (SELECT repo_id FROM settings WHERE id = 1)` when `tgt_1` exists. Runners of an earlier repository keep `target_id` NULL: they are history.
8. `CREATE INDEX runners_by_target_active ON runners (target_id) WHERE state NOT IN ('finished','failed')`.
9. Empty the old App row: `DELETE FROM github_app` (FR-059: the key exists once). The table stays, unused; `cloud_settings.observer_*` stay, unused.

`settings.repo_id` and `settings.repo_full_name` keep their values and from now on mean **the primary repository** (FR-044).

A database with an App and no repository gets `app_1` and no target. A database with no App gets nothing.

## Tables

### `github_apps` (new)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | Local: `app_` + random. `app_1` for the upgraded one. |
| `app_id` | TEXT NOT NULL | GitHub's id. Unique among rows not removed. |
| `slug` | TEXT NOT NULL | GitHub's name for addresses. |
| `private_key` | TEXT NOT NULL | Sealed by `createSecretBox(APP_SECRET)`, the format of 0.6.1. `''` once removed. **`github_apps.private_key`** is on the redaction guard's list. |
| `created_public` | INTEGER | What the manifest asked: 1 anyone may install, 0 only the owner; NULL not known here. |
| `created_owner` | TEXT | `''` a person's account; an organization's name; NULL not known. |
| `owner_login`, `owner_type` | TEXT | As `GET /app` last said; `owner_type` in (`User`,`Organization`) or NULL. |
| `created_at`, `updated_at` | INTEGER NOT NULL | |
| `created_by` | TEXT NOT NULL | Operator, or `upgrade`. |
| `removed_at`, `removed_by` | INTEGER, TEXT | Set together with emptying the key. |

`CREATE UNIQUE INDEX github_apps_app_id_live ON github_apps (app_id) WHERE removed_at IS NULL`.

Ceiling: 8 rows not removed (enforced in code; FR-004).

### `github_installations` (extended)

`app_ref TEXT` — the `github_apps.id` it belongs to. Every lookup of an installation's credentials goes through it. An installation whose App is removed is marked `gone_at`.

### `targets` (new)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `tgt_` + random. |
| `kind` | TEXT NOT NULL | `CHECK (kind IN ('organization','repository'))`. |
| `app_ref` | TEXT NOT NULL | → `github_apps.id`. |
| `installation_id` | INTEGER NOT NULL | → `github_installations.id`. |
| `account_id` | INTEGER | GitHub's numeric id of the account; identity across renames. NULL after an upgrade until read. |
| `account_login`, `account_type` | TEXT | Refreshed from GitHub. |
| `runner_group_id` | INTEGER | Organization kind: the group Running Man created. NULL while it is being set up, and always NULL for a repository target (GitHub's default group of a repository, id 1, as today). |
| `runner_group_name` | TEXT | `Running Man <instance_id>`. |
| `group_written` | TEXT | JSON array of repository ids last written as the group's members: what a reading is compared with (FR-018, FR-019). |
| `min_idle` | INTEGER NOT NULL DEFAULT 1 | `CHECK (min_idle BETWEEN 0 AND 8)`. Idle runners kept waiting per host offering wherever capacity allows. |
| `max_runners` | INTEGER | `CHECK (max_runners IS NULL OR max_runners BETWEEN 1 AND 8)`. The most runners per host offering; NULL: no limit of its own. |
| `position` | INTEGER NOT NULL | Creation order; only breaks ties in the allocation. |
| `fallback_reason` | TEXT | Set on a repository target of an organization that is served repository by repository: `group_refused` (the plan refused a runner group) or `permission_missing`. Shown on the dashboard. |
| `paused_at`, `paused_by` | | The operator's pause. |
| `hold_code`, `hold_detail`, `hold_since` | | A hold of this target: `group_changed_outside`, `group_missing`, `permission`, `group_refused`, `repository_unavailable`, `too_many_failures`. `hold_detail` passes the redaction guard and is cut at 2 KB. |
| `unreachable_since`, `unreachable_reason` | | Credentials not accepted: `suspended_or_removed`, `key_unusable`. |
| `answered_at` | INTEGER | When GitHub last answered for this target (FR-048's ten minutes count from here). |
| `launch_failures`, `next_launch_at`, `last_failure_code` | | Backoff of registration failures, per target (FR-033). |
| `created_at`, `created_by` | NOT NULL | |
| `remove_requested_at`, `removed_at` | | Removal is a drain first. |

`CREATE UNIQUE INDEX targets_one_org_per_account ON targets (account_login COLLATE NOCASE) WHERE kind = 'organization' AND removed_at IS NULL`.

Ceiling: 16 rows not removed.

### `target_repositories` (new)

One row per served repository; the only place "served" is recorded.

| Column | Type | Notes |
| --- | --- | --- |
| `target_id` | TEXT NOT NULL | → `targets.id`. |
| `repo_id` | INTEGER NOT NULL | GitHub's numeric id. |
| `repo_full_name` | TEXT NOT NULL | Refreshed from GitHub. |
| `added_at`, `added_by` | NOT NULL | |
| `removed_at`, `removed_by`, `removed_reason` | | `operator`, `turned_public`, `no_longer_listed`, `transferred`, `target_removed`. |
| `observer_complete_since`, `observer_behind_since`, `observer_swept_to` | INTEGER | The three cursors of 006, per repository. |
| PRIMARY KEY | | `(target_id, repo_id, added_at)` — a repository may be served, dropped and served again. |

`CREATE UNIQUE INDEX target_repositories_live ON target_repositories (repo_id) WHERE removed_at IS NULL` — a repository belongs to one target (FR-014).

A repository target has exactly one live row. Ceiling: 50 live rows.

### `target_events` (new)

`id` AUTOINCREMENT, `target_id`, `at`, `type`, `by`, `detail` JSON (guarded). Types: `created`, `group_created`, `repository_added`, `repository_removed`, `limits_changed`, `fallback`, `paused`, `resumed`, `hold_set`, `hold_cleared`, `group_restored`, `unreachable`, `reachable`, `moved`, `remove_requested`, `removed`. App changes (`app_added`, `app_removed`) go to `cloud_events` beside `installation_accepted`, where 006 put them.

### `runners` (extended)

- `target_id TEXT` — the target it was registered for. NULL only for history from before this feature.
- `job_repo_id INTEGER`, `job_repo_full_name TEXT` — the repository of the job it ran, once known (FR-042).
- `repo_id`, `repo_full_name` (existing, `NOT NULL`) — **the repository it was registered for**. For a runner of an organization target they hold `0` and `''`. This is a known wart, accepted so that the migration does not rebuild the largest table to lift a `NOT NULL`; every reader goes through `registeredFor(runner)` in `src/db/runners.ts`, which returns `{ kind: 'repository', id, fullName }` or `{ kind: 'organization', targetId }`, and a test greps that nothing else reads the two columns.

### `job_observations` (unchanged)

Already keyed by `repo_id`. `own_runner` is found by FR-041's rule (below).

### `settings` (extended)

`instance_id TEXT` — eight hexadecimal characters; names this instance's runner groups.

### Increment B (sketch; fixed when B is planned)

`repository_switch (repo_id PK, …)` holding per repository every `reading_*`, `good_*`, `state_*`, `changed_outside`, `pending`, `switch_back_*` column of today's `cloud_settings`; the primary repository's values are copied in. `cloud_settings` keeps what is global: the variable's name, budgets, thresholds, the action, the comparison destination, how GitHub's figures are read. `usage_readings` gains `account_login`. The heartbeat's setting is already keyed by repository in the change record.

### Former increment C

Merged into A: `targets.min_idle`, `targets.max_runners` and the allocation above. Recent moves are kept in memory only (`core.moves`); losing them on a restart costs at most one early move.

## State machines

### Target (derived, in this order)

| State | When | Serving? |
| --- | --- | --- |
| `removing` | `remove_requested_at` set | no |
| `setting_up` | organization kind with no `runner_group_id` yet | no |
| `unreachable` | `unreachable_since` set | no |
| `held` | `hold_code` set | no |
| `paused` | `paused_at` set | no |
| `no_repositories` | no live row in `target_repositories` | no |
| `serving` | otherwise | yes |

Only `serving` targets are allocated slots (FR-031). A target that is not serving launches nothing; its idle runners are withdrawn (or, when unreachable, stopped after ten minutes: FR-048); its busy runners finish.

### Organization target's group

```
(none) --create--> expected --read differs--> held: group_changed_outside --operator "Put back"--> expected
                      |                          
                      +--read: 404--> held: group_missing --operator "Put back" (creates anew)--> expected
```

"Expected" is: `visibility = selected`, `allows_public_repositories = false`, `restricted_to_workflows = false`, not `default`, not `inherited`, and member ids equal to `group_written` as a set.

## Derived values

### The allocation (FR-028 to FR-030, FR-077 to FR-083) — `allocate` in `shared/allocation.ts`

```ts
allocate(input: {
  capacity: number;            // what the host offering may hold (008's effective capacity)
  free: number;                // launches planCapacity allows now
  leaving: number;             // slots on their way out (withdrawn, or ended and not confirmed removed)
  targets: Array<{
    id: string; order: number; serving: boolean; frozen: boolean;   // frozen: unreachable, left alone
    min: number; max: number | null;
    busy: number;
    standing: Array<{ runnerId: string; pending: boolean; createdAt: number }>;  // idle or not yet online
    waiting: number; oldestWaitingAt: number | null;                // jobs this offering can serve
  }>;
  recentMoves: Array<{ from: string; to: string; at: number }>;
  now: number; maxMoves?: number; hysteresisMs?: number;
}): { add: string[]; withdraw: Array<{ runnerId: string; from: string; to: string | null; why: "not_serving" | "over_maximum" | "moved" }>; want: Map<string, number> }
```

The rule is in [research.md](./research.md) R3. `want` is what each serving target should hold as standing runners (shown on the dashboard). `capacity` is 0 when the offering is not enabled or not launchable.

### Launches and withdrawals for one host offering

- `planCapacity` (003) says how many may be launched now and which runners go because the capacity fell, the offering is drained, or no target may be served;
- `allocate` says for which target each launch is, and which idle runners give way to another target or because their target is not serving;
- a withdrawal is 003's: the registration is withdrawn at GitHub, a runner GitHub says is busy is kept for its job, and the slot is free only when the host has confirmed the container gone.

`occupied` is 003's: not ended, or its container not confirmed removed.

### Whose runner is this (FR-041)

Within one target's listing, a listed runner is ours when a runner record of that target has the same GitHub id **and** the same name; a record without an id yet matches by name once claimed (as `ownsRegistration` does today). A job is an own runner's when its `runner_id` and `runner_name` both match a record whose target serves the job's repository.

### A target can take a job now

True when it is `serving` and on some host an idle runner of it exists. Otherwise one reason, the nearest to true, in this order: the target's own state; no slot on any host; the nearest host's reason as 008 gives it.

### Own label sets of a repository (FR-036)

The label sets of every enabled host offering: any of them may be allocated to the repository's target.

### Per-installation requests (FR-038 to FR-040)

`RequestBudget` per installation (1,500 an hour; 006's reserves scaled by 2.5). `remaining`, `limit`, `resetAt`, `readAt` per installation, in memory, from GitHub's answers. Listing turn: per installation, the target listed least recently.

## Dashboard snapshot (changes to the 0.6.1 shape)

```ts
interface Snapshot {
  // unchanged: operator, cloud, heartbeat, settings, hosts, pool, runners, recentRunners, versions, lastRevocation
  github: {                       // kept for one release so that an older page still renders
    appCreated: boolean; connected: boolean; owner: string | null;
    accessOk: boolean | null; missing: string[];
    installations: { count: number; approvalPending: boolean };
  };
  repo: { id: number; fullName: string } | null;   // the primary repository
  apps: AppView[];
  targets: TargetView[];
  served: { repositories: number; ceiling: number; targets: number; targetCeiling: number };
}

interface AppView {
  id: string; slug: string; owner: string | null; ownerType: "User" | "Organization" | null;
  createdPublic: boolean | null;
  installations: number; inUse: boolean;             // some target uses it
  settingsUrl: { url: string; confirmed: false } | null;
}

interface TargetView {
  id: string; kind: "organization" | "repository";
  account: string; accountType: "User" | "Organization" | null; appId: string;
  state: "serving" | "paused" | "held" | "unreachable" | "setting_up" | "removing" | "no_repositories";
  reason: { code: string; sentence: string; action: string | null } | null;
  canTakeJob: boolean;
  min: number; max: number | null; waiting: number;   // waiting jobs seen for its repositories
  fallback: "group_refused" | "permission_missing" | null;
  repositories: Array<{ id: number; fullName: string; reachable: boolean | null;
                        observedCompleteSince: number | null; observedBehindSince: number | null }>;
  group: { id: number; name: string; readAt: number | null;
           asExpected: boolean | null; differences: string[] } | null;
  runners: { starting: number; idle: number; busy: number };
  perHost: Array<{ hostId: string; offering: string; starting: number; idle: number; busy: number }>;
  saving: { period: string; jobs: number; minutes: number; micros: number | null };
  requests: { remaining: number | null; limit: number | null; readAt: number | null };
  leftBehind: Array<{ runnerName: string; since: number; settingsUrl: string }>;   // FR-048
}
```

`RunnerView` gains `targetId`, `targetLabel` (the account, or account/repository) and `jobRepo: string | null`. 

No field carries a key, a token, a one-job configuration, or GitHub's own error text.

## Spend view (changes)

`ownRunners` gains `byRepository: Array<{ repoId, fullName, account, served: boolean, jobs, minutes, savingMicros, completeSince, behindSince }>` and `byAccount: Array<{ account, jobs, minutes, savingMicros }>`; `byHost` stays. `repository` (a single name) is replaced by `primaryRepository`.

## Redacted evidence

Exports add `targets` (id, kind, share, position, state, per-host parts), `apps` (count, and for each whether created private), and replace every account and repository name by stable placeholders — `<owner-1>`, `<owner-1>/<repo-2>` — assigned in order of first appearance within one export. The scan (`scripts/scan-evidence.ts`) is unchanged.
