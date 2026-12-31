# Tasks: Activity Graphs

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

`[x]` done in 0.9.0 · `[ ]` not done. Tests are written with injected readers, the harness's clock and the in-memory GitHub; none mocks a module or sleeps.

## Phase 1: Wire and parsing

- [x] T001 Wire types, constants, tiers and windows in `shared/activity.ts`
- [x] T002 `parseActivity`: untrusted input, bounds, clamping, newest 32 (`shared/activity.test.ts`)
- [x] T003 `PollRequest.activity`, `ParsedPoll.activity` in `shared/protocol.ts`

## Phase 2: Worker (US2)

- [x] T004 Linux readers and parsers: `/proc/stat`, `/proc/meminfo`, `statfs` of the engine's data directory (`worker/activity.ts`; fixtures captured on a Linux machine in `worker/testdata/`)
- [x] T005 macOS readers and parsers: CPU tick counters, `vm_stat` (fixture in the documented format with invented counts — not a capture)
- [x] T006 CPU share between two readings; none across a sleep or for the first
- [x] T007 The sampler: 15 s, buffer of 32, forgotten only when accepted (`worker/activity.test.ts`)
- [x] T008 The engine's size from the `docker info` already made (`worker/facts.ts`, `worker/loop.ts`)
- [x] T009 The block on the poll; accepted on a successful answer (`worker/loop.ts`, `worker/activity-run.test.ts`)
- [x] T010 `running-man-worker activity [--json]` (`worker/main.ts`); usage text; the macOS transcript comparison lists the new usage line
- [x] T011 Compared with `top` and `free` on a real Linux machine (results in [evidence/README.md](./evidence/README.md))

## Phase 3: Server (US1, US3, US4, US5)

- [x] T012 Migration 10 (`src/db/schema.ts`, `src/db/schema.test.ts`)
- [x] T013 Upserts into three tiers, facts, listing, pruning (`src/db/activity.ts`)
- [x] T014 Record a report: placed by the server's clock, spaced, once (`src/core/activity.ts`)
- [x] T015 Record the server's own view once per 15 s from the reconciler, fenced (`src/core/reconciler.ts`)
- [x] T016 Waiting jobs, known or unknown
- [x] T017 `GET /api/activity` with `window` and `after` (`src/routes/api.ts`)
- [x] T018 Integration tests: placement, resend once, garbage refused quietly, another host untouched, no bus publish, gaps not zero, averages and peaks, bound of 941 rows, revoked host pruned, validation and 401, the tail, nothing secret in the view (`tests/integration/activity.test.ts`)

## Phase 4: Release 0.9.0 (US6)

- [x] T019 Version 0.9.0 (`package.json`, `scripts/install.sh`, version tests; update-test fixture versions moved to 0.10.x)
- [x] T020 Upgrade tests: 0.8.2 → 0.9.0, migration 10, an older worker served and shown as not reporting, either order (`tests/integration/upgrade.test.ts`)
- [x] T021 `docs/activity.md`; upgrade notes in `docs/operator-guide.md` and `docs/deploy/standalone.md`
- [x] T022 Measured: record size and write cost for 10 hosts; view sizes; bundle cost of the chart-library candidates (research.md)

## Phase 5: Mock-up (US7)

- [x] T023 One static, self-contained page with three layouts (A lanes, B stack + heat strips, C headlines), 1 h / 24 h / 7 d, hover/touch/keyboard readout, table view, "not reported", "out of contact", empty record; screenshots at 1440 px and 390 px. Delivered to the owner outside the repository.
- [x] T024 The owner asked for full-width charts with a host selector and a pop-up with per-host numbers: layout D added to the mock-up as the default, A–C kept as earlier options; `fleet.busyPeak` added to the record for it
- [x] T024a The owner confirmed layout D: "I like the look of the mockups!" (2026-12-29)

## Phase 6: The panel (US1, US2, US4)

