# Data Model: The Whole Landscape

No migration number is named here: each migration is "the next free" when its increment starts.
Another branch has one in flight (the Activity panel's sample store). Every migration is additive;
no column or table of 0.8.3 is dropped or given a new meaning, so the release before can open the
database after a roll-back.

| Increment | Migration | What |
| --- | --- | --- |
| A — home page | **none** | Derived values only, read from tables that exist |
| B — count everything | **none** | The same queries over every served repository |
| C — cloud switch | one | `switch_places`; two nullable columns on `cloud_events` |
| D — spend per account | one | `billing_accounts`; one nullable column on `usage_readings` |
| E — heartbeat per repository | **none** | The newest `heartbeat_changed` entry *per repository* is its setting |
| F — first repository like any other | **none** | `settings.repo_id` keeps being written, and is read by nothing |

## A. Derived for the home page (no storage)

All from `hosts`, `host_offerings`, `runners`, `targets`, `target_repositories`, `github_apps`,
`job_observations`.

**Runner line** (one per runner occupying a slot)

| Field | From |
| --- | --- |
| host, kind | `runners.host_id`, `runners.offering` |
| state | `runners.state` (starting covers requested, verifying, starting) |
| serves: target | `runners.target_id` → `targets` (account, kind) |
| serves: repository | for a repository-level target, its repository; for a group's runner, `runners.job_repo_full_name` once its job is found, else none |
| job | `runners.job_run_id`, `job_url`, since `state_changed_at` |

**Sender** (one per account with a live target; an organization served one by one is one sender with several targets)

| Field | From |
| --- | --- |
| account, kind of account | `targets.account_login`, `account_type` |
| how | `targets.kind`, `runner_group_name`, `fallback_reason` |
| App | `targets.app_ref` → `github_apps.slug`; and the account it is installed on when that differs (what `reachedThrough` answers) |
| state, what is wrong | the target's status, as `targetsView` computes it |
| runners now, hosts | `runners` not ended, by `target_id`; distinct `host_id` |

**Repository activity** (one per live row of `target_repositories`)

| Field | Query on `job_observations` for that `repo_id` |
| --- | --- |
| waiting, oldest | `status = 'queued' AND runner_id IS NULL`, asking for self-hosted, within the six-hour horizon the allocation uses |
| running | `status = 'in_progress'` with `own_runner` set → that runner's host; since `started_at` |
| served today | completed or running on an own runner, started since midnight UTC: count, and minutes rounded up per job as savings are |
| no host offers it | a waiting job whose labels no live kind of any host carries (the test `jobView` makes today) |

Rules: a repository's figures are never summed into another's; a group's runners are counted once,
for the group; "served today" is an observation and carries the repository's "complete since".

## B. Counted over every served repository (no storage)

`queuedJobs`, `notRoutedJobs`, `minutesAskedFor`, `minutesByWorkflow`, `ownRunnerTotals`,
`ownRunnerTotalsByHost` and `lastObservedAt` are asked for every repository in
`target_repositories` (live ones for "now", ever-served ones for a period), not for
`settings.repo_id`. Completeness per repository comes from where it is already kept:
`cloud_settings.observer_*` for the first repository, `target_repositories.observer_*` for the others.

One event is written the first time several repositories are counted: `cloud_events` type
`counting_widened`, so that a jump in the figure has a dated explanation in the record. It is
written after every served repository that is being looked at has had its first complete look since
the server found that several are counted (or after an hour, whichever is first). Its detail, all
numbers and budget ids, no repository named:

| Key | Meaning |
| --- | --- |
| `period`, `repositories` | The month, and how many repositories are counted |
| `beforeMicros`, `afterMicros` | The month's total as one repository counts it, and as all do |
| `heldBudgets` | The budgets the wider count alone carried to their amount (`total` or a destination's id) |
| `heldExcessMicros` | For each of them, what the wider count added to its figure |
| `heldUntilMicros` | For each of them, the figure at which it acts: its amount and its excess |
| `noticedAt` | When the server found that several repositories are counted |
| `afterFirstLook` | Whether every served repository had been looked at completely when this was written |
| `repositoriesServed` | How many repositories were served when this was written (`repositories` counts every one ever counted); absent in a record of 0.9.1 or earlier. Nothing is written while fewer than two are served |
| `repositoriesLookedAt`, `repositoriesNotLookedAt` | How many had, and how many had not |

A budget is held while `figure - excess < budget` (spec FR-023a). Before the event exists the
excess is worked out afresh at each evaluation from what the first repository counts. A record
of the commit that first wrote this event has `heldBudgets` and no excess: see FR-023e.

`counting_hold_released` (`budget`, `period`, `reason: "budget_changed"`, cause `operator`) is
written when an operator changes the amount of a budget that is, or may yet be, held: it ends
that budget's hold for the period. Both events are read from the change record once in the life of
the server process and kept in memory; no table, column or index is added.

A served repository that is not being looked at is worked out, not stored: the first repository
while its App is not installed; any other while its target is `suspended`, `unreachable` or
`removing`. The observer skips it and the pages name it by the same function (`notLookedAt` in
`src/core/counted.ts`).

## C. `switch_places` (new)

Where a switch variable is kept, and everything `cloud_settings` holds today about the one variable.

| Column | Meaning |
| --- | --- |
| `id` | text, primary key |
| `kind` | `organization` or `repository` |
| `installation_id` | the installation it is read and written through |
| `account_login` | the organization, or the repository's owner |
| `repo_id`, `repo_full_name` | for `repository`; null for `organization` |
| `written_by_us` | 1 when Running Man created the variable; 0 when it was found (shown, never changed unasked) |
| `visibility_written` | for `organization`: the repository ids the variable was last limited to, to compare with the group |
| `access` | `none`, `read`, `write`, `unknown`: what the installation may do with variables at this place |
| `good_present`, `good_value`, `good_truncated`, `good_at`, `good_github_updated_at` | the last good reading |
| `reading_at`, `reading_ok`, `reading_error` | the last attempt |
| `state_since`, `changed_outside` | as today |
| `pending` | JSON: a request made and not yet read back |
| `switch_back_at`, `switch_back_set_by`, `switch_back_set_at`, `switch_back_overdue_since` | as today |
| `created_at`, `removed_at` | a place is kept, removed, for its record |

Unique: one live `organization` place per account; one live `repository` place per `repo_id`.

**Repository switch state** (derived): for a served repository, its own place if that has a
variable present, else its organization's place if the repository is within `visibility_written`,
else "own runners (no variable)". It names which place it came from.

`cloud_events` gains `place_id` and `repo_id`, both nullable (null: an entry of an earlier release,
or one that is about no place).

`cloud_settings` keeps `variable_name`, the budgets' settings, thresholds and the comparison
destination. Its reading columns are filled once into the first repository's place by the
migration, and for one release are still written from that place, so that 0.8.x reads a true state
after a roll-back.

Limits: at most one place per served repository plus one per organization (50 + 16).

## D. `billing_accounts` (new)

| Column | Meaning |
| --- | --- |
| `account_login` | primary key, as GitHub spells it; compared without case |
| `account_type` | `User`, `Organization`, or null when not known |
| `installation_id` | the installation its figures may be read through, when there is one |
| `github_usage_via` | `installation`, `token`, `none` |
| `github_token` (sealed), `github_token_scopes`, `github_token_saved_by`, `github_token_saved_at` | a read-only token for this account; encrypted as the one token is today |
| `github_excluded_skus` | as today, per account |
| `budget_micros` | optional budget for the account, all destinations together |
| `included_kind`, `included_value` | the allowance of GitHub-hosted minutes or money this account has, as a destination has today |
| `updated_by`, `updated_at` | |

A row exists for every account that owns a served repository; it is kept when the last one goes,
for the periods it has figures in.

`usage_readings` gains `account_login`, nullable (null: read before this migration; shown as the
account that owned the first repository then). `budget_marks.budget` takes a third form beside
`total` and a destination's id: `account:<login>`. No change of schema.

Migration: one row for the owner of `settings.repo_full_name`, with `cloud_settings.github_usage_via`
and the token; `cloud_settings.budget_total_micros` stays where it is and is the overall budget.

**Figure** (derived): per (billing account, destination, period), chosen as `chooseFigure` chooses
today. The estimate's observed minutes are those of the account's repositories. Overall = sum over
accounts; incomplete when any account's figure is unknown.

## E. Heartbeat settings (no storage change)

`cloud_events` entries of type `heartbeat_changed` already carry `repoId`. The setting of a
repository is the newest such entry **for that repository**; today only the newest of all is read.
Runtime state (next check, stopped, retry) is kept per repository in memory, as the one is today.
An entry written by 0.8.x is the setting of the repository it names. After a roll-back, 0.8.x reads
the newest entry of all: if that names another repository than its primary one it turns nothing on,
which is safe; the upgrade notes say so.

## F. The pointer

`settings.repo_id`, `repo_full_name` and `primary_installation_id` are kept filled with the
longest-served repository still served, and its installation, by whatever adds and removes
repositories. Nothing in the release reads them to decide anything. They exist so that 0.8.x opens
the database and finds a repository that is in fact served.
