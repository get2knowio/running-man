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
- [ ] T024a **The owner confirms layout D and its details** (blocks phase 6)

## Phase 6: The panel (US1, US2, US4) — not started, by the owner's instruction

- [ ] T025 Component for layout D in `frontend/src/components/`, hand-written SVG: selector, four charts on one time axis, pop-up (FR-021 to FR-030)
- [ ] T026 Fetch on open and on window change; tail every 15 s while visible; hold the drawing between answers
- [ ] T027 "Not reported", "out of contact", empty record; the Mac caveat in words
- [ ] T028 Hover, touch, keyboard; table twin; collapsed state remembered
- [ ] T029 Browser checks at 390 px and 1440 px; bundle delta recorded against 401.83 kB / 117.99 kB gzip (JS) and 28.51 kB / 6.91 kB gzip (CSS)

## Phase 7: Live validation — LIVE VALIDATION PENDING

- [ ] T030 A real Mac: CPU share and memory against Activity Monitor, idle and under a job
- [ ] T031 Sampling cost on the smallest host
- [ ] T032 A 0.9.0 worker against a 0.8.2 server
- [ ] T033 A week of record on the real fleet: size, and that the 7-day view reads as the week felt

## As built (0.9.0)

- The panel is deliberately absent. Nothing in the product reads `/api/activity` yet; the dashboard's bundle is unchanged.
- Disk and the engine's size are measured and kept but have no place in any layout yet: they are **speculative** fields, cheap to carry, there so that the choice of layout does not need another worker release.
- The fleet's `waiting` reuses the job observer's list; it adds no request to GitHub.

## Deferred work (to be filed as GitHub issues, never as TODOs)

1. **The home-page activity panel**, in the layout the owner chooses from the mock-up (phase 6).
2. **Per-runner CPU and memory.** Read each runner container's cgroup (`cpu.stat`, `memory.current`) on Linux hosts with a local engine; decide what a Mac can honestly offer (the engine's API from inside the VM, or nothing). Needs a host with an engine to develop against. Additive: a `runners` array in the block, version stays 1 if optional.
3. **Measure the cost of `docker stats`** on a small host before ever considering it as the Mac's source of per-runner figures.
4. **The draft native worker must send the `activity` block**, or say in its own documents that its hosts read "not reported".
5. **Live validation rows** of evidence/README.md (phase 7).
6. **Disk in the panel**, once there is a layout: a "low space" mark per host is probably more use than a chart.
7. **Renumber the migration** if the other feature that plans a migration 10 lands first.

## Notes

- `frontend/` is untouched in 0.9.0.
- Names of real repositories, organisations, people and hosts appear nowhere in this directory, the tests or the mock-up.
