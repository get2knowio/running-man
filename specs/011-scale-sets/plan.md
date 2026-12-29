# Implementation Plan: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Branch**: `claude/modest-rubin-z0lev0` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md)

## Summary

Through 0.8.1 Running Man registers one-job runners ahead of demand, each tied to a repository or an organization, and polls for waiting jobs. This feature takes jobs through GitHub's runner scale sets instead: the server holds one message session per scale set with the account's own App, learns of waiting jobs, grants each a free slot on any host offering that kind, and mints the one-job configuration when the host claims. Nothing is registered or idle while no job waits.

**The approach is the owner's decision of 2026-12-29: the HTTP calls are made by the server itself, in TypeScript, behind the GitHub port — no Go helper.** GitHub publishes only a Go client and no reference, so [research.md](./research.md) R1 traces every call to that client's source, and **increment A is a spike with tests that proves those calls on one organization before anything else is built.**

The earlier registration stays, per account. The worker protocol does not change.

## Technical Context

**Language/Version**: TypeScript on Bun (as today). No new language, no new process.
**Primary Dependencies**: none added. `fetch`, the existing `CredentialStore`, Hono, `bun:sqlite`.
**Storage**: SQLite, migration 10 in increment B (increment A: none).
**Testing**: `bun test`; injected `ScaleSetPort`, `FakeGitHub` extended, controllable clock, stand-in workers; no `mock.module`, no sleeps. Live checks are rows in evidence, LIVE VALIDATION PENDING.
**Target Platform**: the server's container; hosts unchanged.
**Project Type**: web service with a worker binary (unchanged).
**Performance Goals**: a waiting job granted within one poll cycle; SC-008.
**Constraints**: the hard rules of `CLAUDE.md`; at most 32 sessions; no REST job listings for scale-set accounts.
**Scale/Scope**: up to 8 Apps, 16 targets, 4 kinds, 32 scale sets, 8 hosts.

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template: **PASS (vacuous)**, before and after design. The hard rules of `CLAUDE.md` are checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on any deployment platform; standalone Dockerized app | One process, one image, as today. The rejected Go helper would have added a second binary to that image; it is not built. Nothing here names a platform. |
| The server never talks to a container engine | Untouched. A grant creates a runner row; the host is told `start` over the existing channel and does everything else. The spike script prints a command for the owner to run on a machine of theirs; it runs no engine. |
| Long-lived GitHub credentials stay on the server | App keys stay sealed where they are. The three derived tokens (registration, admin, queue) live in the server's memory only. The worker receives what it receives today and nothing else. |
| The JIT runner config is never stored, logged or put on a command line | Minted at claim, returned once in the existing field, passed by the worker in the environment only (unchanged). The port never logs a body; errors carry no body. The spike never prints the configuration: it writes it once to a named pipe, and prints a command that reads the pipe into the environment of the runner's container ([quickstart.md](./quickstart.md)). The redaction guard and the evidence scan cover the new tables and the spike's report. |
| Architecture is established by measurement, never from labels or names | A scale set's kind is an offering key hosts measured. A scale set's name is a queue's name and decides nothing about architecture. A job's repository comes from GitHub's message and the place, never from a label. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R19 lists twelve; tasks.md ends with filing them and a grep. (This design session files none: it may not write to GitHub.) |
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

### Source Code — increments B and C (sketch; re-planned when A's report is in)

```text
shared/grants.ts (+test)            # planGrants
src/db/schema.ts                    # migration 10
src/db/scale-sets.ts (+test)        # scale_sets, scale_set_jobs, scale_set_events
src/core/scale-set-session.ts       # the loop of contracts/scale-set-session.md, one per scale set
src/core/scale-set-guards.ts        # "as Running Man left it"
src/core/grant.ts                   # applies planGrants: acquire, runner rows
src/core/claim.ts                   # a scale-set runner mints from the scale set; count check
src/core/reconciler.ts, capacity.ts # slots shared by both ways
src/core/spend.ts, snapshot.ts      # both tables
src/core/account-mode.ts            # increment C: moving an account
src/routes/api.ts                   # contracts/operator-api.md
frontend/                           # scale sets list, create dialog, account mode
docs/scale-sets.md, docs/operator-guide.md, README.md
```

**Structure Decision**: the existing layout. `shared/` holds pure code used by tests on both sides; `src/github/` is the only place that knows the wire; `src/core/` never builds a URL.

## Design Notes

