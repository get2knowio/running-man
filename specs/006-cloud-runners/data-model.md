# Data Model: Cloud Runner Switch and Spend Against a Budget

**Date**: 2026-12-26 · **Spec**: [spec.md](./spec.md) · **Research**: [research.md](./research.md)

Additions to the model of 002–004 (release 0.4.0, migrations 1–5). Nothing existing is removed or changes meaning except `github_app.installation_id`, which now reads "the installation in use" (research R6). Money is whole **micro-dollars** (1 USD = 1,000,000). Times are milliseconds since the epoch. Periods are `YYYY-MM` in UTC.

## Migration 6

`PRAGMA user_version` 5 → 6, in one transaction, appended to the migrations array (`src/db/schema.ts:19-232`). Additive only.

1. `ALTER TABLE github_app ADD COLUMN created_public INTEGER` and `ADD COLUMN created_owner TEXT` — both `NULL` for an App created by an earlier release ("not known here").
2. `CREATE TABLE github_installations`, `cloud_settings` (with its single row inserted), `cloud_destinations`, `cloud_events`, `usage_readings`, `budget_marks`, `job_observations`, and their indexes, as below.
3. `INSERT INTO github_installations` one row from the existing `github_app.installation_id` / `installation_owner` when present, with `accepted_at` = now and `accepted_by` = `'upgrade'` — the installation already in use is the operator's by definition.

The migration contacts nothing and derives nothing: no variable reading is stored, no destination exists, no budget is set. After the upgrade the first tick reads the variable (FR-011, FR-073).

> **Numbering**: feature 005's documents call their change "migration 5"; main has since used 5. If 005 is built first it takes 6 and this becomes 7 (research R11).

## Tables

### `github_app` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `created_public` | INTEGER, nullable | 1 / 0 as sent in the manifest when this release created the App; `NULL` = created by an earlier release, not known. Never presented as the App's *current* visibility (research 6.10). |
| `created_owner` | TEXT, nullable | The organization the App was registered under, `''` for a personal account, `NULL` = not known. |
| `installation_id` | (existing) | The installation **in use**: the one covering the connected repository; before a repository is connected, the first accepted installation. |

### `github_installations` (new)

What the operator has accepted. The live list always comes from GitHub; this table only remembers acceptance.

| Column | Type | Constraint / meaning |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY | GitHub's installation id. |
| `account_login` | TEXT NOT NULL | As GitHub reported it when accepted. |
| `account_type` | TEXT, nullable | `CHECK (account_type IS NULL OR account_type IN ('User','Organization'))` — GitHub's `target_type`, stored as read. `NULL` for the installation seeded by the migration, whose kind is not known until GitHub is next asked (the migration contacts nothing). |
| `accepted_at` | INTEGER NOT NULL | |
| `accepted_by` | TEXT NOT NULL | Operator identity, or `'upgrade'`. |
| `gone_at` | INTEGER, nullable | First time GitHub's list no longer contained it. A gone installation is never used. |

### `cloud_settings` (new, single row, `CHECK (id = 1)`)

