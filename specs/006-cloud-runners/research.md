# Research: Cloud Runner Switch and Spend Against a Budget

**Date**: 2026-12-26 · **Spec**: [spec.md](./spec.md)

This research was done **before** the design was fixed; the decisions in [plan.md](./plan.md), [data-model.md](./data-model.md) and [contracts/](./contracts/) follow from it.

## Sources and how far each can be trusted

| Tag | Source | How it was read |
| --- | --- | --- |
| **[code]** | This repository at `2ac1422` (main, release 0.4.0). Anchors are `file:line` at that commit. | Read directly. |
| **[docs]** | `github/docs`, branch `main` at commit `4810584` (2026-12-23), files under `content/` and `data/reusables/`. | Sparse checkout; quoted from the Markdown sources. `docs.github.com` itself is not reachable from the planning environment. |
| **[perm]** | `github/docs` `src/github-apps/data/fpt-2026-03-10/` — `server-to-server-permissions.json`, `server-to-server-rest.json`, `user-to-server-rest.json`, `fine-grained-pat-permissions.json`, `fine-grained-pat.json`. These are the generated tables behind GitHub's "Permissions required for GitHub Apps" pages. | Downloaded and queried. |
| **[api]** | `github/rest-api-description`, `descriptions/api.github.com/api.github.com.json`, `info.version` 1.1.4, fetched 2026-12-26. | Downloaded and queried. |
| **[web]** | Web search results and pages fetched through them. | Search extracts; each named where used. |

Every fact below carries one of three marks:

- **primary** — stated by GitHub's own documentation source, permission tables or interface description, or read in this repository's code.
- **secondary** — stated by a third party, by a community thread, or inferred from primary statements without being stated.
- **unverified** — could not be confirmed from any source that could be read. Never relied on without a fallback, and always has a row in [evidence/acceptance-report.md](./evidence/acceptance-report.md).

