# Tasks: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Input**: Design documents in `specs/011-scale-sets/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Owner decision, 2026-12-29**: "prefer making the calls directly from the server, no go helper". The calls are TypeScript in the server behind the GitHub port.

**Tests**: Included. "Every call is built as the contract states", "ids above 2^53 survive", "never more runners than assigned jobs", "no job request has two runners", "nothing is registered where a guard fails", "one scale set's failure stops no other", "the worker interface did not change" and "no token or one-job configuration is stored or logged" are requirements.

**Prerequisite**: release 0.8.1 on `main`, schema 9.

**Increments.** Phases 1–4 are **increment A**, the spike: no migration, no route, no change to a running installation; it ends with a live run by the owner. Phases 5–10 are **B** (release 0.9.0, migration 10), phase 11 is **C**, phase 12 **D**. **B is re-planned in detail when A's report is in**: its tasks below are the plan as the readings stand.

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
- [ ] T016 **LIVE (owner)** — run once, stopped before the verdict; **to be run again**: [evidence/spike-runbook.md](./evidence/spike-runbook.md) says how. Run `scripts/scale-set-spike.ts` on one organization per `quickstart.md` part B; commit the scanned report to `specs/011-scale-sets/evidence/spike-report.md`; fill rows L-01 to L-20 of `evidence/README.md` with what was observed (SC-014)
- [ ] T017 Correct `research.md` (each UNVERIFIED item becomes OBSERVED or stays, with the date), `contracts/github-port.md` and `contracts/scale-set-session.md` wherever the report differs; ~~set the acquire policy constant per L-07~~ (R21: replaced by) restate the grant for the way jobs arrived — what `planGrants` takes in and gives out, how a free slot is offered to several accounts (the owner's decision, with L-06 and L-08), the job record keyed by job id; decide organization and personal scale sets per L-13 and L-11; re-plan increment B's tasks below, starting from "Revision after the first live run" at the end of this file

**Checkpoint A**: the owner knows whether scale sets work for their accounts from this stack. Nothing in a running installation changed. Stop here if L-01, L-05, L-13 or L-18 failed, and report.

---

# Increment B — scale sets for accounts, beside the earlier registration (release 0.9.0)

## Phase 5: Foundational

- [ ] T018 Set the release version 0.9.0 in `package.json`; the minimum worker version is unchanged (FR-051)
- [ ] T019 [P] `shared/grants.ts`: the pure `planGrants` of `data-model.md`; `shared/grants.test.ts`: tables for each acceptance scenario of story 3 and fuzzed properties over 10,000 sequences — never more grants than free slots per host, never above an account's maximum, at most one grant per request, an account with a waiting job is granted no later than the round after it first waits, a set that is not serving gets nothing, deterministic (FR-023 to FR-027, SC-004)
- [ ] T020 Migration 10 in `src/db/schema.ts` per `data-model.md`; `src/db/schema.test.ts`: a 0.8.1 database with Apps, targets, hosts and runners migrates with every existing row unchanged, every target in `registration` mode; a 0.8.1 server refuses the migrated database (FR-050)
- [ ] T021 [P] `src/db/scale-sets.ts` and tests: scale sets, job requests with the state machine of `data-model.md` (illegal transitions refused), events; the unique binding of a runner to a request
- [ ] T022 [P] `tests/integration/worker-wire.test.ts`: the key sets of `poll`, `claim` and `events` bodies are those of 0.8.1; `shared/protocol.ts` unchanged; fails if `WorkerErrorCode` or `PollResponse` gains a member (FR-051, FR-052)

## Phase 6: Story 2 — create a scale set, run a job under its name

- [ ] T023 `src/core/scale-set-guards.ts` and tests: each guard of `contracts/scale-set-session.md` §3 with its sentence and action; group identity through the Actions service against the REST id (FR-030, FR-031)
- [ ] T024 `src/core/scale-sets.ts`: create for an account and kind — name rules, never adopt, one per served repository for a personal account, kept in step with the served list; remove; recreate; the ceiling of 32 (FR-007 to FR-014)
- [ ] T025 `src/core/scale-set-session.ts`: the loop of §2 — remembered session closed first, `conflict` retried, poll, record in one transaction, acknowledge after commit, backoff, clean shutdown (FR-015, FR-021, FR-022, FR-037, FR-040)
- [ ] T026 `record(message)` per §5, idempotent by request id; the repository guard (FR-017, FR-034, FR-042)
- [ ] T027 `src/core/grant.ts`: apply `planGrants` with both acquire policies; runner row bound to the request in the grant's transaction; host chosen by free slots (FR-016, FR-018, FR-027)
- [ ] T028 `src/core/claim.ts`: a runner with a scale set runs the guards and the count check, then `generateScaleSetJitConfig`; refusals as "never launched"; everything else as today (FR-019, FR-020)
- [ ] T029 `tests/integration/scale-sets.test.ts`: an organization scale set and a personal one; a job from grant to cleanup with the unmodified stand-in worker announcing 0.8.0; nothing registered while nothing waits (story 2)

## Phase 7: Stories 3 and 4 — one pool, fair turns, never a surplus, guards

- [ ] T030 `src/core/capacity.ts`, `src/core/reconciler.ts`: free slots for grants over hosts and both ways; drain, holds and maxima apply to scale-set runners as to any (FR-023, FR-028)
- [ ] T031 Account maximum and pause; `waitingBecause` per scale set (FR-025, FR-029)
- [ ] T032 Withdrawal of a registered runner with nothing to take after 120 s; never a busy one (FR-033)
- [ ] T033 Integration tests: story 3's scenarios on two accounts and two hosts with a controllable clock; story 4's scenarios — each guard changed outside, jobs cancelled at each stage, a job from outside the boundary; the count of runners ever registered never exceeds assigned jobs (SC-003 simulated, SC-005, SC-007)

## Phase 8: Story 5 — failure and recovery

- [ ] T034 Recovery per §6: `granting` rows re-acquired, acquired jobs without a runner granted again, totals compared with the record and shown (FR-036, FR-039)
- [ ] T035 `tests/integration/scale-set-recovery.test.ts`: the server killed between every pair of steps from announcement to runner start, and a message delivered twice at each: every job gets exactly one runner (SC-006); one installation refused or rate-limited leaves the other serving (FR-035); an answer the decoder does not know holds only that set (FR-041)
- [ ] T036 A job that waits with no host: listed with its age and the 24-hour sentence; nothing is cancelled (FR-038)

## Phase 9: Story 6 and the dashboard

- [ ] T037 `src/core/spend.ts`: per repository, account and total over both tables; incomplete marks (FR-043 to FR-045); the request-budget test shows no run or job listing for a scale-set account (FR-044)
- [ ] T038 `src/routes/api.ts`: `contracts/operator-api.md` increment B; `src/core/snapshot.ts`: `scaleSets`; route tests including "no route returns a token"
- [ ] T039 `frontend/`: the scale sets list with state, sentence, action, waiting and why, the `runs-on` line with a copy button; the create dialog; the account's maximum and pause; runner records naming the job
- [ ] T040 `docs/scale-sets.md` (what a scale set is, the one-word `runs-on`, what waits and why, the 24-hour limit, that a job does not move to a hosted runner by itself, going back to 0.8.x), `docs/operator-guide.md`, `README.md`; `tests/integration/docs.test.ts` asserts those statements

## Phase 10: Release

- [ ] T041 Upgrade test: 0.8.1 → 0.9.0 with `FakeGitHub` recording no write; hosts paired; a 0.8.x worker unchanged (FR-050, SC-011 simulated)
- [ ] T042 `evidence/acceptance-report-b.md` with rows B-01 to B-20, every row LIVE VALIDATION PENDING; the redacted export covers scale sets
- [ ] T043 `bun tsc --noEmit && bun test`, `bun scripts/scan-evidence.ts specs/*/evidence`, no inline deferred-work marker; release notes with the downgrade statement

**Checkpoint B**: an account can be served through a scale set; every other account is exactly as in 0.8.x.

---

# Increment C — moving an account, and acceptance

## Phase 11

- [ ] T044 `src/core/account-mode.ts` and tests: the two moves of `data-model.md`, one account at a time, idle registered runners withdrawn, busy ones finish, scale-set runners finish on the way back (FR-046 to FR-048)
- [ ] T045 Mixed mode on one host offering: `allocate` given the capacity less scale-set runners; a grant may displace a standing idle runner above a registration target's minimum; fuzzed: capacity never exceeded, a standing minimum never taken (FR-049)
- [ ] T046 Routes and dashboard for the move, with what changes in workflows shown before confirmation
- [ ] T047 Integration tests: story 7's scenarios
- [ ] T048 **LIVE (owner)**: acceptance per `quickstart.md` part C on two accounts and two hosts; `evidence/acceptance-report-b.md` and `-c.md` filled as observed (SC-001 to SC-003, SC-008, SC-010, SC-012)
- [ ] T049 Correct the product's wording and guides wherever a finding differed; only then change the evidence summary line

---

# Increment D — routing for scale-set accounts (planned with Routing 01)

## Phase 12

- [ ] T050 The cloud switch's own value for a scale-set account is its scale set's name (FR-055)
- [ ] T051 The heartbeat is not offered for a scale-set account, with the reason (FR-056)
- [ ] T052 "This account's own runners can take a job now", from the server's own state, for Routing 01 (FR-057)

---

# Deferred — file as issues (FR-060)

- [ ] T053 File the twelve issues of `research.md` R19; link each from the release notes; grep that no inline marker stands in for one

# Revision after the first live run (2026-12-29, research.md R21)

Increment B's tasks above are **the plan as the readings stood before the run** and are not rewritten here: T017 re-plans them when the rerun's report is in. These are the tasks R21 already changes, so that nobody builds them as written:

| Task | As written | What changes |
| --- | --- | --- |
| T012, T014 | "steps 1–20 … in order"; the whole script against the stand-in | Done again as T016a: 18 steps in a new order, both ways a job can arrive. |
| T009, T010 | The stand-in's queue announces a job, then assigns it when taken | The stand-in also assigns directly, takes back and assigns again; assigning directly is its default, because that is what the live run reported. |
| T019 | `planGrants`: waiting jobs in, (scale set, request id, host) out; "at most one grant per request" | Inputs and outputs restated: waiting jobs may not be seen, a request id may be 0. Properties to keep: never more than the free slots, never above a maximum, no account passed over, deterministic. "At most one grant per request" becomes "never more runners for a scale set than its assigned jobs". |
| T020, T021 | Migration 10 with `runners.request_id` and "the unique binding of a runner to a request"; job states `available → granting → acquired` | No unique index on a request id. Job rows keyed by job id; the states gain "assigned without having been announced" and lose `granting` where nothing is taken. |
| T026 | `record(message)` idempotent by request id; the repository guard refuses to take | Idempotent by job id and message type. The guard cannot refuse an assigned job: no runner, capacity 0, the set held. |
| T027 | Apply `planGrants` "with both acquire policies" | One policy for an announced job (take it, up to the reported capacity); none for an assigned one. Runner rows per scale set, not per request. |
| T028 | The count check at claim | Unchanged; it is now the rule that prevents a surplus. |
| T029, T033 | Integration tests from "grant" to cleanup | Each run in both ways, with the stand-in's `flow`. |
| T034 | Recovery: "`granting` rows re-acquired, acquired jobs without a runner granted again" | For assigned jobs: runners started up to GitHub's count; nothing re-acquired. |
| T035 | Killed "between every pair of steps from announcement to runner start" | From **arrival** to runner start, in both ways; plus an assignment taken back at each point. |
| T036 | A job that waits with no host | Add the take-back count and what L-08 measured. |
| T042 | Rows B-01 to B-20 | Add a row for a restart after a gap without a session (R19, item 11). |

Unchanged by R21: T018, T022 to T025, T030 to T032, T037 to T041, T043 to T052.

## Dependencies

- T004–T007 before T008–T010; T008–T011 before T012–T014; T016 needs T012–T015 and the owner.
- **Nothing in increment B starts before T017.**
- T019–T022 are independent of one another. T023–T028 in order. Phase 7 needs phase 6; phase 8 needs phase 7. Phase 9 can run beside phase 8.
- Increment C needs B released. Increment D is planned with Routing 01.

## Counts

Increment A: 18 tasks (T001–T017 and T016a), two of them the owner's live run and its write-back. Increment B: 26. Increment C: 6. Increment D: 3. Deferred: 1.
