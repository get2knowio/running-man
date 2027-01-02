# Feature Specification: Scale Sets for Every Kind of Runner, With No Standing Runners

**Feature Branch**: `claude/spec-scale-sets-everywhere` (feature directory `015-scale-sets-everywhere`)

**Created**: 2027-01-02

**Status**: Draft. Specified and planned; nothing is built. Written against release 0.15.2 on `main`. Every statement about GitHub below is marked with where it comes from: **REPORTED** (told to this project by the operator about a run; not verified by us), **ASSUMED**, or **NOT MEASURED**. Every live check of this feature is LIVE VALIDATION PENDING.

**Input**: the owner's question of 2027-01-02, "Can we implement scale sets across the board for everything?", and the answer to what it needs: "Yes, drop the overflow work and start on that spec". The owner's words and the decisions that stand are in Clarifications.

## Overview

**The complaint this answers.** Today a host keeps runners registered and waiting, and a slot is held for the kind of runner that waits in it. An ordinary job queues for a slot while a slot held for another kind sits idle beside it. Scale sets (feature 011) already remove the waiting runner for one kind, Linux in a container, and only *beside* the standing runners, which stay.

**What this feature does.**

1. **No standing runners.** An organization can be served through its scale sets alone. Nothing is registered at GitHub and nothing runs on a host until GitHub has assigned a job. ("Scale set only", per organization and per type of runner; the step 011 refused as not built.)
2. **A scale set for the sandbox kind.** A job that needs a container engine of its own names the sandbox scale set. Each such job gets one throwaway sandbox, validated before it is given a runner, and removed afterwards.
3. **One scale set per type of runner**, under the same name in every organization. A type is an operating system, an architecture as the host measured it, and a class (container, sandbox, later macOS guest). Hosts of one type are one pool. A new host joins by what it measured.
4. **A host's free slot serves whichever kind has a job.** A host has one limit for all its runners and a maximum for each kind. A slot belongs to no kind while nothing runs in it.
5. **Routing by the cloud switch, with no heartbeat workflow and no second variable.** The one variable the switch already writes says, for each type, where a job goes now: the own scale set of that type, or the fallback when nothing of the operator's can take it.

**The rule about sandboxes.** The owner: "We only added the sandbox so that we could have a build environment with Docker access". A sandbox is for jobs that need a container engine. **An ordinary job is never sent into a sandbox**: not when the ordinary slots are full, not by routing, not by a setting. What ordinary jobs gain is the *slot* a sandbox would have used, when no sandbox job wants it.

**What stays as it is.** The server never talks to a container engine or a hypervisor. Long-lived GitHub credentials stay on the server. The one-job configuration is never stored, logged or put on a command line. Architecture is what a host measured, never what a name says. Scale sets are off unless `SCALE_SETS=true`. An upgrade changes no organization's position. Only private repositories are served, and an organization's scale sets sit in the runner group Running Man created for it.

**What this does not do** (details in "Not in this feature"): ordinary jobs into sandboxes; starting or stopping hosts by demand; a scale set for macOS guests; scale sets for personal accounts.

**Delivered in increments**, each shippable and each with live checks that one lab can make with **one organization and two hosts** (host A: a limit of 2, offering the container and the sandbox kind; host B: a limit of 1, container only):

| | Increment | What it gives | How to go back |
| --- | --- | --- | --- |
| **A** | The live checks of what is deployed, S-21 first | Certainty that a number below the running jobs ends none of them, before anything leans on it further | Nothing to undo: no release |
| **B** | Scale set only, for the container kind | An organization's ordinary jobs with no standing runner | One action per organization and type: "Keep standing runners again" |
| **C** | The sandbox scale set | Container-engine jobs by the sandbox set's name, one validated sandbox per job | The same action for the sandbox type; its standing runners return |
| **D** | A host's slots shared by its kinds | The slot a sandbox does not use runs an ordinary job, and the reverse | Set the kinds' maximums so that they add up to the host's limit: no slot is shared |
| **E** | Routing by the switch | Each type's jobs go to its own scale set or to the fallback, decided by the server | Turn automatic routing off for the place; the variable keeps its last value and can be set by hand |

None of the five needs a second organization. What a second organization is still needed for is listed in "What the lab cannot show".

## Clarifications

### Session 2027-01-02

Entries marked **Owner** are the owner's, and words in quotation marks are the owner's words. Every other entry is **decided by the design, for the owner to confirm**; the ones that are really open are in "Questions for the owner" with a recommendation.

