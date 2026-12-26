# Tasks: Control Mac Runner Capacity from the Dashboard

**Input**: Design documents in `specs/003-mac-capacity-control/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. The requirements on "never more than the capacity", refusal above the local maximum, honouring a job that arrives during retirement, and "offline is never drained" are only meaningful if test-backed.

**Phase order**: Stories are built in dependency order, not strict priority order. US1 (P1, keep one runner ready) comes first and is the MVP. US2 (P1, more than one slot) cannot be exercised until the Mac can report and enforce a local maximum above one, so US5 (P2) is built before it. Then US3 (P1, drain and resume), US4 (P2, the full status display), US6 (P3, live-test procedure and documents). So: US1 → US5 → US2 → US3 → US4 → US6.

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `CommandRunner`, `Clock`); do not use `mock.module`. Nothing here needs a real Mac or GitHub; what does is in [quickstart.md](./quickstart.md) section B and stays **LIVE VALIDATION PENDING**. Do not edit `specs/001-*` or `specs/002-*`.

---

## Phase 1: Setup

- [X] T001 Confirm the starting point is green before changing anything: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && (cd frontend && bun run build && bun run lint && bun run test)`; if anything fails, stop and report rather than building on it (no file changes; research R0)

---

## Phase 2: Foundational (blocks every story)

