# Feature Specification: Run macOS Jobs on the Paired Mac

**Feature Branch**: `005-macos-jobs`

**Created**: 2026-12-25

**Status**: Draft

**Input**: User description: "In get2knowio/running-man, add macOS ARM64 jobs on the same Apple Silicon Mac immediately after the Linux ARM64 Docker MVP. As the operator I want to enable macOS in the Hola dashboard using the existing pairing and GitHub connection. Linux workflows must keep working unchanged. Present two independently controllable targets on one host. Reuse Start, Drain, Resume, status and recovery. Identify guest OS, CPU architecture and execution method separately. Respect the Mac owner's total capacity across both targets. Default to one macOS job at a time. If the requested environment is unavailable, explain why and leave the job queued. Never substitute Linux or an Intel runner. Evaluate a fresh Tart macOS VM per job first. Verify supported host and guest versions, licensing, image preparation, disk, memory, startup time and clean teardown on this Mac. Document the choice and any prerequisites. Never silently fall back to running workflow code in the operator's macOS session. Keep personal files, the host keychain, management credentials and other workspaces inaccessible to jobs. Use one-job registrations and clean up only owned resources after success, cancellation, failure or interrupted startup. Accept when a real GitHub Actions workflow selects the macOS target, reports macOS, ARM64, Darwin and arm64, and executes a macOS-specific command. Run the original Linux proof unchanged. Drain only macOS and verify Linux remains available within the host limit. Verify a second macOS job cannot see a file from the first. Test recovery from a missing image and Mac sleep. Capture redacted evidence. Treat Xcode, signing and App Store delivery as separate requirements unless a workload calls for them."

**Source prompt**: Notion · Spec Prompts · "Running Man — ARM64 04 — Run macOS jobs on the paired Mac" (Sequence 4). Stated dependency: "First release after the Docker MVP (01–03). Plan alongside Docker and ship before multi-host scheduling." The same Notion page proposes the proof workflow reproduced under FR-043.

## Overview

Features 002, 003 and 004 built the "Docker MVP": one paired Apple Silicon Mac that keeps verified, disposable, native **Linux** ARM64 runners ready for one trusted private repository, with a capacity the operator controls, Drain and Resume, and recovery after sleep. Feature 002 deliberately recorded four things about every runner as separate facts — which host ran it, which operating system it ran as, which CPU architecture, and by what execution method — so that the same Mac could later offer something else without changing what "host" means (002 FR-033).

This feature is that "something else". The same paired Mac, through the same pairing and the same GitHub connection, gains a second **target**: **macOS / ARM64 / disposable virtual machine**. A workflow that asks for a macOS runner gets one: a fresh macOS virtual machine created for that single job and destroyed afterwards. The existing Linux target — Linux / ARM64 / disposable container — keeps working exactly as before, with no change to any workflow that uses it.

The two targets are controlled independently. Each has its own Start, capacity, Drain and Resume, its own status and its own reasons when something is wrong. What they share is the Mac: the Mac owner's **local maximum** (003) bounds the two together, and by default the macOS target runs one job at a time.

Three things in the request shape everything else:

1. **Never substitute.** A workflow that asks for macOS is served by a genuine, native, Apple Silicon macOS guest or it is not served. If the macOS environment is unavailable, the dashboard says why and the job stays queued in GitHub. A Linux runner, an Intel or translated runner, or the Mac owner's own macOS session is never used in its place.
2. **Evaluate before building.** The request names one candidate — a fresh Tart virtual machine per job — and asks for it to be evaluated *on this Mac*: host and guest versions, licensing, image preparation, disk, memory, startup time, clean teardown. None of that can be measured where this specification was written. The evaluation is therefore a recorded, live **go/no-go gate** that comes before the macOS launch path is built, and every value it must produce is marked **PENDING** until someone produces it.
3. **Jobs are guests, not residents.** A macOS job must not be able to reach the Mac owner's files, the Mac's keychain, Running Man's own credentials, or another job's workspace, and nothing a job writes may be visible to the next job.

Running Man remains a standalone Dockerized application with no built-in dependency on Hola. Where the source prompt says "the Hola dashboard", this spec reads "the Running Man dashboard"; the reference installation is ordinary Docker Compose behind an authenticating reverse proxy, and Hola is one optional place to deploy it.

**What this feature stands on is not yet proven.** 002 is implemented and covered by automated tests; its live validation on a real Mac is pending (`specs/002-first-arm64-job/evidence/README.md`). 003 (`specs/003-mac-capacity-control`) and 004 (`specs/004-sleep-recovery-qualification`) exist as specification, plan and task list and are not implemented. This feature builds on all three as designed, is implemented after them, and does not claim that any of them — or anything about virtual machines on a real Mac — has been observed live.

## Clarifications

### Session 2026-12-25

Answered unattended: the user was not available interactively, so for every question the recommended, most defensible option was chosen and accepted automatically. The first entry records a decision the user has already stated and that takes precedence over the source prompt's wording.

