# Research: Several Repositories Across Several Accounts

> **Revised 2026-12-27 to the owner's decisions** (spec.md, Clarifications): runner groups for organizations — yes (R2 stands as decided); capacity is one pool allocated by demand with a standing minimum (R3 rewritten; where R2's comparison of models speaks of "shares", read R3's allocation); the organization permission is added to the existing App (R1's "permissions follow the owner" applies to *new* Apps, and a new organization App keeps repository Administration so that the repository-level fallback works; narrowing is deferred, R12 item 10); public repositories never, an override deferred (R12 item 9).

**Date**: 2026-12-27 · **Spec**: [spec.md](./spec.md)

This research was done **before** the design was fixed; the decisions in [plan.md](./plan.md), [data-model.md](./data-model.md) and [contracts/](./contracts/) follow from it.

## Sources and how far each can be trusted

| Tag | Source | How it was read |
| --- | --- | --- |
| **[code]** | This repository at `bf53ab3` (`main`, release 0.6.1, migration 8). Anchors are `file:line` at that commit. | Read directly. |
| **[spec]** | `specs/006-cloud-runners/`, `specs/008-runner-host-pool/` in this repository; `specs/009-host-setup/` on branch `claude/modest-rubin-z0lev0` (unmerged). | Read directly, read-only. |
| **[api]** | GitHub's published OpenAPI description: `github/rest-api-description`, branch `main` at `969698b`, `descriptions/api.github.com/api.github.com.json` (version 1.1.4). | Fetched from `raw.githubusercontent.com` on 2026-12-27 and queried. |
| **[perm]** | `github/docs`, branch `main`, `src/github-apps/data/fpt-2022-11-28/server-to-server-permissions.json`: which App permission each endpoint needs for an installation token. | Fetched from `raw.githubusercontent.com` on 2026-12-27 and queried. |
| **[docs]** | `github/docs`, branch `main`, the Markdown sources named at each fact (under `content/` and `data/reusables/`). | Fetched from `raw.githubusercontent.com` on 2026-12-27 (`docs.github.com` cannot be reached from here). |
| **[issue]** | Issue #48 of this repository. | Read through the API, read-only. |

Every fact carries one of three marks:

- **primary** — stated by GitHub's own description or documentation source, or read in this repository's code.
- **secondary** — inferred from primary statements without being stated.
- **unverified** — could not be confirmed from any source that could be read, or the sources disagree. Never relied on without a fallback, and always has a row in the acceptance report.

Nothing here was **tried**. No GitHub App, organization or runner was available. Every behaviour the design depends on carries **LIVE VALIDATION PENDING** until an acceptance run says otherwise.

## R0 — What this feature stands on: where "one" lives in the code

| What | Where | What it assumes |
| --- | --- | --- |
| One App | `github_app` table with `CHECK (id = 1)` (`src/db/schema.ts:27`); `saveApp` is an upsert on `id = 1` that also deletes every row of `github_installations` (`src/github/credentials.ts:167-186`) | Creating an App **replaces** the stored one and forgets its installations. This is the loss the owner met. |
| One installation "in use" | `github_app.installation_id`; `installationToken(installationId?)` defaults to it (`credentials.ts:248`) | The token cache is already keyed by installation id (`credentials.ts:103`); only the default is singular. |
| The key at rest | `createSecretBox`: AES-256-GCM, key = SHA-256 of `APP_SECRET`, 12-byte nonce, stored as base64url `nonce ‖ tag ‖ ciphertext` (`credentials.ts:54-70`); the same box seals the billing token and usage credentials | Nothing about the box is singular. **Kept exactly.** |
| One repository | `settings.repo_id`, `settings.repo_full_name` (`schema.ts:47`); `connectedRepo` (`src/core/cloud-switch.ts:83`); `launchRunner` reads it (`src/core/start.ts:24`) | Every runner is launched for it. |
| Runners remember their repository | `runners.repo_id`, `runners.repo_full_name`, both `NOT NULL` (`schema.ts:86`); `repoName(core, runner)` (`src/core/lifecycle.ts:29`) | Already per runner: the reconciler lists GitHub **per repository of the active runners** (`src/core/reconciler.ts`, `pass()`), not per setting. Several repositories were half-anticipated. |
| Registration | `generateJitConfig(repoFullName, …)` → `POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig` with `runner_group_id: 1` (`src/github/client.ts`, `DEFAULT_RUNNER_GROUP_ID`) | Repository level only. |
| Access | `createAccessMonitor`: one cached answer for the selected repository (`src/core/access.ts`); `repositoryRefusal` before every registration (`src/core/claim.ts:22`) | One answer for the pool. |
| Observation | `observeJobs` for `connectedRepo` (`src/core/job-observer.ts`); `job_observations.repo_id` exists; observer cursors are three columns of the single `cloud_settings` row | Data is per repository; the loop and cursors are not. |
| Request budget | 600 requests an hour for everything 006 does (`src/core/request-budget.ts`); the reconciler's own requests are outside it | One budget, although GitHub limits per installation. |
| Switch, budgets, heartbeat | single `cloud_settings` row; heartbeat setting keyed by `repoId` in the change record (`src/db/heartbeat.ts`) | One repository. |
| Capacity | `capacity (host_id, offering)`; `planCapacity`, `allocate` (`shared/capacity.ts`) | Per host and offering — no repository in it. **Kept.** |
| Worker | `StartRunner` carries id, name, launch id, image, labels, offering (`shared/protocol.ts:305`); the worker passes the claimed configuration to the container and never parses it (`worker/loop.ts:436-460`) | The worker has never known the repository. |

