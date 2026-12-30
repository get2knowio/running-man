# Implementation Plan: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Branch**: `claude/modest-rubin-z0lev0` | **Date**: 2026-12-29, increment B re-planned 2026-12-30 | **Spec**: [spec.md](./spec.md)

## Summary

Through 0.8.1 Running Man registers one-job runners ahead of demand, each tied to a repository or an organization, and polls for waiting jobs. This feature serves jobs through GitHub's runner scale sets instead: the server holds one message session per scale set with the account's own App, tells GitHub on each poll how many runners that scale set could have, learns how many jobs GitHub has **assigned** to it, has a host start one runner for each, and mints the one-job configuration when the host claims. Nothing is registered or idle while no job is assigned.

**As first planned the server "took" each waiting job when a slot was free for it. Both live runs, as the operator reported them, show GitHub assigning jobs directly, with nothing to take (research.md R21, R22). Increment B is re-planned around that in research.md R23; this plan's sections "The re-planned design in short", "The first buildable slice", "What the remaining live run must answer" and "Decisions for the owner" are of 2026-12-30.**

**The approach is the owner's decision of 2026-12-29: the HTTP calls are made by the server itself, in TypeScript, behind the GitHub port — no Go helper.** GitHub publishes only a Go client and no reference, so [research.md](./research.md) R1 traces every call to that client's source, and **increment A is a spike with tests that proves those calls on one organization before anything else is built.**

The earlier registration stays, per account. The worker protocol does not change.

## Technical Context

**Language/Version**: TypeScript on Bun (as today). No new language, no new process.
**Primary Dependencies**: none added. `fetch`, the existing `CredentialStore`, Hono, `bun:sqlite`.
**Storage**: SQLite; increment B adds one migration, **number 13** (`main` is at 10; 11 and 12 are spoken for by unmerged branches and are empty placeholders here: data-model.md; increment A: none).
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
| R-11 | **A reported capacity of 0 does not hold a job back, or a raised capacity is acted on slowly.** The capacity is the only gate there is. | **Not measured (L-06).** | If 0 does not hold: every waiting job is assigned at once; the server can still order starts and still works for one account, but cannot keep any job from GitHub's take-back, and the states "no host" and "held" cannot keep jobs at GitHub. Report and decide again before several accounts share slots. If a raise is slow: no "in turns" offer. The first slice does not depend on either. |
| R-12 | **An assigned job is taken back before a host has its runner up**, or the third take-back ends badly. | **Not measured (L-08).** Reported: 10 s from assigned to started for a container. | The path from "assigned" to "claim" has no slow step. A late runner still serves the job when it is assigned again (shown against the stand-in; to be seen live). The offer rule is chosen with the numbers. A kind that starts slowly is not put on a scale set before its start time is compared with them. |
| R-13 | **After a gap without a session, waiting jobs are not assigned when one opens** (a third-party report). | **Not measured** (L-16 in part; a longer check is owed). | The server does what the totals say and shows the gap; the dashboard warns before a planned stop while jobs wait. No way to make GitHub look again is known. Until measured, a scale set carries no work that cannot wait for a person to notice. |
| R-14 | **The same job counted or handled twice**, because the runner is in the REST list and the job is in the observer's listings. | By design. | One owner per fact, tested row by row ([contracts/scale-set-session.md](./contracts/scale-set-session.md) §8). |
| R-15 | **The message's job id changes when an assignment is taken back**, so one job becomes several records. | Assumed stable; seen in the L-08 part of the remaining run. | Only the take-back count would be wrong; attempts are then joined by run id and job name for display. |
| R-1 | **A preview interface without a reference**; `api-version=6.0-preview`. | Standing. | The earlier registration kept per target, back in one action. Wire knowledge in one pure module with the source line beside each call. |
| R-10 | **Jobs might be announced after all**, somewhere or some day. | Reported assigned directly, twice, one organization. | An announced job is taken at once and is then an assigned one; tested in both ways. |
| R-16 | **`main` has moved** (0.9.1, stored-data change 10, the "For" column) since this branch was cut. | Known. | Increment B's first task merges `main` and takes the next free release and change numbers. |
| R-6 | A personal account cannot have a scale set. | Not measured (L-11, optional). | Personal accounts are not in increment B. |
| R-9 | Two instances of Running Man on one account. | Standing. | The second gets `conflict` and shows "taking over" forever; the session owner name carries the instance id and is shown. |
| R-17 | The upgrade cannot be rolled back without a restore. | Standing. | Stated; `SCALE_SETS` off by default, so an upgrade changes nothing that runs. |
| R-2, R-3, R-4, R-7 | The token exchange; the long poll from Bun; the runner group as boundary; 64-bit ids. | **Reported as passing** (L-01, L-02; L-05; L-13; L-04: request id 0, run ids of 11 digits). | Lossless ids stay built. L-13 rests on one job and three minutes each time: the acceptance run repeats it. |
| R-5 | A late acquire is not possible. | **Moot**: nothing is acquired. | — |
| R-8 | A job waits unseen while the server is down. | See R-13. | — |

