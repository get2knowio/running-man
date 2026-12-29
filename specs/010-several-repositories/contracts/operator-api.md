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
| `PUT /api/served-repositories` | Body `{ add?: Array<{ repoId, installationId }>, remove?: number[] }`. Adds and removes served repositories; creates, extends, shrinks and removes targets as FR-015 says. An organization's repositories go into its runner group when the permission is granted and GitHub lets the group be created; otherwise each is served at repository level and the answer says so (`fallback`: `permission_missing` or `group_refused`). **The request is decided whole before anything is written**, removals and additions alike: a refused request (any `4xx` below) changes nothing here and writes nothing to GitHub. Then GitHub is written to (a new group; one write of the members for each existing group the request changes) and everything is recorded in one transaction. If GitHub fails part of the way the answer is `502`, what GitHub had accepted is recorded (so the record never differs from GitHub) and the rest of the request is not applied. Answers `{ added, removed, snapshot }`. | `400 invalid_request` (shape; a repository both added and removed); `404 not_served` (a removal); `409 primary_repository` (removing it); `409 no_primary_repository` (nothing connected yet); `409 already_served` (through another installation); `404 unknown_installation`, `404 unknown_repository`; `422 repo_not_private`; `409 target_held` (the organization's group is held, or could not be confirmed as written); `409 too_many_repositories` (50), `409 too_many_targets` (16); `502 github_unavailable` |
| `GET /api/targets/:id` | *Not built in 0.7.0* (tasks.md deferred items 15 and 19): a target is read from `GET /api/state` (`targets`). | |
| `DELETE /api/github/apps/:appRef` | (see above) | |
| `PUT /api/targets/:id` | Body any of `{ min, max, paused }`: `min` 0–8, `max` 1–8 or `null`, `max ≥ min` when both are set. Answers the snapshot. | `400 invalid_request`; `404 unknown_target` (none, or removed); `409 target_removing` (its last repository is no longer served and it is on its way out: nothing about it is changed) |
| `POST /api/targets/:id/group/restore` | Puts the runner group back as expected, or creates it anew when missing; reads back. | `404 unknown_target`; `409 not_held`; `409 not_a_group` (a repository's target); `409 permission_missing` / `group_refused` (GitHub does not let the group be created anew); `502 github_unavailable` |
| `POST /api/targets/:id/group/move` | *0.8.2.* Moves the organization's repositories that are served on their own, the one of this target among them, into the organization's runner group, creating it if there is none ([targets.md](./targets.md) §6). Answers `{ added, removed, moved: Array<{ repoId, fullName, targetId, from }>, refused, snapshot }`: `targetId` is the group's target, `from` the target the repository had. | `404 unknown_target`; `409 already_in_group`, `target_removing` (also while the organization's earlier group is still being removed), `target_paused`, `not_an_organization`, `nothing_to_move`, `permission_missing`, `group_refused`, `target_held`; `502 github_unavailable` |
| `PUT /api/github/repo` | Sets the **primary repository**. With several served repositories `{ repoId }` must be one of them and nothing is drained. While at most one repository is served it keeps its 0.6.x meaning: it connects the first repository, or replaces the only one (the pool drained, as before). Keeps 0.6.1's refusal when the repository being left is not on own runners (`cloud_switch_on`, `cloud_state_unknown`, `leaveVariable`). | `409 not_served` |

`GET /api/state` gains `apps`, `targets`, `served` ([data-model.md](../data-model.md)). From 0.8.2 a target may carry `groupMove` (see the move above) and, while it is being removed after its repository moved, `was: { repository, movedToGroup }`. `GET /api/cloud/spend` gains `ownRunners.byRepository` and `byAccount`.

### Unchanged in A

Every host, capacity, offering, runner, pairing, heartbeat and cloud route. Capacity routes still take a host and an offering only: no target appears in them.

## Increment B

`GET /api/cloud` lists a state per repository. `PUT /api/cloud/switch` takes `{ scope: { repoId } | { targetId } | "all", … }` and answers one outcome per repository. `PUT /api/cloud/switch-back` likewise. `PUT /api/heartbeat` takes `repoId`. `PUT /api/github/repo` is removed.

## Increment D

`PUT /api/targets/:id` accepts `hosts: string[] | null` and `extraLabels: string[]`.

## What no route does

Creates a runner; names a runner group id from the request; opens a group to all repositories or to public ones; serves a public repository; returns or accepts an App key outside the manifest exchange with GitHub.
