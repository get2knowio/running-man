# Qualification Report: the worker as a menu bar app (007)

> **Summary: NOT QUALIFIED.** No product code exists, the evaluation gate ([library-evaluation.md](./library-evaluation.md)) has not been carried out, and no live check has been performed. Every live row below reads **PENDING**. L-12 is additionally **blocked** until the project's Apple signing credentials exist.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on a real Mac with a real GitHub repository, and **simulated** if it comes from the automated suites (fake clocks, a recording command runner, the stand-in container engine, the fake GitHub). A simulated result never changes a live row. What was measured on Linux while planning is in [spike-measurements.md](./spike-measurements.md) and is neither.

The new worker is **qualified** when: the gate is recorded with decisions; every row of §2 is `PASSED` (L-12 may be `BLOCKED` only if the release is in the unsigned state and says so — then the worker is "qualified, unsigned" and FR-064 stays open); every row of §3 is the same for old and new or the difference is explained; every row of §4 is `PASSED`; and the behaviour inventory has no uncovered row.

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag | PENDING |
| Server: version from `/health`, image digest | PENDING |
| Old worker: `--version`, SHA-256 of the binary | PENDING |
| New engine: `--version` (all lines), SHA-256 | PENDING |
| App: version in Finder's information; signed / unsigned; `codesign -d` authority line | PENDING |
| Server, old worker, new engine and app are the same release | PENDING |
| Mac model and chip | PENDING |
| macOS version | PENDING |
| Displays; appearance (light / dark) | PENDING |
| Container engine and version | PENDING |
| Runner image reference and image id | PENDING |
| Gate record used (date of `library-evaluation.md`) | PENDING |

## 2. Live checks — the app

Job links are written as `<owner>/<repo>/actions/runs/<id>`.

| # | Check | Expected | Observed | Evidence | Kind | Status | Covers |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L-01 | Upgrade in place: a Mac paired with the old worker (service installed, limit 2, one undelivered outcome waiting) installs the app and accepts the take-over | In contact ≤ 5 min; same host id and name on the dashboard; limit 2; the waiting outcome delivered; zero pairing codes; zero Keychain or password questions; old worker not running and not set to start | — | — | live | **PENDING** | US1, FR-053–055, SC-001 |
| L-02 | The menu bar item follows a job | *idle* → *busy* ≤ 15 s after the job starts → not *busy* ≤ 15 s after its runner ends; menu words agree; 10 jobs of 10 | — | — | live | **PENDING** | US3, FR-017, SC-002 |
| L-03 | Limit from the window | Dashboard shows the new limit ≤ 30 s; no running job stopped; 10 changes of 10; warning shown (and change made) when isolation is `not_isolated` or unknown | — | — | live | **PENDING** | US5, FR-031, FR-032, SC-003 |
| L-04 | Close the window during a job, 10 times | Item stays; job unaffected | — | — | live | **PENDING** | FR-020, SC-004 |
| L-05 | Kill the interface (`kill -9`) 10 times during one 10-minute job; reopen between | Job `success` on its first attempt; same container id throughout; same engine process id throughout; reopened interface current ≤ 5 s | — | — | live | **PENDING** | US4, FR-006, SC-004 |
| L-06 | Quit with one idle and one busy runner | The question appears before anything changes and says "2 runners, 1 running a job"; "menu bar item only" → engine and job continue; (second run) "stop the worker" → both runners removed and reported first, job shown interrupted | — | — | live | **PENDING** | FR-021, SC-006 |
| L-07 | Pause and Drain: all four combinations in contact, and pause while out of contact | Menu, `status` and dashboard name the same effective state and cause in each; resuming one side leaves the other and says so; a pause made offline is in force before any start after contact; no hold results | — | — | live | **PENDING** | US6, FR-022–028, SC-008 |
| L-08 | One worker only | With the new engine running: old worker `run` → exit 2, nothing changed; second new `run` → exit 2; with the old worker running: new `run` → exit 2 | — | — | live | **PENDING** | FR-057 |
| L-09 | No credential anywhere | Zero findings in: engine log, crash log, server log; `ps -axww` sampled every second through a launch; every file under the state directory and the app's folders; a recording of the socket through a launch; `status --json`; this evidence folder | — | — | live | **PENDING** | FR-047, SC-007 |
| L-10 | Every command over SSH with no interface running and nobody at the screen | Each command of 0.4.0's contract gives its documented exit code; differences only those of the published table | — | — | live | **PENDING** | US4, FR-007, FR-040, SC-011 |
| L-11 | Rollback | One command, < 2 min; old worker in contact under the same pairing and limit; outcomes the new engine had not delivered arrive; refused while a job runs; stops to warn when paused | — | — | live | **PENDING** | FR-056, SC-015 |
| L-12 | A signed release, downloaded with a browser, on default security settings | Opens with no override; `spctl` and `stapler validate` pass; Developer ID authority shown | — | — | live | **PENDING — BLOCKED until the owner supplies the signing credentials** ([packaging.md](../contracts/packaging.md) §6) | US7, FR-064, SC-014 |
| L-13 | The eight states | Each distinguishable from the others in a greyscale screenshot at normal size, light and dark; each spoken in words by VoiceOver | — | — | live | **PENDING** | FR-014, SC-013 |
| L-14 | Idle cost of the built app | Window closed, no job, 10 min: < 1 % of one core on average; figures for wake-ups and memory recorded; the same with the window open recorded | — | — | live | **PENDING** | SC-012 |
| L-15 | Start at login | After log-out/log-in and after a reboot: engine in contact ≤ 2 min after the container engine, menu bar item present; switching it off stops both from starting | — | — | live | **PENDING** | FR-036 |
| L-16 | Version visible | The same version in the window, the menu, Finder's information and `--version`; a server of another version is flagged | — | — | live | **PENDING** | FR-038 |
| L-17 | No update traffic | Over 30 min, the app's processes connect only to the paired server | — | — | live | **PENDING** | FR-069 |
| L-18 | Window walk-through | Pairing (on a second, unpaired account or after `unpair`), checks with measured values equal to `check` in a terminal, runners with job link, 50 recent outcomes surviving a restart, log tail | — | — | live | **PENDING** | US5, FR-030–037 |
| L-19 | Unsigned state, if that is what is released | Artefacts named UNSIGNED; notes carry the owner's checklist; a locally built app opens with no override; documentation has no instruction to weaken security | — | — | live | **PENDING** | FR-065, FR-066, SC-017 |

