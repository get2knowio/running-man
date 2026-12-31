# Implementation Plan: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Branch**: `claude/modest-rubin-z0lev0` | **Date**: 2026-12-29, increment B re-planned 2026-12-30 | **Spec**: [spec.md](./spec.md)

## Summary

Through 0.8.1 Running Man registers one-job runners ahead of demand, each tied to a repository or an organization, and polls for waiting jobs. This feature serves jobs through GitHub's runner scale sets instead: the server holds one message session per scale set with the account's own App, tells GitHub on each poll how many runners that scale set could have, learns how many jobs GitHub has **assigned** to it, has a host start one runner for each, and mints the one-job configuration when the host claims. Nothing is registered or idle while no job is assigned.

**As first planned the server "took" each waiting job when a slot was free for it. Both live runs, as the operator reported them, show GitHub assigning jobs directly, with nothing to take (research.md R21, R22). Increment B is re-planned around that in research.md R23; this plan's sections "The re-planned design in short", "The first buildable slice", "What the remaining live run must answer" and "Decisions for the owner" are of 2026-12-30.**

**The full live run of 2026-12-30, as the operator reported it (17 of 20 passed; evidence/spike-run-2026-12-30-full.md), settles the questions increment B leaned on: the capacity is an immediate gate; an assigned job with no runner is taken back after 300 seconds and given again at once under a new job id, three assignments in all, the third left standing; an abandoned session blocks until closed by its id. The design and slice B1 were changed to that (research.md R25); the risks, "What the remaining live run must answer" and "Decisions for the owner" below are revised accordingly. Reported, not verified by us, and nothing here was validated live.**

**The approach is the owner's decision of 2026-12-29: the HTTP calls are made by the server itself, in TypeScript, behind the GitHub port — no Go helper.** GitHub publishes only a Go client and no reference, so [research.md](./research.md) R1 traces every call to that client's source, and **increment A is a spike with tests that proves those calls on one organization before anything else is built.**

The earlier registration stays, per account. The worker protocol does not change.

## Technical Context

