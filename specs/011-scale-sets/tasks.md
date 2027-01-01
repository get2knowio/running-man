# Tasks: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Input**: Design documents in `specs/011-scale-sets/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Owner decision, 2026-12-29**: "prefer making the calls directly from the server, no go helper". The calls are TypeScript in the server behind the GitHub port.

**Tests**: Included. "Every call is built as the contract states", "ids above 2^53 survive", "never more runners than assigned jobs", "nothing of today's machinery handles a scale set's runner twice", "nothing is registered where a guard fails", "one scale set's failure stops no other", "the worker interface did not change" and "no token or one-job configuration is stored or logged" are requirements.

**Prerequisite**: for increment A, release 0.8.1 on `main`, schema 9. For increment B: `main` as it is when B starts (0.9.1 and stored-data change 10 on 2026-12-30), merged into this branch first (T054).

**Increments.** Phases 1–4 are **increment A**, the spike: no migration, no route, no change to a running installation; it ends with a live run by the owner. Phases 5–10 are **B** (the next free release and migration number), phase 11 is **C**, phase 12 **D**. **B was re-planned on 2026-12-30** (research.md R22, R23) against the second live run as the operator reported it; its tasks below are that plan. B is in three slices: **B1** can be built now, behind a switch; **B2** waits for the remaining live run and the owner's decision on how a free slot is offered; **B3** is the release.

**Conventions**: tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`ScaleSetPort`, `GitHubPort`, `Clock`, stand-in workers); no `mock.module`, no sleeps. Nothing automated needs a real GitHub; what does is in [quickstart.md](./quickstart.md) parts B and C and stays LIVE VALIDATION PENDING.

---

# Increment A — the spike: the wire, proven from our stack on one account

## Phase 1: Setup

- [x] T001 Confirm the starting point (as built: `main` had moved to `0.8.3`, still schema 9, and was merged in first): `package.json` says `0.8.1` or later, `SCHEMA_VERSION` is 9, `specs/011-scale-sets` is the next free number, `bun tsc --noEmit && bun test` is green
- [x] T002 Record the pinned source in `specs/011-scale-sets/research.md` if `actions/scaleset` `main` has moved past `8acc0ce`: re-read `client.go`, `session_client.go`, `types.go`, `listener/listener.go` and correct any line that changed (as built: `main` is still `8acc0ce`; the re-reading and its ten corrections are research.md R20)
- [x] T003 Add `THIRD_PARTY_NOTICES` with the MIT notice of `actions/scaleset`, named as the source of the wire knowledge in `shared/scale-set-wire.ts`

## Phase 2: The wire, pure (blocks everything)