- Q: What is Running Man's relationship to Hola in this feature? → A: None built in, as in 002, 003 and 004. "The Hola dashboard" is read as "the Running Man dashboard"; the reference installation is ordinary container tooling behind an authenticating reverse proxy, and Hola remains an optional deployment recipe (user decision, carried from 2026-12-24).
- Q: How do the two targets share the Mac owner's local maximum? → A: The local maximum (003: 1–8, set on the Mac) is the total for the Mac. One runner of either target occupies one slot. The capacities of the targets that are **started** may not add up to more than the local maximum: a Start, Resume or capacity increase that would exceed it is refused with an explanation of the current split and what to lower. No target ever takes room from the other on its own initiative. If the Mac owner lowers the local maximum below the current total, the macOS target's capacity is lowered first, then the Linux target's; if even one slot each no longer fits, the Linux target keeps the slot and the macOS target waits, visibly, without being drained (auto-accepted; Linux has priority because the request says Linux workflows must keep working unchanged).
- Q: What does "default to one macOS job at a time" bound, and who may raise it? → A: The macOS target starts with a capacity of 1. The Mac owner separately sets, on the Mac, a **macOS maximum** — 1 or 2, initially 1 — and the dashboard cannot exceed it. Two is the ceiling because Apple's macOS virtualization is understood to allow at most two macOS virtual machines running at once on one Mac (recorded as an assumption to confirm in the evaluation, not as an established fact) (auto-accepted).
- Q: What happens if the Tart evaluation fails its gate? → A: The macOS target is not shipped as runnable, the reasons and measurements are recorded, and the decision returns to the user with one named next candidate to evaluate under the same gate. Under no outcome — failed evaluation, missing prerequisite, failed start — does Running Man run workflow code in the Mac owner's macOS session or in any environment that outlives the job (auto-accepted).
- Q: May a macOS job reach the Mac's own network services or other devices on the local network? → A: No. A macOS job gets outbound internet access (it must reach GitHub) and nothing else: not services listening on the Mac itself, not other machines on the local network, not other job environments. If the Mac cannot provide that separation, the macOS target is reported as not ready with that reason; it does not start with weaker separation by itself (auto-accepted).
- Q: Who obtains the virtualization tool and the macOS guest image? → A: The Mac owner, by explicit, documented steps on the Mac. Running Man neither installs the tool nor downloads a guest image on its own initiative — an image is tens of gigabytes and both carry licence terms the owner must accept. A missing tool or image is a measured "not ready" reason with the step to take, never a silent download during a job start (auto-accepted).
- Q: 002 gives a launch configuration two minutes to be claimed. Is that enough when a virtual machine has to start first? → A: No. Verification must happen inside the very guest that will run the job, before any registration is requested, so the guest has to be running before the claim. For the macOS target a launch configuration is valid for 10 minutes instead of 2; everything else about it (single use, paired Mac only, minted only after verification passes) is unchanged. The Linux target keeps 2 minutes. The real startup time is one of the evaluation's measurements (auto-accepted).
- Q: Do the two targets need different deployment labels? → A: Yes. The macOS target has its own operator-settable label (default `running-man-macos`), which must differ from the Linux target's (default `running-man-mac`), so that a workflow naming only a deployment label can never land on the other operating system (auto-accepted).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Enable macOS and run a real macOS job in a fresh virtual machine (Priority: P1)

The operator opens the dashboard and sees, on the Mac they already paired, a second target: macOS. Its prerequisites on the Mac have been met and the dashboard says so. The operator clicks **Start** on the macOS target. A runner appears as idle for the repository in GitHub, carrying macOS labels. The operator dispatches the macOS proof workflow; GitHub assigns it to that runner; the job prints the runner name, `macOS`, `ARM64`, `Darwin arm64` and the macOS product version. When the job ends, the virtual machine it ran in no longer exists, the registration is gone, and a fresh runner in a fresh virtual machine is ready for the next job.

**Why this priority**: This is the outcome the feature exists for. Everything else is a guard around it or a precondition for trusting it.

**Independent Test**: With the Linux target untouched and the macOS prerequisites in place, click **Start** on the macOS target, dispatch the macOS proof workflow, and confirm it completes on the named runner reporting macOS / ARM64 / Darwin / arm64 and a macOS version, and that afterwards no virtual machine and no registration from that run remain.

**Acceptance Scenarios**:

1. **Given** a paired Mac, a connected repository and a Mac that meets the macOS prerequisites, **When** the operator opens the dashboard, **Then** a macOS target is shown for that Mac as not started, with its operating system, architecture and execution method named separately, and no new pairing or GitHub connection is asked for.
2. **Given** that target, **When** the operator clicks **Start**, **Then** its desired capacity is 1, one runner goes from starting to idle, and that runner is available in GitHub with the labels `self-hosted`, `macOS`, `ARM64` and the macOS deployment label (default `running-man-macos`).
3. **Given** that runner is idle, **When** the macOS proof workflow is dispatched, **Then** GitHub assigns it to that runner and the job output shows the runner name from the dashboard, `macOS`, `ARM64`, `Darwin arm64`, and a macOS product version obtained by a command that exists only on macOS.
4. **Given** the job has ended, **When** the runner exits, **Then** the virtual machine it ran in is removed from the Mac, the registration is withdrawn from GitHub, and a replacement runner in a new virtual machine becomes idle without operator action.
5. **Given** a macOS runner, **When** its record is inspected, **Then** it shows the host, the guest operating system and version, the architecture, the execution method, the identity of the guest image it was created from, and the results of every check measured for that runner.
6. **Given** the macOS target is started, **When** the operator looks at the Linux target, **Then** its desired state, its runners and its labels are exactly as they were before macOS was started.

---

### User Story 2 - Serve a macOS request with genuine macOS on Apple Silicon, or not at all (Priority: P1)

Before any macOS runner is registered, the Mac proves from measurements — not from an image's name, a label or a setting — that the job would run in a real macOS guest, natively on Apple Silicon, inside a disposable virtual machine that is not the Mac owner's own session. If any part of that cannot be shown, no runner is registered, the workflow job stays queued in GitHub, and the dashboard says exactly which check failed, what was observed, and what to do. Nothing else is started in its place.

**Why this priority**: A macOS job that quietly ran on Linux, under translation, or in the owner's login session would look like success while breaking the purpose of the target and the safety of the Mac. Failing closed matters as much as the happy path.

**Independent Test**: With the macOS target started, remove the guest image from the Mac and dispatch the macOS proof workflow. Confirm the job stays queued, GitHub never lists a macOS runner, the dashboard names the missing image and the step to restore it, and no Linux runner beyond the Linux target's own capacity was started.

**Acceptance Scenarios**:

1. **Given** the guest image is not present on the Mac, **When** the macOS target would start a runner, **Then** no registration is requested, the target is shown as needing action with the image named and the step to obtain it, and a matching job remains queued in GitHub.
2. **Given** the virtualization tool is missing, too old, or cannot provide the required network separation, **When** the macOS target would start a runner, **Then** it is refused with a reason naming what was observed.
3. **Given** a guest that reports an operating system other than macOS, an architecture other than ARM64, or a translated process, **When** it is measured, **Then** the start is refused, the guest is removed, and no registration exists for that attempt.
4. **Given** a guest whose runner program is not a native ARM64 build (for example an Intel build that would run under translation), **When** it is measured, **Then** the start is refused with a reason naming the runner program.
5. **Given** the measurements cannot show that the environment is a virtual machine distinct from the Mac itself, or show that a folder of the Mac is visible inside it, **When** it is measured, **Then** the start is refused.
6. **Given** the Mac is already running as many virtual machines as it can — including ones Running Man did not create — **When** a macOS runner would start, **Then** it waits with that reason, the other virtual machines are not touched, and it starts when there is room.
7. **Given** any refusal or wait on the macOS target, **When** the operator looks at GitHub and at the Linux target, **Then** no Linux runner, no Intel or translated runner and no runner in the Mac's own session was started for the macOS request, and the macOS job is still queued.
8. **Given** every check passes, **When** the runner is started, **Then** the measured facts are recorded with that runner, including the guest's operating system, version and architecture as the guest itself reported them.

