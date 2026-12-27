# Feature Specification: Turn the Worker into a Menu Bar App

**Feature Branch**: `claude/worker-app-rust` (feature directory `007-worker-menu-bar-app`)

**Created**: 2026-12-26

**Status**: Draft

**Input**: User description: "In get2knowio/running-man, replace the Mac worker with a native Rust app that lives in the menu bar and opens a small egui window. The worker is the program on the machine where jobs run. Today it is a command-line program with a login service, so seeing its state or changing its limit means using a terminal. Keep the server and its dashboard as they are, and keep Running Man a standalone app. From the menu bar I want to see at a glance whether this machine is in contact, idle, busy, draining, held or needs me, using shape or text as well as colour. The menu offers pause and resume for this machine, open the dashboard, open the window and quit. The window covers pairing, the local maximum, the checks with what each one measured, current runners and their jobs, recent outcomes, start at login, and the log. Warn, without blocking, where runners are not kept apart from each other. Closing the window leaves the app working. Say how pausing on this machine and Drain in the dashboard relate, so the two can never disagree silently. Separate the engine from the interface. The part that talks to the server and runs jobs must keep working if the window or the menu bar icon fails, and must be usable without a graphical session. Decide whether that is one process or two, and say why. Keep the command line for scripts and for machines without a screen, with today's commands and exit codes or a documented change. Preserve behaviour, not code. Treat the worker protocol, the existing specs and their tests as the contract: one-job runners, measured architecture, the local maximum, drain, resume, recovery after sleep and restarts, cleanup of owned resources only, and secrets that never reach a log, a command line or a saved file. Turn the protocol into fixtures that both the server and the Rust worker are tested against, so the two languages cannot drift apart. List every current behaviour and show where it is covered before removing the old worker. Upgrade in place. A paired machine keeps its pairing, its credential in the Keychain, its limit and its unsent outcomes. Only one worker may ever run on a machine. Provide a tested way back to the old worker until the new one is qualified. Evaluate before building: whether egui with a tray library behaves well as a menu bar app on macOS (no Dock icon, sleep and wake, light and dark menu bars, several displays, accessibility) and what it uses when idle. Record the choice of libraries and the reasons. If egui is a poor fit for the menu bar part, use the platform's own menu there and keep egui for the window. Plan for Windows without promising it. Keep everything specific to one operating system behind a small interface: credential storage, start at login, wake detection, the tray, and container engine discovery. Build and unit-test the app for Windows in CI. Running real jobs on a Windows machine is a separate feature: it needs its own decisions on Linux containers versus Windows jobs, x64 versus ARM64, and what the server may offer such a machine. Package it as an installable, signed and notarized Mac app, with the version visible. If signing credentials are not available yet, say what the owner has to do, and never tell people to switch off macOS security. Do not add automatic updates in this feature. Accept on a real Mac when an existing paired machine upgrades without pairing again; the menu bar icon follows a job from idle to busy and back; the limit changes from the window and the dashboard agrees; closing the window or killing the interface does not disturb a running job; the two-runner test and the sleep and recovery tests pass as they did with the old worker; quitting says what happens to running jobs before it does it; and no credential appears in a log, a process list or a saved file. Capture redacted evidence and mark live checks pending until run. Defer Windows jobs, Linux desktop support, automatic updates and any change to the dashboard beyond what the app needs."

**Source prompt**: Notion · Spec Prompts · "Running Man — Worker app 01 — Turn the worker into a Rust menu bar app" (status Draft). Stated dependency: after sleep recovery (delivered as 0.4.0) and macOS jobs (`specs/005-macos-jobs`, designed, not built).

## Overview

The worker is the program on the machine where jobs run. Since 0.4.0 it is a command-line program for Apple Silicon Macs with a login service: it pairs with a Running Man server, measures the machine, starts one disposable runner per job up to a local maximum the machine's owner sets, reports what happened, recovers after sleep and restarts, and cleans up only what it made. All of that works, and none of it can be seen without a terminal. To learn whether the machine is taking work, or to change its limit, its owner opens a shell.

This feature replaces that program with an app that lives in the menu bar:

1. **See the machine at a glance.** One item in the menu bar says whether this machine is out of contact, idle, busy, draining, held, or needs its owner — by shape and by words, never by colour alone.
2. **Act from the menu and a small window.** The menu pauses and resumes this machine, opens the dashboard, opens the window and quits. The window covers pairing, the local maximum, the checks with what each one measured, the current runners and their jobs, recent outcomes, start at login and the log.
3. **Keep the part that runs jobs separate from the part that is looked at.** The *engine* talks to the server and runs jobs. The *interface* is the menu bar item and the window. The engine keeps working when the interface fails, is quit or was never started, and it works on a machine with no screen. The command line stays, with today's commands and exit codes.
4. **Preserve behaviour, not code.** The worker protocol, the specifications of features 002, 003 and 004 and their tests are the contract. Every behaviour of today's worker is listed with the test that covers it today and the test that covers it in the new one, before the old worker is removed. The protocol becomes fixtures that the server and the new worker are both tested against.
5. **Upgrade in place, with a way back.** A paired machine keeps its pairing, its credential, its limit and its unsent outcomes. Only one worker ever runs on a machine. Returning to the old worker is one tested command until the new one is qualified.
6. **Find out before building.** Whether the chosen interface toolkit behaves as a menu bar app on macOS, and what it costs when idle, is evaluated on a real Mac and recorded before the interface is built. So is everything else about macOS this design assumes.
7. **Ship it properly.** An installable, signed and notarized app with its version visible — and an honest account of what the owner must supply for that, without ever telling anyone to switch off macOS security.

The scope stays one operator, one trusted private repository, one paired machine and one runner pool, as in 004. Jobs are Linux ARM64 containers on an Apple Silicon Mac, as today. Windows is prepared for — everything specific to one operating system sits behind a small interface and the app is built and unit-tested for Windows — and is not promised.

Running Man remains a standalone Dockerized application with no built-in dependency on Hola. The server and its dashboard stay as they are, apart from the four small additions this spec names (FR-003).

**What stands behind "as they did with the old worker".** 002, 003 and 004 are implemented and released as 0.4.0. Their live validation on a real Mac is incomplete: three recovery checks and most of the two-runner test have been reported by the operator, and the sleep checks have never been run (`specs/004-sleep-recovery-qualification/evidence/qualification-report.md`). This spec therefore does not compare the new worker with a recorded baseline that does not exist. Each parity check is run twice on the same Mac — with the old worker, then with the new — and the two results are compared (FR-073).

**005 is not built.** `specs/005-macos-jobs` adds virtual-machine jobs to the worker and exists on paper only. This feature is specified so that it can be delivered before or after 005; the plan recommends an order and says why.

**Words used here.** *Machine*: the computer where jobs run (today always an Apple Silicon Mac; 002–004 say "the Mac"). *Engine*: the part of the worker that talks to the server and runs jobs. *Interface*: the menu bar item and the window. *The app*: what is installed, containing both. *Old worker*: the command-line worker of 0.4.0. *Local maximum*: the most runners this machine will host at once, set on the machine (003). *Pause*: the machine owner's switch on the machine, new here. *Drain*: the operator's switch on the dashboard (003), unchanged.

## Clarifications

### Session 2026-12-26

Answered unattended: the owner was not available interactively, so for every question the recommended, most defensible option was chosen and accepted automatically. The first two entries record decisions the owner has already stated.

