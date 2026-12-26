# Feature Specification: Control Mac Runner Capacity from the Dashboard

**Feature Branch**: `003-mac-capacity-control`

**Created**: 2026-12-25

**Status**: Draft

**Input**: User description: "In get2knowio/running-man, turn the working one-job ARM64 path into a small, usable control panel on Hola. As the operator, I want to keep runners ready on my Mac, lend the Mac more capacity, or take it back without opening a terminal or editing GitHub workflows. Keep the MVP to one paired Mac, one trusted repository and one native Linux ARM64 runner pool. Do not assume an existing UI, database or scheduler is suitable. Show the Mac name, last contact, verified architecture, Docker availability, repository and desired versus actual capacity. Distinguish starting, idle, busy, draining, offline and failed states in plain language. [...] Offer Start, change capacity, Drain and Resume. Start with one slot. Let the Mac owner set a local maximum and reject values above it. [...] Accept with a two-slot test on a suitable Mac. [...] Defer charts, cost accounting, predictive scaling and a second host."

**Source prompt**: Notion · Spec Prompts · "Running Man — ARM64 MVP 02 — Control Mac runner capacity from the dashboard" (Sequence 2). Stated dependency: "After 01 proves a single ARM64 job. Reuse the verified launch and cleanup path."

## Overview

Feature 002 (`specs/002-first-arm64-job`) made one thing possible: click **Start one runner**, and one verified, disposable, native Linux ARM64 runner on the paired Mac takes one job and is cleaned up. Nothing came back afterwards; the operator had to click again for every job.

This feature turns that single shot into a small control panel. The operator states how many runners the Mac should keep ready — the **capacity** — and Running Man keeps that many fresh runners available: when one finishes its job, a new one takes its place. The operator can raise the number, lower it, **Drain** the Mac to zero without abandoning a job in progress, and **Resume** later. The person who owns the Mac sets, on the Mac, the most it will ever lend; the dashboard cannot exceed that.

The scope stays deliberately small: one operator, one trusted private repository, one paired Mac, and one runner pool — the set of runners that Mac offers as Linux / ARM64 / disposable container.

Running Man remains a standalone Dockerized application with no built-in dependency on Hola. Where the source prompt says "on Hola", this spec reads "on the Running Man server and its dashboard"; Hola is one optional place to deploy it.

Every runner this feature starts goes through the launch and cleanup path that 002 established: native-ARM64 verification from measurements before any registration, a single-use launch configuration that only the paired Mac can claim, one job per runner, and removal of the container, the workspace and the registration afterwards. **That path is implemented and covered by automated tests, but its live validation on a real Mac is still pending** (see `specs/002-first-arm64-job/evidence/README.md`). This feature builds on it as designed and does not claim it has been proven live.

The word "pool" in this spec is new design on the 002 architecture (server decides, Mac executes). It does not revive the pool, scaling or remote-engine features that 002 removed.

## Clarifications

### Session 2026-12-25

Answered unattended: the user was not available interactively, so for every question the recommended, most defensible option was chosen and accepted automatically. The first two entries record decisions the user has already stated and that take precedence over the source prompt's wording; the last two record decisions the user made afterwards, on review.

- Q: What is Running Man's relationship to Hola in this feature? → A: None built in, as in 002. "On Hola" in the prompt is read as "on the Running Man server/dashboard"; the reference installation is ordinary container tooling behind an authenticating reverse proxy, and Hola remains an optional deployment recipe (user decision, carried from 2026-12-24).
- Q: Does "runner pool" bring back the earlier pool features? → A: No. The earlier pool, scaling and remote-engine implementation was removed in 002 and stays removed. "Pool" here means the runners the one paired Mac keeps ready, designed afresh on the 002 architecture (user decision).
- Q: Where is the local maximum set, what values can it take, and what is it before anyone sets it? → A: It is set on the Mac itself by whoever controls that Mac, never from the dashboard or the server. It is a whole number from 1 to 8 and is 1 until the Mac owner raises it. The Mac reports it to the server; a Mac that has not reported one is treated as allowing 1. The Mac also enforces it on its own, whatever the server asks (auto-accepted).
- Q: What happens when the Mac owner lowers the local maximum below the capacity currently set? → A: The server lowers the saved capacity to the new maximum, records that the Mac's limit caused it, and applies the normal reduction rules (idle runners retired first, busy runners finish). If the maximum is raised again later, capacity does not rise by itself; the operator raises it (auto-accepted).
- Q: Can capacity be set to zero, and what does Resume restore? → A: Capacity is a number from 1 up to the local maximum. Zero is reached only through **Drain**, so there is always a non-zero capacity for **Resume** to restore. Changing the capacity while drained changes what Resume will restore and starts nothing (auto-accepted).
- Q: Are Start, Resume and a capacity change accepted while the Mac is not in contact? → A: Yes. They record what the operator wants; the dashboard says the Mac is offline and that nothing will start until it is back. Drain is always accepted. No action is ever reported as having taken effect on the Mac until the Mac confirms it (auto-accepted).
- Q: What if replacement runners keep failing to start (for example the image is not ARM64, or the container engine is stopped)? → A: Running Man keeps trying, waiting longer after each consecutive failure (up to 5 minutes between attempts), and shows the reason and when it will try next. A runner that comes online, or an operator change to the desired state, resets the wait. It never gives up silently and never retries in a tight loop (auto-accepted).
- Q: What happens to runners that are already idle when the trusted repository stops being private, or the GitHub connection loses access to it? → A: User decision: when the trusted repository stops being private or accessible, idle runners are withdrawn automatically; a running job is allowed to finish. What was asked for (started, capacity) stays saved, and runners start again by themselves once a check passes, as already happens after a claim is refused for the same reason. A check GitHub does not answer withdraws nothing (user decision; FR-042).
- Q: When may a Mac that is not coming back be unpaired? → A: User decision: while the Mac is out of contact it may be unpaired once the pool is not started, no runner is unfinished and every GitHub registration is recorded as removed. Only a container that the unreachable Mac never confirmed removed is disregarded (user decision; FR-035).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Keep a runner ready without clicking for every job (Priority: P1)

