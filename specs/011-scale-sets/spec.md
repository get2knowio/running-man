# Feature Specification: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Feature Branch**: `claude/modest-rubin-z0lev0` (feature directory `011-scale-sets`)

**Created**: 2026-12-29

**Status**: Increment A is built. Two live runs were made, both known only as the operator reported them: 2026-12-29 (stopped before its verdict) and 2026-12-30 (`--deciding-only`: **the four deciding checks reported GO**). The full run was not made; **every live check is LIVE VALIDATION PENDING**, and L-06, L-08 and L-16 were not run at all. **Increment B was re-planned on 2026-12-30** against what is now known (research.md R22, R23): the requirements FR-015 to FR-049 below are the re-planned text; "Re-plan of increment B" near the end says what changed and what still waits for a measurement.

**Input**: The spec prompt "Pool 02 — Take jobs through runner scale sets, with no idle runners" (status Draft, 2026-12-27), and the owner's words:

- "worker capacity can be grouped and allocated to N number of orgs" (2026-12-27)
- "Runners should not be limited to just a single org" (2026-12-27)
- On seeing a hosted provider's runner group named for scale sets: "I guess I thought we've been using scalesets from the beginning" (2026-12-27)
- "Are we using the new approach captured in GitHub's new go-based library or are we still polling/launching one runner per repo/org?" (2026-12-29)
- "prefer making the calls directly from the server, no go helper" (2026-12-29)
- Priorities on record: stop paid-runner overages first, then availability; a fleet of several small hosts across operating systems and architectures; nothing extra to set up per host.
- On how runners are kept for the earlier registration: "By demand, with a small standing minimum" (the owner's choice for 0.7.0's allocation; what becomes of it under scale sets is an open decision below).

## Overview

**The honest answer to the owner's question.** Through 0.8.1 Running Man registers individual one-job runners *before* a job exists, each tied to one repository or one organization, and finds waiting jobs by polling. That is not what GitHub's scale set client does. This feature adopts that approach.

**What changes, in the operator's terms.**

- **A scale set** is a named queue of jobs that GitHub keeps for an account. The operator creates one from the dashboard for an account and for one kind of runner the pool offers (for example Linux ARM64 in a container), under a name they choose. **That name is the whole `runs-on` line** of a workflow.
- **The server listens.** For each scale set it holds one connection to GitHub, with that account's own App. On it the server tells GitHub how many runners the scale set could have now, and GitHub tells the server how many jobs it has **given** to the scale set.
- **A runner exists only for a job.** GitHub gives a job to a scale set that said it has room; the server then has a host start one disposable runner exactly as it does today, GitHub hands that runner the job, and the runner is removed afterwards. **Nothing is registered with GitHub and nothing idles while no job has been given.** (As first written this said "the server takes the job". By both live runs as reported, there is nothing to take: GitHub assigns.)
- **One pool.** A slot on a host belongs to no account until a runner is started in it for a job. Any free slot on any host can take the next job from any account.
- **Fair turns.** When more jobs wait than slots are free, accounts are served in turn; an optional maximum per account. The server sees only the jobs GitHub has given it, not every job that waits at GitHub, so turns are taken over what it sees and over how free slots are offered (an open decision).

**What stays as it is.** Only private repositories are served. In an organization the scale set sits in the runner group Running Man created and limited to the ticked repositories, and that is checked before every runner starts. Hosts, pairing, the worker and its protocol are unchanged: a 0.8.x worker works. The server never talks to a container engine. Long-lived GitHub credentials stay on the server; the one-job configuration is never stored, logged or put on a command line. Savings are shown per repository, per account and in total, and each runner's record says which job it ran. The earlier way of registering runners stays available **per organization or repository served**; a scale set can run beside it, replace it, and be switched off again.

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

### Session 2026-12-30

After the second live run as reported ([evidence/spike-run-2026-12-30.md](./evidence/spike-run-2026-12-30.md)). **Decided by the design, for the owner to confirm**, unless marked otherwise.

