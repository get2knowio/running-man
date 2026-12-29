# Validation Evidence

**Nothing is accepted.** Increment A — the calls in TypeScript, the port, a stand-in, and the spike script — is built and passes against the stand-in. **No live check has been performed**: every row below is LIVE VALIDATION PENDING. The design read GitHub's published Go client for runner scale sets and GitHub's documentation sources; nothing has been tried against GitHub. No simulated row may stand in for a live one, and [spike-sample.md](./spike-sample.md) is not an observation.

| What | Where | Status |
| --- | --- | --- |
| The spike's report, increment A — the scale set calls made from the server's own stack on one organization | `spike-report.md`, written by `scripts/scale-set-spike.ts` (task T016) | not yet written; **LIVE VALIDATION PENDING** |
| How to make that run, in plain steps | [spike-runbook.md](./spike-runbook.md) | ready |
| What such a report looks like — **produced against a stand-in on a local socket, not against GitHub** | [spike-sample.md](./spike-sample.md), written by `bun tests/spike-sample.ts` | simulated; shows the form only |
| Acceptance report, increment B — two accounts, two hosts | `acceptance-report-b.md` (task T042) | not yet written |
| Acceptance report, increment C — moving an account | `acceptance-report-c.md` | not yet written |
| Procedure | [quickstart.md](../quickstart.md) parts B and C | — |

## The live checks of increment A

Each settles one thing the design read but could not try ([research.md](../research.md) R9). "Step" is the step of the script in [quickstart.md](../quickstart.md) part B. Run them **in the order of the steps**; the order below is by id.

| Id | What is to be observed | Step | Status |
| --- | --- | --- | --- |
| L-01 | An organization's App with organization "Self-hosted runners: Read and write" obtains a registration token, exchanges it for an Actions service address and admin token, creates a runner group and a scale set in it; which permissions the installation had; that the account's plan allows it | 1–4 | **LIVE VALIDATION PENDING** |
| L-02 | The admin token's lifetime, read from its expiry; that the exchange can be repeated at will | 2 | **LIVE VALIDATION PENDING** |
| L-03 | Whether the service accepts a plain `User-Agent` and a create body without Go's zero `createdOn` | 5 | **LIVE VALIDATION PENDING** |
| L-04 | The magnitude of job request ids and run ids (do they exceed 2^53) | 9 | **LIVE VALIDATION PENDING** |
| L-05 | **The long poll works from Bun's `fetch`**: held about 50 seconds, answered 202 when nothing waits, over a reused connection and over fresh ones | 7 | **LIVE VALIDATION PENDING** |
| L-06 | What a reported capacity of 0 does to a waiting job | 10 | **LIVE VALIDATION PENDING** |
| L-07 | Whether a job that was announced, acknowledged and not taken is announced again, and whether it can still be taken ten minutes later | 9–11 | **LIVE VALIDATION PENDING** |
| L-08 | What GitHub does with a job that was taken and gets no runner: after how long the assignment is cancelled, how often, and what arrives | 12 | **LIVE VALIDATION PENDING** |
| L-09 | Whether message ids continue across sessions, and what a new session's first totals contain | 6, 15 | **LIVE VALIDATION PENDING** |
| L-10 | Whether `[self-hosted, <name>]` and a subset of several labels match a scale set | optional (`--labels`) | **LIVE VALIDATION PENDING** |
| L-11 | Whether a private repository of a personal account can have a scale set, with that account's App (the script creates one, opens a session and removes both; it runs no job there) | optional (`--personal-repo`) | **LIVE VALIDATION PENDING** |
| L-12 | That the runner group id the Actions service gives equals the id the REST API gives | 3 | **LIVE VALIDATION PENDING** |
| L-13 | **The boundary: a job in a repository that is not in the runner group is never announced to the scale set** | 8 | **LIVE VALIDATION PENDING** |
| L-14 | What a second session on one scale set is answered, and how long a session that was not closed blocks a new one | 6, 17 | **LIVE VALIDATION PENDING** |
| L-15 | Which rate-limit headers the Actions service sends, and whether polls and one-job configurations are counted against the installation's REST allowance | 7, 13, end | **LIVE VALIDATION PENDING** |
| L-16 | What a job shows while its scale set exists and nobody listens (expected: queued) | 10, 15 | **LIVE VALIDATION PENDING** |
| L-17 | What a job shows when it names a scale set that was deleted | 18 | **LIVE VALIDATION PENDING** |
| L-18 | **A one-job configuration from a scale set starts a runner in the unchanged runner image, which takes exactly one job and is then gone** | 13, 14 | **LIVE VALIDATION PENDING** |
| L-19 | Whether the job id in a message is the id the REST API gives that job | 9 | **LIVE VALIDATION PENDING** |
| L-20 | Whether a scale set's runner appears in the organization's REST runner list | 13 | **LIVE VALIDATION PENDING** |

**Four of these decide whether the feature proceeds at all: L-01, L-05, L-13, L-18.** If L-05 fails with both fallbacks, the calls cannot be made from this stack as designed and the owner's decision of 2026-12-29 is to be revisited; the report says so in its first line rather than working around it.

## The ordered script, in short

The plain guide is [spike-runbook.md](./spike-runbook.md); the full table is in [quickstart.md](../quickstart.md) part B. What the owner does, in order:

1. Prepare one organization with Running Man's App, and two private scratch repositories in it, each with the hand-started workflow the script prints.
2. `bun scripts/scale-set-spike.ts --org … --repo … --outside-repo … --dry-run`, read the plan, then run it without `--dry-run`. Steps 1–7 need nothing from you.
3. When asked (step 8): start the workflow in the repository **outside** the spike's group with the printed name. **Nothing must be announced** for three minutes.
4. When asked (step 9): cancel that run and start the workflow in the repository **in** the group. Steps 10–12 take about 30 minutes of waiting.
5. When asked (step 13): run the printed command in a second terminal. Watch the job run and finish (step 14).
6. When asked (steps 15, 16, 18): start the workflow again, cancel when told, and answer with one letter what the run page shows.
7. Optional: `--labels` (L-10) and `--personal-repo` (L-11).
8. `bun scripts/scan-evidence.ts` on the report; fill the table above with what was observed; commit the report.

The script works in a runner group and under names of its own and removes what it created on every exit. It prints no token, key or one-job configuration, and its report holds shapes, not values: no account, repository, person or host is named in it.

## The live checks of increments B and C

Written as rows B-01 to B-20 and C-01 to C-04 when increment B is planned in detail (after the spike's report). Their subjects are in [quickstart.md](../quickstart.md) part C. All **LIVE VALIDATION PENDING**.

## What the simulated suite will and will not show

For increment A the automated suite drives every call and the whole spike script against a stand-in that speaks the wire, in memory and on a local socket. For increment B, once built, it drives the same sequences against an in-memory GitHub that models the credential exchange, scale sets, sessions, the message queue, taking jobs and one-job configurations, with stand-in workers and a controllable clock. It shows that the logic does what the design says. It does not show that GitHub's scale set interface, runner groups, timings or limits behave as the design read them: that in-memory GitHub is written from the same reading.

## When a run is made

1. Fill "what was tested" first — with placeholders, never real account, repository or host names.
2. Follow the order of the steps; write what was observed, not what was expected. **Run L-13 before any scale set of an organization is used for real work.**
3. Save the report here; run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
4. Correct research.md, the contracts and the product's wording wherever an observation differs from the reading, then mark the row.
5. Only then change this file's first line.