Nothing in this document was **tried** against GitHub or any provider. The planning environment had no GitHub App, no repository to write to and no provider account. Every behaviour the design depends on therefore also carries **LIVE VALIDATION PENDING** until the acceptance run says otherwise. `docs.blacksmith.sh` could not be reached at all (name resolution refused by the environment's network policy).

## R0 — What this feature stands on

- **[code] primary** — Release 0.4.0 (`package.json`), migrations 1 to 5 (`src/db/schema.ts:19-232`; 5 is the isolation measurement). One GitHub App row with one stored installation (`github_app.installation_id`, `src/db/schema.ts:28-37`; `src/github/credentials.ts:5-11`, `:143-159`). One connected repository in `settings` (`src/db/schema.ts:48-56`). The App asks for `administration: write`, `actions: read`, `metadata: read` (`src/routes/github-app.ts:15`). The manifest is always posted to the *personal-account* form (`src/routes/github-app.ts:89-94`), and `GITHUB_APP_PUBLIC` decides `public` (`src/config.ts`, `src/routes/github-app.ts:27`).
- **[code] primary** — Settings offers "Install", "Create and install" or "Re-create GitHub App" and nothing else (`frontend/src/pages/Settings.tsx:126-137`). Re-creating requires that no runner exists (`assertNoRunners`, `src/db/settings.ts:46-51`).
- **[code] primary** — The patterns this feature reuses: `GitHubPort` with an in-memory fake (`src/github/client.ts:42-64`, `src/github/fake.ts`); secrets encrypted with `APP_SECRET` (AES-256-GCM, `src/github/credentials.ts:49-63`); the operator's identity from the session (`c.get("session").userId`, `src/routes/api.ts:140`); append-only event tables with a redaction guard (`src/db/events.ts`, `shared/scrub.ts`); evidence built from an explicit list of fields and scrubbed again (`src/core/evidence.ts:1-45`); the 5-second reconciler tick (`src/core/reconciler.ts:34`); the cached access monitor (`src/core/access.ts`); the credential scan in CI (`.github/workflows/test.yml`, `scripts/scan-evidence.ts`).
- **[code] primary** — The own-runner labels are `self-hosted`, `linux`, `ARM64` and the deployment label (`shared/labels.ts:7`, `:20-22`); the proof workflows name them literally (`docs/proof-workflow/running-man-arm64.yml:12`).
- **Decision**: build on 002–004 as implemented. The worker is not touched. Feature 005 is not a dependency (R11).

## R1 — A variable in `runs-on` (research item 1)

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 1.1 | The `vars` context is available in `jobs.<job_id>.runs-on` (with `github, needs, strategy, matrix, vars, inputs`). | primary | [docs] `content/actions/reference/workflows-and-actions/contexts.md:103` |
| 1.2 | GitHub's own example uses a variable for the runner: `runs-on: ${{ vars.RUNNER }}`. | primary | [docs] `data/reusables/actions/actions-vars-context-example-usage.md:19` |
| 1.3 | "If a configuration variable has not been set, the return value of a context referencing the variable will be an empty string." | primary | [docs] same file, line 1; `contexts.md:49` |
| 1.4 | `fromJSON(...)` may be used in `runs-on` to turn a JSON array held in a variable into a list of labels, and `a \|\| b` yields `b` when `a` is the empty string. | secondary | `fromJSON` and `\|\|` are documented expression features and the contexts table lists no restriction on functions for `runs-on`; the combination is widely used but is not shown for `runs-on` in the sources read. **Live check C-01.** |
| 1.5 | Precedence: a repository variable overrides an organization variable of the same name; an environment variable overrides both but is only available once the job is running, so it cannot affect `runs-on`. | primary | [docs] `content/actions/reference/workflows-and-actions/variables.md:99-102` |
| 1.6 | For reusable workflows, the *caller's* repository variables are used. | primary | [docs] `variables.md:104` |
| 1.7 | Limits: a variable is at most 48 KB; 500 per repository. | primary | [docs] `variables.md:110-112` |
| 1.8 | Variables are not passed to workflows triggered by a pull request from a fork. | secondary | Quoted from GitHub's documentation in community discussion #44322 (January 2023); the sentence is **no longer present** in the documentation source read, and users in that thread still report the behaviour in 2026. [web] `github.com/orgs/community/discussions/44322`. **Live check C-12.** |
| 1.9 | A job's labels are fixed when that job is queued; a job already queued keeps them when the variable changes. | secondary | Follows from 1.1 (the expression is evaluated to queue the job) and from the job object carrying its `labels` ([api] `job.labels`: "Specified by the `runs_on` attribute"). **Live check C-03.** |
| 1.10 | A later job of a run that started before the change (one waiting on `needs`) evaluates `runs-on` when it becomes ready, so it may follow the new value. | unverified | Inference from 1.1 (`needs` is available in `runs-on`, so evaluation cannot happen before the needed jobs finish). **Live check C-04.** |
| 1.11 | Whether a re-run reads the variable again. The documentation says only that a re-run uses the same commit and ref, and the original actor's privileges. | unverified | [docs] `content/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs.md:20`. **Live check C-13.** |
| 1.12 | A job whose labels match no online runner "will remain queued until a runner comes online"; "does not immediately fail"; fails after 24 hours. | primary | [docs] `content/actions/reference/runners/self-hosted-runners.md:69-70`, `:119`; `content/actions/reference/limits.md:43` |

**Decision — the workflow line.**

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","running-man-mac"]') }}
```

- **Rationale**: one line; the fallback is in the workflow, so the safe state needs nothing from Running Man or from GitHub's variable store (1.3), and it covers fork pull requests whichever way 1.8 turns out. A JSON list, not a single label, because own runners are addressed by four labels (R0) and providers by one or several.
- **Alternatives considered**: a single-label variable (cannot express the own-runner label set, so the fallback would differ in kind from the value); a job-level `if` choosing between two jobs (two jobs per workflow, twice the YAML, and skipped jobs break `needs`); a matrix over runner labels (changes job names and required-check names); a reusable workflow wrapper (1.6 makes it work, but every workflow would have to be restructured).
- **Consequence stated in the spec**: a value that is not a JSON list makes `fromJSON` fail, so the job fails to start (spec edge case; FR-018).

**Decision — "own runners" is the variable being absent** (clarification 3). Writing the own-runner labels into the variable was rejected: it would go stale when the deployment label changes, would force one fallback onto workflows that may legitimately have different ones, and would make fork pull requests (no variables) behave differently from everything else. The price is 1.5: an organization variable of the same name would show through. Running Man cannot see it without a further permission, so the dashboard states the limit (FR-021) and FR-022 makes the symptom visible (jobs still asking for cloud labels).

## R2 — Reading and writing the variable; the permission (research item 1)

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 2.1 | Repository variables: `GET/POST /repos/{owner}/{repo}/actions/variables`, `GET/PATCH/DELETE /repos/{owner}/{repo}/actions/variables/{name}`. A variable is `{ name, value, created_at, updated_at }`. | primary | [api] paths and `actions-variable` schema |
| 2.2 | These endpoints work with a GitHub App installation token; the permission is **Repository permissions → "Variables"**, key `actions_variables`: read for `GET`, write for `POST`/`PATCH`/`DELETE`. | primary | [perm] `server-to-server-permissions.json`, entry `actions_variables` |
| 2.3 | Organization variables: `GET/POST /orgs/{org}/actions/variables`, `GET/PATCH/DELETE /orgs/{org}/actions/variables/{name}`, plus selected-repository endpoints; permission **Organization permissions → "Variables"**, key `organization_actions_variables`. | primary | [api]; [perm] |
| 2.4 | A granted installation's permissions are returned with every installation token and with the installation object, as a map such as `{ "administration": "write" }`. | primary | [api] `installation.permissions`; [code] `src/github/credentials.ts:150-155` already keeps them |
| 2.5 | The key under which the Variables permission appears in that map and in a manifest's `default_permissions` is `actions_variables`. | secondary | The permission tables use that key; the manifest documentation does not list keys. **Live check C-14.** |
| 2.6 | Variable names: letters, digits and `_`; must not start with `GITHUB_` or a digit; case-insensitive. | secondary | [docs] reusable `actions-secrets-and-variables-naming` (referenced from `variables.md:88`, not expanded in the checkout) |
| 2.7 | The API does not say who last changed a variable. | primary | [api] `actions-variable` schema has no actor field |
| 2.8 | The installation's primary rate limit is at least 5,000 requests an hour. | primary | [docs] `content/rest/using-the-rest-api/rate-limits-for-the-rest-api.md:58-60` (reusable not expanded; the figure is the documented minimum) |

**Decision — the smallest permission.** Repository "Variables: read and write" and nothing else for the switch. It cannot be narrowed to one variable (2.2), which the explanation shown before approval says (FR-024). The organization permission (2.3) is *not* requested: it is what an organization-wide switch would need later (R6, last decision).

**Decision — never show what was asked for.** The state is a pure function of the last successful `GET` (R7). A write is always followed by a `GET`; a `PATCH`/`POST`/`DELETE` returning success is not treated as knowledge of the value.

**Decision — "since when".** For a destination that is on: the variable's `updated_at` (2.1). For own runners there is no object to carry a time, so it is the time Running Man first read the variable absent, and the dashboard words it that way (FR-015).

## R3 — Where GitHub's own usage and spend can be read (research item 2)

This is the question the owner asked to have settled before the design: **can a GitHub App read billing?**

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 3.1 | Organization: `GET /organizations/{org}/settings/billing/usage` — query `year`, `month`, `day`; returns `usageItems[]` of `{ date, product, sku, quantity, unitType, pricePerUnit, grossAmount, discountAmount, netAmount, organizationName, repositoryName }`. Example item: product `Actions`, sku `Actions Linux`, unitType `minutes`, pricePerUnit `0.008`. | primary | [api] path, `billing-usage-report` schema and example |
| 3.2 | Organization: `GET /organizations/{org}/settings/billing/usage/summary` — "public preview and subject to change"; query `year`, `month` (default: current), `day`, `repository` (`owner/repository`), `product`, `sku`; returns `usageItems[]` of `{ product, sku, unitType, pricePerUnit, grossQuantity, grossAmount, discountQuantity, discountAmount, netQuantity, netAmount }`. Past 24 months only. | primary | [api] |
| 3.3 | Personal account: `GET /users/{username}/settings/billing/usage` and `.../usage/summary`, same shapes. | primary | [api] |
| 3.4 | The older `GET /orgs/{org}/settings/billing/actions` and `GET /users/{username}/settings/billing/actions` are **not in the current interface description**. | primary (by absence) | [api] no such path in version 1.1.4 |
| 3.5 | **Organization endpoints (3.1, 3.2) can be called with a GitHub App installation token** holding **Organization permissions → "Administration": read** (key `organization_administration`). | primary, **contradicted — see 3.7** | [perm] `server-to-server-permissions.json` lists both under `organization_administration` with `access: read`, `server-to-server: true`; `server-to-server-rest.json` lists both paths |
| 3.6 | **Personal-account endpoints (3.3) cannot be called with an installation token.** They need **User permissions → "Plan": read** and are marked `user-to-server: true`, `server-to-server: false`: only a token acting for a signed-in user can call them. | primary | [perm] `server-to-server-permissions.json`, entry `plan`; absent from `server-to-server-rest.json`, present in `user-to-server-rest.json` |
| 3.7 | GitHub's tutorial says: "You authenticate using a personal access token (classic). The billing usage endpoints do not support fine-grained personal access tokens", and describes authenticating with a GitHub App **only for enterprise-level reporting**. | primary, **contradicts 3.5 and 3.8** | [docs] `content/billing/tutorials/automate-usage-reporting.md` (Prerequisites; "Authenticating with a GitHub App") |
| 3.8 | The generated tables list the same endpoints as available to fine-grained personal access tokens (organization "Administration": read; user "Plan": read). | primary, contradicted by 3.7 | [perm] `fine-grained-pat-permissions.json`, `fine-grained-pat.json` |
| 3.9 | Which scope a classic token needs for 3.1–3.3. | unverified | Not stated in any source read. |
| 3.10 | The caller must be "an administrator of an organization" (3.1) — i.e. the organization must approve "Administration: read" for the App. | primary | [api] description of 3.1 |
| 3.11 | The REST figures carry **no workflow**. `workflow_path` exists only in the downloadable "Detailed usage report". | primary | [api] schemas of 3.1/3.2; [docs] `content/billing/reference/billing-reports.md` ("Only available in the Detailed usage report") |
| 3.12 | `discountAmount` is "usage that is discounted as part of your account's included usage … Also includes discounts for GitHub Actions usage for standard GitHub-hosted runners in public repositories **and for self-hosted runners**". `grossAmount − discountAmount = netAmount`. | primary | [docs] `billing-reports.md:69-70` |
| 3.13 | So usage on self-hosted runners may appear in these figures, fully discounted. Under which SKU is not stated. | unverified | Inference from 3.12. **Live check C-22.** |
| 3.14 | Included usage is now "expressed as a monetary amount, not a fixed number of minutes": $12 a month (Free, personal and organization), $18 (Pro, Team), $300 (Enterprise Cloud); it "resets at the start of each billing cycle". | primary | [docs] `content/billing/reference/product-usage-included.md`; `content/billing/concepts/product-billing/github-actions.md:119-125` |
| 3.15 | Usage is "charged to the repository owner, not the person who triggered the workflow runs"; each job is rounded up to the nearest whole minute. | primary | [docs] `github-actions.md:28`; `content/billing/reference/actions-runner-pricing.md` |
| 3.16 | Standard runner rates: `actions_linux` $0.006/min, `actions_linux_arm` $0.005, `actions_linux_slim` $0.002, `actions_windows` $0.010, `actions_macos` $0.062. | primary | [docs] `data/reusables/billing/actions-standard-runner-prices.md` |
| 3.17 | "All usage is logged in UTC." | primary | [docs] `billing-reports.md` (`date` field) |
| 3.18 | How long after a job finishes its usage appears in these figures. | unverified | Only storage is given a delay (6–12 hours). **Live check C-23.** |
| 3.19 | A separate per-minute charge for self-hosted runners in private repositories, announced for March 2026, was postponed and has no new date. | secondary | [web] search extracts (GitHub changelog 2025-12-16; press, December 2025–January 2026) |
| 3.20 | GitHub's own budgets can be read by an App with the same organization permission (`GET /organizations/{org}/settings/billing/budgets`). | primary | [perm]; [api] |
| 3.21 | The workflow-run and workflow "timing" endpoints (billable milliseconds per run) are "closing down". | primary | [api] description of `GET /repos/{owner}/{repo}/actions/runs/{run_id}/timing` |

**Conclusion on the question.**

- **Organization-owned repository — probably yes.** GitHub's generated permission tables say an installation token with **Organization "Administration": read** can read the organization's billing usage, per day, per SKU and per repository (3.1, 3.2, 3.5). GitHub's own tutorial says otherwise (3.7). Two primary sources disagree and nothing could be tried: **confidence medium; live check C-20 decides.** The connected repository of the installation this spec was written for belongs to an organization.
- **Personal-account-owned repository — no.** An installation token cannot read a personal account's billing (3.6; no contradiction found). It takes a token that acts for the user.
- **"Plan" is a user permission, not a route for an installation.** "Administration" (organization, read) is the one that applies to installations.
- **Cost of the permission**: "Administration: read" on an organization is broader than billing — it reads the organization's settings. It is therefore **optional, never requested by default, and separately explained** (FR-038, FR-067).

**Decision — three credentials, in this order, none required.**

1. **None** (default). GitHub spend is "unknown — not reported"; an estimate from observed job minutes × the declared rate is shown, labelled (FR-040).
2. **The App, with Organization "Administration: read"** — offered only when GitHub reports the installation's account as an organization. Running Man shows it as usable only after a reading with it has actually succeeded.
3. **A token the operator supplies** — the only reported-figure route for a personal account, and the alternative for an organization that will not grant (2). Kept encrypted on the server like the App key. Running Man makes one reading before keeping it and shows the scopes GitHub reports for it (the `X-OAuth-Scopes` response header exists for classic tokens — secondary; a fine-grained token reports none), asking for confirmation when they go beyond reading (FR-047). Which kind of token GitHub accepts is 3.7 against 3.8: **unverified; live check C-21.**

- **Alternatives considered**: requesting "Administration: read" for everyone (rejected: not the smallest permission, and useless for personal accounts); a user-to-server flow through the App (OAuth with the "Plan" user permission — rejected for this step: it adds a callback, a refresh-token store and a client secret Running Man does not keep today; listed in R12); scraping the usage page or downloading the detailed report (rejected: not an interface); the "timing" endpoints (closing down, 3.21).

**Decision — what is read.** Once an hour and on demand: `usage` for the current year and month (gives per-day, per-SKU and per-repository items) — one request. Counted as cloud usage: items with `product` = `Actions` (compared without regard to case) and `unitType` = `minutes`, except SKUs the operator has listed as not counted (default: none; exists because of 3.13). Per item: minutes = `quantity`, listed value = `grossAmount`, billed = `netAmount`, covered by allowance = `discountAmount`. The by-SKU and by-repository tables shown are exactly the source's. `summary` is not used (preview, and it adds nothing the first lacks).

**Decision — "what is left of included minutes".** GitHub does not report the allowance itself (3.14 is documentation, and it is an amount, not minutes). The operator declares it per destination, as an amount or as minutes; "left" = declared − (`discountAmount`, or minutes used). Shown as "declared by you" (FR-035, FR-036).

**Decision — workflows.** "Not reported by this source" (3.11), with Running Man's own observation per workflow for the connected repository beside it, labelled an estimate (FR-041).

## R4 — Observing jobs: queued, unserved, and minutes on own runners (research item 3)

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 4.1 | `GET /repos/{owner}/{repo}/actions/runs` accepts `status` (including `queued`, `in_progress`, `completed`), `created` (a date range), `per_page`, `page`. | primary | [api] |
| 4.2 | `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs` returns jobs with `id`, `run_id`, `run_attempt`, `status`, `conclusion`, `created_at`, `started_at`, `completed_at`, `labels`, `runner_id`, `runner_name`, `runner_group_id`, `runner_group_name`, `workflow_name`, `html_url`. | primary | [api] `job` schema |
| 4.3 | Both need **Repository "Actions": read**, which the App already has. | primary | [perm] entry `actions`; [code] `src/routes/github-app.ts:15` |
| 4.4 | `job.labels` are the labels the job asked for. | primary | [api] "Labels for the workflow job. Specified by the `runs_on` attribute" |
| 4.5 | `runner_id` / `runner_name` are empty until a runner has been assigned. | primary | [api] field descriptions |
| 4.6 | Running Man already lists runs and their jobs to match jobs to its runners. | primary | [code] `src/github/client.ts:146-175`, `:307` |
| 4.7 | A job run by a GitHub-hosted runner reports `runner_group_name` "GitHub Actions". | unverified | Common observation; not in the sources read. Not relied on. **Live check C-02 records it.** |
| 4.8 | A queued job's `created_at` is when it was queued. | secondary | Field description: "The time that the job created". **Live check C-10.** |
| 4.9 | Each request costs one unit of the primary rate limit (2.8); there is no cheaper bulk listing of jobs across runs. | primary | [api] (no such endpoint) |

**Decision — one observer, three uses.** A job observer keeps one row per job attempt of the connected repository (data-model `job_observations`) and serves: the unserved list and the waiting counts (FR-054 to FR-057); own-runner minutes (FR-050); estimates per destination and per workflow (FR-040, FR-041); and "not routed by the switch" (FR-022).

**Decision — classification is by measurement, never by name.**

- *What a job asked for* = its `labels` compared, as a set and without regard to case, with the own-runner labels and each destination's labels → `own`, a destination, or `other`.
- *Whether Running Man's runner ran it* = `runner_id` equals the `github_runner_id` of a runner record on this server (the ownership rule of 004: a server record is always required; a name alone is never enough).
- A destination's *architecture* is never derived from its labels. It is what the operator declared, shown as such (FR-008). The reference workflow prints `RUNNER_OS`, `RUNNER_ARCH` and `uname -m` so that each job's log holds the measured fact.

**Decision — request budget** (FR-058, SC-017). A token bucket of 600 requests an hour covers everything this feature adds:

| Use | Requests | Per hour (normal) |
| --- | --- | --- |
| Read the variable | 1 every 60 s | 60 |
| List queued runs, list in-progress runs | 2 every 60 s | 120 |
| Jobs of active runs | at most 4 runs a tick, oldest observation first | ≤ 240 |
| Completed runs since the last sweep, and their jobs once each | 1 every 5 min + ≤ 5 a sweep | ≤ 72 |
| Billing usage | 1 an hour (+ on demand, ≥ 60 s apart) | 1 |
| Installations and App (Settings open, or a permission awaited) | 2 every 60 s while awaited | ≤ 30 typical |

When the bucket runs low, the order of sacrifice is: completed-run sweeps, then per-run job listings, then the run listings; the variable reading is last and keeps its 60 seconds down to the final 60 units. The dashboard shows `behind since` for whatever was skipped (FR-052, FR-058). The existing reconciler's own listings (`src/core/reconciler.ts`) are outside this bucket and unchanged.

- **Alternatives considered**: webhooks (`workflow_job` events give this for free — rejected: Running Man receives no webhooks by design and needs no public ingress, `src/routes/github-app.ts:29-30`); sharing the reconciler's run listing (kept as an implementation option; the observer is specified so that it may).

**Decision — minutes.** A job's minutes = ⌈(`completed_at` − `started_at`) / 60 s⌉, at least 1, counted in the period its `completed_at` falls in (UTC). This is how GitHub bills (3.15), so estimates and own-runner minutes use the provider-side rule rather than Running Man's own busy time.

## R5 — A provider's usage and spend: Blacksmith (research item 4)

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 5.1 | Blacksmith has a command-line program with `blacksmith usage`, reporting organization usage and cost (billable minutes, estimated spend, storage) grouped by day, repository, workflow, job or runner type; and `blacksmith org-token` for organization tokens meant for scripts. | secondary | [web] search extracts naming `docs.blacksmith.sh/blacksmith-cli/usage` and `/overview`; the pages themselves could not be opened |
| 5.2 | A JSON output format for that command. | unverified | Reported from extracts only; not seen. |
| 5.3 | A documented HTTP interface for usage. | unverified — **none found** | A third-party tool states that Blacksmith publishes no public usage interface and reads the dashboard's session-cookie backend instead ([web] glama.ai listing). |
| 5.4 | An interface to turn the provider on or off. | unverified — none found | — |
| 5.5 | Blacksmith is installed per GitHub organization; labels have the form `blacksmith-<n>vcpu-ubuntu-<version>[-arm]`, e.g. `blacksmith-4vcpu-ubuntu-2404-arm`. | secondary | [web] search extracts of `docs.blacksmith.sh/blacksmith-runners` |
| 5.6 | 3,000 free minutes a month, counted in 2-vCPU x64 minutes; an ARM 2-vCPU minute counts as 0.625; about $0.0025/min for 2-vCPU ARM. | secondary | [web] search extracts; sources disagree on the 4-vCPU ARM rate |
| 5.7 | How the program is distributed, whether it updates itself, and whether it can be pinned. | unverified | — |

**Conclusion.** No interface the server could call was verified. The only reported route is a closed program whose pinning could not be established. The spec's rule stands: **the server does not run it.**

**Decision — the provider usage source is a port with three implementations, none of them provider-specific** (FR-039).

| Source | What it is | Basis shown |
| --- | --- | --- |
| `none` | Nothing is read. The destination's spend is "unknown — not reported"; the estimate (FR-040) is shown. | estimate |
| `manual` | The operator types the figures from the provider's own page: minutes, value, billed amount, and the time they applied to. | entered |
| `http_json` | The server makes a `GET` to an `https` address the operator configured and expects the neutral format of [contracts/usage-source.md](./contracts/usage-source.md). Optional bearer credential, encrypted at rest. No redirects followed, 20 s timeout, 256 KB limit. | reported |

- **Rationale**: `http_json` is what "pluggable" means without a dependency: the operator (or a later adapter) runs whatever produces the figures — for Blacksmith, plausibly a few lines around `blacksmith usage` on a machine of their own — and Running Man only reads a documented shape. The provider's program, its updates and its credential stay outside the server.
- **The Blacksmith example in the guide** is written as an example and marked **unverified** in so many words (FR-039): its labels, its rate and the adapter sketch come from 5.1–5.6.
- **Alternatives considered**: bundling the provider's program in the image (rejected: closed, self-updating status unknown, breaks FR-001); a built-in Blacksmith adapter over the dashboard's private backend (rejected: undocumented, session-cookie based); accepting pushed readings on a new endpoint (rejected for now: a second inbound credential to manage; a pull keeps the server's inbound surface as it is).
- **Honest limit**: with `none`, a provider's budget can only act on the estimate, which covers the connected repository only (clarification 7).

## R6 — GitHub App installation rules (research item 5)

| # | Fact | Mark | Source |
| --- | --- | --- | --- |
| 6.1 | A **private** App "can only be installed on the account that owns the app"; a **public** App can be installed by "any user on GitHub". | primary | [docs] `content/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private.md` |
| 6.2 | Visibility can be changed in the App's settings, under "Danger zone": **Make public** / **Make private**. "Public apps cannot be made private if they're installed on other accounts." | primary | [docs] `content/apps/maintaining-github-apps/modifying-a-github-app-registration.md:128-138` |
| 6.3 | The manifest flow registers the App under a personal account (`https://github.com/settings/apps/new`) **or under an organization** (`https://github.com/organizations/ORGANIZATION/settings/apps/new`). The manifest's `public` field sets visibility. | primary | [docs] `content/apps/sharing-github-apps/registering-a-github-app-from-a-manifest.md:51`, `:68` |
| 6.4 | Running Man always uses the personal form, so today's App is owned by the operator's personal account; if it was created private, it cannot be installed on an organization. | primary | [code] `src/routes/github-app.ts:89-94` with 6.1 |
| 6.5 | An App's owner can transfer its ownership. | primary (existence); steps secondary | [docs] manifest page: "transfer ownership to someone else" |
| 6.6 | Permissions are changed in the App's settings, "Permissions & events". "When you add new repository or organization permissions for an app, each account where the app is installed will need to approve the new permissions … GitHub will send an email to each organization owner or user … Updated permissions won't take effect on an installation … until the new permissions are approved." Removing permissions takes effect at once. | primary | [docs] `modifying-a-github-app-registration.md` ("Changing the permissions of a GitHub App") |
| 6.7 | The installing account "can choose whether to accept the additional permissions. If you do not approve … the GitHub App will still retain its current permissions." | primary | [docs] `content/apps/using-github-apps/approving-updated-permissions-for-a-github-app.md` |
| 6.8 | **There is no REST endpoint to change an App's permissions or visibility.** Under `/app` only the webhook configuration can be changed. | primary (by absence) | [api] paths beginning `/app` |
| 6.9 | `GET /app/installations` (App JWT) lists installations: `id`, `account`, `target_type`, `repository_selection`, `permissions`, `suspended_at`, `html_url`, `app_slug`. | primary | [api] |
| 6.10 | `GET /app` (App JWT) returns the App: `owner`, `permissions` (what the App *requests*), `installations_count`. It has **no visibility field**. | primary | [api] `integration` schema |
| 6.11 | `GET /installation/repositories` (that installation's token) lists the repositories an installation covers. | primary | [api]; [code] `src/github/client.ts:137` |
| 6.12 | The installation page for an existing App is `https://github.com/apps/<slug>/installations/new`; GitHub offers there the accounts the visitor may install on. | secondary | [code] `src/routes/github-app.ts:73-74` already uses it; the account picker is common knowledge, not in the sources read |
| 6.13 | The address of an App's settings page: `https://github.com/settings/apps/<slug>` for a person, `https://github.com/organizations/<org>/settings/apps/<slug>` for an organization; `/permissions` and `/advanced` below it. | unverified | Common knowledge; not in the sources read. **Live check C-16.** |
| 6.14 | GitHub redirects to the App's setup URL after an installation, and after an update when "Redirect on update" is set ("an update includes adding or removing a repository"). Whether approving permissions redirects is not stated. | primary / unverified for the last part | [docs] `modifying-a-github-app-registration.md` |
| 6.15 | An installation's approval of new permissions is announced by a webhook (`installation`, `new_permissions_accepted`). | primary | [docs] same page. Running Man receives no webhooks, so it polls (R4). |

**Conclusions.**

- **Adding an organization does not need a new App**, provided the App may be installed there. If it is private and owned by a person, one of three things must happen first, all outside Running Man: **make it public** (6.2); **transfer it to the organization** (6.5) — after which a private App is installable on that organization and only there; or **re-create** it, either as installable by any account (`GITHUB_APP_PUBLIC=true`) or *owned by the organization* (6.3).
- **Running Man cannot change the App itself** (6.8). It can only link to the right pages, say exactly what to change, and notice the result.
- **Adding a permission does not need a new App** (6.6, 6.7): the App's owner adds it in GitHub; each installation's account approves; Running Man sees it in the installation's `permissions` (6.9, 2.4).
- **Running Man cannot read the App's visibility** (6.10). It knows only what it asked for at creation. From this release it records that at creation; for an older App it says "not known here" and shows the test that settles it: GitHub's installation page either offers the other account or does not.

**Decisions.**

- **Install on another account**: a link from Settings to 6.12 with the existing state check, landing on the existing `/github-app/installed` callback, which already verifies through the App's own credentials that the installation belongs to this App (`src/github/credentials.ts:133-138`). The callback stops *replacing* the stored installation when one is already in use.
- **Listing**: `GET /app/installations` and `GET /app`, cached 60 s, on Settings and whenever a permission is awaited. Compared per installation: *granted* (the installation's `permissions`) against *requested* (the App's `permissions`) against *needed* (this release's table). That yields three distinct messages instead of one: "granted"; "requested by the App, not yet approved by this account" (link: the installation's `html_url`); "not yet requested by the App" (link: the App's settings, 6.13, with the address marked as to-be-confirmed and the click path spelled out in words as the fallback).
- **The installation in use** is the one that covers the connected repository; `github_app.installation_id` keeps that meaning. Choosing a repository from another installation moves it, under today's conditions for changing repository (`assertPoolDrained`, `src/routes/api.ts:111-150`) plus FR-061.
- **A public App can be installed by strangers.** Their installations appear in 6.9. Running Man lists them as "not in use", never mints a token for them except to list repositories when the operator opens the picker — and not even then unless the operator has marked the account as theirs. *Simplification adopted*: the repository picker asks only installations the operator has **accepted** (a flag set when the operator returns from GitHub's installation page with a valid state, or by one click on a listed installation). This keeps a stranger's installation from ever being asked anything.
- **Creating the App under an organization**: offered when creating or re-creating (`owner` = an organization's name → the organization form of 6.3). It is the cleanest answer for an operator whose repositories all live in one organization: the App can stay private.
- **How an organization-wide switch would fit later** (FR-004, FR-070; not built): the same variable name as an *organization* variable (2.3) with visibility "all" or "selected repositories", written with Organization "Variables: write"; a repository's own variable overrides it (1.5), so a repository can be held on own runners, or on a different destination, by exception. The state would then be derived per repository from both levels, and the stated limit about organization variables (FR-021) would turn into a feature. It needs the organization permission, a reading of both levels, and a decision on which repositories the pool serves — which is the multi-repository work this step leaves out (R12).

## R7 — Deriving the state, and changes made elsewhere (FR-010, FR-016 to FR-020)

**Decision — a pure function.** `deriveState(reading, ownLabels, destinations)` in `shared/cloud.ts`:

| Reading | State |
| --- | --- |
| no reading yet, or the last one failed and the last good one is older than 5 min | `unknown` (last good value kept beside it) |
| not permitted to read | `unknown`, reason `permission` |
| variable absent, or value empty or only whitespace | `own` |
| value parses as a JSON array of 1–10 strings whose set (case-insensitive) equals the own-runner labels | `own` (explicit) |
| … equals one destination's labels | that destination |
| … any other JSON array of non-empty strings | `unrecognised`, `usable: true` |
| anything else (not JSON, not an array, empty array, non-strings) | `unrecognised`, `usable: false` — jobs will fail to start |

**Decision — detecting an outside change.** Each reading is compared with the previous one by value. If it differs and no write by Running Man is pending for that value, a change-record entry `external_change` is written with before and after. A write by Running Man records `switch_requested` before the request and `switch_confirmed` (or `switch_unconfirmed`) after the read-back, so a crash between the two leaves a truthful record: asked, not known.

**Decision — compare before write** (FR-019). The switch request carries the reading time the operator's screen was showing; the server reads the variable again and refuses with `state_changed` if the value differs from the one at that reading. There is still a window between this read and the write; GitHub offers no conditional write for variables (2.1), so the read-back is what finally tells the truth.

**Decision — an unrecognised value is never tidied up** (clarification 4). Only three things remove or replace it: an operator's explicit choice with the value shown in the confirmation; a due switch-back time; a firing budget action. Rationale: the value may be somebody's deliberate work; and the two automatic paths are exactly the operator's standing instructions to return to own runners.

## R8 — The guards (FR-028 to FR-033, FR-043)

- **Switch-back time**: one column, checked on the existing 5-second tick. Due and state ≠ own → delete, read back, record `auto_switch_back`. Failure → retry with a delay of 15 s doubling to 60 s (FR-030), `overdue since` shown. Due while the server was down → the first tick after start does it. Outside change to own → cleared; outside change to anything else → kept (clarification 4).
- **Why 4 hours preselected** (clarification 9): long enough for a working session or an outage of the operator's Mac, short enough that a forgotten switch costs at most an afternoon. Explicit "none" is allowed because some uses are legitimately long (the Mac is away for a week); the 24-hour warning (FR-033) covers that case.
- **Budget action**: evaluated whenever a usage reading, a manual entry, an estimate or a budget changes. `reached` = figure ≥ budget, for the overall budget and for the budget of the destination that is on. Fires once per budget per period (a small table of what has fired), so an operator who turns the destination on again after confirming is not fought.
- **Both automatic paths delete the variable**, exactly like an operator's "own runners". Neither ever writes a value.
- **Alternative considered**: making the switch-back mandatory (rejected: the owner asked to be *let* set one).

## R9 — Money, periods and estimates (FR-034 to FR-052)

- **Money is stored as whole micro-dollars** (1 USD = 1,000,000). Rates are fractions of a cent per minute (3.16, 5.6), and floating-point sums of thousands of such items drift; integers do not. A source's decimal amounts are converted once, on arrival, rounding half away from zero.
- **Period** = `YYYY-MM` in UTC (3.17; clarification 5). A custom cycle day was rejected for this step (R12).
- **What a budget is compared with** (clarification 5): the *listed value* — `grossAmount` for GitHub, `value` in the neutral format, minutes × rate for an estimate. Billed (`netAmount`) is shown beside it and never compared.
- **Which figure represents a destination**, in order: the latest good *reported* reading of the period; else the latest *entered* reading; else the *estimate*; else "unknown" (no rate). The chosen basis travels with the figure everywhere (FR-036, FR-044). An estimate may additionally be shown beside a reported figure as "observed in this repository", never added to it.
- **The total** = sum of each destination's representing figure; flagged `includes estimate` or `incomplete` when any part is an estimate or unknown (FR-037).
- **Thresholds** are percentages of a budget, kept per budget; crossing is recorded once per (budget, threshold, period).
- **Old readings**: a reading older than 6 hours is marked old (FR-045) but still represents the destination; a *failed* reading never replaces a good one (FR-048).
- **Savings** (FR-050, FR-051): own-runner minutes (R4) × the comparison destination's rate. Labelled an estimate because the same job would not take the same time on other hardware, and because the rate is the operator's.
- **Coverage** (FR-052): the observer records the time from which it has an unbroken record for the period; a gap (server down, bucket empty) moves that time forward and the page shows it.

## R10 — Where destinations and settings live ("set by configuration")

**Decision**: in the database, edited in Settings — not in environment variables. No new environment variable is introduced.

- **Rationale**: the owner asked to "let the operator define the destinations"; every change must be recorded with who made it (FR-032), which an environment variable cannot give; and nothing here needs a restart.
- **No built-in destinations and no price list** (FR-001). The Settings form offers no provider names. The guide carries two worked examples: GitHub-hosted (`ubuntu-24.04-arm`, a label GitHub documents — [docs] `data/reusables/actions/supported-github-runners.md:51` — ARM64, $0.005/min from 3.16) and Blacksmith (5.5, 5.6, marked unverified).
- **Alternative considered**: a `CLOUD_DESTINATIONS` JSON environment variable (rejected for the reasons above; it would also put configuration in two places).

## R11 — Numbering, and what this changes in earlier features

- **Migration**: main is at 5. This feature adds **migration 6**. Feature 005's documents say "migration 5 (4 → 5)" (`specs/005-macos-jobs/plan.md:19`, `data-model.md:7`), written before 0.4.0 took 5 for the isolation columns. **005 must be renumbered in any case** — to 6 if it is built before this feature (this one then becomes 7), to 7 if after. Migrations are append-only; nothing else changes.
- **Version**: this feature is written as **0.5.0**. Feature 005 also says 0.5.0 (`specs/005-macos-jobs/plan.md:143`, `tasks.md:22`) and makes it the minimum worker version for macOS. Whichever ships second takes 0.6.0. **Flagged for the owner.** This feature sets no minimum worker version: the worker is untouched.
- **Changes 002**: the App manifest gains one permission (`src/routes/github-app.ts:15`); `checkRunnerAccess` is unaffected — the new permission is reported separately so that its absence never makes "runner access" fail (FR-025).
- **Changes 002/004**: `/github-app/installed` no longer overwrites an installation that is in use; `GET /api/github/repos` spans accepted installations; `PUT /api/github/repo` takes an installation and gains FR-061's condition.
- **No change** to the worker, the worker API, the launch path, capacity, drain, reconciliation, holds or revocation.

## R12 — Deferred, to be filed as issues

Not built here; each is a GitHub issue for the owner to file (deferred work never becomes an inline TODO). Titles and one line each are repeated at the end of [tasks.md](./tasks.md).

1. Organization-wide cloud switch (organization variable with per-repository override).
2. Serve several repositories or organizations with one runner pool; organization-level runners.
3. Route different jobs to different destinations (several switch variables or label lists).
4. Automatic overflow to a cloud destination by load.
5. Hard blocking of cloud labels through runner groups.
6. Read a personal account's GitHub spend through the App's user authorization instead of a supplied token.
7. Built-in or documented adapter for a provider's usage once an HTTP interface is verified (Blacksmith first).
8. Billing periods other than the calendar month; currencies other than US dollars.
9. Send budget and guard warnings outside the dashboard.
10. Show GitHub's own budgets beside Running Man's.
11. Remove or suspend an App installation from Settings.
12. Renumber feature 005's migration and version.

## R13 — Testing and validation

- **Simulated** (automated, no GitHub): the fake `GitHubPort` gains variables (with `updated_at`, permission levels none/read/write, an "outside change" helper), runs and jobs with labels and runner assignment, installations with differing permissions, and organization billing usage; a fake usage source covers `http_json`. Pure functions (`deriveState`, classification, minutes, budget evaluation, permission comparison) are tested as tables. Integration tests drive the acceptance sequence of User Story 9 end to end against the fakes with a controllable clock.
- **Live**: [quickstart.md](./quickstart.md) section B and [evidence/acceptance-report.md](./evidence/acceptance-report.md), checks C-01 to C-25. Every row starts **LIVE VALIDATION PENDING**. No simulated row may stand in for a live one.
- **Evidence**: a new export, redacted like the existing ones and scrubbed as a whole; the existing scan runs over it in CI.

## R14 — What turned out infeasible, or needs the owner's decision

1. **"Show which … workflows the spend came from where the source says"** — GitHub's REST billing figures do not say (3.11). Reported per repository and per SKU only; per workflow is Running Man's own observation, for the connected repository, labelled an estimate.
2. **"What is left … of included minutes"** — GitHub's allowance is now an amount, not minutes (3.14), and is not reported by the interface. The operator declares it.
3. **GitHub spend for a personal account** cannot be read by the App (3.6). It needs a supplied token; whether a read-only (fine-grained) one is accepted is contradicted between GitHub's own sources (3.7 against 3.8).
4. **GitHub spend for an organization through the App** needs Organization "Administration: read" — broader than billing — and GitHub's tutorial contradicts the permission tables on whether it works at all (3.5 against 3.7). **Owner's decision**: grant it, supply a token, or accept estimates.
5. **Provider (Blacksmith) spend** — no interface verified (R5). Out of the box it is an estimate from job minutes × the declared rate, for the connected repository only.
6. **"Never what it last asked for"** holds, but **who** changed the variable outside Running Man cannot be shown (2.7).
7. **Fork pull requests "must fall back to a safe label"** — the fallback is the workflow's own, i.e. the operator's own runners. That is safe for spend. It is the same exposure of the Mac to fork pull requests as today; the guide shows how to exclude them.
8. **Architecture "as the operator declared it"** is kept apart from the project rule that architecture is established by measurement: the declaration is always worded as a declaration, and the reference workflow records the measurement in each job.
9. **A budget cannot cap spend.** Figures lag by an unknown time (3.18) and a change affects only jobs queued afterwards.
10. **Version 0.5.0 and the next migration are claimed twice** (R11).
11. **Making a private App installable elsewhere cannot be done from Running Man** (6.8); the operator does it in GitHub or re-creates.