The operator opens the dashboard, sees the connected repository and the paired Mac, and clicks **Start**. One runner appears as idle in GitHub. A job arrives and runs. When the runner finishes, a fresh runner — new name, new container, clean workspace — takes its place without the operator doing anything. This continues until the operator says otherwise.

**Why this priority**: This is the difference between a proof and a usable tool. With it alone, at one slot, the operator already has a Mac that keeps serving jobs.

**Independent Test**: With a repository connected and a Mac paired, click **Start**, dispatch the proof workflow twice in a row, and confirm both jobs complete on two differently named runners with no further clicks, and that an idle runner is waiting again afterwards.

**Acceptance Scenarios**:

1. **Given** a connected repository, a paired Mac in contact and a pool that has never been started, **When** the operator clicks **Start**, **Then** the dashboard shows desired capacity 1, one runner goes from starting to idle, and that runner is available for the repository in GitHub.
2. **Given** an idle runner, **When** a matching job arrives and completes, **Then** the runner is shown as finished, its container, workspace and registration are removed, and a new runner with a different name becomes idle without any operator action.
3. **Given** the pool is started, **When** a runner fails to start, loses its container or exits before taking a job, **Then** it is shown as failed with a reason, the same cleanup is performed, and a replacement is attempted.
4. **Given** replacement runners fail several times in a row, **When** the operator looks at the dashboard, **Then** they see the reason for the latest failure and when the next attempt will be made, and attempts are spaced further apart rather than repeating immediately.
5. **Given** the pool is started and the server restarts, **When** it is running again, **Then** the desired capacity is unchanged, runners that were idle or busy are shown in their true state, and no extra runner is started.
6. **Given** every runner the pool starts, **When** its record is inspected, **Then** it shows that the native-ARM64 checks were measured and passed for that runner specifically, not inherited from an earlier one.
7. **Given** a started pool with one idle and one busy runner, **When** the repository is made public, **Then** within about a minute, and with no dashboard open, the idle runner is withdrawn, the busy runner finishes its job and its result is recorded, neither is replaced, and the pool shows that it needs action, why, and what to do; **When** the repository is private again, **Then** runners start again without an operator action in Running Man.

---

### User Story 2 - Lend the Mac more capacity, or take some back (Priority: P1)

The operator changes the capacity from the dashboard. Raising it starts more runners, up to what the Mac allows. Lowering it removes idle runners first and never interrupts a job that is running. A value above the Mac's local maximum is refused with an explanation.

**Why this priority**: Running more than one job at a time, and being able to give that capacity back, is the "lend more or take it back" outcome in the feature's own words.

**Independent Test**: With the Mac's local maximum set to 2, raise capacity to 2 and confirm two idle runners; try 3 and confirm it is refused naming the maximum of 2; start a long job, lower capacity to 1, and confirm the idle runner disappears while the job completes and is not replaced beyond one slot.

**Acceptance Scenarios**:

1. **Given** capacity 1 and a local maximum of 2, **When** the operator sets capacity to 2, **Then** a second runner starts and both are shown, with desired 2 and actual 2 once both are idle.
2. **Given** a local maximum of 2, **When** the operator tries to set capacity to 3, **Then** the change is refused, the message states that this Mac allows at most 2, and capacity is unchanged.
3. **Given** capacity 2 with one busy runner and one idle runner, **When** the operator sets capacity to 1, **Then** the idle runner is retired and removed, the busy runner continues to the end of its job, and afterwards exactly one runner is kept ready.
4. **Given** capacity 2 with both runners busy, **When** the operator sets capacity to 1, **Then** neither job is interrupted; when the first job finishes its runner is not replaced, and when the second finishes one replacement is started.
5. **Given** three jobs queued and capacity 2, **When** they run, **Then** at no moment are more than two runners of this pool present on the Mac or registered in GitHub, and the third job runs on a fresh runner once a slot frees up.
6. **Given** an idle runner is being retired because capacity was reduced, **When** GitHub hands it a job at that same moment, **Then** the job is honored: the runner is treated as busy and finishes the job, and is retired afterwards.
7. **Given** the operator clicks the same capacity value several times, or two browser tabs send the same change, **When** all requests are processed, **Then** the result is the same as one request and the number of runners never exceeds the capacity.

