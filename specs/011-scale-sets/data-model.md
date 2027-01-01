# Data Model: Take Jobs Through Runner Scale Sets

**Increment A stores nothing** and has no migration. Everything below is increment B unless marked C.

**Re-planned on 2026-12-30** (research.md R23) against the second live run as reported: a job is assigned directly, its request id is 0, its job id in a message is not the REST job id, and its runner is in the REST runner list. What changed from the first version of this file: the job table's key, no `runners.request_id`, no `granting` state, `planScaleSets` in place of `planGrants`, and a target's `mode` with a position "beside".

## The migration — number 12

**Not "migration 10":** `main` has used stored-data change 10 (and releases 0.9.0, 0.9.1) for other features since this branch was cut. Increment B merged `main` first (T054, 2026-12-30).

**Number 12, since the merge of `main` after release 0.12.0.** `main`'s stored-data change 11 is the worker's update from the dashboard (009 increment B: `hosts.install`, `host_updates`, `update_runs`), released in 0.12.0. Scale sets follow it directly as **12**: one migration, no number left free. While this branch was built beside that work it carried the same statements as number 13, behind two empty placeholders for 11 and 12; that numbering **was never released and no database was ever written with it** (the branch was not deployed), so nothing reads it and no compatibility with it is kept. A database at 11 from 0.12.0 is taken to 12; a server of 0.12.0 refuses a database at 12 and changes nothing in it (`tests/integration/upgrade.test.ts`, "migration 12"). Where this file says **migration N**, N is 12.

The release number is not taken yet: slice B1 is not a release (it is behind a switch and not validated live), and the number is taken when B3 is cut.

Append-only, in `src/db/schema.ts`. It adds tables and columns and rewrites no existing row: every target gets `mode = 'registration'`, every runner `scale_set_id = NULL`. Nothing is written to GitHub by the upgrade.

**Downgrade guard.** An older server refuses a newer database (`DatabaseNewerError`, since 0.7.0) and changes nothing in it. Going back means restoring the copy of `DATA_DIR` taken before the upgrade. Scale sets created after the upgrade then remain at GitHub with nobody listening: jobs naming them wait. The upgrade notes say this, and the dashboard's "Remove" for every scale set is the step to take *before* going back.

## Tables

### `targets` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `mode` | `TEXT NOT NULL DEFAULT 'registration'` — `registration`, `beside`, `scale_set` | How this place is served (research.md R23.7). `registration`: as today, no scale set listens. `beside`: its scale sets listen and are given free slots; standing runners, allocation and observation of the target are untouched. `scale_set`: no standing runner is registered for the target. |
| `mode_changed_at`, `mode_changed_by` | `INTEGER`, `TEXT` | |

There are no transient modes: a move to `scale_set` withdraws idle standing runners and lets busy ones finish through the existing withdrawal; a move to `registration` gives the scale sets no new jobs, lets running ones finish and closes the sessions, while standing runners are registered again at once.

### `github_installations` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `max_runners` | `INTEGER` null, 1–64 | The account's optional maximum of live runners over all hosts and kinds, both ways counted. |
| `paused_at`, `paused_by` | | Pause of the whole account. |

### `scale_sets` (new)