- [x] T004 [P] `shared/bigids.ts`: `parseBigIds(text, fields)` returns the JSON value with the named integer fields as digit strings, and `idArray(ids)` writes a JSON array from digit strings; `shared/bigids.test.ts`: values above 2^53, negative and malformed input, nested and string-embedded look-alikes, a leading byte order mark (FR-006)
- [x] T005 [P] `shared/scale-set-wire.ts`, requests: one pure builder per call of `contracts/github-port.md` returning `{ method, url, headers, body }` — the registration-token path per place, `runner-registration` with `RemoteAuth`, the `api-version=6.0-preview` query, the JSON `User-Agent`, create with `"RunnerSetting"` and type `"System"` labels, the poll with `lastMessageId` only above 0 and `X-ScaleSetMaxCapacity`, acquire with the queue token, acknowledge on the queue URL's path; each with the source line in a comment (FR-001, FR-002)
- [x] T006 [P] `shared/scale-set-wire.ts`, responses: decoders for the admin connection (expiry from the token's `exp`), scale set, session, the message envelope and its string body, the four job messages, statistics, acquire result, one-job configuration, runner reference, and the `{ typeName, message }` error with the three known type names and the rate-limit classification
- [x] T007 `shared/scale-set-wire.test.ts`: a table per call (exact method, URL, header names and values, body bytes) and per response (the Go types' field names; zero times; unknown message types skipped; a wrong envelope type refused; a body with a byte order mark)

## Phase 3: The port and the stand-in

- [x] T008 `src/github/scale-sets.ts`: `ScaleSetPort` over `fetch` — the credential exchange per place with one exchange for concurrent callers, refresh 60 s before expiry and once on `401`; the retry policy (transport, `429`, `5xx` except `501`; `401`/`403` on the exchange only); the 2-minute limit on a poll with an abort signal; queue-token refresh on `401`; failures as `GitHubResult` with `conflict`; request ids kept as strings; nothing logged but method, path shape, status and request ids (FR-001, FR-053)
- [x] T009 `src/github/fake.ts`: `FakeGitHub` implements `ScaleSetPort` as `contracts/github-port.md` "FakeGitHub" lists — sessions (one per scale set, `conflict`, expiry), a queue with redelivery and at most 50 jobs per message, job states, acquisition, capacity, one-job configurations, removal refused while busy, expirable tokens, ids above 2^53, the request log
- [x] T010 `src/github/scale-sets.test.ts`: the port against a local HTTP stand-in that checks every request against the wire tables and plays back each answer, including token expiry mid-poll, a refused exchange, a rate-limited `403`, a poll that never answers; `src/github/fake-actions.test.ts`: the stand-in obeys the same tables (as built: the stand-in speaks the wire in `src/github/fake-actions.ts`, and `FakeGitHub` implements the port by running the real one over it)
- [x] T011 Extend the redaction guard (`tests/integration/security.test.ts`) and `shared/scrub.ts` tests: no admin, registration or queue token and no one-job configuration in any log line or thrown error of T008–T010 (FR-053)

## Phase 4: The live script and its report

- [x] T012 `scripts/scale-set-spike.ts`: steps 1–20 of `quickstart.md` part B in order, each writing a redacted section (shapes, not values); the App key through the sealed store of `--data-dir`; no secret as an argument or on output; the one-job configuration written once to a named pipe; stops at the boundary step if the boundary fails (FR-003, FR-004). As built: the script works in a runner group of its own (`--org`, `--repo`, `--outside-repo`), never the server's; `--dry-run`, a confirmation, `--yes`
- [x] T013 Cleanup in `scripts/scale-set-spike.ts`: on exit, error and signals close the session, remove an idle runner it registered, delete its scale set; a private side file of ids only, never committed (`.gitignore`), lets a second run, or `--cleanup`, remove leftovers of the first; `--cleanup --org` finds them by their throwaway names when the file is lost
- [x] T014 `scripts/scale-set-spike.test.ts`: the whole script against `FakeGitHub` with a scripted operator; the report passes `scripts/scan-evidence.ts`; interrupting at every step leaves nothing behind in the fake; the boundary failing stops the run with its first line saying so; `tests/integration/scale-set-spike-process.test.ts`: the script as a process against a socket — real `fetch`, a held poll, a real pipe, SIGINT, SIGTERM, SIGKILL then `--cleanup`; `specs/011-scale-sets/evidence/spike-sample.md` from `bun tests/spike-sample.ts`
- [x] T015 Confirm nothing else changed: `git diff --stat main -- shared/protocol.ts worker/ src/db/schema.ts src/routes/` is empty; `bun tsc --noEmit && bun test` green (FR-005)
- [x] T016a After the first live run (reported 2026-12-29, stopped at step 9: the job was assigned without being announced, and the script waited for an announcement): the script takes a job either way and starts the runner at once; deciding checks first (steps 1–11), `--deciding-only`; L-07 "not applicable in this flow" where nothing is announced; a redacted line per message and per acquire call; a stop prints what was seen; the stand-in plays both ways with take-back and re-assignment; port, script and process tested in both; the run recorded as REPORTED in `evidence/spike-run-2026-12-29.md`; research.md R21
- [ ] T016 **LIVE (owner)** — run twice, both known only as reported: 2026-12-29 stopped before the verdict; 2026-12-30 with `--deciding-only`, reported GO for the four deciding checks ([evidence/spike-run-2026-12-30.md](./evidence/spike-run-2026-12-30.md)). **The whole run was made on 2026-12-30 and reported (17 of 20 passed; [evidence/spike-run-2026-12-30-full.md](./evidence/spike-run-2026-12-30-full.md)). Still open: committing a report file — until then this task is not done and every row is pending.** [evidence/spike-runbook.md](./evidence/spike-runbook.md) "The remaining run" says how. Run `scripts/scale-set-spike.ts` on one organization per `quickstart.md` part B; commit the scanned report to `specs/011-scale-sets/evidence/spike-report.md`; fill rows L-01 to L-20 of `evidence/README.md` with what was observed (SC-014) — #259
- [x] T017 Re-plan increment B against what the second run was reported to show (done 2026-12-30, on the operator's report, not on a committed one): research.md R22 (each reading REPORTED or still UNVERIFIED, with the date) and R23 (the design); spec.md FR-015 to FR-049 rewritten in place and "Re-plan of increment B"; data-model.md (the job keyed by the message's job id, no request binding, `planScaleSets`, a target's mode); contracts/scale-set-session.md rewritten, github-port.md "As reported by the live runs", operator-api.md; plan.md risks, the first slice, the ranking of what the remaining run must answer, the owner's decisions; increment B's tasks below. ~~set the acquire policy constant per L-07~~ (nothing is acquired). **Left for T061**: turning REPORTED into OBSERVED when a report is committed; the default offer rule; organization and personal scale sets per L-11.

**Checkpoint A**: the owner knows whether scale sets work for their accounts from this stack. Nothing in a running installation changed. Stop here if L-01, L-05, L-13 or L-18 failed, and report. *(2026-12-30: all four reported as passing by the operator; not verified by us; the report is not committed.)*

---

# Increment B — scale sets beside the earlier registration (re-planned 2026-12-30)

Design: research.md R23; [contracts/scale-set-session.md](./contracts/scale-set-session.md); [data-model.md](./data-model.md). Tasks keep their number where their subject is the same as in the first plan; "What became of the first plan's tasks" at the end of this file lists every change.

## Slice B1 — one scale set, one organization, one kind, beside registration, behind a switch

**Can be built now.** Depends on no measurement beyond the reported GO; the stand-in plays both ways a job arrives and every unmeasured behaviour as a setting. **Does not carry real work before T060** (plan.md "The first buildable slice").

### Phase 5: Foundational

- [ ] T054 Merge `main` into this branch (0.9.1, stored-data change 10, the runners table's "For" column, specs 012 and 014); take the next free release and change number for increment B and write them into data-model.md and plan.md; `CLAUDE.md` points at this feature's artifacts; `bun tsc --noEmit && bun test` green; `git diff --stat main -- shared/protocol.ts worker/` empty — **Open in part (2026-12-30).** Done: `main` merged twice without conflict (f5ea63f, then 441f9f9 when it moved during the work); stored-data change 13 taken at the time and written into data-model.md and plan.md, with 11 and 12 as empty placeholders for unmerged branches (**since renumbered: it is stored-data change 12**, after `main` was merged again following release 0.12.0 and its change 11 turned out to be the only one in between; data-model.md has the number that holds); `bun tsc --noEmit && bun test` green; the diff of `shared/protocol.ts` and `worker/` against `main` is empty. Not done: no release number is taken (B1 is not a release); `CLAUDE.md` is left as it is, for the owner to change.
- [ ] T018 The release version; the minimum worker version unchanged (FR-051); the server setting `SCALE_SETS` in `src/config.ts`, off unless `true`, documented in `specs/002-first-arm64-job/contracts/env.md`; a test that with it off no route of this feature answers and no loop starts — **Open in part (2026-12-30).** Done: `SCALE_SETS` and the five settings that stand in for unmeasured behaviour, in `src/config.ts` and `contracts/env.md`; the minimum worker version unchanged; `tests/integration/scale-sets.test.ts` ("with the switch off") and `tests/integration/scale-set-off.test.ts` (an hour identical to `main`). Not done: the release version, which is taken with B3.
- [x] T019 [P] `shared/scale-plan.ts`: the pure `planScaleSets` of `data-model.md` with the three offer rules; `shared/scale-plan.test.ts`: tables for each scenario of story 3, and 10,000 fuzzed sequences per rule — starts never above free slots per host, `live + starts ≤ assigned` per set, never above an account's maximum, an owed account started for no later than the round after, a set not serving gets nothing, under `"turns"` no slot offered twice, `capacity ≥ live`, deterministic (FR-019, FR-023 to FR-027, SC-004)
- [x] T020 The migration in `src/db/schema.ts` per `data-model.md`; `src/db/schema.test.ts`: a database of the release before it, with Apps, targets, hosts and runners, migrates with every existing row unchanged and every target in `registration`; the older server refuses the migrated database (FR-050)
- [x] T021 [P] `src/db/scale-sets.ts` and tests: scale sets, jobs keyed by `(scale set, message job id)` with the state machine of `data-model.md` (illegal transitions refused; `take_backs` raised only by a later assignment), events; no index on a request id
- [x] T022 [P] `tests/integration/worker-wire.test.ts`: the key sets of `poll`, `claim` and `events` bodies are those of the release before; `shared/protocol.ts` unchanged; fails if `WorkerErrorCode` or `PollResponse` gains a member (FR-051, FR-052)
- [x] T055 [P] `src/github/fake-actions.ts`: settings for what is not measured — the time before each take-back and what follows the third (waits, is assigned again, fails); whether a capacity of 0 holds a job back and whether the totals count it; the delay before a raised capacity is acted on; whether jobs that waited through a gap are assigned when a session opens; a stable or a changing job id across a take-back. Defaults are the reported behaviour where there is a report and are named as assumptions where there is none; tests for each setting

### Phase 6: A job runs under a scale set's name (stories 2, 4)

- [x] T023 `src/core/scale-set-guards.ts` and tests: each guard of `contracts/scale-set-session.md` §3 with its sentence and action; group identity through the Actions service against the REST id; a job from outside is recorded and holds the set (FR-030, FR-031, FR-034)
- [x] T024 `src/core/scale-sets.ts`: create for an organization target and a kind — name rules, never adopt, one per target and kind, the ceiling of 32; **in B1 a second scale set of a kind that another target already has is refused with the reason** (the offer rule is not decided); remove; recreate (FR-007 to FR-014) — *As built: the name is derived from the kind and is not an input (plan.md decision 9, restated 2026-12-30); a scale set of that name that Running Man did not create holds ours (`name_in_use`). The ceiling of 32 is in the code and has no test.*
- [x] T025 `src/core/scale-set-session.ts`: the loop of §2 — remembered session closed first, `conflict` retried, poll, record in one transaction, acknowledge after commit, **the poll renewed when the capacity changes**, an announced job taken at once, backoff, clean shutdown (FR-015, FR-021, FR-022, FR-037, FR-040)
- [x] T026 `record(message)` per §5, idempotent by the message's job id and type; the job's repository, workflow and name onto the runner row at `JobStarted`; never a change of a runner's state (FR-018, FR-022, FR-042)
- [x] T027 `src/core/scale-set-plan.ts`: apply `planScaleSets` — runner rows with `scale_set_id` on the chosen hosts, capacities stored and polls renewed; runs when totals arrive, a slot frees, a host changes, a runner ends (FR-016, FR-019, FR-027)
- [x] T028 `src/core/claim.ts`: a runner with `scale_set_id` runs the guards and the count, then `generateScaleSetJitConfig`; refusals as "never launched" or `not_needed`; everything else as today (FR-019, FR-020) — *As built: the worker protocol has no `not_needed`; a refused claim answers with codes the worker already knows (`launch_expired`, `github_unavailable`) and the row says why (`no_job_assigned`, `scale_set_held`).*
- [x] T032 Withdrawal of a registered scale-set runner with nothing to take after 120 s, through `removeScaleSetRunner` and never the REST removal; never a busy one (FR-033)
- [x] T056 **One owner per fact** (`contracts/scale-set-session.md` §8): `allocate`, the standing minimum and surplus withdrawal skip rows with `scale_set_id`; one count of used slots per host offering; the stray detection matches a scale-set runner by name; `waitingFor` does not count a job that names a scale set; the observer's label classes count a scale set's name as our own; the REST removal is unreachable for such a row. Tests row by row, with the request log (FR-028) — *As built: also whether an exited runner ran its job and whether a stopped runner is busy, neither of which is asked of REST by an id REST may not share. The two demand guards are kept and have no test that fails without them (research.md R24.4.6).*
- [x] T057 The REST job: `correlate()` given the run id from `JobStarted` for a scale-set runner; `rest_job_id` and the job's address on the job row; the snapshot's "For" for a scale-set runner — while starting the scale set's name, busy the repository, workflow and job name with the run's address, then the job's own (FR-042, FR-044). A test that one job costs one REST request
- [x] T058 A target's mode: `registration` ⇄ `beside` in `src/core/targets.ts`; back to `registration` gives the set no new jobs, lets running ones finish, closes the session; the routes of `contracts/operator-api.md` "A target's mode" and "Scale sets", behind `SCALE_SETS` (FR-046, FR-047 in part)
- [x] T029 `tests/integration/scale-sets.test.ts`: an organization in `beside`; a job from assignment to cleanup with the unmodified stand-in worker, in both ways a job arrives; nothing registered while nothing is assigned; the target's standing runners, allocation and observer exactly as without the scale set (the request log and the runner rows compared); back to `registration` with a job running (stories 2 and 4)

### Phase 7: A restart loses nothing (story 5), and what the operator sees

- [x] T034 Recovery per §6: after a restart or a lost session the first totals start `assigned − live`; rows closed as `gone`; a difference shown; a launch not claimed; a host away (FR-036, FR-039)
- [x] T035 `tests/integration/scale-set-recovery.test.ts`: the server killed between every two steps from totals to configuration returned, and a message delivered twice at each, in both ways: one runner per assigned job (SC-006); an assignment taken back at each point; a gap with the stand-in set both ways (§9, test 14); one installation refused or rate-limited leaves another target's standing runners untouched (FR-035); an answer the decoder does not know holds only that set (FR-041) — *As built: the kill at each of four points in both ways; the redelivery at the one point where a message can come twice (after the commit, before the acknowledgement); a take-back before the claim (both settings) and with no claim at all (each end after the third); not a take-back after the runner registered and before it came online.*
- [x] T038a `src/core/snapshot.ts` and `frontend/`: the scale set's line (state, sentence, action, given / running / waiting for a runner, taken back, capacity reported, the `runs-on` line with a copy button, the sentence about what is not visible); the create dialog; the target's mode with the way back; all hidden with `SCALE_SETS` off (FR-012, FR-029)
- [x] T059 `docs/scale-sets.md`, first version: what a scale set is, the one-word `runs-on`, "beside", the way back, that a job does not move to a hosted runner by itself, **and each sentence that rests on something not measured marked as such**; `tests/integration/docs.test.ts` asserts those statements

**Slice B1 was built on 2026-12-30 against the stand-in only. Nothing of it was validated live; LIVE VALIDATION PENDING stands for every row of quickstart.md parts B and C.** What building it found is research.md R24.

### Phase 7a: Slice B1 brought to what the full run was reported to show (2026-12-30)

Built and tested against the stand-in, whose default play is now the operator's report of the full run. **Reported, not verified by us; nothing validated live.** research.md R25.

- [x] T066 Record the full run as REPORTED: `evidence/spike-run-2026-12-30-full.md`; every L-row of `evidence/README.md` says what was reported and stays LIVE VALIDATION PENDING
- [x] T067 The stand-in's defaults are the reported play (`src/github/fake-actions.ts`): capacity an immediate gate; take-back at 300 s; a new assignment at once under a new job id; three assignments, the third stays; a reopened session's first totals count an assigned job as a busy runner; an abandoned session blocks until closed. Every other behaviour stays a setting, and `lateRunnerGetsStuckJob` plays the unmeasured one both ways. Tests: `src/github/fake-actions.test.ts` "the default play", `scripts/scale-set-spike.test.ts` (the whole script against it gives the reported 17 of 20 and the reported message sequence)
- [x] T068 One job under several ids: `scale_set_job_ids`, `current_job_id` (the scale-set migration, number 12 since `main` after 0.12.0 was merged; additive); joined by scale set, run, job name and repository to a record that was taken back; messages of an earlier assignment change nothing. Tests: `src/db/scale-sets.test.ts`, `tests/integration/scale-set-reported.test.ts`
- [x] T069 The hard capacity rule in `shared/scale-plan.ts`: own runners plus free slots offered, never the jobs already assigned. Tests: `shared/scale-plan.test.ts` (with the fuzz invariant), `scale-set-reported.test.ts` "the hard rule"
- [x] T070 The finding "assigned with no runner" after `SCALE_SET_ASSIGNED_NOTICE_SECONDS` (60), and the louder one at the third assignment: history, log, the scale set's line, the strip at the top of the home page. `SCALE_SET_CLAIM_AFTER_TAKE_BACK` kept at `refuse`, `register` limited to 15 minutes
- [x] T071 Totals are shown, not believed: the restart with "assigned 1, busy 1, no runner" starts the runner
- [x] T072 The session: the id is kept and is no credential; clean restart, crash, two servers on one set of data (no closing each other's sessions), two installations
- [x] T073 "For" from the message with the reported field names, with a link to the run; the REST job by runner name within the run, for a run of several jobs; `shared/scale-set-wire.ts` tolerant of absent fields
- [x] T074 The name from a fixed table (`-sbx`, `-vm`; none for a container and for the Mac); a kind without a name is refused at creation
- [x] T075 Waiting jobs that name a scale set are counted as waiting for own runners on the home page, in Availability and in Activity (`askContext`) — they were not, after the merge with the landscape page
- [x] T076 The Scale sets section placed in the landscape home page (beneath hosts and accounts, above cost); looked at, at 1440 and 390 wide

**Checkpoint B1**: with the switch on, one workflow of one organization runs through a scale set against the stand-in, and every other thing is exactly as before. With the switch off nothing of it runs. Not yet for real work.

## Slice B2 — several accounts on the same slots (decision 3 taken by the owner on 2026-12-30; built against the stand-in, not validated live)

### Phase 8: The remaining measurements, and what they decide

- [ ] T060 **LIVE (owner)**: the whole spike script without `--deciding-only` — **made on 2026-12-30 and reported; open until a report file is committed.** Then "the repeat" for what the full run left open (plan.md "What the remaining live run must answer": a late runner after the third assignment, the runner's labels in REST, L-10 with `--labels`, L-11 with `--personal-repo`), per [evidence/spike-runbook.md](./evidence/spike-runbook.md); the report scanned and committed; the report of the run of 2026-12-30 committed too if it still exists; the two workflow files removed from the scratch repositories afterwards — #259
- [ ] T061 Write-back: **done from the operator's report as REPORTED** (T066, T067; research.md R25, with decision 3 laid out with the numbers in R25.7). **Open**: evidence/README.md rows from a *committed* report (only then OBSERVED); FR-038's sentence in spec.md — #259
- [ ] T062 **(replaced for B2 by operator steps S-01 to S-08, docs/scale-sets.md "Before two organizations share slots for real", each also a test against the stand-in in `tests/integration/scale-set-sharing.test.ts`; the script itself is not extended)** `scripts/scale-set-spike.ts`, additions (research.md R19, items 11, 17, 23, 24 and 26), tested against the stand-in: a runner started after a job's third assignment; the labels REST shows for the runner; a job taken back while the capacity is 0; two scale sets of one kind in two runner groups and one job each while the capacity allows one; the capacity lowered under an assigned job; several jobs through a gap of ten minutes; the runner's REST id beside the id from the one-job configuration call — #259
- [ ] T063 **LIVE (owner)**: steps S-01 to S-11 of docs/scale-sets.md (S-09 to S-11 added with research.md R27: a host updated or held), before two accounts share slots for real; rows S-01 to S-11 of evidence/README.md — #259

- [x] T077 *(2026-12-31, research.md R27)* Merge `main` after release 0.12.0 and build what it brought that scale sets had not met: stored-data change **12** in place of 13 and the two placeholders; a host drained for an update of its worker offers no slot and has nothing started on it from the instant of the drain (`mayStartNow`), a busy scale-set runner finishes, the places come back afterwards; a held kind likewise; no scale set for the macOS guest or the sandboxed kind (`kind_not_yet`) and the name table on their real keys; "no host" says why; a killed server's standing promise is not judged against the time it was down. Tests: `tests/integration/scale-set-update-drain.test.ts`, `scale-set-downtime.test.ts`, `upgrade.test.ts` "migration 12", `src/db/schema.test.ts`, `scale-sets.test.ts`, `worker-wire.test.ts`; the switch-off hour compared again with `main` at 1a27360
- [x] T078 *(2027-01-01, research.md R29; issues #298 to #301)* What the first run of Running Man itself on a scale set found, as REPORTED (`evidence/live-run-2027-01-01.md`; rows S-01 to S-20 say what was reported and stay pending; S-21 added). **As built:** the number sent counts a scale set's runners only on hosts that can start another (`runnersToCount` in `src/core/scale-set-room.ts`, `capacityToReport`/`capacityToSend`; FR-021 amended); a take-back is told from a job that went away with its runner already started, and what is shown lapses or is marked as seen (`takeBackMark`, `POST /api/scale-sets/{id}/acknowledge`; no stored-data change); a job whose runner is busy counts as running before `JobStarted`, and "no runner started" is not said of it (`assignedWithoutRunner`); the row's "More" follows the rule in force. Tests: `tests/integration/scale-set-live-findings.test.ts`, `scale-set-update-drain.test.ts`, `frontend/src/components/ScaleSetList.test.tsx`. Not run against GitHub.

### Phase 9: One pool, fair turns (story 3)

- [x] T030 *(done for one host; two hosts in the pure planner's tests only — research.md R26.7)* Lift the refusal of T024; `src/core/capacity.ts`: free slots for scale sets over hosts and both ways; drain, holds and maxima apply to scale-set runners as to any (FR-023, FR-028)
- [x] T031 *(done: the account maximum, `offer` per scale set, the rule `one_at_a_time` as the default of `SCALE_SET_OFFER` with `SCALE_SET_OFFER_TURN_SECONDS`, both environment settings and not members of `PUT /api/settings`. Not done: pause — R26.7)* Account maximum and pause; `waitingBecause` per scale set; the setting `scaleSetOffer` and its dwell (FR-024, FR-025, FR-029); if the owner takes the recommendation of decision 3, the rule "never offer one slot twice" as a policy of `planScaleSets` (research.md R25.7, R19 item 27)
- [x] T033 *(done for several organizations on one host under the owner's rule: `tests/integration/scale-set-sharing.test.ts`, `scale-set-sharing-hour.test.ts`, `shared/scale-plan-sharing.test.ts`; the other rules are compared in `shared/scale-plan.test.ts`)* Integration tests: story 3's scenarios on two accounts and two hosts with a controllable clock, under each offer rule; the race for the last slot; story 4's scenarios — each guard changed outside, jobs cancelled at each stage; the count of runners ever registered never exceeds assigned jobs (SC-003 simulated, SC-005, SC-007)
- [ ] T036 A job assigned that waits: listed with its age, the take-back count and the sentence as T061 worded it; nothing is cancelled (FR-038)
- [ ] T064 Mode `scale_set`: no standing runner registered for the target, idle ones withdrawn, busy ones finish; back in one action; what changes in workflows shown before confirmation (FR-046 to FR-048) — #265

## Slice B3 — records, guides, release

### Phase 10

- [ ] T037 Spend: a scale-set job counted once — from `job_observations` where the observer has it, else from its own row; incomplete marks (FR-043 to FR-045); the request-budget test shows one REST request per scale-set job beyond what the target cost before — #276
- [ ] T038 `src/routes/api.ts`: the rest of `contracts/operator-api.md` increment B (jobs, accounts, settings); route tests including "no route returns a token" and "no route takes, refuses or moves a job"
- [ ] T039 `frontend/`: a scale set's jobs; the account's maximum and pause; the offer setting with what each choice costs — #266
- [ ] T040 `docs/scale-sets.md` complete (what waits and why, the 24-hour limit, what a take-back is, going back), `docs/operator-guide.md`, `README.md`; `tests/integration/docs.test.ts` asserts those statements
- [ ] T041 Upgrade test: the release before → this one with `FakeGitHub` recording no write; hosts paired; an older worker unchanged; `SCALE_SETS` off changes nothing (FR-050, SC-011 simulated)
- [ ] T042 `evidence/acceptance-report-b.md` with rows B-01 to B-22, every row LIVE VALIDATION PENDING; among them: a restart after a gap without a session; two accounts and one slot; a planned stop with jobs waiting; the redacted export covers scale sets
- [ ] T043 `bun tsc --noEmit && bun test`, `bun scripts/scan-evidence.ts specs/*/evidence`, no inline deferred-work marker; release notes with the downgrade statement

**Checkpoint B**: an organization can be served through a scale set beside or instead of its standing runners; every other place is exactly as before.

---

# Increment C — what B leaves, and acceptance

## Phase 11

- [ ] T045 Displacement on one host offering: a start for a scale set may withdraw a standing idle runner above a registration target's minimum; fuzzed: capacity never exceeded, a standing minimum never taken (FR-049)
- [ ] T065 Personal accounts, **only if L-11 was run and passed**: one scale set per served repository under one name, kept in step with the served list (FR-009)
- [ ] T047 Integration tests: story 7's scenarios
- [ ] T048 **LIVE (owner)**: acceptance per `quickstart.md` part C on two accounts and two hosts; `evidence/acceptance-report-b.md` and `-c.md` filled as observed (SC-001 to SC-003, SC-008, SC-010, SC-012)
- [ ] T049 Correct the product's wording and guides wherever a finding differed; only then change the evidence summary line

---

# Increment D — routing for scale-set accounts (planned with Routing 01)

## Phase 12

- [ ] T050 The cloud switch's own value for a scale-set account is its scale set's name (FR-055) — #279
- [ ] T051 The heartbeat is not offered for a scale-set account, with the reason (FR-056)
- [ ] T052 "This account's own runners can take a job now", from the server's own state, for Routing 01 (FR-057) — #279

---

# Deferred — file as issues (FR-060)

- [ ] T053 File the issues of `research.md` R19 (seventeen entries; item 10 is done and needs none); link each from the release notes; grep that no inline marker stands in for one

# What became of the first plan's tasks (re-plan of 2026-12-30)

| First plan | Now |
| --- | --- |
| T018 release 0.9.0 | Kept, with the next free number and the `SCALE_SETS` setting. |
| T019 `shared/grants.ts`, `planGrants`: waiting jobs in, (set, request id, host) out | **Replaced** by `shared/scale-plan.ts`, `planScaleSets`: GitHub's counts in; starts (set, host) and capacities out. Same number. |
| T020, T021 migration 10; `runners.request_id`; states `available → granting → acquired` | Kept as the migration and the tables of the new data model: jobs keyed by the message's job id, no request binding, no `granting`. |
| T022 | Unchanged. |
| T023, T025, T028 | Kept; the guard for a job from outside cannot refuse it; the loop renews a poll when the capacity changes; the count is the rule at claim. |
| T024 | Organizations only; one per target and kind. Personal accounts: T065, after L-11. |
| T026 `record` idempotent by request id | By the message's job id and type; never changes a runner's state. |
| T027 `src/core/grant.ts` with two acquire policies | **Replaced** by `src/core/scale-set-plan.ts`; no acquire policy. Same number. |
| T029, T033, T035 | Kept, each in both ways a job arrives. |
| T030, T031, T036 | Moved to slice B2 (they are about several accounts and about numbers not yet measured). |
| T032 | Kept; through the scale set interface only. |
| T034 "`granting` rows re-acquired" | Start up to GitHub's count; nothing re-acquired. |
| T037 to T043 | Kept in slice B3; the dashboard's first part is T038a in B1; spend counts once instead of reading two tables; rows B-01 to B-22. |
| T044 `src/core/account-mode.ts`, T046 | **Dropped**: a target's mode with "beside" (T058 in B1, T064 in B2) does what they did, per target and without transient modes. |
| T045, T047 to T049 | Increment C, as before. |
| New | T054 (merge `main`), T055 (the stand-in's settings), T056 (one owner per fact), T057 (the REST job and the "For" column), T058 (a target's mode), T059 (first guide), T060 to T063 (the remaining run, its write-back, the script's additions and their run), T064 (mode `scale_set`), T065 (personal accounts). |

## Dependencies

- T004–T007 before T008–T010; T008–T011 before T012–T014; T016 needs T012–T015 and the owner.
- **Slice B1 starts with T054 and needs nothing live.** T019–T022 and T055 are independent of one another. T023–T028 in order; T032, T056, T057, T058 after T028; T029 last in phase 6. Phase 7 needs phase 6.
- **Nothing of B1 is switched on for work that matters before a report of T060 is committed and the slice has had its own live trial (quickstart.md part C).**
- **Slice B2 is built on the owner's decision 3 of 2026-12-30.** T063 before two accounts share slots for real. T036 and T064 are open.
- Slice B3 needs B2; T040 to T043 last.
- Increment C needs B released. Increment D is planned with Routing 01.

## Counts

Increment A: 18 tasks (T001–T017 and T016a); T016, the owner's live run, is open for its second half. Increment B: 49 — slice B1 33 (T066–T076 of phase 7a; T054, T018–T022, T055, T023–T029, T032, T056–T058, T034, T035, T038a, T059); slice B2 9 (T060–T064, T030, T031, T033, T036), two of them the owner's; slice B3 7 (T037–T043). Increment C: 5. Increment D: 3. Deferred: 1.