- **Why the split into `scale-set-wire.ts` (pure) and `scale-sets.ts` (I/O).** The wire is the risk. Kept pure, each request and response is a table-driven test against bodies taken from the Go client's types, and the spike can print exactly what it is about to send.
- **A session loop per scale set, not one scheduler.** Each loop is a small state machine with its own backoff; one that fails touches nothing else (FR-040). Grants are computed across the sets of one kind, from the database, by a pure function, whenever a message arrives, a slot frees or a host changes.
- **The database is the truth about who gets a runner; GitHub's totals are the check.** A runner row is bound to a job request under a unique index. The count check at claim uses GitHub's last totals. Either alone would allow a surplus; together they do not.
- **Acquire on grant** keeps "taken by us" and "has a slot" the same thing. It rests on one unverified reading (L-07) and has a one-constant fallback to GitHub's own controller's behaviour. **Revised 2026-12-29 (research.md R21): this note holds only where GitHub announces jobs. By the first live run as reported, and by GitHub's own client, a job can be assigned to the scale set with nothing to take. Then the reported capacity is the only gate, runners are started up to GitHub's count of assigned jobs, and a runner is not bound to a request. `src/core/grant.ts` and `shared/grants.ts` are re-planned in T017; `src/github/scale-sets.ts` and the wire need no change, they carry both ways already.**
- **The database is not the truth about which job a runner is for** (revises the note above, R21): GitHub gives a free runner of the scale set a job. The database records which scale set a runner was started for and, from `JobStarted`, which job it got.
- **Claim is where registration happens, as today.** `claimLaunch` gains one branch: a runner with a `scale_set_id` runs the guards, the count check, then `generateScaleSetJitConfig`. Everything around it (measurement, expiry, cancellation, revocation) is unchanged.

## What this changes in earlier features