One row per place and kind. In increment B a place is an organization's target (personal accounts wait for L-11; `repo_id` is kept for them).

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` (`ss_…`) | |
| `target_id` | `TEXT NOT NULL REFERENCES targets(id)` | The place: gives the App, installation, account and, for an organization, the runner group. |
| `repo_id` | `INTEGER` null | For a repository place: that repository. |
| `offering` | `TEXT NOT NULL` | The kind: an offering key such as `linux/arm64/docker-container`. |
| `name` | `TEXT NOT NULL` | The `runs-on` value. **Derived from the kind, never chosen** (owner's decision 2026-12-30, plan.md decision 9): `<prefix>running-man-<os>-<arch>`, with `-<method>` appended for any method but a container; `darwin` is written `macos`. The same in every organization. |
| `github_id` | `INTEGER` | The scale set's id at GitHub; null until created, and null while it is held because a scale set of its name exists that Running Man did not create (`name_in_use`). **A scale set is known by this id and by `(target, name)`, never by its name alone.** |
| `runner_group_id` | `INTEGER NOT NULL` | As written at creation. |
| `written` | `TEXT NOT NULL` | JSON of what was created: name, group id, labels. What "as Running Man left it" is compared with. |
| `session_id` | `TEXT` null | The remembered session, so that it can be closed after a crash. An identifier, not a credential. |
| `session_since` | `INTEGER` null | |
| `session_lost_at` | `INTEGER` null | Since when nobody listens: set when a session is closed or lost, and after a crash from `last_heard_at`. Cleared when one opens; the difference is the gap that is written down. |
| `last_message_at` | `INTEGER` null | When GitHub last sent a message about a job. |
| `last_heard_at` | `INTEGER` null | When GitHub last answered a poll, with or without a message. |
| `statistics`, `statistics_at` | `TEXT`, `INTEGER` | GitHub's last totals and when read. **`assigned` from here is what starts runners.** |
| `capacity_reported`, `capacity_reported_at` | `INTEGER`, `INTEGER` | The number last sent with a poll, for the dashboard and for "poll again when it changes". |
| `offered_since` | `INTEGER` null | Under the "in turns" offer: since when this scale set holds the offer of a free slot. |
| `last_offered_at` | `INTEGER` null | When its last turn at a free slot began (slice B2): whose turn is next, kept across a restart. |
| `last_started_at` | `INTEGER` null | When a runner was last started for it: the tie-break of turns. |
| `hold_code`, `hold_detail`, `hold_since` | | A failed guard ([contracts/scale-set-session.md](./contracts/scale-set-session.md) §3). |
| `last_error_code`, `failures`, `next_attempt_at` | | Backoff of the loop. |
| `created_at`, `created_by`, `remove_requested_at`, `removed_at` | | |

Unique: `(target_id, offering)` and `(target_id, name)` where `removed_at IS NULL`.

**Never stored**: the admin token, the queue URL and token, the registration token, any one-job configuration.

### `scale_set_jobs` (new)

One row per job GitHub gave to a scale set. **Keyed by the first job id its messages carried; the ids of later assignments are aliases (`scale_set_job_ids`, below).**

| Column | Type | Meaning |
| --- | --- | --- |
| `scale_set_id` | `TEXT NOT NULL` | |
| `message_job_id` | `TEXT NOT NULL` | `jobId` of the messages: a string of 36 characters, **not** the REST job id (reported 2026-12-30). Primary key with `scale_set_id`. **REPORTED 2026-12-30: not stable — each new assignment after a take-back carries a new id.** This column holds the first. |
| `request_id` | `TEXT` null | `runnerRequestId` as received, as digits. **0 for an assigned job; identifies nothing; no index, no rule.** Kept because an announced job has a real one and it is needed to take it. |
| `arrived` | `TEXT NOT NULL` — `assigned`, `announced` | How the job first reached the scale set. |
| `state` | `TEXT NOT NULL` — `announced`, `assigned`, `running`, `completed`, `taken_back`, `gone`, `outside` | Below. `announced` (added while building B1): a job that was announced and has not yet been taken; it becomes `assigned` when GitHub says so. |
| `repo_id`, `repo_full_name` | | Resolved from `ownerName/repositoryName` among the served repositories of the place only. |
| `run_id` | `TEXT` | `workflowRunId`, as digits (11 digits reported; kept as text regardless). |
| `workflow_ref`, `display_name`, `event_name` | `TEXT` | `display_name` is the job's name as GitHub shows it: for display, never a key. |
| `queued_at`, `assigned_at`, `runner_assigned_at`, `finished_at` | `INTEGER` null | |
| `result` | `TEXT` null | |
| `take_backs` | `INTEGER NOT NULL DEFAULT 0` | Times GitHub cancelled the assignment for want of a runner and gave the job again. |
| `current_job_id` | `TEXT` null | The id of the job's present assignment (null: the first). A message under another of the row's ids is of an assignment that is over and changes nothing. |
| `assignment_seen_at` | `INTEGER` null | When the present assignment was read: what "assigned for N seconds with no runner" is counted from. |
| `no_runner_noticed_at` | `INTEGER` null | When that finding was written for the present assignment; cleared by a new assignment, so it is written once for each. |
| `runner_id` | `TEXT` null | The runner row that ran it: the row whose name `JobStarted` named. Set at the start, never before. |
| `github_runner_id`, `github_runner_name` | | From `JobStarted`. |
| `rest_job_id`, `rest_job_url` | `INTEGER` null, `TEXT` null | Filled when the existing correlation has found the job by the runner's name within the run. The join to `job_observations`, so that a job is counted once. |
| `minutes`, `period` | `INTEGER`, `TEXT` | Rounded up per job, as the spend view counts today. |
| `first_seen_at`, `last_seen_at` | `INTEGER NOT NULL` | |

Indexes: by `(scale_set_id, state)`; by `(period, repo_id)`; by `rest_job_id` where not null.

There is **no** column that says which runner was started "for" a job: none is.

### `scale_set_job_ids` (new)

The later ids of a job that was taken back and assigned again. `scale_set_id`, `alias` (the later id; primary key with `scale_set_id`), `message_job_id` (the row it belongs to), `seq` (the order they came in). `WITHOUT ROWID`. A new id is joined to a row of the same scale set, `run_id`, `display_name` and repository that is `taken_back`, the oldest first; to nothing where the run id is 0 (research.md R25.2). Removed with its scale set's jobs.

### `scale_set_events` (new)

`id`, `scale_set_id`, `at`, `type`, `by`, `detail` — created, session opened/lost/taken over, held and why, cleared, totals differ from the record, a job taken back, removed. Since 2027-01-01 (issue #299) two of them are read back, and not only shown: `taken_back`, whose detail names the job row (`job`) and whether a host had started a runner for it (`waited`: `runner` or `slot`; absent in events written before, which count as `slot`), and `take_backs_acknowledged` (the operator has seen the take-backs shown; `by` says who). From them and the job rows the row's "GitHub took it back" is worked out (`takeBackMark`); no column was added. No token in `detail`; the redaction guard covers the column.

### `runners` (extended)

| Column | Type | Meaning |
| --- | --- | --- |
| `scale_set_id` | `TEXT` null | Set for a runner started for a scale set. **The mark by which the allocation of standing runners, the REST removal of a registration and demand skip the row** (research.md R23.5). |

No `request_id`. The existing columns do the rest: `github_runner_id` (the id the one-job configuration call returned; matching against the REST listing is by name until the two ids are known to agree), `job_run_id` from `JobStarted` (the hint for the correlation), `job_id`, `job_conclusion` and the job's address from the correlation as today, `job_repo_id` and `job_repo_full_name` from `JobStarted`. One addition for the "For" column: `job_workflow`, `job_name` (from `JobStarted`; main's record keeps no job name).

### `job_observations` (unchanged)

Keeps serving every target, including one with a scale set (increment B keeps the observer running). The spend view sums `job_observations`; a `scale_set_jobs` row whose `rest_job_id` is in `job_observations` adds nothing to a sum, and one that is not (the observer was behind, or is off) is summed from its own times.

## State machines

### Job

```text
(JobAssigned first)  ─────────────▶ assigned ──JobStarted──▶ running ──JobCompleted──▶ completed
(JobAvailable first) ─take at once─▶ assigned
                                       │ JobCompleted(canceled), no runner named
                                       ▼
                                   taken_back ──JobAssigned again──▶ assigned   (take_backs + 1)
                                       │ nothing more within 24 h, or cancelled by its user
                                       ▼
                                      gone