**Finding.** The pool, the worker and most stored data are already indifferent to *which* repository a runner is for. The singular parts are: the App row, the default installation, the settings row, the access monitor, the observer loop, and the cloud panel. The hard part is not storage; it is that a runner is registered for one place before any job exists (R2).

## R1 — Several Apps

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 1.1 | A private GitHub App "can only be installed on the account that owns the app"; a public one can be installed by any user. | primary | [docs] `content/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private.md` |
| 1.2 | An App authenticates as itself with a signed token naming its id; `GET /app`, `GET /app/installations`, `POST /app/installations/{id}/access_tokens` answer for that App only. | primary | [api]; [code] `credentials.ts:116-139` |
| 1.3 | An installation's token can be narrowed to named repositories and permissions when it is requested (`repositories`, `repository_ids`, `permissions`). | primary | [api] request body of `POST /app/installations/{installation_id}/access_tokens` |
| 1.4 | The permission names an App can hold include `administration`, `organization_self_hosted_runners` and `organization_administration`. | primary | [api] schema `app-permissions` |
| 1.5 | The manifest flow accepts `organization_self_hosted_runners` in `default_permissions`. | secondary | inferred from 1.4; the manifest conversion was not exercised |

**Decision — storage.** A table `github_apps`, one row per App, replaces the single row. Each row holds what the single row holds, plus a local id, the owner as GitHub reports it, and who added it. The key column is sealed by the same `SecretBox`, in the same format; the migration moves the sealed value as it is (no opening, no re-sealing) and empties the old row, so the key exists once ([data-model.md](./data-model.md)). `github_installations` gains the App it belongs to.

**Decision — credentials.** `CredentialStore` takes the App from the installation: `installationToken(installationId)` looks up the installation's App and signs with that App's key. There is no default installation any more; every caller names one. The in-memory token cache stays keyed by installation id. `listInstallations` and `appInfo` take an App.

**Decision — adding.** `GET /github-app/new?owner=<org>` always **adds**. The state cookie carries a random flow id; the server remembers, for ten minutes and in memory, what that flow asked for (owner, public or not); `/created` stores a new row and never touches another. `/installed` resolves the installation with the credentials of each stored App in turn until one knows it — an installation of an App that is not stored is found by none (1.2) — and records it against that App. The `?recreate=1` path of 0.6.1 goes: an App that lacks permissions is fixed at GitHub, or replaced by adding a new App and removing the old one.

**Decision — which App serves a repository.** The one whose accepted installation lists it. When two stored Apps both do, the first through which the operator served it; the other is refused for that repository until it is released (spec clarification). One organization target per organization, so one App per organization in practice.

**Decision — permissions follow the owner.** A new App for an organization asks for `organization_self_hosted_runners: write`, `actions: read`, `actions_variables: write`, `metadata: read` — and **not** `administration: write`. A new App for a personal account asks for what 0.6.1 asks (`administration: write`, `actions: read`, `actions_variables: write`, `metadata: read`). An existing organization App keeps `administration` and needs the organization permission added and approved; the existing comparison of granted against needed (`comparePermissions`, `shared/cloud.ts`) gains a "by use" dimension: what an installation needs depends on the targets it serves.

**Decision — removing.** Refused while a target uses the App. Otherwise: the key column is overwritten with an empty value and the row marked removed in one transaction; cached tokens of its installations are dropped; its installations are marked gone. The row stays for the record (who, when), without the key. The dashboard then gives the address of the App's settings at GitHub, because only its owner can delete the registration there.

**Alternatives considered.**
- *One public App installed on every account* — rejected by the owner: anyone can install it. Running Man's acceptance step (006) limits the harm but does not remove it.
- *A personal access token for the second account* — rejected: a long-lived user credential with far wider reach than an installation; not revocable per installation.
- *One Running Man per account* — works today and is what issue #48 calls the cost of the gap: two dashboards, and hosts cannot be shared (a worker pairs with one server).
- *Re-sealing keys under a per-App key* — rejected: no gain over the existing box, and a migration that must open every key.

## R2 — Several repositories: where a runner is registered (the central problem)

