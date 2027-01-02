# Validation Evidence

**Nothing is accepted, and this project has observed nothing.** This feature is a design. Its first increment is two live proofs. **The Mac proof was run on 2026-12-29 by another session and its results were pasted to us by the owner: they are recorded as REPORTED by the operator, not verified by us.** The lab proof has not been run. No machine of the owner's, no `sbx` program and no Proxmox node was available where the design was written or revised.

| What | Where | Status |
| --- | --- | --- |
| Increment A, the Mac: Docker Sandboxes (`sbx`) as a method | [proof-sbx-mac.md](./proof-sbx-mac.md) | **REPORTED by the operator; not verified by us**: gates reported passed; the terms accepted **conditionally** ("for now", until there are paying customers); P-SBX-14 **LIVE VALIDATION PENDING** (read on or after 2027-01-05); P-SBX-16 **NOT APPLICABLE by the owner's choice (2026-12-31)** (no sleep test was or will be run; sleep stays unmeasured); six rows added afterwards (P-SBX-18 to 23) **LIVE VALIDATION PENDING** |
| Increment A, the lab: a throwaway Proxmox machine as a method | [proof-proxmox-lab.md](./proof-proxmox-lab.md) | Every row **LIVE VALIDATION PENDING** |
| Verdict of increment A | sbx: reported "build, subject to row 14 and the untested sleep case"; the design adds P-SBX-18, 19 and 23 as gates before any job is served. Proxmox: not run | sbx **REPORTED**; Proxmox **LIVE VALIDATION PENDING** |
| Acceptance checklist, increment B (`sbx-sandbox` on a Mac), by hand | [acceptance-sbx-mac.md](./acceptance-sbx-mac.md) | **NOT YET ACCEPTED**: built and tested against a scripted stand-in only. Thirty-five rows carry what the operator reported on 2027-01-01 and 2027-01-02 and stay pending for the rest; every other live row is **LIVE VALIDATION PENDING**; none reads passed |
| The first run of the built worker against a real `sbx` (worker 0.14.0, `sbx` 0.57.0) | [live-run-2027-01-01.md](./live-run-2027-01-01.md) | **REPORTED by the operator, 2027-01-01; not verified by us**: turning the kind on passed; **`engine sbx template` failed and `check` held the kind**, for two faults of the worker's (the exit status of `sbx policy check`; no `nc` and no `hostname` in the stock image). Both corrected since, and reported to work in the second run (next row) |
| The second run of the built worker against a real `sbx` (worker 0.14.1, `sbx` 0.57.0) | [live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md) | **REPORTED by the operator, 2027-01-01; not verified by us**: the two corrections work; **`engine sbx template` failed again and the kind stayed held**, because `sbx` 0.57.0 refuses the form of `sbx policy rm` the worker sent. Corrected since, and reported to work in the third run (next row) |
| The third run of the built worker against a real `sbx` (worker 0.14.2, `sbx` 0.57.0) | [live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md) | **REPORTED by the operator, 2027-01-01; not verified by us** (a short account only; the full report with its shapes has not been received): turning the kind on, `engine sbx template` and both checks pass; **the first job failed at launch, five attempts of five**, because `sbx` 0.57.0 refuses a sandbox name with an underscore and a runner's sandbox was named by its id. Corrected since; **the corrected worker has not been run against a real `sbx`** |
| The third run, the shapes: what the tool's lists showed while worker 0.14.2 ran | [live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md) | **REPORTED by the operator, 2027-01-01; not verified by us** (received after the row above was written; looks at the tool's lists about every half second — the exit status and printed text of the worker's own `stop`, `template save`, `policy rm` and `rm --force` were not captured): the timeline of `engine sbx template` (44 s, exit 0), an entry of `sbx ls --json`, the saved template as listed, a second `sandbox-kit-assembled` name for the template's image, and what the dashboard said of the five refused launches (no `launches_failing` hold was seen). Also a defect read in the source: after `engine disable sbx` the template could be neither saved again nor removed by the worker. Corrected since; **not run against a real `sbx`** |
| The fourth run: the first real jobs in a sandbox (server and workers 0.15.0, `sbx` 0.57.0) | [live-run-2027-01-01-fourth.md](./live-run-2027-01-01-fourth.md) | **REPORTED by the operator, 2027-01-01; not verified by us** (a short account only; the full report has not been received): both checks and the template's rebuild pass; **a runner in a sandbox came online and was given a job, twice**; both jobs failed on the allow list (a name `docker build` needs, and **no job log at GitHub**: another storage account than the one listed); and **the kind was held by the rules of its own running sandbox**, which cost one launch — a fault of the worker's reading of `sbx policy ls`. Corrected since; **the corrected worker has not been run against a real `sbx`** |
| The fifth run: the first real jobs that pass in a sandbox (server and workers 0.15.1, `sbx` 0.57.0) | [live-run-2027-01-02-fifth.md](./live-run-2027-01-02-fifth.md) | **REPORTED by the operator, 2027-01-02; not verified by us** (the full report has not been received): a workflow with Docker in it, a job of 200 seconds and a workflow that probes the engine inside were all reported as passing; **no hold by the kind's own rules in four launches**; the kind was left on at a maximum of 1. Found: **the 200-second job's log was lost at GitHub** (a storage account beyond the twenty listed; GitHub's meta endpoint was read to name 140); a container's swap limit is not enforced by the sandbox's engine; the card said "Starting" where nothing starts (issue #323). The allow rules took 18.6 to 20.8 s of each launch of 36.0 to 37.6 s (issue #311) |
| The sixth run: the storage pattern taken, the allow list in four commands, both logs visible (server and workers 0.15.2, `sbx` 0.57.0) | [live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md) | **REPORTED by the operator, 2027-01-02; not verified by us**: **the tool took `*.blob.core.windows.net`** and several names in one command (27 names in 4 commands, 1.8 to 1.9 s; a launch 20.9 to 21.5 s); the job of 200 seconds and a workflow with Docker in it passed **with their logs visible at GitHub**; **the kind came back by itself after an update of the worker**, after 2 min 46 s without a runner; the tool keeps a command with several names as a rule for each. Found: `check` still warns of a missing log for jobs from before the update (issue #333). Not known: what removed four of the tool's five images (issue #330). Scale-set row S-21 was not run, and the operator filled no row |
| The hosts of the default allow list for builds (D11, the owner's decision of 2027-01-01) | [allow-list-hosts.md](./allow-list-hosts.md) | Thirteen of 21 names **observed** on 2027-01-01 by anonymous fetches from outside any sandbox; eight **NOT VERIFIED** (two of them added after the first real jobs, where they were reported blocked); none tried in a sandbox — acceptance rows B-33a and B-33b **LIVE VALIDATION PENDING** |
| Acceptance report, increment C (the second method) | written when C is planned | not yet written |
| Procedure | [quickstart.md](../quickstart.md) | — |

No simulated row may stand in for a live one. When methods are built, their automated suites will drive a scripted `sbx` and an in-memory Proxmox node; those show that the worker does what the contracts say. They do not show that `sbx` or Proxmox behave as the contracts read them.

## Increment B: what was built, and the differential for a host with one kind

Increment B (the `sbx-sandbox` method) was built on 2026-12-30. **This project still has observed no real `sbx`.** The operator ran the checklist on a Mac in two rounds and the owner pasted both reports ([proof-sbx-mac.md](./proof-sbx-mac.md), every row marked as reported and not verified by us); after the second, the build was changed to the shapes reported — settings and stored credentials as the tool's JSON, a sandbox with no folder, the two patterns, a saved template, rule removal with `--force` — and each is backed by a measurement or a hold of the worker's own, because a report is not an observation of ours. Its suites drive a scripted stand-in (`worker/testing-sbx.ts`) written from the operator's report; they show that the worker does what the contracts say, not that `sbx` behaves as reported. That is why the offering is held on any host until that host's own check has measured every gate true.

**Unchanged for a host that offers only containers.** One scenario — pair, `limit`, `check`, `status`, `resources`, the run loop, two runners started, one given a job, drain — was run against `origin/main` (last at `7d401df`, after the changes that followed the security review and the operator's second report) and against this branch, for a Mac, a Linux ARM64 host and a Linux x64 host, fifteen times each. Compared were every request the worker sent with the server's answer, everything the commands printed, the operator's whole state (`/api/state`) at four moments, and every command run on the machine, with random ids named by order of appearance. Result: **45 of 45 pairs identical as sets of messages** (about 1,800 lines each); of the 15 pairs also compared line for line, 10 were identical, the other 5 differing only in where one repeated, identical poll fell relative to a snapshot — a difference that also appears between two runs of the same tree. After the second review and the owner's decision on `release-assets` the same scenario was run again against `origin/main` at `441f9f9`: 15 pairs (five per host), each compared both ways — **15 of 15 identical line for line and 15 of 15 as sets** (about 1,800 lines each). (Against the earlier `f5ea63f`, one run of 15 pairs gave 14 identical as sets; that pair was not kept and the difference did not appear again in these 45.) The Mac transcript comparison in `worker/darwin-compat.test.ts` agrees: the only new lines on a Mac that never turned the kind on are five lines of usage text.

## What the design read but could not try

Kept here so that nobody mistakes the design's confidence for knowledge. Sources are in [research.md](../research.md); R10 there lists each with what happens if it is otherwise.

**About `sbx`** — reported by the operator on 2026-12-29, **not observed by us**; and what is still open:

- Reported settled: the terms (conditionally), the standard-input channel and no trace of it, an unattended listing under launchd (by full path only), native ARM64 with 4 KB pages, a real job with `docker build` and `docker run`, that data does not cross to the Mac, the gateway or another sandbox, sizes and times.
- **Still open, with a row**: whether the owner's SSH agent can be reached from inside (forwarding was found **on**) — **P-SBX-18**, a gate; whether credentials stored in the tool are injected into a job's requests — **P-SBX-19**, a gate; a sandbox with no folder at all — P-SBX-20; wildcard forms — P-SBX-21; a prepared image — P-SBX-22; the probe by data as the product will run it — **P-SBX-23**, a gate; how long a sign-in lasts — **P-SBX-14**.
- **Still open, with no row run**: sleep (**P-SBX-16** and acceptance row B-44: not applicable by the owner's choice, 2026-12-31 — unmeasured, and it stays so); a real job across a real worker restart; two jobs at once under load; every Linux host.

**About Proxmox** — none of it observed:

- That the documented privilege set is enough, and that nothing less is, on the owner's version. **P-PVE-04 to P-PVE-12**.
- That every call outside that set is refused. **P-PVE-05**, a gate.
- That the node can be reached and its certificate verified from a worker that is itself a guest. **P-PVE-03**.
- Whether the owner's storage makes linked clones; how long clone, boot and destroy take; that space is freed. **P-PVE-07 to P-PVE-09, P-PVE-12**.
- That the guest agent accepts a command with data on its standard input, of the size of a real one-job configuration. **P-PVE-10**, a gate.
- **That nothing of that data is written anywhere at the node.** **P-PVE-13**, a gate with no fallback.
- That a runner started this way takes a job with a working engine. **P-PVE-11**, a gate.
- What a job machine can reach on the owner's network as it is, and with the owner's rules. **P-PVE-14**.

**About both**:

- That the Actions runner accepts its configuration from the environment variable at all — inherited from 002 and still without a live row of its own.
- What an engine runner adds to a job's start time.

## When a run is made

1. Read the proof file's "What this will install or change" to the owner and get a yes for each numbered item before the first command. A no to one item skips the rows that need it; they stay pending.
2. Fill "What was tested" first — with placeholders, never a real host, account, repository, organisation, address or person.
3. Run the rows in order. Write "Actual" as observed, not as expected. Stop at the first failed **gate** row and go to Cleanup.
4. Never paste a secret, a token, a one-job configuration, an address of the owner's network or a Docker account into the file. Markers are fine: they are random text made for the run.
5. Run the Cleanup section whether the run finished or not, and record that it left nothing.
6. Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
7. Correct [research.md](../research.md), the contracts and the spec's Decisions wherever a row came out differently from what was read. Only then write the summary line.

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