- [X] T002 Add migration 3 to `src/db/schema.ts` exactly as listed in `data-model.md` "Migration 3": drop `runners_one_active`, add the non-unique index, add the `runners` columns (`data-model.md` `runners.start_cause`, `runners.state_changed_at`, `runners.retire_requested_at`, `runners.retire_reason`, `runners.cleanup_requested_at`, `runners.process_exit_code`), the `hosts` columns (`data-model.md` `hosts.max_runners`, `hosts.engine`, `hosts.inventory` and their `*_reported_at`), tables `capacity` (`data-model.md` `capacity.enabled`, `capacity.target`, `capacity.ever_enabled`, `capacity.drain_requested_at`, `capacity.drained_confirmed_at`, `capacity.launch_failures`, `capacity.next_launch_at`) and `capacity_events`, and the row for an already-paired host; tests in `src/db/schema.test.ts`: fresh database; upgrade from a version-2 database holding a paired host and a `waiting` runner → runner unchanged, `capacity` row not enabled with target 1, `state_changed_at` backfilled; two non-terminal runners can now be inserted; `target` 0 and 9 are rejected by the database (FR-009, FR-040)
- [X] T003 [P] Extend `shared/protocol.ts` per `contracts/worker-api.md`: poll request fields `maxRunners`, `inventoryOk`, `runners[]`, `engine`; poll response `retire`; report bodies `declined` and `retire_declined`; a `parsePollRequest` that accepts 002's `active` and applies the validation rules of `data-model.md` `hosts.max_runners`; tests in `shared/protocol.test.ts`
- [X] T004 [P] Create `shared/capacity.ts`: the capacity limits of `data-model.md` `capacity.target`, `planCapacity(input)` returning `{ launch, retire[], lowerTargetTo }` (research R1, R4, R5 retirement order) and `nextLaunchDelay(failures)` (research R4); table-driven tests in `shared/capacity.test.ts` covering: fill to target; nothing when not enabled, host out of contact, engine failing, access missing, or inside the back-off; ended-but-unconfirmed runners occupy slots; excess retires `requested` → `verifying` → `starting` → `waiting`, newest first, and never `busy`; local maximum below target yields `lowerTargetTo`; and the property that launches never take occupied slots above `min(target, local maximum)` (FR-015, FR-016, FR-017, FR-019, FR-020, FR-021)
- [X] T005 [P] Export `evaluateEngine(engineFacts, errors)` from `shared/verification.ts`, built from the existing engine-location and engine-architecture checks without changing `evaluate`; tests in `shared/verification.test.ts` (local arm64 passes; remote, amd64, missing and garbled facts fail with the existing codes) (FR-028, research R9)
- [X] T006 Create `src/db/capacity.ts`: read/ensure the row for a host, `setDesired` (compare-and-write in one transaction; writes a `capacity_events` row only when something changed, with the event types of `data-model.md` "capacity_events"), `lowerTarget`, back-off accessors, drain-confirmation setters, append/list for `capacity_events` through the redaction guard in `src/db/events.ts`; tests in `src/db/capacity.test.ts`: writing the same desired state twice changes nothing and adds no event; `started` versus `resumed`; one row per host and a newly paired host starts not enabled at target 1 (FR-003, FR-009, FR-010, FR-038)
- [X] T007 Change `src/db/runners.ts`: replace `getActiveRunner` with `listActiveRunners(db, hostId)` and `listSlotRunners(db, hostId)` (occupancy rule in `data-model.md` "Slots"); add the new columns to `Runner`, the row mapper and the patchable set; make `transition` set `state_changed_at`; give `createRunner` a `startCause` and remove its "throws if one is already active" behaviour; update the callers in `src/core/start.ts`, `src/core/dispatch.ts`, `src/core/reconciler.ts`, `src/core/snapshot.ts` and `src/db/settings.ts` just enough to compile; tests in `src/db/runners.test.ts` (several non-terminal rows; slot occupancy including an ended runner with unconfirmed container; `state_changed_at` moves only on state changes) (FR-017, FR-030)
- [X] T008 Extend `src/db/hosts.ts`: `recordHostReport(db, hostId, report, now)` storing `data-model.md` `hosts.max_runners`, `hosts.engine`, `hosts.inventory` with their report times, and `createHost` also creating the host's `capacity` row; tests in `src/db/hosts.test.ts` (out-of-range and missing maximum stored as unreported and read as 1; inventory with `inventoryOk: false` is stored as not usable) (FR-013)
- [X] T009 Extend `GitHubPort` in `src/github/client.ts` with `listRunners`, `retireIdleRunner` (returns `retired` for deleted or not found, `busy` when GitHub refuses because a job is running, throws on anything else) and `findJobsForRunners`; implement all three in `src/github/fake.ts` with a hook that assigns a job immediately before a delete; tests in `src/github/client.test.ts` (status mapping, pagination past 100 runners) and `src/github/fake.test.ts` (research R5, R10)
- [X] T010 Make worker commands survive a restart: remove the `cleanups` set from `src/core/context.ts` (keep only a resend throttle), write `data-model.md` `runners.cleanup_requested_at` from `retryCleanup` in `src/core/start.ts` and from the three places in `src/core/reconciler.ts` that queued a cleanup, and rewrite `src/core/dispatch.ts` so `nextCommand` derives `stop`, `cleanup` and `start` for every runner of the host from saved columns and the reported inventory, in the order given in `contracts/worker-api.md`; tests in `src/core/dispatch.test.ts`: a new `Core` on the same database still delivers a pending stop and a pending cleanup; `start` is delivered once per runner; two runners get their commands in successive polls; a container reported for an ended runner gets `stop` (FR-009, research R7)
- [X] T011 Extend `POST /worker/v1/poll` and `POST /worker/v1/runners/:id/events` in `src/routes/worker.ts` to parse the new fields with `parsePollRequest`, store them with `recordHostReport`, pass the inventory to `nextCommand`, and accept the two new report bodies (handing them to `applyWorkerReport`); tests in `src/routes/worker-poll.test.ts`: a 002-style body with `active` still works and is treated as one slot with no usable inventory; an operator identity header is still ignored; body limit unchanged (FR-013, research R3)
- [X] T012 Change the snapshot to the shape in `data-model.md` "Dashboard snapshot" in `shared/snapshot.ts` and `src/core/snapshot.ts` at its basic level — `runners[]` in place of `activeRunner`, `capacity` with `enabled`, `target`, `effective`, `localMax`, `occupied`, `actual`, and `host.maxRunners` — leaving `status`, `sentence`, `waitingFor`, `hold`, `architecture` and `engine` for US4; update `frontend/src/test/fixtures.ts`, `frontend/src/components/HostCard.tsx` and `frontend/src/components/RunnerCard.tsx` to read `runners` so the frontend still builds; tests in `src/core/snapshot.test.ts` (no secret fields; `capacity` is null with no paired Mac) (FR-028, FR-032)

