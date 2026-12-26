# Feature Specification: Recover after Mac Sleep and Qualify the Installation

**Feature Branch**: `004-sleep-recovery-qualification`

**Created**: 2026-12-25

**Status**: Draft

**Input**: User description: "In get2knowio/running-man, make the single-Mac ARM64 MVP dependable enough for daily use. I want the dashboard on Hola to tell me what happened when my Mac sleeps, Docker stops, or the server restarts, and to recover without duplicate runners or manual GitHub cleanup. Validate the real deployment before calling the MVP ready. Define bounded heartbeat and retry behavior. On lost contact show last known state and time, stop issuing new launches to that worker, and keep desired state separate from confirmed state. On reconnect reconcile only Running Man's own registrations, local containers and in-flight launches before starting replacements. Honor a drain requested while disconnected. Preserve active jobs when possible. Surface an interrupted job and link to GitHub for rerun instead of silently resubmitting it. Remove owned leftovers safely and leave unrelated runners and containers alone. Verify one-use pairing, rejection of replay and unauthorized control, credential redaction, and revocation. A revoked Mac must receive no new launch credentials. Explain how to retire any existing registration or disconnected listener. Recheck native ARM64 on reconnect and after image updates. When an image, permission or architecture check fails, stop retry storms and show a recovery action. Ship an operator guide [...]. Test fresh installation, Mac sleep/wake, Docker restart, Hola restart during a job, repeated control requests, failed jobs and worker revocation. Verify final counts on GitHub, in Docker and on the dashboard. Include one representative trusted ARM64 build after the smoke job. Report tested versions, redacted job links, expected versus actual results and any blocked checks. Distinguish simulated tests from live evidence. Do not require a second host, public ingress, or a cloud deployment."

**Source prompt**: Notion · Spec Prompts · "Running Man — ARM64 MVP 03 — Recover after Mac sleep and qualify the Hola install" (Sequence 3). Stated dependency: "After 01 and 02. Verify the same release across Hola, the Mac and GitHub."

## Overview

Feature 002 (`specs/002-first-arm64-job`) made one verified, disposable, native Linux ARM64 runner on a paired Mac possible. Feature 003 (`specs/003-mac-capacity-control`) turned that into a small control panel: a saved capacity, automatic replacement, Drain and Resume. Both assumed a Mac that stays awake, a container engine that stays up, a server that stays up, and a worker somebody started by hand in a terminal. A Mac that went to sleep was simply "offline", and the features said so.

A personal Mac is not like that. Its lid closes. Its container engine is quit and updated. The server is redeployed. This feature makes the single-Mac MVP dependable through those ordinary events, and then proves it:

