# Validation Evidence

**Nothing is accepted.** Increment A — the calls in TypeScript, the port, a stand-in, and the spike script — is built and passes against the stand-in; slices B1 and B2 of increment B are built against the same stand-in (B2: several organizations on the same slots; its live checks S-01 to S-11 below are all pending). **Three live runs were made, and all three are known to us only as the operator REPORTED them.** The first, on 2026-12-29 ([spike-run-2026-12-29.md](./spike-run-2026-12-29.md)), ended NOT DETERMINED at step 9. The second, on 2026-12-30 with `--deciding-only` ([spike-run-2026-12-30.md](./spike-run-2026-12-30.md)), was reported as VERDICT GO on the four deciding checks. **The third, the full run of 2026-12-30 ([spike-run-2026-12-30-full.md](./spike-run-2026-12-30-full.md)), was reported as VERDICT GO: 17 of 20 passed, 0 failed, 0 not determined, 1 not applicable (L-07), 2 not run (L-10, L-11).** No run's report file is in this repository, so **every row below stays LIVE VALIDATION PENDING**; the rows say what was reported. What the full run changes in the design and in the code is [research.md](../research.md) R25. The stand-in's default play is now that report; that makes the tests say what the server does *if GitHub behaves as reported*, and nothing more.

**In one line each:**

- Deciding checks (L-01, L-05, L-13, L-18): **reported GO by the operator, twice on 2026-12-30; not verified by us.**
- How a job arrives: **reported as assigned directly** (`JobAssigned` first, request id 0, no acquire call), in all three runs.
- The capacity (L-06): **reported as a real and immediate gate** — 0 holds everything back and shows nothing; 1 brings the job at once.
- An assigned job with no runner (L-08): **reported as taken back after 300 seconds, assigned again at once under a new job id, three assignments in all, and then left assigned** for the 15 minutes it was watched.
- **Not run in any run:** L-10 (label matching), L-11 (a personal account). **Not measured:** whether a runner that comes after the third assignment gets the job; which labels REST shows for a scale set's runner.

| What | Where | Status |
| --- | --- | --- |
| The spike's report, increment A — the scale set calls made from the server's own stack on one organization | `spike-report.md`, written by `scripts/scale-set-spike.ts` (task T016) | written three times on the operator's machine, **not committed here**; **LIVE VALIDATION PENDING** |
| The three runs as the operator reported them | [spike-run-2026-12-29.md](./spike-run-2026-12-29.md), [spike-run-2026-12-30.md](./spike-run-2026-12-30.md), [spike-run-2026-12-30-full.md](./spike-run-2026-12-30-full.md) | REPORTED, not verified by us |
| How to make that run, in plain steps | [spike-runbook.md](./spike-runbook.md) | ready |
| What such a report looks like — **produced against a stand-in on a local socket, not against GitHub** | [spike-sample.md](./spike-sample.md), written by `bun tests/spike-sample.ts` | simulated; shows the form only |
| Acceptance report, increment B — two accounts, two hosts | `acceptance-report-b.md` (task T042) | not yet written |
| Acceptance report, increment C — moving an account | `acceptance-report-c.md` | not yet written |
| Procedure | [quickstart.md](../quickstart.md) parts B and C | — |

## The live checks of increment A

Each settles one thing the design read but could not try ([research.md](../research.md) R9). "Step" is the step of the script in [quickstart.md](../quickstart.md) part B. Run them **in the order of the steps**; the order below is by id. The steps were put in a new order after the run of 2026-12-29: the four deciding checks are settled by step 11, and what only tunes increment B comes after.

A check ends as one of: pass, fail, not determined, **not applicable in this flow** (the question does not arise in the way GitHub delivered the job; it is not a pass and is counted apart), not run.