---

### User Story 3 - Two targets on one Mac, controlled separately, within one limit (Priority: P1)

The operator sees one Mac and two targets. They can start, resize, drain and resume either without affecting the other. The Mac owner's local maximum bounds both together, and the dashboard shows how the limit is currently split. When the operator drains only macOS, the Linux target stays available, and the room macOS gave up is not silently handed to anything.

**Why this priority**: "Linux keeps working unchanged" and "respect the Mac owner's total capacity" are both explicit requirements, and the place they can conflict is exactly here.

**Independent Test**: With a local maximum of 2, Linux started at capacity 1 and macOS started at capacity 1: try to raise Linux to 2 and confirm it is refused naming the limit and the split; drain macOS and confirm Linux still has its idle runner and a Linux job runs; raise Linux to 2 and confirm it is accepted; try to resume macOS and confirm it is refused with the explanation; lower Linux to 1 and resume macOS.

**Acceptance Scenarios**:

1. **Given** a local maximum of 2 with Linux started at 1, **When** the operator starts macOS at 1, **Then** both targets are started, each with one runner, and the dashboard shows the limit as fully allocated: 1 Linux, 1 macOS.
2. **Given** that state, **When** the operator tries to raise either target's capacity, **Then** the change is refused, nothing is saved, and the message states the Mac's limit, the current split, and that the other target must be lowered or drained first.
3. **Given** both targets started, **When** the operator clicks **Drain** on macOS, **Then** only macOS runners are withdrawn (an idle one at once, a busy one after its job), the Linux target's capacity and runners are unchanged, a Linux job dispatched during the drain runs normally, and macOS is shown as drained only when its own runners and virtual machines are confirmed gone.
4. **Given** macOS is drained, **When** the operator looks at the Linux target, **Then** its capacity has not been raised by itself; the freed room is shown as unallocated.
5. **Given** a local maximum of 1 and Linux started at 1, **When** the operator clicks **Start** on macOS, **Then** it is refused with an explanation that the Mac allows one runner in total and Linux is using it.
6. **Given** both targets started within a local maximum of 2, **When** the Mac owner lowers the local maximum to 1, **Then** the Linux target keeps its slot, the macOS target is shown as waiting for room on the Mac (not drained, not failed), a busy macOS job is allowed to finish, and the dashboard says the Mac's limit caused it.
7. **Given** the Mac owner has left the macOS maximum at 1, **When** the operator tries to set the macOS capacity to 2, **Then** it is refused, stating that this Mac allows one macOS job at a time and that the setting is made on the Mac.
8. **Given** three Linux jobs and two macOS jobs queued with a local maximum of 2, **When** they run, **Then** at no moment are more than two runners of both targets together present on the Mac or registered in GitHub.
9. **Given** any sequence of repeated Start, Drain, Resume and capacity requests on either target, **When** all are processed, **Then** the result equals the last distinct request per target and the total never exceeded the local maximum.
10. **Given** an installation upgraded from the Docker MVP, **When** it starts, **Then** the Linux target has the desired state it had, the macOS target exists as not started, and nothing macOS-related starts until the operator clicks **Start**.

---

### User Story 4 - A macOS job cannot reach the Mac or another job (Priority: P1)

The Mac belongs to a person. Its files, its keychain and its Running Man credentials are not available to a job. Each job gets a clean environment that no earlier job has touched and that no later job will see. When a job ends — by finishing, being cancelled, failing, or never properly starting — its environment is removed, and only things Running Man itself created are ever removed.

**Why this priority**: Lending a personal Mac to run macOS code is only acceptable if the boundary is real and checkable. A job that could read `~/Documents`, the login keychain, or the previous job's checkout would end the pilot.

**Independent Test**: Dispatch the isolation workflow in "write" mode, which writes a marker file in several places in the guest; after it ends, dispatch it in "check" mode and confirm the marker is found nowhere. During a job, confirm from inside it that no folder of the Mac is visible, the Mac's keychain items are absent, no Running Man credential is present, and the Mac's own network services and local network are unreachable.

**Acceptance Scenarios**:

1. **Given** a first macOS job wrote a file into its home folder, its workspace and a temporary folder, **When** a second macOS job runs afterwards, **Then** it finds none of those files.
2. **Given** a running macOS job, **When** it lists what it can see, **Then** no folder, volume or file of the Mac itself is visible to it, and nothing it writes appears on the Mac outside the virtual machine.
3. **Given** a running macOS job, **When** it inspects its environment, **Then** it finds no Mac pairing credential, no long-lived GitHub credential, no address or credential of the Running Man server, no other runner's launch configuration, no item from the Mac's keychain, and no way to control the Mac's container engine or other virtual machines.
4. **Given** a running macOS job, **When** it tries to connect to a service listening on the Mac, to another device on the local network, to a Linux job container or to another macOS job, **Then** the connection fails; a connection to GitHub succeeds.
5. **Given** a macOS runner ends — after a successful job, a cancelled job, a failed job, an operator stop, or a start that was interrupted before the runner came online — **When** cleanup runs, **Then** its virtual machine is removed and its registration is withdrawn, and if either could not be confirmed the dashboard says which and offers a retry.
6. **Given** virtual machines and guest images on the Mac that Running Man did not create — including ones with similar names, and including the guest image the macOS target is created from — **When** any cleanup, drain, reconciliation or revocation runs, **Then** none of them is stopped, changed or removed.
7. **Given** a job changes files inside its guest, **When** the next runner is created, **Then** it starts from the unmodified guest image.

---

### User Story 5 - The macOS target recovers from a missing image, a sleeping Mac and an interrupted start (Priority: P2)

The guest image is deleted to free disk space. The Mac's lid closes while a macOS job is running, or while a virtual machine is still starting. In each case the dashboard tells the truth, the Linux target is unaffected by a macOS-only problem, nothing is duplicated or left behind when things come back, and an interrupted job is reported with a link rather than re-run.