| Feature | Change |
| --- | --- |
| 010 targets, runner groups | Unchanged. A target gains a `mode`. The runner group is the same group and the same checks. |
| 010 `allocate`, standing minimum | Unchanged for registration targets; given less capacity when scale-set jobs hold slots. Not used for scale-set targets. |
| 006 job observer | Unchanged for registration targets. Not run for scale-set targets. |
| 006 cloud switch | Unchanged; a scale-set account's own value is its scale set's name (increment D). |
| 008 heartbeat | Unchanged for registration accounts; not offered for scale-set accounts. |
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
| S7 | **More runners than jobs** would be idle registrations able to take a later job unobserved. | Unique binding of runner to request; count check at claim; withdrawal of a runner with nothing to take after 120 s; GitHub refuses removing a busy runner. | A window of up to 120 s in which a surplus runner could take a job of the same set — a job that was going to be served anyway. |
| S8 | **Names leaking.** | Nothing about the account, repository or job crosses the worker interface; evidence uses placeholders; the spike's report prints shapes. | The scale set's name is in `StartRunner.labels` (the operator chose it; a host sees it). Runner names are visible in the organization, as today. |
| S9 | **Adopting or deleting somebody else's scale set.** | Nothing is ever adopted; only recorded ids are touched; a name found in use is refused. | None known. |
| S10 | **One account exhausting the pool.** | Rounds; an optional maximum per account; a standing minimum for registration accounts is never taken. | Inside one account, a busy repository delays its siblings (GitHub's order). |
| S11 | **An interface with no published reference changes.** | Unknown answers hold only the affected set, say so, and never loop; the account can be moved back to registration; the pinned commit of the client is recorded and compared on a schedule (deferred issue 5). | A silent change in *meaning* with unchanged shapes would not be detected by parsing; the totals-against-record check (FR-039) is the net. |
| S12 | **The spike script** handles real credentials on the owner's machine. | It reads the App key through the same sealed store or from a file the owner names, never from an argument; prints no token; writes the one-job configuration only to a pipe; deletes what it created in a `finally` and on signals; its report is scanned. | The owner runs a runner by hand for one job in a repository of their choice. |
| S13 | **Jobs from forks.** | Private repositories only; GitHub's own setting governs forks. Scale-set messages do not say who triggered a run ([research.md](./research.md) R2), which is why public repositories stay out of scope. | Unchanged. |

## Risks and how they are handled

| # | Risk | Handling |
| --- | --- | --- |
| R-1 | **A preview interface without a reference**; `api-version=6.0-preview`. | Increment A before anything else. The earlier registration kept per account, moving back is one action. Wire knowledge in one pure module with the source line beside each call. |
| R-2 | The token exchange (`runner-registration`, `RemoteAuth`) needs something the source does not show (a header, a delay). | The spike captures status, headers (names and shapes) and timing of each of the three steps (L-01, L-02); the client's own 401/403 retry is copied. |
| R-3 | The long poll misbehaves from Bun's `fetch`. | L-05 with two fallbacks; if both fail the spike reports "not doable from this stack" in its first line and the owner's decision is revisited — it is not designed around. |
| R-4 | The runner group does not bound a scale set. | L-13 first; a constant disables organization scale sets. |
| R-5 | A late acquire is not possible. | L-07; one constant; both paths tested. |
| R-10 | **Jobs are assigned directly, not announced** (R21; reported for the first live run). Taking a job late is then not a lever at all. | The spike handles both ways and names which one occurred (L-07). Increment B's grant is re-planned around the reported capacity (T017). |
| R-11 | A reported capacity of 0 does not hold a job back. | L-06. If it does not, nothing holds a job back where jobs are assigned directly; report and stop before B. |
| R-12 | An assigned job is taken back before a host has its runner up. | L-08 measures the time. The path from "assigned" to "claim" has no slow step; a runner that comes up after a take-back still serves the re-assigned job (shown in the spike against the stand-in; to be seen live). |
| R-13 | After a gap without a session, waiting jobs are not assigned when a session opens (a third-party report, R21). | Not settled by the spike. A live check is owed before B is accepted (research.md R19, item 11). |
| R-6 | A personal account cannot have a scale set. | L-11; such accounts stay on registration, which is kept anyway. |
| R-7 | 64-bit ids. | Lossless handling built and tested regardless. |
| R-8 | A job waits unseen while the server is down. | It waits at GitHub (expected; L-16); on start it is announced or shows in the totals. Routing 01 addresses the availability side. |
| R-9 | Two instances of Running Man on one account. | The second gets `conflict` and shows "taking over" forever; the session owner name carries the instance id and is shown. |
| R-10 | `0.9.0` cannot be rolled back without a restore. | Stated; increment A has no migration so that the decision to proceed is made on evidence. |

## Decisions for the owner

Ranked. Each is taken by the design in the recommended way and can be reversed.

| # | Decision | Recommendation | The alternative costs |
| --- | --- | --- | --- |
| 1 | Run the live spike (increment A) on one organization before building B | **Yes.** About an hour with one test repository; a quarter of an hour for the verdict alone. Run once on 2026-12-29, stopped before the verdict; **to be run again** with the script as it now is. | Building B on readings; any wrong one is found late. |
| 2 | Scale sets beside registration, per account; registration the default until acceptance | **Yes** | Replacing registration outright removes the way back from a preview interface. |
| 3 | One scale set per account and kind (per repository for a personal account) | **Yes** | Per label set: host labels return to `runs-on`; more sessions. |
| 4 | Name as the only label; `runs-on: <name>` | **Yes** until L-10 | Keeping today's label lists working needs unverified matching rules. |
| 5 | ~~Take a job only when a slot is free (fallback: take all)~~ **Replaced 2026-12-29 (R21):** how one free slot is offered to several accounts — to all at once, or in turns | **None yet**; after the rerun's L-06 and L-08 | All at once: a job may be assigned with no slot and wait against GitHub's take-back clock. In turns: a slot can idle while another account's job waits unseen. |
| 6 | No warm runners | **Yes** | A warm runner is an idle registration tied to one account. |
| 7 | Routing 01 after increment C, re-scoped; no heartbeat for scale-set accounts | **Yes** | Building Routing 01 first builds its signal twice. |
| 8 | Account maximum 1–64, none by default | **Yes** | — |

## Complexity Tracking

No constitution principles exist to violate. Deliberate additions, with the simpler alternative rejected:

| Addition | Why | Simpler alternative rejected because |
| --- | --- | --- |
| Two ways of serving an account | Reversibility against a preview interface; personal accounts may not be eligible | One way only would bet the pool on an unobserved interface |
| A record of every job request | Fair turns need queue times; recovery needs to know what was taken; savings need the job | Counting only GitHub's totals cannot order turns or attribute savings |
| Lossless id handling | 64-bit ids are sent back to GitHub | Plain `JSON.parse` may silently acquire the wrong job |
| A remembered session id | Taking over at once after a crash | Waiting for GitHub to forget a session, for an unknown time |
