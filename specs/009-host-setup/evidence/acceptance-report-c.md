# Acceptance Report C: Per-host Defaults and the Fleet View (increment C)

> **Summary: NOT YET ACCEPTED.** Increment C is designed and not implemented. No acceptance run on real machines has been carried out: every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on real machines against a published release and GitHub, and **simulated** if it comes from the automated suite running against stand-ins.

**Required** rows must be `PASSED` for the increment to be accepted. **Finding** rows record a fact the design could not verify; any outcome is acceptable provided the product's wording, the unit and the guides are corrected to match it, and the row then reads `PASSED` with the finding written in "Actual".

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health` | PENDING |
| Hosts: for each, processors and memory as its worker reported them | PENDING |
| The images used (default; a host's own; one without a build for the architecture) | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`. Procedures: [quickstart.md](../quickstart.md).

| Id | Check | Expected | Actual | Job link (redacted) | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C-01 | What a host measured, and the proposal | The card shows processors and memory with their time, the limits in force and a proposal that fits them | | | Required | **LIVE VALIDATION PENDING** | US8.1, FR-080 |
| C-02 | Change the maximum and limits from the dashboard | In force and shown within 30 seconds; a runner started afterwards has those processors and that memory (`docker inspect`); running ones kept theirs | | | Required | **LIVE VALIDATION PENDING** | US8.2, SC-020, FR-081, FR-083 |
| C-03 | Values beyond the measurement | Refused with the figures; the host's files unchanged | | | Required | **LIVE VALIDATION PENDING** | US8.3, SC-019, FR-082 |
| C-04 | The dashboard's say switched off on the host | The fields are shown as set on that host only, with the command; a request is refused | | | Required | **LIVE VALIDATION PENDING** | US8.4, FR-084 |
| C-05 | A runner image of a host's own | Verified natively on that host; a job on its label runs in that image; other hosts unaffected | | | Required | **LIVE VALIDATION PENDING** | US8.5, SC-021, FR-088, FR-091 |
| C-06 | Changing the default image | Asks only the hosts that use it to be drained; the host with its own keeps serving | | | Required | **LIVE VALIDATION PENDING** | US8.6, FR-090 |
| C-07 | An image with no build for the host's architecture | Held on that host only, with the reason | | | Required | **LIVE VALIDATION PENDING** | FR-091 |
| C-08 | Pairing with extra labels and an image | The new host has them from the moment it appears; its runners carry the labels | | | Required | **LIVE VALIDATION PENDING** | US8.7, FR-086 |
| C-09 | The fleet view with three or more hosts | Every cell agrees with the cards; a host out of contact and a held host say so in their rows; a row leads to its card | | | Required | **LIVE VALIDATION PENDING** | US9, SC-022, FR-093 to FR-095 |
| C-10 | Upgrading the server to 0.10.0 | Every host's image, maximum and limits are what they were; nothing started, stopped or written to GitHub | | | Required | **LIVE VALIDATION PENDING** | SC-023, FR-092 |
| C-11 | Evidence | Saved redacted; the scan reports zero findings | | | Required | **LIVE VALIDATION PENDING** | US10.7, FR-097 |

## 3. Simulated checks

None yet: the increment is not implemented. When it is, this section lists, per requirement, the suite that covers it (see [quickstart.md](../quickstart.md) section A), and says again that no simulated row stands in for a live one.

## 4. Findings and corrections

None yet.

## 5. Evidence saved

None yet. Saved files must pass `bun scripts/scan-evidence.ts specs/*/evidence`.