- Q: What is Running Man's relationship to Hola in this feature? → A: None built in, as in 002–004. Nothing in the app, its packaging or its documentation depends on Hola (owner decision, carried from 2026-12-24).
- Q: The source prompt says this comes after macOS jobs (005), which is not built. Which is delivered first? → A: This feature first; 005's worker half is then written in Rust (owner decision, 2026-12-26).
- Q: How is the app signed at first? → A: Unsigned first. It is built and qualified on the owner's Mac with releases marked UNSIGNED; signing and notarization are added before anyone else installs it, and the signed-only checks stay recorded as blocked until then (owner decision, 2026-12-26).
- Q: Will the sleep and wake parity checks be run on the owner's Mac? → A: Undecided; the owner will decide when the app is ready to qualify. The checks stay listed as pending, and if they are not run the report must say that sleep recovery rests on simulation only (owner, 2026-12-26).
- Q: Does the rewrite fix issues #36, #37 and #38? → A: Yes, in the new engine, each as a documented change from the old worker (owner decision, 2026-12-26).
- Q: How do pausing on this machine and Drain in the dashboard relate? → A: They are two independent switches with two owners, like the local maximum and the capacity in 003. **Pause** belongs to the machine and is set and cleared only there; **Drain** belongs to the dashboard and is set and cleared only there. The machine takes work only while neither is set. Either one has the same effect on the machine: nothing new is started, idle runners are retired, a running job finishes. The menu and the dashboard each show both switches, who set each and since when, so the effective state is the same wherever it is read. Resuming on one side never clears the other, and says so when the other is still in force. The alternative — making the menu's pause a remote control for the dashboard's Drain — was rejected: it would not work while out of contact, and it would let the machine clear a drain the operator set (auto-accepted).
- Q: What does Quit do while runners or jobs are present? → A: Quit always asks first, and the question states the consequence in numbers. Two choices: **Quit the menu bar item only** — the engine keeps working, runners and jobs continue (the default); and **Stop this machine's worker and quit** — as stopping the service does today: every runner on this machine is removed, a running job is cancelled and shown in the dashboard as interrupted, and the confirmation names how many. The dialog also says that pausing first lets running jobs finish. With no engine running, Quit just quits (auto-accepted).
- Q: May any of today's commands, options or exit codes change? → A: No. The command keeps its name, and every command, option and exit code of 0.4.0 keeps working with the same meaning. Changes are additions only — pause and resume, a machine-readable status, a way to give the pairing code without putting it on a command line, and the take-over and rollback commands. Every observable difference from 0.4.0, however small, is listed in one table before release; an unlisted difference is a defect (auto-accepted).
- Q: How long is the old worker kept, and what makes a switch between the two safe? → A: The old worker stays published, documented and in the repository until the qualification report of this feature says the new one is qualified; removing it is a separate, tracked piece of work. Switching in either direction is one command that refuses while a job is running on this machine unless the owner forces it, in which case it says which job is interrupted. While both exist, the new worker writes nothing the old one cannot read: files the old worker knows keep their format, and anything new goes in new files (auto-accepted).
- Q: What is released if the Apple signing credentials are not available yet? → A: The release still builds the app, marks every Mac artefact plainly as **unsigned**, and publishes the list of what the owner must supply. The documentation offers two supported paths until then — build the app on the Mac it will run on, or stay on the old worker — and never tells anyone to remove a quarantine mark, to override Gatekeeper, or to lower a macOS security setting; the existing instruction of that kind is removed. The acceptance checks that need a signed app are recorded as blocked, and the feature is not called qualified without them (auto-accepted).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A paired machine becomes the app without pairing again, and can go back (Priority: P1)

The owner of a Mac that runs the 0.4.0 worker as a login service installs the app. The app finds the existing pairing and the existing service, says what it is about to do, and takes over: the same machine, under the same name and identity on the dashboard, with the same credential, the same local maximum, and every outcome the old worker had not yet delivered. No pairing code is asked for and no Keychain question appears. If something is wrong with the new worker, one command puts the old one back, and that works too.

**Why this priority**: The only installation that exists is a paired one. A replacement that needs the pairing to be done again, loses an undelivered outcome, or cannot be undone is not a replacement.

**Independent Test**: On a Mac paired with 0.4.0, with local maximum 2 and one undelivered outcome waiting, install the app and accept the take-over. Confirm the dashboard shows the same machine in contact with the new version and limit 2, the waiting outcome arrives, and no pairing or Keychain prompt appeared. Run the rollback command and confirm the old worker is in contact again under the same pairing.

**Acceptance Scenarios**:

1. **Given** a machine paired with the old worker and its login service installed, **When** the app is opened for the first time, **Then** it shows that an existing pairing and an older worker were found, what will be kept, and what the take-over will do, and does nothing until the owner confirms.
2. **Given** the owner confirms and no job is running, **When** the take-over completes, **Then** the new engine is in contact under the same machine identity, the local maximum is unchanged, outcomes that were waiting are delivered, and the old worker is no longer running or set to start at login.
3. **Given** a job is running on this machine, **When** the owner asks for the take-over, **Then** it is refused with the name of the runner that is busy and the advice to pause first; nothing is changed. With an explicit override it proceeds and says beforehand that the job will be interrupted.
4. **Given** the take-over has completed, **When** the credential is read for the first time by the new engine, **Then** no permission question appears and no password is asked for.
5. **Given** the new engine is running, **When** anyone starts the old worker, or a second copy of the new one, **Then** the second is refused, says which worker is already running, and changes nothing on the machine.
6. **Given** the new engine is running with no job, **When** the owner runs the rollback command, **Then** the old worker is running again as the login service under the same pairing, with the same limit, and outcomes the new engine had not delivered are delivered by the old one.
7. **Given** this machine is paused when rollback is asked for, **When** the command runs, **Then** it stops and says that the old worker cannot honour a pause, and continues only after the owner resumes or confirms.
8. **Given** a machine that was never paired, **When** the app is opened, **Then** it says so and offers pairing; nothing about an upgrade is shown.

---

### User Story 2 - Everything the old worker did, the new engine does (Priority: P1)

Jobs run exactly as before. A runner takes one job and is thrown away. The machine is measured, not believed. The local maximum holds whatever the server asks. Drain and Resume do what 003 says. After sleep, a lost network, an engine restart, a server restart or a restart of the worker itself, the machine reconciles as 004 says and loses no outcome. Only what Running Man made is ever removed. No secret reaches a log, a command line or a saved file. A written inventory shows each of these behaviours, the test that proves it today and the test that proves it in the new engine.

**Why this priority**: The rewrite changes every line of the worker. The only protection against losing a behaviour nobody remembers is to list them all and cover each one.

**Independent Test**: Run the automated suites: every row of the behaviour inventory names a passing test of the new engine or an approved documented change; the protocol fixtures pass against the server and against the new engine; the end-to-end suite runs the real server with the real new engine and a stand-in container engine through launch, stop, retire, decline, reconcile and adoption.

**Acceptance Scenarios**:

