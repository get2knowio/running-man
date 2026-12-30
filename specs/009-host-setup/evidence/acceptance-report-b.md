# Acceptance Report B: Update from the Dashboard (increment B)

> **Summary: NOT YET ACCEPTED.** Increment B is built on a branch (stored-data change 11) and checked only against stand-in workers and stand-in machines in the test suites (`tests/integration/update.test.ts`, `worker/lifecycle/remote.test.ts`, `frontend/src/components/WorkerUpdate.test.tsx`); nothing of it has run on a real host. No acceptance run on real machines has been carried out: every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on real machines against a published release and GitHub, and **simulated** if it comes from the automated suite running against stand-ins.

**Required** rows must be `PASSED` for the increment to be accepted. **Finding** rows record a fact the design could not verify; any outcome is acceptable provided the product's wording, the unit and the guides are corrected to match it, and the row then reads `PASSED` with the finding written in "Actual".

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health` | PENDING |
| Hosts: for each, machine, operating system, worker version before and after | PENDING |
| The host left on 0.6.0 | PENDING |
| The job used as the long job | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`. Procedures: [quickstart.md](../quickstart.md).

| Id | Check | Expected | Actual | Job link (redacted) | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B-01 | Versions side by side | Each host shows its worker's version, the server's, and whether an update is offered | | | Required | **LIVE VALIDATION PENDING** | US6.1, FR-061 |
| B-02 | Update an idle host from the dashboard | On the new version in under 3 minutes; every state was shown; runners start again as set | | | Required | **LIVE VALIDATION PENDING** | US6.2, US6.4, SC-017, FR-065 |
| B-03 | Update a host while its job runs | Nothing new started there; the job finishes with its own result; only then is the worker replaced; the host then takes the next job | | | Required | **LIVE VALIDATION PENDING** | US6.3, US10.4, SC-012, FR-066 |
| B-04 | Cancel while it waits for a job | The host serves on its version at once; the staged files are gone | | | Required | **LIVE VALIDATION PENDING** | US6.5, FR-067 |
| B-05 | A host that cannot reach the release | Ends as failed with that reason; the host was never held; its version is unchanged | | | Required | **LIVE VALIDATION PENDING** | US6.6, FR-068 |
| B-06 | An update that fails after the switch | The host serves on its previous version within 5 minutes; the card shows the roll-back and its cause within 30 seconds of its return, until dismissed | | | Required | **LIVE VALIDATION PENDING** | US6.7, US10.4, SC-015, FR-068 |
| B-07 | Update all, one at a time, three hosts | At most one host held at any moment; at every moment a host that was serving is serving; all end on the new version | | | Required | **LIVE VALIDATION PENDING** | US7.2, US10.5, SC-014, FR-071 |
| B-08 | Update all with the first host made to roll back | The others are not begun; the dashboard names the host and the cause | | | Required | **LIVE VALIDATION PENDING** | US7.3, FR-072 |
| B-09 | A host on 0.6.0 | Says it cannot update itself and shows a command; no instruction was sent to it; the command adopts it | | | Required | **LIVE VALIDATION PENDING** | US7.4, SC-016, FR-075, FR-076 |
| B-10 | A host left behind for 24 hours | Still behind; no update record exists | | | Required | **LIVE VALIDATION PENDING** | US6.8, SC-013, FR-062 |
| B-11 | A host restarted while its update waits, and just after the switch | Before: ends as failed, host on its version. After: confirmed or rolled back as after a crash. Record what happened | | | Finding | **LIVE VALIDATION PENDING** | Edge cases, research R4 |
| B-12 | A host that does not come back | Shown as not returned from its update after 15 minutes, with what to look at | | | Finding | **LIVE VALIDATION PENDING** | FR-070 |
| B-13 | Upgrading the server to 0.9.0 | No host changes version, is held, started or stopped; nothing is written to GitHub | | | Required | **LIVE VALIDATION PENDING** | FR-078 |
| B-14 | Evidence | Saved redacted; the scan reports zero findings | | | Required | **LIVE VALIDATION PENDING** | US10.7, FR-079 |
| B-15 | Drain, update and resume on a host that keeps runners ready | Nothing is withdrawn until the version is verified; idle runners are then withdrawn, the job finishes with its own result, the host switches, and afterwards has exactly the runners it had, per kind; the capacity setting was never changed | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-16 | A host drained by the operator before the update | Updated, and still drained afterwards; nothing was started on it | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-17 | Cancel while it is drained and a job runs | Runners are back at once; the job is unaffected; the staged files are gone | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-18 | The server restarted while a host is drained for an update, and while it switches | The card shows the same state after the restart; the update ends as it would have | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-19 | A host unplugged from the network while it is drained | Said on the card and on the home page with the time it will be cancelled; cancelled after 15 minutes; served as before when it returns | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-20 | Two hosts asked one after the other, and "update all" | Never two drained at once; the second begins when the first has a runner again | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-21 | `running-man-worker update --drain --wait` on a serving host, Linux and Mac | The same states on the card, marked as asked on the machine; the command ends 0 when the host is on the new version | | | Required | **LIVE VALIDATION PENDING** | issue #119 |
| B-22 | `update --drain` against a server of an earlier release; a host with containers and engine runners | Refused as "server is older", nothing changed. Both kinds drained; a sandbox still present is waited for. Record what happened | | | Finding | **LIVE VALIDATION PENDING** | issue #119 |
| B-23 | On a host whose service has staged the version for a drained update, type `running-man-worker update --drain`, then `update --to <that version>` on the machine | The first changes nothing the service staged (`versions/<v>.staging` is still there; only `<v>.cli.staging` came and went) and the drained update switches when the host is empty. The second updates the host by hand: the card ends "done: found on that version; the server installed nothing", and the host is served again | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-24 | Remove or alter the service's staged copy on the machine while the host is drained and waits for a job | Nothing is switched. The card says the worker is told to fetch the version again, the host stays drained, and it switches when the job ends. Done a second time: "failed", saying that nothing was switched and nothing put back; the host is served as before | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-25 | Stop the server for more than 15 minutes while a host is drained and its job runs; again while a host is switching; again during "update all" of two hosts | At its start the server cancels nothing, reports no host as "did not come back" and passes over none; each update ends as it would have. A host that then stays away is given up on 15 minutes after the server's start, not before | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-26 | During "update all", power off the host in hand once it is drained and empty; in another run, just after it is back on the new version and before it has a runner | Cancelled after 15 minutes (first case); in both the run stops and names the host, the banner never shows a running run at no host, no other host was drained, and the run can be started again. The lost host is served as before when it returns | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-27 | Restart the worker service (and, separately, reboot the machine) while the host is drained and waits for a job | The job is unaffected; the worker fetches the version again; the host stays drained and switches when the job ends, without being filled in between | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-28 | Look at a drained host's card, its row, the availability card and an unserved job that could run on it, at 1440 and at 390 px | Each kind reads "updating" with "Draining for an update of this host's worker…"; availability says "draining for an update of its worker", never "every runner is busy" or "Starting — 0 of N ready"; while it waits and is in contact the card says why it is not switching | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-29 | A host whose worker is the release before this one (0.11.1), and one on 0.8.x | Both say they do not take the instruction from the dashboard yet, with the one line to run; neither is sent an instruction or drained; after that line each can be updated from the dashboard | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-30 | A Mac that offers macOS guests: update it while a guest runs a job, and while a test guest is being made | The guest's job finishes with its own result before the switch; while the test guest is in progress the worker answers that the host holds something and is not switched, and it switches once the test is over. No guest is removed for the update | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |
| B-31 | `update --drain --wait` on a host: with the server stopped mid-wait; with the new version made not to return; and the command repeated in a loop with a cancel between | The command ends non-zero with a plain sentence in each case (after two minutes without an answer, showing the last error; on "did not come back"), changing nothing on the server when it gives up. The fourth request within an hour is refused with when the next is taken; the host's history holds no more than those three | | | Required | **LIVE VALIDATION PENDING** | issue #119, review |

## 3. Simulated checks

None is recorded here as a result. The automated suites that exercise the increment against stand-ins are `tests/integration/update.test.ts`, `tests/integration/update-drain.test.ts` (issue #119: every state and every interruption), `worker/lifecycle/remote.test.ts`, `worker/lifecycle/update.test.ts` and `frontend/src/components/WorkerUpdate.test.tsx`. No simulated row stands in for a live one.

## 4. Findings and corrections

None yet.

## 5. Evidence saved

None yet. Saved files must pass `bun scripts/scan-evidence.ts specs/*/evidence`.