A just-in-time runner is created for **one place** before any job exists, and GitHub hands it only jobs that may use that place. The places GitHub offers:

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 2.1 | `POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig` — body `name`, `runner_group_id`, `labels` (1–100), `work_folder`; answers 201, 404, 409, 422. Enabled for GitHub Apps. | primary | [api] |
| 2.2 | It needs **Repository "Administration": write**. | primary | [perm] entry `administration` |
| 2.3 | `POST /orgs/{org}/actions/runners/generate-jitconfig` — the same body and answers. Enabled for GitHub Apps; not limited to GitHub Enterprise Cloud (`githubCloudOnly: false`). | primary | [api] |
| 2.4 | It needs **Organization "Self-hosted runners": write** (`organization_self_hosted_runners`) and nothing else. | primary | [perm] |
| 2.5 | Runner groups have an API on github.com: `GET/POST /orgs/{org}/actions/runner-groups`, `GET/PATCH/DELETE …/{runner_group_id}`, `GET/PUT …/{id}/repositories`, `PUT/DELETE …/{id}/repositories/{repository_id}`, `GET …/{id}/runners`. All `githubCloudOnly: false`, all enabled for GitHub Apps. | primary | [api] |
| 2.6 | All of them need Organization "Self-hosted runners" (read for GET, write otherwise). The two single-repository forms (`PUT`/`DELETE …/repositories/{repository_id}`) are marked as needing **additional permissions**, not named in the data; the whole-list form `PUT …/repositories` is not. | primary | [perm] |
| 2.7 | Creating a group takes `name`, `visibility` (`selected`, `all`, `private`; default `all`), `selected_repository_ids`, `allows_public_repositories` (default `false`), `restricted_to_workflows`, `selected_workflows`. | primary | [api] |
| 2.8 | A group object reports `id`, `name`, `visibility`, `default`, `inherited`, `allows_public_repositories`, `restricted_to_workflows`, `selected_workflows`. | primary | [api] schema `runner-groups-org` |
| 2.9 | "Runner groups are used to collect sets of runners and create a security boundary around them." "For security reasons, public repositories can't use runners in a runner group by default." | primary | [docs] `data/reusables/actions/about-runner-groups.md`, `data/reusables/actions/self-hosted-runner-public-repo-access.md` |
| 2.10 | "All organizations have a single default runner group." Runners are added to it unless a group is named. | primary | [docs] `data/reusables/actions/creating-a-runner-group-for-an-organization.md` |
| 2.11 | **Which plans may create further groups: the documents disagree.** The how-to's header says "Enterprise accounts, organizations owned by enterprise accounts, and organizations using GitHub Team or GitHub Free plans can create and manage additional runner groups". The procedure it includes says "Organization owners using the GitHub Team plan can create additional organization-level runner groups", and the concept text says "organizations using the Team plan can use runner groups". | **unverified** | [docs] `content/actions/how-tos/manage-runners/self-hosted-runners/manage-access.md` against the two reusables above |
| 2.12 | There is no runner endpoint for a personal account: the description has runner paths under `/repos`, `/orgs` and `/enterprises` only. A personal account's runners are repository-level. | primary (by absence) | [api] |
| 2.13 | GitHub assigns a queued job to an online, idle runner "that matches the job's `runs-on` labels and groups"; if none, the job stays queued up to 24 hours. | primary | [docs] `content/actions/reference/runners/self-hosted-runners.md` "Routing precedence" |
| 2.14 | Limits: 1,500 runner registrations per 5 minutes per repository, organization or enterprise; 10,000 runners per group. | primary | [docs] `content/actions/reference/limits.md` |
| 2.15 | A job reports `runner_id`, `runner_name`, `runner_group_id`, `runner_group_name`. | primary | [api] schema `job` |
| 2.16 | There is no organization-wide listing of workflow runs or jobs: runs are listed per repository only. | primary (by absence) | [api] |
| 2.17 | That a just-in-time runner registered in a `selected` group is offered jobs of the selected repositories **only**. | secondary | follows from 2.9 and 2.13; never observed |
| 2.18 | That the id a job reports as `runner_id` is the id the organization-level registration returned, and whether ids are unique across repository-level and organization-level runners. | **unverified** | not stated anywhere read |
| 2.19 | That removing an organization-level runner that is running a job is refused with 422, as the code assumes for repository level (`client.ts`, `retireIdleRunner`, itself marked "verify in the live run"). | **unverified** | not stated |
| 2.20 | That an App with only the organization permission (no repository "Administration") can register organization runners used by private repositories. | secondary | 2.4 says so for installation tokens; the endpoint's prose speaks of "admin access to the organization"; not exercised |

### The three models

