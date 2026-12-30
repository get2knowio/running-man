# Implementation Plan: The Whole Landscape

**Branch**: `claude/whole-landscape` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md)

**Input**: [spec.md](./spec.md); the audit and decisions in [research.md](./research.md). This plan is a design: no product code is written on this branch.

## Summary

Six increments, each a release that shows something:

| | Increment | The operator sees | Migration | Size |
| --- | --- | --- | --- | --- |
| **A** | The home page is the landscape | Every runner and whom it serves; every account and repository that sends jobs, with waiting, running, served today; "Show"; what needs a look; four tiles. No "primary" anywhere. The first repository is added like any other | none | **M** (mostly frontend; one derived block in the snapshot; one rule lifted in one route; guides) |
| **B** | Count everything | Waiting jobs and unserved jobs of every repository, each named; the spend estimate over every repository; savings by host over every repository; unrecognised registrations in every place | none | **S–M** (queries widened; one event; texts; the figure may rise) |
| **C** | The cloud switch for everything | A Cloud page: where new jobs go per account and repository; switch everything, an account or one repository; one write for a grouped organization | one | **L** (new table, a state machine per place, a new permission and its fallback, a live check) |
| **D** | Spend and budgets per account | Each account's figure, basis, allowance and budget; an overall figure that is never short without saying so | one | **M–L** (new table, sources per account, budget action per account) |
| **E** | Heartbeat per repository | A list of heartbeats; each dispatched only while its own account has an idle runner | none | **S–M** |
| **F** | The first repository like any other | Nothing new; any repository can be removed | none | **M**, and the one with the most risk per visible change (one path for every target) |

A and B need nothing from GitHub that 0.8.3 does not already do. C needs one more organization permission and is the only increment that rests on something read and not tried.

## Technical Context

**Language/Version**: TypeScript on Bun, as the repository. **Frontend**: React, the single stylesheet `frontend/src/index.css`.

**Storage**: SQLite; migrations append-only (`src/db/schema.ts`). Two new tables in all (C, D); see [data-model.md](./data-model.md).

**Testing**: `bun test`; dependencies injected (`GitHubPort`, `Clock`, stand-in workers); the in-memory GitHub (`src/github/fake.ts`) gains organization variables in C and billing for several accounts in D. Frontend tests beside components. The run of research.md R1 becomes an integration test in B.

**Constraints**: GitHub's request allowance is per installation: every new reading (a place's variable, an account's billing) is charged to the installation it goes through, in the existing order of sacrifice. Snapshot size: `landscape` is bounded by 16 hosts × their runners and 50 repositories.

**Scale**: the limits of 010.

## Hard-rule check

| Rule (CLAUDE.md) | How this feature stands |
| --- | --- |
| No dependency on any deployment platform; none named in product or tests | Nothing here concerns deployment. No platform is named in any document, the mock-up, or any planned test |
| The server never talks to a container engine | Unchanged: every addition is a query, a GitHub call or a page |
| Long-lived GitHub credentials stay on the server; the JIT runner config is never stored, logged or put on a command line | A token per billing account (D) is sealed with the same box as the one token today, tried once, never returned by any route. Organization variables (C) are written with installation tokens that never leave the server. The worker API is unchanged: a host learns no repository, account or scope |
| Architecture is established by measurement, never from labels or names | "Kind" on the page is the host's measured offering, as today. "No host offers it" compares a job's labels with the label sets of measured offerings (the existing `jobView` test); nothing infers an architecture from a name |
| Deferred work becomes GitHub issues, never inline TODOs | The deferred list is in tasks.md, to be filed; no TODO is planned in code |
| `specs/001-runner-management-ui/` is historical | Not consulted |

Also kept from earlier features: a public repository is never served; a runner group Running Man did not create is never adopted; **a variable Running Man did not write is never changed unasked** (new, by the same reasoning); a failure is never shown as zero; nothing is switched by an upgrade.

## Project Structure

### Documentation (this feature)

```text
specs/014-whole-landscape/
├── spec.md
├── research.md            # the audit in full (R1–R4), decisions (R5–R14)
├── plan.md
├── data-model.md
├── quickstart.md
├── tasks.md
├── contracts/
│   ├── operator-api.md
│   └── snapshot.md
├── checklists/requirements.md
└── mockups/home.html      # self-contained; invented data; three cases
```

### Source code, by increment (where the work lands; nothing is changed on this branch)