| Column | Type | Constraint / meaning |
| --- | --- | --- |
| `variable_name` | TEXT NOT NULL DEFAULT `'RUNNING_MAN_RUNS_ON'` | Matches `^[A-Za-z_][A-Za-z0-9_]{0,99}$`, must not start with `GITHUB_` (any case). Changeable only while the state is `own` (FR-009). |
| `reading_at` | INTEGER, nullable | Time of the latest attempt to read the variable. |
| `reading_ok` | INTEGER NOT NULL DEFAULT 0 | Whether that attempt succeeded. |
| `reading_access` | TEXT NOT NULL DEFAULT `'unknown'` | `CHECK (reading_access IN ('unknown','none','read','write'))` — the installation's level for Variables, as GitHub reported it. |
| `reading_error` | TEXT, nullable | A short class: `github_unreachable`, `rate_limited`, `permission`, `installation_gone`, `repository_gone`. Never a message from GitHub verbatim. |
| `good_at` | INTEGER, nullable | Time of the latest *successful* reading. |
| `good_present` | INTEGER, nullable | 1 = the variable existed at `good_at`, 0 = absent. |
| `good_value` | TEXT, nullable | The value at `good_at`, stored through the redaction guard and cut at 4,096 characters (`good_truncated` = 1 when cut; a cut value is always `unrecognised`). |
| `good_truncated` | INTEGER NOT NULL DEFAULT 0 | |
| `good_github_updated_at` | INTEGER, nullable | GitHub's `updated_at` for the variable at `good_at`. |
| `state_key` | TEXT, nullable | `own`, `dst:<id>`, `unrecognised` — the state derived from the latest good reading; kept only to detect a change. Never shown as the state by itself. |
| `state_since` | INTEGER, nullable | When the current `state_key` was first derived. For `own` this is the "first read absent" time of FR-015. |
| `changed_outside` | INTEGER NOT NULL DEFAULT 0 | 1 when the current value was not written by Running Man. |
| `pending` | TEXT, nullable | JSON `{ target, value, by, at }` between a write and its confirming reading (FR-012). Cleared by the next good reading: one that shows what was requested confirms it; any other ends it, recorded as `switch_unconfirmed`, so that nothing GitHub holds later is put down to it. While GitHub cannot be read it stays, so that a request GitHub did accept is still recognised, with the switch-back time chosen with it, once a reading succeeds. |
| `switch_back_at` | INTEGER, nullable | FR-029. When set by an operator: ≥ now + 5 min and ≤ now + 30 days. |
| `switch_back_set_by`, `switch_back_set_at` | TEXT, INTEGER | |
| `switch_back_overdue_since` | INTEGER, nullable | First failed attempt after it fell due (FR-030). |
| `switch_back_next_try_at` | INTEGER, nullable | 15 s doubling to 60 s. |
| `budget_total_micros` | INTEGER, nullable | `CHECK (budget_total_micros IS NULL OR budget_total_micros >= 0)` — the budget for all destinations together. |
| `thresholds` | TEXT NOT NULL DEFAULT `'[50,80,100]'` | JSON array of 1–5 distinct integers, each 1–100, ascending. |
| `budget_action` | TEXT NOT NULL DEFAULT `'warn'` | `CHECK (budget_action IN ('warn','switch_back'))`. |
| `comparison_destination_id` | TEXT, nullable | FR-051. Must name a destination that is not removed. |
| `github_usage_via` | TEXT NOT NULL DEFAULT `'none'` | `CHECK (github_usage_via IN ('none','installation','token'))` (research R3). `installation` is accepted only when the installation in use is an organization's. |
| `github_token_enc` | TEXT, nullable | The supplied token, encrypted like the App key. Never read back out through any interface. |
| `github_token_scopes` | TEXT, nullable | What GitHub reported about the token when saved (a list, or `not reported`). |
| `github_token_saved_by`, `github_token_saved_at` | TEXT, INTEGER | |
| `github_excluded_skus` | TEXT NOT NULL DEFAULT `'[]'` | JSON array of up to 50 SKU names not counted as cloud usage (FR-038). |
| `observer_complete_since` | INTEGER, nullable | From when job observations for the current period are unbroken (FR-052). |
| `observer_behind_since` | INTEGER, nullable | Set while the request budget is skipping observation (FR-058). |
| `observer_swept_to` | INTEGER, nullable | Completed runs created up to this time have been taken in. |
| `updated_at`, `updated_by` | INTEGER, TEXT | |

### `cloud_destinations` (new)