## The re-planned design in short

1. GitHub assigns jobs to a scale set; the server takes nothing (0 acquire calls in a run that finished a job).
2. One scale set per organization's runner group and kind; its name is the `runs-on` line; one session each.
3. The only gate is the capacity sent with each poll: never below the live runners, raised by the free slots the scale set is offered, renewed at once when it changes.
4. Runners are started from GitHub's count: assigned jobs less live runners, in rounds over accounts, on the host with the most free slots; the same count is checked at claim.
5. A runner belongs to its scale set; `JobStarted` says which job it got. The job record is keyed by the message's job id; the REST job is found by the runner's name within the run (one request, today's `correlate()`).
6. The runner is in the REST list, so reconciliation, stray detection and host recovery work unchanged; allocation, the REST removal and demand skip it; one owner per fact.
7. No standing runner and nothing warm; a job waits the launch time (10 s reported for a container).
8. A target is `registration`, `beside` or `scale_set`; back in one action; everything behind `SCALE_SETS`, off by default.
9. Several accounts on the same slots: how a free slot is offered is the open decision; three rules built, the default chosen with L-06 and L-08.
10. After any stop, crash or lost session: open a session, read the totals, start the difference. Nothing is half-taken.

## The first buildable slice

**Slice B1: one scale set, for one organization and one kind, beside today's registration, behind a switch.** tasks.md, phases 5 to 7.

| | |
| --- | --- |
| What it is | `SCALE_SETS=true`; the operator creates one scale set for an organization target and one kind, puts the target in `beside`, and changes `runs-on` in one workflow to its name. Jobs of that workflow run on the pool's free slots with no runner registered beforehand. |
| What it contains | The migration; the session loop with `record`; `planScaleSets` used with one set (the offer question does not arise); the claim branch with guards and the count; withdrawal of an idle scale-set runner; the rows of "one owner per fact"; `correlate()` given the run id; the scale set's line on the dashboard and the "For" column; `registration` ⇄ `beside`. |
| What it leaves alone | Standing runners, `allocate`, the job observer, the cloud switch, the heartbeat, spend, the worker and its protocol. With the switch off, or the target in `registration`, not one line of it runs. |
| What it does not have | A second scale set of the same kind (refused with the reason until the offer rule is decided); mode `scale_set`; personal accounts; an account maximum; displacement of a standing runner. |
| **Measurements it depends on to be built** | **None beyond the reported GO.** The stand-in plays both ways a job arrives and every unmeasured behaviour as a setting. |
| **Measurements it depends on before it carries real work** | **L-08, first take-back**: that it comes later than a host needs to have a runner up (reported launch: 10 s), or that a late runner still gets the job. **L-16**: that a job queued while the server is stopped is assigned when it listens again — otherwise every restart of the server can strand jobs, and the slice is for workflows a person watches. **Step 16 of the spike**: that an idle scale-set registration can be removed through the scale set interface. |
| Measurements it does not depend on | L-06 (with one scale set, a capacity of 0 only matters for "no host" and "held", where the worse outcome is a job assigned and waiting instead of queued and waiting); the offer rule; L-11; L-10. |

**Then**: B2, several accounts on the same slots (the offer rule, the account maximum, mode `scale_set`), which **does** wait for L-06 and L-08; B3, the jobs view, guides, upgrade test and release.

## What the remaining live run must answer

The operator runs the whole script once more, without `--deciding-only`: about an hour. Ranked by what it decides. "Before B" means before the part of increment B named; the first slice can be built now.

| Rank | Check | The question, in plain words | What it decides | Needed before |
| --- | --- | --- | --- | --- |
| 1 | **L-08** (step 13; `--wait-assigned 90` for the whole picture) | A job is given to us and gets no runner. After how many seconds is it taken back? How does that grow? What happens after the third time — does it wait, stall or fail? Is it the same job id each time? | The offer rule (decision 3). Whether anything must be kept warm (decision 4). The sentence the dashboard shows. | B2; and before B1 carries real work |
| 2 | **L-06** (step 12) | With capacity 0, does a waiting job stay away from us, and do the totals show it? When the capacity goes to 1, how many seconds until it is given? | Whether capacity is a lever at all. Whether "in turns" can work. Whether waiting jobs can be counted. | B2 |
| 3 | **L-16** (steps 12, 15) | With nobody listening, does the job stay queued? When we listen again, is it given to us without anything else happening? | Whether a restart of the server is safe for waiting jobs. | Before B1 carries real work |
| 4 | **L-14** (steps 6, 17) | After a crash, how long does GitHub hold the old session? | How long a restart is blind. | B3 (wording) |
| 5 | **L-09, L-15** | Do messages of a lost session come again? Do polls count against the REST allowance? | Whether a job's end can be missed for good; the request estimate. | B3 |
| 6 | Step 16; **L-17** | Removing a registration nobody used; what a job naming a deleted scale set shows. | The idle withdrawal; the removal dialog. | Before B1 carries real work (step 16) |
| 7 | **L-11** (`--personal-repo`), **L-10** (`--labels`) | Personal accounts; several labels. | Whether personal accounts can ever use this; label lists. | Increment C |

**Also asked, without a run**: commit both report files; say how the runner-starting script received the one-job configuration; say whether the report shows the runner's REST id beside the id from the one-job configuration call.

**Not in the script, owed before several accounts share slots** (research.md R19, items 11 and 17): two scale sets of one kind competing for one slot; lowering the capacity under an assigned job; several jobs through a gap of ten minutes or more.

**Can be built now, behind the switch, with the stand-in playing both ways**: all of slice B1; `planScaleSets` with all three offer rules and their fuzz tests; the stand-in's settings for take-back times, the end after the third, the delay after a raised capacity and the gap; the dashboard; the docs with every unmeasured sentence marked.
**Must wait for the run**: the default offer rule and its dwell time; a second scale set of one kind on the same slots; the wording of what a waiting job faces; putting real work on it.

## Decisions for the owner

Ranked, most important first, in plain words. Each is taken by the design in the recommended way and can be reversed. Was eight (2026-12-29); now eleven: three replaced, four new, four restated.

| # | Decision | Recommendation | What it costs / what the alternative costs |
| --- | --- | --- | --- |
| 1 | **Make the remaining live run** (the whole script, about an hour) and commit both reports. *(Replaces "run the spike".)* | **Yes**, before a scale set carries real work, and before two accounts share slots. | An hour, five workflow starts by hand. Without it the rule for sharing slots is a guess about how GitHub treats a job it gave us and we could not run, and a server restart may strand jobs without our knowing. |
| 2 | **Build the first slice now**, behind a switch that is off, before that run. *(New.)* | **Yes.** Nothing in it depends on the unmeasured numbers. | Some rework if L-06 or L-16 surprise; the slice itself still works for one account. Waiting instead costs a week or more of calendar time for no information. |
| 3 | **How a free slot is offered when several accounts could use it.** (a) To all at once: no slot idles, but in a rush two jobs can be given to us for one slot, and the second waits with GitHub's take-back running — up to three times, the end unmeasured. (b) In turns: never a job without a slot, but a free slot can sit unused for some seconds per other account while your job waits unseen. (c) To all while there is room, in turns once the pool has been full. *(Replaces "take a job only when a slot is free".)* | **(c), provisionally. To be confirmed with L-06 and L-08.** If a take-back turns out harmless, (a) is simpler and should be chosen. If a raised capacity is acted on slowly, (b) and (c) do not work and (a) it is. | (a): a job may burn GitHub's three attempts while another account's long jobs hold the slots. (b): up to the dwell time (planned 20 s) × the other accounts, on each slot, even when only one account is busy. (c): the most code of the three. |
| 4 | **No standing minimum for places served by a scale set.** You chose "By demand, with a small standing minimum" for the earlier registration; a scale set can keep a registered idle runner too (GitHub's own listener can), but it ties a slot to one account again. *(Replaces "no warm runners".)* | **By demand only.** Revisit if L-08 shows a job is taken back faster than a host can start a runner, or for a kind that boots a machine. | Every job waits the launch (10 s reported for a container). The alternatives: a registered idle runner per scale set costs one slot per account and an idle registration at GitHub; a warm unregistered sandbox costs a worker change. |
| 5 | **The switch is per organization served, with a middle position "beside"**: the scale set listens while today's runners stay. Default: as today. Back in one action. *(Refines "beside registration, per account".)* | **Yes.** | In "beside", a place's standing runners still hold slots; a job naming the scale set waits if they fill the host. Without "beside", every workflow of an organization must change on one day. |
| 6 | **Keep the job observer running** for a place served by a scale set. *(New.)* | **Yes, in increment B.** It is what shows which jobs went to paid runners. | About 130 REST requests an hour per account. Turning it off saves those and loses sight of jobs that ran elsewhere until the cloud view reads something else. |
| 7 | **Organizations first; personal accounts when L-11 has been run.** *(New.)* | **Yes.** | Personal accounts stay on registration, with a standing runner per repository. |
| 8 | One scale set per runner group and kind. *(Restated.)* | **Yes.** | Per label set: host labels return to `runs-on`; more sessions. |
| 9 | The name as the only label; `runs-on: <name>`. **The same name in every organization** *(decided by the owner, 2026-12-30: "use the same scale set name in every org")*. The name is derived from the kind of runner and from nothing else — not the account, a host, the runner group or anything random: `running-man-<os>-<arch>` for a container (`running-man-linux-arm64`), with the method appended for any other way of running (`running-man-linux-arm64-<method>`), and `darwin` written `macos`. One optional prefix for the whole installation, `SCALE_SET_NAME_PREFIX`, none by default. An operator does not choose the name. A scale set of that name that Running Man did not create (ours is the one whose id GitHub gave at creation) is neither adopted nor deleted: ours is **held** with a plain message. Inside, a scale set is known by (target, name) and by GitHub's id, never by the name alone. | **Yes** until L-10. | One `runs-on` line is valid in every organization; each workflow changes one line when it moves. The short form for a method (the owner's example `…-sbx`) against the method's full name as built is an open detail: see the B1 report. |
| 10 | Routing 01 after this; no heartbeat for a scale-set place. *(Restated.)* | **Yes.** Its signal becomes "listening and a slot free"; the backlog is not exact, because jobs GitHub has not given are not seen. | Building Routing 01 first builds its signal twice. |
| 11 | An account maximum from 1 to 64, none by default. *(Restated.)* | **Yes**, in B2. | — |

## Complexity Tracking

No constitution principles exist to violate. Deliberate additions, with the simpler alternative rejected:

| Addition | Why | Simpler alternative rejected because |
| --- | --- | --- |
| Two ways of serving a place, and a position with both | Reversibility against a preview interface; workflows moved one at a time; personal accounts may not be eligible | One way only would bet the pool on an unobserved interface |
| A record of every job, beside GitHub's totals | The totals start runners; the record says which job each ran, how long a job has been owed a runner and how often it was taken back | Totals alone cannot order turns or name a job |
| Three offer rules behind one setting | The choice needs two numbers nobody has measured | Building one and guessing |
| Lossless id handling | 64-bit ids are sent back to GitHub for an announced job | Plain `JSON.parse` may silently acquire the wrong job |
| A remembered session id | Taking over at once after a crash | Waiting for GitHub to forget a session, for an unknown time |