| Id | What is to be observed | Step | Status |
| --- | --- | --- | --- |
| L-01 | An organization's App with organization "Self-hosted runners: Read and write" obtains a registration token, exchanges it for an Actions service address and admin token, creates a runner group and a scale set in it; which permissions the installation had; that the account's plan allows it | 1–4 | **LIVE VALIDATION PENDING** — **reported as passed by the operator in all three runs**; in the full run of 2026-12-30 among the 17 passed, not named singly. Not verified by us |
| L-02 | The admin token's lifetime, read from its expiry; that the exchange can be repeated at will | 2 | **LIVE VALIDATION PENDING** — reported as passed for the run of 2026-12-29; among the 17 reported as passed in the full run of 2026-12-30, not named singly. Not verified by us |
| L-03 | Whether the service accepts a plain `User-Agent` and a create body without Go's zero `createdOn` | 5 | **LIVE VALIDATION PENDING** — reported as passed for the run of 2026-12-29; among the 17 reported as passed in the full run of 2026-12-30, not named singly. Not verified by us |
| L-04 | The magnitude of request ids, run ids and message ids (do they exceed 2^53; is the request id 0, as a directly assigned job is said to carry) | 9 | **LIVE VALIDATION PENDING** — reported as passed. The full run of 2026-12-30: the request id is **0** in every message; the run id found the run in REST. Earlier: the run id has 11 digits. Message ids not reported. Not verified by us |
| L-05 | **The long poll works from Bun's `fetch`**: held about 50 seconds, answered 202 when nothing waits, over a reused connection and over fresh ones | 7 | **LIVE VALIDATION PENDING** — **reported as passed by the operator in all three runs**; in the full run of 2026-12-30 among the 17 passed, not named singly. Not verified by us |
| L-06 | What a reported capacity of 0 does to a job that waits: does anything arrive, do the totals show it | 12 | **LIVE VALIDATION PENDING** — **reported as passed in the full run of 2026-12-30: capacity 0 for 5 minutes brought no message and totals of 0 throughout; with capacity 1 the job was assigned at once ("0 s")**. Not verified by us |
| L-07 | How a job reaches the scale set: **announced** (`JobAvailable`, to be taken with an acquire call) or **assigned directly** (`JobAssigned` first). Where it is announced: whether a job left untaken is announced again and can still be taken later. Where it is assigned directly this check is **not applicable in this flow**, which is not a pass | 9, 12 | **LIVE VALIDATION PENDING** — **reported as NOT APPLICABLE in the full run of 2026-12-30**: never announced, 0 acquire calls, in all three runs. What an announced job does was therefore never seen. Not verified by us |
| L-08 | What GitHub does with a job that is assigned to the scale set and gets no runner: after how long the assignment is taken back, how often, and what arrives | 13 (and 11, if the runner is slow) | **LIVE VALIDATION PENDING** — **reported as passed in the full run of 2026-12-30: assigned at 0 s, canceled at 300 s, assigned again at 302 s, canceled at 600 s, assigned again at 600 s, then nothing for 15 minutes — still assigned until the run was cancelled. Each assignment under a NEW job id. The run showed "queued" at GitHub throughout.** Not measured: whether a runner that comes after the third assignment gets the job ("in the repeat"). Not verified by us |
| L-09 | Whether message ids continue across sessions, and what a new session's first totals contain | 6, 15 | **LIVE VALIDATION PENDING** — among the 17 reported as passed in the full run of 2026-12-30, not named singly. Reported of a reopened session's first totals: **assigned 1 and busy 1, with no runner**. Whether message ids continue was not reported. Not verified by us |
| L-10 | Whether `[self-hosted, <name>]` and a subset of several labels match a scale set | optional (`--labels`) | **LIVE VALIDATION PENDING** — **not run** in any of the three runs |
| L-11 | Whether a private repository of a personal account can have a scale set, with that account's App (the script creates one, opens a session and removes both; it runs no job there) | optional (`--personal-repo`) | **LIVE VALIDATION PENDING** — **not run** in any of the three runs |
| L-12 | That the runner group id the Actions service gives equals the id the REST API gives | 3 | **LIVE VALIDATION PENDING** — reported as passed for the run of 2026-12-29; among the 17 reported as passed in the full run of 2026-12-30, not named singly. Not verified by us |
| L-13 | **The boundary: a job in a repository that is not in the runner group never reaches the scale set** — neither announced nor assigned, and never in the totals | 8 | **LIVE VALIDATION PENDING** — **reported as passed by the operator in all three runs**; in the full run of 2026-12-30 among the 17 passed, not named singly. Each time one job, three minutes. Not verified by us |
| L-14 | What a second session on one scale set is answered, and how long a session that was not closed blocks a new one | 6, 17 | **LIVE VALIDATION PENDING** — **reported as passed in the full run of 2026-12-30: an abandoned session still blocks a new one after 1 minute; closing it by its id frees the scale set at once**. How long it would block if never closed was not measured. Not verified by us |
| L-15 | Which rate-limit headers the Actions service sends, and whether polls and one-job configurations are counted against the installation's REST allowance | 7, 10, end | **LIVE VALIDATION PENDING** — reported as passed in the full run of 2026-12-30: the installation's REST allowance fell by **141 over the 46 minutes, the server's own requests included** (it shares the allowance and was serving real jobs). A note, not a measurement of what the Actions service counts. Which headers the Actions service sends was not reported. Not verified by us |
| L-16 | What a job shows while its scale set exists and nobody listens (expected: queued) | 12, 15 | **LIVE VALIDATION PENDING** — **reported as passed in the full run of 2026-12-30: queued after 3 minutes with no listener; assigned at once when a session was opened**. The answer to "what does the run page show" was given by a script (the evidence file asks how). Not verified by us |
| L-17 | What a job shows when it names a scale set that was deleted | 18 | **LIVE VALIDATION PENDING** — **reported as passed in the full run of 2026-12-30: a job that names a deleted scale set stays queued**. Not verified by us |
| L-18 | **A one-job configuration from a scale set starts a runner in the unchanged runner image, which takes exactly one job and is then gone** | 10, 11 | **LIVE VALIDATION PENDING** — **reported as passed by the operator in both runs of 2026-12-30** (the job started 10 s after it was assigned and ended `succeeded`). Not verified by us |
| L-19 | Whether the job id in a message is the id the REST API gives that job | 9 | **LIVE VALIDATION PENDING** — reported in both runs of 2026-12-30: **no** — the message's job id is a string of 36 characters and is not the REST id. The full run of 2026-12-30 adds: `workflowRunId` does find the run in REST, which with one job per run identifies the job. Not verified by us |
| L-20 | Whether a scale set's runner appears in the organization's REST runner list | 10 | **LIVE VALIDATION PENDING** — reported in both runs of 2026-12-30: **yes**, the runner is in the REST list of the group; the full run of 2026-12-30 adds that its registration is gone after the job. Which labels REST shows for it, and whether the ids agree: not measured ("in the repeat"). Not verified by us |

