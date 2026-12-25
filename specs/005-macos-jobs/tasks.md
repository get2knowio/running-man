# Tasks: Run macOS Jobs on the Paired Mac

**Input**: Design documents in `specs/005-macos-jobs/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. "Never substitute", "verified in the guest before any registration", "the one-job configuration is nowhere but one pipe", "nothing removed that is not owned" and "both targets together never exceed the Mac's limit" are only meaningful if test-backed.

**Prerequisites**: features 003 (`specs/003-mac-capacity-control`) and 004 (`specs/004-sleep-recovery-qualification`) must be implemented first. Files marked *(003)* or *(004)* below are created by them and extended here. Feature 002 is implemented; none of 002, 003 or 004 has been validated live.

**The gate**: T020 — the Tart evaluation on a real Mac — is a **hard stop**. It cannot be performed where the code is written. Phases 1, 2 and 4 do not depend on it (they contain nothing specific to Tart); **Phases 5 to 9 must not start until T020 records GO** and T021 has applied its results. On NO-GO, T022 is carried out instead and the work stops there.

**Phase order**: dependency order, not strict priority order. US6 (P1, the evaluation) is first because the request says "evaluate first"; US3 (P1, two targets within one limit) is next because it needs no hypervisor and everything else fills through it; then US2 (P1, verification — what may be registered), US1 (P1, the launch — the MVP of this feature), US4 (P1, isolation and ownership), US5 (P2, recovery), US7 (P3, live proof and evidence).

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `CommandRunner`, `Clock`); do not use `mock.module`. "Offering" is the code's word for the spec's "target" (`linux` | `macos`); `target` in code is 003's runner count. Nothing here except T020 needs a real Mac or GitHub; what does is in [quickstart.md](./quickstart.md) sections G and B and stays **PENDING** in [evidence/](./evidence/) until someone runs it.

---

## Phase 1: Setup

- [ ] T001 Confirm feature 003 is implemented before changing anything: every task in `specs/003-mac-capacity-control/tasks.md` is checked, and `shared/capacity.ts`, `shared/display.ts`, `shared/reasons.ts`, `src/db/capacity.ts`, `src/core/capacity.ts`, `worker/limits.ts`, `tests/integration/capacity.test.ts` and migration 3 in `src/db/schema.ts` exist; if not, stop and report (no file changes) (research R0)
- [ ] T002 Confirm feature 004 is implemented: every task in `specs/004-sleep-recovery-qualification/tasks.md` is checked, and `shared/reconcile.ts`, `shared/recovery.ts`, `shared/scrub.ts`, `src/core/reconcile.ts`, `src/core/hold.ts`, `src/core/interrupted.ts`, `worker/cleanup.ts`, `worker/journal.ts`, `scripts/scan-evidence.ts`, `tests/integration/recovery.test.ts` and migration 4 exist, and `CommandRunner` in `worker/exec.ts` accepts `stdin`; if not, stop and report (no file changes) (research R0)
- [ ] T003 Confirm the starting point is green: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && bun scripts/scan-evidence.ts specs/*/evidence && (cd frontend && bun run build && bun run lint && bun run test)`; record the counts — they are the baseline "Linux unchanged" is measured against; if anything fails, stop and report (no file changes) (FR-004)
- [ ] T004 Set the release version to `0.5.0` in `package.json` (read by `shared/version.ts`) and add `MIN_MACOS_WORKER = "0.5.0"` with a `supportsMacos(version)` helper and tests in `shared/version.ts` / `shared/version.test.ts` (research R12)

---

## Phase 2: Foundational — offerings as data (blocks every story; contains nothing specific to Tart)

