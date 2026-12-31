# Feature Specification: Add and Update a Runner Host with One Command

**Feature Branch**: `claude/modest-rubin-z0lev0` (feature directory `009-host-setup`)

**Created**: 2026-12-27

**Status**: Draft

**Input**: User description (the spec queue row "Running Man — Fleet 01 — Add and update a runner host with one command", marked Ready on 2026-12-27): "In get2knowio/running-man, make adding a runner host and keeping it up to date a one-command job, so I can stand up several spare machines (old mini PCs, a Mac, a server) as a fleet without hand work on each. Today a Linux host needs the worker copied over, a pairing command, a hand-written systemd unit, limits and a runner image; and every upgrade is by hand on every host. Adding a host. In the dashboard, "Pair a runner host" shows one command for the kind of machine I choose (Linux or macOS). Run on the machine, it establishes the machine's operating system and architecture by measurement, fetches the matching worker for the server's version from the project's GitHub release (the command itself is a short script published with that release, never served by the Running Man server), verifies it against the release's published checksums before running anything, installs it, pairs it with the single-use code, checks the machine (container engine present and native, what it can offer), installs and starts the worker as a service that survives a reboot, and reports each step with a plain result. It refuses, with a useful reason and without leaving half an install behind, when the engine is missing, the architecture is unsupported, the checksum does not match, or the code is used or expired. The pairing code stays single-use and short-lived; the host credential is never printed, logged or put on a command line; nothing is fetched from the Running Man server except through the existing authenticated worker API. Running the command again on a paired machine repairs the install and never pairs twice. Provide the service on Linux as a managed `service install` (systemd), as the Mac already has, running as a dedicated service user that setup creates and adds to the docker group; say plainly that this is root-equivalent on that machine, so the host should be dedicated to runners, and leave rootless Docker out as a recorded follow-up. Give a matching one-command removal that drains, unpairs, stops the service and removes what was installed. Sensible defaults per host, set at pairing and changeable from the dashboard: name, deployment label, extra labels, maximum, and per-runner CPU and memory limits proposed from what the machine measured, never exceeding it. Keep one default runner image for the pool and let any host override it, verifying the image natively on each host as today. Updating hosts. The dashboard shows each host's worker version beside the server's and offers an update for one host or for all. An update is started by a signed-in operator, never silently, and there is no automatic mode: the worker stops taking new jobs, lets running jobs finish, fetches the worker for the server's version from the GitHub release, verifies its checksum, replaces itself, restarts and reports the new version. If the new worker does not start or cannot reach the server, the previous one is put back and the host says so. Updating all hosts goes one host at a time by default so the pool keeps serving. A host that cannot be updated this way (too old, no network to GitHub, service not managed) says why and what to run by hand. The server never pushes code to a host; the host fetches a published, checked release. Show the fleet. A compact view of every host: name, kind, architecture, what it offers, labels, capacity and what is running, contact, worker version, and anything that needs attention. Keep every existing rule per host: capacity, recovery, hold, drain, revoke. Accept when a fresh Linux x64 machine with a container engine becomes a serving host with one command and survives a reboot; the same holds for a Mac; a second run of the command changes nothing; a wrong checksum stops the install before anything runs; an update from the dashboard moves a busy host to the new version without interrupting its running job and a failed update rolls back; updating all leaves the pool serving throughout; and the removal command leaves no service, credential, runner or container behind. Capture redacted evidence and mark live checks pending until run. Write the steps, their order, their results and their refusals as one contract that the command line and the Rust worker app both follow, so the app can later do the same setup, update and removal from its window with the same behaviour. Leave Windows hosts, macOS job execution, choosing a host by load, and provisioning machines or operating systems out of this step."

**Owner's decisions** (2026-12-27, taken before this spec was written and relayed by the coordinating session; recorded in Clarifications and not re-opened here):

1. Install path: a script and the worker fetched from the project's GitHub release, the worker checked against the release's published checksums before it runs. Nothing executable is served by the Running Man server.
2. Updates: started by an operator only, for one host or all. No automatic mode.
3. Linux: a dedicated service user in the docker group, on a machine dedicated to runners. Rootless Docker is a follow-up issue.
4. Runner image: one default for the pool, with an override per host.
5. "This one-command host setup will be what the rust GUI does too when it's complete" — one contract (steps, order, results, refusals) for the command line and the Rust worker app.
6. The goal is several old mini PCs as Linux hosts, with nothing per-repository installed on a host.

**Owner's decisions, second round** (2026-12-27, after `main` had moved to 0.6.2 and after the owner had read research R14; recorded in Clarifications and not re-opened here):

