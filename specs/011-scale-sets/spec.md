# Feature Specification: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Feature Branch**: `claude/modest-rubin-z0lev0` (feature directory `011-scale-sets`)

**Created**: 2026-12-29

**Status**: Increment A is built. One live run was made on 2026-12-29 and stopped before its verdict (as the operator reported; see "Revision after the first live run"). Every live check is **LIVE VALIDATION PENDING**. The requirements about taking jobs are revised in that section.

**Input**: The spec prompt "Pool 02 — Take jobs through runner scale sets, with no idle runners" (status Draft, 2026-12-27), and the owner's words:

- "worker capacity can be grouped and allocated to N number of orgs" (2026-12-27)
- "Runners should not be limited to just a single org" (2026-12-27)
- On seeing a hosted provider's runner group named for scale sets: "I guess I thought we've been using scalesets from the beginning" (2026-12-27)
- "Are we using the new approach captured in GitHub's new go-based library or are we still polling/launching one runner per repo/org?" (2026-12-29)
- "prefer making the calls directly from the server, no go helper" (2026-12-29)
- Priorities on record: stop paid-runner overages first, then availability; a fleet of several small hosts across operating systems and architectures; nothing extra to set up per host.

## Overview

**The honest answer to the owner's question.** Through 0.8.1 Running Man registers individual one-job runners *before* a job exists, each tied to one repository or one organization, and finds waiting jobs by polling. That is not what GitHub's scale set client does. This feature adopts that approach.

**What changes, in the operator's terms.**

- **A scale set** is a named queue of jobs that GitHub keeps for an account. The operator creates one from the dashboard for an account and for one kind of runner the pool offers (for example Linux ARM64 in a container), under a name they choose. **That name is the whole `runs-on` line** of a workflow.
- **The server listens.** For each scale set it holds one connection to GitHub, with that account's own App, and is told which jobs wait.
- **A runner exists only for a job.** When a job waits and a host offering that kind has a free slot, the server takes the job, and the host starts one disposable runner exactly as it does today, and removes it afterwards. **Nothing is registered with GitHub and nothing idles while no job waits.**
- **One pool.** A slot on a host belongs to no account until a job is taken. Any free slot on any host can take the next job from any account.
- **Fair turns.** When more jobs wait than slots are free, accounts are served in turn, the account with the oldest waiting job first; an optional maximum per account.

**What stays as it is.** Only private repositories are served. In an organization the scale set sits in the runner group Running Man created and limited to the ticked repositories, and that is checked before every runner starts. Hosts, pairing, the worker and its protocol are unchanged: a 0.8.x worker works. The server never talks to a container engine. Long-lived GitHub credentials stay on the server; the one-job configuration is never stored, logged or put on a command line. Savings are shown per repository, per account and in total, and each runner's record says which job it ran. The earlier way of registering runners stays available **per account**; an account uses one way or the other, never both, and can be moved in either direction.