- [ ] T005 Create `shared/offerings.ts` with the two-row table of `data-model.md` "Offerings" (`OfferingKey`, `OFFERINGS`, `offeringOf(key)`, `isOfferingKey`, `launchTtlMs`, `runnerOnlineTimeoutMs`, `displayName`); tests in `shared/offerings.test.ts`: exactly two keys; the `linux` row equals today's literals `linux` / `arm64` / `docker-container`, labels `self-hosted, linux, ARM64`, default label `running-man-mac`, ticket 2 min; the `macos` row as specified with ticket 10 min (FR-002, FR-008, FR-027, research R2)
- [ ] T006 Change `shared/labels.ts`: `buildLabels(offering, deploymentLabel)` reading fixed labels from `shared/offerings.ts` (keep a one-argument overload defaulting to `linux` until callers are moved, then remove it), `DEFAULT_MACOS_LABEL`, `DEFAULT_MACOS_IMAGE`, `isValidMacosImageName` (local name only — rejects `/`, `:`, `@`), `labelsConflict(a, b)` (equal to each other or to any fixed label of either offering, case-insensitive); tests in `shared/labels.test.ts` including that `buildLabels("linux", x)` is byte-identical to today's output (FR-009, FR-021, research R6, R13)
- [ ] T007 Add migration 5 to `src/db/schema.ts` exactly as `data-model.md` "Migration 5": `runners.offering`; rebuild `capacity` keyed by `(host_id, offering)` copying the existing row as `linux` and inserting a not-started `macos` row with `target = 1`; `capacity_events.offering`; `hosts.macos_max`, `macos_max_reported_at`, `macos_host`, `macos_host_at`; `settings.macos_deployment_label`, `macos_image`; index `runners_by_offering`; tests in `src/db/schema.test.ts`: migrate a database as 004 leaves it with a started Linux pool and history — the Linux row is identical column for column, every runner is `linux`, the macOS row exists not started, nothing is deleted (FR-004, FR-012)
- [ ] T008 Change `src/db/capacity.ts` *(003)*: every accessor takes the offering (`getCapacity(db, hostId, offering)`, `listCapacity(db, hostId)`, writers, `capacity_events` with offering); 004's hold accessors likewise; tests in `src/db/capacity.test.ts`: writing one offering's row never changes the other's (FR-005, FR-039, research R4)
- [ ] T009 Change `src/db/runners.ts`: `NewRunner` gains `offering`; `createRunner` writes `runner_os`, `runner_arch`, `execution_method` from `offeringOf(offering)` instead of the literals at `:140-142`; `launch_expires_at` from the offering's ticket lifetime (replacing the single `LAUNCH_TTL_MS` at `:12`); `Runner.offering`; `listSlotRunners(db, hostId, offering?)`; tests in `src/db/runners.test.ts`: a Linux runner row is identical to one created before the change; a macOS row carries `macos` / `arm64` / `tart-vm` and a 10-minute expiry (FR-008, FR-027, research R2)
- [ ] T010 [P] Extend `src/db/hosts.ts`: `recordMacosLimit`, `recordMacosHost` (store facts and arrival time; no verdict), readers treating a missing `macos_max` as 1; tests in `src/db/hosts.test.ts` (FR-012, FR-026)
- [ ] T011 [P] Extend `src/db/settings.ts`: `macosDeploymentLabel`, `macosImage` in `getSettings` and `updateRunnerSettings`; guards per `data-model.md` "settings" (repository and unpair need both offerings not enabled and empty; each label/image needs its own offering); tests in `src/db/settings.test.ts` (FR-009, FR-016)
- [ ] T012 [P] Extend `shared/protocol.ts` per `contracts/worker-api.md`: `StartRunner.offering` (absent = `linux`); poll request `maxMacosRunners`, `runners[].environment / vm / runnerProcess`, `unrecognisedVms` (≤ 16), `macosHost`; claim request as a union on `offering`; reconcile request `vms`, `unrecognisedVms`, `macosHost`, `maxMacosRunners`; event bodies `guest_created`, `guest_ready`; tolerant parsers that accept every 0.4.0 body unchanged; tests in `shared/protocol.test.ts` (FR-004, research R16)
- [ ] T013 [P] Change `shared/snapshot.ts` per `data-model.md` "Dashboard snapshot": `OfferingView`, `offerings.{linux,macos}`, `host.allocation`, `host.macosMax`, `settings.macos*`, `RunnerView.offering` and `.guest`, `capacity` kept as an alias (types only; no test file)
- [ ] T014 Move the remaining callers to the offering: `src/core/start.ts` `launchRunner(core, offering, cause)` *(003 name)* using `buildLabels(offering, …)` and the offering's image setting (today `:63-77`); `src/core/dispatch.ts` adds `offering` to the `start` command (`:24-41`); update `src/core/start.test.ts` and the dispatch tests; remove the one-argument `buildLabels` overload (FR-008, FR-009)
- [ ] T015 Run the baseline again after Phase 2: every 002, 003 and 004 test passes **with no edit to its assertions** (only call-site signatures may change); record the counts beside T003's (FR-004)

**Checkpoint**: an offering is data; the database, protocol and types know two; nothing macOS-specific runs yet and Linux behaves exactly as before.

---

## Phase 3: User Story 6 — Evaluate the virtual-machine approach on this Mac first (Priority: P1) 🚧 GATE

**Goal**: a recorded GO or NO-GO with measured values, before anything is built on Tart.

**Independent Test**: `evidence/tart-evaluation.md` has a decision, a date, a name and a measured value for every item — or every item reads PENDING and Phases 5–9 have not started.

