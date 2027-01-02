# Feature Specification: Scale Sets for Every Kind of Runner, With No Standing Runners

**Feature Branch**: `claude/spec-scale-sets-everywhere` (feature directory `015-scale-sets-everywhere`)

**Created**: 2027-01-02

**Status**: Draft. Specified and planned; nothing is built. Written against release 0.15.2 on `main`. The owner answered the eight questions of the first draft on 2027-01-02, and the answers are applied throughout. Every statement about GitHub below is marked with where it comes from: **REPORTED** (told to this project by the operator about a run; not verified by us), **ASSUMED**, or **NOT MEASURED**. Every live check of this feature is LIVE VALIDATION PENDING. Check S-21, with which increment A begins, was REPORTED by the operator on 2027-01-02 for 0.15.2 as having come out as expected for a drain by the Drain button on one organization and one host; the same under an update of a worker was not run (row NA-02).

**Input**: the owner's question of 2027-01-02, "Can we implement scale sets across the board for everything?", and the answer to what it needs: "Yes, drop the overflow work and start on that spec". The owner's words and the decisions that stand are in Clarifications.

## Overview

**The complaint this answers.** Today a host keeps runners registered and waiting, and a slot is held for the kind of runner that waits in it. An ordinary job queues for a slot while a slot held for another kind sits idle beside it. Scale sets (feature 011) already remove the waiting runner for one kind, Linux in a container, and only *beside* the standing runners, which stay.

It was seen in the run of check S-21 (REPORTED 2027-01-02; 011 evidence, `live-run-2027-01-02-s21.md`): on a host with a limit of 2, one standing container runner and one sandbox runner held both slots, and the scale set beside them had **no free slot** until the operator drained one kind and raised the other by hand. The sandbox kind was without a runner for 7 minutes 51 seconds for it.

**What this feature does.**

1. **No standing runners.** An organization can be served through its scale sets alone. Nothing is registered at GitHub and nothing runs on a host until GitHub has assigned a job. ("Scale set only", per organization and per type of runner; the step 011 refused as not built.)
2. **Three scale sets for each architecture, and each job chooses one.** By the name after `runs-on` a job asks for a container runner only, for a sandbox-class runner only, or for either:

   | The job writes | It gets | For |
   | --- | --- | --- |
   | `running-man-linux-arm64` | a container runner, never a sandbox | ordinary jobs, as today |
   | `running-man-linux-arm64-sandbox` | a sandbox-class runner, never a container: one throwaway sandbox, validated before it is given a runner, removed afterwards. The Mac's sandbox tool today, a virtual machine later: one class | jobs that need a container engine of their own |
   | `running-man-linux-arm64-any` | whichever the server has room for: a container when a container slot is free, a sandbox only when none is | jobs whose author has seen them pass in both |

   The same three names exist in every organization, and for x64 with `x64` in the place of `arm64`.
3. **Hosts are one pool by what they measured.** A runner type is an operating system, an architecture as the host measured it, and a class (container, sandbox, later macOS guest). A new host joins by what it measured.
4. **A host's free slot serves whichever kind has a job.** A host has one limit for all its runners and a maximum for each kind. A slot belongs to no kind while nothing runs in it.
5. **Routing by the cloud switch, with no heartbeat workflow and no second variable.** The one variable the switch already writes says, for each of the three requests, where a job goes now: the own scale set, or the fallback when no host of the operator's that could run it is in contact.
6. **Scale sets become the way an organization is served.** Once "scale set only" has passed its live checks on one organization, a newly added organization starts with scale sets and no standing runner, and standing runners for organizations are deprecated in stages.

**The rule about sandboxes.** The owner, first: "We only added the sandbox so that we could have a build environment with Docker access". The owner, later the same day: "We need the ability for some jobs to run across sandbox and Docker runners, while other jobs to be able to specify the VM/sandbox runners". The later sentence refines the earlier one. Together: **a job goes into a sandbox only if it asked for a sandbox or for either.** A job that named the container set is never sent into a sandbox: not when the container slots are full, not by routing, not by a setting. What such a job gains is the *slot* a sandbox would have used, when no sandbox job wants it.

**What stays as it is.** The server never talks to a container engine or a hypervisor. Long-lived GitHub credentials stay on the server. The one-job configuration is never stored, logged or put on a command line. Architecture is what a host measured, never what a name says. Scale sets are off unless `SCALE_SETS=true`. An upgrade changes no organization's position. Only private repositories are served, and an organization's scale sets sit in the runner group Running Man created for it.

**What this does not do** (details in "Not in this feature"): send a job that named the container set into a sandbox; let a job ask for a virtual machine in particular; start or stop hosts by demand; a scale set for macOS guests; scale sets for personal accounts.

**Words.** A **runner type** is what a runner is: operating system, measured architecture, class. A **request** is what a job asks for by the scale set it names: operating system, architecture, and one of *container*, *sandbox*, *any*. The container request is served by runners of the container type and the sandbox request by runners of the sandbox type; the request "any" is served by either. There is one scale set per organization and request.

**Delivered in increments**, each shippable and each with live checks that one lab can make with **one organization and two hosts** (host A: a limit of 2, offering the container and the sandbox kind; host B: a limit of 1, container only). Only increment G needs a second organization, and it is the increment that adds one.

| | Increment | What it gives | How to go back |
| --- | --- | --- | --- |
| **A** | The live checks of what is deployed, S-21 first | Certainty that a number below the running jobs ends none of them, before anything leans on it further | Nothing to undo: no release |
| **B** | Scale set only, for the container type | An organization's ordinary jobs with no standing runner | One action per organization and type: "Keep standing runners again" |
| **C** | The sandbox scale set | Container-engine jobs by the sandbox set's name, one validated sandbox per job | The same action for the sandbox type; its standing runners return |
| **D** | A host's slots shared by its kinds | The slot a sandbox does not use runs an ordinary job, and the reverse | Set the kinds' maximums so that they add up to the host's limit: no slot is shared |
| **E** | The scale set "any" | A job that can run in either class takes a container when one is free and a sandbox when none is | Pause or remove the set; its jobs name the container set again |
| **F** | Routing by the switch | Each request's jobs go to its own scale set or to the fallback, decided by the server | Turn automatic routing off for the place; the variable keeps its last value and can be set by hand |
| **G** | Scale sets from the first day for a new organization; standing runners deprecated for organizations | A newly added organization has no standing runner; the checks 011 still owes for two organizations are made with it | For that organization: "Keep standing runners again". For the default: the previous release |

The letters are the order in which one session builds them. F's first slice needs B only, and G needs B and C only; either may be built as soon as those are seen live.

## Clarifications

### Session 2027-01-02

Entries marked **Owner** are the owner's, and words in quotation marks are the owner's words. The entries marked "design" were decided by the design in the first draft; each that was put to the owner as a question has its answer in the second session below, and the number of that answer is given.

