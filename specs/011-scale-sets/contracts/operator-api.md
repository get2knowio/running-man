# Contract: Operator API (changes to 0.8.1's)

All routes need the operator's session and the existing CSRF protection. Errors use the existing `{ error, message }` shape. No route returns a key, a token or a one-job configuration.

## Increment A (the spike)

None. The spike is a script and a module with tests; the served API does not change.

## Increment B

### Scale sets

| Route | Does |
| --- | --- |
| `GET /api/scale-sets` | Every scale set: id, account, kind, name, the `runs-on` line to write, state with one sentence and one action ([scale-set-session.md](./scale-set-session.md) §1), statistics with when read, waiting jobs (count, oldest age, why they wait), live runners, the account's maximum, session since. |
| `POST /api/accounts/{installationId}/scale-sets` `{ kind, name }` | Creates the scale set for that account and kind: in an organization, one in the target's runner group; for a personal account, one per served repository. Refused: `name_invalid` (1–64 of `A-Za-z0-9._-`, not `self-hosted`, not a GitHub-hosted label, not an existing host label or extra label), `name_taken` (in that group, at GitHub or here), `kind_unknown` (no paired host has ever offered it — allowed with `confirm: true`), `account_not_in_scale_set_mode`, `ceiling` (32), `not_permitted` with the permission to grant, `plan_refused`. Nothing is adopted: a scale set of that name that Running Man did not create is `name_taken`. |
| `DELETE /api/scale-sets/{id}` | Removal: capacity 0, no new grants, running jobs finish, session closed, the scale set deleted at GitHub, the row kept as removed. Refused while jobs are waiting unless `force: true`, which says how many jobs will wait at GitHub with nobody to take them. |
| `POST /api/scale-sets/{id}/recreate` | For a set held because it is gone or changed: creates it again under the same name and records the new id. Asks for confirmation; never automatic. |
| `GET /api/scale-sets/{id}/jobs?state=` | The job records: repository, run, job, queued, assigned, started, finished, result, runner, host. |

### Accounts

| Route | Does |
| --- | --- |
| `PATCH /api/accounts/{installationId}` `{ maxRunners: 1..64 \| null, paused: boolean }` | The optional maximum of live runners for the account over all hosts and kinds, and pause. A maximum below the live count stops grants; it never stops a running job. |

### Snapshot and spend

The dashboard snapshot gains `scaleSets` (the list above, without job records) and, per host offering, `scaleSetRunners` beside the existing counts. The spend view's per-repository, per-account and total figures include scale-set jobs; each line says which of the two ways its figures come from when both contributed in the month.

## Increment C

| Route | Does |
| --- | --- |
| `POST /api/accounts/{installationId}/mode` `{ mode: "scale_set" \| "registration", confirm: true }` | Moves one account. To `scale_set`: its targets stop registering standing runners; idle ones are withdrawn, busy ones finish; scale sets can then be created. To `registration`: every scale set of the account goes to capacity 0, running jobs finish, sessions close (the scale sets stay at GitHub until removed, and the answer says that jobs still naming them will wait); standing runners are registered again. Refused while another account is mid-move. The response lists what will happen and what a workflow must change (`runs-on`). |
| `GET /api/accounts/{installationId}/mode` | The mode, a move in progress with what it is waiting for, and the `runs-on` lines for both ways. |

## Unchanged

Hosts, pairing, capacity, drain, resume, holds, Apps, served repositories, runner groups, the cloud switch, budgets, the heartbeat (which remains available only to accounts in registration mode).

## What no route does

Adopt or change a scale set Running Man did not create; create one for a public repository or in a group other than the target's; add a label to a scale set; return or accept a token; cancel a job; start a runner for an account whose guards fail.
