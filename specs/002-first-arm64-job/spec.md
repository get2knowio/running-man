# Feature Specification: First Native Linux ARM64 Job from Hola

**Feature Branch**: `002-first-arm64-job`

**Created**: 2026-12-24

**Status**: Draft

**Input**: User description: "In get2knowio/running-man, specify the smallest working path from a basic app deployed on Hola to a real GitHub Actions job on my Apple Silicon Mac. I want to open the app, connect one trusted private repository once, pair my Mac, click "Start one runner", and see the runner become available in GitHub. Treat earlier code and specs as references. Validate each reuse decision against this outcome. Keep the dashboard and key server on Hola. [...] Ship only Linux ARM64 Docker in this MVP. Leave macOS execution, Xcode, multi-host scheduling and autoscaling out of this step."

**Source prompt**: Notion · Spec Prompts · "Running Man — ARM64 MVP 01 — Run the first native Linux ARM64 job from Hola" (Sequence 1). Grounding: "Running Man — Distributed GitHub Actions runners on Hola".

## Overview

Running Man is being revived to give a trusted repository native Linux ARM64 build capacity from an Apple Silicon Mac on the home network, with the dashboard and credential-holding server ("key server") hosted centrally on the Hola homelab. This first step is deliberately the thinnest end-to-end slice: one operator, one repository, one paired Mac, one disposable runner, one real job.

The earlier Running Man implementation and its spec (`specs/001-runner-management-ui`) are **references, not prerequisites**. They assumed the server launches runner containers on its own machine through a mounted container-engine socket. This feature changes that shape: the server on Hola holds credentials and decides, and the paired Mac runs its own local container engine and executes. Any earlier component may be kept, adapted or replaced, but each such decision must be justified against the outcome below.

## Clarifications

### Session 2026-12-24

Answered unattended (speckit-next auto-accept): the recommended option was taken for each question. The first answer records a decision the user stated directly.

- Q: In what form does Running Man ship for Hola? → A: As a Dockerized application deployable to Hola — a single app container packaged the way Hola's app catalog packages apps, with no companion container-engine service (user decision, 2026-12-24).
- Q: In what form does the Mac side run in this release? → A: As one small worker program the operator installs and starts by hand in a terminal on the Mac; it runs in the foreground until stopped. Running as a background service, starting at login and surviving sleep are deferred to MVP 03.
- Q: What happens to the earlier pool features (create pool, scale, remote engine hosts, server-launched containers) in the shipped app? → A: They are retired from this release rather than kept alongside the new flow. The dashboard offers only: GitHub connection, Mac pairing, Start one runner, and the runner's status and record. Existing pool data is not migrated.
- Q: How does the operator choose "exactly one repository" when the GitHub connection can see several? → A: After connecting GitHub, the operator picks one private repository from those the connection can access; the choice is stored as the single target and can be changed only while no runner is waiting or busy.
- Q: How long are the pairing step and a launch configuration valid? → A: A pairing code is valid for 10 minutes and one use; a launch configuration must be claimed within 2 minutes of being issued and is valid for one claim.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run one real job on the Mac from a click on Hola (Priority: P1)

The operator opens Running Man on Hola, sees their connected repository and their paired Mac, and clicks **Start one runner**. Within a short time a runner with a recognizable name appears as available for that repository in GitHub. The operator manually dispatches the proof workflow; GitHub assigns it to that runner; the dashboard shows the runner go from waiting to busy to finished. Afterwards nothing is left behind on the Mac or in GitHub's runner list.

**Why this priority**: This is the outcome the whole MVP exists to prove. Everything else in this spec is either a precondition for it or a guard around it.

**Independent Test**: With a repository already connected and a Mac already paired, click **Start one runner**, dispatch the proof workflow in the trusted repository, and confirm it completes on the named runner, reports Linux / ARM64 / aarch64, and that the runner, its container and its workspace are gone afterwards.

**Acceptance Scenarios**:

