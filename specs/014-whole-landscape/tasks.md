# Tasks: The Whole Landscape

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md), [mockups/home.html](./mockups/home.html).

**Status**: design only. Every box is unchecked. Each increment is a release on its own and is re-planned in detail when it starts; the ten decisions in spec.md (Clarifications) are the owner's to confirm first, and the first two gate increment A.

**Conventions**: tests beside the code (`foo.test.ts`) except integration tests; dependencies injected, no `mock.module`, no sleeps; no platform named in product or tests; deferred work goes to the list at the end, never into a TODO. No migration number is written down: "the next free".

---

# Increment A — the home page is the landscape (no migration)

## Phase 1: Setup

- [ ] T001 Owner confirms decisions 1, 2, 6, 9 and 10 of spec.md, or changes them — **Reconciled 2026-12-31:** not recorded: these five were not put to the owner in the decisions of 2026-12-31, and no issue was filed for them
- [ ] T002 Confirm the starting point: version, `SCHEMA_VERSION`, whether the Activity panel and several kinds per host have merged; `bun tsc --noEmit && bun test` green — **Reconciled 2026-12-31:** moot: increment A is released (0.9.2)
- [x] T003 Set the release version — **Reconciled 2026-12-31:** released as 0.9.2

## Phase 2: The server says what the page needs (US1, US2)

- [x] T004 [P] `src/db/jobs.ts`: running now on own runners, and served today, per repository; tests beside
  - Built: `ownRunnerQuarters` (jobs ended on own runners, by quarter of an hour, for the last 25 hours) with a test in `src/db/jobs.test.ts`; the page sums the quarters since midnight of the browser's own clock, so "served today" is the operator's local day and the server needs no time zone. "Running now" is read from the busy runners the snapshot already carries (`jobFrom`), not from a second query.
- [x] T005 [P] `shared/snapshot.ts`: `landscape` and the runner additions of contracts/snapshot.md
  - Built: `landscape` in `shared/snapshot.ts`. The runner additions were not needed: `offering` and `jobFrom` (0.9.0) already carry the kind and the job's repository. Differs from contracts/snapshot.md: per-target state is not repeated (the page reads `targets[]`), `waiting` is null for a repository not looked at, and `at`, `nothingServed`, `actsOn`, `totals.other`/`wanted` were added.
- [x] T006 `src/core/landscape.ts`: senders (accounts, how each reaches the pool, App, targets, hosts), repository activity, "no host offers it", totals; unit tests for an organization group, an organization served one by one, a personal account, a row that is removing
  - Built, tested in `tests/integration/landscape-home.test.ts` (organization group, organization one by one, personal account, a row on its way out).
- [x] T007 `src/core/landscape.ts`: attention, most pressing first: hosts out of contact or held, accounts and repositories in trouble, jobs no host offers, the last revocation; tests
  - Built and tested there. The attention kind is `revocation`, not `heartbeat`.
- [x] T008 `src/core/snapshot.ts`: `landscape`; each runner's kind and job repository; snapshot test with the fixture of quickstart.md
  - Built; the snapshot is tested through `GET /api/state` in the same file, not with the quickstart fixture.
- [ ] T009 `src/routes/api.ts`: the first repository through `PUT /api/served-repositories`; `primary` no longer sent by `/github/repos` and `/github/apps`; error texts without "primary"; route tests, including a new database (A-10) — **Reconciled 2026-12-31:** partly: the deprecated `primary` fields are still sent: #225
  - Partly: the first repository goes through `PUT /api/served-repositories` (tested on a database that never had one) and error texts say no "primary". **Not done:** `primary` is still sent by `/github/repos`, `/github/apps` and `/api/state` (the page still reads it in two places); the error code `primary_repository` keeps its name.

## Phase 3: The page (US1–US5)

- [x] T010 [P] `frontend/src/index.css`: the rules of the mock-up (`.land`, `.panel`, `.pool-host`, `.runner-line`, `.src-*`, `.tiles`, `.attention`, `.scope`), with its two breakpoints
  - Built in `frontend/src/index.css`, in the existing style.
- [x] T011 [P] `ScopeSelect`: everything, account, repository; in the address; remembered; falls back and says so; absent with one repository; tests
  - Built (`ScopeSelect`, `scope.ts`); tests in `frontend/src/pages/Landscape.test.tsx`.
- [x] T012 [P] `AttentionStrip`; tests for none, one, several
  - Built; tests there.
