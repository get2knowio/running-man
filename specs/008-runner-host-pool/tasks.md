# Tasks: A Pool of Runner Hosts, and the Dashboard's Own Host as One of Them

**Input**: Design documents in `specs/008-runner-host-pool/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. "A host's rules never read another host's state", "nothing is started on a host before it reported", "no operating system or architecture is read from a name or a label", "a host exists only by pairing", "the server process has no engine access", "a job container gets no mount, privilege or socket", "a boundary finding holds" and "enrolment needs the operator" are only meaningful if test-backed.

**Prerequisite**: release 0.5.0 on `main`, migration 6. Features 005 and 007 are **not** prerequisites. If either has landed first, raise this feature's migration and release numbers before starting (T001; research R9).

**Two increments.** Phases 1–8 are **increment A** (the pool; release 0.6.0, migration 7) and are complete and releasable on their own. Phases 9–15 are **increment B** (the built-in local host; release 0.7.0, migration 8) and begin with a gate: **T074 stops unless the owner's three decisions are recorded.** Nothing in phases 1–8 depends on anything in 9–15.

**Phase order**: dependency order, not strict priority. In A: the model and "a step takes a host" (foundational) → US1 (pair several; the MVP) → US2 (per-host rules) → US3 (offerings, labels, x64, the Linux worker) → US4 (cloud switch, savings, availability) → US5 (acceptance). In B: foundational → US6 (enable, disable) → US7 (the boundary) → US8 (limits and resources) → US9 (deployment forms, restarts) → US10 (acceptance).

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `Clock`, the worker's `CommandRunner`); do not use `mock.module`. Nothing here needs a real GitHub, engine or second machine; what does is in [quickstart.md](./quickstart.md) sections B–D and stays **LIVE VALIDATION PENDING** in [evidence/](./evidence/). Do not edit `specs/001-*` to `specs/007-*`. Do not edit `CLAUDE.md` except its pointer to the current plan (T072) and the hard rule's text (T119, only with the owner's approval). No source file may gain a `TODO`; deferred work is in "Deferred work" below.

---

# Increment A — the pool

## Phase 1: Setup

- [x] T001 Confirm the starting point before changing anything: `package.json` says `0.5.0` and `SCHEMA_VERSION` in `src/db/schema.ts` is 6; if feature 005 or 007 has been built first (a migration 7 exists or the version has moved), stop and renumber this feature's documents rather than colliding (no file changes; research R9)
- [x] T002 Confirm the starting point is green: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && bun scripts/scan-evidence.ts specs/*/evidence && (cd frontend && bun run build && bun run lint && bun run test)`; if anything fails, stop and report (no file changes)
- [x] T003 Set the release version to `0.6.0` in `package.json`; add a test in `shared/version.test.ts` that the minimum worker version is unchanged — a 0.5.0 worker must keep working (FR-017)
- [x] T004 [P] Add `linux-x64` and `linux-arm64` targets to `build:worker` in `package.json` (outputs `dist/running-man-worker-<os>-<arch>`), keeping the existing darwin output name; no behaviour yet (FR-044)

---

## Phase 2: Foundational (blocks every story of increment A)

- [x] T005 [P] Create `shared/offerings.ts` per `contracts/labels.md` §1–2 and `data-model.md` "Known offerings": `offeringKey`, `parseOffering`, `KNOWN_OFFERINGS` (`linux/arm64/docker-container`, `linux/x64/docker-container`), `isKnown`, `labelsOf(offering, deploymentLabel)`, `platformOf(offering)`, `RESERVED_LABELS`; table tests in `shared/offerings.test.ts`: the five labels in order for each known offering; an unknown offering has no labels; no function takes a name or an image reference (FR-015, FR-034)
- [x] T006 [P] Change `shared/labels.ts`: `isValidDeploymentLabel` refuses every reserved label of `contracts/labels.md` §2 in any letter case; remove `FIXED_LABELS` and `buildLabels` in favour of `labelsOf`; the runner-name fallback slug becomes `host`; tests in `shared/labels.test.ts` (FR-010, FR-034)
- [x] T007 [P] Generalise `shared/verification.ts` to `evaluateNative(arch, facts)` per the table in `contracts/worker-api.md` "checks": five levels for `arm64` and for `x64`; existing ARM64 reason codes unchanged; new codes `engine_not_native`, `image_missing_native`, `image_not_native`, `runner_binary_not_native`, `host_arch_unsupported` with `expected` and `observed`; table tests in `shared/verification.test.ts`: every existing ARM64 case unchanged; the same matrix for x64; every cross-architecture combination refused; no input is a label or a name (FR-019, SC-009)
- [x] T008 [P] Extend `shared/capacity.ts` with host allocation per `data-model.md` "Host allocation": `wanted(o)`, the invariant, and which target is lowered first; table tests in `shared/capacity.test.ts`: one offering equals today's results case for case; two offerings never exceed the host maximum; an offering maximum caps its own target; a withdrawn or unknown offering wants 0 (FR-020, FR-021, FR-022, FR-024, FR-025)
- [x] T009 Add migration 7 to `src/db/schema.ts` exactly as `data-model.md` "Migration 7": drop `hosts_one_active`; `hosts.name`, `hosts.deployment_label`, `hosts.kind`, `hosts.os`, `hosts.offerings_reported_at` with the back-fill; the four unique indexes; `host_offerings` with its `CHECK`s (`host_offerings.source`, `host_offerings.offering_max`) and the implied row per host; `capacity` rebuilt with `(host_id, offering)`; `runners.offering`; `capacity_events.offering`; `pairing_codes.name`, `pairing_codes.deployment_label`; `job_observations.own_host_id` with its back-fill; tests in `src/db/schema.test.ts`: a 0.5.0 database with one enabled, held host keeps its capacity row column for column; `reconcile_state` untouched; the indexes reject a second host with the same label, name or hardware id, and a second `built_in` (FR-013, FR-016)
- [x] T010 Change `src/db/hosts.ts`: delete `getPairedHost`; add `listActiveHosts`, `getActiveHost(id)`, `countActiveHosts`, `findActiveByHardware`; `createHost` takes `name`, `deploymentLabel`, `kind`, `os` and no longer assumes it is alone; `renameHost`, `setDeploymentLabel` (validating `hosts.name`, `hosts.deployment_label`); tests in `src/db/hosts.test.ts`: two hosts coexist; duplicate label, name and machine are refused; a revoked host frees its label (FR-007, FR-009, FR-010)
- [x] T011 [P] Create `src/db/offerings.ts`: `replaceOfferings(hostId, reports, now)` (upsert, withdraw the missing, restore the returning, at most 8), `listOfferings(hostId)`, `impliedOffering`; tests in `src/db/offerings.test.ts`: reported, withdrawn, restored; an older worker has exactly the implied one; `host_offerings.measured` passes the redaction guard and is cut at 2 KB (FR-014, FR-017, FR-018)
- [x] T012 Change `src/db/capacity.ts` to key every function by `(hostId, offering)`; add `ensureCapacityRow`; system actors `host-limit` and `offering-limit` beside `mac-limit`; tests in `src/db/capacity.test.ts`: two offerings of one host are independent rows; a new row is not enabled, target 1 (FR-020)
- [x] T013 Extend `shared/protocol.ts` per `contracts/worker-api.md`: `HostDescription.os`, `PairResponse.name`, `OfferingReport`, `ResourceReport`, `PollRequest.offerings` and `resources`, `offering` on `check` and on `StartRunner`; every addition optional; tests in `shared/protocol.test.ts` (or the existing parser tests in `src/routes/worker.test.ts`): a 0.5.0 body still parses; more than 8 offerings is refused (FR-014, FR-017)
- [x] T014 Add a helper to `tests/support.ts` that pairs N stand-in workers (name, label, measured architecture, offerings) and drives each one's poll, check and report; convert the existing single-host helper to call it with N = 1 so that existing suites keep their meaning
- [x] T015 Change every control step to take its host: `src/core/reconciler.ts`, `src/core/capacity.ts`, `src/core/start.ts`, `src/core/claim.ts`, `src/core/reconcile.ts`, `src/core/hold.ts`, `src/core/backoff.ts`, `src/core/dispatch.ts`, `src/core/preflight.ts`, `src/core/lifecycle.ts`, `src/core/interrupted.ts` — signature `(core, host[, offering])`; the tick loops over `listActiveHosts` with one `try` per host and lists GitHub's runners once for all; `src/server.ts` no longer reads one host at start; the code must compile with `getPairedHost` gone; existing tests pass through T014 (FR-025, FR-026, FR-032)
- [x] T016 Replace `host`, `capacity`, `counts` in `shared/snapshot.ts` with `hosts: HostView[]`, `OfferingView`, `pool`, and `settings.defaultDeploymentLabel` per `data-model.md` "Dashboard snapshot"; build them in `src/core/snapshot.ts`; update `frontend/src/test/fixtures.ts`; tests in `src/core/snapshot.test.ts`: zero, one and two hosts; no secret field (FR-011)
- [x] T017 Change `src/db/settings.ts`: `assertNoRunners`, `assertPoolDrained` and `assertUnpairable` take a host id or "all", and the all-hosts form returns the hosts that are not drained; `updateRunnerSettings` no longer writes a deployment label; tests in `src/db/settings.test.ts` (FR-031)
- [x] T018 Replace the host and capacity routes in `src/routes/api.ts` with those of `contracts/operator-api.md` increment A at their basic level (`/api/hosts/:hostId/…`, `404 host_not_found`), keeping behaviour for one host; tests in `src/routes/api.test.ts`: every route refuses without sign-in as today; a request naming one host changes no row of another (FR-011)