1. **Given** the behaviour inventory, **When** it is checked, **Then** every row names its source in 002–004, the old worker's test, and a passing test of the new engine — or is marked as a documented change with its reason — and no row is empty.
2. **Given** a fixture of the worker protocol, **When** the server's tests and the new engine's tests run, **Then** both use the same file, and changing a message on one side only makes one of them fail.
3. **Given** a `start` for a runner, **When** the new engine handles it, **Then** it measures, claims, starts exactly one container from the verified image with the launch configuration only in that container's environment, reports, and cleans up — the same commands, in the same order, as the old worker.
4. **Given** a local maximum of 2 and a third `start`, **When** it arrives, **Then** it is declined before any claim, as in 003.
5. **Given** the machine wakes from sleep, the server restarts, the container engine restarts, or the engine itself is killed while a job runs, **When** contact returns, **Then** the new engine does what 004 specifies for that case, including keeping and watching a container that survived.
6. **Given** any command the new engine runs, any line it logs, any file it writes and any message it sends to the interface, **When** they are inspected, **Then** none contains the machine's credential or a launch configuration.
7. **Given** a stop request while a container-engine command is under way and no runner is active, **When** it arrives, **Then** the engine ends within 5 seconds (a documented change: today it can wait for that command).

---

### User Story 3 - The menu bar says what this machine is doing (Priority: P1)

The owner glances at the menu bar. A shape and, in the menu, a short sentence say which of a few states the machine is in: out of contact; idle; busy; draining; held; needs you. When a job arrives the item changes to busy, and back when it ends. The menu's first lines say the same in words, with how many runners and jobs there are and since when. Below them: pause or resume this machine, open the dashboard, open the window, quit.

**Why this priority**: This is the reason for the feature. Without it the app is the old worker with an icon.

**Independent Test**: With the pool started at capacity 1, dispatch a job. Confirm the menu bar item shows idle, then busy within 15 seconds of the job starting, then idle again within 15 seconds of the job's runner ending; that the menu's words agree at each step; and that each state can be told from the others in a greyscale screenshot and by a screen reader.

**Acceptance Scenarios**:

1. **Given** the machine is in contact with runners waiting and no job, **When** the owner looks, **Then** the item shows *idle* and the menu says so with the number of runners.
2. **Given** a job starts on a runner of this machine, **When** 15 seconds have passed, **Then** the item shows *busy* and the menu names how many jobs are running; when the last job's runner has ended, it leaves *busy* within 15 seconds.
3. **Given** the server cannot be reached, **When** the engine has failed to reach it, **Then** the item shows *out of contact* with the time of last contact, and nothing is shown as current that was only last known.
4. **Given** the machine is paused or the pool is drained while runners or jobs remain, **When** the owner looks, **Then** the item shows *draining* and the menu says who asked (this machine, the dashboard, or both); once nothing remains it shows *held*.
5. **Given** something only a person can fix — not paired, the credential refused or unreadable, the container engine not answering, a failed check, a hold on the pool, versions that cannot work together — **When** the owner looks, **Then** the item shows *needs you* and the menu lists every such reason with what to do.
6. **Given** the engine is not running, **When** the owner looks, **Then** the item shows *worker not running*, distinct from every other state, and the menu offers to start it.
7. **Given** a light menu bar, a dark one, and a second display, **When** the item is shown, **Then** it is legible on each and present on each display's menu bar as the system provides.
8. **Given** a screen reader, **When** the item has focus, **Then** it speaks the state in words.
9. **Given** the app is running, **When** the owner looks at the Dock and the application switcher, **Then** the app has no Dock icon.

---

### User Story 4 - The interface can fail, quit or be absent without touching a job (Priority: P1)

A job is running. The owner closes the window: nothing changes. The interface crashes, or is killed, or is quit: the job continues, the runner is not removed, the engine keeps reporting. On a Mac reached over a remote shell with nobody at the screen, the same engine pairs, runs, reports status and changes the limit from the command line, with the commands and exit codes scripts already use.

**Why this priority**: The interface is new code on a toolkit not yet proven on this platform. If it could take a job down with it, the app would be less dependable than the program it replaces.

**Independent Test**: Start a ten-minute job. Close the window; kill the interface process ten times, reopening it between; quit it choosing "menu bar item only". Confirm the job succeeds on its first attempt, the same container ran throughout, and the engine's process was the same one from start to end. Separately, over a remote shell with no interface running, run every command of 0.4.0's command line and confirm the same exit codes.

**Acceptance Scenarios**:

1. **Given** a running job, **When** the window is closed, **Then** the menu bar item stays, the engine and the job are unaffected.
2. **Given** a running job, **When** the interface process is killed, **Then** the engine is still running, the container is still running, no report of an exit is sent, and the job completes.
3. **Given** the interface was killed, **When** it is started again, **Then** it shows the current state within 5 seconds, including the job that never stopped.
4. **Given** runners or jobs are present, **When** the owner chooses Quit, **Then** a question appears first that states how many runners and running jobs there are and what each choice does to them; nothing is stopped before an answer.
5. **Given** the owner chooses to quit the menu bar item only, **When** it quits, **Then** the engine continues; **Given** the owner chooses to stop the worker and quit, **Then** the runners are removed and reported first, as stopping the service does today.
6. **Given** a machine with no graphical session, **When** `pair`, `check`, `run`, `status`, `limit`, `service …`, `cleanup` and `unpair` are used, **Then** each behaves and exits as 0.4.0's contract says.
7. **Given** the interface is open, **When** the limit is changed from the command line, or the machine is paused from it, **Then** the interface shows the change within 5 seconds, and the reverse.
8. **Given** an interface and an engine of different versions, **When** they connect, **Then** the interface says so and offers only what is safe.

---

### User Story 5 - A small window for everything that needed a terminal (Priority: P2)

The owner opens the window from the menu. It shows whether the machine is paired and with what, and lets them pair or unpair. It shows the local maximum and lets them change it. It runs the checks and shows, for each, what was measured. It lists the runners that exist now and the job each is running, and the last runners that ended and how. It has one switch for starting at login, and the end of the log.

**Why this priority**: The menu covers the daily glance; the window covers the occasional tasks. The command line remains for all of them, so this is convenience, not capability.

**Independent Test**: Using only the window: change the local maximum from 1 to 2 and confirm the dashboard shows 2 within 30 seconds; run the checks and compare each line with the output of `check` in a terminal; watch a job appear under current runners with its link and then under recent outcomes; turn start at login off and on and confirm with `service status`.

**Acceptance Scenarios**:

1. **Given** a paired machine, **When** the window opens, **Then** it shows the server's address, the machine's identity, where the credential is kept, the last contact, the last reconciliation and how many outcomes are waiting — and never the credential.
2. **Given** an unpaired machine, **When** the owner pastes a pairing code and confirms, **Then** the machine is paired under the same rules as `pair` (a plaintext address is refused; a private certificate can be chosen), and the code is neither stored nor logged.
3. **Given** the window, **When** the owner sets the local maximum to a number from 1 to 8, **Then** it takes effect without a restart, stops no running job, and the dashboard agrees within 30 seconds.
4. **Given** the latest measurement says runners on this machine can reach each other, or there is none, **When** the local maximum is or is being set above 1, **Then** the window warns in the same words the command line and the dashboard use, and the change is still made.
5. **Given** the owner asks for the checks, **When** they finish, **Then** each check is listed with pass, fail or skipped, what was measured, and the refusal code if any, followed by the isolation measurement; no server was contacted.
6. **Given** runners exist, **When** the window shows them, **Then** each has its name, its state and since when, and its job — the run it belongs to and a link — when the server has said which; a job measured on the machine but not yet identified by the server is shown as running, job not yet known.
7. **Given** runners have ended, **When** the window shows recent outcomes, **Then** the last 50 are listed with when they started and ended, how they ended, and whether cleanup completed, and the list survives a restart.
8. **Given** the start-at-login switch, **When** it is turned on or off, **Then** both the engine and the menu bar item start, or do not start, at the next login, and no administrator password is needed.
9. **Given** the log section, **When** it is opened, **Then** it shows the last lines of the engine's log and where the file is.
10. **Given** any control in the window, **When** it is reached by keyboard or screen reader, **Then** it can be operated and has a spoken name.