**What this does not give.** A job sent to a scale set while no host can take it **waits** (GitHub's limit is 24 hours); it does not move to a GitHub-hosted runner by itself. Sending jobs elsewhere when own hosts are away remains the business of the cloud switch and of "Routing 01".

**Delivered in increments** (tasks.md):

| | Increment | What it gives |
| --- | --- | --- |
| **A** | A spike with tests: the scale set calls made from the server's own stack, proven on one organization by a script the owner runs | Certainty that the approach works for the owner's accounts before anything is built on it. No change to a running installation. |
| **B** | Scale sets for accounts, beside the earlier registration | Stories 1–6. |
| **C** | Moving an account from one way to the other and back; acceptance on two accounts | Stories 7 and 8. |
| **D** | The cloud switch, budgets and routing for scale-set accounts | Story 9; planned with Routing 01. |

## Clarifications

### Session 2026-12-29

The first six entries are **owner statements or decisions**, in the owner's words. Every other entry is **decided by the design, for the owner to confirm**; each can be reversed.

- Q: How should capacity relate to accounts? → A: "worker capacity can be grouped and allocated to N number of orgs"; "Runners should not be limited to just a single org" (**owner statements**, 2026-12-27).
- Q: Is Running Man using scale sets today? → A: No. "I guess I thought we've been using scalesets from the beginning"; "Are we using the new approach captured in GitHub's new go-based library or are we still polling/launching one runner per repo/org?" Through 0.8.1 it polls and launches one runner per repository or organization (**owner statements**, 2026-12-27 and 2026-12-29; they define this feature's goal).
- Q: What comes first? → A: Stop paid-runner overages first, then availability; several small hosts; nothing extra per host (**owner priorities on record**).
- Q: GitHub publishes only a Go client for this interface. A helper program in Go beside the server, or the calls made by the server itself? → A: "prefer making the calls directly from the server, no go helper" (**owner decision**, 2026-12-29, relayed by the coordinating session). A Go helper is recorded as a rejected alternative in research.md R10.
- Q: May a public repository be served? → A: No, as decided on 2026-12-27 ("Decide later", built as never served). Out of scope here (**owner decision**, carried over).
- Q: Where does an organization's scale set sit? → A: In the runner group of 0.7.0 ("Yes to the runner group", 2026-12-27), limited to the ticked repositories (**owner decision**, carried over; the brief restates it).
- Q: One scale set per what? → A: Per account and per kind of runner, named by the operator. For a personal account, which has no account-level runners, that is one scale set per served repository under the same name (decided by the design, for the owner to confirm; **decision 3**).
- Q: Which labels does a scale set carry? → A: Its name only. A workflow writes `runs-on: <name>`. Whether `self-hosted` or several labels match a scale set on github.com is unverified; they are deferred until checked (decided by the design, for the owner to confirm; **decision 4**).
- Q: When is a job taken from GitHub? → A: Only when a slot is free for it, so that a job Running Man has taken always has a slot reserved. If the live check shows GitHub does not allow taking a job later, everything announced is taken at once, as GitHub's own controller does, and fair turns then order runner starts (decided by the design; settled by live check L-07; **decision 5**). **Revised 2026-12-29: this holds only where GitHub announces jobs; see "Revision after the first live run".**
- Q: Which host takes a job when several are free? → A: The host offering that kind with the most free slots. Nothing else is considered in this feature (the brief's scope; decided by the design).
- Q: Are warm runners kept? → A: None. A warm runner belongs to one account again (decided by the design, for the owner to confirm; **decision 6**).
- Q: What happens to the earlier registration? → A: It stays, per account, unchanged. A new account starts in the earlier way; the operator moves it. Scale sets become the default for new accounts only after acceptance (decided by the design, for the owner to confirm; **decision 2**).
- Q: What does an upgrade do? → A: Nothing visible. Every account stays as it was; nothing is written to GitHub; no host is re-paired (decided by the design).
- Q: Can the server go back to 0.8.x afterwards? → A: Only by restoring the copy of the data taken before the upgrade; an older server refuses a newer database, as since 0.7.0. The spike of increment A changes no stored data, so trying it costs nothing (decided by the design).
- Q: What happens to the heartbeat and the cloud switch? → A: The cloud switch works as it does. The heartbeat is not offered for a scale-set account: the server knows the answer itself. Routing 01 is still needed and gets smaller (decided by the design, for the owner to confirm; **decision 7**).
- Q: Are there ceilings? → A: 32 scale sets held at once in this release, refused beyond with the reason; an account's optional maximum from 1 to 64 runners (decided by the design).
- Q: Is the worker told the account or the job? → A: No. Nothing new crosses the worker interface (decided by the design).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Know that scale sets work for my accounts before anything is built on them (Priority: P1, increment A)

The owner runs one script against one of their own organizations, with the App Running Man already has. It creates a scale set under a throwaway name in the existing runner group, listens, and waits for the owner to queue a small job in a ticked repository; it shows the job announced, takes it, obtains a one-job configuration, prints the single command that starts a runner with it on a machine of the owner's choice, sees the job start and finish, and removes everything it made. It writes a redacted report answering each open question of the research.

**Why this priority**: GitHub publishes no reference for this interface; the design is read from a Go client. Everything after this story rests on those readings being right from the server's own stack.

**Independent Test**: The module is exercised against a stand-in for GitHub that models sessions, messages and one-job configurations (automated). The script is run by the owner on one organization (live); its report fills the evidence rows L-01 to L-20.

**Acceptance Scenarios**:

1. **Given** the stand-in for GitHub, **When** the automated suite runs, **Then** every call of the contract is made with the method, address, headers and body the contract states, and every documented answer is understood.
2. **Given** an organization with Running Man's App and runner group, **When** the owner runs the script, **Then** a scale set exists under the throwaway name in that group and the report says which permissions were enough.
3. **Given** the script is listening, **When** the owner queues a job naming the scale set in a ticked repository, **Then** the job is announced within a minute, with its repository and queue time, and the report records every field received with values replaced by their shape.
4. **Given** an announced job, **When** the script takes it and a runner is started with the one-job configuration in the unchanged runner image, **Then** the job runs, its start and end are reported, and the runner is gone from GitHub afterwards.
5. **Given** a job queued in a repository of the same organization that is **not** ticked, **When** it names the scale set, **Then** it is never announced to the script. (The boundary; if it is announced, the report says so in its first line and organization scale sets are not built.)
6. **Given** the script ends or is interrupted, **When** it stops, **Then** the session is closed and the scale set deleted, and a second run finds nothing left over.
7. **Given** any run, **When** the report and the terminal output are scanned, **Then** no token, key or one-job configuration appears in them.
8. **Given** a running 0.8.1 installation, **When** the spike is merged, **Then** nothing about that installation changes: no stored-data change, no new route, no new behaviour.

---

### User Story 2 - Create a scale set for an account and use its name in a workflow (Priority: P1, increment B)

The operator picks an account that is in scale-set mode, a kind of runner the pool offers, and a name. Running Man creates the scale set and shows the one line to put in `runs-on`. A job naming it runs on a host of the pool.

**Why this priority**: It is the feature's entry point.

**Independent Test**: With the stand-in, create a scale set for an organization and one for a personal account's repository; check what was created (group, name, the name as only label), that a name already in use is refused and never adopted, and that a job naming it runs on a stand-in host and is recorded.

**Acceptance Scenarios**:

1. **Given** an organization target with its runner group, **When** the operator creates a scale set named N for Linux ARM64, **Then** one scale set named N exists in that group with N as its only label, and the dashboard shows `runs-on: N`.
2. **Given** a personal account with two served repositories, **When** the operator creates a scale set named N, **Then** each repository has a repository-level scale set named N, shown as one entry with two places.
3. **Given** a scale set of that name already exists in the group and Running Man did not create it, **When** the operator asks for it, **Then** it is refused as taken; the existing one is neither changed nor used.
4. **Given** a name that is a GitHub-hosted label, `self-hosted`, or a label a host already carries, **When** it is asked for, **Then** it is refused with the reason.
5. **Given** a kind no paired host has ever offered, **When** it is chosen, **Then** the operator is told jobs would wait until such a host is paired, and must confirm.
6. **Given** a scale set with no job waiting, **When** GitHub's list of runners for the account is read, **Then** none belongs to the scale set.
7. **Given** a job naming the scale set in a served repository and a host with a free slot of that kind, **When** it is queued, **Then** one runner starts on that host, runs that job and is removed.

---

### User Story 3 - Any free slot serves the next job from any account, in fair turns (Priority: P1, increment B)

Two accounts have scale sets of the same kind. A burst of jobs in one uses every free slot on every host. A job in the other still starts in its turn.

**Why this priority**: It is the owner's model of the pool, and the reason for the feature.

**Independent Test**: A pure function decides the turns and is tested with tables and random cases. With stand-ins and a controllable clock: two accounts, two hosts, bursts and trickles; check slots used, order, maxima and that no host exceeds its capacity.

**Acceptance Scenarios**:

1. **Given** two accounts and four free slots over two hosts, **When** six jobs wait in the first account and none in the second, **Then** four runners start, on both hosts, all for the first account.
2. **Given** that state, **When** one job arrives in the second account and a slot frees, **Then** that slot goes to the second account's job, although two jobs of the first account have waited longer: the first account has just been served.
3. **Given** both accounts have jobs waiting and slots free one at a time, **When** turns are taken, **Then** accounts alternate, each time starting with the account whose oldest waiting job is older.
4. **Given** an account with a maximum of 2, **When** it has five jobs waiting and four slots are free, **Then** two runners start for it and the dashboard says three jobs wait because of the account's maximum.
5. **Given** any sequence of jobs, capacities, maxima, drains and holds, **When** the pool is sampled, **Then** no host holds more runners than its capacity and its own maximum, counted over all accounts and both ways of registering.
6. **Given** jobs waiting, **When** the operator looks, **Then** each scale set shows how many wait, since when the oldest waits, and why: no free slot, the account's maximum, no host of this kind in contact, the account paused, or held.
7. **Given** a host is drained, **When** jobs wait, **Then** it is given no new job; its running jobs finish; "drained" is confirmed as today.

---

### User Story 4 - Never more runners than jobs, and never a runner where something is not as Running Man left it (Priority: P1, increment B)

A runner is started only for a job that waits, and only after the scale set, its runner group, its App and the job's repository have been checked.

**Why this priority**: The runner group is the security boundary; a runner with no job is an idle registration again.

**Independent Test**: With the stand-in, change each guarded thing outside Running Man, and cancel jobs at each stage; check that nothing is registered, what is shown, and that other accounts continue.

**Acceptance Scenarios**:

1. **Given** a scale set, **When** somebody opens its runner group to all repositories, allows public repositories, restricts it to workflows or changes its members, **Then** within two minutes no job of that scale set is taken and no runner is started for it, the dashboard shows what was found against what is expected, and the existing "Put back" is offered. Other scale sets are unaffected.
2. **Given** a scale set that was deleted, renamed or moved to another group outside Running Man, **When** it is next read, **Then** it is held with the difference shown, and "Create again" or "Remove" is offered. Nothing is recreated unasked.
3. **Given** a host has been told to start a runner, **When** the guard fails before the host claims, **Then** the claim is refused and nothing is registered.
4. **Given** a job is cancelled after it was taken and before its runner registered, **When** the host claims, **Then** the claim is refused and nothing is registered.
5. **Given** a runner registered and its job was cancelled, **When** two minutes pass with no job for it, **Then** its registration is removed and it is stopped on its host; a runner that has begun a job is never removed.
6. **Given** a job announced for a repository that is not among the served ones of that place, **When** it is read, **Then** it is not taken, the scale set is held, and the dashboard says a job from outside the boundary reached it.
7. **Given** a served repository turns public, **When** it is next read, **Then** it leaves the served list and the group as today, and no job of it is taken.
8. **Given** any run of the automated suite, **When** counted, **Then** the runners ever registered for a scale set never exceed the jobs GitHub assigned to it.

---

### User Story 5 - One account's trouble does not stop the others, and a restart loses nothing (Priority: P1, increment B)

An App is suspended, GitHub limits one installation, a connection drops, the server is stopped and started. Only the affected scale set waits; afterwards every job that waited is served once.

**Why this priority**: One listening connection per scale set is new machinery; it must fail small and recover exactly.

**Independent Test**: With the stand-in and a controllable clock: refuse one installation's tokens; drop a connection mid-message; kill the server between each pair of steps of taking a job; restart; check that each job got exactly one runner and other accounts never paused.

**Acceptance Scenarios**:

1. **Given** two accounts, **When** GitHub stops issuing tokens for one, **Then** its scale sets show "cannot reach GitHub" with since-when, and the other's jobs keep being served on every host.
2. **Given** the server is stopped cleanly, **When** it starts, **Then** each scale set is listening again within a minute and jobs queued meanwhile are served.
3. **Given** the server is killed at any step between learning of a job and its runner starting, **When** it starts again, **Then** that job is served by exactly one runner.
4. **Given** the server was killed and GitHub still holds its old connection, **When** it starts, **Then** it closes the old one first; if GitHub still refuses, the scale set shows "taking over" and retries every 30 seconds without the operator.
5. **Given** a message from GitHub is delivered twice, **When** it is handled, **Then** the stored record and the runners are the same as after one delivery.
6. **Given** a job is taken and the host chosen for it goes away before starting it, **When** another slot of that kind frees, **Then** the job is served there.
7. **Given** a job waits while no host of its kind is in contact, **When** the operator looks, **Then** it is listed with its age and the sentence "no host of this kind is in contact; GitHub ends a job that waits 24 hours".
8. **Given** the server starts, **When** GitHub reports more jobs assigned to a scale set than Running Man has on record, **Then** the difference is shown and served as slots allow; it is never ignored.

---

### User Story 6 - See what each repository saved, and which job each runner ran (Priority: P1, increment B)

The spend view and each runner's record work for scale-set jobs as for the others, without asking GitHub for job listings.

**Why this priority**: Spend and savings are the owner's first priority.

**Independent Test**: With the stand-in, run jobs of three repositories over two accounts through scale sets; check minutes and saving per repository, per account and in total, and each runner's record.

**Acceptance Scenarios**:

1. **Given** jobs ran through scale sets this month, **When** the spend view is opened, **Then** each repository has its jobs, minutes and saving, each account a subtotal, and the total is their sum, together with jobs that ran the earlier way.
2. **Given** a runner ran a job, **When** its record is opened, **Then** it names the repository, the run and the job, when it was queued, taken, started and finished, and its result.
3. **Given** a job is attributed to a repository, **When** the attribution is examined, **Then** it comes from what GitHub reported about the job and the place of the scale set, never from a label or a runner's name.
4. **Given** the server was down while a job finished, **When** it reconnects, **Then** the job's end is recorded from GitHub's message if it is still delivered; otherwise the record says "end not reported" and that month's line is marked incomplete.
5. **Given** a scale set was removed, **When** a past month is viewed, **Then** its jobs are still counted.

---

### User Story 7 - Move an account to a scale set and back, losing nothing that runs (Priority: P2, increment C)

One account at a time, the operator switches an account from the earlier registration to scale sets, or back. Running jobs finish where they are.

**Why this priority**: It makes adoption reversible, which is what makes adopting a preview interface acceptable.

**Independent Test**: With stand-ins: an account with busy and idle registered runners is moved; check that idle ones are withdrawn, busy ones finish, a scale set can then be created, and the reverse.

**Acceptance Scenarios**:

1. **Given** an account served the earlier way with one busy and two idle runners, **When** the operator moves it to scale sets, **Then** the idle runners are withdrawn, the busy one finishes its job, no new standing runner is registered for it, and its slots join the pool.
2. **Given** that move, **When** the operator confirms, **Then** they were shown first that workflows must change their `runs-on` line and that jobs still asking for the old labels will wait.
3. **Given** an account on scale sets with a job running, **When** it is moved back, **Then** its scale sets take no more jobs, the running job finishes, the listening connections close, standing runners are registered again, and the operator is told that jobs still naming the scale set will wait until the workflow changes or the scale set is removed.
4. **Given** one account is mid-move, **When** another move is asked for, **Then** it is refused until the first has finished.
5. **Given** one host offering serves an account each way, **When** the pool settles, **Then** the earlier-way account keeps its standing minimum, the rest follows scale-set jobs, and the host never exceeds its capacity.
6. **Given** an upgrade from 0.8.x, **When** the server starts, **Then** every account is served the earlier way exactly as before and nothing was written to GitHub.

---

### User Story 8 - Accept on two real accounts, with redacted evidence (Priority: P2, last in increment C)

A fixed list of checks is run on one instance with two real accounts and at least two hosts, and written up, simulated results apart from live ones.

**Acceptance Scenarios**:

1. **Given** two accounts served and no runner registered beforehand, **When** a job is queued in each under its scale set's name, **Then** each runs on the owner's hosts.
2. **Given** a burst in one account, **When** a job is queued in the other, **Then** every free slot on every host is used and the other account's job starts in its turn.
3. **Given** no job waits, **When** GitHub's runner lists are read, **Then** nothing of Running Man is registered.
4. **Given** a repository outside the ticked ones, **When** a job in it names the scale set, **Then** it gets no runner.
5. **Given** jobs queued, **When** the server is stopped and started, **Then** no job is lost and none gets two runners.
6. **Given** the report, **When** it is scanned, **Then** it names no account, repository, person or host and holds no credential.

---

### User Story 9 - Send jobs elsewhere when my hosts cannot take them (Priority: P3, increment D, with Routing 01)

For a scale-set account the cloud switch and the routing variable use the scale set's name as "own runners", and the signal "own hosts can take a job" comes from the server's own knowledge.

**Acceptance Scenarios**:

1. **Given** a scale-set account, **When** the cloud switch points at own runners, **Then** the variable holds the scale set's name.
2. **Given** a scale-set account, **When** the heartbeat is looked for, **Then** it is not offered, with the reason.
3. **Given** Routing 01 is built, **When** it asks whether an account's own runners can take a job, **Then** the answer is "its scale set is listening and a host of its kind has been able to take a job" with no workflow run and no extra request to GitHub.

### Edge Cases

- A job names a scale set that was removed: it waits at GitHub with nobody to take it. Removal says so and counts the jobs waiting at that moment.
- Two accounts choose the same name: allowed; names are unique per runner group, and each account has its own.
- A workflow asks for `[self-hosted, <name>]`: not known to match; the dashboard shows the one-word line only and the guide says why.
- An account is in registration mode and a workflow names a scale set: nothing takes it; the account page shows both lines and which is live.
- GitHub re-queues a job it had assigned (up to three times): it is treated as new each time; the record keeps one line per job with the count.
- More than 50 jobs arrive at once: GitHub sends them in several messages; counts come from GitHub's totals, not from counting messages.
- The clock of the server is wrong: token expiry is read from the token; a refused call causes one fresh exchange.
- A host offers a kind for which no scale set exists: nothing happens; capacity is unused or serves the earlier way.
- The operator lowers an account's maximum below its running jobs: nothing is stopped; no new job is taken until it is under.
- The preview interface changes: calls fail in a recognisable way; the affected scale sets show "GitHub answered something this release does not understand", registration accounts are untouched, and the account can be moved back.

## Requirements *(mandatory)*

### Functional Requirements

**Proving the interface (increment A)**

- **FR-001**: The scale set calls MUST be made by the server's own code, behind the same boundary as every other GitHub call, with a stand-in that models sessions, messages, taking jobs and one-job configurations.
- **FR-002**: Every call the design relies on MUST be traced in research.md to the published client's source by file and line, and anything not pinned down MUST be listed as unverified with the live check that settles it.
- **FR-003**: A script MUST let the owner prove the calls on one organization, end to end to a finished job, and MUST remove everything it created, also when interrupted.
- **FR-004**: The script's report MUST answer each unverified item, be redacted (shapes, not values), and pass the evidence scan.
- **FR-005**: The spike MUST change no stored data, no route and no behaviour of a running installation.
- **FR-006**: Identifiers that may exceed what the language's numbers hold exactly MUST be carried without loss.

**Scale sets**

- **FR-007**: The operator MUST be able to create a scale set for an account in scale-set mode and one kind of runner, with a name of their choice, from the dashboard.
- **FR-008**: In an organization the scale set MUST be created in the runner group Running Man created for that organization and in no other.
- **FR-009**: For a personal account one scale set per served repository MUST be created under the one name, and kept in step when repositories are served or no longer served.
- **FR-010**: A scale set MUST carry its name as its only label in this release.
- **FR-011**: A name MUST be refused when it is taken in that group, is a reserved or GitHub-hosted label, or is a label a paired host carries. A scale set Running Man did not create MUST never be adopted, changed or deleted.
- **FR-012**: The dashboard MUST show the exact `runs-on` line for each scale set.
- **FR-013**: Removing a scale set MUST stop taking jobs, let running jobs finish, close the connection, delete it at GitHub, and say how many jobs were left waiting.
- **FR-014**: At most 32 scale sets MUST be held at once; more is refused with the reason.

**Listening and taking jobs**

- **FR-015**: The server MUST hold one listening connection per scale set, using the App of that scale set's account and no other.
- **FR-016**: No runner MUST be registered and no container started for a scale set while no job waits for it.
- **FR-017**: A job MUST be taken only for a repository that is served in that scale set's place. *(Revised 2026-12-29; see "Revision after the first live run".)*
- **FR-018**: A job taken MUST get exactly one runner; a runner row MUST be bound to one job request, and no second runner may exist for the same request. *(Revised 2026-12-29; see "Revision after the first live run".)*
- **FR-019**: The runners registered for a scale set MUST never exceed the jobs GitHub reports as assigned to it; this MUST be checked again when the host claims.
- **FR-020**: The one-job configuration MUST be obtained only when the host claims, after the host's own checks and the guards passed, returned once, and never stored, logged or placed on a command line.
- **FR-021**: The server MUST tell GitHub, on each poll, how many runners the scale set could have now; zero when it must not be given jobs.
- **FR-022**: A message MUST be acknowledged only after its effect is stored; handling a message twice MUST change nothing.

**Sharing the pool**

- **FR-023**: Any free slot of a host offering MUST be usable for a job of any scale set of that kind, whatever its account.
- **FR-024**: When jobs of several accounts wait, slots MUST be given in rounds, at most one per account per round, accounts ordered by their oldest waiting job.
- **FR-025**: An optional maximum of runners per account MUST be respected over all hosts and kinds; it MUST never stop a running job.
- **FR-026**: The decision MUST be a pure function with automated tests of its properties (FR-023 to FR-025, capacity never exceeded, deterministic).
- **FR-027**: The host for a job MUST be the one offering that kind with the most free slots; no other criterion in this feature.
- **FR-028**: A host's capacity, its own maximum, Drain, Resume, holds and recovery MUST apply unchanged, counted over all accounts and both ways.
- **FR-029**: For each scale set the dashboard MUST show the jobs waiting, the age of the oldest and the reason they wait.

**Guards**

- **FR-030**: Before any runner is registered the server MUST have read, at that moment, that the scale set exists with the recorded name, group and label; in an organization, that the runner group is limited to exactly the served repositories, excludes public repositories and has no workflow restriction.
- **FR-031**: When a guard fails, nothing MUST be taken or registered for that scale set, the difference MUST be shown with one action, and nothing MUST be put back unasked.
- **FR-032**: Only private repositories MUST be served; a served repository that becomes public MUST stop being served as today.
- **FR-033**: A runner registered with no job to take MUST be withdrawn after two minutes; a runner that has begun a job MUST never be withdrawn.
- **FR-034**: A job announced from a repository outside the served ones MUST not be taken and MUST hold the scale set. *(Revised 2026-12-29; see "Revision after the first live run".)*

**Failure and recovery**

- **FR-035**: A failure of one account's App, installation, connection or request allowance MUST affect only that account's scale sets.
- **FR-036**: After a clean stop or a crash at any point, every job that waited MUST be served by exactly one runner once a slot is free.
- **FR-037**: On start the server MUST close a connection it remembers before opening a new one, and MUST retry by itself when GitHub still refuses.
- **FR-038**: A job that waits because no host can take it MUST be shown with its age and with what GitHub does to a job that waits (24 hours). Running Man MUST never cancel a job.
- **FR-039**: A difference between GitHub's totals and Running Man's record MUST be shown and never silently discarded.
- **FR-040**: An error in one scale set's handling MUST not stop another's.
- **FR-041**: An answer from GitHub that this release does not understand MUST hold that scale set with a sentence saying so, and MUST leave every other account untouched.

**Records and savings**

- **FR-042**: Each runner's record MUST name the repository, run and job it ran, from what GitHub reported.
- **FR-043**: Savings MUST be shown per repository, per account and in total, including scale-set jobs and jobs run the earlier way.
- **FR-044**: Scale-set jobs MUST be recorded without listing runs or jobs through GitHub's request allowance.
- **FR-045**: A job whose end was not reported MUST be shown as such and mark its month incomplete for that repository.

**Both ways, per account**

- **FR-046**: Each account MUST be served one way: the earlier registration, or scale sets. Never both.
- **FR-047**: The operator MUST be able to move one account at a time in either direction; busy runners MUST finish their jobs; idle registered runners MUST be withdrawn.
- **FR-048**: Before a move the operator MUST be shown what changes in workflows and which jobs would wait.
- **FR-049**: Accounts in the earlier way MUST behave exactly as in 0.8.x, including their standing minimum, on host offerings shared with scale-set accounts.
- **FR-050**: The upgrade MUST leave every account in the earlier way, write nothing to GitHub, re-pair no host, and stop or start nothing.

**Workers and credentials**

- **FR-051**: The worker interface MUST not change; a 0.8.x worker MUST serve scale-set jobs. Should a live check require a change, it MUST be stated, versioned and built before increment B.
- **FR-052**: Nothing about the account, the repository or the job MUST cross the worker interface.
- **FR-053**: Every token obtained for the scale set calls MUST be held in memory only and never written to stored data, logs, events or evidence.
- **FR-054**: The server MUST never talk to a container engine.

**Routing (increment D)**

- **FR-055**: The cloud switch MUST treat a scale set's name as the "own runners" value for a scale-set account.
- **FR-056**: The heartbeat MUST not be offered for a scale-set account.
- **FR-057**: The server MUST be able to say, for an account, whether its own runners can take a job now, without a request to GitHub.

**Evidence and deferral**

- **FR-058**: Every statement about GitHub that was not observed MUST be a row marked LIVE VALIDATION PENDING, and no simulated row may stand in for a live one.
- **FR-059**: No document or report of this feature MUST name a private repository, organization, person or host.
- **FR-060**: Deferred work MUST be filed as issues, never as inline markers.

### Key Entities

- **Account**: an installation of one of the stored Apps — an organization or a personal account — served one way or the other, with an optional maximum.
- **Place**: where runners can be registered for an account: an organization's runner group, or one repository of a personal account (0.7.0's target).
- **Kind**: one thing hosts can offer, as measured: operating system, architecture, method.
- **Scale set**: a named job queue at GitHub for one place and one kind, created and owned by Running Man.
- **Listening connection**: the server's one session with GitHub for a scale set.
- **Job request**: a job GitHub announced to a scale set, from waiting to finished.
- **Grant**: the decision that one waiting job gets one free slot on one host.
- **Runner**: as today — one disposable container for one job — now created by a grant.

## Success Criteria *(mandatory)*

- **SC-001**: With two accounts served and nothing registered beforehand, a job in each account runs on the owner's hosts under its scale set's name.
- **SC-002**: While no job waits, GitHub lists no runner of Running Man for a scale-set account (0, at every sample of the acceptance run).
- **SC-003**: With a burst of at least 10 jobs in one account, every free slot on every host is in use within 2 minutes, and a single job queued afterwards in another account starts no later than the second slot that frees.
- **SC-004**: In the automated suite, over at least 10,000 random sequences, no host exceeds its capacity, no account exceeds its maximum, and no job request ever has two runners.
- **SC-005**: A job in a repository that is not ticked never gets a runner (0 in the acceptance run; and the automated guard tests).
- **SC-006**: After the server is killed at each of the steps between learning of a job and its runner starting, 100% of the jobs are served, each by exactly one runner.
- **SC-007**: A change made to a runner group outside Running Man stops runners for that scale set within 2 minutes, and other accounts' jobs keep starting.
- **SC-008**: A job is taken by a host within 30 seconds of being queued when a slot is free (median over the acceptance run), and its runner is registered only after that.
- **SC-009**: The spend view's total equals the sum of its per-repository lines for a month in which both ways were used.
- **SC-010**: An account is moved to scale sets and back with a job running each time, and both jobs finish successfully.
- **SC-011**: After the upgrade and before any account is moved, GitHub received no write and every host stayed paired.
- **SC-012**: A scale-set account spends fewer of GitHub's counted requests per hour than the same account did the earlier way, measured in the acceptance run.
- **SC-013**: No credential, token or one-job configuration appears in stored data, logs, the spike's report or the evidence (0 findings of the scan).
- **SC-014**: Increment A's report has an observed answer for each of L-01 to L-20, or says why one could not be observed.

## Assumptions

- Release 0.8.1 is on `main`, stored-data change 9; this feature's increment B is stored-data change 10.
- The owner has an organization with Running Man's App installed, the organization permission "Self-hosted runners: Read and write" granted, and a runner group created by 0.7.0 or later.
- GitHub's scale set interface behaves as its published client's source says (research.md); where the source is silent the design names a fallback.
- GitHub's hosted service, not GitHub Enterprise Server.
- Jobs that need a kind no host offers are outside this feature.

## Revision after the first live run (2026-12-29, research.md R21)

The first live run of increment A stopped before its fourth deciding check; what the operator reported of it is in [evidence/spike-run-2026-12-29.md](./evidence/spike-run-2026-12-29.md). It showed, by the lengths of what arrived, that GitHub **assigned** the job to the scale set without **announcing** it first, and GitHub's sources say both ways exist (R21). This spec was written for the announced way only. **Every live check stays LIVE VALIDATION PENDING**; the requirements below are revised as far as the sources allow now, and are settled when the rerun's report is in (tasks T016, T017).

The two ways, in this spec's words: a job is **announced** when GitHub tells the scale set it waits and the server must take it (an acquire call) before it is assigned; a job is **assigned directly** when the first thing the server hears is that the job is already assigned to the scale set. Which one happens is GitHub's choice, and nothing says when it chooses which; Running Man handles both on every scale set.

| Requirement | As written | Revised |
| --- | --- | --- |
| Clarification "When is a job taken from GitHub?" and open decision 5 | Only when a slot is free; fallback: take everything announced. | **No longer the design's default.** Where jobs are assigned directly there is nothing to take. What keeps a job from a scale set that has no slot is the capacity the server reports on each poll (FR-021). An announced job is taken up to that capacity, as GitHub's own listeners do. Decision 5 is replaced by a new one: how one free slot is offered to several accounts (below). |
| Story 1, scenarios 3 and 4 | The job "is announced within a minute"; "the script takes it". | The job **reaches the scale set** within a minute, announced or assigned; the script takes it only if it was announced; in both cases it starts the runner at once. |
| FR-001 | A stand-in that models sessions, messages, taking jobs and one-job configurations. | The stand-in models **both ways** a job arrives, and an assignment taken back and given again. |
| FR-004 / SC-014 (the spike's report) | The report answers each unverified item; an observed answer for each of L-01 to L-20. | Unchanged, with one more possible answer: **not applicable in this flow** (L-07 where nothing was announced), which is not a pass. The report also lists every message by type. |
| FR-016 | No runner while no job waits for the scale set. | Unchanged in meaning; "waits" is read from GitHub's count of jobs assigned to the scale set. |
| FR-017 | A job is taken only for a served repository. | A runner is **started** only for a job of a served repository. A directly assigned job cannot be refused; see FR-034. |
| FR-018 | A job taken gets exactly one runner; a runner row is bound to one job request; no second runner for the same request. | **Changed.** A runner is started for the scale set, not for a named job, and GitHub gives it a job. The rule is the count: the scale set's live runners never exceed the jobs GitHub reports as assigned to it (FR-019). Which job a runner ran is recorded when GitHub reports the start. The binding by request id is dropped: a directly assigned job may carry the request id 0. |
| FR-019 | Runners never exceed the jobs GitHub reports as assigned; checked again at claim. | Unchanged. It is now the main rule, not a second check. |
| FR-021 | The server tells GitHub on each poll how many runners the scale set could have; zero when it must not be given jobs. | Unchanged in words, **changed in weight**: this number is the only thing that holds a job back where jobs are assigned directly. Whether zero holds a job back is live check L-06, which becomes as important as L-07 was. |
| FR-022 | A message is acknowledged after its effect is stored; twice changes nothing. | Unchanged. "Twice changes nothing" is keyed on the job's id, not on the request id. |
| FR-024, FR-026 | Slots are given in rounds, one per account per round, accounts ordered by their oldest waiting job; a pure function. | **To be re-planned.** The server may not see jobs that wait beyond the capacity it reported (a third-party report; L-06 measures it), so "the oldest waiting job" may not be known. Fair turns then apply to how the free slots are offered as capacity among accounts. The function stays pure and tested; its inputs and properties are restated in T017. |
| FR-029 | For each scale set: the jobs waiting, the age of the oldest, why they wait. | Shown for jobs **assigned and without a runner**. Whether jobs that are held back at GitHub can be counted is not known; if not, the dashboard says that it cannot see them. |
| FR-033 | A registered runner with no job to take is withdrawn after two minutes. | Unchanged; it now also covers a runner that came up after GitHub took its job's assignment back. |
| FR-034 | A job announced from outside the served repositories is not taken and holds the scale set. | A job from outside that is announced is not taken; one that is **assigned** gets no runner. In both cases the scale set is held and reports a capacity of zero. L-13 is what must keep such a job from arriving. |
| FR-036 | After a stop or crash, every job that waited is served by exactly one runner once a slot is free. | Unchanged in outcome. The means change: nothing is "taken again" for an assigned job; runners are started up to GitHub's count. A third party reports that jobs which waited while nobody listened are not assigned when listening resumes (R21); a live check of that is owed before increment B is accepted. |
| FR-038 | A job that waits because no host can take it is shown with its age and the 24-hour limit. | Add what L-08 measures: an assigned job without a runner is taken back and assigned again, a limited number of times. |
| FR-039 | A difference between GitHub's totals and the record is shown. | Unchanged. |
| FR-042 | A runner's record names the repository, run and job from what GitHub reported. | Unchanged; the job is identified by its job id and run id. |
| Key entity **Job request** | A job GitHub announced to a scale set. | A job that reached a scale set, **announced or assigned**; known by its job id. |
| Key entity **Grant** | The decision that one waiting job gets one free slot on one host. | The decision that one free slot on one host is used for a scale set that has an assigned job without a runner; and, before that, how many jobs each scale set may be assigned. |
| SC-008 | A job is taken by a host within 30 seconds of being queued when a slot is free. | A runner is **being started on a host** within 30 seconds of the job being assigned when a slot is free. |

Not changed by this: FR-002, FR-003, FR-005 to FR-015, FR-020, FR-023, FR-025, FR-027, FR-028, FR-030 to FR-032, FR-035, FR-037, FR-040, FR-041, FR-043 onwards; stories 6 to 9.

**New open decision for the owner (replaces decision 5), to be put after the rerun:** when one slot is free and several accounts have a scale set of that kind, either (a) offer it to all of them — no slot idles, but two jobs may be assigned for one runner and the second waits with GitHub's take-back clock running; or (b) offer it to one account at a time, in turns — no job is assigned without a slot, but a slot can idle for a turn while another account's job waits unseen. L-06 and L-08 give the numbers this needs; no recommendation is made before them.

## Open decisions for the owner

Ranked; each has a recommendation in plan.md "Decisions for the owner".

1. Run increment A's live script on one organization before anything else is built. (Recommended: yes; it is the only way to turn readings into knowledge.)
2. Scale sets beside the earlier registration, per account, with the earlier way as the default until acceptance. (Recommended.)
3. One scale set per account and kind; for a personal account, one per served repository under one name. (Recommended.)
4. The name as the only label; `runs-on` becomes one word. (Recommended; workflows change one line when an account moves.)
5. ~~Take a job only when a slot is free for it, falling back to taking everything if the live check requires it.~~ Replaced on 2026-12-29 by "how one free slot is offered to several accounts" ("Revision after the first live run"); put to the owner after the rerun.
6. No warm runners. (Recommended; revisit if SC-008 is missed.)
7. Routing 01 after increment C, re-scoped; the heartbeat not offered for scale-set accounts. (Recommended.)
8. An account maximum from 1 to 64, none by default. (Recommended.)