**Why this priority**: 004 makes the Linux target dependable through these events; the macOS target must not be the part of the product that quietly is not. It ranks below the P1 stories because each of them can be demonstrated on a Mac that stays awake with its image in place.

**Independent Test**: Start macOS, delete the guest image on the Mac, and confirm the target shows "needs action" with the image reason after a bounded number of checks and no registration ever appears; restore the image, click **Retry now**, and confirm one runner starts. Then sleep the Mac for a few minutes with an idle macOS runner and with a macOS job in progress, wake it, and confirm the counts on GitHub, on the Mac and on the dashboard agree and that a lost job is shown as interrupted with a link.

**Acceptance Scenarios**:

1. **Given** the macOS target is started and its guest image disappears from the Mac, **When** this is measured, **Then** launches for macOS are held without repeated attempts, the dashboard names the image and the recovery step, a queued macOS job stays queued, and the Linux target continues to start runners.
2. **Given** that hold, **When** the image is restored and the operator clicks **Retry now** (or the Mac reports the image present), **Then** one macOS launch is attempted and, on success, the hold clears.
3. **Given** an idle macOS runner and the Mac sleeps briefly, **When** it wakes and reports, **Then** the runner is kept if its virtual machine and registration both survived, and otherwise its leftovers are removed before a replacement starts; the totals on GitHub, on the Mac and on the dashboard agree.
4. **Given** a macOS job is running and the Mac sleeps, **When** it wakes, **Then** the job continues if it survived; if it did not, the dashboard shows the job as interrupted with the cause and a link to the run, and Running Man does not re-run it.
5. **Given** a macOS start was interrupted — the worker stopped, the Mac slept, or the virtual machine did not become usable within the bounded startup time — **When** contact and reconciliation complete, **Then** the half-started virtual machine is removed, any registration it obtained is withdrawn, the attempt is recorded with its reason, and nothing from it remains.
6. **Given** the worker program on the Mac is restarted while a macOS job is running, **When** it comes back, **Then** it does not remove a virtual machine in which a job may still be running; if the job could not be preserved it is reported as interrupted, never silently lost.
7. **Given** a failed check on the macOS target that retrying cannot fix, **When** the hold is in force, **Then** Linux launches are not held because of it, and the reverse holds too; only a cause that concerns the Mac as a whole (out of contact, reconciling, not genuine Apple Silicon) holds both.

---

### User Story 6 - Evaluate the virtual-machine approach on this Mac before building on it (Priority: P1)

Before the macOS launch path is built, someone with the Mac follows a written evaluation: install the candidate tool, obtain a guest image, and measure — on that Mac — which host and guest versions work, what the licence terms are, how the image is prepared, how much disk and memory a guest costs, how long a fresh guest takes to become usable, whether teardown leaves anything behind, whether the required separation holds, and whether a one-job credential can be handed to the guest without touching a disk, a log or a command line. The result is a recorded decision: go, or no-go with a named next step.

**Why this priority**: The request says "evaluate … first". It is P1 in importance and first in sequence: every later step of the macOS path depends on its answers, and none of them can be produced without the hardware.

**Independent Test**: Read the evaluation record. Either every item carries a measured value, the date, the versions measured and a go/no-go decision — or every item reads **PENDING** and the feature states that the macOS target has not been built.

**Acceptance Scenarios**:

1. **Given** the written evaluation, **When** it is carried out on the Mac, **Then** each of the following is recorded with its measured value: Mac model and macOS version; tool version; guest image identity and guest macOS version; licence terms as read, with where and when they were read; the image preparation steps actually needed; disk used by the image and by one job's guest; memory and processor share of one guest; time from start request to a usable guest and to an idle runner; and what remained on the Mac after teardown.
2. **Given** the measurements, **When** they are compared with the gate's stated thresholds, **Then** a decision of **GO** or **NO-GO** is recorded with its reasons and the name of who decided.
3. **Given** the evaluation has not been carried out, **When** a reviewer reads the feature's evidence, **Then** every item reads **PENDING**, and no document describes a measured value, a supported version or a passed check.
4. **Given** a **NO-GO**, **When** it is recorded, **Then** the macOS target is not offered as runnable, the named next candidate and the reason are recorded, a tracked issue is opened for it, and nothing falls back to the Mac owner's session.
5. **Given** a **GO**, **When** the prerequisites are written up, **Then** the Mac setup guide lists every step and every licence term the Mac owner must accept, with the versions the evaluation covered.

---

### User Story 7 - Prove the macOS target live and keep redacted evidence (Priority: P3)

Someone with the Mac, the repository and the prerequisites follows a written acceptance procedure and saves redacted evidence for each step: the macOS proof; the original Linux proof, unchanged; a drain of macOS alone with Linux still serving; the second-job-cannot-see-the-first check; recovery from a missing image; recovery from sleep. Or the feature states plainly that this has not been done.

**Why this priority**: The behaviour is built and test-covered without it; the live run earns the trust, and it needs hardware that is not always at hand.

**Independent Test**: Follow only the written procedure and end with saved, redacted evidence for each step — or with each step explicitly marked pending.

**Acceptance Scenarios**:

1. **Given** the procedure, **When** it is followed, **Then** each step's expected and actual result is recorded, with redacted links to the workflow runs.
2. **Given** the original Linux proof workflow from 002, **When** it is dispatched with both targets started, **Then** it passes without any edit to the workflow file and runs on a Linux runner.
3. **Given** the live procedure has not been run, **When** a reviewer reads the evidence, **Then** every step is marked pending and none is described as passed.
4. **Given** the same flows, **When** the automated tests run without a Mac or GitHub, **Then** they exercise them against stand-ins and are described as simulated, not as a substitute for the live run.

---

### Edge Cases