**Language/Version**: TypeScript on Bun (as today). No new language, no new process.
**Primary Dependencies**: none added. `fetch`, the existing `CredentialStore`, Hono, `bun:sqlite`.
**Storage**: SQLite; increment B adds one migration, **number 12** (`main` is at 11 since release 0.12.0, the worker's update; this branch first carried it as 13 behind two empty placeholders, a numbering that was never released and that no database has: data-model.md; increment A: none).
**Testing**: `bun test`; injected `ScaleSetPort`, `FakeGitHub` extended, controllable clock, stand-in workers; no `mock.module`, no sleeps. Live checks are rows in evidence, LIVE VALIDATION PENDING.
**Target Platform**: the server's container; hosts unchanged.
**Project Type**: web service with a worker binary (unchanged).
**Performance Goals**: a runner asked of a host within one pass of a job being assigned; SC-008.
**Constraints**: the hard rules of `CLAUDE.md`; at most 32 sessions; at most one further REST request per scale-set job.
**Scale/Scope**: up to 8 Apps, 16 targets, 4 kinds, 32 scale sets, 8 hosts.

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template: **PASS (vacuous)**, before and after design. The hard rules of `CLAUDE.md` are checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on any deployment platform; standalone Dockerized app | One process, one image, as today. The rejected Go helper would have added a second binary to that image; it is not built. Nothing here names a platform. |
| The server never talks to a container engine | Untouched. A start creates a runner row; the host is told `start` over the existing channel and does everything else. The spike script prints a command for the owner to run on a machine of theirs; it runs no engine. |
| Long-lived GitHub credentials stay on the server | App keys stay sealed where they are. The three derived tokens (registration, admin, queue) live in the server's memory only. The worker receives what it receives today and nothing else. |
| The JIT runner config is never stored, logged or put on a command line | Minted at claim, returned once in the existing field, passed by the worker in the environment only (unchanged). The port never logs a body; errors carry no body. The spike never prints the configuration: it writes it once to a named pipe, and prints a command that reads the pipe into the environment of the runner's container ([quickstart.md](./quickstart.md)). The redaction guard and the evidence scan cover the new tables and the spike's report. |
| Architecture is established by measurement, never from labels or names | A scale set's kind is an offering key hosts measured. A scale set's name is a queue's name and decides nothing about architecture. A job's repository comes from GitHub's message and the place, never from a label. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R19 lists them (twenty-two entries, one of them done); tasks.md ends with filing them and a grep. (This design session files none: it may not write to GitHub.) |
| `specs/001-runner-management-ui/` is historical | Not used. |

## Project Structure

### Documentation (this feature)

```text
specs/011-scale-sets/
├── spec.md
├── research.md             # Part 1: GitHub's sources, each fact CONFIRMED or UNVERIFIED; Part 2: decisions
├── plan.md
├── data-model.md
├── quickstart.md           # automated suite; the live spike; acceptance
├── tasks.md
├── contracts/
│   ├── github-port.md      # ScaleSetPort and the exact wire calls
│   ├── scale-set-session.md# states, loop, guards, grants, recovery
│   ├── operator-api.md
│   └── worker-api.md       # no change
├── evidence/README.md      # LIVE VALIDATION PENDING rows; the ordered live-check script
└── checklists/requirements.md
```

### Source Code — increment A (the spike)

```text
shared/bigids.ts (+test)            # lossless reading of 64-bit ids in a JSON text; writing an id array
shared/scale-set-wire.ts (+test)    # pure: build each request (method, URL, headers, body); decode each response
src/github/scale-sets.ts (+test)    # ScaleSetPort over fetch: exchange, calls, retry, limits; uses CredentialStore
src/github/fake.ts                  # FakeGitHub implements ScaleSetPort (sessions, queue, jobs, JIT)
scripts/scale-set-spike.ts (+test)  # the live script: steps L-01…L-20, redacted report, cleanup on any exit
THIRD_PARTY_NOTICES                 # the MIT notice of actions/scaleset, for wire knowledge derived from it
```

### Source Code — increment B (re-planned 2026-12-30)

```text
shared/scale-plan.ts (+test)        # planScaleSets: starts and the capacity to report; the three offer rules
src/db/schema.ts                    # one migration, the next free number
src/db/scale-sets.ts (+test)        # scale_sets, scale_set_jobs (keyed by the message's job id), scale_set_events
src/core/scale-set-session.ts       # the loop of contracts/scale-set-session.md, one per scale set; a poll renewed when the capacity changes
src/core/scale-set-guards.ts        # "as Running Man left it"
src/core/scale-set-plan.ts          # applies planScaleSets: runner rows, capacities
src/core/claim.ts                   # a runner with scale_set_id: guards, the count, generateScaleSetJitConfig
src/core/reconciler.ts, capacity.ts # one count of used slots; allocation, REST removal and demand skip scale-set rows; correlate() given the run id
src/core/targets.ts                 # a target's mode: registration, beside, scale_set
src/core/snapshot.ts                # scaleSets; the "For" column for a scale-set runner
src/routes/api.ts                   # contracts/operator-api.md, behind SCALE_SETS
src/github/fake-actions.ts          # knobs for what is not measured: take-back times and their end, the delay after a raised capacity, a gap without a session
frontend/                           # scale sets list, create dialog, a target's mode
docs/scale-sets.md, docs/operator-guide.md, README.md
```

Not built: `shared/grants.ts`, `src/core/grant.ts`, `src/core/account-mode.ts` of the first plan.

**Structure Decision**: the existing layout. `shared/` holds pure code used by tests on both sides; `src/github/` is the only place that knows the wire; `src/core/` never builds a URL.

## Design Notes

- **Why the split into `scale-set-wire.ts` (pure) and `scale-sets.ts` (I/O).** The wire is the risk. Kept pure, each request and response is a table-driven test against bodies taken from the Go client's types, and the spike can print exactly what it is about to send.
- **A session loop per scale set, not one scheduler.** Each loop is a small state machine with its own backoff; one that fails touches nothing else (FR-040). Starts and capacities are computed across the sets of one kind, from the database, by a pure function, whenever totals arrive, a slot frees or a host changes.
- **GitHub's totals are the truth about how many runners a scale set needs; the database is the truth about how many it has.** *(Re-planned; the first plan had it the other way round.)* A start is the difference, bounded by free slots, and the claim checks the same count again. No runner row is bound to a job.
- *(Superseded.)* **Acquire on grant** keeps "taken by us" and "has a slot" the same thing. It rests on one unverified reading (L-07) and has a one-constant fallback to GitHub's own controller's behaviour. **Revised 2026-12-29 (research.md R21): this note holds only where GitHub announces jobs. By the first live run as reported, and by GitHub's own client, a job can be assigned to the scale set with nothing to take. Then the reported capacity is the only gate, runners are started up to GitHub's count of assigned jobs, and a runner is not bound to a request. `src/core/grant.ts` and `shared/grants.ts` are re-planned in T017; `src/github/scale-sets.ts` and the wire need no change, they carry both ways already.**
- **The database is not the truth about which job a runner is for** (revises the note above, R21): GitHub gives a free runner of the scale set a job. The database records which scale set a runner was started for and, from `JobStarted`, which job it got.
- **Claim is where registration happens, as today.** `claimLaunch` gains one branch: a runner with a `scale_set_id` runs the guards, the count check, then `generateScaleSetJitConfig`. Everything around it (measurement, expiry, cancellation, revocation) is unchanged.

## What this changes in earlier features

| Feature | Change |
| --- | --- |
| 010 targets, runner groups | Unchanged. A target gains a `mode` (`registration`, `beside`, `scale_set`). The runner group is the same group and the same checks. |
| 010 `allocate`, standing minimum | Unchanged for targets in `registration` and `beside`; given less capacity when scale-set runners hold slots; never sees a scale-set runner. Registers nothing for a target in `scale_set`. |
| 006 job observer | Unchanged, and kept running for every target in increment B. A scale set's name counts as one of our own labels. Its record is the one summed; a scale-set job is counted once. |
| The reconciler (003, 004, 008) | Unchanged in what it does. A scale-set runner is in the REST list and is reconciled like any runner; its registration is removed through the scale set interface only; `correlate()` is given the run id from the job's start message. |
| 012 the runners table's "For" column (on `main`) | Filled for a scale-set runner from the job's start message: repository, workflow, job name, the run's address. |
| 006 cloud switch | Unchanged; a scale-set account's own value is its scale set's name (increment D). |
| 008 heartbeat | Unchanged in increment B (the observer and standing runners of a target in `beside` are as today); not offered for a target in `scale_set` (increment D). |
| 003/004/008/009 hosts, capacity, drain, holds, recovery, setup | Unchanged. |
| Worker protocol | Unchanged; frozen by a test. |
| Routing 01 (not built) | Still needed; smaller ([research.md](./research.md) R17). |

## Security review

| # | Concern | What the design does | Residual |
| --- | --- | --- | --- |
| S1 | **The runner group as boundary.** A scale set is reachable by whatever its group allows. | The scale set is created only in the group Running Man made and restricted; the group is read as 0.7.0 reads it every 60 s and at every claim; the scale set's own group id is read and compared; there is no call that moves a scale set. A job from a repository outside the served ones is refused and holds the set. | That the restriction is enforced for scale sets as for runners is read, not observed: **L-13 is run before any organization scale set is used for real work**; if it fails, organization scale sets are off by one constant. |
| S2 | **Private only.** | Scale sets are created only for places whose repositories are private; the group excludes public repositories; a repository turned public leaves as today; a personal repository is re-read at claim. | None known. |
| S3 | **Per-App credentials.** A session opened with the wrong App. | A scale set belongs to a target, which names its App and installation; the port takes a place, not a token; the exchange asks the registration token for exactly that place. A test asks every call with two Apps stored and checks which key signed. | None known. |
| S4 | **Three new token kinds** (registration, admin, queue). The admin token can create and delete scale sets and runners of its place for its lifetime. | Memory only, per place and session; never stored, logged, in an event, an error or evidence; dropped when the App is removed or the target unreachable. | A process memory dump holds them, as it holds installation tokens today. Lifetime unknown until L-02. |
| S5 | **The one-job configuration** of a scale-set runner takes one job of *any* repository the set serves. | Minted at claim only, after measurement and guards; returned once; never stored or logged; environment only on the host. | As today for an organization runner: the prize is one job of one served repository. |
| S6 | **A compromised host.** It holds its host token. | It **can**: claim launches addressed to it and so obtain one-job configurations for jobs granted to it; run those jobs wrongly or not at all; lie about its free slots to attract more grants (bounded by its capacity as the operator set it and by the account maxima). It **cannot**: obtain any App key or the admin, registration or queue token; mint a configuration (only the server does, per grant, per claim); learn the account, repository or scale set of a job before it runs it; take a job granted to another host (launch tickets are per host); create, change or delete a scale set or group; reach a repository that is not served. | A job that runs on a compromised host is compromised, as today. Revoking the host stops grants to it at once. |
| S7 | **More runners than jobs** would be idle registrations able to take a later job unobserved. | Starts planned from GitHub's count; the same count checked at claim; withdrawal of a runner with nothing to take after 120 s; GitHub refuses removing a busy runner. | A window of up to 120 s in which a surplus runner could take a job of the same set — a job that was going to be served anyway. |
| S8 | **Names leaking.** | Nothing about the account, repository or job crosses the worker interface; evidence uses placeholders; the spike's report prints shapes. | The scale set's name is in `StartRunner.labels` (the operator chose it; a host sees it). Runner names are visible in the organization, as today. |
| S9 | **Adopting or deleting somebody else's scale set.** | Nothing is ever adopted; only recorded ids are touched; a name found in use is refused. | None known. |
| S10 | **One account exhausting the pool.** | Rounds among scale sets that are owed a runner; an optional maximum per account; a standing minimum of a registration target is never taken. | Inside one account, a busy repository delays its siblings (GitHub's order). Jobs GitHub has not assigned are not visible, so an account's waiting is known only as far as it was offered room (research.md R23.3). |
| S14 | **A scale-set runner is an ordinary entry in the REST runner list** (reported 2026-12-30). Anything that removes registrations by listing could remove it, or report it as a stray. | One owner per fact ([contracts/scale-set-session.md](./contracts/scale-set-session.md) §8): its row exists before its registration; the REST removal is never called for it; allocation skips it. Tested row by row. | Whether the id from the one-job configuration call is the REST id is not reported; matching is by name until it is. |
| S11 | **An interface with no published reference changes.** | Unknown answers hold only the affected set, say so, and never loop; the account can be moved back to registration; the pinned commit of the client is recorded and compared on a schedule (deferred issue 5). | A silent change in *meaning* with unchanged shapes would not be detected by parsing; the totals-against-record check (FR-039) is the net. |
| S12 | **The spike script** handles real credentials on the owner's machine. | It reads the App key through the same sealed store or from a file the owner names, never from an argument; prints no token; writes the one-job configuration only to a pipe; deletes what it created in a `finally` and on signals; its report is scanned. | The owner runs a runner by hand for one job in a repository of their choice. |
| S13 | **Jobs from forks.** | Private repositories only; GitHub's own setting governs forks. Scale-set messages do not say who triggered a run ([research.md](./research.md) R2), which is why public repositories stay out of scope. | Unchanged. |

## Risks and how they are handled

Re-ranked on 2026-12-30. "Reported" means the operator's account of a live run, not verified by us.

| # | Risk | State | Handling |
| --- | --- | --- | --- |
| R-11 | **A reported capacity of 0 does not hold a job back, or a raised capacity is acted on slowly.** The capacity is the only gate there is. | **Reported (L-06, full run): 0 holds everything back and shows nothing in the totals; 1 brings the job at once ("0 s").** Not measured: whether a job that was *taken back* is held by 0 too. | The capacity is the lever, and the hard rule follows (research.md R25.3): what is reported is the scale set's own runners plus the slots actually free for it, never the jobs already assigned. The held poll is ended when that number changes (`SCALE_SET_RENEW_POLL`, on), so a freed slot is usable at once. A job GitHub holds back is invisible through the scale set; the job observer shows it. |
| R-12 | **An assigned job is taken back before a host has its runner up**, or the third assignment ends badly. | **Reported (L-08, full run): taken back at 300 s, given again at once, three assignments; after the third it stayed assigned for the 15 minutes watched, and showed "queued" to its user.** Reported: 10 s from assigned to started for a container. **Not measured: whether a runner that comes after the third assignment gets the job.** | A container has thirty times the time it needs. The danger is a job assigned with no slot: the hard rule of R-11 keeps the server from causing it; the count is checked again at claim; a job assigned for more than 60 s with no runner is a finding on the dashboard, and the third assignment a louder one ("GitHub will not offer this job again; free a slot or cancel the run"). A kind that starts slowly is not put on a scale set before its start is known to fit into 300 s. |
| R-13 | **After a gap without a session, waiting jobs are not assigned when one opens** (a third-party report). | **Reported (L-16, full run): one job, queued 3 minutes with nobody listening, assigned at once on reopening.** A longer gap with several jobs: not measured (research.md R19 item 11). | The server does what the totals say and shows the gap. The reopened session's first totals were reported to count the assigned job as a busy runner although none existed: GitHub's `busy`, `running`, `idle` and `registered` are shown and never computed with (R25.4). |
| R-14 | **The same job counted or handled twice**, because the runner is in the REST list and the job is in the observer's listings. | By design. | One owner per fact, tested row by row ([contracts/scale-set-session.md](./contracts/scale-set-session.md) §8). |
| R-15 | **The message's job id changes when an assignment is taken back**, so one job becomes several records. | **Reported (full run): yes, a new id with every assignment.** | Built: one record under its first id, later ids as aliases, joined by scale set, run id, job name and repository to a record that was taken back; messages of an earlier assignment change nothing (research.md R25.2). A job its user cancels and re-runs is joined too, and counts one take-back too many. |
| R-1 | **A preview interface without a reference**; `api-version=6.0-preview`. | Standing. | The earlier registration kept per target, back in one action. Wire knowledge in one pure module with the source line beside each call. |
| R-10 | **Jobs might be announced after all**, somewhere or some day. | Reported assigned directly, twice, one organization. | An announced job is taken at once and is then an assigned one; tested in both ways. |
| R-16 | **`main` has moved** (0.9.1, stored-data change 10, the "For" column) since this branch was cut. | Known. | Increment B's first task merges `main` and takes the next free release and change numbers. |
| R-6 | A personal account cannot have a scale set. | Not measured (L-11, optional). | Personal accounts are not in increment B. |
| R-9 | Two instances of Running Man on one account. | **Reported (L-14, full run): a session nobody closed still blocks after a minute; closing it by its id frees the scale set at once.** | Separate data: the second gets `conflict`, closes nothing, and shows "taking over". The same data, by mistake: the second takes the session over by the remembered id; the first does not close it back, starts nothing, and says another process uses its data (research.md R25.5). |
| R-17 | The upgrade cannot be rolled back without a restore. | Standing. | Stated; `SCALE_SETS` off by default, so an upgrade changes nothing that runs. |
| R-2, R-3, R-4, R-7 | The token exchange; the long poll from Bun; the runner group as boundary; 64-bit ids. | **Reported as passing** (L-01, L-02; L-05; L-13; L-04: request id 0, run ids of 11 digits). | Lossless ids stay built. L-13 rests on one job and three minutes each time: the acceptance run repeats it. |
| R-5 | A late acquire is not possible. | **Moot**: nothing is acquired. | — |
| R-8 | A job waits unseen while the server is down. | See R-13. | — |

## The re-planned design in short

1. GitHub assigns jobs to a scale set; the server takes nothing (0 acquire calls in a run that finished a job).
2. One scale set per organization's runner group and kind; its name is the `runs-on` line; one session each.
3. The only gate is the capacity sent with each poll: the scale set's live runners plus the free slots it is offered and nothing else — never the jobs already assigned — renewed at once when it changes. (Reported: an immediate gate.)
4. Runners are started from GitHub's count: assigned jobs less live runners, in rounds over accounts, on the host with the most free slots; the same count is checked at claim.
5. A runner belongs to its scale set; `JobStarted` says which job it got. The job record is kept under the first job id its messages carried, with the ids of later assignments as aliases (reported: a new id with each); the REST job is found by the runner's name within the run (one request, today's `correlate()`).
6. The runner is in the REST list, so reconciliation, stray detection and host recovery work unchanged; allocation, the REST removal and demand skip it; one owner per fact.
7. No standing runner and nothing warm; a job waits the launch time (10 s reported for a container).
8. A target is `registration`, `beside` or `scale_set`; back in one action; everything behind `SCALE_SETS`, off by default.
9. **Superseded as the default on 2026-12-31 (research.md R28): free slots are offered to every organization at once (`all`), and what follows is the option `one_at_a_time`.** Several accounts on the same slots (slice B2, built): a free slot is never promised to two organizations at once — the owner's decision of 2026-12-30, policy `one_at_a_time`, the default. Each has a slot on offer while there are as many free slots as organizations; turns of ten seconds when there are fewer; an organization with a job already assigned first; a handover in two steps, the lower number first. The three earlier rules stay as tested alternatives behind `SCALE_SET_OFFER` (research.md R26).
10. After any stop, crash or lost session: close the remembered session by its id, open a new one, read how many jobs are assigned, start the difference. Nothing is half-taken.
11. A job is never left assigned without a runner as a normal state; when it happens all the same, the dashboard says so after a minute, and louder on the third assignment.

## The first buildable slice

**Slice B1: one scale set, for one organization and one kind, beside today's registration, behind a switch.** tasks.md, phases 5 to 7.

| | |
| --- | --- |
| What it is | `SCALE_SETS=true`; the operator creates one scale set for an organization target and one kind, puts the target in `beside`, and changes `runs-on` in one workflow to its name. Jobs of that workflow run on the pool's free slots with no runner registered beforehand. |
| What it contains | The migration; the session loop with `record`; `planScaleSets` used with one set (the offer question does not arise); the claim branch with guards and the count; withdrawal of an idle scale-set runner; the rows of "one owner per fact"; `correlate()` given the run id; the scale set's line on the dashboard and the "For" column; `registration` ⇄ `beside`. |
| What it leaves alone | Standing runners, `allocate`, the job observer, the cloud switch, the heartbeat, spend, the worker and its protocol. With the switch off, or the target in `registration`, not one line of it runs. |
| What it does not have | A second scale set of the same kind (refused with the reason until the offer rule is decided); mode `scale_set`; personal accounts; an account maximum; displacement of a standing runner. |
| **Measurements it depends on to be built** | **None beyond the reported GO.** The stand-in plays both ways a job arrives and every unmeasured behaviour as a setting. |
| **Measurements it depends on before it carries real work** | L-08 and L-16 were **reported** in the full run (take-back at 300 s against a 10 s launch; a job queued with nobody listening is assigned on reopening). Still owed: **the run's report file committed**, so that somebody other than the operator has read it; **step 16 of the spike** named in a report (an idle scale-set registration removed through the scale set interface); and a live trial of the slice itself (quickstart.md part C). |
| Measurements it does not depend on | L-06 (with one scale set, a capacity of 0 only matters for "no host" and "held", where the worse outcome is a job assigned and waiting instead of queued and waiting); the offer rule; L-11; L-10. |

**Then**: B2, several accounts on the same slots (the offer rule, the account maximum, mode `scale_set`), which **does** wait for L-06 and L-08; B3, the jobs view, guides, upgrade test and release.

## What the remaining live run must answer

The whole script was run on 2026-12-30 and reported (evidence/spike-run-2026-12-30-full.md). **What was settled by that report, and what a further run — the operator calls it "the repeat" — is still to show:**

| | Question | State | What it decides |
| --- | --- | --- | --- |
| Settled, as reported | Is the capacity a gate, and how fast (L-06) | 0 holds; 1 assigns at once | The hard capacity rule; `SCALE_SET_RENEW_POLL` on; turns can be short |
| Settled, as reported | What happens to an assigned job with no runner (L-08) | 300 s; again at once; a new job id each time; three assignments; then it stays | The job record's aliases; the findings; the offer rule's recommendation |
| Settled, as reported | Nobody listening (L-16); an abandoned session (L-14); a deleted scale set (L-17) | Queued, then assigned on reopening; blocks until closed by id; stays queued | Restart and crash handling; the removal warning |
| Settled, as reported | Which REST job (L-19, L-04) | Not the message's id; `workflowRunId` finds the run | `correlate()` by runner name within the run |
| **Open — the repeat** | **Does a runner that registers after the third assignment get the job?** | Not measured | Whether the third assignment is a dead end or only a long wait; whether offering to all at once could be reconsidered |
| **Open — the repeat** | **Which labels does REST show for a scale set's runner?** | Not measured | Nothing built depends on it; the stray check's wording |
| **Open** | **L-10**: do `[self-hosted, <name>]` or several labels match | Not run in any run | Label lists (research.md R19 item 2) |
| **Open** | **L-11**: a personal account's repository | Not run in any run | Whether personal accounts can ever use this (decision 7) |
| **Open — an addition to the script** | Is a job that was taken back held by a capacity of 0, as a new one is | Not measured (capacity was 1 throughout) | Whether the hard rule keeps a job's remaining assignments unspent while no slot is free |
| **Open — an addition to the script** | Two scale sets of one kind competing for one slot; several jobs through a gap of ten minutes or more; whether the runner id of the one-job configuration is the REST id (research.md R19 items 11, 17) | Not measured | Slice B2 |

**Also asked, without a run**: commit the report files; say how the script that answered the prompts knew what the run page showed; say whether `JobStarted` carries both `runnerId` and `runnerName`, and whether `JobCompleted` carries `result` under that name.

**The rate, as a note**: the installation's REST allowance fell by 141 in the 46 minutes of the run, the server's own requests included. That is not a measurement of the Actions service, and not of the spike alone.

## Decisions for the owner

Ranked, most important first, in plain words. Each is taken by the design in the recommended way and can be reversed. Was eight (2026-12-29); now eleven: three replaced, four new, four restated.

| # | Decision | Recommendation | What it costs / what the alternative costs |
| --- | --- | --- | --- |
| 1 | **Commit the three report files, and make "the repeat"** for what is still open: a late runner after the third assignment, the runner's labels in REST, L-10, L-11. *(The full run itself was made and reported on 2026-12-30.)* | **Yes**, before a scale set carries work that matters, and before two accounts share slots. | Until a report file is in the repository every row is the operator's account and stays pending. The late-runner question decides how bad the third assignment is. |
| 2 | **Build the first slice now**, behind a switch that is off, before that run. *(New.)* | **Yes.** Nothing in it depends on the unmeasured numbers. | Some rework if L-06 or L-16 surprise; the slice itself still works for one account. Waiting instead costs a week or more of calendar time for no information. |
| 3 | *Decided by the owner, 2026-12-30: see "Decided by the owner" below.* | — | — |
| 4 | *Decided by the owner, 2026-12-30: see "Decided by the owner" below.* | — | — |
| 5 | **The switch is per organization served, with a middle position "beside"**: the scale set listens while today's runners stay. Default: as today. Back in one action. *(Refines "beside registration, per account".)* | **Yes.** | In "beside", a place's standing runners still hold slots; a job naming the scale set waits if they fill the host. Without "beside", every workflow of an organization must change on one day. |
| 6 | **Keep the job observer running** for a place served by a scale set. *(New.)* | **Yes, in increment B.** It is what shows which jobs went to paid runners. | About 130 REST requests an hour per account. Turning it off saves those and loses sight of jobs that ran elsewhere until the cloud view reads something else. |
| 7 | **Organizations first; personal accounts when L-11 has been run.** *(New.)* | **Yes.** | Personal accounts stay on registration, with a standing runner per repository. |
| 8 | One scale set per runner group and kind. *(Restated.)* | **Yes.** | Per label set: host labels return to `runs-on`; more sessions. |
| 9 | The name as the only label; `runs-on: <name>`. **The same name in every organization** *(decided by the owner, 2026-12-30: "use the same scale set name in every org")*. The name is derived from the kind of runner and from nothing else — not the account, a host, the runner group or anything random: `running-man-<os>-<arch>` and a short suffix from a fixed table — none for a Linux container (`running-man-linux-arm64`) and for the Mac (`running-man-macos-arm64`), `-sbx` for a sandbox (`running-man-linux-arm64-sbx`), `-vm` for a Proxmox machine *(the three names agreed by the owner, 2026-12-30; `-vm` is ours by the same pattern)*. A way of running the table does not hold gets no name, and creating a scale set for it is refused rather than a name invented. One optional prefix for the whole installation, `SCALE_SET_NAME_PREFIX`, none by default. An operator does not choose the name. A scale set of that name that Running Man did not create (ours is the one whose id GitHub gave at creation) is neither adopted nor deleted: ours is **held** with a plain message. Inside, a scale set is known by (target, name) and by GitHub's id, never by the name alone. | **Yes** until L-10. | One `runs-on` line is valid in every organization; each workflow changes one line when it moves. The short form for a method (the owner's example `…-sbx`) against the method's full name as built is an open detail: see the B1 report. |
| 10 | Routing 01 after this; no heartbeat for a scale-set place. *(Restated.)* | **Yes.** Its signal becomes "listening and a slot free"; the backlog is not exact, because jobs GitHub has not given are not seen. | Building Routing 01 first builds its signal twice. |
| 11 | An account maximum from 1 to 64, none by default. *(Restated.)* | **Yes**, in B2. **Built as recommended** (`PATCH /api/accounts/{installationId}`): it counts every live runner of the account and holds back its scale sets; standing runners keep the maximum of their own row. | Applying it to standing runners too is not built. |
| 12 | **A turn at a busy pool.** *(New; found while building B2, research.md R26.3.)* GitHub gives a scale set its next queued job the instant one of its jobs ends, because the capacity reported is never below its runners. That job is "already assigned" and is started first, so an organization that always has a job queued keeps its slot. | **Accept for now** (built, the default): no job ever sits assigned without a slot. `SCALE_SET_YIELD=in_turn` is built and off; switch it on after checks S-05, S-06 and S-08 of docs/scale-sets.md. | Accepting: an organization can wait as long as another's queue lasts. `in_turn`: nobody is starved; the job that gives way sits assigned, and if the others' jobs take more than five minutes it loses one of its three assignments, with the rest resting on behaviour not measured. |