assigned ── not in the totals after a new session, no JobStarted ─▶ gone
any ─────── repository outside the place ─────────────────────────▶ outside (and the scale set is held)
```

A job's state changes no runner's state. `taken_back` and `gone` cannot be told apart at the moment of the `canceled` message (GitHub took it back, or its user cancelled it; what Running Man can tell is whether a runner had been started for the job, and that is written with the event, not in the state); the row is `taken_back` and becomes `gone` when no new assignment has come within GitHub's limit, which the dashboard words as "taken back or cancelled".

### Scale set and session

In [contracts/scale-set-session.md](./contracts/scale-set-session.md) §1 and §2.

### A target's mode

```text
registration ⇄ beside ⇄ scale_set          registration ◀── scale_set  (back in one action)
```

## Derived values

### `planScaleSets` — `shared/scale-plan.ts` (pure)

```ts
interface PlanHost { hostId: string; order: number; free: number; busy: number }
interface PlanSet {
  id: string;
  accountId: number;
  order: number;                 // stable tie-break
  serving: boolean;              // listening, not held, account not paused, target mode beside or scale_set, a host of the kind in contact
  assigned: number;              // GitHub's last totalAssignedJobs for the set
  live: number;                  // runner rows of the set that are not ended
  owedSince: number | null;      // assignment time of the oldest job assigned and not started; else when the totals first showed it
  lastStartedAt: number | null;
  offeredSince: number | null;   // "in turns": since when it holds the offer
  // slice B2, all optional (absent: as before):
  reported?: number | null;      // the capacity standing at GitHub for it; null: none stands
  lastOfferedAt?: number | null; // when its last turn began
  offered?: number;              // free slots it was offered by the last plan
  knownWaiting?: boolean;        // a job of it was taken back since its last turn
}
interface PlanAccount { id: number; max: number | null; live: number }
interface PlanInput {
  hosts: PlanHost[]; sets: PlanSet[]; accounts: PlanAccount[]; now: number;
  offer: "one_at_a_time" | "all" | "turns" | "all_then_turns";  // the first is the default (owner, 2026-12-30)
  dwellMs: number;               // how long one scale set holds an offer nobody uses: the turn
  yieldInTurn?: boolean;         // SCALE_SET_YIELD=in_turn
  contendedSince: number | null; // when the pool was last full or a set was owed with no slot
}
interface Start { setId: string; hostId: string }
interface Plan {
  starts: Start[];                              // in order
  capacity: Record<string, number>;             // per set: what to report on its next poll
  offeredTo: Record<string, number>;            // per set: free slots offered (capacity − max(live, assigned)), for the dashboard and the next call
  contendedSince: number | null;                // carried into the next call
  waitingBecause: Record<string, "no_free_slot" | "account_max" | "no_host" | "paused" | "held" | null>;
  // slice B2:
  lastOfferedAt: Record<string, number | null>;
  offerState: Record<string, "on_offer" | "waiting_turn" | "owed" | "no_free_slot" | "account_max" | null>;
  sharedWith: Record<string, number>;           // other accounts with a serving scale set in this call
  yielded: string[];                            // sets whose assigned job is giving way (yieldInTurn)
}
function planScaleSets(input: PlanInput): Plan;
```

**Starts** (FR-019, FR-023 to FR-027): `owed = max(0, assigned − live)`. Rounds over serving sets with `owed > 0`: in a round each account under its maximum gets at most one start; accounts in the order of their oldest `owedSince`, then least recent `lastStartedAt`, then `order`; the host is the one with the most free slots, then fewest busy, then `order`. Stops when no slot is free or nobody is owed.

**Offer**, over the slots left free after the starts:

- `"one_at_a_time"` (default): on what GitHub was last sent. `exposure = max(0, reported − live)`. Slots owed to assigned jobs are kept back. If what is left is at least the number of sets that could use one, each is offered one and the rest goes round; otherwise a set holding an offer keeps it for `dwellMs`, then the next has it: a set known to wait first, then the one served longest ago. An offer is raised only out of `free − Σ max(exposure, kept)`, so a slot another set still stands promised is not given a second time. Σ exposure after the plan's numbers are sent ≤ free.
- `"all"`: every serving set is offered all of them.
- `"turns"`: each free slot is offered to one set: the set holding an offer keeps it until `dwellMs` has passed since `offeredSince` with nothing assigned, then the next set in the order least recent `lastStartedAt`, then `order`. No slot is offered to two sets.
- `"all_then_turns"`: `"all"` while `contendedSince` is null; `"turns"` from the moment no slot was free or a set was owed with none, until every serving set has held an offer once without using it.

A set that is owed and has no slot is offered nothing more; an account at its maximum is offered nothing.

**Capacity**: `serving ? min(max(live, assigned) + offered, room under the account's maximum) : live`. Never below `live`.

**Properties tested** (tables, and 10,000 fuzzed sequences per offer rule): starts never exceed free slots per host; `live + starts ≤ assigned` per set; no account above its maximum; an account that is owed is started for no later than the round after it is first owed; a set that is not serving gets no start and no offer; under `"turns"` the offers of a kind never sum to more than its free slots; `capacity ≥ live` always; deterministic.

### Slots of a host offering shared by both ways

`free` given to `planScaleSets` = the offering's allowance (`planCapacity`, unchanged) − every live runner in it, whichever way it was started. `allocate` (unchanged) receives the capacity less the slots scale-set runners hold, and never sees a row with `scale_set_id`. In increment B a start never displaces a standing runner: if standing runners fill an offering, a scale set beside them shows "no free slot" and the operator lowers a minimum. Displacing a standing idle runner above a target's minimum is increment C.

### An account's own runners can take a job now (FR-057)

At least one of its scale sets is `listening` and is offered a slot or has one free under its capacity.

## Dashboard snapshot (additions)

```ts
scaleSets: Array<{
  id: string; account: string; accountType: "User" | "Organization"; kind: string; name: string;
  runsOn: string;                       // the line to write
  mode: "beside" | "scale_set";         // of its target
  state: "listening" | "no_host" | "paused" | "connecting" | "taking_over" | "unreachable" | "held" | "removing";
  sentence: string; action: string | null;
  assigned: number; running: number;    // GitHub's totals
  waitingForRunner: number; oldestWaitingAt: number | null; waitingBecause: string | null;
  takenBack: number;                    // over the jobs now waiting
  capacityReported: number; offered: number;
  unseenNote: boolean;                  // true while the pool is full: "more may wait at GitHub; not shown to us"
  accountMax: number | null;
  totalsAt: number | null; sessionSince: number | null;
}>
```

Per target: `mode`, both `runs-on` lines and which are live. Per host offering: runners by way. Per runner (main's `jobFrom`): for a scale-set runner, the repository, workflow and job name from `JobStarted` and the run's address, the job's own address once found; while starting, the scale set's name.

## Spend view

Unchanged in increment B: `job_observations` and the billing readings, as today. `scale_set_jobs` is joined by `rest_job_id` and adds only jobs the observer does not have. A repository line is marked incomplete when a scale-set job of the period has `runner_assigned_at`, no `finished_at` and no conclusion from the correlation, older than GitHub's longest job time, or when the observer's own marks say so.

## Redacted evidence

The export adds scale sets as `scale-set-1 … n` with kind and state, jobs with ids replaced by their order, and no account, repository or name.
