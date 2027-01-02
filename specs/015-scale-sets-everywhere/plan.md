# Implementation Plan: Scale Sets for Every Kind of Runner, With No Standing Runners

**Branch**: `claude/spec-scale-sets-everywhere` | **Date**: 2027-01-02 | **Spec**: [spec.md](./spec.md)

## Summary

Running Man 0.15.2 serves an organization through a scale set only *beside* its standing runners, only for Linux containers, and divides a host's limit between its kinds by fixed numbers. This feature lets an organization be served with **no standing runner** (a position per organization and runner type), gives each architecture **three scale sets** between which a job chooses (a container only, a sandbox-class runner only, or either), lets hosts pool by what they measured, lets **a host's open slots serve any of its kinds**, finishes **automatic routing** in the one variable the cloud switch writes, and makes scale sets **what a new organization starts with**, with standing runners for organizations deprecated in stages.

It is seven increments. A is live checks of what is deployed and ships nothing. B to G each ship alone and each can be gone back from in one action. B to F can be checked on a lab with one organization and two hosts; G is checked by adding a second organization, which is what it is for.

The owner answered the eight questions of the first draft on 2027-01-02 ([spec.md](./spec.md), Clarifications). Answer 4 changed the design: the third scale set, "any". Answer 7 added increment G.

**Nothing in this plan was run against GitHub.** What it leans on is REPORTED or NOT MEASURED, as [spec.md](./spec.md) "Numbers" says row by row. The worker and its protocol are expected not to change.

## Technical Context

**Language/Version**: TypeScript on Bun, as today. No new language, no new process.
**Primary Dependencies**: none added.
**Storage**: SQLite. Three additive stored-data changes, with increments B, F and G (the next free numbers when each is built; `main` is at 12). [data-model.md](./data-model.md).
**Testing**: `bun test`; the stand-in for GitHub's Actions service and `FakeGitHub` extended; a controllable clock; stand-in workers, one of which reports the sandbox kind; no `mock.module`, no sleeps. Live checks are rows in [evidence/README.md](./evidence/README.md), LIVE VALIDATION PENDING.
**Target Platform**: the server's container; hosts unchanged.
**Project Type**: web service with a worker binary (unchanged).
**Performance Goals**: SC-004 (a container runner being started within 30 s of the assignment), SC-005 and SC-015 (a job given a sandbox started within 90 s).
**Constraints**: the hard rules of `CLAUDE.md`; at most 32 sessions; the variable written at most six times an hour per place by the automatic rule; the worker interface unchanged.
**Scale/Scope**: up to 8 hosts, 6 requests in the table (three for each of two architectures), 16 targets, 32 scale sets: ten organizations on one architecture, five on two.

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template: **PASS (vacuous)**, before and after design. The hard rules of `CLAUDE.md` are checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on a deployment platform; a standalone Dockerized app | One process, one image, as today. Nothing names a platform or a provider of hosted runners: a fallback is "a destination", by its labels. |
| The server never talks to a container engine or a hypervisor | A start is a runner row and a `start` over the existing channel. The sandbox is made, validated and removed by its host's worker (013); the server learns only what the worker reports. For the set "any" the server chooses a kind the host offers; the host does what it does for that kind today. |
| Long-lived GitHub credentials stay on the server | Unchanged. Every scale set uses the organization's App through the same port as the container one. Routing writes a variable with the App's existing permission. |
| The one-job configuration is never stored, logged or put on a command line | Obtained at the claim, after the sandbox passed its validation, returned once (011 FR-020; 013). No new place handles it. |
| Architecture is established by measurement, never from labels or names | A runner type's architecture is the one in the host's offering key, which the host measured and the server judged. A scale set's name follows from its request and decides nothing. A routing key (`linux_arm64_any`) is a name for a request and is never read back to decide an architecture. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R10 lists six texts to be filed and the existing issues touched; tasks.md ends with filing them. This session files none: it may not write to GitHub. |