| | (a) Repository level, runners apportioned per repository | (b) Organization level, a group open to selected repositories | (c) Mixed: (b) for organizations, (a) for personal accounts |
| --- | --- | --- | --- |
| Idle runners needed for *k* repositories of one organization to all be servable on one host | *k* (one each), or fewer with demand-driven re-registration | **1** | 1 |
| Personal accounts | works | **impossible** (2.12) | works |
| New permission | none | Organization "Self-hosted runners: write" (2.4) | the same, for organizations only |
| Repository "Administration: write" | needed on every served repository | **not needed** for runners (2.4) | needed only for personal-account repositories |
| Depends on the organization's plan | no | yes, to create a group — unverified which (2.11) | yes, with (a) as the way out |
| Runner listings per tick | one per repository | one per organization | one per target |
| Who can reach an idle runner | one repository | every repository the group allows — **the group is the boundary** | per target |
| Fairness between repositories | set by Running Man (shares) | GitHub's choice inside the group | shares between targets; GitHub inside a group |
| Which repository a runner served | known at registration | known only from the job (2.15) | both |
| With static shares on a host of capacity 2 and three repositories | one repository is never served there | all served | all served |
| With demand-driven shares | works, but each move costs a withdrawal, a registration and a container start, and is as late as the observer (up to 60 s to see the job, then the start); the observer must run for every repository within the request budget (R5.3) | not needed inside the organization | needed only between targets |

**Decision — (c).** For an organization, organization-level registration into a group that Running Man creates, `visibility: selected`, `allows_public_repositories: false`, members = the served repositories of that organization. For a personal account, repository level, one target per repository. Where the organization permission is missing or GitHub refuses the group, repository level for that repository — offered, never taken silently.

**Why.** The owner's first need is two or three repositories of one organization and one of a personal account, on a pool whose scarce part is a single ARM64 host. Under (a) that is four targets competing for the Mac's few slots; under (c) it is two. (b) alone cannot serve the personal account (2.12). (c) also asks GitHub least often and lets an organization's App drop the broadest permission it holds.

**The security consequences, spelled out.**

1. **Reach.** An idle runner registered for the organization can be handed a job by **any repository the group allows**. With (a) it could be handed a job by one repository. The group's member list is therefore the security boundary, and it is GitHub that enforces it (2.9, 2.17 — the second never observed: acceptance row A-06).
2. **The group must be closed and stay closed.** Created `selected` with `allows_public_repositories: false`; re-read before every registration and every 60 s (FR-018); any difference stops registration and withdraws idle runners. Running Man never widens a group, and restores one only when the operator asks.
3. **Public repositories.** Excluded twice: GitHub's own group setting (2.9), and Running Man's check of every member's visibility (FR-022). A member that turns public is removed.
4. **The new permission is wide inside the organization.** "Self-hosted runners: write" lets the holder register a runner in *any* group of the organization — including the default group, where a runner with the right labels would be offered jobs of every repository that uses self-hosted labels — and edit or delete any group. It is held by the server only, like the App key. It cannot read or change code. Compared with "Administration: write" on selected repositories it reaches further across the organization and far less deep into any repository. Mitigations: installation tokens are requested narrowed to the permissions a call needs (1.3); Running Man writes only to the group whose id it recorded; every write is recorded.
5. **Trust between repositories.** Inside a group, repositories share runners in sequence: each runner is one container for one job and is destroyed after it, as since 002, so nothing of one job's files is left for the next. They do share the host: its image cache, its engine and — where 008's isolation check found it — a network on which runners can reach each other. Every served repository must be trusted as much as every other.
6. **The one-job configuration is worth more.** For an organization it lets its holder take one job of any member repository. It is handled as before: minted on claim, returned once to the claiming worker, never stored, logged or put on a command line.

**The way out when groups are not available** (2.11): the refusal is shown as GitHub gave it (a class, never its text), nothing is registered in the default group, and the operator is offered repository-level targets — which then need "Administration: write" on those repositories and one share each.

**Why not write single members** (2.6): the single-repository endpoints need additional permissions that the data does not name. The whole-list endpoint does not. Running Man reads the list, checks that it equals what it last wrote, and writes the whole new list (FR-019). The cost — overwriting a concurrent outside change — is avoided by that check.

**Alternatives considered.**
- *(a) with demand-driven shares as the only model* — rejected as the base: slowest to serve (a job waits for the observer and a container start even when the pool is idle), most requests, and still needs four idle runners to be instantly ready for four repositories. Its mechanism returns in increment C, between targets only.
- *Organization level in the default group restricted by hand* — rejected: its membership is the organization's own setting, other runners may live there, and Running Man could not tell its own drift from the owner's intent.
- *Restricting the group to named workflows* — available as fields (2.7) but described for some plans only; not used.
- *Enterprise-level registration* — out of scope; needs a token an App installation cannot have for enterprise runners ([docs] same reference page: "your autoscaling implementation can use an access token").

## R3 — Capacity: one pool, allocated across targets by demand with a standing minimum

**Owner decision (2026-12-27)**: "include lending in the first increment, although I don't consider it 'lending' -- worker capacity can be grouped and allocated to N number of orgs", and earlier "Runners should not be limited to just a single org". The draft's fixed shares and later lending are dropped. A host offering's capacity is **one pool**; which target each slot is registered for is an *allocation* that follows demand.

**What exists** [code]: per host and offering, the operator's desired state (enabled, how many) and the host's maximum give `effective`; `planCapacity` launches up to it and retires idle runners above it. Holds, backoff, the launch gate, drain confirmation and recovery are per host and offering. All of it stays: `planCapacity` still decides *how many* runners the offering holds and when one may be launched.

