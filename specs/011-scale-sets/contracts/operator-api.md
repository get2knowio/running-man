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
| `POST /api/targets/{id}/scale-sets` `{ kind, name }` | Creates the scale set for that organization target and kind in the target's runner group. Refused: `name_invalid` (1–64 of `A-Za-z0-9._-`, not `self-hosted`, not a GitHub-hosted label, not an existing host label or extra label), `name_taken` (in that group, at GitHub or here), `kind_unknown` (no paired host has ever offered it — allowed with `confirm: true`), `exists` (one per target and kind), `ceiling` (32), `not_an_organization` (until L-11), `not_permitted` with the permission to grant, `plan_refused`. Nothing is adopted: a scale set of that name that Running Man did not create is `name_taken`. Creating it starts nothing: the target's mode decides whether it listens. |
| `DELETE /api/scale-sets/{id}` | Removal: no new jobs, running jobs finish, session closed, the scale set deleted at GitHub, the row kept as removed. Refused while GitHub counts jobs as assigned to it unless `force: true`, which says how many will wait at GitHub with nobody to take them. |
| `POST /api/scale-sets/{id}/recreate` | For a set held because it is gone or changed: creates it again under the same name and records the new id. Asks for confirmation; never automatic. |
| `GET /api/scale-sets/{id}/jobs?state=` | The job records: repository, workflow, job name, run, queued, assigned, started, finished, result, taken back how often, runner, host, and the job's own address once found. |

### Accounts

| Route | Does |
| --- | --- |
| `PATCH /api/accounts/{installationId}` `{ maxRunners: 1..64 \| null, paused: boolean }` | The optional maximum of live runners for the account over all hosts and kinds, and pause. A maximum below the live count stops starts and offers; it never stops a running job. |

### Settings

| Route | Does |
| --- | --- |
| the existing `PUT /api/settings`, two more members `{ scaleSetOffer: "all" \| "turns" \| "all_then_turns", scaleSetDwellSeconds }` | How a free slot is offered to several accounts (research.md R23.3). Without effect while each kind has one scale set. The default is the owner's decision after L-06 and L-08. |

### Snapshot and spend

The dashboard snapshot gains `scaleSets` (the list above, without job records), per target its `mode`, per host offering `scaleSetRunners` beside the existing counts, and per runner what the "For" column shows for a scale-set runner ([data-model.md](../data-model.md)). The spend view is unchanged in increment B: a scale-set job is in it through the job observer, once.

## Increment C

Displacing a standing idle runner above a target's minimum for a scale set's start; personal accounts if L-11 allows; several accounts sharing slots accepted live on two accounts. No new route is foreseen.

## Unchanged

Hosts, pairing, capacity, drain, resume, holds, Apps, served repositories, runner groups, the cloud switch, budgets, the heartbeat (which remains available only to accounts in registration mode).

## What no route does

Adopt or change a scale set Running Man did not create; create one for a public repository or in a group other than the target's; add a label to a scale set; return or accept a token; cancel a job; start a runner for a scale set whose guards fail; take, refuse or move a job.