```text
A  shared/snapshot.ts                    landscape types
   src/core/landscape.ts (new)           senders, repository activity, attention, totals
   src/core/snapshot.ts                  calls it; runner kind and job repository
   src/db/jobs.ts                        running-now and served-today per repository
   src/routes/api.ts                     the first repository through /served-repositories; texts
   frontend/src/pages/Dashboard.tsx      header, Show, attention, two lists, tiles
   frontend/src/components/              PoolList, SenderList, ScopeSelect, AttentionStrip, RollupTiles (new)
                                         TargetList (row actions move into SenderList), RunnerList (recent only),
                                         ConnectionCard (removed), ServeDialog, InstallationsSection, SavingsCard (texts)
   frontend/src/pages/Settings.tsx       the "Primary repository" section removed
   frontend/src/index.css                the rules of the mock-up
   docs/                                 several-repositories, operator-guide, README
B  src/core/cloud-view.ts, spend.ts      over every served repository
   src/core/snapshot.ts, listing.ts      unrecognised registrations in every place
   frontend AvailabilityCard, UnservedJobs, SpendTable, SavingsCard
C  src/db/schema.ts, src/db/switch-places.ts (new)
   src/core/cloud-switch.ts              per place; scope; outcomes
   src/core/cloud-guards.ts, job-observer.ts
   src/github/client.ts, fake.ts         organization variables
   src/routes/cloud.ts
   frontend/src/pages/Cloud.tsx (new), SwitchDialog, PermissionExplainer; CloudCard and AvailabilityCard leave the home page
   docs/cloud-runners.md                 the routing guide
D  src/db/schema.ts, src/db/billing-accounts.ts (new)
   src/usage/github-billing.ts, src/core/spend.ts, src/routes/cloud.ts
   frontend Spend, SpendTable, BudgetForm, UsageSourceForm
E  src/db/heartbeat.ts, src/core/heartbeat.ts, src/routes/api.ts
   frontend HeartbeatSettings, HeartbeatLine
F  src/core/targets.ts, access.ts, listing.ts, reconcile.ts, reconciler.ts, capacity.ts, start.ts, lifecycle.ts,
   cloud-guards.ts, src/github/credentials.ts
```

## Design Notes

**The home page reads one block.** `landscape` is computed in one place from the tables, so that the two lists and the header cannot disagree; `targets[]` stays for the row actions (pause, minimum, maximum, put the group back, move to a group), which keep their routes.

**Where today's cards go.** In A the right-hand column is gone. Cloud switch and Availability are shown inside the "Where new jobs go" tile as today's summary, opening today's cards in place (a disclosure) until C gives them a page; the Recovery notice (last revocation) becomes an entry under "needs a look" that opens it; the Connection card is removed, its content being each account's block. Host rows keep their expanded body (capacity, drain, labels, recovery) exactly as today: the runner lines are added beneath the row, not in place of the body.

**"Show" is a filter in the page**, applied to the snapshot the page already has. The server takes a scope only where an answer is expensive or an action is scoped (B: spend breakdowns; C: the switch).

**The Activity panel** sits above the two lists, untouched. When a scope is chosen the panel is not filtered; a later, separate piece of work can let its runners and jobs-waiting charts follow the scope (CPU and memory are a host's).

**A switch place is the unit of reading and writing; a repository's state is derived.** That keeps "one write for an organization" and "state per repository" both true, and makes an override visible as two places that disagree.

**Nothing is done by itself that an operator would want to choose**: no variable is moved to an organization, adopted, or deleted without a press; no switch-back is made by an upgrade.

## What this changes in earlier features

- **010**: its increment B (FR-067 to FR-072, tasks T050 to T055) and deferred item 17 are done here instead. FR-044 ("act on one primary repository … and say so wherever shown") holds until each of C, D, E replaces its part. FR-067's "a variable in each repository" becomes "a place per organization where it can be, per repository otherwise".
- **006**: one switch state becomes one per place; every rule of the switch (derived only from a reading; a write is followed by a reading; nothing on a tick) holds per place.
- **008/009**: unchanged.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| The spend figure rises on the day B is installed, and a budget is crossed | Recorded as `counting_widened` with each such budget's excess; said in the release notes and on the Spend page for that period; the upgrade switches nothing back by itself, and the budget acts once its figure less the excess reaches it (FR-023a to f) |
| Organization variables do not behave as read (limit to selected repositories; repository wins; the permission) | A live check before C is relied on (quickstart.md, C-L1 to C-L3). The per-repository way needs none of it and is the fallback, as with runner groups |
| A new permission must be approved by each organization's owner | Asked for only when the operator wants the organization switch; until then one by one; Settings shows granted, awaiting or not requested, as for runner groups |
| A switch of everything half succeeds | Outcomes per place, each read back; the page shows them and the roll-up counts states, never one state |
| Home page too long with fifty repositories | "Show"; repositories with nothing waiting, running or served today can fold to one line per account ("12 quiet") — offered only above twenty repositories |
| F changes the path every single-repository installation runs on | Last; behind the existing suites for single mode; the pointer is kept filled so a roll-back finds what it expects |
| Another branch renumbers migrations | No number is named; each increment takes the next free when it starts |
| A is built before the Activity panel or several kinds per host have merged | A reads kinds from offerings as they are at merge; the runner list groups by kind only when a host has more than one |

## Complexity Tracking

No violation of a hard rule to justify. The one added concept an operator must learn is "a repository can be switched apart from its organization"; it is the price of one write per organization and is shown only when used.
