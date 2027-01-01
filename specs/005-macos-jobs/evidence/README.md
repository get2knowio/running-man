# Validation Evidence: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings.** **Nothing here has been observed on a real Mac.** The `tart-vm` method is built and tested against a scripted stand-in for `tart` only (increment B, 2026-12-30); it has not run on a Mac. Every row reads **LIVE VALIDATION PENDING** (or **PENDING** for the evaluation). No row may be changed to a date without the saved, redacted evidence named beside it.

## 1. The evaluation ([quickstart.md](../quickstart.md) section A)

| Record | Status |
| --- | --- |
| [tart-evaluation.md](./tart-evaluation.md) — A-01 to A-14 | **REPORTED by the operator on 2026-12-29; not verified by us.** A-11 (sleep) not measured: **NOT APPLICABLE by the owner's choice (2026-12-31)** |
| A-03, second half — licences of what the base image contains | **REPORTED by the owner on 2026-12-31; not verified by us**: "already read and accepted". The enable command still asks on the Mac |
| A-15 — the GO / NO-GO decision | **GO** — the owner's words, 2026-12-30: "go on building the Tart kind" |
| A-16 — a real job, runner detached in the guest | **REPORTED by the operator on 2026-12-29; not verified by us** |
| A-17 — a guest and its job across a worker restart | **REPORTED by the operator on 2026-12-29; not verified by us** |

A-15 reads **GO**, so the launcher was built (increment B); the by-hand checklist for it is [acceptance-tart-mac.md](./acceptance-tart-mac.md), every row pending. Values in the design that come from this record are marked as reported, never as measured by us.

## 2. Live acceptance ([quickstart.md](../quickstart.md) section C)

| Id | Validation | Requirement | Status | Evidence file |
| --- | --- | --- | --- | --- |
| C-01 | `check --probe`: tool, Softnet, image, session, disk, memory; GitHub reached; the word does not arrive — and does on the default network | FR-015, FR-028 | **LIVE VALIDATION PENDING** | — |
| C-02 | A second kind on the host's card; Linux as before | FR-003, FR-006 | **LIVE VALIDATION PENDING** | — |
| C-03 | Start → an idle runner with the macOS labels | FR-010, SC-003 | **LIVE VALIDATION PENDING** | — |
| C-04 | The macOS proof workflow | FR-024, SC-001 | **LIVE VALIDATION PENDING** | `macos-proof.json`, log excerpt |
| C-05 | The Linux proof workflow, unchanged | FR-003, SC-002 | **LIVE VALIDATION PENDING** | `linux-proof.json` |
| C-06 | Above the ceiling and above the host's maximum: refused | FR-007, FR-008, SC-005 | **LIVE VALIDATION PENDING** | — |
| C-07 | The second job sees nothing of the first; nothing of the Mac | FR-019, SC-007 | **LIVE VALIDATION PENDING** | log excerpts |
| C-08 | A look-alike guest and the image untouched | FR-020, SC-010 | **LIVE VALIDATION PENDING** | — |
| C-09 | A missing image: held, job queued, nothing substituted | FR-021, SC-009 | **LIVE VALIDATION PENDING** | `missing-image.json` |
| C-10 | Drain one kind, the other serves; and the reverse | FR-006, SC-004 | **LIVE VALIDATION PENDING** | `drain-one.json` |
| C-11 | Sleep with an idle runner and during a job | FR-022 | **NOT APPLICABLE by the owner's choice (2026-12-31)**: no step puts the Mac to sleep; sleep with a guest stays unmeasured | — |
| C-12 | An interrupted start leaves nothing | FR-017, FR-022 | **LIVE VALIDATION PENDING** | — |
| C-13 | The Mac's maximum lowered and raised with both kinds started | FR-006 | **LIVE VALIDATION PENDING** | — |
| C-14 | No one-job configuration in logs, process lists or evidence | FR-002, FR-018, SC-008 | **LIVE VALIDATION PENDING** | scan output |
| C-16 | The real worker restarted (`kickstart -k`) during a job in a guest it started in its own session: guest and job go on, the guest is found again by name | FR-031 | **LIVE VALIDATION PENDING** | `restart-job.json` |
| C-17 | A failed and a cancelled job recorded as GitHub says | FR-030 | **LIVE VALIDATION PENDING** | — |
| C-15 | A workflow naming only the host's label runs on either kind | FR-011 | **LIVE VALIDATION PENDING** | — |

## 3. Rules for what is saved here

Redacted before saving: host names, user names, serial numbers and hardware identifiers, addresses, repository and organisation names, runner names. Never saved: a one-job configuration, a token, a pairing credential. `bun scripts/scan-evidence.ts specs/*/evidence` must pass.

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
