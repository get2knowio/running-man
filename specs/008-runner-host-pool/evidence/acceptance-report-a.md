# Acceptance Report A: The Pool of Runner Hosts (increment A)

> **Summary: NOT YET ACCEPTED.** Increment A is implemented (0.6.0, migration 7) and its automated suite passes against stand-ins (section 3). No acceptance run on real machines against GitHub has been carried out: every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on a real installation against GitHub with real machines, and **simulated** if it comes from the automated suite running against stand-ins.

**Required** rows must be `PASSED` for the increment to be accepted. **Finding** rows record a fact the design could not verify; any outcome is acceptable provided the product's wording and the guide are corrected to match it, and the row then reads `PASSED` with the finding written in "Actual".

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health` | PENDING |
| Host 1: machine, operating system, architecture **as its worker measured them**, engine, worker version | PENDING |
| Host 2: the same | PENDING |
| Offerings each host reported | PENDING |
| Deployment labels (withheld unless needed) | PENDING |
| Runner image and the platforms its index lists | PENDING |
| Whether the hosts share an architecture (decides which of A-07, A-08, A-13 can run) | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`.

| Id | Check | Expected | Actual | Job link (redacted) | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A-01 | Pair a second host with its own name and label while the first is serving | Both cards shown within 30 s; the first host unaffected | | | Required | **LIVE VALIDATION PENDING** | US1, US5.1, SC-001, SC-012 |
| A-02 | Queue 10 jobs naming host 1's label | All 10 run on host 1 | | | Required | **LIVE VALIDATION PENDING** | US5.2, SC-002 |
| A-03 | Queue 10 jobs naming host 2's label | All 10 run on host 2 | | | Required | **LIVE VALIDATION PENDING** | US5.2, SC-002 |
| A-04 | Queue one job for each host within a minute | They run at overlapping times, one on each | | | Required | **LIVE VALIDATION PENDING** | US5.2, SC-003 |
| A-05 | Drain host 1 while both serve | Host 1's idle runners withdrawn, its busy job finishes; host 2 keeps its runners and serves the next job | | | Required | **LIVE VALIDATION PENDING** | US2.2, US5.3, SC-005 |
| A-06 | Take host 1 out of contact (sleep it, or stop its worker) | Its idle runners withdrawn after 004's interval; host 2 unaffected; on return host 1 reconciles before starting anything | | | Required | **LIVE VALIDATION PENDING** | US2.3, US5.3, FR-026, FR-028 |
| A-07 | On a host that measures x64: a job asking `[self-hosted, linux, X64]`, and one asking `[self-hosted, linux, x64]`; each prints `uname -m` | Both are served; both print `x86_64`; the runner's labels are the five of the contract | | | Finding (label case) + Required (measured architecture) | **LIVE VALIDATION PENDING** | US3.2, SC-008, research R4 |
| A-08 | Two hosts with the same offering; 10 jobs asking only for the kind | Each job runs on one of them; record the split | | | Finding | **LIVE VALIDATION PENDING** | US3.5, FR-035, research R4 |
| A-09 | Over at least 20 jobs across both hosts, sample each host's runners against its capacity (dashboard export) | Zero samples above capacity or maximum, per host | | | Required | **LIVE VALIDATION PENDING** | US5.4, SC-004 |
| A-10 | Revoke host 1 | Its registrations gone from GitHub; host 2 paired, in contact, serves the next job | | | Required | **LIVE VALIDATION PENDING** | US2.7, US5.5, FR-030 |
| A-11 | Restart the server with a job running on each host | Both jobs finish; nothing started on a host before its report was reconciled; a host left off does not hold the other back | | | Required | **LIVE VALIDATION PENDING** | US2.4, SC-006 |
| A-12 | Install the Linux worker on a Linux machine, pair it, run it under the documented `systemd` unit, restart the unit | Paired; serves a job; after the restart reconciles and serves again; note the bundle's size | | | Required if a Linux host is used; else `BLOCKED` with reason | **LIVE VALIDATION PENDING** | FR-044, research R2 |
| A-13 | Set a runner image that has no build for one host's architecture | That host is held with a reason naming the measured architecture; the other keeps serving; zero runners registered for the held host | | | Required when the hosts differ in architecture | **LIVE VALIDATION PENDING** | US3.3, SC-009 |
| A-14 | Upgrade a 0.5.0 installation that has one paired Mac | The Mac is a host with its name and label; an existing workflow naming the four 0.5.0 labels runs there; nothing was written to GitHub by the upgrade | | | Required | **LIVE VALIDATION PENDING** | US1.6, US3.8, SC-010 |
| A-15 | Queue a job naming a label no host carries | Listed as "no host offers this" within 3 minutes of its 2-minute mark | | | Required | **LIVE VALIDATION PENDING** | US4.2, SC-011 |
| A-16 | Run a new pairing command on a machine that is already paired | Refused, naming the host | | | Required | **LIVE VALIDATION PENDING** | US1.4, FR-009 |
| A-17 | Export redacted evidence for both hosts; run the credential scan | No credential; hosts appear under replacement names | | | Required | **LIVE VALIDATION PENDING** | US5.6, FR-043 |
| A-18 | Leave one Mac on the 0.5.0 worker against the 0.6.0 server | It keeps serving with one implied offering | | | Finding | **LIVE VALIDATION PENDING** | FR-017 |
| A-19 | With the cloud switch: hosts of two architectures, switch to a destination | The warning names every measured architecture; own-runner minutes are shown per host | | | Required if a destination is defined | **LIVE VALIDATION PENDING** | US4.4, US4.5 |
| A-20 | Drain two hosts, give both the same extra label on their cards, resume; read GitHub's runner list | Each registration carries its five labels and the extra label; each card shows "Any host with <label>" | | | Required | **LIVE VALIDATION PENDING** | US3.9, FR-071, FR-074 |
| A-21 | A job asking `[self-hosted, <extra label>]` while host B is drained; the same while host A is drained instead | The first runs on A, the second on B; each prints the `uname -m` of the host it ran on | | | Required | **LIVE VALIDATION PENDING** | US3.10, SC-024 |
| A-22 | Both hosts resumed with one idle runner each; two such jobs queued within a minute | One runs on each host, at the same time | | | Required | **LIVE VALIDATION PENDING** | US3.10, SC-024 |
| A-23 | Hosts of different architectures under the shared label: read both cards; run the job several times printing `RUNNER_ARCH` | Both cards warn that the label is carried by both architectures; record the architecture of each run | | | Required when the hosts differ in architecture (warning) + Finding (the split) | **LIVE VALIDATION PENDING** | US3.11, FR-075 |
| A-24 | Heartbeat on, with the label the workflow's job names, two hosts carrying it and each with an idle runner: watch the workflow's runs in GitHub for three intervals | A dispatched tick is taken by a runner of one of the hosts and succeeds; the next is dispatched one interval after it, not sooner and not one per host | | | Required if the heartbeat is used | **LIVE VALIDATION PENDING** | FR-077, FR-078 |
| A-25 | Drain one of the two hosts; then drain the other; then resume one | With one drained the ticks go on at the same interval; with every host drained none is dispatched and the line says so; after resuming, the next is dispatched | | | Required if the heartbeat is used | **LIVE VALIDATION PENDING** | FR-077, FR-079 |
| A-26 | An App as Running Man creates it: read its permissions in GitHub; turn the heartbeat on; add "Actions: Read and write" and approve it | The App holds Actions: Read-only; with the heartbeat on Settings shows the notice and the heartbeat is stopped; once approved it dispatches without the App being re-created | | | Required if the heartbeat is used | **LIVE VALIDATION PENDING** | FR-081 |