**Checkpoint**: `bun tsc --noEmit && bun test` green; frontend builds. Behaviour is still "one runner per click".

---

## Phase 3: User Story 1 — Keep a runner ready without clicking for every job (P1) 🎯 MVP

**Goal**: **Start** keeps one fresh runner available; each finished runner is replaced.
**Independent test**: With the fake GitHub and a fake command runner: enable the pool, complete two jobs in a row, and see two differently named runners, each with its own passing verification, and an idle runner waiting afterwards.

- [X] T013 [US1] Turn `startRunner` in `src/core/start.ts` into `launchRunner(core, host, cause)`: creates one `requested` runner with its launch ticket and `data-model.md` `runners.start_cause`, makes no GitHub call, and is not callable from a route; keep `stopRunner` and `retryCleanup`; rewrite `src/core/start.test.ts` accordingly (each launch gets its own name and ticket; no `generateJitConfig`, `getRepo` or `checkRunnerAccess` call) (FR-004, FR-018)
- [X] T014 [US1] Create `src/core/capacity.ts`: `setDesired(core, operator, { enabled?, target? })` (validation per `contracts/operator-api.md`; clears the back-off only when the desired state actually changes) and `runCapacityStep(core)` which gathers inputs — refreshing `core.access` when stale instead of calling GitHub per launch — calls `planCapacity`, launches through `launchRunner`, and maintains `data-model.md` `capacity.launch_failures`, `capacity.next_launch_at` and `capacity.last_failure_reason` (a failure is a runner that ends `failed` without having reached `waiting`); tests in `src/core/capacity.test.ts` with an injected clock: first enable yields exactly one launch at target 1; a finished runner is replaced with cause `replacement`; an operator-stopped runner is replaced; no launch while the Mac is out of contact or access is missing, with the reason exposed; back-off delays grow to at most 5 minutes, survive a new `Core` on the same database, and reset on a runner reaching `waiting` and on a `setDesired` that changes something, but not on an identical repeat; a new `Core` on the same database starts no extra runner (FR-006, FR-009, FR-016, FR-018, FR-019, FR-020, FR-034)
- [X] T015 [US1] Restructure `src/core/reconciler.ts`: one `listRunners` call per tick feeding the existing per-runner logic for every active runner; batched job correlation through `findJobsForRunners` for every busy runner and every runner ended in the last 5 minutes without a conclusion; call `runCapacityStep` each tick; expose `kick()` and call it from `applyWorkerReport` in `src/core/lifecycle.ts` when a runner ends; store `data-model.md` `runners.process_exit_code` on `container_exited`; tests in `src/core/reconciler.test.ts`: two runners advance independently; exactly one runner-listing call per tick; conclusions are collected for several ended runners; no GitHub call when no runner exists and the pool is not enabled; a GitHub error changes no state (FR-016, FR-031, research R10)
- [X] T016 [US1] In `src/routes/api.ts` add `PUT /api/capacity` (enable and disable only in this task; `target` handling arrives in T023) and remove `POST /api/runners`; pass `reconciler.kick` into the router from `src/server.ts`; tests in `src/routes/capacity.test.ts`: unauthenticated refused; `409 host_not_paired`; `409 repo_not_selected`; accepted while the Mac is out of contact; ten identical requests leave one runner and one `started` event; the response contains no newly created runner; and update `src/routes/runners.test.ts` for the removed route (FR-002, FR-006, FR-010, FR-011, FR-040)
- [X] T017 [US1] Tighten the "may change" guard: `src/db/settings.ts` and the repository, settings and unpair routes in `src/routes/api.ts` refuse with `409 capacity_enabled` while the pool is enabled and with `409 runner_active` while any slot is occupied; tests in `src/db/settings.test.ts`, `src/routes/api.github.test.ts` and `src/routes/pairing.test.ts`, including the moment between a runner ending and its replacement (FR-035)
- [X] T018 [P] [US1] Frontend: create `frontend/src/components/CapacityCard.tsx` (desired and actual counts, **Start** button, the reason nothing is starting) and `frontend/src/components/RunnerList.tsx` (one row per runner in `snapshot.runners` with name, state and Stop), use both in `frontend/src/pages/Dashboard.tsx`, delete `frontend/src/components/RunnerCard.tsx` and `RunnerCard.test.tsx`; tests in `frontend/src/components/CapacityCard.test.tsx` and `frontend/src/components/RunnerList.test.tsx` (Start sends `{ enabled: true }`; a second click while the request is in flight sends nothing harmful; rows update from a snapshot event) (FR-006, FR-032)
- [X] T019 [US1] Rewrite the superseded cases in `tests/integration/e2e.test.ts`: (a) becomes "Start keeps one runner ready: a job runs, the runner is cleaned up, and a runner with a different name and its own verification record becomes idle"; (c) becomes "repeating Start does not create a second runner"; keep (b), (d), (e), (f), (g) passing against the pool (amd64-only image still yields zero JIT calls, now followed by a backed-off retry) (FR-004, FR-005, FR-018, FR-040)