---

### User Story 3 - Drain the Mac, and Resume later (Priority: P1)

The operator needs the Mac back — for a meeting, a heavy local build, a reboot. They click **Drain**. Idle runners are withdrawn immediately, a job already running is allowed to finish, nothing new is started, and the dashboard says "draining" until it is certain nothing is left. Later they click **Resume** and the Mac goes back to the capacity it had.

**Why this priority**: Taking the Mac back safely is half of the feature's stated purpose, and it is the part that can lose work or mislead the operator if done carelessly.

**Independent Test**: With capacity 2 and one long job running, click **Drain**; confirm the idle runner disappears, the long job completes with its own result, the dashboard shows draining and then drained with both slots at zero; dispatch a new matching job and confirm it stays queued in GitHub; click **Resume** and confirm the queued job runs.

**Acceptance Scenarios**:

1. **Given** capacity 2 with one busy runner and one idle runner, **When** the operator clicks **Drain**, **Then** the idle runner is retired, the busy runner continues, no replacement is created for either, and the dashboard shows the pool as draining.
2. **Given** the pool is draining with a job still running, **When** that job finishes, **Then** its runner is cleaned up, no replacement starts, and — once GitHub shows no runner of this pool and the Mac has reported that no runner container remains — the dashboard shows the pool as drained with zero runners.
3. **Given** an idle runner is being retired by Drain, **When** GitHub hands it a job at that same moment, **Then** the job is honored and runs to completion; the pool stays draining until it has finished.
4. **Given** the pool is drained, **When** a new matching job is queued, **Then** it waits in GitHub and no runner is started for it.
5. **Given** the pool is drained and its capacity before draining was 2, **When** the operator clicks **Resume**, **Then** desired capacity is 2 again and two runners start.
6. **Given** the pool is draining and the Mac loses contact, **When** the operator looks at the dashboard, **Then** it does not show drained; it shows that the Mac is offline, when it was last in contact, and that what is still running there is not confirmed.
7. **Given** the operator clicks **Drain** (or **Resume**) repeatedly, **When** all clicks are processed, **Then** the effect is the same as one click.
8. **Given** the pool is drained and the browser is reloaded or the server restarted, **When** the dashboard is shown again, **Then** the pool is still drained and **Resume** still restores the earlier capacity.

---

### User Story 4 - See what the Mac is really doing (Priority: P2)

At a glance, without a terminal and without reading logs, the operator can tell which Mac is lending capacity, when it was last heard from, whether it is genuinely ARM64, whether its container engine is available, which repository it serves, how many runners are wanted and how many exist — and, for every runner, what it is doing, since when, and what to do if it failed.

**Why this priority**: The controls in Stories 1–3 are only trustworthy if the operator can see their effect truthfully. It is ranked below them because a minimal version of each control is testable with a cruder display.

**Independent Test**: Walk the pool through starting, idle, busy, draining, drained, a deliberately broken start (amd64-only image), and a stopped worker; confirm each is shown in distinct plain words with a time, and that the failed case tells the operator what to fix.

**Acceptance Scenarios**:

1. **Given** a paired Mac, **When** the operator opens the dashboard, **Then** they see the Mac's name, the time of last contact, its measured architecture and when that was last verified, whether its container engine is available and when that was measured, the connected repository, the desired capacity, the actual number of runners (idle, busy and starting), and the Mac's local maximum.
2. **Given** runners in various conditions, **When** the dashboard lists them, **Then** each shows its name, one of the states starting, idle, busy, draining, offline, failed or finished in plain language, and the time it entered that state.
3. **Given** a runner or a start attempt failed, **When** the operator reads its reason, **Then** it says what went wrong, what was observed, and what to do about it.
4. **Given** a runner has ended, **When** the operator looks at it, **Then** the outcome of the runner itself (finished, retired, stopped, failed) is shown separately from the result of the GitHub job it ran.
5. **Given** the GitHub job a runner handled is known, **When** the operator looks at that runner, **Then** there is a link to the run and its conclusion; **Given** it is not known, **Then** the job result is shown as "unknown" rather than inferred.
6. **Given** the Mac has not been heard from recently, **When** the operator looks at the dashboard, **Then** the pool and its runners are shown as offline with their last known state and the time of last contact, and never as stopped, drained or cleaned up.
7. **Given** the Mac's container engine is not running, **When** the operator looks at the dashboard, **Then** it says the engine is unavailable on the Mac and that runners cannot start until it is.
8. **Given** any change of state, **When** the dashboard is open, **Then** it updates without a manual reload.