1. **Given** a connected repository and a paired Mac that passes all native-ARM64 checks, **When** the operator clicks **Start one runner**, **Then** a runner whose name is shown in the dashboard appears as available for that repository in GitHub, carrying the labels `self-hosted`, `linux`, `ARM64` and the deployment-specific label (e.g. `running-man-mac`).
2. **Given** that runner is waiting, **When** the operator manually dispatches the proof workflow targeting those labels, **Then** GitHub assigns the job to that runner, the dashboard shows it as busy, and the job's own output reports runner OS `Linux`, runner architecture `ARM64` and machine `aarch64`.
3. **Given** the job has ended, **When** the runner exits, **Then** the dashboard shows the runner as finished, the job workspace and container no longer exist on the Mac, the runner no longer appears in the repository's runner list, and no replacement runner is started.
4. **Given** a runner has been started, **When** the operator looks at the dashboard, **Then** they can see which paired Mac is hosting it and which verified local image it was launched from, and the runner name in GitHub's job log matches the name in the dashboard.
5. **Given** a runner is waiting or busy, **When** the operator clicks **Start one runner** again, **Then** the request is declined with an explanation that this release runs one runner at a time.
6. **Given** a runner fails to start, loses its container, or exits before taking a job, **When** the failure is detected, **Then** the dashboard shows it as failed with a reason, and the same cleanup (container, workspace, registration) is performed.

---

### User Story 2 - Refuse anything that is not native ARM64 (Priority: P1)

Before any runner is registered with GitHub, the Mac proves — from facts it measures, not from labels or configuration — that it is genuine Apple Silicon, that its Linux container engine is local and natively ARM64, and that the selected runner image and the runner program inside it are ARM64. If any check fails, no registration happens and the operator is told exactly which check failed and why.

**Why this priority**: The value of this MVP is *native* ARM64. A job that silently runs under x86 emulation, or on a remote amd64 engine, would appear to succeed while invalidating the whole proof. Failing closed is as important as the happy path.

**Independent Test**: Configure the Mac worker with an image that only exists for amd64 and click **Start one runner**. Confirm the dashboard reports a refusal naming the image platform, and confirm via GitHub that no runner for this attempt ever appeared as available.

**Acceptance Scenarios**:

1. **Given** a paired Mac whose selected runner image is available only for amd64, **When** the operator clicks **Start one runner**, **Then** the start is refused with a reason naming the image platform mismatch, no registration is requested from GitHub, and no runner from that attempt ever appears online in the repository.
2. **Given** the worker is running on an Intel Mac, or as a translated (non-native) process on Apple Silicon, **When** a start is requested, **Then** it is refused with a reason stating the host is not running natively on Apple Silicon.
3. **Given** the Mac's active container-engine context points at a remote or amd64 engine, **When** a start is requested, **Then** it is refused with a reason naming the engine's actual location or architecture.
4. **Given** an image that is ARM64 but whose runner program is not an ARM64 build, **When** a start is requested, **Then** it is refused with a reason naming the runner program's architecture.
5. **Given** any configuration, **When** the engine would only be able to run the image through x86 emulation, **Then** the start is refused rather than falling back to emulation.
6. **Given** all checks pass, **When** the runner is started, **Then** the measured host identity, host architecture, engine architecture, image identity and image platform are recorded with the runner so they can be reviewed later.
7. **Given** the Hola server itself runs on a different CPU architecture than the Mac, **When** the operator starts a runner, **Then** the flow works identically; no check depends on the server's architecture.

---

### User Story 3 - Connect one trusted private repository, once (Priority: P2)

The operator, signed in through Hola, connects Running Man to exactly one trusted private repository. They do this once. From then on Running Man can register and retire runners for that repository without the operator supplying any GitHub secret again, and the long-lived GitHub credential never leaves Hola.

**Why this priority**: Required before any runner can register, but done once per deployment. It is a precondition for Story 1 rather than the outcome itself.

**Independent Test**: On a fresh deployment, complete the connection flow for one private repository and confirm the dashboard shows it as connected and usable; restart the Hola app and confirm the connection persists without re-entry.

**Acceptance Scenarios**:

1. **Given** a fresh deployment and an authenticated operator, **When** the operator completes the connect-repository flow for a private repository they administer, **Then** the dashboard shows that single repository as connected and ready to accept a runner.
2. **Given** a connected repository, **When** the Hola app restarts, **Then** the repository is still connected and no credential needs to be re-entered.
3. **Given** a visitor who has not been authenticated by Hola, **When** they attempt to view or change the GitHub connection, **Then** they are refused and nothing is changed.
4. **Given** the connection lacks the access needed to manage runners for the chosen repository, **When** the operator finishes the flow, **Then** the dashboard states what access is missing instead of showing the repository as ready.
5. **Given** a connected repository, **When** the operator views the connection, **Then** they see a notice that this pilot is for trusted workflows only (private repository, trusted contributors).

---

### User Story 4 - Pair the Mac as the only machine allowed to launch (Priority: P2)