## 3. Simulated checks

Run on 2026-12-27 with `bun test <suite>` on Linux x64, against the fake GitHub, stand-in workers and a controllable clock. They show the logic; they are not live results.

| Id | Sequence | Suite | Status |
| --- | --- | --- | --- |
| SA-01 | The steps of User Story 5 in order, against stand-ins | `tests/integration/pool-acceptance.test.ts` | PASSED (simulated) — 1 test |
| SA-02 | Two and four hosts through drain, lost contact, hold, server restart, revoke; other hosts' rows unchanged | `tests/integration/hosts.test.ts` | PASSED (simulated) — 34 tests |
| SA-03 | Migration 7 from a 0.5.0 database; nothing written to GitHub | `tests/integration/upgrade.test.ts` | PASSED (simulated) — 20 tests |
| SA-04 | Labels, containment, native check for both architectures, as tables | `shared/offerings.test.ts`, `shared/cloud.test.ts`, `shared/verification.test.ts` | PASSED (simulated) — 9, 69 and 63 tests |
| SA-05 | The Linux platform layer against recorded command output | `worker/platform/linux.test.ts` | PASSED (simulated) — 28 tests. The x64 input was recorded on a real Linux x64 machine; the ARM64 input was written by hand from the same formats. |

### Quickstart section A and section E, as run

| What | Result |
| --- | --- |
| `bun tsc --noEmit` | no errors |
| `bun test` | every test passed, three runs and one pinned to a single CPU (counts are in the change that carries this report) |
| `bun run build:worker` | three programs built: darwin-arm64, linux-x64, linux-arm64 |
| `bun scripts/scan-evidence.ts specs/*/evidence` | clean |
| `cd frontend && bun run build && bun run lint && bun run test` | built; no lint finding; every test passed |
| `grep -ri hola src shared worker frontend/src` | no output |
| `grep -rn getPairedHost src` | no output |
| The dashboard with no host paired | says "Nothing has registered yet" (component test, and seen in a browser against a local server with stand-in machines) |
| The macOS worker's output and commands compared with 0.5.0 | `worker/darwin-compat.test.ts`: only the two new lines about offerings and the label, and one `uname -s`, differ |
| The heartbeat over stand-in hosts (`tests/integration/heartbeat-pool.test.ts`) | two hosts, one drained or out of contact or busy: dispatched; every host drained, away or busy: not dispatched, with one reason; a label set and only the host without it idle: not dispatched; a save a minute after a dispatch: nothing more until the interval has passed. The fake GitHub lists the run; no runner took it. Not a live result: **A-24 to A-26** stay pending. |
| Extra labels against stand-ins (`tests/integration/extra-labels.test.ts`) | a stand-in Mac (ARM64) and a stand-in Linux x64 host share a label: two jobs asking for it were taken one on each, and with each host drained in turn the other took the next. Which idle runner takes a job is GitHub's choice; the test made it among the registrations carrying every label the job named. Not a live result: **A-20 to A-23** stay pending. |
| The 0.5.0 worker's own source, unchanged, against this server | paired, checked, served a job and drained, on a stand-in Mac; neither side sent the word `offering`. Not a live result: **A-18** stays pending. |

## 4. Findings and corrections

None from a live run yet. Corrections made to the design documents during implementation are listed at the end of [data-model.md](../data-model.md).