---

### User Story 5 - The Mac owner decides how much the Mac will lend (Priority: P2)

Whoever sits at the Mac sets the most runners it will ever host at once. The dashboard shows that number and cannot go above it. If the owner lowers it, the Mac sheds runners politely — idle ones first — and the dashboard shows why capacity went down.

**Why this priority**: It is the safeguard that makes lending a personal machine acceptable. Story 2 needs it to go above one slot; with the default of one, Stories 1 and 3 work without it.

**Independent Test**: On the Mac, set the local maximum to 2 and confirm the dashboard shows it; set capacity to 2 from the dashboard; on the Mac, lower the maximum to 1 while both runners are idle and confirm one runner is retired, the dashboard shows capacity 1 and says the Mac's limit caused the change.

**Acceptance Scenarios**:

1. **Given** a freshly paired Mac whose owner has set nothing, **When** the operator views the dashboard, **Then** the local maximum is shown as 1.
2. **Given** the Mac owner sets the local maximum to 2 on the Mac, **When** the Mac next contacts the server, **Then** the dashboard shows a local maximum of 2 and accepts a capacity of 2.
3. **Given** capacity 2 and the Mac owner lowers the local maximum to 1, **When** the Mac reports it, **Then** the saved capacity becomes 1, an idle runner is retired first, a busy runner is allowed to finish, and the dashboard states that the Mac's limit lowered the capacity.
4. **Given** the local maximum was lowered and then raised again, **When** the operator views the dashboard, **Then** capacity is still the lower value until the operator raises it.
5. **Given** the server asks the Mac to start more runners than its local maximum allows (for any reason), **When** the Mac receives the request, **Then** it declines before any registration is requested from GitHub, and the dashboard shows that the Mac declined because of its limit.
6. **Given** the dashboard or the server, **When** anyone tries to change the Mac's local maximum from there, **Then** there is no way to do so.

---

### User Story 6 - Prove it with a two-slot test (Priority: P3)

Someone with a suitable Mac follows a written procedure — two slots, three queued jobs, a drain during a long job, a resume, and a disconnected worker — and saves redacted evidence of what happened, or the feature states plainly that this has not been done yet.

**Why this priority**: The behavior is built and test-covered without it; the live run is what earns trust, and it needs hardware that is not always at hand.

**Independent Test**: Follow only the written procedure on a Mac whose local maximum is at least 2 and end with saved, redacted evidence for each step — or with each step explicitly marked as pending.

**Acceptance Scenarios**:

1. **Given** the written two-slot procedure, **When** it is followed on a suitable Mac, **Then** each of the following is observed and recorded: at most two concurrent runners with three jobs queued; the third job on a fresh runner; a long job surviving a drain; both slots reaching zero; a new job waiting until Resume; and a stopped worker never shown as confirmed stopped.
2. **Given** the live procedure has not been run, **When** a reviewer reads the feature's evidence, **Then** every step is explicitly marked as pending and none is described as passed.
3. **Given** the same flows, **When** the automated tests run without a Mac or GitHub, **Then** they exercise the same sequence against stand-ins, and this is described as not being a substitute for the live run.

---

### Edge Cases

- **Start while the Mac is offline**: the wish is saved; the dashboard says the Mac is offline and nothing will start until it returns; when it returns, runners start up to the capacity.
- **The Mac goes offline while runners are idle or busy**: they are shown as offline with their last known state. No replacements are created while the Mac is out of contact. Nothing is shown as stopped until the Mac, or GitHub together with a later report from the Mac, confirms it.
- **The Mac returns after being offline**: it reports what is actually running; runners that vanished are cleaned up and shown as failed with the reason; the pool then refills to the desired capacity if it is started.
- **A job arrives at the exact moment an idle runner is retired** (reduction or drain): the job wins; the runner finishes it.
- **Drain while a runner is still starting**: a runner not yet registered is cancelled without ever appearing in GitHub; one already registered is withdrawn and its container removed.
- **Resume while the last jobs of a drain are still running**: allowed; those runners still count against the capacity, so only the remaining slots are filled.
- **Capacity lowered below the number of busy runners**: nothing is interrupted; finished runners are not replaced until the count is at or below the new capacity.
- **Local maximum lowered while the Mac is running more than that**: no job is killed; the Mac starts nothing new until it is back under its limit.
- **An older worker that does not report a local maximum**: treated as allowing one runner.
- **Replacement fails every time** (wrong image, engine down, GitHub access lost): attempts are spaced out up to five minutes apart; the dashboard shows the latest reason and the next attempt time.
- **The operator stops one runner by hand**: it is cleaned up as in 002 (with the busy warning), and because the pool is started it is replaced. To have fewer runners, lower the capacity or drain.
- **The operator wants to change the repository, the deployment label, the runner image, or unpair the Mac**: allowed only once the pool is drained and confirmed empty; the dashboard explains that draining comes first. The one exception is unpairing a Mac that is out of contact, next.
- **The Mac is lost and will never confirm that its containers are gone**: it can still be unpaired once the pool is not started, no runner is unfinished and every GitHub registration is recorded as removed. The operator drains and stops the runners still listed; each is given up after 2 minutes without contact. A container that can take no new job may be left on that Mac.
- **The repository is made public, or the GitHub connection loses access to it, while runners are idle**: they are withdrawn, registration first; a job already running finishes. Until the change is noticed, up to about a minute, an idle runner can still take a job, and that job is then allowed to finish. If GitHub refuses the withdrawal because access is gone, the runner stays listed as still being withdrawn, the dashboard says so, and the operator can **Stop** it.
- **GitHub cannot be reached, or answers only that it is asked too often**: this is not an answer about the repository. No idle runner is withdrawn because of it; after 5 minutes without an answer nothing new is started either.
- **The repository is renamed**: it is still the trusted repository. Idle runners launched under the old name are replaced by ones under the new name; the pool needs no action.
- **GitHub is unreachable**: desired state is still accepted and saved; runner states that depend on GitHub are shown as last known; a drain is not shown as complete until GitHub can confirm.
- **Cleanup of an ended runner is unconfirmed or partly failed**: that runner keeps holding its slot (so the Mac is never over-committed) and is shown as needing cleanup, with the retry offered in 002.
- **Upgrade from 002 while a runner is waiting or busy**: that runner continues and is cleaned up normally; the pool is not started by the upgrade, so nothing replaces it until the operator clicks **Start**.
- **Two operators' browser tabs act at once** (Drain in one, raise capacity in the other): each request is applied in the order received; the dashboard in both tabs converges on the same saved state.