The operator follows a short setup procedure on the Mac and pairs it with Running Man on Hola. After pairing, the dashboard shows the Mac by a recognizable name with its measured hardware facts. Only that paired Mac can obtain the one-time launch configuration for a runner, and it can obtain each one only once.

**Why this priority**: Required before any runner can start, done once per Mac. It establishes the trust boundary that keeps long-lived credentials on Hola.

**Independent Test**: Pair a Mac using the setup procedure; confirm it appears in the dashboard with its identity and architecture. Then attempt to claim a launch configuration from an unpaired machine, and attempt to claim the same launch configuration twice from the paired Mac; confirm both are refused.

**Acceptance Scenarios**:

1. **Given** an authenticated operator, **When** they begin pairing in the dashboard and complete the Mac setup procedure, **Then** the Mac appears in the dashboard as paired, with a stable host identity and its measured hardware architecture.
2. **Given** a pairing that was started but not completed in time, **When** someone later tries to complete it, **Then** it is refused and the operator must start a new pairing.
3. **Given** a machine that has not been paired, **When** it requests a launch configuration, **Then** it is refused and receives nothing usable.
4. **Given** a launch configuration that the paired Mac has already claimed, **When** anyone — including the same Mac — requests it again, **Then** it is refused.
5. **Given** a launch configuration that was issued but not claimed within its validity window, **When** the Mac later tries to claim it, **Then** it is refused and the runner is shown as failed with that reason.
6. **Given** a paired Mac, **When** it communicates with Hola, **Then** every exchange is authenticated as that Mac and encrypted in transit.
7. **Given** a visitor not authenticated by Hola, **When** they try to start a pairing, **Then** they are refused.

---

### User Story 5 - Install on Hola repeatably and set up the Mac quickly (Priority: P3)

An operator who has never deployed Running Man follows a written Hola installation procedure and a short Mac setup procedure and arrives at a working dashboard and a paired Mac without improvising.

**Why this priority**: The first live proof can be achieved by the author by hand; the written, repeatable procedure is what makes the result reusable. It is fully qualified later (MVP 03) but must exist and be followed once here.

**Independent Test**: Starting from a Hola instance without Running Man, follow only the written procedures and reach the state "repository connected, Mac paired, Start one runner available".

**Acceptance Scenarios**:

1. **Given** a Hola instance without Running Man, **When** the operator follows the installation procedure, **Then** the dashboard is reachable only through Hola's operator sign-in and reports itself healthy.
2. **Given** the installation procedure, **When** it is followed a second time on the same Hola instance (reinstall or upgrade), **Then** the existing repository connection and Mac pairing are preserved.
3. **Given** an Apple Silicon Mac with a local container engine, **When** the operator follows the Mac setup procedure, **Then** the Mac is paired and ready in a small number of documented steps.
4. **Given** the installation as documented, **When** its configuration is inspected, **Then** the Hola app has no access to any container-engine control channel, on Hola or on the Mac.

---

### Edge Cases

- **Mac unreachable when Start is clicked**: the dashboard reports that the paired Mac is not in contact and does not request a registration from GitHub.
- **Mac loses contact after the runner registered**: the dashboard marks the runner's state as unknown/lost rather than continuing to show waiting or busy indefinitely; the registration is retired from the Hola side once the runner is confirmed gone or its registration has gone stale. (Full sleep/wake recovery is MVP 03.)
- **Runner waits and no job ever arrives**: the runner remains waiting; the operator can stop it from the dashboard, which triggers the same cleanup as a normal exit.
- **Operator stops a runner that is busy**: the operator is warned that a job is in progress and must confirm; on confirmation the job is abandoned and cleanup runs.
- **A job from a different workflow in the same repository matches the labels**: it is a legitimate job for this runner; the dashboard still shows which job the runner took where that is knowable, and the runner is still single-use.
- **Cleanup partially fails** (e.g. container removed but registration retirement rejected by GitHub): the runner is shown as failed-to-clean-up with what remains, and the operator can retry the cleanup.
- **Hola app restarts while a runner is waiting or busy**: after restart the dashboard shows the runner's true current state rather than forgetting it or starting another.
- **GitHub connection is revoked or loses access after being connected**: Start is refused with a reason pointing at the connection, not at the Mac.
- **Image tag is multi-platform but the ARM64 variant is not present locally and cannot be obtained**: treated as "missing ARM64 image" and refused.
- **The Mac was paired, then its hardware facts change** (e.g. worker reinstalled under translation): checks are re-run at every start, so the change is caught at the next start.
- **A second Mac attempts to pair**: this release supports one paired Mac; the dashboard explains that the existing pairing must be removed first.
- **Launch configuration leaks** (e.g. copied from a log): it is unusable because it has already been claimed, has expired, or the presenter is not the paired Mac; launch configurations and credentials are never written to logs or evidence in the first place.