**Four of these decide whether the feature proceeds at all: L-01, L-05, L-13, L-18.** By the operator's reports of 2026-12-30 all four pass. **Three more decided how increment B is built: L-06, L-08 and L-16**; all three were reported in the full run, and the design and slice B1 were changed to what was reported (research.md R25). **What a further run — "the repeat" — is still to show**: whether a runner that registers after a job's third assignment is given the job; which labels REST shows for a scale set's runner; L-10; L-11; and whether a job that was taken back is held by a capacity of 0 (plan.md "What the remaining live run must answer"). If L-05 fails with both fallbacks, the calls cannot be made from this stack as designed and the owner's decision of 2026-12-29 is to be revisited; the report says so in its first line rather than working around it.

## The ordered script, in short

The plain guide is [spike-runbook.md](./spike-runbook.md); the full table is in [quickstart.md](../quickstart.md) part B. What the owner does, in order:

1. Prepare one organization with Running Man's App, and two private scratch repositories in it, each with the hand-started workflow the script prints.
2. `bun scripts/scale-set-spike.ts --org … --repo … --outside-repo … --dry-run`, read the plan, then run it without `--dry-run`. Steps 1–7 need nothing from you.
3. When asked (step 8): start the workflow in the repository **outside** the spike's group with the printed name. **Nothing must reach the scale set** for three minutes.
4. When asked (step 9): cancel that run and start the workflow in the repository **in** the group. The job reaches the scale set, announced or assigned.
5. When asked (step 10), at once: run the printed command in a second terminal. Watch the job run and finish (step 11). **The four deciding checks are settled here**, about a quarter of an hour in; `--deciding-only` ends the run at this point.
6. When asked (steps 12 to 18): start the workflow again, three more times in all, cancel when told, and answer with one letter what the run page shows. About 44 minutes, most of it waiting.
7. Optional: `--labels` (L-10) and `--personal-repo` (L-11).
8. `bun scripts/scan-evidence.ts` on the report; fill the table above with what was observed; commit the report.

The script works in a runner group and under names of its own and removes what it created on every exit. It prints no token, key or one-job configuration, and its report holds shapes, not values: no account, repository, person or host is named in it.

## The live checks of increments B and C

Written as rows B-01 to B-26 and C-01 to C-04 in `acceptance-report-b.md` and `-c.md` (tasks.md T042); increment B was planned in detail on 2026-12-30 (research.md R23). Their subjects are in [quickstart.md](../quickstart.md) part C. All **LIVE VALIDATION PENDING**.

