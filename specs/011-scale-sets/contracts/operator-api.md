# Contract: Operator API (changes to 0.8.1's)

All routes need the operator's session and the existing CSRF protection. Errors use the existing `{ error, message }` shape. No route returns a key, a token or a one-job configuration.

## Increment A (the spike)

None. The spike is a script and a module with tests; the served API does not change.

## Increment B *(re-planned 2026-12-30, research.md R23)*

Every route below answers `404` unless the server-wide setting `SCALE_SETS=true` is in the server's environment (a new, non-secret variable, documented with the others in `specs/002-first-arm64-job/contracts/env.md` when it is built). With it off, nothing of this feature is reachable or running.

### A target's mode

| Route | Does |
| --- | --- |
| `GET /api/targets/{id}/mode` | The mode (`registration`, `beside`, `scale_set`), both `runs-on` lines and which are live, and what a change would do. |
| `POST /api/targets/{id}/mode` `{ mode, confirm: true }` | Moves one target (an organization in increment B). To `beside`: allowed once a scale set exists for it; nothing else changes. To `scale_set`: no standing runner is registered for the target any more; idle ones are withdrawn, busy ones finish. To `registration` from either: its scale sets are given no new jobs, running jobs finish, sessions close, standing runners are registered again; the scale sets stay at GitHub until removed, and the answer says how many jobs GitHub has given them that have no runner, and that jobs still naming them will wait. The response lists what will happen and what a workflow must change (`runs-on`) before `confirm`. Refused: `not_an_organization` (until L-11), `no_scale_set`. |

### Scale sets

| Route | Does |
| --- | --- |
| `GET /api/scale-sets` | Every scale set: id, account, kind, name, the `runs-on` line to write, its target's mode, state with one sentence and one action ([scale-set-session.md](./scale-set-session.md) §1), GitHub's totals with when read, jobs assigned and waiting for a runner (count, oldest age, why, taken back how often), the capacity being reported and how much of it is an offer, live runners, the account's maximum, session since. |
| `POST /api/targets/{id}/scale-sets` `{ kind }` | Creates the scale set for that organization target and kind in the target's runner group. **The name is not given: it follows from the kind** (plan.md decision 9) and is the same in every organization; a `name` in the body is ignored. Refused: `kind_unsupported` (not an offering key, or its name would not fit), `name_is_host_label` (the name is a deployment or extra label of a host), *(`second_of_kind` was refused in slice B1; from slice B2 a second organization's scale set of a kind is created like the first, and they share the slots)*, `group_identity` (the Actions service does not know the runner group under the id REST gives), `no_runner_group`, `kind_unknown` (no paired host has ever offered it — allowed with `confirm: true`), `exists` (one per target and kind), `ceiling` (32), `not_an_organization` (until L-11), `not_permitted` with the permission to grant, `plan_refused`. Nothing is adopted: when a scale set of that name exists in the group that Running Man did not create, ours is recorded **without an id of GitHub's and held** (`name_in_use`), the answer is still 201 with the held scale set, and nothing is written at GitHub; `recreate` creates it once the other is gone and is refused `name_taken` until then. Creating it starts nothing: the target's mode decides whether it listens. |
| `DELETE /api/scale-sets/{id}` | Removal: no new jobs, running jobs finish, session closed, the scale set deleted at GitHub, the row kept as removed. Refused while GitHub counts jobs as assigned to it unless `force: true`, which says how many will wait at GitHub with nobody to take them. |
| `POST /api/scale-sets/{id}/recreate` `{ confirm: true }` | For a set held because it is gone, changed, or its name is in use: creates it again under the same name and records the new id. Without `confirm`: `confirm_required`. Refused: `not_held`, `runners_live`, `name_taken`. Never automatic. |
| `POST /api/scale-sets/{id}/clear` | Clears a hold that a person has looked at (`group_identity`, `outside_job`, `not_understood`, `removal_refused`); the guards are checked again before anything is started. Refused: `not_held`. |
| `POST /api/scale-sets/{id}/acknowledge` | *(2027-01-01, issue #299.)* Marks as seen what the row shows of jobs that were taken back while they waited and have not been given again: it is no longer shown, and who did so is written to the scale set's record. Asks nothing of GitHub and changes no job record. A job that waits now stays shown until it runs. Answers the snapshot. Refused: `nothing_to_acknowledge` (409), `scale_set_not_found`. |
| `GET /api/scale-sets/{id}/jobs?state=` | The job records: repository, workflow, job name, run, queued, assigned, started, finished, result, taken back how often, runner, host, and the job's own address once found. |

### Accounts

| Route | Does |
| --- | --- |
| `PATCH /api/accounts/{installationId}` `{ maxRunners: 1..64 \| null }` | The optional maximum of live runners for the account over all hosts and kinds, standing runners counted. At or above it nothing is offered to the account's scale sets and no runner is started for them; it never stops a running job, and it does not stop standing runners (their row's own maximum does). Answers `{ account: { id, max, live }, snapshot }`. Refused: `invalid_request` (not a whole number from 1 to 64 or null, or no `maxRunners`), `account_not_found`. Exists only with `SCALE_SETS`. *Pause (`paused`) is not built.* |

### Settings

| Route | Does |
| --- | --- |
| *(none)* | How a free slot is offered to several accounts is a setting of the server's environment, not of this API: `SCALE_SET_OFFER` (default `all`, the owner's decision of 2026-12-31; `one_at_a_time`, the decision of the day before, is the stricter option), `SCALE_SET_OFFER_TURN_SECONDS` (10), `SCALE_SET_YIELD` (`never`). See the environment contract. |

### Snapshot and spend

*(2027-01-01, issues #299 and #300: each scale set's `jobs` has `runningUnconfirmed` — how many of `running` are known from a busy runner while GitHub's `JobStarted` has not come; `jobs.waiting` no longer counts those; `jobs.noRunner` counts only jobs no host has started a runner for; `place.canAcknowledge` says whether the route above has something to mark.)* The dashboard snapshot gains `scaleSets` (the list above, without job records; each with `offer: { state: "on_offer" \| "waiting_turn" \| "owed" \| "no_free_slot" \| "account_max" \| null, sharedWith, line, givingWay }` — how it stands to the free slots, how many other organizations share them, and the words shown — and `accountLimit: { id, max, live }`), per target its `mode`, per host offering `scaleSetRunners` beside the existing counts, and per runner what the "For" column shows for a scale-set runner ([data-model.md](../data-model.md)). The spend view is unchanged in increment B: a scale-set job is in it through the job observer, once.

## Increment C

Displacing a standing idle runner above a target's minimum for a scale set's start; personal accounts if L-11 allows; several accounts sharing slots accepted live on two accounts. No new route is foreseen.

## Unchanged

Hosts, pairing, capacity, drain, resume, holds, Apps, served repositories, runner groups, the cloud switch, budgets, the heartbeat (which remains available only to accounts in registration mode).

## What no route does

Adopt or change a scale set Running Man did not create; create one for a public repository or in a group other than the target's; add a label to a scale set; return or accept a token; cancel a job; start a runner for a scale set whose guards fail; take, refuse or move a job.
