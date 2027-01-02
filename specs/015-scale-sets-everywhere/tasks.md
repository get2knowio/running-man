# Tasks: Scale Sets for Every Kind of Runner, With No Standing Runners

**Input**: Design documents in `specs/015-scale-sets-everywhere/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md), [evidence/README.md](./evidence/README.md)

**Owner decisions this rests on** (spec.md, Clarifications): "Yes, drop the overflow work and start on that spec"; "We only added the sandbox so that we could have a build environment with Docker access", refined by "We need the ability for some jobs to run across sandbox and Docker runners, while other jobs to be able to specify the VM/sandbox runners" and "Three sets, VM and sandbox as one class"; the same scale set names in every organization; "don't introduce a second variable. Either fix runs-on or finish the automatic routing."; "No, scale sets.  Over time we should deprecate standing runners."; S-21 on a scratch job before a worker is updated under a real build; off unless `SCALE_SETS=true`. The eight questions of the first draft were all answered on 2027-01-02: one slot told to several kinds of scale set ("Yes"), a full pool waits ("Yes"), an entry per request in the one variable ("Yes"), limits in runners with a memory warning ("Yes"), the first repository before the organization ("Yes"), jobs wait while the server is down ("Yes").

**Tests**: Included. "No sandbox for a job that named a container set, and no container for one that named a sandbox set", "for the set 'any', a sandbox only when no container slot is free and no sandbox set is owed that slot", "no host above its limit and no kind above its maximum", "never more runners for a scale set than jobs assigned to it", "with every kind keeping standing runners a host's limit is divided exactly as before", "the worker interface did not change", "an upgrade moves no organization", "with the switch off the server asks GitHub what 0.15.2 asks" and "no token or one-job configuration is stored or logged" are requirements.

**Prerequisite**: `main` at 0.15.2 or later, stored-data change 12.

**Increments.** A is live checks and ships nothing. B to G each end with a release, a live run by the operator (quickstart.md part B), and a way back. The order below is the order for one session. What each needs: C needs B; D needs B and C; E needs C and D; F1 needs B, F2 needs C, and its entry "any" needs E; G needs B and C.

**Conventions**: tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected; no `mock.module`, no sleeps. `[P]` marks a task that touches no file of its neighbours. Nothing automated needs a real GitHub; what does is in quickstart.md part B and stays LIVE VALIDATION PENDING. All boxes are unticked: nothing is built.

---

# Increment A — the live checks of what is deployed (no code, no release)

NA-01 (011's S-21) was REPORTED by the operator on 2027-01-02 for 0.15.2, for a drain by the Drain button, and is recorded in `specs/011-scale-sets/evidence/live-run-2027-01-02-s21.md`. It came out as expected, so increment B may start. The tasks below are what remains.

## Phase 1

- [ ] T001 Confirm the starting point: `package.json` says 0.15.2 or later, `SCHEMA_VERSION` is 12, `specs/015-scale-sets-everywhere` is the highest-numbered directory, `bun tsc --noEmit && bun test` is green
- [ ] T002 **The operator's run, NA-02**: S-21 once more with **Update** in place of the Drain button, on a host whose worker is behind the server (quickstart.md part B, increment A, step 2). **Before a worker is updated under a real build.** Written up in `specs/011-scale-sets/evidence/` and pointed to from this feature's evidence — #309
- [ ] T003 The operator's run, NA-03 and NA-04: S-14, S-16, S-17, S-20 on scratch things; the debug log for #310 — #309, #310
- [ ] T004 Write back what was seen: 011's rows S-09, S-10, S-14, S-16, S-17, S-20 say what was REPORTED; `docs/scale-sets.md` loses "Not measured" only where a row was seen; every row stays pending unless this project observed it
- [ ] T005 Decide, and record in research.md: whether a held, paused or removing scale set reports 0 (#308), now that a number of 0 under a running job was reported to end nothing. **If GitHub ends a running job in NA-02: stop; amend 011's FR-021 for the update's drain first**

**Checkpoint A**: NA-01 reported as expected (2027-01-02); NA-02 made and written down.

---

# Increment B — scale set only, for the container type

## Phase 2: Types, requests and positions (blocks B)

- [ ] T006 [P] `shared/runner-type.ts`: `typeOf(offering)`, the class table, `servedBy(request)`, `scaleSetNameOf(request, prefix)`; `shared/runner-type.test.ts`: every known kind, an unknown method gives none, the six names and the kept macOS name, `-sbx` and `-vm` made by nothing, no request that names a method (FR-003 to FR-005, FR-059)
- [ ] T007 `src/db/schema.ts`: the first stored-data change — `target_positions`; `scale_sets.request` filled from `offering`; `scale_set_jobs.claimed_at` and `served_by`; one position row per existing scale set from `targets.mode`; the unique index per target and request. Upgrade test from 12 with a target in each mode; an older server refuses it; with `SCALE_SETS` unset nothing reads the new table (FR-019)
- [ ] T008 `src/db/targets.ts`, `src/db/scale-sets.ts`: read and write positions; scale sets by request; `targets.mode` written no more
- [ ] T009 `src/core/positions.ts` + test: the three positions; `standing → beside → scale_set_only` and back; what a move would do (idle standing runners that leave, busy ones, jobs of seven days that asked for standing runners of the type per repository, jobs given with no runner); one move at a time; the record of each move; no position for a request "any" (FR-009, FR-011, FR-014, FR-020)
- [ ] T010 `src/core/positions.ts`, `src/core/heartbeat.ts`: refuse `scale_set_only` while the heartbeat is on for a repository of the organization, naming it; refuse turning the heartbeat on for a repository of an organization that is in `scale_set_only` (FR-015, FR-075); tests
- [ ] T011 `src/core/scale-sets.ts`: `changeTargetMode` becomes a wrapper over positions; `not_in_this_release` is gone for the mode and `scale_set` answers `use_positions`; a scale set is found by target and request (contracts/operator-api.md, increment B)

## Phase 3: Nothing stands (stories 2 and 3)

- [ ] T012 `src/core/capacity.ts`: a target whose position is `scale_set_only` for the offering's type is "not serving" for the allocation there — idle standing runners withdrawn registration first, busy ones finish, none added, no minimum (FR-010, FR-012, FR-016). Test: one busy and two idle; a job given to a standing runner in the instant before its withdrawal runs to its end
- [ ] T013 `tests/integration/scale-set-only.test.ts`: at rest GitHub's runner list for the group holds none of the type; a job naming the scale set gets one runner; two organizations on one host, one in each position, and the host never above its limit; back to beside and to standing under a running job and under an assigned, waiting one (SC-002, SC-003; stories 2 and 3)
- [ ] T014 `src/core/snapshot.ts`, `src/core/landscape.ts`: a job that asks for standing runners its organization no longer keeps, shown within two minutes of being seen, with its repository and the way back (FR-013); test with the job observer's stand-in
- [ ] T015 [P] `src/core/snapshot.ts`: a host on which no standing runner is due is "ready" with its free slots, never "starting" or short (FR-017); test
- [ ] T016 [P] `src/core/update.ts`: a host on which no standing runner is due counts as back when its worker is in contact on the new version and its kinds can be started; "Go on" stays where a runner is due and does not come; `tests/integration/scale-set-update-drain.test.ts` gains the case of "Update all" over two empty hosts (FR-017) — #262
- [ ] T017 `src/routes/api.ts`: `GET` and `POST /api/targets/{id}/positions`; the old mode routes as the contract says; route tests for each refusal
- [ ] T018 `src/core/positions.ts`: when a host reports a runner type for which a served organization lacks a scale set, say so in the snapshot with the organizations; nothing is created (FR-008, the saying half; the one action is T027)
- [ ] T019 `frontend/src`: the position per type on the organization's row; the confirmation with its facts, and the sentence that "beside" first is the safer order; "Keep standing runners again"; the home page's sentence; the "ready" card
- [ ] T020 The test that holds the server to 0.15.2's requests and stored data with `SCALE_SETS` unset, extended to the new table and columns (`tests/integration/scale-set-off.test.ts`)

## Phase 4: Documents, release, the live run

- [ ] T021 `docs/scale-sets.md`: "Scale set only" — the order of a move, what leaves and what finishes, the job that still names standing labels, the heartbeat both ways, going back; the names table with three names for each architecture and without `-sbx` and `-vm`, the sandbox set and the set "any" marked as not yet in this release; `docs/hosts.md`: an empty host is ready, and "Update all"; `docs/availability-heartbeat.md`: not with "scale set only"; `tests/integration/docs.test.ts` pins for each
- [ ] T022 `specs/011-scale-sets/spec.md`, its contracts and `tasks.md` (T064): a pointer here; T064 ticked as built by this feature — #265
- [ ] T023 Release notes and upgrade notes: one stored-data change; server first; nothing changes until a position is moved; how to go back
- [ ] T024 **The operator's run, NB-01 to NB-09** (quickstart.md part B); `evidence/live-run-<date>-b.md`; the rows say what was REPORTED

**Checkpoint B**: an organization's ordinary jobs run with no standing runner on two hosts, and can go back.

---

# Increment C — the sandbox scale set

## Phase 5

- [ ] T025 `tests/integration/scale-set-sandbox.test.ts`, first and failing: a stand-in host that reports `linux/arm64/sbx-sandbox`; a job assigned to the sandbox set; the host readies, then claims; `tests/integration/worker-wire.test.ts` unchanged and green — the proof that nothing new crosses the worker interface (FR-039). If it cannot be made green without a worker change: stop, state the change in 013's contracts, version it, and build it first
- [ ] T026 `src/core/scale-sets.ts`: the sandbox request is creatable, by kind or by request; the macOS guest stays `kind_not_yet` with the reason and #280; a request "any" answers `not_in_this_release`; `exists` is per organization and request (FR-032, FR-004)
- [ ] T027 `src/routes/api.ts`, `src/core/scale-sets.ts`: `POST /api/requests/{request}/scale-sets` — the missing sets of a request for every organization, one confirmation, one result each (FR-008); test with one refusal among three
- [ ] T028 `src/core/scale-set-plan.ts`, `src/core/scale-set-room.ts`: scale sets are planned by request; the kinds that serve it on each host; a runner is started only by a kind whose type serves the set's request (FR-002, FR-007). Test: two hosts with different methods of one class are one pool (the second method a stand-in)
- [ ] T029 The rule of FR-001 as tests in `tests/integration/scale-set-sandbox.test.ts`: every container slot busy, a sandbox slot free, a job of the container set assigned and waiting — no launch of a sandbox kind; and the reverse: a job of the sandbox set never gets a container
- [ ] T030 The order, and what a failure does (FR-033 to FR-035): nothing is registered before the host's claim; a launch that ends with the host's report of a failed validation leaves the job owed; it is started on a second able host in the next pass; with none, the job is a finding after 60 s with the reason and the sentence about GitHub's five minutes; nothing is cancelled. Tests for each, and for a run cancelled while the sandbox is being made (the claim refused, nothing registered, no "took it back")
- [ ] T031 The number under a hold (FR-030): a sandbox kind held, at a maximum of 0, on a host making a check, or on a host whose worker was just updated and has not made its full check gives neither slots nor runners to the number; with no other host the set reports no room; lifted, the number rises with the next pass. Tests over the existing `mayStartNow`
- [ ] T032 `src/db/scale-sets.ts`, `src/core/scale-set-view.ts`: `claimed_at` written when a job's runner is claimed; for the last ten jobs of a set, assigned to claimed and assigned to started, the medians, `slow` above 150 s; hosts without a saved template (FR-036, FR-038); tests
- [ ] T033 `frontend/src`: the sandbox set's row — its line, its times, "no host: its kind is held", hosts without a template; the one action for a new request
- [ ] T034 `docs/scale-sets.md`, `docs/engine-runners.md`, `docs/operator-guide.md` ("Jobs that need a container engine"): the sandbox set's line beside the standing runners' line; what a job waits (about 21 s to make a sandbox ready, REPORTED for 0.15.2); what a failed validation costs an assigned job; what an update of the worker costs the kind (REPORTED: 2 min 46 s); that a job which named the container set is never given a sandbox; 013's `contracts/launch-method.md` §6 gains the sentence for a scale set; docs tests
- [ ] T035 Release notes; no stored-data change
- [ ] T036 **The operator's run, NC-01 and NC-02 first, beside the standing sandbox runner; then NC-04, NC-06, NC-07, NC-08; NC-03, NC-05 and NC-09 if they arise**; `evidence/live-run-<date>-c.md` — #280 (the sandbox half), #311

**Checkpoint C**: a container-building job runs through the sandbox scale set, and no sandbox exists at rest.

---

# Increment D — a host's slots shared by its kinds

## Phase 6: The pure part (blocks D)

- [ ] T037 [P] `shared/host-room.ts` + test: `hostRoom` — held, open, usable, by contracts/host-slots.md; tables; and the property that with every kind keeping standing runners the result equals `allocate(hostMax, offerings)` of today, over random inputs (FR-022, FR-023)
- [ ] T038 `shared/scale-plan.ts`: one plan over all requests — starts for the set longest owed, one per organization per round, on the host whose open slot the fewest other runner types could use; the number of FR-024 for every set; `one_at_a_time` and the two other rules within one request only. `shared/scale-plan.test.ts`: the tables of spec story 5; at least 10,000 random sequences for SC-008 (FR-024 to FR-028)
- [ ] T039 [P] `shared/resources.ts` + test: the most memory a host's limit and maximums allow at once, the mix that does it, the warning above three quarters, "not known" where a size is missing (FR-029)

## Phase 7: Applied

- [ ] T040 `shared/capacity.ts`, `src/core/capacity.ts`: only the standing part of a host's limit is divided; a kind's wanted number is no longer lowered because the kinds together want more than the limit; the existing capacity tests green and unchanged (contracts/host-slots.md §2)
- [ ] T041 `src/core/capacity.ts`, `src/core/scale-set-room.ts`, `src/core/scale-set-plan.ts`: room per host from `hostRoom`; the plan called once over all requests; a job owed of any request whose slot it can use comes before a standing runner of any kind; the limit checked at the start and at the claim over launches under way (FR-025, FR-026)
- [ ] T042 `tests/integration/scale-set-shared-slots.test.ts`: two hosts, two requests — the scenarios of story 5; a double assignment and the waiting job first; a drain and a hold of one kind while the other is served; a waiting job across a restart; a standing runner of another kind due at the same moment (takes in #264)
- [ ] T043 `src/core/snapshot.ts`, `frontend/src`: the host card — open, what each kind may still use, shared or "no slot is shared" with the number to raise, the memory line (FR-029, FR-031); the scale set's row — with whom its free slots are shared
- [ ] T044 `specs/008-runner-host-pool/contracts/` and 011's `contracts/scale-set-session.md`: a pointer to contracts/host-slots.md where each states the old rule; `docs/scale-sets.md`, `docs/capacity.md`, `docs/hosts.md`: a host's limit and its kinds' maximums, what is shared, the worst case in words, how to share nothing; docs tests
- [ ] T045 Release notes: what changes for a host that keeps standing runners (nothing), and for one that does not
- [ ] T046 **The operator's run, ND-01 to ND-08**; `evidence/live-run-<date>-d.md`; ND-04 is also written into 011's S-05 as "seen with two requests of one organization", which changes no status there

**Checkpoint D**: on host A two ordinary jobs run when no sandbox job waits, and one of each when one does.

---

# Increment E — the scale set "any"

## Phase 8: The pure part (blocks E)

- [ ] T047 `shared/scale-plan.ts`: the request "any" — the class of a launch chosen in the pass that issues it: a container kind where any host has one usable (the host by FR-027), otherwise a sandbox kind, and only after every owed sandbox set that could use that slot was started for; otherwise none; each start says which kind it chose (FR-060, FR-061, FR-065; contracts/host-slots.md §5)
- [ ] T048 `shared/scale-plan.ts`: the number of a set "any": each slot once, the lesser of what the host's container and sandbox kinds may still start together and the host's open slots; with one class not startable anywhere, the other alone (FR-063, FR-064)
- [ ] T049 `shared/scale-plan.test.ts`: the tables of spec story 6; the fuzz of SC-008 extended with three sets for each organization: no sandbox start for a set "any" while a container kind is usable anywhere; none while an owed sandbox set could use the slot; the number never above open slots plus counted runners; no sandbox for a container set and no container for a sandbox set with a set "any" beside them; deterministic (FR-028)

## Phase 9: Applied

- [ ] T050 `src/core/scale-sets.ts`, `src/routes/api.ts`: the request "any" is creatable where a host offers a container or a sandbox runner of the architecture; `POST /api/architectures/{os}/{arch}/scale-sets` creates the sets an organization lacks in one confirmed action, the sandbox set only where a host offers the class, and at the ceiling leaves the sets "any" out first and says so; each set removable by itself (FR-067); tests with the ceiling one short
- [ ] T051 `src/core/scale-set-plan.ts`, `src/db/scale-sets.ts`: the launch for a set "any" is issued for the kind the plan chose; a start that fails leaves the set owed and the next is chosen afresh — no rule that switches class (FR-062); `served_by` written for every job of every set. Tests: a failed validation, then a container once a slot frees; a launch not claimed, then another host
- [ ] T052 `tests/integration/scale-set-any.test.ts`: two hosts, three sets of one organization — a container while one is free; a sandbox when none is; nothing free, then the first slot of either class; a sandbox job before an "any" job for one sandbox slot; the sandbox kind held, at a maximum of 0 and on an updating host: containers only; a host with one class; three sets told of one slot and the waiting job first (story 6; SC-015, SC-016). `tests/integration/worker-wire.test.ts` unchanged and green (FR-039)
- [ ] T053 `src/core/scale-set-view.ts`, `frontend/src`: the row of a set "any" — which classes serve it now and why one does not; for each recent job "in a container" or "in a sandbox" and the host; the count over the last ten; the times of FR-036 (FR-064, FR-066)
- [ ] T054 `docs/scale-sets.md`, `docs/engine-runners.md`, `docs/operator-guide.md`: the three names and what each gives; that "any" is the job author's choice and the job must pass in both; what differs (the image, the allow list, memory and processors, the start, a container engine in a sandbox only); what to try first (the sandbox set, then the container set, then "any"); that a job which needs a container engine names the sandbox set; when "any" reaches a sandbox at all (a sandbox slot a container may not use); what does and does not protect a sandbox job; that nothing tells the job its class; docs tests (FR-068)
- [ ] T055 Release notes; no stored-data change; what three sets cost (sessions, the ceiling in organizations)
- [ ] T056 **The operator's run, NE-01 to NE-08** on the lab's one organization, host A's container maximum at 1; `evidence/live-run-<date>-e.md`

**Checkpoint E**: a job that names the set "any" runs in a container while one is free and in a sandbox when none is, and the row says which.

---

# Increment F — routing by the switch

## Phase 10: F1 — the list, and the automatic rule (needs B)

- [ ] T057 [P] `shared/routing.ts` + test: `routeDecision` (two thresholds, unknown counts for neither, a pin, no fallback, six changes an hour) and `variableValue` for the list form; tables (FR-045, FR-046, FR-048, FR-049)
- [ ] T058 `shared/cloud.ts` + test: a one-element list with a scale set's name is an own value; the states of 006 unchanged for every value they knew (FR-042)
- [ ] T059 `src/db/schema.ts`: the second stored-data change — `routing_places`, `routing_entries`, `routing_events`; the place `first`, its list speaking for the container request; upgrade test; nothing written to GitHub by the upgrade
- [ ] T060 `src/core/routing.ts` + test: `canTake` per place and request from stored data and memory only — the scale set listening and not held, a host able now, an update's drain as able for ten minutes, a full pool as able, not known after a start (FR-050)
- [ ] T061 `src/core/cloud-switch.ts`: for a type in "scale set only" the own value is written, never expressed by removing the variable; through the one queue, each write read back (FR-042); the hand switch of 006 is a pin of the request the list speaks for
- [ ] T062 `src/core/routing.ts`: the rule on the reconciler's pass — one write per change, then a reading; nothing while the place is off or paused; `changed_outside` pauses and offers the take-over; the limit of six; every change recorded with its cause and facts; requests inside the budget shared with the job observer (FR-045 to FR-048). `tests/integration/routing.test.ts` with a controllable clock: hosts come and go, an update, a full pool for an hour (SC-010, SC-011)
- [ ] T063 `src/core/heartbeat.ts`, `src/routes/cloud.ts`: the heartbeat is not offered for a place with automatic routing, with the reason; unchanged elsewhere (FR-051)
- [ ] T064 `src/routes/cloud.ts`: `/api/routing` as contracts/operator-api.md; route tests for each refusal, `fallback_is_own` for an own set of another request among them (FR-001)
- [ ] T065 `frontend/src`: the routing panel — per request the entry, what is written and when read, able or not and since when, the pin, the record; the line to write

## Phase 11: F2 — the map (needs C; its entry "any" needs E)

- [ ] T066 `shared/routing.ts`, `shared/cloud.ts` + tests: the map form — keys, entries, the entry "any", the state "mixed"; `variableValue` never names a sandbox set or a set "any" in the container entry, nor any other set in the sandbox entry (FR-041, FR-043, FR-001, FR-069)
- [ ] T067 `src/core/routing.ts`, `src/routes/cloud.ts`: the form per place; the move to the map confirmed with what breaks and the lines to use; back in one action; the rule per entry; for the request "any", able when a host could start a runner of either class (FR-041, FR-044, FR-045)
- [ ] T068 `src/core/routing.ts`, `src/routes/cloud.ts`: which request the list speaks for — the container request by default; "any" only by the operator's choice for the place, confirmed with the sentence that every job whose line reads the variable may then run in a sandbox; never a sandbox request; back in one action; recorded (FR-069); tests
- [ ] T069 `frontend/src`: the per-request lines; the form and its confirmation; the choice of "any" for the list and its confirmation
- [ ] T070 `docs/cloud-runners.md` (the own value that is written; the literal to change; the map; the three lines; the list speaking for "any" as the repository's opt-in; what routing does not cover: the server down, when jobs wait at GitHub and nothing is built to tell a workflow, jobs already queued, forks), `docs/engine-runners.md` and `docs/scale-sets.md` (a job's line with and without routing), `docs/availability-heartbeat.md`; the sample workflow under `docs/proof-workflow/`; 006's `contracts/switch-variable.md` gains a pointer; docs tests (FR-052)
- [ ] T071 Release notes: one stored-data change; automatic routing is off until turned on
- [ ] T072 **The operator's run, NF-01 to NF-07 after F1; NF-08 to NF-13 after F2**; `evidence/live-run-<date>-f.md`. If NF-10 shows a mapping with further keys is accepted: add `labels` to the map, drop FR-044's warning, and say so in the contract. Then hand the value and the rule to feature 014's increment C: a note in `specs/014-whole-landscape/tasks.md` that its places carry `routing_places` rows and write this feature's value — #151, #294, #279, #141

**Checkpoint F**: a job goes to its own scale set while a host can serve and to the fallback when none can, with no heartbeat workflow and one variable.

---

# Increment G — a new organization starts with scale sets; standing runners deprecated for organizations

**Gate for the release that carries stage 1** (FR-070): NA-01 and NB-01 to NB-08 reported as expected; the sandbox type is in the release's list only if NC-01, NC-02 and NC-08 were.

## Phase 12

- [ ] T073 `src/db/schema.ts`: the third stored-data change — `targets.started_with`, `standing` for every row that exists; upgrade test: every organization in the position it had, nothing written to GitHub, no host re-paired (FR-019, SC-018)
- [ ] T074 `src/core/positions.ts` + test: the release's list of runner types that start in `scale_set_only` (a constant, with the rows that gate each entry beside it); for a target that started with scale sets, a type with a set is `scale_set_only` from the moment its set is created and is never given a standing runner by the absence of a row; a type with no scale set in the table keeps standing runners (FR-070)
- [ ] T075 `src/core/targets.ts`, `src/routes/api.ts`: adding an organization with `SCALE_SETS=true` — the confirmation names the sets to be created and the types that keep standing runners with the reason; on confirmation the sets are created one after another and no standing runner is registered; a set that cannot be created is shown, its type is not served, nothing stands in; `startWith: "standing"` as today, marked deprecated; with `SCALE_SETS` unset, for a personal account and for a repository served on its own: as today (FR-070, FR-074)
- [ ] T076 `tests/integration/scale-set-new-organization.test.ts`: the scenarios of story 9 — nothing registered at any moment for a type with a set (read at every step); a job of the new organization runs on the hosts of the first; the first is untouched; the macOS guest keeps standing runners; a failed creation; `SCALE_SETS` unset; a personal account (SC-017)
- [ ] T077 `src/core/snapshot.ts`, `frontend/src`: the adding page; and, behind a constant that the stage-2 release turns on, the line on each organization and type that still keeps standing runners where a scale set could serve: deprecated, the move offered, what stands in its way (FR-072). Test: with the constant off nothing is said; with it on nothing is moved
- [ ] T078 `docs/several-repositories.md`, `docs/scale-sets.md`, `docs/operator-guide.md`: adding an organization with scale sets; **the first organization added this way is the second on scale sets: run 011's rows for two organizations with it, on scratch jobs, before moving work that matters** (FR-071); the stages of the deprecation and what gates each; what is not deprecated and why, with "not measured" for what GitHub allows a personal account (FR-074); docs tests
- [ ] T079 Release notes: one stored-data change; what a new organization gets; that no organization that exists is moved
- [ ] T080 **The operator's run, NG-01, then NG-02 to NG-08 (011's S-01, S-03, S-05, S-06, S-07, S-12, S-13) with the new organization, then NG-09**; `evidence/live-run-<date>-g.md`, and the same written into 011's rows, which stay pending as reported rows do — #309, #259
- [ ] T081 **Stage 2's release**, only after NG-02 to NG-08 were reported as expected, and NF-01 to NF-05 for organizations on the heartbeat: turn the constant of T077 on; release notes say standing runners for organizations are deprecated and that nothing is moved by itself; the operator's run NG-10

**Checkpoint G**: a second organization is served with no standing runner from the moment it is added, and the rows for two organizations are written down.

---

# Deferred — file as issues (FR-058)

- [ ] T082 File the six texts of research.md R10 (the texts are in the report that came with this feature), and put each number where the spec says "to be filed": limits counted in memory; the fallback after a set wait at a full pool; a sooner re-check of a held sandbox kind when a job is assigned; a routing entry for "any architecture of mine"; taking the standing mode away from organizations (stage 3, with its gates); the second of 0 a scale set reported after a job's end
- [ ] T083 Bring the existing issues in step as each increment is released: #309 (A: S-21 reported for the Drain button; the update's drain open); #265 and #262 (B); #280 narrowed to the macOS guest (C); #271 (D, in part); #151, #294, #279 (F); #309 and #259 for two organizations (G)
- [ ] T084 `grep` the source for inline deferral marks (`tests/integration/no-inline-deferrals.test.ts` green)

## Dependencies

- NA-01, reported as expected on 2027-01-02, was the gate for everything after increment A. T002 (NA-02) gates updating a worker under a real build.
- T006 to T011 gate the rest of B. B gates C, D, F1 and G. C gates D, E, F2 and the sandbox type in G. D gates E. E gates the entry "any" of F2 (T066 to T068).
- The names of FR-004 are fixed by the owner's answer 4 and cannot change once a workflow uses them.
- Each increment's live run (T024, T036, T046, T056, T072, T080) gates moving work that matters onto what it checked, not the next increment's build. T081 is gated as it says.

## Counts

A: 5 tasks (2 the operator's). B: 19 (1 the operator's). C: 12 (1 the operator's). D: 10 (1 the operator's). E: 10 (1 the operator's). F: 16 (1 the operator's). G: 9 (2 the operator's). Deferred: 3. In all 84.