- **A workflow asks only for `self-hosted` and `ARM64`** (no operating-system label, no deployment label): GitHub may give it to either target's runner; that is the workflow's choice, not a substitution by Running Man. Every runner's labels still describe what it truly is, and the guide tells authors to name the operating system or the deployment label.
- **A macOS job is queued while the macOS target is not started, drained or held**: it waits in GitHub. Running Man does not look at the queue (003) and starts nothing in response; the dashboard shows the macOS target's state and reason.
- **The Mac owner removes the guest image while a macOS job is running**: the running job's own virtual machine is unaffected or fails on its own terms; the next start is refused for the missing image.
- **The guest image is replaced by a different one under the same name**: runners already running are not disturbed; the next start is measured against the new image, its identity is shown as changed, and a failing image holds macOS launches at once.
- **The guest image is newer than the Mac's own macOS can run**: the guest fails to start; the attempt ends as a failed start with what the tool reported; repeated identical failures hold the target with the reason.
- **Disk nearly full on the Mac**: a macOS start is refused before a guest is created, naming the free space observed and the amount required.
- **The Mac owner is running virtual machines of their own**: they count against what the Mac can run but not against Running Man's slots; a macOS runner that cannot start because of them waits and says so; they are never touched.
- **The virtualization tool is upgraded between jobs**: the next start measures the new version; a version outside what the evaluation covered is refused or flagged per the gate's recorded rule.
- **A guest starts but never becomes usable**: after the bounded startup time the attempt is ended, the guest removed, and the failure counted.
- **The one-job credential was handed to the guest and the guest then died before the runner came online**: the registration is withdrawn from the server side and the guest removed; nothing can reuse the credential.
- **Stop of a busy macOS runner by the operator**: as in 002 — warning, confirmation, the job is abandoned, the guest is removed, the job is recorded as interrupted by the operator's stop (004).
- **Drain macOS while a macOS guest is still starting**: a guest not yet registered is cancelled and removed without ever appearing in GitHub; one already registered is retired registration-first (003).
- **Local maximum raised again after it forced macOS to wait**: macOS resumes filling within its saved capacity as soon as there is room; saved capacities that were lowered are not raised by themselves (003 FR-015).
- **Both targets hit a problem at once** (for example the Mac is offline): the host-level reason is shown once for the Mac and both targets show it; neither is shown as drained or stopped on the strength of silence (003 FR-025).
- **A worker too old to host macOS** is paired: the macOS target is shown as not available on this Mac with "update the worker"; the Linux target follows 004's rules for worker versions.
- **Revocation of the Mac** (004): macOS registrations are withdrawn like Linux ones; guests on the Mac are shown as not confirmed removed, with the local cleanup step.
- **The Mac owner's local cleanup command** (004 FR-031) is run: it lists and removes Running Man's leftover guests as well as containers, and nothing else.
- **Xcode is needed by a workload**: not provided by this feature; the job fails on its own terms. The guide says so and points to the tracked follow-up.

## Requirements *(mandatory)*

### Functional Requirements

**Scope and what is carried over**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on Hola. Everything in this spec MUST work on the reference installation; anything concerning Hola is optional documentation only.
- **FR-002**: This release MUST keep one operator, one trusted private repository and one paired Mac, and MUST offer exactly two targets on that Mac: Linux / ARM64 / disposable container (as built by 002–004) and macOS / ARM64 / disposable virtual machine.
- **FR-003**: The server MUST NOT contact any container engine or any virtualization tool; only the Mac controls its own. Long-lived GitHub credentials MUST stay on the server. A runner's one-job launch configuration MUST never be stored, logged or placed on a command line — on the server, on the Mac, or anywhere on its way into a guest.
- **FR-004**: The Linux target MUST keep working unchanged: its workflows, its labels, its proof workflow and its controls behave as specified in 002–004 with no edit to any workflow file. Upgrading an installation MUST preserve the GitHub connection, the pairing, the Linux target's desired state and all history, and MUST leave the macOS target not started.

**Two targets on one host**

- **FR-005**: The dashboard MUST present the two targets of the paired Mac separately, each with its own desired capacity, actual capacity, status, reasons and controls. An action on one target MUST NOT change the desired state of the other.
- **FR-006**: An authenticated operator MUST be able to enable the macOS target using the existing pairing and the existing GitHub connection: no second pairing, no second connection, no new GitHub permission, and one action (**Start**) once the Mac reports its prerequisites.
- **FR-007**: Each target MUST have Start, capacity change, Drain and Resume with the meaning and guarantees of 003 (declarative, repeatable, saved on the server, replacement of ended runners, idle-first retirement, never interrupting a busy runner, "drained" only on confirmation) and the recovery behaviour of 004 (last-known state while offline, reconciliation before starting, interrupted jobs reported and never re-run, holds with a recovery action), applied to that target's own runners.
- **FR-008**: For every target and every runner the system MUST record and show, as separate facts: the host identity, the guest operating system, the CPU architecture and the execution method. For the macOS target these are: the paired Mac / macOS / ARM64 / disposable virtual machine. The guest operating system and architecture shown for a runner MUST be the ones measured for that runner, not the ones the target is configured to offer.
- **FR-009**: macOS runners MUST be registered for the connected repository only, with the labels `self-hosted`, `macOS`, `ARM64` and one operator-settable macOS deployment label (default `running-man-macos`) that MUST differ from the Linux target's deployment label. No runner may carry a label naming an operating system or architecture it does not have.

**Capacity across both targets**

- **FR-010**: The Mac owner's local maximum (003 FR-012) MUST bound both targets together: the number of occupied slots of the two targets combined MUST NOT exceed it as a result of any start. A runner of either target occupies one slot, under 003's rule that a slot stays occupied until the runner's environment is confirmed removed.
- **FR-011**: The capacities of the targets that are started MUST NOT add up to more than the local maximum. A Start, Resume or capacity increase that would exceed it MUST be refused, MUST leave everything saved as it was, and MUST tell the operator the limit, how it is currently split, and what to lower or drain. This is the one case in which Start or Resume is refused (003 FR-011 otherwise continues to apply).
- **FR-012**: The macOS target MUST start with a capacity of one. The Mac owner MUST be able to set, on the Mac, the largest number of macOS jobs it will host at once — 1 or 2, and 1 until changed. The dashboard MUST show it, MUST refuse a macOS capacity above it, and MUST NOT be able to change it. The Mac MUST enforce it on its own, whatever it is asked.
- **FR-013**: When the Mac owner lowers the local maximum below the total of the started targets' capacities, the system MUST lower the macOS target's capacity first and the Linux target's second, never below one each; if one slot each still does not fit, the Linux target keeps the slot and the macOS target MUST be shown as waiting for room on the Mac — not drained, not failed — and MUST resume when room exists. No busy runner is interrupted. The cause MUST be recorded and shown (003 FR-015). Capacities are never raised by the system.
- **FR-014**: A target MUST NOT use room the other target has given up unless the operator allocates it. When a target cannot fill its capacity because the Mac as a whole is full, it MUST wait and say so.
- **FR-015**: Draining one target MUST retire only that target's runners, MUST leave the other target started, filled and replacing its runners, and MUST be shown as drained when — and only when — 003's confirmation holds for that target's own runners and environments.
- **FR-016**: Changing the repository or unpairing the Mac MUST require both targets to be drained and confirmed empty (003 FR-035). Changing one target's deployment label or image MUST require only that target to be drained and confirmed empty.