## Project Structure

### Documentation (this feature)

```text
specs/015-scale-sets-everywhere/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── tasks.md
├── contracts/
│   ├── operator-api.md        # changes to 011's, 010's and 006's routes
│   ├── switch-variable.md     # additions to 006's: the own value, the map, the automatic rule
│   └── host-slots.md          # changes to 008's division of a host's limit and to 011's number; the set "any"
├── checklists/requirements.md
└── evidence/README.md         # the live-check rows NA, NB, NC, ND, NE, NF, NG
```

`specs/011-scale-sets/contracts/github-port.md`, `scale-set-session.md` and `worker-api.md`, and 013's contracts, are **not** changed by the design. Where the build finds it must change one, that is stated there first.

### Source Code, by increment

```text
Increment A   no code. docs/scale-sets.md and specs/011-scale-sets/evidence/ gain what was seen.

Increment B   shared/runner-type.ts (+test)        typeOf, the class table; requestOf, servedBy, scaleSetNameOf by request
              src/db/schema.ts                     the first change: target_positions, scale_sets.request,
                                                   scale_set_jobs.claimed_at and served_by
              src/db/targets.ts, scale-sets.ts     positions; sets by request
              src/core/positions.ts (+test)        moves, what a move would do, the heartbeat refusal both ways
              src/core/scale-sets.ts               changeTargetMode becomes a wrapper; not_in_this_release goes
              src/core/capacity.ts                 a target is "not serving" for the allocation where its position is scale_set_only
              src/core/update.ts                   a host with nothing due is back without "Go on" (#262)
              src/core/snapshot.ts, landscape.ts   "ready" for an empty host; the job that asks for standing runners nobody keeps
              src/routes/api.ts                    /targets/{id}/positions
              frontend/src                         the position per type; the confirmation; the home page's sentence
              tests/integration/scale-set-only.test.ts

Increment C   src/core/scale-sets.ts               the sandbox request creatable; macOS guest still kind_not_yet
              src/core/scale-set-plan.ts           sets grouped by request, the kinds that serve it on each host
              src/db/scale-sets.ts                 claimed_at written; the times of FR-036
              src/routes/api.ts                    /requests/{request}/scale-sets
              frontend/src                         the sandbox set's row: times, hosts without a template
              tests/integration/scale-set-sandbox.test.ts   with a stand-in host that reports the sandbox kind
              tests/integration/worker-wire.test.ts         unchanged and green: the proof that no worker change was needed

Increment D   shared/host-room.ts (+test)          hostRoom: held, open, usable
              shared/scale-plan.ts (+tests)        one plan over all requests; the host by FR-027; the fuzz of SC-008
              shared/capacity.ts                   the standing part only is divided; no lowering for the sum across kinds
              src/core/capacity.ts, scale-set-room.ts   room per host, not per host and kind; an owed job of any request before a standing runner
              shared/resources.ts                  the most memory the limits allow, by mix
              frontend/src                         the host card: open, shared or not, the memory line
              tests/integration/scale-set-shared-slots.test.ts   two hosts, two requests (takes in #264)

Increment E   shared/scale-plan.ts (+tests)        the request "any": the class chosen at the launch, a sandbox set first
                                                   for a sandbox slot, the number with each slot once; the fuzz extended
              src/core/scale-sets.ts               the set "any" creatable; created with the others; left out first at the ceiling
              src/core/scale-set-plan.ts           served_by written when the runner is started; "served by containers only" and why
              src/routes/api.ts                    the set's row: served by, the last ten
              frontend/src                         the row of a set "any"
              docs/scale-sets.md, docs/engine-runners.md, docs/operator-guide.md   the three names; what to try before naming "any"
              tests/integration/scale-set-any.test.ts

Increment F   shared/routing.ts (+test)            canTake's inputs, routeDecision, variableValue, the two forms
              shared/cloud.ts                      a scale set's name as an own value; the state "mixed"
              src/db/schema.ts                     the second change: routing_places, routing_entries, routing_events
              src/core/routing.ts (+test)          the rule on the reconciler's pass; writes through cloud-switch's one queue
              src/core/cloud-switch.ts             writes the list's own value explicitly for a scale-set-only type
              src/core/heartbeat.ts                not offered for a place with automatic routing
              src/routes/cloud.ts                  /routing
              frontend/src                         the routing panel: per request, the lines, the record
              docs/cloud-runners.md, docs/scale-sets.md, docs/engine-runners.md, docs/availability-heartbeat.md
              tests/integration/routing.test.ts

Increment G   src/db/schema.ts                     the third change: targets.started_with
              src/core/targets.ts (the adding of an organization), src/core/positions.ts
                                                   a new organization: its sets created in the confirmation of adding it,
                                                   scale_set_only for the types in the release's list, nothing standing
              src/core/snapshot.ts, frontend/src   the adding page; the deprecation line per organization and type (stage 2, behind the release's switch)
              docs/several-repositories.md, docs/scale-sets.md, docs/operator-guide.md   adding an organization; the two-organization checks; what stays standing
              tests/integration/scale-set-new-organization.test.ts
```

