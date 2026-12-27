# Contract: Operator API (changes to 0.6.1's)

Every route needs a signed-in operator, as today. Errors are `{ error, message, … }`. Nothing here returns a key, a token or a one-job configuration.

## Increment A

### GitHub Apps

| Route | Does | Refusals |
| --- | --- | --- |
| `GET /github-app/new?owner=<org>` | Starts the manifest flow for a **further** App; `owner` empty = the signed-in GitHub account. Permissions requested follow the owner (FR-012). Allowed while runners run. | `400 invalid_request` (owner); `409 app_ceiling` (8) |
| `GET /github-app/created` | Stores the new App. Bound to the flow that started it. Touches no other App. | `400 invalid_state`; `409 app_exists` (same GitHub id) |
| `GET /github-app/install?app=<appRef>` | Sends the operator to GitHub to install that App. | `404 unknown_app` |
| `GET /github-app/installed` | Records the installation against the App that knows it; accepted by the operator who started it. | `400 invalid_state`; `502 github_unavailable` |
| `GET /api/github/apps` | Apps with their installations and, per installation, permissions granted against needed **by use**. | — |
| `DELETE /api/github/apps/:appRef` | Removes an App nothing uses; erases its key. Answers with the address of its settings at GitHub. | `409 app_in_use` with the targets; `404 unknown_app` |
| `POST /api/github/installations/:id/accept` | As 0.6.1. | |

`GET /github-app/new?recreate=1` no longer exists: `410 gone` with a message pointing at "add" and "remove". `GET /github-app/new?add=1&owner=<org>` starts a further App while one exists; without `add` and with an App stored and not installed it continues that App's installation, as in 0.6.1.

### Served repositories and targets

| Route | Does | Refusals |
| --- | --- | --- |
| `GET /api/github/repos` | Every private repository of every accepted installation: `{ id, fullName, account, accountType, appId, installationId, servedBy: targetId \| null, registration: "organization" \| "repository" \| null, canServe: { organization: boolean, repository: boolean }, missing: string[] }`. | — |
| `PUT /api/served-repositories` | Body `{ add?: Array<{ repoId, installationId, registration? }>, remove?: number[] }`. Adds and removes served repositories; creates, extends, shrinks and removes targets as FR-015 says. `registration` defaults to `organization` when the account is an organization and the permission is granted, else `repository`. When GitHub refuses to create the group, the repository is served at repository level and the answer says so (`fallback`). Answers the snapshot. | `409 repo_not_private`; `409 already_served` (through another installation); `409 permission_missing` with `missing` (neither kind of registration is possible); `409 served_ceiling`, `target_ceiling`; `502 github_unavailable` |
| `GET /api/targets/:id` | The target in full: view, group as last read, events. | `404 target_not_found` |
| `DELETE /api/github/apps/:appRef` | (see above) | |
| `PUT /api/targets/:id` | Body any of `{ min, max, paused }`: `min` 0–8, `max` 1–8 or `null`, `max ≥ min` when both are set. | `400 invalid_request`; `409 target_removing` |
| `POST /api/targets/:id/group/restore` | Puts the runner group back as expected, or creates it anew when missing; reads back. | `409 not_held`; `409 not_organization`; `502 github_unavailable` |
| `PUT /api/github/repo` | Sets the **primary repository**. With several served repositories `{ repoId }` must be one of them and nothing is drained. While at most one repository is served it keeps its 0.6.x meaning: it connects the first repository, or replaces the only one (the pool drained, as before). Keeps 0.6.1's refusal when the repository being left is not on own runners (`cloud_switch_on`, `cloud_state_unknown`, `leaveVariable`). | `409 not_served` |

`GET /api/state` gains `apps`, `targets`, `served` ([data-model.md](../data-model.md)). `GET /api/cloud/spend` gains `ownRunners.byRepository` and `byAccount`.

### Unchanged in A

Every host, capacity, offering, runner, pairing, heartbeat and cloud route. Capacity routes still take a host and an offering only: no target appears in them.

## Increment B

`GET /api/cloud` lists a state per repository. `PUT /api/cloud/switch` takes `{ scope: { repoId } | { targetId } | "all", … }` and answers one outcome per repository. `PUT /api/cloud/switch-back` likewise. `PUT /api/heartbeat` takes `repoId`. `PUT /api/github/repo` is removed.

## Increment D

`PUT /api/targets/:id` accepts `hosts: string[] | null` and `extraLabels: string[]`.

## What no route does

Creates a runner; names a runner group id from the request; opens a group to all repositories or to public ones; serves a public repository; returns or accepts an App key outside the manifest exchange with GitHub.