## The live checks before two organizations share slots (slice B2)

Slice B2 — several organizations' scale sets of one kind on the same slots, under the owner's rule of 2026-12-30 — is built and tested against the stand-in only. These rows are made with Running Man itself on two organizations and one host with exactly one free slot; the exact steps are in [docs/scale-sets.md](../../../docs/scale-sets.md), "Before two organizations share slots for real". None has been run.

| Id | What is to be observed | Step there | Status |
| --- | --- | --- | --- |
| S-01 | One free slot, two organizations, nothing queued: one line "on offer", the other "waiting its turn", changing places about every 15 to 20 seconds; never both; no poll refused | 1 | **LIVE VALIDATION PENDING** — not run |
| S-02 | A job for the organization that is waiting its turn is given and started within about 25 seconds, and never taken back | 2 | **LIVE VALIDATION PENDING** — not run |
| S-03 | **Two scale sets competing for one slot**: a job of each at the same moment; one runs; the other stays queued at GitHub and **unassigned** for seven minutes, then runs; neither is taken back | 3 | **LIVE VALIDATION PENDING** — not run. If the second is assigned while the first runs, slots must not be shared |
| S-04 | A queue behind a busy slot: three jobs of one organization and one of another; the order they run in (as built: the three first) | 4 | **LIVE VALIDATION PENDING** — not run |
| S-05 | **The capacity lowered under an assigned job**, and **whether a job that was taken back is held by a capacity of 0** like a new one: what the row says five minutes after a job was assigned and the host drained | 5 | **LIVE VALIDATION PENDING** — not run; the stand-in plays both ways (`capacityLoweredUnderAssigned`, `capacityHoldsTakenBackJobs`) |
| S-06 | **A late runner after the third assignment**: whether a runner started after sixteen minutes is given the job | 6 | **LIVE VALIDATION PENDING** — not run; the stand-in plays both ways (`lateRunnerGetsStuckJob`) |
| S-07 | **A stop of more than ten minutes with several jobs** of two organizations: whether they are assigned when the sessions open again, one at a time, none taken back | 7 | **LIVE VALIDATION PENDING** — not run; the stand-in plays both ways (`assignAfterGap`) |
| S-08 | With `SCALE_SET_YIELD=in_turn` only: the organizations alternate; what becomes of a job that gives way for seven minutes | 8 | **LIVE VALIDATION PENDING** — not run; needed only before that setting is used |
| S-09 | **A host drained for an update of its worker, nothing running** (the dashboard's update with a drain, 009 increment B): both lines "no host: draining for an update", never either "on offer"; a job queued meanwhile stays queued at GitHub and unassigned; after the update the turns go on | 9 | **LIVE VALIDATION PENDING** — not run. Added when `main` after 0.12.0 was merged; SIMULATED in `tests/integration/scale-set-update-drain.test.ts` |
| S-10 | **An update's drain under a running scale-set job, and under a job given in the instant before the drain**: the running job finishes and the host is switched only after; the job just given waits assigned for the update and runs afterwards, not taken back | 10 | **LIVE VALIDATION PENDING** — not run; SIMULATED in the same file |
| S-11 | **A kind held on its host**: both lines "no host: its kind is held", nothing assigned to either scale set while held, offered again when cleared | 11 | **LIVE VALIDATION PENDING** — not run; SIMULATED in the same file |

## What the simulated suite will and will not show

For increment A the automated suite drives every call and the whole spike script against a stand-in that speaks the wire, in memory and on a local socket. For increment B, once built, it drives the same sequences against an in-memory GitHub that models the credential exchange, scale sets, sessions, the message queue, taking jobs and one-job configurations, with stand-in workers and a controllable clock. It shows that the logic does what the design says. It does not show that GitHub's scale set interface, runner groups, timings or limits behave as the design read them: that in-memory GitHub is written from the same reading.

## When a run is made

0. A run that reaches us as somebody's account of it, and not as its committed report, is recorded as REPORTED in a file of its own and changes no row's status: the row says what was reported and stays LIVE VALIDATION PENDING.
1. Fill "what was tested" first — with placeholders, never real account, repository or host names.
2. Follow the order of the steps; write what was observed, not what was expected. **Run L-13 before any scale set of an organization is used for real work.**
3. Save the report here; run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
4. Correct research.md, the contracts and the product's wording wherever an observation differs from the reading, then mark the row.
5. Only then change this file's first line.