**Decision — a second, pure decision says *for which target***: `allocate` in `shared/allocation.ts`.

Inputs, for one host offering: `capacity` (what the offering may hold); `free` (launches `planCapacity` allows now); for each target its `min`, `max`, whether it is serving, its place in a stable order, its runners there as `idle`, `pending` (not yet online) and `busy`, the number of its waiting jobs this offering's labels can serve and the time the oldest was queued; the slots that are already on their way out; the moves of the last two minutes; a cap on moves.

Output: `add` — one target per registration to make now (never more than `free`); `withdraw` — idle or pending runners to withdraw, each with the target the slot is meant for (or none).

**The rule.**

1. *What cannot be moved*: busy runners, runners already leaving, and the runners of a target that cannot be reached (they are stopped after ten minutes by FR-048). The rest of the capacity is what is allocated.
2. *What each serving target should hold as standing (idle or pending) runners*, given in this order while slots last:
   - **minimum** — one round per level: every target its first, then every target its second…; default minimum 1. Within a round, targets with a job waiting come first (oldest first), then the stable order — so when the pool cannot hold every minimum, the minimum slots are where the jobs are;
   - **demand** — a target with *n* waiting jobs should hold *n* standing runners (its minimum counts towards them); given one per target per round, **the target whose job has waited longest first**, ties by the stable order;
   - **spare** — what is left keeps the pool full: runners a target already holds stay where they are; free slots go one per round to the target with the fewest standing runners.
   A target's maximum caps its busy and standing runners together.
3. *Add*: free slots go to the targets furthest below what they should hold, in the same priority (minimum, demand, spare).
4. *Move*: only when minimum or demand is unmet and neither a free slot nor a slot already on its way out will cover it. The slot is taken from the target with the most runners above what it should hold (its *surplus*), newest not-yet-available runner first. Never from a target at or below what it should hold — so wherever the pool can hold every minimum, no minimum is ever taken, and one target's demand never takes another's minimum; never a busy runner.
5. *Not serving* (paused, held, being removed, access refused): all its idle and pending runners are withdrawn; that is not a move and is not capped.

**Anti-thrash.** (a) A slot is not moved when that would leave the donor below its minimum or its own demand. (b) Hysteresis: a slot moved from Y to X is not moved from X to Y for 120 seconds. (c) At most two moves per host offering per step. (d) Slots already leaving are counted as arriving for the neediest target, so one need never causes two withdrawals. (e) Spare runners are never rebalanced for evenness — only demand or a minimum moves a slot.

**Fairness under contention.** When waiting jobs exceed slots, slots are given one per target per round, oldest waiting job first. A target with a flood of jobs therefore cannot take more than every other waiting target gets in the same round; and no target's minimum is ever taken by another's demand.

**Properties (tested by fuzzing, `shared/allocation.test.ts`)**: `add` never exceeds `free`, so capacity is never exceeded; no busy runner is ever in `withdraw`; no serving target is taken below its minimum by a move; no target is given more than its maximum; with unchanged inputs, applying the result and deciding again settles (no add, no withdraw) within a bounded number of steps; a slot is never moved A→B and back within the window; with one target the result is exactly 0.6.1's (every launch is for that target, nothing is withdrawn).

**Demand** comes from the job observer (R5): a job counts for an offering when all its labels are carried by that host offering's runners, and it is not already covered by an idle or pending runner of its target on another host (so two hosts do not both react to one job). The delay is the observer's (up to a minute per repository, more under budget pressure) plus a withdrawal and a start.

**What the operator sets**: per target a minimum (0–8, default 1) and an optional maximum (1–8), applying to every host offering alike. Nothing per target *and* host. *Alternative*: a count per target and host — rejected: with 4 hosts and 4 targets that is 16 numbers to keep consistent with capacities that change.

**Inside an organization target** GitHub chooses among the member repositories' jobs; Running Man neither sees an order nor can set one. Stated in the guide.

**Failures by owner.** A refused or failed registration counts against the *target* (its own failure count and next-attempt time); an engine, image or host failure counts against the *host offering*, as today. Otherwise a suspended App would put every host into backoff.

**Per-host rules stay whole.** Drain and Resume act on the host offering and therefore on every target's runners there. Drain is confirmed when GitHub's listing for every reachable target with runners of that host, and the host's own report, say nothing is left. Reconciliation after an interruption needs a listing from each reachable target; an unreachable one does not block (R9).

## R4 — Labels

**Decision — one label set, from the host.** A runner's labels stay those of 008: `self-hosted`, the measured operating system, architecture and method, the host's own label, the host's extra labels. They do not depend on the target.

**Why it is safe.** A label does not grant reach; the place of registration does. A runner registered for repository X is never offered a job of repository Y whatever labels both use (2.13: labels *and groups*). So the same `runs-on: [self-hosted, <extra label>]` works in every served repository and reaches only that repository's target.