**Checkpoint**: `bun tsc --noEmit && bun test` green; `grep -rn getPairedHost src` prints nothing. Behaviour with one paired host is 0.5.0's.

---

## Phase 3: User Story 1 — Pair more than one host, and manage whatever has registered (P1) 🎯 MVP of increment A

**Goal**: any number of hosts, each paired by an operator with a name and a label, each with its own card; an empty state; an upgrade that changes nothing.

**Independent Test**: with stand-ins, pair two hosts; each appears with its own name, label, measured facts and runners; the same machine cannot be paired twice; a 0.5.0 database still shows its one Mac.

### Tests for User Story 1

- [x] T019 [P] [US1] Integration test in `tests/integration/hosts.test.ts` "pairing": a second pairing command is issued while a host is paired; redeeming it creates a second host and leaves the first host's rows byte-identical; a third request with the first machine's hardware id is refused naming the host; a taken label or name is refused and the code not consumed; the 17th host is refused (US1 scenarios 2–5; FR-007, FR-008, FR-009, FR-010)
- [x] T020 [P] [US1] Security test in `tests/integration/security.test.ts`: without a valid code or credential nothing can create a host, add an offering to one, or act on another host's runner (`wrong_host`); each refusal is a security event (FR-002, FR-003)
- [x] T021 [P] [US1] Extend `tests/integration/upgrade.test.ts`: a 0.5.0 database with one paired, enabled Mac → migration 7 → the host has its name and label, one implied offering, its capacity and runners unchanged; the first tick starts and stops nothing beyond what 0.5.0 would; the fake GitHub's request log holds no write caused by the upgrade; a database with no host keeps its label as the default for the first pairing (FR-013, SC-010)

### Implementation for User Story 1