## Requirements *(mandatory)*

### Functional Requirements

**Scope and what is carried over**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on Hola; everything in this spec MUST work on an ordinary container host, and deployment to Hola MUST remain a matter of configuration and documentation only.
- **FR-002**: Only an authenticated operator MUST be able to view the dashboard or start, change, drain or resume capacity; operator identity MUST NOT be accepted on the channel the Mac uses.
- **FR-003**: This release MUST support exactly one paired Mac, one trusted private repository and one runner pool (Linux / ARM64 / disposable container on that Mac).
- **FR-004**: Every runner started under this feature MUST go through the launch and cleanup path established in 002, per runner and every time: the native-ARM64 checks measured on the Mac and re-evaluated by the server before any registration is requested; a single-use, expiring launch configuration claimable only by the paired Mac; one job per runner; and removal of the container, the workspace and the registration when it ends.
- **FR-005**: The server MUST NOT contact any container engine; only the Mac controls its own engine. Long-lived GitHub credentials MUST stay on the server, and a runner's one-job launch configuration MUST never be stored, logged or placed on a command line.

**Desired capacity**

- **FR-006**: An authenticated operator MUST be able to start the pool with a single action (**Start**). A pool that has never had its capacity changed MUST start with a capacity of one.
- **FR-007**: An authenticated operator MUST be able to set the capacity to any whole number from 1 up to the Mac's local maximum, whether the pool is started or drained. Setting it while drained MUST change what **Resume** restores and MUST NOT start any runner.
- **FR-008**: The system MUST refuse a capacity above the Mac's local maximum, leave the saved capacity unchanged, and tell the operator what the maximum is and that it is set on the Mac.
- **FR-009**: The desired state — whether the pool is started or drained, and its capacity — MUST be saved on the server and MUST survive browser reloads, server restarts and restarts of the Mac worker.
- **FR-010**: Start, capacity change, Drain and Resume MUST each be safe to repeat: repeating a request, or sending it from several browser windows, MUST have the same result as sending it once. No operator action may start a runner directly; runners are started only to close the gap between desired and actual capacity.
- **FR-011**: Start, Resume and capacity changes MUST be accepted while the Mac is not in contact, MUST be shown as not yet in effect, and MUST take effect when the Mac returns. Drain MUST be accepted at any time.

**The Mac's local maximum**

- **FR-012**: The person in control of the Mac MUST be able to set, on the Mac, the largest number of runners it will host at once: a whole number from 1 to 8, which is 1 until changed. It MUST NOT be changeable from the dashboard or by the server.
- **FR-013**: The Mac MUST report its local maximum to the server, and the dashboard MUST show it. A Mac that has not reported one MUST be treated as allowing 1.
- **FR-014**: The Mac MUST enforce its local maximum itself: it MUST NOT run more runner containers at once than the maximum whatever it is asked, and MUST decline an excess start before any registration is requested from GitHub, with the reason shown in the dashboard.
- **FR-015**: When the reported local maximum is lower than the saved capacity, the system MUST lower the saved capacity to the maximum, record that the Mac's limit caused the change, show this to the operator, and apply the reduction rules in FR-021. It MUST NOT raise capacity by itself when the maximum is later raised.

**Keeping runners ready**

