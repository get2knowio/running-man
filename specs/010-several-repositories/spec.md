# Feature Specification: Several Repositories Across Several Accounts — One Dashboard, One Pool of Hosts

**Feature Branch**: `claude/several-repositories` (feature directory `010-several-repositories`)

**Created**: 2026-12-27

**Status**: Revised to the owner's decisions of 2026-12-27; increment A is built as release 0.7.0 (live validation pending)

**Input**: The owner's need, in their words and situation (2026-12-27, relayed by the coordinating session; issue #48 "Serve several repositories or an organization with one runner pool" is the standing record of the gap):

- "but we'll need to support multiple apps in this approach, right? One per org?" — said after choosing to keep GitHub Apps **private**: one App owned by each account (a personal account, and an organization), because making one App public in order to install it on a second account means anyone can install it. Today Running Man stores exactly one App and serves exactly one connected repository; re-creating the App under the organization dropped the personal account's App and its repository.
- They paused bringing their lab into service "until we can fix the single app issue".
- The goal: one Running Man instance — one dashboard, one pool of hosts (a Mac offering Linux ARM64 in containers, a Linux x64 virtual machine, later several mini PCs) — serves several repositories across several accounts: first two or three private repositories in one organization plus one in a personal account, to stop paid-runner overages. Jobs ask for a custom label (hosts share an extra label).
- On record from earlier features: nothing per-repository is installed on hosts; "the dashboard just manages whatever has registered with it"; spend and savings reporting matters most, then availability.

## Overview

Running Man 0.6.1 has a pool of hosts (008) but still exactly **one GitHub App** and **one connected repository**. Every runner is registered, before any job exists, for that one repository. This feature removes both "ones".

**Three new things, in the operator's terms.**

- **A GitHub App per account.** Running Man keeps any number of GitHub Apps, each private to the account that owns it, each with its own key kept exactly as the one key is kept today. Adding an App never replaces another.
- **Served repositories.** The operator ticks the private repositories whose jobs the pool may take, across every account an App is installed on. Adding one is a few clicks; nothing is done on any host.
- **Targets.** A runner must be registered somewhere before a job exists. A *target* is that somewhere, and Running Man makes targets itself from the served repositories:
  - for an **organization**: one runner group in that organization, created by Running Man, open to exactly the served repositories of that organization and never to a public one. One idle runner there serves every one of those repositories;
  - for a **personal account** (GitHub has no account-level runners for a person): one target per served repository, registered at repository level as today.

**How the pool is shared.** Each host and offering keeps the capacity, maximum, Drain, Resume, holds and recovery of 003, 004 and 008, unchanged. What is new is that a host offering's capacity is **one pool allocated across however many targets are served** — it belongs to no single account. The rule is *by demand, with a small standing minimum*: every target keeps at least one idle runner waiting wherever capacity allows, so its first job starts at once; every other slot follows demand — it is registered for whichever target has jobs waiting, as the job observer sees them. The operator may set a minimum and a maximum per target. Moving a slot means withdrawing an **idle** runner of one target and registering a new one for another; a busy runner is never touched.

**What the operator sees.** A list of targets with, for each: its account and repositories, whether it can take a job now and why not, its runners (idle, busy, its minimum and maximum), what it saved this month, and how much of GitHub's request allowance its installation has left. Savings are shown **per repository, per account and in total**.

**What stays as it is.** Hosts, pairing, the worker and its protocol: a 0.6.x worker works unchanged and is never told which repository a runner is for. The server still never talks to a container engine. Long-lived GitHub credentials stay on the server; the one-job runner configuration is never stored, logged or put on a command line. Running Man still does not choose a runner for a job: GitHub does. Public repositories are still never served.

