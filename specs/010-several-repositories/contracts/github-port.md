# Contract: What the Server Asks of GitHub (changes to 0.6.1's `GitHubPort` and `CredentialStore`)

**Research**: [../research.md](../research.md) R1, R2, R5. Endpoints and permissions are cited there with their sources and marks.

## Principles

- **As built (0.7.0)**: runner calls take `string | Place`. A bare repository name means the primary repository through its installation, exactly as 0.6.1 called it; every call for another target names its installation in a `Place`. Observation calls take the installation as an optional last argument. `CredentialStore.status()`, `slug()` and `installationId()` remain, meaning the primary repository's App and installation. This keeps the primary path byte-for-byte 0.6.1's; the table below is otherwise as designed.
- **Every call for a target names the installation it is made through.**
- **Runner calls name a place**, not a repository:

```ts
type Place =
  | { kind: "repository"; installationId: number; repoFullName: string }
  | { kind: "organization"; installationId: number; org: string; groupId: number };
```

- Failures are classes (`not_permitted`, `rate_limited`, `gone`, `unreachable`, with `credential: true` when it was the token), never GitHub's text — as since 006.
- The in-memory fake (`src/github/fake.ts`) implements every call below with organizations, groups, membership and per-installation failures, and refuses what GitHub is documented to refuse.

## `CredentialStore`

| Call | Change |
| --- | --- |
| `apps()` | New. Every stored App not removed: local id, GitHub id, slug, created as. Never the key. |
| `addApp(appId, slug, privateKey, created, by)` | Replaces `saveApp`. Inserts; never updates or deletes another App or any installation. Refuses a GitHub id already stored. |
| `removeApp(appRef, by)` | New. One transaction: key column emptied, row marked removed, its installations marked gone; cached tokens of those installations dropped. |
| `appRequest(appRef, path)` | Was implicit for the one App. Signs with that App's key. |
| `resolveInstallation(installationId)` | Tries each stored App; returns the App that knows it, or "none". |
| `listInstallations(appRef)`, `appInfo(appRef)` | Take the App. |
| `installationToken(installationId, narrow?)` | `installationId` is required. The App is the installation's `app_ref`. `narrow` requests a token limited to named permissions (used for runner and group calls). The cache key is the installation id plus the narrowing. |
| `tokenFor(installationId)` | As today, per installation. |
| `status()`, `slug()`, `installationId()`, `saveInstallation()`, `created()` | Kept for the primary repository's path (see "As built"). `saveInstallation` records the installation with its App and makes it the primary one. |
| `box` | Unchanged. |

## `GitHubPort` — runner calls (take a `Place`)

| Call | Repository place | Organization place | Permission |
| --- | --- | --- | --- |
| `generateJitConfig(place, { name, labels })` | `POST /repos/{o}/{r}/actions/runners/generate-jitconfig`, `runner_group_id: 1` | `POST /orgs/{org}/actions/runners/generate-jitconfig`, `runner_group_id: groupId` | Administration: write · Self-hosted runners: write |
| `listRunners(place)` | `GET /repos/{o}/{r}/actions/runners` | `GET /orgs/{org}/actions/runner-groups/{groupId}/runners` | Administration: read · Self-hosted runners: read |
| `getRunner(place, id)` | `GET /repos/…/runners/{id}` | `GET /orgs/{org}/actions/runners/{id}` | as above |
| `deleteRunner(place, id)`, `retireIdleRunner(place, id)` | `DELETE /repos/…/runners/{id}` | `DELETE /orgs/{org}/actions/runners/{id}` | write |
| `findRunnerId(place, name)` | by listing | by listing the group | read |

A listing that would be partial throws, as today: a partial list would read as "these registrations are gone".

## `GitHubPort` — runner groups (new; organization only)

| Call | Endpoint |
| --- | --- |
| `createRunnerGroup(installationId, org, { name, repositoryIds })` | `POST /orgs/{org}/actions/runner-groups` with `visibility: "selected"`, `allows_public_repositories: false`, `restricted_to_workflows: false` |
| `getRunnerGroup(installationId, org, groupId)` | `GET …/runner-groups/{id}` → `{ visibility, allowsPublic, restrictedToWorkflows, isDefault, inherited, name }`, or null on 404 |
| `listRunnerGroups(installationId, org)` | `GET …/runner-groups` — only to find whether a name is taken |
| `listRunnerGroupRepositories(installationId, org, groupId)` | `GET …/runner-groups/{id}/repositories` → ids; throws when partial |
| `setRunnerGroupRepositories(installationId, org, groupId, ids)` | `PUT …/runner-groups/{id}/repositories` (the whole list) |
| `restoreRunnerGroup(installationId, org, groupId)` | `PATCH …/runner-groups/{id}` with the expected settings |
| `deleteRunnerGroup(installationId, org, groupId)` | `DELETE …/runner-groups/{id}` |

The port offers no way to set `visibility: "all"` or `allows_public_repositories: true`: the parameters do not exist.

## `GitHubPort` — repository calls (gain the installation)

`listPrivateRepos(installationId)`, `getRepo(repoId, installationId)`, `checkRunnerAccess(place)`, `listRuns(installationId, repo, filter)`, `listRunJobs(installationId, repo, runId)`, `findJobsForRunners(installationId, repo, names, knownRunIds)`, `getVariable` / `setVariable` / `deleteVariable(installationId, repo, name)`, `variableAccess(installationId, options)`, `getDefaultBranch`, `listWorkflowRuns`, `dispatchWorkflow(installationId, repo, …)`, `organizationBillingUsage(installationId, org, year, month)`.

`checkRunnerAccess` for an organization place probes `GET …/runner-groups/{id}` and one run listing of a member; it reports `MISSING_ORG_RUNNERS` = `Organization permission “Self-hosted runners: Read and write”` when refused.

## Organization repositories and plan refusal

`listRepos(installationId)` lists every repository of an installation with its `private` flag (one listing answers for all of an installation's targets). `createRunnerGroup` answers `{ ok: false, failure: "not_permitted" | "gone" }` when GitHub refuses (403, 404 or 422): the caller falls back to repository-level targets for that organization.

## Requests left

Every answer's `x-ratelimit-limit`, `x-ratelimit-remaining` and `x-ratelimit-reset` are handed to a per-installation recorder (`core.limits`). `rateOf(installationId)` returns the last reading. Nothing is requested for this alone.

## Requests per installation (what the design may spend)

| Use | At most |
| --- | --- |
| Runner listing for reconciliation | 1 per tick (5 s) — 720 an hour — whatever the number of targets |
| Group reading | 2 per 60 s per organization target, plus 2 per launch when the last is older than 10 s |
| Installation repositories | 1 per 60 s |
| Launch | 1 registration (+ the above) |
| Observation, variable, heartbeat, billing, installations | the installation's budget: 1,500 an hour, 006's order of sacrifice |

## What is never sent

An App key; a token in a URL; a one-job configuration anywhere but the answer to the claiming worker; any write to a runner group whose id is not recorded; any write caused by an upgrade, a restart or a tick other than a registration, a withdrawal, and the member removal of FR-022.