---

### User Story 6 - Pause here and Drain there never disagree silently (Priority: P2)

The owner pauses this machine from the menu because they need it for something else. Nothing new starts; idle runners go; a running job finishes. The dashboard shows that the machine is paused by its owner, since when, and that this is why nothing is starting — separately from its own Drain. Later the operator drains the pool on the dashboard as well. The menu now says both. The owner resumes: the menu says the pause is lifted and that the pool is still drained from the dashboard.

**Why this priority**: Two people with two switches for nearly the same thing is the classic way for a system to say "running" on one screen and "stopped" on another.

**Independent Test**: Go through all four combinations of paused and drained, in contact and out. In each, read the effective state from the menu, from `status` and from the dashboard and confirm all three say the same thing and name the same cause; confirm that resuming on one side leaves the other set and says so.

**Acceptance Scenarios**:

1. **Given** an idle runner and a busy one, **When** the owner pauses this machine, **Then** nothing new is started, the idle runner is retired, the busy one finishes its job and is not replaced.
2. **Given** this machine is paused, **When** the dashboard is read, **Then** it shows the machine as paused by its owner with the time, shows its own desired state unchanged, and gives the pause as the reason nothing is starting.
3. **Given** this machine is paused and the pool is drained, **When** the owner resumes on the machine, **Then** the pause is cleared, the drain is not, and the menu says the pool is still drained from the dashboard.
4. **Given** this machine is paused and the pool is drained, **When** the operator resumes on the dashboard, **Then** the drain is cleared, the pause is not, nothing starts, and the dashboard says why.
5. **Given** the machine is out of contact, **When** the owner pauses, **Then** the pause takes effect on the machine at once, is shown as not yet confirmed by the server, and is in force before anything is started after contact returns.
6. **Given** a paused machine, **When** the engine, the interface or the whole machine restarts, **Then** it is still paused.
7. **Given** a server that does not know about pausing, **When** the owner asks to pause, **Then** the request is refused with the reason and the advice to use Drain on the dashboard; nothing is shown as paused.

---

### User Story 7 - An app that installs like any other Mac app (Priority: P2)

A person downloads the release, opens it, drags the app to Applications and starts it. macOS opens it without a warning that needs overriding. The version is visible in the window, in the menu and from the command line. There is no updater: a new version is installed the same way.

Where the project's Apple signing credentials do not exist yet, the release says so plainly, lists what its owner must do, and offers a way to use the app that does not involve weakening the Mac's security.

**Why this priority**: Without it the app cannot be given to anyone else. It does not block proving the app on the owner's own Mac.

**Independent Test**: With signing credentials configured: download the published artefact in a browser on a Mac with default security settings, install and open it, and confirm no override was needed and that the system's own verification reports it as signed by the developer and notarized. Without them: confirm the artefacts are named as unsigned, that the release notes carry the owner's checklist, and that no document tells the reader to remove a quarantine mark or change a security setting.

**Acceptance Scenarios**:

1. **Given** a signed release, **When** it is downloaded with a browser and opened on a Mac with default settings, **Then** it opens after at most the system's standard first-open confirmation, with no override.
2. **Given** a signed release, **When** the system's verification tools are run on the app and on the downloaded file, **Then** they report a valid developer signature, the hardened runtime and an attached notarization ticket.
3. **Given** the app, **When** the owner looks for its version, **Then** the same version is shown in the window, in the menu, in the system's file information and by `--version`.
4. **Given** no signing credentials are configured, **When** a release is made, **Then** it completes, every Mac artefact is marked unsigned in its name and in the notes, and the notes list what the owner must supply.
5. **Given** the project's documentation, **When** it is searched, **Then** it contains no instruction to remove a quarantine mark, bypass Gatekeeper or lower a security setting.
6. **Given** the app is running, **When** its network activity is observed, **Then** it contacts only the paired Running Man server (and what the container engine itself contacts); it does not look for updates.
7. **Given** the app is opened from the download location rather than from Applications, **When** the owner turns on start at login, **Then** it is refused with the instruction to move the app first.

---

### User Story 8 - Windows is prepared for, and no more (Priority: P3)

A contributor adds a Windows machine later. They find that credential storage, start at login, wake detection, the tray and container-engine discovery each have one small interface with a macOS implementation and a Windows one, that the app already builds on Windows, and that its unit tests already run there on every change. What the Windows build cannot do yet — run a job — it says clearly.

**Why this priority**: It costs little now and a great deal later. It delivers nothing to a user today.

**Independent Test**: The automated checks build the engine and the interface for Windows and run their unit tests on a Windows machine on every change; a check fails if operating-system-specific code appears outside the designated places; on Windows `run` and `pair` exit with the refusal code and one sentence.

**Acceptance Scenarios**:

1. **Given** a change to the app, **When** the automated checks run, **Then** the app is built for Windows and its unit tests pass on Windows.
2. **Given** the source, **When** it is searched, **Then** code specific to one operating system appears only behind the five named interfaces and in the packaging.
3. **Given** the Windows build, **When** `run` or `pair` is used, **Then** it refuses, says that running jobs on Windows is not supported in this release, and starts or pairs nothing.
4. **Given** the server, **When** a Windows machine is considered, **Then** nothing in this feature lets the server offer it work.

---

### User Story 9 - Find out on a real Mac before building, and prove it on one afterwards (Priority: P1)

Before the interface is built, somebody with a Mac runs a short evaluation of the chosen libraries as a menu bar app and of each assumption about macOS this design rests on, and records what they saw. The plan changes if the answers are bad. After it is built, the acceptance checks of the source prompt are carried out on a real Mac, with redacted evidence. Until then every live line says pending.

**Why this priority**: Nothing about macOS could be observed where this feature was specified. A design that was never checked against the platform is a guess, and the MVP's rule is that guesses are labelled.

**Independent Test**: The evaluation record exists with a result for every item and a decision; no interface task was started before it. The qualification report has a line for every acceptance check, each marked live or simulated, each live line pending or carrying a dated result, and the evidence folder passes the credential scan.

**Acceptance Scenarios**:

1. **Given** an item of the evaluation has no recorded decision, **When** work that depends on that item is about to begin, **Then** it does not.
2. **Given** the evaluation finds the menu bar part unfit, **When** the decision is recorded, **Then** the platform's own menu is used for the menu bar item and the chosen toolkit kept for the window, and the record says why.
3. **Given** the evaluation finds that the new engine cannot read the existing credential without a question, or that old and new workers do not exclude each other on macOS, **When** it is recorded, **Then** the design of that part is changed before it is built.
4. **Given** the app is built, **When** the acceptance checks are run on a real Mac, **Then** each is recorded with the date, what was expected, what was seen and redacted evidence.
5. **Given** a parity check (two runners; sleep; recovery), **When** it is run, **Then** it is run with the old worker and with the new on the same Mac and the two results are recorded side by side.
6. **Given** any saved evidence, **When** the credential scan runs, **Then** it finds nothing.
7. **Given** a live check has not been run, **When** the report is read, **Then** it says pending, and no simulated result stands in for it.