- [x] T013 `PoolList`: host rows with the existing expandable body, runner lines beneath, grouped by kind when a host has several; filtered by scope with "N other runners not shown"; tests
  - Built as `RunnerLines` under each host in `HostList` (not a new `PoolList`); tests there.
- [x] T014 `SenderList`: account blocks, the group's runners once, a line per repository, trouble and fallback lines; the row actions of `TargetList` (pause, minimum and maximum, put the group back, move to a group, choose repositories) kept; tests
  - Built in place in `TargetList` (not renamed `SenderList`); one block per account: an organization served one by one is one block with its repositories in one table and a row per place beneath for the actions. Row actions kept. Tests in `TargetList.test.tsx` and `Landscape.test.tsx`.
- [x] T015 Pointing and focus mark the counterpart in the other list (FR-007); keyboard reachable; tests
  - Built; tested.
- [x] T016 `RollupTiles`: spend, cloud minutes, own-runner minutes, where new jobs go, from what the snapshot has in A; the tile for the switch names the one repository it acts on and says the others are not covered yet (FR-017), and opens today's Cloud and Availability cards in place
  - Built; tested.
- [x] T017 `Dashboard.tsx`: header without a repository, metric rail with jobs waiting, strip, Activity panel's place, the two lists, tiles, recent runners; the right-hand column and `ConnectionCard` removed
  - Built. `ConnectionCard` and its test are deleted: nothing used them.
- [x] T018 One repository: no selector, no breakdowns, no "of 1" (US5); tests
  - Built; tested.
- [x] T019 390 pixels: every figure without sideways scrolling; a screenshot check for the three cases
  - Checked with screenshots of six cases at 390 and 1440 against the in-memory GitHub: no sideways scrolling of the page (the Recent runners table scrolls inside itself, as before).

## Phase 4: No "primary" (US6)

- [ ] T020 `Settings.tsx`: remove the "Primary repository" section and its anchor; the lock that needed it follows "nothing is served" — **Reconciled 2026-12-31:** partly: the control "Where the cloud switch is kept" stays until increments C to E: #144
  - **Not done as written, on the owner's instruction for this build:** the control is kept, because the cloud switch, the budgets and the heartbeat still need a repository to act on. It is re-described: "Where the cloud switch is kept", anchor `#switch-repository` (the old anchor still opens it).
- [x] T021 [P] `TargetList`/`SenderList`, `ServeDialog`, `InstallationsSection`, `SavingsCard`, `SpendTable`, `CloudCard`, `AvailabilityCard`, `HeartbeatSettings`: no "primary"; where one repository is still acted on, its name and "the others are not covered yet"
  - Done for every operator-facing text; `SavingsCard`, `SpendTable`, `CloudCard`, `AvailabilityCard`, `HeartbeatSettings` had none.
