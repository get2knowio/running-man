# Validation Evidence

One live run has been **reported by the operator**. Nobody else observed it and no output of it is in this repository, so nothing here is verified by us: each row says what was reported, and stays **LIVE VALIDATION PENDING** where the run did not cover it or where the claim awaits evidence we can check. They need an Apple Silicon Mac, a GitHub App and a private repository.

## The run reported by the operator

| Item | As reported |
| --- | --- |
| When | 2026-12-25, about 20:13–21:40 US Eastern |
| Server and worker | 0.4.0, both built from commit `6f8fef4` |
| Container engine | OrbStack |
| Layout | server on the same Mac as the worker |
| Before the run | upgraded from the 002 installation: the pairing was kept, the token is in the login Keychain, `running-man-worker check` printed PASS for every check, the login service was installed and running |
| Deviation | step 13 was done by freezing the worker with `SIGSTOP` and letting it go on with `SIGCONT`, not by turning Wi-Fi off or sleeping the Mac |
| Evidence export (step 14) | shows `peakConcurrent` 2. The file is kept on the operator's Mac and is **not in this repository**, so it has not been scanned or read by us |
| Also reported | Drain and Resume were clicked while a job was running; the job survived |

| Validation ([quickstart.md](../quickstart.md) section B) | Spec | Status | Evidence |
| --- | --- | --- | --- |
| Capacity above the Mac's local maximum is refused; raising the limit on the Mac allows it (step 1) | SC-006 | Raising the limit: **REPORTED by the operator, 2026-12-25; not verified by us**. The refusal (`422 above_local_maximum`): **REPORTED by the operator in the second session below; not verified by us**. | — |
| Start keeps one runner ready; capacity 2 keeps two (steps 2–3) | SC-003 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| Three queued jobs: at most two concurrent runners (step 4) | SC-001 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected; export said to show `peakConcurrent` 2 | export not in this repository |
| The third job runs on a fresh runner when a slot frees up (step 5) | SC-002 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| Concurrent job containers share no files, cannot reach each other, hold no management credentials (step 6) | SC-013 | **FAILED on network reachability**, **REPORTED by the operator, 2026-12-25; not verified by us**; credentials part **REPORTED by the operator in the second session below (none found); not verified by us**. See below | — |
| Reducing capacity retires the idle runner and lets the job finish (step 7) | SC-010 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| Drain during a long job: the job finishes, both slots reach zero, then "drained" (step 8) | SC-004 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| A new matching job waits until Resume (steps 9–10) | SC-005 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| Repeated clicks are safe (step 11) | SC-007 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| Desired state survives a reload and a server restart (step 12) | SC-009 | **REPORTED by the operator, 2026-12-25; not verified by us**: as expected | — |
| A stale or disconnected worker is never shown as confirmed stopped (step 13) | SC-008 | **REPORTED by the operator, 2026-12-25; not verified by us**, with the deviation above (worker frozen with `SIGSTOP`/`SIGCONT`): ended drained. The step as written (Wi-Fi off or sleep): **LIVE VALIDATION PENDING** | — |
| A repository made public: idle runners leave GitHub within 90 s, a running job finishes, runners return once it is private again (section C) | SC-016 | **LIVE VALIDATION PENDING** | — |

### Step 6 as reported: network isolation FAILED on this engine

- Mounts: 0 for each runner container, as expected.
- Networks: each runner on its own user-defined bridge network `rm-<id>`, as expected.
- Reachability: a TCP connection from runner A to runner B's address, port 22, returned "Connection refused" **at once**. A refusal is an answer from B: the two networks were routable to each other. The step's own command at the time (`… || echo unreachable`) printed `unreachable` for this, which was wrong; it has been corrected in the guides.
- So the requirement as it stood (no network path between job containers, FR-036 / SC-013) was **not met on OrbStack**. Per-runner networks do not keep runners apart on that engine. According to the operator, the engine's developer describes access between bridge networks as intended there; we have not checked that statement.
- The count of the host token and the server address in a runner's environment (`docker exec <a> env | grep -c …` → `0`): **REPORTED by the operator in the second session below (0 in each runner); not verified by us**.

### Second reported session (2026-12-25, about 22:20–22:29 US Eastern)

**REPORTED by the operator; not verified by us.** Server image and worker built from commit `c1e4337`, same Mac, same engine.