| Column | Type | Constraint / meaning |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | `dst_` + random. |
| `name` | TEXT NOT NULL | 1–40 characters, trimmed; unique among rows with `removed_at IS NULL`, compared case-insensitively. |
| `kind` | TEXT NOT NULL | `CHECK (kind IN ('github_hosted','provider'))`. At most 1 live row of `github_hosted`, at most 8 of `provider` (FR-005). |
| `labels` | TEXT NOT NULL | JSON array of 1–10 labels, each passing the existing label form rule (`shared/labels.ts`), no duplicates ignoring case. As a set, ignoring case, it must differ from the own-runner labels and from every other live destination's (FR-006). |
| `declared_arch` | TEXT NOT NULL | `CHECK (declared_arch IN ('arm64','x64','unstated'))`. A declaration; never derived (FR-008). |
| `rate_micros_per_minute` | INTEGER, nullable | `CHECK (rate_micros_per_minute IS NULL OR rate_micros_per_minute BETWEEN 0 AND 100000000)`. |
| `budget_micros` | INTEGER, nullable | `CHECK (budget_micros IS NULL OR budget_micros >= 0)`. |
| `included_kind` | TEXT NOT NULL DEFAULT `'none'` | `CHECK (included_kind IN ('none','minutes','amount'))`. |
| `included_value` | INTEGER, nullable | Minutes, or micro-dollars; required and ≥ 0 unless `included_kind = 'none'`. |
| `usage_source` | TEXT NOT NULL | `CHECK (usage_source IN ('github_billing','none','manual','http_json'))`. `github_billing` if and only if `kind = 'github_hosted'`. |
| `usage_url` | TEXT, nullable | Required for `http_json`: an `https://` address, at most 500 characters, no credentials in it. |
| `usage_credential_enc` | TEXT, nullable | Optional bearer credential for `http_json`, encrypted. Write-only. |
| `usage_credential_saved_by`, `usage_credential_saved_at` | TEXT, INTEGER | |
| `created_at`, `created_by`, `updated_at`, `updated_by` | | |
| `removed_at` | INTEGER, nullable | Soft removal (FR-007). Refused while `cloud_settings.state_key = 'dst:<id>'`. |

### `cloud_events` (new, append-only) — the change record

`id` INTEGER PRIMARY KEY AUTOINCREMENT · `at` INTEGER · `type` TEXT · `cause` TEXT · `by` TEXT nullable · `detail` TEXT (JSON, through the redaction guard). No row is ever updated or deleted.

- `cause`: `CHECK (cause IN ('operator','timer','budget','outside','system'))`. `by` is the signed-in identity for `operator` and `NULL` otherwise.
- `type` is one of:

| Type | Written when | `detail` |
| --- | --- | --- |
| `switch_requested` | before any write or delete | `from`, `to`, `value` |
| `switch_confirmed` | the read-back shows the requested state | `from`, `to`, `githubUpdatedAt` |
| `switch_unconfirmed` | the write or the read-back failed or showed something else | `from`, `asked`, `read`, `error` |
| `switch_refused` | compare-before-write found a different value (FR-019) | `shown`, `found` |
| `external_change` | a reading differs and no request explains it (FR-017) | `from`, `to`, `valueBefore`, `valueAfter` |
| `auto_switch_back` | the switch-back time acted (also `_overdue`, `_failed` variants in `detail.outcome`) | `dueAt`, `from`, `outcome` |
| `budget_switch_back` | the budget action acted | `budget`, `figureMicros`, `basis`, `from`, `outcome` |
| `threshold_crossed` | FR-042 | `budget`, `threshold`, `figureMicros`, `budgetMicros`, `basis` |
| `switch_back_time_set` / `_cleared` | FR-029, FR-031 | `at`, `reason` |
| `destination_created` / `_updated` / `_removed` | FR-005, FR-007 | the fields that changed (never a credential) |
| `budget_changed` | any of the budget fields | before / after |
| `usage_source_changed` | source kind or address | before / after |
| `credential_saved` / `credential_removed` | FR-046 | `which`, and for a GitHub token the scopes reported — never the value |
| `variable_name_changed` | FR-009 | before / after |
| `access_changed` | `reading_access` changed (FR-026, FR-027) | before / after |
| `repository_left_with_variable` | FR-061, confirmed | `state` |
| `installation_accepted` | FR-065 | `installationId`, `accountType` |
| `overbudget_confirmed` | FR-043, operator turned a destination on after the action fired | `budget` |

### `usage_readings` (new)

One row per reading attempt of a usage source that is kept.