**Checkpoint**: at one slot the product is usable end to end against the fakes.

---

## Phase 4: User Story 5 — The Mac owner decides how much the Mac will lend (P2, prerequisite for US2)

**Goal**: A local maximum set on the Mac, reported, shown, and enforced by server and worker independently.
**Independent test**: Set the limit to 2 with the worker command; the server accepts target 2 and refuses 3; lower the limit to 1 and the saved target follows; a start beyond the limit is declined by the worker with zero claim calls.

- [X] T020 [P] [US5] Create `worker/limits.ts` (read and write `~/.config/running-man/limits.json` through the private-file writer in `worker/state.ts`; absent, unreadable or out-of-range reads as 1) and add the `limit [<n>]` command and the extra `status` lines to `worker/main.ts` per `contracts/worker-cli.md`; tests in `worker/limits.test.ts` and `worker/limit-command.test.ts` (prints 1 by default; sets 1–8; exit code 2 and no change for 0, 9, `2.5`, `abc`; file mode `0600`; works when not paired) (FR-012)
- [X] T021 [US5] Rework `worker/loop.ts` from one `active` launch plus a parked `next` to a map of launches keyed by runner id: re-read the limit before every poll and send `maxRunners`; begin a `start` only while live containers plus launches in progress are below the limit, otherwise report `declined` **without calling `claim`**; route `stop` and `cleanup` by runner id; on Ctrl-C or a revoked credential stop and await every launch; prefix each log line with the runner name; tests in `worker/loop.test.ts`: two launches run concurrently at limit 2; a third `start` is declined with zero claim calls; lowering the limit while two run removes nothing and declines the next start; shutdown removes and reports both; existing single-runner cases still pass (FR-014, research R8)
- [X] T022 [US5] Server side of the limit: handle the `declined` report in `src/core/lifecycle.ts` (runner `requested`/`verifying` → `failed` with `local_limit`, no GitHub call, counts as a launch failure); in `src/core/capacity.ts` make storing a report with a lower maximum lower `data-model.md` `capacity.target` in the same transaction with `updated_by = mac-limit` and the `limit_reported` / `limit_lowered_target` events, and never raise it; tests in `src/core/lifecycle.test.ts` and `src/core/capacity.test.ts` (limit 2 → 1 with target 2 gives target 1 and one retirement planned; limit back to 2 leaves target 1; unreported limit behaves as 1) (FR-013, FR-014, FR-015, FR-038)
- [X] T023 [US5] Add `target` to `PUT /api/capacity` in `src/routes/api.ts` and `setDesired`: `422 invalid_target` outside 1–8, `422 above_local_maximum` with `max` above the reported limit, allowed while drained without starting anything; tests in `src/routes/capacity.test.ts`, including that no operator or worker route can set the local maximum (FR-007, FR-008, FR-012)