- [x] T022 A test that fails when the built page, the API's error texts or the guides contain "primary repository" outside the upgrade notes
  - `tests/integration/no-primary.test.ts` (sources of the page, the server's texts, the guides) and a rendered-page check in `Landscape.test.tsx`.

## Phase 5: Documents, acceptance

- [x] T023 [P] `docs/several-repositories.md`, `docs/operator-guide.md` (upgrade notes: what changed on the page, that nothing changed in what is served), `README.md`
  - Done; `SECURITY.md` too.
- [ ] T024 Stand-in acceptance A-1 to A-13; screenshots at 1440 and 390 for one, three and ten repositories, looked at — **Reconciled 2026-12-31:** #139
  - Screenshots taken and looked at for nothing connected, no account, one, three (also with a suspended account) and ten repositories. The A-1 to A-13 list of quickstart.md was not walked item by item.
- [ ] T025 Live checks L-A1, L-A2 on the lab, redacted; `bun scripts/scan-evidence.ts` — **Reconciled 2026-12-31:** #139
- [ ] T026 Independent review; release — **Reconciled 2026-12-31:** released as 0.9.2; the review is not recorded in the repository

---

# Increment B — count everything (no migration)

- [ ] T030 Owner confirms decision 5 (the figure may rise on upgrade) — not asked in this build; the rise is recorded and switches nothing (T033) — **Reconciled 2026-12-31:** not recorded: not put to the owner in the decisions of 2026-12-31; no issue was filed for it
- [x] T031 `src/core/cloud-view.ts`: waiting, unserved and unrouted jobs and their warnings over every served repository; each job names its repository; tests
  - Built: `waitingByRepository` uses the same rule as the accounts table (`waitingSelfHosted` in `demand.ts`). "Jobs the switch did not route" and the `cloud_would_help` hint stay with the switch's repository: `routed` is told for its jobs only, until increment C.
- [x] T032 `src/core/spend.ts`: the estimate over every served repository, per repository beneath; own-runner headline and by host over every repository; incomplete when any is behind; tests
  - Built: `SpendView.missing` names what is not in a total (`observation_behind`, `not_observed_yet`, `account_not_read`); the total is `incomplete` while it lists anything. Which account GitHub's figures are read for is unchanged (increment D), and an estimate is still never added to a reported figure.
- [x] T033 `counting_widened` written once; no switch-back by the upgrade; test with a threshold crossed by the wider figure (B-4)
  - Review of the first build (findings 1, 2, 4, 5): the hold it gave a budget lasted the whole month whatever was spent, and a held total kept every other budget from acting. Replaced by the hold rule of FR-023a to f:
    - [x] T033a The record keeps each held budget's excess; a budget is held only while its figure less the excess is under its amount (`heldByExcess` in `shared/spend.ts`, `countingHolds` in `src/core/spend.ts`)
    - [x] T033b A held budget is passed over when choosing which acts (`evaluateBudgets` takes what is withheld); any other due budget acts
    - [x] T033c Changing a budget's amount ends its hold: `counting_hold_released`, written by `PUT /api/cloud/budget` and `PUT /api/cloud/destinations/:id`
    - [x] T033d The record is written after each served repository's first complete look (`ObserverMemory.lookedAt`), within an hour at the latest, and says how many had not been looked at; until then the first repository's count decides
    - [x] T033e A record without an excess: the total's is the difference it gives; a destination's hold ends
    - [x] T033f The hold is said only where a switch-back would otherwise happen; `canAct` needs a connected first repository; a budget action that cannot be taken for want of one is logged once and not attempted each tick
    - [x] T033g Tests: `tests/integration/counting-hold.test.ts`, each upgrade a server stopped and started on the same database (`restarted`, `upgraded` in `tests/landscape-support.ts`)
  - The record and the holds released are read from the change record once per process (no index, no migration).
- [x] T034 [P] Observation and request counts per repository and installation in `GET /api/cloud`
- [x] T035 [P] Unrecognised registrations, and the status of a revoked host's registrations, from every place (`snapshot.ts`); tests
- [x] T036 [P] `evidence.ts`: a run's link from the repository its job was found in
- [x] T037 Frontend: `AvailabilityCard`, `UnservedJobs`, `SpendTable`, `SavingsCard`, `Spend`; texts "of every repository served"
- [x] T038 The run of research.md R1 as an integration test (B-1 to B-3): `tests/integration/whole-landscape.test.ts`, `tests/landscape-support.ts`
- [ ] T039 Guides (`docs/cloud-runners.md` spend chapter), release notes saying the figure can rise; acceptance B-1 to B-6; review; release — **Reconciled 2026-12-31:** released as 0.9.1; acceptance B-1 to B-6: #139
  - Done: the guides (`docs/cloud-runners.md` "What is counted", `docs/several-repositories.md`, `docs/operator-guide.md`); B-1 to B-6 as stand-in tests and one run of the real server against the in-memory GitHub at 1440 and 390, with a one-repository differential against 0.8.3.
  - Open: release notes and the version (another change holds the next release), independent review, the release itself.
  - The cloud tick also runs with no first repository connected while others are served (research E1): it observes and counts, and reads or writes nothing of the switch.
- [x] T039a Review of the first build (findings 3, 6, 7 and the minor ones): a served repository that is not being looked at is a named gap (`not_looked_at` in `SpendView.missing`, a warning, `CloudView.notLookedAt`), its waiting jobs are not listed; a reported figure whose account's App is gone still names other accounts' minutes; the estimate's time is the oldest look among the repositories served; the redacted evidence lists the jobs of every repository counted, each by a placeholder, and the numbers of `counting_widened`; "at least" and the mark for every kind of incompleteness on the Spend page and the cloud switch card; one statement about waiting jobs on the Availability card, which is shown for other repositories when no first one is connected; "N counted" counts the repositories served. Tests: `tests/integration/counting-gaps.test.ts`, frontend tests beside each component.

---

# Increment C — the cloud switch for everything (one migration, the next free)

- [ ] T040 Owner confirms decisions 3 and 7; live checks C-L1 to C-L3 done, or C is planned with the per-repository way only — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T041 Migration: `switch_places`; `cloud_events.place_id`, `repo_id`; the first repository's place filled from `cloud_settings`; upgrade and roll-back tests — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T042 [P] GitHub port and the in-memory GitHub: organization variables (get, set with selected repositories, delete, access); a repository variable wins — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T043 `cloud-switch.ts` per place: read, record, pending, changed outside; every rule of 006 holds per place; tests carried over per place — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T044 Repository state derived from its places; overrides; "set in the repository, not by Running Man"; adopt on request only — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T045 Scope on switch and switch-back: the smallest set of writes, each read back, outcomes per place; one failure hides nothing; tests — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T046 Switch-back time and budget action per place, each overdue on its own (`cloud-guards.ts`) — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T047 The organization variable kept in step with the group's repositories; the move from one by one offered, never done by itself; the permission shown in Settings as for runner groups — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T048 `job-observer.ts`: routed told for every repository from its own readings — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T049 Removing a repository whose switch is on a destination needs confirmation — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T050 `Cloud` page: per account and repository; switch dialog with scope; waiting and unrouted jobs; the home tile becomes the roll-up; `CloudCard` and `AvailabilityCard` leave the home page — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T051 `docs/cloud-runners.md`: the routing guide for workflow authors (one line, never changed); the permission; overrides — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)
- [ ] T052 Cloud evidence per place; acceptance C-1 to C-10; review; release — **Reconciled 2026-12-31:** not built — increment C: #141 (decisions 3 and 7 confirmed by the owner on 2026-12-31)

