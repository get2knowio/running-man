# Feature Specification: A Pool of Runner Hosts (Any Number of Paired Machines), and the Dashboard's Own Host as One of Them

**Feature Branch**: `claude/local-runner-host` (feature directory `008-runner-host-pool`)

**Created**: 2026-12-26

**Status**: Draft

> **Increment B is retired — the owner's decision, 2026-12-31 (issue #147).** The built-in local host, a worker shipped inside the server's deployment, will not be built. The reason: jobs never run on the machine that holds the GitHub credentials; workers are always separate paired hosts, and since 0.8.0 adding one is a single command. Everything this document says about increment B (user stories 6 to 10, FR-047 to FR-060, the local-host contract, acceptance report B) is kept as the record of a design and describes nothing that exists or is planned. Increment A, the pool, is built and is not affected.

**Input**: User description (the Notion spec queue row "Running Man — Hosts 01 — Use the dashboard's own host as a second runner host", status Draft): "In get2knowio/running-man, let the machine that runs the dashboard also run jobs, so I can use my paired Mac and the spare capacity on my server at the same time. I want to switch this on in the dashboard, with no second program to install by hand and no pairing command to copy. Keep Running Man a standalone Dockerized app; Hola is one optional place to deploy it, handled by configuration and docs. Make a pool of more than one runner host. Today there is one paired Mac. Allow the paired Mac and one built-in local host together, each with its own name, its own deployment label, its own capacity, its own Drain and Resume, and its own maximum. Show each host's runners and state separately, and keep every rule from capacity control and recovery true per host: never more runners than a host's capacity, nothing started on a host until it has reported what it really holds, interrupted jobs shown and never resubmitted, withdrawal of idle runners when a host is out of contact. Keep the server process itself away from any container engine. Ship the local host as a separate built-in worker that speaks the same protocol as the Mac worker and is the only part with engine access. The operator enables it in the dashboard; it is paired automatically and can be disabled and removed there, leaving nothing behind. Decide how it reaches an engine by confirming what the deployment actually offers (for Hola, confirm the platform's real contract before choosing between a nested engine and anything else) and document the standalone Compose form too. A job container must never get the engine socket, the server's data, the app secret, the GitHub App key, or a route to the server's internal addresses. Long-lived GitHub credentials stay in the server; the one-job runner configuration is never stored, logged or put on a command line. Establish the local host's architecture by measurement, never from a label or a name. Offer what it can run natively: Linux x64 on an x64 server, Linux ARM64 on an ARM64 server. Register runners with labels that match the measurement, plus the host's own deployment label, so a workflow chooses the Mac, the server, or either by label. Refuse emulated images with a useful reason, as for the Mac. The local host shares its machine with the dashboard and with other applications. Set its maximum in the dashboard, since there is no owner at a terminal. Give every runner on it a CPU and memory limit, show what the host measured as available, and refuse a capacity that the measured resources cannot carry. Measure whether its runners can reach each other and warn when they can, as on the Mac. Limit this to workflows I trust and say plainly on the dashboard that jobs on the local host run next to the server that holds the GitHub credentials. Accept when, on one deployment, the Mac and the local host are both in the pool; a job labelled for the server runs there and reports the server's measured architecture; a job labelled for the Mac runs on the Mac; two jobs run at once, one on each; draining one host leaves the other serving; restarting the server leaves a job on the Mac untouched and handles a job on the local host as the recovery rules say; disabling the local host removes its runners, registrations and containers; and a runner on the local host cannot read the server's data or reach its engine. Capture redacted evidence and mark live checks pending until run. Leave macOS jobs, more than one remote host, and automatic choice of host by load out of this step."

**Owner's additions** (2026-12-26, typed after the prompt and relayed by the coordinating session; they take precedence over the prompt where they differ):

1. "We definitely need to support multiple runners/workers" — the pool is for any number of paired hosts, not "the Mac plus one". The prompt's "leave more than one remote host out of this step" is withdrawn.
2. "Where one may be a Mac, and that Mac may support both docker (Linux) and macOS, and another may just support docker" — a host is not one kind of runner; it offers a set.
3. "So the dashboard just manages whatever has registered with it" — the guiding principle of this feature.

## Overview

Running Man today knows exactly one runner host: one paired Mac that runs Linux ARM64 jobs in containers. This feature replaces "the host" with **a pool of hosts**, and then lets the machine that runs the dashboard be one of them.