**Structure decision**: the existing layout. Pure decisions go in `shared/` with tables and random cases beside them; the core applies them; nothing new talks to GitHub except through the existing ports.

## Design Notes

- **The position replaces the mode** ([research.md](./research.md) R2). It is the only new stored fact of increment B; withdrawing the standing runners is the allocation's existing "not serving", answered per runner type.
- **A request above the runner type** ([research.md](./research.md) R3). A scale set is for a request; two of the three requests are served by exactly one runner type, so increments B to D read as if a set were "per type". The third, "any", is why the word is needed: it is the only set whose runner's class is chosen by the server.
- **One plan over all requests** ([contracts/host-slots.md](./contracts/host-slots.md)). In increments B and C the plan still runs per request on slots divided as today, so each is the smallest change that can be checked live. Increment D changes what "free" means, in one pure function, and is the riskiest step: it touches 008's division of a host's limit.
- **The sandbox set needs no new mechanism** ([research.md](./research.md) R6): the launch, the validation before the claim, the claim's count and the holds exist. What is new is the name by request, the times shown, and the sentences for a failure that now happens to an assigned job.
- **The set "any" is a rule in the plan, and nothing on the host** ([research.md](./research.md) R11). The server picks a kind the host already offers; the host launches it as it does for that kind's own set. It comes after D because it needs what D builds: one decision over every request for every slot, and a number in which a slot that two classes could fill is counted once.
- **Routing is a rule plus a value** ([contracts/switch-variable.md](./contracts/switch-variable.md)). The rule reads what the server already knows; the value is written through the switch's existing queue, one write and one reading. It is keyed by place so that 014's places (#141) take it over without a second design.
- **The default for a new organization is a list in the release** ([research.md](./research.md) R12): the runner types whose scale-set-only checks were seen. It is changed by a release, never by a setting, so that it cannot run ahead of the evidence.

## What this changes in earlier features

| Feature | What changes | Where it is said |
| --- | --- | --- |
| 011 scale sets | A target's mode becomes a position per runner type; `scale_set` is built; a scale set is per request, not per kind; three names for each architecture; the names `-sbx` and `-vm` go; the number counts slots open to the request, not slots of the kind; the host is chosen by FR-027 | spec FR-004, FR-009, FR-024, FR-027, FR-059; 011's spec, `docs/scale-sets.md` and its contracts get a pointer here when each increment is built |
| 008 host pool | A host's limit is divided between kinds only for their standing runners; the kinds' numbers may add up to more than the limit | [contracts/host-slots.md](./contracts/host-slots.md) §2 |
| 013 engine runners | "A failed sandbox costs nothing at GitHub and the job stays queued" holds for standing runners only; for a scale set the job is assigned (spec "The worst cases"). A sandbox may also be made for a job that asked for either | `docs/engine-runners.md`, 013 `contracts/launch-method.md` §6 get a sentence |
| 010 several repositories | Adding an organization creates its scale sets and registers no standing runner, where `SCALE_SETS=true` (increment G). Personal accounts and a repository served on its own: unchanged | FR-070, FR-074; `docs/several-repositories.md` |
| 009 host update | A host with nothing due is back without "Go on" | FR-017; #262 |
| 006 cloud switch | An own value that is written, not absent; a second form; writes without the operator for a place with automatic routing on | [contracts/switch-variable.md](./contracts/switch-variable.md) |
| 014 whole landscape | Its increment C (#141) carries this feature's value and rule to every repository; nothing of it is built here | FR-053 |
| The heartbeat | Refuses a move to "scale set only" while it is on; cannot be turned on for an organization in "scale set only"; not offered with automatic routing | FR-015, FR-075, FR-051 |

## Security review

- **The boundary is unchanged.** Every scale set of this feature sits in the organization's runner group that Running Man created and restricted; the guards of 011 (FR-030 to FR-034 there) run before every registration, for every one of the three sets.
- **A sandbox is not weakened to start faster.** Validation stays before the claim; a sandbox that fails is handed nothing; nothing is kept warm. The time shown (FR-036) is a reading, not a bound that skips a check.
- **FR-001 is also a containment rule**: a job is given a container engine of its own only if it asked for a sandbox or for either. A job that named the container set never is.
- **A job that names "any" accepts either isolation.** It may run in a container, which shares the host's engine with other runners, or in a sandbox with its own allow list. Its author chooses that by the name; the guide says so (FR-068). Nothing about either class is loosened for it, and the server never puts a job where its name did not allow.
- **Routing writes one variable.** The permission is the one 006 already asks for. The value holds labels and scale set names, nothing secret. A value Running Man did not write is not overwritten without confirmation. Routing is not a security control and the guide keeps saying so (006).
- **A fallback is somebody else's runner.** Sending jobs there by a rule, unasked, is new: it is off until turned on, per place; every change is recorded with its cause; six changes an hour at most.
- **A new organization gets nothing it did not get before**: the same runner group, the same restriction to chosen private repositories, the same App. What is new is that its scale sets are created in the step that adds it, shown before the confirmation.
- **No new credential, token or address is stored.** The new tables hold positions, choices and times.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| A number below the running jobs ends a job (ASSUMED otherwise) | Increment A, S-21, before anything else. REPORTED on 2027-01-02 for 0.15.2 as not ending the job, for the Drain button on one host; the update's drain (NA-02) is still to be seen before a worker is updated under a real build. Had it ended the job, B would not start and 011's FR-021 would be changed first. |
| Moving to "scale set only" strands jobs that still name standing labels | The facts before the move (FR-011); the sentence and the action on the home page (FR-013); one action back. |
| A repository on the heartbeat silently pays for every job | The move is refused (FR-015), and so is turning the heartbeat on afterwards (FR-075). |
| Several sets told of one slot: a job assigned with no slot | Accepted by the owner across organizations (2026-12-31) and across kinds of scale set (2027-01-02, answer 1); an owed job is first for the next slot it can use; FR-027 keeps flexible slots free; ND-02 to ND-04 and NE-05 measure the window and the take-back. |
| Shared slots overcommit a host's memory | Counts stay the operator's (answer 5); the card shows the worst mix and warns (FR-029); on the lab the sandbox maximum stays 1. Issue text 1 for a limit in memory. |
| The sandbox is slower through a scale set than expected | NC-02 measures it before the sandbox type is moved to "scale set only". REPORTED on 0.15.2: about 21 s to make one ready. The launch's own 120 s ends a slow one; FR-036 warns at 150 s. |
| A failed validation costs an assigned job an assignment | Stated (spec "The worst cases"); shown within a minute; issue text 3 for a sooner re-check. |
| A worker's update takes the sandbox kind away for minutes | REPORTED: 2 min 46 s, back by itself. The sandbox set reports no room from that host meanwhile; the set "any" is served by containers; routing counts an update as able for ten minutes. The guide says to update when no sandbox job is due. |
| A job names "any" and passes only in one class | Not knowable by the server. The row says which class served each job (FR-066); the guide says what to try first (FR-068). |
| Jobs of "any" starve a sandbox job | A sandbox set comes first for a sandbox slot (FR-065). Beyond that nothing: stated in the spec's worst cases; NE-04 shows it. |
| Three sets for each architecture reach the ceiling of 32, or a limit of GitHub's nobody measured | The ceiling is told in organizations (ten, or five on two architectures); the sets "any" are left out first; 011's L-15 stays the check for GitHub's side. |
| Increment D breaks the division of a host's limit for hosts that keep standing runners | `hostRoom` is tested to equal today's `allocate` whenever every kind keeps standing runners; the existing capacity tests stay green unchanged. |
| Automatic routing flaps, or pays during an update | Two thresholds, an update counted as able for ten minutes, six changes an hour, a full pool counted as able (answer 2). |
| The map breaks a line that was not edited | The lines work under both forms, so they are edited first (NF-08 checks that); the move is confirmed with that sentence; one action back. |
| The server is down and nothing flips | Accepted by the owner (answer 8); stated in the guide (FR-052). |
| 014's increment C is not built, so routing reaches one repository | The order the owner chose (answer 6); said plainly (FR-053); #141 follows. |
| A new organization starts on scale sets before two organizations were ever seen together | It starts with nothing on it. The two-organization rows are run with it on scratch jobs first (FR-071, NG-02 to NG-08); the guide's steps say so. |
| The default runs ahead of the evidence | The list of types that start in "scale set only" is in the release and is gated on named rows (FR-070). |

## The increments

Sizes are rough: **S** a few days of one session's work, **M** about a week, **L** two weeks or more, tests and documents included.

### A — the live checks of what is deployed (S; no release)

- **What**: 011's S-21 first, on a scratch job. Then what one organization can show and the run of 2027-01-01 left: S-09 and S-10 again under the amended rule, S-14, S-16, S-17, S-20; with debug logs, what #310 asks.
- **State**: S-21 was REPORTED by the operator on 2027-01-02 for 0.15.2 (011 evidence, `live-run-2027-01-02-s21.md`; not verified by us): with the Drain button, on one organization and one host, both points as expected. So NA-01 is reported and stays pending as every reported row does; **B may start**. Still to run: NA-02 (the same under an update of the worker), NA-03, NA-04.
- **Rows**: NA-01 to NA-04.
- **The operator must see**: "Capacity reported 0" with 1 busy; the running job succeed; the second job queued at GitHub and unassigned until Resume.
- **Decides**: whether B may start; whether a held, paused or removing scale set should report 0 (#308).
- **Go back**: nothing to undo.

### B — scale set only, for the container type (M)

- **What**: FR-009 to FR-021 and FR-075, FR-003 to FR-005 and FR-059 as far as the container request goes, FR-007, FR-008.
- **Rows**: NB-01 to NB-09.
- **The operator must see**: at rest, no runner of the organization's container type at GitHub and none on the hosts; each host's card "ready"; a job naming the scale set start within seconds; the second host take a job with no step.
- **Go back**: "Keep standing runners again" on the organization's row. A release back: set every position to beside or standing first, then restore the copy of the data.
- **Not yet**: the sandbox kind keeps its standing runner and its slot.

### C — the sandbox scale set (M)

- **What**: FR-001 and FR-002 for the two requests, FR-032 to FR-039; the names of FR-004 for the sandbox request.
- **Rows**: NC-01 to NC-09.
- **The operator must see**: a Docker build pass in a job that names `running-man-linux-arm64-sandbox`; on the host, the sandbox made and "verified" before the launch is claimed; the row's times; with the kind held, "no host: its kind is held" and the job queued, unassigned.
- **Go back**: the sandbox type to beside or standing; its standing runner returns. The workflow line back to `[self-hosted, linux-sandbox, ARM64]`.
- **Order inside**: create the set and run jobs **beside** the standing sandbox runner first (NC-01, NC-02); only then move the sandbox type to "scale set only" (NC-08).

### D — a host's slots shared by its kinds (M to L)

- **What**: FR-022 to FR-031.
- **Rows**: ND-01 to ND-08.
- **The operator must see**: with host A's container maximum raised to 2: two ordinary jobs on host A when no sandbox job waits; one of each when one does; ordinary jobs on host B first; the card's "open" and memory lines.
- **Go back**: set host A's container maximum to 1 again: the maximums add up to the limit and no slot is shared. No release back is needed.

### E — the scale set "any" (M)

- **What**: FR-059 for the request "any", FR-060 to FR-068, FR-004's third name, FR-001 and FR-002 for the three sets together.
- **Why here**: it needs D's one plan over every request and D's number, in which a slot that two classes could fill is counted once. Built before D it would need a plan of its own that D would then replace.
- **Rows**: NE-01 to NE-08, on the lab's one organization.
- **The operator must see**: with host A's container maximum at 1: ten jobs naming `running-man-linux-arm64-any` run in containers while a container slot is free; with both container slots busy, such a job runs in a sandbox on host A and its row says so; with a sandbox job and an "any" job waiting for the one sandbox slot, the sandbox job gets it; with the sandbox kind at a maximum of 0, the set says "served by containers only".
- **Go back**: pause or remove the set "any"; jobs that named it name the container set again. Nothing else is undone: no stored-data change.
- **Not yet**: its entry in the variable (increment F, second slice).

### F — routing by the switch (L)

- **What**: FR-040 to FR-053 and FR-069. In two slices: **F1** the own value for a scale-set-only type in the list, and the automatic rule for it (existing lines, no edit; needs B only); **F2** the map, the per-request lines, the sandbox fallback and the entry "any" (needs C; the entry "any" needs E).
- **Rows**: NF-01 to NF-13.
- **The operator must see**: the variable hold `["running-man-linux-arm64"]`; with both hosts stopped for two minutes, the variable change and a scratch job run on the fallback; five minutes after a host is back, the variable change back; an hour at a full pool with no change; the record of each change with its cause.
- **Go back**: automatic routing off for the place (the variable keeps its value and is set by hand as in 006); the form back to the list.
- **After it**: 014's increment C (#141) for every repository, as the owner ordered (answer 6).

### G — scale sets from the first day for a new organization; standing runners deprecated for organizations (S to M)

- **What**: FR-070 to FR-072 and FR-074: stage 1 (a new organization starts in "scale set only") and stage 2 (the deprecation said on the dashboard; organizations moved by the operator). Stage 3, taking the standing mode away, is FR-073: an issue, not built here.
- **Needs**: B's rows seen for the container type; C's for the sandbox type. Not D, E or F.
- **Rows**: NG-01 to NG-10. NG-02 to NG-08 are 011's seven rows for two organizations, made with the first organization added this way.
- **The operator must see**: a second organization added; its three scale sets in its runner group and no runner registered; a scratch job of it run; the first organization exactly as it was.
- **Go back**: for the new organization, "Keep standing runners again". For the default, the previous release.
- **The stages and their gates**:

| Stage | What | Gate (rows reported as expected) | Built |
| --- | --- | --- | --- |
| 1 | A newly added organization starts in "scale set only" for each runner type in the release's list | NA-01; NB-01 to NB-08 for the container type; NC-01, NC-02, NC-08 for the sandbox type | G |
| 2 | Organizations that exist are moved by the operator; the dashboard says standing runners for organizations are deprecated | NG-02 to NG-08 (011's rows for two organizations); NF-01 to NF-05 for organizations on the heartbeat | G, switched on by the release after the gate |
| 3 | The standing mode for organizations is removed | Stage 2 in a release; a scale set for the macOS guest (#280); 011's S-06 and S-07 measured; the owner's decision that scale sets are on by default; what an upgrade does with an organization not moved | not here: issue text 5 |

Never deprecated: standing runners for a personal account's repositories and for a repository served on its own (FR-074).

## The owner's decisions, and what each costs to change

All eight were answered on 2027-01-02 ([spec.md](./spec.md), Clarifications, second session).

| Decision | The owner's words | To change it later |
| --- | --- | --- |
| 1 One slot told to several kinds of scale set | "Yes" | Cheap: set the maximums so that nothing is shared; the rule is one function. |
| 2 A full pool waits | "Yes" | Cheap: falling back after a wait is an addition (issue text 2). |
| 3 An entry per request in the one variable | "Yes" | The form is per place and goes back in one action; lines that were edited work under both. |
| 4 Three sets for each architecture; a virtual machine and a sandbox one class | "Three sets, VM and sandbox as one class" | **The names cannot change once workflows use them.** A fourth set for a virtual machine in particular would be an addition. |
| 5 Counts, with a memory warning | "Yes" | Cheap: an addition (issue text 1). |
| 6 The first repository now, the organization after | "Yes" | Cheap. |
| 7 New organizations start with scale sets; standing runners deprecated over time | "No, scale sets.  Over time we should deprecate standing runners." | Stage 1 is a default; stage 3 is not built and has its own issue. |
| 8 Jobs wait while the server is down | "Yes" | Cheap: nothing is built. |

**Rules the design chose to complete answers 4 and 7**, each changeable before the increment that builds it. The three the owner should look at first:

| Rule | Why this one | If not |
| --- | --- | --- |
| A sandbox job comes before an "any" job for a sandbox slot (FR-065) | It is one condition in the plan, and a job that can only run in a sandbox has nowhere else to go | Strictly who waited longest: simpler, and a sandbox job can then wait behind any number of "any" jobs |
| The set "any" is created with the other sets, for every organization (FR-067) | The owner wants the same names in every organization; an idle set costs one open poll | Only on request: fewer sessions, and a workflow that names it waits forever in an organization that has none |
| In the list form the variable speaks for the container set unless the repository opts in to "any" (FR-069) | Unedited lines must not send a job into a sandbox unasked (FR-001) | "Any" by default once the set exists: more use of idle sandbox slots, at the price of jobs meeting an allow list their authors never saw |

## Complexity Tracking

| Addition | Why it is needed | Simpler alternative, and why not |
| --- | --- | --- |
| A position per organization **and runner type** | The container type must be able to move before a sandbox scale set exists | Per organization: withdraws standing sandbox runners with nothing to replace them |
| A runner type above the kind | One scale set for every method of a class; hosts pool by measurement | Keep one set per kind: a workflow would name the method, against the owner's word on the class |
| A request above the runner type, and a third scale set | The owner's answer 4: some jobs run in either class. With direct assignment the set a job names is the only thing the server knows of it | Labels on one set (NOT MEASURED, #269); or sending container-set jobs into sandboxes when full (against FR-001) |
| One plan over all requests | An open slot has to be told to, and taken from, every request that could use it in one decision | A plan per request with a shared counter: two plans could start on the same slot in one pass |
| A second form of the variable | One list cannot send three requests to three places; no second variable is allowed | Sandbox jobs fixed to their set with no fallback: kept as what every place has until it chooses the map |
| A default position that depends on when an organization was added | The owner's answer 7, with FR-019: an upgrade moves nobody | One default for all: moves existing organizations at the upgrade |