**Consequence for "own runners".** The label sets that count as own for a repository's jobs (006 FR-037, 008) are those of hosts on which that repository's target has or could have a part. In increments A to C that is every host; with D's host restriction it narrows.

**Alternative — a label set per target** (for example a label per account): rejected for A. It would make workflows differ between repositories for no gain in reach. A per-target extra label is left to D (FR-087) for the case of telling targets apart in one workflow file shared by a template.

## R5 — What was per repository and becomes per target or per repository

| Today | Becomes | Increment |
| --- | --- | --- |
| Access monitor: one answer | One answer per target: for a repository target as today; for an organization target the group, its members and each member's visibility. One listing of the installation's repositories answers visibility for all its targets (`GET /installation/repositories`, already used). | A |
| Runner listing per repository of active runners | Per target: `GET /repos/…/actions/runners` or `GET /orgs/{org}/actions/runner-groups/{id}/runners` (the group's own runners, so nothing of other groups is read). At most one listing per installation per tick; targets take turns. | A |
| Job correlation scans one repository | First the observed jobs already stored (they carry `runner_id` and `runner_name`); then, for a runner still unknown, the runs of the target's repositories in turn. | A |
| Observer: one repository, cursors in `cloud_settings` | Every served repository, cursors per repository, round-robin within an installation. | A |
| Request budget: 600 an hour for all | One budget **per installation** of 1,500 an hour, same order of sacrifice. | A |
| Savings: one repository, per host | Per repository, per account, per host, total. | A |
| Availability card: jobs of one repository | Jobs of every served repository, each with its repository and the hosts its target can use. | A |
| Heartbeat: one repository; "any idle runner" | Still one (the primary repository), but "idle runner" means one of that repository's target. | A |
| Evidence export | Adds targets, their minimum and maximum and runners by state; names replaced by stable placeholders. | A |
| Switch variable: one repository | One state per repository; switch one, a target, or all. | B |
| Budgets and reported spend: one account | Every account with a served repository; total and per account. | B |
| Heartbeat | Per repository. | B |
| Cloud evidence | Per repository. | B |

### R5.1 Rate limits

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 5.1 | An installation token has at least 5,000 requests an hour; more than 20 repositories or (for an organization) more than 20 users add 50 each, up to 12,500; an installation on a GitHub Enterprise Cloud organization has 15,000. | primary | [docs] `data/reusables/rest-api/primary-rate-limit-github-app-installations.md` |
| 5.2 | Secondary limits: no more than 100 concurrent requests; 900 points a minute per endpoint; about 80 content-creating requests a minute and 500 an hour. They "are subject to change without notice". | primary | [docs] `data/reusables/rest-api/secondary-rate-limit-rest-graphql.md` |
| 5.3 | Whether generating a just-in-time configuration counts as "content-creating". | **unverified** | not stated |

**Each installation has its own allowance** (5.1), so two Apps on two accounts do not compete. Inside one installation, 0.6.1 spends: the reconciler's runner listing every 5 s for each repository with active runners (720 an hour each, outside any budget) and up to 600 an hour for 006.

**Decision.** Per installation: at most **one runner listing per tick** (720 an hour however many targets — an organization target needs one anyway); a **budget of 1,500 an hour** for observation, variable readings, heartbeat, billing and installation listings, with 006's order of sacrifice; launches cost three to five requests each. Together under half of the smallest allowance (SC-010). The remaining allowance GitHub reports in its answers (`x-ratelimit-remaining`, `x-ratelimit-reset`) is kept per installation, shown, and below 20 % the installation's optional requests stop in the same order.

### R5.2 The observer's budget, per repository

One visit to a repository costs two run listings, up to four job listings and, every five minutes, one sweep: at most about 6 requests. Visits to the repositories of one installation are spaced so that each repository is visited every `max(60 s, R × 20 s)` for *R* repositories. With three repositories each is seen every minute and the worst case is about 1,100 an hour; with six, every two minutes. "Behind" and "complete since" are per repository, so one busy repository does not make the others' figures look incomplete.

### R5.3 Why this matters for model (a)

Demand-driven apportioning under (a) would make the *registration* of runners depend on this observer: a job would wait up to a visit interval before a runner is even registered for its repository. Under (c) the observer only reports; in increment C it also drives loans, but only between targets, and an idle runner of the job's own target is taken at once.

## R6 — Upgrade from 0.6.x, and the migration number

**Decision — what the migration does** (statements in [data-model.md](./data-model.md)): creates `github_apps`, moves the one App into it with the sealed key as it is, empties the old row; gives each installation its App; creates `targets`, `target_repositories`, `target_events`; makes one repository target for the connected repository through the installation in use and points every existing runner at it; copies the observer's three cursors to that repository; gives the instance a random identifier. It contacts nothing, starts nothing, stops nothing. Hosts, pairing codes, capacity and offerings are not touched: **no re-pairing**.

**Why a repository target even when the account is an organization.** Changing the place of registration means withdrawing and re-registering, and creating a group writes to GitHub. An upgrade must do neither (FR-058). The operator moves to an organization target when they serve a second repository of that organization, on confirmation (US6.6).

**Decision — the old App row is emptied, not kept.** Two copies of a key are two things to erase. An older server opening the database finds no App and starts nothing, which is safe (owner decision 8).

**The number.** `main` is at 8 (0.6.1 took it). Feature 009 was written against 0.6.0 and pencilled 8 and 9 for its increments B and C; its own rule is "if `main` has gained a migration before an increment starts, that increment takes the next number". This feature follows the same rule: **numbers are assigned by merge order.** Pencilled: increment A = 9. If 009's increment B merges first it is 9 and this is 10; whichever comes second renumbers its documents in its first task (T001) and nothing else changes, because the two touch different things — 009 adds host-update tables and columns on `hosts`; this feature adds App, target and repository tables and columns on `runners` and `github_installations`. Increment B of this feature has a migration of its own (per-repository switch state), numbered the same way. Releases likewise: pencilled 0.7.0 for A; taken at merge.

## R7 — The worker protocol

**Finding** [code]: the worker receives `start` with a runner id, name, launch id, image and labels; claims; receives the one-job configuration; passes it to the container through the environment of its own child process, as today (`worker/docker.ts`), never on a command line; reports events by runner id. The configuration is opaque to it and embeds where the runner is registered.

**Decision — no change.** The worker is not told the target. Everything target-specific happens in `claimLaunch` on the server. Workers of 0.6.0 and 0.6.1 work unchanged; the minimum worker version stays. The container's name is the runner's name, which stays unique across targets (random suffix).

**Alternative — tell the worker the target for its log lines**: rejected; it would put account and repository names on every host for no function, against "nothing per-repository on hosts".

## R8 — The dashboard: the information, not the pixels

A reskin toward a compact operations console is in progress elsewhere; this fixes *what* is shown.

- **Summary line**: targets serving / total; runners idle, busy, wanted across the pool (as today); saved this month, total.
- **Targets** (one dense row each, expandable): account · kind (organization group | repository) · repositories (count; names on expansion) · state with one reason · idle / busy / min / max · saved this month · requests left. Row actions: Pause or Resume, share, move up or down, Remove.
- **Target detail**: runners per host offering; each repository's reachability and observation freshness; for an organization the group as read against expected, read time, "Put back" when they differ; recent changes.
- **Hosts** (as in 008) plus one line per offering: how its slots are divided among targets.
- **Runners**: a "for" column (target) and, once known, "ran" (repository).
- **Add repository** (first page and Settings): choose the account, or "Add a GitHub App for another account" with the owner field; tick repositories; save. Three actions when the App exists.
- **Settings → GitHub Apps**: one row per App: owner, name, created private or public, installations with accept, permissions against need by use, Remove.
- **Spend**: own runners per repository grouped by account with subtotals, per host, total.

Empty states: no App ("add one"), an App but nothing served ("serve a repository"), served but no host ("pair a host").

## R9 — Limits and failure

| Failure | Detected by | Effect |
| --- | --- | --- |
| App suspended, installation removed, key unusable | a token request refused (`tokenFor` already tells `gone` from `rate_limited` and `unreachable`) | The installation's targets become **unreachable**. Others untouched. |
| One repository removed from an installation, or turned public | the installation's repository listing | That repository leaves its target; an organization target keeps its others; a repository target is held. |
| Group changed or deleted | the group reading | Target **held**: `group_changed_outside` or `group_missing`. |
| Organization permission withdrawn | the token's permissions, or 403 on a group call | Target held: `permission`. |
| Rate limited | 403/429 with GitHub's headers | That installation's optional requests wait; never read as lost access. |
| GitHub unreachable for everyone | timeouts | As today: last answers stand for 5 minutes, then "unknown" holds launches; nothing is withdrawn on that ground alone. |

**Decision — fencing.** Every per-target step runs in its own guard, as every per-host step does since 008. A token failure is remembered per installation for one tick so that each of its targets does not repeat it.

**Decision — an unreachable target's runners.** Busy ones are left. Idle ones cannot be withdrawn at GitHub (no token). After ten minutes without an answer for that target — the interval 004 uses for a host out of contact — their containers are stopped by the worker, the slots are freed for other targets, and each is listed as "registration not confirmed removed". The risk: GitHub may have assigned a job in that window; the runner's record then says "possibly interrupted", as 004 does for a lost host. *Alternative*: hold the slots until the target is back — rejected as default because one suspended App would then take capacity from every other account for as long as it lasts (owner decision 7).

**Decision — recovery.** A target returns to serving by itself when a token is issued again and its group, members and repositories read as expected.

## R10 — Increments

| | Contains | Leaves out | Depends on |
| --- | --- | --- | --- |
| **A** | Several Apps (add, list, remove); served repositories; targets (organization group, repository); one pool allocated by demand with a standing minimum (R3); per-target access, listing, fencing and holds; runner → repository attribution; observation and savings per repository; the targets list; the migration; guides; acceptance. | Lending; the switch, budgets, reported spend and heartbeat for more than the primary repository; host restriction; splitting a repository out of a group. | 0.6.1 |
| **B** | Switch state per repository; switch one, a target, all; switch-back and budget action across repositories; reported spend per account; heartbeat per repository; cloud evidence per repository. | — | A |
| ~~C~~ | Merged into A by the owner's decision of 2026-12-27 (R3). | — | — |
| **D** | Target limited to hosts; a repository of an organization as its own target; organization-wide variable; per-target extra labels. | — | A (variable: B) |

**Why A is the smallest that puts the lab into service.** Serving an organization's repositories *and* a personal repository needs two Apps (the owner's decision) and therefore two targets; two targets on one host need a rule for allocating it — by the owner's decision, by demand with a standing minimum (R3). Savings per repository are in A because they are the owner's first priority and because knowing which repository an organization's runner served needs the same observation.

