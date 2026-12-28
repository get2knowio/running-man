# Implementation Plan: Several Repositories Across Several Accounts

**Branch**: `claude/several-repositories` (feature directory `010-several-repositories`) | **Date**: 2026-12-27 | **Spec**: [spec.md](./spec.md)

## Summary

Running Man stops knowing "the App" and "the repository". It keeps **any number of GitHub Apps**, each private to its account, each key sealed as the one key is today; the operator ticks **served repositories** across accounts; and Running Man derives **targets** — the places runners are registered before any job exists:

- for an organization, **one runner group it creates**, open to exactly the served repositories of that organization, never to a public one, re-read before every registration;
- for a personal account, **one repository**, as today.

Each host offering's capacity is **one pool allocated across the serving targets** — by demand, with a small standing minimum (owner decision of 2026-12-27; [research.md](./research.md) R3): a pure function, `allocate` in `shared/allocation.ts`, says for which target each free slot is registered and which idle runners give way. Every rule of 003, 004 and 008 stays per host and offering. The worker and its protocol do not change.

**Three increments; A ships without the others** (the former increment C is part of A).

| | A — several Apps, served repositories, one pool by demand | B — switch, budgets, spend, heartbeat per repository | D — narrowing |
| --- | --- | --- | --- |
| Release / migration | 0.7.0 / 9 (checked against `main` on 2026-12-27) | next / next | next / next |
| Stories | US1–US7, US9 | US8 | US10 |
| Requirements | FR-001 to FR-066, FR-077 to FR-083 | FR-067 to FR-076 | FR-084 to FR-087 |
| Tasks | Phases 1–10 | Phase 11 | Phase 12 |
| Needs from the owner | decisions 1–4, taken 2026-12-27 | — | — |
| Acceptance | [evidence/acceptance-report-a.md](./evidence/acceptance-report-a.md): two Apps, one organization target, one personal-account target, two hosts | fixed when B is planned | fixed when D is planned |

**As built (0.7.0) — how the change was kept small.** The design's first draft made every GitHub call name its installation and removed the notion of an installation "in use". The build keeps that notion for exactly one purpose — the **primary repository**, on which the cloud switch, budgets, reported spend and heartbeat still act in this increment — and adds the several-target machinery beside it:

- `GitHubPort` runner calls take `string | Place`: a bare repository name is the primary repository through its installation, as in 0.6.1; a `Place` names an installation and either a repository or an organization's runner group. Observation calls gain an optional installation. Runner-group calls are new.
- `CredentialStore` keeps `status()`, `slug()`, `installationId()` (the primary repository's installation) for the primary path, and gains `apps()`, `addApp()`, `removeApp()`, per-App requests and tokens by the installation's own App.
- `core.access` remains the cached answer for the primary repository; every other target has its own monitor of the same kind (`core.targetAccess`), and organization targets a group monitor.
- `PUT /api/github/repo` keeps its 0.6.x meaning while at most one repository is served (connect it, or replace it with the pool drained); with several it only chooses the primary among the served ones.

So an installation with one App and one repository runs the same code paths as 0.6.1, which the whole earlier suite proves, and each further target is fenced from it.

**Research came first** ([research.md](./research.md)). Its central findings: the pool, the worker and most stored data are already indifferent to which repository a runner is for — `runners` remembers its repository, `job_observations` is keyed by repository, the token cache by installation; the singular parts are the App row (whose upsert is what dropped the owner's first App), the default installation, the settings row, the access monitor, the observer loop and the cloud panel. The hard problem is the place of registration; GitHub's published API description and permission data confirm organization-level just-in-time registration into a runner group restricted to selected repositories, for a GitHub App with one organization permission — and leave unverified which plans may create a group. The design refuses cleanly there and offers repository level.

**Numbering**: pencilled 0.7.0 / migration 9 for A. `main` is at 0.6.1 / 8; feature 009 (unmerged) pencilled 8 and 9 against 0.6.0. Numbers go by merge order; T001 checks and renumbers ([research.md](./research.md) R6).

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, shared, worker); React 19 + Vite (frontend) — unchanged.

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. **No new runtime dependencies.**

**Storage**: the existing SQLite file. Migration 9: new tables `github_apps`, `targets`, `target_repositories`, `target_events`; one column on `github_installations`, one on `settings`, three on `runners`; the one App row moved; the old row emptied ([data-model.md](./data-model.md)).

**Testing**: `bun test`; Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint; `bun scripts/scan-evidence.ts specs/*/evidence`. Dependencies injected (`GitHubPort`, `Clock`, the worker's `CommandRunner`); no `mock.module`. The in-memory GitHub gains organizations, runner groups and per-installation failures.

**Target Platform**: unchanged (server: Linux container; workers: macOS on Apple Silicon, Linux x64 and ARM64).

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged).

**Performance Goals**: a further served repository in under a minute and three actions (SC-002); one runner listing per installation per tick whatever the number of targets (FR-040); under half of an installation's hourly allowance with four repositories (SC-010); another target's replacements not slowed by an unreachable one (SC-007).

**Constraints**: the server contacts no container engine; no platform dependency; long-lived credentials on the server only; the one-job configuration never stored, logged or on a command line; nothing per-repository on a host; no public repository; no write to GitHub by an upgrade, a restart or a setting change other than those the operator asked for; no write to a runner group Running Man did not create.

**Scale/Scope**: 1 operator; up to 8 Apps, 16 targets, 50 served repositories (tested ceilings, not model limits); hosts as in 008 (16, each up to 8 runners).

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so there are no ratified principles and no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The hard rules in `CLAUDE.md` are treated as binding and checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on Hola; standalone Dockerized app | Nothing here concerns deployment. No document of this feature names a platform as a requirement. |
| The server never talks to a container engine | Untouched. Targets exist only between the server and GitHub; the stop of FR-048 is the existing `stop` command to a worker. |
| Long-lived GitHub credentials stay on the server; the JIT config is never stored, logged or on a command line | N keys, each sealed by the same box and never returned by any route; tokens in memory per installation; the launch path hands the configuration to the claiming worker once, as today, whatever the target. A test extends the redaction guard to `github_apps.private_key` and scans every response and log line of the suite. |
| Architecture is established by measurement | Untouched: labels and offerings come from the host; a target adds none. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R12 lists eight; tasks.md ends with them; T064 greps. |
| `specs/001-runner-management-ui/` is historical reference only | Not used. |

The working rule of 002–008 continues: every functional requirement that can be tested without live systems gets an automated test; everything else is a row in the acceptance report that starts **LIVE VALIDATION PENDING**.

## Project Structure

### Documentation (this feature)

```text
specs/010-several-repositories/
├── spec.md
├── research.md
├── plan.md                  # this file
├── data-model.md
├── quickstart.md
├── tasks.md
├── contracts/
│   ├── targets.md           # kinds, the runner group, checks before registration, the division
│   ├── github-port.md       # what is asked of GitHub, through which installation
│   ├── operator-api.md
│   └── worker-api.md        # states that nothing changes, and the tests that hold it
├── evidence/
│   ├── README.md
│   └── acceptance-report-a.md
└── checklists/requirements.md
```

### Source Code (repository root) — increment A

```text
shared/
├── capacity.ts              # + apportion()
├── targets.ts               # NEW: target states, reasons and their sentences; group comparison (pure)
├── snapshot.ts              # + AppView, TargetView; RunnerView.targetId/jobRepo; division per offering
├── cloud.ts                 # comparePermissions gains "by use" (organization / repository target)
└── reasons.ts               # + target_unreachable, group_changed_outside, group_missing, no_repositories, no_slot

src/db/
├── schema.ts                # migration 9
├── apps.ts                  # NEW: github_apps
├── installations.ts         # + app_ref
├── targets.ts               # NEW: targets, target_repositories, target_events
├── runners.ts               # + target_id, job_repo_*; registeredFor()
├── jobs.ts                  # own-runner match by id and name within the target; totals by repository and account
└── settings.ts              # repo = primary repository; assertPoolDrained no longer guards the repository

src/github/
├── credentials.ts           # apps(), addApp(), removeApp(); token by installation → its App; narrowing
├── client.ts                # Place; runner-group calls; every repository call takes the installation; rate headers
└── fake.ts                  # organizations, groups, membership, organization runners, per-installation failures

src/core/
├── context.ts               # per-installation budgets and limits; access per target
├── targets.ts               # NEW: derive targets from served repositories; set up, move, pause, remove
├── runner-group.ts          # NEW: read, compare, hold, restore, write members
├── access.ts                # one answer per target
├── capacity.ts              # the plan per target inside the offering; drain confirmation over targets
├── start.ts, claim.ts       # launch for a target; checks of contracts/targets.md §3; mint for a Place
├── reconciler.ts            # listing per target, one per installation per tick; fencing per target; FR-048
├── lifecycle.ts             # placeOf(runner); correlation from stored observations first
├── job-observer.ts          # every served repository, round-robin per installation, cursors per repository
├── request-budget.ts        # one per installation; limit as a parameter
├── installations.ts         # per App
├── spend.ts                 # byRepository, byAccount
├── heartbeat.ts, cloud-switch.ts, cloud-view.ts   # "connected repository" → primary repository; idle runner of its target
├── snapshot.ts, evidence.ts, cloud-evidence.ts
└── revoke.ts                # a revoked host's registrations are removed at each runner's own place

src/routes/
├── github-app.ts            # add, never replace; flow id; permissions by owner
└── api.ts                   # apps, served repositories, targets (contracts/operator-api.md)

frontend/src/
├── pages/Dashboard.tsx, Settings.tsx, Spend.tsx, RunnerRecord.tsx
└── components/
    ├── TargetList.tsx, TargetRow.tsx, TargetDetail.tsx        # NEW
    ├── ServeRepositories.tsx                                   # NEW: the picker
    ├── AppsSection.tsx                                         # NEW; InstallationsSection becomes a part of it
    ├── SavingsCard.tsx, SpendTable.tsx, HostCard.tsx, OfferingRow.tsx, RunnerList.tsx, AvailabilityCard.tsx
    └── targetText.ts                                           # NEW: every sentence about a target, in one place

worker/                      # NO CHANGE

docs/
├── repositories.md          # NEW (as built: docs/several-repositories.md): Apps, served repositories, targets, allocation, what an organization's runners can reach
├── operator-guide.md, hosts.md, cloud-runners.md, README.md, SECURITY.md   # updated
```

**Structure Decision**: the existing layout. Targets get a module of their own in `shared/`, `src/db/` and `src/core/`, as hosts did in 008; the runner group, being the security boundary, gets its own small module with its own tests.

## Design Notes

- **A target is to GitHub what a host is to the engine.** 008 made every control step take a host; this makes every GitHub step take a target. The two are orthogonal: a runner has one of each.
- **Derived, not managed.** The operator manages repositories and, optionally, a minimum and maximum per target. Targets, groups and the allocation follow. That is the "few clicks" requirement and it keeps the group out of the operator's hands.
- **The group module reads much and writes little.** It writes on four occasions only, each the operator's: first repository of an organization, a change of members, "Put back", removal.
- **Fencing mirrors 008.** `fenced(host, …)` gains a sibling `fencedTarget(target, …)`; a per-installation token failure is remembered for one tick.
- **The primary repository is a bridge.** It lets `cloud-switch.ts` (523 lines), its guards and views stay as they are in A; B replaces it.
- **Nothing in the capacity model changes shape.** `capacity` rows, desired state, holds and events stay per host offering. `apportion` is one more pure function beside `allocate`.

## What this changes in earlier features

- **002/003**: "the connected repository" in the guides becomes "served repositories"; the repository picker in Settings becomes the served-repositories picker plus a primary-repository choice.
- **004**: reconciliation needs listings from every reachable target with runners of the host (FR-049). Drain confirmation likewise (FR-034).
- **006**: installations belong to Apps; the request budget is per installation and larger; observation covers every served repository; savings gain a per-repository breakdown. The switch, budgets and heartbeat keep one repository until B.
- **008**: "a setting that applies to every host (the connected repository, the runner image) is refused until every host is drained" now holds for the runner image only: serving or dropping a repository drains nothing.
- **0.6.1's Settings**: "re-create the App" is removed in favour of add and remove.

## Security review

| # | Concern | What the design does | Residual |
| --- | --- | --- | --- |
| S1 | **Reach of an organization-level runner.** Any repository the group allows can hand it a job. | The group is created closed (`selected`, no public repositories) with exactly the served repositories; its id is recorded; it is re-read before every registration and every 60 s; any difference stops registration and withdraws idle runners (FR-016, FR-018). | Rests on GitHub enforcing group membership for just-in-time runners — read, not observed (U2; A-06 must pass before organization targets are relied on). A runner idle during the up-to-60 s between an outside change and its detection can be reached by whatever the change allowed. |
| S2 | **Public repositories.** | Never offered, accepted or kept; members are re-checked; GitHub's own group flag refuses them too. No override exists in the port. | None known. |
| S3 | **The organization permission is wide.** "Self-hosted runners: write" allows registering a runner in any group of the organization (including the default group) and editing any group. | Held by the server only. Running Man writes only to the recorded group. Runner and group calls use tokens narrowed to that permission. Every write is recorded. A new organization App does not request repository "Administration: write" at all — a narrower App than 0.6.1's. | A compromised server could place a runner in the organization's default group and receive jobs of repositories that use self-hosted labels. Today's compromise yields administration of the selected repositories; the new one yields less depth and more breadth. Stated in `SECURITY.md`. |
| S4 | **N private keys.** | Same sealing, same secret; never in a response, log, event or export; erased on removal; the key exists once after the upgrade; the redaction guard and the evidence scan cover the new column. | As today: whoever has the data file *and* the application secret has every key — now of every account. Stated. |
| S5 | **Mixing up Apps.** An installation asked with the wrong App's credentials, or a callback finishing another flow. | Installations carry their App; `resolveInstallation` asks each App and accepts only the one that knows it; callbacks are bound to a flow id; a mismatch stores nothing. | None known. |
| S6 | **Someone else installs an App.** | Apps are private by default (only the owner can install); an installation is used only once accepted; a public App is flagged. | A public App remains installable by anyone; acceptance is the only guard. |
| S7 | **Repositories of different accounts share hosts.** A job of one served repository runs on the machine that ran, or is running, another's. | Each runner is one container for one job, destroyed after it. 008's isolation finding (runners can reach each other) is now worded "between repositories" and shown on the target list. Every served repository is declared equally trusted (FR-063). | Jobs running at the same time on one host can attack each other as far as that host's measured isolation and per-runner hardening allow; the host's engine and image cache are shared by every target. Host restriction per target comes in D (owner decision 6). |
| S8 | **The one-job configuration of an organization runner** takes one job of any member. | Unchanged handling: minted on claim, returned once, never stored, logged or on a command line. | As today, for a wider prize. |
| S9 | **Drift restored against the owner's intent.** | Running Man never restores a group unasked; "Put back" is an operator action. | An operator can put back a group an organization owner changed on purpose; both are recorded. |
| S10 | **One account exhausting another.** | Each target's standing minimum is never taken by another's demand; slots are given in turn under contention; per-installation budgets and limits; per-target fencing and backoff. | Inside one organization target, a busy repository delays its siblings (GitHub's choice). |
| S11 | **Unreachable target's runners.** | Stopped on their hosts after ten minutes; listed until confirmed gone. | A registration may linger at GitHub, offline and unusable; a job assigned in the window is interrupted and shown as possibly so. |
| S12 | **Names leaking to hosts or evidence.** | No account, repository or group name crosses the worker interface; evidence uses placeholders. | Runner names contain the host's name, as today, and are visible to members of the organization in its runner list. |
| S13 | **Jobs from forks.** | Private repositories only; GitHub's own setting governs whether a fork's pull request may run workflows. The trusted-workflows notice now names every served repository. | Unchanged from today, per repository. |

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| Runner groups cannot be created on the owner's plan (U1) | Clean refusal; repository-level targets offered. A-05 is the first live check to run. |
| The boundary does not hold as read (U2) | A-06 is required and comes before organization targets are used for real work; if it fails, organization targets are disabled by a single constant and the feature ships repository-level only. |
| A wart in `runners` (`repo_id = 0` for organization runners) leaks | One accessor, and a test that nothing else reads the columns. |
| Changing every `GitHubPort` signature at once | Done in the foundational phase with the fake, behind the existing tests, which must stay green with one repository target (the upgrade's shape). |
| The reconciler's listing cadence falls with many targets on one installation | Only repository-level targets multiply it; stated per target as "listed every N s". An organization target lists once. |
| Feature 009 merges first | T001 renumbers; the two migrations touch different tables. |
| Savings look complete when a repository's observation is behind | Per-repository "complete since" and "behind since"; the total is marked. |

## Complexity Tracking

No constitution principles exist to violate. Deliberate additions beyond the minimum, with the simpler alternative rejected:

| Addition | Why | Simpler alternative rejected because |
| --- | --- | --- |
| Two kinds of target | Personal accounts have no account-level runners | One kind (repository) needs one idle runner per repository per host |
| Re-reading the runner group | It is the security boundary and anyone with organization rights can change it | Trusting it once would make an outside change silent |
| Per-installation budgets | GitHub limits per installation | One shared budget lets a busy account starve another's observation |
| The primary repository | Lets A ship without rewriting the switch | Per-repository switch in A doubles A's size |
