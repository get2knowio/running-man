# Implementation Plan: Control Mac Runner Capacity from the Dashboard

**Branch**: `claude/running-man-specs-02-04` (feature directory `003-mac-capacity-control`) | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

## Summary

Feature 002 runs one verified, disposable, native Linux ARM64 runner on the paired Mac per click. This feature replaces the click with a saved **desired capacity** and a control step that keeps that many runners ready: it launches runners through 002's unchanged verify → claim → run → clean-up path until the pool is full, replaces each one that ends, retires idle ones first when the number goes down, and on **Drain** withdraws listeners without abandoning an accepted job. The Mac owner's **local maximum** is set on the Mac, reported on every poll, enforced by the server and — independently — by the worker. The server stays a single standalone container with no container-engine access and no dependency on Hola; the worker learns to run several isolated runners at once and to report what it actually has. "Drained" is shown only after GitHub and a fresh report from the Mac both confirm it.

**Dependency that is not yet proven**: 002 is implemented and test-covered, but its live validation on a real Mac is pending. This plan reuses that launch path as designed ([research.md](./research.md) R0) and marks its own live acceptance as pending.

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, worker, shared); React 19 + Vite (frontend) — unchanged from 002

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. No new runtime dependencies.

**Storage**: the existing SQLite file under `DATA_DIR`; migration 3 (`PRAGMA user_version` 2 → 3). Worker: one new private file `~/.config/running-man/limits.json`.

**Testing**: `bun test` (server, worker, shared, integration); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint (frontend). Dependencies injected (`GitHubPort`, `CommandRunner`, `Clock`); no `mock.module`.

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64`. Worker — macOS on Apple Silicon. Job runners — `linux/arm64` containers on the Mac.

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged)

**Performance Goals**: replacement runner available in GitHub < 2 min after a runner ends, image present (SC-003); idle runner gone < 1 min after a reduction or drain (SC-004, SC-010); Mac shown offline < 90 s after contact stops (SC-008); dashboard reflects changes within ~5 s; ≤ ~1,000 GitHub API calls per hour with a full pool

**Constraints**: server never touches a container engine; long-lived GitHub credentials never leave the server; JIT configs never stored, logged or on a command line; architecture and engine availability established by measurement and re-evaluated by the server; no dependency on Hola; desired state survives restarts; never more runners than `min(target, local maximum)`; nothing reported as stopped on the strength of silence

**Scale/Scope**: 1 operator, 1 repository, 1 paired Mac, 1 pool, 1–8 concurrent runners; runner history kept indefinitely for now

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so the project has ratified no principles and there are no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The working rules 002 adopted continue: every functional requirement that can be tested without live hardware gets an automated test; dependencies are injected rather than module-mocked; deferred work becomes GitHub issues, not inline TODOs. The hard rules in `CLAUDE.md` are treated as gates and are met: no Hola dependency (FR-001); only the worker runs Docker (FR-005); credentials stay on the server and the JIT config is never stored (FR-005); architecture by measurement (FR-004, FR-028); `specs/001-*` untouched.

## Project Structure

### Documentation (this feature)

```text
specs/003-mac-capacity-control/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── operator-api.md        # changes relative to 002
│   ├── worker-api.md          # changes relative to 002
│   └── worker-cli.md          # changes relative to 002
├── checklists/requirements.md
├── evidence/
│   └── README.md              # LIVE VALIDATION PENDING for every step of quickstart B
└── tasks.md                   # created by /speckit-tasks
```

Environment variables are unchanged; `specs/002-first-arm64-job/contracts/env.md` remains the contract.

### Source Code (repository root)

```text
shared/                          # pure, imported by server, worker and frontend
├── capacity.ts                  # NEW: planCapacity(input) -> { launch, retire[], lowerTargetTo? }; limits; back-off  (+ .test.ts)
├── display.ts                   # NEW: poolStatus(), runnerDisplay(), runner outcome vs job result               (+ .test.ts)
├── reasons.ts                   # NEW: failure code -> "what to do"                                               (+ .test.ts)
├── verification.ts              # EXTEND: export evaluateEngine() from the existing engine checks
├── protocol.ts                  # EXTEND: poll fields, `retire` command, `declined` / `retire_declined` reports
└── snapshot.ts                  # CHANGE: capacity, runners[], host additions; activeRunner removed

src/                             # server
├── db/schema.ts                 # EXTEND: migration 3
├── db/capacity.ts               # NEW: capacity row + capacity_events                                             (+ .test.ts)
├── db/runners.ts                # CHANGE: listActiveRunners / listSlotRunners replace getActiveRunner; new columns
├── db/hosts.ts                  # EXTEND: recordHostReport (max_runners, engine, inventory)
├── db/settings.ts               # CHANGE: guard = pool not enabled AND no slot occupied
├── db/events.ts                 # EXTEND: new runner event types
├── github/client.ts, fake.ts    # EXTEND: listRunners, retireIdleRunner, findJobsForRunners
├── core/capacity.ts             # NEW: setDesired (PUT), control step (launch / retire / lower / confirm drain)   (+ .test.ts)
├── core/start.ts                # CHANGE: startRunner -> launchRunner(cause); stop / retry-cleanup kept
├── core/lifecycle.ts            # EXTEND: retirement branch, declined, retire_declined, exit code
├── core/dispatch.ts             # CHANGE: commands derived from columns, per runner; `retire`
├── core/reconciler.ts           # CHANGE: all runners from one listing; capacity step; kick()
├── core/context.ts              # CHANGE: in-memory command queue removed (resend throttle only)
├── core/snapshot.ts             # CHANGE: new snapshot
├── core/evidence.ts             # EXTEND: pool evidence
├── routes/api.ts                # CHANGE: PUT /api/capacity, GET /api/capacity/evidence; POST /api/runners removed
└── routes/worker.ts             # EXTEND: poll fields, new report bodies