- **FR-016**: While the pool is started, the Mac is in contact, its container engine is available and the repository connection is usable, the system MUST start runners until the number of occupied slots equals the capacity.
- **FR-017**: A slot MUST count as occupied by every runner that is starting, idle or busy, and by any ended runner whose container has not been confirmed removed. The number of occupied slots MUST NOT exceed the capacity as a result of any start, and MUST never exceed the local maximum.
- **FR-018**: When a runner ends for any reason while the pool is started, the system MUST replace it automatically with a fresh runner that shares nothing with the one it replaces: a new name, a new container, a clean workspace, its own verification and its own launch configuration.
- **FR-019**: The system MUST NOT start replacements while the pool is drained or draining, while the Mac is not in contact, or while the repository connection cannot manage runners, and MUST show which of these is the reason.
- **FR-020**: When runners repeatedly fail before becoming available, the system MUST keep retrying with an increasing wait between attempts, never more than 5 minutes, MUST show the latest failure reason and the time of the next attempt, and MUST reset the wait when a runner becomes available or the operator changes the desired state (repeating an unchanged request does not).

**Reducing capacity**

- **FR-021**: When there are more runners than the capacity allows, the system MUST retire runners that have not yet become available first, then idle runners, and MUST never interrupt a busy runner on its own initiative. Busy runners beyond the capacity MUST be allowed to finish and MUST NOT be replaced.
- **FR-022**: Retiring an idle runner MUST NOT abandon a job. If GitHub assigns the runner a job before the retirement takes effect, the system MUST treat the runner as busy, let the job finish, and record that the job took precedence.

**Drain and Resume**

- **FR-023**: An authenticated operator MUST be able to **Drain** the pool with a single action: the effective capacity becomes zero, the capacity it had is remembered, runners that are starting or idle are retired, no replacement is created, and busy runners are allowed to finish.
- **FR-024**: The dashboard MUST show the pool as draining from the moment Drain is accepted until both of the following are true: GitHub reports no remaining registration for any runner of this pool, and the Mac — in a report made after the drain began — states that no runner container of this pool remains. Only then may it show the pool as drained.
- **FR-025**: When the Mac is not in contact, or its latest report predates the action in question, the system MUST NOT show the pool as drained, nor any runner as stopped, removed or cleaned up, on the strength of that silence. It MUST show the last known state, the time of last contact, and that the current state is unconfirmed.
- **FR-026**: An authenticated operator MUST be able to **Resume** a drained or draining pool with a single action, which restores the capacity it had before the drain (subject to FR-015) and lets runners start again.
- **FR-027**: While the pool is drained, no runner of this pool may be available to GitHub, so that a new matching job waits in GitHub until Resume.

**What the dashboard shows**

- **FR-028**: The dashboard MUST show, for the paired Mac: its name; the time of last contact; its architecture as established by measurement and when that was last verified; whether its container engine is available, as measured on the Mac, and when; the connected repository; the desired capacity; the actual capacity broken down into starting, idle and busy; and the local maximum.
- **FR-029**: The dashboard MUST show the pool's condition in plain language as exactly one of: not started, starting, idle, busy, draining, drained, offline, failing to start, or needs action (FR-042) — with offline taking precedence whenever the Mac is not in contact.
- **FR-030**: For each runner the dashboard MUST show its name, its state in plain language (starting, idle, busy, draining, offline, failed or finished), the time of its last state change, and — when it failed or could not be cleaned up — a reason that states what went wrong, what was observed, and what the operator can do.
- **FR-031**: The dashboard MUST present how the runner itself ended (finished after a job, retired, stopped by the operator, or failed) separately from the conclusion of the GitHub job it handled. When the job is known it MUST link to the run and show its conclusion; when it is not known it MUST say "unknown" and MUST NOT infer a job result from how the runner ended.
- **FR-032**: The dashboard MUST update without a manual reload, and after a reload MUST show the saved desired state and the current known state.
- **FR-033**: The dashboard MUST keep showing recently ended runners, with the information in FR-030 and FR-031, so the operator can see what happened to earlier jobs.
- **FR-034**: An authenticated operator MUST still be able to stop an individual runner as in 002 (a busy runner only after an explicit warning and confirmation). While the pool is started, a stopped runner is replaced under FR-018.
- **FR-035**: Changing the repository, the deployment label or the runner image, and unpairing the Mac, MUST be possible only while the pool is drained and confirmed empty; otherwise the dashboard MUST explain that the pool has to be drained first. Unpairing a Mac that is **out of contact** MUST be possible when the pool is not started, no runner is unfinished and every GitHub registration of its runners is recorded as removed: only a container that the Mac has not confirmed removed is disregarded, because a lost Mac can never confirm it.

**Isolation**