---

## Phase 5: User Story 2 — Lend the Mac more capacity, or take some back (P1)

**Goal**: Several isolated runners at once; reductions retire idle runners first and never lose a job.
**Independent test**: `tests/integration/capacity.test.ts` part 1 passes: three jobs with a peak of two, the third on a fresh runner, a reduction that spares the busy runner, and a job that wins the retirement race.

- [X] T024 [US2] Extend `worker/docker.ts` with `network create`, `network rm`, `network ls` and `top` exactly as in `contracts/worker-cli.md`, add `--network rm-<id>` to the runner launch, and make `worker/loop.ts` create the network before the container, remove it afterwards and remove leftover labelled networks at start-up; tests in `worker/loop.test.ts` asserting the exact argv for two concurrent runners: different networks, no mounts, no socket, no `--privileged`, `--platform linux/arm64`, run by image id, and each child environment holding only that runner's JIT value, which appears in no argv, log line or report (FR-005, FR-036, FR-037)
- [X] T025 [US2] Implement retirement in `src/core/capacity.ts` and `src/core/lifecycle.ts` per research R5 and `data-model.md` "Runner state machine (additions only)": for each id in `planCapacity`'s `retire`, cancel unregistered runners without a GitHub call, and for registered ones set `data-model.md` `runners.retire_requested_at` and `runners.retire_reason`, call `retireIdleRunner`, and on `busy` move the runner to `busy` with `retire_yielded_to_job`; add the retirement branch to `finalizeExit` (ends `finished` with `retired_before_job` or `retired_before_start`, not a launch failure); handle `retire_declined`; extend the post-mint check in `src/core/claim.ts` to `retire_requested_at`; tests in `src/core/retire.test.ts`: reduction with one busy and one idle retires only the idle one; both busy retires none and replaces none until under target; GitHub answering `busy` keeps the job; a GitHub error removes nothing and is retried next tick; a claim arriving after retirement gets `410` and the registration is withdrawn (FR-021, FR-022, FR-038)
- [X] T026 [US2] Add the `retire` command: derive it in `src/core/dispatch.ts` (only after the registration is withdrawn) and handle it in `worker/loop.ts` by checking for an executing job with `docker top` and removing the container only when none is found, otherwise reporting `retire_declined`; tests in `src/core/dispatch.test.ts` and `worker/loop.test.ts` from recorded `docker top` output: job process present → no `docker rm`, `job_running` reported; command fails or output unparseable → no `docker rm`, `cannot_tell` reported; none → removed and reported; repeated `retire` is harmless (FR-022)
- [X] T027 [P] [US2] Add the capacity control to `frontend/src/components/CapacityCard.tsx`: choose 1 up to `capacity.localMax`, shows the local maximum and that it is set on the Mac, shows the server's refusal message when above it, sends `{ target }`; tests in `frontend/src/components/CapacityCard.test.tsx` (FR-007, FR-008)
- [X] T028 [US2] Create `tests/integration/capacity.test.ts` (in-process server, fake GitHub, injected clock, worker loop on a fake `CommandRunner`), part 1: limit 2 and target 2 give two idle runners; three queued jobs never exceed two concurrent containers or registrations and the third runs on a new name; reducing 2 → 1 with one busy and one idle; reducing with both busy; a job assigned during retirement completes; ten repeated identical `PUT`s; target 3 refused (SC-001, SC-002, SC-006, SC-007, SC-010)

---

## Phase 6: User Story 3 — Drain the Mac, and Resume later (P1)

**Goal**: Drain withdraws listeners, lets accepted work finish, and shows "drained" only when GitHub and the Mac confirm it; Resume restores the earlier capacity.
**Independent test**: `tests/integration/capacity.test.ts` part 2 passes, including "a stopped worker never yields drained".

