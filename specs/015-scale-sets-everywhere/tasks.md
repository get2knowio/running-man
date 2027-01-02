# Tasks: Scale Sets for Every Kind of Runner, With No Standing Runners

**Input**: Design documents in `specs/015-scale-sets-everywhere/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md), [evidence/README.md](./evidence/README.md)

**Owner decisions this rests on** (spec.md, Clarifications): "Yes, drop the overflow work and start on that spec"; "We only added the sandbox so that we could have a build environment with Docker access"; one scale set per runner type under the same name in every organization; "don't introduce a second variable. Either fix runs-on or finish the automatic routing."; S-21 on a scratch job before a worker is updated under a real build; off unless `SCALE_SETS=true`.

**Tests**: Included. "No sandbox for an ordinary job", "no host above its limit and no kind above its maximum", "never more runners for a scale set than jobs assigned to it", "with every kind keeping standing runners a host's limit is divided exactly as before", "the worker interface did not change", "with the switch off the server asks GitHub what 0.15.2 asks" and "no token or one-job configuration is stored or logged" are requirements.

**Prerequisite**: `main` at 0.15.2 or later, stored-data change 12; the eight questions of spec.md answered, or their recommendations taken as the answer. **Question 4 (the sandbox scale set's name) must be answered before increment C.**

**Increments.** A is live checks and ships nothing. B, C, D and E each end with a release, a live run by the operator on the lab (quickstart.md part B), and a way back. Each is built on the one before; E needs B only.

**Conventions**: tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected; no `mock.module`, no sleeps. `[P]` marks a task that touches no file of its neighbours. Nothing automated needs a real GitHub; what does is in quickstart.md part B and stays LIVE VALIDATION PENDING.

---

# Increment A — the live checks of what is deployed (no code, no release)

## Phase 1

- [ ] T001 Confirm the starting point: `package.json` says 0.15.2 or later, `SCHEMA_VERSION` is 12, `specs/015-scale-sets-everywhere` is the highest-numbered directory, `bun tsc --noEmit && bun test` is green
- [ ] T002 **The operator's run, NA-01 (011's S-21)**, on a scratch job: quickstart.md part B, increment A, step 1. Written up in `specs/011-scale-sets/evidence/` and pointed to from this feature's evidence — #309
- [ ] T003 The operator's run, NA-02 to NA-04: the update's drain under the amended rule; S-14, S-16, S-17, S-20 on scratch things; the debug log for #310 — #309, #310
- [ ] T004 Write back what was seen: 011's rows S-09, S-10, S-14, S-16, S-17, S-20, S-21 say what was REPORTED; `docs/scale-sets.md` loses "Not measured" only where a row was seen; every row stays pending unless this project observed it
- [ ] T005 Decide from T002, and record in research.md: whether a held, paused or removing scale set reports 0 (#308). **If GitHub ended the running job in NA-01: stop; amend 011's FR-021 first; increments B to E wait**

**Checkpoint A**: NA-01 came out as expected, and is written down.

---

# Increment B — scale set only, for the container type

## Phase 2: Types and positions (blocks B)

- [ ] T006 [P] `shared/runner-type.ts`: `typeOf(offering)`, the class table, `scaleSetNameOf(type, prefix)`; `shared/runner-type.test.ts`: every known kind, an unknown method gives none, the four names and the kept macOS name, `-sbx` and `-vm` made by nothing (FR-003 to FR-005)
- [ ] T007 `src/db/schema.ts`: the stored-data change — `target_positions`; `scale_sets.runner_type` filled from `offering`; one position row per existing scale set from `targets.mode`; the unique index per target and type. Upgrade test from 12 with a target in each mode; an older server refuses it; with `SCALE_SETS` unset nothing reads the new table (FR-019)
- [ ] T008 `src/db/targets.ts`, `src/db/scale-sets.ts`: read and write positions; scale sets by type; `targets.mode` written no more
- [ ] T009 `src/core/positions.ts` + test: the three positions; `standing → beside → scale_set_only` and back; what a move would do (idle standing runners that leave, busy ones, jobs of seven days that asked for standing runners of the type per repository, jobs given with no runner); one move at a time; the record of each move (FR-009, FR-011, FR-014, FR-020)
- [ ] T010 `src/core/positions.ts`: refuse `scale_set_only` while the heartbeat is on for a repository of the organization, naming it (FR-015); test
- [ ] T011 `src/core/scale-sets.ts`: `changeTargetMode` becomes a wrapper over positions; `not_in_this_release` is gone and `scale_set` answers `use_positions`; a scale set is found by target and type (contracts/operator-api.md, increment B)

## Phase 3: Nothing stands (stories 2 and 3)

- [ ] T012 `src/core/capacity.ts`: a target whose position is `scale_set_only` for the offering's type is "not serving" for the allocation there — idle standing runners withdrawn registration first, busy ones finish, none added, no minimum (FR-010, FR-012, FR-016). Test: one busy and two idle; a job given to a standing runner in the instant before its withdrawal runs to its end
- [ ] T013 `tests/integration/scale-set-only.test.ts`: at rest GitHub's runner list for the group holds none of the type; a job naming the scale set gets one runner; two organizations on one host, one in each position, and the host never above its limit; back to beside and to standing under a running job and under an assigned, waiting one (SC-002, SC-003; stories 2 and 3)
- [ ] T014 `src/core/snapshot.ts`, `src/core/landscape.ts`: a job that asks for standing runners its organization no longer keeps, shown within two minutes of being seen, with its repository and the way back (FR-013); test with the job observer's stand-in
- [ ] T015 [P] `src/core/snapshot.ts`: a host on which no standing runner is due is "ready" with its free slots, never "starting" or short (FR-017); test
- [ ] T016 [P] `src/core/update.ts`: a host on which no standing runner is due counts as back when its worker is in contact on the new version and its kinds can be started; "Go on" stays where a runner is due and does not come; `tests/integration/scale-set-update-drain.test.ts` gains the case of "Update all" over two empty hosts (FR-017) — #262
- [ ] T017 `src/routes/api.ts`: `GET` and `POST /api/targets/{id}/positions`; the old mode routes as the contract says; route tests for each refusal
- [ ] T018 `src/core/positions.ts`: when a host reports a type for which a served organization has no scale set, say so in the snapshot with the organizations; nothing is created (FR-008, the saying half; the one action is T027)
- [ ] T019 `frontend/src`: the position per type on the organization's row; the confirmation with its facts; "Keep standing runners again"; the home page's sentence; the "ready" card
- [ ] T020 The test that holds the server to 0.15.2's requests and stored data with `SCALE_SETS` unset, extended to the new table (`tests/integration/scale-set-off.test.ts`)

## Phase 4: Documents, release, the live run

- [ ] T021 `docs/scale-sets.md`: "Scale set only" — the order of a move, what leaves and what finishes, the job that still names standing labels, the heartbeat, going back; the names table without `-sbx` and `-vm`; `docs/hosts.md`: an empty host is ready, and "Update all"; `docs/availability-heartbeat.md`: not with "scale set only"; `tests/integration/docs.test.ts` pins for each
- [ ] T022 `specs/011-scale-sets/spec.md`, its contracts and `tasks.md` (T064): a pointer here; T064 ticked as built by this feature — #265
- [ ] T023 Release notes and upgrade notes: one stored-data change; server first; nothing changes until a position is moved; how to go back
- [ ] T024 **The operator's run, NB-01 to NB-09** (quickstart.md part B); `evidence/live-run-<date>-b.md`; the rows say what was REPORTED

**Checkpoint B**: an organization's ordinary jobs run with no standing runner on two hosts, and can go back.

---

# Increment C — the sandbox scale set

## Phase 5

- [ ] T025 `tests/integration/scale-set-sandbox.test.ts`, first and failing: a stand-in host that reports `linux/arm64/sbx-sandbox`; a job assigned to the sandbox set; the host readies, then claims; `tests/integration/worker-wire.test.ts` unchanged and green — the proof that nothing new crosses the worker interface (FR-039). If it cannot be made green without a worker change: stop, state the change in 013's contracts, version it, and build it first
- [ ] T026 `src/core/scale-sets.ts`: the sandbox class is creatable, by kind or by type; the macOS guest stays `kind_not_yet` with the reason and #280; `exists` is per organization and type (FR-032, FR-004)
- [ ] T027 `src/routes/api.ts`, `src/core/scale-sets.ts`: `POST /api/types/{type}/scale-sets` — the missing sets of a type for every organization, one confirmation, one result each (FR-008); test with one refusal among three
- [ ] T028 `src/core/scale-set-plan.ts`, `src/core/scale-set-room.ts`: scale sets are planned by type; a type's kinds on each host; a runner is started only by a kind of the set's type (FR-002, FR-007). Test: two hosts with different methods of one class are one pool (the second method a stand-in)
- [ ] T029 The rule of FR-001 as tests in `tests/integration/scale-set-sandbox.test.ts`: every container slot busy, a sandbox slot free, an ordinary job assigned and waiting — no launch of a sandbox kind; and the reverse
- [ ] T030 The order, and what a failure does (FR-033 to FR-035): nothing is registered before the host's claim; a launch that ends with the host's report of a failed validation leaves the job owed; it is started on a second able host in the next pass; with none, the job is a finding after 60 s with the reason and the sentence about GitHub's five minutes; nothing is cancelled. Tests for each, and for a run cancelled while the sandbox is being made (the claim refused, nothing registered, no "took it back")
- [ ] T031 The number under a hold (FR-030): a sandbox kind held, at a maximum of 0, or on a host making a check gives neither slots nor runners to the number; with no other host the set reports no room; lifted, the number rises with the next pass. Tests over the existing `mayStartNow`
- [ ] T032 `src/db/scale-sets.ts`, `src/core/scale-set-view.ts`: when a job's runner was claimed; for the last ten jobs of a set, assigned to claimed and assigned to started, the medians, `slow` above 150 s; hosts of a sandbox set without a saved template (FR-036, FR-038); tests
- [ ] T033 `frontend/src`: the sandbox set's row — its line, its times, "no host: its kind is held", hosts without a template; the one action for a new type
- [ ] T034 `docs/scale-sets.md`, `docs/engine-runners.md`, `docs/operator-guide.md` ("Jobs that need a container engine"): the sandbox set's line beside the standing runners' line; what a job waits; what a failed validation costs an assigned job; that an ordinary job is never given a sandbox; 013's `contracts/launch-method.md` §6 gains the sentence for a scale set; docs tests
- [ ] T035 Release notes; no stored-data change
- [ ] T036 **The operator's run, NC-01 and NC-02 first, beside the standing sandbox runner; then NC-04, NC-06, NC-07, NC-08; NC-03, NC-05 and NC-09 if they arise**; `evidence/live-run-<date>-c.md` — #280 (the sandbox half), #311

**Checkpoint C**: a container-building job runs through the sandbox scale set, and no sandbox exists at rest.

---

# Increment D — a host's slots shared by its kinds

## Phase 6: The pure part (blocks D)

- [ ] T037 [P] `shared/host-room.ts` + test: `hostRoom` — held, open, usable, by contracts/host-slots.md; tables; and the property that with every kind keeping standing runners the result equals `allocate(hostMax, offerings)` of today, over random inputs (FR-022, FR-023)
- [ ] T038 `shared/scale-plan.ts`: one plan over all types — starts for the set longest owed, one per organization per round, on the host whose open slot the fewest other types could use; the number of FR-024 for every set; `one_at_a_time` and the two other rules within one type only. `shared/scale-plan.test.ts`: the tables of spec story 5; at least 10,000 random sequences for SC-008 (FR-024 to FR-028)
- [ ] T039 [P] `shared/resources.ts` + test: the most memory a host's limit and maximums allow at once, the mix that does it, the warning above three quarters, "not known" where a size is missing (FR-029)

## Phase 7: Applied

- [ ] T040 `shared/capacity.ts`, `src/core/capacity.ts`: only the standing part of a host's limit is divided; a kind's wanted number is no longer lowered because the kinds together want more than the limit; the existing capacity tests green and unchanged (contracts/host-slots.md §2)
- [ ] T041 `src/core/capacity.ts`, `src/core/scale-set-room.ts`, `src/core/scale-set-plan.ts`: room per host from `hostRoom`; the plan called once over all types; a job owed of any type whose slot it can use comes before a standing runner of any kind; the limit checked at the start and at the claim over launches under way (FR-025, FR-026)
- [ ] T042 `tests/integration/scale-set-shared-slots.test.ts`: two hosts, two types — the scenarios of story 5; a double assignment and the waiting job first; a drain and a hold of one kind while the other is served; a waiting job across a restart; a standing runner of another kind due at the same moment (takes in #264)
- [ ] T043 `src/core/snapshot.ts`, `frontend/src`: the host card — open, what each kind may still use, shared or "no slot is shared" with the number to raise, the memory line (FR-029, FR-031); the scale set's row — with whom its free slots are shared
- [ ] T044 `specs/008-runner-host-pool/contracts/` and 011's `contracts/scale-set-session.md`: a pointer to contracts/host-slots.md where each states the old rule; `docs/scale-sets.md`, `docs/capacity.md`, `docs/hosts.md`: a host's limit and its kinds' maximums, what is shared, the worst case in words, how to share nothing; docs tests
- [ ] T045 Release notes: what changes for a host that keeps standing runners (nothing), and for one that does not
- [ ] T046 **The operator's run, ND-01 to ND-08**; `evidence/live-run-<date>-d.md`; ND-04 is also written into 011's S-05 as "seen with two types of one organization", which changes no status there

**Checkpoint D**: on host A two ordinary jobs run when no sandbox job waits, and one of each when one does.

---

# Increment E — routing by the switch

## Phase 8: E1 — the list, and the automatic rule (needs B)

- [ ] T047 [P] `shared/routing.ts` + test: `routeDecision` (two thresholds, unknown counts for neither, a pin, no fallback, six changes an hour) and `variableValue` for the list form; tables (FR-045, FR-046, FR-048, FR-049)
- [ ] T048 `shared/cloud.ts` + test: a one-element list with a scale set's name is an own value; the states of 006 unchanged for every value they knew (FR-042)
- [ ] T049 `src/db/schema.ts`: the second stored-data change — `routing_places`, `routing_entries`, `routing_events`; the place `first`; upgrade test; nothing written to GitHub by the upgrade
- [ ] T050 `src/core/routing.ts` + test: `canTake` per place and type from stored data and memory only — the scale set listening and not held, a host able now, an update's drain as able for ten minutes, a full pool as able, not known after a start (FR-050)
- [ ] T051 `src/core/cloud-switch.ts`: for a type in "scale set only" the own value is written, never expressed by removing the variable; through the one queue, each write read back (FR-042); the hand switch of 006 is a pin of the place's ordinary type
- [ ] T052 `src/core/routing.ts`: the rule on the reconciler's pass — one write per change, then a reading; nothing while the place is off or paused; `changed_outside` pauses and offers the take-over; the limit of six; every change recorded with its cause and facts; requests inside the budget shared with the job observer (FR-045 to FR-048). `tests/integration/routing.test.ts` with a controllable clock: hosts come and go, an update, a full pool for an hour (SC-010, SC-011)
- [ ] T053 `src/core/heartbeat.ts`, `src/routes/cloud.ts`: the heartbeat is not offered for a place with automatic routing, with the reason; unchanged elsewhere (FR-051)
- [ ] T054 `src/routes/cloud.ts`: `/api/routing` as contracts/operator-api.md; route tests for each refusal, `class_mismatch` and `fallback_is_own` among them (FR-001)
- [ ] T055 `frontend/src`: the routing panel — per type the entry, what is written and when read, able or not and since when, the pin, the record; the line to write

## Phase 9: E2 — the map (needs C)

- [ ] T056 `shared/routing.ts`, `shared/cloud.ts` + tests: the map form — keys, entries, the state "mixed"; `variableValue` never names a sandbox scale set in an ordinary entry or the reverse (FR-041, FR-043, FR-001)
- [ ] T057 `src/core/routing.ts`, `src/routes/cloud.ts`: the form per place; the move to the map confirmed with what breaks and the lines to use; back in one action; the rule per entry (FR-041, FR-044)
- [ ] T058 `frontend/src`: the per-type lines; the form and its confirmation
- [ ] T059 `docs/cloud-runners.md` (the own value that is written; the literal to change; the map; the lines; what routing does not cover), `docs/engine-runners.md` and `docs/scale-sets.md` (a container-engine job's line with and without routing), `docs/availability-heartbeat.md`; the sample workflow under `docs/proof-workflow/`; 006's `contracts/switch-variable.md` gains a pointer; docs tests (FR-052)
- [ ] T060 Release notes: one stored-data change; automatic routing is off until turned on
- [ ] T061 **The operator's run, NE-01 to NE-07 after E1; NE-08 to NE-12 after E2**; `evidence/live-run-<date>-e.md`. If NE-10 shows a mapping with further keys is accepted: add `labels` to the map, drop FR-044's warning, and say so in the contract — #151, #294, #279
- [ ] T062 Hand the value and the rule to feature 014's increment C: a note in `specs/014-whole-landscape/tasks.md` that its places carry `routing_places` rows and write this feature's value — #141

**Checkpoint E**: a job goes to its own scale set while a host can serve and to the fallback when none can, with no heartbeat workflow and one variable.

---

# Deferred — file as issues (FR-058)

- [ ] T063 File the five texts of research.md R10 (the texts are in the report that came with this feature), and put each number where the spec says "to be filed": limits counted in memory; the fallback after a set wait at a full pool; a sooner re-check of a held sandbox kind when a job is assigned; a routing entry for "any architecture of mine"; a signal that the server is down
- [ ] T064 Bring the existing issues in step as each increment is released: #265 and #262 (B); #280 narrowed to the macOS guest (C); #271 (D, in part); #151, #294, #279 (E); #309 and #259 keep the rows one organization cannot show
- [ ] T065 `grep` the source for inline deferral marks (`tests/integration/no-inline-deferrals.test.ts` green)

## Dependencies

- T002 (NA-01) gates everything after increment A.
- T006 to T011 gate the rest of B. B gates C, D and E1. C gates D and E2.
- Question 4 (the name) gates T026. Question 1 gates T038. Question 3 gates phase 9.
- Each increment's live run (T024, T036, T046, T061) gates moving work that matters onto what it checked, not the next increment's build.

## Counts

A: 5 tasks (2 the operator's). B: 19 (1 the operator's). C: 12 (1 the operator's). D: 10 (1 the operator's). E: 16 (1 the operator's). Deferred: 3. In all 65.
