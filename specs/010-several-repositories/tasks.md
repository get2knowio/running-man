# Tasks: Several Repositories Across Several Accounts

**Input**: Design documents in `specs/010-several-repositories/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. "Adding an App changes nothing of another", "a runner group is never widened and never written unless recorded", "a public repository is never served", "one target's failure stops no other", "a host never exceeds its capacity over all targets", "the worker interface did not change" and "no key leaves the server" are only meaningful if test-backed.

**Prerequisite**: release 0.6.1 on `main`, migration 8. Feature 009 is **not** a prerequisite. If it, or anything else, has taken the next migration or release number, renumber this feature's documents first (T001; research R6).

**Four increments.** Phases 1–10 are **increment A** (pencilled 0.7.0, migration 9) and are complete and releasable on their own. Phase 11 is **B**, phase 12 **C**, phase 13 **D**; each begins with a gate and none is needed by A. B, C and D are listed at the level of their plan: each is re-planned in detail when it starts.

**Phase order in A**: dependency order. Foundational (the model; every GitHub step takes a target; behaviour with one repository target is 0.6.1's) → US6's migration is part of the foundation, its acceptance tests come later → US1 (several Apps) → US2 (organization target and its group) → US3 (shares) → US4 (savings per repository) → US5 (failure) → US6 (upgrade, verified) → US7 (acceptance).

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `Clock`, the worker's `CommandRunner`); do not use `mock.module`. Nothing here needs a real GitHub; what does is in [quickstart.md](./quickstart.md) section B and stays **LIVE VALIDATION PENDING** in [evidence/](./evidence/). Do not edit `specs/001-*` to `specs/009-*`. Do not edit `worker/`. Do not edit `CLAUDE.md` except its pointer to the current plan (T063).

---

# Increment A — several Apps, served repositories, fixed shares

## Phase 1: Setup

- [ ] T001 Confirm the starting point before changing anything: `package.json` says `0.6.1` and `SCHEMA_VERSION` in `src/db/schema.ts` is 8; if another feature has taken migration 9 or the version has moved, renumber the migration and release in `specs/010-several-repositories/*.md` and say so in the commit; if the owner's decisions 1 to 4 (spec.md "Open decisions for the owner") are not recorded in `specs/010-several-repositories/spec.md` Clarifications, stop and report (research R6)
- [ ] T002 Confirm the starting point is green: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && bun scripts/scan-evidence.ts specs/*/evidence && (cd frontend && bun run build && bun run lint && bun run test)`; if anything fails, stop and report (no file changes)
- [ ] T003 Set the release version in `package.json`; add a test in `shared/version.test.ts` that the minimum worker version is unchanged from 0.6.1 (FR-060)

---

## Phase 2: Foundational (blocks every story of increment A)

- [ ] T004 [P] Add `apportion(effective, targets)` to `shared/capacity.ts` per `data-model.md` "The division"; table tests in `shared/capacity.test.ts` for every row of `contracts/targets.md` §4, including "one target equals 0.6.1", "capacity + 1 lowers no part" and "a target leaving lowers no other part" over every capacity 0–8 and shares 1–8 for up to four targets (FR-028)
- [ ] T005 [P] Create `shared/targets.ts`: `TargetState`, `targetState(row)` in the order of `data-model.md` "Target", `isServing`, `groupDifferences(expected, read)` returning the codes of `contracts/targets.md` §2, and one sentence and action per state and hold code; table tests in `shared/targets.test.ts`; no function takes a name to decide anything (FR-018, FR-031)
- [ ] T006 [P] Extend `shared/reasons.ts` with `target_unreachable`, `group_changed_outside`, `group_missing`, `no_repositories`, `no_slot`, `permission_missing_org_runners`; tests in `shared/reasons.test.ts` that each has a sentence and none contains GitHub's own text
- [ ] T007 Add migration 9 to `src/db/schema.ts` exactly as `data-model.md` "Migration 9"; tests in `src/db/schema.test.ts`: a 0.6.1 database with an App, an installation, a repository, two hosts and active runners migrates to one `github_apps` row whose `private_key` is byte-identical to the old one, an empty `github_app`, one target, one served repository with the three cursors copied, every active runner pointing at the target, and every row of `hosts`, `capacity`, `host_offerings`, `pairing_codes` byte-identical; a database with an App and no repository gets no target; a database with no App gets nothing; `instance_id` is eight hexadecimal characters (FR-058, FR-059)
- [ ] T008 [P] Create `src/db/apps.ts`: `listApps`, `getApp`, `insertApp`, `removeApp` (key emptied and row marked in one transaction), `countApps`; tests in `src/db/apps.test.ts`: two Apps coexist; a duplicate GitHub id is refused; a removed App's row holds no key; the ninth App is refused by `countApps` users (FR-004, FR-005)
- [ ] T009 [P] Extend `src/db/installations.ts` with `appRef` on every read and write, `listByApp`, and marking an App's installations gone; tests in `src/db/installations.test.ts` (FR-008)
- [ ] T010 Create `src/db/targets.ts`: targets, served repositories and target events per `data-model.md` — `listTargets`, `getTarget`, `targetOfRepo`, `createTarget`, `addRepository`, `removeRepository`, `setShare`, `setPosition`, `setPaused`, `setHold`, `clearHold`, `setUnreachable`, `noteAnswered`, `noteLaunchFailure`, `requestRemoval`, `markRemoved`, `appendTargetEvent`, the per-repository observer cursors; tests in `src/db/targets.test.ts`: a repository cannot be live in two targets; one organization target per account; `hold_detail` passes the redaction guard and is cut at 2 KB; the ceilings (FR-014, FR-026, FR-062)
- [ ] T011 Extend `src/db/runners.ts` with `targetId`, `jobRepo`, `registeredFor(runner)`, `listActiveRunnersOfTarget`, `listSlotRunners(hostId, offering, targetId?)`; `createRunner` takes a target and writes `0` and `''` into the legacy columns for an organization target; tests in `src/db/runners.test.ts`; add a test in `tests/integration/security.test.ts` that no file under `src/` other than `src/db/runners.ts` reads `repo_id` or `repo_full_name` of `runners` (data-model.md `runners`)
- [ ] T012 Change `src/github/credentials.ts` per `contracts/github-port.md` "CredentialStore": `apps`, `addApp`, `removeApp`, `appRequest(appRef, …)`, `resolveInstallation` over every App, `listInstallations(appRef)`, `appInfo(appRef)`, `installationToken(installationId, narrow?)` with the App taken from the installation; remove `status`, `slug`, `installationId`, `saveInstallation`, `saveApp`, `created`; tests in `src/github/credentials.test.ts`: each installation is signed for with its own App's key; adding an App leaves the first App's row and installations byte-identical; no method returns or logs a key (FR-005, FR-006, FR-008)
- [ ] T013 Change `src/github/client.ts` per `contracts/github-port.md`: `Place`; runner calls for both kinds; the runner-group calls; every repository call takes the installation; rate headers handed to a recorder; tests in `src/github/client.test.ts` for each endpoint's path and body, that no call can express `visibility: "all"` or `allows_public_repositories: true`, and that a partial listing throws (FR-016, FR-039)
- [ ] T014 Extend `src/github/fake.ts` with organizations, runner groups (settings, membership, default group), organization-level runners, several Apps and installations, per-installation refusal, suspension and rate limiting, and a refusal to create a group "as the plan does not allow"; it refuses a public repository in a group that does not allow them and never offers an organization runner's job to a repository outside its group; tests in `src/github/fake.test.ts` (research R11)
- [ ] T015 Change `src/core/request-budget.ts` to take its limit and reserves as parameters, and `src/core/context.ts` to hold one budget (1,500 an hour) and one rate reading per installation, `core.limits.rateOf(installationId)`, and `core.access` keyed by target; tests in `src/core/request-budget.test.ts`: one installation's charges never refuse another's (FR-038, FR-039)
- [ ] T016 Add `placeOf(core, runner)` to `src/core/lifecycle.ts` and make every GitHub step take it: `src/core/lifecycle.ts`, `src/core/start.ts`, `src/core/claim.ts`, `src/core/reconciler.ts`, `src/core/capacity.ts`, `src/core/revoke.ts`, `src/core/interrupted.ts`, `src/core/reconcile.ts`; `launchRunner` takes a target; the code must compile with `getSettings(...).repo` no longer read by any of them; existing tests pass with one repository target made by a helper (T018)
- [ ] T017 Change `src/core/access.ts` to one cached answer per target (`current(targetId)`, `refusal(targetId)`, `refreshIfStale(targetId)`, `watch`, `record`, `invalidate`), with one listing of an installation's repositories answering for all its targets; tests in `src/core/trust.test.ts` and a new `src/core/access.test.ts`: an answer for one target is never returned for another (FR-021, FR-022, FR-047)
- [ ] T018 Add to `tests/support.ts` a helper that makes N Apps, installations and targets of either kind on the fake GitHub and serves repositories through them; convert the existing single-repository helper to call it with one repository target, so that existing suites keep their meaning
- [ ] T019 Replace `connectedRepo` readers: `src/core/cloud-switch.ts`, `src/core/cloud-guards.ts`, `src/core/heartbeat.ts`, `src/core/cloud-view.ts`, `src/core/spend.ts`, `src/core/snapshot.ts` use `primaryRepo(core)` (the served repository named in `settings`, with its target's installation) in `src/core/targets.ts`; `src/db/settings.ts` `setRepo` no longer requires a drained pool and refuses a repository that is not served; tests in `src/db/settings.test.ts` and `src/core/cloud-switch.test.ts` (FR-044)

**Checkpoint**: `bun tsc --noEmit && bun test` green; `grep -rn "installationId()" src` and `grep -rn "saveApp" src` print nothing. Behaviour with one App and one repository target is 0.6.1's.

---

## Phase 3: User Story 1 — Keep a GitHub App for each account (P1) 🎯 first visible step

**Goal**: any number of Apps, added without touching another, listed, removable when unused.

**Independent Test**: with the fake, create two Apps for two accounts; both keys sealed; each installation asked with its own App; removing is refused while a target uses the App.

### Tests for User Story 1

- [ ] T020 [P] [US1] Route tests in `src/routes/github-app.test.ts`: `/new?owner=` while an App exists and runners run stores a second App and leaves the first App's row, installations, targets and runners byte-identical; a callback with another flow's state stores nothing; the ninth App is `409 app_ceiling`; `?recreate=1` is `410`; the manifest for an organization owner requests `organization_self_hosted_runners: write` and no `administration`, and for a person requests `administration: write` (US1 scenarios 1, 7; FR-006, FR-007, FR-012)
- [ ] T021 [P] [US1] Security tests in `tests/integration/security.test.ts`: no response of any route, no log line and no stored event of a run that adds two Apps contains either key or any installation token; an installation of App B is "not found" when asked through App A; `DELETE` of an App leaves no key in the database file (US1 scenarios 2, 5; FR-005, FR-008, SC-012)

### Implementation for User Story 1

- [ ] T022 [US1] Rewrite `src/routes/github-app.ts`: `/new` always adds, with a flow id in the state cookie and the asked-for owner and visibility kept in memory for ten minutes; `APP_PERMISSIONS` becomes `permissionsFor(owner)`; `/created` calls `addApp`; `/install?app=`; `/installed` resolves over every App and records `app_ref` (FR-007, FR-012)
- [ ] T023 [US1] Change `src/core/installations.ts` to list, refresh, accept and view installations per App, and to compare what each installation granted against what its targets need (`comparePermissions` in `shared/cloud.ts` gains the use: organization target, repository target, none yet); tests in `src/core/installations.test.ts` and `shared/cloud.test.ts` (FR-009, FR-011)
- [ ] T024 [US1] Add `GET /api/github/apps` and `DELETE /api/github/apps/:appRef` to `src/routes/api.ts` per `contracts/operator-api.md`, with `app_added` and `app_removed` in the change record; tests in `src/routes/api.github.test.ts`: `409 app_in_use` names the targets; removal answers the settings address (FR-010, FR-062)
- [ ] T025 [P] [US1] Create `frontend/src/components/AppsSection.tsx` (one row per App: owner, name, created private or public with the warning for public, installations with Accept, permissions by use, Remove with what remains to do at GitHub; "Add a GitHub App" with the owner field of 0.6.1) and use it in `frontend/src/pages/Settings.tsx` in place of the single-App block; tests in `frontend/src/components/AppsSection.test.tsx` (US1 scenarios 3–6; FR-011)
- [ ] T026 [US1] Add `apps` to `shared/snapshot.ts` and `src/core/snapshot.ts`, keep `github` filled from the first App for one release, update `frontend/src/test/fixtures.ts`; tests in `src/core/snapshot.test.ts`: zero, one and two Apps; no secret field

**Checkpoint**: two Apps can be stored and listed; nothing is served through the second yet.

---

## Phase 4: User Story 2 — Serve an organization's repositories from one group of runners (P1)

**Goal**: served repositories; an organization target with a closed runner group; registration at organization level.

**Independent Test**: with the fake, serve two repositories of an organization; the group is `selected`, closed to public repositories, with those two members; runners register into it; an outside change holds the target.

### Tests for User Story 2

- [ ] T027 [P] [US2] Tests in `src/core/runner-group.test.ts`: creation settings; name with the instance id, and a suffix when the name is taken by a foreign group; every difference of `contracts/targets.md` §2 sets the hold, writes nothing and withdraws idle runners; "Put back" patches, writes members, reads back and clears only when as expected; members are written as a whole list and only when the reading equals `group_written`; a group whose id is not recorded is never written (US2 scenarios 1, 6, 10; FR-016 to FR-019)
- [ ] T028 [P] [US2] Integration tests in `tests/integration/targets.test.ts` "organization": two served repositories share one idle runner (the fake hands a job of either to it); a third, unserved repository's job is never handed to it; adding a repository re-registers nothing; removing one takes it out of the group at once and leaves its running job; a member turned public is removed before the next registration; missing permission and a refused group each give the stated refusal and offer repository level (US2 scenarios 2–5, 7–9; FR-020, FR-022, FR-023, SC-005)
- [ ] T029 [P] [US2] Claim tests in `src/core/claim.test.ts`: for an organization target the checks of `contracts/targets.md` §3 run before the registration, each refusal ends the launch with its reason and holds the target, never the host offering; the configuration is minted with the recorded group id and for no other (FR-018, FR-033)

### Implementation for User Story 2

- [ ] T030 [US2] Create `src/core/runner-group.ts`: `ensureGroup`, `readGroup` (cached 10 s), `compare`, `holdOnDifference`, `restoreGroup`, `writeMembers`, `deleteGroupWhenEmpty`, with a security event `runner_group_changed` (add the kind to `src/db/events.ts`) (FR-016 to FR-019, FR-025)
- [ ] T031 [US2] Create `src/core/targets.ts`: `serve(add, remove, by)` deriving targets from served repositories per FR-015 (create, extend, shrink, remove), `setUp` for an organization target, `move`, `pause`, `resume`, `remove`, `primaryRepo`; every change recorded as a target event (FR-013 to FR-015, FR-020, FR-024, FR-025)
- [ ] T032 [US2] Extend `src/core/claim.ts` and `src/core/start.ts` with the per-kind checks and the mint for a `Place`; a refusal counts against the target (`noteLaunchFailure`) (FR-021, FR-022, FR-033)
- [ ] T033 [US2] Add `GET /api/github/repos` (extended), `PUT /api/served-repositories`, `GET /api/targets/:id`, `POST /api/targets/:id/group/restore`, `POST /api/targets/:id/move`, `DELETE /api/targets/:id` to `src/routes/api.ts` per `contracts/operator-api.md`; tests in a new `src/routes/targets.test.ts`: every refusal of the contract; nothing accepts a group id from the request (FR-013, FR-026)
- [ ] T034 [P] [US2] Create `frontend/src/components/ServeRepositories.tsx` (accounts, their private repositories with a tick each, the App through which each is reached, what is missing and where to grant it, "Add a GitHub App for another account") reachable from `frontend/src/pages/Dashboard.tsx` and `frontend/src/pages/Settings.tsx`; the old repository picker becomes the primary-repository choice; tests in `frontend/src/components/ServeRepositories.test.tsx` and `frontend/src/pages/Settings.test.tsx` (FR-013, FR-056, SC-002)
- [ ] T035 [US2] Extend the reconciler's listing in `src/core/reconciler.ts` to list per target through `listRunners(place)`, at most one listing per installation per tick with targets taking turns, and to show runners in the group that have no record as unrecognised for that target; tests in `src/core/reconciler.test.ts` (FR-040)

**Checkpoint**: an organization's served repositories are served from one group; a repository target still works as in 0.6.1.

---

## Phase 5: User Story 3 — A personal-account repository beside it, each target with its share (P1)

**Goal**: several targets on one pool, divided by share; per-host rules intact.

**Independent Test**: two targets on two hosts; parts per host for several capacities and shares; no host above capacity; drain withdraws both targets' idle runners.

### Tests for User Story 3

- [ ] T036 [P] [US3] Tests in `src/core/capacity.test.ts`: the plan per target for the tables of `contracts/targets.md` §4; a target below its part does not launch while the host is at capacity; a change of share, order or serving state withdraws idle runners only; a paused target's part goes to the other and returns from idle runners only (US3 scenarios 1–3, 6, 7; FR-028 to FR-031)
- [ ] T037 [P] [US3] Integration test in `tests/integration/targets.test.ts` "pool": over a scripted hour with two targets, two hosts, share changes, a pause and a drain, sample every tick: no host above its capacity or maximum over all targets; drain is confirmed only when both targets' listings and the host agree; with one target every sample equals 0.6.1's for the same script (US3 scenarios 4, 5; FR-027, FR-034, SC-004)
- [ ] T038 [P] [US3] Extend `tests/integration/extra-labels.test.ts`: runners of two targets on one host carry identical labels; a job of each served repository asking the shared extra label is taken by a runner of its own target and never by the other's (US3 scenarios 8, 9; FR-035)

### Implementation for User Story 3

- [ ] T039 [US3] Change `runCapacityStep` and `confirmDrain` in `src/core/capacity.ts`: for each offering compute `apportion` over the serving targets, plan and launch per target with the host-wide limit of `data-model.md`, retire per target, attribute registration failures to the target and engine or image failures to the offering, confirm drain over every reachable target (FR-027 to FR-034)
- [ ] T040 [US3] Add `PUT /api/targets/:id` (share, position, paused) to `src/routes/api.ts`; tests in `src/routes/targets.test.ts` (FR-028, FR-062)
- [ ] T041 [US3] Add `targets`, `served`, `RunnerView.targetId` / `targetLabel` / `jobRepo` and the per-offering `division` to `shared/snapshot.ts` and `src/core/snapshot.ts` per `data-model.md`, with "can take a job now" and its one reason; tests in `src/core/snapshot.test.ts`: `no_slot` named on the target and the host (FR-032, FR-052 to FR-055)
- [ ] T042 [P] [US3] Create `frontend/src/components/TargetList.tsx`, `TargetRow.tsx`, `TargetDetail.tsx` and `targetText.ts` (the information of research R8; no layout beyond a dense row and an expansion), add the division line to `frontend/src/components/OfferingRow.tsx` and the "for" and "ran" columns to `frontend/src/components/RunnerList.tsx`; tests beside each; 16 targets render without truncating a state (FR-052 to FR-055)

**Checkpoint**: the lab's shape works against the fake — one organization target, one personal-account target, two hosts.

---

## Phase 6: User Story 4 — What each repository saved, and the total (P1)

**Goal**: observation of every served repository; savings per repository, per account, total.

**Independent Test**: jobs of three repositories on two targets; minutes and saving per repository, account, host and in total; attribution by the runner, never by labels.

### Tests for User Story 4

- [ ] T043 [P] [US4] Tests in `src/core/job-observer.test.ts`: every served repository is visited in turn within its installation, each every `max(60 s, R × 20 s)`; cursors, "complete since" and "behind" are per repository; one installation's budget pressure leaves the other's visits unchanged; a repository no longer served is not visited and keeps its rows (FR-037, FR-038)
- [ ] T044 [P] [US4] Tests in `src/db/jobs.test.ts` and `src/core/spend.test.ts`: a job is an own runner's only when id and name both match a record of the target that serves its repository; totals by repository, by account and by host sum to the total; a repository's incompleteness marks its line and the total only (US4 scenarios 1, 3, 4; FR-041, FR-043, SC-009)

### Implementation for User Story 4

- [ ] T045 [US4] Change `src/core/job-observer.ts` to loop over served repositories per installation with per-repository cursors from `src/db/targets.ts` and per-installation budgets; routing stays told only for the primary repository until increment B (FR-037, FR-038, FR-044)
- [ ] T046 [US4] Change correlation in `src/core/lifecycle.ts` and `src/core/reconciler.ts`: look in stored observations first, then scan the target's repositories in turn; write `job_repo_id` and `job_repo_full_name` on the runner; tests in `src/core/reconciler.test.ts` (FR-042)
- [ ] T047 [US4] Extend `src/db/jobs.ts` and `src/core/spend.ts` with `byRepository` and `byAccount` and the per-target saving used by the snapshot; `shared/cloud-view.ts` types (FR-043)
- [ ] T048 [P] [US4] Show savings per repository grouped by account with subtotals in `frontend/src/pages/Spend.tsx` and `frontend/src/components/SpendTable.tsx`, the total and per-target figure in `frontend/src/components/SavingsCard.tsx`, and waiting jobs with their repository in `frontend/src/components/AvailabilityCard.tsx` and `UnservedJobs.tsx`; own label sets per repository in `src/core/cloud-view.ts`; tests beside each (US4 scenarios 2, 5, 6; FR-036, FR-046)

**Checkpoint**: savings per repository and in total are shown.

---

## Phase 7: User Story 5 — One account's trouble does not stop the others (P1)

**Goal**: fencing per target and installation; the unreachable target; limits per installation.

**Independent Test**: refuse one installation's token, limit its requests, remove one repository from it; after each the other target and every host are unchanged.

### Tests for User Story 5

- [ ] T049 [P] [US5] Integration tests in `tests/integration/targets.test.ts` "failure": with two targets on two Apps, suspend one installation — the other's runners, replacements and records are byte-identical to a run without the suspension, and it receives the freed part; ten minutes after the last answer the unreachable target's idle runners are stopped by a `stop` to their hosts and listed as left behind; a host returning meanwhile reconciles and serves the other target; when tokens are issued again the target serves by itself after its group reads as expected (US5 scenarios 1–3, 6; FR-047 to FR-050, SC-007)
- [ ] T050 [P] [US5] Tests in `src/core/reconciler.test.ts` and `src/github/client.test.ts`: a rate limit on one installation is never read as lost access, slows only that installation's optional requests in 006's order, and is shown; a repository removed from an organization target's installation leaves the group and the target keeps serving the rest (US5 scenarios 4, 5; FR-051)

### Implementation for User Story 5

- [ ] T051 [US5] Add `fencedTarget` to `src/core/reconciler.ts` and wrap every per-target step (listing, access, group reading, correlation, withdrawal); remember a token failure per installation for one tick; set and clear `unreachable` through `src/db/targets.ts` with events (FR-047, FR-048, FR-050)
- [ ] T052 [US5] Implement the ten-minute rule in `src/core/reconciler.ts`: idle runners of an unreachable target are stopped on their hosts, ended as `target_unreachable`, kept as left behind until GitHub confirms or the operator dismisses (`POST /api/targets/:id/left-behind/:runnerId/dismiss` in `src/routes/api.ts`); a runner that turns out to have taken a job is marked possibly interrupted through `src/core/interrupted.ts` (FR-048)
- [ ] T053 [US5] Make host reconciliation in `src/core/reconcile.ts` and the `waiting_for_github` step in `src/core/reconciler.ts` need listings only from reachable targets (FR-049)
- [ ] T054 [P] [US5] Show per target the unreachable reason with what to do, the left-behind list, and the requests left with their read time in `frontend/src/components/TargetRow.tsx` and `TargetDetail.tsx`; tests beside each (US5 scenario 7; FR-039, FR-052)

**Checkpoint**: every failure of `research.md` R9 is contained to its target.

---

## Phase 8: User Story 6 — Upgrade from 0.6.x (P1)

**Goal**: the upgrade verified end to end.

- [ ] T055 [P] [US6] Extend `tests/integration/upgrade.test.ts`: a 0.6.1 database with one App, a connected repository, two hosts and running runners → migration 9 → first ticks start and stop nothing beyond what 0.6.1 would for the same script; the fake GitHub's request log holds no write caused by the upgrade and no runner-group call at all; the App's key still signs; the repository is served and primary; a database from 0.6.0 (migration 7) upgrades through 8 and 9 to the same state (US6 scenarios 1–3, 5; FR-058, SC-008)
- [ ] T056 [P] [US6] Replay a recorded 0.6.1 worker session (poll, claim, events, reconcile) against the new server for a repository target and for an organization target in `tests/integration/upgrade.test.ts`; assert in `tests/integration/security.test.ts` that no worker response contains an account, repository or group name (US6 scenario 4; FR-060, SC-011)
- [ ] T057 [US6] Implement the offer of US6 scenario 6 in `src/core/targets.ts` and `frontend/src/components/ServeRepositories.tsx`: serving a second repository of an organization whose first is a repository target proposes the move, names the runners to be withdrawn and acts only on confirmation; tests in `tests/integration/targets.test.ts` (FR-024)

---

## Phase 9: User Story 7 — Accept increment A, with redacted evidence (P1, last in A)

- [ ] T058 [P] [US7] Extend `src/core/evidence.ts` and `src/core/cloud-evidence.ts` with targets, shares, parts and placeholders for account and repository names, and add `GET /api/targets/:id/evidence`; tests in `src/core/evidence.test.ts`: the same name always gets the same placeholder within one export; no real name, key or token appears (FR-057)
- [ ] T059 [P] [US7] Extend `tests/integration/docs.test.ts`: `specs/010-several-repositories/evidence/acceptance-report-a.md` has rows A-01 to A-26, its summary reads not accepted while a required row is pending, and `evidence/README.md` says that no simulated row may stand in for a live one (FR-065)
- [ ] T060 [US7] Fill section 3 (simulated checks) of `specs/010-several-repositories/evidence/acceptance-report-a.md` from the suite as run, leaving every live row **LIVE VALIDATION PENDING**; run `bun scripts/scan-evidence.ts specs/*/evidence`

---

## Phase 10: Polish, increment A

- [ ] T061 [P] Write `docs/repositories.md` (Apps per account; serving a repository; what a target is; what an organization's runners can reach and that the group is the boundary; equal trust between served repositories; permissions per kind of App; shares and "no slot"; the limits of increment A) and update `README.md`, `docs/operator-guide.md`, `docs/hosts.md`, `docs/cloud-runners.md`, `SECURITY.md`; extend `tests/integration/docs.test.ts` with the sentences of FR-063 and FR-064 and that no guide still says there is one connected repository or one App
- [ ] T062 [P] Update `frontend/src/components/TrustedNotice.tsx` and the isolation warning in `frontend/src/components/HostCard.tsx` to name every served repository and to say "between repositories"; tests beside each (FR-063)
- [ ] T063 Point `CLAUDE.md` at `specs/010-several-repositories/plan.md` and its artifacts; no other line of it changes
- [ ] T064 [P] Add a test in `tests/integration/security.test.ts` that the source holds no inline deferred-work marker added by this feature, and file the eight items of `research.md` R12 as GitHub issues, linking each from `specs/010-several-repositories/tasks.md` "Deferred work" (FR-066)
- [ ] T065 Run [quickstart.md](./quickstart.md) section A and section C in full; record the commands and results in `specs/010-several-repositories/evidence/acceptance-report-a.md` section 3
- [ ] T066 Close issue #48's increment-A part by reference in the pull request description, listing what increments B to D still owe (no file changes)

---

# Increment B — the switch, budgets, reported spend and heartbeat per repository

## Phase 11

- [ ] T067 Gate: increment A is released; owner decision 5 is recorded in `specs/010-several-repositories/spec.md`; re-plan this phase in detail in `specs/010-several-repositories/plan.md` and number its migration by merge order
- [ ] T068 Add the migration creating `repository_switch` and `usage_readings.account_login` in `src/db/schema.ts`, copying the primary repository's state; tests in `src/db/schema.test.ts` (FR-067, FR-073)
- [ ] T069 Key `src/db/cloud.ts`, `src/core/cloud-switch.ts` and `src/core/cloud-guards.ts` by repository: reading, deriving, pending change, switch-back, "changed outside", each per repository within its installation's budget; tests in `src/core/cloud-switch.test.ts` and `src/core/cloud-guards.test.ts` (FR-067, FR-069, FR-076)
- [ ] T070 Implement switching one repository, a target or all in `src/core/cloud-switch.ts` and `src/routes/cloud.ts`, one outcome per repository, a failure for one neither undoing nor hiding the others; tests in `src/routes/cloud.test.ts` (FR-068, SC-013)
- [ ] T071 Read reported spend per account in `src/usage/github-billing.ts` and `src/core/spend.ts`, sum it, mark the total incomplete when an account could not be read; budgets and estimates over every served repository; tests in `src/usage/github-billing.test.ts` and `src/core/spend.test.ts` (FR-070, FR-071)
- [ ] T072 Make the heartbeat per repository in `src/core/heartbeat.ts`, `src/db/heartbeat.ts` and `src/routes/api.ts`; tests in `src/core/heartbeat.test.ts` and `tests/integration/heartbeat-pool.test.ts` (FR-072)
- [ ] T073 [P] Evaluate the architecture and "can now run on a host" warnings per repository in `src/core/cloud-view.ts`; tests in `src/core/cloud-view.test.ts` (FR-075)
- [ ] T074 [P] Show a state per repository, the scoped switch dialog and per-account spend in `frontend/src/components/CloudCard.tsx`, `SwitchDialog.tsx`, `CloudSettings.tsx`, `HeartbeatSettings.tsx` and `frontend/src/pages/Spend.tsx`; tests beside each
- [ ] T075 [P] Make the cloud evidence per repository with placeholders in `src/core/cloud-evidence.ts`; tests in `src/core/cloud-evidence.test.ts` (FR-074)
- [ ] T076 Remove the primary repository (`PUT /api/github/repo`, `primaryRepo`) from `src/routes/api.ts`, `src/core/targets.ts` and the frontend; write the acceptance report for B in `specs/010-several-repositories/evidence/` with every live row pending; update `docs/cloud-runners.md` (FR-073)

---

# Increment C — idle capacity follows waiting jobs

## Phase 12

- [ ] T077 Gate: increment A is released; re-plan this phase in detail in `specs/010-several-repositories/plan.md` and number its migration by merge order
- [ ] T078 [P] Add `lend(parts, demand, reserves)` to `shared/capacity.ts` as a pure function over the parts of `apportion`, the matching waiting jobs per target and the reserves; table tests in `shared/capacity.test.ts`: no loan without demand; never the reserve; never from a target with its own demand; the sum never exceeds capacity; with lending off the parts are increment A's (FR-077, FR-078, FR-083)
- [ ] T079 Count matching waiting jobs per target and host offering from `job_observations` in `src/db/jobs.ts` and `src/core/cloud-view.ts`, a job matching only when every label is carried by that offering's runners; tests in `src/db/jobs.test.ts` (FR-081)
- [ ] T080 Apply loans in `src/core/capacity.ts`: withdraw an idle runner of the lender, register for the borrower only after GitHub confirmed the withdrawal, give a freed slot first to a target below its part with a job waiting, never stop a busy runner; tests in `src/core/capacity.test.ts` and `tests/integration/targets.test.ts` "lending" (FR-079, FR-080, SC-014)
- [ ] T081 Add `targets.reserve` and the instance-wide lending setting in `src/db/schema.ts`, `src/db/targets.ts`, `src/db/settings.ts` and `src/routes/api.ts`; tests beside each (FR-078, FR-083)
- [ ] T082 [P] Show lent slots (to which target, since when) and the observation delay in `frontend/src/components/OfferingRow.tsx` and `TargetDetail.tsx`; tests beside each (FR-082)
- [ ] T083 Write the acceptance report for C in `specs/010-several-repositories/evidence/` with every live row pending; update `docs/repositories.md`

---

# Increment D — narrowing

## Phase 13

- [ ] T084 Gate: increment A is released (and B, for T087); re-plan this phase in detail in `specs/010-several-repositories/plan.md` and number its migration by merge order
- [ ] T085 Limit a target to chosen hosts in `src/db/targets.ts`, `src/core/capacity.ts`, `src/core/cloud-view.ts` and `src/routes/api.ts`: no part on other hosts; own label sets narrowed; tests beside each (FR-084, FR-036)
- [ ] T086 Serve one repository of an organization as a target of its own in `src/core/targets.ts` (`move` to `repository`): out of the group and read back before anything is registered for it; tests in `tests/integration/targets.test.ts` (FR-085)
- [ ] T087 Support an organization-wide switch variable in `src/github/client.ts` and `src/core/cloud-switch.ts` where the installation granted organization "Variables", a repository's own variable taking precedence; tests in `src/core/cloud-switch.test.ts` (FR-086)
- [ ] T088 [P] Per-target extra labels in `shared/labels.ts`, `src/core/start.ts` and `frontend/src/components/TargetDetail.tsx`, validated as a host's extra labels are; tests beside each; write the acceptance report for D in `specs/010-several-repositories/evidence/` (FR-087)

---

## Dependencies & Execution Order

### Phase dependencies

- **Phase 1** → **Phase 2** → everything else.
- **Phase 3 (US1)** needs Phase 2. **Phase 4 (US2)** needs Phase 3 (a second App is how an organization is reached in the lab, though an organization target also works with one App).
- **Phase 5 (US3)** needs Phase 4's `serve` and listing. **Phase 6 (US4)** needs Phase 5's targets in the snapshot. **Phase 7 (US5)** needs Phases 4 and 5.
- **Phase 8 (US6)** needs Phases 2 to 5; T057 needs T031 and T034.
- **Phase 9** and **Phase 10** last.
- **Phases 11, 12, 13** each need Phase 10; they do not need each other, except T087, which needs Phase 11.

### Story independence

US1 is testable alone after Phase 2. US2 and US3 are each testable with the fake once their own phase is done. US4 and US5 add to a working pool and can be built in either order. US6's tests can be written at any time after T007.

### Parallel opportunities

- Phase 2: T004, T005, T006, T008, T009 together; T012, T013, T014 touch different files but meet in T016.
- Within each story, the test tasks marked `[P]` together, and the frontend task beside the server tasks.
- T061, T062, T064 together.

### Parallel example: User Story 2

```text
T027 src/core/runner-group.test.ts
T028 tests/integration/targets.test.ts ("organization")
T029 src/core/claim.test.ts
T034 frontend/src/components/ServeRepositories.tsx
```

## Implementation strategy

1. **Foundation first, behaviour unchanged**: after Phase 2, one App and one repository target behave exactly as 0.6.1; the whole existing suite is the proof.
2. **Then the owner's sentence**: Phase 3 fixes "the single app issue".
3. **Then the lab**: Phases 4 and 5 make an organization target and a personal-account target share the hosts. This is the first point at which the lab could go into service; Phases 6 and 7 are what make it safe to leave running.
4. **Live checks A-04 to A-07 come before real work** is put on an organization target: they decide whether the boundary the design read is the boundary GitHub enforces.

## Deferred work (to be filed as GitHub issues, never as TODOs)

From `research.md` R12; T064 files them and links each here.

1. Restrict a runner group to named workflows where the plan offers it.
2. Enterprise-level runner groups.
3. A user-to-server flow for a personal account's billing figures.
4. Narrow every installation token to the repositories and permissions of the call.
5. Webhook-driven observation instead of polling.
6. A runner image per target.
7. Import an existing App by its key.
8. Rotate an App's key from the dashboard.

## Notes

- Increment A is 66 tasks; B 10, C 7, D 5 at plan level.
- No task edits `worker/`. If one seems to need it, the design is being misread: stop and report.
- Every task that touches `src/github/client.ts` keeps the rule that a failure is a class and never GitHub's text.
- Live validation is never a task's completion criterion; it is the acceptance report's.