---

### Edge Cases

- The interface starts while the old worker is the one running: it shows the machine's state as far as it can read it without the engine, says an older worker is running, and offers the take-over; it starts no engine of its own.
- The app is moved or deleted after start at login was turned on: the next login starts nothing; `service status` and the interface (if it can run) say the program is no longer where the service expects it.
- The login keychain is locked (a remote shell, or before unlocking): the engine says the credential cannot be read and why, as today; the interface shows *needs you* with that reason; nothing falls back to a file by itself.
- Two people logged in to the same Mac: each account has its own state and its own engine, as today; the single-worker rule is per account, as today, and the documentation says running two is unsupported.
- The window is open on a display that is then disconnected: it must reappear on a remaining display when opened again.
- The Mac sleeps with the window open: after waking the window and the menu bar item are usable and show state no older than 15 seconds once the engine has reported.
- The menu bar is full or the item is hidden by the system or a third-party tool: the engine is unaffected, and `status` gives the same information.
- The owner pauses while a `start` is being checked: the launch is abandoned before it is claimed, as a lowered limit is today.
- The owner pauses, then lowers the local maximum, then resumes: the lower maximum applies.
- Quit with "stop the worker" is chosen while a reconciliation is in progress: the stop waits for nothing more than the engine's own orderly stop, and the dialog has already said what happens to the runners.
- The engine is replaced by a new version while a job is running (the app is updated by hand): replacing the app's files does not stop the engine that is running; the change takes effect when the engine is next started, and the documentation says to pause and wait first.
- The take-over is started while the old worker is in the middle of delivering an outcome: the outcome is either delivered by the old worker or still in the journal for the new one; never lost, and a repeat is harmless (004 guarantee 11).
- Rollback when the old worker's program is no longer where it was: refused with the path that was expected; nothing is changed.
- The interface and the command line change the limit at the same moment: one value wins and both show it.
- A message arrives on the local control channel from another user account, or malformed, or too large: refused; the engine continues.
- The server is older than this feature: everything works except pause (US6 scenario 7) and the states that need the server's summary, which are shown as "not available from this server version" rather than guessed.
- A 0.4.0 worker talks to the server of this feature: it works exactly as before.
- The release is built without credentials and later re-issued signed: the version shown is the same and the artefact names differ, so nobody mistakes one for the other.
- The evaluation is run on one version of macOS only: the record names it, and other versions stay unverified.

## Requirements *(mandatory)*

### Functional Requirements

**Scope and constraints**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on Hola. Nothing in the app, its packaging, its tests or its documentation may require Hola.
- **FR-002**: The hard rules of 002–004 MUST continue to hold: the server never contacts a container engine and only the machine's engine runs containers; long-lived GitHub credentials stay on the server; a launch configuration is never stored, logged or placed on a command line; operating system and architecture are established by measurement and re-evaluated by the server, never taken from a name or a label.
- **FR-003**: The server and its dashboard MUST stay as they are except for exactly these additions, each of which leaves a 0.4.0 worker working unchanged: (a) the server learns from the machine that its owner has paused it and treats that as it treats a drain, without altering the saved desired state or capacity; (b) the server gives the machine a short summary of its own pool — desired state, whether it is draining, any hold with its message, the capacity, and the job each of this machine's runners is running; (c) the dashboard shows that the machine is paused by its owner, since when, and that this is why nothing starts; (d) the server's tests run against the shared protocol fixtures.
- **FR-004**: This release MUST keep the scope of 004: one operator, one trusted private repository, one paired machine, one runner pool, one to eight runners at once. Jobs MUST remain Linux ARM64 containers on an Apple Silicon Mac. Every runner MUST still run at most one job and never be reused.

**The engine and the interface**

- **FR-005**: The worker MUST consist of an **engine** — everything that talks to the server, measures the machine, runs and removes containers, and keeps state — and an **interface** — the menu bar item and the window. The interface MUST contain none of the engine's logic and MUST do everything through the engine.
- **FR-006**: The engine MUST keep working, and every runner and job MUST be undisturbed, when the interface crashes, stops responding, is killed, is quit, or has never been started. No container may be removed and no outcome reported as a consequence of anything that happens to the interface, other than the owner's explicit choice to stop the worker (FR-021).
- **FR-007**: The engine MUST be fully usable on a machine with no graphical session: installing it, pairing, checking, running, reading status, changing the limit, pausing, the login service, cleanup and unpairing MUST all work from a remote shell and MUST NOT require the interface to be installed or running.
- **FR-008**: The plan MUST state whether the engine and the interface are one process or two, with the reasons, and the choice MUST satisfy FR-006 and FR-007 by test.
- **FR-009**: When the engine is not running, the interface MUST say so as a state of its own (FR-013), MUST offer to start it, and MUST show anything it still displays as last known, with its time.
- **FR-010**: The interface and the engine MUST establish that they can work together before the interface offers any action. When they cannot, the interface MUST say which is older and offer only reading the state and quitting.
- **FR-011**: The local channel between interface and engine MUST be usable only by the same user account on the same machine and MUST refuse anything else. It MUST never carry the machine's credential or a launch configuration. A pairing code passes through it once, on its way to the server, and MUST NOT be stored or logged by either side.
- **FR-012**: The interface MUST never hold, receive or display the machine's credential or a launch configuration.

**The menu bar item**

- **FR-013**: The menu bar item MUST show exactly one of these states at a time:

  | State | Shown when |
  | --- | --- |
  | **worker not running** | The interface cannot reach an engine on this machine |
  | **needs you** | Something only a person can put right: the machine is not paired; the server refuses its credential; the credential cannot be read; the container engine is missing or has not answered for two minutes; the latest checks failed; the pool is held until someone acts (004); the worker and the server cannot work together; the service stopped itself and said why |
  | **out of contact** | Paired, and the server cannot be reached at present |
  | **starting** | The engine has started, or contact has just returned, and it has not yet finished reconciling with the server |
  | **draining** | This machine is paused, or the pool is drained from the dashboard, or both, and runners or jobs are still present |
  | **held** | This machine is paused, or the pool is drained from the dashboard, or both, and nothing is left running |
  | **busy** | In contact, taking work, and at least one job is running on this machine |
  | **idle** | In contact, taking work, and no job is running |

  When several apply, the one highest in this table is shown.