1. **Say what happened.** When contact is lost the dashboard shows the last known state and when it was known, stops handing that Mac new work, and keeps what the operator *wants* visibly separate from what the Mac has *confirmed*. When contact returns it says how long the gap was, what the Mac reported as the cause, and what was done about it.
2. **Recover without duplicates or manual cleanup.** On reconnect Running Man first reconciles what it owns — its registrations in GitHub, its containers on the Mac, its launches that were in flight — and only then starts replacements. It touches nothing it does not own. A job that survived is left to finish. A job that did not is shown as interrupted, with a link to GitHub, and is never resubmitted behind the operator's back.
3. **Stop when retrying cannot help.** When an image, a permission or an architecture check fails, Running Man stops trying, says why, and says what to do.
4. **Close the gaps a daily user hits.** The Mac worker starts after login without a terminal (deferred from 002 as issue #14), keeps its credential in the Mac's Keychain (issue #13), and a Mac can be revoked at once, even while it is unreachable.
5. **Qualify the installation.** An operator guide covers the whole life of an installation, from a clean install to removing it. A fixed set of checks is run against a real installation and written up in a report that separates what was simulated from what was observed live (issue #16 covers the first part of that evidence). The MVP is not called ready until that report says so.

The scope stays one operator, one trusted private repository, one paired Mac and one runner pool.

Running Man remains a standalone Dockerized application with no built-in dependency on Hola. Where the source prompt says "on Hola", "the Hola install" or "Hola restart", this spec reads "the Running Man server and its dashboard", "the installation" and "a server restart". The installation that is qualified is the reference one — ordinary Docker Compose behind an authenticating reverse proxy. The Hola recipe is an optional extra check and blocks nothing.

**Features 002 and 003 are not yet proven live, and 003 is not yet implemented.** 002 is implemented and covered by automated tests; its live validation on a real Mac is pending (`specs/002-first-arm64-job/evidence/README.md`). 003 exists as a specification, plan and task list. This feature builds on both as designed, does not claim either has been proven, and is itself the place where the live proof of all three is collected.

## Clarifications

### Session 2026-12-25

Answered unattended: the user was not available interactively, so for every question the recommended, most defensible option was chosen and accepted automatically. The first two entries record decisions the user has already stated and that take precedence over the source prompt's wording.

- Q: What is Running Man's relationship to Hola in this feature? → A: None built in, as in 002 and 003. "Qualify the Hola install" is read as "qualify the installation"; the reference Docker Compose installation is the one qualified, and the Hola recipe is an optional extra check (user decision, carried from 2026-12-24).
- Q: Are the items deferred from 002 — the worker as a login service (issue #14), the host credential in the Keychain (issue #13) and the live validation evidence (issue #16) — part of this feature? → A: Yes; all three belong here. Updating the catalog entry in the separate `try-hola/apps` repository (issue #15) is another repository's change and is mentioned only as optional (user decision).
- Q: What exactly makes a GitHub registration, a container on the Mac, or an in-flight launch "Running Man's own"? → A: A record on this installation's server is always required; a name or a label alone is never enough. A **registration** is owned only if the server holds a runner record it created that registration for — matched by the identifier GitHub returned for it, or, when that answer never arrived, by an exact match with the unique name the server generated for a launch it knows it authorised. A **container or network** on the Mac is owned only if it carries the mark Running Man's worker put on it when creating it, naming a runner, **and** the server holds a record of that runner for this Mac (under its current pairing or an earlier pairing of the same machine). An **in-flight launch** is a runner record of this Mac that has not ended and for which no container has been reported. Everything else is not owned (auto-accepted).
- Q: How long may an unreachable Mac's idle runners stay registered in GitHub before Running Man withdraws them, and what about a runner that was running a job? → A: Idle and still-starting runners: 10 minutes after contact was lost, then their registrations are withdrawn. A runner last known to be running a job: never on the strength of silence — only when the Mac reports, GitHub itself reports the registration gone or the job concluded, the operator stops it, or the Mac is revoked. This replaces 002's rule that a runner is failed and withdrawn after two minutes of the Mac being out of contact and GitHub showing it offline (auto-accepted).
- Q: May revocation skip 003's "drained and confirmed empty" condition, and what happens to a job running at that moment? → A: Yes. **Revoke** is a second path beside 003's graceful **Unpair**: it is always available, takes effect at once, and cannot be undone (the Mac must be paired again). The operator is warned when a job is running and must confirm; that job is recorded as interrupted by revocation. Idle registrations are withdrawn immediately; containers on the Mac are shown as not confirmed removed, because a revoked Mac can no longer report (auto-accepted).
- Q: Must the qualification need a server machine separate from the Mac? → A: No. The required qualification is completable with the server running in the container engine of the same Mac, reached over a local address with a private certificate. A separate home server and the Hola recipe are optional additional profiles. In the single-machine profile a container-engine restart also restarts the server, and the report says so (auto-accepted).
- Q: Should Running Man keep the Mac awake while a job is running, to preserve it? → A: No. It never changes the Mac's power behaviour in this release; the guide explains the consequence and how the owner can keep the Mac awake themselves. An opt-in keep-awake setting is deferred and filed as an issue (auto-accepted).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The Mac sleeps and comes back, and the dashboard tells the truth throughout (Priority: P1)

The operator closes the Mac's lid with the pool started. Within a minute and a half the dashboard says the Mac is offline, when it was last heard from, and what was running at that moment — labelled as last known, not as current. Nothing new is started for it. Whatever the operator asks for in the meantime is saved and shown as not yet in effect. When the lid opens, the Mac reports in, Running Man works out what survived, cleans up what it owns and did not survive, and only then brings the pool back to the capacity the operator wants. The dashboard keeps a short account: how long the Mac was away, what it said had happened, and what was done.

**Why this priority**: This is the everyday event the MVP currently cannot survive without leaving stale runners in GitHub or stale containers on the Mac. It is the headline of the feature.

**Independent Test**: With capacity 2 and two idle runners, put the Mac to sleep for a few minutes, wake it, and confirm: the dashboard showed offline with last-known state while asleep; after waking there are exactly two runners in GitHub, two containers on the Mac and two on the dashboard; and the dashboard shows one entry describing the gap and the reconciliation.

**Acceptance Scenarios**:

1. **Given** a started pool and a Mac that stops answering, **When** 90 seconds have passed, **Then** the dashboard shows the Mac as offline, the time of last contact, and each runner's last known state marked as last known; no runner is shown as stopped, removed or cleaned up.
2. **Given** the Mac is offline, **When** a runner slot becomes free or the operator raises the capacity, **Then** no new launch is issued to that Mac, and the dashboard says why.
3. **Given** the Mac is offline, **When** the operator changes the capacity, drains or resumes, **Then** the request is saved, the dashboard shows it as wanted but not confirmed, and it shows the last state the Mac did confirm, with its time.
4. **Given** the Mac returns after a short absence during which its idle runners survived, **When** it reports in, **Then** those runners are kept, no replacement is started for them, and the totals in GitHub, on the Mac and on the dashboard are equal to the capacity.
5. **Given** the Mac returns after a long absence during which Running Man withdrew its idle runners from GitHub, **When** it reports in, **Then** the leftover containers of those runners are removed first, and only afterwards are fresh runners started up to the capacity — at no moment are there more runners of this pool in GitHub or on the Mac than the capacity allows.
6. **Given** a launch was in flight when contact was lost (issued but not yet running), **When** the Mac returns, **Then** that launch is settled first — cancelled, with any registration it created withdrawn — and is never completed late alongside its own replacement.
7. **Given** the operator clicked **Drain** while the Mac was offline, **When** the Mac returns, **Then** the drain is carried out — idle runners go, a surviving job finishes, nothing is started — and the pool is never refilled first.
8. **Given** the Mac has returned and been reconciled, **When** the operator opens the dashboard, **Then** they can read when contact was lost, when it came back, the cause the Mac reported (for example "was asleep"), and what the reconciliation did: how many runners were kept, how many jobs were interrupted, how many leftovers were removed.
9. **Given** the Mac's network drops for a few seconds and returns, **When** the worker retries, **Then** it reconnects by itself, waits progressively longer between failed attempts up to a fixed ceiling, and never retries in a tight loop.

---

### User Story 2 - A job that was running is either saved or honestly reported (Priority: P1)

A job is running on the Mac when the Mac sleeps, the network drops or the server restarts. If the job survives — the Mac wakes soon enough, the container is still there, GitHub still considers the runner alive — it is left alone and finishes with its own result. If it does not survive, the dashboard says the job was interrupted, shows which run it was, links to it in GitHub so the operator can re-run it there, and does nothing else. Running Man never re-runs a job on its own.

**Why this priority**: Losing work silently, or worse, re-running a deploy step twice, is the most damaging failure this feature could have. The rule "preserve when possible, report when not, never resubmit" has to be exact.

**Independent Test**: Start a ten-minute job, sleep the Mac for one minute, wake it, and confirm the job completes on the same runner with conclusion success. Then start another, quit the container engine, and confirm the dashboard shows that runner's job as interrupted with a working link to the run in GitHub, that no second attempt of the run exists in GitHub, and that a fresh idle runner replaces the lost one.

**Acceptance Scenarios**:

1. **Given** a runner is busy and the Mac loses contact, **When** the Mac returns and both the container and the GitHub registration are still there, **Then** the runner is kept, the job continues, and its eventual conclusion is recorded as the job's own.
2. **Given** a runner is busy and the Mac is offline, **When** time passes, **Then** Running Man does not withdraw that runner's registration on the strength of the Mac's silence alone.
3. **Given** a runner was busy and its container is gone when the Mac returns (or GitHub has given the job up), **When** reconciliation runs, **Then** the runner is shown as ended with its job **interrupted**, the dashboard names the run, links to it in GitHub, and says that re-running it is the operator's decision.
4. **Given** an interrupted job, **When** any amount of time passes, **Then** Running Man makes no request to GitHub to re-run, restart or re-queue it.
5. **Given** a runner was idle when contact was lost and took a job during the gap, **When** the Mac returns, **Then** the job it took is found and shown, and the rules above apply to it.
6. **Given** a workflow job simply fails (its own steps exit with an error), **When** the runner ends, **Then** it is shown as a finished runner whose job concluded in failure — not as interrupted — and it is replaced normally.
7. **Given** the job a lost runner was running cannot be identified, **When** the operator looks at the runner, **Then** the dashboard says a job may have been interrupted, links to the repository's recent runs, and does not invent a run.

---

### User Story 3 - The container engine stops, or the server restarts, and nothing is duplicated (Priority: P1)

The Mac owner quits or updates the container engine. Or the server is redeployed while a job is running. In both cases the dashboard explains what it can see, holds new starts while the picture is incomplete, and — once the picture is complete again — ends up with exactly the capacity the operator asked for, with no stale registration in GitHub and no stale container on the Mac.

**Why this priority**: These are the two other everyday interruptions named in the request. The server-restart case is the one most likely to create duplicates, because it is the side that decides what to start.

**Independent Test**: With capacity 2 and one long job running: restart the server; confirm the job completes and that after the restart no extra runner was started. Then quit and restart the container engine; confirm the dashboard said the engine was unavailable, that afterwards exactly two fresh runners exist, and that GitHub's runner list contains no runner from before the restart.

**Acceptance Scenarios**:

1. **Given** the container engine on the Mac stops, **When** the Mac next reports, **Then** the dashboard says the engine is unavailable and since when, holds new starts for that reason, and shows the runners that were in it as lost (with any job interrupted, per Story 2).
2. **Given** the container engine is running again, **When** the Mac reports it, **Then** containers left behind by the stop are removed, their registrations are withdrawn, and the pool is refilled to the capacity — in that order.
3. **Given** the server restarts while a runner is busy, **When** the server is running again, **Then** it starts nothing until the Mac has reported what it actually has; the busy runner is recognised and kept; and its job finishes.
4. **Given** the server restarts while the Mac is also out of contact, **When** the server is running again, **Then** it shows the last known state from before the restart as last known and starts nothing.
5. **Given** an outcome the Mac could not deliver while the server was down (a runner exited, a cleanup finished), **When** contact returns — however long that takes — **Then** the outcome is delivered and recorded; it is not dropped because a retry limit ran out.
6. **Given** the worker program itself is restarted on the Mac while a runner is busy and the container is still running, **When** the worker comes back, **Then** it does not remove that container; the runner is kept and the job finishes.
7. **Given** the operator clicks Start, Drain, Resume or the same capacity value many times during any of the above, **When** everything has settled, **Then** the result is the same as one click and the number of runners never exceeded the capacity.

---

### User Story 4 - Only what Running Man owns is ever cleaned up (Priority: P1)

The repository has other self-hosted runners. The Mac has other containers, including ones whose names or labels look similar. Running Man's reconciliation removes its own leftovers and nothing else, by a rule the operator can read and check. Anything that looks like it might be Running Man's but cannot be proven to be is shown, with instructions, and left alone.

**Why this priority**: Automatic cleanup is only acceptable on a personal machine and a shared repository if its reach is provably narrow. A cleanup that deletes a colleague's runner or a developer's container would end the pilot.

**Independent Test**: Register an unrelated self-hosted runner in the repository whose name starts like Running Man's, and start an unrelated container on the Mac with a similar name; run a sleep/wake cycle and a drain; confirm both are untouched, that Running Man's own leftovers were removed, and that the dashboard lists the look-alike registration as "not ours — not touched".

**Acceptance Scenarios**:

1. **Given** registrations in the repository that Running Man did not create, **When** any reconciliation, drain, revocation or cleanup runs, **Then** none of them is modified or removed, whatever their names or labels.
2. **Given** containers and networks on the Mac that Running Man did not create, **When** any reconciliation or cleanup runs, **Then** none of them is stopped or removed, whatever their names.
3. **Given** a registration that Running Man created for a runner that has ended, still present in GitHub, **When** reconciliation runs, **Then** it is withdrawn without operator action, and if GitHub refuses, the dashboard says so and offers a retry and a link.
4. **Given** a container that carries Running Man's mark but matches no runner this installation knows, **When** the Mac reports it, **Then** it is not removed; the dashboard shows it as unrecognised and gives the command to remove it by hand.
5. **Given** the written ownership rule, **When** an operator compares it with what a reconciliation did, **Then** every removal is explained by the rule and recorded with the runner it belonged to.

---

### User Story 5 - Revoke a Mac at once; pairing and control cannot be replayed or forged (Priority: P1)

The operator decides a Mac must stop receiving work now — it is being sold, it was left on a train, its user account is suspect. They revoke it from the dashboard and from that moment it receives no launch credential, whether or not it is reachable and whether or not its pool was drained. The registrations it held are withdrawn. The dashboard explains what could not be confirmed on the Mac itself and how to finish the job by hand. Separately, the pairing step and the control channels are shown to resist reuse and forgery, and credentials are shown not to leak into logs, the dashboard or saved evidence.

**Why this priority**: Unpairing today requires a drained, confirmed-empty pool, which an unreachable Mac can never give. Without immediate revocation, the one situation where revoking matters most is the one where it is impossible.

**Independent Test**: With a runner idle, click **Revoke**; confirm the Mac's next request is refused, that no launch credential is issued afterwards, that the idle runner's registration disappears from GitHub, and that the dashboard explains what remains unconfirmed on the Mac. Then try to reuse the old pairing command, replay a captured claim, send an operator request without signing in, and send a worker request carrying an operator identity; confirm all four are refused and recorded.

**Acceptance Scenarios**:

1. **Given** a paired Mac in any state — in contact or not, pool started or drained, runners idle or busy — **When** the operator revokes it and confirms, **Then** from that moment every request made with that Mac's credential is refused and no launch credential is issued to it.
2. **Given** a launch was being authorised at the instant of revocation, **When** it completes, **Then** the Mac receives nothing usable and any registration created for it is withdrawn.
3. **Given** a Mac has been revoked, **When** the operator looks at the dashboard, **Then** its idle runners' registrations have been withdrawn from GitHub; a runner that was busy is shown with what GitHub still reports; and containers on the Mac are shown as not confirmed removed, with the steps to remove them on the Mac.
4. **Given** a revoked Mac whose worker is still running, **When** it next contacts the server, **Then** it is refused, stops its runners, and tells its user it is no longer paired.
5. **Given** a pairing code that has been used once, or has expired, **When** anyone presents it again, **Then** it is refused and the attempt is recorded.
6. **Given** a launch credential that has been claimed, or any earlier request captured from the worker channel, **When** it is replayed, **Then** it yields nothing usable and the attempt is recorded.
7. **Given** a request to an operator action without operator sign-in, or with the Mac's credential, or a request on the worker channel carrying an operator identity, **When** it arrives, **Then** it is refused.
8. **Given** the logs of the server and the worker, the dashboard's responses and every saved evidence file after a full qualification run, **When** they are searched, **Then** no GitHub credential, launch credential, pairing code or host credential appears in any of them.
9. **Given** the graceful path, **When** the operator unpairs a drained, confirmed-empty Mac as in 003, **Then** it works as before; revocation is the additional path for when that is not possible.

---

### User Story 6 - When a check fails for a reason retrying cannot fix, stop and say what to do (Priority: P2)

The runner image is replaced by one that is not ARM64. The GitHub connection loses a permission. The worker is reinstalled under translation. Today's design retries such failures forever, a few minutes apart. Instead, after a small fixed number of identical failures Running Man stops trying, shows the pool as needing action, names the failed check and what was observed, and offers the action that fits — fix the image and retry, restore the permission, reinstall the worker. It checks native ARM64 again whenever the Mac reconnects and whenever the image changes, rather than waiting for a job to find out.

**Why this priority**: The system is correct without it — a failed check never registers a runner — but an operator should not find a day of futile attempts in the history, and should learn of an architecture regression at reconnect, not at the next job.

**Independent Test**: With the pool drained, set an amd64-only image and resume; confirm that after three refusals the dashboard shows "needs action" with the image reason and a **Retry now** button, that no further attempts are made for at least ten minutes, that GitHub never showed a runner, and that restoring the image clears the hold with one runner starting.

**Acceptance Scenarios**:

1. **Given** launches fail three times in a row with the same image, architecture or permission reason, **When** the third failure is recorded, **Then** no further launch is attempted, the pool is shown as needing action, and the dashboard states the failed check, the observed value and the recovery action.
2. **Given** the pool is held for a failed check, **When** the operator clicks **Retry now**, or the condition that failed is observed to have changed, **Then** one launch is attempted; success clears the hold and failure restores it immediately.
3. **Given** launches fail for a reason that may pass by itself (GitHub briefly unreachable, the engine still starting), **When** they keep failing, **Then** attempts continue with the increasing wait defined in 003, up to a fixed total, after which the pool is likewise held and says so.
4. **Given** the Mac reconnects after any loss of contact, **When** it reports in, **Then** the host and engine checks are measured again and re-evaluated by the server before any launch; a failure holds launches immediately with its reason, with zero launch attempts made.
5. **Given** the configured runner image is changed, or the image on the Mac behind the same name changes, **When** the change is noticed, **Then** the image and runner-program checks are measured again before the next launch, and the dashboard shows which image is now verified and when.
6. **Given** the repository connection loses the access needed to manage runners, **When** this is detected, **Then** launches are held at once — not after failed attempts — with the missing access named and a link to where it is granted.
7. **Given** any hold, **When** it is in force, **Then** runners that are already idle or busy are not disturbed by it.

---

### User Story 7 - The worker starts after login and keeps its credential in the Keychain (Priority: P2)

The Mac owner installs the worker once. After that it starts by itself when they log in, restarts if it crashes, writes its log to a known place, waits patiently if the container engine is not up yet, and can be stopped or uninstalled with one command. Its credential lives in the Mac's Keychain rather than in a plain file. Nobody needs to keep a terminal window open.

**Why this priority**: Recovery after sleep is of little daily use if recovery after a reboot still needs someone to open a terminal. It ranks below the P1 stories because every one of them can be exercised with the worker started by hand.

**Independent Test**: Install the service, log out and back in, and confirm — without opening a terminal — that the dashboard shows the Mac in contact and the pool refilled. Kill the worker process and confirm it returns within a minute and adopts the running containers. Inspect the worker's files and confirm the credential is not in any of them.

**Acceptance Scenarios**:

1. **Given** a paired Mac, **When** its owner runs the documented install step once, **Then** the worker runs in the background and starts again at every login without further action.
2. **Given** the worker runs as a service and its process ends unexpectedly, **When** a short time passes, **Then** it is started again, and on starting it reconciles as after any loss of contact.
3. **Given** the Mac owner logs in before the container engine has started, **When** the worker starts, **Then** it reports the engine as unavailable and waits; it does not exit, and runners start once the engine is up.
4. **Given** the worker runs as a service, **When** the Mac owner asks for its status or log, **Then** one command shows whether it is running, since when, its last contact with the server, and where the log is; the log contains no credential.
5. **Given** the Mac owner stops or uninstalls the service, **When** they do so, **Then** active runners are stopped and reported first, and after uninstalling nothing of the service remains on the Mac.
6. **Given** a newly paired Mac, **When** the credential is stored, **Then** it is kept in the Mac's Keychain and not in a plain file; **Given** a Mac paired with an earlier version, **When** the new worker first runs, **Then** the credential is moved into the Keychain and removed from the file.
7. **Given** the Keychain cannot be used (for example a session without a login keychain), **When** pairing or starting, **Then** the worker says so and offers the explicit, documented choice of the earlier private-file storage; it never falls back silently.
8. **Given** the worker was started by hand in a terminal as in 002, **When** it is used that way, **Then** it still works; the service is an addition, not a replacement.

---

### User Story 8 - One guide from clean install to removal (Priority: P2)

An operator who has never seen Running Man follows one guide and can: install the server cleanly, give GitHub exactly the permissions it needs, pair the Mac, have the worker start after login, run the proof workflow, drain, unpair or revoke, retire any leftover registration or listener by hand, and remove the whole thing — server and Mac — leaving nothing behind.

**Why this priority**: The qualification in Story 9 is defined as "follow the guide"; without the guide there is nothing to qualify. It follows the behaviour stories because it documents them.

**Independent Test**: A person other than the author follows only the guide on a clean machine and reaches a completed proof run, then follows the removal chapter and confirms nothing remains in GitHub, on the server host or on the Mac.

**Acceptance Scenarios**:

1. **Given** a machine with a container engine and no Running Man, **When** the operator follows the guide's installation chapter, **Then** they reach a signed-in dashboard, a connected private repository, a paired Mac and a worker running as a service, without consulting anything else.
2. **Given** the guide, **When** the operator reads the GitHub chapter, **Then** every permission the connection asks for is listed with the reason it is needed, and how to tell from the dashboard that one is missing.
3. **Given** the guide, **When** the operator needs to retire a registration or a disconnected listener that Running Man could not remove itself, **Then** the guide explains how to do it from the dashboard, from GitHub's own settings and on the Mac, and how to tell which entries are Running Man's.
4. **Given** the guide's removal chapter, **When** it is followed, **Then** no Running Man runner is registered in the repository, the GitHub connection is deleted, no Running Man container, network, service, file or Keychain entry remains on the Mac, and no Running Man container or data remains on the server host.
5. **Given** the guide, **When** it is read end to end, **Then** nothing in it requires Hola, a second machine, a publicly reachable address or a cloud service; the Hola recipe is referenced as optional.
6. **Given** the guide, **When** the Mac owner wonders what sleep will do to a running job, **Then** the guide says plainly what Running Man does and does not do about the Mac's power settings.

---

### User Story 9 - Qualify the real installation before calling the MVP ready (Priority: P1)

Someone with an Apple Silicon Mac, a GitHub account and a private repository installs one tagged release from scratch by following the guide, runs a fixed list of checks — fresh installation, the smoke job, a representative ARM64 build, sleep and wake, an engine restart, a server restart during a job, repeated control requests, a failed job, revocation — and after each one compares three counts: runners in GitHub, containers on the Mac, runners on the dashboard. The result is a report that states the versions tested, links to the jobs with private names redacted, sets expected against actual for every check, lists anything that could not be checked and why, and marks every line as either simulated or live. Until that report exists and its required live checks pass, the MVP is described as not yet qualified.

**Why this priority**: The request is explicit: validate the real deployment before calling the MVP ready. It is P1 in importance and last in sequence, because it needs everything else and hardware that is not always at hand.

**Independent Test**: Read the qualification report. Either every required live check carries a date, a result and its evidence — or it carries **PENDING** and the summary says the MVP is not yet qualified. No check is described as passed on the strength of a simulated run.

**Acceptance Scenarios**:

1. **Given** the qualification procedure, **When** it is followed on one Apple Silicon Mac with no other machine, no public address and no cloud service, **Then** every required check can be carried out.
2. **Given** each check in the procedure, **When** it finishes, **Then** the number of this pool's runners in GitHub, the number of its containers on the Mac and the number shown on the dashboard are recorded and are equal to what the check expects.
3. **Given** the smoke job has passed, **When** the representative build workflow is dispatched in the trusted repository, **Then** it compiles and tests a real program natively on the runner, reports Linux / ARM64 / aarch64, and its result and redacted link are recorded.
4. **Given** the report, **When** a reviewer reads it, **Then** it states the release tested and shows that the server, the Mac worker and the published release are the same version; it states the Mac model, its operating system, the container engine and its version, and the runner image identity.
5. **Given** the report, **When** a reviewer reads any line, **Then** it is marked **simulated** (automated, against stand-ins) or **live** (observed on the real installation), with expected result, actual result, and a status of passed, failed, blocked or pending.
6. **Given** a check could not be carried out, **When** the report is written, **Then** the check is listed as blocked with the reason; it is not omitted and not marked passed.
7. **Given** the live procedure has not been run, **When** a reviewer reads the report, **Then** every live line reads **PENDING**, the summary says the MVP is not yet qualified, and the README says the same.
8. **Given** an operator also deploys on Hola, **When** they choose to, **Then** an optional section of the procedure tells them what to repeat there; leaving it undone does not affect the qualification result.

---

### Edge Cases

- **The Mac sleeps for a few seconds only** (a brief lid close): contact may never be shown as lost; runners continue; nothing is reconciled beyond what every report already confirms.
- **The Mac sleeps for many hours with idle runners**: after the offline limit their registrations are withdrawn from GitHub; their containers are shown as unconfirmed and keep holding their slots; on waking, the containers are removed and fresh runners start.
- **The Mac never comes back**: the dashboard stays offline and truthful indefinitely; idle registrations have been withdrawn; the operator can Drain (never shown as drained) or Revoke.
- **GitHub is unreachable when the Mac reconnects**: containers of runners the server believes active are kept; containers of runners known to have ended are removed; launches are held until GitHub can be consulted; the dashboard says it is waiting for GitHub.
- **The Mac reconnects but its container engine is down**: the Mac cannot say what containers exist; nothing is concluded from that; launches are held with the engine reason.
- **The Mac reports a container for a runner the server has no record of**: not removed; shown as unrecognised.
- **The server's database was restored from an older backup**: registrations and containers created after the backup are unknown to it and are therefore not owned; they are shown as unrecognised and left for the operator, never guessed at.
- **A Mac is revoked and later paired again**: it is a new pairing with nothing started; containers left from the old pairing on the same Mac are recognised as belonging to this installation's ended runners and are removed during the first reconciliation.
- **Revocation while GitHub is unreachable**: the credential is refused at once regardless; withdrawal of registrations is retried and shown as outstanding.
- **Revocation of a Mac that is busy**: the job is not protected — the operator is warned and must confirm; the job is recorded as interrupted by revocation.
- **Drain requested while offline, then Resume before the Mac returns**: the latest wish wins; on reconnect the pool is reconciled and then filled.
- **Local maximum lowered on the Mac while it was out of contact**: applied at reconnect before anything is started (003 rules).
- **An older worker that cannot take part in reconciliation**: no launches are issued to it; the dashboard says the worker on the Mac must be updated and shows both versions.
- **Server and worker are different releases**: shown on the dashboard as a mismatch; the qualification report cannot be marked passed with mismatched versions.
- **The image behind the configured name is updated on the Mac while runners are idle**: existing runners are not disturbed; the next launch is verified against the new image, and a failure there holds launches at once.
- **A check fails once and then passes** (a slow image pull): no hold; the count of consecutive failures resets.
- **The operator clicks Retry now repeatedly**: at most one attempt is in flight; extra clicks change nothing.
- **Two reconnect reports race** (the worker restarts while a reconciliation is in progress): the later one replaces the earlier; launches wait for the latest to complete.
- **The Mac's clock is wrong**: durations are computed by the server from its own clock; the Mac's stated cause is shown as reported by the Mac.
- **Log out without shutdown**: the service stops with the login session; runners are stopped and reported; the dashboard shows offline; at next login it reconciles and refills.
- **The Keychain is locked or the item was deleted by hand**: the worker cannot authenticate, says so, and does not fall back to a file; the operator pairs again.

## Requirements *(mandatory)*

### Functional Requirements

**Scope and what is carried over**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on Hola. Everything in this spec — including the whole qualification — MUST be achievable on the reference installation (ordinary container tooling behind an authenticating reverse proxy). Anything concerning Hola MUST be optional documentation and optional checks only.
- **FR-002**: This release MUST keep the scope of 003: one operator, one trusted private repository, one paired Mac, one runner pool. Every runner MUST still go through 002's verification, single-use launch configuration, one-job and cleanup path, and 003's capacity, retirement and drain rules, except where this spec states a change.
- **FR-003**: The server MUST NOT contact any container engine; only the Mac controls its own. Long-lived GitHub credentials MUST stay on the server. A runner's one-job launch configuration MUST never be stored, logged or placed on a command line — on the server or on the Mac, including in anything this feature adds (service logs, saved outcomes, evidence).

**Contact, heartbeat and retry bounds**

- **FR-004**: The Mac MUST be considered in contact only if it has been heard from within the last 60 seconds (as in 002), and the dashboard MUST show it as offline within 90 seconds of its last contact.
- **FR-005**: When the Mac cannot reach the server it MUST keep retrying without limit in time, waiting longer after each consecutive failure up to a ceiling of 30 seconds, and MUST return to normal on the first success. It MUST never retry in a tight loop.
- **FR-006**: The Mac MUST notice that it has been asleep, or that its container engine has stopped or returned, by its own measurement, and on noticing MUST re-establish contact and report without waiting for an earlier request to time out.
- **FR-007**: A fact the Mac needs to tell the server about a runner — that it exited, with what result; that its container was removed — MUST survive any length of lost contact and a restart of the worker, and MUST be delivered when contact returns. It MUST NOT be dropped because a retry limit was reached. What is saved for this purpose MUST contain no credential.
- **FR-008**: While the Mac is offline the dashboard MUST show, for the Mac and for each of its runners, the last known state and the time it was known, marked as last known; it MUST NOT show any runner as stopped, removed or cleaned up on the strength of silence (003 FR-025 continues to apply).
- **FR-009**: While the Mac is offline, and from its return until reconciliation (FR-014) is complete, the system MUST NOT issue any new launch to it and MUST NOT authorise any launch issued earlier; the dashboard MUST show which of these is the reason.
- **FR-010**: The dashboard MUST show the desired state (started or drained, and the capacity) separately from the confirmed state (what the Mac last confirmed it has, and when), MUST say whether the two currently agree, and MUST never present a desired change as in effect before the Mac has confirmed it.
- **FR-011**: The system MUST keep a record of each loss of contact: when contact was lost, when it returned, the cause as reported by the Mac (asleep, network, worker restarted, container engine restarted) or "unknown", and a summary of what the reconciliation did. The dashboard MUST show the most recent of these in plain language.

**Ownership**

- **FR-012**: The system MUST decide what is "its own" by a single written rule and MUST apply it identically in reconciliation, drain, revocation and cleanup. A record on this installation's server is always required; a name, a name prefix or a label alone MUST never be sufficient. Under the rule:
  - a **GitHub registration** is owned only if the server holds a runner record for which it created that registration, matched by the identifier GitHub returned for it or — only when that answer never arrived for a launch the server knows it authorised — by an exact match with the unique runner name the server generated;
  - a **container or network on the Mac** is owned only if it carries the mark the worker placed on it at creation, naming a runner, **and** the server holds a record of that runner for this Mac (its current pairing, or an earlier pairing of the same physical machine);
  - an **in-flight launch** is a runner record of this Mac that has not ended and for which the Mac has reported no container.
  The Mac MUST locate what it removes by that mark, never by name alone.
- **FR-013**: The system MUST NOT modify or remove any GitHub registration, container or network that is not its own under FR-012, whatever its name or labels. Items that resemble its own but cannot be shown to be MUST be listed for the operator as unrecognised, with how to remove them by hand, and left alone.

**Reconciliation on reconnect**

- **FR-014**: Whenever contact is re-established — after sleep, a network loss, a restart of the worker, a restart of the container engine, or a restart of the server — the system MUST reconcile before starting anything: compare its records with what the Mac measures it has and with what GitHub lists, and settle every difference among its own items.
- **FR-015**: Reconciliation MUST, for the system's own items only: keep a runner whose container and registration both still exist and that has not been asked to stop; end a runner whose container is gone and withdraw its registration; remove a container (and its network) whose runner has ended; withdraw a registration whose runner has ended; and cancel every launch that was in flight when contact was lost, withdrawing any registration it had already created.
- **FR-016**: Replacements MUST be started only after reconciliation has completed, and only up to the desired capacity counting every runner that was kept. At no moment during or after recovery may the number of this pool's runners in GitHub or on the Mac exceed the capacity that applied.
- **FR-017**: A drain requested while the Mac was out of contact MUST be honoured at reconnect: nothing is started, idle runners are retired, a surviving job is allowed to finish, and "drained" is shown only under 003's confirmation rule.
- **FR-018**: When the Mac or GitHub cannot be fully consulted during reconciliation, the system MUST NOT remove a container or end a runner on the strength of what it could not see; it MUST hold launches, say what it is waiting for, and complete the reconciliation when it can.
- **FR-019**: A restart of the server MUST be treated as a loss of contact from the server's side: after starting, it MUST issue no launch until the Mac has reported what it has and reconciliation has completed.
- **FR-020**: A restart of the worker on the Mac MUST NOT by itself remove a container in which a job may be running. Only an explicit stop of the worker by its user (002) does that.
- **FR-021**: Every reconciliation MUST be recorded: what was found, what was kept, what was ended, removed or withdrawn, and what was left because it was not owned.

**Active and interrupted jobs**

- **FR-022**: While the Mac is offline the system MUST NOT withdraw the registration of a runner last known to be running a job. Such a runner is ended only by: the Mac's report at reconnect; GitHub itself reporting that the registration no longer exists or that the job has concluded; the operator's confirmed stop; or revocation.
- **FR-023**: While the Mac is offline, the registrations of its runners that were idle or still starting MUST be left in place for 10 minutes after contact was lost — so that a short sleep costs nothing — and MUST then be withdrawn, with their containers shown as unconfirmed and still holding their slots until the Mac reports.
- **FR-024**: When a runner that had taken a job ends without that job having completed normally, the system MUST record the job as **interrupted**, with the cause as far as it is known, and the dashboard MUST show it distinctly from a failed job and from a failed start, with the run it belonged to and a link to that run in GitHub.
- **FR-025**: The system MUST NOT re-run, restart or re-queue any job. The dashboard MUST say that re-running an interrupted job is done in GitHub and is the operator's decision.
- **FR-026**: When the interrupted job cannot be identified, the dashboard MUST say that a job may have been interrupted, link to the repository's workflow runs, and MUST NOT name a run it has not matched.
- **FR-027**: After any loss of contact the system MUST look for a job taken during the gap by a runner that was idle when contact was lost, and apply FR-022 to FR-026 to it.

**Revocation and control-channel assurance**

- **FR-028**: An authenticated operator MUST be able to revoke the paired Mac immediately, in any state — in contact or not, drained or not — as a path additional to 003's graceful unpairing (003 FR-035), which is unchanged. Revocation MUST require an explicit confirmation, which MUST warn when a job is running on that Mac; such a job is recorded as interrupted by revocation. Revocation MUST NOT be reversible: the Mac has to be paired again.
- **FR-029**: From the moment of revocation the system MUST refuse every request made with that Mac's credential, MUST issue it no launch credential, and MUST ensure that a launch being authorised at that instant yields nothing usable and leaves no registration behind.
- **FR-030**: On revocation the system MUST withdraw that Mac's own registrations from GitHub, retrying until done; MUST show containers on that Mac as not confirmed removed; and MUST tell the operator how to finish on the Mac. A revoked worker that is still running MUST stop its runners when it learns it has been refused, and tell its user.
- **FR-031**: The Mac's user MUST have a local way to list and remove every Running Man container and network on that Mac that works without the server and without a valid pairing, removes only items carrying Running Man's mark, and asks before removing.
- **FR-032**: A pairing code MUST work once and expire after 10 minutes (002); a launch configuration MUST be claimable once, within 2 minutes, by the paired Mac only (002); a replayed pairing, claim, reconnect report or other captured request MUST yield nothing usable. Each refusal MUST be recorded.
- **FR-033**: Operator actions MUST be refused without operator sign-in and when presented with the Mac's credential; requests on the Mac's channel MUST be refused without the Mac's credential and MUST ignore any operator identity they carry (002 FR-002).
- **FR-034**: No GitHub credential, launch configuration, pairing code or host credential may appear in server logs, worker logs, service logs, dashboard responses, saved outcomes or evidence files. The project MUST provide a repeatable way to check this over a qualification run's outputs.
- **FR-035**: The automated tests MUST cover FR-029, FR-032, FR-033 and FR-034, and the qualification procedure MUST repeat them live.

**Re-verification and stopping retries**

- **FR-036**: At every reconnect the Mac MUST measure again, and the server MUST re-evaluate, that the host is Apple Silicon running the worker natively and that the container engine is local and natively ARM64, before any launch is issued. The image and runner-program checks MUST be measured again before the first launch after a reconnect, after the configured image is changed, and after the image on the Mac behind the configured name is observed to have changed. Per-launch verification (002 FR-021) continues unchanged.
- **FR-037**: The dashboard MUST show the result and time of the most recent native-ARM64 check and which image it covered, and MUST show architecture as verified only from measurement (002 FR-020).
- **FR-038**: When launches fail three times in a row for the same reason, and that reason is an image, architecture or permission failure, the system MUST stop attempting launches, show the pool as needing action, and state the failed check, the observed value and the recovery action. When a re-check under FR-036 fails, or the repository connection is found to lack the access to manage runners, it MUST do so immediately, with no launch attempt.
- **FR-039**: For failures that may clear by themselves, the system MUST keep 003's increasing wait (at most 5 minutes) but MUST stop after 10 consecutive failures and show the pool as needing action.
- **FR-040**: A hold under FR-038 or FR-039 MUST end only when the operator asks for a retry (**Retry now**), when the operator changes the relevant setting, or when the failed condition is observed to have changed. One attempt is then made; its failure restores the hold at once. A hold MUST NOT disturb runners that are idle or busy, and MUST survive a restart of the server.
- **FR-041**: Every hold MUST be shown with a recovery action specific to its cause, and for a permission failure with where in GitHub the access is granted.

**The worker as a login service; credential storage**

- **FR-042**: The Mac's user MUST be able to install the worker, with one documented step, so that it runs in the background, starts at each login, is started again if it ends unexpectedly, and waits rather than exits while the container engine or the server is unavailable. It MUST be installable and removable without administrator rights and MUST leave nothing behind when removed. Starting the worker by hand (002) MUST keep working.
- **FR-043**: The Mac's user MUST be able to see, with one command, whether the service is installed and running, the worker's last contact with the server, and where its log is; the log MUST be bounded in size and MUST contain no credential.
- **FR-044**: Stopping or uninstalling the service MUST stop active runners and report them first, as stopping the worker by hand does in 002.
- **FR-045**: The worker's host credential MUST be stored in the Mac's Keychain. A credential stored in a file by an earlier version MUST be moved to the Keychain and removed from the file the first time the new worker runs. The earlier private-file storage MUST remain available only as an explicit, documented choice; the worker MUST NOT fall back to it silently. The credential MUST NOT appear on a command line.
- **FR-046**: Running Man MUST NOT change the Mac's sleep or power behaviour. The guide MUST say so and say what that means for a job in progress.

**Version consistency**

- **FR-047**: The dashboard MUST show the server's version and the worker's version and MUST flag when they differ. A worker too old to take part in reconciliation MUST receive no launches, and the dashboard MUST say that it has to be updated.

**Operator guide**

- **FR-048**: The project MUST ship one operator guide covering, in order: a clean installation of the server on the reference installation; the GitHub connection and each permission it needs, with the reason; pairing the Mac; starting the Mac worker after login; running the proof workflow; draining; unpairing and revoking; retiring by hand any registration or disconnected listener Running Man could not remove, and how to recognise its own; and removing the application completely from the server host, from GitHub and from the Mac.
- **FR-049**: The guide MUST be followable without Hola, without a second machine, without a publicly reachable address and without a cloud service. It MAY point to the optional Hola recipe.

**Qualification**

- **FR-050**: The project MUST define a qualification procedure that is carried out on a real installation of one tagged release and that covers: a fresh installation by following the guide; the smoke job (002's proof workflow); one representative trusted ARM64 build after the smoke job; the amd64-only refusal (002); the two-slot behaviour (003); Mac sleep and wake, with idle runners and with a job in progress; a restart of the container engine; a restart of the server during a job; repeated control requests; a failed job; revocation of the worker; and removal. It MUST be possible to carry out every required check with one Apple Silicon Mac and nothing else.
- **FR-051**: After each check the procedure MUST record three counts and compare them with the expected value: this pool's runners registered in GitHub, its containers on the Mac, and its runners on the dashboard. The dashboard MUST show the figures it holds for all three, with the time each was obtained, so that the comparison can be made.
- **FR-052**: The project MUST include the representative build workflow: manually dispatched, without permissions beyond reading the repository, targeting the same labels as the proof workflow, building and testing a real program natively and asserting that what it built is ARM64.
- **FR-053**: The project MUST include a qualification report that states: the release tested and that server, worker and published release agree; the Mac model, operating-system version, container engine and version, and runner image identity; and for every check its expected result, actual result, status (passed, failed, blocked, pending), whether it is **simulated** or **live**, and for live checks a link to the job with the repository's owner and name redacted. Blocked checks MUST be listed with the reason.
- **FR-054**: Every live line of the report MUST read **PENDING** until it has been carried out on a real installation. No live line may be marked passed on the strength of an automated run against stand-ins, and the project's README and this feature's evidence MUST describe the MVP as not yet qualified until the required live lines have passed.
- **FR-055**: The automated tests MUST exercise the recovery sequences of this spec against stand-ins — sleep and wake with idle and busy runners, engine restart, server restart during a job, worker restart, drain while offline, revocation, repeated control requests, look-alike registrations and containers left untouched — and the report MUST list them as simulated.
- **FR-056**: The system MUST be able to export, with secrets and private identifiers redacted as in 002 and 003, the records a qualification run needs: contact losses and reconciliations, interrupted jobs, holds, security refusals by kind and count, and the three counts of FR-051.
- **FR-057**: Work this feature defers MUST be recorded as tracked issues in the project's repository rather than as notes in the code. The issues already filed for work this feature delivers (the login service, Keychain storage, live validation evidence) MUST be referenced by it and closed by its completion or by its live run, as appropriate.

### Key Entities

- **Operator**, **Mac owner**, **Host**, **Runner Pool**, **Desired Capacity**, **Runner**, **Job Result**: as in 003.
- **Confirmed State**: What the Mac last confirmed it actually has — which runner containers, engine availability, local maximum — and when. Shown beside Desired Capacity; never inferred from silence.
- **Contact Episode**: One loss of contact: when it began, when it ended, the cause the Mac reported, and the outcome of the reconciliation that followed.
- **Reconciliation**: One comparison of the server's records, the Mac's measured inventory and GitHub's listing, with the decision taken for each item and its result. Must complete before anything is started.
- **Ownership Rule**: The single definition of which GitHub registrations, containers, networks and in-flight launches belong to this installation and may be changed by it.
- **Unrecognised Item**: A registration or container that resembles Running Man's but is not owned under the rule. Shown, never changed.
- **Interrupted Job**: A job a runner had taken and that did not complete normally because the runner was lost. Carries the cause when known and a link to the run; never resubmitted.
- **Launch Hold**: The condition in which no launch is attempted: its cause (reconciling, offline, engine unavailable, a failed check, too many failures, worker too old), since when, and the recovery action.
- **Revocation**: The immediate, irreversible withdrawal of a Mac's pairing, with what was withdrawn in GitHub and what remains unconfirmed on the Mac.
- **Worker Service**: The worker installed to start at login on the Mac, with its status and log.
- **Qualification Check**: One line of the procedure: scenario, expected result, actual result, simulated or live, status, evidence.
- **Qualification Report**: The versions tested, every Qualification Check, the blocked checks, and the overall statement of whether the MVP is qualified.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After the Mac sleeps for 3 minutes with capacity 2 and two idle runners and is woken, the dashboard shows it in contact within 60 seconds of the network being available; 2 minutes later there are exactly 2 runners of this pool in GitHub, 2 containers on the Mac and 2 on the dashboard; and no runner was started that had to be removed again.
- **SC-002**: After the Mac sleeps for 30 minutes with capacity 2 and two idle runners and is woken, within 3 minutes there are exactly 2 fresh runners in GitHub, on the Mac and on the dashboard, zero registrations and zero containers from before the sleep, and at no point were there more than 2 of either.
- **SC-003**: A job with at least 10 minutes left to run survives a 1-minute sleep of the Mac and a restart of the server, completes on the same runner, and is recorded with its own conclusion.
- **SC-004**: When a running job's container is lost, within 2 minutes of the Mac reporting again the dashboard shows the job as interrupted with a link that opens the correct run in GitHub; and 30 minutes later GitHub shows no additional attempt of that run made by Running Man.
- **SC-005**: Across every recovery scenario in the qualification procedure, zero registrations and zero containers that Running Man does not own are modified or removed, including one deliberately similar-looking registration and one deliberately similar-looking container.
- **SC-006**: Across every recovery scenario in the qualification procedure, the operator performs zero manual removals in GitHub's settings and zero manual container removals on the Mac to return to a correct state.
- **SC-007**: While the Mac is offline, 100% of desired-state changes are shown as not yet confirmed, and the dashboard at no time shows a runner as stopped or removed, or the pool as drained.
- **SC-008**: A drain requested while the Mac is offline results, after it returns, in zero new runners started before the drain is carried out.
- **SC-009**: After revocation, 100% of requests made with the revoked Mac's credential are refused, zero launch credentials are issued to it, and its idle runners are gone from GitHub within 1 minute.
- **SC-010**: 100% of replayed pairing codes, replayed claims and unauthenticated or wrongly authenticated control requests in the security checks are refused and recorded.
- **SC-011**: A search of all logs, dashboard responses and evidence files produced by a full qualification run finds zero credentials of any kind.
- **SC-012**: With an image that fails the native-ARM64 checks, no more than 3 launch attempts are made before the pool is held, no attempt is made in the following 10 minutes, zero runners appear in GitHub, and the dashboard shows the failed check, the observed value and a recovery action. After the image is corrected, one runner is available within 2 minutes of **Retry now**.
- **SC-013**: After logging in to the Mac, with no terminal opened, the dashboard shows the Mac in contact within 2 minutes of the container engine being available, and the pool refilled to its capacity within 2 minutes after that.
- **SC-014**: An inspection of the worker's files on the Mac after pairing finds no host credential in any file.
- **SC-015**: A person who has not installed Running Man before goes from a machine with only a container engine to a completed proof run in under 45 minutes using only the operator guide, and afterwards removes everything in under 15 minutes with nothing left in GitHub, on the server host or on the Mac.
- **SC-016**: The representative build completes on a runner started by the pool and its output shows Linux, ARM64 and aarch64 and an ARM64 build product.
- **SC-017**: After every check in the qualification procedure, the three recorded counts (GitHub, Mac, dashboard) equal the expected value for that check.
- **SC-018**: The qualification report contains a line for every check in the procedure; every line is marked simulated or live; every live line that has not been run reads PENDING; and the MVP is stated as qualified only when every required live line is marked passed.
- **SC-019**: The whole qualification procedure is carried out with one Apple Silicon Mac, no second machine, no publicly reachable address and no cloud deployment.

## Assumptions

- **002 and 003 are the foundation, and neither is proven live**: 002 is implemented with its live validation pending; 003 is specified and planned but not implemented. This feature is implemented after 003 and relies on 003's saved desired state, its rule that a slot is held until a container is confirmed removed, its retirement sequence, its Mac-measured inventory and its "drained is a confirmation" rule. Wherever this spec changes a 002 or 003 behaviour it says so; everything else in them continues to apply.
- **Sleep is the Mac owner's business**: Running Man observes sleep and recovers from it; it does not prevent it. Whether a job survives a sleep depends on how long GitHub tolerates a silent runner, which Running Man does not control and learns only by observation.
- **The operator and the Mac owner are trusted and are often the same person** (003). Revocation protects against a Mac that has left their control; it cannot reach into that Mac, which is why what remains on it is shown as unconfirmed.
- **Job assignment and job timeouts are entirely GitHub's** (003). Running Man only reads which job a runner took and how it concluded.
- **The Mac worker is installed for one user of the Mac**, in that user's login session, because the container engine and the credential belong to that session. System-wide installation and running while nobody is logged in are out of scope.
- **The Keychain protects the credential at rest and keeps it out of files and backups**; it does not protect it from other programs running as the same user, and this spec does not claim it does.
- **A single-machine installation is a valid subject for qualification**: the server may run in the container engine of the same Mac that hosts the runners, reached over a local address with a private certificate. In that arrangement a restart of the container engine also restarts the server, and the report records the check as such. A separate home server is equally valid and is not required.
- **"The same release"** means one version tag: the server image built from it, the worker binary built from it, and the tag as published on GitHub.
- **Redacted job links** keep the run identifier and replace the repository's owner and name, as 002's evidence export does.
- **"Recently" in the contact record** means the most recent twenty episodes on the dashboard; the full record stays on the server.
- **Trusted workflows only** (002): the repository is private and its contributors are trusted; the representative build runs the repository's own trusted code or a sample this project supplies.
- **Where 002 or 003 conflict with this spec on what happens when contact is lost, on unpairing an unreachable Mac, or on retrying failed launches without end, this spec governs.**

## Out of Scope

- A second host, multi-host scheduling, public ingress to the Mac or the server, and any cloud deployment.
- Preventing or delaying the Mac's sleep, wake-on-demand, and any change to power settings.
- Re-running, restarting or re-queuing jobs automatically, in any circumstance.
- Running the worker while no user is logged in, system-wide installation, and management through device-management tooling.
- Updating the worker automatically, and signing or notarising the worker binary.
- Notifications (email, chat, system notifications) about lost contact, interrupted jobs or holds.
- Protecting the host credential from other software running as the same Mac user.
- Backup and restore of the server's data beyond what the installation guide already says; recovering ownership of items after a restore from an older backup.
- Changing the catalog entry in the separate `try-hola/apps` repository (issue #15); qualifying the Hola recipe as a required check.
- macOS job execution, Xcode, more than one repository, organization-level runners, charts, cost accounting and demand-driven scaling (as in 003).
- Running untrusted workflows or hardening beyond the trusted-pilot boundary.