## 3. Parity — old worker against new, same Mac, same server release

Each check is carried out twice, following 003's and 004's own procedures. "Old" is the 0.4.0 worker; rollback (L-11) and take-over (L-01) are used to switch. **G / D / R** as in 004's report. A row passes when both columns show the same result, or the difference is explained and accepted.

004's recorded baseline for these rows is: Q-07 reported with step 6 failed on isolation; Q-13, Q-14, Q-17 reported passed; Q-08 to Q-11 never run; the rest pending. A check the operator again chooses not to run (the sleep rows) is recorded as `BLOCKED` for both, and the new worker's sleep behaviour then rests on simulation only — say so in the summary.

| # | 004 row | Check | Old: result (date) | New: result (date) | Same? | Status |
| --- | --- | --- | --- | --- | --- | --- |
| P-01 | Q-04 | Smoke job on the named runner: Linux / ARM64 / aarch64 | PENDING | PENDING | — | **PENDING** |
| P-02 | Q-05 | amd64-only image refused | PENDING | PENDING | — | **PENDING** |
| P-03 | Q-07 | Two-slot behaviour, 003 quickstart B steps 1–13 (isolation step recorded as measured, per engine) | PENDING | PENDING | — | **PENDING** |
| P-04 | Q-08 | Sleep 3 min, two idle runners | PENDING | PENDING | — | **PENDING** |
| P-05 | Q-09 | Sleep 30 min, two idle runners | PENDING | PENDING | — | **PENDING** |
| P-06 | Q-10 | Sleep 1 min during a job | PENDING | PENDING | — | **PENDING** |
| P-07 | Q-11 | Sleep 20 min during a job | PENDING | PENDING | — | **PENDING** |
| P-08 | Q-12 | Container engine restart during a job | PENDING | PENDING | — | **PENDING** |
| P-09 | Q-13 | Server restart during a job | PENDING | PENDING | — | **PENDING** |
| P-10 | Q-14 | Worker killed during a job; adopted | PENDING | PENDING | — | **PENDING** |
| P-11 | Q-15 | Drain requested while offline | PENDING | PENDING | — | **PENDING** |
| P-12 | Q-17 | A job that fails by itself | PENDING | PENDING | — | **PENDING** |
| P-13 | Q-18 | Hold on a non-ARM64 image; Retry now | PENDING | PENDING | — | **PENDING** |
| P-14 | Q-19 | Re-check at reconnect; image updated under the same name | PENDING | PENDING | — | **PENDING** |
| P-15 | Q-22 | Revocation with one idle and one busy runner | PENDING | PENDING | — | **PENDING** |
| P-16 | Q-23 | Look-alike container untouched | PENDING | PENDING | — | **PENDING** |
| P-17 | Q-24 | After log-out/log-in and after reboot | PENDING | PENDING | — | **PENDING** |

