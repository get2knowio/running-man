# Validation Evidence

**Neither increment is accepted.** Increment A (the pool, 0.6.0) is implemented and its automated suite passes against stand-ins; increment B is not implemented, and since 2026-12-31 it is **retired by the owner's decision** (#147): its rows below (B-01 to B-19) are not applicable and will not be run. No live check has been performed for either. The acceptance runs need a GitHub App installation, a test repository, two machines to pair (increment A), and a deployment with a container engine able to run a nested engine (increment B) — none of which were available where this feature was specified, planned and built.

| What | Where | Status |
| --- | --- | --- |
| Acceptance report, increment A — the pool, two paired hosts | [acceptance-report-a.md](./acceptance-report-a.md) | Every row **LIVE VALIDATION PENDING** |
| Acceptance report, increment B — the built-in local host; the Hola gate | [acceptance-report-b.md](./acceptance-report-b.md) | **Not applicable**: increment B was retired by the owner on 2026-12-31 (#147). Its rows were never run |
| Procedures | [quickstart.md](../quickstart.md) sections B, C and D | — |
| Two hosts in the pool, each serving jobs labelled for it, at once | A-01 to A-04 | **LIVE VALIDATION PENDING** |
| Draining, losing or revoking one host leaves the other serving; capacity never exceeded per host | A-05, A-06, A-09, A-10 | **LIVE VALIDATION PENDING** |
| Server restart with several hosts | A-11 | **LIVE VALIDATION PENDING** |
| Linux x64 measured, labelled and served; emulation refused | A-07, A-13 | **LIVE VALIDATION PENDING** |
| The Linux worker on a real machine | A-12 | **LIVE VALIDATION PENDING** |
| Upgrade from 0.5.0; a 0.5.0 worker against the new server | A-14, A-18 | **LIVE VALIDATION PENDING** |
| Extra labels: GitHub registers a runner with its five labels and the extra ones | A-20 | **LIVE VALIDATION PENDING** |
| One job labelled with a shared extra label runs on host A while B is drained, and on B while A is drained | A-21 | **LIVE VALIDATION PENDING** |
| Two such jobs at once run one on each host | A-22 | **LIVE VALIDATION PENDING** |
| Hosts of two architectures under one extra label: the warning, and which architecture each run landed on | A-23 | **LIVE VALIDATION PENDING** |
| The heartbeat with two hosts: a dispatched tick is taken by a runner and the next is dispatched one interval later | A-24 | **LIVE VALIDATION PENDING** |
| The heartbeat with one host drained goes on; with every host drained none is dispatched | A-25 | **LIVE VALIDATION PENDING** |
| A new App holds Actions: Read-only; the permission is added for the heartbeat without re-creating the App | A-26 | **LIVE VALIDATION PENDING** |
| Local host enabled without a command; jobs on both hosts | B-01 to B-06 | **LIVE VALIDATION PENDING** |
| Limits, measured resources, refused capacity | B-07 to B-09 | **LIVE VALIDATION PENDING** |
| A job cannot reach the engine, the server, its data or private addresses | B-10 to B-15 | **LIVE VALIDATION PENDING** |
| Restarts | B-16, B-17 | **LIVE VALIDATION PENDING** |
| Disabling leaves nothing behind; enrolment needs the operator | B-18, B-19 | **LIVE VALIDATION PENDING** |
| The Hola platform's behaviour on a real host | H-01 to H-08 | **LIVE VALIDATION PENDING** |

Simulated results (section 3 of each report) come from the automated suite driving the same sequences against a fake GitHub, stand-in workers and a stand-in engine with a controllable clock. They show that the logic does what the design says. They do not show that GitHub's label matching, a real engine's networking and limits, or a platform's rules behave as the design read them, and no simulated row may stand in for a live one.

## What the design read but could not try

Kept here so that nobody mistakes the design's confidence for knowledge. Sources and marks are in [research.md](../research.md).

- That GitHub matches runner labels without regard to letter case (`X64` / `x64`). **A-07.**
- In what order GitHub offers a job to several idle runners that all qualify. **A-08.**
- That GitHub registers a just-in-time runner with more than five custom labels — up to thirteen here; its REST reference gives 1 to 100 for `labels` — and matches a job that names one of the later ones. **A-20, A-21.**
- That two jobs naming one shared label, queued together with one idle runner on each of two hosts, are given one to each rather than both waiting for the same runner. **A-22.**
- That the worker built for Linux behaves under `systemd` as it does under `launchd`, and how large its bundle is. **A-12.**
- That a 0.5.0 worker, unchanged, works against the 0.6.0 server on a real Mac. (Its unchanged source does, on a stand-in Mac, in the automated suite.) **A-18.**
- Everything about a nested engine: that it starts privileged and runs containers; that its `info` reports the machine's totals rather than its own ceilings; that packet-filter rules placed before it starts are kept and apply to every network it creates; that `--cpus`, `--memory` and `--pids-limit` are enforced inside it. **B-07, B-08, B-10 to B-14.**
- Which restarts of a deployment take the nested engine down. **B-16, B-17, H-07.**
- Everything about Hola beyond what a package may declare: its rules were read from `try-hola/hola` and `try-hola/apps` (including the validator's source); its documentation site could not be reached; neither of the two catalog entries that ship a nested engine has a recorded run on a real host. **H-01 to H-08.**

## When a run is made

1. Fill section 1 of the report (what was tested) before anything else.
2. Carry out the checks in the order of [quickstart.md](../quickstart.md); write "Actual" as observed, not as expected.
3. Export the redacted evidence from the dashboard; save it here; run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
4. Correct the product's wording and the guides wherever a **Finding** row came out differently from what the design read, then mark it.
5. Only then change a report's summary line. The Hola recipe stays "unconfirmed" until every H row has passed.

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