- [x] T025 Layout D in `frontend/src/components/ActivityPanel.tsx` with its arithmetic in `activityModel.ts`, hand-written SVG: selector, four charts on one time axis, pop-up (FR-021 to FR-030)
- [x] T026 Fetch on open and on window change; the tail every 15 s while the page and the panel are visible; the drawing held between answers
- [x] T027 "Not reported", "out of contact" (hatched), empty record; the Mac caveat in words
- [x] T028 Hover, touch (pin, drag, second tap releases), keyboard; table twin; collapsed state, window and selection remembered; selection and window in the address
- [x] T029 Browser checks at 390 px and 1440 px against the real server with stand-in hosts; bundle delta recorded in evidence/README.md
- [x] T029a Jobs waiting counted across every served repository of every account: already so; a test added (`tests/integration/activity.test.ts`)
- [x] T029b Runners table "For" column: `jobFrom` on the snapshot's runner (repository, workflow, address — only from what the server already holds); the runner's page, Recent runners, phone (`tests/integration/runner-job-from.test.ts`, `frontend/src/components/RunnerFor.test.tsx`)
- [x] T029c Found while measuring how soon a group runner's job is known: only the first repository of a group was searched on the pass a runner turned busy; fixed in `src/core/reconciler.ts`, with a test that fails without it
- [x] T029e Slots are what a host is asked to keep (its offerings' effective capacity), not its maximum nor a count of its runners; the pool's slots count hosts in contact. The room's edge in the runners chart is drawn there, so a replaced runner leaves it flat and a host going quiet, a drain or a lowered target is a step (`src/core/activity.ts`, `src/core/offerings.ts`, `activityModel.ts`; tests in `tests/integration/activity.test.ts` and `activityModel.test.ts`)
- [x] T029f Review of the pull request: storing a report is fenced on the poll; a future newest-sample mark is ignored and points ahead of now pruned; each read of the machine has a 10 s limit; the group search is bounded (above); the pool's sums survive unpairing; the panel asks one question at a time and backs off on failures; a job link must be an https page of github.com; the newest 128 entries of a report are read
- [x] T029d The stand-in service of the worker's lifecycle tests answered before its first report was written, so a later removal could race it (`worker/lifecycle/remove.test.ts` failed now and then); it now finishes first, with a test

## Phase 7: Live validation — LIVE VALIDATION PENDING

- [ ] T030 A real Mac: CPU share and memory against Activity Monitor, idle and under a job — **Reconciled 2026-12-31:** live validation: #136
- [ ] T031 Sampling cost on the smallest host — **Reconciled 2026-12-31:** live validation: #136
- [ ] T032 A 0.9.0 worker against a 0.8.2 server — **Reconciled 2026-12-31:** live validation: #136
- [ ] T033 A week of record on the real fleet: size, and that the 7-day view reads as the week felt — **Reconciled 2026-12-31:** live validation: #136

## As built (0.9.0)

- The panel is layout D as mocked up. Differences from the mock-up are listed in evidence/README.md.
- Disk and the engine's size are measured and kept; the engine's size and, on Linux, the engine disk are stated in the one-host facts line. Disk is not charted.
- The fleet's `waiting` reuses the job observer's list over every served repository; it adds no request to GitHub. It moves in steps of the observer's pace (about a minute) and reads "not known" while any repository has not been looked at recently.
- The runners table's "For" column reads the runner's own record and the job observer's; the job's *name* is not kept anywhere, so the cell shows the workflow, not the job.
- How soon a busy runner's job is known. A repository's runner — the repository at once, the job's address within the reconciler pass that sees it busy (5 s, up to 20 s when that place was searched in the last 15 s), the workflow's name at the job observer's next look. A group's runner — its job is looked for in at most 3 of the group's repositories a pass, those the job observer saw a queued or running job in first, a different lot each pass until all have had a turn, and no further once found. Searches of a repository and the server's time to find, simulated (`tests/integration/group-job-search.test.ts`):

  | Repositories in the group | Job in the first | Job in the last, not yet seen by the observer | Busy, job never listed, 5 min |
  | --- | --- | --- | --- |
  | 1 | 1 search, 5 s | 1 search, 5 s | 20 searches |
  | 3 | 1 search, 5 s | 3 searches, 5 s | 21 searches |
  | 10 | 1 search, 5 s | 10 searches, 50 s | 26 searches |

  A job in a repository the observer has seen a queued or running job in is found by the first search whatever the group's size. A runner the server withdrew while idle is not looked for at all.

## Deferred work (to be filed as GitHub issues, never as TODOs)

1. **Per-runner CPU and memory.** Read each runner container's cgroup (`cpu.stat`, `memory.current`) on Linux hosts with a local engine; decide what a Mac can honestly offer. Needs a host with an engine to test against. — #216
2. **Measure the cost of `docker stats`** on a small host before ever considering it as the Mac's source of per-runner figures. — #216
3. **The draft native worker must send the `activity` block**, or say in its own documents that its hosts read "not reported". — #152 (the Rust worker app is parked)
4. **Live validation rows** of evidence/README.md (phase 7), including the panel on a real fleet. — #136
5. **Disk in the panel**: a "low space" mark per host is probably more use than a chart. — #213
6. **Renumber the migration** if the other feature that plans a migration 10 lands first. — moot: this feature took stored-data change 10 (release 0.9.0)
7. **Keep the job's name** (a column on the job observer's record; GitHub's job list already carries it) so the "For" cell can say workflow and job. — #209
8. **Jobs waiting reads "not known" while the job observer is behind** — during a burst, when it is most wanted — and moves in one-minute steps. Consider showing the last known count with its age. — #210
9. **The panel's JavaScript is 10.5 kB gzip against a 10 kB target** (SC-008). Either accept it or load the panel apart from the rest. — #161 — decided by the owner, 2026-12-31: 10.5 kB is accepted and the target changes
10. **The charts are `role="img"` elements that take arrow keys.** It works with the live region, but a more fitting role should be tried with a screen reader. — #224
11. **The runners table scrolls sideways on a phone**, as it did before this feature; the "For" column did not change that, but the table deserves a phone layout of its own. — #218

## Notes

- The page header, the cloud runners card, availability, budgets and spend are untouched: a separate design is looking at the whole-landscape dashboard.
- Names of real repositories, organisations, people and hosts appear nowhere in this directory, the tests or the mock-up.