---

# Increment D — spend and budgets per account (one migration, the next free)

- [ ] T060 Owner confirms decision 4 — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T061 Migration: `billing_accounts`; `usage_readings.account_login`; the first account filled from `cloud_settings`; upgrade and roll-back tests — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T062 `github-billing.ts` and `readUsage` per account, each charged to its installation; a token per account, sealed, tried once — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T063 Figures per account and destination; overall as their sum; incomplete, never zero; tests — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T064 Budgets per account; `account:<login>` marks; the action acts on that account's repositories only — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T065 Routes of contracts/operator-api.md (D); the deprecated one kept for a release — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T066 Spend page: overall, by account, by repository, with scope; Settings: usage source and budget per account — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)
- [ ] T067 Guides; acceptance D-1 to D-5; live D-L1; review; release — **Reconciled 2026-12-31:** not built — increment D: #142 (decision 4 confirmed by the owner on 2026-12-31; built after increment C)

---

# Increment E — heartbeat per repository (no migration)

- [ ] T070 Owner confirms decision 8 — **Reconciled 2026-12-31:** not to be built — increment E was dropped by the owner on 2026-12-31: automatic routing (#151) replaces a heartbeat per repository (#143)
- [ ] T071 `db/heartbeat.ts`: the newest setting per repository; `core/heartbeat.ts`: state per repository; idle runner of that repository's target; its installation's allowance; tests — **Reconciled 2026-12-31:** not to be built — increment E was dropped by the owner on 2026-12-31: automatic routing (#151) replaces a heartbeat per repository (#143)
- [ ] T072 Routes take a repository; `GET /api/cloud` lists heartbeats; snapshot roll-up — **Reconciled 2026-12-31:** not to be built — increment E was dropped by the owner on 2026-12-31: automatic routing (#151) replaces a heartbeat per repository (#143)
- [ ] T073 Cloud page: the list; Settings: per repository; `docs/availability-heartbeat.md`; acceptance E-1 to E-3; review; release — **Reconciled 2026-12-31:** not to be built — increment E was dropped by the owner on 2026-12-31: automatic routing (#151) replaces a heartbeat per repository (#143)

---

# Increment F — the first repository like any other (no migration)

- [ ] T080 One path for every target: `isPrimaryTarget`, `isSingle`, `core.access`, `core.listing`, `core.requests`, the cursors in `cloud_settings`; single mode's suites pass unchanged — **Reconciled 2026-12-31:** not built — increment F: #144
- [ ] T081 `cloudTick` runs for whatever is served — **Reconciled 2026-12-31:** not built — increment F: #144
- [ ] T082 Any repository removable, the first and the last; the pointer kept filled with the longest-served one — **Reconciled 2026-12-31:** not built — increment F: #144
- [ ] T083 Deprecated fields and `PUT /api/github/repo` removed; credentials take an installation always — **Reconciled 2026-12-31:** not built — increment F: #144
- [ ] T084 Guides; acceptance F-1 to F-3; review; release — **Reconciled 2026-12-31:** not built — increment F: #144

---

## Dependencies

- A needs nothing. B needs nothing and can ship before or after A; A first, because it is what was asked for.
- C, D and E each need B (they replace figures B made whole) and are independent of each other. C before D, because the budget action of D acts through the switch of C.
- F needs C, D and E.

## Deferred work (to be filed as GitHub issues, never as TODOs)

1. Let the Activity panel's runners and jobs-waiting charts follow "Show" (account or repository). CPU and memory stay per host. — #215
2. Fold quiet repositories to one line per account above twenty repositories. — #219
3. A page per account or repository with its history (010's deferred item 15 covers the target's events). — #222
4. Show which hosts *could* take a waiting job per kind when targets can be limited to chosen hosts (with 010 increment D). — #148
5. A minimum of runners per repository inside a group is not possible at GitHub; say so where an operator looks for it. — #221
6. An organization variable for an organization served one by one for want of a runner group. — #141
7. A provider's usage per account, once a provider's interface is verified (issue #52). — #52
8. Currencies and billing periods per account (issue #53). — #53
9. "Served today" over a chosen range, and a per-repository sparkline, from the Activity panel's store. — #215
10. Remove the unused columns of `settings` and the reading columns of `cloud_settings` once no supported release reads them. — #144
11. Enterprise-level variables. — #238
12. (from increment B) A place where no runner of ours is registered is not listed, so a look-alike registration there is not seen; and when a place's listing fails, its look-alikes drop out of the count without the count saying it is partial. — #229
13. ~~(from increment B) With one repository served, a "behind" observation still does not mark the spend total incomplete (it is said beside the estimate, as in 0.8.3). Decide whether one repository should follow the rule of several.~~ — #162 — decided by the owner, 2026-12-31: the total reads "at least". Built: one rule in FR-022, whatever the number of repositories. This is the one place where a one-repository installation now reads differently from 0.8.3: its estimate carries "at least" and the mark while its observation is behind
14. (from increment B) The Availability card repeats the same "no host offers this" explanation under each waiting job; with many repositories, group the jobs by what they asked for. — #212
15. (from increment B) ~~The Spend page's budget line does not say that the budget action is held after counting widened~~ — done with the hold rule (T033a): the budget's line gives the excess and the figure at which it switches back.
16. (from increment B) At 390 wide the Spend table's Detail column runs off the card (so it did in 0.8.3); the per-repository list makes it longer. — #217
17. (from the review of increment B) A served repository that is not being looked at is named with why, and not since when: the first repository keeps no time for "App removed", and a target's `unreachable_since` is not carried to the gap. — #211
18. (from the review of increment B) While its installation is suspended or unreachable, an account's row in the accounts table still shows the waiting count last seen; the Availability card no longer lists those jobs. Decide whether the row should say "last seen". — #163 — decided by the owner, 2026-12-31: the count is shown as last seen, with its age
19. (from the review of increment B) A tick with a host paired costs several times one without (the pool pass and the heartbeat's pool facts run on every tick); it is what made a two-hour test slow. Measure before changing. — #228
20. (from the review of increment B) With the first repository connected and its variable not writable, a due budget action is still attempted every 15 s, as in 0.9.0 (each attempt asks GitHub for the installation's access, which is how a returned permission is noticed). Only the case with no repository connected was changed. — #227

## Notes
21. From the build of increment A: stop sending the deprecated `primary` fields (`/api/state` targets and repositories, `/api/github/repos`, `/api/github/apps`) once the page reads `landscape.actsOn` everywhere (`ServeDialog`, `InstallationsSection`, `Settings` still read them); rename the error code `primary_repository`. — #225; the rename and the routes: #144
22. From A: remove the Settings control "Where the cloud switch is kept" (T020) when increments C to E make it unnecessary. — #144
23. From A: walk quickstart.md A-1 to A-13 item by item, and the live checks L-A1 and L-A2 (T024, T025): nothing in A was run against GitHub. — #139
24. From A: on a phone, opening an account that has jobs waiting also opens its settings (pause, minimum, maximum); the repositories alone would do. — #217
25. From A: the opened host row still warns in a yellow box when worker and server are on different patches of one release. — #220
26. From A: the availability card's job rows still say "asked for something no host offers" for a job the strip and its repository's row have named; on the home page the cards could stay folded at wide widths too unless something cannot wait. — #212

- 010's tasks T050 to T055 and its deferred item 17 are replaced by increments B to F here.
- Issues that this feature answers in part: #47 (organization-wide cloud switch) by C; #48 by A and B; #54 (GitHub's own budgets) is not touched.