| Column | Type | Constraint / meaning |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | |
| `destination_id` | TEXT NOT NULL REFERENCES `cloud_destinations(id)` | |
| `period` | TEXT NOT NULL | `YYYY-MM`, `CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]')`. |
| `read_at` | INTEGER NOT NULL | When Running Man obtained it. |
| `applies_at` | INTEGER NOT NULL | The time the figures applied to: `read_at` for a reported reading; what the operator stated for an entered one; `as_of` from the neutral format. |
| `source` | TEXT NOT NULL | `CHECK (source IN ('github_billing','manual','http_json'))`. |
| `basis` | TEXT NOT NULL | `CHECK (basis IN ('reported','entered'))` — `entered` if and only if `source = 'manual'`. Estimates are never stored here. |
| `ok` | INTEGER NOT NULL | 0 = a failed attempt, kept only as the latest failure per destination. |
| `failure` | TEXT, nullable | `unreachable`, `refused`, `not_permitted`, `malformed`, `inconsistent`, `currency`, `wrong_period`, `too_large`. |
| `minutes` | INTEGER, nullable | ≥ 0. |
| `value_micros` | INTEGER, nullable | Listed value before any allowance; ≥ 0. |
| `billed_micros` | INTEGER, nullable | As the source reports; `NULL` = not reported. |
| `covered_micros` | INTEGER, nullable | Covered by allowance or discount, as the source reports. |
| `by_category` | TEXT, nullable | JSON `[{ name, minutes, valueMicros, billedMicros, counted }]` — the source's own categories (SKUs). |
| `by_repository` | TEXT, nullable | JSON `[{ name, minutes, valueMicros }]`; `NULL` = not reported by this source. |
| `by_workflow` | TEXT, nullable | Same shape; `NULL` = not reported by this source. |
| `entered_by` | TEXT, nullable | For `manual`. |

Retention: every good reading of the last 48 hours; then the last good reading of each UTC day; then, for periods older than the previous one, only the last good reading of the period (the closing figure, FR-049), for 13 periods.

### `budget_marks` (new)

What has already been warned about or acted on, so that it happens once (FR-042, FR-043).

`period` TEXT · `budget` TEXT (`total` or a destination id) · `mark` TEXT · `at` INTEGER · `figure_micros` INTEGER · `basis` TEXT · PRIMARY KEY (`period`, `budget`, `mark`).

- `mark`: `CHECK (mark GLOB 't[0-9]*' OR mark IN ('action','override'))` — `t50`, `t80`, … for thresholds; `action` when the budget action fired; `override` when the operator turned a destination on again after it.
- `basis`: `CHECK (basis IN ('reported','entered','estimate'))`.
- Changing a budget's amount deletes that budget's marks for the current period (it is a new budget).

### `job_observations` (new)

One row per job attempt of the connected repository that the observer has seen.

| Column | Type | Constraint / meaning |
| --- | --- | --- |
| `job_id` | INTEGER PRIMARY KEY | GitHub's job id (unique per attempt). |
| `run_id`, `run_attempt` | INTEGER NOT NULL | |
| `repo_id` | INTEGER NOT NULL | The connected repository at the time; rows of another repository are ignored by every derived value. |
| `workflow_name` | TEXT | As GitHub reports. |
| `html_url` | TEXT | |
| `labels` | TEXT NOT NULL | JSON array, exactly as GitHub lists them (at most 20 kept). |
| `asked_for` | TEXT NOT NULL | `own`, `dst:<id>` or `other` — `classifyLabels` applied **when first observed** and never re-derived, so later edits of destinations do not rewrite history. |
| `routed` | INTEGER, nullable | 1 = the labels are what the switch held when the job was queued (or the own-runner labels while it read `own`); 0 = not routed by the switch (FR-022); `NULL` = the state at that time is not known. A job stays `NULL` until a good reading at or after its creation time exists (an outside change may not have been read yet when the job is first seen); it is settled then, or left `NULL` when no such reading arrives within 15 minutes. |
| `status` | TEXT NOT NULL | `CHECK (status IN ('queued','in_progress','completed'))`; anything else GitHub returns is stored as `queued` only if no runner is assigned, otherwise ignored. |
| `conclusion` | TEXT, nullable | |
| `created_at` | INTEGER NOT NULL | When the job was queued (research 4.8). |
| `started_at`, `completed_at` | INTEGER, nullable | |
| `runner_id` | INTEGER, nullable | |
| `runner_name`, `runner_group_name` | TEXT, nullable | Stored for the record only; **never used to classify**. |
| `own_runner` | TEXT, nullable | The `runners.id` whose `github_runner_id` equals `runner_id` — the only way a job counts as run on own runners (FR-050). |
| `minutes` | INTEGER, nullable | ⌈(`completed_at` − `started_at`) / 60,000⌉, at least 1; set when completed with both times. |
| `period` | TEXT, nullable | The `YYYY-MM` of `completed_at`. |
| `first_seen_at`, `last_seen_at` | INTEGER NOT NULL | |