## Requirements *(mandatory)*

### Functional Requirements

**Access and deployment**

- **FR-001**: The dashboard and the key server MUST run on Hola, shipped as a Dockerized application deployable to Hola as a single app container with no companion container-engine service. The key server is the only component that holds long-lived GitHub credentials.
- **FR-002**: Only an operator authenticated through Hola's actual sign-in mechanism MUST be able to view the dashboard, configure the GitHub connection, pair or unpair a worker, or start or stop a runner.
- **FR-003**: The Hola deployment contract (how apps are packaged, exposed and persisted on Hola) and authentication contract (how Hola conveys the authenticated operator to an app) MUST be confirmed against the real Hola platform before a packaging approach is chosen, and the confirmed facts MUST be recorded with the feature's design documents.
- **FR-004**: The project MUST provide a repeatable Hola installation procedure that, when re-applied, preserves the GitHub connection and the Mac pairing.
- **FR-005**: The project MUST provide a short Mac setup procedure covering prerequisites, installing the worker, pairing, and confirming readiness. In this release the worker is one program the operator starts by hand in a terminal and that runs in the foreground until stopped.
- **FR-006**: The Hola app MUST NOT have access to any container-engine control channel, and the system MUST NOT require or expose a network-reachable container-engine API, a shared home directory, or a container-engine socket inside the Hola app or inside any job container.
- **FR-007**: The Hola server MUST work regardless of its own CPU architecture; no behavior may depend on the server and the Mac sharing an architecture.

**GitHub connection**

- **FR-008**: An authenticated operator MUST be able to connect GitHub once and select exactly one private repository, from those the connection can access, as the single target; the connection and the selection MUST persist across restarts. The selected repository MAY be changed only while no runner is waiting or busy.
- **FR-009**: The system MUST verify that the connection can register and remove runners for the selected repository and MUST show what is missing if it cannot.
- **FR-010**: Long-lived GitHub credentials MUST be stored protected at rest on Hola and MUST never be sent to the Mac, to a job container, to the browser, or to logs.
- **FR-011**: The dashboard MUST state that this pilot is limited to trusted workflows and MUST decline to connect a public repository.

**Pairing and launch authorization**

- **FR-012**: An authenticated operator MUST be able to pair one Mac through a pairing step that is initiated from the dashboard, is single-use, and expires 10 minutes after it is started if not completed.
- **FR-013**: After pairing, every exchange between the Mac and Hola MUST be authenticated as that specific Mac and encrypted in transit.
- **FR-014**: The system MUST issue, per runner start, a launch configuration that is single-use, expires 2 minutes after it is issued if unclaimed, is scoped to the selected repository, and is claimable only by the paired Mac.
- **FR-015**: The system MUST refuse a second claim of the same launch configuration, a claim after expiry, and any claim from a party other than the paired Mac, and MUST record each refusal.
- **FR-016**: An authenticated operator MUST be able to unpair the Mac, after which it can no longer claim launch configurations.
- **FR-017**: This release MUST support exactly one paired Mac and MUST explain this when a second pairing is attempted.

**Native ARM64 verification**

- **FR-018**: Before any registration is requested from GitHub, the Mac MUST measure and report: (a) that the host is Apple Silicon and the worker is running natively rather than translated; (b) that the container engine it will use is local to that Mac and its Linux environment is natively ARM64; (c) that the selected runner image is present for the linux/arm64 platform; and (d) that the runner program inside that image is an ARM64 build.
- **FR-019**: The system MUST refuse to start a runner when any check in FR-018 fails or cannot be completed, and MUST show a reason that names the failed check and the observed value. Refusal cases MUST include: Intel host, translated worker, remote engine context, amd64 engine, image without an ARM64 variant, non-ARM64 runner program, and any situation where execution would rely on x86 emulation.
- **FR-020**: Architecture MUST be established from measurement only. Labels, names, tags and operator-entered values MUST NOT be accepted as evidence of architecture.
- **FR-021**: The checks in FR-018 MUST be performed for every start, not only at pairing time.
- **FR-022**: When a start is refused under FR-019, no runner registration for that attempt may be created in GitHub, so that the runner never appears as available.