- Upgrade from `6f8fef4`: server healthy, login service installed and running.
- `check`: all PASS, then `WARN  Runners kept apart on the network: not isolated (same network: connection refused (the peer answered); other network: connection refused (the peer answered))`, then Ready and the warning sentence.
- With the Mac's limit at 1, `PUT /api/capacity` with target 2 answered HTTP 422 `above_local_maximum`, max 1 (step 1, previously pending).
- `limit 2` was accepted and printed the warning; the dashboard showed the warning too; Busy was distinguishable from Idle.
- Host token and server address in the environment of both running runners: 0 found in each (step 6, previously pending). `/usr/bin/grep -c` was needed to print the count.
- Not retested: stopping the worker with Ctrl-C on 0.4.0; the sleep tests (004).

What was changed because of it (2026-12-26, automated tests only, **not run on a Mac**): FR-036 and SC-013 were revised from "no network path" to "measured, reported, and warned about; the operator decides". The worker now measures reachability between two throwaway containers with every check and reports it; the dashboard and the worker warn when more than one runner is wanted where they can reach each other. Capacity is not limited by it. **LIVE VALIDATION PENDING**: that the probe reports `not_isolated` on this engine and `isolated` on one that separates its networks, and that the warning appears (step 6 as now written).

The automated suite (quickstart section A) drives the same sequence against a fake GitHub and recorded command output. That is not a substitute for the live run.

## Assumptions only the live run can confirm

From [research.md](../research.md); record what was actually observed here when the run is made.

| Assumption | Where | Observed |
| --- | --- | --- |
| 002's launch path works on a real Mac (JIT configuration through the environment, engine context shape, runner binary path, App permissions) | R0 | **PENDING** (002) |
| GitHub refuses to delete the registration of a runner that is executing a job, and how it says so | R5 | **PENDING** |
| A job executing in a runner container is visible as a `Runner.Worker` process through `docker top` | R5 | **PENDING** |
| Two runner containers on separate user-defined networks cannot reach each other on Docker Desktop / OrbStack / Colima | R8 | OrbStack: **does not hold**, as reported by the operator on 2026-12-25 (a connection to the other container was refused at once, so it answered); not verified by us. Docker Desktop, Colima: **PENDING** |
| What GitHub answers when a registration is deleted after the App has lost the permission, the repository or the installation | R4 | **PENDING** |
| One runners listing per 5 s tick stays within GitHub's rate limit alongside job correlation | R10 | **PENDING** |

For a run to count as verified here: save the pool evidence export as `two-slot.json`, replace each status with the date, and add redacted excerpts as described in quickstart step 14. The reported run's export has not been added, so no row above has left **LIVE VALIDATION PENDING** for verification purposes: "reported" is the operator's account, not evidence in this repository.

## Automated test run

2026-12-25, Linux, no GitHub and no Mac. This is not live evidence.

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | no changes |
| `bun tsc --noEmit` | clean |
| `bun test` | 495 pass, 0 fail, 49 files |
| `bun run build:worker` | built `dist/running-man-worker` (darwin-arm64, cross-compiled, not run on a Mac) |
| `cd frontend && bun run build && bun run lint` | clean |
| `cd frontend && bun run test` | 46 pass, 0 fail, 6 files |

### After the isolation measurement was added

2026-12-26, Linux, no GitHub and no Mac; working tree on top of `6f8fef4`. This is not live evidence: the probe ran against a stand-in engine only, never a real one.

| Command | Result |
| --- | --- |
| `bun tsc --noEmit` | clean |
| `bun test` (five times) | 810 pass, 0 fail, 78 files, each time |
| `bun run build:worker` | built `dist/running-man-worker` (darwin-arm64, cross-compiled, not run on a Mac) |
| `bun scripts/scan-evidence.ts specs/*/evidence` | 6 files, clean |
| `cd frontend && bun run build && bun run lint` | clean |
| `cd frontend && bun run test` | 69 pass, 0 fail, 8 files |

## A result that somebody else observed: REPORTED

A result this project did not observe itself is never written as confirmed and never left out. It is recorded as **reported**, in the status cell of its row, in exactly this form:

```
**REPORTED by the operator, YYYY-MM-DD; not verified by us**: <what was reported, in the reporter's own terms>
```

The rule:

- The date is the day of the run as it was reported. A file whose summary line gives the date once may leave it out of its rows, and then says so in that summary.
- A row keeps what the report said it did **not** show, and any deviation from the step as written.
- **PASSED** is only for a run whose output is in this folder. A reported row never makes a report read accepted, and a row nobody reported stays **LIVE VALIDATION PENDING**.
- Nothing is reconstructed: a value enters only from the operator's own notes or pasted output. Not from memory, and not from a summary of a conversation. Without them the row stays pending.
- No real repository, organization, person, host name or address: placeholders such as `<owner-1>/<repo-1>` and `host-1`.
- Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