Indexes: (`status`), (`period`, `asked_for`), (`period`, `own_runner`). Retention: 13 periods; queued rows not seen for 26 hours are dropped (GitHub cancels after 24).

### `settings`, `runners`, `hosts`, `capacity`, events of 002–004

Unchanged. `runners.github_runner_id` is read to match jobs. `settings.repo_*` is written as today.

## Derived values

All in `shared/cloud.ts`; none stored except where noted.

### Switch state (FR-010)

`deriveState({ goodAt, goodPresent, goodValue, goodTruncated, readingOk, readingAccess, now }, ownLabels, destinations)` → one of `own` (with `explicit: boolean`), `destination` (id), `unrecognised` (with `usable: boolean`), `unknown` (with `reason` and the last known state beside it). The full table is in [contracts/switch-variable.md](./contracts/switch-variable.md). A reading is `stale` when the latest attempt failed, and the state becomes `unknown` when `now − goodAt > 5 min`.

### Whether a change needs confirmation (FR-008, FR-018, FR-043)

`confirmationsFor(current, target, ownMeasuredArch, marks)` → a list drawn from: `architecture_changes` (with both, and which is declared), `architecture_unstated`, `replaces_unrecognised` (with the value), `over_budget` (with the budget).

### The figure that represents a destination (FR-036, FR-040, FR-044)

`chooseFigure(readings, estimate)` → `{ basis: 'reported' | 'entered' | 'estimate' | 'unknown', minutes, valueMicros, billedMicros, coveredMicros, readAt, source, old }`, in the order of research R9. `estimate` = Σ minutes of `job_observations` with `asked_for = dst:<id>`, completed in the period, × `rate_micros_per_minute`; `unknown` when there is no rate.

- Left of the budget = `budget_micros − valueMicros` (may be negative; shown as "over by").
- Left of the allowance = `included_value − coveredMicros` for `amount` (falls back to `min(valueMicros, included_value)` consumed when the source reports no covered amount, marked as worked out); `included_value − minutes` for `minutes`.

### Totals and budgets (FR-037, FR-042, FR-043)

`evaluateBudgets(figures, settings, marks, state)` → the total with `includesEstimate` / `incomplete`, each budget's percentage, the thresholds newly crossed, and whether the action should fire now (only when `budget_action = 'switch_back'`, the state is not `own`, the budget is the total or the on-destination's, and no `action` mark exists for it this period).

### Own-runner minutes and saving (FR-050 to FR-052)

Σ `minutes` and count of `job_observations` with `own_runner IS NOT NULL` in the period; saving = minutes × the comparison destination's rate, basis always `estimate`; `completeSince` from `cloud_settings.observer_complete_since`.

### Availability (FR-053 to FR-057)

- *Can take work now* — from the existing pool status and runner list: yes when the Mac is in contact, the pool is enabled and neither draining nor held, and at least one runner is idle; otherwise no, with the first reason that applies.
- *Waiting* — `job_observations` with `status = 'queued'` and `asked_for = 'own'`: count and oldest `created_at`.
- *Unserved* — `status = 'queued'`, `runner_id IS NULL`, `now − created_at > 2 min`.
- *Not picking up* — state is destination D and an unserved job with `asked_for = dst:D` has waited > 5 min.
- *A cloud destination would help* — state is `own`, at least one destination is defined, and (cannot take work, or an own-labelled job has waited > 5 min). Without a destination there is nothing to suggest; the availability card still shows the waiting jobs.

### Permission comparison (FR-063, FR-064)

`comparePermissions(granted, requested)` against this release's table:

| Group | Key | Level |
| --- | --- | --- |
| needed for runners | `administration` | write |
| needed for runners | `actions` | read |
| needed for runners | `metadata` | read |
| needed for the cloud switch | `actions_variables` | write |
| optional, for reading spend | `organization_administration` | read (organizations only) |

Each → `granted` · `approval_pending` (the App requests it, this installation has not approved) · `not_requested` (the App does not request it yet) · `not_applicable`.

## Dashboard snapshot (additions)