- **FR-036**: Runners that exist at the same time MUST share no workspace and no storage, and each MUST be given its own network. Whether a network path from one job container to another then exists depends on the Mac's container engine, so it MUST be **measured on the Mac** (never inferred from the engine's name) and reported: an attempt to connect from a container on one network to a container on another, where any answer — a refused connection included — counts as reachable and only silence as not reachable. The result (isolated, not isolated, unknown) MUST be shown to the operator and on the Mac. Where it is "not isolated", a warning MUST be shown wherever more than one runner is wanted or chosen, and a quieter note where it is unknown or was never reported. The result MUST NOT limit, lower or refuse capacity: how many runners run together is the operator's decision. *(Revised 2026-12-26 after the first live run found an engine that routes between its networks; before, this required that no network path exist.)*
- **FR-037**: No job container may receive the Mac's pairing credential, any long-lived GitHub credential, another runner's launch configuration, or access to the Mac's container-engine control channel.

**Records**

- **FR-038**: The system MUST record every change of desired state (start, capacity change, drain, resume, and reductions caused by the Mac's limit) with its time, its cause and — for operator actions — who made it; and for each runner why it was started (first fill or replacement) and why it ended (job finished, retired by a reduction, retired by a drain, stopped by the operator, or failed).

**Validation and relation to earlier work**

- **FR-039**: The project MUST include a written two-slot acceptance procedure covering: three queued jobs with at most two concurrent runners; the third job on a fresh runner; a drain during a long job; both slots reaching zero; a new job waiting until Resume; and a stopped or disconnected worker never shown as confirmed stopped. Redacted evidence of a live run MUST be saved with the feature, or each step MUST be explicitly marked as pending rather than implied to have passed.
- **FR-040**: This feature supersedes the one-runner-at-a-time rules of 002: its single **Start one runner** action (002 FR-023), its ban on automatic replacement and on a second runner (002 FR-029), its "no replacement occurred" outcome (002 SC-009), and the part of 002 FR-039 that limits the dashboard to that action. Upgrading an existing installation MUST preserve the GitHub connection, the Mac pairing and the runner history; MUST leave the pool not started, so that nothing starts until the operator clicks **Start**; and MUST let a runner that was active during the upgrade finish and be cleaned up normally.
- **FR-041**: Work this feature defers MUST be recorded as tracked issues in the project's repository rather than as notes in the code.

**When the repository can no longer be trusted**

- **FR-042**: While any runner is unfinished, the system MUST check at least about once a minute, whether or not a dashboard is open, that the connected repository is still private and that the GitHub connection can still manage its runners. When GitHub answers that it is not, the system MUST withdraw every runner that has not taken a job, by the retirement rules of FR-021 and FR-022; MUST let a running job finish; MUST NOT register or start any runner; MUST show that the pool needs action, with the reason and what to do; MUST keep the desired state; and MUST record the change under FR-038. Runners MUST start again by themselves only once a check passes. A check that gets no answer MUST NOT withdraw anything.

### Key Entities

- **Operator**: The authenticated person who administers Running Man from the dashboard. Single role, as in 002.
- **Mac owner**: Whoever controls the paired Mac locally. May be the same person as the Operator; acts on the Mac rather than through the dashboard, and has the final say on how much the Mac lends.
- **Host**: The one paired Apple Silicon Mac (from 002), now also carrying what it reports about itself over time: its local maximum, whether its container engine is available, and which runner containers it currently has.
- **Runner Pool**: The set of runners the Host keeps ready for the connected repository as one Runner Offering (Linux / ARM64 / disposable container). Exactly one in this release.
- **Desired Capacity**: What the Operator has asked for: whether the pool is started or drained, and the number of runners to keep ready (1 up to the local maximum). Saved on the server.
- **Actual Capacity**: What exists right now: the number of runners that are starting, idle and busy.
- **Local Maximum**: The largest number of runners the Mac owner allows at once (1–8, initially 1). Set on the Mac, reported to the server, enforced by both.
- **Slot**: One unit of capacity. Occupied by a starting, idle or busy runner, or by an ended runner whose container is not yet confirmed removed.
- **Runner**: One disposable, one-job runner (from 002), now also recording why it was started, whether it has been asked to retire and why, and how its process ended, separately from the Job Result.
- **Job Result**: The conclusion GitHub reports for the job a Runner handled, with a link to the run — or "unknown".
- **Capacity Change Record**: One entry per change of Desired Capacity: when, what changed, the cause, and who (for operator actions).
- **Validation Evidence**: The saved, redacted record of the live two-slot test — or an explicit "pending" marker for each step.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: With capacity 2 and three matching jobs queued at once, at no time are more than two runners of this pool present on the Mac or registered in GitHub, and all three jobs complete.
- **SC-002**: The third of those jobs runs on a runner whose name differs from the first two, and that runner is available within 2 minutes of a slot freeing up (runner image already present on the Mac).
- **SC-003**: After any runner ends while the pool is started, a replacement is available in GitHub within 2 minutes, with no operator action.
- **SC-004**: When Drain is clicked during a long job at capacity 2: the idle runner is gone from GitHub within 1 minute; the long job completes with its own conclusion; and within 1 minute of that job ending both slots are at zero and the dashboard shows drained.
- **SC-005**: While the pool is drained, a newly queued matching job stays queued for at least 5 minutes, and starts within 2 minutes of clicking Resume.
- **SC-006**: 100% of attempts to set a capacity above the Mac's local maximum are refused, with the maximum stated in the message.
- **SC-007**: Ten rapid repetitions of each of Start, the same capacity value, Drain and Resume leave the system in the same state as one, and the number of runners never exceeds the capacity at any point.
- **SC-008**: With the Mac worker stopped or disconnected, the dashboard shows the Mac as offline within 90 seconds and at no time shows the pool as drained or any of its runners as confirmed stopped until the Mac reports again.
- **SC-009**: After a browser reload and after a server restart, the desired capacity and the started/drained state are exactly as before, and no additional runner has been started.
- **SC-010**: Lowering capacity from 2 to 1 with one busy and one idle runner removes the idle runner within 1 minute and the busy runner's job completes.
- **SC-011**: For every failed start in the documented failure cases (wrong image platform, container engine unavailable, Mac limit reached, GitHub access lost), an operator can tell from the dashboard alone what to fix.
- **SC-012**: For every ended runner the dashboard shows the runner's own outcome and the job's result as two separate facts, and shows "unknown" for the job in 100% of cases where no job could be matched.
- **SC-013**: An inspection of two job containers running at the same time finds no shared files, and no pairing credential, long-lived GitHub credential or container-engine control channel in either. Network reachability from one to the other is measured and reported, and the inspection by hand agrees with the measurement: either none (isolated), or the operator is warned that runners on this Mac can reach each other wherever more than one is wanted. A refused connection is reachability.
- **SC-014**: After the one-time setup from 002, the operator performs Start, a capacity change, Drain and Resume entirely from the dashboard, with no terminal use and no edit to any workflow file.
- **SC-015**: Redacted evidence for each step of the two-slot test is saved with the feature, or each step is explicitly marked "live validation pending".
- **SC-016**: After the repository is made public with GitHub reachable, no idle runner of the pool is left registered 90 seconds later, with no dashboard open, and no running job was interrupted.

## Assumptions

- **Feature 002 is the foundation, and its live proof is still outstanding**: the single-runner launch, verification and cleanup path exists and passes its automated tests, but has not yet been exercised on a real Mac with real GitHub. Anything in this feature that depends on behavior only a live run can confirm is validated live and marked pending until then.
- **Operator and Mac owner are trusted and often the same person**: the local maximum protects the Mac from the dashboard, not from its own owner.
- **The capacity ceiling of 8 is a safety bound for a personal machine**, not a performance claim. How many concurrent jobs a given Mac can usefully run is the Mac owner's judgment; this feature does not measure or limit CPU, memory or disk per runner.
- **The Mac worker still runs in the foreground while the Mac is awake and logged in** (002). Running as a service, starting at login and surviving sleep remain MVP 03. A sleeping Mac is simply "offline" here.
- **"In contact" keeps its 002 meaning**: the Mac has been heard from within the last 60 seconds.
- **Job assignment is entirely GitHub's**: Running Man does not look at the job queue, does not start runners in response to queued jobs, and does not choose which job a runner takes. Capacity is a standing number, not a reaction to demand.
- **Workflows are not edited**: jobs target the same four labels as in 002 (`self-hosted`, `linux`, `ARM64` and the deployment-specific label).
- **Trusted workflows only** (002): the repository is private and its contributors trusted. Isolation between concurrent job containers is whatever the Mac's container engine gives separate containers on separate networks, which on some engines does not include the network; that part is measured and the operator warned (FR-036), not enforced. Stronger sandboxing is out of scope.
- **All runners in the pool use the same verified runner image and labels**, as configured in 002's settings.
- **Recently ended runners** means the most recent twenty, as in 002; full history stays on the server for later reporting.
- **An in-progress job is never interrupted by the system on its own initiative**; only the operator's explicit, confirmed stop of a busy runner (002) or a failure on the Mac can do that.
- **Where 002 conflicts with this spec on single-runner behavior, this spec governs** (see FR-040); every other requirement of 002 continues to apply.

## Out of Scope

- Charts, graphs and historical dashboards.
- Cost accounting and usage reporting beyond the records in FR-038.
- Predictive or demand-driven scaling: looking at GitHub's queue, scaling on schedule, or scaling to zero when idle.
- A second host, multi-host scheduling and placement policy.
- More than one repository, organization-level runners and runner groups.
- More than one runner pool, or any offering other than Linux / ARM64 / disposable container (macOS execution, Xcode).
- Per-runner CPU, memory or disk limits, and weighting slots by machine size.
- Setting or overriding the Mac's local maximum from the dashboard.
- Running the Mac worker as a background service, start at login, and recovery after sleep (MVP 03).
- Notifications (email, chat) about capacity changes or failures.
- Roles and permissions beyond the single operator.
- Running untrusted workflows or hardening beyond the trusted-pilot boundary.
