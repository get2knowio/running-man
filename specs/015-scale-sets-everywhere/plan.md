# Implementation Plan: Scale Sets for Every Kind of Runner, With No Standing Runners

**Branch**: `claude/spec-scale-sets-everywhere` | **Date**: 2027-01-02 | **Spec**: [spec.md](./spec.md)

## Summary

Running Man 0.15.2 serves an organization through a scale set only *beside* its standing runners, only for Linux containers, and divides a host's limit between its kinds by fixed numbers. This feature lets an organization be served with **no standing runner** (a position per organization and type), adds **the sandbox scale set**, makes the scale set belong to a **runner type** so that hosts pool by what they measured, lets **a host's open slots serve any of its kinds**, and finishes **automatic routing** in the one variable the cloud switch writes.

It is five increments. A is live checks of what is deployed and ships nothing. B to E each ship alone, each can be checked on a lab with one organization and two hosts, and each can be gone back from in one action.

**Nothing in this plan was run against GitHub.** What it leans on is REPORTED or NOT MEASURED, as [spec.md](./spec.md) "Numbers" says row by row. The worker and its protocol are expected not to change.

## Technical Context

**Language/Version**: TypeScript on Bun, as today. No new language, no new process.
**Primary Dependencies**: none added.
**Storage**: SQLite. Two additive stored-data changes, with increments B and E (the next free numbers when each is built; `main` is at 12). [data-model.md](./data-model.md).
**Testing**: `bun test`; the stand-in for GitHub's Actions service and `FakeGitHub` extended; a controllable clock; stand-in workers, one of which reports the sandbox kind; no `mock.module`, no sleeps. Live checks are rows in [evidence/README.md](./evidence/README.md), LIVE VALIDATION PENDING.
**Target Platform**: the server's container; hosts unchanged.
**Project Type**: web service with a worker binary (unchanged).
**Performance Goals**: SC-004 (a container runner being started within 30 s of the assignment), SC-005 (a sandbox job started within 90 s).
**Constraints**: the hard rules of `CLAUDE.md`; at most 32 sessions; the variable written at most six times an hour per place by the automatic rule; the worker interface unchanged.
**Scale/Scope**: up to 8 hosts, 4 types in the table, 16 targets, 32 scale sets.

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template: **PASS (vacuous)**, before and after design. The hard rules of `CLAUDE.md` are checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on a deployment platform; a standalone Dockerized app | One process, one image, as today. Nothing names a platform or a provider of hosted runners: a fallback is "a destination", by its labels. |
| The server never talks to a container engine or a hypervisor | A start is a runner row and a `start` over the existing channel. The sandbox is made, validated and removed by its host's worker (013); the server learns only what the worker reports. |
| Long-lived GitHub credentials stay on the server | Unchanged. The sandbox scale set uses the organization's App through the same port as the container one. Routing writes a variable with the App's existing permission. |
| The one-job configuration is never stored, logged or put on a command line | Obtained at the claim, after the sandbox passed its validation, returned once (011 FR-020; 013). No new place handles it. |
| Architecture is established by measurement, never from labels or names | A type's architecture is the one in the host's offering key, which the host measured and the server judged. The scale set's name follows from the type and decides nothing. A routing key (`linux_arm64`) is a name for a type and is never read back to decide an architecture. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R10 lists five texts to be filed and the existing issues touched; tasks.md ends with filing them. This session files none: it may not write to GitHub. |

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
│   ├── operator-api.md        # changes to 011's and 006's routes
│   ├── switch-variable.md     # additions to 006's: the own value, the map, the automatic rule
│   └── host-slots.md          # changes to 008's division of a host's limit and to 011's number
├── checklists/requirements.md
└── evidence/README.md         # the live-check rows NA, NB, NC, ND, NE
```

`specs/011-scale-sets/contracts/github-port.md`, `scale-set-session.md` and `worker-api.md`, and 013's contracts, are **not** changed by the design. Where the build finds it must change one, that is stated there first.

### Source Code, by increment

```text
Increment A   no code. docs/scale-sets.md and specs/011-scale-sets/evidence/ gain what was seen.

