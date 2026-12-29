# Contract: operator API

Delta against 0.8.3 (`specs/010-several-repositories/contracts/operator-api.md` and
`specs/006-cloud-runners/contracts/`). Everything not named is unchanged. Authentication, error
shape and the event stream are as they are.

A **scope** is `all`, `account:<login>` or `repository:<owner>/<name>`. Where a route takes one and
none is sent, it is `all`, except where said.

## Increment A

| Route | Change |
| --- | --- |
| `GET /api/state` | Gains `landscape`; see snapshot.md |
| `PUT /api/served-repositories` | No longer answers `409 no_primary_repository`: with nothing served yet, the first repository added is served as any other (and, internally, becomes the first repository). The drain rule of `PUT /api/github/repo` does not apply: nothing is being replaced |
| `GET /api/github/repos` | `primary` is no longer sent |
| `GET /api/github/apps` | `primary` is no longer sent; an App is removable when `targets === 0` |
| `PUT /api/github/repo` | **Deprecated.** Kept for one release with its present behaviour for callers of 0.8.x; the page does not call it. Its texts no longer say "primary" |
| error texts | `primary_repository` (409, unticking it) keeps its code until F and reads: "Other features still act on this repository alone (the cloud switch and the heartbeat). Stop serving it last." |

## Increment B

| Route | Change |
| --- | --- |
| `GET /api/cloud` | `unservedJobs[]` and `notRouted[]` cover every served repository; each entry gains `repository: string`. `availability.waiting` likewise. `observation` becomes `{ repositories: Array<{ repository, completeSince, behindSince }>, installations: Array<{ account, requestsThisHour, requestsLimit }> }` with the former fields kept for the first repository for one release |
| `GET /api/cloud/spend` | `destinations[].estimate` and `figure` count every served repository; added `destinations[].observedByRepository: Array<{ repository, jobs, minutes, valueMicros }>`. `ownRunners.jobs`, `minutes`, `savingMicros`, `byHost` are of every repository; `ownRunners.all` stays as the breakdown. `repository` (one name) is sent as null when several are counted. Optional `?scope=` narrows the breakdowns, never the totals' meaning: a scoped answer says `scope` |

## Increment C

| Route | Change |
| --- | --- |
| `GET /api/cloud` | Added `places[]` (each: `id`, `kind`, `account`, `repository`, `writtenByUs`, `access`, `state`, `readingAt`, `stale`, `error`, `pending`, `switchBack`, `changedOutside`) and `repositories[]` (each: `repository`, `account`, `state`, `destination`, `from`, `placeId`, `overridesOrganization: boolean`). `repository`, `state`, `pendingDetail`, `switchBackDetail` (the single ones) are sent only when there is one place |
| `POST /api/cloud/refresh` | Body `{ scope? }`. Reads every place in scope, each within its installation's allowance; answers the view |
| `PUT /api/cloud/switch` | Body gains `scope`. Answers `200` with `outcomes: Array<{ placeId, repository \| account, outcome: "confirmed" \| "unconfirmed" \| "refused" \| "already", reason? }>` and the view. `207`-style partial success is expressed in `outcomes`, never as an error for the whole. The confirmations of 006 (`confirm`, `shownReadingAt`) apply per place: a place whose reading is newer than the one shown is not written and is answered `refused: reading_changed` |
| `PUT /api/cloud/switch` with `scope: repository:<…>` for a repository of a grouped organization | Writes the repository's own variable (an override). Body `{ follow: true }` deletes it instead |
| `PUT /api/cloud/switch-back` | Body gains `scope`; sets or clears the time on every place in scope that is not on own runners |
| `POST /api/cloud/places/:id/adopt` | The operator says a variable Running Man did not write may be managed. Records who and when |
| `POST /api/targets/:id/variable/move` | For an organization switched one by one whose permission is now granted: creates the organization variable limited to the group's repositories with the state the repositories agree on (refused with `409 states_differ` when they do not), reads it back, then deletes the repositories' variables Running Man wrote. Never done by itself |
| `PUT /api/served-repositories` | Removing a repository whose state is not own runners answers `409 cloud_switch_on` unless `leaveVariable: true`, as `PUT /api/github/repo` does today |
| `GET /api/cloud/evidence` | One record per place; names withheld as today |

GitHub port (server side only): `getOrgVariable`, `setOrgVariable(visibility: selected, repositoryIds)`,
`deleteOrgVariable`, `orgVariableAccess`, beside the repository ones. Tokens stay on the server.

## Increment D

| Route | Change |
| --- | --- |
| `GET /api/cloud/spend` | Added `accounts[]`: `account`, `accountType`, `via`, `figure` per destination, `budgetMicros`, `budgetLeftMicros`, `allowance`, `failure`, `coversWholeAccount: boolean`. `total` is their sum. `budgets[]` entries may have `budget: "account:<login>"` |
| `PUT /api/cloud/accounts/:login/usage` | As `PUT /api/cloud/github-usage` today, for one account: `{ via, token?, excludedSkus? }`. The token is tried once, sealed, never returned |
| `PUT /api/cloud/accounts/:login/budget` | `{ budgetMicros \| null, included? }` |
| `PUT /api/cloud/github-usage` | **Deprecated**: acts on the account that owns the first repository, for one release |
| `PUT /api/cloud/budget` | Unchanged: the overall budget, thresholds and action |
| `POST /api/cloud/destinations/:id/readings` | Body gains `account` (required when several accounts are served) |

## Increment E

| Route | Change |
| --- | --- |
| `GET /api/cloud` | Added `heartbeats[]`: `repository`, `setting`, and the state fields of today's `heartbeat` view |
| `PUT /api/heartbeat` | Body gains `repository` (`<owner>/<name>`), required when several are served |
| `POST /api/heartbeat/retry` | Body gains `repository` |

## Increment F

| Route | Change |
| --- | --- |
| `GET /api/state` | The deprecated fields of A are no longer sent |
| `PUT /api/github/repo` | Removed: `410 gone`, with where to go instead |
| `PUT /api/served-repositories` | Any repository can be removed; `409 primary_repository` no longer exists |

## Worker API

Unchanged by every increment. A host is never told a repository, an account or a scope.