## 4. Simulated checks

To be filled in from the automated suites once they exist. None has run.

| # | Check | Suite | Kind | Status | Covers |
| --- | --- | --- | --- | --- | --- |
| S-01 | Every inventory row has a passing test of the new engine or is a documented change | `scripts/check-inventory.ts` | simulated | **PENDING** | FR-044, SC-009 |
| S-02 | Every protocol fixture passes on both sides; a one-sided change is caught | `tests/protocol-fixtures.test.ts`, `rm-protocol/tests/fixtures.rs`, `rm-engine/tests/requests.rs` | simulated | **PENDING** | FR-049, FR-050, SC-010 |
| S-03 | Shared decision vectors and constants | `rm-protocol/tests/vectors.rs`, `constants.rs` | simulated | **PENDING** | FR-051 |
| S-04 | End-to-end: real server, real engine, stand-in container engine | `tests/e2e-engine/` | simulated | **PENDING** | FR-052 |
| S-05 | Launch, limit, stop, retire, cleanup, shutdown as 002–003 | `rm-engine` unit | simulated | **PENDING** | FR-045 |
| S-06 | Contact, back-off, sleep, reconciliation, adoption, journal as 004, on a paused clock | `rm-engine` unit | simulated | **PENDING** | FR-045 |
| S-07 | Only allowed commands, exact arguments | `rm-engine/docker` allowlist test; `fake-docker` refusing anything else | simulated | **PENDING** | FR-046 |
| S-08 | No credential in any argv, log, file, socket message or snapshot | `rm-engine/secrets`, `ipc` tests | simulated | **PENDING** | FR-047, FR-011 |
| S-09 | Interface death changes nothing; slow, malformed, foreign and excess clients | `rm-engine/ipc` | simulated | **PENDING** | FR-006, FR-011 |
| S-10 | Indicator: every state, priority, text, reasons | `rm-protocol/indicator` | simulated | **PENDING** | FR-013–016 |
| S-11 | Pause × drain × contact, machine and server agree | `tests/integration/pause.test.ts`, e2e `pause_drain` | simulated | **PENDING** | FR-029, SC-008 |
| S-12 | Command line: every command, option and exit code of 0.4.0; cross-language parity | `rm-cli` unit; e2e `cli_parity` | simulated | **PENDING** | FR-040–042, SC-011 |
| S-13 | Take-over and rollback sequences; state written by each read by the other; mutual exclusion | `rm-cli` unit; e2e `state_roundtrip`, `exclusion` | simulated | **PENDING** | FR-053–058 |
| S-14 | Old worker and old protocol shapes against the new server | `tests/integration/upgrade.test.ts` | simulated | **PENDING** | FR-003 |
| S-15 | Platform boundary; Windows build and unit tests | `scripts/check-platform-boundary.ts`; the `windows` job | simulated | **PENDING** | FR-060–062, SC-016 |
| S-16 | Release workflow states; documentation holds no security-weakening instruction; no HTTP client in the interface | `tests/deploy.test.ts`, `scripts/check-docs.ts`, `rm-app` test | simulated | **PENDING** | FR-064–066, FR-069, SC-017 |
| S-17 | Menu model and window logic for every state; quit question's counts | `rm-app` unit | simulated | **PENDING** | FR-018, FR-021 |
| S-18 | The three documented fixes (stop not delayed; isolation per engine; probe sweep at start) | `rm-engine` unit | simulated | **PENDING** | FR-048 |

## 5. Differences found

Every difference between old and new found during the run, whether or not it is in the published table ([worker-cli.md](../contracts/worker-cli.md) §3, [behaviour-inventory.md](../behaviour-inventory.md) "Documented changes"). A difference not in a table is a defect until it is fixed or added with a reason.

| # | Where found | Difference | In the table? | Disposition |
| --- | --- | --- | --- | --- |
| — | — | none recorded: no run yet | — | — |

## 6. Blocked checks

| # | Why | What unblocks it |
| --- | --- | --- |
| L-12 | No Apple Developer ID certificate and no notarization key exist for the project | The owner's steps in [packaging.md](../contracts/packaging.md) §6 |
