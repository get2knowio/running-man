# Implementation Plan: Recover after Mac Sleep and Qualify the Installation

**Branch**: `claude/running-man-specs-02-04` (feature directory `004-sleep-recovery-qualification`) | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

## Summary

Features 002 and 003 assume a Mac that stays awake, an engine and a server that stay up, and a worker started by hand. This feature makes the single-Mac MVP survive the ordinary interruptions and then proves it. On the server: a **launch gate** that stays closed after a server start, a new worker session or a loss of contact until the Mac has **reconciled** — reported what it measurably has and removed exactly what the server, applying one written **ownership rule**, told it to; busy runners that are never withdrawn on the strength of silence; an explicit **interrupted job** with a link and no rerun; immediate **revocation**; and a **hold** that stops retries when a check fails for a reason retrying cannot fix. On the Mac: bounded back-off, sleep detection, a journal so no outcome is lost, adoption of surviving containers instead of removing them, a preflight re-check of native ARM64, a per-user **login service** (issue #14) and the host token in the **Keychain** (issue #13). Around both: one operator guide from clean install to removal, a qualification procedure that needs one Mac and nothing else, a representative ARM64 build, and a report template in which every live row starts **PENDING** (issue #16 is settled by the same run).

The server stays a single standalone container with no container-engine access and no dependency on Hola. The reference Docker Compose installation is what is qualified; the Hola recipe is an optional extra check.

**Dependencies that are not yet proven or built**: 002 is implemented with live validation pending. **003 is not implemented**; this plan is written against 003's design documents and its tasks begin by requiring 003 to be complete and green ([research.md](./research.md) R0).

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, worker, shared); React 19 + Vite (frontend) — unchanged

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. No new runtime dependencies. On the Mac, three programs that ship with macOS are invoked: `security`, `launchctl`, `id`.