- Q: How does a job reach a scale set? → A: GitHub assigns it. Reported for both live runs: `JobAssigned` first, request id 0, no acquire call. There is nothing to take. An announced job, should one come, is taken at once and is then the same thing.
- Q: What decides how many jobs a scale set is given? → A: Only the capacity the server reports on each poll. Whether 0 holds a job back, and how fast a raised number is acted on, is live check L-06: **not run**.
- Q: When is a runner started? → A: When GitHub counts more jobs as assigned to a scale set than it has runners, as GitHub's own listener does; for the scale set, not for a job.
- Q: How is a scale-set job tied to GitHub's job record and the dashboard's job row? → A: The message's job id (36 characters) is not the REST id (reported). The server's own record is keyed by the message's id; the REST job is found by the runner's name among the jobs of the run the message names, which is how it is done today (one request per job). Run id and job name are for display only.
- Q: The runner is in GitHub's REST runner list (reported). What follows? → A: Today's reconciliation, stray detection and host recovery see it unchanged. One owner per fact: runner state stays with the reconciler; messages write the job record; the registration is removed through the scale set interface only; the allocation of standing runners ignores it.
- Q: One scale set per what? → A: Per organization's runner group and kind. Personal accounts wait for live check L-11.
- Q: How is one free slot offered to several accounts? → A: **Open; the owner's decision after L-06 and L-08.** Recommended: to all at once while slots are free, in turns once the pool has been full.
- Q: The owner chose "By demand, with a small standing minimum" for the earlier registration. Under scale sets? → A: **Open; the owner's decision.** Recommended: by demand only. A registered idle runner belongs to one account again; a warm unregistered sandbox needs a worker change and saves little for containers.
- Q: How does a place move from today's polling to a scale set? → A: Per served place, three positions: registration (default), a scale set **beside** it, a scale set only; back in one action.
- Q: Does the job observer keep running for a place with a scale set? → A: Yes in increment B (it is what shows which jobs went to paid runners). Open for later.

### Session 2027-01-01 (after the first live run)