**One disposable runner**

- **FR-023**: An authenticated operator MUST be able to start exactly one runner with a single action ("Start one runner").
- **FR-024**: The runner MUST be registered for the connected repository only, with the labels `self-hosted`, `linux`, `ARM64`, and one deployment-specific label that the operator can set (example: `running-man-mac`).
- **FR-025**: The runner MUST accept at most one job and then exit. Job assignment is left entirely to GitHub.
- **FR-026**: The runner MUST have a unique, human-recognizable name that is shown in the dashboard and appears unchanged in GitHub and in the job's log.
- **FR-027**: The dashboard MUST show the runner's state as one of: waiting (available, no job yet), busy (job in progress), finished (exited after its job), or failed (did not start, was lost, or could not be cleaned up) — with a reason for failed — and MUST update without a manual page reload.
- **FR-028**: When the runner exits for any reason, the system MUST remove the job workspace and the container from the Mac and retire the runner's registration in GitHub, and MUST surface any part of that cleanup that did not succeed so the operator can retry it.
- **FR-029**: The system MUST NOT start a replacement runner automatically, and MUST decline a new start while a runner is waiting or busy.
- **FR-030**: An authenticated operator MUST be able to stop a waiting runner, and — after an explicit warning and confirmation — a busy runner; stopping triggers the cleanup in FR-028.
- **FR-031**: The Mac alone MUST control its local container engine; Hola requests, the Mac executes.
- **FR-032**: Job containers MUST NOT receive the Mac's pairing credential, any long-lived GitHub credential, or access to the Mac's container-engine control channel.

**Records, correlation and evidence**

- **FR-033**: For each runner the system MUST record, as separate facts: host identity, runner operating system, runner architecture, and execution method (for this release always: paired Mac / Linux / ARM64 / disposable container), so the same host can later offer a different OS or execution method without changing what "host" means.
- **FR-034**: For each runner the system MUST record the runner name, the paired host that launched it, the identity of the verified local image, the results of the FR-018 checks, its state transitions with timestamps, and — where knowable — the GitHub job or run it handled.
- **FR-035**: The project MUST include the proof workflow (manually dispatched, no permissions, targeting the four labels, asserting Linux / ARM64 / aarch64 and printing the runner name) and instructions for placing it in the trusted repository.
- **FR-036**: The project MUST include a documented negative test using an amd64-only image that demonstrates refusal and demonstrates that no runner became available in GitHub.
- **FR-037**: The project MUST save evidence of the live positive and negative validations with all secrets, tokens and private identifiers redacted — or, if live validation has not been performed, MUST explicitly mark it as pending rather than imply it passed.

**Reuse**

- **FR-038**: Every decision to keep, adapt or replace a component of the earlier Running Man implementation MUST be recorded with its justification against this feature's outcome. Components that conflict with FR-006 or FR-031 (notably server-side launching of containers through a mounted engine socket) MUST NOT be carried forward as the execution path.
- **FR-039**: The earlier pool features (creating pools, scaling, remote engine hosts, server-launched containers) MUST be retired from the shipped app in this release. The dashboard MUST offer only the GitHub connection, Mac pairing, Start one runner, and the runner's status and record. Existing pool data is not migrated.

### Key Entities