**Execution method and its evaluation**

- **FR-017**: A macOS job MUST run only inside a virtual machine that was created fresh for that one runner from an unmodified guest image and that is destroyed when the runner ends.
- **FR-018**: The system MUST NOT run workflow code in the Mac owner's macOS session, as a process directly on the Mac, or in any environment that persists from one job to the next — not as a default, not as an option, and not as a fallback after any failure.
- **FR-019**: A fresh Tart virtual machine per job MUST be evaluated first, on a real Mac, before the macOS launch path is built. The evaluation MUST measure and record: the host and guest versions that work; the licence terms of the tool, of the guest image and of running macOS as a guest, as actually read, with their source; the image preparation needed; disk use of the image and of one job; memory and processor use of one guest; startup time; whether teardown is clean; whether the separation in FR-030 holds; and whether a one-job launch configuration can be delivered under FR-028. It MUST end in a recorded **GO** or **NO-GO** against thresholds stated in advance.
- **FR-020**: Until the evaluation is recorded as **GO**, every value it must produce MUST be marked **PENDING**, no document may state a supported version or a measured value, and the macOS target MUST NOT be offered as runnable. On **NO-GO** the reasons MUST be recorded, the decision MUST return to the user with one named next candidate, a tracked issue MUST be opened, and FR-018 continues to apply.
- **FR-021**: The project MUST document the choice of execution method and every prerequisite on the Mac, including each licence the Mac owner accepts. Running Man MUST NOT install the virtualization tool or obtain a guest image on its own initiative; the Mac owner does both by explicit documented steps.

**Verification by measurement**

- **FR-022**: Before any registration is requested from GitHub for a macOS runner, the Mac MUST measure and the server MUST re-evaluate: (a) that the host is Apple Silicon and the worker runs natively (as 002); (b) that the virtualization tool is present, local to the Mac and of a version the evaluation covered; (c) that the configured guest image is present and is a macOS image; (d) that the Mac has the disk space, memory and virtual-machine headroom the gate requires; (e) that the required network separation is available; and, **inside the guest that was just created for this runner**: (f) that its operating system is macOS; (g) that its architecture is ARM64 and its processes are not translated; (h) that it is a virtual machine distinct from the Mac itself; (i) that no folder of the Mac is shared into it; and (j) that the runner program in it is a native ARM64 build.
- **FR-023**: The system MUST refuse to start a macOS runner when any check in FR-022 fails or cannot be completed, MUST show a reason naming the failed check, the observed value and what to do, MUST remove the guest it created for the attempt, and MUST NOT create a registration for that attempt. Refusal cases MUST include: Intel or translated host; tool missing or unsupported; image missing; image not macOS; insufficient disk or memory; network separation unavailable; guest not macOS; guest not ARM64 or translated; environment not shown to be a separate virtual machine; a host folder visible in the guest; runner program not native ARM64.
- **FR-024**: Guest operating system, architecture and execution method MUST be established from measurement only, for every start, in the guest that will run the job. Image names, labels, tags and operator-entered values MUST NOT be accepted as evidence.
- **FR-025**: The system MUST NOT substitute. A failed, refused, held or waiting macOS start MUST NOT cause a Linux runner, an Intel or translated runner, or a process in the Mac's own session to be started for it; a failed Linux start MUST NOT cause a macOS runner to be started. When the macOS environment is unavailable the job is left queued in GitHub and the dashboard explains why.
- **FR-026**: Between starts the Mac MUST report whether it is ready to host macOS jobs — the host-side checks of FR-022 (b) to (e) — and the dashboard MUST show the result, the observed values and when they were measured. These MUST be measured again at every reconnect and when the configured image changes (004 FR-036, extended to this target), and a failure MUST hold macOS launches at once, with no launch attempt.

**One-job registrations, credentials and isolation**

- **FR-027**: Every macOS runner MUST use a one-job registration obtained through a launch configuration that is single-use, scoped to the connected repository, claimable only by the paired Mac, and minted only after FR-022 has passed (002 FR-014, FR-022). For the macOS target it MUST expire 10 minutes after it is issued if unclaimed (002: 2 minutes, which continues to apply to the Linux target). The runner MUST accept one job and exit.
- **FR-028**: The one-job launch configuration MUST reach the runner inside the guest without being written by Running Man to any file on the Mac or in the guest, without appearing in any log, without appearing on any command line on the Mac or in the guest, and without passing through a shared folder or a network service. It MUST be delivered only to the guest that was verified for that runner.
- **FR-029**: A guest MUST NOT receive the Mac's pairing credential, any long-lived GitHub credential, the address or any credential of the Running Man server, another runner's launch configuration, any item of the Mac's keychain, or any means of controlling the Mac's container engine or virtualization tool.
- **FR-030**: A macOS job MUST NOT be able to read or write the Mac's files, see the Mac's clipboard, reach services listening on the Mac, reach other devices on the Mac's local network, or reach another job's environment (a Linux job container or another macOS guest). It MUST be able to reach the internet. If the Mac cannot provide this separation, the macOS target MUST be not ready with that reason.
- **FR-031**: Nothing a macOS job writes may be visible to a later job, and no job may modify the guest image that later runners are created from.
- **FR-032**: When a macOS runner ends for any reason — job succeeded, job cancelled, job failed, operator stop, retirement, failed or interrupted startup — the system MUST remove its virtual machine from the Mac and withdraw its registration from GitHub, MUST surface any part that could not be confirmed, and MUST offer a retry. The runner keeps its slot until removal is confirmed (003 FR-017).
- **FR-033**: 004's ownership rule (004 FR-012, FR-013) MUST apply to virtual machines: one is Running Man's own only if the worker recorded creating it for a named runner **and** the server holds a record of that runner for this Mac. A name alone MUST never be sufficient. The system MUST NOT stop, change or remove any virtual machine or guest image it does not own — including the guest image runners are created from — and MUST show look-alikes as unrecognised with how to remove them by hand.
- **FR-034**: Running Man MUST NOT cause the virtualization tool to delete, as a side effect of its own use, images or virtual machines that belong to the Mac owner.