- **FR-014**: Each state MUST be distinguishable from every other by the shape of the item and by words — the first line of the menu and the item's name for assistive technology — and MUST NOT depend on colour. The item MUST be legible on a light and on a dark menu bar and on every display on which the system shows the menu bar.
- **FR-015**: The menu MUST state, in words: the state and since when; the number of runners on this machine and how many are running a job; for *draining* and *held*, who asked (this machine, the dashboard, or both); for *needs you*, every reason that applies, each with what to do; for *out of contact*, the time of last contact.
- **FR-016**: The state MUST be computed by the engine, by one rule, and be the same wherever it is read — the menu bar item, the window and the command line's status. Whether a job is running on this machine MUST be measured on the machine. What only the server knows (drained, held, which job) MUST come from the server's summary (FR-003 b) and MUST be shown with its time when the machine is out of contact, never as current.
- **FR-017**: While the engine is running, a change it can measure itself (a job starting or ending, a runner appearing or going, pausing, the limit, loss of contact) MUST reach the menu bar item within 15 seconds. A change only the server knows MUST reach it within 30 seconds while in contact.
- **FR-018**: The menu MUST offer, in this order after the status lines: **Pause this machine** or **Resume this machine** (whichever applies); **Open dashboard**; **Open window**; **Quit**. Open dashboard opens the paired server's address in the default browser and is unavailable when not paired.
- **FR-019**: The app MUST NOT show a Dock icon. Opening the window from the menu MUST bring it to the front.
- **FR-020**: Closing the window MUST leave the menu bar item, the engine and every job as they were.
- **FR-021**: **Quit** MUST ask before doing anything whenever an engine is running. The question MUST state how many runners are on this machine and how many are running a job, and offer: quitting the menu bar item only (the engine, the runners and the jobs continue — the default choice); or stopping this machine's worker and quitting (every runner is removed and reported first; a running job is cancelled and shown as interrupted; the count is named). It MUST say that pausing first lets running jobs finish. Nothing may be stopped before the owner answers, and dismissing the question changes nothing.

**Pause and Drain**

- **FR-022**: The machine's owner MUST be able to **pause** and **resume** this machine from the menu, the window and the command line. While paused, the engine MUST start no new runner whatever it is asked; idle runners MUST be retired in the way 003 retires them for a drain (registration withdrawn first, a job that has started is never cut short); a running job MUST finish; nothing is replaced.
- **FR-023**: Pause MUST be set and cleared only on the machine. Nothing the server sends may set or clear it. Drain and Resume on the dashboard (003) are unchanged and nothing on the machine may set or clear them.
- **FR-024**: The machine takes work only while it is not paused **and** the pool is not drained. The menu, the window, the command line's status and the dashboard MUST each show both switches — whether set, by whom, since when — and MUST give the same effective state. Clearing one while the other is set MUST say that the other is still in force.
- **FR-025**: Pause MUST survive a restart of the engine, of the interface and of the machine, an upgrade, and a loss of contact.
- **FR-026**: The engine MUST tell the server that it is paused at every contact, and the server MUST confirm that it has taken note. From the moment of pausing the engine itself starts nothing, so the pause is in force on the machine before the server knows. Until the server has confirmed, the machine MUST show the pause as not yet confirmed by the server. A pause set while out of contact MUST be in force before anything is started after contact returns.
- **FR-027**: Pausing MUST NOT change the desired state or the capacity saved on the server, MUST NOT count as a launch failure and MUST NOT cause a hold. Resuming MUST restore exactly the behaviour there was before, subject to the dashboard's own switch.
- **FR-028**: When the server cannot take note of a pause (it is older than this feature), a request to pause MUST be refused with that reason and the advice to drain from the dashboard, and the machine MUST NOT be shown as paused.
- **FR-029**: The automated tests MUST cover every combination of paused and drained, in contact and out of contact, and show that the effective state read on the machine and on the server is the same in each.

**The window**