**Storage**: the existing SQLite file under `DATA_DIR`; migration 4 (`PRAGMA user_version` 3 → 4, on top of 003's migration 3). Worker: `journal.json` and `service.json` beside `worker.json`; the host token in the login Keychain; a LaunchAgent plist; a rotated log under `~/Library/Logs/running-man/`.

**Testing**: `bun test` (server, worker, shared, integration); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint (frontend). Dependencies injected (`GitHubPort`, `CommandRunner`, `Clock`); no `mock.module`. New: a credential scan over saved evidence (`scripts/scan-evidence.ts`) in CI.

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64` (in the single-machine qualification profile it runs as `linux/arm64` in the Mac's own engine). Worker — macOS on Apple Silicon. Job runners — `linux/arm64` containers on the Mac.

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged)

**Performance Goals**: Mac shown offline < 90 s after its last contact (SC-007); back in contact < 60 s after wake with network (SC-001); pool correct < 2–3 min after wake (SC-001, SC-002); interrupted job shown < 2 min after the Mac reports (SC-004); revoked Mac's idle runners gone from GitHub < 1 min (SC-009); worker reconnect attempts never closer than 1 s nor further apart than 30 s; a held pool makes 0 launch attempts; GitHub API use stays within 003's budget (one listing per tick; reconciliation adds one listing per reconnect)

**Constraints**: server never touches a container engine; long-lived GitHub credentials never leave the server; JIT configs never stored, logged or on a command line — and neither is the host token on a command line; architecture established by measurement and re-evaluated by the server, now also at reconnect; nothing removed that fails the ownership rule; nothing launched before reconciliation; nothing reported as stopped on the strength of silence; no job ever resubmitted; no change to the Mac's power behaviour; no dependency on Hola; qualification needs no second host, public ingress or cloud

**Scale/Scope**: 1 operator, 1 repository, 1 paired Mac, 1 pool, 1–8 concurrent runners; contact episodes and reconciliations kept indefinitely for now (twenty shown)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so the project has ratified no principles and there are no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The working rules 002 and 003 adopted continue: every functional requirement that can be tested without live hardware gets an automated test; dependencies are injected rather than module-mocked; deferred work becomes GitHub issues, not inline TODOs. The hard rules in `CLAUDE.md` are treated as gates and are met:

| Rule | How this design meets it |
| --- | --- |
| No built-in dependency on Hola | FR-001, FR-049. No source file names Hola; the qualified installation is the Compose one; Hola is profile X, optional |
| The server never talks to a container engine | Reconciliation is the Mac reporting and the Mac removing. Revocation withdraws registrations only and shows containers as unconfirmed |
| Long-lived credentials stay on the server; the JIT config is never stored, logged or on a command line | Journal, service log, reconcile bodies and evidence carry no launch configuration (worker-api); the host token additionally never reaches an argv ([research.md](./research.md) R12) |
| Architecture by measurement, never labels or names | Reconnect and preflight send measured facts that the server evaluates with the same pure functions as a claim (R10). Ownership likewise never rests on a name or label (R3) |
| Deferred work becomes issues | R18 and task T069; #13 and #14 are delivered, #16 is settled by the live run, #15 stays in its own repository |
| `specs/001-*` historical only | Untouched; `specs/002-*` and `specs/003-*` are not edited either |

## Project Structure

### Documentation (this feature)

```text
specs/004-sleep-recovery-qualification/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── ownership.md           # the ownership rule and the reconciliation decision table
│   ├── operator-api.md        # changes relative to 002 + 003
│   ├── worker-api.md          # changes relative to 002 + 003
│   └── worker-cli.md          # changes relative to 002 + 003
├── checklists/requirements.md
├── evidence/
│   ├── README.md              # NOT YET QUALIFIED
│   └── qualification-report.md   # template; every live row PENDING
└── tasks.md                   # created by /speckit-tasks
```

Environment variables are unchanged; `specs/002-first-arm64-job/contracts/env.md` remains the contract.

### Source Code (repository root)

Files marked *(003)* do not exist yet; they are created by feature 003 and extended here.

```text
shared/                          # pure, imported by server, worker and frontend
├── reconcile.ts                 # NEW: ownership predicates; decide(records, inventory, listing) -> decisions   (+ .test.ts)
├── recovery.ts                  # NEW: timing constants; reconnect back-off; failure classes; hold rules         (+ .test.ts)
├── scrub.ts                     # NEW: scrubText moved from src/db/events.ts so the worker can use it           (+ .test.ts)
├── verification.ts              # EXTEND: export evaluateHost() beside 003's evaluateEngine()
├── capacity.ts          (003)   # EXTEND: planCapacity takes the launch gate and the hold; returns launch 0 under either
├── display.ts           (003)   # EXTEND: statuses reconciling / needs_action; agreement(); counts(); episode sentences
├── reasons.ts           (003)   # EXTEND: failure class and recovery action per code
├── protocol.ts                  # EXTEND: sessionId; resync / check; reconcile + result + checks bodies; parsers
└── snapshot.ts                  # EXTEND: versions, reconcile, lastCheck, hold, desired/confirmed, counts, episodes, unrecognised

src/                             # server
├── db/schema.ts                 # EXTEND: migration 4
├── db/host-events.ts            # NEW: host_events append / list; contact episodes                               (+ .test.ts)
├── db/reconciliations.ts        # NEW                                                                             (+ .test.ts)
├── db/hosts.ts                  # EXTEND: reconcile state, contact_lost_at, last_check, revoke reason, revoked token hash
├── db/runners.ts                # EXTEND: interruption columns, adopted_at, last_confirmed_at
├── db/capacity.ts       (003)   # EXTEND: hold columns and accessors
├── db/events.ts                 # EXTEND: new runner event types and security kinds; scrubText re-exported from shared
├── github/client.ts, fake.ts    # EXTEND: fake holds foreign registrations and can go unreachable; port surface test
├── core/reconcile.ts            # NEW: begin / complete a reconciliation; applies decisions; launch gate          (+ .test.ts)
├── core/interrupted.ts          # NEW: markInterrupted, job lookup after a gap                                    (+ .test.ts)
├── core/revoke.ts               # NEW: revoke use-case and background withdrawal                                  (+ .test.ts)
├── core/hold.ts                 # NEW: set / clear holds from failures, checks and access                         (+ .test.ts)
├── core/preflight.ts            # NEW: request, store and evaluate checks; image-change event                     (+ .test.ts)
├── core/reconciler.ts           # CHANGE: offline rules (busy never; idle at 10 min); contact_lost_at; boot sets required
├── core/lifecycle.ts            # CHANGE: every job-loss path calls markInterrupted; null exit code
├── core/claim.ts                # CHANGE: gate check; post-mint "still the paired host" check
├── core/dispatch.ts             # CHANGE: resync first; check before start; nothing else while reconciling
├── core/capacity.ts     (003)   # CHANGE: control step honours gate and hold; failure counting by code
├── core/snapshot.ts             # EXTEND
├── core/evidence.ts             # EXTEND: qualification export
├── routes/api.ts                # EXTEND: POST /api/host/revoke, POST /api/capacity/retry, GET /api/evidence/qualification
├── routes/worker.ts             # EXTEND: POST /reconcile, /reconcile/:id/result, /checks; sessionId on poll and claim
└── server.ts                    # CHANGE: mark hosts reconcile-required at start; server_started event

worker/
├── backoff.ts                   # NEW: reconnect back-off with jitter                                             (+ .test.ts)
├── wake.ts                      # NEW: wall-versus-monotonic sleep detector (injected clocks)                     (+ .test.ts)
├── journal.ts                   # NEW: persisted undelivered outcomes                                             (+ .test.ts)
├── keychain.ts                  # NEW: store / read / delete via `security`                                       (+ .test.ts)
├── service.ts                   # NEW: LaunchAgent plist, launchctl wrappers, log rotation                        (+ .test.ts)
├── cleanup.ts                   # NEW: the local `cleanup` command                                                (+ .test.ts)
├── exec.ts                      # EXTEND: optional stdin
├── state.ts                     # CHANGE: tokenStore; token resolved through the Keychain; migration
├── docker.ts                    # EXTEND: wait; host label; full inventory; removal by id only
├── facts.ts                     # EXTEND: export measureImageId for change detection
├── loop.ts                      # CHANGE: reconcile at start and on triggers; adoption; journal; back-off; preflight; no removeOrphans
├── main.ts                      # EXTEND: service …, cleanup, pair --token-store; status
└── testing.ts                   # EXTEND: FakeMac learns wait, security, launchctl, sleep

tests/integration/
├── recovery.test.ts             # NEW: the sequences of FR-055
└── security.test.ts             # NEW: replay, cross-channel, revocation

scripts/scan-evidence.ts         # NEW: fails on credential-shaped content in a folder                            (+ .test.ts)

frontend/src/
├── components/RecoveryCard.tsx      # NEW: contact episodes, reconciling state, unrecognised items   (+ .test.tsx)
├── components/CountsPanel.tsx       # NEW: records / GitHub / Mac with times                         (+ .test.tsx)
├── components/RevokeDialog.tsx      # NEW                                                            (+ .test.tsx)
├── components/CapacityCard.tsx (003)# EXTEND: desired versus confirmed; needs-action hold with Retry now
├── components/RunnerList.tsx   (003)# EXTEND: job-interrupted badge and link; last confirmed time
├── components/HostCard.tsx          # EXTEND: versions and mismatch; last check; Unpair versus Revoke
└── pages/RunnerRecord.tsx           # EXTEND: interruption, adoption

docs/
├── operator-guide.md            # NEW: the one guide (FR-048)
├── qualification.md             # NEW: quickstart section B as an operator procedure
├── recovery.md                  # NEW: what happens on sleep, engine stop, server restart; ownership; holds
├── proof-workflow/running-man-build.yml, proof-workflow/sample/   # NEW: representative ARM64 build
├── proof-workflow/running-man-fail.yml                            # NEW: a job that fails by itself (Q-17)
├── deploy/standalone.md         # UPDATE: single-machine profile; removal
├── mac-worker.md                # UPDATE: service, Keychain, cleanup; remove "Not yet"
└── deploy/hola.md               # UPDATE: one line — optional profile X of the qualification
deploy/compose.single-machine.yaml   # NEW: override for the server in the Mac's own engine
README.md, SECURITY.md           # UPDATE: status line ("not yet qualified"); Keychain row; revocation; ownership
.github/workflows/test.yml       # UPDATE: run the evidence scan
package.json                     # version 0.4.0
```

**Structure Decision**: Keep the layout of 002 and 003. The two decisions that must never be wrong — *what may be removed* (`shared/reconcile.ts`) and *whether anything may be launched* (the gate and hold inputs to 003's `planCapacity`) — are pure functions in `shared/`, tested as tables, and the ownership rule is a contract of its own so that a reviewer can check behaviour against one page. I/O stays where it is: SQLite and GitHub in `src/`, Docker and macOS tools in `worker/`.

## Design Notes

- **A closed gate is the default.** After a server start, a new worker session or a loss of contact, nothing is launched and no claim is accepted until a reconciliation for that session completes ([research.md](./research.md) R4). Duplicates are prevented by not deciding on stale records, not by cleaning up afterwards.
- **The Mac measures, the server decides, the Mac acts.** The worker no longer removes anything on its own judgement at start-up; it removes what a decision names, found through the label, by id (R3, R7).
- **Ownership needs a server record** — always. Names and labels only nominate candidates ([contracts/ownership.md](./contracts/ownership.md)).
- **Silence ends nothing that might be running a job** (R5). Idle registrations are withdrawn after 10 minutes offline; containers stay "unconfirmed" and keep their slots (003 R4) until the Mac reports.
- **Interrupted is a fact about a job, not a runner state** (R6), set in one function from every loss path, and never followed by any write to GitHub's runs.
- **Revoke is independent of the Mac** (R8): one transaction closes the credential, the pool and unclaimed launches; withdrawal follows in the background.
- **A hold is saved state** on 003's capacity row, with a cause and a recovery action; it ends on a person's click or on the failed condition changing (R9).
- **No outcome is lost**: the worker journals what it must tell the server and delivers it inside the next reconciliation (R2).
- **The service is a per-user LaunchAgent and the token is in the login Keychain** (R11, R12); both are driven through macOS's own tools via the injected `CommandRunner`, so both are tested without a Mac — and both are marked for live confirmation.
- **Secrets**: nothing new is secret on the server. On the Mac the token leaves the file. The JIT config still exists only in one HTTP response and one child-process environment.
- **Migration 4 is additive** and leaves the paired host "reconcile required", so an upgrade starts nothing until an updated worker reports.

## What this changes in 002 and 003

Listed in full in [research.md](./research.md) R16. In short: 002's two-minute `host_lost` rule for an out-of-contact Mac, its remove-everything-at-start behaviour, its token file and its hand-started-only worker; 003's retry-forever back-off (003 FR-020), its "unpair only when drained" as the *only* way to end a pairing (003 FR-035 stays for Unpair), and its compatibility with older workers. `specs/002-*` and `specs/003-*` are not edited.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| 003 is not implemented; this design leans on its tables, control step and inventory | Stated in spec, plan, research R0 and tasks. T001 and T002 stop the work if 003 is not complete and green. Every reliance cites a 003 document section, so a change there is traceable here. |
| 002's launch path and 003's retirement have never run on a real Mac | The qualification run does them first (Q-04, Q-05, Q-07). A finding lands in the owning feature's code. |
| Sleep detection by clock comparison does not work as assumed | Fallback that needs no second clock (timer fired late), R2. Even with no detection at all, the poll times out within 45 s and the server's `resync` forces reconciliation — recovery is slower, not wrong. Live: Q-08. |
| GitHub's behaviour toward a silent busy runner is unknown | The design does not depend on a number: it waits for GitHub's own verdict or the Mac's return. Q-10 and Q-11 record what happens; either outcome of Q-11 is acceptable if shown truthfully. |
| Adoption after a worker crash fails on some engine (container dies with the client, or `docker wait` behaves differently) | Then the container is absent at reconciliation and the job is reported interrupted — the truthful outcome. Live: Q-14. |
| A reconciliation never completes (a removal keeps failing; GitHub stays unreachable) | A failed removal does not keep the gate closed — the runner holds its slot and shows "needs cleanup" (003). `waiting_for_github` is shown with its reason. Existing runners are never disturbed by a closed gate. |
| The ownership rule is too strict and leaves real leftovers (database restored from backup) | Intended: shown as unrecognised with the manual command; `running-man-worker cleanup` removes them on the owner's say-so. Recovery after restore is out of scope. |
| A hold stops a pool that would have recovered | Only non-transient codes hold after 3; transient ones get 10 attempts over ~40 minutes. The hold clears by itself when the condition changes, and **Retry now** is one click. |
| Revocation leaves a job's registration listed while GitHub considers it busy | Shown under outstanding with a link, retried every minute; the credential is already dead, so nothing new can start. |
| `launchctl` / `security` details differ across macOS versions | Wrapped behind small modules with recorded-output tests; marked verify-in-implementation; Q-03 and Q-24 confirm; the by-hand `run` and `--token-store file` remain as documented fallbacks. |
| The Keychain is presented as stronger than it is | Research R12, the guide and `SECURITY.md` state exactly what it does and does not protect. |
| An older worker silently stops receiving work after the upgrade | The dashboard says the worker must be updated and shows both versions (FR-047); the guide's upgrade chapter says to update both together. |
| Single-machine profile makes "engine restart" also a server restart | Recorded as a combined check; the pure cases are covered by simulation (S-06) and optionally by profile H. |
| Live qualification cannot run in CI | Deterministic integration tests with fakes + written procedure + a report whose live rows start PENDING and whose summary cannot say "qualified" without them. |

## Complexity Tracking

No constitution violations to justify.
