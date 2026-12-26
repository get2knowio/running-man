# Qualification Report: Running Man single-Mac ARM64 MVP

> **Summary: NOT YET QUALIFIED.** No qualification run has been carried out. Every live row below reads **PENDING**, except Q-07, which records one two-slot run as the operator reported it (not verified by us) and reads **FAILED** on isolation between runners. This file is the template the qualification run fills in ([quickstart.md](../quickstart.md) section B).

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on a real installation and **simulated** if it comes from the automated suite running against stand-ins. A simulated row never changes the status of a live one.

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Profile | PENDING (S = single machine — required; H = separate home server; X = Hola recipe) |
| Release tag (as published on GitHub) | PENDING |
| Server: version from `/health` | PENDING |
| Server: image digest deployed | PENDING |
| Worker: `running-man-worker --version` | PENDING |
| Worker: SHA-256 of the binary | PENDING |
| Server, worker and published tag are the same release | PENDING |
| Mac model and chip | PENDING |
| macOS version | PENDING |
| Container engine and version | PENDING |
| Runner image reference and image id | PENDING |
| GitHub App permissions as shown by GitHub | PENDING |
| Reverse proxy | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`. **G / D / R** are the counts of this pool's runners in GitHub, containers on the Mac, and runners on the dashboard after the check, each read independently.

| Id | Check | Expected | Actual | G / D / R | Job link (redacted) | Kind | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q-01 | Clean install of one tagged release (single machine), sign-in enforced | `/health` ok with the tag's version; dashboard refused without sign-in | — | — | — | live | **PENDING** | SC-015, SC-019 |
| Q-02 | GitHub App created, installed, repository selected | connected, runner access OK; permissions exactly as the guide lists | — | — | — | live | **PENDING** | FR-048 |
| Q-03 | Worker of the same tag paired and installed as a service; token in the Keychain | in contact with no terminal; versions equal; no token in any file | — | — | — | live | **PENDING** | SC-014, FR-047 |
| Q-04 | Smoke job (002 quickstart B) — issue #16 | proof workflow passes on the named runner: Linux / ARM64 / aarch64; counts equal | — | — | — | live | **PENDING** | 002 SC-001 |
| Q-05 | amd64-only image refused (002 quickstart C) — issue #16 | refused with the image reason; zero runners in GitHub | — | — | — | live | **PENDING** | 002 SC-004 |
| Q-06 | Representative trusted ARM64 build after the smoke job | native build and tests pass; AArch64 build product | — | — | — | live | **PENDING** | SC-016 |
| Q-07 | Two-slot behaviour (003 quickstart B, steps 1–13) | as 003's evidence table | **Reported by the operator, not verified by us** (2026-12-25, 0.4.0 from `6f8fef4`, OrbStack, server on the same Mac; details in 003 `evidence/README.md`). Steps 2–5 and 7–12 as expected; step 13 ended drained, done by freezing the worker (`SIGSTOP`/`SIGCONT`) instead of Wi-Fi off. **Step 6 failed on network isolation**: a connection from one runner container to the other was refused at once, so the other answered. Not attempted, still **PENDING**: the `422 above_local_maximum` refusal (step 1) and the count of host token and server address in a runner's environment (step 6) | — | — | live | **FAILED** (step 6, isolation between runners, on this engine); steps 1 and 6 partly **PENDING** | 003 SC-001…SC-013 |
| Q-08 | Sleep 3 min with two idle runners | offline ≤ 90 s with last-known state; same two runners kept; G=D=R=2 | — | — | — | live | **PENDING** (not planned: the operator chose on 2026-12-26 not to put this Mac to sleep) | SC-001, SC-007 |
| Q-09 | Sleep 30 min with two idle runners | withdrawn at 10 min; leftovers removed first; two new runners ≤ 3 min; never > 2 | — | — | — | live | **PENDING** (not planned: the operator chose on 2026-12-26 not to put this Mac to sleep) | SC-002 |
| Q-10 | Sleep 1 min during a job | job survives on the same runner, `success` | — | — | — | live | **PENDING** (not planned: the operator chose on 2026-12-26 not to put this Mac to sleep) | SC-003 |
| Q-11 | Sleep 20 min during a job | job survives, or is shown interrupted with a correct link and is never re-run | — | — | — | live | **PENDING** (not planned: the operator chose on 2026-12-26 not to put this Mac to sleep) | SC-004 |
| Q-12 | Container engine restart during a job | engine unavailable shown; job interrupted; leftovers removed; two fresh runners | — | — | — | live | **PENDING** | SC-004, SC-006 |
| Q-13 | Server restart during a job | job untouched; nothing started before the Mac reported; no extra runner | 2026-12-26 15:51 UTC, built from `910815e`: app container restarted about 3 min into a 300 s job; server answered within about 10 s; worker's last reconciliation 13 s after the restart, cause `server_requested`; same two containers by id, none added; job `success` on its first attempt; runner then finished, removed and replaced once. The three counts were re-read after the next check and agreed | G=D=R=2 | — | live | **REPORTED PASSED by the operator; not verified by us** | SC-003 |
| Q-14 | Worker killed during a job | service restarts it; container adopted; job `success` | 2026-12-26 15:57 UTC, built from `910815e`: worker process force-killed 15 s into a 300 s job; the login service restarted it in about 1 s; both runner containers kept (same ids) — `AbandonProcessGroup` held; reconciliation at restart (cause `start`); runner record marked re-attached (read from the server's data, not the page); job `success` on its first attempt, exit code 0; replaced once; never more than two containers; crash log empty. Not covered: a second crash within 30 s of starting, which launchd would delay | G=D=R=2 | — | live | **REPORTED PASSED by the operator; not verified by us** | FR-020 |
| Q-15 | Drain requested while offline | shown as wanted, not confirmed; on return nothing started; then drained; G=D=R=0 | — | — | — | live | **PENDING** | SC-008 |
| Q-16 | Repeated control requests during a restart and a sleep | same as one request; count never above capacity | — | — | — | live | **PENDING** | US3-7 |
| Q-17 | A job that fails by itself | runner finished, job `failure`, not interrupted, replaced | 2026-12-26 16:04 UTC, built from `910815e`: the failing workflow's job failed at its intended step; runner finished with exit code 0, linked job shown as failure, not interrupted and no hold; container and registration removed; replaced once, ready about 9 s later. Read from the server's data, not the page. This runner had earlier come through the Q-13 restart and the Q-14 kill | G=D=R=2 | — | live | **REPORTED PASSED by the operator; not verified by us** | US2-6 |
| Q-18 | Hold on a non-ARM64 image; Retry now | ≤ 3 attempts; none for 10 min; zero runners in GitHub; one runner ≤ 2 min after fix | — | — | — | live | **PENDING** | SC-012 |
| Q-19 | Re-check at reconnect; image updated under the same name | host/engine re-checked before any start; image change shown and verified | — | — | — | live | **PENDING** | FR-036 |
| Q-20 | Repository access removed | held at once with the missing access named; no failing runners | — | — | — | live | **PENDING** | FR-038 |
| Q-21 | Replayed pairing and claim; unauthorised control on both channels | all refused and recorded | — | — | — | live | **PENDING** | SC-010 |
| Q-22 | Revocation with one idle and one busy runner | credential refused; no launch credential afterwards; idle gone ≤ 1 min; job interrupted (revoked); G=D=0 | — | — | — | live | **PENDING** | SC-009 |
| Q-23 | Look-alike registration and container | both untouched; registration listed as not ours | — | — | — | live | **PENDING** | SC-005 |
| Q-24 | Worker after logout/login and after reboot | in contact ≤ 2 min after the engine; pool refilled ≤ 2 min later | — | — | — | live | **PENDING** | SC-013 |
| Q-25 | Credential scan over logs, export and evidence | zero findings | — | — | — | live | **PENDING** | SC-011 |
| Q-26 | Complete removal | nothing left in GitHub, on the Mac or on the server host | — | — | — | live | **PENDING** | SC-015 |
| Q-27 | Evidence exported and report completed; counts after every check recorded and equal to expected | every row above has G, D and R filled in; export saved | — | — | — | live | **PENDING** | SC-017 |

All of Q-01 to Q-27 are required for the summary to read "qualified". On 2026-12-26 the operator chose not to run the sleep checks (Q-08 to Q-11, and the sleep parts of Q-15, Q-16 and Q-19) on this Mac; they stay PENDING, so this installation cannot be reported as qualified for sleep recovery. Sleep and wake are covered by simulated rows only.

## 3. Optional checks (do not affect the summary)

| Id | Check | Expected | Actual | Kind | Status |
| --- | --- | --- | --- | --- | --- |
| H-01 | Profile H: install, smoke job, engine restart alone, server restart during a job, with the server on a separate machine | as Q-01, Q-04, Q-12, Q-13 | — | live | **PENDING** |
| X-01 | Profile X: the same application deployed with the optional Hola recipe (`docs/deploy/hola.md`); install, smoke job, restart from Hola during a job | as Q-01, Q-04, Q-13 | — | live | **PENDING** |

## 4. Simulated checks

Filled in by the implementation's final gate (commands and counts in [README.md](./README.md)). `PASSED` here means the automated test passed against stand-ins; it says nothing about any live row.

| Id | Scenario | Automated test | Kind | Status | Spec |
| --- | --- | --- | --- | --- | --- |
| S-01 | Reconciliation decisions obey the ownership rule for all inputs | `shared/reconcile.test.ts` | simulated | **PASSED** 2026-12-25 | FR-012, FR-013, FR-015 |
| S-02 | No start and no claim before reconciliation completes (server start, new session, lost contact) | `src/core/reconcile.test.ts`, `src/routes/worker-reconcile.test.ts` | simulated | **PASSED** 2026-12-25 | FR-009, FR-014, FR-019 |
| S-03 | Idle runners withdrawn at 10 min offline; busy runners never on silence | `src/core/reconciler.test.ts` | simulated | **PASSED** 2026-12-25 | FR-022, FR-023 |
| S-04 | Interrupted job marked for each cause; a failed job is not interrupted; no rerun capability exists | `src/core/interrupted.test.ts`, `src/github/client.test.ts`, `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-024…FR-027 |
| S-05 | Sleep/wake with idle and with busy runners; counts equal afterwards | `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-055 |
| S-06 | Engine restart; server restart during a job; worker restart with adoption | `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-055 |
| S-07 | Drain while offline is carried out before any launch | `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-017 |
| S-08 | Look-alike registration and container untouched through every sequence | `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-013 |
| S-09 | Revoke in every state and during a claim; revoked token refused on every endpoint | `src/core/revoke.test.ts`, `tests/integration/security.test.ts` | simulated | **PASSED** 2026-12-25 | FR-028…FR-030 |
| S-10 | Replayed pairing, claim and reconcile result; cross-channel credentials refused | `tests/integration/security.test.ts` | simulated | **PASSED** 2026-12-25 | FR-032, FR-033 |
| S-11 | No credential in logs, snapshot, journal, service log or exports | `src/core/logging.test.ts`, `worker/journal.test.ts`, `scripts/scan-evidence.test.ts` | simulated | **PASSED** 2026-12-25 | FR-034 |
| S-12 | Holds: 3 identical, 10 mixed, immediate; Retry now; survives restart | `shared/recovery.test.ts`, `src/core/hold.test.ts` | simulated | **PASSED** 2026-12-25 | FR-038…FR-041 |
| S-13 | Re-check at reconnect; preflight; image-change detection | `src/routes/worker-checks.test.ts`, `worker/loop-recovery.test.ts`, `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-036, FR-037 |
| S-14 | Worker back-off bounds, sleep detection, journal survives restart | `worker/backoff.test.ts`, `worker/wake.test.ts`, `worker/journal.test.ts`, `worker/loop-recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-005…FR-007 |
| S-15 | Login service files and commands; Keychain storage with no token in any argv; migration; no silent fallback | `worker/service.test.ts`, `worker/keychain.test.ts`, `worker/main.test.ts` | simulated | **PASSED** 2026-12-25 | FR-042…FR-045 |
| S-16 | Desired versus confirmed, counts, contact episodes, version mismatch | `shared/display.test.ts`, `src/core/snapshot.test.ts` | simulated | **PASSED** 2026-12-25 | FR-010, FR-011, FR-047, FR-051 |
| S-17 | Repeated control requests during recovery | `tests/integration/recovery.test.ts` | simulated | **PASSED** 2026-12-25 | FR-055 |