### Decided by the owner

| Was | Decision (2026-12-30, "Yes" to the recommendation) | Where it is built |
| --- | --- | --- |
| 3 | **Never promise one free slot to two organizations at once.** While free slots ≥ organizations with a scale set of that kind, each has one on offer all the time; when fewer, the free slots go round in turns of about 10 s (a setting), an organization that already has an assigned job served first. | Slice B2: `shared/scale-plan.ts` policy `one_at_a_time`, the default of `SCALE_SET_OFFER`; `SCALE_SET_OFFER_TURN_SECONDS` (10). research.md R26. |
| 4 | **No standing minimum for scale-set places: by demand only.** Registration targets keep theirs. Revisit for kinds that boot a machine. | Nothing to build: no runner is kept for a scale set. research.md R25.8. |

## Complexity Tracking

No constitution principles exist to violate. Deliberate additions, with the simpler alternative rejected:

| Addition | Why | Simpler alternative rejected because |
| --- | --- | --- |
| Two ways of serving a place, and a position with both | Reversibility against a preview interface; workflows moved one at a time; personal accounts may not be eligible | One way only would bet the pool on an unobserved interface |
| A record of every job, beside GitHub's totals | The totals start runners; the record says which job each ran, how long a job has been owed a runner and how often it was taken back | Totals alone cannot order turns or name a job |
| Four offer rules behind one setting | The owner's rule (`one_at_a_time`) is the default; the three weighed before it stay because the scale-plan tests compare them and one measurement (a late runner after the third assignment) could bring `all` back | Deleting them and re-deriving the comparison later |
| A standing runner waits one pass for a slot promised to a scale set | Otherwise Running Man itself would break "never two" every time a standing runner is due a slot | Letting the standing runner take it and repairing afterwards costs the job an assignment's worth of risk |
| Aliases for a job's later ids | Reported: a new job id with every assignment | Keying on run and job name alone would merge two legs of a matrix that show one name |
| Which session this process opened, kept in memory | Two servers on one set of data would otherwise close each other's sessions for ever | Always closing the remembered session |
| Lossless id handling | 64-bit ids are sent back to GitHub for an announced job | Plain `JSON.parse` may silently acquire the wrong job |
| A remembered session id | Taking over at once after a crash | Waiting for GitHub to forget a session, for an unknown time |