- Q: Should scale sets serve every kind of runner? → A (**Owner**): "Can we implement scale sets across the board for everything?" Told what that needs (a scale-set-only position, a sandbox scale set, one per host type, routing through the switch, the outstanding live checks) and offered "drop the overflow work and start on that spec": "Yes, drop the overflow work and start on that spec".
- Q: Why? → A (**Owner**, as the reason given): ordinary jobs queue for a slot while a slot held for another kind sits idle. The owner first asked for ordinary jobs to overflow onto sandbox runners, and then said: "We only added the sandbox so that we could have a build environment with Docker access". So a sandbox is for jobs that need a container engine, and ordinary jobs are not sent into sandboxes (FR-001).
- Q: One scale set per what? → A (**Owner**, an earlier decision that stands): "Can we not just have one scale set per runner type, across orgs?" One scale set per runner type. A scale set lives in one organization's runner group, so "across orgs" is built as the same type, under the same name, in each organization, all drawing on the same hosts.
- Q: What is it called? → A (**Owner**, stands): "use the same scale set name in every org"; and of the scheme `running-man-<system>-<architecture>` with an ending for the class: "that naming scheme is fine" (011 records the agreement under 2026-12-30).
- Q: What is the class of runner with its own container engine called? → A (**Owner**, 2027-01-01, stands): the label `linux-sandbox`, "in the generic sense to apply to all of that class".
- Q: May routing for the sandbox class use a second variable? → A (**Owner**, 2027-01-01, stands): "don't introduce a second variable. Either fix runs-on or finish the automatic routing."
- Q: May one free slot be offered to two organizations at once? → A (**Owner**, 2026-12-31, stands): "I personally don't care whether the same slot is offered to two orgs". Every organization's scale set is told of every free slot.
- Q: May a scale set report a number below the jobs it is running while its host drains? → A (**Owner**, 2027-01-01, stands): accepted ("Yes to all"), on condition that live check S-21 is run on a scratch job before a worker is updated under a real build.
- Q: Is the feature on by default? → A (**Owner**, stands): no. Scale sets are off unless `SCALE_SETS=true`.
- Q: What comes first? → A (**Owner**, priorities on record): stop paying for hosted-runner overages; then runner availability; in the medium term a fleet of several worker hosts of different operating systems and architectures ("several old mini PCs").
- Q: What is a "type" of runner? → A (design): operating system, architecture as measured, and class. The classes are container, sandbox and macOS guest. Every method that gives a job a machine with a container engine of its own is of the sandbox class, by the owner's words above.
- Q: What are the names? → A (design, from the owner's scheme and issue #280): `running-man-linux-arm64`, `running-man-linux-x64`, `running-man-linux-arm64-sandbox`, `running-man-linux-x64-sandbox`; `running-man-macos-arm64` is kept for the macOS guest and not created. The endings `-sbx` and `-vm` that 011 kept are dropped; nothing was ever created under them.
- Q: Is the position "scale set only" per organization, or per organization and type? → A (design): per organization and type, so that the container type can move first and the sandbox type later.
- Q: When one free slot could serve two scale sets of different types, what is each told? → A (design; **question 1**): each is told of it, as across organizations. Two jobs can then be assigned for one slot; one runs and the other waits, assigned, and is first for the next slot it can use.
- Q: Are a host's limits counted in runners or in memory? → A (design; **question 5**): in runners. The host's limit and each kind's maximum decide. The most memory those limits allow at once is shown and warned about; it does not decide.
- Q: With scale sets the job is already assigned when its sandbox is made. Does validation still come before the claim? → A (design): yes, unchanged. What changes is what a failure costs: the job is not "still queued", it is assigned with GitHub's clock running (FR-030).
- Q: When does routing say "own runners cannot take this"? → A (design; **question 2**): when no host that could start a runner of the type has been in contact for the set time. A pool that is merely full can take the job; it waits.
- Q: How does one variable carry a decision per type? → A (design; **question 3**): it may hold either the list it holds today, or a map from type to list. Existing `runs-on` lines keep working while the list is written; a repository whose container-engine jobs are to be routed edits its lines once.
- Q: Where is the variable written? → A (design; **question 6**): for the first repository, where the switch acts today; for every repository, through the organization's variable that feature 014 designed and the owner confirmed on 2026-12-31 (#141).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Know that what is deployed behaves as assumed, before more rests on it (Priority: P1, increment A)

The operator runs the live checks that 0.15.2 still owes, on a scratch repository, S-21 first: a host is drained while a scale-set job runs on it. The running job must finish, and a job queued meanwhile must stay unassigned until the host is back.

**Why this priority**: The owner accepted the drain rule on this condition. "Scale set only" makes the rule carry every job of an organization, not one trial workflow.

**Independent Test**: The steps of `docs/scale-sets.md` for S-21, then those one organization can show (S-09, S-10, S-14, S-16, S-17, S-20), written up as reported, each row saying what was seen.

**Acceptance Scenarios**:

1. **Given** one host of the kind, a scale set listening and a scratch job running on it, **When** the host is drained, **Then** the row shows a number of 0 with 1 busy, the running job succeeds, and GitHub did not cancel it.
2. **Given** that drain, **When** a second job is queued, **Then** it stays queued at GitHub, unassigned, also in the instant the first ends, and is assigned and started after Resume.
3. **Given** GitHub ends the running job in scenario 1, **When** that is seen, **Then** the run stops, it is reported, and increments B to E do not start until the rule is changed.
4. **Given** the checks were made, **When** they are written up, **Then** each row of this feature's evidence says what was seen, with times, and names no account, repository, person or host.

---

### User Story 2 - Serve an organization's ordinary jobs with no standing runner (Priority: P1, increment B)

For one organization and the container type, the operator chooses "scale set only". The idle standing runners of that type leave; busy ones finish. From then on GitHub lists no runner of Running Man for that organization and type while no job is assigned, and every slot the standing runners held can run the next job of any organization.

**Why this priority**: It is the owner's question, for the kind that carries most jobs.

**Independent Test**: With the stand-in for GitHub: an organization with one busy and two idle standing runners is moved; check what is withdrawn, what finishes, what GitHub lists, what a job naming the scale set gets, and what a job still naming the standing labels is shown as.

**Acceptance Scenarios**:

1. **Given** an organization in "beside" for the container type, with one busy and two idle standing runners, **When** the operator confirms "scale set only", **Then** the two idle runners are withdrawn, the busy one finishes its job and is not replaced, and no standing runner of that type is registered for the organization again.
2. **Given** that move, **When** the operator is asked to confirm, **Then** they were shown first: the `runs-on` line of the scale set; how many jobs of the last seven days asked for standing runners of that type, per repository, as far as Running Man saw them; and that such jobs will wait.
3. **Given** the organization in "scale set only" and no job assigned, **When** GitHub's list of runners for its runner group is read, **Then** it holds no runner of that type (0 at every reading).
4. **Given** a job that names the scale set and a free slot, **When** GitHub assigns it, **Then** one runner starts, runs that job and is removed.
5. **Given** a job that still names the standing labels, **When** it has waited two minutes, **Then** the home page says that a job asks for standing runners this organization no longer keeps, names the repository, and offers "Keep standing runners again".
6. **Given** a repository of the organization for which the availability heartbeat is on, **When** "scale set only" is asked for, **Then** it is refused with the reason: no runner would stand idle to take the heartbeat, so a workflow that reads it would send every job to the fallback.
7. **Given** two organizations, one in "scale set only" and one served by standing runners, on the same host, **When** the pool settles, **Then** the second keeps its standing runners exactly as before and the host never holds more runners than its limit.
8. **Given** a host on which nothing stands, **When** the operator looks at its card or updates its worker, **Then** the card says it is ready with its free slots, and an update of every host goes on to the next host by itself.
9. **Given** an upgrade to the release that carries this, **When** the server starts, **Then** every organization is in the position it had, nothing was written to GitHub, and no host was re-paired.

---

### User Story 3 - Go back, in one action, without losing a job (Priority: P1, increment B)

From "scale set only" the operator returns to "beside" (standing runners again, the scale set still listening) or to standing runners only.

**Why this priority**: A reversible step is what makes it safe to take with work that matters.

**Independent Test**: With the stand-in: go back with a job running, with a job assigned and waiting, and with a job queued at GitHub; check that each finishes.

**Acceptance Scenarios**:

1. **Given** "scale set only" with one job running and one queued for the scale set, **When** the operator chooses "Keep standing runners again", **Then** standing runners are registered as the allocation gives them, the scale set keeps listening, the running job finishes and the queued one runs.
2. **Given** "scale set only" with a job assigned and waiting for a slot, **When** the operator goes back to standing runners only, **Then** they are told first how many jobs GitHub has given the scale set that have no runner, and that a workflow still naming the scale set will wait; the running jobs finish; no job is cancelled by Running Man.
3. **Given** any move in either direction, **When** it is made, **Then** who made it, when, and from which position to which is in the organization's record.

---

### User Story 4 - Run container-engine jobs through a sandbox scale set (Priority: P1, increment C)

The operator creates the sandbox scale set for an organization. A job with `runs-on: running-man-linux-arm64-sandbox` is assigned; a host that offers the sandbox kind makes one sandbox, validates it, claims the runner's one-job configuration, and the job runs with its own container engine. The sandbox is removed.

**Why this priority**: Without it the sandbox kind keeps a standing runner and its slot for itself, which is the complaint.

**Independent Test**: With the stand-in and a stand-in host that reports the sandbox kind: create the set; assign a job; check the order (sandbox made, validated, then the claim), what a failed validation does, what a hold does to the number reported, and that an ordinary job never reaches a sandbox.

**Acceptance Scenarios**:

1. **Given** an organization and a host that offers the sandbox kind, **When** the operator creates the sandbox scale set, **Then** it exists in the organization's runner group under the name of the table, and the dashboard shows its `runs-on` line.
2. **Given** a job assigned to the sandbox scale set, **When** the host makes its sandbox, **Then** the sandbox is validated before anything is registered at GitHub, and the one-job configuration is handed over only after it passed.
3. **Given** a sandbox that fails its validation, **When** that is found, **Then** it is removed and handed nothing, nothing was registered at GitHub for it, the kind is held on that host with the finding's reason, that host's slots leave the number the scale set reports at once, and the job is started on another host that can, if there is one.
4. **Given** that failure on the only host of the type, **When** a minute has passed, **Then** the scale set's row and the home page say that a job is assigned with no runner, why, and that GitHub is reported to take such a job back after about five minutes; Running Man cancels nothing.
5. **Given** the sandbox kind is held on its only host, is set to a maximum of 0, or the host is making a check, **When** a sandbox job is queued, **Then** the scale set reports no room, the job stays queued at GitHub unassigned, and it is assigned when the hold is lifted.
6. **Given** an ordinary job queued while every container slot is busy and a sandbox slot is free, **When** the pool is looked at, **Then** no sandbox is made for it (FR-001).
7. **Given** jobs ran through the sandbox scale set, **When** its row is opened, **Then** it shows, for the last jobs, the time from assigned to runner claimed and to job started.
8. **Given** the macOS guest kind, **When** a scale set is asked for it, **Then** it is refused by name with the reason and the issue that tracks it.

---

### User Story 5 - A host's free slot serves whichever kind has a job (Priority: P1, increment D)

Host A may hold two runners. Its container kind may use up to two, its sandbox kind one. With no sandbox job, two ordinary jobs run there. With a sandbox job, one of each.

**Why this priority**: It is the owner's complaint, answered without sending ordinary jobs into sandboxes.

**Independent Test**: A pure function decides what is started and what each scale set reports; tables and random cases. With stand-ins: two hosts, two types, bursts of each; check slots used, limits, and which host is chosen.

**Acceptance Scenarios**:

1. **Given** host A (limit 2; container at most 2, sandbox at most 1) with nothing running, **When** three ordinary jobs are queued and no sandbox job, **Then** two run on host A and one on host B.
2. **Given** that host with one ordinary job running, **When** a sandbox job and an ordinary job are queued together, **Then** both scale sets had reported the one free slot; whichever was assigned first runs; if both were assigned, one waits as "assigned, waiting for a slot" and is started first when a slot it can use frees.
3. **Given** a free slot on host A and a free slot on host B, **When** one ordinary job is assigned, **Then** it is started on host B, whose slot no sandbox job could use.
4. **Given** any sequence of jobs, limits, drains and holds, **When** the pool is sampled, **Then** no host holds more runners than its limit and no kind more than its maximum on that host.
5. **Given** a job assigned and waiting for a slot, of either type, **When** a slot it can use frees, **Then** it is started before any standing runner and before anything is offered anew; among several, the one that has waited longest.
6. **Given** a host whose kinds' maximums add up to exactly its limit, **When** its card is shown, **Then** it says that no slot is shared between its kinds and which number to raise to share one.
7. **Given** a host whose limits would allow more memory at once than three quarters of what it has, **When** its card is shown, **Then** it says so, with the mix that does it and the maximum to lower; where a size was not reported, it says that it is not known.

---

### User Story 6 - A new host joins by what it measured (Priority: P2, increments B to D)

The operator pairs a further host. It reports which kinds it can run and what architecture it measured. Where a scale set of that type exists, the host's slots are in its pool at once.

**Why this priority**: The owner's medium-term goal is a fleet of several small hosts; the Nth host must cost one command.

**Acceptance Scenarios**:

1. **Given** organizations with a scale set for Linux ARM64 containers, **When** a second host that measured Linux ARM64 and offers containers is paired and started, **Then** jobs of those scale sets start on it with no step at GitHub and no change to any workflow.
2. **Given** a host that measured Linux x64, **When** it is paired and no scale set of that type exists, **Then** the dashboard says which type is new, for which organizations a scale set is missing, and offers to create them in one confirmed action; nothing is created unasked.
3. **Given** a host named or labelled as one architecture that measured another, **When** its type is decided, **Then** the measurement decides.

---

### User Story 7 - Jobs go to the right scale set, or to the fallback when nothing of mine can take them (Priority: P2, increment E)

The operator turns automatic routing on for a place. While a host that could run the type is in contact, the variable sends that type's jobs to the own scale set. When none has been for the set time, it sends them to the fallback chosen for that type; when one is back for the set time, home again. No workflow runs to find this out, and no second variable exists.

**Why this priority**: It is what lets a repository rely on own runners without a person watching, and it is the owner's second goal, availability, without giving up the first.

**Independent Test**: Pure functions for the value and for the decision, with tables. With stand-ins and a controllable clock: hosts come and go; check the value written, when, how often, what is recorded, and that a manual choice is never undone.

**Acceptance Scenarios**:

1. **Given** a repository whose workflows have today's `runs-on` line and whose organization is in "scale set only" for the container type, **When** the switch says own runners, **Then** the variable holds a list with the scale set's name and those workflows' jobs reach the scale set with no edit.
2. **Given** automatic routing on for the container type and a fallback chosen, **When** no host that could start a container runner has been in contact for two minutes, **Then** the variable is changed to the fallback's labels, read back, and the change is recorded with its reason.
3. **Given** that state, **When** a host has been able again for five minutes, **Then** the variable is changed back and the change is recorded.
4. **Given** every slot busy and hosts in contact, **When** a job is queued, **Then** the variable is not changed: the job waits for a slot.
5. **Given** the only host is drained for an update of its worker, **When** the update takes less than ten minutes, **Then** the variable is not changed.
6. **Given** the operator set a type to the fallback, or to own runners, by hand, **When** hosts come or go, **Then** automatic routing does not change it until the operator says so.
7. **Given** the variable holds a value Running Man did not write, **When** automatic routing would change it, **Then** nothing is written, the place says "changed outside Running Man", and taking it over is one confirmed action.
8. **Given** a place moved to the form with one entry per type, **When** the sandbox kind is held on every host and the container kind is served, **Then** the sandbox entry holds the sandbox fallback's labels and the container entry the own scale set's name.
9. **Given** no fallback is chosen for a type, **When** no host can take its jobs, **Then** the entry stays on the own scale set and the place says that its jobs wait.
10. **Given** a place with automatic routing, **When** the heartbeat is looked for, **Then** it is not offered for it, with the reason.

### Edge Cases

- A job names the sandbox scale set in an organization that has none: it waits at GitHub with nobody to take it, as any job that names an unknown label. The dashboard lists it as asking for something no host offers.
- Two hosts offer the sandbox class by different methods: they are one pool under one name. A job cannot choose the method through a scale set.
- A kind's maximum on a host is lowered below what runs: nothing is stopped; nothing is started or reported for it until it is under.
- A sandbox is being made for an assigned job and the job is cancelled: the claim is refused by the count, the sandbox is removed, nothing was registered.
- The sandbox takes longer to make than the launch allows (two minutes): the launch ends, the host is passed over for a while where another can, and the job is started elsewhere or waits as assigned.
- A standing runner of one kind is due on a host at the moment a job of another kind is assigned and waiting: the job has the slot.
- The server is down: nothing changes the variable. Jobs routed to own scale sets wait at GitHub until it is back (REPORTED 2026-12-30 and 2027-01-01: a job queued while nobody listened was assigned within seconds of a session opening; a stop of more than ten minutes with several jobs is NOT MEASURED, check S-07).
- A pull request from a fork, or a repository whose variable was removed: the workflow's own literal after `||` decides. If that literal still names standing labels nobody keeps, the job waits and is shown (story 2, scenario 5).
- Jobs already queued when the variable changes: they keep what they were queued with. Running Man moves no job.
- A workflow whose line was not edited, in a place moved to the form with one entry per type: its job cannot start. The confirmation says so before the move, and going back to the list is one action.
- An organization reaches 32 scale sets in all: the next is refused with the reason, as in 011.

## Requirements *(mandatory)*

### Functional Requirements

**The rule about sandboxes**

- **FR-001**: A sandbox MUST be made only for a job GitHub assigned to a scale set of the sandbox class (or, while standing sandbox runners are still kept, for a standing runner of that class). An ordinary job MUST never be sent into a sandbox: not when ordinary slots are full, not by routing, and not by any setting. No fallback of an ordinary type MAY be a sandbox scale set.
- **FR-002**: A runner started for a scale set MUST be of that scale set's type and of no other.

**Types, names, pools**

- **FR-003**: A runner type MUST be an operating system, an architecture and a class. The operating system and the architecture MUST come from what the host measured, never from a label, a name or the operator's description. The class MUST follow from how the runner is made, by a fixed table: container; sandbox (every method that gives the job a machine with a container engine of its own); macOS guest.
- **FR-004**: There MUST be at most one scale set per organization and type, under a name that follows from the type alone and is the same in every organization: `running-man-linux-arm64`, `running-man-linux-x64`, `running-man-linux-arm64-sandbox`, `running-man-linux-x64-sandbox`. `running-man-macos-arm64` MUST be kept for the macOS guest and not created. For a type that is not in the table no name is made up and creating is refused. The installation-wide prefix of 011 applies unchanged.
- **FR-005**: The endings `-sbx` and `-vm` MUST no longer be kept or created. (No scale set was ever created under them.)
- **FR-006**: A scale set MUST carry its name as its only label, as in 011. Whether a scale set can be reached by several labels is NOT MEASURED (011's check L-10, #269) and nothing here rests on it.
- **FR-007**: Every host that measured a type and is started for it MUST be in that type's pool for every organization that has a scale set of the type, whatever method it uses, with no step at GitHub and no change to a workflow.
- **FR-008**: When a host reports a type for which a served organization has no scale set, the dashboard MUST say so and offer to create the missing scale sets in one confirmed action. Nothing MUST be created at GitHub unasked.

**No standing runners: a position per organization and type**

- **FR-009**: Each organization served from a runner group MUST have, for each type, one of three positions: standing runners only; a scale set beside standing runners; scale set only. The positions of different types MUST be independent.
- **FR-010**: In "scale set only" no runner of that type MUST be registered for the organization, and none started on a host for it, while GitHub counts no job as assigned to its scale set without a runner.
- **FR-011**: Before a move to "scale set only" the operator MUST be shown the scale set's `runs-on` line, how many jobs of the last seven days asked for standing runners of that type, per repository, as far as Running Man saw them, and that such jobs will wait; and MUST confirm. A move from standing runners only straight to "scale set only" MUST be possible once the scale set exists, with the same facts and confirmation, and the page MUST recommend "beside" first.
- **FR-012**: At the move, idle standing runners of that type and organization MUST be withdrawn, registration first; busy ones MUST finish their jobs and MUST NOT be replaced; each slot MUST be free for others as its runner leaves. No running job MUST be stopped and no job cancelled.
- **FR-013**: A job of the organization that asks for standing runners nobody keeps any more MUST be shown on the home page within two minutes of being seen, with its repository and the action that goes back.
- **FR-014**: The operator MUST be able to go back in one action: to "beside" (standing runners are registered again as the allocation gives them; the scale set keeps listening) or to standing runners only (as 011: no new jobs for the scale set, running jobs finish, the session closes, the scale set stays at GitHub until removed). Before it, the operator MUST be told how many jobs the scale set has been given that have no runner.
- **FR-015**: A move to "scale set only" MUST be refused while the availability heartbeat is on for a repository of that organization, with the reason.
- **FR-016**: An organization in "scale set only" for a type MUST ask nothing of the allocation of standing runners for that type: no minimum, no share of a host's slots.
- **FR-017**: A host on which no standing runner is due MUST be shown as ready, with its free slots, never as starting or short; and an update of a host's worker MUST count such a host as back when its worker is in contact on the new version and its kinds can be started (#262).
- **FR-018**: The job observation MUST keep running for an organization in "scale set only": it is what shows waiting jobs, jobs that went to paid runners, and jobs that ask for labels nobody serves (#276 stays open).
- **FR-019**: An upgrade MUST leave every organization and type in the position it had, write nothing to GitHub, and re-pair no host. With `SCALE_SETS` unset nothing of this feature MUST act.
- **FR-020**: Every move MUST be recorded with who, when, from and to.
- **FR-021**: A personal account's repositories, and a repository served on its own, MUST stay on standing runners: whether GitHub allows them a scale set is NOT MEASURED (011's check L-11).

**A host's slots, shared by its kinds**

- **FR-022**: A host has one limit, the most runners of all kinds at once, and for each kind a maximum, the most of that kind at once. Both are set as today. The kinds' maximums MAY add up to more than the limit.
- **FR-023**: A slot MUST be held for a kind only as far as standing runners of that kind are kept on that host. Every other slot within the host's limit MUST be usable by any kind the host offers that is below its own maximum and can be started there at that moment.
- **FR-024**: The number a scale set reports to GitHub (011 FR-021, as amended) MUST be its runners on hosts that can start another of its type, plus every free slot on every such host that its type could use at that moment. **The same free slot is reported to every scale set that could use it, whatever its type and organization.** An organization's maximum caps it as in 011.
- **FR-025**: An assigned job MUST never be left waiting while a slot it can use is free: it is started before any standing runner of any kind and before anything is reported anew; among several, the longest waiting first, one for each organization in a round.
- **FR-026**: No host MUST ever hold more runners than its limit, and no kind more than its maximum on that host, counted over every organization, both ways of registering, and launches under way; checked when a runner is started and again when the host claims.
- **FR-027**: Among the hosts with a slot a job's type can use, the runner MUST be started on the one whose free slot the fewest other types could use; then the one with the most free slots.
- **FR-028**: What is started, on which host, and what each scale set reports MUST be decided by one pure function with automated tests of its properties: FR-001, FR-002, FR-023 to FR-027, the count rule of 011 (never more runners for a scale set than jobs assigned to it), and that it is deterministic.
- **FR-029**: Limits MUST be counted in runners. For each host the dashboard MUST show the most memory its limit and maximums allow at once, from the sizes the host reported for each kind, against the host's memory; above three quarters it MUST warn, name the mix, and name the maximum to lower. Where a size is not reported it MUST say that the figure is not known.
- **FR-030**: A host on which a kind is held, set to a maximum of 0, drained, draining for an update, making room for a test, stopped or out of contact MUST contribute neither free slots nor its runners of that kind to any number reported, from that moment.
- **FR-031**: A host whose kinds' maximums add up to exactly its limit MUST be said to share no slot, with the number to raise.

**The sandbox scale set**

- **FR-032**: The operator MUST be able to create the sandbox scale set for an organization. Creating a scale set for the macOS guest MUST stay refused by name, with the reason and #280.
- **FR-033**: Each job assigned to a sandbox scale set MUST get one sandbox of its own, made for it, validated by its host as feature 013 requires, used for that one job and removed.
- **FR-034**: Validation MUST come before anything is registered at GitHub, as today. The one-job configuration MUST be obtained only after the sandbox passed and the count of 011 still shows a job for it.
- **FR-035**: A sandbox that fails validation MUST be removed and handed nothing; the kind MUST be held on that host as 013 requires; the job MUST be started on another host that can, if one exists; otherwise it MUST be shown within a minute as assigned with no runner, with the reason and with what GitHub is reported to do. Running Man MUST never cancel the job.
- **FR-036**: The scale set's row MUST show, for its recent jobs, the time from assigned to runner claimed and from assigned to job started, and MUST warn when the median of the last ten from assigned to claimed is above 150 seconds (half of the 300 seconds GitHub is REPORTED to leave an assigned job).
- **FR-037**: No sandbox MUST be kept ready, and no runner kept registered, for a sandbox scale set (#270 stays open).
- **FR-038**: A host that makes sandboxes without a saved template MUST still serve, and be marked as such on the scale set's row.
- **FR-039**: Nothing new MUST cross the worker interface for increments B to E. Should a live check require a change, it MUST be stated, versioned and built before the increment it belongs to.

**Routing by the switch**

- **FR-040**: Routing MUST use the one variable the switch writes today, under the one name, and no other variable.
- **FR-041**: The variable MUST hold one of two forms: **the list** it holds today (labels for `runs-on`), or **a map** from type to such a list. Which form a place is written in MUST be the operator's choice, the list by default, and MUST never change unasked.
- **FR-042**: In the list form, "own runners" for a place whose ordinary type is in "scale set only" MUST be written as the list holding that scale set's name; it MUST be written, not expressed by removing the variable. A workflow line that reads the variable as it does today MUST need no edit.
- **FR-043**: In the map form there MUST be one entry for each type the place has a scale set or a fallback for; each entry is the own scale set's name or the fallback's labels. The dashboard MUST show the exact `runs-on` line for each type. Those lines MUST also work while the list form is still written, so that workflows can be edited one at a time before the place is moved.
- **FR-044**: Before a place is moved to the map form the operator MUST be told that a line not yet edited will not start its job there, and MUST confirm; going back to the list MUST be one action.
- **FR-045**: Automatic routing MUST be off until the operator turns it on, per place. With it on, for each type: the entry goes to the fallback when **no host that could start a runner of the type has been in contact** for a set time (120 seconds unless set), and back when one has been for a set time (300 seconds unless set). The scale set not listening or held counts as not able. A pool whose slots are all busy counts as able. A host draining for an update of its worker counts as able for up to ten minutes.
- **FR-046**: A choice the operator made by hand for a type MUST hold until the operator releases it.
- **FR-047**: A value Running Man did not write MUST never be overwritten without the operator's confirmation; while one stands, automatic routing for that place does nothing and says so.
- **FR-048**: Every change of the variable MUST be followed by a reading, and recorded with its cause and the facts it rested on. At most six automatic changes per place in an hour; beyond that the place stays where it is, and says so.
- **FR-049**: Each type MUST have a fallback of its own or none. With none, the entry stays on the own scale set and the place says that such jobs wait.
- **FR-050**: The server MUST be able to say, for a place and type, whether its own runners can take a job now, without a workflow run and without a request to GitHub.
- **FR-051**: The heartbeat MUST NOT be offered for a place with automatic routing, and MUST keep working unchanged for places that keep standing runners.
- **FR-052**: The guide MUST say what routing does not cover: the server being down; jobs already queued; pull requests from forks and a removed variable (the line's own literal decides).
- **FR-053**: In increment E the variable is written where the switch writes it today. Writing it for every served repository MUST go through the place that feature 014 designed (one organization variable, a repository's own overriding; #141), carrying the same value; this feature MUST NOT build a second way of reaching many repositories.

**Numbers, evidence, hard rules**

- **FR-054**: Every time and limit this feature relies on MUST be stated with its source: REPORTED with the evidence file, a setting or constant of the product, GitHub's documentation, or NOT MEASURED with the check that would measure it ("Numbers" below).
- **FR-055**: Every statement about GitHub that was not observed MUST be a row marked LIVE VALIDATION PENDING, and no simulated row may stand in for a live one.
- **FR-056**: The server MUST never talk to a container engine or a hypervisor. Long-lived GitHub credentials MUST stay on the server. The one-job configuration MUST never be stored, logged or put on a command line.
- **FR-057**: No document or report of this feature MUST name a private repository, organization, person or host, a deployment platform, or a provider of hosted runners.
- **FR-058**: Deferred work MUST be filed as issues, never as inline markers.

### Key Entities

- **Runner type**: operating system, measured architecture, class. What a scale set is for and what a host's kind belongs to.
- **Class**: container, sandbox, macOS guest. Follows from the method that makes the runner.
- **Kind**: one thing a host offers, as measured: operating system, architecture, method. Several kinds can be of one type.
- **Scale set**: a named job queue at GitHub for one organization and one type.
- **Position**: for an organization and a type: standing runners only, beside, scale set only.
- **Host limit**, **kind maximum**: the most runners at once on a host; the most of one kind there.
- **Slot**: room for one runner within a host's limit. Held for a kind only while a standing runner is kept in it.
- **The number**: what a scale set tells GitHub on each poll; the only thing that keeps a job from being assigned to it.
- **Routing entry**: for a place and type, where a job goes now: the own scale set or a fallback.
- **Fallback**: a destination of the cloud switch chosen for a type; runners that are not the operator's.

## Numbers

Each with its source. "REPORTED" is the operator's account of a run, in the evidence file named; none was verified by us.

| What | Value | Source |
| --- | --- | --- |
| GitHub takes back an assigned job that has no runner | after 300 s | REPORTED 2026-12-30, one organization (011 evidence, the full run; check L-08) |
| How often a job is assigned | three times; after the third it stayed assigned for the 15 minutes it was watched | REPORTED, the same run |
| Whether a runner that comes after the third assignment gets the job | — | NOT MEASURED (011 S-06) |
| Whether a taken-back job is held while no room is reported | — | NOT MEASURED (011 S-05; this feature's ND-04) |
| A number of 0 holds a job back; 1 brings it | at once ("0 s") | REPORTED 2026-12-30 (L-06); and 2027-01-01: a job stayed queued 20 minutes behind a busy slot |
| A number below the running jobs ends none of them | — | ASSUMED; NOT MEASURED (011 S-21; this feature's NA-01) |
| Two scale sets told of one slot: how wide the window is in which both are assigned a job | — | NOT MEASURED (011 S-03; this feature's ND-02) |
| Container: job dispatched to runner launched; to job started | 4 s; 9 s | REPORTED 2027-01-01 (011 evidence, S-02) |
| End of one job to start of the next on the same slot | 7 to 9 s | REPORTED 2027-01-01 (S-04, S-05) |
| A job queued while nobody listened, after the session opens | assigned after 3 s | REPORTED 2027-01-01 (S-15) |
| GitHub's message that a job started | about 40 s after the start | REPORTED 2027-01-01 (#310); cause not known |
| An empty poll is held | about 50.5 s | REPORTED 2027-01-01 (S-19) |
| An update of a host's worker, from the press to the new version | about 3 min 50 s, the drain beginning 47 s after the press | REPORTED 2027-01-01 (S-10), one update |
| Sandbox: all the steps of making one ready, with a template | 36.0 to 37.6 s over four launches, of which 18.6 to 20.8 s were 46 allow rules given one command each | REPORTED 2027-01-02 (013 evidence, the fifth run) |
| The same since the allow rules are given in few commands | — | NOT MEASURED (#311, 013's row B-58; this feature's NC-02) |
| Sandbox: from launch to "verified", without and with a template | 36.5 s; 33.6 s | REPORTED 2027-01-01 (013 evidence) |
| Sandbox: from assigned to job started through a scale set | — | NOT MEASURED (NC-02). Expected under a minute from the figures above; 300 s is the bound |
| A launch must be claimed within | 120 s | a constant of the product |
| A runner of a scale set with no job is withdrawn after | 120 s (setting); seen as 2 min 1 s | setting; REPORTED 2027-01-01 (S-15) |
| A job assigned with no runner is said on the dashboard after | 60 s | setting |
| The one automatic re-check of a held sandbox kind | five minutes or more after the hold began | feature 013, as built; not timed live |
| GitHub ends a job that waits | after 24 hours | GitHub's documentation, as 011 cites it |
| Scale sets held at once | at most 32 | 011, a limit of the product |
| To the fallback after no host could serve; back after one could | 120 s; 300 s; both settable | the owner's recorded decision for automatic routing (#151) |
| A worker's update counts as able | up to 10 minutes | design, from the one update REPORTED above |
| Automatic changes per place | at most 6 in an hour | design |

## The worst cases, stated

**One slot, two scale sets** (FR-024). Two scale sets of different types, or of different organizations, are both told of the one free slot. A job arrives for each before the lower number has reached GitHub. Both are assigned; one gets the slot. The other waits, assigned, and is first for the next slot it can use. If none frees within the 300 seconds GitHub is REPORTED to leave it, GitHub takes it back; it is then queued again and, as ASSUMED and NOT MEASURED, not given again while no room is reported. A job can be assigned three times (REPORTED). A job that lost such a race three times, each time followed by more than five minutes without a slot, stays assigned and shows "queued" to its user; whether a runner that then starts is given it is NOT MEASURED. The dashboard says so at each step (011 FR-038). This is what the owner accepted across organizations on 2026-12-31; whether it is accepted across types is question 1.

**A sandbox that fails validation** (FR-035). The job is already assigned. With another able host it costs the time of one more launch. On the only host: the kind is held, the job waits assigned, GitHub takes it back after about five minutes, and the host's one automatic re-check comes five minutes or more after the hold began. So one failed validation costs that job one of its three assignments and at least five minutes. Three in a row on the only host leave the job in the state nobody has measured.

**A sandbox that is slow to make.** The REPORTED 36 to 38 seconds is about an eighth of 300. A launch not claimed in 120 seconds ends by the product's own rule, well before GitHub's. FR-036 shows the times and warns at 150 seconds.

## Success Criteria *(mandatory)*

- **SC-001**: In increment A, a host is drained under a running scale-set job and the job succeeds; a job queued meanwhile is not assigned until the host is back (one run, written up).
- **SC-002**: With an organization in "scale set only" for a type and no job assigned, GitHub lists no runner of Running Man of that type for it: 0 at every sample of the acceptance run.
- **SC-003**: An organization is moved to "scale set only" and back with a job running each time, and both jobs succeed.
- **SC-004**: A job that names the container scale set is being started on a host within 30 seconds of being assigned when a slot is free (median over the acceptance run).
- **SC-005**: A job that names the sandbox scale set has started within 90 seconds of being assigned when a slot is free (median over ten jobs), and no job of the run was taken back for a sandbox that was slow to make.
- **SC-006**: In the acceptance run no runner of a sandbox scale set was registered at GitHub for a sandbox that had not passed its validation (0), and no ordinary job ran in a sandbox (0).
- **SC-007**: On a host with a limit of 2, container at most 2 and sandbox at most 1: with only ordinary jobs queued both slots run ordinary jobs within two minutes; with one sandbox job queued as well, one of each runs.
- **SC-008**: In the automated suite, over at least 10,000 random sequences, no host exceeds its limit, no kind its maximum, no scale set has more runners than assigned jobs, and no sandbox is made for a job of an ordinary scale set.
- **SC-009**: A second host of an existing type runs a job of an existing scale set with no action at GitHub and no workflow change (one pairing command and Start on its card).
- **SC-010**: With automatic routing on and every host of a type stopped, a job queued after the set time runs on the fallback; with a host back for the set time, the next job runs on own runners; no workflow was dispatched to learn either.
- **SC-011**: With every slot busy and hosts in contact for an hour of the acceptance run, the variable was not changed by automatic routing (0 changes).
- **SC-012**: A repository whose workflows read the variable as they do today needs 0 edits to have its ordinary jobs served by a scale set with no standing runner.
- **SC-013**: After the upgrade and before any position is changed, GitHub received no write and every host stayed paired.
- **SC-014**: No credential, token or one-job configuration appears in stored data, logs or the evidence (0 findings of the scan).

## Assumptions

- Release 0.15.2 is on `main` when the first increment is built; stored-data change 12 is the latest.
- The lab has one organization with Running Man's App and a runner group, a scratch repository, host A (limit 2; container and sandbox kinds) and host B (limit 1; container kind).
- GitHub's scale-set interface behaves as REPORTED in 011's evidence; where nothing was reported the design names the check.
- The sandbox kind keeps passing its own checks on host A as REPORTED on 2027-01-02.
- GitHub's hosted service, not GitHub Enterprise Server.

## Not in this feature

- **Ordinary jobs into sandboxes.** Excluded by FR-001, on the owner's word. Not deferred: not wanted.
- **Starting or stopping hosts by demand.** The fleet is the hosts the operator paired and started. Not deferred: not planned.
- **A scale set for the macOS guest kind** (#280). What it would need: the time from assigned to a guest ready measured against the 300 seconds (a guest is cloned and booted; its bound for becoming ready is 90 seconds, #204); the Mac's ceiling of two guests and the room made for a test guest expressed in the number reported, as FR-030 does for a hold; the checks of this feature's increment C repeated for it. Until then macOS guests keep their standing runners, and their share of a Mac's slots is held for them as today.
- **Scale sets for personal accounts and for repositories served on their own** (011's check L-11). They keep standing runners. So "no standing runners" holds for organizations served from a runner group.
- **A hypervisor method for the sandbox class.** When feature 013's increment for it is built, its hosts join the sandbox pool by FR-007; nothing of it is built here.
- **A limit counted in memory** (to be filed, issue text 1 of the report); **sending a job to the fallback because the pool has been full for a time** (to be filed, text 2); **a sooner re-check of a held sandbox kind when a job is already assigned** (to be filed, text 3); **a routing entry for "any architecture"** (to be filed, text 4); **a signal for workflows that the server itself is down** (to be filed, text 5).
- Several labels on a scale set (#269); a warm sandbox (#270); the account maximum applied to standing runners (#267); a two-step drain (#281).

## What the lab cannot show

With one organization these rows of 011 stay LIVE VALIDATION PENDING (#309, #259): S-01, S-03, S-05, S-06, S-07, S-12 and S-13 as they are written, for two organizations. Increment D's checks ND-02 to ND-06 show the same behaviour of GitHub with two scale sets of one organization (two types on one slot): a double assignment, the waiting job started first, the take-back, a waiting job across a restart, a standing runner due at the same moment. They do not replace the rows for two organizations, and say so. Before a second organization's scale sets carry work that matters, 011's rows are made with a second organization.

## Questions for the owner

Most important first. Each can be answered in a phrase. Until answered, the recommendation is what is specified.

1. **May one free slot be told to scale sets of different types at once, as it is to different organizations?** The cost is the first worst case above. *Options:* (a) yes; (b) no, keep a host's slots divided between its kinds by fixed numbers, as today, so that nothing is shared; (c) take turns between types, with the three gaps 011 found in taking turns. *Recommended: (a).* It is the same thing the owner accepted on 2026-12-31, and (b) is the complaint.
2. **When every slot is busy, do jobs wait, or go to the paid fallback?** *Options:* (a) wait: routing leaves own runners only when no host that could run the type is in contact; (b) also after a job has waited a set number of minutes. *Recommended: (a)*, because the first goal is to stop paying for overages; (b) is issue text 2.
3. **May the one variable hold a map, one entry per type, at the price of editing each `runs-on` line once in repositories that want container-engine jobs routed?** Repositories with ordinary jobs only need no edit. *Options:* (a) yes, per place, when the operator chooses; (b) no: container-engine jobs name the sandbox scale set and wait when no sandbox can run ("fix runs-on"). *Recommended: (a)*, with (b) as what every place has until it is moved.
4. **Is the sandbox scale set called `running-man-linux-arm64-sandbox`, one for every method of that class, and are `-sbx` and `-vm` dropped?** *Recommended: yes.* A name cannot change once workflows use it.
5. **Are limits counted in runners, with a warning about memory, or in memory?** A container runner may be given three times the memory of a sandbox. *Options:* (a) runners, and the card shows and warns about the most memory the limits allow; (b) memory decides what is started and reported. *Recommended: (a) now*, (b) as issue text 1 if the lab's numbers show a mix that does not fit.
6. **Routing for every repository: after routing for the first repository, on the organization variable of 014 (#141)?** *Options:* (a) increment E for the first repository now, then #141 carrying the same value; (b) #141 first. *Recommended: (a)*: it can be checked on the lab at once.
7. **Once increment B's checks are seen, does a newly served organization start in "scale set only"?** *Recommended: not yet*: standing runners stay the default until 011's two-organization rows are seen; the operator moves each organization.
8. **While the server is down nothing changes the variable, and jobs wait at GitHub. Accept that?** *Options:* (a) accept and say so in the guide; (b) keep a small workflow-side check for it (issue text 5). *Recommended: (a).* The owner does not want a heartbeat on every host, and a stopped server is visible.