## 5. Blocked checks

List every check that could not be carried out, with the reason and what would unblock it. "None" only when every row above has a result.

| Id | Reason | What would unblock it |
| --- | --- | --- |
| — | — | — |

## 6. Assumptions only the live run can confirm

From [research.md](../research.md). Record what was actually observed.

| Assumption | Where | Observed |
| --- | --- | --- |
| 002's launch path works on a real Mac (JIT configuration through the environment, engine context shape, runner binary path, App permissions, the cross-compiled worker runs) | 002 R6–R8; issue #16 | **PENDING** |
| 003's retirement and isolation assumptions (GitHub's answer for a busy runner, job visible through `docker top`, per-runner networks isolate) | 003 R5, R8 | **PENDING** |
| The monotonic clock stops during sleep, so the worker notices a wake within seconds | R2 | **PENDING** |
| How long GitHub keeps a job alive for a runner that has gone silent, and what conclusion it records | R5 | **PENDING** |
| A listener that was idle through a short sleep resumes on the same registration | R5 | **PENDING** |
| Killing the worker leaves its runner containers running; `docker wait` then returns the exit code | R7 | **PENDING** |
| The LaunchAgent starts at login, sees Docker and its `PATH`, restarts after a crash, survives sleep | R11 | **PENDING** |
| `security -i` stores the token from standard input; the agent reads it without a prompt after login | R12 | **PENDING** |
| A launch's `docker run` returns when its container disappears (engine restart) | R7 | **PENDING** |
| The GitHub App manifest flow works with a `https://localhost` dashboard; the worker trusts Caddy's internal root via `--ca-cert` | R14 | **PENDING** |
| `actions/setup-go` works in the stock ARM64 runner image | R15 | **PENDING** |

## 7. Findings

Anything that differed from expected, with the issue opened for it.

| Check | What happened | Issue |
| --- | --- | --- |
| — | — | — |