- [X] T029 [US3] Send the Mac's measured inventory: in `worker/loop.ts` list runner containers with the engine before each poll and send `runners[]` and `inventoryOk` per `contracts/worker-api.md`; tests in `worker/loop.test.ts` (the list reflects the engine's answer, not the loop's memory; a failing listing sends `inventoryOk: false`) (FR-024)
- [X] T030 [US3] Implement drain and resume in `src/core/capacity.ts`: disabling sets `data-model.md` `capacity.drain_requested_at` and clears `capacity.drained_confirmed_at`; the step retires everything not busy and launches nothing; `drained_confirmed_at` is set only when the four conditions of research R6 hold and is cleared when any stops holding; enabling clears both and fills only the slots not held by runners still finishing; tests in `src/core/drain.test.ts` with an injected clock: confirmation needs an inventory that arrived after the last runner ended; an older inventory, `inventoryOk: false`, a 002-style poll, the Mac out of contact, or a GitHub error each leave it unconfirmed; an ended runner with unconfirmed container blocks it; resume during a drain; draining twice writes one event (FR-023, FR-024, FR-025, FR-026, FR-027)
- [X] T031 [P] [US3] Add **Drain** and **Resume** to `frontend/src/components/CapacityCard.tsx` (one or the other according to `capacity.enabled`; what Resume will restore; while draining, the list of what is still awaited); tests in `frontend/src/components/CapacityCard.test.tsx` (FR-023, FR-026)
- [X] T032 [US3] Add part 2 to `tests/integration/capacity.test.ts`: drain at target 2 with one long job → idle runner withdrawn, job completes, no replacement, then drained; a job assigned during the drain is honoured; while drained no registration exists in the fake for a newly queued job; resume restores 2; stopping the worker loop mid-drain never produces drained and shows the runner as not confirmed until the loop returns; replacing the server (`createApp` on the same database) mid-drain loses neither the desired state nor a pending `retire` or `cleanup`; repeated drain and resume requests (SC-004, SC-005, SC-007, SC-008, SC-009)

---

## Phase 7: User Story 4 — See what the Mac is really doing (P2)

**Goal**: Truthful, plain-language status for the Mac, the pool and every runner.
**Independent test**: The display tables in `shared/display.test.ts` pass, and the dashboard renders each pool and runner state distinctly from snapshot fixtures.