`github.installations: { count, approvalPending }` and `cloud` on the existing snapshot — `cloud` is a summary only; the full view is `GET /api/cloud` ([contracts/operator-api.md](./contracts/operator-api.md)). No secret, no credential, no token scopes.

```text
cloud: {
  access: 'unknown' | 'none' | 'read' | 'write',
  state: { kind, destinationId?, name?, labels?, usable?, explicit?, changedOutside,
           since, sinceFrom: 'github' | 'observed', readingAt, stale, lastKnown? },
  pending: { target, at } | null,
  switchBack: { at, overdueSince } | null,
  warnings: [{ code, ... }],      // on_without_switch_back, not_picking_up, permission_lost,
                                  // threshold, over_budget, jobs_will_fail, observation_behind,
                                  // not_routed, cloud_would_help
  availability: { ownCanTakeWork, reason, idle, waiting, oldestWaitingSince },
  unserved: number,
  spend: { period, totalMicros, budgetMicros, includesEstimate, incomplete }
}
```

## Redacted evidence (FR-071)

`GET /api/cloud/evidence?since=<ms>&includeNames=0|1` → built from an explicit list of fields and scrubbed again as a whole, like 004's exports:

- `generatedAt`, `version`, `period`;
- `variable`: name, and the sequence of derived states with their reading times;
- `changes`: `cloud_events` since `since`, with `by` → `"operator"`, and values of `unrecognised` states cut at 200 characters;
- `destinations`: name (→ `destination-1…` unless `includeNames`), kind, label count (labels themselves only with `includeNames`), declared architecture, whether a rate, budget, allowance and usage source are set — never an address or a credential;
- `spend`: per destination the representing figure with basis, source and reading time, and the total;
- `ownRunners`: jobs, minutes, comparison rate, saving, `completeSince`;
- `jobs`: the observed jobs behind the figures — status, `asked_for`, `routed`, times, minutes, whether run on an own runner, job link as `<owner>/<repo>/actions/runs/<id>` unless `includeNames`;
- `access`: the permission comparison for the installation in use.

Never included: any token, credential, usage address, account or repository name (unless `includeNames=1`), operator identity, or GitHub's raw error text.

## Corrections made during implementation

Where the build found this document incomplete or wrong. The text above was changed where a single sentence was at fault; the rest is recorded here.

1. **Reading times are strictly increasing.** `cloud_settings.good_at` is `max(clock, previous good_at + 1)`, so two readings in the same millisecond are still ordered and a second switch request that was shown the older one is refused as `state_changed`. `reading_attempt_at` keeps the clock time. `good_at` may therefore be 1 ms after the clock.
2. **`github_installations.account_type` is nullable** (see the table).
3. **`job_observations.routed` is settled late** (see the table).
4. **`Figure.enteredBy`** was added to the figure of the spend view: who entered a figure of basis `entered`; `null` otherwise.
5. **The estimate is computed in `shared/spend.ts`**, with the rest of the spend rules, not in `shared/cloud.ts`.
6. **`appliesAt` of a GitHub billing reading is the time it was read**: GitHub's interface gives no "as of" time.
7. **Coverage of own-runner minutes** (`complete_since`): set when the observer first completes a pass over the connected repository; reset when the repository changes or when the observer has been behind for more than the look-back window, so that minutes are never presented as complete across a gap.
8. **`access_changed` is not recorded for the first reading** (unknown → none/read/write): there was no earlier access to change from.
9. **Redacted evidence**: without `includeNames`, a variable value and a previous value appear only as their lengths (`valueLength`, `previousValueLength`), since a value is a list of labels and labels can name a provider or an account.
10. **An accepted installation that GitHub lists again is no longer marked gone.** GitHub does not reuse installation ids, so the same id is the same installation.
11. **"A cloud destination would help"** needs at least one defined destination (see Availability).
12. **Destinations are listed in the order they were created** (`created_at`, then row order): ids are random and must not decide the order.
13. **Events of one switch.** A switch through the dashboard writes `switch_requested` and then `switch_confirmed` (or `switch_unconfirmed` / `switch_refused`), and `overbudget_confirmed` first when the operator confirmed a reached budget. `switch_confirmed` and the automatic switch-back carry `previousValue` when the state replaced was unrecognised.