Increment B   shared/runner-type.ts (+test)        typeOf, scaleSetNameOf by type, the class table
              src/db/schema.ts                     the first change: target_positions, scale_sets.runner_type
              src/db/targets.ts, scale-sets.ts     positions; sets by type
              src/core/positions.ts (+test)        moves, what a move would do, the heartbeat refusal
              src/core/scale-sets.ts               changeTargetMode becomes a wrapper; not_in_this_release goes
              src/core/capacity.ts                 a target is "not serving" for the allocation where its position is scale_set_only
              src/core/update.ts                   a host with nothing due is back without "Go on" (#262)
              src/core/snapshot.ts, landscape.ts   "ready" for an empty host; the job that asks for standing runners nobody keeps
              src/routes/api.ts                    /targets/{id}/positions
              frontend/src                         the position per type; the confirmation; the home page's sentence
              tests/integration/scale-set-only.test.ts

Increment C   src/core/scale-sets.ts               the sandbox class creatable; macOS guest still kind_not_yet
              src/core/scale-set-plan.ts           sets grouped by type, a type's kinds on each host
              src/db/scale-sets.ts                 claimedAt on a job record; the times of FR-036
              src/routes/api.ts                    /types/{type}/scale-sets
              frontend/src                         the sandbox set's row: times, hosts without a template
              tests/integration/scale-set-sandbox.test.ts   with a stand-in host that reports the sandbox kind
              tests/integration/worker-wire.test.ts         unchanged and green: the proof that no worker change was needed

Increment D   shared/host-room.ts (+test)          hostRoom: held, open, usable
              shared/scale-plan.ts (+tests)        one plan over all types; the host by FR-027; the fuzz of SC-008
              shared/capacity.ts                   the standing part only is divided; no lowering for the sum across kinds
              src/core/capacity.ts, scale-set-room.ts   room per host, not per host and kind; an owed job of any type before a standing runner
              shared/resources.ts                  the most memory the limits allow, by mix
              frontend/src                         the host card: open, shared or not, the memory line
              tests/integration/scale-set-shared-slots.test.ts   two hosts, two types (takes in #264)

Increment E   shared/routing.ts (+test)            canTake's inputs, routeDecision, variableValue, the two forms
              shared/cloud.ts                      a scale set's name as an own value; the state "mixed"
              src/db/schema.ts                     the second change: routing_places, routing_entries, routing_events
              src/core/routing.ts (+test)          the rule on the reconciler's pass; writes through cloud-switch's one queue
              src/core/cloud-switch.ts             writes the list's own value explicitly for a scale-set-only type
              src/core/heartbeat.ts                not offered for a place with automatic routing
              src/routes/cloud.ts                  /routing
              frontend/src                         the routing panel: per type, the lines, the record
              docs/cloud-runners.md, docs/scale-sets.md, docs/engine-runners.md, docs/availability-heartbeat.md
              tests/integration/routing.test.ts
```

**Structure decision**: the existing layout. Pure decisions go in `shared/` with tables and random cases beside them; the core applies them; nothing new talks to GitHub except through the existing ports.

## Design Notes

- **The position replaces the mode** ([research.md](./research.md) R2). It is the only new stored fact of increment B; withdrawing the standing runners is the allocation's existing "not serving", answered per type.
- **One plan over all types** ([contracts/host-slots.md](./contracts/host-slots.md)). In increments B and C the plan still runs per type on slots divided as today, so each is the smallest change that can be checked live. Increment D changes what "free" means, in one pure function, and is the riskiest step: it touches 008's division of a host's limit.
- **The sandbox set needs no new mechanism** ([research.md](./research.md) R6): the launch, the validation before the claim, the claim's count and the holds exist. What is new is the name by type, the times shown, and the sentences for a failure that now happens to an assigned job.
- **Routing is a rule plus a value** ([contracts/switch-variable.md](./contracts/switch-variable.md)). The rule reads what the server already knows; the value is written through the switch's existing queue, one write and one reading. It is keyed by place so that 014's places (#141) take it over without a second design.

## What this changes in earlier features

| Feature | What changes | Where it is said |
| --- | --- | --- |
| 011 scale sets | A target's mode becomes a position per type; `scale_set` is built; a scale set is per type, not per kind; the names `-sbx` and `-vm` go; the number counts slots open to the type, not slots of the kind; the host is chosen by FR-027 | spec FR-004, FR-009, FR-024, FR-027; 011's spec, `docs/scale-sets.md` and its contracts get a pointer here when each increment is built |
| 008 host pool | A host's limit is divided between kinds only for their standing runners; the kinds' numbers may add up to more than the limit | [contracts/host-slots.md](./contracts/host-slots.md) §2 |
| 013 engine runners | "A failed sandbox costs nothing at GitHub and the job stays queued" holds for standing runners only; for a scale set the job is assigned (spec "The worst cases") | `docs/engine-runners.md`, 013 `contracts/launch-method.md` §6 get a sentence |
| 009 host update | A host with nothing due is back without "Go on" | FR-017; #262 |
| 006 cloud switch | An own value that is written, not absent; a second form; writes without the operator for a place with automatic routing on | [contracts/switch-variable.md](./contracts/switch-variable.md) |
| 014 whole landscape | Its increment C (#141) carries this feature's value and rule to every repository; nothing of it is built here | FR-053 |
| The heartbeat | Refuses a move to "scale set only" while it is on; not offered with automatic routing | FR-015, FR-051 |

## Security review

- **The boundary is unchanged.** Every scale set of this feature sits in the organization's runner group that Running Man created and restricted; the guards of 011 (FR-030 to FR-034 there) run before every registration, for the sandbox set as for the container set.
- **A sandbox is not weakened to start faster.** Validation stays before the claim; a sandbox that fails is handed nothing; nothing is kept warm. The time shown (FR-036) is a reading, not a bound that skips a check.
- **FR-001 is also a containment rule**: a job that did not ask for a container engine is never given one.
- **Routing writes one variable.** The permission is the one 006 already asks for. The value holds labels and scale set names, nothing secret. A value Running Man did not write is not overwritten without confirmation. Routing is not a security control and the guide keeps saying so (006).
- **A fallback is somebody else's runner.** Sending jobs there by a rule, unasked, is new: it is off until turned on, per place; every change is recorded with its cause; six changes an hour at most.
- **No new credential, token or address is stored.** The new tables hold positions, choices and times.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| A number below the running jobs ends a job (ASSUMED otherwise) | Increment A, S-21, before anything else. If it does, B does not start and 011's FR-021 is changed first. |
| Moving to "scale set only" strands jobs that still name standing labels | The facts before the move (FR-011); the sentence and the action on the home page (FR-013); one action back. |
| A repository on the heartbeat silently pays for every job | The move is refused (FR-015). |
| Two types told of one slot: a job assigned with no slot | Accepted as across organizations (question 1); an owed job is first for the next slot it can use; FR-027 keeps flexible slots free; ND-02 to ND-04 measure the window and the take-back. |
| Shared slots overcommit a host's memory | Counts stay the operator's; the card shows the worst mix and warns (FR-029); on the lab the sandbox maximum stays 1. |
| The sandbox is slower through a scale set than expected | NC-02 measures it before the sandbox type is moved to "scale set only"; the launch's own 120 s ends a slow one; FR-036 warns at 150 s. |
| A failed validation costs an assigned job an assignment | Stated (spec "The worst cases"); shown within a minute; issue text 3 for a sooner re-check. |
| Increment D breaks the division of a host's limit for hosts that keep standing runners | `hostRoom` is tested to equal today's `allocate` whenever every kind keeps standing runners; the existing capacity tests stay green unchanged. |
| Automatic routing flaps, or pays during an update | Two thresholds, an update counted as able for ten minutes, six changes an hour, a full pool counted as able. |
| The map breaks a line that was not edited | The lines work under both forms, so they are edited first (NE-08 checks that); the move is confirmed with that sentence; one action back. |
| The server is down and nothing flips | Stated in the guide (FR-052); question 8. |
| 014's increment C is not built, so routing reaches one repository | Said plainly (FR-053); increment E is useful and checkable for that repository; #141 follows. |

## The increments

Sizes are rough: **S** a few days of one session's work, **M** about a week, **L** two weeks or more, tests and documents included.

### A — the live checks of what is deployed (S; no release)

- **What**: 011's S-21 first, on a scratch job. Then what one organization can show and the run of 2027-01-01 left: S-09 and S-10 again under the amended rule, S-14, S-16, S-17, S-20; with debug logs, what #310 asks.
- **Rows**: NA-01 to NA-04.
- **The operator must see**: "Capacity reported 0" with 1 busy; the running job succeed; the second job queued at GitHub and unassigned until Resume.
- **Decides**: whether B may start; whether a held, paused or removing scale set should report 0 (#308).
- **Go back**: nothing to undo.

### B — scale set only, for the container type (M)

- **What**: FR-009 to FR-021, FR-003 to FR-005 as far as the container types go, FR-007, FR-008.
- **Rows**: NB-01 to NB-09.
- **The operator must see**: at rest, no runner of the organization's container type at GitHub and none on the hosts; each host's card "ready"; a job naming the scale set start within seconds; the second host take a job with no step.
- **Go back**: "Keep standing runners again" on the organization's row. A release back: set every position to beside or standing first, then restore the copy of the data.
- **Not yet**: the sandbox kind keeps its standing runner and its slot.

### C — the sandbox scale set (M)

- **What**: FR-001, FR-002, FR-032 to FR-039; the names of FR-004 for the sandbox types.
- **Rows**: NC-01 to NC-09.
- **The operator must see**: a Docker build pass in a job that names `running-man-linux-arm64-sandbox`; on the host, the sandbox made and "verified" before the launch is claimed; the row's times; with the kind held, "no host: its kind is held" and the job queued, unassigned.
- **Go back**: the sandbox type to beside or standing; its standing runner returns. The workflow line back to `[self-hosted, linux-sandbox, ARM64]`.
- **Order inside**: create the set and run jobs **beside** the standing sandbox runner first (NC-01, NC-02); only then move the sandbox type to "scale set only" (NC-08).

### D — a host's slots shared by its kinds (M to L)

- **What**: FR-022 to FR-031.
- **Rows**: ND-01 to ND-08.
- **The operator must see**: with host A's container maximum raised to 2: two ordinary jobs on host A when no sandbox job waits; one of each when one does; ordinary jobs on host B first; the card's "open" and memory lines.
- **Go back**: set host A's container maximum to 1 again: the maximums add up to the limit and no slot is shared. No release back is needed.

### E — routing by the switch (L)

- **What**: FR-040 to FR-053. In two slices: **E1** the own value for a scale-set-only type in the list, and the automatic rule for it (existing lines, no edit); **E2** the map, the per-type lines and the sandbox fallback.
- **Rows**: NE-01 to NE-12.
- **The operator must see**: the variable hold `["running-man-linux-arm64"]`; with both hosts stopped for two minutes, the variable change and a scratch job run on the fallback; five minutes after a host is back, the variable change back; an hour at a full pool with no change; the record of each change with its cause.
- **Go back**: automatic routing off for the place (the variable keeps its value and is set by hand as in 006); the form back to the list.
- **After it**: 014's increment C (#141) for every repository.

## Decisions for the owner

The eight questions are in [spec.md](./spec.md) "Questions for the owner", ranked, each with options and a recommendation. What each costs to reverse after it is built:

| Question | Cheap to change later? |
| --- | --- |
| 1 One slot told to several types | Yes: set the maximums so that nothing is shared; the rule is one function. |
| 2 A full pool waits | Yes: an overflow is an addition (issue text 2). |
| 3 The map in the one variable | The form is per place and goes back in one action; lines that were edited work under both. |
| 4 The sandbox set's name | **No, once a workflow uses it.** Decide before increment C. |
| 5 Counts, not memory | Yes: an addition (issue text 1). |
| 6 Order of E and #141 | Yes. |
| 7 The default position of a new organization | Yes: a default. |
| 8 Nothing flips while the server is down | Yes: an addition (issue text 5). |

## Complexity Tracking

| Addition | Why it is needed | Simpler alternative, and why not |
| --- | --- | --- |
| A position per organization **and type** | The container type must be able to move before a sandbox scale set exists | Per organization: withdraws standing sandbox runners with nothing to replace them |
| A runner type above the kind | One scale set for every method of a class; hosts pool by measurement | Keep one set per kind: a workflow would name the method, against the owner's word on the class |
| One plan over all types | An open slot has to be told to, and taken from, every type that could use it in one decision | A plan per type with a shared counter: two plans could start on the same slot in one pass |
| A second form of the variable | One list cannot send two classes to two places; no second variable is allowed | Sandbox jobs fixed to their set with no fallback: kept as what every place has until it chooses the map |