**Delivered in three increments, each releasable alone** (the former increment C, "idle capacity follows waiting jobs", is part of A by the owner's decision of 2026-12-27; the letters are kept so that references stay valid):

| | Increment | What it gives |
| --- | --- | --- |
| **A** | Several Apps, several served repositories, one pool of capacity allocated by demand with a standing minimum, savings per repository and account | The lab goes into service: repositories of one organization and a personal-account repository, one pool. Stories 1–7 and 9. Release 0.7.0. |
| **B** | The cloud switch, budgets, reported spend and the heartbeat for every served repository and account | Spend against budget is complete across accounts. Story 8. |
| **D** | Narrowing | A target limited to chosen hosts; one repository of an organization as a target of its own; an organization-wide switch variable. Story 10. |

**The first four decisions were taken by the owner on 2026-12-27** (see Clarifications and "Decisions"); the remaining four follow the recommendation and stay the owner's to reverse.

**State of what this builds on.** Release 0.6.1 is on `main` (features 002, 003, 004, 006, 008 increment A; stored-data change 8). Feature 009 (host setup) is an unmerged design on another branch. Most live checks of earlier features are still pending. Nothing in this document was tried against GitHub.

## Clarifications

### Session 2026-12-27

The first seven entries are **owner decisions or statements**, recorded in the owner's words. Every other entry was answered **unattended**: the most defensible option was chosen. Those are **assumptions made for this draft, not owner decisions**, and each can be reversed by the owner.

- Q: One GitHub App or several? → A: "but we'll need to support multiple apps in this approach, right? One per org?" Yes. Apps stay private, one owned by each account; Running Man keeps any number of them and never drops one to add another (**owner decision**, 2026-12-27; the reason on record: a public App can be installed by anyone).
- Q: What must the first deliverable make possible? → A: The owner paused bringing the lab into service "until we can fix the single app issue". Increment A is therefore accepted when one instance serves repositories of one organization and a repository of a personal account at once (**owner statement**, 2026-12-27; fixes the scope of increment A).
- Q: What may this cost on the hosts, and what matters most on the dashboard? → A: Nothing per-repository is installed on a host; "the dashboard just manages whatever has registered with it"; spend and savings reporting first, then availability (**owner preferences on record**, 2026-12-26 and 2026-12-27; they set the order of increments B and C).
- Q: Where are runners registered for an organization? → A: "Yes to the runner group." Organization-level registration into a runner group Running Man creates and restricts to the served repositories; personal accounts stay repository-level (**owner decision**, 2026-12-27; former open decision 1).
- Q: How is capacity shared between accounts? → A: "Include lending in the first increment, although I don't consider it 'lending' -- worker capacity can be grouped and allocated to N number of orgs." And earlier: "Runners should not be limited to just a single org". The vocabulary of fixed shares and lending is dropped. A host offering's capacity is one pool allocated across the served targets. The chosen rule is *by demand with a small standing minimum*: each target keeps at least one idle runner wherever capacity allows; all remaining capacity follows queued jobs as the job observer sees them; an optional minimum and maximum per target; a slot moves only by withdrawing an idle runner and registering another; anti-thrash rules and round-robin fairness by oldest waiting job. It is in the first increment; the former increment C disappears (**owner decision**, 2026-12-27; former open decision 4).
- Q: Add the permission to the existing organization App, or create a narrower one? → A: Add the organization permission "Self-hosted runners: Read and write" to the **existing** organization-owned App, as an optional permission group with the same notice and read-back as other added permissions. The App is not re-created. Removing repository "Administration" from it later is a recorded follow-up (**owner decision**, 2026-12-27; former open decision 2).
- Q: May a public repository be served? → A: "Decide later." Built as **never served**: only private repositories can be ticked, the group is created with public repositories not allowed, and a served repository that becomes public is stopped with a clear notice. An override is recorded as deferred work (**owner decision**, 2026-12-27; former open decision 3).
- Q: (superseded draft answer) Where are runners registered when several repositories are served? → A: Mixed. For an organization: at organization level, into a runner group Running Man creates, open to selected repositories only. For a personal account: at repository level, one target per repository. Research R2 compares the three models (assumption; **open decision 1**).
- Q: Which repositories may an organization's runners reach? → A: Exactly the served repositories of that organization, which the operator ticked, each private. The group is created closed (`selected`, public repositories not allowed); Running Man re-reads it and, when it finds it changed by someone else, stops registering there, withdraws the idle runners and says so — it does not silently rewrite it (assumption).
- Q: What does "desired" mean per target? → A: Nothing is set per target and host. The operator sets, as today, how many runners each host's offering should hold; how those are allocated between targets follows from demand and the targets' minimum and maximum, and is shown, not entered. The minimum and maximum apply per host offering (assumption).
- Q: Which labels do runners of different targets carry? → A: The same. A runner's labels come from its host's measurement, the host's own label and the host's extra labels, whatever target it is registered for. The target, not a label, decides which repositories can reach it (assumption).
- Q: Does the worker learn the target? → A: No. The server mints the one-job configuration for the target and hands it to the claiming worker as today; nothing else about the target crosses the worker interface. The minimum worker version does not change (assumption).
- Q: What happens to the cloud switch, the budgets and the heartbeat in increment A? → A: They keep acting on one repository, now called the *primary repository*, chosen among the served ones — the connected repository of 0.6.x after an upgrade. Job observation and savings cover every served repository from increment A. Increment B makes the switch, budgets, reported spend and heartbeat per repository and per account (assumption; **open decision 5**).
- Q: What does an upgrade do? → A: The one App becomes the first of several, with its key moved as it is; the connected repository becomes one served repository with a repository-level target and the primary repository. No host is re-paired, nothing is started or stopped by the upgrade, nothing is written to GitHub (assumption).
- Q: Are there ceilings? → A: The data and rules have no fixed count. This release is tested to 8 Apps, 16 targets and 50 served repositories, and refuses more with a clear reason (assumption).
- Q: Which App serves a repository when two stored Apps can reach it? → A: A repository is served through exactly one installation: the first one the operator served it through. Serving it through another is refused until it is removed from the first (assumption).

## User Scenarios & Testing *(mandatory)*

Stories 1 to 7 and 9 are **increment A**, a complete release on its own. Story 8 is increment B, story 10 increment D.

### User Story 1 - Keep a GitHub App for each account (Priority: P1, increment A)

The operator adds a GitHub App for a second account from Settings, naming the organization that is to own it or leaving the field empty for their own account. The first App, its installation and its repositories stay exactly as they were. Each App is listed with its owner, whether it was created private, its installations and what each has granted. An App that nothing uses can be removed, which erases its key here.

**Why this priority**: It is "the single app issue" in the owner's words. Without it the second account cannot be reached at all.

**Independent Test**: With a stand-in for GitHub, create two Apps for two accounts, check that both keys are kept sealed, that each installation is asked with its own App's credentials, that adding the second changed no row of the first, and that removing an App is refused while a target uses it.

**Acceptance Scenarios**:

1. **Given** one App is stored and in use, **When** the operator adds an App for another account, **Then** a second App is stored, the first App's key, installations, targets and runners are unchanged, and nothing was drained or stopped.
2. **Given** two stored Apps, **When** Running Man asks GitHub about an installation, **Then** it uses the credentials of the App that installation belongs to, and an installation of one App is never found through the other.
3. **Given** a stored App, **When** the operator looks at Settings, **Then** the App's owner, its name, whether it was created so that only its owner can install it, its installations and what each has granted against what this release needs are shown — never its key.
4. **Given** an App that a target uses, **When** the operator asks to remove it, **Then** removal is refused naming the targets.
5. **Given** an App that no target uses, **When** the operator removes it, **Then** its key is erased from the stored data, its cached tokens are dropped, and the operator is told that the App itself still exists at GitHub and where to delete it.
6. **Given** an App created so that anyone may install it, **When** it is listed, **Then** a warning says that any account can install it and that an installation is used only after the operator accepts it.
7. **Given** 8 stored Apps, **When** the operator adds another, **Then** it is refused with the tested ceiling as the reason.

---

### User Story 2 - Serve an organization's repositories from one group of runners (Priority: P1, increment A)

The operator ticks two or three private repositories of an organization. Running Man creates one runner group in that organization, open to exactly those repositories, and registers its runners there. A job of any of the ticked repositories that asks for the hosts' labels is taken by an idle runner; a repository that is not ticked cannot reach those runners. Adding or removing a repository later is a tick and a save.

**Why this priority**: It is the central problem: a runner is registered before any job exists, so several repositories can only share an idle runner if it is registered above them.

**Independent Test**: With a stand-in for GitHub that models runner groups, serve two repositories of an organization, check the group that was created (selected repositories, no public repositories, the two members), that runners are registered into it, that a third repository is absent from it, and that a change made to the group outside Running Man stops registration and is shown.

**Acceptance Scenarios**:

1. **Given** an organization whose installation has granted "Self-hosted runners: Read and write", **When** the operator serves the first repository of that organization, **Then** a runner group is created there that only selected repositories can use and that public repositories cannot use, with that repository as its only member, and the target is shown.
2. **Given** an organization target with two served repositories, **When** runners are started, **Then** each is registered in that group at organization level with its host's labels, and one idle runner can take a job of either repository.
3. **Given** an organization target, **When** the operator serves a further repository of that organization, **Then** it is added to the group without draining anything, and a runner already idle can take its jobs.
4. **Given** an organization target, **When** the operator stops serving one of its repositories, **Then** it is removed from the group, no new job of it can reach a runner, and a job of it already running is left to finish.
5. **Given** a repository of the organization that is not served, **When** a job of it asks for the hosts' labels, **Then** no runner of Running Man takes it, and the dashboard lists it nowhere as its own.
6. **Given** an organization target, **When** somebody changes the group in GitHub — opens it to all repositories, allows public repositories, or changes its members — **Then** within two minutes Running Man registers nothing more there, withdraws that target's idle runners, shows what it found against what it expects, and offers one action that puts the group back. Other targets are unaffected.
7. **Given** a served repository that turns public, **When** Running Man next reads the account's repositories, **Then** it is removed from the group and from the served list, with the reason shown and recorded.
8. **Given** an installation that has not granted the organization permission, **When** the operator serves a repository of that organization, **Then** the dashboard says which permission to grant and where, and registers at repository level instead when the installation allows that, saying so on the target.
9. **Given** GitHub refuses to create a runner group (for example the organization's plan does not allow more groups), **When** the operator serves the repository, **Then** nothing is registered in any other group, the repository is served through a repository-level target instead, and the dashboard says that this organization is served repository by repository because its plan refused a runner group.
10. **Given** a runner group with the name Running Man would use that Running Man did not create, **When** the target is set up, **Then** that group is not adopted or changed; another name is used.

---

### User Story 3 - Serve a personal-account repository beside it, from the same pool (Priority: P1, increment A)

The operator also serves a private repository of a personal account, through that account's own App. It becomes a second target. Every host offering's capacity is one pool allocated across the targets: each keeps an idle runner where capacity allows, the rest follows waiting jobs (story 9). Each host's capacity, maximum, Drain, Resume, holds and recovery work as before, on the host as a whole.

**Why this priority**: The owner must keep the personal-account repository while the organization's repositories are served; two targets on one pool is the smallest case of sharing.

**Independent Test**: With stand-ins and a controllable clock, run two organizations and a personal repository on two hosts; check that every target has an idle runner where capacity allows, that a host never holds more runners than its capacity, that draining a host withdraws every target's idle runners, and that a job of one target is never taken by a runner of another.

**Acceptance Scenarios**:

1. **Given** two serving targets and a host offering with capacity 3 and nothing waiting, **When** the pool settles, **Then** the host holds three idle runners, at least one for each target.
2. **Given** two serving targets and a host offering with capacity 1, **When** the pool settles, **Then** the one runner is for the target first in order, and the other target's row says it has no runner on that host; when a job of the other target waits and nothing waits for the first, the slot moves to it.
3. **Given** any minimum, maximum, capacities and changes to them, **When** the pool is sampled, **Then** no host ever holds more runners than its capacity and its maximum, counted over all targets together.
4. **Given** two targets on a host, **When** the operator drains the host, **Then** the idle runners of both targets are withdrawn, busy ones finish, and "drained" is confirmed only when GitHub and the host say nothing of either target is left.
5. **Given** the operator changes a target's minimum or maximum, **When** the pool settles, **Then** only idle runners are withdrawn to follow it; a busy runner is never stopped because of it.
6. **Given** a target is paused by the operator, **When** the pool settles, **Then** its idle runners are withdrawn, its busy runners finish, its slots go to the other targets, and resuming it gives it runners again from free or idle slots only.
7. **Given** a repository of a personal account, **When** it is served, **Then** its runners are registered at repository level and can take jobs of that repository only.
8. **Given** a workflow that asks for the hosts' shared extra label, **When** it is queued in any served repository, **Then** a runner of that repository's target takes it — the same line in every repository.

---

### User Story 4 - See what each repository saved, and the total (Priority: P1, increment A)

The spend view shows, for the chosen month, the jobs and minutes that ran on own runners for each served repository, the amount each would have cost at the comparison rate, a subtotal per account, and the total. Each runner's record says which repository's job it ran.

**Why this priority**: Spend and savings reporting is the owner's first priority; with several repositories a single figure would hide which repository the saving comes from.

**Independent Test**: With stand-ins, run jobs of three repositories on two targets, and check the minutes and the saving per repository, per account, per host and in total; check that a job is attributed by the runner that ran it, never by its labels or its name.

**Acceptance Scenarios**:

1. **Given** jobs of three served repositories ran on own runners this month, **When** the operator opens the spend view, **Then** each repository has its jobs, minutes and saving, each account a subtotal, and the total equals the sum.
2. **Given** a runner registered for an organization, **When** it has taken a job, **Then** its record names the repository of that job; before that it names the organization and says no job yet.
3. **Given** a repository whose observation is behind or began only recently, **When** its figures are shown, **Then** that repository's line says since when it is complete or since when it is behind, and the total is marked incomplete; other repositories' lines are not.
4. **Given** a repository that is no longer served, **When** a past month is viewed, **Then** its figures for that month are still shown, marked as no longer served.
5. **Given** no comparison rate is set, **When** the view is opened, **Then** minutes are shown and the saving reads "set a comparison rate", for every repository alike.
6. **Given** the dashboard's first page, **When** the operator looks at a target, **Then** its saving this month is shown on the target's row and the total on the summary.

---

### User Story 5 - One account's trouble does not stop the others (Priority: P1, increment A)

An App is suspended, an installation is removed, a repository's access is withdrawn, or GitHub limits the requests of one installation. Only the targets that depend on it stop; the others keep their runners and keep starting replacements. The dashboard says which target is affected and what to do. Slots the affected target can no longer use go to the others.

**Why this priority**: With one App and one repository, any failure stopped everything, which was at least simple. With several, a failure that leaks would make the product worse than one instance per repository.

**Independent Test**: With stand-ins, refuse the token of one installation, then limit its requests, then remove one repository from an installation; after each, check that the other target's runners, replacements and records did not change, and that every host still reconciles.

**Acceptance Scenarios**:

1. **Given** two targets on different Apps, **When** GitHub stops issuing tokens for one installation, **Then** that target is shown as unreachable with the reason, nothing new is registered for it, and the other target keeps serving and gets its slots.
2. **Given** a target that became unreachable with idle runners registered, **When** ten minutes have passed without GitHub answering for it, **Then** those runners are stopped on their hosts, their slots are freed, and each is listed as "registration not confirmed removed" with where to check — never silently forgotten.
3. **Given** a target that is unreachable, **When** a host returns after an interruption, **Then** the host is reconciled and serves the other targets; it does not wait for the unreachable target.
4. **Given** one installation is being limited by GitHub, **When** the limit is in force, **Then** only that installation's observation and listings slow down, in the stated order; the other installation's requests are unaffected.
5. **Given** an organization target, **When** access to one of its repositories is removed from the installation, **Then** that repository is shown as no longer reachable, taken out of the group, and the target keeps serving its other repositories.
6. **Given** a target that was unreachable, **When** GitHub answers for it again, **Then** it returns to serving after its group and repositories have been read again, without the operator doing anything.
7. **Given** every target's installation, **When** the operator looks, **Then** the requests left of GitHub's hourly allowance for each are shown with when they were read.

---

### User Story 6 - Upgrade from 0.6.x without re-pairing and without losing anything (Priority: P1, increment A)

An installation of 0.6.0 or 0.6.1 with one App, one connected repository and its paired hosts is upgraded. Afterwards the App is the first in the list, the repository is served and is the primary repository, every host is paired as before, and runners keep running. An existing 0.6.x worker keeps working.

**Why this priority**: The owner's lab is paired and partly set up. An upgrade that costs a re-pairing or a re-created App would repeat the loss that prompted this feature.

**Independent Test**: Open a 0.6.1 database with one App, one repository, two hosts and active runners; migrate; check every row that must be unchanged, the one target that was made, that the first tick starts and stops nothing beyond what 0.6.1 would, and that the stand-in for GitHub recorded no write.

**Acceptance Scenarios**:

1. **Given** a 0.6.1 installation with one App and a connected repository, **When** the server starts after the upgrade, **Then** the App is stored as the first of several with the same key, the repository is served through a repository-level target, and it is the primary repository.
2. **Given** paired hosts with running runners, **When** the upgrade happens, **Then** every host stays paired, no runner is stopped or started because of it, and each active runner belongs to the one target.
3. **Given** the upgrade, **When** GitHub's side is examined, **Then** nothing was written there by it: no group, no registration, no variable.
4. **Given** a 0.6.x worker that is not updated, **When** it polls the upgraded server, **Then** it works as before for every target.
5. **Given** a 0.6.1 installation with an App but no repository, or with no App, **When** it is upgraded, **Then** there is no target, nothing is started, and the dashboard offers to serve a repository.
6. **Given** the upgraded installation's connected repository belongs to an organization, **When** the operator later serves a second repository of that organization, **Then** the dashboard offers to move both to one organization target, says that the first repository's runners will be withdrawn and registered anew, and does it only on confirmation.

---

### User Story 7 - Accept increment A on the real lab, with redacted evidence (Priority: P1, last in increment A)

Increment A is accepted when a fixed list of checks has been run on one instance with two real accounts and at least two hosts, and written up, simulated results kept apart from live ones.

**Why this priority**: The design rests on GitHub behaviour that was read and not tried: that a runner group is the boundary, which plans allow it, and how runners at two levels are listed.

**Independent Test**: The acceptance report exists with every live row pending; the automated suite passes; the evidence scan is clean.

**Acceptance Scenarios**:

1. **Given** two Apps, one organization target with two repositories and one personal-account target, **When** jobs of all three repositories are queued, **Then** each runs on an own runner and each runner's record names the repository.
2. **Given** a private repository of the organization that is not served, **When** a job of it asks for the hosts' labels, **Then** it stays queued and no own runner takes it.
3. **Given** the organization target, **When** its App is suspended in GitHub, **Then** the personal-account target keeps serving, and the reverse.
4. **Given** the run, **When** the spend view is exported, **Then** savings per repository and in total match the jobs that ran.
5. **Given** the write-up, **When** it is scanned, **Then** it contains no credential and no account or repository name that was not meant to be shown.

---

### User Story 8 - The switch, budgets, reported spend and heartbeat for every served repository (Priority: P2, increment B)

Each served repository has its own state of the cloud switch, read and changed as today for the one. The operator can switch one repository, every repository of a target, or all. Reported spend is read for every account, budgets count all of it, and a budget action switches every repository back. The availability heartbeat can be set per repository.

**Why this priority**: Spend against budget is the owner's first priority and is only complete when every account is read; it follows increment A because A already stops the overages and shows the savings.

**Independent Test**: With stand-ins, three repositories on two accounts: switch one, switch all, fail one write in the middle, cross a budget, and check each repository's state, the record, and that a failure for one account marks the total incomplete without hiding the others.

**Acceptance Scenarios**:

1. **Given** three served repositories, **When** the operator opens the cloud panel, **Then** each repository's state is shown as read from GitHub, with the time, and repositories in different states are not summarised as one.
2. **Given** the operator switches all repositories to a destination, **When** one write is refused, **Then** the others are confirmed by a reading each, the refused one is shown as not switched with the reason, and nothing is retried silently.
3. **Given** a budget action of "switch back", **When** the total crosses it, **Then** every repository that is not on own runners is switched back, each confirmed by a reading, and a repository that could not be is shown as overdue.
4. **Given** two accounts, **When** reported spend is read, **Then** each account's figure is shown with its source and time, the total is their sum, and an account that could not be read marks the total incomplete.
5. **Given** a heartbeat set for two repositories, **When** only one target has an idle runner, **Then** only that target's repositories are dispatched to.

---

### User Story 9 - Capacity follows waiting jobs (Priority: P1, increment A)

When a target has jobs waiting that a host offering could run and too few idle runners for them, free slots are registered for it; when there is no free slot, an idle runner of a target that has nothing waiting (and more than its minimum) is withdrawn and one is registered for the waiting target. When the first target's own jobs arrive, slots come back the same way. No busy runner is ever stopped for this.

**Why this priority**: The owner's words: "worker capacity can be grouped and allocated to N number of orgs". It matters most where capacity is scarce (the one ARM64 host).

**Independent Test**: With stand-ins and a controllable clock: two targets, capacity 3, three jobs queued for one and none for the other; check that slots move, that they return when the other has jobs waiting, that the minimum is never taken, and that the host's capacity is never exceeded. The decision itself is a pure function tested by properties.

**Acceptance Scenarios**:

1. **Given** target X has matching jobs waiting and all its runners on a host busy, and target Y there holds idle runners above its minimum with nothing waiting, **When** the next step runs, **Then** an idle runner of Y is withdrawn and, once its slot is free, a runner is registered for X.
2. **Given** slots have moved to X and a matching job of Y is seen waiting, **When** a slot is free or X holds idle runners above its minimum with nothing waiting, **Then** the slot goes to Y.
3. **Given** a target has a minimum of 1, **When** another target has jobs waiting, **Then** its last idle runner is not taken.
4. **Given** GitHub refuses to withdraw the idle runner because a job just took it, **When** the step runs, **Then** nothing is moved and nothing is stopped.
5. **Given** a job waiting whose labels no host offering carries, **When** the step runs, **Then** it moves nothing and is listed as "no host offers this".
6. **Given** two targets both with jobs waiting and too few slots, **When** slots become free, **Then** they are given in turn, the target with the oldest waiting job first.
7. **Given** a slot moved from Y to X, **When** Y has a job waiting moments later, **Then** that slot is not moved straight back within the hysteresis window; Y is served from free slots and from its minimum meanwhile.

---

### User Story 10 - Narrow a target (Priority: P3, increment D)

The operator can limit a target to chosen hosts (a personal repository only on the x64 machine), take one repository of an organization out of the group as a target of its own with its own minimum and maximum, and use an organization-wide switch variable.

**Why this priority**: These refine sharing and trust once several repositories are in service; none is needed to start.

**Independent Test**: With stand-ins: a target limited to one host gets no slot on the other; a repository split out of a group is removed from the group before its own runners are registered.

**Acceptance Scenarios**:

1. **Given** a target limited to one host, **When** the pool settles, **Then** no runner is registered for it on any other host, and its slots there go to the other targets.
2. **Given** an organization target with three repositories, **When** one is made a target of its own, **Then** it leaves the group first, and only then are runners registered for it at repository level.

---

### Edge Cases

- **The same account has two Apps installed** (the one from before and a new one). Each repository is served through one installation; the list of repositories names the App for each, and a second target for the same organization through another App is refused.
- **An organization is renamed, or a repository is renamed or transferred.** Identity is the numeric id GitHub gives; names are refreshed from GitHub. A repository transferred to another account leaves its target: it is removed from the group and shown as moved.
- **The runner group is deleted in GitHub.** The target is held with "group missing"; its runners there are gone with it; "Put back" creates a new group and records its new id. Nothing is registered in any other group meanwhile.
- **Two Running Man instances serve the same organization.** Each uses a group named with its own instance's short id; neither touches the other's group.
- **A target's last repository is removed.** The target is drained and removed; for an organization its group is deleted once GitHub lists no runner in it.
- **A minimum or maximum is changed while a host is out of contact.** Nothing is withdrawn on that host until it is back and reconciled; the new allocation applies then.
- **More targets than a host has slots.** Targets later in order have no standing runner there and say so; a slot still moves to them when they have a job waiting and the holder has none.
- **A runner registered for an organization takes a job between the group being found changed and the runner being withdrawn.** The job is left to finish; it is shown with the repository it came from, flagged when that repository is not a served one.
- **The primary repository stops being served.** The switch and heartbeat show "no primary repository"; nothing is written; the operator picks another.
- **An App's key no longer opens** (the application secret was changed). That App's targets are unreachable with that reason; other Apps are unaffected.
- **GitHub lists a runner in the group that Running Man has no record of.** Shown as unrecognised for that target, with a link; never deleted without the operator.
- **A job of a served repository asks for labels no host carries.** Listed as "no host offers this" with its repository, as in 008.
- **The manifest flow is started for one App and finished in another browser tab for a different one.** The answer is bound to the request that started it; a mismatched answer stores nothing.

## Requirements *(mandatory)*

### Functional Requirements

**Scope and standing rules**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in dependency on any hosting platform. The server MUST NOT contact a container engine. Long-lived GitHub credentials MUST stay on the server. A runner's one-job configuration MUST NOT be stored, logged or put on a command line, whatever target it is for. Architecture MUST be established by measurement.
- **FR-002**: The feature MUST be deliverable as three increments. Increment A (FR-004 to FR-066 and FR-077 to FR-083) MUST be complete, releasable and accepted without any part of B (FR-067 to FR-076) or D (FR-084 to FR-087).
- **FR-003**: Running Man MUST NOT choose a runner for a job, move, re-queue or resubmit a job, or serve a repository that is not private. Nothing per-repository or per-account MUST be installed or configured on a host.

**GitHub Apps** (increment A)

- **FR-004**: Running Man MUST keep any number of GitHub Apps up to a stated ceiling (8), each with its GitHub id, its name, the account that owns it as GitHub reports it, what was asked for when it was created (owner, and whether anyone may install it), and its private key.
- **FR-005**: Each App's private key MUST be protected at rest exactly as the single key is in 0.6.1 (the same sealing, under the same application secret), MUST never appear in a log, a response, an event, an export or an error, and MUST be erased from the stored data when the App is removed.
- **FR-006**: Adding an App MUST NOT change, drain or stop anything of another App. It MUST be possible while runners are running.
- **FR-007**: The operator MUST be able to add an App from Settings, naming the organization that is to own it or leaving that empty for the signed-in GitHub account, as in 0.6.1. The answer GitHub sends back MUST be bound to the request that started it.
- **FR-008**: Every request made with an App's own credentials MUST use the App an installation belongs to; an installation MUST be recorded with its App, and an installation of one App MUST NOT be reachable through another.
- **FR-009**: An installation MUST be used only after the operator accepted it, as in 006. For an App created so that anyone may install it, the dashboard MUST warn that any account can install it.
- **FR-010**: Removing an App MUST be refused while a target uses it, naming the targets. After removal the dashboard MUST say that the App still exists at GitHub and give the address of its settings.
- **FR-011**: Settings MUST list every App with its owner, name, how it was created, its installations (account, kind, selected or all repositories, suspended or not, accepted or not) and, for each installation, what it has granted against what this release needs for the way it is used.
- **FR-012**: What an App is asked to request when it is created MUST follow its owner: for an organization, the organization permission "Self-hosted runners: Read and write" in addition to what 0.6.1 requests; for a personal account, what 0.6.1 requests. For an App that already exists, the organization permission MUST be an optional permission group: the dashboard says where to add it at GitHub, shows it as awaiting approval until the installation has granted it, and reads the grant back before using it. An App MUST NOT have to be re-created to gain it. Both request what job observation and the switch need. An existing App MUST keep working for what it has granted, and the dashboard MUST say exactly what to add for anything it has not.

**Served repositories and targets** (increment A)

- **FR-013**: The operator MUST be able to choose, from the private repositories of every accepted installation, which are served. Serving a repository MUST take no more than: open the list, tick, save. Stopping MUST be the reverse.
- **FR-014**: A repository MUST be served through exactly one installation and belong to exactly one target. A public repository MUST NOT be offered, accepted or kept: only private repositories can be ticked, and a served repository that becomes public MUST be stopped — no further registration, its idle runners withdrawn — with a notice that says why. No override exists in this release.
- **FR-015**: Running Man MUST derive targets from the served repositories: one organization target per organization account whose installation has granted the organization permission, holding every served repository of that organization; one repository target for every other served repository. The operator MUST NOT have to create a target by hand.
- **FR-016**: For an organization target Running Man MUST create a runner group in that organization which only selected repositories can use and which public repositories cannot use, whose members are exactly the target's served repositories. It MUST record the group's id, MUST register runners only into that group, and MUST NOT adopt, change or delete any group it did not create.
- **FR-017**: The group's name MUST include a short identifier of this Running Man instance, so that two instances serving one organization never share a group.
- **FR-018**: Before each registration for an organization target, and at least every 60 seconds while that target has a runner that could take a job, Running Man MUST read the group and its members and compare them with what it expects. On any difference it MUST register nothing more there, withdraw that target's idle runners, record the difference, show it, and offer one operator action that restores the group. It MUST NOT restore it unasked.
- **FR-019**: Changing an organization target's members MUST be done by writing the whole expected member list after reading the current one, and only when the current one equals what Running Man last wrote; otherwise FR-018 applies.
- **FR-020**: Adding a repository to an organization target MUST NOT drain or re-register anything. Removing one MUST take it out of the group at once and MUST leave a job of it that is already running to finish.
- **FR-021**: For a repository target, runners MUST be registered at repository level as in 0.6.1, with the same checks before every registration: the repository exists for the installation, is private, and has not been renamed.
- **FR-022**: Before every registration for an organization target, Running Man MUST have confirmed, by a reading no older than 60 seconds, that every member is still listed for the installation and private. A member that is not MUST be removed from the group and from the served list before anything is registered.
- **FR-023**: When the organization permission is not granted, or GitHub refuses to create a group (for example because the organization's plan does not offer runner groups through the API), Running Man MUST say which, MUST NOT fall back to any other group, and MUST serve the repository through a repository-level target instead when the installation has granted what that needs, saying on the dashboard that this organization is served repository by repository and why.
- **FR-024**: Moving a served repository between a repository target and an organization target MUST be an explicit operator action that says its runners will be withdrawn and registered anew, and MUST withdraw before it registers.
- **FR-025**: Removing a target MUST withdraw its idle runners, let busy ones finish, remove its registrations, and — for an organization target — delete its group only after GitHub lists no runner in it. Its history MUST be kept.
- **FR-026**: The tested ceilings (16 targets, 50 served repositories) MUST be enforced with a clear refusal.

**Capacity: one pool, allocated by demand with a standing minimum** (increment A)

- **FR-027**: Every rule of 003, 004 and 008 MUST hold per host and offering, counted over all targets together: never more runners than capacity and maximum; nothing started on a host until it reported what it holds and was reconciled; interrupted jobs shown and never resubmitted; idle runners withdrawn when a host is out of contact; Drain, Resume, holds and backoff per host and offering.
- **FR-028**: A host offering's capacity MUST be one pool allocated across the serving targets by a pure function of: the capacity and the slots free now; each target's runners there by state (idle, starting, busy); each target's waiting jobs that this offering's labels can serve, with the age of the oldest; each target's minimum and maximum; a stable order; and the recent moves. It MUST return the registrations to add and the idle runners to withdraw, and nothing else.
- **FR-029**: Each target MUST have a minimum (0 to 8, default 1) — the idle runners kept waiting for it on each host offering wherever capacity allows — and an optional maximum (1 to 8) — the most runners it may hold on a host offering. Slots MUST be given in this order: minimums, in turn by the stable order; then waiting jobs, in turn with the target whose job has waited longest first; then what is left, spread in turn so that the pool is always full.
- **FR-030**: A slot MUST move from one target to another only by withdrawing an idle (or not yet available) runner and registering a new one. A busy runner MUST NOT be stopped, withdrawn or counted as movable. A change of minimum, maximum or of which targets are serving MUST withdraw only idle runners.
- **FR-031**: A target that is paused, held, unreachable or being removed MUST NOT count as serving: its idle runners are withdrawn (unreachable: FR-048), its slots go to the others, and it gets runners again from free or movable slots when it serves again.
- **FR-032**: A target with no runner on a host offering MUST be shown as such on the target, with what would give it one (a higher capacity, or a waiting job).
- **FR-033**: Failures of registration or of GitHub for one target MUST delay and hold that target only. Failures of the host, its engine or the runner image MUST hold the host offering, as today, for every target.
- **FR-034**: A host's Drain MUST be confirmed only when, for every target that has runners of that host, GitHub's listing and the host's report both say nothing is left; a target that is unreachable is treated by FR-048.

**Labels** (increment A)

- **FR-035**: A runner's labels MUST NOT depend on its target: the measured operating system, architecture and method, its host's own label and its host's extra labels, as in 008. One `runs-on` line MUST therefore work in every served repository.
- **FR-036**: Which label sets count as "own runners" for a repository's jobs MUST be those of every host offering that is enabled, since any of them may be allocated to that repository's target.

**Observation, savings and what follows from a repository** (increment A)

- **FR-037**: Job observation MUST cover every served repository. Each repository MUST have its own record of since when its figures are complete and since when it is behind.
- **FR-038**: Requests of observation MUST be budgeted per installation, because GitHub limits per installation. Repositories of one installation MUST take turns; under pressure the same order of sacrifice as in 006 MUST apply within that installation; one installation's budget MUST NOT be spent by another.
- **FR-039**: Running Man MUST read, from GitHub's answers, each installation's remaining request allowance, show it per installation, and slow that installation's optional requests when little is left.
- **FR-040**: The runner listing that reconciliation needs MUST cost at most one request per installation per tick, however many targets the installation has; its targets take turns.
- **FR-041**: A job MUST be attributed to an own runner by the runner's identity at GitHub together with its recorded name, within the target that registered it — never by labels or by name alone.
- **FR-042**: A runner registered for an organization MUST record the repository of the job it ran once known. Until then its record MUST name the organization and say that no job is known.
- **FR-043**: The spend view MUST show own-runner jobs, minutes and saving per served repository, a subtotal per account, per host as today, and the total; a repository's incompleteness MUST be shown on its line and mark the total. Figures of a repository no longer served MUST remain for past periods.
- **FR-044**: The cloud switch, budgets, reported spend and the availability heartbeat MUST, in increment A, act on one *primary repository* chosen among the served ones, and the dashboard MUST say so wherever they are shown. Changing the primary repository MUST NOT require draining anything.
- **FR-045**: The heartbeat's question "can a runner take it" MUST consider only runners of the primary repository's target.
- **FR-046**: The availability view MUST list waiting jobs with their repository, and for each say which hosts could take it through that repository's target, or that no host offers what it asks.

**Failure and limits** (increment A)

- **FR-047**: Everything done for a target MUST be fenced: a failure for one target or one installation MUST be recorded and shown for it and MUST NOT stop any step for another target, another installation or any host.
- **FR-048**: When GitHub does not accept the credentials of a target's installation, the target MUST be shown as unreachable with the reason (suspended, removed, key not usable). Nothing MUST be registered for it. Its busy runners are left. Its idle runners MUST be stopped on their hosts ten minutes after GitHub last answered for the target, their slots freed, and each listed as "registration not confirmed removed" until GitHub confirms or the operator dismisses it.
- **FR-049**: A host's reconciliation after an interruption MUST need a fresh listing only from targets that are reachable; an unreachable target MUST NOT keep a host from serving the others.
- **FR-050**: When a target becomes reachable again it MUST return to serving by itself after its group, members and repositories have been read again and found as expected.
- **FR-051**: Being limited by GitHub MUST be told apart from being refused, per installation, and MUST never be treated as a loss of access.

**Dashboard** (increment A)

- **FR-052**: The dashboard MUST show a list of targets, each with: account and kind; its repositories; whether it can take a job now and, if not, one reason and what to do; runners idle, busy and starting; its minimum and maximum; its waiting jobs; its saving this period; its installation's remaining request allowance. The list MUST stay readable with 16 targets.
- **FR-053**: A target's detail MUST show its runners on each host offering, each repository's reachability and observation freshness, and for an organization target the group as last read against what is expected, with the time.
- **FR-054**: Each runner MUST show the target it is registered for and, once known, the repository whose job it ran.
- **FR-055**: Each host's runners MUST show which target each serves.
- **FR-056**: An "add repository" action MUST be reachable from the dashboard's first page and from Settings, and MUST lead through: which account (or add an App for one), which repositories, save.
- **FR-057**: The redacted evidence exports MUST include targets, their kind, minimum, maximum and runners by state, with account and repository names replaced by stable placeholders, and MUST never include a key, a token or a one-job configuration.

**Upgrade and compatibility** (increment A)

- **FR-058**: The upgrade from 0.6.0 or 0.6.1 MUST keep the App with its key as sealed, every installation, the connected repository, every host and its pairing, capacity, runners and records. It MUST create one repository target for the connected repository and make it the primary repository. It MUST start nothing, stop nothing and write nothing to GitHub.
- **FR-059**: After the upgrade, the key MUST exist in one place in the stored data.
- **FR-060**: The worker interface MUST NOT change. A worker of 0.6.0 or 0.6.1 MUST work with the upgraded server for every target, and the minimum worker version MUST NOT be raised by this feature.
- **FR-061**: The stored-data change MUST take the next free number when it is merged, and the feature's first task MUST check the number and the release version before anything is written.

**Records, documents and acceptance** (increment A)

- **FR-062**: Every change to an App, a served repository, a target, a minimum or maximum, a pause and a group restoration MUST be recorded with who did it and when; every hold, release, unreachable and reachable-again with its cause.
- **FR-063**: The guides MUST say: what a target is; that an organization's runners can be reached by every served repository of that organization and by no other; that every served repository is trusted as much as every other on a shared host; which permission each kind of App needs; how to add an App and serve a repository; how capacity is allocated and what "no runner on this host" means.
- **FR-064**: The guides and the dashboard MUST state the limits: one primary repository for the switch, budgets and heartbeat in increment A; public repositories never; the delay with which capacity follows waiting jobs.
- **FR-065**: An acceptance report MUST list the live checks, each **LIVE VALIDATION PENDING** until run, and MUST NOT read accepted while a required check is pending. No simulated row may stand in for a live one.
- **FR-066**: Deferred work MUST be filed as GitHub issues; no inline TODO may be added.

**Increment B — the switch, budgets, reported spend and heartbeat per repository**

- **FR-067**: Each served repository MUST have its own switch state, derived only from a reading of that repository's variable, with its own record, pending change, switch-back time and "changed outside" mark.
- **FR-068**: The operator MUST be able to switch one repository, every repository of a target, or every served repository. Each write MUST be followed by its own reading; a failure for one MUST be shown for that one and MUST NOT undo or hide the others.
- **FR-069**: A switch-back time and a budget action MUST apply to every repository that is not on own runners, each confirmed separately, each overdue separately.
- **FR-070**: Reported spend MUST be read for every account that has a served repository, through that account's installation or a supplied token, shown per account with source and time, and summed; an account that could not be read MUST mark the total incomplete.
- **FR-071**: Budgets MUST count every account. Estimates MUST be built from every served repository's observed jobs.
- **FR-072**: The heartbeat MUST be settable per repository, each dispatching only while a runner of that repository's target can take it, each within its installation's budget.
- **FR-073**: The primary repository MUST disappear as a concept once every repository has its own; an upgrade from increment A MUST carry the primary repository's state over as that repository's.
- **FR-074**: The cloud evidence export MUST be per repository with placeholders.
- **FR-075**: The architecture warning and the "jobs for this destination can now run on a host" warning MUST be evaluated per repository against the hosts its target can use.
- **FR-076**: Nothing in increment B MUST write a variable on a tick, a restart or a setting change, as in 006.

**Capacity follows waiting jobs** (increment A; formerly increment C)

- **FR-077**: Slots free on a host offering MUST be registered for the targets that have matching jobs waiting before they are spread as spare idle runners.
- **FR-078**: A slot MUST NOT be moved when that would leave the target it is taken from with fewer idle runners than its minimum, or with fewer than its own waiting jobs call for.
- **FR-079**: A move MUST be made by withdrawing an idle runner and registering another; when GitHub refuses the withdrawal because a job took the runner, nothing MUST be moved. A slot moved from one target to another MUST NOT be moved back between the same two within the hysteresis window (120 seconds), and no more than two slots MUST be moved per host offering per step.
- **FR-080**: Under contention — more waiting jobs than slots — slots MUST be given in turn, one per target per round, the target with the oldest waiting job first, ties by the stable order.
- **FR-081**: "Matching" MUST mean that the job's labels are all carried by that host offering's runners; a job no host offers MUST move nothing. A waiting job already covered by an idle or starting runner of its target, on any host, MUST NOT count again on another host.
- **FR-082**: The dashboard MUST show, per target, idle and busy runners against its minimum and maximum and its waiting jobs, and state the observation delay that allocation depends on.
- **FR-083**: The allocation MUST converge: with unchanged inputs, applying its result and deciding again MUST reach a state in which it adds and withdraws nothing, and MUST never withdraw a runner it would add again for the same target.

**Increment D — narrowing**

- **FR-084**: A target MUST be limitable to chosen hosts; on other hosts it has no part.
- **FR-085**: A repository of an organization MUST be servable as a target of its own, leaving the group before anything is registered for it.
- **FR-086**: An organization-wide switch variable MUST be usable where the installation has granted the organization permission for variables, with a repository's own variable taking precedence as GitHub defines.
- **FR-087**: A target MUST be able to carry extra labels of its own, registered on its runners in addition to the host's.

### Key Entities

- **GitHub App**: one registration at GitHub owned by one account; its id, name, owner, how it was created, its sealed key. Any number.
- **Installation**: one App installed on one account; belongs to exactly one App; accepted by the operator or not.
- **Served repository**: a private repository the operator chose; reached through one installation; belongs to one target; has its own observation state.
- **Target**: where runners are registered: an organization's runner group, or one repository. Has a minimum, an optional maximum, a stable place in the order (used only to break ties), a state, and for an organization the group's id.
- **Runner group**: GitHub's own object in an organization; Running Man creates one per organization target and treats it as the boundary.
- **Allocation**: which target each slot of a host offering is registered for now — decided by demand, minimums and maximums; never entered.
- **Primary repository** (increment A only): the served repository the switch, budgets and heartbeat act on.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After adding a second App, the first App's targets have served jobs without interruption: zero runners stopped, zero re-registrations, zero re-pairings.
- **SC-002**: From an installation with an App already installed, serving a further repository takes at most three actions and under one minute, with nothing done on any host.
- **SC-003**: With one organization target of three repositories and capacity 1 on a host, jobs of all three repositories run there one after another without any change by the operator.
- **SC-004**: Over at least 30 jobs across two targets and two hosts, zero samples show a host above its capacity or maximum.
- **SC-005**: A job of a repository of the same organization that is not served is never taken by an own runner (zero in the acceptance run).
- **SC-006**: Within two minutes of a runner group being changed outside Running Man, nothing new is registered in it and the difference is shown.
- **SC-007**: While one target is unreachable, another target's replacement runners start within the same time as before (no more than 10 seconds slower at the median).
- **SC-008**: An upgrade from 0.6.1 writes nothing to GitHub, re-pairs no host and stops no runner.
- **SC-009**: The saving shown per repository sums to the total, and each differs by no more than one minute per job from the jobs' own durations.
- **SC-010**: With four served repositories on one installation, Running Man's requests to GitHub stay under half of that installation's hourly allowance, as read from GitHub's own headers.
- **SC-011**: A 0.6.1 worker, unchanged, runs a job for each of two targets.
- **SC-012**: No stored row, log line, response or export contains an App key, a token or a one-job configuration (checked by the automated scan and by test).
- **SC-013** (B): A switch of all repositories reports each repository's outcome separately within one minute.
- **SC-014**: A waiting job of a target without an idle runner, on a host where another target holds a movable idle runner, starts within four minutes of being queued.
- **SC-015**: Over a randomised run of the allocation (thousands of states), zero results exceed the capacity, withdraw a busy runner, break a minimum or maximum, or fail to settle.

## Decisions

**Taken by the owner on 2026-12-27** (in the owner's words in Clarifications):

1. **Where runners are registered for an organization** — at organization level, into a runner group Running Man creates and restricts to the served repositories ("yes to the runner group"). Personal accounts stay repository-level. If the organization's plan refuses runner groups through the API, that organization is served by repository-level targets and the dashboard says so.
2. **The permission** — "Self-hosted runners: Read and write" (organization) is added to the existing organization-owned App; the App is not re-created. Removing repository "Administration: Read and write" from it later is a recorded follow-up.
3. **Public repositories** — "decide later": never served in this release; an override is deferred work.
4. **Capacity** — one pool allocated across the served targets, by demand with a small standing minimum; in the first increment. The former increment C is gone.

**Still the owner's to reverse** (the design follows the recommendation):

5. **One primary repository meanwhile.**
   - *Recommended*: until increment B, the switch, budgets, reported spend and heartbeat act on one primary repository, labelled as such; savings are per repository, per account and in total from A.
6. **Trust between repositories on one host.**
   - *Recommended*: accept that jobs of every served repository, of both accounts, run on the same hosts, with the 008 isolation finding now read as "between repositories" and stated on the dashboard. Limiting a target to chosen hosts comes in D.
   - *Alternative*: bring "limit a target to chosen hosts" forward into A. About six more tasks.
7. **Stopping idle runners of an unreachable target after ten minutes.**
   - *Recommended*: yes, so that a suspended App does not hold slots; the risk is one job interrupted if GitHub assigned it in that window and could not tell us. It is shown as possibly interrupted.
   - *Alternative*: leave them until the target is reachable; slots stay taken.
8. **After the upgrade, an older server cannot use the database's App.**
   - *Recommended*: the key is moved, not copied, so it exists once. A 0.6.1 server opening the upgraded database finds no App and starts nothing. Going back means restoring the backup made before the upgrade.
   - *Alternative*: leave a copy in the old place; two copies of a key to erase and to explain.

## Assumptions

- **Release 0.6.1 is the base** (stored-data change 8). Increment A is release 0.7.0 and change 9 (checked against `main` on 2026-12-27: still 0.6.1 and 8).
- **Every served repository is private and trusted**, and trusted as much as every other served repository: jobs of all of them share hosts.
- **GitHub decides which runner gets a job** among those that carry its labels and may be used by its repository. In what order was not established.
- **The owner's organization can create a runner group through the API.** GitHub's documents disagree about which plans can (research R2); the design refuses cleanly and offers repository-level registration when it cannot.
- **A private App can be installed only on the account that owns it** (read in GitHub's documents), which is why there is one App per account.
- **The personal account's former App cannot be recovered**: its key was replaced when the App was re-created under the organization. The owner creates a new App for the personal account; the old registration at GitHub can be deleted there.
- **The runner image stays one setting for all hosts and targets.**
- **Facts about GitHub were read, not tried**, on 2026-12-27, from GitHub's published API description and documentation sources. Each carries its mark in `research.md`, and each unverified one has a row in the acceptance report.

## Out of Scope

- **Public repositories** (an override is deferred work by the owner's "decide later"), and repositories of GitHub Enterprise Server.
- **Enterprise-level runners and runner groups.**
- **Choosing a runner or a host for a job**, priorities between jobs, or re-queuing.
- **A separate runner image per target**, and a minimum or maximum per target *and host* (they apply to every host offering alike).
- **Restricting a runner group to named workflows** (GitHub offers it on some plans; not used here).
- **Webhooks.** Running Man still receives none; everything is read.
- **More than one operator or roles.**
- **Recovering an App whose key was lost.**