- **Operator**: The person authenticated by Hola who administers Running Man. Single role in this release.
- **Repository Connection**: The one trusted private repository Running Man may manage runners for, plus the protected long-lived credential that makes that possible. Lives only on Hola.
- **Host**: A physical machine that can offer runner capacity — here, the one paired Apple Silicon Mac. Has a stable identity, a display name, measured hardware architecture, and a pairing status. Deliberately separate from what it runs.
- **Pairing**: The trust relationship between Hola and one Host, established by a single-use, expiring pairing step initiated by the Operator; can be revoked.
- **Runner Offering**: What a Host can provide, described by three independent facts: runner operating system, runner architecture, execution method. This release has exactly one: Linux / ARM64 / disposable container.
- **Verification Result**: The measured outcome of the native-ARM64 checks for one start attempt: host capability, engine location and architecture, image identity and platform, runner-program architecture, and pass/fail with reasons.
- **Launch Configuration**: A single-use, short-lived, repository-scoped authorization that lets the paired Host bring up exactly one runner. Issued by Hola, claimable once, only by that Host.
- **Runner**: One disposable, one-job runner instance. Has a unique name, labels, a Host, a Runner Offering, a Verification Result, a state (waiting / busy / finished / failed), state-change timestamps, a failure or cleanup reason when applicable, and a link to the GitHub job it handled when known.
- **Validation Evidence**: The saved, redacted record of the live positive and negative proofs — or an explicit "pending" marker.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A manually dispatched proof workflow in the trusted repository completes successfully on the runner started from the dashboard, and its output reports `Linux`, `ARM64` and `aarch64`, with the runner name in the job log matching the name shown in the dashboard for the paired Mac.
- **SC-002**: From clicking **Start one runner** to the runner appearing as available in GitHub takes under 2 minutes when the runner image is already present on the Mac.
- **SC-003**: Within 1 minute of the job ending, the runner is absent from the repository's runner list and no container or workspace from that run remains on the Mac.
- **SC-004**: In the negative test with an amd64-only image, the start is refused with a reason naming the image platform, and zero runners from that attempt appear as available in GitHub at any point.
- **SC-005**: Each refusal case (Intel or translated host, remote engine, amd64 engine, missing ARM64 image, non-ARM64 runner program) produces a distinct, human-readable reason that lets the operator identify what to fix without reading logs.
- **SC-006**: 100% of attempts to claim a launch configuration by an unpaired party, a second time, or after expiry are refused.
- **SC-007**: An inspection of the Mac, the job container, the browser session, logs and saved evidence finds no long-lived GitHub credential outside Hola.
- **SC-008**: Unauthenticated requests to configure GitHub, pair a worker, or start a runner are refused 100% of the time.
- **SC-009**: After a completed run, exactly one runner is recorded and zero are waiting — no automatic replacement occurred.
- **SC-010**: An operator following only the written procedures goes from a Hola instance without Running Man to a runner available in GitHub in under 30 minutes, with the Mac portion taking under 10 minutes.
- **SC-011**: For the completed proof run, the saved record lets a reviewer answer, without access to the live system: which host ran it, what OS and architecture it ran as, by what execution method, from which verified image, and which GitHub run it served.
- **SC-012**: Redacted evidence for both the positive and the negative validation is saved with the feature, or each is explicitly marked "live validation pending".

## Assumptions

- **Single operator, single tenant**: Anyone Hola authenticates as an operator for this app has full control. Roles and multi-user permissions are out of scope.
- **Hola's sign-in is the operator sign-in**: Running Man does not add its own login. The exact mechanism (and whether the earlier implementation's trusted-identity-header approach matches it) is to be confirmed under FR-003 during planning; the README's existing claim about Hola's default is treated as unverified until then.
- **Mac can reach Hola; Hola need not reach the Mac**: The paired Mac initiates contact with Hola over the home network or Hola's existing access path. No inbound exposure of the Mac is assumed.
- **A local Linux-container engine is already installed on the Mac** and is the operator's responsibility; the Mac setup procedure verifies it but does not choose or install it.
- **Mac worker runs in the foreground while the operator is logged in and the Mac is awake**: running as a service, starting at login, surviving sleep, and recovery are MVP 03.
- **Runner image**: a default runner image with a linux/arm64 variant is provided or recommended by the project; the operator may select another, subject to the same verification. Custom image building is out of scope.
- **Trusted workflows only**: the connected repository is private and its contributors are trusted, so stronger isolation than a disposable container is not required in this pilot.
- **Repository-level registration**: the runner is registered to the single connected repository, not to an organization or runner group.
- **GitHub-hosted (github.com) repositories** are the target; GitHub Enterprise Server is not considered.
- **Runner history** is kept on Hola for at least the life of this MVP so later usage reporting has data; retention policy is deferred.
- **Earlier spec superseded where in conflict**: where `specs/001-runner-management-ui` conflicts with this spec (pools, scaling, org-level targets, server-local execution), this spec governs for the revived product.

## Out of Scope

- macOS job execution, Xcode, and any macOS runner target (next release, same Mac — which is why FR-033 separates host from offering).
- More than one paired host, multi-host scheduling, and placement policy.
- Autoscaling, demand-driven provisioning, pools, desired counts, and automatic replacement of finished runners.
- Capacity controls, reservations and pausing from the dashboard (MVP 02).
- Recovery after Mac sleep, start-at-login, and full install qualification (MVP 03).
- Usage reporting, queue-time analysis and cost estimates beyond recording the facts in FR-033/FR-034.
- Organization-level runners, runner groups, multiple repositories, and public repositories.
- Running untrusted workflows or hardening beyond the trusted-pilot boundary.