**What could be cut from A if it must be smaller**, in order: the "move to an organization target" action (the owner can remove the repository and add it again); requests-left display (keep the guard); per-host display of the division. Not cut: group re-reading, fencing, the upgrade.

## R11 — Testing and validation

As in 006 and 008: every requirement that can be tested without live systems gets an automated test against the in-memory GitHub (`src/github/fake.ts`), extended with organizations, runner groups, group membership, organization-level runners and per-installation failures and limits; stand-in workers; a controllable clock. Everything about GitHub's real behaviour is a row in [evidence/acceptance-report-a.md](./evidence/acceptance-report-a.md) that starts **LIVE VALIDATION PENDING**. The fake must refuse what GitHub is documented to refuse (a public repository in a group that does not allow it), so that the suite does not pass by the fake's leniency.

## R12 — Deferred, to be filed as issues (never as TODOs)

1. Restricting a runner group to named workflows where the plan offers it.
2. Enterprise-level runner groups.
3. A user-to-server flow for a personal account's billing figures (already listed by 006).
4. Narrowing every installation token to the repositories and permissions of the call (1.3) beyond the runner calls.
5. Webhook-driven observation instead of polling. — **Owner, 2026-12-31: polling only for now (#168).**
6. A per-target runner image.
7. Importing an existing App by pasting its key (for an App created outside Running Man).
8. Rotating an App's key from the dashboard.
9. An explicit, per-repository override to serve a public repository (owner: "decide later"). Needs its own security review.
10. Removing repository "Administration: Read and write" from an organization-owned App whose targets are all organization targets, and showing it as "more than this target needs" (owner decision 3's follow-up).
11. A minimum and maximum per target *and host*, and limiting a target to chosen hosts (increment D).
12. Looking for waiting jobs more often than once a minute while several targets compete for a host, within the installation's budget.
13. Choosing which runner gives way when a capacity is lowered by the targets' surplus rather than by age alone.
14. Moving a served repository between a repository target and an organization target in one confirmed action (today: stop serving it, then serve it again).

## R13 — What is unverified, in one place

| # | Unverified | If it is otherwise | Row |
| --- | --- | --- | --- |
| U1 | An organization on the owner's plan can create a runner group through the API (2.11). | Repository-level targets for that organization (FR-023). | A-05 |
| U2 | A just-in-time runner in a `selected` group is offered jobs of the member repositories only (2.17). | The model's boundary fails: organization targets must not ship; repository level only. | A-06 |
| U3 | The organization permission alone suffices for organization-level registration (2.20), and the manifest accepts it (1.5). | The organization App keeps or gains further permissions; the guide is corrected. | A-04 |
| U4 | A job's `runner_id` is the registration's id, and ids do not collide across levels (2.18). | Attribution uses the name within the target only; both are already compared. | A-09 |
| U5 | Removing a busy organization-level runner is refused with 422 (2.19). | The "busy" answer is mapped from what GitHub really sends. | A-10 |
| U6 | The whole-list group membership write needs no further permission (2.6). | The single-repository form with the permission GitHub names. | A-07 |
| U7 | Runners already registered keep receiving jobs while their App is suspended. | The ten-minute stop is unnecessary but harmless. | A-15 |
| U8 | Generating a configuration is not throttled as content creation at the pool's rates (5.3). | A per-installation launch rate limit. | A-18 |
| U9 | An App may have a permission removed without re-installation (owner decision 2). | The narrower App is created anew. | A-19 |
| U10 | Which runner GitHub chooses when several idle runners of one group qualify. | Nothing depends on it; recorded as a finding. | A-20 |
| U11 | A waiting job is listed as `queued` with its labels soon enough for allocation to follow it (within the observer's minute). | Capacity follows later than stated; the standing minimum still starts each target's first job at once. | A-27 |
| U12 | GitHub does not penalise the churn of withdrawing an idle just-in-time runner and registering another a few times a minute. | Lower the cap on moves, lengthen the hysteresis. | A-28 |
| U13 | An existing organization-owned App can gain an organization permission, and the installation's approval is read back as `organization_self_hosted_runners: write`. | The dashboard names the key GitHub really reports; registration is refused until it is read. | A-04 |