- [x] T022 [US1] Change `src/db/pairing.ts` and `POST /api/pairing` in `src/routes/api.ts`: a code carries `name` and `deploymentLabel`; defaults are free ones (`settings.deployment_label` for a first host, else `running-man-<n>`); refusals `label_taken`, `name_taken`, `label_invalid`, `host_ceiling` (`pairing_codes.name`, `pairing_codes.deployment_label`); tests in `src/db/pairing.test.ts` and `src/routes/api.test.ts` (FR-007, FR-008, FR-010)
- [x] T023 [US1] Change `POST /worker/v1/pair` in `src/routes/worker.ts` per `contracts/worker-api.md`: pair whether or not others exist; read `host.os`; refuse `machine_already_paired`, `label_taken`, `name_taken`, `host_ceiling`; answer with this host's `name` and `deploymentLabel`; create the capacity row for the implied or reported offering; record the two new security-event kinds; tests in `src/routes/worker.test.ts` (FR-003, FR-008, FR-009)
- [x] T024 [US1] Add `PUT /api/hosts/:hostId` in `src/routes/api.ts`: rename; change the label only while every offering of that host is drained (`host_not_drained`); validate against other hosts and reserved labels; tests in `src/routes/api.test.ts` (FR-010, FR-031)
- [x] T025 [P] [US1] Create `frontend/src/components/HostList.tsx` and change `HostCard.tsx`: one card per host with name, label, kind, measured operating system and architecture with times, contact and recovery state, worker version, runners; the empty state "Nothing has registered yet" with the pairing action; tests in `frontend/src/components/HostList.test.tsx` and `HostCard.test.tsx` (FR-011, FR-012)
- [x] T026 [P] [US1] Change `frontend/src/components/PairDialog.tsx`: name and label fields with the server's defaults and refusals; available whether or not a host is paired; host-neutral wording; tests in `frontend/src/components/PairDialog.test.tsx` (FR-008, SC-012)
- [x] T027 [US1] Change `frontend/src/pages/Dashboard.tsx`, `Login.tsx` and `Settings.tsx`: the host list; remove the installation-wide deployment label from Settings (a host's label is edited on its card); host-neutral page copy; update `frontend/src/api/client.ts`; tests in the pages' test files (FR-011, FR-033)
- [x] T028 [US1] Name the host in runner records, events and exports: `src/core/snapshot.ts` `runnerView` and `buildRunnerRecord`, `frontend/src/pages/RunnerRecord.tsx`; tests in `src/core/snapshot.test.ts` (FR-011)

**Checkpoint**: two stand-in hosts pair, appear and coexist; an upgraded database is unchanged.

---

## Phase 4: User Story 2 — Every capacity and recovery rule holds for each host on its own (P1)

**Goal**: 003's and 004's rules, per host; no leak between hosts.

**Independent Test**: two hosts through drain, lost contact, server restart, hold and revocation, one at a time; after each step the other host's rows are unchanged.

### Tests for User Story 2

- [x] T029 [P] [US2] Integration test in `tests/integration/hosts.test.ts` "independence", with two and with four hosts and a fake clock: for each of drain, loss of contact, a hold, back-off after failed starts, and revocation applied to host 1 — host 2's `hosts`, `capacity`, `runners` rows and events are byte-identical before and after, and host 2 starts its next replacement on its usual schedule (US2 scenarios 2, 3, 6, 7; FR-028, FR-029, FR-030, SC-005)
- [x] T030 [P] [US2] Integration test "capacity per host": over a long simulated run with jobs on both hosts, sample after every tick that each host's un-ended runners ≤ its capacity and ≤ its maximum (US2 scenario 1; FR-025, SC-004)
- [x] T031 [P] [US2] Integration test "restart": after a simulated server restart every host is `required`; nothing is started on a host before its report is reconciled; host 2 reporting first is served first while host 1 stays away; busy runners are recognised and kept (US2 scenario 4; FR-026, SC-006)
- [x] T032 [P] [US2] Integration test "interrupted": a job interrupted on host 1 is shown with host and cause; across the whole run the fake GitHub's log holds zero requests that create, re-run or re-queue a job, and no runner is started on host 2 because of it (US2 scenario 5; FR-006, FR-027, SC-007)
- [x] T033 [P] [US2] Test in `src/core/reconciler.test.ts`: one tick with four hosts makes exactly as many runner-listing requests as with one (FR-032, SC-013)

### Implementation for User Story 2

- [x] T034 [US2] Complete per-host capacity in `src/core/capacity.ts` and `PUT /api/hosts/:hostId/offerings/:os/:arch/:method/capacity`, `PUT /api/hosts/:hostId/capacity`, `POST …/retry` in `src/routes/api.ts`: desired state per offering; Drain and Resume for the host act on every offering; refusals `over_host_maximum`, `over_offering_maximum`, `offering_not_supported`, `offering_withdrawn`; lowering a maximum lowers targets with a recorded cause; tests in `src/core/capacity.test.ts` and `src/routes/api.test.ts` (FR-020, FR-021, FR-022, FR-023, FR-024)
- [x] T035 [US2] Complete per-host revoke and unpair in `src/core/revoke.ts` and `DELETE /api/hosts/:hostId`, `POST /api/hosts/:hostId/revoke`: today's conditions for that host's runners only; `retryRevocations` covers every revoked host; tests in `src/core/revoke.test.ts` (FR-030)
- [x] T036 [US2] Make access loss the one installation-wide stop and every other hold per (host, offering) in `src/core/hold.ts`, `src/core/access.ts` and `src/core/reconcile.ts`; tests in `src/core/hold.test.ts`: an image hold on host 1 leaves host 2 launching; access loss stops both (FR-029)
- [x] T037 [US2] Enforce the two installation-wide settings in `PUT /api/settings` and `PUT /api/github/repo` (`src/routes/api.ts`): `409 hosts_not_drained` naming the hosts; tests in `src/routes/api.test.ts` (US2 scenario 8; FR-031)
- [x] T038 [P] [US2] Host-neutral wording in `shared/display.ts`, `shared/reasons.ts` and `src/core/reconcile.ts` `GATE_SENTENCES`: sentences take the host's name or say "the host"; fixes that are specific to macOS are chosen by the host's measured `os`, never by its name; tests in `shared/display.test.ts` and `shared/reasons.test.ts` (FR-033)
- [x] T039 [P] [US2] Change `frontend/src/components/CapacityCard.tsx`, `RecoveryCard.tsx`, `CountsPanel.tsx`, `RevokeDialog.tsx`, `RunnerList.tsx` to render inside a host card for that host; Drain and Resume per host; the maximum shown as "set on this host"; tests in their test files (FR-011, FR-021, FR-023)
- [x] T040 [US2] Per-host evidence in `src/core/evidence.ts` and `GET /api/hosts/:hostId/evidence`, `GET /api/evidence/qualification`: every host under `host-<n>`; labels withheld unless asked; offering, operating system, architecture and method on each runner entry; tests in `src/core/evidence.test.ts` including the credential scan over the output (FR-043)

**Checkpoint**: the independence suite is green with two and four hosts.

---

## Phase 5: User Story 3 — A host offers what it measures, and a workflow asks for it by label (P1)

**Goal**: offerings reported and shown; labels from measurement; Linux x64; the worker on Linux; emulation refused.

**Independent Test**: stand-ins reporting different measurements → offerings, labels and refusals as the contracts say; the Linux worker's checks against a stand-in engine.

### Tests for User Story 3

- [x] T041 [P] [US3] Integration test in `tests/integration/hosts.test.ts` "offerings and labels": an ARM64 host's runner is created with the five ARM64 labels and an x64 host's with the five x64 labels, each as sent to the fake GitHub; a 0.5.0 workflow's four labels are contained in the upgraded Mac's; no test input contains an architecture in a name or label that differs from the measurement and changes the result (US3 scenarios 1, 2, 8; FR-034, FR-036, SC-008)
- [x] T042 [P] [US3] Integration test "emulation refused": an image with no build for the host's measured architecture, and an engine whose architecture differs from the machine's — the host's offering is held with a reason naming the measurement; zero runners are registered; another host is unaffected (US3 scenario 3; FR-019, SC-009)
- [x] T043 [P] [US3] Integration test "unknown and withdrawn": a host reporting `macos/arm64/tart-vm` shows it as not supported and never receives a `start` for it; a host that stops reporting its Linux offering has it marked no longer offered, idle runners retired, a busy runner left alone, and its desired state restored when reported again after a fresh check (US3 scenarios 6, 7; FR-015, FR-016, FR-018)
- [x] T044 [P] [US3] Tests in `worker/platform/linux.test.ts` against recorded output of `/proc/cpuinfo`, `/etc/os-release`, `/etc/machine-id` and `uname` for an x64 and an ARM64 machine: host facts, machine identity, the offering reported; and in `worker/docker.test.ts`: every argument list the module can produce names the platform of the offering it was given and none of the forbidden flags of `contracts/worker-cli.md` (FR-044, FR-019)

### Implementation for User Story 3

- [x] T045 [US3] Store and apply offering reports in `POST /worker/v1/poll` (`src/routes/worker.ts`) through `src/db/offerings.ts`: replace the set; refuse an offering whose architecture differs from the host's own measurement (`offering_not_native`); create capacity rows for new known offerings; an older worker keeps its implied one; tests in `src/routes/worker.test.ts` (FR-002, FR-014, FR-017)
- [x] T046 [US3] Use the offering everywhere a runner is planned or started: `src/core/start.ts` (`labelsOf`, `runner_os`, `runner_arch`, `execution_method`, `runners.offering` from the offering, never literals), `src/core/dispatch.ts` (`start` and `check` carry the offering), `src/core/claim.ts` and `src/core/preflight.ts` (`evaluateNative` for the runner's offering); tests in `src/core/start.test.ts`, `src/core/claim.test.ts`, `src/core/dispatch.test.ts` (FR-019, FR-034)
- [x] T047 [US3] Handle withdrawal and unknown offerings in the planner (`src/core/capacity.ts`): wanted = 0; idle runners retired as in a drain; busy runners never touched; the row and its desired state kept; tests in `src/core/capacity.test.ts` (FR-015, FR-018)
- [x] T048 [US3] Create `worker/platform/index.ts`, `worker/platform/darwin.ts` (today's code moved unchanged) and `worker/platform/linux.ts` per `contracts/worker-cli.md` "The platform layer"; route `worker/facts.ts`, `worker/credential.ts`, `worker/service.ts` and `worker/main.ts` through it; the platform is chosen from the measured operating system; tests in `worker/platform/darwin.test.ts` proving every existing macOS behaviour is unchanged, and the existing worker suites pass (FR-044)
- [x] T049 [US3] Report offerings and the host's operating system from the worker (`worker/loop.ts`, `worker/facts.ts`, `worker/main.ts`): measured at start and when the engine's identity changes; `pair` sends `os`; `status` and `check` print the offering; tests in `worker/loop.test.ts` and `worker/main.test.ts` (FR-014)
- [x] T050 [US3] Change `worker/docker.ts`: remove the constant `PLATFORM`; `pull`, `probe`, `runRunner` and the isolation probe take the platform from the offering; tests in `worker/docker.test.ts` (FR-019)
- [x] T051 [P] [US3] Create `frontend/src/components/OfferingRow.tsx`: for each offering of a host — operating system, architecture, method, labels, state (`not supported by this release`, `no longer offered since …`, or the pool status), its own maximum where reported, and Drain and Resume when the host has more than one offering this release can run; tests in `frontend/src/components/OfferingRow.test.tsx` (FR-011, FR-015, FR-018, FR-023)
- [x] T052 [P] [US3] Add `docs/proof-workflow/running-man-x64.yml` and `running-man-any.yml` (each prints `uname -s` and `uname -m`), and extend `tests/integration/workflows.test.ts`: they parse; their `runs-on` are rows of `contracts/labels.md` §3 (FR-035)
- [x] T053 [P] [US3] Write `docs/hosts.md` (pairing several hosts; offerings; the five labels; one host, a kind, any; that GitHub chooses among runners that share labels and Running Man does not; what waits when nobody offers it) and `docs/linux-worker.md` (install, pair, the `systemd` unit, limits); show the same targeting rows on each host card (`frontend/src/components/HostCard.tsx`); add a documentation check in `tests/integration/docs.test.ts` that both files state the limits of FR-045 (FR-035, FR-045)
- [x] T054 [US3] Build and publish the Linux worker: extend `.github/workflows/publish.yml` and `release.yml` to build `linux-x64` and `linux-arm64` beside darwin and attach them with checksums; update `docs/releasing.md` (FR-044)

**Checkpoint**: an x64 stand-in host and an ARM64 one serve jobs under their own labels; the worker builds for Linux.

---

## Phase 6: User Story 4 — The cloud switch, savings and availability understand several hosts (P2)

**Goal**: "own runners" is several label sets, compared by containment.

**Independent Test**: jobs asking for one host, a kind, a destination, and something nobody offers, with two hosts of different architectures.

### Tests for User Story 4

- [x] T055 [P] [US4] Table tests in `shared/cloud.test.ts` for every row of `contracts/labels.md` §4 and every case of §5: containment; a destination's equality wins; unknown, withdrawn and revoked contribute nothing; with one host and one offering every result equals 0.5.0's for the four 0.5.0 labels (FR-037, FR-038)
- [x] T056 [P] [US4] Integration test in `tests/integration/cloud.test.ts` "several hosts": classification of four queued jobs; "no host offers this" listed after its 2-minute mark with labels, wait and link; eligible hosts with a reason each when none can take work; the architecture confirmation names both measured architectures; own-runner minutes per host equal the sum by runner identity; pairing a host that satisfies a destination's labels raises the warning (US4 scenarios 1–6; FR-039, FR-040, FR-041, FR-042, SC-011)

### Implementation for User Story 4

- [x] T057 [US4] Change `shared/cloud.ts`: `ownLabelSets`, `contains`, `eligible`, and the five functions of `contracts/labels.md` §4; `confirmationsFor` takes the set of measured architectures (FR-037, FR-038, FR-039)
- [x] T058 [US4] Replace `ownLabelsOf` in `src/core/cloud-switch.ts` with `ownLabelSetsOf(core)` from hosts and offerings; update `src/db/cloud.ts` destination validation (not contained in any own set) and `src/routes/cloud.ts`; re-derive the state when a host is paired, revoked or relabelled; tests in `src/core/cloud-switch.test.ts` and `src/db/cloud.test.ts` (FR-038)
- [x] T059 [US4] Change `src/core/job-observer.ts` and `src/db/jobs.ts`: classify by containment; set `job_observations.own_host_id` with `own_runner`; tests in `src/core/job-observer.test.ts` and `src/db/jobs.test.ts` (FR-037, FR-040)
- [x] T060 [US4] Change `src/core/cloud-view.ts` and `shared/cloud-view.ts`: availability per host; `eligible[]` and the class `no_host_offers` on unserved jobs; the warning `destination_also_served_by_host`; `ownLabelSets` in the view; tests in `src/core/cloud-view.test.ts` (FR-041, FR-042)
- [x] T061 [US4] Change `src/core/spend.ts`: own-runner minutes and the saving estimate in total and `byHost[]`; tests in `src/core/spend.test.ts` (FR-040)
- [x] T062 [P] [US4] Change `frontend/src/components/AvailabilityCard.tsx`, `UnservedJobs.tsx`, `SavingsCard.tsx`, `SwitchDialog.tsx`, `CloudCard.tsx`: per-host availability; "no host offers this" with the statement that Running Man cannot serve or move the job; eligible hosts; savings per host; the architecture set; the destination warning; tests in their test files (FR-039, FR-041, FR-042)
- [x] T063 [P] [US4] Update `docs/cloud-runners.md` and `docs/proof-workflow/running-man-switch.yml`'s comments: the fallback is each workflow's own choice among own targets; what "own runners" means with several hosts; extend `tests/integration/workflows.test.ts` so the reference workflow's fallback is contained in some own label set of the test fixture (FR-038)

**Checkpoint**: 006's suites pass for one host; the several-hosts suite is green.

---

## Phase 7: User Story 5 — Accept the pool with two paired hosts, with redacted evidence (P1, last in increment A)

**Goal**: a simulated acceptance, a written live procedure, a report whose live rows are pending.

**Independent Test**: the report exists with every live row pending; the export for two hosts passes the scan.

- [x] T064 [US5] Create `tests/integration/pool-acceptance.test.ts`: the six scenarios of User Story 5 in order against stand-ins — two hosts at once; a job for each at the same time; drain one and lose one; capacity never exceeded; revoke one; the redacted export passes `scripts/scan-evidence.ts` (US5; SC-001, SC-002, SC-003, SC-004, SC-005)
- [x] T065 [P] [US5] Keep `specs/008-runner-host-pool/evidence/acceptance-report-a.md` and `evidence/README.md` in step with what was built: every simulated row filled from the suite; every live row still **LIVE VALIDATION PENDING**; add a test in `tests/integration/docs.test.ts` that the report's summary cannot read "accepted" while any required row is pending (FR-046)
- [x] T066 [P] [US5] Update `docs/operator-guide.md` (a chapter "Several hosts": pairing, offerings and labels, per-host rules, the Linux worker), `docs/mac-worker.md`, `docs/capacity.md`, `docs/recovery.md`, `docs/qualification.md` and `README.md` for several hosts; no sentence left that says there is one host (FR-035, FR-045, FR-067)
- [x] T067 [US5] Run `quickstart.md` section A in full and section E's spot checks that apply to increment A; record the results in `evidence/acceptance-report-a.md` section 3 (no live row changes)

---

## Phase 8: Polish, increment A

- [x] T068 [P] Add a test in `tests/integration/security.test.ts` that `src/`, `shared/`, `worker/` and `frontend/src/` contain no platform's name and that the snapshot, logs and exports contain no credential with two hosts paired (FR-001, FR-004)
- [x] T069 [P] Add a test that no file under `src/`, `shared/`, `worker/` or `frontend/src/` contains `TODO`, and that `getPairedHost` and `buildLabels` no longer exist
- [x] T070 [P] Add a test in `tests/integration/hosts.test.ts` "a third offering": register a test-only known offering and a host that reports it beside its Linux one — desired state, maximums, Drain per offering and the snapshot all work with no schema change (FR-016, FR-022, FR-023)
- [x] T071 Update `SECURITY.md`: several hosts, one credential each; what a host can and cannot do to another; registration is pairing only (FR-003)
- [x] T072 Propose, in the pull request description and not in `CLAUDE.md`, the one-word change the hard rule needs for increment A ("Only the Mac worker runs Docker" → "Only workers run containers"), for the owner to approve; update `CLAUDE.md`'s pointer to this plan only (FR-004)
- [x] T073 Run the whole of `quickstart.md` section A; confirm increment A is complete with no file of phases 9–15 present (FR-005)

### Phase 8b: Extra labels — several hosts under one label (owner decision of 2026-12-27; still increment A, 0.6.0, migration 7)

**Goal**: a second host serves the same workflow label as the first. **Independent test**: a stand-in Mac (ARM64) and a stand-in Linux x64 host share an extra label; two jobs that ask for it are served one on each; draining either leaves the other serving it.

- [x] T121 [P] In `shared/labels.ts` add `MAX_EXTRA_LABELS` (8), `MAX_RUNNER_LABELS` (13), `GITHUB_JIT_LABEL_LIMIT` (100), `isGitHubHostedName`, `extraLabelProblem` and `EXTRA_LABEL_RULE`; in `shared/offerings.ts` give `labelsOf` a third argument, the extra labels, appended after the five; table tests in `shared/labels.test.ts` and `shared/offerings.test.ts` (FR-072, FR-074)
- [x] T122 Extend migration 7 in place in `src/db/schema.ts` with `hosts.extra_labels TEXT NOT NULL DEFAULT '[]'` — migration 7 is unreleased (`main` is at schema 6), so no migration 8 is claimed; test in `src/db/schema.test.ts` and `tests/integration/upgrade.test.ts` that a 0.5.x database upgrades with no extra labels (FR-076)
- [x] T123 In `src/db/hosts.ts` add `Host.extraLabels`, `assertExtraLabelsUsable`, `setExtraLabels`; make `assertLabelFree` and `freeDeploymentLabel` refuse or skip a label that is another host's extra label; tests in `src/db/hosts.test.ts` for every refusal, the pairing still open, a revoked host, and sharing between hosts (FR-071, FR-072)
- [x] T124 In `src/routes/api.ts` accept `extraLabels` on `PUT /api/hosts/:hostId`: the whole list, validated before the drained check, changed only while the host is drained, together with the deployment label where both change, recorded as the host event `extra_labels_changed` without the labels; `400 extra_labels_invalid`, `409 extra_label_taken` in `src/routes/errors.ts` (FR-072, FR-073)
- [x] T125 Pass the host's extra labels to `labelsOf` in `src/core/start.ts` (registration), `src/core/cloud-switch.ts` (own label sets) and `src/core/snapshot.ts` (offering labels), so that the observer, availability, the switch and its warnings follow by containment with no further change (FR-074)
- [x] T126 Add `extraLabels` and `sharedLabels[]` (`label`, `others[]`, `architectures[]`, `mixedArchitectures`) to `HostView` in `shared/snapshot.ts` and `src/core/snapshot.ts`, the architectures being those the offerings measured (FR-075, FR-002)
- [x] T127 In `src/core/evidence.ts` withhold extra labels on the host and on its runners (`<extra-label>`) unless labels are asked for, telling an operator's labels from Running Man's by the labels themselves (FR-076, FR-043)
- [x] T128 [P] In `frontend/src/components/HostCard.tsx` show the extra labels, edit them in "Rename or relabel" as one list, and show a `.message-warning` for each label of mixed architectures; in `OfferingRow.tsx` add "Any host with <label>" lines; tests in `HostCard.test.tsx` (FR-075)
- [x] T129 Add `tests/integration/extra-labels.test.ts`: the route's refusals and the drained-only rule; registration labels as sent to GitHub and to a worker older than 0.6.0; a Mac and a Linux x64 host sharing a label — two jobs at once, one on each, then each drained in turn; containment in the observer, the switch and availability; the warning by measured architecture; the exports (FR-071 to FR-076, SC-024)
- [x] T130 [P] Add a table row to `shared/cloud.test.ts` for a shared extra label: eligible for both hosts, narrowed by an architecture, `own` for the switch (FR-074)
- [x] T131 Update `README.md`, `docs/operator-guide.md`, `docs/mac-worker.md` and `docs/linux-worker.md`: two hosts under one label; mixed architectures and `RUNNER_ARCH`; replacing an existing runner by reusing its label, as a deployment label or as an extra label (FR-075, FR-067)
- [x] T132 Update this feature's documents: spec (FR-071 to FR-076, the owner's decision), `data-model.md`, `contracts/labels.md`, `contracts/operator-api.md`, `quickstart.md`, and the evidence files with live checks A-20 to A-23, each **LIVE VALIDATION PENDING** (FR-046)

### Phase 8c: The availability heartbeat over several hosts (merged from the single-host line on 2026-12-27; still increment A, 0.6.0, no migration)

**Goal**: the heartbeat written for one Mac is dispatched while any one host can take it. **Independent test**: two stand-in hosts, one drained — it still dispatches; a label set and only the host without it idle — it does not; both out of contact — it does not.

- [x] T133 Merge the heartbeat (setting, tick, routes, snapshot, GitHub port, dashboard line, Settings form, guide) into the pool, keeping version 0.6.0 and both sides' tests; documents say it arrives in 0.6.0 (FR-082)
- [x] T134 In `src/core/heartbeat.ts` replace the single pool's condition by `hostsStanding`: one host that can take work is enough, over `hostAvailability` of every counted host; tests in `tests/integration/heartbeat-pool.test.ts` (FR-077)
- [x] T135 Add `label` to `HeartbeatSetting` (`shared/heartbeat.ts`, `src/db/heartbeat.ts`, `PUT /api/heartbeat`): validated by `isValidHeartbeatLabel`, `422 invalid_heartbeat` with `field: "label"`, kept when left out, cleared by empty; counted hosts are those with an offering whose labels contain it; withheld from the redacted export unless names are asked for; tests in `src/routes/heartbeat.test.ts`, `shared/heartbeat.test.ts`, `tests/integration/heartbeat-pool.test.ts` (FR-078)
- [x] T136 One reason across hosts: `everyHost` on `HeartbeatView`, `label_unmatched`, and the phrases of `heartbeatReasonText`; logged once when it changes; tests in `shared/heartbeat.test.ts` and `tests/integration/heartbeat-pool.test.ts` (FR-079)
- [x] T137 `setHeartbeat` keeps when this server last dispatched, so that a save cannot dispatch inside the interval; tests in `tests/integration/heartbeat-pool.test.ts` "saving the setting never brings a dispatch forward" (FR-080)
- [x] T138 `APP_PERMISSIONS` in `src/routes/github-app.ts` asks for `actions: read` again; the optional-permission notice in `frontend/src/components/InstallationsSection.tsx` appears only while the heartbeat is on; tests in `src/routes/github-app.test.ts` and `InstallationsSection.test.tsx` (FR-081)
- [x] T139 [P] `HeartbeatLine.tsx`, `HeartbeatSettings.tsx`, `heartbeatText.ts`: "host" wording, the label field with which hosts carry what was typed, why to set it; tests beside each (FR-078, FR-079)
- [x] T140 `tests/integration/upgrade.test.ts`: a 0.5.0 and a 0.5.1 database have the heartbeat off; a setting stored without a label is read after migration 7; the upgraded Mac's heartbeat is dispatched (FR-082)
- [x] T141 Update `docs/availability-heartbeat.md` (hosts, the label, the permission), `README.md`, `docs/operator-guide.md`, `docs/deploy/standalone.md`, `SECURITY.md`, and this feature's documents with live checks A-24 to A-26, each **LIVE VALIDATION PENDING** (FR-046)

**Checkpoint — increment A is releasable as 0.6.0.** Live acceptance: `quickstart.md` section B.

---

# Increment B — the built-in local host

> **Retired by the owner on 2026-12-31 (#147): not built, and not to be built.** Jobs never run on the machine that holds the GitHub credentials; workers are always separate paired hosts. The phases below are kept as the record of the design. No task of them is open work.

## Phase 9: Gate and foundational (blocks every story of increment B)

- [ ] T074 **Gate.** Confirm that section 0 of `specs/008-runner-host-pool/evidence/acceptance-report-b.md` records the owner's answer to each of the three open decisions (the hard rule's wording; Linux x64; jobs beside the credentials). If any is unrecorded or declined, **stop**: do not start phases 9–15 (no file changes; spec "Open decisions for the owner") — **Reconciled 2026-12-31:** the gate is answered. Decision 3 (jobs on the machine that holds the GitHub credentials): **no** — the owner retired the built-in local host; workers are always separate paired hosts. So this gate stops, as it says: phases 9 to 15 are not built (#147)
- [ ] T075 Confirm increment A is on `main` and green; set the version to `0.7.0` in `package.json`; confirm `SCHEMA_VERSION` is 7, else renumber (research R9) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T076 Add migration 8 to `src/db/schema.ts` exactly as `data-model.md` "Migration 8": `hosts.dashboard_max`, `hosts.resources`, `hosts.resources_at`, `hosts.engine_access`, `hosts.engine_access_at`, `hosts.boundary`, `hosts.boundary_at`, `hosts.runner_cpus_milli`, `hosts.runner_memory_mb`, `hosts.runner_pids`, `hosts.cleanup_requested_at`, `hosts.cleanup_confirmed_at`; table `local_host` (`local_host.state`) with its row; tests in `src/db/schema.test.ts`: every `CHECK`; a 0.6.0 database upgrades with nothing paired, started or written to GitHub (FR-070) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T077 [P] Create `shared/resources.ts`: `carried(resources, limits)` per `data-model.md` "What the measured resources carry"; table tests in `shared/resources.test.ts`: processors bind; memory less the reserve binds; the engine's ceiling is used when smaller; no report carries 0; never above 8 (FR-053, SC-019) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T078 [P] Create `shared/boundary.ts`: `judgeBoundary(findings, engineAccess)` → clean, hold with the findings, or warning, per `contracts/local-host.md` §5; table tests in `shared/boundary.test.ts`: each gating finding `reached` → hold; each `not_measured` → hold; runner-to-runner `reached` → warning only; `internet` never holds (FR-058, FR-059, SC-017) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T079 Extend `shared/protocol.ts` per `contracts/worker-api.md` increment B: `StartRunner.limits`, the offer request and its four answers, `measure_boundary`, `clean_up`, the boundary and cleaned bodies; tests beside the parsers — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T080 [P] Create `src/db/local-host.ts`: read and patch `local_host`; store an offer through the redaction guard; count failed attempts and lock; tests in `src/db/local-host.test.ts`: nothing resembling a secret is ever stored (FR-048) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T081 Extend `src/config.ts` with `LOCAL_HOST_ENROLL_SECRET` (optional; refused at start when set and shorter than 32 characters); tests in `src/config.test.ts`; document it in `docs/deploy/standalone.md`'s environment table (FR-048) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T082 Extend `src/db/hosts.ts` for the built-in host: `dashboard_max`, resources, engine access, boundary, limits, clean-up times; `hostMax` uses `dashboard_max` and `carried` for `kind = 'built_in'`; tests in `src/db/hosts.test.ts` — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

**Checkpoint**: green; nothing new is reachable from the dashboard or the worker API.

---

## Phase 10: User Story 6 — Switch on the dashboard's own host, and remove it again leaving nothing behind (P1)

**Goal**: offered → enabled without a command → disabled with nothing left.

**Independent Test**: with stand-ins, enable and see the host paired; disable and find no registration, container, network, image or credential; enrolment without the operator is refused.

### Tests for User Story 6

- [ ] T083 [P] [US6] Integration test in `tests/integration/local-host.test.ts` "enrolment": the route is absent without the server's secret; a wrong secret is `401`, counted, locked after 5, each a security event; a right secret without enabling answers `offered` with no credential; after enabling, exactly one `paired` answer carries a credential and a second offer answers `already_paired`; `enabling` expires after 10 minutes; the credential appears in no log line; the new host wants nothing and requires reconciliation (US6 scenarios 2, 4, 5; FR-048, FR-051, SC-023) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T084 [P] [US6] Integration test "states": `not_offered` with no offer for 2 minutes; `offered`; `enabling`; `enabled`; `cannot_enable` for each reason code of `contracts/local-host.md` §4; while not enabled the worker receives no command (US6 scenarios 1, 2; FR-049, FR-054, FR-055, FR-060) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T085 [P] [US6] Integration test "disable": idle runners retired; a busy runner refused without `confirmBusy`, then ended as `operator_stop`; every registration deleted at the fake GitHub; `clean_up` sent; on `cleaned` the host is revoked and the state is `offered`; runner and job records remain; with the worker silent for 2 minutes the registrations are still deleted, the credential revoked and the clean-up shown as outstanding until a clean offer or the operator's confirmation (US6 scenarios 6, 7; FR-062, FR-063, SC-020) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

### Implementation for User Story 6

- [ ] T086 [US6] Create `src/core/local-host.ts`: the derived state and reasons of `data-model.md` "Local host"; `enable` (requires the confirmation text), `cancel`, `enrol(offer)` (constant-time comparison; the host created and `state` reset in one transaction; default name and label made unique), `disable`, `confirmRemoved`; tests in `src/core/local-host.test.ts` (FR-048, FR-049, FR-051) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T087 [US6] Add `POST /worker/v1/local/offer`, `POST /worker/v1/cleaned` and the `clean_up` command to `src/routes/worker.ts` and `src/core/dispatch.ts`; the offer route is mounted only with the secret configured and is rate-limited; tests in `src/routes/worker.test.ts` (FR-048, FR-062) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T088 [US6] Add the routes of `contracts/operator-api.md` increment B for enable, cancel, disable and confirm-removed to `src/routes/api.ts`; `DELETE` and `revoke` answer `use_disable` for the built-in host; add `localHost` to the snapshot (`shared/snapshot.ts`, `src/core/snapshot.ts`); tests in `src/routes/api.test.ts` and `src/core/snapshot.test.ts` (FR-049, FR-062, FR-063) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T089 [US6] Create `worker/builtin.ts` and the `--built-in` mode in `worker/main.ts` per `contracts/worker-cli.md` "Built-in mode": self-inspection; engine inspection; the offer loop; storing the credential in `RUNNING_MAN_STATE_DIR`; `pair` and `limit` refused; `clean_up` (containers, networks, probe leftovers, pulled images from `pulled-images.json`, the credential) then offering again; tests in `worker/builtin.test.ts` with a recording `CommandRunner` (FR-047, FR-048, FR-054, FR-055, FR-062) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T090 [P] [US6] Create `frontend/src/components/LocalHostCard.tsx` and `EnableLocalHostDialog.tsx`: every state with its reasons and what to change in the deployment; the notice of FR-050 in the dialog with a deliberate confirmation, and on the card while enabled; Disable with the named-job confirmation and what remains in the deployment; the outstanding clean-up; tests in their test files (FR-049, FR-050, FR-062, FR-063, SC-014) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T091 [US6] Mark the built-in host in `frontend/src/components/HostCard.tsx` and in records and evidence (`src/core/evidence.ts`): kind shown, never inferred from the name; enabling and disabling events with the operator's identity replaced; tests (FR-051) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

**Checkpoint**: a stand-in built-in worker is offered, enabled, serves under increment A's rules, and is disabled with nothing left.

---

## Phase 11: User Story 7 — A job on the local host cannot reach the server's secrets, its data or its engine — measured (P1)

**Goal**: the probes, their findings, the hold.

**Independent Test**: a stand-in engine whose probe answers can be set; each "reached" and each incomplete measurement holds; "not reached" serves; runner-to-runner only warns; no launch command carries a mount, a privilege or a secret.

### Tests for User Story 7

- [ ] T092 [P] [US7] Tests in `worker/boundary.test.ts` with a recording `CommandRunner`: the probe container is started by the same function as a runner; each finding of `contracts/local-host.md` §5 is judged as there (a refused connection is `reached`; silence is `not_reached`; a failed probe is `not_measured`); leftovers carry the probe mark and are swept (FR-058) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T093 [P] [US7] Test in `worker/docker.test.ts`: enumerate every argument list the module can produce in built-in mode — none contains `-v`, `--mount`, `--privileged`, `--cap-add`, `--device`, `--pid`, `--network host`, `--security-opt`, or `-e NAME=value`; a runner's environment carries only the one-job configuration, passed in the child's environment (US7 scenario 6; FR-004, FR-056) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T094 [P] [US7] Integration test in `tests/integration/local-host.test.ts` "boundary gate": clean findings → runners start; for each of `engine_socket`, `engine_network`, `server`, `private_networks`, `mounts`, `environment` set to `reached`, and for a measurement that never arrives — the built-in host's offering is held `boundary`, zero `start` commands are issued afterwards, a paired host keeps serving, and a later clean measurement clears the hold; runner-to-runner `reached` warns and still starts (US7 scenarios 2–4; FR-057, FR-058, FR-059, SC-017) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

### Implementation for User Story 7

- [ ] T095 [US7] Create `worker/boundary.ts` and the probe commands in `worker/docker.ts`: the eight findings and the existing runner-to-runner probe; run at the times of `contracts/local-host.md` §5 and on `measure_boundary`; write `boundary.json`; post to `/worker/v1/boundary` (FR-058, FR-059) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T096 [US7] Create `src/core/boundary.ts` and `POST /worker/v1/boundary` in `src/routes/worker.ts`: store findings and engine access on the host; apply `judgeBoundary`; set and clear the `boundary` hold; add it to the launch gate in `src/core/reconcile.ts` for `kind = 'built_in'` (a host with no findings yet is held); queue a daily measurement; `POST /api/hosts/:hostId/measure`; tests in `src/core/boundary.test.ts` (FR-058) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T097 [US7] Enforce FR-054, FR-055 and FR-060 in `src/core/local-host.ts` at enabling and continuously: an engine that is not the worker's own, a worker that holds a server secret or the server's data, and an identity header trusted without a shared secret each prevent enabling and hold an enabled host; tests in `src/core/local-host.test.ts` (FR-054, FR-055, FR-060) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T098 [P] [US7] Create `frontend/src/components/BoundaryFindings.tsx`: each finding with its result and time, what a hold means and what to do about each, the runner-to-runner warning, and the Measure action; tests in `frontend/src/components/BoundaryFindings.test.tsx` (FR-058, FR-059) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

---

## Phase 12: User Story 8 — A maximum set in the dashboard, limits on every runner, a capacity the machine can carry (P2)

**Goal**: limits always applied; a maximum the measurements carry.

**Independent Test**: a stand-in reporting processors and memory; every refusal; the limits passed at launch.

### Tests for User Story 8

- [ ] T099 [P] [US8] Integration test in `tests/integration/local-host.test.ts` "limits and resources": every `start` for the built-in host carries `limits` and none for a paired host does; a maximum above `carried` is refused with the figures; a later smaller resource report lowers the maximum and the targets with a recorded event; `PUT …/maximum` on a paired host answers `maximum_set_on_host`; limits change only while drained (US8 scenarios 2–5; FR-052, FR-053, SC-018, SC-019) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

### Implementation for User Story 8

- [ ] T100 [US8] Add `--cpus`, `--memory`, `--memory-swap` and `--pids-limit` to `runRunner` in `worker/docker.ts` when the launch carries limits; in built-in mode a launch without limits is refused (`limits_unsupported`); record the limits in the runner's `launch_claimed` event (`src/core/claim.ts`); tests in `worker/docker.test.ts` and `worker/loop.test.ts` (FR-052) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T101 [US8] Measure and report resources from the built-in worker (`worker/builtin.ts`, `worker/platform/linux.ts`): processors and memory as the engine reports them, memory available, and the engine's own ceilings from the file its start command writes; store them (`src/routes/worker.ts`, `src/db/hosts.ts`); tests in `worker/builtin.test.ts` (FR-053) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T102 [US8] Add `PUT /api/hosts/:hostId/maximum` and `PUT /api/hosts/:hostId/limits` to `src/routes/api.ts` and the rule to `src/core/capacity.ts`: `not_carried` with the figures; lower the maximum when a report or a limit change no longer carries it; send `limits` with every `start` for the built-in host (`src/core/dispatch.ts`); tests in `src/core/capacity.test.ts` and `src/routes/api.test.ts` (FR-052, FR-053) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T103 [P] [US8] Create `frontend/src/components/ResourceLimits.tsx`: measured processors and memory with their time, the engine's ceiling, the reserve, the per-runner limits, what the figures carry, the maximum control with its refusal; on a paired host the sentence that its maximum is set on that machine; tests in `frontend/src/components/ResourceLimits.test.tsx` (FR-052, FR-053) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

---

## Phase 13: User Story 9 — The deployment says what it offers; restart behaves as the recovery rules say (P2)

**Goal**: the Compose profile, the Hola recipe, the restart cases.

**Independent Test**: automated checks over the Compose files; stand-ins for the two restart cases; a reviewer follows the documents on paper.

### Tests for User Story 9

- [ ] T104 [P] [US9] Create `tests/integration/compose.test.ts`: parse `compose.yaml` and `deploy/compose.yaml` with and without the `local-host` profile and assert the six invariants of `contracts/local-host.md` §1 — the server's service (`app` in `deploy/compose.yaml`, `running-man` in `compose.yaml`) identical in both and without any engine socket, socket directory, `DOCKER_HOST` or privilege; the worker service without the data volume and without any server secret; exactly one privileged service; the socket directory mounted by two services only; nothing always-on depending on the profile; the worker's start order and stop grace period (FR-004, FR-047, FR-065) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T105 [P] [US9] Integration test in `tests/integration/local-host.test.ts` "restarts": (i) the server restarts with a busy runner on the built-in host and on a paired host — both are recognised and kept after reconciliation; (ii) the built-in worker reports an engine restart with a busy runner — the job is marked interrupted with `engine_restart`, never resubmitted, its registration deleted; zero requests re-run or re-queue a job; the paired host's runner is untouched in both (US9 scenarios 3–5; FR-061, SC-007, SC-021) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

### Implementation for User Story 9

- [ ] T106 [US9] Add the `local-host` profile to `compose.yaml` and `deploy/compose.yaml`: services `local-worker` (the application's image, `bun worker/main.ts run --built-in`, its state directory, the socket directory, `LOCAL_HOST_ENROLL_SECRET`, `RUNNING_MAN_SERVER_URL`, `DOCKER_HOST`, a 60-second stop grace period, started after the engine is healthy) and `local-engine` (a nested engine pinned by digest, privileged, socket only, its own storage, the start command of `contracts/local-host.md` §6); make the `Dockerfile` copy `worker/` into the final image (FR-047, FR-065) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T107 [US9] Handle the built-in host's restart cases in `src/core/reconcile.ts` and `src/core/interrupted.ts` where they differ from a paired host's (they should not: assert it) and word the causes host-neutrally in `shared/display.ts`; tests in `src/core/reconcile.test.ts` (FR-061) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T108 [P] [US9] Write `docs/local-host.md`: what the local host is; what the deployment must include and the one-time choice at install; the risks in plain words (privileged nested engine; an escape reaches the machine; measured, not absolute); maximum and limits; each boundary finding and what to do; which restarts take the engine down; disabling and removing; jobs cannot reach the home network; the hardened variants (rootless engine, another runtime, a paired worker in a virtual machine) as options not tested (FR-061, FR-067) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T109 [P] [US9] Update `docs/deploy/standalone.md` (the profile, the new variable, turning it off again) and `docs/deploy/hola.md`: what the platform permits and refuses with source, date and "read, not tried" for each fact (research R1), the bundle shape (a second and third service, a declared privileged grant, an optional profile), the line "unconfirmed on a real host", and the checks H-01 to H-08; add a documentation check in `tests/integration/docs.test.ts` that the recipe carries that line while any H row is pending (FR-001, FR-066) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T110 [US9] Update `SECURITY.md`: the local host's boundary — what is separated, how it is measured, that the nested engine is privileged and what that means, the enrolment secret, what to do on a finding (FR-068) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

---

## Phase 14: User Story 10 — Accept the local host on one deployment, with redacted evidence (P1, last in increment B)

- [ ] T111 [US10] Create `tests/integration/local-acceptance.test.ts`: the eight scenarios of User Story 10 in order against stand-ins — the Mac and the local host both in the pool; a job for each, reporting the measured architecture; both at once; drain one; the server restart; disable; the boundary attempts fail; the export passes the scan (US10; SC-015, SC-016, SC-020, SC-021, SC-022) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T112 [P] [US10] Add `docs/proof-workflow/running-man-local-boundary.yml` (prints architecture, ceilings, mounts, environment names; tries the connections of B-10 to B-13) and extend `tests/integration/workflows.test.ts`: it parses and names the local host's label only (FR-064, SC-016) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T113 [P] [US10] Extend the redacted export for the built-in host in `src/core/evidence.ts` per `data-model.md` "Redacted evidence": resource reports, limits, engine access, findings with times, enabling and disabling events; tests: no enrolment secret, no credential; the scan passes (FR-069, SC-022) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T114 [P] [US10] Keep `specs/008-runner-host-pool/evidence/acceptance-report-b.md` and `evidence/README.md` in step with what was built: simulated rows filled; every live row and every H row still **LIVE VALIDATION PENDING**; the summary cannot read "accepted" while a required row is pending (FR-069) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T115 [US10] Run `quickstart.md` section A in full and section E's spot checks; record the results in `evidence/acceptance-report-b.md` section 4 (no live row changes) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)

---

## Phase 15: Polish, increment B

- [ ] T116 [P] Update `docs/operator-guide.md` (a chapter "The local host") and `README.md` (FR-067) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T117 [P] Extend `tests/integration/security.test.ts`: with the local host enabled, the snapshot, every log line and every export contain no host credential, no enrolment secret and no one-job configuration; `src/` contains no engine command, socket path or `DOCKER_HOST` read by the server (FR-004, FR-047) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [ ] T118 [P] Extend `tests/integration/upgrade.test.ts`: 0.6.0 → migration 8 with two paired hosts — both unchanged; nothing enrolled, started or written to GitHub; with the secret configured and no enabling, a stand-in worker's offers pair nothing (FR-070) — **Reconciled 2026-12-31:** not built and not to be built: increment B was retired by the owner on 2026-12-31 (#147)
- [x] T119 With the owner's recorded approval from T074, change the hard rule's text in `CLAUDE.md` to the approved wording and update its pointer to this plan; without it, leave `CLAUDE.md` alone and say so in the pull request (FR-047) — **Reconciled 2026-12-31:** done outside increment B: the owner approved the wording "The server never talks to a container engine or a hypervisor. Only workers run containers or virtual machines." and `CLAUDE.md` carries it (#153)
- [ ] T120 Run the whole of `quickstart.md` section A and confirm no source file gained a `TODO` — **Reconciled 2026-12-31:** not applicable: increment B was retired (#147)

**Checkpoint — increment B is releasable as 0.7.0.** Live acceptance: `quickstart.md` sections C and D.

---

## Dependencies & Execution Order

### Phase dependencies

- **Phase 1 → Phase 2** → stories of increment A. Phase 2 blocks all of them: T009 (migration) before T010–T012; T010 before T015; T013 before T015; T014 before T015's tests; T015 before T016–T018.
- **US1 (Phase 3)** needs Phase 2 only.
- **US2 (Phase 4)** needs US1's pairing of a second host (T022, T023) for its tests.
- **US3 (Phase 5)** needs Phase 2 and US1; T048 before T049; T045 before T047.
- **US4 (Phase 6)** needs US3's offerings and labels (T045, T046).
- **US5 (Phase 7)** needs US1–US4. **Phase 8** closes increment A.
- **Phase 9** needs increment A released or on `main`, and T074's gate. T076 before T080, T082.
- **US6 (Phase 10)** needs Phase 9. **US7 (Phase 11)** needs US6 (a built-in host exists). **US8 (Phase 12)** needs US6. **US9 (Phase 13)** needs US6; T106 before T104 can pass. **US10 (Phase 14)** needs US6–US9. **Phase 15** closes increment B.

### Story independence

- Increment A's MVP is Phases 1–3: several hosts can be paired and seen. US2 is what makes it safe to enable capacity on more than one, so the first *release* is Phases 1–8.
- US7 and US8 are independent of each other; both are required before the local host may be offered to an operator, because FR-058 and FR-052 are conditions of starting a runner there.

### Parallel opportunities

- Phase 2: T005, T006, T007, T008 together; T011 beside T010.
- Phase 3: T019, T020, T021 together; T025, T026 together.
- Phase 4: T029–T033 together; T038, T039 together.
- Phase 5: T041–T044 together; T051, T052, T053 together.
- Phase 9: T077, T078, T080 together.
- Phases 10–13: the test tasks of each phase together; the frontend task of each phase beside its server tasks.

### Parallel example: User Story 2

```text
T029 independence · T030 capacity per host · T031 restart · T032 interrupted · T033 one listing per tick
```

## Implementation strategy

1. **Increment A first, alone.** Phases 1–2, then US1 (demonstrable: two cards), then US2, US3, US4, US5, polish. Release 0.6.0. Run the live acceptance with two machines.
2. **Pause for the owner.** The three open decisions; the result of increment A's live run; whether 005 or 007 goes next (research R9).
3. **Increment B only after the gate (T074).** Phase 9, then US6, then US7 and US8 (both before anyone enables it for real), US9, US10, polish. Release 0.7.0. Run section C, then the Hola gate (section D) before the recipe is called confirmed.

## Deferred work (to be filed as GitHub issues, never as TODOs)

1. **Revise feature 005's design onto hosts and offerings** — it adds one known offering (macOS ARM64 in a virtual machine); drop its capacity re-keying, `hosts.macos_max` and `settings.macos_deployment_label`; renumber its migration and release. — #58
2. **Groups of hosts as a thing of their own** — a named group with members, a capacity or a drain of its own. (Naming a set of hosts in a workflow is done: extra labels, FR-071 to FR-076, owner decision of 2026-12-27.) — #60
3. **A runner image per host or per offering** — today one image must have a build for every architecture in use. — #146
4. **Processor and memory limits for runners on paired hosts** — today only the local host limits its runners. — built for CPU, memory and processes on every host (`running-man-worker resources`, from 0.5.1); disk: #23
5. **Let jobs on the local host reach chosen private addresses** — an allow-list beside the block. — #67; moot since increment B was retired (#147)
6. **Supported hardened engines for the local host** — a rootless nested engine and Sysbox as tested forms. — #66 for paired Linux hosts; moot for the local host (#147)
7. **A virtual machine as the local host's boundary.** — #67; moot since increment B was retired (#147)
8. **A comparison rate per architecture for the savings estimate.** — #61
9. **Update the Hola catalog entry in `try-hola/apps`** — it still ships release 0.1.6, where the server holds the nested engine's socket (extends issue #15). — #15
10. **Move the Linux worker to the Rust engine when feature 007 lands** — add its Linux credential store and service integration. — #62; the Rust worker is parked (#152)
11. **A managed service for the Linux worker** — `service install` writing a `systemd` unit. — built in 0.8.0 (spec 009: `worker/service-systemd.ts`)
12. **Show GitHub's choice among hosts that share labels** — measure and document the order once A-08 has been observed. — #63
13. **Windows hosts.** — #64
14. **Raise the tested ceiling of 16 hosts** with a load test. — #65

## Notes

- `[P]` tasks touch different files and depend on no unfinished task.
- Every task that changes behaviour names its tests; write them first and see them fail.
- Stop at each checkpoint and run the whole suite.
- Live rows in `evidence/` change only when someone has carried out the check on real machines.

## Analysis notes (`/speckit-analyze`, 2026-12-26)

Cross-check of spec.md, plan.md, research.md, data-model.md, the five contracts, quickstart.md, the evidence files and this file. Read-only for the spec's meaning; the findings below were fixed in the documents.

| # | Finding | Severity | Resolution |
| --- | --- | --- | --- |
| 1 | The gate task and the `CLAUDE.md` task were referred to by numbers from an earlier draft (in this file's header and in plan.md's source tree) | Medium | Corrected to T074 (gate) and T119 (hard rule), with T072 for the pointer |
| 2 | "Do not edit `CLAUDE.md` except in one task" contradicted T072, which updates its pointer to the plan | Medium | The convention now names both tasks and what each may change |
| 3 | FR-067 (operator guide) was cited only by increment B's tasks although half of what it requires is increment A's | Low | T066 cites it |
| 4 | SC-007 (zero jobs resubmitted) was asserted only in increment A's tests | Low | T105 asserts and cites it for the built-in host |
| 5 | The Compose invariants spoke of the `app` service; the development `compose.yaml` names the server's service `running-man` | Low | T104 names both |
| 6 | Deferred issue 12 was titled differently here and in research R12 | Low | Same title in both |
| 7 | The constitution is the unfilled template | Info | Not a finding against this feature; the hard rules of `CLAUDE.md` are checked in plan.md instead |

Coverage after the fixes: 70 of 70 functional requirements and 23 of 23 success criteria are cited by at least one task; every user story has a phase; every acceptance-check id mentioned in research.md, plan.md and quickstart.md (A-01 to A-19, B-01 to B-21, H-01 to H-08) is a row of an acceptance report; no `[NEEDS CLARIFICATION]` marker remains; 120 tasks, all unchecked (73 in increment A, 47 in increment B). Not checkable from documents: whether the 52 places of the inventory are complete — T015 relies on the compiler for that once `getPairedHost` is deleted.

Still open, and not resolvable by analysis: the owner's three decisions (spec, "Open decisions for the owner"). Increment B's first task stops without them.

## Phase: Several offerings on one host (issue #59), as built

Contract: [contracts/several-offerings.md](./contracts/several-offerings.md).

- [x] T201 Per-offering checks in `hosts.last_check` (`also`), `launchGate`, `offeringToCheck`, `recordCheck` (`src/core/reconcile.ts`, `src/core/preflight.ts`, `src/core/dispatch.ts`); no migration
- [x] T202 The engine verdict holds container offerings only (`usesEngine`; `src/core/capacity.ts`, `src/core/reconcile.ts`, `src/core/snapshot.ts`)
- [x] T203 `confusable`, `hostOnlyLabels` and the refusal of a confusable offering (`shared/offerings.ts`)
- [x] T204 The launch-method seam: `worker/method.ts`, `worker/methods/`, the loop made method-agnostic, `ready` before the claim, `sweep`, `KnownOffering.launchTtlMs`
- [x] T205 Tests: `tests/integration/two-offerings.test.ts` (stand-in host, a registered test offering), `worker/two-offerings.test.ts` (the real loop with `FakeMethod`), `frontend/src/components/OfferingRow.test.tsx`
- [x] T206 Dashboard: each kind's share and state in the host row; the shared maximum and the per-kind `runs-on` line in the card; nothing changed for a host with one kind
- [x] T207 Docs: `docs/hosts.md` "A host with more than one kind of runner", `docs/capacity.md`
- [x] T208 Listing, reconciliation and what a host offers settled per launch method: `unable` on the poll, the reconcile request and its result; `listCovers`; the `method_unable` hold; tests with the stand-in method for an engine stopped beside a busy and an idle runner of the other kind, its return, and a machine with no engine
- [x] T209 Activity: a two-kind host's slots are the sum over its kinds within its maximum (`tests/integration/activity.test.ts`); the runner list names the kind where a host has several
- [x] T210 Review fixes: launch secrets cleared at one place (`worker/secrets.ts`) and a throwing method answered for; a restart never ends a runner on "cannot tell"; no slot given while a draining kind's runner holds it; cleanup asks the runner's own method; a flapping method not chased; what a silent method held kept across a restart
