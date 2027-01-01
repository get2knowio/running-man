# The full live run of the scale set spike, 2026-12-30 — as REPORTED

**Status: REPORTED by the operator; not verified by us. No row of [README.md](./README.md) changes its status because of this file.** This is our record of what the operator told us about one run against GitHub: the third run, and the first that went through all eighteen steps. The run's own report file is not in this repository and was not read by whoever wrote this; nothing below was observed by us. No account, repository, person, host or path is named: `<org>`, `<repo-in-group>` and `<repo-outside>` stand for them.

Where a line below is in quotation marks, it is the operator's wording. Everything else is our arrangement of it. What we conclude from it is in [research.md](../research.md) R25; this file holds no conclusion.

## What was run

- The script of commit `7e0373d`, **unmodified**, "fetched by hash because the branch had moved". Against GitHub, all steps, without `--deciding-only`, without `--labels` and without `--personal-repo`.
- One organization (`<org>`), one private repository in the spike's own runner group (`<repo-in-group>`), one outside it (`<repo-outside>`).
- Started 02:44:47Z; it lasted 46 minutes.

**Different from the runbook, as reported:** "prompts answered by script, secret by pipe, data read-only". The first means that the questions the script asks a person ("what does the run page show?") were answered by a program; how that program learned what the run page showed was not reported. The other two are as in the earlier runs and are not faults.

**What else was going on, as reported:** "Real CI ran on Running Man's own runners 03:10-03:52Z, not in the spike's group." The server whose App the spike used was at work throughout.

## What the run reported

| | Reported |
| --- | --- |
| First line | **VERDICT GO** |
| All checks | **17 of 20 passed, 0 failed, 0 not determined, 1 not applicable (L-07), 2 not run (L-10, L-11)** |
| Secret scan | "Scan clean, no names." |
| Cleanup | "`--cleanup --org` found 0 groups." |

### Check by check, as far as the operator named them

| Check | Reported |
| --- | --- |
| **L-06** capacity | "capacity 0 for 5 min: no message, totals all 0. Assigned at once with capacity 1 ('0 s')." |
| **L-07** announced or assigned | "never announced, 0 acquire calls." Counted as **not applicable**: jobs were assigned directly. |
| **L-08** assigned, no runner | "Assigned 0 s, canceled 300, Assigned 302, canceled 600, Assigned 600, then nothing for the last 15 min; still assigned until I cancelled the run. Each re-assignment had a NEW job id. The run showed 'queued' at GitHub throughout." What a runner does that comes after the third assignment: "in the repeat" — **not measured in this run**. |
| **L-16** nobody listening | "queued after 3 min with no listener; assigned at once on reopening." |
| **L-04 / L-19** ids | "request id 0. The 36-character job id is not the REST id. workflowRunId does find the run in REST; with one job per run that identifies it." |
| **L-20** the runner in REST | "the runner is in the REST list of the spike's group; registration gone after the job. Labels: in the repeat." — which labels REST shows for it was **not measured in this run**. |
| **L-14** sessions | "an abandoned session still blocks after 1 min; closing it by its id frees it at once." |
| **L-17** a deleted scale set | "a job naming a deleted scale set stays queued." |
| **L-15** rate | "allowance down 141 over the run, but the server spends from the same one." |
| **L-10**, **L-11** | **Not run.** |
| L-01, L-02, L-03, L-05, L-09, L-12, L-13, L-18 | Not named one by one. They are among the 17 reported as passed: 20 checks, less the one not applicable and the two not run, leaves 17, and 17 passed. |

### The fields of a job message

"FIELD NAMES, from run 2's report." — that is, read from the report of the run of 2026-12-30 with `--deciding-only`, not from this run's.

- In all three messages (`JobAssigned`, `JobStarted`, `JobCompleted`): `messageType`, `repositoryName`, `ownerName`, `jobWorkflowRef`, `requestLabels`, `scaleSetAssignTime`, `jobId`, `runnerAssignTime`, `finishTime`, `jobDisplayName`, `workflowRunId`, `eventName`, `queueTime`, `runnerRequestId`.
- In `JobStarted` and `JobCompleted` also: `runnerId`, `runnerName` — "listed together, not separately": whether one of the two messages lacks one of the two fields was not reported.
- No `result` field is in the list, though completions were reported with a result (`succeeded`, `canceled`). Whether the list is of the fields common to the messages or is incomplete was not reported.

### The totals

"STATISTICS: available, acquired, assigned, running, registered, busy, idle." Seven counts.

"Reopened session's first totals: assigned 1 AND busy 1, with no runner." — a session opened while a job was assigned and no runner existed reported one busy runner.

### The messages, in order

"MESSAGES (seconds; capacity 1; request id 0; totals not shown are 0)". Seconds from the start of the run. `#n` is the n-th different job id seen, not the n-th job.

| At | Message | Totals named |
| --- | --- | --- |
| +467 | Assigned #1 | assigned 1 |
| +477 | Started #1, Completed(succeeded) #1 | registered 1 |
| +831 | Assigned #2 | assigned 1 |
| +1131 | Completed(canceled) #2 | |
| +1133 | Assigned #3 | assigned 1 |
| +1432 | Completed(canceled) #3 | |
| +1432 | Assigned #4 | assigned 1 |
| +2337 | Completed(canceled) #4 — "I cancelled it" | |
| +2524 | Assigned #5 | assigned 1 |
| +2528 | Completed(canceled) #5 — "I cancelled it" | |

Read against the steps of the script: #1 is the job that ran (steps 9 to 11), assigned and started 10 seconds apart. #2, #3 and #4 are one job, the second, given three times with no runner (steps 12 and 13): 300 seconds, then 299 seconds, then left assigned for 905 seconds until its run was cancelled. #5 is the job queued while nobody listened (steps 15 and 16).

## What this run did not measure

1. **L-10**: whether `[self-hosted, <name>]` or several labels match a scale set.
2. **L-11**: whether a personal account's repository can have a scale set.
3. **Whether a runner that registers after the third assignment is given the job.** The job "stayed assigned"; no runner was started for it.
4. **Which labels REST shows for a scale set's runner.**
5. Whether a job taken back is assigned again when the capacity reported at that moment is 0. Capacity was 1 throughout steps 12 and 13.
6. More than one job at a time, more than one scale set, or two organizations.
7. The fourth and later take-backs of one job: three assignments were seen and then nothing for 15 minutes. That nothing would have come after 16 minutes was not seen.
8. What the Actions service counts against any allowance. The 141 requests are the installation's REST allowance, over 46 minutes, **with the server's own requests in it**: a note, not a measurement.

## Questions for the operator

1. The program that answered the prompts: for L-16 and L-17, did it read the run's status from the REST API, or was the answer fixed in advance?
2. `runnerId` and `runnerName` "listed together": does `JobStarted` carry both?
3. Is a `result` field present in `JobCompleted`, under that name?
4. May the run's own report file be committed here? Until it is, every row stays LIVE VALIDATION PENDING.