- **FR-030**: The window MUST show the pairing: whether paired, the server's address, the machine's identity as the server knows it, where the credential is kept, the last contact, the last reconciliation and its cause, and how many outcomes are waiting to be sent. It MUST let the owner pair — by pasting a pairing code, optionally choosing a private certificate and optionally allowing a plaintext loopback address, under exactly the rules of `pair` — and unpair, after a confirmation that says what unpairing leaves behind.
- **FR-031**: The window MUST show the local maximum and let the owner set it to a whole number from 1 to 8, with the effect 003 specifies: no restart, no running job stopped, nothing above the new number started. The dashboard MUST agree within 30 seconds while in contact.
- **FR-032**: Where the latest measurement on this machine shows that runners can reach each other, could not be made, or was never made, and the local maximum is or is being set above 1, the window MUST warn with the sentences the command line and the dashboard already use. It MUST NOT prevent or delay the change. A measurement made with a different container engine than the one now in use MUST be shown as not valid for this engine and MUST be made again with the next checks.
- **FR-033**: The window MUST run the checks on request and show, for each: its name, whether it passed, failed or was skipped, what was measured, and the refusal code if any; then the isolation measurement and its time. Running them MUST contact no server, exactly as `check` does not.
- **FR-034**: The window MUST list the runners now on this machine: name, state (starting, idle, busy, stopping), since when, and its job — the run it belongs to, with a link — when the server has given it. A job the machine measures but the server has not yet identified MUST be shown as running, job not yet known. (The server records a job's run, identifier and link, not a title; nothing is added to the server to obtain one.)
- **FR-035**: The window MUST list the last 50 runners that ended on this machine: name, when started, when ended, how it ended (the runner's exit code; stopped; retired; removed at reconciliation; could not be started and why), whether cleanup completed, and the job's run and link when known. The list MUST survive restarts, MUST be kept only on the machine, and MUST contain no credential and no launch configuration.
- **FR-036**: The window MUST offer one control for starting at login that covers both the engine and the menu bar item, show the state of each, need no administrator rights, and refuse with the reason when the app is not installed in a place that will still exist at the next login.
- **FR-037**: The window MUST show the last lines of the engine's log, a way to refresh them, and where the log file is. The log is scrubbed as in 004.
- **FR-038**: The version of the app MUST be visible in the window, in the menu and from the command line, and MUST be the same in each and in the system's information about the app. The window MUST show the server's version when known and flag a difference, as the dashboard does (004 FR-047).
- **FR-039**: Every control in the window and every item in the menu MUST be operable from the keyboard and MUST have a name for assistive technology.

**The command line**

- **FR-040**: The command line MUST keep its name and every command, option, output rule and exit code of 0.4.0 (`pair`, `check`, `run`, `status`, `limit`, `service install | uninstall | start | stop | status | logs`, `cleanup`, `unpair`, `--version`, `--help`) with the same meaning.
- **FR-041**: The command line MUST gain, and nothing else: `pause` and `resume`; a machine-readable form of `status`; a way to give `pair` its code without placing it on a command line; the take-over and rollback commands (FR-055, FR-056). `--version` MAY print more than the bare version provided its first line is the version.
- **FR-042**: Every difference between this command line and 0.4.0's that a script or a person could observe MUST be listed in one table in this feature's documents before release. A difference not in that table is a defect.
- **FR-043**: The command line, the menu and the window act on the same engine. A change made through one MUST be visible through the others within 5 seconds.

**Preserving behaviour**

- **FR-044**: The project MUST keep a **behaviour inventory**: every behaviour of the 0.4.0 worker, each with its source in 002–004, the old worker's test that covers it, and the new engine's test that covers it. It MUST be built from the old worker's code and tests. An automated check MUST fail while any row has neither a passing test of the new engine nor an entry as a documented change with its reason.
- **FR-045**: The new engine MUST behave as 002, 003 and 004 specify in every respect this spec does not explicitly change — in particular: one job per runner and no reuse; measurement of host, engine, image and runner program before every launch and at every reconnect, with the server deciding; the local maximum enforced on the machine whatever the server asks; drain, retirement and resume; reconciliation at start, after sleep, after contact returns, when the container engine stops or returns, and on request; keeping and watching containers that survived; the journal of undelivered outcomes; unlimited, bounded-interval retries; removal only of items carrying Running Man's mark, found by that mark and removed by identifier. Where 002–004 and this spec do not differ, they govern.
- **FR-046**: The new engine MUST run only the external commands that 002–004's contracts allow the worker to run, with the same arguments, and MUST add none except those this feature's contracts list.
- **FR-047**: The machine's credential and every launch configuration MUST never appear in a log, on a command line, in a saved file (the credential only in the Keychain, or in the private file when the owner chose that at pairing), in a message to the interface, in a crash report, or in saved evidence. The automated tests MUST cover each of these places.
- **FR-048**: Three known shortcomings of the 0.4.0 worker MUST be corrected in the new engine and listed as documented changes: a stop request no longer waits for a container-engine command that is under way when no runner is active (issue #36); the isolation measurement is made again when the container engine changes (issue #37, FR-032); and leftovers of an isolation measurement that was cut short are removed when the engine starts, not only before the next measurement (issue #38).

**The protocol as fixtures**

- **FR-049**: The worker protocol MUST be captured as fixtures: for every endpoint, every request and response shape, every error answer and every limit that 002–004's contracts define, and for the additions of FR-003. They MUST come from one source, so that there is one place to change a message.
- **FR-050**: The server's automated tests and the new engine's automated tests MUST both run against those same fixture files. A change to a message on one side only MUST make the automated checks fail.
- **FR-051**: Decisions that both sides compute — the verification verdict, the isolation judgement, the credential scrubber, the retry interval, which image references, runner names and server addresses are acceptable, how the container engine's listings are read, and whether a job is executing — MUST be covered by shared cases with expected results that both languages run.
- **FR-052**: The automated checks MUST include an end-to-end suite in which the real server and the real new engine, with a stand-in for the container engine, go through pairing, checks, a launch to completion, stop, retirement, declining at the limit, pause, reconciliation and adoption. It MUST need no Mac.

**Upgrade, one worker, and the way back**

- **FR-053**: Replacing the old worker with the app on a paired machine MUST keep, without any action by the owner beyond confirming: the pairing and the machine's identity on the server; the credential, in the same place; the local maximum; every undelivered outcome; the latest isolation measurement; and the private certificate setting. It MUST NOT need a pairing code.
- **FR-054**: Reading the existing credential after the upgrade MUST NOT cause a permission question and MUST NOT need a password. If the evaluation (FR-070) finds that it would, this part of the design MUST be changed before it is built.
- **FR-055**: The app MUST provide a **take-over**, from the window and as a command: it detects the old worker's login service, states what will be kept and what will change, refuses while a job is running on this machine unless explicitly overridden — then naming the job that will be interrupted — stops the old worker, installs the new engine as the login service, and records what is needed to go back.
- **FR-056**: The app MUST provide a **rollback** command that restores the old worker as the login service under the same pairing, with the same refusal while a job is running, and that stops to say so when this machine is paused, because the old worker cannot honour a pause. Rollback MUST be covered by automated tests and by a live check.
- **FR-057**: At most one worker — old or new — may run for one user account on one machine at any time. Old and new MUST exclude each other by a means both already honour. The one refused MUST exit with the refusal code, say which is running, and change nothing.
- **FR-058**: For as long as the old worker is supported (FR-059), the new engine MUST NOT change the format of any file the old worker reads, and MUST keep anything new in files the old worker does not know. The automated tests MUST show that state written by each is read correctly by the other.
- **FR-059**: The old worker MUST remain in the repository, published with each release and documented, until this feature's qualification report says the new worker is qualified. Its removal is separate, tracked work and MUST NOT happen before the behaviour inventory is complete (FR-044) and the live qualification has passed.

**One operating system at a time**

- **FR-060**: Everything specific to one operating system MUST sit behind a small interface, one each for: credential storage; start at login; wake detection; the tray (the menu bar item and its menu); and container-engine discovery. No other part of the app may depend on which operating system it runs on. An automated check MUST enforce this.
- **FR-061**: The app MUST build for Windows, and its unit tests MUST run on Windows, in the automated checks on every change. The Windows implementations of the five interfaces MAY be limited to what those tests need.
- **FR-062**: This feature MUST NOT run jobs on Windows and MUST NOT let the server offer work to a Windows machine. On Windows, `run` — and `pair`, so that no Windows machine becomes a host — MUST refuse with one sentence and the refusal code.

**Packaging**

- **FR-063**: The app MUST be delivered as one installable Mac application containing the engine and the interface, installed by dragging it to Applications, with its version in the system's information about it.
- **FR-064**: Release artefacts for the Mac MUST be signed with the project's Developer ID, use the hardened runtime, be notarized by Apple and carry the notarization ticket where the format allows. The release process MUST verify this and MUST fail if credentials are configured and verification does not pass.
- **FR-065**: When signing credentials are not configured, the release process MUST still complete, MUST mark every Mac artefact as unsigned in its file name and in the release notes, and MUST publish what the owner has to supply.
- **FR-066**: No document or message of the project may instruct anyone to remove a quarantine mark, to override or disable Gatekeeper, or to lower any macOS security setting. The existing instruction of that kind in the worker's guide MUST be removed. An automated check MUST enforce this.
- **FR-067**: The engine and its command line MUST also be published by themselves for machines without a screen, signed and notarized in the same way.
- **FR-068**: A checksum MUST be published for every release artefact.
- **FR-069**: The app MUST NOT update itself, MUST NOT look for updates, and MUST NOT contact any address other than the paired server's. A new version is installed as the first one was.

**Evaluate before building**

- **FR-070**: Before any part of the interface is built, an evaluation MUST be carried out on a real Mac and recorded, covering for the chosen libraries as a menu bar app: no Dock icon; behaviour across sleep and wake; legibility on light and dark menu bars; behaviour with several displays; accessibility of the menu bar item, the menu and the window; and what the app uses when idle with the window closed and with it open (processor, wake-ups and memory). It MUST also cover every other assumption about macOS that this design rests on: that the new engine reads the existing credential without a question; that old and new workers exclude each other; that the login service keeps a job's container alive when the engine is replaced or killed; and that the engine notices a wake.
- **FR-071**: The evaluation MUST end in a recorded decision for each item. If the menu bar part is a poor fit for the chosen toolkit, the platform's own menu MUST be used there and the toolkit kept for the window. The choice of libraries and the reasons MUST be recorded.
- **FR-072**: No work that depends on an evaluated item — the menu bar item, the window, reading the credential, the lock between old and new, the login service and the take-over, noticing a wake, packaging for release — may begin before that item is recorded with a decision to go ahead. The plan MUST say which work depends on which item. Work that depends on none of them (the protocol fixtures, the engine's logic, the server's additions, interface logic that draws nothing) may proceed.

**Acceptance and evidence**

- **FR-073**: The project MUST define acceptance checks carried out on a real Mac: an existing paired machine upgrades without pairing again; the menu bar item follows a job from idle to busy and back; the limit is changed from the window and the dashboard agrees; closing the window and killing the interface do not disturb a running job; 003's two-runner test and 004's sleep and recovery checks give the same results with the new worker as with the old, each run with both on the same Mac; quitting states what happens to running jobs before anything is done; pause and drain agree in every combination; rollback; and no credential in any log, in the process list or in any saved file.
- **FR-074**: The project MUST keep a qualification report for this feature in which every check is one line marked **live** or **simulated**; every live line reads **PENDING** until it has been carried out; and no simulated result changes a live line. What was measured where the feature was designed (not on a Mac) MUST be listed separately and labelled as such.
- **FR-075**: Evidence MUST be saved redacted and MUST pass the project's credential scan before it is committed.
- **FR-076**: Work this feature defers MUST be recorded as tracked issues in the project's repository rather than as notes in the code: running jobs on Windows; a Linux desktop interface; automatic updates; changes to the dashboard beyond FR-003; removal of the old worker; and whatever the plan adds to this list.

### Key Entities

- **Engine**: The part of the worker that pairs, measures, launches, reports, recovers and cleans up. Has an identity for each run (004's session), a version, and a state it publishes.
- **Interface**: The menu bar item, its menu and the window. Holds no state of its own beyond what it is showing; can be absent.
- **Indicator**: The single state shown in the menu bar (FR-013), with its words, its time and its reasons. Computed by the engine.
- **Pause**: The machine owner's switch. Set or not, since when; whether the server has confirmed it. Kept on the machine.
- **Pool summary**: What the server tells the machine about its own pool: desired state, draining or not, a hold and its message, the capacity, and the job on each of this machine's runners. Has a time.
- **Runner (as seen on the machine)**: A container this engine started or adopted: its name, its state, since when, and its job when known.
- **Outcome**: The record of a runner that ended on this machine, kept locally for the owner to read (FR-035). Distinct from 004's journal entry, which is a message still owed to the server.
- **Behaviour inventory**: The list of everything the old worker does, with where each is specified and covered, old and new.
- **Protocol fixture**: One recorded exchange of the worker protocol, used by both the server's tests and the engine's.
- **Platform interface**: One of the five places where operating-system-specific behaviour lives.
- **Previous-worker record**: What the take-over wrote down so that rollback can put the old worker back.
- **Evaluation record**: What was observed on a real Mac before building, and the decisions taken.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A machine paired with the old worker is in contact under the new one within 5 minutes of the owner confirming the take-over, with zero pairing codes entered, zero permission questions answered, the same identity on the dashboard, the same local maximum, and 100% of previously undelivered outcomes delivered.
- **SC-002**: The menu bar item shows *busy* within 15 seconds of a job starting on this machine and leaves *busy* within 15 seconds of the last job's runner ending, in 10 out of 10 consecutive jobs.
- **SC-003**: A local maximum set in the window is shown by the dashboard within 30 seconds, in 10 out of 10 changes.
- **SC-004**: Across 10 kills of the interface, one quit of the menu bar item and 10 closings of the window during one job, the job succeeds on its first attempt, zero containers are removed, and the engine is the same process throughout.
- **SC-005**: 003's two-runner test and 004's sleep and recovery checks, each run with the old worker and with the new on the same Mac, give the same result line by line; any difference is listed and explained before the new worker is called qualified.
- **SC-006**: In 100% of quits with an engine running, the consequence for runners and jobs is displayed, with the correct counts, before any container is removed.
- **SC-007**: A search of every log, the process list sampled once a second during a launch, every file the app writes, a recording of the channel between interface and engine, and the saved evidence finds zero credentials and zero launch configurations.
- **SC-008**: In every one of the eight combinations of paused or not, drained or not, in contact or not, the machine and the dashboard report the same effective state within 30 seconds of contact, and there are zero cases in which one shows the machine as taking work while the other shows it as not.
- **SC-009**: 100% of the rows of the behaviour inventory name a passing test of the new engine or a documented change, before the old worker is removed.
- **SC-010**: 100% of protocol fixtures pass in the server's tests and in the engine's tests on every change, and a deliberate one-sided change to any one message is caught by the automated checks.
- **SC-011**: Every command, option and exit code in 0.4.0's command-line contract gives the same result with the new command line, apart from the differences in the published table, which has no omissions found in the live run.
- **SC-012**: With the window closed and no job running, the app as a whole uses on average less than 1% of one processor core over 10 minutes on the evaluation Mac; the measured figures, including wake-ups and memory, are recorded.
- **SC-013**: Each of the eight states of the menu bar item can be told from each other in a greyscale screenshot at normal size and is spoken in words by the system's screen reader.
- **SC-014**: A signed release downloaded with a browser opens on a Mac with default security settings with zero overrides, and the system's verification reports it signed and notarized.
- **SC-015**: Returning to the old worker takes one command and under 2 minutes, after which the machine is in contact under the same pairing.
- **SC-016**: The app builds and its unit tests pass on Windows on 100% of merged changes, and the check for operating-system-specific code outside the five interfaces finds none.
- **SC-017**: The project's documentation contains zero instructions to remove a quarantine mark, bypass Gatekeeper or lower a security setting.
- **SC-018**: The qualification report has a line for every acceptance check; every line is marked simulated or live; every live line not yet carried out reads PENDING.

## Assumptions

- The reader of this spec knows features 002, 003 and 004. Their documents are not repeated here; where this spec is silent they govern (FR-045).
- "Rust", "egui", "the Keychain", "Developer ID" and "notarized" are named because the source prompt makes them the subject of the request. Which libraries, which process model, file locations and the protocol between interface and engine are the plan's.
- The machine's owner and the dashboard's operator may be the same person; the spec treats them as two roles because they act in two places.
- The pool has runners whether or not a job is waiting (003), so *idle* normally means "runners ready, none busy". A machine in contact with no runner because the capacity is not yet filled is also *idle*.
- The server's summary of the pool (FR-003 b) may be up to one long-poll interval old; 30 seconds is taken as the bound for anything that depends on it.
- A job's run and link are not secrets, but they are private identifiers and are redacted in saved evidence as in 002–004.
- The local channel between interface and engine is protected from other accounts on the machine, not from other software running as the same user — the same boundary 004 sets for the credential.
- The login service remains per user and needs that user to be logged in, as in 004. Running with nobody logged in stays out of scope (issue #32).
- The app is installed per machine by copying it to Applications; installing for several users, device-management deployment and installer packages are not needed.
- The Apple Developer Program membership, the Developer ID certificate and the notarization credentials are the project owner's to obtain. The spec assumes they may be absent when the feature is first released.
- The evaluation and the live qualification are carried out by a person with an Apple Silicon Mac on a current macOS. Other macOS versions stay unverified until somebody records them.
- The version of the app, the engine and the server is one number, released together, as today.
- 005 (macOS jobs) is either built on the new engine after this feature, or — if it is built first on the old worker — its behaviours join the inventory and are ported with the rest. Either way this spec's requirements stand.
- **Where 004's documents describe the worker's command line, files and login service, they describe what this feature preserves; where they say "the worker" is one self-contained executable started by hand or by the service, this spec's engine is that executable, and the interface is new.**

## Out of Scope

- Running jobs on a Windows machine; any decision on Linux containers versus Windows jobs, x64 versus ARM64, or what the server may offer such a machine.
- A Linux desktop interface.
- Automatic updates, update checks and release channels.
- Changes to the dashboard beyond showing the local pause (FR-003 c); a dashboard control that pauses a machine remotely.
- macOS jobs and virtual machines (005).
- Removing the old worker from the repository and from releases (tracked separately, FR-059).
- Notifications (system notifications, sounds, badges) about jobs, lost contact or holds.
- Preventing or delaying sleep; any change to power settings (004).
- Running with no user logged in, system-wide installation, device-management deployment and installer packages.
- Distribution through the Mac App Store, and sandboxing the app.
- More than one paired server, more than one machine, more than one pool.
- Protecting the credential or the local channel from other software running as the same user.
- Localisation of the interface.