- [X] T033 [P] [US4] Create `shared/display.ts` (`poolStatus`, `runnerDisplay`, runner outcome, job result — the tables in `data-model.md` "Derived values") and `shared/reasons.ts` (a "what to do" sentence for every failure code used by 002 and this feature, including `local_limit` and `engine_unavailable`); table-driven tests in `shared/display.test.ts` and `shared/reasons.test.ts`: offline outranks everything; not-enabled plus unconfirmed is `draining`, never `drained`; an ended runner with unconfirmed container is never labelled removed; job result is `unknown` whenever no job was matched, whatever the exit code; every known failure code has guidance (FR-025, FR-029, FR-030, FR-031)
- [X] T034 [US4] Report the engine between starts: export `measureEngine` from `worker/facts.ts`, measure at most every 30 s in `worker/loop.ts` and send `engine` in the poll; on the server feed `evaluateEngine` over `data-model.md` `hosts.engine` into `runCapacityStep` as the engine input, holding the fill with `engine_unavailable`; tests in `worker/loop.test.ts` (measured at most once per 30 s with an injected delay) and `src/core/capacity.test.ts` (a failing engine report holds launches and names the reason; a passing one releases them) (FR-016, FR-019, FR-028)
- [X] T035 [US4] Complete `src/core/snapshot.ts`: `capacity.status`, `sentence`, `waitingFor`, `hold`, `recentChanges`; `host.architecture` (the latest passing runner verification, otherwise the pairing-time measurement labelled as such), `host.engine`, `host.maxRunnersKnown`; per-runner `display`, `stateChangedAt`, `startCause`, retirement fields, `processExitCode`, `outcome`, `whatToDo` and the `job` shape; `recentRunners` unchanged in length; extend `buildRunnerRecord`; tests in `src/core/snapshot.test.ts` (no secret fields; with the Mac out of contact the status is `offline` and no runner's container is reported removed; architecture never comes from a label or name) (FR-025, FR-028, FR-031, FR-033)
- [X] T036 [P] [US4] Frontend display: extend `frontend/src/components/HostCard.tsx` (last contact, verified architecture with its time and source, engine availability with its time, local maximum), complete `frontend/src/components/RunnerList.tsx` (plain-language state, time of last change, reason with what to do, runner outcome and job result as two separate columns with a link or "unknown", Stop with the busy confirmation, Retry cleanup, a note that a stopped runner is replaced while the pool is started), drive `frontend/src/components/StatusBadge.tsx` and `frontend/src/components/runnerState.ts` from the snapshot's display values, extend `frontend/src/pages/RunnerRecord.tsx`, and show recent runners with the same two columns in `frontend/src/pages/Dashboard.tsx`; tests in `frontend/src/components/HostCard.test.tsx`, `frontend/src/components/RunnerList.test.tsx` and `frontend/src/pages/RunnerRecord.test.tsx` (each of starting, idle, busy, draining, offline, failed, finished renders distinctly; "unknown" job result; offline never renders as stopped) (FR-028, FR-029, FR-030, FR-031, FR-032, FR-033, FR-034)
- [X] T037 [P] [US4] Explain "drain first" where changes are refused: `frontend/src/pages/Settings.tsx` (repository, label, image) and the Unpair button in `frontend/src/components/HostCard.tsx`; replace the "One runner, on your Mac" copy in `frontend/src/pages/Dashboard.tsx`; tests in `frontend/src/pages/Settings.test.tsx` (FR-035)

---

## Phase 8: User Story 6 — Prove it with a two-slot test (P3)

**Goal**: A written live procedure, the means to save redacted evidence, and documents that match the product.
**Independent test**: The documents contain every step of quickstart section B; the evidence export computes the peak concurrency; every live step is marked pending.

- [X] T038 [P] [US6] Add pool evidence to `src/core/evidence.ts` and `GET /api/capacity/evidence` to `src/routes/api.ts` per `data-model.md` "Redacted pool evidence"; tests in `src/core/evidence.test.ts` (`peakConcurrent` is 2 for a recorded two-slot run; no token-like strings; operator identity and repository masked) (FR-039)
- [X] T039 [P] [US6] Create `docs/proof-workflow/running-man-long.yml`: manually dispatched, no permissions, targeting the four labels, input `seconds` (default 300), printing the runner name at start and end (FR-039)
- [X] T040 [P] [US6] Write `docs/two-slot-test.md` (quickstart section B as an operator procedure, stating that it has not been run until the evidence says so and that 002's live proof comes first) and `docs/capacity.md` (Start, capacity, Drain, Resume, what each pool and runner state means, the local maximum and `running-man-worker limit`, what "offline" does and does not tell you) (FR-039)
- [X] T041 [P] [US6] Update the documents that still describe one runner per click: `docs/mac-worker.md` (the `limit` command; several runners; the four additional Docker commands), `docs/negative-test.md` (Drain, set the image, Resume instead of Start one runner), `README.md` and `SECURITY.md` (per-runner networks; what the local maximum is and is not); keep every document free of any dependency on Hola (FR-001, FR-039)
- [X] T042 [US6] Confirm `specs/003-mac-capacity-control/evidence/README.md` still states **LIVE VALIDATION PENDING** for every row and for every assumption that only a live run can confirm; do not claim live results (FR-039)

---

## Phase 9: Polish

- [X] T043 Add structured log lines (respecting `LOG_LEVEL`) for desired-state changes, launches with their cause, retirements and their outcome, limit reports, back-off and drain confirmation in `src/core/capacity.ts`, and extend `src/core/logging.test.ts` so that no log line contains a JIT config or token
- [X] T044 [P] Search the tree for leftovers and remove or reword them: `Start one runner`, `one runner at a time`, `getActiveRunner`, `activeRunner`, `commands.cleanups`, `runner_active` messages that mention a single runner; and confirm no source file under `src/`, `shared/`, `worker/` or `frontend/src/` mentions Hola or a container-engine client (FR-001, FR-005)
- [X] T045 File a GitHub issue for each piece of deferred work with `gh api repos/get2knowio/running-man/issues` (`gh issue create` is not available here): charts and history views; cost accounting; predictive or queue-driven scaling; a second host; per-runner CPU, memory and disk limits; recording live two-slot evidence for this feature; and anything deferred during implementation — then list their numbers at the bottom of this file (FR-041)
- [X] T046 Run the full gate — `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && (cd frontend && bun run build && bun run lint && bun run test)` — and record the commands and counts under "Automated test run" in `specs/003-mac-capacity-control/evidence/README.md`

---

## Phase 10: Decisions made on review

- [X] T047 [US1] Withdraw idle runners when the repository stops being private or accessible, and let running jobs finish: `src/core/access.ts` (`refusal`, `watch`), `shared/capacity.ts`, `src/core/capacity.ts`, `src/core/claim.ts`, status `needs_action` in `shared/display.ts`, `src/core/snapshot.ts` and the dashboard; rate limits not taken for lost access in `src/github/client.ts`; tests in `src/core/trust.test.ts` (FR-042)
- [X] T048 State the rule for unpairing a lost Mac as decided in `spec.md` FR-035 and `contracts/operator-api.md`; confirm in `src/routes/capacity.test.ts` and `src/routes/pairing.test.ts` that each of its conditions is tested (FR-035)

---

## Dependencies

- Phase 1 → Phase 2 → everything else.
- US1 (T013–T019) needs only Phase 2.
- US5 (T020–T023) needs US1 (`setDesired`, the capacity route). T020 can start after Phase 2.
- US2 (T024–T028) needs US5: nothing above one slot can run until the limit can be raised and the worker can hold several launches.
- US3 (T029–T032) needs US2's retirement (T025, T026).
- US4 (T033–T037): T033 can start after Phase 2; T034–T037 after US3, because the status tables cover draining and drained.
- US6 (T038–T042): T039–T041 can start any time after US1; T038 after US3; T042 last.
- Polish after all stories; Phase 10 after Polish.

## Parallel examples

- Phase 2: T003, T004 and T005 together (three different files in `shared/`); T002 first among the database tasks, then T006, T007 and T008 one after another; T009 alongside them.
- US1: T018 (frontend) in parallel with T013 → T014 → T015 → T016 → T017; T019 last.
- US5: T020 in parallel with anything; T021 and T022 together (worker and server); T023 last.
- US2: T024 and T027 in parallel with T025 → T026; T028 last.
- US4: T033 early; T036 and T037 together once T035 is done.
- US6: T038–T041 all together.

## Implementation strategy

MVP = Phases 1–3: one slot kept ready, started from the dashboard, desired state saved. Phases 4–6 deliver the rest of the P1 behaviour (several slots within the Mac's limit; drain and resume) and are what quickstart section A's two-slot script exercises. Phase 7 makes the display complete; Phase 8 makes it provable and documented; Phase 9 closes out.

Live validation (quickstart section B) is an operator activity on a real Mac. It comes after feature 002's own live validation and stays marked **LIVE VALIDATION PENDING** until performed.

---

## Deferred work filed as issues (T045)

- #19 Charts and history views for runner capacity
- #20 Cost accounting for runner usage
- #21 Predictive or queue-driven runner scaling
- #22 Support a second paired host
- #23 Per-runner CPU, memory and disk limits
- #24 Record live two-slot evidence for capacity control