**Recovery**

- **FR-035**: When the guest image is missing, macOS launches MUST be held without repeated attempts, with the image named and the recovery step shown; the hold MUST end by **Retry now** or when the Mac reports the image present, after which one launch is attempted (004 FR-038 to FR-041).
- **FR-036**: 004's behaviour on lost contact and reconnect MUST cover macOS runners and their virtual machines: last-known state while offline; no launch before reconciliation; a surviving runner kept; a lost one ended with its leftovers removed and, if it had a job, the job shown as interrupted with a link and never re-run; an in-flight start cancelled.
- **FR-037**: A macOS start MUST be bounded: if the guest is not usable within 5 minutes of the start being picked up, or the start is interrupted by a stop of the worker, by sleep or by an error, the attempt MUST be ended, its guest removed, any registration withdrawn, and the outcome recorded with its reason. No interrupted start may leave a guest or a registration behind.
- **FR-038**: A restart of the worker on the Mac MUST NOT by itself remove a virtual machine in which a job may be running (004 FR-020). When a job could not be preserved across such a restart, it MUST be reported as interrupted (004 FR-024).
- **FR-039**: A hold caused by one target's own checks MUST NOT hold the other target. Only causes that concern the Mac as a whole — out of contact, reconciling, the Mac's own architecture checks failing, an unsupported worker — hold both.
- **FR-040**: When a macOS runner cannot start because the Mac is already running as many virtual machines as it can, the target MUST wait with that reason and retry with 003's increasing wait; it MUST NOT touch virtual machines it does not own.

**What the dashboard shows**

- **FR-041**: For each target the dashboard MUST show: its operating system, architecture and execution method as separate facts; its status in plain language; desired and actual capacity; the reason when it is waiting, held or not ready, with what to do; and, for the macOS target, the measured readiness of the Mac and the identity of the guest image, each with its time. For the Mac it MUST show the local maximum, the macOS maximum, and how many slots each target is using and has been allocated.
- **FR-042**: The runner list, the runner record and the redacted evidence export MUST identify each runner's target and, for macOS runners, include the guest facts measured for that runner. Runner outcome and job result remain separate facts (003 FR-031).

**Validation, and relation to earlier work**

- **FR-043**: The project MUST include the macOS proof workflow — manually dispatched, no permissions, targeting `self-hosted`, `macOS`, `ARM64` and the macOS deployment label, five-minute timeout, printing the runner name, runner operating system and architecture, `uname -sm` and the macOS product version, and asserting `macOS`, `ARM64`, `Darwin` and `arm64` — with instructions for placing it in the trusted repository beside the Linux proof workflow.
- **FR-044**: The project MUST include an isolation workflow with a "write" mode and a "check" mode that together demonstrate FR-031, and whose check mode also reports what the job can see of the Mac (FR-029, FR-030).
- **FR-045**: The project MUST include a written acceptance procedure covering: the macOS proof; the original Linux proof run unchanged; draining only macOS with Linux remaining available within the host limit; a second macOS job unable to see a file from the first; recovery from a missing image; and recovery from Mac sleep. Redacted evidence of a live run MUST be saved with the feature, or each step MUST be explicitly marked pending rather than implied to have passed.
- **FR-046**: The automated tests MUST exercise the same flows against stand-ins — including every refusal case of FR-023, the capacity rules of FR-010 to FR-015, the delivery rule of FR-028, the ownership rule of FR-033 and the recovery cases of FR-035 to FR-038 — and MUST be described as simulated.
- **FR-047**: This feature extends 002 (one fixed offering per host), 003 (one pool per host; Start and Resume always accepted; the local maximum bounding one pool) and 004 (ownership of containers; one preflight per host) as stated in this spec, and changes nothing else in them. Each change MUST be recorded with the feature's design documents.
- **FR-048**: Work this feature defers MUST be recorded as tracked issues in the project's repository rather than as notes in the code. Xcode, code signing and App Store delivery are separate requirements, not part of this feature, and MUST be recorded as such.

### Key Entities

