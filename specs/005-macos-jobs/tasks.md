# Tasks: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings.** Every box is unchecked: nothing of this feature is built, and nothing has been run on a Mac. The tasks of the first text that re-keyed capacity, added columns and settings, or changed the worker's loop are gone — 008 and issue #59 did that work.

**Order**: A before everything. B and C after A reads GO, in parallel. Then D, then E.

## Increment A — The evaluation on the owner's Mac (no product code)

Carried out from [quickstart.md](./quickstart.md) section A, recorded in [evidence/tart-evaluation.md](./evidence/tart-evaluation.md).

- [ ] T001 A-01 The Mac, and Tart installed
- [ ] T002 A-02 The installed version and the licence shipped with it
- [ ] T003 A-03 The licence answers, by a named person (**blocking**)
- [ ] T004 A-04 Apple's sentence, and the measured number of guests (**blocking**)
- [ ] T005 A-05 The image pulled: time, disk, its settings (**blocking**)
- [ ] T006 A-06 A guest measured from inside: macOS, arm64, not translated, a virtual machine, not the Mac, no share, an ARM64 runner, the agent (**blocking**)
- [ ] T007 A-07 Clone and start times, three times
- [ ] T008 A-08 Disk per guest; clean teardown; nothing of the owner's pruned
- [ ] T009 A-09 Memory of an idle and a working guest
- [ ] T010 A-10 Delivery by standard input: intact, and in no log (**blocking**)
- [ ] T011 A-11 Sleep
- [ ] T012 A-12 What a guest can reach, on each network option (**blocking**)
- [ ] T013 A-13 A guest across the end of the process that started it
- [ ] T014 A-14 Clean up
- [ ] T015 A-15 GO or NO-GO, with the constants it fixes (**blocking**)
- [ ] T016 Replace every UNVERIFIED of [research.md](./research.md) R1 by what was measured; correct any decision the measurements contradict, and say so in the record's section 5

**Checkpoint**: GO recorded. Otherwise stop.

## Increment B — The offering on the server

- [ ] T020 Add the row `macos/arm64/tart-vm` to `shared/offerings.ts` with its labels and launch ticket; reserve `macOS` and `tart-vm`; tests: `confusable()` empty, the label table of FR-011 in both directions, a host label equal to a reserved one refused
- [ ] T021 [P] `shared/macos.ts`: `MacosGuestFacts`, `evaluateMacos` (pure), one test row per refusal code of `contracts/macos-verification.md`, a missing fact fails
- [ ] T022 `judge()` in `src/core/offerings.ts` uses it for this offering; claim and check tests with stand-in facts: refused before any registration; three equal refusals hold the offering only
- [ ] T023 [P] Hold and refusal sentences for the new codes; snapshot test that each is distinct (SC-006)
- [ ] T024 Integration, stand-in host reporting both kinds: Start each; the host's maximum across both; the offering's own maximum refused above the reported ceiling; Drain one; engine away holds Linux only; `macos-latest` never appears in any label set
- [ ] T025 [P] Frontend: the offering's card with a measured macOS version and runner version; no new component

## Increment C — The launch method in the worker

- [ ] T030 `worker/methods/tart-vm.ts` skeleton implementing `LaunchMethod`; registered in `worker/methods/index.ts`; reports the offering only from measurement (`tart --version`, `tart get <image>`, the session); tests with the recording command runner for: tool missing, image missing, image not macOS, session locked
- [ ] T031 `place`: the ceiling counting every running guest of any owner, and the memory rule; table tests with measured numbers; declines with the numbers
- [ ] T032 The guests' ledger: written before clone, removed after delete; ownership tests including a look-alike name
- [ ] T033 `ready`: clone, run detached, wait for the agent within the deadline, measure inside; tests: never answers → removed, nothing claimed; stopped midway → removed; measurement refused → removed
- [ ] T034 `run`: the fixed launcher with the configuration on standard input; the leak test — the value appears in exactly one place, the standard input of one call, and in no argument list, environment, log line, event, ledger or evidence
- [ ] T035 The exact-argument-list test and the deny-list of `contracts/worker-cli.md` §2
- [ ] T036 `list`, `remove`, `removeInstance`, `wait`, `job`, `sweep`; inventory with the owner's guests reported as unrecognised and untouched
- [ ] T037 The real loop with this method and the container method together (as `worker/two-offerings.test.ts` does with the stand-in): both started, the machine's maximum across both, a restart adopts a running guest, a sleep reconciles
- [ ] T038 [P] `protocol/host-lifecycle/` vectors for the offering's report and its declines

## Increment D — The owner's commands, documents, workflows

- [ ] T040 `limit --offering <key>`, `macos image`, `check --probe`, `check --macos-image`; CLI tests
- [ ] T041 [P] `docs/macos-jobs.md`: what the owner installs and accepts, the image and its update routine, labels and `macos-latest`, the warning for a Mac with both kinds, sleep, what is not covered (signing, caches)
- [ ] T042 [P] `docs/proof-workflow/running-man-macos.yml` and `running-man-macos-isolation.yml`
- [ ] T043 `docs/hosts.md`, `docs/mac-worker.md`, `docs/capacity.md` updated; docs test green
- [ ] T044 File the issues of [research R14](./research.md)

## Increment E — Live acceptance and polish

- [ ] T050 [quickstart.md](./quickstart.md) section C, C-01 to C-15, with redacted evidence saved and [evidence/README.md](./evidence/README.md) filled
- [ ] T051 Replace the provisional constants (launch ticket, reserve) by the measured ones, with a test for each
- [ ] T052 `bun scripts/scan-evidence.ts specs/*/evidence` clean
- [ ] T053 Release note: first paragraph says what a Mac with both kinds changes for a workflow that names only the host's label
