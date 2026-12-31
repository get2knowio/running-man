# Validation Evidence

**No increment is accepted, and none is implemented.** This directory was written with the design. No live check has been performed. The acceptance runs need a published release of Running Man at 0.8.0 or later, a Linux x64 machine with a container engine and `systemd`, an Apple Silicon Mac, a GitHub App installation and a test repository — none of which were available where this feature was specified and planned.

| What | Where | Status |
| --- | --- | --- |
| Acceptance report, increment A — one command to add, repair and remove a host; update on the host | [acceptance-report-a.md](./acceptance-report-a.md) | Every row **LIVE VALIDATION PENDING** |
| Acceptance report, increment B — update from the dashboard | [acceptance-report-b.md](./acceptance-report-b.md) | Every row **LIVE VALIDATION PENDING** |
| Acceptance report, increment C — per-host defaults and the fleet view | [acceptance-report-c.md](./acceptance-report-c.md) | Every row **LIVE VALIDATION PENDING** |
| Procedures | [quickstart.md](../quickstart.md) sections B, C and D | — |
| A fresh Linux x64 machine becomes a serving host with one command, and survives a reboot | A-01 to A-04, A-29 | **LIVE VALIDATION PENDING** |
| A second run changes nothing | A-05 | **LIVE VALIDATION PENDING** |
| A wrong checksum stops the install before anything runs; a changed script is not run | A-06, A-07 | **LIVE VALIDATION PENDING** |
| A missing engine and a used or expired code are refused, leaving nothing | A-08, A-09 | **LIVE VALIDATION PENDING** |
| The pairing code is in no argument; the credential only in its store | A-10 | **LIVE VALIDATION PENDING** |
| The same on a Mac; a pairing made by hand is adopted | A-11 to A-13 | **LIVE VALIDATION PENDING** |
| Removal leaves no service, credential, runner or container; it waits for a job | A-14 to A-16 | **LIVE VALIDATION PENDING** |
| Update on the host; roll-back when the new worker does not start, or cannot reach the server | A-17 to A-19 | **LIVE VALIDATION PENDING** |
| Service managers, processors, the release and macOS behave as the design read | A-20 to A-27 | **LIVE VALIDATION PENDING** |
| An update from the dashboard moves a busy host without interrupting its job | B-01 to B-04 | **LIVE VALIDATION PENDING** |
| A failed update changes nothing or rolls back, and says so | B-05, B-06 | **LIVE VALIDATION PENDING** |
| Updating all leaves the pool serving throughout; it stops at the first failure | B-07, B-08 | **LIVE VALIDATION PENDING** |
| A host that cannot update says why and what to run; nothing updates by itself | B-09, B-10 | **LIVE VALIDATION PENDING** |
| Limits from measurement, changed from the dashboard, never exceeding it | C-01 to C-04 | **LIVE VALIDATION PENDING** |
| A runner image per host, verified natively | C-05 to C-08 | **LIVE VALIDATION PENDING** |
| The fleet view | C-09 | **LIVE VALIDATION PENDING** |

Simulated results (section 3 of each report, once an increment is implemented) will come from the automated suite driving the same sequences against a stand-in machine, a stand-in release, a stand-in service manager and a stand-in server with a controllable clock. They can show that the logic does what the contract says. They cannot show that `systemd`, `launchd`, a processor, a release download or the Keychain behave as the design read them, and no simulated row may stand in for a live one.

## What the design read but could not try

Kept here so that nobody mistakes the design's confidence for knowledge. Sources and marks are in [research.md](../research.md).

- That setup's measured choice between the two Linux x64 workers is right on a processor without AVX2, and what the oldest processor is on which the baseline runs. **A-20.**
- That a release made as a draft and published complete works as read, and that the immutable setting then refuses changes. **A-30.**
- `KillMode=process` against `mixed`. **A-34.**
- That `ExecStartPre=` is run again at every automatic restart, that `KillMode=process` leaves a dead worker's `docker run` children — and so the job — alone, that `Restart=on-failure` does not restart after a deliberate stop, and that the unit's hardening lines do not stop the `docker` command. **A-21, A-24.**
- That `launchd` runs the launcher again each time it restarts the login item, and how soon. **A-22.**
- That a worker fetched with `curl` runs on a Mac as it is, or after an ad-hoc signature made on that Mac. **A-23.**
- That the release workflow, as changed, publishes five assets and their provenance; that `gh attestation verify` accepts them; from which host GitHub serves the downloads. **A-25.**
- That `sudo` asks for the password at the terminal when the script was started as the dashboard's line starts it. **A-01.**
- That a host restarted in the middle of an update ends where the design says. **B-11.**
- Everything about a real job across an update: that withdrawing idle runners and waiting leaves the running job's result untouched. **B-03.**
- That the engine enforces the processors and memory a runner is started with after a change from the dashboard. **C-02.**

## When a run is made

1. Fill section 1 of the report (what was tested) before anything else.
2. Carry out the checks in the order of [quickstart.md](../quickstart.md); write "Actual" as observed, not as expected. Save the `--json` records of setup, update and removal.
3. Export the redacted evidence from the dashboard; save it here; run `bun scripts/scan-evidence.ts specs/*/evidence` before committing. A setup command is never saved: it contains a pairing token.
4. Correct the product's wording, the unit and the guides wherever a **Finding** row came out differently from what the design read, then mark it.
5. Only then change a report's summary line.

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
