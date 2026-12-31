# Tasks: Several Repositories Across Several Accounts

**Input**: Design documents in `specs/010-several-repositories/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Revised 2026-12-27 to the owner's decisions** (spec.md, Clarifications): runner groups for organizations; one pool of capacity allocated by demand with a standing minimum, in the first increment (the former increment C is gone); the organization permission added to the existing App; public repositories never served, an override deferred.

**Tests**: Included. "Adding an App changes nothing of another", "a runner group is never widened", "a public repository is never served", "one target's failure stops no other", "a host never exceeds its capacity over all targets", "no busy runner is ever withdrawn", "the worker interface did not change" and "no key leaves the server" are requirements.

**Prerequisite**: release 0.6.1 on `main`, migration 8 (checked 2026-12-27: unchanged). The reskinned frontend (`claude/dashboard-reskin`) is merged into this branch first.

**Increments.** Phases 1–10 are **increment A** (release 0.7.0, migration 9), complete and releasable on their own. Phase 11 is **B**, phase 12 **D**; each is re-planned in detail when it starts.

**Conventions**: tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `Clock`, stand-in workers); no `mock.module`, no sleeps. Nothing here needs a real GitHub; what does is in [quickstart.md](./quickstart.md) section B and stays LIVE VALIDATION PENDING.

---

# Increment A — several Apps, served repositories, one pool allocated by demand

## Phase 1: Setup

- [x] T001 Confirm the starting point: `package.json` says `0.6.1`, `SCHEMA_VERSION` is 8, `origin/main` has not moved; merge `claude/dashboard-reskin`
- [x] T002 Confirm the starting point is green: `bun tsc --noEmit && bun test`
- [x] T003 Set the release version 0.7.0 in `package.json`; the minimum worker version is unchanged (FR-060)

## Phase 2: Foundational (blocks every story)

- [x] T004 `shared/allocation.ts`: the pure `allocate` of `data-model.md` and `research.md` R3; `shared/allocation.test.ts`: the table of `contracts/targets.md` §4 and fuzzed properties (never exceeds capacity, never withdraws a busy runner, minimum and maximum hold, settles, no A→B→A within the window) (FR-028 to FR-030, FR-077 to FR-083, SC-015)
- [x] T005 `shared/targets.ts`: target states, `groupDifferences`, one sentence and action per state and hold; `shared/targets.test.ts`
- [x] T006 `shared/cloud.ts`: the permission group "organization" — Organization "Self-hosted runners: Read and write", organizations only, optional, with the same granted / awaiting approval / not requested read-back as other added permissions (FR-012)
- [x] T007 Migration 9 in `src/db/schema.ts` per `data-model.md`; `src/db/schema.test.ts`: a 0.6.1 database with an App, an installation, a repository, hosts and runners migrates to one `github_apps` row with a byte-identical sealed key, an empty `github_app`, one repository target, the primary repository and installation kept, runners attached to the target, every host row unchanged (FR-058, FR-059)
- [x] T008 `src/db/targets.ts`: targets, served repositories, target events; ceilings (16 targets, 50 repositories); `src/db/targets.test.ts`
- [x] T009 `src/db/runners.ts`: `targetId`, `jobRepo`; `createRunner` takes a target
- [x] T010 `src/github/credentials.ts`: `apps`, `addApp`, `removeApp`, per-App requests, tokens through the installation's own App; the primary path's `status`, `slug`, `installationId` kept; ceiling of 8 Apps; `src/github/credentials.test.ts` (FR-004 to FR-008)
- [x] T011 `src/github/client.ts`: `Place`; runner calls for both kinds; runner-group calls; observation calls take an installation; rate headers recorded per installation; no call can express `visibility: "all"` or public repositories allowed
- [x] T012 `src/github/fake.ts`: several Apps and installations, organizations, runner groups with membership, organization-level runners, per-installation suspension, failure and rate limiting, a plan that refuses groups, and job matching by labels **and** by what the runner's target reaches
- [x] T013 `src/core/context.ts`, `src/core/request-budget.ts`: one request budget and one rate reading per installation; a monitor per target (FR-038, FR-039)
- [x] T014 `placeOf(core, runner)` in `src/core/lifecycle.ts`; every GitHub step about a runner takes it (`start`, `claim`, `reconciler`, `capacity`, `revoke`, `interrupted`, `reconcile`); with one repository target the calls are 0.6.1's

**Checkpoint**: the whole earlier suite passes unchanged in meaning.

## Phase 3: User Story 1 — a GitHub App for each account

- [x] T015 [US1] `src/routes/github-app.ts`: `/new?add=1&owner=` adds a further App while runners run; the callback is bound to its flow and touches no other App; `?recreate=1` is `410`; `/install?app=`; `/installed` records the installation against the App that knows it; an organization's manifest requests the organization permission
- [x] T016 [US1] `GET /api/github/apps`, `DELETE /api/github/apps/:appRef` (refused while a target uses it; key erased; answers where the App still exists at GitHub) in `src/routes/api.ts`; `src/core/installations.ts` lists installations per App with permissions granted against needed
- [x] T017 [US1] Tests in `src/routes/github-app.test.ts`, `src/github/credentials.test.ts`, `tests/integration/targets.test.ts`: two Apps coexist; the ninth is refused; removal refused in use; the key is not in any response, log line or the stored data after removal

## Phase 4: User Story 2 — an organization's repositories from one runner group

- [x] T018 [US2] `src/core/targets.ts`: `serveRepositories` (add, remove), deriving targets; the organization group — created `selected`, public not allowed, named with the instance id, never adopting a group it did not create; member changes by whole-list write after a reading; removal of a target drains then deletes its group (FR-013 to FR-020, FR-025, FR-026)
- [x] T019 [US2] The group watch: read before each registration (at most 10 s old) and every 60 s; any difference holds the target, withdraws its idle runners, records it; `restoreGroup` puts it back on the operator's request only (FR-018, FR-022)
- [x] T020 [US2] Fallback: permission missing or the plan refusing a group → repository-level targets for that organization, said on the target (FR-023)
- [x] T021 [US2] Public repositories: only private ones are offered or accepted; a served one that turns public is stopped with a notice (FR-014)
- [x] T022 [US2] Routes: `GET /api/github/repos` (every accepted installation, with what each repository can be served as), `PUT /api/served-repositories`, `GET/PUT /api/targets/:id`, `POST /api/targets/:id/group/restore`; `PUT /api/github/repo` chooses the primary repository
- [x] T023 [US2] Tests in `src/core/targets.test.ts`: creation, membership, tampering (visibility, public allowed, members), put back, group deleted, name taken, plan refusal, public refused, turned public, ceilings, API validation

## Phase 5: User Stories 3 and 9 — one pool, allocated by demand

- [x] T024 [US3] `src/core/capacity.ts`: per host offering, `planCapacity` decides how many, `allocate` decides for which target; launches name their target; withdrawals for a move, a maximum or a target not serving; recent moves kept for the hysteresis (FR-027 to FR-031)
- [x] T025 [US9] Demand: waiting jobs per target that an offering's labels can serve, not already covered by a standing runner of the target on another host (`src/core/demand.ts`) (FR-081)
- [x] T026 [US3] `src/core/claim.ts`: the checks before a registration per target kind; a refusal ends that launch and delays the target only, never the host offering (FR-021, FR-022, FR-033)
- [x] T027 [US3] `src/core/reconciler.ts`, `src/core/reconcile.ts`: one listing per target place; drain confirmed over every target; a host's reconciliation waits only for reachable targets (FR-034, FR-049)
- [x] T028 [US3] Tests in `tests/integration/targets.test.ts`: two organizations and a personal repository on two hosts; no host above capacity; a job of one target never taken by another's runner (the fake matches by reach); a burst on one target pulls idle capacity from another and it returns; drain over several targets; pause

## Phase 6: User Story 4 — savings per repository, per account, total

- [x] T029 [US4] `src/core/job-observer.ts`: every served repository observed, its own cursors, within its installation's budget, repositories of one installation taking turns (FR-037, FR-038)
- [x] T030 [US4] Attribution by the runner's GitHub id within its target; a runner of an organization target records the repository of its job (FR-041, FR-042)
- [x] T031 [US4] `src/core/spend.ts`, `shared/spend.ts`: own-runner jobs, minutes and saving per repository, per account, and the total; a repository no longer served keeps its past figures (FR-043)
- [x] T032 [US4] Tests in `src/core/spend.test.ts`, `src/core/job-observer.test.ts`

## Phase 7: User Story 5 — one account's trouble stops no other

- [x] T033 [US5] Per-target fencing in every step; unreachable (credentials refused) against limited; slots of a target that is not serving go to the others; idle runners of an unreachable target stopped after ten minutes and listed (FR-047 to FR-051)
- [x] T034 [US5] Tests in `tests/integration/targets.test.ts`: App suspended, installation rate-limited, repository removed from an installation — the other targets' runners, replacements and records unchanged

## Phase 8: User Story 6 — upgrade from 0.6.x

- [x] T035 [US6] `tests/integration/upgrade.test.ts`: a real 0.6.1 database (one App, one repository, paired hosts, active runners) upgrades with no re-pairing, nothing written to GitHub, the first tick starting and stopping nothing more than 0.6.1 would; the older-worker stand-ins keep working (FR-058, FR-060)

## Phase 9: Dashboard

- [x] T036 `shared/snapshot.ts`, `src/core/snapshot.ts`: `apps`, `targets`, `served`; each runner's target and job repository (FR-052 to FR-055)
- [x] T037 Frontend, in the reskinned look: a compact targets table (account, kind, repositories, idle / busy / min / max, state, attention) with rows that open; the runner's target in the runners table; the add-repository flow; per-target permission notices; Settings → Apps (list, add with "Owned by organization", remove); the primary repository labelled wherever the switch, budgets and heartbeat appear (FR-044, FR-052 to FR-056)
- [x] T038 Frontend tests (Vitest) for the targets table, the add-repository dialog and the Apps panel

## Phase 10: Documents, acceptance, polish

- [x] T039 Guides: `docs/several-repositories.md`, operator guide, hosts guide, README, `SECURITY.md` (the new permission; the group as the boundary), upgrade notes (FR-063, FR-064)
- [x] T040 Evidence: `evidence/README.md` and `evidence/acceptance-report-a.md` with every live check LIVE VALIDATION PENDING and the simulated results apart (FR-065)
- [x] T041 The redacted evidence export includes targets with placeholders for account and repository names (FR-057)
- [x] T042 Security tests: no key, token or one-job configuration in any response, log or stored text; no inline deferred-work marker
- [x] T043 Run the full verification of `quickstart.md` section A, and the real server against the in-memory GitHub in a browser

---

# Increment B — the switch, budgets, reported spend and heartbeat per repository

## Phase 11

- [ ] T050 Gate: increment A accepted live, or the owner says to go on — **Reconciled 2026-12-31:** replaced by spec 014 (its tasks.md, Notes): increment B there is built (0.9.1); the rest follows its own gates
- [ ] T051 Per-repository switch state (`repository_switch`), switch one / a target / all, each write read back — **Reconciled 2026-12-31:** replaced by spec 014 (its tasks.md, Notes): increment C, #141
- [ ] T052 Switch-back time and budget action across every repository — **Reconciled 2026-12-31:** replaced by spec 014 (its tasks.md, Notes): increment C, #141
- [ ] T053 Reported spend per account; budgets over all accounts — **Reconciled 2026-12-31:** replaced by spec 014 (its tasks.md, Notes): increment D, #142
- [ ] T054 Heartbeat per repository — **Reconciled 2026-12-31:** replaced by spec 014 (its tasks.md, Notes): increment E, #143 — dropped by the owner on 2026-12-31: automatic routing (#151) replaces it
- [ ] T055 The primary repository disappears as a concept; cloud evidence per repository; acceptance report B — **Reconciled 2026-12-31:** replaced by spec 014 (its tasks.md, Notes): increment F, #144

# Increment D — narrowing

## Phase 12

- [ ] T060 A target limited to chosen hosts; a minimum and maximum per target and host — **Reconciled 2026-12-31:** not built: #148
- [ ] T061 A repository of an organization as a target of its own — **Reconciled 2026-12-31:** not built: #148
- [ ] T062 An organization-wide switch variable; per-target extra labels; acceptance report D — **Reconciled 2026-12-31:** not built: the organization-wide switch variable and own-label sets per target are #141; the rest of this phase #148

---

## As built (0.7.0): where the work differs from the tasks above

- **T023, T032, T035.** The tests named for `src/core/targets.test.ts`, `src/core/spend.test.ts`, `src/core/job-observer.test.ts` and the 0.6.1 upgrade are integration tests instead, through the real routes and reconciler: `tests/integration/targets.test.ts`, `tests/integration/targets-trouble.test.ts`, `tests/integration/apps.test.ts`. T008's tests are in `tests/integration/apps.test.ts`.
- **T014 / T027.** While only the connected repository is served ("single mode"), every decision takes the 0.6.1 path unchanged; the allocation applies once a second repository is served, or the one target is paused or given a maximum. A drain is confirmed against the listing of every place the host offering's runners were registered in: the primary repository's as before, and each other target's own (`drainPlaces` in `src/core/capacity.ts`). A target GitHub refuses or does not answer for leaves the drain unconfirmed, and the host says for which account (formerly deferred item 16).
- **T018.** The repository connected first stays a repository-level target even when an organization owns it; it is not moved into the organization's group (deferred item 14). *Changed in 0.8.2: see "As built (0.8.2)" below.*
- **T019 / T033.** Target changes are recorded as target events, not cloud events.
- **Added after a live report (not verified by us):** a listing that GitHub refuses (401, 403, 404) means "the App cannot see this repository", shown on the target and the host and told apart from GitHub being unreachable; a place that is refused or does not answer is asked again with a growing delay (two immediate retries, then 10 s doubling: to 5 minutes for a refusal, to 30 seconds for a GitHub that does not answer, so that its return is noticed within 30 seconds as it was every tick in 0.6.2) and logged on change and then every 10 minutes (`src/core/listing.ts`). A withdrawal at a place in that state waits for the place's next listing rather than being asked every 15 seconds for each runner; a failed check of a target (`target_check_failed`) is logged the same way, on change and then every 10 minutes.
- **After the independent review (still 0.7.0).** `PUT /api/served-repositories` decides a whole request before writing anything and records it in one transaction (`changeServed`); `PUT /api/targets/:id` refuses a target being removed (`409 target_removing`); a drain is confirmed against each target's own listing (deferred item 16 is done, see T014 / T027 above); a server refuses to start on a database of a newer release (`DatabaseNewerError`), which changes what going back means for every later migration (`docs/releasing.md`). The contracts in `contracts/` were brought in line with the code where the code was right: the group's name `running-man-<instance_id>`; a changed group is a target event and a warn line, not a security event; `default` and `inherited` are read and not compared (why: `contracts/targets.md` §2). `data-model.md`, `plan.md` and `research.md` keep the design-time names (`group_changed_outside`, `setting_up`, `no_repositories`, "Running Man <instance_id>"); where they differ from `contracts/`, the contracts and the code are what was built.
- **Not built in 0.7.0** (deferred items 17 to 19): waiting jobs of every served repository in the availability card (FR-046), which still describes the primary repository and says so; label sets of other targets in the cloud switch's "own labels" (FR-036); a per-target event list on the dashboard.

## As built (0.8.2): the primary repository in its organization's group, and the way out of a fallback

- **T018, revised.** The primary repository is a repository-level target only while it is the one repository served of its account ("single mode", unchanged, every decision on the 0.6.1 path). Once its organization serves a second repository it can be, and by any new request is, a member of the organization's group. "Primary" is then `settings.repo` and nothing else: what the cloud switch, the budgets, reported spend, the heartbeat and the availability card act on. `isPrimaryTarget` (`src/core/targets.ts`) is true only for a repository-level target of the primary repository, so a group that holds it takes the organization path everywhere: registration, the group's reading before each registration, listing, drain confirmation, the access monitor of targets. Its runners carry no repository of their own (`repo_id = 0`) and learn the job's from the job observer, as every group runner does.
- **What had assumed "the primary target is repository-level", and what became of it.** `src/core/capacity.ts`: idle runners of an untrusted place were kept from withdrawal while `core.access` (the primary repository's repository-level access) had no refusal; with no repository-level primary target that is now asked of the targets. `syncPrimaryTarget`: replacing a lone primary repository (pool drained) removes a group that held only it, and the group is deleted at GitHub by `settleTargets`. `listTargets` orders rows that are leaving after those that stay. Nothing else needed a change: `tgt_1` exists only inside migration 9; `settings.primary_installation_id` is the group's installation too; the drain's places, the job observer, own-runner spend and the cloud switch's own labels go by repository id, host and labels, not by a target's kind. `core.access` still answers for the primary repository's repository-level access in every mode, as in 0.7.0 with several targets; an App that holds only the organization permission is deferred item 10.
- **The move (`moveToGroup`, `POST /api/targets/:id/group/move`; deferred item 14, repository → organization).** An explicit operator action, never automatic: creating a group and withdrawing runners happen only inside an operator's request, as every group write has since 0.7.0, and a failure is then the answer to that request. What is automatic is noticing: the installation listing Settings shows is what `groupMoveOf` reads (asked every ten minutes by `cloudTick` and whenever Settings is opened), so the row and Settings cannot disagree. The move is `changeServed` with `regroup`: decided whole, GitHub asked first, recorded in one transaction. Members: every repository-level row of that installation's organization that is neither paused nor leaving, verified private and listed. The repositories' rows in `target_repositories` are closed with `removed_reason = 'moved_to_group'` and opened in the group with the observer cursors carried over; job records, savings and events are keyed by repository and stay. The former targets go through the ordinary `removing` state: idle runners withdrawn (`target_not_serving`), busy ones finish, `settleTargets` removes the row. No migration; no column, table or index added.
- **One way per organization.** Any request that creates or extends an organization's group takes that organization's repository-level rows with it (`Plan.joining`), the primary one included. That is how "permission from the start" yields one group for both, and why the dialog says so before saving.
- **Minimum and maximum of the new group** (`mergedLimits`, `shared/targets.ts`): the largest minimum, the smallest maximum anybody set (none if nobody did), the minimum lowered to the maximum; a newly added repository counts as the defaults. Recorded as a `limits_merged` target event. A group that already exists keeps its own.
- **From two back to one**: the remaining repository stays in the group. Going back to a repository-level target would exchange runners for no gain in what they can reach.
- **A fallback that cannot be left yet** stays as it was: `409 permission_missing` / `group_refused` from the move, the reason kept (or updated, with a `group_not_possible` event) on the rows.
- **Cloud switch after a restart.** `deriveState` (`shared/cloud.ts`) let a good reading stand for five minutes after any failed attempt, `repository_gone` included; and after a start the variable was next asked for only a minute after the stored reading. Now `repository_gone`, or the access monitor's "App cannot see it", makes the state unknown at once with the earlier reading as `lastKnown`, and the cloud step asks about the repository first when nothing is known of it yet.
- **`withdrawIdle`** (`src/core/reconciler.ts`) waits for the place's listing (`placeDeferred`) like every other withdrawal: `tests/integration/github-trouble.test.ts` counts the requests of an hour.

- **After the independent review (still 0.8.2; `tests/integration/group-move-trouble.test.ts`).** A target being removed asks GitHub itself about ended runners whose registration is not recorded as removed (`registrationsSettled`), so a row a repository moved out of does not read "Removing" for good. A primary repository that is taken out of a group for what it became gets a repository-level target again in the same step (`stopServing`), so there is never a primary repository without a target. A request that would create a group while the organization's earlier one is still being removed is refused before anything is written (`409 target_removing`); before, it created the group at GitHub and failed to record it (as 0.7.0 to 0.8.1 did for an addition). `withdrawIdle`: one runner whose withdrawal keeps failing no longer holds up the others of a place whose listing answers. **Going back to 0.8.1 with the primary repository in a group** was run with the real 0.8.1 code: it serves the group, but does not withdraw the idle runners of a changed group while nothing else is served, and its replacement of a lone primary repository leaves the earlier one in the group; `docs/operator-guide.md` says so.
- **Read and not changed.** A claim that is asking GitHub about its repository at the very moment a move is recorded can still be given a repository-level registration for the row that is leaving; that runner reaches its own repository only and is withdrawn at the next pass. A reading of a group by the reconciler that falls between GitHub accepting a new member list and the request recording it holds the group as changed (as since 0.7.0 for an addition): nothing is registered, and "Put the group back" writes the recorded list. A row paused while its move is being asked of GitHub joins the group all the same.

## Deferred work (to be filed as GitHub issues, never as TODOs)

From `research.md` R12.

1. Restrict a runner group to named workflows where the plan offers it. — #237
2. Enterprise-level runner groups. — #238
3. A user-to-server flow for a personal account's billing figures. — #51
4. Narrow every installation token to the repositories and permissions of the call. — #234
5. Webhook-driven observation instead of polling. — #168 — decided by the owner, 2026-12-31: polling only for now
6. A runner image per target. — #146
7. Import an existing App by its key. — #235
8. Rotate an App's key from the dashboard. — #235
9. An explicit per-repository override to serve a public repository (owner: "decide later"); needs its own security review. — #26
10. Remove repository "Administration: Read and write" from an organization-owned App whose targets are all organization targets, and show it as "more than this target needs" (the follow-up of owner decision 3). — #236
11. A minimum and maximum per target and host; limiting a target to chosen hosts (increment D). — #148
12. Look for waiting jobs more often than once a minute while several targets compete for a host. — #231
13. When a capacity is lowered, choose the runner that gives way by the targets' surplus rather than by age alone. — #231
14. *Done in 0.8.2 for repository → organization* (`tests/integration/group-move.test.ts`): an organization's repositories served on their own, the primary one among them, are moved into its runner group in one confirmed action. The other direction (organization → repository, for a repository that should leave a group and stay served) remains with increment D. — the other direction: #148
15. A per-target detail page with its event history, and the "registration not confirmed removed" list with a dismiss action (FR-048's list is shown on the target row in 0.7.0). — #222

16. *Done in 0.7.0 after the independent review* (`tests/integration/drain-targets.test.ts`): a drain is confirmed against the listing of every target a host's runners are registered in, not the primary repository's alone.
17. The availability card over every served repository: waiting jobs with their repository (FR-046). — replaced by spec 014 increment B (its tasks.md, Notes); grouping the card: #212
18. Own-label sets per target for the cloud switch (FR-036), with increment B. — #141
19. Show a target's recorded events on its row. — #222
20. Remove the "Install on another account" block of Settings once every App's own row carries it. — #226
22. *Done in 0.8.2* (`tests/integration/github-trouble.test.ts`): the withdrawal of the idle runners of a host that went away uses the per-place deferral, as every other withdrawal has since 0.7.0.
23. Offer the move of a paused repository-level row without resuming it first (0.8.2 answers `409 target_paused`). — #232
21. Find and offer to delete a runner group that was created and never recorded. The window: the server stops (or its database write fails) after GitHub created the group and before the request's one transaction records it. What the operator sees today: the request did not complete and the repositories are not served; nothing in Running Man mentions the group; serving the repositories again creates `running-man-<instance_id>-2`, and the first group stays in the organization's runner-group settings with the members it was created with and no runner, until it is deleted there by hand. It is never adopted, written to or registered into. The same is left behind, with a `runner_group_left_behind` warn line, when a request is refused for want of room and GitHub does not delete the group it had just created. — #233

## Notes

- No task edits `worker/` or `shared/protocol.ts`. If one seems to need it, the design is being misread.
- Every task that touches `src/github/client.ts` keeps the rule that a failure is a class and never GitHub's text.
- Live validation is never a task's completion criterion; it is the acceptance report's.