**The guiding principle** (the owner's words): *the dashboard just manages whatever has registered with it.* The server holds no list of hosts and no kinds of host. A host exists because a worker was paired; what that host offers is what its worker measured and reported, and reports again when it changes; the dashboard shows and manages exactly that. Nothing about what a host *is* comes from its name or its label.

"Registered" is not open enrolment. A host registers only by being **paired by a signed-in operator**: a single-use pairing command, a credential of its own, revocable at any time — exactly as the one Mac is paired today. Nothing that can merely reach the worker interface can add itself. The built-in local host is the single case paired without a copied command, and only at the moment an operator enables it.

It is delivered as **two increments**, and the first ships without the second:

- **Increment A — the pool.** Any number of paired machines (several Macs, Linux machines), each a host with its own name, deployment label, measured offerings, capacity, maximum, Drain and Resume, recovery state and record. Every rule of capacity control (003) and recovery (004) holds per host. Runners carry labels that follow from measurement, so a workflow asks for one host, for a kind of runner wherever it is offered, or for any. Linux x64 appears beside Linux ARM64, because a host offers what it measures. A Linux build of the worker makes a Linux machine pairable. The cloud switch, savings and availability of 0.5.0 learn that "own runners" is several label sets.
- **Increment B — the built-in local host.** A worker shipped inside the same deployment as the server, as a separate service that is the only part with access to a container engine — an engine of its own, never the one that runs the server. The operator enables it in the dashboard; it pairs itself; from then on it is a host like any other, plus what sharing a machine with the server demands: a maximum set in the dashboard, a CPU and memory limit on every runner, a capacity the measured resources can carry, and measured proof — re-measured, and gating — that a job container cannot reach the engine, the server's data and secrets, or the server's internal addresses.

**A host offers a set.** Each host reports its *offerings* — an operating system, an architecture and an execution method, each established by measurement on that host. A Mac may offer Linux ARM64 in a container and, once feature 005 exists, macOS ARM64 in a virtual machine; a Linux machine offers Linux in a container at the architecture it measures. This feature gives offerings their place in the stored data, the worker interface, the planner and the dashboard, and implements two of them: Linux ARM64 and Linux x64 in a container. **macOS execution is not implemented here**; it remains feature 005, which then adds one offering to a Mac host without changing the host model again.

**What Running Man still does not do.** It does not choose a host for a job. GitHub hands a job to any idle runner that carries every label the job asks for; when two hosts both qualify, which one gets the job is GitHub's choice. Running Man never moves, re-queues or resubmits a job.

**Three decisions are the owner's and are not yet taken.** This spec designs for the most defensible answer to each and says what the alternatives cost (see "Open decisions for the owner"): rewording the hard rule about container engines; introducing Linux x64 runners; and letting jobs run on the machine that holds the GitHub credentials. Increment A depends only on the second. Increment B depends on all three.

Running Man remains a standalone Dockerized application. Nothing in the product names Hola; the built-in host is described in terms of what a deployment provides, and Hola is one documented recipe.

**State of what this builds on.** Release 0.5.0 is on `main` (features 002, 003, 004, 006; stored-data change 6). Most live checks of 003, 004 and 006 are still pending. Feature 005 (macOS jobs) exists on paper only. Feature 007 (the worker as a menu bar app, with the worker's engine rewritten) is a draft on another branch. See Assumptions for the order.

## Clarifications

### Session 2026-12-26

The first three entries are **owner decisions**, recorded in the owner's words. Every other entry was answered **unattended**: the owner was not available, so the most defensible option was chosen. Those are **assumptions made for this draft, not owner decisions**, and each can be reversed by the owner.

- Q: How many hosts, and of what kind? → A: "We definitely need to support multiple runners/workers." Any number of paired remote hosts — several Macs, other Linux machines — plus at most one built-in local host. Pairing, capacity, Drain and Resume, the maximum, the launch gate, reconciliation, holds, revocation, labels, the dashboard, evidence and the 0.5.0 cloud switch, savings and availability are all per host with no fixed count (**owner decision**, 2026-12-26; overrides the prompt's "leave more than one remote host out").
- Q: Is a host one kind of runner? → A: "Where one may be a Mac, and that Mac may support both docker (Linux) and macOS, and another may just support docker." A host offers a set of offerings, each established by measurement on that host. This feature does not implement macOS execution but leaves its place (**owner decision**, 2026-12-26).
- Q: What is the model? → A: "So the dashboard just manages whatever has registered with it." The server holds no fixed list or kinds of hosts; a host exists because a worker paired; what it offers is what it measured and reported (**owner decision**, 2026-12-26; the guiding principle).
- Q: Does "registered" mean anything that reaches the worker interface may add itself? → A: No. Registered means paired by a signed-in operator with a single-use pairing command, holding a per-host credential that can be revoked. The built-in host is the only host paired without a copied command, and only when an operator enables it (assumption; stated so that the principle is not read as open enrolment).
- Q: Is this one delivery or two? → A: Two increments. A — the pool of paired hosts, accepted with two paired hosts. B — the built-in local host and its engine access, which carries the open security decisions. Stories, requirements and tasks are arranged so that A ships without B (assumption, following the coordinating session's request).
- Q: Is capacity per host or per offering? → A: Both, with distinct roles. The operator's *desired state* — on or off, how many, Drain and Resume, and any hold — is kept per offering of a host. The host has one *total maximum* that all its offerings share, and an offering may have a *maximum of its own* that the host reports (for example a licence limit on virtual machines). "Drain" and "Resume" on a host act on all its offerings; where a host has more than one offering, each can also be drained on its own. In this feature every host has one implemented offering, so the two levels look like one (assumption).
- Q: What happens when a host stops reporting an offering? → A: The offering is shown as "no longer offered" with the time; nothing new is started for it; its idle runners are withdrawn; a busy runner is left to finish and is never interrupted by the server; the operator's desired state for it is kept and applies again if the host reports the offering once more, after a fresh check (assumption).
- Q: Which labels does a runner carry? → A: `self-hosted`; the measured operating system (`linux`; later `macOS`); the measured architecture (`ARM64` or `X64`); the execution method (`docker-container`; later the virtual-machine method); and its host's deployment label. A job matches a runner when the runner carries every label the job asks for, so existing workflows that name the four labels of 0.5.0 keep working (assumption).
- Q: How does the built-in worker reach a container engine? → A: Through an engine of its own that runs nested inside the deployment (a separate privileged service), never through the engine that runs the server. The worker refuses to act on an engine that holds containers it did not make. This is what the Hola platform's rules permit — the host's engine socket is refused there, a declared privileged sidecar is allowed after the administrator's consent — and the standalone Compose form uses the same shape so that one form is tested. Research R1 gives the alternatives and what each costs (assumption; open decision 3).
- Q: How is the built-in worker paired without a command? → A: The deployment gives the server and the built-in worker one enrolment secret. The worker offers itself to the server over the deployment's internal network, proving it holds the secret and reporting what it measured; the server answers with a host credential exactly once, and only while an operator has enabled the local host and no built-in host exists. The secret alone never pairs anything (assumption).
- Q: What does "switch this on in the dashboard" mean when the deployment has no built-in worker? → A: The dashboard cannot create one: the server has no engine and no access to the platform it runs on, by rule. A deployment includes the built-in worker and its engine as an optional part chosen once when it is installed (a Compose profile; on Hola a checkbox with a consent for the privileged service). Where that part is absent the dashboard says so and says what to change. Once present, enabling, capacity, Drain, Resume, disabling and removing are all done in the dashboard (assumption; stated as a limit of the prompt).
- Q: Which worker runs on Linux? → A: Today's worker, built for Linux with a Linux platform layer, for both a paired Linux machine and the built-in host. The rewritten engine of feature 007 is designed to be cross-platform but is a draft; when it lands it takes over the same interface. The choice is invisible to the server (assumption; research R2).
- Q: Is there a ceiling on the number of hosts? → A: The data and rules have no fixed count. A stated ceiling of 16 hosts not revoked is enforced with a clear refusal, as the number this release is tested to; raising it is a constant, not a redesign (assumption).
- Q: Which isolation findings stop the built-in host, and which only warn? → A: A runner able to reach another runner is a warning, as on the Mac. A runner able to reach the engine's control interface, the server's internal address, or the host's private networks — or a measurement that could not be completed — stops the built-in host from starting runners until a measurement shows otherwise (assumption).

### Session 2026-12-27

- Q: How do two hosts serve one workflow label? → A: The owner wants to go "straight to running man, with lab runner support": a second paired host — a Linux server, probably x64 — serving the **same** workflow label as the Mac, so that a job whose workflow asks for one custom label (for example `runs-on: [self-hosted, team-ci]`) is taken by whichever host has an idle runner. Until now each host had one deployment label, unique among hosts, and a workflow could otherwise name a kind only by operating system and architecture; such a job could reach one host only. Each host therefore keeps its unique deployment label and gains zero or more **extra labels**, which several hosts may share (**owner decision**, 2026-12-27; brings "extra labels per host" in from the deferred list — FR-071 to FR-076).
- Q: What may an extra label be? → A: What a deployment label may be in form, at most eight per host, none twice. Not a label Running Man assigns itself, in any letter case; not a name of GitHub's own runners (`ubuntu-…`, `macos-…`, `windows-…`); not a label of any cloud destination; and never the deployment label of any host, so that "this host only" stays exact (assumption, following the owner's decision).
- Q: When may extra labels change? → A: Only while every offering of that host is drained, exactly as its deployment label: a runner is registered with its labels when it is created and keeps them (assumption; the existing rule, applied unchanged).
- Q: Two hosts of different architectures share an extra label — who takes the job? → A: GitHub gives it to any idle runner that carries every label the job names, of either architecture; Running Man does not choose and does not predict. The dashboard warns on each such host, and the documents say that the job must not depend on the architecture, or must name it too, or must check `RUNNER_ARCH` (assumption; the same rule as FR-035, said where it bites).
- Q: Does this need a further migration? → A: No. Migration 7 has never been released — 0.6.0 is unreleased and `main` is at schema 6 — so the column is part of migration 7. A 0.5.x database upgrades with no extra labels on any host (assumption).

## User Scenarios & Testing *(mandatory)*

Stories 1 to 5 are **increment A**. Stories 6 to 10 are **increment B**. Increment A is a complete release on its own.

### User Story 1 - Pair more than one host, and manage whatever has registered (Priority: P1, increment A)

The operator pairs a second machine the same way the first was paired — a single-use command run on that machine — giving it a name and a deployment label. The dashboard shows one card per host with what that host measured and reported, its runners, and its own controls. With nothing paired, the dashboard says that nothing has registered yet.

**Why this priority**: Everything else in this feature is "per host". Without more than one host there is no pool.

**Independent Test**: With stand-ins for GitHub and for two workers, pair two hosts, check that each appears with its own name, label, measured facts and runners, that the same machine cannot be paired twice, and that an upgraded installation still shows its one Mac unchanged.

**Acceptance Scenarios**:

1. **Given** no host is paired, **When** the operator opens the dashboard, **Then** it says nothing has registered yet and offers to pair a host.
2. **Given** one host is paired, **When** the operator asks to pair another, **Then** a single-use pairing command is issued with a name and deployment label the operator may change, and the first host is not affected.
3. **Given** the command is run on a second machine, **When** its worker pairs, **Then** a second host card appears with that host's name, label, measured operating system and architecture, offerings, contact state and worker version — all as reported by that machine.
4. **Given** a machine that is already paired, **When** a pairing command is run on it again, **Then** pairing is refused with the name under which it is paired.
5. **Given** a label already used by another host, or one of the labels Running Man reserves, **When** the operator chooses it, **Then** it is refused with the reason.
6. **Given** an installation upgraded from 0.5.0 with one paired Mac, **When** the server starts, **Then** that Mac is a host in the pool with the name and label it had, nothing is started or stopped because of the upgrade, and nothing is written to GitHub.
7. **Given** anything that can reach the worker interface without a valid pairing command or host credential, **When** it tries to add itself, **Then** it is refused and recorded.

---

### User Story 2 - Every capacity and recovery rule holds for each host on its own (Priority: P1, increment A)

Each host has its own capacity, maximum, Drain and Resume. A host that is drained, held, asleep, out of contact or revoked changes nothing for the others. The rules of 003 and 004 are true of each host separately: never more runners than its capacity; nothing started on it until it has reported what it really holds; interrupted jobs shown and never resubmitted; idle runners withdrawn when it is out of contact.

**Why this priority**: These rules are why the single-host product can be trusted. A pool in which one host's trouble leaks into another would be worse than one host.

**Independent Test**: With stand-ins and a controllable clock, run two hosts through drain, loss of contact, a server restart, a hold and revocation, one at a time, and after each step compare each host's runners with its capacity and check that the other host's runners, state and records did not change.

**Acceptance Scenarios**:

1. **Given** two hosts each with a capacity, **When** both are serving, **Then** neither ever has more runners than its own capacity and its own maximum, counted separately.
2. **Given** two hosts serving, **When** the operator drains one, **Then** its idle runners are withdrawn and its busy runner finishes, and the other host keeps its runners and keeps starting replacements.
3. **Given** two hosts serving, **When** one goes out of contact, **Then** its idle runners are withdrawn after the same interval as today, its busy runner is shown as last known, and the other host is unaffected.
4. **Given** the server restarts, **When** it is running again, **Then** nothing is started on any host until that host has reported what it holds and been reconciled — each host on its own, so that one host being away does not hold back another.
5. **Given** a job on one host is interrupted, **When** the operator looks, **Then** the job is shown as interrupted with the host and the cause, with a link to it, and nothing is resubmitted, on that host or any other.
6. **Given** one host is held (for example its runner image cannot be verified there), **When** the operator looks, **Then** the hold is shown on that host only and the other hosts keep serving.
7. **Given** two paired hosts, **When** the operator unpairs or revokes one, **Then** its registrations are removed as today and the other host stays paired and serving.
8. **Given** a setting that applies to every host (the connected repository, the runner image), **When** the operator changes it, **Then** the change is refused until every host is drained, and the refusal names the hosts that are not.

---

### User Story 3 - A host offers what it measures, and a workflow asks for it by label (Priority: P1, increment A)

Each host reports its offerings — operating system, architecture, execution method — from measurements made on that host. A runner's labels follow from the offering it was started for, plus its host's deployment label. A workflow can ask for one named host, for a kind of runner wherever it is offered, or for any. A Linux machine can be paired because the worker exists for Linux; an x64 machine offers Linux x64. Whatever would need emulation is refused with a useful reason, as on the Mac.

**Why this priority**: Labels are the only way a job reaches a host. If they did not follow from measurement, a job would run on the wrong architecture and the product's central promise would break.

**Independent Test**: With stand-ins reporting different measurements, check the offerings shown, the labels each runner is registered with, and the refusal of every combination that would need emulation; build the worker for Linux and run its checks against a stand-in engine.

**Acceptance Scenarios**:

1. **Given** a host whose measurements show a native ARM64 Linux engine, **When** a runner is started there, **Then** it is registered with `self-hosted`, `linux`, `ARM64`, `docker-container` and the host's deployment label.
2. **Given** a host whose measurements show a native x64 Linux engine, **When** a runner is started there, **Then** it is registered with `self-hosted`, `linux`, `X64`, `docker-container` and the host's deployment label — and its job, asked what it runs on, measures x64.
3. **Given** a runner image that has no build for a host's measured architecture, or an engine that would emulate, **When** the host is checked, **Then** nothing is started there and the reason names what was measured and what would fix it.
4. **Given** a workflow that asks for one host's deployment label, **When** its job is queued, **Then** only that host's runners can take it.
5. **Given** a workflow that asks for `self-hosted`, `linux`, `ARM64`, **When** two hosts offer that, **Then** either may take the job, and the dashboard and the guide say that GitHub chooses which.
6. **Given** a host reports an offering this release cannot run (for example macOS in a virtual machine), **When** the operator looks at the host, **Then** the offering is listed as reported but not supported by this release, and nothing is started for it.
7. **Given** a host stops reporting an offering it had, **When** the next report arrives, **Then** the offering is shown as no longer offered, its idle runners are withdrawn, a busy runner is left to finish, and nothing new is started for it.
8. **Given** an existing workflow that names the four labels of 0.5.0, **When** the installation is upgraded, **Then** its jobs run on the same Mac as before.
9. **Given** a Mac and a Linux x64 server that are both drained, **When** an operator gives each the extra label `team-ci` and resumes them, **Then** every runner of either is registered with its five labels and `team-ci`, and each host's card says how a workflow asks for "any host with `team-ci`".
10. **Given** those two hosts, each with an idle runner, **When** two jobs asking `[self-hosted, team-ci]` are queued at once, **Then** one runs on each; **and when** one host is drained, **Then** the next such job runs on the other.
11. **Given** those two hosts measured different architectures, **When** the operator looks at either card, **Then** a warning says that the label is carried by runners of both architectures, that GitHub gives the job to any idle one, and that the job must not depend on the architecture.
12. **Given** a host that is enabled or still has a runner, **When** an operator changes its extra labels, **Then** the change is refused until the host is drained, and nothing changes.
13. **Given** an extra label that is reserved, is a name of GitHub's own runners, is any host's deployment label, is a cloud destination's label, is listed twice, or is a ninth, **When** it is submitted, **Then** it is refused with the reason and nothing changes.

---

### User Story 4 - The cloud switch, savings and availability understand several hosts (Priority: P2, increment A)

In 0.5.0 "own runners" is one list of labels. With several hosts and offerings it is several. The switch still reads "own runners" when no variable is set; a job counts as asking for own runners when some host could serve it; savings are counted per host and in total; availability says, for each waiting job, which hosts could take it — or that no host offers what it asks for.

**Why this priority**: These figures already exist and would be silently wrong with a second host. They are not the mechanism of the pool, so they follow it.

**Independent Test**: With stand-ins, queue jobs asking for one host, for a kind, for a cloud destination and for something nobody offers, with two hosts of different architectures, and check classification, the unserved list, the architecture warning and the per-host minutes.

**Acceptance Scenarios**:

1. **Given** two hosts, **When** a job asks for labels that at least one host's runners carry in full, **Then** it is counted as asking for own runners, and the hosts that could serve it are named.
2. **Given** a queued job whose labels no host's runners carry and no destination holds, **When** the operator opens the availability view, **Then** the job is listed as "no host offers this", with the labels and how long it has waited.
3. **Given** a queued job that some host offers but none can take now, **When** the operator looks, **Then** each eligible host is listed with why it cannot (out of contact, draining, held, full).
4. **Given** hosts that measure different architectures, **When** the operator switches to a cloud destination, **Then** the architecture warning compares the destination's declared architecture with every architecture the hosts measured, not with one.
5. **Given** jobs ran on two hosts this period, **When** the operator opens the spend view, **Then** own-runner minutes are shown in total and per host, counted by which runner ran each job, never by its labels.
6. **Given** a cloud destination whose labels a newly paired host's runners also carry in full, **When** the operator opens the cloud panel, **Then** a warning says that jobs for that destination can now run on that host.

---

### User Story 5 - Accept the pool with two paired hosts, with redacted evidence (Priority: P1, last in increment A)

Increment A is accepted when a fixed list of checks has been run with two real paired hosts and written up, simulated results kept apart from live ones.

**Why this priority**: Per-host independence is easy to assert and easy to get subtly wrong; only two real machines show it.

**Independent Test**: The report exists with every live row pending; the evidence export for two hosts contains no credential and passes the scan.

**Acceptance Scenarios**:

1. **Given** two paired hosts, **When** the operator opens the dashboard, **Then** both are in the pool at once, each with its own card.
2. **Given** a job labelled for each host, **When** both are queued, **Then** each runs on the host it named, at the same time.
3. **Given** two hosts serving, **When** one is drained and then when one loses contact, **Then** the other keeps serving.
4. **Given** capacities set per host, **When** jobs run for a period, **Then** no host ever held more runners than its capacity.
5. **Given** two hosts, **When** one is revoked, **Then** the other stays paired and serves the next job.
6. **Given** the run is complete, **When** evidence is saved, **Then** it is redacted, passes the credential scan, and says for every check whether it was observed live or simulated.

---

### User Story 6 - Switch on the dashboard's own host, and remove it again leaving nothing behind (Priority: P1, increment B)

Where the deployment includes the built-in worker, the dashboard offers the local host. The operator reads what it means, confirms, and the host pairs itself — no command to copy. From then on it is a host in the pool. Disabling it removes its runners, their registrations, its containers, networks and stored images, and its credential.

**Why this priority**: It is the feature the prompt asked for, and the part of it that must be reversible without residue.

**Independent Test**: With stand-ins for GitHub, the built-in worker and its engine, enable, see the host appear paired with what it measured; disable and check that no registration, container, network, image or credential of it remains, and that enrolment without the operator's enabling is refused.

**Acceptance Scenarios**:

1. **Given** a deployment without the built-in worker, **When** the operator opens the dashboard, **Then** it says the local host is not offered by this deployment and what to change in the deployment to offer it.
2. **Given** a deployment with the built-in worker running and not enabled, **When** the operator opens the dashboard, **Then** the local host is offered with what the worker measured — architecture, engine, processors and memory — and nothing has been started.
3. **Given** the operator chooses to enable it, **When** the confirmation opens, **Then** it says plainly that jobs on the local host run on the machine that holds the GitHub credentials, that this is for trusted workflows only, and what protects the server — and enabling takes a deliberate confirmation.
4. **Given** the operator confirmed, **When** the built-in worker next offers itself, **Then** it is paired without any command being copied, appears as a host with its own name and label, and starts nothing until it has reported what it holds.
5. **Given** the local host has not been enabled, **When** something presents the enrolment secret, **Then** no credential is issued; **and given** a built-in host already exists, **Then** none is issued either.
6. **Given** the local host is enabled, **When** the operator disables it, **Then** its idle runners are withdrawn, a busy job is named in a confirmation before being ended, every registration is removed from GitHub, every container, network and stored image the worker made is removed, the credential is revoked and deleted, and the dashboard returns to "offered, not enabled" — with records of what ran kept.
7. **Given** the built-in worker cannot be reached when the operator disables the local host, **When** the operator confirms, **Then** the registrations are removed and the credential revoked at once, and the dashboard shows the removal of containers as outstanding until the worker returns or the deployment's local-host part is removed.

---

### User Story 7 - A job on the local host cannot reach the server's secrets, its data or its engine — measured, not assumed (Priority: P1, increment B)

A job container on the local host gets no engine socket, no mount, none of the server's secrets, and no route to the server's internal address or to other private addresses of the machine. Each of these is measured from inside a container started the way a runner is, the result is shown, and a finding that a job could reach what it must not stops the local host from starting runners.

**Why this priority**: This is what makes running jobs beside the credentials defensible at all. Without measured proof the feature should not be switched on.

**Independent Test**: With a stand-in engine whose probe answers can be set, check that each "reached" finding and each incomplete measurement holds the local host, that "not reached" lets it serve, that runner-to-runner reach only warns, and that the command that starts a runner never carries a mount, a privilege or a secret.

**Acceptance Scenarios**:

1. **Given** the local host is enabled, **When** its worker starts, **Then** before any runner it measures whether a runner-like container can reach: the engine's control interface; the server's internal address; the private addresses of the machine and its networks; a cloud metadata address — and reports each as reached, not reached, or not measured.
2. **Given** every measurement says not reached, **When** the operator looks at the local host, **Then** the results are shown with their time and runners may start.
3. **Given** a measurement says the engine, the server or a private address was reached, or could not be completed, **When** the operator looks, **Then** the local host is held with that finding, nothing is started there, and the other hosts are unaffected.
4. **Given** two runner-like containers can reach each other, **When** the operator looks, **Then** a warning says so, as on the Mac, and runners may still start.
5. **Given** the built-in worker finds that it itself holds the server's data or secrets, or that the engine it reaches holds containers it did not make, **When** it reports, **Then** the local host cannot be enabled and the dashboard says why.
6. **Given** any runner started on the local host, **When** its start is recorded, **Then** it had no mount, no added privilege, no engine socket, and its one-job configuration was passed only as the environment of that one container.

---

### User Story 8 - The local host shares its machine: a maximum set in the dashboard, limits on every runner, a capacity the machine can carry (Priority: P2, increment B)

There is no owner at a terminal, so the local host's maximum is set in the dashboard. Every runner on it has a processor and a memory limit. The dashboard shows what the host measured as available and refuses a capacity that the measurements cannot carry.

**Why this priority**: The server and other applications live on this machine. A runner that takes all of it takes the dashboard down with it.

**Independent Test**: With a stand-in reporting processors and memory, set maximum, limits and capacity and check every refusal and the limits passed when a runner is started.

**Acceptance Scenarios**:

1. **Given** the local host, **When** the operator opens its card, **Then** it shows the processors and memory the host measured, when, and what limits each runner gets.
2. **Given** measured resources, **When** the operator sets a maximum whose runners together would need more memory or processors than the rule allows, **Then** it is refused with the figures.
3. **Given** a maximum and limits, **When** a runner is started on the local host, **Then** it is started with that processor limit, that memory limit and a limit on the number of processes.
4. **Given** the measured resources shrink, **When** the next report arrives, **Then** the maximum that no longer fits is lowered, the capacity follows as it does for any host, and the change is recorded with the figures.
5. **Given** a paired remote host, **When** the operator looks for a maximum in the dashboard, **Then** it says that host's maximum is set on that machine, as today.

---

### User Story 9 - The deployment says what it offers; restart behaves as the recovery rules say (Priority: P2, increment B)

How the built-in worker reaches an engine is decided by what the deployment provides, confirmed by measurement and shown. The standalone Compose form and the Hola recipe are documented. A restart of the server alone leaves local jobs running; a restart that takes the local engine down interrupts them, and that is shown, not hidden.

**Why this priority**: The operator must know what they consented to in the deployment and what a restart costs before relying on the local host.

**Independent Test**: A reviewer follows the Compose procedure on paper; automated checks confirm that the shipped Compose files give the server service no engine access and the worker service none of the server's secrets; stand-ins exercise the two restart cases.

**Acceptance Scenarios**:

1. **Given** the standalone deployment, **When** the operator turns on its local-host part, **Then** two further services start: the built-in worker and an engine of its own; the server's service is unchanged and still has no engine access.
2. **Given** the Hola recipe, **When** a reviewer reads it, **Then** it states what the platform permits and refuses, which facts were read and which were tried, and the checks that must pass on a real host before the recipe is called confirmed.
3. **Given** a job is running on the local host, **When** only the server restarts, **Then** the job is left alone, the host is reconciled, and the job finishes with its own result.
4. **Given** a job is running on the local host, **When** the local engine restarts (for example the whole deployment is restarted), **Then** the job is shown as interrupted with the cause, is not resubmitted, and its registration is removed.
5. **Given** a job is running on a paired remote host, **When** the server or the whole deployment restarts, **Then** that job is untouched.

---

### User Story 10 - Accept the local host on one deployment, with redacted evidence (Priority: P1, last in increment B)

**Why this priority**: The security properties of this increment rest on behaviour of an engine and a platform that were read about, not tried.

**Independent Test**: The report exists with every live row pending; the scan passes.

**Acceptance Scenarios**:

1. **Given** one deployment, **When** the Mac is paired and the local host enabled, **Then** both are in the pool.
2. **Given** a job labelled for the local host, **When** it runs, **Then** it runs there and reports the server's measured architecture; **and** a job labelled for the Mac runs on the Mac.
3. **Given** two jobs, one labelled for each, **When** queued together, **Then** they run at once, one on each.
4. **Given** both serving, **When** one is drained, **Then** the other keeps serving.
5. **Given** jobs on both, **When** the server restarts, **Then** the job on the Mac is untouched and the job on the local host is handled as User Story 9 says.
6. **Given** the local host is disabled, **When** the operator checks GitHub and the engine, **Then** its runners, registrations and containers are gone.
7. **Given** a job on the local host that tries, **When** it attempts to read the server's data or reach the engine, **Then** it cannot.
8. **Given** the run is complete, **When** evidence is saved, **Then** it is redacted and passes the credential scan.

---

### Edge Cases

- **Two hosts carry every label a job asks for**: GitHub chooses. Running Man shows both as eligible and does not predict which.
- **A job asks for `self-hosted` alone**: any self-hosted runner of the repository matches, including ones Running Man did not start. The guide says to name at least the operating system.
- **A host's deployment label is changed**: allowed only while that host is drained; workflows that name the old label wait unserved and appear in the availability view as "no host offers this" — unless the old label is kept as an extra label of that host in the same change, which is allowed.
- **Two hosts of different architectures share an extra label**: a job that names only that label runs on either architecture. Both cards warn; nothing is refused, because a job that does not care is the purpose.
- **An extra label is wanted as some host's deployment label** (or the reverse): refused either way. A deployment label names one host; an extra label may name several; no label is both.
- **A job names an extra label and an architecture**: only the hosts that carry the label and measured that architecture are eligible.
- **A host with extra labels is revoked or unpaired**: its label sets are gone with it; the other hosts that share the label go on serving it.
- **A host is paired again after being revoked**: it is a new host with a new credential; its earlier records stay under the earlier host, as today.
- **A machine with two user accounts**: one worker per machine, as today; the second is refused by the worker's own lock.
- **An older worker that reports no offerings**: it has exactly the one offering that worker version can verify, Linux ARM64 in a container.
- **A host reports an offering with an architecture different from the one it reported before** (a machine was rebuilt): the old offering is withdrawn and the new one starts with nothing enabled.
- **The connected repository's access is lost**: every host stops starting runners, as the one host does today; this is the one hold that is not per host.
- **GitHub limits requests**: the list of registered runners is read once per cycle for all hosts, not once per host.
- **The host ceiling is reached**: pairing is refused with the number and the reason.
- **A cloud destination's labels become satisfiable by a host** paired later: warned (User Story 4); the destination is not removed.
- **The switch variable holds labels that only own hosts carry**: shown as own runners, set explicitly, with the hosts it names.
- **The built-in worker restarts while enabled**: it reconciles like any host; its credential is in its own private storage.
- **The built-in worker's private storage is lost** (the deployment was recreated): the host is out of contact; the operator disables it, which revokes the old credential, and enables it again.
- **The enrolment secret is missing or too short**: the server and the worker both refuse to offer the local host and say why.
- **The operator's sign-in in front of the server has no shared secret** (so that anything reaching the server's internal address could claim to be the operator): the local host cannot be enabled until one is configured.
- **The engine restarts on its own**: as on the Mac — containers are lost, jobs are interrupted and shown, the host is reconciled.
- **The machine has less memory than one runner's limit plus the reserve**: the local host is offered with a maximum of zero and the reason.
- **Disabling while a job is running**: the confirmation names the job; ending it is the operator's decision and is recorded as an operator stop.
- **A job needs a service on the home network**: on the local host it cannot reach private addresses, by design; such jobs belong on a paired host. The guide says so.

## Requirements *(mandatory)*

### Functional Requirements

**Scope, principle and standing rules**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on Hola or any hosting platform. Nothing in the product may name a platform; what a deployment provides is described by configuration and discovered by measurement.
- **FR-002**: The server MUST hold no fixed list of hosts and no fixed kinds of host. A host exists only because a worker was paired; the operating systems, architectures and execution methods a host offers are only what its worker measured and reported; the dashboard MUST show and manage exactly the hosts that have registered. No fact about what a host is or offers may be derived from its name or its labels.
- **FR-003**: A host MUST be able to register only by being paired by a signed-in operator: a single-use pairing command that expires, a credential of its own, and revocation at any time. The worker interface MUST refuse and record any attempt to add a host without one. The built-in local host is the only host paired without a copied command, and only under FR-048.
- **FR-004**: The standing rules MUST hold: long-lived GitHub credentials stay on the server; a runner's one-job configuration is never stored, logged or put on a command line; architecture is established by measurement. The server process MUST NOT contact any container engine, in either increment.
- **FR-005**: The feature MUST be deliverable as two increments. Increment A (FR-007 to FR-046) MUST be complete, releasable and accepted without any part of increment B (FR-047 to FR-070).
- **FR-006**: The scope stays one operator and one connected private repository. This feature MUST NOT implement macOS execution, MUST NOT choose a host for a job, and MUST NOT move, re-queue or resubmit a job.

**Hosts in the pool** (increment A)

- **FR-007**: Any number of hosts MAY be paired at once, up to a stated ceiling of 16 hosts that are not revoked; pairing beyond it MUST be refused with the number. At most one of them may be the built-in local host.
- **FR-008**: The operator MUST be able to issue a pairing command at any time, whether or not other hosts are paired. Issuing it MUST let the operator set the new host's name and deployment label, with defaults that are free. Pairing a host MUST NOT affect any other host.
- **FR-009**: A machine that is already paired and not revoked MUST NOT be paired a second time; the refusal MUST name the host. One worker per machine remains the rule and is enforced by the worker as today.
- **FR-010**: Each host MUST have a name and a deployment label, each unique among hosts that are not revoked. A deployment label MUST satisfy the existing rules of form and MUST NOT be a label Running Man assigns itself (FR-034). Both MAY be changed by the operator — the label only while that host is drained.
- **FR-011**: The dashboard MUST show each host separately: its name and label; what it measured and reported about itself, with times; its offerings and the state of each; its contact and recovery state; its capacity and maximum; its runners; and its own Drain, Resume, capacity, retry, unpair and revoke controls. Runner records, events and evidence MUST name the host.
- **FR-012**: With no host paired, the dashboard MUST say that nothing has registered yet and how to pair a host.
- **FR-013**: Upgrading from 0.5.0 MUST turn the one paired host, if any, into a host of the pool with its name, its deployment label, its capacity, its records and its credential unchanged; MUST start and stop nothing; MUST write nothing to GitHub; and MUST leave an installation with no paired host with the previous deployment label as the default offered for the first host.

**Offerings** (increment A)

- **FR-014**: Each host's worker MUST report the set of offerings the host can provide. An offering is three facts — runner operating system, runner architecture, execution method — each established by measurements made on that host, and MUST be reported again whenever it changes.
- **FR-015**: The server MUST start runners only for offerings it knows how to verify and launch. This release knows two: Linux ARM64 in a disposable container, and Linux x64 in a disposable container. An offering a host reports that the release does not know MUST be shown on that host as reported and not supported by this release, and nothing may be started for it.
- **FR-016**: The stored data, the worker interface, the planner and the dashboard MUST treat a host as having any number of offerings, so that a further offering on an existing host — macOS in a virtual machine, feature 005 — needs no change to how hosts are stored.
- **FR-017**: A worker of an earlier release, which reports no offerings, MUST be treated as offering exactly what that release could verify: Linux ARM64 in a disposable container.
- **FR-018**: When a host's report no longer includes an offering it had, the offering MUST be shown as no longer offered, with the time; nothing new may be started for it; its idle runners MUST be withdrawn; a busy runner MUST be left to finish; and the operator's desired state for it MUST be kept and apply again, after a fresh check, if the host reports the offering once more.
- **FR-019**: An offering MUST be native. Before any runner is started for an offering on a host, the host, the worker process, the engine, the image and the runner program in it MUST each be measured and MUST agree on the offering's architecture. Anything that would need emulation or translation MUST be refused with a reason that names what was measured and what would fix it. No architecture may be taken from a label, a name or an image reference.

**Capacity, per host and per offering** (increment A)

- **FR-020**: The operator's desired state — whether runners are wanted, how many, Drain and Resume — MUST be kept for each offering of each host. A newly paired host and a newly reported offering MUST start with nothing wanted.
- **FR-021**: Each host MUST have one total maximum that all its offerings share. For a paired host it is set on that machine by its owner, as today, and cannot be raised from the dashboard. The runners wanted across a host's offerings MUST never exceed it.
- **FR-022**: An offering MAY have a maximum of its own, reported by the host. Runners wanted for that offering MUST never exceed it.
- **FR-023**: The dashboard MUST offer Drain and Resume for a host, acting on all its offerings, and, where a host has more than one offering that this release can run, for each offering on its own.
- **FR-024**: When a host's maximum or an offering's maximum falls below what is wanted, what is wanted MUST be lowered and the change recorded with its cause, as the single host's is today.

**Capacity control and recovery, per host** (increment A)

- **FR-025**: A host MUST never have more runners that have not ended than its capacity, and never more than its maximum — counted for that host alone.
- **FR-026**: Nothing may be started on a host until that host has reported what it actually holds and that report has been reconciled with the server's records and with GitHub's list. After a restart of the server this MUST apply to every host, each on its own: a host that has not reported MUST NOT hold back a host that has.
- **FR-027**: A job that did not survive an interruption MUST be shown as interrupted with its host, its cause and a link to it, and MUST never be resubmitted, on any host.
- **FR-028**: When a host is out of contact for the interval defined in 004, its idle runners MUST be withdrawn. Runners of other hosts MUST NOT be affected.
- **FR-029**: Back-off after failed starts and every hold of 004 MUST apply to the host and offering where the failure occurred and to no other. Loss of access to the connected repository is the exception and stops starts on every host.
- **FR-030**: Unpairing or revoking a host MUST remove that host's registrations and credential as today and MUST leave every other host paired, in contact and serving.
- **FR-031**: A change to a setting that applies to all hosts (the connected repository, the runner image) MUST be refused until every host is drained, naming the hosts that are not. A change to one host's deployment label MUST require only that host to be drained.
- **FR-032**: Adding hosts MUST NOT multiply the requests made to GitHub for reading: the registered runners MUST be listed once per control cycle for all hosts.
- **FR-033**: Wording on the dashboard and in records that today says "the Mac" MUST name the host or say "the host", for every kind of host.

**Labels and how a workflow chooses** (increment A)

- **FR-034**: A runner MUST be registered with exactly these labels: `self-hosted`; the operating system of its offering (`linux`); the architecture of its offering (`ARM64` or `X64`); the execution method of its offering (`docker-container`); and its host's deployment label. All but the last follow from the measurements of FR-019; none is typed by anyone.
- **FR-035**: The documentation and the dashboard MUST say how a workflow asks for: one named host (its deployment label); a kind of runner on any host that offers it (operating system and architecture, optionally the execution method); and any of the operator's runners of an operating system. They MUST say that when several runners carry every label a job asks for, GitHub chooses among them and Running Man does not.
- **FR-036**: A workflow that names the four labels a runner carried in 0.5.0 MUST be served by the same host after the upgrade.

**Extra labels: several hosts under one label** (increment A; owner decision of 2026-12-27)

- **FR-071**: Besides its deployment label, a host MUST be able to have zero to eight **extra labels**, set and changed by a signed-in operator on that host. Several hosts MAY have the same extra label. An extra label says nothing about what a host is or offers (FR-002).
- **FR-072**: An extra label MUST be refused, with the reason and without changing anything, when it: has not the form of a deployment label; equals, in any letter case, a label Running Man assigns itself (`self-hosted`, an operating system, an architecture or an execution method label); is a name of GitHub's own runners (`ubuntu-…`, `macos-…`, `windows-…`); is a label of any cloud destination; is the deployment label of any host that is not revoked, of this host, or one promised to a pairing still open; or is listed twice for the host. A ninth extra label MUST be refused, saying that a runner is then registered with thirteen labels at most. Conversely a deployment label MUST be refused when it is an extra label of any host.
- **FR-073**: A host's extra labels MUST change only while every offering of that host is drained, as its deployment label does (FR-031). No other host needs to be drained. A runner keeps the labels it was registered with.
- **FR-074**: A runner MUST be registered with the five labels of FR-034 followed by its host's extra labels, in the operator's order; this extends "exactly these labels" of FR-034. The own label sets of FR-037 MUST include the extra labels, so that everything that compares job labels with own runners — the job observer, "no host offers this", the eligible hosts of a queued job, the switch's state and the hosts it reaches, the refusal of a destination a host could serve, and "not routed" — takes them into account by containment. Savings stay attributed by runner record (FR-040).
- **FR-075**: Each host's card MUST show its extra labels and, for each, how a workflow asks for any host that has it (`runs-on: [self-hosted, <label>]`). Where an extra label is carried by offerings of more than one measured architecture, every host that has it MUST show a warning that GitHub gives such a job to any idle runner with that label, of either architecture, and that the job must not depend on the architecture. The documentation MUST say the same and how to guard a job that does (`RUNNER_ARCH`).
- **FR-076**: An upgrade from 0.5.x MUST leave every host with no extra label. A worker older than 0.6.0 MUST keep working unchanged: the labels reach it only in the field of the start command it always received, which it does not interpret. Redacted exports MUST withhold extra labels, on the host and on its runners, as they withhold the deployment label, unless labels are asked for.

**The availability heartbeat over several hosts** (increment A; merged in on 2026-12-27 from the single-host 0.5.x line, where it had been written as 0.5.2 and never released. It arrives in 0.6.0. What it is, the workflow and the router are in [docs/availability-heartbeat.md](../../docs/availability-heartbeat.md); these requirements say only what the pool changes.)

- **FR-077**: The heartbeat MUST remain one for the installation, not one per host. Its condition on the runners MUST be that **at least one host** is in contact, started (not drained or draining), not being reconciled and without its launches held, and has an idle, online runner. Other hosts being drained, busy or out of contact MUST NOT hold it back.
- **FR-078**: The setting MUST gain an optional **label**: the label the heartbeat workflow's job asks for. It MUST be validated as a label is (the form of a deployment label; any label a runner can carry is allowed, Running Man's own included) and refused otherwise without saving. When set, only hosts with an offering whose registered label set — the five labels and the host's extra labels (FR-074) — contains it, without regard to letter case, MUST count for FR-077; when unset, every host counts. Settings MUST say why to set it: without it Running Man may dispatch a heartbeat that no runner can take, which then sits queued. Running Man does not read the workflow file and MUST NOT claim to have checked the label against it.
- **FR-079**: When nothing is dispatched because of the hosts, the dashboard and the log MUST give **one** reason however many hosts there are: what every counted host lacks when they agree ("every host is drained"), otherwise the state of the host nearest to taking the heartbeat ("no host is ready: the nearest is drained", "no started host has an idle runner"), and "no host's runners carry the label" when a label is set and no host has it. With a label, the phrase MUST say that it is about the hosts that carry it. The reason MUST be logged when it changes, not once per host or per tick.
- **FR-080**: Saving the setting MUST NOT bring a dispatch forward: the next dispatch MUST still wait until the newest successful run, as read from GitHub, and this server's own last dispatch are each one interval old. A save MUST still clear a stop.
- **FR-081**: A GitHub App created by Running Man MUST NOT request "Actions: Read and write". It is an optional permission, shown as such; the notice that tells the App's owner how to add it MUST appear only while the heartbeat is turned on and the App lacks it, for an App of any age alike.
- **FR-082**: An upgrade from 0.5.x MUST leave the heartbeat off, with nothing asked of GitHub about workflows. A heartbeat setting already in the change record without a label MUST be read as naming none. The heartbeat adds no table and no column to migration 7 and asks nothing of any worker.

**The cloud switch, savings and availability with several hosts** (increment A)

- **FR-037**: "Own runners" MUST mean the label sets of every offering this release can run on every host that is not revoked. A job MUST count as asking for own runners when at least one such set contains every label the job asks for.
- **FR-038**: The switch MUST read "own runners" when the variable is absent, as today, and also when it holds labels that some own label set contains in full; in that case the dashboard MUST name the hosts it reaches. A cloud destination's labels MUST be refused when an own label set contains them in full; where that becomes true later because a host was paired or relabelled, the dashboard MUST warn that jobs for that destination can run on that host.
- **FR-039**: The warning before a switch that changes architecture MUST compare the destination's declared architecture with every architecture the hosts' offerings measured, and MUST name them.
- **FR-040**: Own-runner minutes and the saving estimate MUST be shown in total and per host, attributing each job to the host whose runner ran it by the runner's identity in the server's records, never by labels.
- **FR-041**: Availability MUST be shown per host — can take work now, with the number idle, or cannot, with the reason. For each queued job that asks for own runners the dashboard MUST name the hosts whose runners could take it and, where none can now, why for each.
- **FR-042**: A queued job whose labels no own label set contains and no destination holds MUST be listed as "no host offers this", with its labels, its wait and a link. Such a job waits in GitHub's queue; Running Man MUST say that it cannot serve or move it.
- **FR-043**: Redacted evidence exports MUST cover every host, each under a stable replacement for its name, and MUST contain no credential.

**The worker on Linux** (increment A)

- **FR-044**: The worker MUST be available for Linux on x64 and on ARM64, with the same commands, the same interface to the server and the same rules as on the Mac: the same pairing, the same one-worker-per-machine lock, the same fixed list of engine commands, the same measurements adapted to Linux, a credential kept in a private file readable only by its owner, and a documented way to run it as a service.
- **FR-045**: The documentation MUST state the limits: a remote Linux machine needs the Linux worker installed on it; a Mac that is not Apple Silicon is still refused; one worker per machine, many machines; a host's maximum is set on that host.

**Evidence, increment A**

- **FR-046**: Increment A MUST include an acceptance report listing every check of User Story 5 and every fact this design could not verify, each live row starting as pending, with simulated results kept apart. Saved evidence MUST pass the existing credential scan before it is committed.

**The built-in local host** (increment B)

- **FR-047**: The local host MUST be a separate built-in worker that speaks the same interface as any worker and is the only part of the deployment with access to a container engine. The server's process and container MUST have no engine socket, no engine address, no added privilege and no knowledge of how the worker reaches its engine. The hard rule's wording to match is proposed in "Open decisions for the owner"; this feature MUST NOT change the rule's text without the owner's approval.
- **FR-048**: The built-in worker MUST be paired without a copied command, and only when all of these hold: an operator has chosen to enable the local host and confirmed; the worker presented the deployment's enrolment secret; no built-in host that is not revoked exists. The host credential MUST be issued exactly once, MUST be stored by the server only as it stores any host credential, MUST be kept by the worker only in its own private storage, and MUST never be logged. The enrolment secret alone MUST NOT pair anything, and the server MUST limit and record failed attempts.
- **FR-049**: The dashboard MUST show one of: the local host is not offered by this deployment, with what to change; offered and not enabled, with what the worker measured; enabling; enabled; or offered but unable to be enabled, with the reason. While not enabled, the built-in worker MUST start nothing.
- **FR-050**: Before enabling, the operator MUST be shown, and confirm, a statement that jobs on the local host run on the machine that holds the GitHub credentials, that it is for trusted workflows only, what separates a job from the server, and that the separation is measured and not absolute. The same statement MUST stay visible on the local host's card while it is enabled.
- **FR-051**: Once enabled, the local host MUST be a host of the pool under every requirement of increment A, shown as built in.
- **FR-052**: The local host's maximum MUST be set in the dashboard, between 0 and 8. Every runner on it MUST be started with a processor limit, a memory limit and a limit on the number of processes, whose values the operator may change within stated bounds while the host is drained.
- **FR-053**: The built-in worker MUST measure and report the processors and memory available to its engine, and where a limit is placed on the engine itself, that limit. The dashboard MUST show the figures and their time. A maximum MUST be refused when its runners' limits together exceed the processors measured, or exceed the memory measured less a stated reserve for the server and other applications; the refusal MUST give the figures. When later measurements no longer carry the maximum, it MUST be lowered and recorded.
- **FR-054**: The built-in worker MUST act only on an engine that is its own: one that is not the engine running the server, and that holds no container the worker did not make. It MUST measure this, report the form of engine access it found, and where the engine is not its own the local host MUST NOT be enabled, with the reason.
- **FR-055**: The built-in worker MUST NOT hold the server's data, the application secret or the GitHub App's key. It MUST check this of itself and report it, and where it does hold any of them the local host MUST NOT be enabled.
- **FR-056**: A job container on the local host MUST be started with no mount of any kind, no engine socket, no added privilege or capability, no host namespace, and no value in its environment other than the one-job configuration. The list of commands the worker may run MUST stay fixed and reviewable.
- **FR-057**: A job container on the local host MUST have no route to: the engine's control interface; the server's internal address; the private and link-local addresses of the machine and of the networks it is attached to, including cloud metadata addresses. It MUST keep a route to the public internet.
- **FR-058**: The built-in worker MUST measure FR-056 and FR-057 from a container started the way a runner is — at enabling, whenever the worker or its engine starts, whenever the runner image changes, and at least once a day — and report each as reached, not reached or not measured, with the time. A finding of reached for the engine, the server or a private address, or a measurement that could not be completed, MUST hold the local host: nothing is started there until a measurement says otherwise. The findings MUST be shown.
- **FR-059**: Whether runners on the local host can reach each other MUST be measured as on the Mac and MUST be shown as a warning when they can.
- **FR-060**: The local host MUST NOT be enabled while the operator's sign-in in front of the server can be claimed by anything that reaches the server's internal address — that is, while identity headers are trusted without a shared secret.
- **FR-061**: A restart of the server alone MUST leave jobs on the local host running; the host is reconciled as any host. A restart of the local engine or of the whole deployment MUST be handled as the recovery rules of 004 say for an engine restart: the job is shown as interrupted with its cause, is not resubmitted, and its registration is removed. A restart of either MUST leave jobs on paired remote hosts untouched. The documentation MUST say which restarts of each deployment form take the local engine down.
- **FR-062**: Disabling the local host MUST: withdraw its idle runners; require a confirmation that names any running job before ending it; remove every registration of its runners from GitHub; remove every container, network, measurement leftover and stored image the worker made; revoke the host credential and delete the worker's copy; and return the dashboard to "offered, not enabled". Records of runners and jobs MUST be kept. The dashboard MUST say what remains for the operator to remove at the level of the deployment.
- **FR-063**: Where the built-in worker cannot be reached at disabling, the registrations MUST be removed and the credential revoked at once, and the removal of containers MUST be shown as outstanding until the worker reports it done or the operator confirms the deployment's local-host part was removed.
- **FR-064**: The local host's architecture and offering MUST be established by FR-014 and FR-019 like any host's. On an x64 machine it offers Linux x64; on an ARM64 machine, Linux ARM64; anything else is refused with the reason.

**Deployment forms and documents** (increment B)

- **FR-065**: The standalone Compose deployment MUST offer the local host as an optional part, off by default, that adds the built-in worker and its engine as services of their own and leaves the server's service unchanged. Automated checks MUST confirm that the server's service has no engine access and that the worker's service has none of the server's secrets and data.
- **FR-066**: The Hola recipe MUST state what that platform permits and refuses for this, with the source and date of each fact and whether it was read or tried, and MUST list the checks to run on a real host before the recipe is called confirmed. Until they pass, the recipe MUST be marked unconfirmed.
- **FR-067**: The operator guide MUST gain: pairing further hosts; offerings and labels with examples for one host, a kind, and any; the per-host rules; the Linux worker; the local host — what it is, what the deployment must include, the risks in plain words, limits and maximum, the isolation findings and what to do about each, restarts, disabling and removing.
- **FR-068**: `SECURITY.md` MUST describe the local host's boundary honestly: what is separated, how it is measured, and that a privileged nested engine means an escape from a job container reaches the machine.

**Evidence and upgrade, increment B**

- **FR-069**: Increment B MUST include an acceptance report listing every check of User Story 10 and every unverified fact, each live row starting as pending. Saved evidence MUST pass the credential scan.
- **FR-070**: Upgrading to increment B MUST change nothing until an operator enables the local host: nothing is paired, started or written to GitHub.

### Key Entities

- **Host**: a machine that registered by being paired. Has a name, a deployment label, a credential, what it measured about itself, a total maximum, contact and recovery state, and a kind: paired, or built in.
- **Offering**: what a host can provide — runner operating system, runner architecture, execution method — established by measurement on that host and reported by it. A host has a set of them.
- **Known offering**: an offering this release can verify and launch. Two here: Linux ARM64 and Linux x64 in a disposable container.
- **Desired state**: per offering of a host — whether runners are wanted, how many, drained or not, any hold.
- **Maximum**: per host, shared by its offerings, set on the host (paired) or in the dashboard (built in); optionally a further maximum per offering, reported by the host.
- **Deployment label**: the operator's handle for one host in workflows. Says nothing about what the host is.
- **Extra label**: a further handle on a host, which several hosts may share: a workflow that names it reaches whichever of them has an idle runner. Up to eight per host. Says nothing about what a host is.
- **Runner labels**: `self-hosted`, operating system, architecture, execution method, deployment label, then the host's extra labels.
- **Own label set**: the labels a runner of one offering on one host carries. The cloud switch, savings and availability compare job labels with these.
- **Pairing command**: single-use, expiring, issued by a signed-in operator, carrying the new host's name and label.
- **Built-in worker**: the worker shipped in the deployment as a service of its own, with an engine of its own.
- **Enrolment secret**: what the deployment gives both the server and the built-in worker so that the worker can offer itself. Pairs nothing by itself.
- **Local host state**: not offered, offered, enabling, enabled, cannot be enabled.
- **Resource report**: processors and memory the built-in worker measured as available to its engine, with any limit on the engine.
- **Isolation findings**: for each thing a job must not reach — reached, not reached, not measured — with the time.
- **Runner limits**: processors, memory and number of processes for each runner on the local host.

## Success Criteria *(mandatory)*

### Measurable Outcomes

**Increment A**

- **SC-001**: With two hosts paired, both appear on the dashboard at once, each with its own name, label, measured facts and runners, within 30 seconds of the second pairing.
- **SC-002**: A job that names one host's deployment label runs on that host, in 20 of 20 jobs, 10 for each host.
- **SC-003**: Two jobs, each naming a different host, queued within a minute of each other, run at overlapping times, one on each host.
- **SC-004**: Over a run of at least 20 jobs across two hosts, and in every automated scenario, the number of a host's runners that have not ended never exceeds that host's capacity or maximum: zero violations.
- **SC-005**: After one host is drained, loses contact or is revoked, the other host starts its next replacement runner within the same time it would alone, and serves the next job labelled for it.
- **SC-006**: After a restart of the server, zero runners are started on any host before that host's first report has been reconciled.
- **SC-007**: Zero jobs are resubmitted by Running Man in any automated scenario or live check.
- **SC-008**: Every runner's labels equal `self-hosted` plus the operating system, architecture and execution method measured for its offering, plus its host's label; a job on each host that prints what it measures agrees with the labels, in every observed job.
- **SC-009**: An image or engine that would need emulation is refused on a host with a reason naming the measurement, and zero runners are registered for it.
- **SC-010**: After upgrading an installation with one paired Mac, the automated checks of 0.5.0 that concern that host pass unchanged, and zero requests that change anything are made to GitHub by the upgrade.
- **SC-011**: A queued job that no host offers appears as "no host offers this" within 3 minutes of passing the 2-minute mark.
- **SC-012**: An operator can pair a second host, from opening the dialog to seeing its card, in under 5 minutes.
- **SC-013**: Reading GitHub's list of runners takes the same number of requests per cycle with four hosts as with one.
- **SC-024**: With a Mac and a Linux x64 host sharing one extra label, two jobs that ask for it at once run one on each host; with either host drained, the next such job runs on the other; and after an upgrade from 0.5.x no host has an extra label.

**Increment B**

- **SC-014**: With the deployment's local-host part present, an operator enables the local host and sees it paired in under 2 minutes, copying no command.
- **SC-015**: A job labelled for the local host runs there and reports the architecture the host measured; a job labelled for the Mac runs on the Mac; both at once.
- **SC-016**: A job on the local host that tries to read the server's data, to reach the server's internal address, or to reach the engine's control interface fails at each, in the live check and in every automated scenario.
- **SC-017**: When a measurement finds the engine, the server or a private address reachable, zero runners are started on the local host afterwards until a measurement finds otherwise.
- **SC-018**: Every runner on the local host is started with a processor, a memory and a process limit: zero runners without all three.
- **SC-019**: A maximum that the measured resources cannot carry is refused in 100 % of attempts, with the figures.
- **SC-020**: After disabling the local host, GitHub lists zero of its registrations, its engine holds zero containers, networks and images made by the worker, and its credential is refused — within 2 minutes when the worker is reachable.
- **SC-021**: A restart of the server leaves a job on a paired Mac untouched in every trial, and a job on the local host either finishes (server alone restarted) or is shown as interrupted and not resubmitted (engine restarted).
- **SC-022**: No credential appears in any log, export, record or saved evidence: the scan reports zero findings.
- **SC-023**: Enrolment without an operator's enabling yields zero credentials in every automated attempt.

## Open decisions for the owner

These three were named for the owner and are **not decided**. The design follows the recommendation in each; the alternatives stay possible.

> **Decided by the owner on 2026-12-31** (the text below is kept as it was written). **1**: the hard rule now reads "The server never talks to a container engine or a hypervisor. Only workers run containers or virtual machines." — neither wording below; no built-in worker has engine access (#153). **2**: settled by building it — hosts offer what they measure, and Linux x64 hosts have been served since 0.6.0. **3**: no, Alternative A — jobs never run on the machine that holds the GitHub credentials; increment B is retired (#147).

1. **Rewording the hard rule** "The server never talks to a container engine. Only the Mac worker runs Docker."
   - *Recommended wording*: "The server process never talks to a container engine and its container has no engine access. Only workers run containers: paired workers on their own machines, and — where the operator has enabled it — the built-in worker, a separate service of the deployment with an engine of its own."
   - *Alternative A — keep the rule as written*: increment A ships (after "the Mac worker" becomes "workers"); increment B does not. Capacity on the server machine then comes from installing the Linux worker on that machine, or in a virtual machine on it, and pairing it like any host. Cost: a second program installed by hand and a copied command — what the prompt wanted to avoid. Benefit: nothing with engine access ships in the deployment.
   - *Alternative B — let the server reach an engine*: rejected in this design; it removes the one boundary the product has kept since 002.
   - Increment A needs only the smaller change ("the Mac worker" → "workers").
2. **Linux x64 beside Linux ARM64.**
   - *Recommended*: yes, as a consequence of measuring — a host offers what it is. Costs: the native check becomes "native to the measured architecture" in four places; tests double for the check; the runner image must have a build for each architecture in use (the default one has both — research R4); workflows must name an architecture when hosts differ; the cloud switch's architecture warning compares with a set.
   - *Alternative — ARM64 only*: an x64 machine is refused as a host with a reason. Increment A can then be accepted only with two ARM64 machines, and the local host is useless on an x64 server — which the owner's server probably is (not assumed: the design measures).
3. **Jobs on the machine that holds the GitHub credentials.**
   - *Recommended*: allow it only as an explicit, reversible choice, behind the conditions of FR-047 to FR-060 — an engine of its own, no server secret in the worker, measured isolation that gates, limits on every runner, trusted workflows of a private repository, and the statement of FR-050. Residual risk, stated plainly: the nested engine is privileged, so a job that escapes its container (a flaw in the kernel or the engine) controls the machine, including the server's data; and the measurements show known paths closed, not that none exists.
   - *Alternative A — not at all*: do not ship increment B; use Alternative A of decision 1. Strongest; costs the convenience.
   - *Alternative B — a virtual machine as the boundary*: run the local engine in a virtual machine. Much stronger; not something a Compose file or the Hola platform's rules can provide today.
   - *Alternative C — the host's own engine socket*: rejected; it makes the worker, and anything that reaches it, the owner of every container on the machine including the server.

## Assumptions

- **Release 0.5.0 is the base** (stored-data change 6). Increment A is written as release 0.6.0 and stored-data change 7; increment B as 0.7.0 and change 8. Features 005 and 007 also expect the next numbers; see the order below.
- **Order with 005 and 007.** This feature's increment A should come before 005: it gives hosts their set of offerings, per-offering desired state and per-host labels, which 005 planned to build for one host in its own way. After it, 005 adds one known offering (macOS ARM64 in a virtual machine), its checks, its launch and its per-offering maximum, and drops its own plans to re-key capacity and to add a second deployment label setting. 007 changes the worker and adds one small fact to a host ("paused by its owner"); it does not conflict in the stored data beyond the number of the change, and its rewritten engine should gain this feature's additions to the worker interface. Details in `research.md` R9.
- **The connected repository is private and trusted**, as since 002. This matters more for the local host than for a Mac.
- **A host's name and label are the operator's handles**, chosen by the operator; they are not facts about the host.
- **GitHub decides which runner gets a job** among those that carry its labels; in what order was not established.
- **The runner image is one setting for all hosts.** It must have a build for every architecture in use. An image per host or per offering is left for later.
- **A paired host's runners get no processor or memory limit from Running Man**, as today; limits are required only on the local host.
- **Facts about platforms and engines were read, not tried.** The Hola platform's rules were read from its public repositories on 2026-12-26; its documentation site could not be reached from where this was written. No engine was available. Each fact carries its confidence in `research.md` and each unverified one has a row in an acceptance report.
- **Jobs on the local host have no access to the home network.** A job that needs it belongs on a paired host.
- **The built-in worker's machine is Linux.** The deployment is a set of Linux containers.

## Out of Scope

- **macOS jobs** (feature 005) — only their place is prepared.
- **Automatic choice of host by load**, or any preference among hosts that share labels.
- **Groups of hosts as a thing of their own** — a named group with members, a capacity or a drain of its own. Extra labels (FR-071) cover naming a set of hosts in a workflow; nothing else about a group exists.
- **A runner image, or processor and memory limits, per paired host or per offering.**
- **More than one built-in local host; a built-in host on a different machine from the server.**
- **A virtual machine as the local host's boundary; a rootless or alternative-runtime engine as a supported form** (documented as options only).
- **Jobs on the local host reaching chosen private addresses** (an allow-list).
- **Windows hosts.**
- **Several repositories or organization-level runners.**
- **Changing the Hola catalog entry**, which lives in another repository.

Each of these that is worth doing later is listed in `research.md` R12 to be filed as a GitHub issue.