- Q: Should scale sets serve every kind of runner? → A (**Owner**): "Can we implement scale sets across the board for everything?" Told what that needs (a scale-set-only position, a sandbox scale set, one per host type, routing through the switch, the outstanding live checks) and offered "drop the overflow work and start on that spec": "Yes, drop the overflow work and start on that spec".
- Q: Why? → A (**Owner**, as the reason given): ordinary jobs queue for a slot while a slot held for another kind sits idle. The owner first asked for ordinary jobs to overflow onto sandbox runners, and then said: "We only added the sandbox so that we could have a build environment with Docker access". The first draft read this as "no ordinary job is ever sent into a sandbox". The owner's answer 4 below, later the same day, refines it: a job goes into a sandbox only if it asked for one, or for either (FR-001).
- Q: One scale set per what? → A (**Owner**, an earlier decision that stands): "Can we not just have one scale set per runner type, across orgs?" A scale set lives in one organization's runner group, so "across orgs" is built as the same sets, under the same names, in each organization, all drawing on the same hosts. Since answer 4 there are three per architecture: one for each runner type, and one that takes either.
- Q: What is it called? → A (**Owner**, stands): "use the same scale set name in every org"; and of the scheme `running-man-<system>-<architecture>` with an ending for the class: "that naming scheme is fine" (011 records the agreement under 2026-12-30).
- Q: What is the class of runner with its own container engine called? → A (**Owner**, 2027-01-01, stands): the label `linux-sandbox`, "in the generic sense to apply to all of that class".
- Q: May routing for the sandbox class use a second variable? → A (**Owner**, 2027-01-01, stands): "don't introduce a second variable. Either fix runs-on or finish the automatic routing."
- Q: May one free slot be offered to two organizations at once? → A (**Owner**, 2026-12-31, stands): "I personally don't care whether the same slot is offered to two orgs". Every organization's scale set is told of every free slot.
- Q: May a scale set report a number below the jobs it is running while its host drains? → A (**Owner**, 2027-01-01, stands): accepted ("Yes to all"), on condition that live check S-21 is run on a scratch job before a worker is updated under a real build.
- Q: Is the feature on by default? → A (**Owner**, stands): no. Scale sets are off unless `SCALE_SETS=true`.
- Q: What comes first? → A (**Owner**, priorities on record): stop paying for hosted-runner overages; then runner availability; in the medium term a fleet of several worker hosts of different operating systems and architectures ("several old mini PCs").
- Q: What is a "type" of runner? → A (design): operating system, architecture as measured, and class. The classes are container, sandbox and macOS guest. Every method that gives a job a machine with a container engine of its own is of the sandbox class, by the owner's words above and by answer 4.
- Q: Is the position "scale set only" per organization, or per organization and type? → A (design): per organization and runner type, so that the container type can move first and the sandbox type later.
- Q: When one free slot could serve several scale sets, what is each told? → A (design; the owner's answer 1): each is told of it, as across organizations. Two jobs can then be assigned for one slot; one runs and the other waits, assigned, and is first for the next slot it can use.
- Q: Are a host's limits counted in runners or in memory? → A (design; the owner's answer 5): in runners. The host's limit and each kind's maximum decide. The most memory those limits allow at once is shown and warned about; it does not decide.
- Q: With scale sets the job is already assigned when its sandbox is made. Does validation still come before the claim? → A (design): yes, unchanged. What changes is what a failure costs: the job is not "still queued", it is assigned with GitHub's clock running (FR-035).
- Q: When does routing say "own runners cannot take this"? → A (design; the owner's answer 2): when no host that could start a runner for the request has been in contact for the set time. A pool that is merely full can take the job; it waits.
- Q: How does one variable carry a decision per request? → A (design; the owner's answer 3): it may hold either the list it holds today, or a map from request to list. Existing `runs-on` lines keep working while the list is written; a repository whose container-engine jobs are to be routed edits its lines once.
- Q: Where is the variable written? → A (design; the owner's answer 6): for the first repository, where the switch acts today; for every repository, through the organization's variable that feature 014 designed and the owner confirmed on 2026-12-31 (#141).

### Session 2027-01-02, the owner's answers to the eight questions

Each question as it was put, and the owner's words. All eight are **Owner**.

1. Q: "Do you accept one free slot being offered to several kinds of scale set at once?" The worst case as it was stated to the owner: two jobs of different kinds are assigned to one slot; the second waits; GitHub takes it back after five minutes and assigns it again, up to three times; what happens after the third is NOT MEASURED. → A: "Yes".
2. Q: "Should jobs wait when every slot is busy?" That is: routing falls back to the paid runner only when no host that could run the job is in contact. → A: "Yes". Falling back after a job has waited a set time stays an issue to be filed (text 2).
3. Q: "May the variable hold an entry per runner type, with a one-time `runs-on` edit for Docker jobs that opt in?" The same one variable with a richer value; the choice is made per repository; ordinary jobs need no edit. → A: "Yes".
4. Q: Is the sandbox set called `running-man-linux-arm64-sandbox`, one for every method of that class? → A: "We need the ability for some jobs to run across sandbox and Docker runners, while other jobs to be able to specify the VM/sandbox runners". It was put back to the owner as: each job chooses one of three — a container runner only; a sandbox-class runner only (the Mac's sandbox tool today, a virtual machine later); or either, whichever has a free slot — by three scale sets per architecture: `running-man-linux-arm64` (container only, as today), `running-man-linux-arm64-sandbox` (sandbox class only), `running-man-linux-arm64-any` (the server decides: it prefers a container slot and uses a sandbox only when no container slot is free). Q: "Is three sets right, with VM and sandbox as one class, or do you also want jobs to be able to ask for a VM specifically?" → A: "Three sets, VM and sandbox as one class". So: three names per architecture; a job cannot ask for a virtual machine in particular; the endings `-sbx` and `-vm` that 011 kept are dropped (nothing was ever created under them). This answer changes the design: FR-001, FR-004 and FR-059 to FR-069.
5. Q: "Should limits be counted in runners, with a memory warning, for now?" → A: "Yes". Limits counted in memory: an issue to be filed (text 1).
6. Q: "Should routing be built for the first repository now, and the whole organization after?" → A: "Yes".
7. Q: "Should new organizations keep starting with standing runners for now?" → A: "No, scale sets.  Over time we should deprecate standing runners." So: once "scale set only" has passed its live checks on one organization, a newly added organization starts in "scale set only" for every runner type it can be served in, and standing runners for organizations are deprecated in stages (FR-070 to FR-075).
8. Q: "Do you accept that jobs wait while the server is down?" → A: "Yes". It is documented; no workflow-side check is built, and none is filed.

What the design decided to make answers 4 and 7 complete, each for the owner to see (they are rules, and can be changed before the increment that builds them):

- **When the choice for "any" is made**: when the server issues the launch, not when GitHub assigns the job (FR-060).
- **A sandbox job comes before an "any" job for a sandbox slot** (FR-065). Nothing else protects a sandbox job from "any" jobs.
- **A start that fails is not retried on the other class by a rule of its own**: the job is still owed a runner, and the next launch is chosen afresh by the same rule (FR-062).
- **The set "any" is created together with the other sets**, so that the three names exist wherever the architecture is served (FR-067).
- **In the list form the variable speaks for the container set unless the repository opts in to "any"** (FR-069).
- **A new organization starts with scale sets for each runner type whose own live checks have been seen**; a type without a scale set (the macOS guest) keeps standing runners (FR-070).

### Session 2027-01-02, three rules of the set "any" confirmed

The three rules above that the design chose for the set "any" (FR-065: a sandbox job comes before an "any" job for a sandbox slot; FR-067: the set "any" is created together with the other sets; FR-069: in the list form the variable speaks for the container set unless the repository opts in) were put to the owner with a recommendation to keep each, and the question "Do you confirm the three rules, and shall I push the branch and open the pull request?" → **Owner**: "Yes".

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Know that what is deployed behaves as assumed, before more rests on it (Priority: P1, increment A)

The operator runs the live checks that 0.15.2 still owes, on a scratch repository, S-21 first: a host is drained while a scale-set job runs on it. The running job must finish, and a job queued meanwhile must stay unassigned until the host is back.

**Where this stands (2027-01-02):** S-21 was REPORTED by the operator for a drain by the Drain button, one organization, one host, one run: the running job went on for 3 minutes 31 seconds at a number of 0 and succeeded, and the second job stayed unassigned until Resume (011 evidence, `live-run-2027-01-02-s21.md`; not verified by us). Scenarios 1 and 2 are so reported for that case. What remains of this story: the same under an update of the worker (NA-02), the other checks one organization can show (NA-03), and the debug logs for #310 (NA-04).

**Why this priority**: The owner accepted the drain rule on this condition. "Scale set only" makes the rule carry every job of an organization, not one trial workflow.

**Independent Test**: The steps of `docs/scale-sets.md` for S-21, then those one organization can show (S-09, S-10, S-14, S-16, S-17, S-20), written up as reported, each row saying what was seen.

**Acceptance Scenarios**:

1. **Given** one host of the kind, a scale set listening and a scratch job running on it, **When** the host is drained, **Then** the row shows a number of 0 with 1 busy, the running job succeeds, and GitHub did not cancel it.
2. **Given** that drain, **When** a second job is queued, **Then** it stays queued at GitHub, unassigned, also in the instant the first ends, and is assigned and started after Resume.
3. **Given** GitHub ends the running job in scenario 1, **When** that is seen, **Then** the run stops, it is reported, and increments B to G do not start until the rule is changed.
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

**Independent Test**: With the stand-in and a stand-in host that reports the sandbox kind: create the set; assign a job; check the order (sandbox made, validated, then the claim), what a failed validation does, what a hold does to the number reported, and that a job that named the container set never reaches a sandbox.

**Acceptance Scenarios**:

1. **Given** an organization and a host that offers the sandbox kind, **When** the operator creates the sandbox scale set, **Then** it exists in the organization's runner group under the name of the table, and the dashboard shows its `runs-on` line.
2. **Given** a job assigned to the sandbox scale set, **When** the host makes its sandbox, **Then** the sandbox is validated before anything is registered at GitHub, and the one-job configuration is handed over only after it passed.
3. **Given** a sandbox that fails its validation, **When** that is found, **Then** it is removed and handed nothing, nothing was registered at GitHub for it, the kind is held on that host with the finding's reason, that host's slots leave the number the scale set reports at once, and the job is started on another host that can, if there is one.
4. **Given** that failure on the only host of the type, **When** a minute has passed, **Then** the scale set's row and the home page say that a job is assigned with no runner, why, and that GitHub is reported to take such a job back after about five minutes; Running Man cancels nothing.
5. **Given** the sandbox kind is held on its only host, is set to a maximum of 0, or the host is making a check, **When** a sandbox job is queued, **Then** the scale set reports no room, the job stays queued at GitHub unassigned, and it is assigned when the hold is lifted.
6. **Given** a job that names the container set, queued while every container slot is busy and a sandbox slot is free, **When** the pool is looked at, **Then** no sandbox is made for it (FR-001).
7. **Given** jobs ran through the sandbox scale set, **When** its row is opened, **Then** it shows, for the last jobs, the time from assigned to runner claimed and to job started.
8. **Given** the macOS guest kind, **When** a scale set is asked for it, **Then** it is refused by name with the reason and the issue that tracks it.

---

### User Story 5 - A host's free slot serves whichever kind has a job (Priority: P1, increment D)

Host A may hold two runners. Its container kind may use up to two, its sandbox kind one. With no sandbox job, two ordinary jobs run there. With a sandbox job, one of each.

**Why this priority**: It is the owner's complaint, answered for every job, also for those that did not ask for a sandbox and so never get one.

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

### User Story 6 - A job that can run in either class takes whichever has room (Priority: P1, increment E)

A job's author has seen the job pass in a container and in a sandbox, and writes `runs-on: running-man-linux-arm64-any`. When the job is assigned, the server starts a container runner for it if a container slot is free on a host in contact, and a sandbox only when none is. The row of the set shows which class served each job.

**Why this priority**: It is the owner's answer 4: "We need the ability for some jobs to run across sandbox and Docker runners". It is what lets an idle sandbox slot take work that does not need a container engine, by the job's own choice.

**Independent Test**: The pure plan with tables and random cases: which class is chosen, when, what the three sets of an organization report for one slot, and that a sandbox job comes first for a sandbox slot. With stand-ins: two hosts, three scale sets, bursts of each.

**Acceptance Scenarios**:

1. **Given** a job assigned to the set "any" and a container slot free on a host in contact, **When** the server issues the launch, **Then** a container runner is started, on the host FR-027 chooses, and no sandbox is made.
2. **Given** every container slot busy, or its kind at its maximum, and a sandbox slot free, **When** a job of the set "any" is assigned, **Then** one sandbox is made for it, validated before the claim as for the sandbox set, and removed after the job.
3. **Given** no slot of either class free, **When** a job of the set "any" is assigned, **Then** it waits as "assigned, waiting for a slot" and is started in the first slot of either class it can use, a container if both free in the same pass.
4. **Given** one sandbox slot free, no container slot free, and both a sandbox set and the set "any" owed a runner, **When** the pass runs, **Then** the sandbox set's job gets the slot, whichever has waited longer, and the "any" job waits for the next slot of either class.
5. **Given** the sandbox kind is held, switched off or at a maximum of 0 on every host, **When** jobs of the set "any" arrive, **Then** they run in containers, the set's number counts container slots only, and its row says that it is served by containers only and why.
6. **Given** a host that offers only the container kind and a host that offers only the sandbox kind, **When** the set "any" reports its number, **Then** each host's free slots are counted once, and a job is started on the container host while it has a slot.
7. **Given** a sandbox made for a job of the set "any" fails its validation, **When** that is found, **Then** it is removed and handed nothing, the kind is held on that host, and the next launch for the job is chosen afresh by the same rule: a container if a container slot has become free, a sandbox on another host if one has, otherwise the job waits.
8. **Given** one open slot that a container and a sandbox could both use, **When** the three scale sets of an organization report, **Then** each of the three counts it once, and the set "any" does not count it twice.
9. **Given** jobs ran through the set "any", **When** its row is opened, **Then** each of its last jobs says "in a container" or "in a sandbox" and on which host, and the row gives how many of the last ten were each.
10. **Given** a job that names the container set while a sandbox slot is free and no container slot is, **When** the pool is looked at, **Then** no sandbox is made for it; and **given** a job that names the sandbox set while only a container slot is free, **Then** no container is started for it (FR-001, FR-002).
11. **Given** a host that offers Linux x64 containers and no host that offers an x64 sandbox, **When** the x64 sets are offered, **Then** the container set and the set "any" are offered, the sandbox set is not, and the set "any" is said to be served by containers only.

---

### User Story 7 - A new host joins by what it measured (Priority: P2, increments B to E)

The operator pairs a further host. It reports which kinds it can run and what architecture it measured. Where a scale set of that type exists, the host's slots are in its pool at once.

**Why this priority**: The owner's medium-term goal is a fleet of several small hosts; the Nth host must cost one command.

**Acceptance Scenarios**:

1. **Given** organizations with a scale set for Linux ARM64 containers, **When** a second host that measured Linux ARM64 and offers containers is paired and started, **Then** jobs of those scale sets start on it with no step at GitHub and no change to any workflow.
2. **Given** a host that measured Linux x64, **When** it is paired and no scale set of that type exists, **Then** the dashboard says which type is new, for which organizations a scale set is missing, and offers to create them, the set "any" of that architecture among them, in one confirmed action; nothing is created unasked.
3. **Given** a host named or labelled as one architecture that measured another, **When** its type is decided, **Then** the measurement decides.

---

### User Story 8 - Jobs go to the right scale set, or to the fallback when nothing of mine can take them (Priority: P2, increment F)

The operator turns automatic routing on for a place. While a host that could run a request's jobs is in contact, the variable sends that request's jobs to the own scale set. When none has been for the set time, it sends them to the fallback chosen for that request; when one is back for the set time, home again. No workflow runs to find this out, and no second variable exists.

**Why this priority**: It is what lets a repository rely on own runners without a person watching, and it is the owner's second goal, availability, without giving up the first.

**Independent Test**: Pure functions for the value and for the decision, with tables. With stand-ins and a controllable clock: hosts come and go; check the value written, when, how often, what is recorded, and that a manual choice is never undone.

**Acceptance Scenarios**:

1. **Given** a repository whose workflows have today's `runs-on` line and whose organization is in "scale set only" for the container type, **When** the switch says own runners, **Then** the variable holds a list with the scale set's name and those workflows' jobs reach the scale set with no edit.
2. **Given** automatic routing on for the container request and a fallback chosen, **When** no host that could start a container runner has been in contact for two minutes, **Then** the variable is changed to the fallback's labels, read back, and the change is recorded with its reason.
3. **Given** that state, **When** a host has been able again for five minutes, **Then** the variable is changed back and the change is recorded.
4. **Given** every slot busy and hosts in contact, **When** a job is queued, **Then** the variable is not changed: the job waits for a slot.
5. **Given** the only host is drained for an update of its worker, **When** the update takes less than ten minutes, **Then** the variable is not changed.
6. **Given** the operator set a request to the fallback, or to own runners, by hand, **When** hosts come or go, **Then** automatic routing does not change it until the operator says so.
7. **Given** the variable holds a value Running Man did not write, **When** automatic routing would change it, **Then** nothing is written, the place says "changed outside Running Man", and taking it over is one confirmed action.
8. **Given** a place moved to the form with one entry per request, **When** the sandbox kind is held on every host and the container kind is served, **Then** the sandbox entry holds the sandbox fallback's labels and the container entry the own scale set's name.
9. **Given** no fallback is chosen for a request, **When** no host can take its jobs, **Then** the entry stays on the own scale set and the place says that its jobs wait.
10. **Given** a place with automatic routing, **When** the heartbeat is looked for, **Then** it is not offered for it, with the reason.
11. **Given** a place in the form with one entry per request, **When** it has the set "any", **Then** the map holds an entry for it, which stays on the own set while a host that could start a container or a sandbox runner is in contact.
12. **Given** a place in the list form, **When** nothing was chosen, **Then** the list speaks for the container set; it names the set "any" only after the operator chose that for the repository and confirmed that every job whose line reads the variable may then run in a sandbox.

---

### User Story 9 - A new organization starts with scale sets, and standing runners are on their way out (Priority: P2, increment G)

The owner: "No, scale sets.  Over time we should deprecate standing runners." Once "scale set only" has been seen live on one organization, the operator adds a further organization and it is served by scale sets from the first day: its sets are created in the step that adds it, and no standing runner is ever registered for it. The organizations that exist are moved by the operator, one at a time, and the dashboard says of each that still keeps standing runners that they are deprecated.

**Why this priority**: It is the owner's answer 7, and it is what ends the complaint for good instead of per organization.

**Independent Test**: With the stand-in: add an organization with `SCALE_SETS=true`; check what is created, what is registered (nothing), its positions, and what the first organization keeps. Add one with `SCALE_SETS` unset, a personal account, and a repository served on its own; check that each is served as today.

**Acceptance Scenarios**:

1. **Given** `SCALE_SETS=true` and hosts that offer the container and the sandbox kind, **When** the operator adds an organization, **Then** the confirmation shows the three scale sets that will be created and says that no standing runner will be kept; after it the sets exist in the organization's runner group, every runner type with a scale set is in "scale set only", and no runner is registered for the organization.
2. **Given** that organization, **When** a job names one of its sets, **Then** it runs as in the first organization, on the same hosts.
3. **Given** a host that also offers the macOS guest kind, **When** the organization is added, **Then** macOS guests keep standing runners for it as today, and the page says why: that kind has no scale set yet (#280).
4. **Given** a personal account, or a repository served on its own, **When** it is added, **Then** it is served by standing runners as today, and the page says that scale sets are for organizations served from a runner group.
5. **Given** `SCALE_SETS` unset, **When** an organization is added, **Then** it starts with standing runners as today.
6. **Given** a scale set that cannot be created while the organization is added, **When** that is seen, **Then** the organization is added, the failure is shown with its reason, that runner type is not served until the operator tries again or chooses standing runners by hand, and nothing falls back to standing runners by itself.
7. **Given** the first organization added this way, **When** the guide's steps for adding it are followed, **Then** the checks 011 owes for two organizations are run with it and the first organization on scratch jobs before work that matters is moved to it.
8. **Given** an organization that existed before, **When** the release is installed, **Then** its positions are what they were; from stage 2 its row says, for each runner type that still keeps standing runners and could be served by a scale set, that standing runners for organizations are deprecated, with the move offered and what stands in its way.
9. **Given** an organization in "scale set only", **When** the heartbeat is turned on for one of its repositories, **Then** it is refused with the reason.

### Edge Cases

- A job names the sandbox scale set in an organization that has none: it waits at GitHub with nobody to take it, as any job that names an unknown label. The dashboard lists it as asking for something no host offers.
- Two hosts offer the sandbox class by different methods: they are one pool under one name. A job cannot choose the method, and cannot ask for a virtual machine in particular (the owner's answer 4).
- A job that needs a container engine names the set "any": it passes when it lands in a sandbox and fails when it lands in a container. Nothing in Running Man can tell. The guide says that such a job names the sandbox set.
- A job of the set "any" is running in the only sandbox slot when a sandbox job arrives: the sandbox job waits for it to end. Nothing is stopped for it.
- A kind's maximum on a host is lowered below what runs: nothing is stopped; nothing is started or reported for it until it is under.
- A sandbox is being made for an assigned job and the job is cancelled: the claim is refused by the count, the sandbox is removed, nothing was registered.
- The sandbox takes longer to make than the launch allows (two minutes): the launch ends, the host is passed over for a while where another can, and the job is started elsewhere or waits as assigned.
- A standing runner of one kind is due on a host at the moment a job of another kind is assigned and waiting: the job has the slot.
- The server is down: nothing changes the variable. Jobs routed to own scale sets wait at GitHub until it is back; the owner accepted this (answer 8), and the guide says it. (REPORTED 2026-12-30 and 2027-01-01: a job queued while nobody listened was assigned within seconds of a session opening; a stop of more than ten minutes with several jobs is NOT MEASURED, check S-07.)
- A host's worker is updated: its sandbox kind is held until the worker's full check has been made again (REPORTED 2027-01-02: 2 minutes 46 seconds without a runner of that kind). In that time the sandbox set reports no room from that host, and the set "any" is served by containers.
- A pull request from a fork, or a repository whose variable was removed: the workflow's own literal after `||` decides. If that literal still names standing labels nobody keeps, the job waits and is shown (story 2, scenario 5).
- Jobs already queued when the variable changes: they keep what they were queued with. Running Man moves no job.
- A workflow whose line was not edited, in a place moved to the form with one entry per request: its job cannot start. The confirmation says so before the move, and going back to the list is one action.
- The installation reaches 32 scale sets in all: the next is refused with the reason, as in 011. With three sets for each architecture that is ten organizations on one architecture, or five on two.
- The first organization of an installation is added with `SCALE_SETS=true` before any organization has been served: it starts with scale sets like any other new organization; there is no standing runner to compare with, and the checks of increment B that need a standing runner (NB-01, NB-04, NB-05) are made by choosing "Keep standing runners again" first.

## Requirements *(mandatory)*

The numbers FR-001 to FR-058 are those of the first draft, kept so that references hold. FR-059 to FR-075 were added with the owner's answers of 2027-01-02 and stand in the section they belong to.

### Functional Requirements

**The rule about sandboxes**

- **FR-001**: A job MUST go into a sandbox only if it asked for a sandbox or for either: a sandbox MUST be made only for a job GitHub assigned to a scale set of the sandbox request or of the request "any" (or, while standing sandbox runners are still kept, for a standing runner of that class). A job that named a container set MUST never be sent into a sandbox: not when container slots are full, not by routing, and not by any setting. No fallback of the container request MAY be a sandbox set or a set "any". (The owner, 2027-01-02: "We only added the sandbox so that we could have a build environment with Docker access"; and later that day: "We need the ability for some jobs to run across sandbox and Docker runners, while other jobs to be able to specify the VM/sandbox runners". The later sentence refines the earlier one.)
- **FR-002**: A runner started for a scale set MUST be of a runner type that serves that set's request, and of no other: for a container set a container; for a sandbox set a sandbox-class runner; for a set "any" one or the other. A job that named the sandbox set MUST never be given a container runner.

**Types, requests, names, pools**

- **FR-003**: A runner type MUST be an operating system, an architecture and a class. The operating system and the architecture MUST come from what the host measured, never from a label, a name or the operator's description. The class MUST follow from how the runner is made, by a fixed table: container; sandbox (every method that gives the job a machine with a container engine of its own, a virtual machine included); macOS guest.
- **FR-059**: A request MUST be an operating system, an architecture and one of *container*, *sandbox* and *any*. The container request is served by the container type of that system and architecture, the sandbox request by the sandbox type, and the request "any" by either of the two. No request MUST name a method, and none MUST ask for a virtual machine in particular (the owner's answer 4: "Three sets, VM and sandbox as one class").
- **FR-004**: There MUST be at most one scale set per organization and request, under a name that follows from the request alone and is the same in every organization:

  | Request | Linux ARM64 | Linux x64 |
  | --- | --- | --- |
  | container | `running-man-linux-arm64` | `running-man-linux-x64` |
  | sandbox | `running-man-linux-arm64-sandbox` | `running-man-linux-x64-sandbox` |
  | any | `running-man-linux-arm64-any` | `running-man-linux-x64-any` |

  `running-man-macos-arm64` MUST be kept for the macOS guest and not created. For a request that is not in the table no name is made up and creating is refused. The installation-wide prefix of 011 applies unchanged.
- **FR-005**: The endings `-sbx` and `-vm` MUST no longer be kept or created. (No scale set was ever created under them.)
- **FR-006**: A scale set MUST carry its name as its only label, as in 011. Whether a scale set can be reached by several labels is NOT MEASURED (011's check L-10, #269) and nothing here rests on it.
- **FR-007**: Every host that measured a runner type and is started for it MUST be in the pool of every scale set whose request that type serves, for every organization that has such a set, whatever method it uses, with no step at GitHub and no change to a workflow.
- **FR-008**: When a host reports a runner type for which a served organization lacks a scale set, the dashboard MUST say so and offer to create the missing scale sets in one confirmed action. Nothing MUST be created at GitHub unasked.
- **FR-067**: The set "any" of an architecture MUST be offered, and created in the same confirmed action, together with the other sets of that architecture, wherever a host offers a container or a sandbox runner of it; so that the three names exist wherever the architecture is served. The sandbox set MUST be offered only where a host offers the sandbox class for that architecture. Each set MUST be removable by itself. Where the ceiling of 32 scale sets would be passed, the action MUST say which sets it leaves out, and leaves out the sets "any" first.

**No standing runners: a position per organization and runner type**

- **FR-009**: Each organization served from a runner group MUST have, for each runner type, one of three positions: standing runners only; a scale set beside standing runners; scale set only. The positions of different types MUST be independent. The set "any" has no position of its own: it keeps no standing runner, and it is served by whatever slots the positions of the two types leave open.
- **FR-010**: In "scale set only" no runner of that type MUST be registered for the organization, and none started on a host for it, while GitHub counts no job as assigned, without a runner, to a scale set of the organization that the type serves.
- **FR-011**: Before a move to "scale set only" the operator MUST be shown the scale set's `runs-on` line, how many jobs of the last seven days asked for standing runners of that type, per repository, as far as Running Man saw them, and that such jobs will wait; and MUST confirm. A move from standing runners only straight to "scale set only" MUST be possible once the scale set exists, with the same facts and confirmation, and for an organization whose workflows name standing labels the page MUST say that "beside" first is the safer order.
- **FR-012**: At the move, idle standing runners of that type and organization MUST be withdrawn, registration first; busy ones MUST finish their jobs and MUST NOT be replaced; each slot MUST be free for others as its runner leaves. No running job MUST be stopped and no job cancelled.
- **FR-013**: A job of the organization that asks for standing runners nobody keeps any more MUST be shown on the home page within two minutes of being seen, with its repository and the action that goes back.
- **FR-014**: The operator MUST be able to go back in one action: to "beside" (standing runners are registered again as the allocation gives them; the scale set keeps listening) or to standing runners only (as 011: no new jobs for the scale set, running jobs finish, the session closes, the scale set stays at GitHub until removed). Before it, the operator MUST be told how many jobs the scale set has been given that have no runner.
- **FR-015**: A move to "scale set only" MUST be refused while the availability heartbeat is on for a repository of that organization, with the reason.
- **FR-075**: The heartbeat MUST NOT be turned on for a repository of an organization that is in "scale set only" for any runner type; it is refused with the same reason.
- **FR-016**: An organization in "scale set only" for a type MUST ask nothing of the allocation of standing runners for that type: no minimum, no share of a host's slots.
- **FR-017**: A host on which no standing runner is due MUST be shown as ready, with its free slots, never as starting or short; and an update of a host's worker MUST count such a host as back when its worker is in contact on the new version and its kinds can be started (#262).
- **FR-018**: The job observation MUST keep running for an organization in "scale set only": it is what shows waiting jobs, jobs that went to paid runners, and jobs that ask for labels nobody serves (#276 stays open).
- **FR-019**: An upgrade MUST leave every organization and type in the position it had, write nothing to GitHub, and re-pair no host. With `SCALE_SETS` unset nothing of this feature MUST act.
- **FR-020**: Every move MUST be recorded with who, when, from and to.
- **FR-021**: A personal account's repositories, and a repository served on its own, MUST stay on standing runners: whether GitHub allows them a scale set is NOT MEASURED (011's check L-11, not run).

**Scale sets as the way an organization is served (the owner's answer 7)**

- **FR-070** (stage 1, built in increment G): With `SCALE_SETS=true`, adding an organization MUST show, in the one confirmation of adding it, the scale sets that will be created in its runner group and that no standing runner will be kept; and on confirmation MUST create them and put the organization in "scale set only" for every runner type that has a scale set in the table, that some host offers, and that is in the release's list of types whose own live checks were seen. No standing runner MUST be registered for such a type, at any moment. A type it can be served in that has no scale set (the macOS guest) MUST keep standing runners as today, and the page MUST say why. A scale set that cannot be created MUST be shown with its reason; that type is then not served until the operator tries again or chooses standing runners by hand, and nothing MUST fall back to standing runners by itself. "Start with standing runners" MUST stay possible for a new organization, marked as deprecated. With `SCALE_SETS` unset an organization is added as today. **Gate:** the release that carries this MUST NOT be made before NA-01 and NB-01 to NB-08 were reported as expected; the sandbox type joins the release's list only after NC-01, NC-02 and NC-08 were.
- **FR-071**: The first organization added under FR-070 gives the installation two organizations on scale sets. The rows 011 owes for two organizations (S-01, S-03, S-05, S-06, S-07, S-12, S-13) MUST be run with it and the first organization, on scratch jobs, before work that matters is moved to it. The guide's steps for adding an organization MUST say so, and this feature's evidence carries them as rows NG-02 to NG-08.
- **FR-072** (stage 2, built in increment G, switched on by a later release): Organizations that exist MUST be moved by the operator, one action each, as FR-011 has it; nothing MUST be moved by itself (FR-019). From the release that carries stage 2 the dashboard MUST say, on each organization and runner type that still keeps standing runners and could be served by a scale set, that standing runners for organizations are deprecated, with the move offered and what stands in its way (the heartbeat on for a repository; jobs of the last seven days that named standing labels). **Gate:** NG-02 to NG-08 reported as expected; and, since an organization on the heartbeat cannot move (FR-015), increment F's rows NF-01 to NF-05.
- **FR-073** (stage 3, not built by this feature): Taking the standing mode away from organizations MUST be an issue (text 5 of the list), never a change made in passing. Its gates MUST be stated there: stage 2 has been in a release; every runner type an organization's hosts offer has a scale set, the macOS guest included (#280, with its checks); 011's S-06 and S-07 were measured; scale sets are no longer off by default and no longer marked experimental, which is the owner's decision at that release (today's stands: off unless `SCALE_SETS=true`); and it is decided what an upgrade does with an organization that was not moved, since FR-019 forbids moving it unasked.
- **FR-074**: What MUST NOT be deprecated: standing runners for a personal account's repositories and for a repository served on its own. They have no other way to be served (FR-021). 011's research found GitHub's documentation speaking of scale sets for an organization's App only (its row U11), and the check that would settle it for a personal account (L-11) was not run: this stays marked NOT MEASURED, and is not to be written as a fact about GitHub.

**A host's slots, shared by its kinds**

- **FR-022**: A host has one limit, the most runners of all kinds at once, and for each kind a maximum, the most of that kind at once. Both are set as today. The kinds' maximums MAY add up to more than the limit.
- **FR-023**: A slot MUST be held for a kind only as far as standing runners of that kind are kept on that host. Every other slot within the host's limit MUST be usable by any kind the host offers that is below its own maximum and can be started there at that moment.
- **FR-024**: The number a scale set reports to GitHub (011 FR-021, as amended) MUST be its runners on hosts that can start another for its request, plus every free slot on every such host that a runner serving its request could use at that moment, each slot once. **The same free slot is reported to every scale set that could use it, whatever its request and organization** (the owner's answer 1: "Yes"). An organization's maximum caps it as in 011.
- **FR-025**: An assigned job MUST never be left waiting while a slot it can use is free: it is started before any standing runner of any kind and before anything is reported anew; among several, the longest waiting first, one for each organization in a round; with the one exception of FR-065.
- **FR-026**: No host MUST ever hold more runners than its limit, and no kind more than its maximum on that host, counted over every organization, every scale set, both ways of registering, and launches under way; checked when a runner is started and again when the host claims.
- **FR-027**: Among the hosts with a slot a job's request can use, the runner MUST be started on the one whose free slot the fewest other runner types could use; then the one with the most free slots.
- **FR-028**: What is started, of which class, on which host, and what each scale set reports MUST be decided by one pure function with automated tests of its properties: FR-001, FR-002, FR-023 to FR-027, FR-060 to FR-065, the count rule of 011 (never more runners for a scale set than jobs assigned to it), and that it is deterministic.
- **FR-029**: Limits MUST be counted in runners (the owner's answer 5: "Yes"). For each host the dashboard MUST show the most memory its limit and maximums allow at once, from the sizes the host reported for each kind, against the host's memory; above three quarters it MUST warn, name the mix, and name the maximum to lower. Where a size is not reported it MUST say that the figure is not known.
- **FR-030**: A host on which a kind is held, set to a maximum of 0, drained, draining for an update, making room for a test, stopped or out of contact MUST contribute neither free slots nor its runners of that kind to any number reported, from that moment.
- **FR-031**: A host whose kinds' maximums add up to exactly its limit MUST be said to share no slot, with the number to raise.

**The sandbox scale set**

- **FR-032**: The operator MUST be able to create the sandbox scale set for an organization. Creating a scale set for the macOS guest MUST stay refused by name, with the reason and #280.
- **FR-033**: Each job for which a sandbox is made (a job of a sandbox set, or a job of a set "any" that is given a sandbox) MUST get one sandbox of its own, made for it, validated by its host as feature 013 requires, used for that one job and removed.
- **FR-034**: Validation MUST come before anything is registered at GitHub, as today. The one-job configuration MUST be obtained only after the sandbox passed and the count of 011 still shows a job for it.
- **FR-035**: A sandbox that fails validation MUST be removed and handed nothing; the kind MUST be held on that host as 013 requires; the job MUST be started on another host that can, if one exists; otherwise it MUST be shown within a minute as assigned with no runner, with the reason and with what GitHub is reported to do. Running Man MUST never cancel the job.
- **FR-036**: The row of a sandbox set and of a set "any" MUST show, for its recent jobs, the time from assigned to runner claimed and from assigned to job started, and MUST warn when the median of the last ten from assigned to claimed is above 150 seconds (half of the 300 seconds GitHub is REPORTED to leave an assigned job).
- **FR-037**: No sandbox MUST be kept ready, and no runner kept registered, for a sandbox set or a set "any" (#270 stays open).
- **FR-038**: A host that makes sandboxes without a saved template MUST still serve, and be marked as such on the scale set's row.
- **FR-039**: Nothing new MUST cross the worker interface for increments B to G. Should a live check require a change, it MUST be stated, versioned and built before the increment it belongs to.

**The scale set "any"**

- **FR-060**: The class of the runner for a job of a set "any" MUST be chosen **when the server issues the launch**, from what is true at that moment, and not when GitHub assigns the job. (The server is told how many jobs a set has been assigned, not which job a runner will be given; so the choice belongs to a launch.) The rule, in this order: a container slot is free on a host in contact — a container runner, on the host FR-027 chooses; otherwise a sandbox slot is free and FR-065 lets the set have it — a sandbox; otherwise nothing is started, the job waits as assigned, and FR-025 makes it first for the next slot of either class. Once a launch is issued its class MUST NOT be changed.
- **FR-061**: A slot of a class is **free** on a host when a kind of that class there could start a runner now as FR-023 and FR-030 have it: the host is in contact and may start runners, the kind is not held and is below its maximum, and the host is below its limit, counted over launches under way. A slot held for a standing runner is not free. An open slot that both classes could use is a free container slot.
- **FR-062**: A start for a set "any" that fails (a sandbox that fails validation, a launch that is not claimed in time, a host that goes out of contact) MUST NOT be retried on the other class by a rule of its own. The job is still owed a runner, and the next launch MUST be chosen afresh by FR-060, with the pool as it then is. What has changed by then does the rest: a sandbox that failed validation has held its kind on that host (FR-035), and a host whose launch was not claimed is passed over for ten minutes where another has room, as today.
- **FR-063**: The number a set "any" reports MUST be its runners of either class, counted as FR-030 has it, plus for each host the free slots that a container or a sandbox runner could fill, **each slot once**: the lesser of what the host's container and sandbox kinds may still start together and the host's open slots.
- **FR-064**: While the sandbox class cannot be started on any host (held, switched off, at a maximum of 0, its hosts drained or out of contact) a set "any" MUST be served by containers only and count container slots only; while the container class cannot be started anywhere, by sandboxes only; on a host that offers one of the two, by that one. With neither, it reports no room and its jobs stay queued at GitHub, unassigned. Its row MUST say which classes serve it now, and why one does not.
- **FR-065**: A sandbox slot MUST go to a set "any" only when, in that pass, no sandbox set that could use the slot is owed a runner: a job that can only run in a sandbox comes before one that can run elsewhere, whichever waited longer. **Nothing else protects a sandbox job from jobs of a set "any"**: once such a job runs in a sandbox slot it runs to its end, and for a slot both classes can use the order is who waited longest (FR-025) with the worst case of "One slot, several scale sets".
- **FR-066**: A runner started for a set "any" MUST be registered to that set and carry its name as its only label, as every scale set's runner does (FR-006). Nothing is added to tell the job which class it runs in. The dashboard MUST show, for each job of a set "any", whether a container or a sandbox served it and on which host, and for the last ten how many were each.
- **FR-068**: The guide MUST say of the set "any": that naming it is the choice of the job's author, and that such a job must pass in both classes; what differs between them (the runner's image; in a sandbox, outgoing connections only to the names on its allow list; the memory and processors each is given by default; the start, REPORTED as 4 seconds from the job to its runner for a container and as about 21 seconds to make a sandbox ready; a container engine in a sandbox only); what to try first (the job once on the sandbox set, which is the stricter of the two, and once on the container set; only then the set "any"); and that a job that needs a container engine names the sandbox set, never "any".

**Routing by the switch**

- **FR-040**: Routing MUST use the one variable the switch writes today, under the one name, and no other variable.
- **FR-041**: The variable MUST hold one of two forms: **the list** it holds today (labels for `runs-on`), or **a map** from request to such a list (the owner's answer 3: "Yes"). Which form a place is written in MUST be the operator's choice, the list by default, and MUST never change unasked.
- **FR-042**: In the list form, "own runners" for a place whose container type is in "scale set only" MUST be written as the list holding the scale set's name; it MUST be written, not expressed by removing the variable. A workflow line that reads the variable as it does today MUST need no edit.
- **FR-043**: In the map form there MUST be one entry for each request the place has a scale set or a fallback for, the request "any" included; each entry is the own scale set's name or the fallback's labels. The dashboard MUST show the exact `runs-on` line for each request. Those lines MUST also work while the list form is still written, so that workflows can be edited one at a time before the place is moved.
- **FR-044**: Before a place is moved to the map form the operator MUST be told that a line not yet edited will not start its job there, and MUST confirm; going back to the list MUST be one action.
- **FR-045**: Automatic routing MUST be off until the operator turns it on, per place. With it on, for each request: the entry goes to the fallback when **no host that could start a runner serving the request has been in contact** for a set time (120 seconds unless set), and back when one has been for a set time (300 seconds unless set). For the request "any" a host that could start a runner of either class counts. The scale set not listening or held counts as not able. A pool whose slots are all busy counts as able: its jobs wait (the owner's answer 2: "Yes"). A host draining for an update of its worker counts as able for up to ten minutes.
- **FR-046**: A choice the operator made by hand for a request MUST hold until the operator releases it.
- **FR-047**: A value Running Man did not write MUST never be overwritten without the operator's confirmation; while one stands, automatic routing for that place does nothing and says so.
- **FR-048**: Every change of the variable MUST be followed by a reading, and recorded with its cause and the facts it rested on. At most six automatic changes per place in an hour; beyond that the place stays where it is, and says so.
- **FR-049**: Each request MUST have a fallback of its own or none. With none, the entry stays on the own scale set and the place says that such jobs wait.
- **FR-050**: The server MUST be able to say, for a place and request, whether its own runners can take a job now, without a workflow run and without a request to GitHub.
- **FR-051**: The heartbeat MUST NOT be offered for a place with automatic routing, and MUST keep working unchanged for places that keep standing runners.
- **FR-052**: The guide MUST say what routing does not cover: the server being down, when nothing changes the variable and jobs routed to own scale sets wait at GitHub (accepted by the owner, answer 8: "Yes"; no workflow-side check is built); jobs already queued; pull requests from forks and a removed variable (the line's own literal decides).
- **FR-053**: In increment F the variable is written where the switch writes it today, for the first repository (the owner's answer 6: "Yes"). Writing it for every served repository MUST go through the place that feature 014 designed (one organization variable, a repository's own overriding; #141), carrying the same value; this feature MUST NOT build a second way of reaching many repositories.
- **FR-069**: In the list form the list speaks for one request. It MUST be the container request unless the operator chose the request "any" for that place, which is the repository's opt-in: before it the operator MUST be told that every job whose line reads the variable may then run in a sandbox, and MUST confirm; going back MUST be one action. In the map form the entry "any" is used only by lines that name it. No setting MUST make the container entry name a sandbox set or a set "any".

**Numbers, evidence, hard rules**

- **FR-054**: Every time and limit this feature relies on MUST be stated with its source: REPORTED with the evidence file, a setting or constant of the product, GitHub's documentation, or NOT MEASURED with the check that would measure it ("Numbers" below).
- **FR-055**: Every statement about GitHub that was not observed MUST be a row marked LIVE VALIDATION PENDING, and no simulated row may stand in for a live one.
- **FR-056**: The server MUST never talk to a container engine or a hypervisor. Long-lived GitHub credentials MUST stay on the server. The one-job configuration MUST never be stored, logged or put on a command line.
- **FR-057**: No document or report of this feature MUST name a private repository, organization, person or host, a deployment platform, or a provider of hosted runners.
- **FR-058**: Deferred work MUST be filed as issues, never as inline markers.

### Key Entities

- **Runner type**: operating system, measured architecture, class. What a runner is and what a host's kind belongs to.
- **Class**: container, sandbox, macOS guest. Follows from the method that makes the runner. A virtual machine with a container engine is of the sandbox class.
- **Kind**: one thing a host offers, as measured: operating system, architecture, method. Several kinds can be of one type.
- **Request**: what a job asks for by the scale set it names: operating system, architecture, and container, sandbox or any.
- **Scale set**: a named job queue at GitHub for one organization and one request.
- **The set "any"**: the scale set of the request "any". Served by a container when a container slot is free at the launch, by a sandbox only when none is.
- **Position**: for an organization and a runner type: standing runners only, beside, scale set only.
- **Host limit**, **kind maximum**: the most runners at once on a host; the most of one kind there.
- **Slot**: room for one runner within a host's limit. Held for a kind only while a standing runner is kept in it.
- **The number**: what a scale set tells GitHub on each poll; the only thing that keeps a job from being assigned to it.
- **Routing entry**: for a place and request, where a job goes now: the own scale set or a fallback.
- **Fallback**: a destination of the cloud switch chosen for a request; runners that are not the operator's.

## Numbers

Each with its source. "REPORTED" is the operator's account of a run, in the evidence file named; none was verified by us.

| What | Value | Source |
| --- | --- | --- |
| GitHub takes back an assigned job that has no runner | after 300 s | REPORTED 2026-12-30, one organization (011 evidence, the full run; check L-08) |
| How often a job is assigned | three times; after the third it stayed assigned for the 15 minutes it was watched | REPORTED, the same run |
| Whether a runner that comes after the third assignment gets the job | — | NOT MEASURED (011 S-06; this feature's NG-05) |
| Whether a taken-back job is held while no room is reported | — | NOT MEASURED (011 S-05; this feature's ND-04) |
| A number of 0 holds a job back; 1 brings it | at once ("0 s") | REPORTED 2026-12-30 (L-06); and 2027-01-01: a job stayed queued 20 minutes behind a busy slot |
| A number below the running jobs ends none of them | a job ran on for 3 min 31 s at a number of 0 and succeeded; the job queued meanwhile was assigned 0.3 s after the number rose to 1 | REPORTED 2027-01-02 for 0.15.2 (011 evidence, `live-run-2027-01-02-s21.md`; this feature's NA-01): one organization, one host, one run, the Drain button. Under an update of a worker, and for a longer job: NOT MEASURED (NA-02) |
| After a job's end the number went to 0 and back to 1 | within one second, while the row said "on offer" | REPORTED 2027-01-02, the same run, once; what it does to a job queued in that second is NOT MEASURED (to be filed, text 6) |
| Several scale sets told of one slot: how wide the window is in which more than one is assigned a job | — | NOT MEASURED (011 S-03; this feature's ND-02, NE-05) |
| Container: job dispatched to runner launched; to job started | 4 s; 9 s | REPORTED 2027-01-01 (011 evidence, S-02) |
| End of one job to start of the next on the same slot | 7 to 9 s | REPORTED 2027-01-01 (S-04, S-05) |
| A job queued while nobody listened, after the session opens | assigned after 3 s | REPORTED 2027-01-01 (S-15) |
| GitHub's message that a job started | about 40 s after the start; 32.6 s in the run of S-21, 0.14 s after the next poll was opened | REPORTED 2027-01-01 and 2027-01-02 (#310); cause not known |
| An empty poll is held | about 50.5 s | REPORTED 2027-01-01 (S-19) |
| An update of a host's worker, from the press to the new version | about 3 min 50 s, the drain beginning 47 s after the press | REPORTED 2027-01-01 (S-10), one update |
| Sandbox: all the steps of making one ready, with a template, on 0.15.2 | 20.9 to 21.5 s over three launches, of which 1.8 to 1.9 s are the allow list (27 names in 4 commands); the longest step is now "ssh agent", 6.6 s | REPORTED 2027-01-02 (013 evidence, the sixth run). Ten launches in a row: 013's row B-58, not run |
| The same on 0.15.1, before the allow list was given in few commands | 36.0 to 37.6 s over four launches, of which 18.6 to 20.8 s were 46 allow rules given one command each | REPORTED 2027-01-02 (013 evidence, the fifth run); superseded by the row above |
| Sandbox: from launch to "verified", without and with a template, on an earlier release | 36.5 s; 33.6 s | REPORTED 2027-01-01 (013 evidence) |
| After an update of a host's worker, the sandbox kind has no runner | for 2 min 46 s, and comes back with no command: the kind is held until the worker's full check has been made again | REPORTED 2027-01-02 (013 evidence, the sixth run), one update |
| Sandbox: from assigned to job started through a scale set | — | NOT MEASURED (NC-02). Expected under 40 s from the figures above; 300 s is the bound |
| A launch must be claimed within | 120 s | a constant of the product |
| A host whose launch was not claimed is passed over, where another has room | for 10 minutes | a constant of the product |
| A runner of a scale set with no job is withdrawn after | 120 s (setting); seen as 2 min 1 s | setting; REPORTED 2027-01-01 (S-15) |
| A job assigned with no runner is said on the dashboard after | 60 s | setting |
| The one automatic re-check of a held sandbox kind | five minutes or more after the hold began | feature 013, as built; not timed live |
| GitHub ends a job that waits | after 24 hours | GitHub's documentation, as 011 cites it |
| Scale sets held at once by an installation | at most 32 | 011, a limit of the product. How many sessions one process may hold at GitHub is NOT MEASURED (011 L-15) |
| What one scale set costs while idle | one open poll, about 1.2 requests a minute on GitHub's Actions service | 011's research, from the reference client; the poll's hold REPORTED (S-19) |
| To the fallback after no host could serve; back after one could | 120 s; 300 s; both settable | the owner's recorded decision for automatic routing (#151) |
| A worker's update counts as able | up to 10 minutes | design, from the updates REPORTED above (3 min 50 s; 2 min 46 s for the sandbox kind) |
| Automatic changes per place | at most 6 in an hour | design |

## The worst cases, stated

**One slot, several scale sets** (FR-024). Scale sets of different requests, or of different organizations, are all told of the one free slot; within one organization up to three are. A job arrives for two of them before the lower number has reached GitHub. Both are assigned; one gets the slot. The other waits, assigned, and is first for the next slot it can use. If none frees within the 300 seconds GitHub is REPORTED to leave it, GitHub takes it back; it is then queued again and, as ASSUMED and NOT MEASURED, not given again while no room is reported. A job can be assigned three times (REPORTED). A job that lost such a race three times, each time followed by more than five minutes without a slot, stays assigned and shows "queued" to its user; whether a runner that then starts is given it is NOT MEASURED. The dashboard says so at each step (011 FR-038). The owner accepted this across organizations on 2026-12-31 and across kinds of scale set on 2027-01-02 (answer 1: "Yes").

**A sandbox that fails validation** (FR-035). The job is already assigned. With another able host it costs the time of one more launch. On the only host: the kind is held, the job waits assigned, GitHub takes it back after about five minutes, and the host's one automatic re-check comes five minutes or more after the hold began. So one failed validation costs that job one of its three assignments and at least five minutes. Three in a row on the only host leave the job in the state nobody has measured. For a job of a set "any" the cost is smaller: its next launch is a container as soon as a container slot is free (FR-062).

**A sandbox that is slow to make.** The REPORTED 21 seconds is about a fourteenth of 300. A launch not claimed in 120 seconds ends by the product's own rule, well before GitHub's. FR-036 shows the times and warns at 150 seconds.

**A sandbox job behind jobs of a set "any".** FR-065 gives a free sandbox slot to the sandbox job first. It does not help once an "any" job is running in the only sandbox slot: the sandbox job then waits for that job to end, however long it runs, and if that is more than five minutes and the sandbox job was already assigned, it is taken back and assigned again as above. Nor does it help for a slot both classes can use: an "any" job that takes it as a container is an ordinary job to the sandbox job, and the order is who waited longest. An operator who wants a sandbox slot that "any" jobs cannot fill with containers sets the maximums so that the slot is not shared (FR-031); no setting keeps "any" jobs out of a sandbox slot, except not creating the set.

**A job that names "any" and cannot run in both.** It passes or fails by where it lands, and to its author that looks like a job that fails now and then. Running Man cannot know what a job needs. The row says which class served each job (FR-066), and the guide says what to try before naming the set (FR-068).

**Three sets for each architecture.** Three sessions for each organization and architecture where it was one. The product's ceiling of 32 is reached by ten organizations on one architecture or five on two; how many sessions GitHub allows one process is NOT MEASURED (011 L-15). One slot that changes ends and sends again up to three held polls for each organization.

## Success Criteria *(mandatory)*

- **SC-001**: In increment A, a host is drained under a running scale-set job and the job succeeds; a job queued meanwhile is not assigned until the host is back (one run, written up). REPORTED on 2027-01-02 for the Drain button; to be seen once more under an update of the worker.
- **SC-002**: With an organization in "scale set only" for a type and no job assigned, GitHub lists no runner of Running Man of that type for it: 0 at every sample of the acceptance run.
- **SC-003**: An organization is moved to "scale set only" and back with a job running each time, and both jobs succeed.
- **SC-004**: A job that names the container scale set is being started on a host within 30 seconds of being assigned when a slot is free (median over the acceptance run).
- **SC-005**: A job that names the sandbox scale set has started within 90 seconds of being assigned when a slot is free (median over ten jobs), and no job of the run was taken back for a sandbox that was slow to make.
- **SC-006**: In the acceptance run no runner was registered at GitHub for a sandbox that had not passed its validation (0); no job that named a container set ran in a sandbox (0); and no job that named a sandbox set ran in a container (0).
- **SC-007**: On a host with a limit of 2, container at most 2 and sandbox at most 1: with only ordinary jobs queued both slots run ordinary jobs within two minutes; with one sandbox job queued as well, one of each runs.
- **SC-008**: In the automated suite, over at least 10,000 random sequences, no host exceeds its limit, no kind its maximum, no scale set has more runners than assigned jobs, no sandbox is made for a job of a container set, no container is started for a job of a sandbox set, and no sandbox is made for a set "any" while a container slot is free or a sandbox set that could use the slot is owed a runner.
- **SC-009**: A second host of an existing type runs a job of an existing scale set with no action at GitHub and no workflow change (one pairing command and Start on its card).
- **SC-010**: With automatic routing on and every host of a request stopped, a job queued after the set time runs on the fallback; with a host back for the set time, the next job runs on own runners; no workflow was dispatched to learn either.
- **SC-011**: With every slot busy and hosts in contact for an hour of the acceptance run, the variable was not changed by automatic routing (0 changes).
- **SC-012**: A repository whose workflows read the variable as they do today needs 0 edits to have its ordinary jobs served by a scale set with no standing runner.
- **SC-013**: After the upgrade and before any position is changed, GitHub received no write and every host stayed paired.
- **SC-014**: No credential, token or one-job configuration appears in stored data, logs or the evidence (0 findings of the scan).
- **SC-015**: Of ten jobs that name the set "any" while a container slot is free, ten run in a container; of five that are assigned while no container slot is free and a sandbox slot is, five run in a sandbox and each has started within 90 seconds of being assigned.
- **SC-016**: With a sandbox job and an "any" job both owed a runner and one sandbox slot free, the sandbox job gets it (every time over the acceptance run).
- **SC-017**: An organization added with `SCALE_SETS=true` has, from the moment it is added, 0 standing runners registered for every runner type that has a scale set, and a job that names one of its sets runs.
- **SC-018**: After the release that carries increment G is installed, every organization that existed is in the position it had (0 moved).

## Assumptions

- Release 0.15.2 is on `main` when the first increment is built; stored-data change 12 is the latest.
- The lab has one organization with Running Man's App and a runner group, a scratch repository, host A (limit 2; container and sandbox kinds) and host B (limit 1; container kind). For increment G a second organization of the operator's own is added.
- GitHub's scale-set interface behaves as REPORTED in 011's evidence; where nothing was reported the design names the check.
- The sandbox kind keeps passing its own checks on host A as REPORTED on 2027-01-02 for 0.15.2.
- A container runner has no container engine of its own; a job that needs one needs the sandbox class (the owner's reason for the sandbox).
- GitHub's hosted service, not GitHub Enterprise Server.

## Not in this feature

- **A job that named the container set, into a sandbox.** Excluded by FR-001, on the owner's word. Not deferred: not wanted.
- **A job asking for a virtual machine in particular.** The owner's answer 4: "Three sets, VM and sandbox as one class". Not deferred: not wanted.
- **A workflow-side check that the server is down.** The owner's answer 8 accepts that jobs wait; nothing is built and nothing is filed.
- **Starting or stopping hosts by demand.** The fleet is the hosts the operator paired and started. Not deferred: not planned.
- **A scale set for the macOS guest kind** (#280). What it would need: the time from assigned to a guest ready measured against the 300 seconds (a guest is cloned and booted; its bound for becoming ready is 90 seconds, #204); the Mac's ceiling of two guests and the room made for a test guest expressed in the number reported, as FR-030 does for a hold; the checks of this feature's increment C repeated for it. Until then macOS guests keep their standing runners, and their share of a Mac's slots is held for them as today. It is also one of the gates of FR-073.
- **Scale sets for personal accounts and for repositories served on their own** (011's check L-11, not run). They keep standing runners, and those are not deprecated (FR-074). So "no standing runners" holds for organizations served from a runner group.
- **Taking the standing mode away from organizations** (stage 3; to be filed, text 5).
- **A hypervisor method for the sandbox class.** When feature 013's increment for it is built, its hosts join the sandbox pool by FR-007, under the same two names (the sandbox set and the set "any"); nothing of it is built here.
- **A limit counted in memory** (to be filed, text 1); **sending a job to the fallback because the pool has been full for a time** (to be filed, text 2); **a sooner re-check of a held sandbox kind when a job is already assigned** (to be filed, text 3); **a routing entry for "any architecture"** (to be filed, text 4); **the second of 0 that a scale set reported after a job's end** (to be filed, text 6).
- Several labels on a scale set (#269); a warm sandbox (#270); the account maximum applied to standing runners (#267); a two-step drain (#281).

## What the lab cannot show

With one organization these rows of 011 stay LIVE VALIDATION PENDING (#309, #259): S-01, S-03, S-05, S-06, S-07, S-12 and S-13 as they are written, for two organizations. Increment D's checks ND-02 to ND-06 show the same behaviour of GitHub with two scale sets of one organization (two requests on one slot): a double assignment, the waiting job started first, the take-back, a waiting job across a restart, a standing runner due at the same moment. They do not replace the rows for two organizations, and say so.

**When they are run.** With the first organization that is added under FR-070: it is the installation's second organization on scale sets, it starts with nothing that matters on it, and rows NG-02 to NG-08 are 011's seven rows made with it. Until they were seen, no work that matters is moved to a second organization's scale sets (FR-071).