7. A Mac after a restart: "After login is enough". There is no mode for a Mac that serves with nobody logged in; it is recorded as deferred.
8. Updates and the Rust worker app: "The server lays that it is time to update and where to update from, but the worker app is the one who fetches the update from the GitHub release and performs the install". The server relays no code.
9. Immutable releases: "Yes, after the workflow change".
10. What an update instruction carries: "Yes, version plus checksum".
11. Linux x64: `main` now publishes two x64 workers (0.6.1). They stay two; setup measures the processor and chooses.
12. The pairing code is never on a command line or in the process list (the design's choice, confirmed), and the one command must make four things impossible that a live report showed: pairing as the wrong user, having to pair again, a `check` that fails because the user is outside the engine's group, and `sudo` asked for inside the unprivileged service user's shell.
13. Numbering: feature 010 (several repositories) is built at the same time and takes 0.7.0 and stored-data change 9. Increment A here is 0.8.0 and has no stored-data change.

## Overview

Release 0.6.0 made Running Man a pool of hosts: any number of paired machines, each offering what it measured. Getting a machine *into* that pool is still hand work — copy a program over, check it, paste a pairing command, write a `systemd` unit, set a limit — and getting a new version onto each host is the same hand work again. With one Mac that was tolerable. With a shelf of old mini PCs it is not.

This feature makes three things one command each, and one view:

1. **Setup.** The dashboard shows one command for the kind of machine chosen. Run on the machine, it measures what the machine is, fetches the worker for the server's version from the project's GitHub release, checks it against the release's checksums before running it, installs it, pairs it, checks the engine, proposes limits from what it measured, and installs and starts a service that comes back after a reboot. Each step says what it did. Each refusal says why and leaves nothing behind. Run again, it repairs and never pairs twice.
2. **Update.** The dashboard shows each host's worker version beside the server's. A signed-in operator starts an update, for one host or for all. The host stops taking new jobs, lets running jobs finish, fetches and checks the worker for the server's version, replaces itself, restarts and reports. If the new worker does not start or cannot reach the server, the previous one is put back and the host says so. There is no automatic mode.
3. **Removal.** One command on the machine drains the host, unpairs it, stops the service and removes what setup installed.
4. **The fleet.** A compact table of every host, and what needs attention.

**One contract.** The steps of setup, update and removal — their order, what each reports and every reason one refuses — are written once ([contracts/host-lifecycle.md](./contracts/host-lifecycle.md)) and kept as shared, machine-readable vectors. The command line follows it now. The Rust worker app (feature 007, a draft on another branch) follows the same contract when it gains these functions in its window, so that a host set up from a terminal and a host set up from the app behave the same and are told the same things.

**Where the code comes from.** Nothing executable is served by the Running Man server, at setup or at update. The script and the worker are assets of the project's GitHub release for the server's version. The dashboard only *shows* a command; a server only ever tells a host *which version* to move to. The host fetches a published, checked release itself.

**What the checksums do and do not prove — said plainly.** The script checks the worker against the release's `SHA256SUMS`. That catches a corrupted download and a wrong asset. It does not catch a release that was itself tampered with, because the checksums sit beside what they describe. And a script cannot check itself: the command the dashboard shows therefore checks the script against a SHA-256 that the *server* states, before running it — so the script is trusted as far as the server the operator already runs, not merely as far as a download. From 0.8.0 the server's image also carries the checksums of the workers that were built with it, and the command checks the release's checksum file against the server's copy: a worker installs only when it matches **both** the release's `SHA256SUMS` and the server's value, so an asset replaced after the release installs nowhere. Releases are created as drafts, completed, and only then published, so that the repository can make them immutable. Build attestations are published for a check by hand ([research.md](./research.md) R2, R15).

**A Linux host is dedicated to runners.** The service runs as a user of its own that setup creates and adds to the `docker` group. Whoever may use Docker on a machine controls that machine: this is root-equivalent, setup says so before it asks for administrator rights, and the guides say that such a machine should do nothing else. Rootless Docker is a recorded follow-up.

**Three increments, each of which ships.**

- **Increment A — one command to add, repair and remove a host** (release 0.8.0, no stored-data change). The release assets and the script; `setup`, `remove` and a local `update` in the worker; the managed service on Linux; the worker's managed layout with a way back; limits proposed from measurement and applied on the host; the dialog that shows the command; the server's image carrying the release's checksums; releases created as drafts and published when complete.
- **Increment B — update from the dashboard** (as built: the release after 0.9.0, stored-data change 11; 0.9.0 and change 10 went to feature 012). Versions side by side; update one host or all, one at a time by default; waiting for running jobs; roll-back reported; hosts that cannot update say why and what to run.
- **Increment C — per-host defaults and the fleet view** (release 0.10.0, stored-data change 11). A runner image override per host; the maximum and the per-runner limits changeable from the dashboard within what the host measured; extra labels and image at pairing; the fleet table.

Running Man remains a standalone Dockerized application. Nothing here depends on any hosting platform.

**State of what this builds on.** Release 0.6.2 is on `main` (stored-data change 8): the pool, the Linux worker in two x64 builds, per-runner limits and hardening on every host, extra labels (also when pairing), the availability heartbeat, `pair` refusing before the code is spent when the user may not use the engine, and the restyled dashboard (hosts as rows that open; little prose; the rest behind **More**). Feature 010 (several repositories) is being built at the same time and takes 0.7.0 and stored-data change 9. Its live checks are pending, including the Linux worker under `systemd` (008's A-12). Increment B of 008 (the built-in local host) is designed and not built. Feature 007 (the worker as an app, with its engine rewritten in Rust) is a draft on another branch.

## Clarifications

### Session 2026-12-27

The first six entries, and the seven marked **second round**, are **owner decisions**, in the owner's sense, and are not re-opened. Every other entry was answered **unattended** by choosing the most defensible option from the code as it is on `main`: those are **assumptions made for this draft, not owner decisions**, and each can be reversed by the owner. The ones most likely to be overruled are listed in [research.md](./research.md) R14.

- Q: Where do the script and the worker come from? → A: From the project's GitHub release for the server's version. The worker is checked against the release's published checksums before it runs. Nothing executable is served by the Running Man server (**owner decision**, 2026-12-27).
- Q: Who starts an update? → A: A signed-in operator only, for one host or for all. There is no automatic mode (**owner decision**, 2026-12-27).
- Q: How does the service run on Linux? → A: As a dedicated service user in the `docker` group, on a machine dedicated to runners. Rootless Docker is a follow-up issue (**owner decision**, 2026-12-27).
- Q: One runner image or one per host? → A: One default for the pool, with an override per host (**owner decision**, 2026-12-27).
- Q: Is this the command line's behaviour only? → A: No. "This one-command host setup will be what the rust GUI does too when it's complete": one contract — steps, order, results, refusals — that the command line and the Rust worker app both follow (**owner decision**, 2026-12-27).
- Q: What is it for? → A: Several old mini PCs as Linux hosts; nothing per-repository is installed on a host (**owner decision**, 2026-12-27; the goal the design is measured against).
- Q: Must a Mac serve again after a restart with nobody logged in? → A: No. "After login is enough." The login service of 0.4.0 stays; there is no unattended-Mac mode, and one is recorded as deferred (**owner decision, second round**, 2026-12-27).
- Q: Who fetches and installs an update — also for the Rust worker app? → A: "The server lays that it is time to update and where to update from, but the worker app is the one who fetches the update from the GitHub release and performs the install." The server relays no code (**owner decision, second round**). **This session's reading of "where from", for the owner to confirm**: the server names the *version* and the expected checksum; the *location* is fixed in the worker — the project's GitHub release for that version — and is never an address the server sends. A server that could name an address could point a host at any program. Feature 007's FR-069 ("the app contacts only the paired server") has to be reworded **on that feature's own branch** to allow the project's GitHub release for an operator-started update or setup; this feature does not change that branch.
- Q: Should releases be immutable? → A: "Yes, after the workflow change." In increment A the release workflow creates the release as a **draft**, uploads every asset, and only then publishes it, because an immutable release cannot gain assets afterwards. The owner turns the repository setting on once a release has gone out that way (**owner decision, second round**).
- Q: Does an update instruction carry a checksum? → A: "Yes, version plus checksum." The server's image carries the checksums of the workers built with it. An instruction carries the version and the expected checksum for that host's asset; a host installs only what matches **both** the server's value and the release's `SHA256SUMS`. The server still sends no code and no address. The instruction is increment B; increment A builds what it stands on — the checksums in the image, the setup line checking the release's checksum file against the server's, and the local `update` that verifies against `SHA256SUMS` and accepts an expected checksum (**owner decision, second round**).
- Q: One Linux x64 worker or two? → A: Two, as `main` publishes since 0.6.1. Setup measures the processor: with AVX2, `running-man-worker-linux-x64`; without it, `running-man-worker-linux-x64-baseline`; below what the baseline needs, it refuses. The verified worker is test-run before anything is installed. An update chooses again by the same measurement (**owner decision, second round**; replaces the earlier assumption of a single baseline asset).
- Q: What must the one command make impossible? → A: What a live report by the operator showed with the by-hand way: the credential landing in a login user's home where the service could not find it (pairing as the wrong user); having to pair again; `check` failing for a user who is not in the engine's group; and `sudo` being asked for inside the service user's shell, which has none. The line is run **from the operator's own login**, asks for the administrator's password **once**, opens **no second shell**, and needs **no switching of accounts**: setup itself pairs as the service account and checks the engine as it (**owner decision, second round**; User Story 1 scenarios 9 to 13).
- Q: Which numbers, now that feature 010 is in flight? → A: 010 takes 0.7.0 and stored-data change 9. Increment A here is 0.8.0 with no stored-data change; B and C take the next free numbers when they are begun (pencilled: 0.9.0 with change 10, 0.10.0 with change 11). The rule stays: an increment's first task stops and renumbers if `main` has moved (**owner decision, second round**).
- Q: How does the pairing code reach the command? → A: It was always typed on a command line (`running-man-worker pair '<token>'`), where every local user can read it for as long as the command runs. Here it is never an argument. The dashboard's one line gives it to the script in the script's environment, and the script gives it to the worker on standard input. When no code is given the script asks for it at the terminal without echoing it; the dashboard offers that two-step form too. The code stays single-use and expires after 10 minutes, as today (the design's choice, **confirmed by the owner in the second round**; research R1).
- Q: Does the worker still accept the pairing code as an argument, as `running-man-worker pair '<token>'` did before 0.8.0? → A: No: "refuse the positional pair token outright." From 0.8.0 a worker never accepts a pairing code on its command line. Any word after `pair` or after `setup`, and any command line that holds a pairing code anywhere, is refused before the worker reads, measures, runs or sends anything: exit code 2, the argument is not repeated and not used, and the message says that a code on a command line can be read by other users of the machine and is kept in the shell's history, so the code is to be treated as exposed and a new command asked for in the dashboard. The accepted ways are `pair` (a prompt that does not show the code), `pair --code-stdin` (standard input) and `setup`, which takes it the same two ways. Stated plainly as a break in compatibility: a server older than 0.8.0 shows `running-man-worker pair '<token>'` in its dialog; a 0.8.0 worker refuses that line, and the operator runs `running-man-worker pair` and pastes only the code. A second implementation of the worker (the Rust app) is held to the same refusal by `protocol/host-lifecycle/vectors/code-as-argument.json` (**owner decision**, 2026-12-27; replaces the earlier reading that the positional form "still works").
- Q: How is the script trusted? → A: It is a release asset at a URL that names the version. It cannot verify itself, so the dashboard's command checks it against a SHA-256 stated by the server and runs it only when that passes. The server knows that value from the release's checksum file, a copy of which is in its image (`release/SHA256SUMS`); the image holds no copy of the script or of any worker, so there is nothing executable it could serve. The script then checks the release's `SHA256SUMS` against the server's value given in the same line, and the worker against `SHA256SUMS` (assumption for the script; the checksums in the image are the owner's second-round decision; research R2, R15).
- Q: Is anything stronger than the release's own checksums used? → A: Yes, since the second round: checksums pinned by the server, and releases that can be made immutable. The release also gains build attestations that anyone can check by hand; checking those on the host stays a recorded follow-up (research R2, R15).
- Q: Will the Linux x64 worker run on an old mini PC? → A: The baseline build does (published since 0.6.1 beside the AVX2 build); see the second-round entry above for how setup chooses. Setup refuses a machine below the baseline's 2008-era instruction set with the reason, and runs the verified program once before installing anything, which catches whatever the measurement missed (research R3).
- Q: What needs administrator rights on Linux, and how are they asked for? → A: Creating the service user, the program directory and the `systemd` unit. The script runs as whoever typed it; it downloads and verifies without any rights; then it says what needs administrator rights and why, and runs the verified worker's `setup` once through `sudo`. Under that, pairing and every engine command run as the service user, not as root. Already being root skips the question; having no `sudo` is refused with what to run as root. On a Mac nothing needs administrator rights (assumption; research R5).
- Q: What does "survives a reboot" mean on a Mac? → A: The Mac's service is a per-user login service, as since 0.4.0: it starts when its user logs in, because the container engines for the Mac and the Keychain live in a login session. Setup says that it starts at login. It is accepted as "after a restart and login, the host is serving again with nothing typed" (**confirmed by the owner in the second round**: "After login is enough"; research R6).
- Q: How does a worker replace itself and get put back? → A: The program is kept in a directory per version beside two pointers, *current* and *known good*. An update stages the new version, runs it once as a self-test (it starts, it is the version asked for, it can read the credential, it can reach the server), waits until the host holds no runner, switches *current*, and restarts the service. Before every service start the *known good* program looks: an update that has not been confirmed in time is switched back. The new worker confirms by its first accepted contact with the server; only then does *known good* move (assumption; research R4).
- Q: What does the server send to start an update? → A: An identifier, the version, and the expected checksum of that host's worker, through the existing authenticated poll. Never code and never an address; and the checksum is required *in addition to* the release's, never in its place (owner decision, second round; research R4, R15).
- Q: What about workers of 0.6.0 and earlier? → A: They cannot update themselves and are never told to. The dashboard says so on the host and shows what to run on the machine: the setup command, which adopts the existing pairing — it does not pair again — and moves the worker into the managed layout. From 0.8.0 on a host can update itself with the local command; acting on the server's instruction arrives with increment B, whose shape the second round changed (research R4, R15).
- Q: What happens to a job that is running when an update is started? → A: Nothing. The server starts nothing new on that host and withdraws its idle runners, as for a drain, without changing what the operator wants of the host; the program is replaced only when the host holds no runner. A long job means a long wait, shown with its start; the operator may cancel the update until the replacement begins. No job is ever ended by an update (assumption; research R4).
- Q: What does "update all" do when one host fails? → A: One host at a time, in the order shown. A host that fails or rolls back stops the rest, which stay on their version, and the dashboard says which host and why; the operator starts it again when ready. Hosts that cannot update this way are skipped and listed with their reason. "All at once" is offered as a deliberate choice that says the pool may stop serving (assumption; research R4).
- Q: Where do a host's maximum and per-runner limits live, now that the dashboard may change them? → A: Where they live today: in the host's own files, enforced by the host. Setup writes proposed values there. The dashboard does not store them; it *asks the host* to change them, the host refuses anything beyond what it measures, and the dashboard shows what the host reports. A host's owner can switch the dashboard's say off on the machine; hosts that were paired before this feature start with it off. Hardening and the process limit stay settable on the host only (assumption; research R8).
- Q: What is proposed? → A: From the engine's own count of processors and memory: as many runners as fit at two processors and four gibibytes each, at least one and at most eight; the processors divided evenly among them; the memory left after a reserve for the machine divided evenly, in steps of 256 MiB. The sums never exceed what was measured (assumption; research R8).
- Q: How does a host get its own runner image? → A: A host has either no image of its own — it uses the pool's default — or one. It is set when pairing or on the host's card while that host is drained, and is verified natively on that host exactly as the default is today. Changing the default needs only the hosts that use it to be drained (assumption; research R7).
- Q: What does removal remove? → A: The service, the credential, the pairing and state files, the logs, the program, every container and network marked as Running Man's, the runner images the worker pulled, and on Linux the service user it created. It does not remove the container engine, the `docker` group, or the host's records on the server. Where the server cannot be reached the machine is still cleaned and removal says that the host must be revoked on the dashboard (assumption; research R10).
- Q: Which release and stored-data numbers? → A: See the second-round entry: A is 0.8.0 with no stored-data change; B and C are pencilled as 0.9.0 with change 10 and 0.10.0 with change 11. Whichever feature merges second takes the next numbers, and each increment's first task stops if `main` has moved (research R12).
- Q: Does the fleet view replace the host cards? → A: No. It is a table above them, one row per host, each row leading to its card; the cards keep every control (assumption; research R9).

## User Scenarios & Testing *(mandatory)*

Stories 1 to 5 are **increment A**. Stories 6 and 7 are **increment B**. Stories 8 and 9 are **increment C**. Story 10 closes each increment.

### User Story 1 - A fresh Linux machine becomes a serving host with one command (Priority: P1, increment A)

The operator chooses **Pair a runner host**, picks Linux, optionally a name and a label, and copies one line. On the machine — a mini PC with a container engine installed — they paste it. The command says what it measured, fetches and checks the worker, says what needs administrator rights and asks once, creates the service user, installs the worker, checks the engine as that user, pairs, proposes and sets limits from what it measured, installs and starts the service, and ends when the server has heard from the new host. Each step is one line with a plain result. The host's card appears on the dashboard. After a reboot the host is serving again.

**Why this priority**: It is the feature. Everything else maintains what this creates.

**Independent Test**: With a stand-in machine (recorded command output), a stand-in release and a stand-in server, run setup and check the steps, their order, each result, what was created and with which ownership and modes, that the code and the credential never appear in an argument, a log line or the output, and that the unit starts the worker as the service user.

**Acceptance Scenarios**:

1. **Given** a signed-in operator, **When** they ask to pair a host and choose Linux, **Then** the dialog shows one line that fetches the script for the server's version from the project's GitHub release, checks it against a checksum the server states, and runs it with the single-use code — and says when the code expires.
2. **Given** a Linux x64 machine with a local container engine and `systemd`, **When** the line is run by a user who may use `sudo`, **Then** the steps of the contract run in order, each printing its result, and the last says that the server has heard from the host.
3. **Given** setup has finished, **When** the operator looks at the machine, **Then** a service user exists that is a member of the `docker` group, the worker is installed where that user owns it, the credential is in a file only that user can read, and a `systemd` unit is enabled and running the worker as that user.
4. **Given** setup has finished, **When** the operator looks at the dashboard, **Then** the host is there with the name and label chosen, the operating system, architecture and offering the machine measured, its worker's version equal to the server's, and the maximum and per-runner limits that setup proposed.
5. **Given** a serving host, **When** the machine is restarted, **Then** the worker starts without anyone logging in, tells the server what it holds before anything is started, and serves the next job.
6. **Given** setup is about to ask for administrator rights, **When** it asks, **Then** it has already said what it will do with them, and that a member of the `docker` group controls the machine, so the machine should be dedicated to runners.
7. **Given** any run of setup, **When** its output, the process list during the run, the service's log and every file it wrote are searched, **Then** the host credential appears only in the credential file, and the pairing code appears nowhere.
8. **Given** a Linux ARM64 machine, **When** the same line is run, **Then** the ARM64 worker is fetched and the host offers Linux ARM64.
9. **Given** an operator logged in as themselves — an ordinary user who may use `sudo` and is **not** a member of the engine's group — **When** they paste the line into that login's terminal, **Then** setup completes: nothing asks them to switch accounts, to open another shell or to join a group, and the engine check that counts is made as the service account, not as them.
10. **Given** the same run, **When** it is watched, **Then** the administrator's password is asked for exactly once, after setup has said what it is for; no `sudo` is ever attempted by, or inside a shell of, the service account, which has no password and no login shell.
11. **Given** the same run, **When** it has ended, **Then** the credential is in the **service account's** private file and nowhere in the home of the user who typed the line, and the service that starts finds it: the host is serving without being paired a second time.
12. **Given** an operator who typed the line as `root`, or as a user who *is* in the engine's group, **When** setup runs, **Then** the result is the same: the pairing still belongs to the service account, never to `root` or to that user.
13. **Given** a Linux x64 machine, **When** setup measures its processor, **Then** it fetches `running-man-worker-linux-x64` where AVX2 is present and `running-man-worker-linux-x64-baseline` where it is not, says which and why, and test-runs the verified program before installing anything.

---

### User Story 2 - The same on a Mac (Priority: P1, increment A)

The operator picks macOS in the dialog and pastes the line into a terminal on an Apple Silicon Mac with a container engine running. No administrator rights are asked for. The credential goes to the login Keychain as today, the login service is installed, and the host appears.

**Why this priority**: The Mac is the scarce ARM64 capacity, and the one host that exists today; it must not be the odd one out.

**Independent Test**: With a stand-in Mac, run setup and check the same steps with their macOS meaning: no step asks for rights, the account step is not applicable, the Keychain is probed before the code is spent, and the login service points at the managed program.

**Acceptance Scenarios**:

1. **Given** an Apple Silicon Mac with a native Linux ARM64 engine, **When** the line is run, **Then** setup completes without asking for administrator rights and the host appears with what the Mac measured.
2. **Given** setup on a Mac, **When** it reaches the service, **Then** it says that the service starts when this user logs in.
3. **Given** a Mac whose login Keychain cannot be used, **When** setup runs, **Then** it stops before the code is spent, as pairing does today, and nothing is left installed.
4. **Given** a Mac that is not Apple Silicon, or a terminal running under translation, **When** the line is run, **Then** it is refused with what was measured, before anything is fetched.
5. **Given** a Mac paired by hand with an earlier worker, **When** the line is run without a code, **Then** setup adopts the existing pairing, moves the worker into the managed layout, re-points the login service, and the host on the dashboard is the same host with the new version.

---

### User Story 3 - A refusal leaves nothing behind; a second run repairs and never pairs twice (Priority: P1, increment A)

Whatever stops setup — no engine, an unsupported processor, a checksum that does not match, a spent or expired code — it stops with one sentence that names what was measured and what would fix it, and the machine is as it was. Running the command on a machine that is already a host changes nothing that is right, mends what is not, and never spends a code.

**Why this priority**: A command that is run on many machines by one person will be run twice, on the wrong machine and with a stale code. It must be safe every time.

**Independent Test**: For every refusal of the contract, run setup against a stand-in arranged to cause it; compare the stand-in machine before and after; check the exit code and the sentence. Then run setup twice and compare; then break one installed thing at a time and check that the second run restores exactly that.

**Acceptance Scenarios**:

1. **Given** a machine with no container engine, **When** the line is run, **Then** it is refused before anything is fetched, saying that an engine is needed and that Running Man does not install one.
2. **Given** a machine whose architecture, operating system or processor is not supported, **When** the line is run, **Then** it is refused with what was measured.
3. **Given** a downloaded worker whose checksum does not match the release's, **When** the script compares them, **Then** it stops, deletes what it downloaded, and no downloaded program has been run.
4. **Given** a script that does not match the checksum in the dashboard's line, **When** the line is run, **Then** the script is not run at all.
5. **Given** a code that is used, expired or unknown, **When** setup reaches pairing, **Then** it is refused with which of the three it was, and everything this run created — the service user, the directories, the program — is removed again.
6. **Given** a host that setup has completed on, **When** the same line is run again with the same or a new code, **Then** every step reports that there was nothing to do, the code is not sent to the server, and nothing on the machine or the server changes.
7. **Given** a host whose unit was deleted, whose service is stopped, or whose program is damaged, **When** the line is run again, **Then** exactly that is restored and the pairing is kept.
8. **Given** a machine that the server knows as a host but that holds no credential, **When** the line is run with a new code, **Then** it is refused naming the host it is paired as and saying to revoke that host first.
9. **Given** setup is interrupted halfway (the terminal is closed), **When** the line is run again, **Then** it completes from what is there, and a code that was already spent is not needed again if the pairing was stored.

---

### User Story 4 - One command removes a host and what was installed (Priority: P2, increment A)

On the machine, one command drains the host, waits for its job, unpairs it at the server, stops the service, removes the containers and networks that are Running Man's, and removes the service, the credential, the files, the program and — on Linux — the service user. It says what it removed and what it left on purpose.

**Why this priority**: A fleet of spare machines changes. A host that cannot be cleanly removed makes people reluctant to add one.

**Independent Test**: Set up a stand-in host, give it a busy runner, run removal and check the order, that it waits, what the server did, and that nothing of the list remains; repeat with the server unreachable.

**Acceptance Scenarios**:

1. **Given** a serving host with an idle runner, **When** removal is run, **Then** the host is drained, its registrations are removed from GitHub by the server, its credential is revoked, and the machine holds no service, credential, state file, program, runner container, network or service user of Running Man's.
2. **Given** a host with a running job, **When** removal is run, **Then** it names the job and waits for it to finish; with the deliberate option to not wait, it names the job, asks, and only then ends it.
3. **Given** the server cannot be reached or no longer accepts the credential, **When** removal is run, **Then** the machine is cleaned all the same and the last line says that the host must still be revoked on the dashboard.
4. **Given** removal has finished, **When** it is run again, **Then** it reports that there is nothing to remove.
5. **Given** a host card on the dashboard, **When** the operator opens its removal help, **Then** it shows the one command and what it does and does not remove.
6. **Given** a host that was unpaired on the dashboard first, **When** removal is run on the machine, **Then** it cleans the machine without asking the server for anything it would refuse.

---

### User Story 5 - A host can move to a published version by itself, and comes back if that fails (Priority: P1, increment A)

On a host that setup installed, one local command — and, from increment B, the server's instruction — moves the worker to a named version: staged beside the running one, checked, tried once, switched in only when the host holds no runner, and switched back if the new one does not start or does not reach the server.

**Why this priority**: The managed layout decides whether an update can ever be undone. It has to be right from the first installed host, before the dashboard asks anything of it.

**Independent Test**: With a stand-in release and service manager, run the local update through success, a checksum mismatch, a program that does not start, a program that starts and cannot reach the server, and an interruption at each step; after each, check which version runs, that the pairing and the limits are untouched, and what is reported.

**Acceptance Scenarios**:

1. **Given** a managed host on one version, **When** the update is run for another published version, **Then** the new worker is fetched and checked against the release's checksums, run once as a self-test, switched in, and the service restarted on it.
2. **Given** a runner is busy, **When** the local update is run, **Then** it stages and checks the new version and then refuses to switch, saying to drain first or to use the option that waits.
3. **Given** the staged worker does not match its checksum, or does not run on this machine, or is not the version asked for, **When** the update checks it, **Then** nothing is switched, the staged files are removed, and the host keeps running what it ran.
4. **Given** a switched-in worker that does not start, **When** the service has tried it, **Then** the previous one is put back by the known-good program, the service runs it, and the host records that the update was rolled back and why.
5. **Given** a switched-in worker that starts and cannot reach the server for three minutes, **When** that time has passed, **Then** it puts the previous one back itself and says so.
6. **Given** an update that was confirmed, **When** the host is looked at, **Then** exactly two versions are kept: the one running and the one before it.
7. **Given** a host whose worker was installed by hand and is not in the managed layout, **When** the local update is run, **Then** it refuses, saying to run the setup command, which adopts the pairing.

---

### User Story 6 - Update one host from the dashboard without touching its running job (Priority: P1, increment B)

Each host shows its worker's version beside the server's. Where they differ, a signed-in operator can start an update. The host prepares the new version first; then the server stops starting runners there and withdraws the idle ones; the job that is running finishes; the host switches, restarts, reconciles and serves on the new version. A failure before the switch changes nothing. A failure after it rolls back, and the host's card says so.

**Why this priority**: It is the second half of the owner's request, and the part where a mistake costs a running job.

**Independent Test**: With stand-ins and a controllable clock, start an update on a host with a busy runner; check that nothing is started there, that the busy runner is never stopped, that the switch is told only when the host holds nothing, each state the card shows, cancelling, and each failure with its roll-back.

**Acceptance Scenarios**:

1. **Given** hosts on different versions, **When** the operator opens the dashboard, **Then** each host shows its worker's version, the server's version, and whether an update is offered.
2. **Given** a host that can update, **When** a signed-in operator starts the update and confirms, **Then** the update is recorded with who started it, and the host is told the version through its next poll — nothing else.
3. **Given** an update was started on a host with a job running, **When** the host has prepared the new version, **Then** the server starts nothing new there, withdraws its idle runners, leaves the job alone, and shows that it is waiting for that job, with a link to it.
4. **Given** the job has finished and the host holds no runner, **When** the server tells the host to switch, **Then** the host restarts on the new version, reconciles as after any restart, the card shows the new version, and runners are started again as the operator had set.
5. **Given** an update that has not begun to switch, **When** the operator cancels it, **Then** the host goes back to serving on its version at once and the staged files are removed.
6. **Given** the host cannot fetch or verify the new version, **When** it reports that, **Then** the update ends as failed with the reason, the host was never held, and its version is unchanged.
7. **Given** the new worker does not start or cannot reach the server, **When** the previous one is back, **Then** the host reports the roll-back with its cause, the card shows it until dismissed, and the host serves on its previous version.
8. **Given** nobody has started an update, **When** any amount of time passes, **Then** no host changes version.
9. **Given** an operator who is not signed in, or a request without the confirmation, **When** an update is asked for, **Then** it is refused.

---

### User Story 7 - Update all hosts and keep the pool serving; a host that cannot update says why (Priority: P2, increment B)

One action updates every host that is behind, one at a time by default: the next begins only when the one before is serving on the new version. A failure stops the rest. A host that cannot be updated this way — its worker is too old, its service is not managed, it cannot reach GitHub — is not attempted and says why, with what to run on the machine.

**Why this priority**: With several hosts, updating them is the recurring chore. Doing it in a way that can take the whole pool down, or that fails silently on one, would be worse than by hand.

**Independent Test**: With four stand-in hosts — two able, one too old, one unmanaged — start "update all"; check the order, that at no moment are two hosts held, that the unable ones are listed with a reason and a command, and that a roll-back on the first stops the second.

**Acceptance Scenarios**:

1. **Given** several hosts behind the server, **When** the operator chooses to update all, **Then** the dialog lists which hosts will be updated in which order, which will not and why, and that it goes one at a time.
2. **Given** an update of all is running, **When** it is observed at any moment, **Then** at most one host is held for its update and the others serve as the operator set them.
3. **Given** one host fails or rolls back, **When** that is reported, **Then** the hosts not yet begun are left on their version and the dashboard says which host stopped the run and why.
4. **Given** a host whose worker is older than 0.8.0, **When** the operator looks at it, **Then** it says that this worker cannot update itself and shows the command to run on the machine once (a worker of increment A: its own `update`; an older one: the setup line).
5. **Given** a host whose service is not managed, whose program is not in the managed layout, or which cannot reach the release, **When** an update is asked for, **Then** it is refused or ends with exactly that reason and the command to run by hand.
6. **Given** the operator chooses "all at once" instead, **When** they confirm, **Then** the confirmation has said that the pool may stop serving until the hosts are back.
7. **Given** a host is out of contact, **When** an update of all reaches it, **Then** it is skipped with that reason and the run goes on.

---

### User Story 8 - Each host's defaults come from what it measured and can be changed from the dashboard (Priority: P2, increment C)

A host's card shows what the machine measured — processors and memory as its engine counts them — the maximum and the per-runner limits in force, and what would be proposed. The operator changes the maximum and the limits there; the host applies them if they fit what it measures and refuses them otherwise. A host may have a runner image of its own; without one it uses the pool's. Extra labels and the image can be given when pairing.

**Why this priority**: Old machines differ. One maximum and one image for all of them wastes the large ones and overloads the small ones; walking to each to type a limit is the hand work this feature removes.

**Independent Test**: With stand-in hosts reporting different resources, check the proposal for each, every refusal of a value beyond the measurement on the server and on the host, the request and its result as shown, the host's switch that turns the dashboard's say off, the image override through verification, and that changing the default image asks only the hosts that use it to be drained.

**Acceptance Scenarios**:

1. **Given** a host that reports its processors and memory, **When** the operator opens its card, **Then** it shows them with their time, the limits in force, and the proposal.
2. **Given** a managed host, **When** the operator sets a maximum and per-runner limits that fit, **Then** the host applies them, reports them, and the card shows them as in force; runners already running keep what they were started with.
3. **Given** values whose sum exceeds the processors or the memory the host measured, **When** they are submitted, **Then** they are refused with the figures and nothing changes — by the server from the last report, and by the host from its own measurement if the server's was stale.
4. **Given** a host whose owner has switched the dashboard's say off, or a host paired before this feature, **When** the operator looks, **Then** the fields are shown as set on that host only, with the command that changes them there.
5. **Given** a drained host, **When** the operator gives it a runner image of its own, **Then** that image is verified natively on that host as the default would be, the host is held if it does not pass, and other hosts are unaffected.
6. **Given** hosts some of which have an image of their own, **When** the operator changes the pool's default image, **Then** only the hosts that use the default must be drained first, and the refusal names them.
7. **Given** the operator is pairing a host, **When** they fill in extra labels or an image in the dialog, **Then** the new host has them from the moment it is paired.
8. **Given** any host, **When** the operator looks for hardening or the process limit, **Then** the card shows them and says they are changed on the host.

---

### User Story 9 - See the fleet at a glance (Priority: P2, increment C)

Above the host cards, one compact table: a row per host with its name, kind, architecture, what it offers, its labels, how many runners it may have and what is running, whether it is in contact, its worker's version, and anything that needs attention. A row leads to the host's card, where every control still is.

**Why this priority**: With six hosts, six cards do not fit a screen, and the one that needs something is the one below the fold.

**Independent Test**: With stand-in hosts in every state, render the table and check each cell and each attention reason against the same snapshot the cards use.

**Acceptance Scenarios**:

1. **Given** several hosts, **When** the operator opens the dashboard, **Then** every host is one row with: name; kind (paired or built in) and operating system; measured architecture; offerings; its own label and extra labels; capacity and maximum; runners idle and busy; contact with the time last seen; worker version and whether it matches the server's.
2. **Given** a host that is out of contact, held, behind the server's version, rolled back from an update, refused a setting, unable to carry its limits, or whose runners can reach each other, **When** the operator looks at the table, **Then** that row says so in words, most urgent first, and the table can be narrowed to rows that need attention.
3. **Given** a row, **When** the operator activates it, **Then** the view moves to that host's card.
4. **Given** one host or none, **When** the dashboard is opened, **Then** the table is not shown in place of the card or of "nothing has registered yet".
5. **Given** any host, **When** it is drained, resumed, held, revoked or recovering, **Then** it behaves exactly as before this feature: the table adds no rule and removes none.

---

### User Story 10 - Accept each increment on real machines, with redacted evidence (Priority: P1, last in each increment)

Each increment is accepted when its fixed list of checks has been carried out on real machines and written up, with simulated results kept apart.

**Why this priority**: Service managers, processors and release downloads were read about here, not tried. Only real machines show whether a reboot, a roll-back or a removal does what the design says.

**Independent Test**: Each report exists with every live row pending; the evidence passes the credential scan.

**Acceptance Scenarios**:

1. **Given** a fresh Linux x64 machine with a container engine, **When** the one line is run, **Then** it becomes a serving host and serves again after a reboot; **and** the same holds for a Mac after a restart and login.
2. **Given** a host that setup completed on, **When** the line is run a second time, **Then** nothing changes.
3. **Given** a worker download whose checksum is wrong, **When** setup runs, **Then** it stops before anything runs.
4. **Given** a host with a job running, **When** it is updated from the dashboard, **Then** the job finishes with its own result and the host then serves on the new version; **and** an update made to fail rolls back.
5. **Given** two or more hosts, **When** all are updated, **Then** at every moment at least one host that was serving is serving.
6. **Given** a host, **When** the removal command has run, **Then** no service, credential, runner or container of Running Man's remains on it.
7. **Given** a run is complete, **When** evidence is saved, **Then** it is redacted, passes the credential scan, and says for every check whether it was observed live or simulated.

---

### Edge Cases

- **The server is not a released version** (built from a checkout): there is no release for its version, so the script's URL does not exist and the line fails at the download without running anything. The dialog says that the command needs a published release and shows the by-hand way.
- **The line was copied before the server was upgraded**: its script and worker are for the earlier version. An earlier worker pairs with a later server as it always could; the host then shows as behind and can be updated.
- **Two people pair hosts at once**: issuing a new code ends the previous unused one, as today; the second line's code is refused as expired and nothing is left on that machine.
- **The machine was cloned from another host's disk**: it has the other's machine identity and is refused as already paired, naming that host; the guide says how to give it its own.
- **A machine identity cannot be read**: refused before anything is installed.
- **`systemd` is absent** (a container, another init system): setup refuses and says that the worker can be run by hand and how; nothing is installed.
- **The `docker` group does not exist, or the engine's socket is not owned by it**: setup refuses with what it found; it does not change the engine's configuration.
- **The engine is remote** (`DOCKER_HOST` elsewhere) **or emulating**: refused as today, by measurement.
- **An account of the service user's name already exists and was not made by setup**: setup refuses rather than take over an account, and names the option that chooses another name.
- **The script is piped into a shell and the download is cut off**: nothing runs, because the script does nothing until its last line.
- **No route to GitHub from the machine**: setup fails at the download; the dashboard's dialog names the by-hand way (carry the two files over and run the worker's `setup` from them). An update ends as failed with "cannot reach the release" before the host was held.
- **The release exists but lacks the asset for this machine**: refused naming the asset.
- **Disk full while staging**: the update fails before anything is switched; the staged files are removed.
- **The host is restarted in the middle of an update**: before the switch, the update ends as failed and the host serves on its version; after it, the known-good program decides at the next start exactly as it would after a crash.
- **The server is down for everyone during the confirmation window**: the new worker rolls back although nothing was wrong with it; the host reports that when the server returns, and the operator starts the update again. Nothing is lost.
- **The server is rolled back to an earlier version**: hosts are then *ahead*. The same action moves them to the server's version; the dashboard says "change to" rather than "update".
- **An update is started while the host is drained**: it proceeds at once, since nothing is running, and the host stays drained afterwards.
- **A host is unpaired, revoked or removed while its update is waiting**: the update ends as cancelled.
- **The operator changes a host's maximum while its update is in progress**: accepted and applied after the restart.
- **A limit is changed on the host with the command line while a dashboard request is outstanding**: whichever reaches the files last is in force; the card shows what the host reports and marks the request as superseded.
- **A machine's memory was reduced after its limits were set**: as today, nothing is started that the engine cannot carry, and the host says why; the proposal on the card changes with the next report.
- **A host with an image of its own is an architecture the image has no build for**: held on that host with the reason, as for the default image.
- **Removal while an update is waiting**: removal wins; the update ends as cancelled.
- **Removal on a machine that was never a host**: reports nothing to remove and changes nothing.
- **Removal is interrupted**: running it again finishes it.
- **A second worker is started by hand on a managed host**: refused by the run lock, as today.

## Requirements *(mandatory)*

### Functional Requirements

**Scope and standing rules**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on any hosting platform.
- **FR-002**: The standing rules MUST hold: the server process contacts no container engine; long-lived GitHub credentials stay on the server; a runner's one-job configuration is never stored, logged or put on a command line; architecture and operating system are established by measurement, never from a label, a name or what the operator chose in a dialog.
- **FR-003**: The Running Man server MUST NOT serve the setup script, the worker, or any other executable, at setup or at update. A host MUST fetch nothing from the server except through the authenticated worker interface.
- **FR-004**: A host MUST still exist only because a signed-in operator issued a single-use code that was redeemed (008's FR-003). Setup, update and removal MUST add no other way for a host to appear.
- **FR-005**: Every rule of capacity, recovery, hold, drain, unpair and revoke MUST hold per host exactly as before this feature.
- **FR-006**: The feature MUST be deliverable as three increments, each complete, releasable and accepted without the later ones: A (FR-007 to FR-060 without FR-051, and FR-099 to FR-103), B (FR-051, FR-061 to FR-079), C (FR-080 to FR-097).
- **FR-098**: This feature MUST NOT add Windows hosts, macOS job execution, any choice of host by load, or any provisioning of machines, operating systems or container engines.

**One contract for the command line and the worker app** (increment A)

- **FR-007**: The steps of setup, update and removal — their identifiers, their order, the result each may report, and every reason one may refuse, with its sentence — MUST be defined once, in one contract, independent of the interface that carries them out.
- **FR-008**: Each step MUST report exactly one result: *done* (it changed something, and what), *already* (nothing needed changing), *not applicable* (with why), *warning* (done, with something the person should know), *refused* (a named reason and a sentence that says what was measured and what would fix it), or *failed* (an unexpected error). A refusal or failure MUST end the procedure.
- **FR-009**: The contract MUST exist in a machine-readable form — the list of steps, results and reasons, and worked scenarios from a described machine to the expected sequence of results — that the command line is tested against and that a second implementation in another language can be tested against unchanged.
- **FR-010**: The command line MUST be able to emit each step's result as one structured record per line, with the same identifiers as the contract, besides the plain line a person reads.
- **FR-011**: The design MUST state which steps the worker app carries out differently or not at all (it is already installed when it sets up; its program is a signed bundle), and MUST NOT change feature 007's branch.

**Release assets and the script** (increment A)

- **FR-012**: Each release MUST carry, besides the four worker programs (macOS ARM64; Linux x64; Linux x64 baseline; Linux ARM64), the setup script and one checksum file that lists every worker program and the script.
- **FR-013**: The script MUST be short enough to read, MUST do nothing until it has been received whole, and MUST do only this: measure the operating system, architecture and processor; check that a container engine is present; fetch the worker for the version the script belongs to and the checksum file from that release; compare; run the verified worker once to confirm that it runs and is that version; and hand over to the worker's own `setup`.
- **FR-014**: The script MUST compare the downloaded worker's SHA-256 with the release's checksum file before the worker is run for any purpose, and on a mismatch MUST delete what it downloaded, run nothing, and say so.
- **FR-015**: The dashboard's command MUST fetch the script from the release of the server's own version by a URL that names that version, MUST check it against a SHA-256 stated by the server, and MUST run it only when that check passes.
- **FR-016**: The documents and the dialog MUST say plainly what the checksums prove — an intact download of the asset that the release lists — and what they do not: that the release itself was not tampered with.
- **FR-017**: A Linux x64 worker MUST exist for processors of the 2008-era baseline instruction set, beside the build that needs AVX2. Setup MUST measure the processor, choose between the two builds from that measurement and say which, and refuse a processor below the baseline with the reason. An update MUST choose by the same measurement.
- **FR-018**: Each release MUST publish build provenance for its assets that can be checked by hand, and the guide MUST say how. Setup MUST NOT depend on it.

**Setup** (increment A)

- **FR-019**: The dashboard MUST offer, when pairing a host, a choice of the kind of machine (Linux or macOS) and MUST show one command for it, with when the code expires and that it is shown once. The kind chosen MUST decide only the text of the command; what the machine is MUST be measured on the machine, and a mismatch MUST be said and MUST NOT be an error.
- **FR-020**: Setup MUST establish by measurement: the operating system; the machine's architecture; that the process is not translated; the processor's instruction set where it matters; the service manager; and the container engine's presence, locality, operating system and architecture.
- **FR-021**: Setup MUST refuse, before anything is fetched: an operating system other than Linux or macOS; an architecture other than x64 or ARM64; a Mac that is not Apple Silicon; a translated process; a processor below the baseline; and a missing container engine. Running Man MUST NOT install a container engine.
- **FR-022**: Setup MUST fetch the worker that matches the measured operating system and architecture and the version the command was issued for.
- **FR-023**: The pairing code MUST remain single-use and expire as today. It MUST NOT be passed as a command-line argument to any program setup starts. The worker MUST refuse a pairing code given as a command-line argument — any word after `pair` or `setup`, or a pairing code anywhere on its command line — before it reads, runs or sends anything, without using or repeating the argument, saying that the code is to be treated as exposed (owner decision, 2026-12-27). It MUST reach the worker on standard input, from the script's environment or from a prompt at the terminal that does not echo it. It MUST NOT be printed, logged or written to any file.
- **FR-024**: The host credential MUST be received only in the pairing answer, MUST be stored only where the worker stores it today (the login Keychain on a Mac; a file readable only by its owner on Linux), and MUST never be printed, logged, passed as an argument or placed in a process's environment.
- **FR-025**: Before pairing, setup MUST check as the account the service will run as that the engine answers, is local, is native to the machine's architecture, and that the machine offers at least one kind of runner this release can run; otherwise it MUST refuse before the code is spent.
- **FR-026**: Setup MUST pair the host with the code exactly once. When the machine already holds a pairing that the server accepts, setup MUST NOT send any code and MUST say that the machine is already paired and as what.
- **FR-027**: After pairing, setup MUST install and start the worker as a service that starts again after the machine restarts (FR-036, FR-043), and MUST end by confirming that the server has heard from the service, or by saying that it has not and where to look.
- **FR-028**: Setup MUST report every step as it happens, in the contract's order, as one plain line with the step's result, and MUST end with a summary: the host's name and label, what it offers, the limits in force, and how to see its state.
- **FR-029**: A refusal or failure after setup has begun to change the machine MUST undo everything that *this run* created — and nothing that existed before it — so that the machine is as it was. Where the code was already spent and the pairing stored, setup MUST instead leave the pairing and say that running the command again completes the setup.
- **FR-030**: Running setup on a machine that is already set up MUST change nothing that is correct, MUST restore what is missing or damaged — the unit, the service's enabled and running state, the program, the account's group — and MUST leave the pairing, the maximum, the limits and the records untouched.
- **FR-031**: Setup MUST adopt a pairing made by hand with an earlier worker on the same machine: no code is needed or sent; the pairing, the maximum, the limits and the unsent outcomes are kept; the program moves into the managed layout; the service is re-pointed. On Linux the pairing MUST move to the service account, and the service it ran under before MUST be stopped and disabled first.
- **FR-032**: Setup MUST refuse to replace a running worker's program while that host holds a busy runner, and say to drain first.
- **FR-033**: Setup MUST accept the options pairing accepts today for a server with a private certificate authority and for a loopback server.
- **FR-034**: Setup MUST be runnable without the script from two files carried to the machine — the worker and the checksum file — for a machine that cannot reach GitHub, with the same steps from "the verified worker runs" onward.

**The managed service on Linux** (increment A)

- **FR-035**: On Linux, setup MUST create a dedicated service account that cannot log in, add it to the `docker` group, and give it ownership of the worker's program and state. It MUST NOT change the engine's configuration, and MUST refuse where the `docker` group or its access to the engine is not as expected.
- **FR-036**: The worker MUST provide `service install`, `uninstall`, `start`, `stop`, `status` and `logs` on Linux with `systemd`, as it does on a Mac: a system service that runs the worker as the service account, starts at boot without a login, is restarted after a crash and not after a deliberate stop, and leaves a job's container running when the worker itself dies so that the restarted worker adopts it.
- **FR-037**: Before asking for administrator rights, and in the guides, setup MUST say plainly that a member of the `docker` group can control the whole machine — that the service account is root-equivalent there — and that a Linux host should therefore be dedicated to runners.
- **FR-038**: Setup MUST ask for administrator rights at most once, after saying what it will do with them, and MUST use them only to create the account, the directories and the service and to act as the service account. Fetching and verifying MUST happen without them. Pairing and every engine command MUST run as the service account.
- **FR-039**: Where the person is already the administrator, setup MUST NOT ask; where there is no way to become one, it MUST refuse with what to run as the administrator.
- **FR-040**: The guides MUST record rootless container engines as not supported by this feature, and the follow-up MUST be filed as an issue.
- **FR-041**: Where no supported service manager is present, setup MUST refuse and say how the worker is run by hand.

**The Mac** (increment A)

- **FR-042**: On a Mac, setup MUST need no administrator rights, MUST write nothing outside the user's home, and MUST keep the credential in the login Keychain unless the person chose the private file, probing the Keychain before the code is spent, as pairing does today.
- **FR-043**: On a Mac the service MUST be the per-user login service of today, pointed at the managed program. Setup and the guide MUST say that it starts when its user logs in. A Mac that serves with nobody logged in is not provided (deferred).
- **FR-044**: Setup MUST make the fetched worker runnable on the Mac without telling anyone to switch off macOS security, and MUST refuse with the reason where it cannot.

**The managed layout and a way back** (increment A)

- **FR-045**: A worker installed by setup MUST be kept so that a second version can be staged beside the running one, switched to in one step that either happened or did not, and switched back.
- **FR-046**: The worker MUST provide a local `update` that moves a managed host to a named published version: fetch from the release, verify against the release's checksums, run the staged worker once as a self-test (it runs here; it is the version asked for; it can read the pairing and the credential; it can reach the server and is accepted), refuse to switch while the host holds a runner unless told to wait, switch, restart the service. It MUST accept an expected SHA-256 and then install only what matches both that value and the release's checksum file; asked for the server's version, it MUST use the checksum the server states for this host's worker.
- **FR-047**: After a switch, the previous version MUST be put back, and the service restarted on it, when the new worker does not start, or starts and is not accepted by the server within a stated time. This MUST work when the new program cannot run at all. The host MUST record that it rolled back, from what, to what and why, and say so in `status`.
- **FR-048**: The new version MUST be treated as good only after its first accepted contact with the server. Until then the previous version MUST be kept; afterwards exactly the running version and the one before it are kept.
- **FR-049**: An update MUST NOT change the pairing, the credential, the maximum, the limits, the unsent outcomes or the service's definition, and MUST NOT end, stop or remove a runner.
- **FR-050**: A worker not in the managed layout, or whose service is not the managed one, MUST refuse `update` with that reason and name the setup command. The worker MUST tell the server, at each contact, whether it can update itself and, if not, why.
- **FR-051**: *(moved to increment B by the second round)* The worker MUST accept the server's instruction to prepare, apply or cancel an update (FR-064) and carry it out by FR-046 to FR-049. Increment A ships everything that instruction stands on — the layout, the guard, the self-test, the local `update` with an expected checksum, and the install report — so that a host set up with 0.8.0 needs one `update` typed on it to reach increment B, and none afterwards.

**Removal** (increment A)

- **FR-052**: The worker MUST provide one removal command that, in this order: asks the server to drain this host and waits until it holds no busy runner; asks the server to unpair it; stops the service; removes every container and network marked as Running Man's and the runner images the worker pulled; removes the service; removes the credential; removes the state, the logs and the program; and on Linux removes the service account that setup created.
- **FR-053**: Removal MUST never end a running job without naming it and being told to, by an explicit option and a confirmation.
- **FR-054**: When the host asks to be unpaired, the server MUST do what unpairing on the dashboard does: remove the host's registrations from GitHub and revoke its credential, keeping its records. The request MUST be accepted only with that host's own credential.
- **FR-055**: Where the server cannot be reached or refuses the credential, removal MUST still clean the machine, and MUST end by saying that the host has to be revoked on the dashboard.
- **FR-056**: Removal MUST remove only what setup or the worker created — never the container engine, the `docker` group, other containers, or an account setup did not create — MUST say what it left on purpose, and MUST be safe to run again.
- **FR-057**: Each host's card MUST show the removal command and what it does and does not remove.

**Limits proposed from measurement, on the host** (increment A)

- **FR-058**: Setup MUST measure the processors and memory the engine has and propose a maximum number of runners and a processor and memory limit for each, such that the processors of all runners together never exceed the processors measured and their memory together never exceeds the memory measured less a stated reserve. It MUST apply the proposal on a new host and say what it set and from what figures; it MUST accept explicit values in its place and refuse ones that exceed the measurement; and on a host that already has values it MUST change none.
- **FR-059**: The guides MUST be brought to this feature: adding a host with one command on Linux and on a Mac; what the command does, step by step; every refusal and what to do; the service account and what it means; the by-hand way; updating; removing; and the limits proposed.
- **FR-060**: Increment A MUST include an acceptance report listing every check of User Story 10 that concerns it and every fact this design could not verify, each live row starting as pending, with simulated results kept apart. Saved evidence MUST pass the existing credential scan.

**Decisions of the second round** (increment A unless said)

- **FR-099**: The release workflow MUST create a release as a draft, upload every asset to it, and only then publish it, so that a published release never gains or changes an asset. The releasing guide MUST say that the repository's immutable-releases setting is the owner's to turn on, and when.
- **FR-100**: The server's image MUST carry the checksum file of the release it belongs to, and MUST carry no copy of the script or of any worker. The dashboard's command MUST state, from that file, the script's SHA-256 and the SHA-256 of the checksum file itself; the script MUST refuse a release whose checksum file is not the one the server states. A server whose image has no such file MUST show no one-line command and say why.
- **FR-101**: The one line MUST work when run from the operator's own login on the machine, whether or not that user may use the container engine: it MUST ask for administrator rights exactly once, MUST NOT open or require a second shell, MUST NOT require switching accounts or joining a group, MUST pair as the service account so that the credential is in that account's private file and in no other user's home, and MUST NOT run or suggest `sudo` as the service account.
- **FR-102**: Where a release is fetched from MUST be fixed in the worker and the script: the project's GitHub release for the named version. The server MUST NOT be able to name it. A different base MAY be set on the host by its administrator, for a fork, a mirror or a test.
- **FR-103**: The worker MUST tell the server, at each contact, how it is installed (FR-050). In increment A the server parses and ignores it.

**Update from the dashboard** (increment B)

- **FR-061**: The dashboard MUST show, for each host, its worker's version beside the server's, and whether they are the same.
- **FR-062**: An update MUST begin only when a signed-in operator asks for it and confirms, for one host or for all. Nothing MUST ever start an update by itself: no schedule, no setting, no reaction to a new release or to a difference in versions. The operator who started it and the time MUST be recorded.
- **FR-063**: The target of an update MUST always be the server's own version. The operator MUST NOT be able to name another.
- **FR-064**: The server MUST start, apply and cancel an update only by an instruction delivered in answer to that host's authenticated poll, carrying an identifier, the version and the expected SHA-256 of that host's worker, and nothing else. It MUST NOT send a program, a script or an address, and MUST NOT open a connection to a host. The host MUST install only what matches both that checksum and the release's checksum file.
- **FR-065**: An update MUST proceed in this order: the host fetches, verifies and self-tests the new version while it goes on serving; then the server starts nothing new on that host and withdraws its idle runners; then, once the host holds no runner, the host is told to switch; the host restarts, reconciles, and is confirmed on the new version; then the server starts runners there again as the operator had set.
- **FR-066**: Holding a host for an update MUST NOT change what the operator wants of it — whether runners are wanted, how many, drained or not — and MUST NOT end, stop or cancel any job. Waiting for a job MUST have no time limit; the dashboard MUST show what is waited for, since when, with a link to the job.
- **FR-067**: The operator MUST be able to cancel an update until the switch has been told; the host then serves on its version at once.
- **FR-068**: A failure before the switch MUST leave the host on its version and never held, with the reason shown. A failure after it MUST roll back (FR-047); the host MUST report the roll-back with its cause, and the dashboard MUST show it on that host until an operator dismisses it or a later update succeeds.
- **FR-069**: Each state of an update MUST be visible on the host: preparing, waiting for jobs, switching, confirming, done, failed, rolled back, cancelled — with its time and, where it ended otherwise than done, why.
- **FR-070**: A host whose update has been told to switch and that does not come back within a stated time MUST be shown as not returned from its update, with what to look at on the machine. Nothing MUST be started on it until it reports again, as for any host out of contact.
- **FR-071**: "Update all" MUST by default update one host at a time, in a stated order, beginning a host only when the previous one has been confirmed on the new version, so that at most one host is held at any moment.
- **FR-072**: When a host of such a run fails or rolls back, the hosts not yet begun MUST NOT be begun, and the dashboard MUST say which host stopped the run and why.
- **FR-073**: Before "update all" begins, the operator MUST be shown which hosts will be updated and in which order, and which will not and why. A host that is out of contact when its turn comes MUST be skipped with that reason.
- **FR-074**: "All at once" MAY be offered as a deliberate choice whose confirmation says that the pool may stop serving.
- **FR-075**: A host that cannot be updated from the dashboard MUST say why and what to run on the machine: its worker is older than 0.8.0; its service is not managed; its program is not in the managed layout or cannot be replaced by the worker; it cannot reach the release; the release has no worker for it.
- **FR-076**: A worker older than 0.8.0 MUST never be sent an update instruction and MUST keep working unchanged against the new server.
- **FR-077**: Where the server's version is lower than a host's, the same action MUST move the host to the server's version, and the dashboard MUST say "change to", not "update".
- **FR-078**: Upgrading the server to increment B MUST start no update and change no host.
- **FR-079**: Increment B MUST include an acceptance report as FR-060 describes, for its checks.

**Per-host defaults, changeable from the dashboard** (increment C)

- **FR-080**: A host's worker MUST report the processors and memory its engine has, with their time. The dashboard MUST show them on the host, with the maximum and per-runner limits in force and what would be proposed from them (FR-058).
- **FR-081**: A signed-in operator MUST be able to ask, from the dashboard, for a host's maximum (1 to 8) and its per-runner processor and memory limits to be changed. The values MUST stay in that host's own files and be enforced by that host; the server MUST keep only the request and its outcome.
- **FR-082**: The server MUST refuse a request whose runners together would exceed the processors or the memory the host last reported, with the figures. The host MUST check the same against its own measurement when it receives the request, and MUST refuse it with the figures where it does not fit. A refused request MUST change nothing.
- **FR-083**: A change applies to runners started afterwards. Lowering the maximum below the capacity wanted MUST lower the capacity and record it with its cause, as today.
- **FR-084**: A host's owner MUST be able to switch the dashboard's say over these values off and on, on the machine. A host set up by this feature starts with it on, and setup says so and how to turn it off; a host paired before this feature starts with it off. While it is off, the dashboard MUST show the values as set on that host only, with the command that changes them there.
- **FR-085**: Hardening and the limit on processes MUST remain changeable on the host only. The dashboard MUST show them.
- **FR-086**: The pairing dialog MUST accept extra labels and a runner image for the new host, validated as they are on a host, so that the host has them from the moment it is paired.
- **FR-087**: Name, deployment label and extra labels stay changeable on the host's card under their existing rules.

**The runner image: a default for the pool, an override per host** (increment C)

- **FR-088**: There MUST be one default runner image for the pool. A host MUST be able to have a runner image of its own in its place; a host without one uses the default. The dashboard MUST show, per host, which image it uses and whether it is the default or its own.
- **FR-089**: A host's own image MUST be set, changed or removed only while every offering of that host is drained, and MUST need no other host to be drained.
- **FR-090**: Changing the default image MUST require only the hosts that use the default to be drained, naming those that are not.
- **FR-091**: Whatever image a host uses MUST be verified natively on that host before any runner is started from it there — the machine, the worker, the engine, the image and the runner program in it agreeing on the architecture — exactly as today, and a failure MUST hold that host and no other.
- **FR-092**: An upgrade to increment C MUST leave every host using the default image and every host's maximum and limits as they were, start and stop nothing, and write nothing to GitHub.

**The fleet view** (increment C)

- **FR-093**: The dashboard MUST show a compact view with one row per host: name; kind and operating system; measured architecture; offerings; deployment label and extra labels; capacity and maximum; runners idle and busy; contact and when last heard from; worker version against the server's; and what needs attention.
- **FR-094**: "Needs attention" MUST be stated in words for each cause, most urgent first: out of contact; not returned from an update; held, with the hold; rolled back from an update; an update that failed; behind or ahead of the server's version; cannot update itself; a setting that was refused; limits the engine cannot carry; runners not kept apart while more than one may run; the worker cannot say what it holds. The view MUST be able to show only the rows that need attention.
- **FR-095**: Each row MUST lead to that host's card. The cards MUST remain, with every control they have.
- **FR-096**: The fleet view MUST be derived from the same state as the cards and MUST add or remove no rule. Redacted exports MUST treat what it shows as they treat the same facts on a card.
- **FR-097**: Increment C MUST include an acceptance report as FR-060 describes, for its checks.

### Key Entities

- **Setup command**: the one line the dashboard shows for a kind of machine. It names the release of the server's version, the script's checksum, and carries the single-use code outside any argument.
- **Setup script**: a release asset. Measures, fetches, verifies, hands over. Holds no secret and makes no decision the worker could make.
- **Release assets**: the worker for each supported machine, the script, one checksum file for all of them, and build provenance.
- **Host lifecycle contract**: the steps, order, results and refusals of setup, update and removal, with machine-readable scenarios.
- **Step result**: done, already, not applicable, warning, refused (with a reason), failed.
- **Service account** (Linux): the user the worker runs as; created by setup; a member of the `docker` group; owner of the program and the state.
- **Managed layout**: the program kept per version, with a pointer to the one that runs and a pointer to the one known to be good.
- **Install report**: what a worker tells the server about how it is installed: managed or by hand, whether it can update itself, and if not why.
- **Update**: one host's move to the server's version — who started it, its state, its outcome and cause.
- **Update run**: "update all" — its order, its mode, which host it is at, and why it stopped if it did.
- **Resource report**: the processors and memory a host's engine has, with their time.
- **Proposal**: a maximum and per-runner limits derived from a resource report, never exceeding it.
- **Settings request**: an operator's request that a host change its maximum or limits, and the host's answer.
- **Runner image of a host**: none (the pool's default) or one of its own.
- **Fleet row**: the compact facts of one host and its reasons for attention.

## Success Criteria *(mandatory)*

### Measurable Outcomes

**Increment A**

- **SC-001**: On a fresh Linux x64 machine with a container engine, one pasted line produces a host that is serving on the dashboard within 5 minutes, not counting the time the runner image takes to download, with nothing else typed but the administrator's password.
- **SC-002**: The same on an Apple Silicon Mac, with no password asked for.
- **SC-003**: After the machine is restarted, the host is serving again within 3 minutes of the engine being up (on a Mac: of its user being logged in), with nothing typed, in 5 of 5 restarts.
- **SC-004**: A second run of the line on a set-up host changes zero files, zero accounts and zero records on the server, and sends zero pairing requests.
- **SC-005**: With a worker asset whose checksum does not match, zero bytes of the downloaded program are executed and zero files remain; with a script that does not match the dashboard's checksum, the script is not executed.
- **SC-006**: Every refusal of the contract, in every automated scenario, leaves the stand-in machine identical to its state before the run.
- **SC-007**: The pairing code and the host credential appear in zero command-line arguments, zero log lines and zero lines of output across every automated scenario and every live check; the credential scan of the saved evidence reports zero findings.
- **SC-008**: After removal, the machine holds zero services, credentials, state files, programs, service accounts, runner containers and networks of Running Man's, and GitHub lists zero registrations of that host — within 2 minutes of the last job ending.
- **SC-009**: A local update that is made to fail — a program that does not start; one that cannot reach the server — returns the host to its previous version within 5 minutes without anyone touching it, in every trial, and the host says why.
- **SC-010**: The Linux x64 worker starts on a processor without AVX2; on a processor below the baseline, setup refuses in under 10 seconds with the measured reason.
- **SC-011**: The same machine-readable scenarios pass against the command line; their format contains nothing specific to its language.

**Increment B**

- **SC-012**: An update started on a host with a job running ends with that job's own result unchanged and the host serving on the new version; zero jobs are ended, cancelled or resubmitted by any update, in every automated scenario and live check.
- **SC-013**: With no operator action, zero hosts change version over any period, in every automated scenario.
- **SC-014**: During "update all" over at least three hosts, the number of hosts held for an update never exceeds one, and at every moment at least one host that was serving before is serving.
- **SC-015**: An update made to fail after the switch leaves the host serving on its previous version within 5 minutes, and the dashboard shows the roll-back and its cause within 30 seconds of the host's return.
- **SC-016**: Every host that cannot be updated from the dashboard shows a reason and a command; zero update instructions are sent to a worker older than 0.8.0.
- **SC-017**: From the operator's confirmation to the new version shown, an idle host takes under 3 minutes on an ordinary connection.

**Increment C**

- **SC-018**: For every stand-in machine size in the test table, the proposed runners' processors sum to no more than the processors measured and their memory to no more than the memory measured less the reserve: zero violations.
- **SC-019**: A request whose values exceed the measurement is refused in 100 % of attempts, with the figures, and changes nothing.
- **SC-020**: A change of maximum or limits made on the dashboard is in force on the host and shown as such within 30 seconds while the host is in contact.
- **SC-021**: A host with an image of its own starts zero runners from an image that was not verified natively on that host; changing the default image asks zero hosts that have their own to be drained.
- **SC-022**: With eight hosts, every host's row is visible without scrolling on a 1280 × 800 display, and a host that needs attention can be found in under 10 seconds.
- **SC-023**: After upgrading to increment C, every host's image, maximum and limits are what they were, and zero requests that change anything are made to GitHub.

## Assumptions

- **Release 0.6.2 is the base** (stored-data change 8); feature 010 is in flight with 0.7.0 and change 9. Numbers are claimed as the Clarifications say and each increment's first task stops if `main` has moved.
- **A host's container engine is installed by its owner.** Running Man does not install, configure or update Docker. A mini PC needs a 64-bit Linux with `systemd`, the GNU C library, and Docker Engine.
- **A Linux host is dedicated to runners** and its administrator accepts that the service account is root-equivalent there.
- **The connected repository is private and trusted**, as since 002. Jobs still run with whatever a job container can reach on that machine's network.
- **The operator trusts the server they run and the project's release process.** The command's checksum of the script comes from the server; the worker's comes from the release.
- **A host can reach `github.com` and where GitHub serves release downloads from**, over HTTPS, at setup and at update. A host that cannot uses the by-hand way.
- **GitHub decides nothing here that it did not before**: runners are registered and jobs matched as in 0.6.0.
- **Facts about service managers, processors, downloads and macOS were read, not tried.** No Linux machine with `systemd`, no Mac and no real release were available where this was written. Each such fact carries its confidence in `research.md` and has a row in an acceptance report.
- **Feature 007's app is not built here.** Its branch is not changed. The contract is written so that it can be followed there; what the app must do differently is listed, and its present rule that the app never contacts anything but the paired server (007's FR-069) is to be reworded on that feature's own branch, as the owner decided in the second round: the app fetches an operator-started update or setup from the project's GitHub release itself.
- **The built-in local host of 008 increment B is not built.** When it is, it is not set up, updated or removed by these commands: it is part of the deployment and moves with the server's image. *Owner, 2026-12-31: that design is retired and will not be built (#147); workers are always separate paired hosts.*

## Out of Scope

- **Windows hosts.**
- **macOS job execution** (feature 005).
- **Choosing a host by load**, or any preference among hosts that share labels.
- **Provisioning machines, operating systems or container engines**; installing or updating Docker.
- **Automatic updates, update schedules, release channels, and updating to a version other than the server's.**
- **Rootless container engines** as a supported form (follow-up issue).
- **Linux without `systemd`, and Linux with a C library other than GNU's**, as supported hosts.
- **Verifying build provenance on the host** (follow-up issue; research R2).
- **A Mac that serves after a restart with nobody logged in** (the owner: "After login is enough"; deferred).
- **Mirrors and air-gapped fleets** beyond carrying two files by hand.
- **Setting hardening or the process limit from the dashboard.**
- **Setup, update and removal from the Rust worker app's window** — the contract only.
- **Updating the server itself.**

Each of these that is worth doing later is listed in `research.md` R13 to be filed as a GitHub issue.
