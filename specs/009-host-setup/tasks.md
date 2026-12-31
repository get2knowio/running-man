# Tasks: Add and Update a Runner Host with One Command

**Input**: Design documents in `specs/009-host-setup/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. "The code is never an argument", "nothing downloaded runs before its checksum passes", "a refusal leaves the machine as it was", "a second run changes nothing", "nothing starts an update but an operator", "an update never ends a job" and "the server sends a host nothing but a version" are only meaningful if test-backed.

**Prerequisite**: release 0.6.2 on `main`, migration 8; feature 010 in flight with 0.7.0 and migration 9. Features 005, 007 and increment B of 008 are **not** prerequisites. If any has landed first, raise this feature's release and migration numbers before starting (T001, T058, T082; research R12).

**Three increments.** Phases 1–8 are **increment A** (one command to add, repair and remove a host; release 0.8.0, no migration). Phases 9–12 are **increment B** (update from the dashboard; pencilled 0.9.0, migration 10). Phases 13–16 are **increment C** (per-host defaults and the fleet view; pencilled 0.10.0, migration 11). Each is complete and releasable on its own; nothing in an earlier phase depends on a later one.

**Phase order**: dependency order, not strict priority. In A: the contract as code and the platform layer (foundational) → US1 (a fresh Linux machine; the MVP) → US2 (a Mac) → US3 (refusals, repair, adoption) → US4 (removal) → US5 (update on the host and the way back) → acceptance. In B: foundational → US6 (one host) → US7 (all hosts; hosts that cannot) → acceptance. In C: foundational → US8 (defaults, image) → US9 (fleet view) → acceptance.

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `Clock`, the worker's `CommandRunner`, `ReleaseSource`, `ServiceManager`); do not use `mock.module`. Nothing here needs a real GitHub, release, engine or service manager; what does is in [quickstart.md](./quickstart.md) sections B–D and stays **LIVE VALIDATION PENDING** in [evidence/](./evidence/). Do not edit `specs/001-*` to `specs/008-*`, and do not touch the branch of feature 007. Do not edit `CLAUDE.md` except its pointer to the current plan (T055). No source file may gain a `TODO`; deferred work is in "Deferred work" below and becomes GitHub issues (T056).

---

# Increment A — one command to add, repair and remove a host

## Phase 1: Setup

- [x] T001 Confirm the base before anything else: `package.json` is `0.6.2`, `SCHEMA_VERSION` in `src/db/schema.ts` is 8, and there is no `protocol/host-lifecycle/` directory; if `main` has moved, renumber this feature's releases and migrations in `specs/009-host-setup/` first and stop until that is committed (research R12). *Done twice: `main` had moved from 0.6.0 to 0.6.2 and 010 claimed 0.7.0, so this feature was renumbered (R15) before anything was built.*
- [x] T002 Raise `version` to `0.8.0` in `package.json` (the two x64 builds of 0.6.1 stay as they are); extend `shared/version.ts` with `compareVersions` and `MIN_SELF_UPDATING_WORKER` and their tests in `shared/version.test.ts` (FR-017; data-model "Version relation")
- [x] T003 [P] Add the guard against inline deferrals to `tests/integration/docs.test.ts`: no file under `worker/lifecycle/`, `scripts/` or `shared/lifecycle.ts` contains `TODO` or `FIXME`, and the existing check that the product names no hosting platform covers the new files (hard rules; FR-001)

---

## Phase 2: Foundational (blocks every story of increment A)

**Purpose**: the contract as code, its machine-readable form, and the platform layer every procedure stands on.

- [x] T004 Create `shared/lifecycle.ts`: the procedures `setup`, `update`, `remove`; their ordered steps with identifier, title, who carries it out and the reasons it may refuse with; the six results; every reason code of `contracts/host-lifecycle.md` §5 with its sentence as a function of what was measured; tests in `shared/lifecycle.test.ts` that the tables equal the contract's (FR-007, FR-008)
- [x] T005 [P] Create `shared/proposal.ts`: `propose()` and `fitsMeasurement()` with their constants per research R8; table test in `shared/proposal.test.ts` over the machine sizes of R8 and over a generated range, asserting the two sums never exceed the measurement (FR-058, SC-018)
- [x] T006 [P] Create `shared/release.ts`: the asset name for a measured operating system, architecture and — on Linux x64 — processor flags (two builds; contract §9), the checksum file's parser, the release address for a version from a base, the version pattern, and the refusal for any other machine; tests in `shared/release.test.ts` (FR-020, FR-022)
- [x] T007 Create `worker/lifecycle/report.ts`: the step reporter — one plain line and, with `--json`, one record per step, both scrubbed; a step cannot end without a result of the contract; exit code from the results; tests in `worker/lifecycle/report.test.ts` (FR-008, FR-010, FR-028)
- [x] T008 Create `scripts/lifecycle-vectors.ts` and the first files of `protocol/host-lifecycle/` (`steps.json`, `reasons.json`, `constants.json`, `vectors/proposal.json`) generated from `shared/lifecycle.ts` and `shared/proposal.ts`, with `--check` failing when they are stale and a test that no file in it names a construct of one programming language; add the check to `.github/workflows/test.yml` (FR-009, FR-011, SC-011; contract §7, §8)
- [ ] T009 Extend `worker/platform/index.ts`, `worker/platform/linux.ts` and `worker/platform/darwin.ts` with the interfaces of `contracts/worker-cli.md` "The platform layer": privileges, accounts, program root, making a program runnable, processor level; every command through the injected runner; tests in `worker/platform/linux.test.ts` and `worker/platform/darwin.test.ts` against recorded output (FR-020, FR-035, FR-044) — **Reconciled 2026-12-31:** not built (see "Not done" below): #179
- [x] T010 Create `worker/lifecycle/layout.ts`: `versions/<v>/`, `current`, `known-good`, `install.json`; staging; the switch as one rename of a link; pruning to two versions; tests in `worker/lifecycle/layout.test.ts` including an interruption between every two file operations (FR-045, FR-048)
- [x] T011 [P] Create `worker/lifecycle/release.ts`: `ReleaseSource` — fetch an asset and `SHA256SUMS` from a release base or a directory, verify the SHA-256 by exact file name and against an expected checksum where one is given, delete on mismatch; HTTPS only except loopback; tests in `worker/lifecycle/release.test.ts` with a stand-in source (FR-014, FR-034)
- [x] T012 Add to `shared/protocol.ts` the types of `contracts/worker-api.md` increment A (`InstallReport`, `HelloResponse` with checksums, `LeaveRequest`, `LeaveResponse`) and their parsers, every field optional on the wire; tests in `shared/protocol.test.ts` that a 0.6.0 poll and a 0.6.0 answer still parse (FR-051, FR-076)

**Checkpoint**: the contract exists as data and is checked; no behaviour has changed.

---

## Phase 3: User Story 1 — A fresh Linux machine becomes a serving host with one command (P1) 🎯 MVP

**Goal**: the line in the dashboard, the script, `setup` on Linux, the managed `systemd` service.

**Independent Test**: stand-in machine, release and server; run the script into `setup`; check steps, order, results, what was created with which owner and mode, and that neither the code nor the credential is in any argument, environment, log or output.

### Tests for User Story 1

- [x] T013 [P] [US1] Script test in `scripts/install.test.ts`: `scripts/install.sh` run under `sh` (`dash`, and `bash --posix`) with a throwaway `HOME`, stand-in `uname` and `docker` first on `PATH`, a **local file server standing in for the release** and the real `curl` and `sha256sum` — the asset chosen for Linux x64 with and without AVX2 and for ARM64 (the cases of `vectors/assets.json`), a user the engine refuses not being refused at `S2`, `RUNNING_MAN_SUMS` checked, the order of `S1`–`S5`, the token read from `RUNNING_MAN_PAIR` and present in no argument of anything started, the hand-over to `setup` with the token on standard input (US1 scenarios 2, 7, 8; FR-013, FR-023)
- [x] T014 [P] [US1] Vector `protocol/host-lifecycle/vectors/setup.fresh-linux-x64.json` and the harness `tests/integration/host-lifecycle.test.ts` that runs any vector against `worker/main.ts` with a stand-in machine and compares the step records and the machine afterwards (US1 scenarios 2, 3; FR-009)
- [x] T015 [P] [US1] Unit test in `worker/service-systemd.test.ts`: the unit's text equals research R6's; `install` runs exactly the fixed list of privileged commands; `status` and `logs` need no rights; run without rights, `install` refuses with the command (US1 scenario 3; FR-036, FR-038)
- [x] T016 [P] [US1] Integration test in `tests/integration/setup-e2e.test.ts`: script → `setup` → the real server routes with a fake GitHub: a host appears with the name and label chosen, the measured facts and the worker's version; the recording runner holds no argument or environment containing the token or the credential; the service log and output contain neither (US1 scenarios 4, 7; SC-007) — **Reconciled 2026-12-31:** built differently (see "Built differently" below): `scripts/install.test.ts` "the line the dashboard shows" and `worker/lifecycle/setup.test.ts`; there is no `tests/integration/setup-e2e.test.ts`
- [x] T017 [P] [US1] Route and unit tests in `src/routes/pairing.test.ts` and `src/core/setup-command.test.ts`: `POST /api/pairing` with `kind`; the two command forms for Linux; the URL names the server's version; both checksums come from the release manifest; `available: false` with a reason where there is none; the token's alphabet needs no shell quoting; `no-store`; `kind` is stored nowhere and changes nothing but the text (US1 scenario 1; FR-002, FR-015, FR-019)
- [x] T018 [P] [US1] Component test in `frontend/src/components/PairDialog.test.tsx`: the choice of kind; the one line with Copy; one short line for Linux about the password and the service user; behind `More`: "ask on the machine", "without the script", the trust sentence; expiry; closes when the host appears (US1 scenarios 1, 6; FR-016, FR-019, FR-037)

### Implementation for User Story 1

- [x] T019 [US1] Write `scripts/install.sh` per `contracts/release-assets.md` §2: POSIX `sh`, one function called on the last line, steps `S1`–`S5`, the refusals and their sentences, then `exec` the verified worker's `setup` (FR-013, FR-014, FR-020 to FR-022)
- [x] T020 [US1] Change `.github/workflows/release.yml`, `.github/workflows/publish.yml`, `Dockerfile` and `docs/releasing.md` per `contracts/release-assets.md` §1: a draft release; workers and checksums before the image; the script as a fifth checksummed asset; `release/SHA256SUMS` in the image and no executable; build provenance with its two permissions; upload, then publish; validated with `actionlint`; tests in `tests/release-assets.test.ts` and `tests/integration/release.test.ts` (FR-012, FR-018, FR-099, FR-100)
- [x] T021 [US1] Create `src/core/setup-command.ts` (the release manifest read once at start; the forms per kind) and extend `POST /api/pairing` and `PairingOffer` in `src/routes/api.ts` and `shared/snapshot.ts`; a test that no route answers with the manifest (FR-003, FR-015, FR-019, FR-100)
- [x] T022 [US1] Add `GET /worker/v1/hello` to `src/routes/worker.ts` and `worker/client.ts`: authenticated, no effect on contact or on a held poll, stating the manifest's checksums; tests in `src/routes/worker-poll.test.ts` and `worker/client.test.ts` (contracts/worker-api.md)
- [x] T023 [US1] Create `worker/service-systemd.ts` and make the Linux platform's service managed where `/run/systemd/system` exists; route `service install|uninstall|start|stop|status|logs` in `worker/main.ts` to it; logs from the journal; `RUNNING_MAN_SERVICE=systemd` writes to standard output instead of the Mac's log file (FR-036, FR-041)
- [x] T024 [US1] Create `worker/lifecycle/setup.ts` for a new Linux machine: `S6` to `S14` — run from the operator's own login whether or not it may use the engine (FR-101; vectors `setup.fresh-linux-x64.json` from a login outside the engine's group and `setup.as-root.json`), the explanation and one `sudo` re-execution with the token still on standard input, the account and its group, the program into the layout, the engine check as the service account, pairing in a child running as that account, the proposal written where no values exist, the service, the wait for contact and the summary — with the undo list (FR-024 to FR-028, FR-035, FR-037 to FR-039, FR-058)
- [x] T025 [US1] Add `setup` and `pair --code-stdin` to `worker/main.ts` (usage, options of `contracts/worker-cli.md`, the no-echo prompt on a terminal); tests in `worker/main.test.ts` and `worker/pair.test.ts` (FR-023, FR-033)
- [x] T026 [US1] Change `frontend/src/components/PairDialog.tsx` per `contracts/operator-api.md` increment A (FR-016, FR-019, FR-037)

**Checkpoint**: against stand-ins, one line turns a Linux machine into a host with a managed service.

---

## Phase 4: User Story 2 — The same on a Mac (P1)

**Goal**: `setup` on macOS with no rights, the Keychain, the login service through the launcher.

**Independent Test**: a stand-in Mac; the account and privileges steps are not applicable; the Keychain is probed before the code is spent; the login item points at the launcher.

### Tests for User Story 2

- [x] T027 [P] [US2] Vector `protocol/host-lifecycle/vectors/setup.fresh-macos-arm64.json`, and script cases in `scripts/install.test.ts` for Darwin: Apple Silicon chosen; an Intel Mac and a translated shell refused before any download; `shasum` used (US2 scenarios 1, 4; FR-021)
- [x] T028 [P] [US2] Unit tests in `worker/service.test.ts` and `worker/lifecycle/setup.test.ts`: the launcher's text; the property list starts it; no command is run with rights and nothing is written outside the home; the Keychain probe precedes the pairing request and a failing probe leaves nothing installed; the service sentence about login (US2 scenarios 1 to 3; FR-042, FR-043) — **Built differently, then completed**: the launcher's text and the property list are asserted in `worker/lifecycle/setup.test.ts`; replacing a LaunchAgent in each of the two shapes that 0.4.0 to 0.7.0 wrote has tests in `worker/service.test.ts`, by the service itself and by `setup` on a Mac paired by hand

### Implementation for User Story 2

- [x] T029 [US2] Extend `worker/service.ts`: `install` writes the launcher into the program root and points the LaunchAgent at it; an existing agent of 0.4.0–0.6.0 is unloaded first (FR-043)
- [x] T030 [US2] Extend `worker/lifecycle/setup.ts` and `worker/platform/darwin.ts` for macOS: steps `S7`, `S8` not applicable; the program root under Application Support; `codesign --verify`, then an ad-hoc signature where needed, else `cannot_sign`; the Keychain as today (FR-042, FR-044)
- [x] T031 [P] [US2] Add the macOS command form (`shasum -a 256`) to `src/core/setup-command.ts` and its test (FR-019)

**Checkpoint**: both kinds of machine set up from one line, against stand-ins.

---

## Phase 5: User Story 3 — A refusal leaves nothing behind; a second run repairs and never pairs twice (P1)

**Goal**: every refusal, the undo, repair, adoption of a pairing made by hand.

**Independent Test**: for every reason of the contract's §2, a vector whose machine afterwards equals the machine before; a second run with all `already`; one thing broken at a time and restored.

### Tests for User Story 3

- [x] T032 [P] [US3] Vectors `protocol/host-lifecycle/vectors/setup.refused.<code>.json`, one for each reason of `S1`–`S13`, each asserting the machine afterwards is identical to before; a test in `tests/integration/host-lifecycle.test.ts` that every reason of `shared/lifecycle.ts` for setup has a vector (US3 scenarios 1 to 5, 8; SC-006, FR-029) — **Built differently**: not one vector for each reason. The vectors and their glossary are in `protocol/host-lifecycle/`; [contracts/host-lifecycle.md](./contracts/host-lifecycle.md) §7 lists which exist and names what tests cover instead (`scripts/install.test.ts` for every refusal of the script, `worker/lifecycle/setup.test.ts` for the worker's)
- [x] T033 [P] [US3] Script cases in `scripts/install.test.ts`: a checksum mismatch runs no downloaded byte (the stand-in worker records being started) and leaves no file; `SHA256SUMS` without the asset's line is refused; the script truncated at every line boundary does nothing (US3 scenario 3; SC-005, FR-014)
- [x] T034 [P] [US3] Vectors `setup.second-run.json` and `setup.adopt-by-hand.json`, and cases in `worker/lifecycle/setup.test.ts`: a second run sends no pairing request and changes no file; each of a missing unit, a stopped service, a damaged program and a lost group membership is restored alone; adoption moves pairing, limits and journal to the service account and stops the earlier service first; a spent code with a stored pairing completes on the next run (US3 scenarios 6, 7, 9; US2 scenario 5; SC-004, FR-026, FR-030, FR-031)

### Implementation for User Story 3

- [x] T035 [US3] Complete the refusals and the undo in `worker/lifecycle/setup.ts`: everything this run created removed in reverse before `S11` has succeeded; the pairing kept and the completion sentence after it; `credential_refused`, `machine_already_paired`, `other_worker_running`, `account_exists`, `engine_group_missing`, `busy` (FR-029, FR-032)
- [x] T036 [US3] Implement the state found in `S6` and the results per state in `worker/lifecycle/setup.ts`: nothing here, managed and healthy, managed and broken, paired by hand; adoption on Linux and on macOS (FR-026, FR-030, FR-031)
- [x] T037 [US3] Implement setup from two carried files in `worker/lifecycle/setup.ts` and `worker/main.ts`: `S1`, `S2`, then `S4` on the running program against a `SHA256SUMS` beside it; vector `setup.by-hand.json` (FR-034)

**Checkpoint**: setup is safe to run on any machine, any number of times.

---

## Phase 6: User Story 4 — One command removes a host and what was installed (P2)

**Goal**: `remove`, the server's `leave`, the removal help on the card.

**Independent Test**: a stand-in host with a busy runner: the order, the wait, what the server did, nothing of the list left; again with the server unreachable.

### Tests for User Story 4

- [x] T038 [P] [US4] Route test in `src/routes/worker-leave.test.ts`: `drain` drains every offering of that host and no other, recorded as asked by the host, and answers the runners and jobs remaining; `unpair` removes registrations at the fake GitHub and revokes the credential, keeping records; `not_drained` without `force`; with `force` as Revoke; another host's credential cannot leave for it; a built-in host answers `use_disable` (US4 scenarios 1, 6; FR-054) — **Reconciled 2026-12-31:** built differently: `worker/lifecycle/remove.test.ts` and `tests/integration/security.test.ts`; there is no `src/routes/worker-leave.test.ts`
- [x] T039 [P] [US4] Vectors `remove.ok.json` and `remove.server-unreachable.json`, and cases in `worker/lifecycle/remove.test.ts`: the order `X1`–`X9`; waiting names the job; `--now` asks with the job's name and `--yes` does not answer it; an account setup did not create is left and named; images recorded as pulled are removed and others are not; a second run is all `already` (US4 scenarios 1 to 4; SC-008, FR-052, FR-053, FR-055, FR-056)

### Implementation for User Story 4

- [x] T040 [US4] Create `src/core/leave.ts` and `POST /worker/v1/leave` in `src/routes/worker.ts`, through the existing drain, unpair and revoke paths; add `leave` to `worker/client.ts` (FR-054)
- [x] T041 [US4] Create `worker/lifecycle/remove.ts` and the `remove` command in `worker/main.ts`; record pulled image ids in `pulled-images.json` from `worker/loop.ts`; add `docker image rm` to the fixed list in `worker/docker.ts` with its test in `worker/docker.test.ts` (FR-052, FR-053, FR-055, FR-056)
- [x] T042 [P] [US4] Add `settings.release.removalCommand` to `shared/snapshot.ts` and `src/core/snapshot.ts`, and the removal help to `frontend/src/components/HostCard.tsx` with its test in `frontend/src/components/HostCard.test.tsx` (US4 scenario 5; FR-057) — **Reconciled 2026-12-31:** built differently: no `settings.release.removalCommand`; the host card shows the fixed command for the host's operating system (`frontend/src/components/HostCard.tsx`, "Remove it from the machine")

**Checkpoint**: a host can be added and taken away, each with one command.

---

## Phase 7: User Story 5 — A host can move to a published version by itself, and comes back if that fails (P1)

**Goal**: `update` on the host, the guard, the self-test, roll-back, the install report, acting on the server's instruction.

**Independent Test**: stand-in release and service manager: success; a checksum mismatch; a program that does not start; one that cannot reach the server; an interruption at each step — afterwards the right version runs, pairing and limits are untouched, and the outcome is recorded.

### Tests for User Story 5

- [x] T043 [P] [US5] Vectors `update.ok.json`, `update.refused.<code>.json` for each reason of `U1`–`U5`, and `update.rollback.<cause>.json` for each cause; cases in `worker/lifecycle/update.test.ts`: nothing that runs changes before `U6`; a refusal removes only the staging directory; `busy` without `--wait`; two versions kept after confirmation; pairing, credential, limits, journal and the service's definition byte-identical before and after (US5 scenarios 1 to 3, 6, 7; FR-046, FR-048 to FR-050) — **Built differently**: not one vector for each reason and cause. Contract §7 lists the vectors that exist and what is covered by tests instead (`worker/lifecycle/update.test.ts`, which runs every roll-back cause end to end)
- [x] T044 [P] [US5] Guard and roll-back tests in `worker/lifecycle/update.test.ts` with a controllable clock: no record → nothing; unconfirmed → counted, rolled back on the third start and at five minutes whichever comes first; the guard never fails a start; a running worker without accepted contact for three minutes repoints and exits with an error; `update rollback` by hand; the old worker reports and shows the cause in `status` (US5 scenarios 4, 5; SC-009, FR-047)
- [x] T045 [P] [US5] Loop tests in `worker/loop.test.ts`: the install report in every poll for a managed and for a by-hand install (FR-050, FR-103). *Acting on the `update` instruction moved to increment B (T058a).* — **Reconciled 2026-12-31:** built: by-hand install in `worker/loop.test.ts`; a managed install's report as the server parses it from a poll in `tests/integration/upgrade.test.ts` ("Changed by the review" below)

### Implementation for User Story 5

- [x] T046 [US5] Create `worker/lifecycle/update.ts`: `U1`–`U7`, the asset measured again, the expected checksum (`--sha256`, or the server's from `hello`), `update.json`, the self-test against `hello` (treating "not found" as an older server), `guard`, self-roll-back, `rollback`, `status` (FR-046 to FR-050)
- [x] T047 [US5] Add `update`, `update rollback|status|guard|selftest` to `worker/main.ts`; add the install report and the last update to `status`; tests in `worker/main.test.ts` (FR-046, FR-050)
- [x] T048 [US5] Extend `worker/loop.ts` and `worker/main.ts`: send `install`; confirm an update at the first accepted poll and roll back without one; parse-and-ignore `install` in `src/routes/worker.ts` with a test (FR-047, FR-048, FR-050, FR-103)
- [x] T049 [US5] Wire the guard into both services: `ExecStartPre=` in `worker/service-systemd.ts` and the launcher in `worker/service.ts`; extend their tests (FR-047)

**Checkpoint**: a managed host can change version and return, with no server involvement.

---

## Phase 8: User Story 10 for increment A — Accept on real machines; documents; release (P1)

- [x] T050 [P] [US10] Rewrite `docs/linux-worker.md` and `docs/mac-worker.md` around the one command: what it does step by step, every refusal and what to do, the service account and that the machine is to be dedicated, the by-hand way (with the corrected unit), updating on the host, removing; keep the four limits that `tests/integration/docs.test.ts` asserts (FR-037, FR-040, FR-059)
- [x] T051 [P] [US10] Update `docs/hosts.md`, `docs/operator-guide.md`, `README.md` and `SECURITY.md`: adding and removing a host; what the checksums prove and do not; the provenance check by hand; rootless engines not supported; extend `tests/integration/docs.test.ts` with these statements (FR-016, FR-018, FR-040, FR-059)
- [x] T052 [P] [US10] Extend `tests/integration/security.test.ts`: `hello` and `leave` need a host's own credential; nothing unauthenticated creates, drains or unpairs a host; no route serves an executable (FR-003, FR-004)
- [x] T053 [P] [US10] Extend `tests/integration/upgrade.test.ts`: a 0.6.0 database under 0.8.0 is unchanged; a 0.6.0 worker's unchanged poll and pairing still work; nothing is written to GitHub by the upgrade (FR-005, FR-076) — **Reconciled 2026-12-31:** built for 0.7.0 → 0.8.0 (`tests/integration/upgrade.test.ts`: a 0.7.0 worker's poll, the install report taken or ignored; "Changed by the review" below)
- [x] T054 [US10] Fill section 3 of `specs/009-host-setup/evidence/acceptance-report-a.md` with the suites that cover each requirement; extend `tests/integration/docs.test.ts` so that this report obeys 008's rule (not accepted while a required row is pending; no simulated row in place of a live one; A-01 to A-34 present) (FR-060)
- [x] T055 [US10] Point `CLAUDE.md` at `specs/009-host-setup/plan.md` and list this feature's design artifacts in its hand-maintained section, changing nothing else
- [x] T056 File the deferred items of "Deferred work" below as GitHub issues, each linking research R13, and write their numbers into `specs/009-host-setup/research.md` R13 (hard rule) — **Reconciled 2026-12-31:** filed; the numbers are in "Deferred work" below and in research R13
- [ ] T057 Run the whole of `quickstart.md` section A; fix what it finds; leave every row of section B **LIVE VALIDATION PENDING** until someone has carried it out on real machines — **Reconciled 2026-12-31:** the automated half was run; the live rows: #134

**Checkpoint**: increment A is releasable as 0.8.0.

---

## Increment A as built (2026-12-27) — what differs from the tasks above, and what is not done

Checked tasks are built and tested. Where a task named a file or a shape and the work took another, it is said here.

**Built differently**

- **`update --to <x.y.z>`**, not `--version`: `--version` is the worker's existing flag that prints its own version. `--sha256 <hex>` and `--from <directory>` as designed.
- **T017, T021, T026 — no `kind` in the request.** `POST /api/pairing` answers both lines (`setup.oneLine.linux`, `.macos`) and the same two without the token (`setup.askOnMachine`); the dialog switches between them without asking the server again, so a second code is not issued (and the first not cancelled) by changing the choice. `command` is `running-man-worker pair` and holds no token.
- **T005, T006, T007, T010, T011 — tests where the contract's vectors are.** `shared/proposal.ts` and `shared/release.ts` are tested through `protocol/host-lifecycle/vectors/{proposal,assets}.json` in `tests/integration/host-lifecycle.test.ts`; the reporter, the layout and release verification through `worker/lifecycle/{setup,update,remove}.test.ts`. There are no `shared/proposal.test.ts`, `shared/release.test.ts`, `worker/lifecycle/{report,layout,release}.test.ts`.
- **T016 — no `tests/integration/setup-e2e.test.ts`.** The same ground is covered in two places: `scripts/install.test.ts` "the line the dashboard shows" (the real server route's line, run by a real shell against a file server, to a stand-in worker), and `worker/lifecycle/setup.test.ts` (the worker's `setup` against the real server routes with the fake GitHub).
- **T038 — no `src/routes/worker-leave.test.ts`.** `POST /worker/v1/leave` is tested in `worker/lifecycle/remove.test.ts` and `tests/integration/security.test.ts`.
- **T042 — no `settings.release.removalCommand` in the snapshot.** The removal command is two fixed strings; the host card shows the one for the host's operating system behind `More`.
- **T048 — how the service is restarted after a local `update`.** The service account has no rights over the service manager. `update` writes a request beside the pairing; the running worker sees it at its next contact, ends with exit code 75, and `Restart=on-failure` (launchd: `KeepAlive`) starts it again on `current`. The guard clears a request that the start itself answers.
- **Found by running it (FR-101):** on a managed Linux host, `status`, `check`, `pair`, `limit`, `resources`, `hardening`, `cleanup`, `unpair`, `update` and `run` from anyone but the service account answer with the command to run as that account, instead of "Not paired" or a second pairing as the wrong user.
- **T025 — a pairing code as an argument is refused, not kept "undocumented" (owner decision, 2026-12-27).** The first build of increment A still accepted `running-man-worker pair '<token>'`. It no longer does: any word after `pair` or `setup`, and a pairing code anywhere on a command line, is refused with `code_as_argument` before the arguments are parsed or anything is read, run or sent; the argument is not used and not repeated (`worker/main.ts`, the sentence in `shared/lifecycle.ts`). `pair` alone asks at a prompt; `pair --code-stdin` reads standard input; a machine that is already paired is told so before a code is asked for. Tests: `worker/pair.test.ts` ("a pairing code on the command line is refused"), `worker/lifecycle/setup.test.ts`, and `protocol/host-lifecycle/vectors/code-as-argument.json` run in `tests/integration/host-lifecycle.test.ts`. Every test that paired with `["pair", token]` now gives the code through the injected `io.readCode`; `worker/darwin-transcript.ts` does too, and keeps `--code-as-argument` for recording a release before 0.8.0. Compatibility, stated in the guides: the dialog of a server older than 0.8.0 shows the refused line, and the operator runs `running-man-worker pair` and pastes only the code.
- **A machine with less memory than one runner can be given** (under 6 MiB left after the reserve) gets no proposal and a warning; the first vectors showed a proposal of one byte.

**Not done**

- **T009** — the platform object gained no new interface; the lifecycle modules branch on the platform's name. No behaviour is missing; the seam the contract describes is not there. **Still so**: it is a change of structure alone across the privileged steps of `setup`, `remove` and `update`, and is left for a pull request of its own.
- **T028** — the launcher's text and the property list are asserted in `worker/lifecycle/setup.test.ts`; `worker/service.test.ts` was not extended, and replacing a LaunchAgent written by 0.4.0–0.6.0 has no test of its own. **Done since**: `worker/service.test.ts` replaces a LaunchAgent in each older shape (there were two before the launcher: 0.4.0 as first built, and 0.4.0 as released, which 0.5.0 to 0.7.0 wrote unchanged), by the service itself and by `setup`.
- **T032, T043** — there are seventeen scenario vectors, not one for each refusal reason and each roll-back cause. Every refusal of the script has a test in `scripts/install.test.ts`; the worker's refusals and the roll-back causes `did_not_start`, `refused_by_server` and `by_hand` have tests in `worker/lifecycle/`; `no_contact` and `credential_unreadable` are implemented and have no test that runs them end to end.
- **T045** — the install report in a poll is asserted for a by-hand install (`worker/loop.test.ts`); for a managed install it is asserted through `installReport` and `status`, not in a poll.
- **T053** — `tests/integration/upgrade.test.ts` was changed only for the version number; the existing upgrade tests pass under 0.8.0 and there is no new case for a 0.6.x worker's unchanged poll beside the new optional `install` field.
- **T056** — not filed: this session was told not to touch GitHub. The deferred items are listed below and in research R13; none of them is an inline note in the code (a test holds that).
- **T057** — the automated half of `quickstart.md` section A was run (see the acceptance report, section 3); every live row stays **LIVE VALIDATION PENDING**.
- `remove --now` asks for a typed confirmation and has no test that drives it with a busy runner on the machine side (the server's side has one).
- A release base other than the project's (`RUNNING_MAN_RELEASE_BASE`) is not carried across `sudo` into `install.json`; a host on a mirror names it again at `update`, or uses `--from`.

### Changed by the review before the pull request (after the merge of 0.7.0)

What the independent review changed in increment A, each with a test that fails without it. Where a line above says something else, this is what is built.

- **T032, T043** — `no_contact` and `credential_unreadable` now have tests that run the service's start end to end (`worker/lifecycle/update.test.ts`). The vectors gained a glossary (`protocol/host-lifecycle/glossary.json`) that defines every word a scenario uses, and three refusals; contract §7 now lists what exists and names what the vectors do not cover.
- **T045** — a managed install's report is asserted as the server parses it from a poll (`tests/integration/upgrade.test.ts`).
- **T053** — there is an upgrade case for 0.7.0 → 0.8.0: no migration, a 0.7.0 worker's poll, the two new requests with a credential issued before, pairing by an older worker.
- `remove --now` has tests with a busy runner on the machine side and as the server names it. **`remove` no longer ends a runner unasked when the server cannot be asked** (FR-053): it looks at the machine, and refuses with `busy_declined` unless `--now` is confirmed.
- **`RUNNING_MAN_RELEASE_BASE`** is honoured only from the environment of the command that fetches (`install.sh`, `update`), is said in the output, and is stored nowhere; `install.json` no longer has `releaseBase` and is never read for it.
- **FR-049, the restart after `update` and `update rollback`** — the running worker starts again only at a contact at which the machine holds no running runner; the update's clock starts at that restart. Before, the restart ended the runners the host held.
- **Interrupted updates** — a record written before the switch that never happened, and a confirmation whose record was not written, are settled at the next start; before, the first left `update_in_progress` for good.
- `update --to` is validated before any path is made of it.
- **What the administrator acts on from `install.json`** (which the service account can write): the account's name is checked as a user name before it reaches a unit or a path, and `remove` deletes an account only if it is one as setup makes them.
- The file that tells the first part that rights were given (`--marker`) is created exclusively, never written through.
- `privileges` is one record, not two.
- **Adoption** refuses while a runner is running (contract §2, the adoption column), and where a unit written by hand has its pairing in another account's home, instead of pairing the machine a second time. A program that a by-hand install left at `/usr/local/bin/running-man-worker` is said, not silently kept as what the name starts. The link is put back by a repair.
- An unexpected error before the pairing undoes what the run created, as a refusal does (contract §6); before, the account stayed and the next run refused it as someone else's.
- Without `sudo`, the command named for the administrator is the whole `setup`, not its inner part, and never a path in the script's deleted download.
- `POST /worker/v1/leave`: a leaving host's unconfirmed registrations are withdrawn as a revoked host's are, and the cloud switch's state is derived again.
- `install.sh`: cleans up when interrupted (dash does not run the EXIT trap on a signal); an https release is fetched over https only; thirty seconds to connect.
- Release workflows: see `docs/releasing.md`, "If a run fails".

What the review left open, as design questions for the owner, is in the review's report and not in the code.

---

# Increment B — update from the dashboard

> **As built** (branch `claude/worker-update`, on top of 0.9.0 and migration 10): migration **11**, not 10; `package.json` not raised (T058 is the owner's). Checked off below is what exists with tests. Differences from the tasks as written:
>
> - The worker says it takes the instruction (`install.remoteUpdate: 1`); the server sends `update` only then. The released workers from 0.8.0 up to the release before this one (0.11.1 included) have `selfUpdate` and no handler, so `selfUpdate` alone could not gate it. They show `not_from_dashboard` with `running-man-worker update --to <version>`.
> - The checksum comes from the `release/SHA256SUMS` the server's image already carries. No new secret, no request to github.com by the server.
> - Waiting for runners does not hold the host by default ("update when idle"); "drain, then update" does, and "update all" always does. `POST /api/hosts/:id/update/hold` and the `progress` event are additions.
> - Tests are where the behaviour is: `tests/integration/update.test.ts` (server), `worker/lifecycle/remote.test.ts` (worker, and the loop end to end), `frontend/src/components/WorkerUpdate.test.tsx` (card, dialog, banner). There is no separate `src/core/update.test.ts`, `src/db/updates.test.ts`, `UpdateAllDialog.test.tsx` or `UpdateRunBanner.test.tsx` (T060, T062, T075 stay open as named).
> - **Not built**: `all_at_once` (T073's second half); the acceptance report's section 3 (T080); a live run (T081 — nothing has run on a real host); verification of the build attestation on the host (not in increment A either).

## Phase 9: Setup and Foundational

- [x] T058 Confirm the base: `package.json` is `0.8.0` and `SCHEMA_VERSION` is 9 (010's); otherwise renumber first (research R12). Raise `version` to `0.9.0` — **Reconciled 2026-12-31:** built differently: increment B was released as 0.12.0 with stored-data change 11 (`package.json`, `src/db/schema.ts`)
- [x] T058a Act on the `update` instruction in `worker/loop.ts` and `worker/client.ts` per `contracts/worker-api.md` (version **and** checksum): `prepare` runs `U1`–`U4` while polling continues; `apply` with a runner present answers `busy`; `cancel` removes the staging; an instruction without a well-formed version and checksum is ignored and reported; events are repeated until answered; tests in `worker/loop.test.ts` (FR-051; moved from increment A by the second round)
- [x] T059 Add migration 11 (pencilled as 10; 012 took 10) to `src/db/schema.ts` per `data-model.md`: `hosts.install`, `hosts.install_at`, `host_updates`, `update_runs` with their partial unique indexes; tests in `src/db/schema.test.ts` and `tests/integration/upgrade.test.ts` that a 0.8.0 database migrates with no host held, started or stopped and nothing written to GitHub (FR-078)
- [x] T060 [P] Create `src/db/updates.ts`: create, read and transition updates and runs; one in flight per host; one run at a time; tests in `src/db/updates.test.ts` — **Reconciled 2026-12-31:** built: `src/db/updates.ts`; its tests are in `tests/integration/update.test.ts` and `update-drain.test.ts`, there is no `src/db/updates.test.ts`
- [x] T061 Store the install report in `src/routes/worker.ts` and `src/db/hosts.ts`; add `server.version`, `worker.relation`, `worker.install` and `worker.selfUpdate` (with reason, message and the by-hand command) to `shared/snapshot.ts` and `src/core/snapshot.ts`; tests in `src/core/snapshot.test.ts` (FR-061, FR-075)

**Checkpoint**: versions and ability are visible; nothing can be started yet.

---

## Phase 10: User Story 6 — Update one host from the dashboard without touching its running job (P1)

**Goal**: the state machine, the hold, the routes, the card.

**Independent Test**: a stand-in host with a busy runner and a controllable clock: nothing is started there; the busy runner is never stopped; `apply` is sent only when the host holds nothing; each state; cancel; each failure.

### Tests for User Story 6

- [x] T062 [P] [US6] Unit test in `src/core/update.test.ts`: every transition of `data-model.md` "an update, as the server sees it"; `prepare` leaves the host unheld; a lost `confirmed` event is made good by the version in the next poll; 15 minutes of `preparing` fails and 15 minutes of `applying` becomes `not_returned`; unpair and revoke cancel (FR-065, FR-068 to FR-070) — **Reconciled 2026-12-31:** built differently: these cases are in `tests/integration/update.test.ts`; there is no `src/core/update.test.ts`
- [x] T063 [P] [US6] Integration test in `tests/integration/update.test.ts` "one host": request → the next poll answers `update prepare` with an identifier and a version and nothing else; after `prepared` no `start` is sent to that host and its idle runner is retired; the busy runner receives no `stop`; `capacity` rows are byte-identical throughout; `apply` only on a poll that reports no runner; the new session reconciles; then `done` and runners start as set (US6 scenarios 2 to 4; SC-012, FR-064 to FR-066)
- [x] T064 [P] [US6] Integration test "cancel, fail, roll back": cancel before `apply` resumes serving at once and is `too_late` after; `prepare_failed` ends as failed with the host never held; `rolled_back` is shown with its cause until dismissed; `apply_refused busy` returns to waiting (US6 scenarios 5 to 7; SC-015, FR-067, FR-068)
- [x] T065 [P] [US6] Integration test "only an operator": over a simulated week with a newer server no update row is created; an unauthenticated request and one without `confirm` are refused; the target cannot be named; the instruction contains no address, program or checksum (US6 scenarios 8, 9; SC-013, FR-062 to FR-064)
- [x] T066 [P] [US6] Component test in `frontend/src/components/HostCard.test.tsx`: versions side by side; "Update to" and "Change to"; the confirmation's wording; every state with its time; "waiting for" with the job's link; Cancel; a roll-back with its cause and Dismiss (US6 scenario 1; FR-061, FR-069, FR-077)

### Implementation for User Story 6

- [x] T067 [US6] Create `src/core/update.ts`: ability, request, the state machine, deadlines on the control tick, the hold; make the launch gate in `src/core/capacity.ts` and `src/core/dispatch.ts` read it and withdraw idle runners through the drain path without writing `capacity` (FR-065, FR-066, FR-068, FR-070)
- [x] T068 [US6] Answer polls with `update` and serve `POST /worker/v1/updates/:id/events` in `src/routes/worker.ts` per `contracts/worker-api.md` increment B; record host events in `src/db/host-events.ts` (FR-064, FR-069)
- [x] T069 [US6] Add `POST /api/hosts/:hostId/update`, `/update/cancel` and `/update/dismiss` to `src/routes/api.ts` with the refusals of `contracts/operator-api.md`; add `worker.update` to the snapshot and "held for an update" to each offering's reason; tests in `src/routes/update.test.ts` (FR-062, FR-063, FR-067, FR-069)
- [x] T070 [US6] Add versions, the update action, its states and outcomes to `frontend/src/components/HostCard.tsx` and its wording to `frontend/src/components/hostText.ts` (FR-061, FR-069, FR-077)
- [x] T071 [P] [US6] Add a host's updates to the redacted export in `src/core/evidence.ts` with the operator replaced; test in `src/core/evidence.test.ts`

**Checkpoint**: one host is updated from the dashboard; a job on it is untouched.

---

## Phase 11: User Story 7 — Update all hosts and keep the pool serving; a host that cannot update says why (P2)

**Goal**: runs, the plan, skipping, stopping at the first failure, the reasons and commands.

**Independent Test**: four stand-in hosts — two able, one on 0.6.0, one installed by hand: the order; never two held; the unable ones listed with reason and command; a roll-back on the first stops the second.

### Tests for User Story 7

- [x] T072 [P] [US7] Integration test in `tests/integration/update.test.ts` "all hosts": the plan lists order and skipped hosts with reasons; idle hosts go first, then by name; at every tick at most one host is held and at least one that was serving serves; the next begins only after `done`; a host out of contact at its turn is skipped (US7 scenarios 1, 2, 7; SC-014, FR-071, FR-073)
- [ ] T073 [P] [US7] Integration test "a run stops": a roll-back, a failure and a not-returned host each stop the run, leave later hosts on their version, and name the host and cause; `all_at_once` holds several and stops nothing; a second run while one runs is refused (US7 scenarios 3, 6; FR-072, FR-074) — **Reconciled 2026-12-31:** partly: a run that stops is tested (`tests/integration/update.test.ts`); `all_at_once` is **not built**, and no issue was filed for it
- [x] T074 [P] [US7] Integration test "hosts that cannot": a worker without an install report is never sent `update` (the poll log shows none) and shows `worker_too_old` with the setup line; `layout_not_managed`, `service_not_managed`, `program_not_writable` and `no_route_to_release` each show their sentence and command; a built-in host answers `use_deployment` (US7 scenarios 4, 5; SC-016, FR-075, FR-076)
- [x] T075 [P] [US7] Component tests in `frontend/src/components/UpdateAllDialog.test.tsx` and `UpdateRunBanner.test.tsx`: the plan, the mode with "one at a time" chosen, the sentence for "all at once", the confirmation; where the run is and what stopped it (FR-073, FR-074) — **Reconciled 2026-12-31:** built differently: `frontend/src/components/WorkerUpdate.test.tsx` (card, dialog, banner); there is no `UpdateAllDialog.test.tsx` or `UpdateRunBanner.test.tsx`

### Implementation for User Story 7

- [x] T076 [US7] Add runs to `src/core/update.ts`: the plan, the order, advancing on the control tick, stopping and cancelling (FR-071 to FR-074)
- [x] T077 [US7] Add `GET /api/updates/plan`, `POST /api/updates` and `POST /api/updates/:runId/cancel` to `src/routes/api.ts` and `updateRun` to the snapshot (FR-071, FR-073)
- [x] T078 [US7] Create `frontend/src/components/UpdateAllDialog.tsx` and `UpdateRunBanner.tsx`, and show the reason and the by-hand command with Copy on `frontend/src/components/HostCard.tsx` for a host that cannot update (FR-073 to FR-075)

**Checkpoint**: a fleet is updated with one action and stays serving.

---

## Phase 12: User Story 10 for increment B — Accept; documents; release (P1)

- [x] T079 [P] [US10] Add updating to `docs/hosts.md`, `docs/operator-guide.md`, `docs/linux-worker.md`, `docs/mac-worker.md` and `SECURITY.md`: who can start one, what the host fetches and checks, that the server sends a version only, waiting for jobs, roll-back, hosts that cannot and what to run; extend `tests/integration/docs.test.ts` (FR-059, FR-075)
- [ ] T080 [US10] Fill section 3 of `specs/009-host-setup/evidence/acceptance-report-b.md`; extend `tests/integration/docs.test.ts` to hold this report to the rule (B-01 to B-14) (FR-079) — **Reconciled 2026-12-31:** not done: section 3 of the report records no result and `tests/integration/docs.test.ts` does not hold this report to the rule. With the live run: #134
- [ ] T081 Run `quickstart.md` section A for increment B; leave every row of section C **LIVE VALIDATION PENDING** — **Reconciled 2026-12-31:** live validation: #134

**Checkpoint**: increment B is releasable as 0.9.0.

---

# Increment C — per-host defaults and the fleet view

## Phase 13: Setup and Foundational

- [ ] T082 Confirm the base: `package.json` is `0.9.0` and `SCHEMA_VERSION` is 10; otherwise renumber first. Raise `version` to `0.10.0` — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T083 Add migration 11 to `src/db/schema.ts` per `data-model.md`: `hosts.runner_image`, `resources`, `resources_at`, `remote_settings`; `pairing_codes.extra_labels`, `runner_image`; `host_settings_requests`; tests in `src/db/schema.test.ts` and `tests/integration/upgrade.test.ts` that every host keeps the default image, its maximum and its limits, and nothing is written to GitHub (FR-092, SC-023) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T084 [P] Send `resources` and `remoteSettings` from `worker/loop.ts` (measured with the existing `measureCapacity`), add `remote-settings on|off` to `worker/main.ts` with `remote-settings.json` written by `setup` as on unless `--local-settings-only` and absent — read as off — on a host paired before; tests in `worker/loop.test.ts` and `worker/main.test.ts` (FR-080, FR-084) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T085 [P] Store `resources` and `remote_settings` in `src/routes/worker.ts` and `src/db/hosts.ts`; add `resources`, `proposal` and `maximum.changeableHere` to the snapshot; tests in `src/core/snapshot.test.ts` (FR-080) — **Reconciled 2026-12-31:** not built — increment C: #145

---

## Phase 14: User Story 8 — Each host's defaults come from what it measured and can be changed from the dashboard (P2)

**Goal**: settings requests, the image per host, pairing extras.

**Independent Test**: stand-in hosts of different sizes: the proposal for each; every refusal beyond the measurement on the server and on the host; the request and its outcome as shown; remote settings off; the image through verification; the default's change asks only its users.

### Tests for User Story 8

- [ ] T086 [P] [US8] Unit and route tests in `src/core/host-settings.test.ts` and `src/routes/host-settings.test.ts`: a fitting request is sent as `configure` and becomes `applied`; each refusal of `contracts/operator-api.md` with its figures; `superseded` when the host's report then differs; `expired`; one pending request per host; lowering the maximum below the wanted capacity lowers it and records the cause (US8 scenarios 2 to 4; SC-019, SC-020, FR-081 to FR-084) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T087 [P] [US8] Worker tests in `worker/loop.test.ts`: `configure` is checked with `fitsMeasurement` against the worker's own measurement, writes `limits.json` and `resources.json` leaving hardening and the process limit, and answers; refused with `remote_settings_off` when off; running runners keep what they were started with (US8 scenarios 2 to 4, 8; FR-082, FR-083, FR-085) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T088 [P] [US8] Unit and integration tests in `src/core/image.test.ts` and `tests/integration/fleet.test.ts` "image": the effective image in `check` and `start`; a host's own image needs only that host drained; changing the default names only its undrained users; a failing verification holds that host only; an image equal to the default is stored as none; after migration every host uses the default (US8 scenarios 5, 6; SC-021, FR-088 to FR-092) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T089 [P] [US8] Route and component tests in `src/routes/pairing.test.ts`, `frontend/src/components/PairDialog.test.tsx` and `frontend/src/components/HostSettingsForm.test.tsx`: extra labels and an image given when pairing are validated as on a host and applied when the code is redeemed; the form shows measured figures, values in force, the proposal with "Use this", a pending or refused request, and — where the dashboard has no say — why and the command; hardening and the process limit read-only (US8 scenarios 1, 4, 7, 8; FR-085 to FR-087) — **Reconciled 2026-12-31:** not built — increment C: #145

### Implementation for User Story 8

- [ ] T090 [US8] Create `src/core/image.ts` and replace every per-host read of `settings.runnerImage` in `src/core/dispatch.ts`, `src/core/preflight.ts`, `src/core/hold.ts` and `src/core/evidence.ts`; extend `PUT /api/hosts/:hostId` and `PUT /api/settings` in `src/routes/api.ts` (FR-088 to FR-091) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T091 [US8] Create `src/db/host-settings.ts` and `src/core/host-settings.ts`; add `PUT /api/hosts/:hostId/settings` to `src/routes/api.ts`; answer polls with `configure` and serve `POST /worker/v1/settings/:id/result` in `src/routes/worker.ts` (FR-081 to FR-083) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T092 [US8] Act on `configure` in `worker/loop.ts` and post the result through `worker/client.ts` (FR-082, FR-084) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T093 [US8] Accept `extraLabels` and `runnerImage` in `POST /api/pairing` (`src/routes/api.ts`, `src/db/pairing.ts`) and apply them at redemption in `src/routes/worker.ts` (FR-086) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T094 [US8] Create `frontend/src/components/HostSettingsForm.tsx`; show resources, limits, proposal and image on `frontend/src/components/HostCard.tsx`; add the two fields to `frontend/src/components/PairDialog.tsx` (FR-080, FR-085 to FR-088) — **Reconciled 2026-12-31:** not built — increment C: #145

**Checkpoint**: every host has limits that fit it and, where wanted, an image of its own — set without visiting it.

---

## Phase 15: User Story 9 — See the fleet at a glance (P2)

**Goal**: the attention list and the table.

**Independent Test**: stand-in hosts in every state: each cell and each attention reason against the snapshot the cards use.

### Tests for User Story 9

- [ ] T095 [P] [US9] Unit test in `src/core/fleet.test.ts`: every attention code of `contracts/operator-api.md` from the state that causes it, in order of severity; a healthy host has none; the same facts as the card's (US9 scenario 2; FR-094, FR-096) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T096 [P] [US9] Component test in `frontend/src/components/FleetTable.test.tsx`: every column for hosts of both operating systems and architectures; not shown for one host or none; "only those that need attention"; a row moves to its card; eight rows fit 800 pixels of height at the table's row height (US9 scenarios 1, 3, 4; SC-022, FR-093, FR-095) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T097 [P] [US9] Regression test in `tests/integration/fleet.test.ts` "no new rule": drain, resume, hold, revoke and recovery of a host behave as in 0.9.0 with the table present; redacted exports withhold labels and image references in fleet facts as on a card (US9 scenario 5; FR-005, FR-096) — **Reconciled 2026-12-31:** not built — increment C: #145

### Implementation for User Story 9

- [ ] T098 [US9] Create `src/core/fleet.ts` and add `attention` per host and `fleet.attentionCount` to `shared/snapshot.ts` and `src/core/snapshot.ts` (FR-094, FR-096) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T099 [US9] Create `frontend/src/components/FleetTable.tsx` and place it above the cards in `frontend/src/components/HostList.tsx` (FR-093, FR-095) — **Reconciled 2026-12-31:** not built — increment C: #145

**Checkpoint**: the whole fleet and what needs attention on one screen.

---

## Phase 16: User Story 10 for increment C — Accept; documents; release (P1)

- [ ] T100 [P] [US10] Update `docs/hosts.md`, `docs/capacity.md`, `docs/operator-guide.md`, `docs/linux-worker.md` and `docs/mac-worker.md`: limits proposed and changed, the host's switch, the image per host, the fleet view; keep "a host's maximum is set on that host" true and say that the dashboard asks the host; extend `tests/integration/docs.test.ts` (FR-059) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T101 [US10] Fill section 3 of `specs/009-host-setup/evidence/acceptance-report-c.md`; extend `tests/integration/docs.test.ts` to hold this report to the rule (C-01 to C-11) (FR-097) — **Reconciled 2026-12-31:** not built — increment C: #145
- [ ] T102 Regenerate `protocol/host-lifecycle/` and run `quickstart.md` section A for increment C; leave every row of section D **LIVE VALIDATION PENDING** — **Reconciled 2026-12-31:** not built — increment C: #145

**Checkpoint**: increment C is releasable as 0.10.0.

---

## Dependencies

- **Within A**: Phase 2 blocks everything. US1 (Phase 3) blocks US2, US3, US4 and US5. US2, US3, US4 and US5 are independent of each other; US5 needs T010 and T011 from Phase 2 and T022 from US1.
- **B needs A released** (hosts must run a worker ≥ 0.8.0 to be updatable). Within B: Phase 9 → US6 → US7.
- **C needs A**; it does not need B, but is numbered after it. If C is taken first it becomes 0.9.0 with migration 10 and B takes the next numbers (T058, T082).
- **Parallel**: within a phase, the tests marked `[P]` together; then the implementation tasks in order where they share a file (`worker/lifecycle/setup.ts`, `src/routes/worker.ts`, `src/routes/api.ts`).

## Implementation strategy

1. **MVP = Phases 1–3**: a fresh Linux machine with one line. It already removes most of the hand work for the mini PCs. Stop, run section A, try it on one machine if there is one.
2. Phases 4–7 make it complete for a Mac, safe to repeat, removable and updatable on the host. Release 0.8.0.
3. Increment B, then C, each released on its own.

## Drain for the update and resume afterwards (issue #119) — as built

Built on increment B, before it was released; migration 11 is amended, not followed by another.

- [X] The drain is the update's own (`hold`, `drain_at`, `restored_at` on `host_updates`); `capacity` is never written. `src/core/update.ts`, `src/db/updates.ts`, `src/db/schema.ts`
- [X] Staged before anything is given up; one host at a time drained, until it has a runner again or an operator says to go on (`POST /api/hosts/:hostId/update/go-on`)
- [X] Contact lost for 15 minutes while it waits cancels it; no limit on waiting for jobs; the wait is shown and said on the home page after 30 minutes
- [X] `running-man-worker update --drain` and `POST /worker/v1/updates`, `GET /worker/v1/updates/:id`: one code path with the dashboard. `worker/lifecycle/update.ts`, `src/routes/worker.ts`
- [X] The card, the confirmation, the run's banner, the "needs a look" strip. `frontend/src/components/WorkerUpdate.tsx`, `updateText.ts`, `src/core/landscape.ts`
- [X] Tests: `tests/integration/update-drain.test.ts` (every state and interruption), `worker/lifecycle/update.test.ts` (`--drain`), `frontend/src/components/WorkerUpdate.test.tsx`
- [ ] Live validation: acceptance-report-b.md rows B-15 to B-22, all pending — #134

## Deferred work — to be filed as issues (T056), never as notes in the code

1. **Rootless container engines for Linux hosts.** — #66
2. **Verify build attestations on the host.** — #239
3. ~~Worker checksums pinned by the server~~ — built in increment A (owner, second round).
4. ~~Immutable releases~~ — the workflow change is built in increment A; the repository setting is the owner's. — the repository setting: #158
5. **Setup, update and removal from the Rust worker app's window**; reword 007's FR-069. — #152 (the Rust worker app is parked)
6. **Renumber 008 increment B** and drop what increment C here supplies. — moot: 008 increment B was retired by the owner on 2026-12-31 (#147)
7. **Linux hosts without `systemd`**, and with a C library other than GNU's. — #169 — not planned (owner, 2026-12-31)
8. **A mirror or an offline bundle** for fleets that cannot reach GitHub. — #170 — not planned (owner, 2026-12-31)
9. **A version floor for updates.** — #175
10. **Hand over running jobs across a worker restart.** — #176
11. **Hardening and the process limit from the dashboard.** — #165, with the three guards of #244; to be built with increment C (#145)
12. **A runner image per offering.** — #146
13. **Windows hosts.** — #64
14. **Correct the hand-written unit of 0.6.0** in the by-hand section (`KillMode`), once a live check has confirmed it. — #177
15. **Fleet-wide settings**: one proposal or one image for several hosts at once. — #146
16. **A Mac that serves after a restart with nobody logged in.** — #32
17. **`KillMode=mixed` in place of `process`**, after the live check. — #177

## Notes

- `[P]` tasks touch different files and depend on no unfinished task.
- Every task that changes behaviour names its tests; write them first and see them fail.
- Stop at each checkpoint and run the whole suite.
- Live rows in `evidence/` change only when someone has carried out the check on real machines.
- A change to a step, its order, a result or a reason changes `contracts/host-lifecycle.md`, `shared/lifecycle.ts` and the vectors together.

## Analysis notes (cross-check, 2026-12-27)

Cross-check of spec.md, plan.md, research.md, data-model.md, the five contracts, quickstart.md, the evidence files and this file. Read-only for the spec's meaning; the findings below were fixed in the documents.

| # | Finding | Severity | Resolution |
| --- | --- | --- | --- |
| 1 | The contract first had step `S6` check that a stored credential is still accepted, which needs the service account's rights before `S7` has obtained them | Medium | The check moved to `S11`; `S6` reads only what anyone may read |
| 2 | "Never exceeding what it measured" was stated for proposals, while the host's existing check lets memory limits together exceed the engine's | Medium | One rule, `fitsMeasurement`, for the proposal, for values given to setup and for requests from the dashboard; the command line's looser rule stays for the machine's owner and is said to differ |
| 3 | The live check of a roll-back relied on an option that the product does not have | Medium | quickstart.md uses a worker built for the check with one line changed, served from a mirror; no test hook ships |
| 4 | Increment A's worker acts on the `update` instruction while the server's route for its events arrives in B | Low | Stated in contracts/worker-api.md; a 0.8.0 server never sends the instruction, so the route is never called |
| 5 | FR-098 (what is out of scope) is numbered after FR-097 but belongs to the standing rules | Info | Kept where it reads best, under "Scope and standing rules"; the number is unique |
| 6 | The constitution is the unfilled template | Info | Not a finding against this feature; the hard rules of `CLAUDE.md` are checked in plan.md instead |

Coverage: every functional requirement FR-001 to FR-098 is cited by at least one task, except FR-006 (three increments, which is this file's structure) and FR-098 (what is out of scope, held by there being no task for it); every success criterion SC-001 to SC-023 is cited by a task or is a row of an acceptance report (SC-001 to SC-003, SC-010 and SC-017 can only be observed live: A-01, A-11, A-03, A-12, A-20, B-02); every user story has a phase; every acceptance-check id of quickstart.md (A-01 to A-29, B-01 to B-14, C-01 to C-11) is a row of a report; no `[NEEDS CLARIFICATION]` marker remains; 102 tasks, all unchecked (57 in increment A, 24 in B, 21 in C).

Still open, and not resolvable by analysis: the items of research R14 "Needs the owner".