- [ ] T016 [P] [US6] Write `docs/macos-target.md`, part 1 — "Evaluating the execution method": the procedure of `quickstart.md` section G as numbered steps a Mac owner can follow with only `tart`, `softnet` and a browser; what to record for each of G-01 to G-16; the thresholds; what GO and NO-GO mean; a statement that no value in the document is measured until the record says so (FR-019, FR-020)
- [ ] T017 [P] [US6] Add `docs/proof-workflow/running-man-macos.yml` exactly as given in the source prompt (reproduced under spec FR-043) and a test `docs/proof-workflow/workflows.test.ts` asserting: its `runs-on` equals `buildLabels("macos", DEFAULT_MACOS_LABEL)`; `permissions` is `{}`; `timeout-minutes` is 5; and `docs/proof-workflow/running-man-arm64.yml` is byte-identical to its content at the 002 release (pin the SHA-256 in the test) (FR-004, FR-043)
- [ ] T018 [P] [US6] Add a test `specs/005-macos-jobs/evidence/evidence.test.ts` (or extend 004's evidence scan test) asserting that while `evidence/tart-evaluation.md` has "Decision (GO / NO-GO) | PENDING", no file under `docs/` or `README.md` contains a "supported Tart version" or "measured" claim marker (`<!-- measured -->` blocks are the only place such values may appear, and they must be empty) (FR-020, SC-015)
- [ ] T019 [US6] Add the thresholds as named, commented, **provisional** constants in a new `shared/macos.ts` header section (`MIN_TART_VERSION = null`, `MIN_HOST_OS = "14.0"`, `MIN_DISK_FREE_BYTES` 30 GB, `MIN_MEMORY_BYTES` 16 GB, `GUEST_READY_TIMEOUT_MS` 3 min, `START_TIMEOUT_MS` 5 min, `ASSUMED_VM_LIMIT = 2`), each with a comment naming its gate item, and export `GATE_RECORDED = false`; test in `shared/macos.test.ts` that the constants are exported and that `GATE_RECORDED` is false while `evidence/tart-evaluation.md` has no decision (FR-020)
- [ ] T020 [US6] **LIVE — HARD STOP — cannot be done where the code is written.** On the Apple Silicon Mac, carry out `quickstart.md` section G and fill in every row of `specs/005-macos-jobs/evidence/tart-evaluation.md` (G-01 to G-16, licences as read on the day with sources, the named person's statement, the decision, date and name). Leave this task unchecked until that file's decision row reads GO or NO-GO. Do not start Phases 5–9 before it does (FR-019, FR-020, SC-015)
- [ ] T021 [US6] **Only if T020 recorded GO**: apply its results — set `MIN_TART_VERSION` and the other constants of T019 from the measured values and set `GATE_RECORDED = true`; if G-07 changed the time bounds, update `shared/offerings.ts` (ticket, online timeout), spec FR-037 / SC-003 wording via a note in `research.md` R10, and `quickstart.md`; if G-11 selected the gateway block, add it to the fixed `run` argument list in `contracts/worker-cli.md` §2 before T037 is written; if G-15 showed different guest outputs or runner path, correct `contracts/macos-verification.md` §2 before T030; complete `docs/macos-target.md` part 2 "Prerequisites" from section 4 of the record with every licence the Mac owner accepts and the versions covered (FR-021, US6 scenario 5)
- [ ] T022 [US6] **Only if T020 recorded NO-GO**: record the failed items in `evidence/tart-evaluation.md` §1; file one issue with `gh api repos/get2knowio/running-man/issues` naming the next candidate of research R3 and quoting the measurements; add a line to `README.md` and `docs/macos-target.md` that macOS jobs are not available and why; leave `GATE_RECORDED = false`; stop — Phases 5–9 are not built, and nothing falls back to the Mac owner's session (FR-018, FR-020, US6 scenario 4)

**Checkpoint**: GO recorded and applied — or the feature stops here with a truthful record.

---

## Phase 4: User Story 3 — Two targets on one Mac, controlled separately, within one limit (Priority: P1)

**Goal**: per-offering Start, capacity, Drain and Resume; the local maximum shared by allocation; Linux first when the owner shrinks it. Does not depend on the gate: with the macOS offering unable to launch, every rule here is still testable against the fakes.

**Independent Test**: spec User Story 3's test, in `tests/integration/macos.test.ts` against the fakes.

- [ ] T023 [P] [US3] Extend `shared/capacity.ts` *(003)* with `planHost(input)` per `data-model.md` "Host allocation" and research R4: effective capacity per offering, launches Linux first, retirements per offering (idle only, newest first, reason `local_limit` when host arithmetic caused them), zero launches under gate / hold / back-off, and `lowerForLimit(rows, localMax, macosMax)` returning the ordered target changes of FR-013; table-driven and property tests in `shared/capacity.test.ts`: occupied never exceeds the local maximum or macOS guests the macOS maximum as a result of a launch; a busy runner is never retired; no result ever raises a target; draining one offering yields no launch for the other beyond its own target (FR-010, FR-013, FR-014, SC-005)
- [ ] T024 [US3] Change `src/core/capacity.ts` *(003)*: `setDesired(core, offering, body)` with the allocation check (`422 above_host_allocation` with limit, split and message; `allocation_refused` event; nothing saved), the macOS-maximum check, `worker_too_old`, per-offering idempotency; the control step calls `planHost` once per tick and applies each offering's launches and retirements; tests in `src/core/capacity.test.ts` for every row of `contracts/operator-api.md` "additions to 003's semantics" and its Guarantees (FR-005, FR-007, FR-011, FR-012, SC-006)
- [ ] T025 [US3] In `src/routes/worker.ts` (poll handler, today `:147`) and `src/db/hosts.ts`: store `maxMacosRunners`; when the reported local maximum or macOS maximum is lower than before, apply `lowerForLimit` in the same transaction with `limit_lowered_target` events and `updated_by = 'mac-limit'`; tests in `src/routes/worker.test.ts`: macOS lowered before Linux; never below 1; both at 1 with limit 1 writes nothing further; missing or invalid value treated as 1 (FR-012, FR-013)
- [ ] T026 [US3] Per-offering drain confirmation in `src/core/capacity.ts` *(003)*: 003's four conditions evaluated over one offering's runners, that offering's inventory entries and the GitHub listing filtered to its runner ids; tests: macOS reaches `drained` while Linux has an idle and a busy runner; Linux's row is not read or written by the macOS drain; a Linux launch happens during the macOS drain (FR-015, SC-004)
- [ ] T027 [P] [US3] Extend `shared/display.ts` and `shared/reasons.ts` *(003)*: per-offering status with `not_ready` and `waiting_for_room` (`data-model.md` "Offering status"), the allocation sentence ("This Mac allows 2 runners: Linux 1, macOS 1, 0 unallocated"), the refusal messages of `contracts/operator-api.md`; tests in `shared/display.test.ts` and `shared/reasons.test.ts` (FR-013, FR-041)
- [ ] T028 [US3] Change `src/routes/api.ts`: `PUT /api/capacity/:offering`, `POST /api/capacity/:offering/retry`, `GET /api/capacity/:offering/evidence`; the three old paths as aliases for `linux`; `PUT /api/settings` (today `:141`) with `macosDeploymentLabel`, `macosImage`, `labels_must_differ`, `invalid_macos_image`, `offering_not_drained`; `404 unknown_offering`; tests in `src/routes/api.test.ts` including that the alias paths behave exactly as before (FR-005, FR-009, FR-016)
- [ ] T029 [US3] Change `src/core/snapshot.ts` to build `offerings`, `host.allocation`, `host.macosMax` and the `capacity` alias; tests in `src/core/snapshot.test.ts`: upgraded installation shows Linux as it was and macOS not started; allocation arithmetic matches `planHost`; no secret in the snapshot (FR-004, FR-041, US3 scenario 10)

**Checkpoint**: two independently controlled offerings share one limit on the server; the macOS one cannot launch yet.

---

## Phase 5: User Story 2 — Genuine macOS on Apple Silicon, or nothing (Priority: P1) — requires T021

**Goal**: the facts, the two evaluators and the claim branch; every refusal distinct and explained.

**Independent Test**: one fixture per refusal code produces a refused claim with no call to `GitHubPort.generateJitConfig`.

- [ ] T030 [P] [US2] Complete `shared/macos.ts`: `MacosHostFacts`, `MacosFacts`, `parseMacosHostFacts`, `parseMacosFacts` (tolerant, bounded), `evaluateMacosHost(facts, { imageName })` and `evaluateMacos(facts, { hostHardwareIdHash, imageName, runnerId })` exactly as `contracts/macos-verification.md` §1–§2, reusing `checkHost` / `checkWorker` exported from `shared/verification.ts` (`:177`, `:191`) and its dependent-check rule (`:276`); `shared/macos.fixtures.ts` with a passing fixture and one per refusal code; tests in `shared/macos.test.ts`: every code of §1 and §2; missing fact → `check_incomplete` and never `ok`; hardware id equal to the host's → `guest_is_host` even when all else passes; a universal or x86-64 runner magic → `runner_binary_not_arm64`; with `MIN_TART_VERSION` null every host evaluation fails `tart_unsupported`, so the macOS offering cannot be runnable before the gate is applied; image name and labels are never accepted as evidence (FR-022, FR-023, FR-024, SC-010)
- [ ] T031 [P] [US2] Extend `shared/verification.ts`: export `checkHost` and `checkWorker`; widen `RefusalCode` / `CheckId` with the macOS codes (or a parallel union re-exported from `shared/macos.ts`) without changing `evaluate`; `shared/verification.test.ts` unchanged and green (FR-004)
- [ ] T032 [P] [US2] Extend `shared/reasons.ts` *(003)* and `shared/recovery.ts` *(004)*: a sentence, a "what to do" and a failure class for every code in `contracts/macos-verification.md` §1–§3 (`macos_prerequisite` and `image` hold classes; `vm_limit_reached` transient, never a hold); tests assert every code has a distinct non-empty sentence (FR-023, FR-040, SC-010)
- [ ] T033 [US2] Change `src/core/claim.ts`: choose parser and evaluator from the runner's offering (`:37-42`); `409 offering_mismatch`; for `macos` pass the host's stored `hardware_id_hash` and the configured `macos_image`; ticket expiry message per offering (`:31-35`); store facts and results in `verification`, the fingerprint in `image_id`; the Linux branch untouched; tests in `src/core/claim.test.ts`: each macOS refusal ends the runner `failed` with its code and makes **zero** `generateJitConfig` calls on `FakeGitHub`; a pass mints with the macOS labels; a 9-minute-old macOS ticket is accepted and an 11-minute-old one refused; a 3-minute-old Linux ticket is refused as today (FR-022, FR-023, FR-027, research R7)
- [ ] T034 [US2] Readiness on the server: in `src/routes/worker.ts` store `macosHost` from poll and reconcile; in `src/core/hold.ts` *(004)* set a hold on the **macOS row only** when `evaluateMacosHost` fails (kind per `contracts/macos-verification.md` §1, `hold_image_id` = fingerprint for image codes) and clear it when a later report passes or the image setting changes; request a fresh report on **Retry now**; tests in `src/core/hold.test.ts`: failing readiness → hold with zero `start` commands issued; Linux row untouched; passing report clears; a different fingerprint clears an `image` hold (FR-026, FR-035, FR-039)
- [ ] T035 [US2] Add `offerings.macos.readiness` and `.image` to `src/core/snapshot.ts` (verdict computed on read; observed values and time shown), and `not_ready` when the worker is older than `MIN_MACOS_WORKER`; tests in `src/core/snapshot.test.ts` (FR-026, FR-041, US1 scenario 1)

**Checkpoint**: the server can decide whether a guest may be registered, and says why not.

---

## Phase 6: User Story 1 — Enable macOS and run a real macOS job in a fresh virtual machine (Priority: P1) 🎯 MVP — requires T021

**Goal**: Start on the macOS target → a verified guest → one job → guest and registration gone → replacement.

**Independent Test**: spec User Story 1's test, simulated in `tests/integration/macos.test.ts`; live in `quickstart.md` M-02 and M-03.

- [ ] T036 [P] [US1] Extend `worker/exec.ts`: a streaming `spawn(argv, { stdin: "pipe" | "ignore", detached?, env? })` returning `{ pid, writeStdin, closeStdin, exited, output }` beside the existing `run` (`:14-16`, `:31-47`), keeping 004's `stdin` option on `run`; extend `worker/testing.ts` so the fake records, per call, argv, env additions and every byte written to stdin; tests in `worker/exec.test.ts` (research R8)
- [ ] T037 [US1] Create `worker/tart.ts` — `TartCli` over `CommandRunner`, the only module that names `tart`: methods `version`, `listLocal`, `listAll`, `get`, `cloneLocal`, `runDetached`, `execOk`, `measureGuest`, `launchRunner`, `runnerAlive`, `jobExecuting`, `stop`, `delete`, with argument lists exactly as `contracts/worker-cli.md` §2 (constants `RUN_FLAGS`, `MEASURE_SCRIPT`, `LAUNCH_SCRIPT`), `TART_NO_AUTO_PRUNE=1` on every call, name validation before any call; tests in `worker/tart.test.ts`: exact argv for every method; the deny-list of §2 can never appear (property test over arbitrary runner ids and image names); `cloneLocal` refuses a source containing `/`, `:` or `@`; no method can target the base image with `run`, `stop` or `delete` (FR-003, FR-018, FR-021, FR-030, FR-034)
- [ ] T038 [P] [US1] Create `worker/vm-ledger.ts` per `data-model.md` "Worker-side files": `add` (fsync before returning), `remove`, `list`, `owns(vmName)`, unreadable file → `{ ok: false }` never an empty list; private-file writer (`worker/state.ts:32-37`); tests in `worker/vm-ledger.test.ts` (FR-033, research R11)
- [ ] T039 [P] [US1] Create `worker/macos-facts.ts`: `measureMacosHost(runner, imageName)` (the facts of `contracts/macos-verification.md` §1, including the image fingerprint of research R6 and running / foreign VM counts split by the ledger) and `measureGuest(tart, vmName)` (parse `MEASURE_SCRIPT` output; hash the guest hardware id as `worker/facts.ts:60` does for the host); extend `worker/testing.ts` with `tart`, `softnet`, `stat`, `df` and a scripted guest; tests in `worker/macos-facts.test.ts`: each fact parsed; each command failure lands in `errors` for its check (FR-022, FR-024)
- [ ] T040 [US1] Extend `worker/limits.ts` *(003)* with `maxMacosRunners` (1–2, absent = 1) and `worker/main.ts` (commands at `:180-190`) with `limit --macos <n>`, `limit` (print both) and `macos check [--guest] [--yes]` per `contracts/worker-cli.md` §1; tests in `worker/limits.test.ts` and `worker/check.test.ts`: `--macos 3` exits 2; `macos check` creates nothing and contacts no server; `--guest` registers nothing and removes its scratch VM (FR-012, FR-026)
- [ ] T041 [US1] Create `worker/macos-launch.ts` implementing steps 1–10 of research R10 with their bounds: local limits → fresh readiness → ledger entry → `cloneLocal` → `runDetached` → wait for the guest → `measureGuest` → `claim` (`worker/client.ts`) → `launchRunner` with the configuration on stdin → await exit → teardown per `contracts/worker-cli.md` §4; progress events `guest_created`, `guest_ready`; every abort path runs teardown; tests in `worker/macos-launch.test.ts` with the fake Mac and an injected clock: happy path order (ledger write precedes clone; claim precedes delivery; delivery only after a 200 claim); each failing step yields its code and leaves no VM and no ledger entry; the 3-minute and 5-minute bounds; refused claim → teardown and no delivery; "system limit" output → `vm_limit_reached`; two running VMs → declined before clone (FR-017, FR-023, FR-027, FR-032, FR-037, FR-040)
- [ ] T042 [US1] Leak tests for the one-job configuration in `worker/macos-launch.test.ts`: over a full launch the configuration string appears in exactly one recorded place — the stdin of one `tart exec -i` call — and in no argv, no env, no log line (capture the worker logger), no event body, no ledger or journal content; a failed stdin write tears down and does **not** retry by another method (FR-003, FR-028, SC-013)
- [ ] T043 [US1] Change `worker/loop.ts`: dispatch `start` by `offering` to the Linux launch (`:100-156`, unchanged) or `macos-launch`; `stop`, `retire` and `cleanup` act on the guest when the runner id is in the VM ledger; report `maxMacosRunners`, VM inventory entries, `unrecognisedVms` and `macosHost` (at start, after reconcile, on `check`, on image-name change, at most every 60 s) in the poll; enforce both local limits before any launch; tests in `worker/loop.test.ts`: a Linux `start` is handled exactly as before; a macOS `start` never invokes `docker`; a `start` without `offering` is Linux (FR-004, FR-012, FR-025, FR-026)
- [ ] T044 [US1] Change `src/core/reconciler.ts` (timeouts at `:15`, `:60-68`): unclaimed-ticket expiry and runner-online timeout taken from the runner's offering; macOS wording for `container_start_timeout`; record `guest_created` / `guest_ready` runner events in `src/routes/worker.ts` (events handler, today `:201`) and `src/db/events.ts`; tests in `src/core/reconciler.test.ts` (FR-027, FR-037)
- [ ] T045 [US1] Runner facts for display: `src/core/snapshot.ts` fills `RunnerView.offering` and `.guest` from `verification`; `src/core/evidence.ts` (`:49-51`) adds `offering`, `imageName`, `imageFingerprint`, `guest`; tests in `src/core/snapshot.test.ts`, `src/core/evidence.test.ts`: the guest values shown are the measured ones; a runner that never claimed shows "not measured"; the export passes the redaction guard (FR-008, FR-042, SC-014)
- [ ] T046 [P] [US1] Frontend: `frontend/src/components/CapacityCard.tsx` *(003)* rendered per offering with the three facts in its heading and the API path by offering; new `frontend/src/components/AllocationBar.tsx` and `frontend/src/components/MacosReadiness.tsx`; `frontend/src/pages/Dashboard.tsx` shows both offerings; `frontend/src/components/HostCard.tsx` shows local maximum, macOS maximum and the split; refusal messages from the API shown verbatim; tests `CapacityCard.test.tsx`, `AllocationBar.test.tsx`, `MacosReadiness.test.tsx` (FR-005, FR-006, FR-041)
- [ ] T047 [P] [US1] Frontend: `frontend/src/components/RunnerList.tsx` *(003)* offering badge; `frontend/src/pages/RunnerRecord.tsx` (`:70-72`) offering, guest OS / version / build / architecture, image name and fingerprint, "virtual machine" wording for cleanup; `frontend/src/pages/Settings.tsx` macOS label and image with per-offering "drain first" explanation; tests in `RunnerRecord.test.tsx`, `Settings.test.tsx` (FR-008, FR-016, FR-042)
- [ ] T048 [US1] Create `tests/integration/macos.test.ts` — *simulated* User Story 1 and 2: upgraded installation; Start macOS; fake guest boots and passes; runner idle with macOS labels on `FakeGitHub`; a job is assigned and completes; guest deleted, registration gone, replacement idle; runner record carries the four facts and the guest facts; Linux offering's state identical before and after; then each refusal fixture produces no registration; with macOS held and a macOS-labelled job queued on `FakeGitHub`, over the whole run zero Linux launches beyond the Linux target and zero macOS registrations (FR-006, FR-025, FR-046, SC-009)

**Checkpoint**: the MVP of this feature works against the fakes end to end.

---

## Phase 7: User Story 4 — A macOS job cannot reach the Mac or another job (Priority: P1) — requires T021

**Goal**: the isolation properties as assertions; ownership of virtual machines; cleanup of only what is owned.

**Independent Test**: spec User Story 4's test — simulated here, live in `quickstart.md` M-07 and M-08.

- [ ] T049 [P] [US4] Extend `shared/reconcile.ts` *(004)*: `ownsVm(ledgerEntry, vmName, record)` (M1v and M2 of `contracts/ownership.md` §2a) and the decision rows of §4a; tests in `shared/reconcile.test.ts`: every row of both tables; `runnerProcess: null` on a busy runner → keep; no decision ever names a VM without a ledger entry or without a server record; the base image is never a subject (FR-033, FR-038)
- [ ] T050 [US4] Isolation assertions in `worker/tart.test.ts` and `worker/macos-launch.test.ts`: `RUN_FLAGS` is exactly the list of `contracts/worker-cli.md` §2; across a full launch no argv, env or stdin of any `tart` call contains the host token, the server URL, the contents of `worker.json`, a GitHub App credential or another runner's id; nothing but the two constant scripts and the one configuration is sent to a guest; a guest reporting a `virtiofs` mount is refused and torn down (FR-029, FR-030)
- [ ] T051 [US4] Freshness tests in `worker/macos-launch.test.ts`: two consecutive runners get two different VM names, each cloned from the base and each deleted; the base image's recorded fingerprint is unchanged after both; no call writes to or runs the base (FR-017, FR-031)
- [ ] T052 [US4] Extend `worker/cleanup.ts` *(004)* and `worker/main.ts` (`unpair`, `status`) per `contracts/worker-cli.md` §1: list and remove ledger VMs only; `unpair` refuses while ledger VMs exist; `status` shows ledger VMs and unrecognised names; tests in `worker/cleanup.test.ts` with `running-man-lookalike` and the base image present — both untouched after every path (FR-032, FR-033, SC-012)
- [ ] T053 [US4] Server side of ownership in `src/core/reconcile.ts` *(004)* and `src/core/snapshot.ts`: decisions for VM entries; `unrecognisedVms` shown with `tart delete <name>`; a lost ledger (`inventoryOk: false` with Tart present) never confirms a drain and is stated on the dashboard; tests in `src/core/reconcile.test.ts` (FR-033, FR-015)
- [ ] T054 [P] [US4] Add `docs/proof-workflow/running-man-macos-isolation.yml` per research R15 (`mode` write / check, `token`, `port`; `permissions: {}`; 5-minute timeout); extend `docs/proof-workflow/workflows.test.ts`: parses, targets the macOS labels, check mode asserts absence of all four marker paths (FR-044)
- [ ] T055 [P] [US4] Update `SECURITY.md`: the guest boundary (what a macOS job can and cannot reach, as designed and as measured by the gate), the one-job configuration path, the Softnet permission step and what it grants, the known properties of the public guest image (default account, SSH, Rosetta), trusted workflows only (FR-029, FR-030)

**Checkpoint**: isolation and ownership are test-backed; what only a Mac can show is listed for M-07, M-08 and M-14.

---

## Phase 8: User Story 5 — Recovery from a missing image, a sleeping Mac and an interrupted start (Priority: P2) — requires T021

**Goal**: 004's guarantees hold for guests.

**Independent Test**: spec User Story 5's test — simulated here, live in `quickstart.md` M-09 to M-12.

- [ ] T056 [US5] Worker reconciliation for guests in `worker/loop.ts`: include `vms`, `unrecognisedVms`, `macosHost`, `maxMacosRunners` in the reconcile request; apply `keep` / `adopt` / `remove` to ledger VMs; adoption watches `runnerAlive` every 10 s and reports the exit with `exitCode: null`; never remove a running guest at start without a decision; tests in `worker/loop.test.ts`: worker restart with a running guest and live runner → adopted, not removed; runner process gone → removed and reported; cancelled in-flight start → VM removed (FR-036, FR-038)
- [ ] T057 [US5] Retire and stop for guests in `worker/loop.ts` / `worker/macos-launch.ts`: `retire` checks `jobExecuting` and answers `retire_declined` when a job runs (003's guard); `stop` tears down; both are idempotent; tests (FR-007, FR-032)
- [ ] T058 [US5] Interrupted starts and jobs on the server: in `src/core/reconcile.ts` *(004)* and `src/core/interrupted.ts` *(004)* handle macOS runners through the same paths (launch_abandoned / launch_interrupted with registration withdrawn; job interrupted with cause and link; never resubmitted); tests in `src/core/reconcile.test.ts`, `src/core/interrupted.test.ts` with macOS fixtures (FR-036, FR-037, FR-038)
- [ ] T059 [US5] Missing-image recovery end to end in `src/core/hold.test.ts` and `src/core/capacity.test.ts`: image reported absent → `image` hold on macOS at once, zero launch attempts; `POST /api/capacity/macos/retry` or a report with the image present → exactly one launch; a failure of that launch restores the hold; Linux launches continue throughout (FR-035, FR-039, SC-009)
- [ ] T060 [US5] VM-limit waiting in `src/core/capacity.test.ts` and `worker/macos-launch.test.ts`: `vm_limit_reached` uses 003's increasing wait, never becomes a hold by itself before 004's ten-failure rule, and foreign VMs are never stopped (FR-040)
- [ ] T061 [US5] Extend `tests/integration/macos.test.ts` — *simulated* User Story 5 using 004's sleep and restart harness: sleep with an idle guest (kept, or leftovers removed before replacement; counts agree); sleep during a macOS job (survives, or interrupted with link, no resubmission); worker killed mid-start (nothing left; new runner starts); owner lowers the local maximum to 1 (Linux keeps its slot; macOS `waiting_for_room`; busy macOS job finishes) and raises it (macOS refills without a request); revocation withdraws macOS registrations (FR-013, FR-036, FR-046, SC-011)

**Checkpoint**: the macOS offering recovers like the Linux one, against the fakes.

---

## Phase 9: User Story 7 — Prove the macOS target live and keep redacted evidence (Priority: P3) — requires T021

**Goal**: a procedure someone else can follow, and a place for its evidence that cannot be mistaken for a pass.

**Independent Test**: `docs/macos-acceptance.md` can be followed without reading the specs; `evidence/README.md` shows every live row as pending until changed with a saved file.

- [ ] T062 [P] [US7] Write `docs/macos-acceptance.md`: `quickstart.md` section B (M-01 to M-15) as an operator procedure with the counting conventions, the look-alike preparation, what to save and how to redact; states at the top that it has not been run (FR-045)
- [ ] T063 [P] [US7] Complete `docs/macos-target.md` parts 3–5: how the two targets share the Mac's limit and what Drain of one does; what a macOS job gets and does not get (no Xcode, no signing — with the issue link); labels and how to target (`runs-on` examples; the ambiguity of omitting the OS label); recovery steps for each "needs action" reason; removing macOS support from a Mac (FR-021, FR-048)
- [ ] T064 [P] [US7] Update `docs/operator-guide.md` *(004)* with a macOS chapter linking to the two documents, `docs/mac-worker.md` with `limit --macos`, `macos check`, the VM ledger and `cleanup`, `docs/capacity.md` *(003)* and `docs/recovery.md` *(004)* with the changes of research R17 that an operator can see (allocation refusal, per-target drain, ledger ownership), and `README.md` with the second target and its status line "macOS: built / not yet validated live" (FR-047)
- [ ] T065 [US7] Evidence plumbing: `GET /api/capacity/macos/evidence` returns the document of `data-model.md` "Redacted evidence"; `bun scripts/scan-evidence.ts specs/005-macos-jobs/evidence` runs in `.github/workflows/test.yml` with the others; test in `src/core/evidence.test.ts` that the export for a completed simulated macOS proof answers the six questions of SC-014 and contains no credential (FR-042, FR-045, SC-013, SC-014)
- [ ] T066 [US7] Record the simulated results in `specs/005-macos-jobs/evidence/README.md` §3 (commands and counts), leaving every row of §2 as **LIVE VALIDATION PENDING**; add a test that fails if a §2 row carries a date while its named evidence file is absent (FR-045, SC-016)

**Checkpoint**: everything that can be done without the Mac is done; what cannot is named, pending.

---

## Phase 10: Polish and cross-cutting

- [ ] T067 [P] Search the tree for leftovers of the single offering: literals `'linux', 'arm64', 'docker-container'`, `FIXED_LABELS`, `LAUNCH_TTL_MS`, "the pool" / "the runner image" wording in UI strings and docs that should now name a target, and `getSettings().runnerImage` used without an offering; fix or justify each (FR-002, FR-008)
- [ ] T068 [P] Add a repository test `tests/integration/rules.test.ts` (or extend the existing one): no file under `src/`, `shared/`, `worker/`, `frontend/src/` mentions Hola; no file under `src/` imports from `worker/` or names `tart` or `docker` as a command; `worker/tart.ts` is the only worker file whose spawned argv starts with `tart` (FR-001, FR-003)
- [ ] T069 [P] Whole-run invariants as one property test in `tests/integration/macos.test.ts`: random sequences of Start / Drain / Resume / capacity changes on both offerings, limit changes on the Mac, job arrivals and completions — after every step occupied ≤ local maximum, macOS guests ≤ macOS maximum, the last distinct request per offering is what is saved, and no request on one offering changed the other's saved state (FR-007, FR-010, US3 scenarios 8 and 9, SC-005)
- [ ] T070 [P] Refusal-path coverage check: a test enumerating every code in `contracts/macos-verification.md` and asserting a fixture, a sentence, a "what to do" and at least one test reference exist for each (FR-023, FR-046, SC-010)
- [ ] T071 Confirm the "Linux unchanged" baseline a final time: the 002, 003 and 004 suites pass with assertions unedited (diff the test files against T003's commit; only call-site signature changes are acceptable — list any other change and justify it), and `docs/proof-workflow/running-man-arm64.yml` is unchanged (FR-004, SC-002)
- [ ] T072 Verify research R17 against the code: for each row, the stated change exists and nothing else in 002–004's behaviour changed; correct the table or the code; note any 003/004 contract that turned out different when implemented (FR-047)
- [ ] T073 File a GitHub issue for each piece of deferred work with `gh api repos/get2knowio/running-man/issues` (`gh issue create` is not available here), per research R18: live validation of the macOS target (with `quickstart.md` section B); Xcode, simulators, signing and App Store delivery as separate requirements; a hardened guest image; a content digest for the guest image; per-guest resources and slot weighting; warm guests; list the issue numbers at the end of this file and link them from `docs/macos-target.md` (FR-048)
- [ ] T074 Run the full gate — `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && bun scripts/scan-evidence.ts specs/*/evidence && (cd frontend && bun run build && bun run lint && bun run test)` — and record commands and counts in `specs/005-macos-jobs/evidence/README.md` §3 as *simulated*

---

## Dependencies

- Phase 1 → Phase 2 → everything else. T001 and T002 are hard stops: without 003 and 004 nothing here can be built.
- **T020 is a hard stop for Phases 5–9.** T021 follows a GO; T022 follows a NO-GO and ends the work.
- Phase 3's T016–T019 and all of Phase 4 need only Phase 2 and can proceed while T020 waits for the Mac.
- US3 (T023–T029): T023 → T024 → T026; T025 after T023; T028 after T024; T029 after T024 and T027.
- US2 (T030–T035) needs T021 and Phase 4's T024. T030 → T033, T034 → T035.
- US1 (T036–T048) needs US2. T036 → T037 → T041 → T042; T038 and T039 before T041; T043 after T041; T048 last.
- US4 (T049–T055) needs US1; T049 before T053; T052 after T038.
- US5 (T056–T061) needs US1 and T049; T061 last.
- US7 (T062–T066) after US4 and US5, since it documents them; T065 after T045.
- Polish after all stories; T074 is the final task.

## Parallel examples

- Phase 2: T005 first; then T006, T010, T011, T012, T013 together; T007 → T008 → T009; T014 after T006 and T009; T015 last.
- Phase 3: T016, T017, T018 together; T019 alone; T020 whenever the Mac is available.
- US3: T023 and T027 together; T025 and T026 after T024.
- US2: T030, T031, T032 together.
- US1: T036, T038, T039 together; T046 and T047 alongside the worker chain.
- US4: T049, T054, T055 together. US7: T062, T063, T064 together.
- Polish: T067–T070 together.

## Implementation strategy

Before the Mac is available: Phases 1, 2 and 4 plus T016–T019 — two independently controlled offerings sharing one limit, with the macOS one unable to launch. That is shippable as a no-op for operators (Linux unchanged) and makes the gate the only thing between the design and the launch path.

After **GO**: Phases 5–6 are the MVP of this feature — a verified macOS job in a fresh guest against the fakes. Phase 7 makes the boundary test-backed; Phase 8 brings 004's recovery to guests; Phase 9 makes it provable by someone else.

**Live acceptance** ([quickstart.md](./quickstart.md) section B, `docs/macos-acceptance.md`) is an operator activity on a real Mac after the implementation is merged and a release is tagged. Unlike the gate (T020) it is not a task in this list, because it cannot block work that precedes it; until it is done every row of [evidence/README.md](./evidence/README.md) §2 reads **LIVE VALIDATION PENDING**, and T073 files the issue that tracks it.

---

## Deferred work filed as issues (T073)

_To be filled in by T073._