- Q: May a scale set report a number below the jobs it is running while a host drains, so that no job is assigned to a draining host (#298)? It is not measured what GitHub does with a running job when the number drops; the alternative is to keep accepting an assignment mid-drain. → A: Accepted by the owner ("Yes to all"), with live check S-21 to be run on a scratch job before a worker is updated under a real build. *(2027-01-02: S-21 was REPORTED by the operator on 0.15.2, not verified by us: the condition is met for the Drain button, on one organization and one host; the variant with the update button was not run. `evidence/live-run-2027-01-02-s21.md`.)*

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

The operator picks an organization that Running Man serves, a kind of runner the pool offers, and a name. Running Man creates the scale set and shows the one line to put in `runs-on`. A job naming it runs on a host of the pool.

**Why this priority**: It is the feature's entry point.

**Independent Test**: With the stand-in, create a scale set for an organization (and, once live check L-11 allows personal accounts, one for a personal account's repository); check what was created (group, name, the name as only label), that a name already in use is refused and never adopted, and that a job naming it runs on a stand-in host and is recorded.

**Acceptance Scenarios**:

1. **Given** an organization target with its runner group, **When** the operator creates a scale set named N for Linux ARM64, **Then** one scale set named N exists in that group with N as its only label, and the dashboard shows `runs-on: N`.
2. **Given** a personal account with two served repositories, **When** the operator creates a scale set named N, **Then** each repository has a repository-level scale set named N, shown as one entry with two places. *(Not in increment B: personal accounts wait for live check L-11.)*
3. **Given** a scale set of that name already exists in the group and Running Man did not create it, **When** the operator asks for it, **Then** it is refused as taken; the existing one is neither changed nor used.
4. **Given** a name that is a GitHub-hosted label, `self-hosted`, or a label a host already carries, **When** it is asked for, **Then** it is refused with the reason.
5. **Given** a kind no paired host has ever offered, **When** it is chosen, **Then** the operator is told jobs would wait until such a host is paired, and must confirm.
6. **Given** a scale set to which GitHub has assigned no job, **When** GitHub's list of runners for the account is read, **Then** none belongs to the scale set.
7. **Given** a job naming the scale set in a served repository and a host with a free slot of that kind, **When** it is queued and GitHub assigns it, **Then** one runner starts on that host, is given a job of that scale set by GitHub, and is removed.
8. **Given** a scale set created **beside** the earlier registration, **When** jobs with the old `runs-on` line are queued, **Then** they are served by standing runners exactly as before, and no slot is counted twice.

---

### User Story 3 - Any free slot serves the next job from any account, in fair turns (Priority: P1, increment B)

Two accounts have scale sets of the same kind. A burst of jobs in one uses every free slot on every host. A job in the other still starts in its turn.

**Why this priority**: It is the owner's model of the pool, and the reason for the feature.

**Independent Test**: A pure function decides the turns and is tested with tables and random cases. With stand-ins and a controllable clock: two accounts, two hosts, bursts and trickles; check slots used, order, maxima and that no host exceeds its capacity.

**Acceptance Scenarios**:

1. **Given** two accounts and four free slots over two hosts, **When** six jobs wait in the first account and none in the second, **Then** four runners start, on both hosts, all for the first account.
2. **Given** that state, **When** one job is queued in the second account and slots free, **Then** the second account's job starts no later than the bound of the offer rule in force (SC-003), although jobs of the first account have waited longer.
3. **Given** both accounts have jobs assigned and no runner, and slots free one at a time, **When** turns are taken, **Then** accounts alternate, each time starting with the account that has been owed a runner longer.
3a. **Given** one slot frees and two accounts each have a job waiting at GitHub, **When** the slot is offered, **Then** under "all at once" both jobs may be assigned and one waits assigned, shown as such, and is started first when the next slot frees; under "in turns" only one is assigned.
4. **Given** an account with a maximum of 2, **When** it has five jobs waiting and four slots are free, **Then** two runners start for it, the scale set reports a capacity of two, and the dashboard says the account is at its maximum (how many more wait at GitHub is not visible).
5. **Given** any sequence of jobs, capacities, maxima, drains and holds, **When** the pool is sampled, **Then** no host holds more runners than its capacity and its own maximum, counted over all accounts and both ways of registering.
6. **Given** jobs waiting, **When** the operator looks, **Then** each scale set shows how many jobs it was given and have no runner, since when the oldest waits, and why: no free slot, the account's maximum, no host of this kind in contact, the account paused, or held.
7. **Given** a host is drained, **When** jobs wait, **Then** it is given no new job; its running jobs finish; "drained" is confirmed as today.

---

### User Story 4 - Never more runners than jobs, and never a runner where something is not as Running Man left it (Priority: P1, increment B)

A runner is started only for a job that waits, and only after the scale set, its runner group, its App and the job's repository have been checked.

**Why this priority**: The runner group is the security boundary; a runner with no job is an idle registration again.

**Independent Test**: With the stand-in, change each guarded thing outside Running Man, and cancel jobs at each stage; check that nothing is registered, what is shown, and that other accounts continue.

**Acceptance Scenarios**:

1. **Given** a scale set, **When** somebody opens its runner group to all repositories, allows public repositories, restricts it to workflows or changes its members, **Then** within two minutes no runner is started for that scale set and it reports no capacity beyond what already runs, the dashboard shows what was found against what is expected, and the existing "Put back" is offered. Other scale sets are unaffected.
2. **Given** a scale set that was deleted, renamed or moved to another group outside Running Man, **When** it is next read, **Then** it is held with the difference shown, and "Create again" or "Remove" is offered. Nothing is recreated unasked.
3. **Given** a host has been told to start a runner, **When** the guard fails before the host claims, **Then** the claim is refused and nothing is registered.
4. **Given** a job is cancelled, or its assignment taken back, after a runner was asked for and before it registered, **When** the host claims, **Then** the claim is refused and nothing is registered.
5. **Given** a runner registered and its job was cancelled, **When** two minutes pass with no job for it, **Then** its registration is removed and it is stopped on its host; a runner that has begun a job is never removed.
6. **Given** a job from a repository that is not among the served ones of that place reaches the scale set, **When** it is read, **Then** no runner is started, the scale set is held, and the dashboard says a job from outside the boundary reached it.
7. **Given** a served repository turns public, **When** it is next read, **Then** it leaves the served list and the group as today, and no runner is started for a job of it.
8. **Given** any run of the automated suite, **When** counted, **Then** the runners ever registered for a scale set never exceed the jobs GitHub assigned to it.

---

### User Story 5 - One account's trouble does not stop the others, and a restart loses nothing (Priority: P1, increment B)

An App is suspended, GitHub limits one installation, a connection drops, the server is stopped and started. Only the affected scale set waits; afterwards every job that waited is served once.

**Why this priority**: One listening connection per scale set is new machinery; it must fail small and recover exactly.

**Independent Test**: With the stand-in and a controllable clock: refuse one installation's tokens; drop a connection mid-message; kill the server between each pair of steps from a job's assignment to its runner's start; restart; check that each job got exactly one runner and other accounts never paused.

**Acceptance Scenarios**:

1. **Given** two accounts, **When** GitHub stops issuing tokens for one, **Then** its scale sets show "cannot reach GitHub" with since-when, and the other's jobs keep being served on every host.
2. **Given** the server is stopped cleanly, **When** it starts, **Then** each scale set is listening again within a minute and jobs queued meanwhile are served.
3. **Given** the server is killed at any step between learning of a job and its runner starting, **When** it starts again, **Then** that job is served by exactly one runner.
4. **Given** the server was killed and GitHub still holds its old connection, **When** it starts, **Then** it closes the old one first; if GitHub still refuses, the scale set shows "taking over" and retries every 30 seconds without the operator.
5. **Given** a message from GitHub is delivered twice, **When** it is handled, **Then** the stored record and the runners are the same as after one delivery.
6. **Given** a job is assigned and the host chosen for its runner goes away before starting it, **When** another slot of that kind is free, **Then** a runner is started there.
7. **Given** a job waits while no host of its kind is in contact, **When** the operator looks, **Then** it is listed with its age and the sentence "no host of this kind is in contact; GitHub ends a job that waits 24 hours".
8. **Given** the server starts, **When** GitHub reports more jobs assigned to a scale set than Running Man has on record, **Then** the difference is shown and served as slots allow; it is never ignored.

---

### User Story 6 - See what each repository saved, and which job each runner ran (Priority: P1, increment B)

The spend view and each runner's record work for scale-set jobs as for the others, without asking GitHub for job listings.

**Why this priority**: Spend and savings are the owner's first priority.

**Independent Test**: With the stand-in, run jobs of three repositories over two accounts through scale sets; check minutes and saving per repository, per account and in total, and each runner's record.

**Acceptance Scenarios**:

1. **Given** jobs ran through scale sets this month, **When** the spend view is opened, **Then** each repository has its jobs, minutes and saving, each account a subtotal, and the total is their sum, together with jobs that ran the earlier way.
2. **Given** a runner ran a job, **When** its record is opened, **Then** it names the repository, the run and the job, when it was queued, assigned, started and finished, and its result.
3. **Given** a job is attributed to a repository, **When** the attribution is examined, **Then** it comes from what GitHub reported about the job and the place of the scale set, never from a label or a runner's name.
4. **Given** the server was down while a job finished, **When** it reconnects, **Then** the job's end is recorded from GitHub's message if it is still delivered; otherwise the record says "end not reported" and that month's line is marked incomplete.
5. **Given** a scale set was removed, **When** a past month is viewed, **Then** its jobs are still counted.

---

### User Story 7 - Move an account to a scale set and back, losing nothing that runs (Priority: P2, increment C)

One served place at a time, the operator switches from the earlier registration to a scale set beside it, to a scale set only, or back. Running jobs finish where they are. *(Re-planned 2026-12-30: the switch is per served place and has the middle position "beside"; the first of it — "beside", and back — is built in increment B's first slice. FR-046, FR-047.)*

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
- The operator lowers an account's maximum below its running jobs: nothing is stopped; nothing is offered or started until it is under.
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

**Listening, and starting runners for the jobs GitHub assigns** *(re-planned 2026-12-30)*

- **FR-015**: The server MUST hold one listening connection per scale set, using the App of that scale set's account and no other. *(Unchanged.)*
- **FR-016**: No runner MUST be registered and no container started for a scale set while GitHub counts no job as assigned to it without a runner.
- **FR-017**: A runner MUST be started for a scale set only while every job GitHub has assigned to it comes from a repository served in that scale set's place. The server cannot refuse an assigned job; see FR-034.
- **FR-018**: A runner MUST be started for a **scale set**, never for a named job: GitHub gives it a job. Which job a runner ran MUST be recorded when GitHub reports the job's start. No rule or stored key may depend on the request id, which is 0 for an assigned job.
- **FR-019**: The live runners of a scale set MUST never exceed the jobs GitHub reports as assigned to it (waiting for a runner or running). This is the rule that decides every start, and it MUST be checked again when the host claims.
- **FR-020**: The one-job configuration MUST be obtained only when the host claims, after the host's own checks, the guards and the count of FR-019 passed, returned once, and never stored, logged or placed on a command line. *(Unchanged but for the count.)*
- **FR-021**: The server MUST tell GitHub, on each poll, how many runners the scale set could have now: never less than its live runners, and no more than those while it must not be given jobs. **This number is the only thing that keeps a job from a scale set.** When it changes, the server MUST poll again at once with the new number and not wait for the held poll to end. *(Amended 2027-01-01, issue #298, after the first run of Running Man itself on a scale set: "its live runners" are those on a host where another runner of the kind could be started at that moment. A runner on a host that is draining for an update, held, drained, stopped or out of contact is not counted, while its job goes on: GitHub gives a scale set its next queued job in the instant one of its jobs ends, and on such a host that job would be assigned with nowhere to run. So the number can be below the runners that live. ASSUMED, not measured by us: that a number below the jobs already assigned ends none of them; live check S-21. **REPORTED by the operator on 2027-01-02 (0.15.2; `evidence/live-run-2027-01-02-s21.md`; not verified by us):** a job ran on for 3 minutes 31 seconds at a number of 0 and succeeded, and a job queued meanwhile was not assigned until the host was resumed. So the owner's condition, "S-21 is run on a scratch job before a worker is updated under a real build", is met for the **Drain** button, on one organization and one host. The variant with the update button was not run, and the row stays LIVE VALIDATION PENDING.)*
- **FR-022**: A message MUST be acknowledged only after its effect is stored; handling a message twice MUST change nothing. A job is known by the job id its messages carry.

**Sharing the pool**

- **FR-023**: Any free slot of a host offering MUST be usable for a job of any scale set of that kind, whatever its account. *(Unchanged.)*
- **FR-024**: When several accounts' scale sets have jobs assigned and no runner, slots MUST be given in rounds, at most one per account per round, accounts ordered by how long they have been owed a runner. How a slot that nobody is owed is **offered** to several accounts — to all at once, in turns, or to all while slots are free and in turns once the pool is full — is the owner's decision after live checks L-06 and L-08; the three MUST be selectable without rebuilding.
- **FR-025**: An optional maximum of runners per account MUST be respected over all hosts and kinds, in what is started and in what is offered; it MUST never stop a running job. *(Unchanged in meaning.)*
- **FR-026**: What is started, on which host, and what capacity each scale set reports MUST be decided by one pure function with automated tests of its properties: FR-019, FR-023 to FR-025, no host above its capacity, an account that is owed a runner is not passed over, deterministic, and for the "in turns" offer that no free slot is ever offered to two scale sets at once.
- **FR-027**: The host for a runner MUST be the one offering that kind with the most free slots; no other criterion in this feature. *(Unchanged.)*
- **FR-028**: A host's capacity, its own maximum, Drain, Resume, holds and recovery MUST apply unchanged, counted over all accounts and both ways. A scale set's runner MUST be counted in its host's capacity once and MUST NOT be counted, topped up or withdrawn by the allocation of standing runners.
- **FR-029**: For each scale set the dashboard MUST show how many jobs GitHub has given it, how many of them run and how many wait for a runner, the age of the oldest waiting, why it waits, and how often GitHub has taken a waiting job back. It MUST say plainly that jobs GitHub has not given to the scale set are not visible, unless live check L-06 shows that they are counted.

**Guards**

- **FR-030**: Before any runner is registered the server MUST have read, at that moment, that the scale set exists with the recorded name, group and label; in an organization, that the runner group is limited to exactly the served repositories, excludes public repositories and has no workflow restriction. *(Unchanged.)*
- **FR-031**: When a guard fails, no runner MUST be started or registered for that scale set, it MUST report no capacity beyond what already runs, the difference MUST be shown with one action, and nothing MUST be put back unasked.
- **FR-032**: Only private repositories MUST be served; a served repository that becomes public MUST stop being served as today. *(Unchanged.)*
- **FR-033**: A scale set's runner that is registered and has been given no job MUST be withdrawn after two minutes, through the scale set interface and through no other call; a runner that has begun a job MUST never be withdrawn. This covers a runner that came up after its job was cancelled or its assignment taken back.
- **FR-034**: A job from a repository outside the served ones that reaches a scale set — announced or assigned — MUST get no runner and MUST hold the scale set. Live check L-13 is what must keep such a job from arriving; the hold is the second line.

**Failure and recovery**

- **FR-035**: A failure of one account's App, installation, connection or request allowance MUST affect only that account's scale sets. *(Unchanged.)*
- **FR-036**: After a clean stop or a crash at any point, the server MUST start runners up to GitHub's count of assigned jobs and no further, so that every job GitHub still holds assigned to the scale set is served by one runner once a slot is free. Nothing is taken again. What GitHub does with jobs that waited while nobody listened is not known (live check L-16 and a longer one are owed); the server MUST show when its record and GitHub's count differ after a gap.
- **FR-037**: On start the server MUST close a connection it remembers before opening a new one, and MUST retry by itself when GitHub still refuses. *(Unchanged.)*
- **FR-038**: A job that waits because no host can take it MUST be shown with its age, with how often GitHub has taken its assignment back, and with what GitHub does to a job that waits (taken back and assigned again a limited number of times; ended after 24 hours). The times shown MUST be those live check L-08 measured, and until then the sentence MUST say they are not measured. Running Man MUST never cancel a job.
- **FR-039**: A difference between GitHub's totals and Running Man's record MUST be shown and never silently discarded.
- **FR-040**: An error in one scale set's handling MUST not stop another's.
- **FR-041**: An answer from GitHub that this release does not understand MUST hold that scale set with a sentence saying so, and MUST leave every other account untouched.

**Records and savings**

- **FR-042**: Each runner's record MUST name the repository, workflow, run and job it ran, from what GitHub reported in the job's start message; the job's own page and conclusion MUST be found through the runner's name among that run's jobs, as for runners registered the earlier way.
- **FR-043**: Savings MUST be shown per repository, per account and in total, including scale-set jobs and jobs run the earlier way, **each job counted once**.
- **FR-044**: A scale-set job MUST be recorded from GitHub's messages, with at most one further request to GitHub per job. Whether the existing job observation keeps running for a target served by a scale set is the owner's decision; in increment B it does.
- **FR-045**: A job whose end was not reported MUST be shown as such and mark its month incomplete for that repository.

**Both ways, per served place** *(re-planned 2026-12-30)*

- **FR-046**: Each organization or repository served MUST be in one of three positions: the earlier registration only; a scale set **beside** the earlier registration; a scale set only. A slot MUST never be counted for both ways at once.
- **FR-047**: The operator MUST be able to move one served place at a time between the positions in either direction, and back to the earlier registration in one action; busy runners MUST finish their jobs; idle standing runners MUST be withdrawn when a place moves to "scale set only".
- **FR-048**: Before a move the operator MUST be shown what changes in workflows and which jobs would wait.
- **FR-049**: Places in the earlier way, and the earlier way of a place in "beside", MUST behave exactly as before, including their standing minimum, on host offerings shared with scale sets.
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
- **Scale set**: a named job queue at GitHub for one slot and one kind, created and owned by Running Man.
- **Listening connection**: the server's one session with GitHub for a scale set.
- **Job**: a job GitHub gave to a scale set (assigned, or announced and taken), from assigned to finished, known by the job id in its messages.
- **Start**: the decision that one free slot on one host is used for a scale set that is owed a runner. **Offer**: how many free slots a scale set is told it may be given jobs for.
- **Runner**: as today — one disposable container for one job — started for a scale set; GitHub gives it its job.

## Success Criteria *(mandatory)*

- **SC-001**: With two accounts served and nothing registered beforehand, a job in each account runs on the owner's hosts under its scale set's name.
- **SC-002**: While no job waits, GitHub lists no runner of Running Man for a scale-set account (0, at every sample of the acceptance run).
- **SC-003**: With a burst of at least 10 jobs in one account, every free slot on every host is in use within 2 minutes, and a single job queued afterwards in another account starts no later than the second slot that frees, or, where slots are offered in turns, within the bound that rule gives (the number of accounts times the dwell time, after a slot frees).
- **SC-004**: In the automated suite, over at least 10,000 random sequences, no host exceeds its capacity, no account exceeds its maximum, and no scale set ever has more live runners than assigned jobs.
- **SC-005**: A job in a repository that is not ticked never gets a runner (0 in the acceptance run; and the automated guard tests).
- **SC-006**: After the server is killed at each of the steps between learning of a job and its runner starting, 100% of the jobs are served, each by exactly one runner.
- **SC-007**: A change made to a runner group outside Running Man stops runners for that scale set within 2 minutes, and other accounts' jobs keep starting.
- **SC-008**: A runner is being started on a host within 30 seconds of a job being assigned when a slot is free (median over the acceptance run), and it is registered only after that. (Reported for the spike on 2026-12-30: the job had started 10 seconds after it was assigned.)
- **SC-009**: The spend view's total equals the sum of its per-repository lines for a month in which both ways were used.
- **SC-010**: An account is moved to scale sets and back with a job running each time, and both jobs finish successfully.
- **SC-011**: After the upgrade and before any account is moved, GitHub received no write and every host stayed paired.
- **SC-012**: A scale-set account spends fewer of GitHub's counted requests per hour than the same account did the earlier way, measured in the acceptance run.
- **SC-013**: No credential, token or one-job configuration appears in stored data, logs, the spike's report or the evidence (0 findings of the scan).
- **SC-014**: Increment A's report has an observed answer for each of L-01 to L-20, or says why one could not be observed.

## Assumptions

- Release 0.8.1 is on `main`, stored-data change 9, when increment A is written. Increment B was planned as stored-data change 10; `main` took 10 and 11 for other features meanwhile, and increment B is stored-data change 12 (data-model.md).
- The owner has an organization with Running Man's App installed, the organization permission "Self-hosted runners: Read and write" granted, and a runner group created by 0.7.0 or later.
- GitHub's scale set interface behaves as its published client's source says (research.md); where the source is silent the design names a fallback.
- GitHub's hosted service, not GitHub Enterprise Server.
- Jobs that need a kind no host offers are outside this feature.

## Revision after the first live run (2026-12-29, research.md R21)

> **A record, superseded on 2026-12-30.** The requirements were rewritten in place after the second run ("Re-plan of increment B" below). The table keeps what each requirement said first and how it was revised on 2026-12-29; where it and the Requirements section differ, the Requirements section holds.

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

## Re-plan of increment B (2026-12-30, research.md R22 and R23)

**What it rests on.** The operator's report of the second live run: the four deciding checks pass; a job is assigned directly (request id 0, no acquire call); the message's job id is not the REST job id; the scale set's runner is in the REST runner list ([evidence/spike-run-2026-12-30.md](./evidence/spike-run-2026-12-30.md)). **Reported, not verified by us; every live check stays LIVE VALIDATION PENDING.** The full run was not made.

**What changed, requirement by requirement** (the text is in the Requirements section):

| Requirement | Change |
| --- | --- |
| FR-016, FR-017, FR-018, FR-019, FR-020 | Runners are started for a scale set from GitHub's count of assigned jobs. No job is taken; no runner is bound to a job or a request id. The count is the rule. |
| FR-021 | The reported capacity is the only gate; never below the live runners on hosts that can start another (amended 2027-01-01, #298); a change is sent at once. |
| FR-022 | "Twice changes nothing" is by the message's job id. |
| FR-024, FR-026 | Rounds are over scale sets that are owed a runner. How a slot nobody is owed is offered to several accounts is the owner's decision; all three rules are built behind one setting. |
| FR-028 | A scale set's runner is counted once and never handled by the allocation of standing runners. |
| FR-029, FR-038 | What is shown is what GitHub has given; what it has not given is said to be invisible; take-backs are counted. |
| FR-031, FR-034 | A held scale set starts nothing and reports no more than what runs; a job from outside cannot be refused, only left without a runner. |
| FR-033 | Withdrawal of an idle scale-set runner goes through the scale set interface only. |
| FR-036 | Recovery is "start up to GitHub's count"; what a gap without a listener does is unmeasured and must be shown. |
| FR-042, FR-043, FR-044 | The job's page is found by the runner's name within the run; each job is counted once; the job observer keeps running in increment B. |
| FR-046, FR-047, FR-049 | Per served place, three positions, with "beside". |
| Unchanged | FR-001 to FR-015, FR-023, FR-025, FR-027, FR-030, FR-032, FR-035, FR-037, FR-039 to FR-041, FR-045, FR-048, FR-050 to FR-060. |

**What was reported by the full live run of 2026-12-30, and what still waits for a measurement** (plan.md "What the remaining live run must answer"; research.md R25). Reported by the operator, not verified by us:

| | Check | State | What in this spec it bears on |
| --- | --- | --- | --- |
| A capacity of 0 holds a job back and shows nothing; 1 brings it at once | L-06 | **Reported** | FR-021: the capacity reported is the scale set's own runners plus the slots actually free for it, never the jobs already assigned. FR-029: a job held back is not visible through the scale set |
| An assigned job with no runner: taken back at 300 s, given again at once under a new job id, three assignments, the third left standing; "queued" at GitHub throughout | L-08 | **Reported** | FR-022: one record per job across its ids. FR-038: a job assigned for a minute with no runner is a finding, louder on the third assignment. FR-024's choice (decision 3) |
| Queued while nobody listens; assigned on reopening. An abandoned session blocks until closed by its id | L-16, L-14 | **Reported** | FR-036: the remembered session is closed first; only the count of assigned jobs is taken from the totals |
| Whether a runner that registers after the third assignment gets the job | — | **Not measured** | How bad the third assignment is; FR-038's wording; decision 3 |
| Whether a job that was taken back is held by a capacity of 0 | — | **Not measured** | Whether FR-021 keeps a job's remaining assignments unspent |
| Which labels REST shows for the runner; several labels on a scale set | L-20 in part, L-10 | **Not measured / not run** | Label lists |
| Whether a personal account's repository can have a scale set | L-11 | **Not run** | Whether increment B ever covers personal accounts |

**Not in increment B as re-planned**: personal accounts (L-11); several labels (L-10); turning the job observer off for a scale-set place; anything kept warm.

## Decided by the owner

**2026-12-30, both as recommended ("Yes" to each).**

- **How a free slot is offered to several organizations (was open decision 3): never promise one free slot to two organizations at once.** While there are at least as many free slots as organizations with a scale set of that kind, each has one on offer all the time. When there are fewer, the free slots go round in turns of about ten seconds (a setting), and an organization that already has an assigned job is served first. Built in slice B2 as the policy `one_at_a_time`, the default (`SCALE_SET_OFFER`, `SCALE_SET_OFFER_TURN_SECONDS`); research.md R26.
- **No standing minimum for scale-set places (was open decision 4): by demand only.** Registration targets keep their minimum. To be looked at again for a kind that boots a machine. Nothing is built for it: no runner is kept for a scale set.

**2026-12-31, the owner relaxed the one-slot promise.** After an independent review, the owner decided that "a free slot is never promised to two organizations at once" is not needed. From here: **free slots are offered to every organization's scale set at once (`SCALE_SET_OFFER=all`, the default)**, and the rule that holds instead is **an assigned job is never left waiting while a slot of its kind is free**: it is started before any standing runner and before anything is offered anew, the longest waiting first, across a restart, a drain and a hold. Accepted with it: on a full pool two organizations can each be assigned a job for one slot; one runs and the other waits as assigned, and if no slot frees within the time GitHub leaves it (about five minutes, reported and not verified) GitHub takes it back and queues it again. The rule of 2026-12-30 above stays as the option `one_at_a_time`, off by default, with three known gaps that are documented and not closed (research.md R28; `docs/scale-sets.md`). The decision above is left as it was written.

## Open decisions for the owner

Ranked, most important first. Each has its cost in plan.md "Decisions for the owner". Decisions 2, 3, 4 and 8 of 2026-12-29 stand as recommended and are restated; 1, 5 and 6 are replaced; four are new. Numbers 3 and 4 of this list were decided on 2026-12-30 and are above; one question that building slice B2 raised is added as 12.

1. **Commit the report files, and make "the repeat"** for what the full run of 2026-12-30 left open: a late runner after the third assignment, the runner's labels in REST, L-10, L-11. (Recommended: yes, before a scale set carries work that matters and before several accounts share slots. The full run itself was made and reported.)
2. **Build the first slice now, behind a switch, before that run.** One scale set, one organization, one kind, beside today's registration, off by default. (Recommended: yes.)
3. *(Decided — see "Decided by the owner" below.)*
4. *(Decided — see "Decided by the owner" below.)*
5. **The switch is per served place with three positions**, registration the default, "beside" allowed for as long as wanted, back in one action. (Recommended. Refines decision 2.)
6. **The job observer keeps running** for a place served by a scale set. (Recommended for increment B.)
7. **Organizations first; personal accounts after L-11.** (Recommended.)
8. **One scale set per runner group and kind.** (Recommended; decision 3, restated.)
9. **The name as the only label**; `runs-on` is one word, the same in every organization, from a fixed table: `running-man-linux-arm64`, `running-man-macos-arm64`, `running-man-linux-arm64-sbx` (agreed by the owner, 2026-12-30), `-vm` for a Proxmox machine (ours, open to change until such a kind exists). (Label lists wait for L-10; decision 4.)
10. **Routing 01 after increment C; no heartbeat for a scale-set place.** (Recommended; decision 7. Its signal is "listening and a slot free"; the backlog is not exact.)
11. **An account maximum from 1 to 64, none by default.** (Recommended; decision 8. Built in slice B2 as recommended; it holds back the account's scale sets and counts its standing runners, and does not stop standing runners.)
12. **A turn at a busy pool** *(new, raised by building slice B2; research.md R26.3)*. The rule decided above shares slots that are **free**. When a job ends, GitHub gives the same scale set its next queued job in the same instant, because the capacity reported is never below the runners a scale set has; that job is then "already assigned" and is started first. So an organization that always has a job queued keeps its slot, and one without a runner waits until that queue is empty. Three ways: (a) accept it — built, the default, no job ever sits assigned without a slot; (b) `SCALE_SET_YIELD=in_turn` — built, off: such a job gives way once to each organization not served since; nobody is starved, but the job that gives way sits assigned, and past five minutes that costs one of its three assignments and leans on two behaviours not measured; (c) report a capacity below the live runners shortly before a turn should end — not built, and against the rule that the capacity is never below what lives. (Recommended: (a) until checks S-05, S-06 and S-08 of docs/scale-sets.md have been made against GitHub; then (b) if they come out well.)
