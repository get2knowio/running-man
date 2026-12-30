# Ownership — addendum for virtual machines

> **Revised on 2026-12-29 onto hosts and offerings** ([spec.md](../spec.md)): "the paired Mac" is any Apple Silicon host, "the macOS target" is the offering `macos/arm64/tart-vm`, gate items G-nn are now items A-nn of [quickstart.md](../quickstart.md) section A, and requirement numbers are those of the revised spec. The rules themselves are unchanged.

An addendum to `specs/004-sleep-recovery-qualification/contracts/ownership.md`. Sections 1 (GitHub registrations), 2 (containers and networks) and 3 (in-flight launches) of that contract are unchanged and apply to runners of both offerings. This addendum adds the Mac-side rule for Tart virtual machines (FR-033) and the extra rows of the decision table.

## 2a. Virtual machines on the Mac

A virtual machine is **Running Man's own** only if **both** hold:

- **M1v — the worker recorded creating it.** The VM ledger (`~/.config/running-man/vms.json`) contains an entry whose `vmName` equals the VM's name exactly, and that name equals `running-man-` + the entry's `runnerId`. The entry is written before `tart clone` and by nothing else.
- **M2 — the server knows the runner** (004's M2, unchanged): the server holds a runner record with that id, with the offering `macos/arm64/tart-vm`, for the calling host or for an earlier pairing of the same machine (`hardware_id_hash`).

Consequences:

| Found on the Mac | Classification | What may happen to it |
| --- | --- | --- |
| Ledger entry + VM present + server record | Own | Kept, adopted or removed as the decision table says |
| Ledger entry + VM present + **no** server record | Candidate without M2 | Reported; shown as unrecognised with `tart delete <name>`; **not removed** by reconciliation. `running-man-worker cleanup` may remove it on the Mac owner's confirmation (the owner's own machine, the worker's own ledger) |
| VM named `running-man-…` + **no** ledger entry | Unrecognised | Reported by name; shown with the manual step; never touched by any command, including `cleanup` |
| The configured base image (`settings.macos_image`) | Not a job environment | Never reported as a leftover; never stopped, changed or deleted |
| Any other VM or cached image | Not Running Man's | Counted when running (for the VM limit); otherwise ignored; never touched |
| Ledger entry + VM absent | Stale entry | Reported as `absent`; the entry is dropped after the server has seen it once |

**A name alone is never sufficient** — in either direction: a VM is not owned because it is called `running-man-…`, and nothing is removed by a name pattern. Removal is `tart delete` with the exact name read from the ledger entry and re-confirmed in `tart list` immediately before.

**If the ledger is lost or unreadable**, no VM satisfies M1v. Every `running-man-…` VM is then unrecognised, nothing is removed, the dashboard says the Mac's record of its virtual machines is missing, and the Mac owner removes them by hand. An unreadable ledger is never treated as an empty one for the purpose of confirming a drain: `inventoryOk` is `false`.

**What goes with a VM**: its `tart run` process and the Softnet process that `tart run` started. Neither is addressed separately. The worker never kills a `softnet` or `tart` process it did not spawn.

## 4a. Decision table — additional rows for a reconciliation

004's table decides per runner record from: the record's state, whether GitHub lists its registration, and what the Mac reports. For a macOS runner "container" is read as "ledger VM", with one extra observation — `runnerProcess`.

| Server record | GitHub | Mac reports | Decision | Result |
| --- | --- | --- | --- | --- |
| `waiting` | listed | VM running, runner process alive | `keep` (or `adopt` after a worker restart) | Runner continues; worker watches the runner process |
| `busy` | listed, busy | VM running, runner process alive | `keep` / `adopt` | Job continues |
| `waiting` or `busy` | any | VM running, runner process **not** alive | `remove` | Runner ended; if it had a job and the job has no conclusion → **interrupted** (004), cause as reported by the Mac |
| `waiting` or `busy` | any | VM stopped | `remove` | As above |
| `waiting` or `busy` | any | VM absent (stale entry or no entry) | — | Runner ended `container_lost_while_offline` / interrupted as 004; registration withdrawn |
| `requested` / `verifying` / `starting` | not listed or listed | VM present, runner id **not** in `launching` | `remove` | `launch_abandoned` or `launch_interrupted` (004); any registration withdrawn |
| `requested` / `verifying` | — | runner id in `launching` | `remove` (004: an in-flight start is cancelled at reconciliation) | Start cancelled; VM removed; a new launch follows from the control step once the gate opens |
| ended (`finished` / `failed`), `container_removed` not confirmed | — | VM present | `remove` | `container_removed` confirmed when the Mac reports it gone |
| ended, confirmed | — | VM present (should not happen) | `remove` | Removed; recorded as an anomaly in the reconciliation |
| no record | — | ledger VM | none | Unrecognised (row 2 of the table above) |

`runnerProcess: null` (the guest could not be asked) is treated as "unknown": for a `busy` runner the decision is `keep` — silence never ends something that may be running a job (004 research R5) — and the worker asks again on its 10-second watch.

## 5a. Guarantees (each has a test)

1. No `tart delete`, `tart stop` or signal is ever issued for a VM that lacks a ledger entry with the exact name.
2. No reconciliation decision removes a VM that lacks a server record.
3. The base image is never the argument of `tart run`, `tart stop`, `tart delete`, `tart set` or `tart rename`.
4. A ledger entry exists on disk before the corresponding `tart clone` starts; an interruption at any later point leaves an entry that the next reconciliation reports.
5. A lost ledger results in zero removals and a visible statement, not in a confirmed drain.
6. With a deliberately similar VM present (`running-man-lookalike`) and the base image present, every cleanup, drain, reconciliation, revocation and `cleanup` command in the test suite leaves both untouched (SC-012).