worker/
├── limits.ts                    # NEW: read / write limits.json                                                   (+ .test.ts)
├── main.ts                      # EXTEND: `limit` command; status
├── loop.ts                      # CHANGE: map of launches; limit enforcement; inventory; retire guard; engine report
├── docker.ts                    # EXTEND: network create / rm / ls, top; --network on the runner
└── facts.ts                     # EXTEND: export measureEngine for the periodic report

tests/integration/
├── e2e.test.ts                  # CHANGE: single-shot cases rewritten for the pool
└── capacity.test.ts             # NEW: in-process two-slot script

frontend/src/
├── components/CapacityCard.tsx  # NEW   (+ .test.tsx)
├── components/RunnerList.tsx    # NEW   (+ .test.tsx)
├── components/HostCard.tsx      # EXTEND: architecture, engine, local maximum
├── components/StatusBadge.tsx, runnerState.ts   # CHANGE: display states come from the snapshot
├── components/RunnerCard.tsx    # REMOVE (+ its test)
├── pages/Dashboard.tsx          # CHANGE
├── pages/RunnerRecord.tsx       # EXTEND: cause, retirement, process exit, job result
└── pages/Settings.tsx           # CHANGE: "drain first" explanation

docs/
├── capacity.md                  # NEW: Start / capacity / Drain / Resume, states, the local maximum
├── two-slot-test.md             # NEW: quickstart section B as an operator procedure
├── proof-workflow/running-man-long.yml   # NEW: long-running manual workflow
├── mac-worker.md, negative-test.md       # UPDATE: no more "Start one runner"; `limit`
└── deploy/*.md                  # unchanged
README.md, SECURITY.md           # UPDATE
```

**Structure Decision**: Keep 002's layout. The two things that define behaviour — *what should exist* (`planCapacity`) and *what the operator is told* (`poolStatus`, `runnerDisplay`) — are pure functions in `shared/`, so the rules in the spec are tested as tables and the same code feeds the server's snapshot and the frontend's types. I/O stays where it already is: SQLite and GitHub in `src/`, Docker in `worker/`.

## Design Notes

- **Declarative desired state**: one idempotent `PUT /api/capacity`; no operator route creates a runner. The control step is the only caller of `launchRunner` (research R1).
- **The limit has one owner**: `limits.json` on the Mac. The server stores the last report and may only refuse or lower; the worker refuses on its own before `claim`, so a refused start never reaches GitHub (R3).
- **A slot is released by confirmation, not by a state name**: an ended runner whose container is unconfirmed still counts (R4). This is what keeps "at most N" true through a lost Mac.
- **Retire = registration first, container second, two guards** (R5). Operator Stop keeps 002's blunt semantics and its confirmation for a busy runner.
- **Drained is a confirmed fact with a timestamp**, cleared the moment any of its four conditions stops holding (R6). Offline outranks every other pool status.
- **No command queue**: what the Mac should do is recomputed from rows on each poll; only a resend throttle is in memory (R7).
- **One GitHub listing per tick** drives every runner's state and the drain confirmation (R10).
- **Per-runner network** on the Mac; no mounts, no socket, no credentials beyond the runner's own one-job configuration (R8). Whether the networks keep runners apart is measured by a probe and shown as a warning; it never limits capacity (R8, revised).
- **Migration 3 is additive plus one index drop**; the pool is created not enabled, so an upgrade starts nothing (data-model).
- **Secrets**: nothing new is secret. The JIT config still exists only in one HTTP response and one child-process environment.

## What this changes in 002

Listed in full in [research.md](./research.md) R13. In short: 002 FR-023 (Start one runner), FR-029 and SC-009 (no replacement, one at a time), the single-runner index, the single `activeRunner` in the snapshot, the one-launch worker loop and the in-memory command queue are superseded. 002's verification, claim, trust-boundary, credential and cleanup requirements are unchanged and relied on. `specs/002-first-arm64-job/` itself is not edited.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| 002's launch path has never run on a real Mac | Stated in spec, research R0 and evidence. This feature's live run is sequenced after 002's. Nothing in this plan re-implements that path, so a fix found live lands in one place. |
| GitHub's answer to deleting a busy runner differs from what R5 assumes | Any answer other than "deleted" or "not found" is treated as "do not remove the container". The worker's own job check is a second, independent guard. Fake covers both; live step 8 and evidence table confirm. |
| The job process is not visible through `docker top` on some engine | "Cannot tell" means decline. Worst case a drain waits for an idle runner to be stopped by the operator, which the dashboard says. |
| Two bridge networks are not actually isolated on some engine | Live step 6 checks it explicitly; a failure is recorded and filed, not papered over. **Happened** in the first live run (evidence/README.md): the worker now measures it with every check and the operator is warned; nothing is limited. |
| Runaway launches (bad image, engine down) | Engine availability holds the fill; back-off with a 5-minute cap is persisted; a refused verification still makes no GitHub call (002). |
| GitHub API budget with a standing pool | One listing per tick, batched job correlation, no calls when drained (R10). |
| A lost Mac leaves capacity permanently "held" by unconfirmed containers | Intended and visible: the runner shows what is unconfirmed and offers Retry cleanup; when the worker returns its start-up orphan removal reports the truth. |
| Operator expects Stop on one runner to reduce capacity | The list says the pool is started and the runner will be replaced; documentation points to the capacity control and Drain. |
| Live acceptance cannot run in CI | Deterministic two-slot integration test with fakes + written procedure + pending markers. |

## Complexity Tracking

No constitution violations to justify.
