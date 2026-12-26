# Validation Evidence: macOS Jobs on the Paired Mac

> **Nothing here has been observed on a real Mac.** The feature is specified and planned, not implemented. Every row reads **LIVE VALIDATION PENDING** (or **PENDING** for the gate). No row may be changed to a date without the saved, redacted evidence named beside it.

## 1. Evaluation gate

| Record | Status |
| --- | --- |
| [tart-evaluation.md](./tart-evaluation.md) — G-01 to G-16 and the GO / NO-GO decision ([quickstart.md](../quickstart.md) section G) | **PENDING — not carried out. Decision: none.** |

Until this record reads **GO**, the macOS launch path is not built and no document may state a supported version or a measured value.

## 2. Live acceptance ([quickstart.md](../quickstart.md) section B)

| Id | Validation | Requirement | Status | Evidence file |
| --- | --- | --- | --- | --- |
| M-01 | Two targets shown after upgrade; Linux as before; macOS not started with readiness | FR-004 to FR-006, FR-041 | **LIVE VALIDATION PENDING** | — |
| M-02 | macOS **Start** → idle runner with macOS labels; counts agree | FR-006, FR-009, SC-003 | **LIVE VALIDATION PENDING** | — |
| M-03 | macOS proof workflow reports macOS, ARM64, Darwin, arm64 and a macOS version; guest and registration gone afterwards | FR-043, SC-001, SC-003, SC-014 | **LIVE VALIDATION PENDING** | `macos-proof.json`, log excerpt |
| M-04 | Original Linux proof, file unchanged, passes | FR-004, SC-002 | **LIVE VALIDATION PENDING** | `linux-proof.json` |
| M-05 | Increases beyond the local maximum and the macOS maximum refused with the split | FR-011, FR-012, SC-006 | **LIVE VALIDATION PENDING** | — |
| M-06 | Drain only macOS; Linux remains available within the host limit | FR-014, FR-015, SC-004, SC-005 | **LIVE VALIDATION PENDING** | `drain-macos.json` |
| M-07 | Second macOS job cannot see a file from the first; what a job can see of the Mac | FR-029 to FR-031, FR-044, SC-007, SC-008 | **LIVE VALIDATION PENDING** | log excerpts (write, check) |
| M-08 | Look-alike VM and base image untouched | FR-033, SC-012 | **LIVE VALIDATION PENDING** | — |
| M-09 | Recovery from a missing image; job stays queued; no substitution | FR-023, FR-025, FR-035, SC-009 | **LIVE VALIDATION PENDING** | `missing-image.json` |
| M-10 | Mac sleep with idle runners | FR-036, SC-011 | **LIVE VALIDATION PENDING** | — |
| M-11 | Mac sleep during a macOS job | FR-036, SC-011 | **LIVE VALIDATION PENDING** | `sleep-job.json` |
| M-12 | Interrupted start leaves nothing | FR-032, FR-037 | **LIVE VALIDATION PENDING** | — |
| M-13 | Mac owner lowers and raises the local maximum | FR-013 | **LIVE VALIDATION PENDING** | — |
| M-14 | No launch configuration in process lists, logs or evidence | FR-003, FR-028, SC-013 | **LIVE VALIDATION PENDING** | scan output |
| M-15 | Redacted evidence saved | FR-045, SC-016 | **LIVE VALIDATION PENDING** | the files above |

None of these has been performed. They need an Apple Silicon Mac with Tart, Softnet and a prepared guest image, a GitHub App and a private repository — and, before any of that, features 003 and 004 implemented and this feature built. When they are run: save each export here under the name given, redact run links to `https://github.com/<owner>/<repo>/actions/runs/<id>` form with owner and repository replaced, run `bun scripts/scan-evidence.ts specs/005-macos-jobs/evidence`, and replace the status with the date.

## 3. Simulated coverage

The automated suite ([quickstart.md](../quickstart.md) section A) will exercise the same flows against `FakeGitHub` and a fake Mac with a scripted guest. **It does not exist yet** — the feature is not implemented. When it does, its result is recorded below as *simulated*; it never changes a row of section 2.

| Command | Result |
| --- | --- |
| `bun tsc --noEmit` | not yet run for this feature |
| `bun test` | not yet run for this feature |
| `cd frontend && bun run test` | not yet run for this feature |

## 4. Earlier features this one stands on

| Feature | Live status |
| --- | --- |
| 002 first ARM64 job | Implemented; live validation pending (issue #16) |
| 003 capacity control | Not implemented; live two-slot test pending |
| 004 recovery and qualification | Not implemented; not yet qualified |
