# Contract: What Running Man Asks of GitHub

Additions to `GitHubPort` (`src/github/client.ts`) and to the credential store (`src/github/credentials.ts`). Every method has an implementation over GitHub's REST interface and one in the in-memory fake (`src/github/fake.ts`); tests use the fake by injection. Sources and confidence for each request are in [research.md](../research.md) R2–R6.

## Requests and the permission each needs

| Method | Request | Token | Permission | Confidence |
| --- | --- | --- | --- | --- |
| `variableAccess()` → `none \| read \| write` | none — read from the installation token's `permissions.actions_variables` | installation | — | key name: secondary (C-14) |
| `getVariable(repo, name)` → `{ value, updatedAt } \| null` | `GET /repos/{owner}/{repo}/actions/variables/{name}` (404 → `null`) | installation | Repository **Variables: read** | primary |
| `setVariable(repo, name, value)` | `PATCH …/variables/{name}`; on 404 `POST …/variables` | installation | Repository **Variables: write** | primary |
| `deleteVariable(repo, name)` | `DELETE …/variables/{name}` (404 = done) | installation | Repository **Variables: write** | primary |
| `listRuns(repo, { status \| createdSince })` | `GET /repos/{owner}/{repo}/actions/runs?status=…&created=…&per_page=…` | installation | Repository **Actions: read** (already held) | primary |
| `listRunJobs(repo, runId)` | `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs?per_page=100` | installation | Repository **Actions: read** | primary |
| `organizationBillingUsage(org, year, month)` | `GET /organizations/{org}/settings/billing/usage?year=&month=` | installation | Organization **Administration: read** (optional) | primary, contradicted (C-20) |
| `listInstallations()` | `GET /app/installations` | App JWT | — | primary |
| `getApp()` → `{ slug, owner, permissions }` | `GET /app` | App JWT | — | primary |
| `installationToken(installationId)` | `POST /app/installations/{id}/access_tokens` (existing, now per installation) | App JWT | — | primary |
| `listPrivateRepos(installationId)` | `GET /installation/repositories` (existing, now per accepted installation) | that installation | — | primary |

With a **supplied token** (not the App), through `src/usage/github-billing.ts`, not through `GitHubPort`:

| Request | For | Confidence |
| --- | --- | --- |
| `GET /users/{username}/settings/billing/usage?year=&month=` | a repository owned by a personal account | endpoint primary; which kind of token is accepted: unverified (C-21) |
| `GET /organizations/{org}/settings/billing/usage?year=&month=` | an organization that has not granted the App the optional permission | same |

## Requests Running Man never makes

Cancelling, re-running or deleting a workflow run or job; creating or changing workflows or files; anything on organization or environment variables; anything on secrets; registering, removing or changing runners other than its own (unchanged from 004); changing the App's registration (GitHub offers no interface for it); suspending or deleting an installation; creating or changing GitHub budgets.

A test asserts that the fake recorded none of the forbidden calls across the whole suite of this feature (SC-011).

## Behaviour required of every method

- **Typed failures**: `not_permitted` (403 that is not a rate limit, or the permission level is too low), `rate_limited` (the existing `isRateLimited`), `gone` (installation or repository), `unreachable` (network, timeout, 5xx). A caller never sees GitHub's message text.
- **Timeout**: the existing 20 seconds.
- **Request budget**: every request above except the App-JWT ones is charged to the 600-an-hour bucket (`src/core/request-budget.ts`) with a priority; a refused charge is a `skipped` result, not an error.
- **No value in logs**: variable values are logged as their length and derived state only; tokens never.

## The fake

- Variables per repository with `updatedAt`; a permission level (`none`, `read`, `write`) per installation; `changeOutside(name, value | null)`; a counter of every write and delete.
- Runs and jobs with `labels`, `status`, `created_at`, `started_at`, `completed_at`, `runner_id`, `runner_name`, `runner_group_name`; helpers `queueJob(labels)`, `assign(jobId, runner)`, `complete(jobId, at)`.
- Installations with `account`, `target_type`, `repository_selection`, `permissions`, `suspended`; the App's `owner` and requested `permissions`.
- Organization billing usage items per month; switches for `not_permitted` and `unreachable` per method.
- A log of every request, by method, for the request-budget and "never makes" tests.

## Added by 0.6.0: the availability heartbeat

Off unless an operator turns it on ([docs/availability-heartbeat.md](../../../docs/availability-heartbeat.md)). Three more methods on `GitHubPort`, each with the fake's counterpart:

| Method | Request | Token | Permission |
| --- | --- | --- | --- |
| `getDefaultBranch(repo)` | `GET /repos/{owner}/{repo}` | installation | Repository **Metadata: read** (already held) |
| `listWorkflowRuns(repo, file, { branch, status? })` | `GET /repos/{owner}/{repo}/actions/workflows/{file}/runs?branch=&status=&per_page=1` | installation | Repository **Actions: read** (already held) |
| `dispatchWorkflow(repo, file, ref)` | `POST /repos/{owner}/{repo}/actions/workflows/{file}/dispatches` | installation | Repository **Actions: write** (new, optional) |

`dispatchWorkflow` is the one exception to "creating or changing workflows or files" being out of reach: it starts a run of one workflow file, named by an operator and checked to be a plain file name. It answers GitHub's 422 as `not_dispatchable`. Cancelling, re-running, deleting, enabling and disabling stay in the list of requests Running Man never makes, although "Actions: write" would allow them. Each request is charged to the request budget with the priority `heartbeat`.

## Corrections made during implementation

1. `listInstallations` and `getApp` are on `GitHubPort` and delegate to the credential store, which holds the App's key and signs as the App; they are not installation-token requests.
2. Workflow runs are listed one page at a time (50 runs) and a run's jobs one page (100 jobs). A repository with more than 50 runs queued or in progress at once, or a run with more than 100 jobs, is observed incompletely, and is shown as such: each listing reports whether GitHub had more than the page holds (`truncated`, from `total_count`); a cut-short listing of a run's jobs moves "complete since" to that moment and marks observation as behind, and while it is behind the figures worked out from observed jobs are worded "incomplete", never "complete since". The availability card then counts fewer waiting jobs than GitHub holds. Following further pages within the request budget is deferred work.