- **Operator**, **Mac owner**, **Host**, **Runner**, **Job Result**, **Local Maximum**, **Slot**: as in 003. **Confirmed State**, **Reconciliation**, **Ownership Rule**, **Interrupted Job**, **Launch Hold**: as in 004.
- **Target**: One thing a Host offers runners as — 002's "Runner Offering": a guest operating system, a CPU architecture and an execution method, with its own labels and its own image. Two exist: Linux / ARM64 / disposable container, and macOS / ARM64 / disposable virtual machine. Each target is a runner pool in 003's sense, with its own desired and actual capacity.
- **Host Allocation**: How the Local Maximum is currently split: the capacity of each started target, the slots each occupies, and what is unallocated.
- **macOS Maximum**: The largest number of macOS jobs the Mac owner allows at once (1 or 2, initially 1). Set on the Mac, reported to the server, enforced by both.
- **Guest Image**: The macOS image, present on the Mac, that fresh virtual machines are created from. Has a reference the operator configures and an identity that is measured. Never modified or removed by Running Man.
- **Guest**: One virtual machine created for one Runner from the Guest Image, and removed with it.
- **macOS Readiness**: What the Mac last measured about its ability to host a Guest: tool and version, network separation, Guest Image presence and identity, free disk, memory, running virtual machines — and when.
- **Guest Verification Result**: The facts measured inside one Guest before its Runner is registered: operating system and version, architecture, translation, proof that it is a separate virtual machine, absence of shared host folders, and the runner program's build.
- **Evaluation Record**: The measured values, licence terms as read, prerequisites and the GO / NO-GO decision for the execution method — or an explicit "pending" marker for each.
- **Validation Evidence**: The saved, redacted record of the live acceptance procedure — or an explicit "pending" marker for each step.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A manually dispatched macOS proof workflow in the trusted repository completes successfully on a runner started by the macOS target; its output shows `macOS`, `ARM64`, `Darwin arm64` and a macOS product version; and the runner name in the job log equals the name on the dashboard.
- **SC-002**: The original Linux proof workflow from 002, with no edit to its file, completes successfully on a Linux runner while the macOS target is started.
- **SC-003**: With the guest image already on the Mac, a macOS runner is available in GitHub within 5 minutes of the start being issued (provisional until the evaluation measures startup time), and within 2 minutes of a macOS job ending no virtual machine and no registration from that run remain.
- **SC-004**: With both targets started, draining only macOS removes its idle runner from GitHub within 1 minute, leaves the Linux target's capacity unchanged, and a Linux job dispatched during and after the drain completes; at no time does the dashboard show the Linux target as draining.
- **SC-005**: Across the whole acceptance procedure, the number of runners of both targets together, on the Mac and in GitHub, never exceeds the local maximum, and the number of macOS guests never exceeds the macOS maximum.
- **SC-006**: 100% of attempts to start, resume or enlarge a target beyond what the local maximum or the macOS maximum allows are refused with the limit and the current split stated.
- **SC-007**: In the two-job isolation check, the second macOS job finds zero of the files the first wrote, in every location checked.
- **SC-008**: An inspection from inside a running macOS job finds no folder of the Mac, no keychain item of the Mac, no pairing credential, no long-lived GitHub credential and no Running Man server credential; and connections to a service on the Mac and to another device on the local network fail while a connection to GitHub succeeds.
- **SC-009**: With the guest image removed, zero macOS registrations appear in GitHub, the dashboard shows the image reason and the recovery step, a queued macOS job is still queued 10 minutes later, zero additional Linux runners were started because of it, and after the image is restored one macOS runner is available within 5 minutes of **Retry now**.
- **SC-010**: Each refusal case of FR-023 produces a distinct, human-readable reason that lets the operator identify what to fix from the dashboard alone.
- **SC-011**: After the Mac sleeps with an idle macOS runner and again with a macOS job in progress, the counts of macOS runners in GitHub, guests on the Mac and runners on the dashboard agree within 3 minutes of waking; a lost job is shown as interrupted with a link that opens the correct run; and GitHub shows no additional attempt of that run made by Running Man.
- **SC-012**: Across every cleanup, drain and recovery in the acceptance procedure, zero virtual machines and zero images that Running Man does not own are stopped, changed or removed — including one deliberately similar-looking virtual machine and the guest image itself.
- **SC-013**: A search of the worker's and server's logs, the Mac's process list sampled during a start, the guest's process list, and every saved evidence file finds no launch configuration and no other credential.
- **SC-014**: For a completed macOS proof run, the saved record lets a reviewer answer without the live system: which host ran it, which guest operating system and version, which architecture, by what execution method, from which guest image, and which GitHub run it served.
- **SC-015**: The evaluation record contains a measured value, its date and the versions concerned for every item of FR-019 together with a GO or NO-GO decision — or every item reads PENDING and the feature's documents say the macOS target has not been built.
- **SC-016**: Redacted evidence for every step of the acceptance procedure is saved with the feature, or each step is explicitly marked "live validation pending".

## Assumptions

- **002, 003 and 004 are the foundation and none is proven live**: 002 is implemented with its live validation pending; 003 and 004 are specified and planned, not implemented. This feature is implemented after all three and relies on 003's desired state, slot accounting, retirement and drain confirmation and on 004's reconciliation, ownership rule, holds, interrupted-job handling, login service and Keychain storage.
- **Apple's limit on macOS guests** is assumed to be two running at once per Mac, and Apple's licence is assumed to permit macOS guests on Apple hardware for this kind of use. Both are assumptions recorded for confirmation in the evaluation; neither was verified where this spec was written.
- **The candidate tool's licence** was read from its public source repository while planning (recorded in the plan with the exact file and revision). Whether it permits this use is the Mac owner's and the project owner's judgement at the gate, not a conclusion of this spec.
- **One slot is one slot**: a macOS guest uses far more memory and disk than a Linux job container, but both count as one slot against the local maximum. The Mac owner sets the limits knowing this; weighting slots stays out of scope (003).
- **The guest image is someone else's work**: a publicly available macOS image that already contains the runner program and the tool's in-guest helper is assumed to exist and to be acceptable for a trusted pilot. Its contents are measured for the facts in FR-022 and are otherwise taken as they are; building or hardening an image is out of scope.
- **Trusted workflows only** (002): the repository is private and its contributors are trusted. The virtual machine boundary protects the Mac from accidents and keeps jobs apart; it is not claimed to withstand a hostile workflow.
- **Job assignment is entirely GitHub's** (003): Running Man does not look at the queue and cannot tell that a macOS job is waiting. "Explain why" is satisfied on the dashboard, per target, not per job.
- **The Mac owner is logged in** (004): guests run in the Mac owner's login session like the worker; nothing runs while nobody is logged in.
- **Sleep is the Mac owner's business** (004): whether a macOS job survives a sleep depends on the virtual machine and on GitHub; Running Man observes and reports.
- **Guest resources are the image's defaults**: Running Man does not tune a guest's processors, memory or disk in this release.
- **Where 002, 003 or 004 conflict with this spec on what a host offers, on how the local maximum is shared, or on how long a macOS launch configuration lives, this spec governs** (FR-047); everything else in them continues to apply.

## Out of Scope

- Xcode, simulators, code signing, notarisation, provisioning profiles and App Store delivery — separate requirements, to be specified when a workload calls for them.
- Building, customising, hardening or automatically updating guest images; downloading an image on Running Man's own initiative.
- Installing or updating the virtualization tool.
- Running workflow code directly on the Mac or in any environment that persists between jobs — in any circumstance.
- Linux virtual machines, Windows, Intel guests, translated (x86) execution, and nested virtualization.
- More than two targets, more than one Mac, multi-host scheduling and placement policy.
- Weighting slots by size; per-guest processor, memory or disk settings; moving capacity between targets automatically; demand-driven scaling and looking at GitHub's queue.
- Graphical sessions, screen sharing into a guest, and interactive debugging of a job.
- Caching between jobs (dependency caches, derived data, warm guests, pre-booted guest pools).
- Organization-level runners, runner groups, more than one repository.
- Running untrusted workflows or hardening beyond the trusted-pilot boundary.
- Everything 003 and 004 placed out of scope (charts, cost accounting, notifications, keep-awake, signing the worker, running with nobody logged in).
